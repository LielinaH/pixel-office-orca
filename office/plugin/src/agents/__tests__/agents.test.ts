import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseAccounts } from '../../accounts';
import accountsFixture from '../../accounts/__tests__/fixtures/accounts-sample.json';
import type { AccountSources } from '../../accounts/snapshot';
import { readAccountSnapshot } from '../../accounts/snapshot';
import type { OrcaWorkerApi } from '../../worker';
import { cleanNicknames, createOfficeWorker } from '../../worker';
import type { AccountSnapshot, OfficeSnapshot } from '../model';
import { localAgents, nameTag, toolCategory } from '../model';
import sample from './fixtures/host.json';

const accounts: AccountSnapshot = {
  accounts: [
    { id: 'account-1', agentKind: 'codex', label: 'Work', active: true, usage: 'unknown' },
  ],
  terminalAccounts: { 'term-1': 'account-1' },
  errors: [],
};
const now = () => 2000;

describe('recorded host data boundary', () => {
  it('keeps chat agents, which have no terminal, keyed by their session id', () => {
    const chat = { terminalId: null, sessionId: 'c4a47f64-8586-4317-bcb0-514b52d9610d', agent: 'claude', state: 'working' };
    const result = localAgents(sample.workspaces[0], { agents: [chat] }, accounts, new Map(), now());
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ agentKind: 'claude', state: 'working', host: 'local' });
    expect(result[0].accountId).toBeUndefined();
  });

  it('allowlists fields, caps labels and joins a terminal account', () => {
    const result = localAgents(
      sample.workspaces[0],
      { agents: sample.agents },
      accounts,
      new Map(),
      now(),
    );
    expect(result[0]).toMatchObject({
      id: 'local:workspace-1:term-1',
      title: 'Codex · Work',
      accountId: 'account-1',
      accountLabel: 'Work',
      state: 'working',
      projectName: 'Pixel Office',
    });
    expect(result[1].title).toBe('Claude');
    expect(JSON.stringify(result)).not.toMatch(
      /private|@|session-secret|prompt|input|output|path|Wire the office/,
    );
    const unsafe = {
      ...sample.workspaces[0],
      project: 'user@example.com',
      projectId: '/home/private/project',
    };
    expect(
      localAgents(
        unsafe,
        { agents: [{ ...sample.agents[0], task: {}, title: 'a'.repeat(100) }] },
        accounts,
        new Map(),
        now(),
      )[0],
    ).toMatchObject({
      title: 'Codex · Work',
      projectName: 'Project',
      projectId: expect.stringMatching(/^opaque-/),
    });
  });
  it('queries path-valued workspace identities while sending opaque stable IDs', () => {
    const workspace = { ...sample.workspaces[0], id: 'project::/home/private/worktree' };
    const first = localAgents(workspace, sample, accounts, new Map(), now());
    const second = localAgents(workspace, sample, accounts, new Map(), now());
    expect(first[0].id).toBe(second[0].id);
    expect(first[0].id).toMatch(/^local:opaque-/);
    expect(JSON.stringify(first)).not.toMatch(/home|private|worktree|@/);
  });
  it('composes the account CLI and pane join before scrubbing local agents', async () => {
    const snapshot = await readAccountSnapshot({
      now,
      readPaneAccounts: async () =>
        JSON.stringify({ version: 2, panes: { 'pane-1': { accountId: 'acct-6' } } }),
      run: async (command) => ({
        ok: true,
        value: JSON.stringify(
          command === 'accounts'
            ? accountsFixture
            : {
                ok: true,
                result: {
                  terminals: [{ handle: 'term-1', ptyId: 'pane-1', agentIdentity: 'codex' }],
                },
              },
        ),
      }),
    });
    expect(localAgents(sample.workspaces[0], sample, snapshot, new Map(), now())[0]).toMatchObject({
      accountId: 'acct-6',
      accountLabel: 'Codex B',
    });
  });
  it.each([
    ['apply_patch', 'edit'],
    ['read_file', 'read'],
    ['exec_command', 'run'],
    ['unknown', 'other'],
  ])('classifies only a tool name: %s', (name, expected) => {
    expect(toolCategory(name)).toBe(expected);
  });
});

describe('nameTag', () => {
  it('names the account once when it already names the agent kind', () => {
    expect(nameTag('codex', 'Codex A')).toBe('Codex A');
    expect(nameTag('claude', 'Claude')).toBe('Claude');
    expect(nameTag('codex', 'Work')).toBe('Codex · Work');
    expect(nameTag('antigravity', 'agy')).toBe('Antigravity · agy');
    expect(nameTag('claude')).toBe('Claude');
  });
});

describe('worker refresh lifecycle', () => {
  afterEach(() => vi.useRealTimers());
  function harness(overrides: Partial<AccountSources> = {}) {
    vi.useFakeTimers();
    vi.setSystemTime(2000);
    const handlers = new Map<
      string,
      (input: unknown, context: { panel: { id: string } }) => unknown
    >();
    const events = new Map<string, (event: unknown) => void>();
    const hooks = new Map<string, (event: unknown) => void>();
    const disposed = vi.fn();
    const host = vi.fn(async (method: string) =>
      method === 'workspace.list' ? { workspaces: sample.workspaces } : { agents: sample.agents },
    );
    const post = vi.fn();
    const api: OrcaWorkerApi = {
      host: { call: host },
      events: {
        on: (name, handler) => {
          events.set(name, handler);
          return { dispose: disposed };
        },
      },
      hooks: {
        on: (name, handler) => {
          hooks.set(name, handler);
          return { dispose: disposed };
        },
      },
      panels: {
        post,
        handle: (name, handler) => {
          handlers.set(name, handler);
          return { dispose: disposed };
        },
      },
    };
    const run = vi.fn(async () => ({ ok: true as const, value: '{}' }));
    const sources: AccountSources = {
      run,
      now: Date.now,
      readPaneAccounts: async () => '{}',
      ...overrides,
    };
    const stop = createOfficeWorker(api, sources);
    const request = (name = 'office.snapshot', id = 'panel-1') =>
      handlers.get(name)!(undefined, { panel: { id } }) as Promise<OfficeSnapshot>;
    // The panel's view once background work (account reads, debounced refresh) has landed.
    const settled = async () => {
      await request();
      await vi.advanceTimersByTimeAsync(300);
      return request();
    };
    return { host, post, events, hooks, run, stop, request, settled, disposed };
  }
  it('does no source IO until a panel asks; debounces a sustained event burst and strips tool input/output', async () => {
    const h = harness();
    await vi.advanceTimersByTimeAsync(20000);
    expect(h.host).not.toHaveBeenCalled();
    expect(h.run).not.toHaveBeenCalled();
    await h.request();
    h.host.mockClear();
    h.post.mockClear();
    for (let i = 0; i < 10; i++) {
      h.events.get('agent.status.changed')!(sample.status);
      await vi.advanceTimersByTimeAsync(20);
    }
    expect(h.host).not.toHaveBeenCalled();
    h.hooks.get('agent.tool.after')!(sample.tool);
    await vi.advanceTimersByTimeAsync(50);
    expect(h.host).toHaveBeenCalledTimes(2);
    expect(h.post.mock.calls[0][1].agents[0].tool).toBe('read');
    expect(JSON.stringify(h.post.mock.calls)).not.toMatch(/private|@|input|output/);
    h.stop();
    expect(h.disposed).toHaveBeenCalledTimes(10);
  });
  it('sends only account and usage fields and refreshes limits under the existing lease', async () => {
    const h = harness();
    h.run.mockResolvedValue({ ok: true, value: JSON.stringify(accountsFixture) });
    const first = await h.request();
    expect(first.accounts).toEqual(parseAccounts(JSON.stringify(accountsFixture)));
    expect(first.accounts.length).toBeGreaterThan(0);
    expect(Object.keys(first).sort()).toEqual(['accounts', 'agents']);
    for (const account of first.accounts) {
      expect(Object.keys(account).sort()).toEqual(['active', 'agentKind', 'id', 'label', 'usage']);
      if (account.usage !== 'unknown') {
        expect(Object.keys(account.usage).sort()).toEqual([
          'fiveHourPct',
          'resetsAt',
          'stale',
          'weeklyPct',
        ]);
      }
    }
    expect(JSON.stringify(first)).not.toMatch(/@|\/home\/|\\Users\\|email|organization|homePath/);
    h.run.mockResolvedValue({ ok: true, value: '{}' });
    await vi.advanceTimersByTimeAsync(10000);
    expect(h.post.mock.calls.at(-1)?.[1].accounts).toEqual([]);
    h.stop();
  });
  it('polls accounts at 10 seconds while open and stops after close or an expired lease', async () => {
    const h = harness();
    await h.request();
    expect(h.run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10000);
    expect(h.run).toHaveBeenCalledTimes(4);
    await h.request('office.close');
    const calls = h.run.mock.calls.length;
    await vi.advanceTimersByTimeAsync(40000);
    expect(h.run).toHaveBeenCalledTimes(calls);
    await h.request();
    await vi.advanceTimersByTimeAsync(30000);
    const expired = h.host.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20000);
    expect(h.host).toHaveBeenCalledTimes(expired);
    h.stop();
  });
  it('keeps polling for a second panel when the first closes', async () => {
    const h = harness();
    await h.request();
    await h.request('office.snapshot', 'panel-2');
    await h.request('office.close');
    h.host.mockClear();
    await vi.advanceTimersByTimeAsync(10000);
    expect(h.host).toHaveBeenCalled();
    h.stop();
  });
  it('keeps the last complete snapshot after a host failure', async () => {
    const h = harness();
    const first = await h.request();
    h.host.mockRejectedValueOnce(new Error('/private/path user@example.com'));
    expect(await h.request()).toEqual(first);
    h.stop();
  });
  it.each([
    ['workspace.list', { ok: false, error: 'unavailable' }],
    ['agents.list', { ok: false, error: 'unavailable' }],
    ['workspace.list', null],
    ['agents.list', { agents: null }],
  ])('preserves live agents after an invalid %s response', async (method, payload) => {
    const h = harness();
    try {
      const first = await h.request();
      expect(first.agents.length).toBeGreaterThan(0);
      h.post.mockClear();
      h.host.mockImplementation(async (requested) =>
        requested === method
          ? (payload as never)
          : requested === 'workspace.list'
            ? { workspaces: sample.workspaces }
            : { agents: sample.agents },
      );
      expect(await h.request()).toEqual(first);
      expect(h.post).not.toHaveBeenCalled();
    } finally {
      h.stop();
    }
  });
  it('uses a newer host transition time, and keeps the old one when the host gives none', async () => {
    const h = harness();
    try {
      expect((await h.request()).agents[0].stateStartedAt).toBe(1000);
      const again = (stateStartedAt?: number) =>
        h.host.mockImplementation(async (method: string) =>
          method === 'workspace.list'
            ? { workspaces: sample.workspaces }
            : {
                agents: [
                  { ...sample.agents[0], stateStartedAt: stateStartedAt as number },
                  sample.agents[1],
                ],
              },
        );
      again(110000);
      await vi.advanceTimersByTimeAsync(10000);
      expect((await h.request()).agents[0].stateStartedAt).toBe(110000);
      again(undefined);
      await vi.advanceTimersByTimeAsync(10000);
      expect((await h.request()).agents[0].stateStartedAt).toBe(110000);
    } finally {
      h.stop();
    }
  });
  it('keeps account badges when the account command times out', async () => {
    let accountsFail = false;
    // The Claude badge comes from the active Claude account, so it is the one a failed account read loses.
    const withActiveClaude = {
      ...accountsFixture,
      result: {
        ...accountsFixture.result,
        claude: { ...accountsFixture.result.claude, activeAccountId: 'acct-2' },
      },
    };
    const terminals = {
      ok: true,
      result: {
        terminals: [
          { handle: 'term-1', ptyId: 'pane-1', agentIdentity: 'codex' },
          { handle: 'term-2', ptyId: 'pane-2', agentIdentity: 'claude' },
        ],
      },
    };
    const h = harness({
      readPaneAccounts: async () =>
        JSON.stringify({ version: 2, panes: { 'pane-1': { accountId: 'acct-6' } } }),
      run: vi.fn(async (command: string) =>
        command === 'accounts' && accountsFail
          ? ({ ok: false as const, error: 'timeout' } as never)
          : {
              ok: true as const,
              value: JSON.stringify(
                command === 'accounts'
                  ? withActiveClaude
                  : command === 'terminals'
                    ? terminals
                    : {},
              ),
            },
      ),
    });
    try {
      const badges = (snapshot: OfficeSnapshot) => snapshot.agents.map((agent) => agent.accountId);
      const first = badges(await h.settled());
      expect(first).toEqual(['acct-6', 'acct-2']);
      accountsFail = true;
      await vi.advanceTimersByTimeAsync(10000);
      expect(badges(await h.settled())).toEqual(first);
    } finally {
      h.stop();
    }
  });
  it('accepts a successful empty roster as removal', async () => {
    const h = harness();
    try {
      await h.request();
      h.host.mockResolvedValue({ workspaces: [] } as never);
      expect((await h.settled()).agents).toEqual([]);
    } finally {
      h.stop();
    }
  });
  it('draws agents at once while the account CLI is still running', async () => {
    const h = harness({ run: vi.fn(() => new Promise<never>(() => {})) });
    try {
      const first = await h.request();
      expect(first.agents.map((agent) => agent.id)).toHaveLength(sample.agents.length);
      expect(first.accounts).toEqual([]);
    } finally {
      h.stop();
    }
  });
  it('gives a panel shown again the last office without waiting for a refresh', async () => {
    const h = harness();
    try {
      const first = await h.settled();
      let release!: () => void;
      h.host.mockImplementation(
        () => new Promise((resolve) => (release = () => resolve({ workspaces: [] } as never))),
      );
      expect(await h.request('office.snapshot', 'panel-2')).toEqual(first);
      release();
    } finally {
      h.stop();
    }
  });
});

describe('cleanNicknames', () => {
  it('keeps short plain names keyed by account id', () => {
    expect(cleanNicknames({ 'abc-123': 'Codex A' })).toEqual({ 'abc-123': 'Codex A' });
  });
  it('drops unsafe names, bad ids and non-objects', () => {
    expect(
      cleanNicknames({ 'a-1': 'me@example.com', 'a-2': '/home/x', 'bad id': 'X', 'a-3': 7 }),
    ).toEqual({});
    expect(cleanNicknames(null)).toEqual({});
    expect(cleanNicknames(['x'])).toEqual({});
  });
});
