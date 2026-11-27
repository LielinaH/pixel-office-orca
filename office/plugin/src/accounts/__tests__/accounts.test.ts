import { type ChildProcess, execFile as nodeExecFile } from 'node:child_process';

import { describe, expect, it, vi } from 'vitest';

import { COMMAND_MAX_BYTES, createCommandRunner, type ExecFile } from '../commands';
import { mapTerminalAccounts, parseAccounts, parseTerminals, safeNickname } from '../index';
import { readAccountSnapshot } from '../snapshot';
import sample from './fixtures/accounts-sample.json';
import panes from './fixtures/panes.json';
import terminals from './fixtures/terminals.json';

const text = JSON.stringify;
describe('account parsing', () => {
  it('uses the real envelope, inactive Codex limits, and per-account Antigravity usage', () => {
    const accounts = parseAccounts(text(sample), { 'acct-6': 'Work' });
    expect(accounts).toEqual([
      { id: 'acct-2', agentKind: 'claude', label: 'Claude A', active: false, usage: 'unknown' },
      // No saved Claude account is active, so Claude runs on Orca's System default login.
      {
        id: 'system-claude',
        agentKind: 'claude',
        label: 'Claude default',
        active: true,
        usage: 'unknown',
      },
      {
        id: 'acct-4',
        agentKind: 'codex',
        label: 'Codex A',
        active: false,
        usage: { fiveHourPct: 0, weeklyPct: 91, resetsAt: 1795792147000, stale: false },
      },
      {
        id: 'acct-6',
        agentKind: 'codex',
        label: 'Work',
        active: true,
        usage: { fiveHourPct: 0, weeklyPct: 8, resetsAt: 1795791591000, stale: false },
      },
      {
        id: 'acct-8',
        agentKind: 'antigravity',
        label: 'Antigravity A',
        active: true,
        usage: { fiveHourPct: 7, weeklyPct: 100, resetsAt: 1795779723000, stale: false },
      },
    ]);
    expect(text(accounts)).not.toMatch(
      /email|user@example|subject|home|Personal|organization|providerAccountId/,
    );
  });

  it.each([
    '{',
    'null',
    '[]',
    '42',
    '{"result":null}',
    '{"ok":false,"result":{"codex":{"accounts":[{"id":"x"}]}}}',
  ])('handles malformed or failed input: %s', (value) => expect(parseAccounts(value)).toEqual([]));

  it('rejects malformed accounts, deduplicates IDs, ignores unknown windows and invalid percentages', () => {
    expect(
      parseAccounts(
        text({
          codex: {
            accounts: [
              null,
              {},
              {
                id: 'demo',
                usage: {
                  session: { windowMinutes: 301, usedPercent: 5 },
                  weekly: { windowMinutes: 10080, usedPercent: 101 },
                },
              },
              { id: 'demo' },
            ],
          },
        }),
      ),
    ).toEqual([
      { id: 'demo', label: 'Codex A', agentKind: 'codex', active: false, usage: 'unknown' },
      {
        id: 'system-codex',
        label: 'Codex default',
        agentKind: 'codex',
        active: true,
        usage: 'unknown',
      },
    ]);
  });

  it('uses windowMinutes instead of window names and marks cached limits stale', () => {
    const accounts = parseAccounts(
      text({
        claude: {
          accounts: [
            {
              id: 'demo',
              usage: {
                status: 'error',
                session: { windowMinutes: 10080, usedPercent: 3 },
                weekly: { windowMinutes: 300, usedPercent: 4 },
              },
            },
          ],
        },
      }),
    );
    expect(accounts[0].usage).toEqual({ fiveHourPct: 4, weeklyPct: 3, stale: true });
  });

  it('does not leak active account usage to an inactive account', () => {
    const input = structuredClone(sample);
    input.result.rateLimits.inactiveCodexAccounts = [];
    expect(parseAccounts(text(input))[1].usage).toBe('unknown');
  });

  it('continues ordinal names after Z and ignores inherited nicknames', () => {
    const result = parseAccounts(
      text({ codex: { accounts: Array.from({ length: 27 }, (_, i) => ({ id: `fake-${i}` })) } }),
      Object.create({ 'fake-0': 'Inherited' }),
    );
    expect(result[0].label).toBe('Codex A');
    expect(result[26].label).toBe('Codex AA');
  });
});

describe('terminal mapping', () => {
  it('joins full ptyId to pane keys, uses active accounts for other tools, and keeps hosts', () => {
    const accounts = parseAccounts(text(sample));
    accounts[0].active = true;
    const parsed = parseTerminals(text(terminals));
    expect(parsed[0].executionHostId).toBe('local');
    expect(mapTerminalAccounts(parsed, text(panes), accounts)).toEqual({
      'term-codex': 'acct-4',
      'term-claude': 'acct-2',
      'term-agy': 'acct-8',
    });
  });
  it('does not guess Codex accounts or use suffix collisions, and tolerates bad pane files', () => {
    const parsed = parseTerminals(text(terminals));
    for (const paneText of [
      '{',
      'null',
      '{"version":1,"panes":{}}',
      '{"version":2,"panes":{"other@@pane-a":{"accountId":"wrong"}}}',
    ]) {
      expect(mapTerminalAccounts(parsed, paneText, [])).toEqual({});
    }
    expect(parseTerminals('null')).toEqual([]);
    expect(parseTerminals(text({ terminals: [null, { handle: 'x', agentIdentity: {} }] }))).toEqual(
      [],
    );
  });
});

describe('command boundary', () => {
  it('runs only fixed execFile commands with timeout, byte cap and shell disabled', async () => {
    const exec = vi.fn<ExecFile>((_file, _args, _options, callback) => callback(null, '{}', ''));
    const run = createCommandRunner(exec);
    await expect(run('accounts')).resolves.toEqual({ ok: true, value: '{}' });
    await run('terminals');
    expect(exec.mock.calls.map((call) => call.slice(0, 3))).toEqual([
      [
        expect.stringMatching(/(?:^|[\\/])orca(?:\.exe)?$/),
        ['account', 'list', '--json'],
        expect.objectContaining({
          shell: false,
          timeout: 8000,
          killSignal: 'SIGKILL',
          maxBuffer: COMMAND_MAX_BYTES,
          encoding: 'utf8',
        }),
      ],
      [
        expect.stringMatching(/(?:^|[\\/])orca(?:\.exe)?$/),
        ['terminal', 'list', '--json'],
        expect.any(Object),
      ],
    ]);
  });
  it.each([
    [{ code: 'ETIMEDOUT' }, 'timeout'],
    [{ killed: true }, 'timeout'],
    [{ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }, 'output-limit'],
    [{ code: 'ENOENT' }, 'exec-failed'],
  ] as const)('returns safe typed errors for %j', async (detail, expected) => {
    const exec: ExecFile = (_file, _args, _options, callback) =>
      callback(Object.assign(new Error('private content'), detail), '', 'private stderr');
    await expect(createCommandRunner(exec)('accounts')).resolves.toEqual({
      ok: false,
      error: expected,
    });
  });
  it('handles synchronous throws and oversized successful output', async () => {
    await expect(
      createCommandRunner(() => {
        throw new Error('secret');
      })('accounts'),
    ).resolves.toEqual({ ok: false, error: 'exec-failed' });
    const exec: ExecFile = (_file, _args, _options, callback) =>
      callback(null, 'é'.repeat(COMMAND_MAX_BYTES), '');
    await expect(createCommandRunner(exec)('accounts')).resolves.toEqual({
      ok: false,
      error: 'output-limit',
    });
  });
  it('converts an execFile timeout callback after eight seconds', async () => {
    vi.useFakeTimers();
    try {
      const exec: ExecFile = (_file, _args, options, callback) =>
        setTimeout(
          () => callback(Object.assign(new Error(), { killed: true }), '', ''),
          options.timeout,
        );
      const pending = createCommandRunner(exec)('accounts');
      await vi.advanceTimersByTimeAsync(8000);
      await expect(pending).resolves.toEqual({ ok: false, error: 'timeout' });
    } finally {
      vi.useRealTimers();
    }
  });
  it('terminates a real process that ignores SIGTERM at the timeout', async () => {
    let child: ChildProcess | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const exec: ExecFile = (_file, _args, options, callback) => {
      child = nodeExecFile(
        process.execPath,
        ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'],
        options,
        callback,
      );
      return child;
    };
    try {
      const result = await Promise.race([
        createCommandRunner(exec)('accounts'),
        new Promise((resolve) => {
          deadline = setTimeout(() => resolve('deadline-missed'), 9_000);
        }),
      ]);
      expect(result).toEqual({ ok: false, error: 'timeout' });
    } finally {
      clearTimeout(deadline);
      child?.kill('SIGKILL');
    }
  }, 12_000);
});

it('loads from injected sources and preserves partial results on I/O failures', async () => {
  const result = await readAccountSnapshot({
    run: async (command) =>
      command === 'accounts' ? { ok: true, value: text(sample) } : { ok: false, error: 'timeout' },
    readPaneAccounts: async () => {
      throw new Error('private filename');
    },
    now: () => 0,
  });
  expect(result.accounts).toHaveLength(5);
  expect(result.terminalAccounts).toEqual({});
  expect(result.errors).toHaveLength(2);
  expect(text(result)).not.toContain('private filename');
});

it('composes a complete worker snapshot using only injected text sources', async () => {
  const result = await readAccountSnapshot({
    run: async (command) => ({
      ok: true,
      value: text(command === 'accounts' ? sample : terminals),
    }),
    readPaneAccounts: async () => text(panes),
    now: () => 1795771201000,
  });
  expect(result.terminalAccounts).toEqual({
    'term-codex': 'acct-4',
    'term-agy': 'acct-8',
    'term-claude': 'system-claude',
  });
  expect(result.errors).toEqual([]);
});

it('contains injected command source exceptions', async () => {
  const result = await readAccountSnapshot({
    run: async () => {
      throw new Error('private environment detail');
    },
    readPaneAccounts: async () => '{}',
    now: () => 0,
  });
  expect(result.accounts).toEqual([]);
  expect(result.errors).toHaveLength(2);
  expect(result.errors.every((item) => item.error === 'exec-failed')).toBe(true);
});

describe('safeNickname', () => {
  it('keeps a plain short nickname', () => {
    expect(safeNickname('  Codex A ')).toBe('Codex A');
  });
  it('drops emails, paths and long strings so they never reach a label', () => {
    expect(safeNickname('me@example.com')).toBeUndefined();
    expect(safeNickname('C:\\Users\\me')).toBeUndefined();
    expect(safeNickname('/home/me')).toBeUndefined();
    expect(safeNickname('x'.repeat(33))).toBeUndefined();
    expect(safeNickname('')).toBeUndefined();
  });
});
