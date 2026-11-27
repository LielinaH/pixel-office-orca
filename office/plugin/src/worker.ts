import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { safeNickname } from './accounts';
import { createCommandRunner, workerAppData } from './accounts/commands';
import type { AccountSources } from './accounts/snapshot';
import { readAccountSnapshot } from './accounts/snapshot';
import type { AccountSnapshot, OfficeSnapshot, ToolCategory } from './agents/model';
import { localAgents, publicId, record, rows, sourceId, toolCategory } from './agents/model';
import { createOfficeStorage } from './storage';

/** Small host boundary, kept separate from normalization so recorded API payloads can be replayed. */
export interface OrcaWorkerApi {
  host: {
    call(
      method: 'workspace.list' | 'agents.list',
      options: { includeStatus?: true; workspaceId?: string },
    ): Promise<unknown>;
  };
  events: { on(event: string, handler: (payload: unknown) => void): { dispose(): void } | void };
  storage?: {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<unknown>;
  };
  hooks: { on(hook: string, handler: (payload: unknown) => void): { dispose(): void } | void };
  panels: {
    handle(
      method: string,
      handler: (input: unknown, context: { panel: { id: string } }) => unknown,
    ): { dispose(): void } | void;
    post(method: string, payload: unknown): void | Promise<unknown>;
  };
}
const emptyAccounts = (): AccountSnapshot => ({
  accounts: [],
  terminalAccounts: {},
  errors: [],
});

const NICKNAMES_KEY = 'accountNicknames';

/** Only short, plain names survive: no emails, paths or long strings (see safeNickname). */
export function cleanNicknames(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [id, name] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(id) || typeof name !== 'string') continue;
    const safe = safeNickname(name);
    if (safe) out[id] = safe;
  }
  return out;
}

export function createOfficeWorker(orca: OrcaWorkerApi, sources: AccountSources) {
  let accounts = emptyAccounts();
  let snapshot: OfficeSnapshot = { agents: [], accounts: [] };
  const panels = new Map<string, number>();
  let stopped = false;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<OfficeSnapshot> | undefined;
  let accountsInFlight: Promise<void> | undefined;
  let collected = false;
  let refreshAgain = false;
  let accountReadAt = -Infinity;
  const tools = new Map<string, ToolCategory>();
  const officeStorage = createOfficeStorage(orca.storage);
  const isOpen = () => {
    for (const [id, at] of panels) if (sources.now() - at >= 30_000) panels.delete(id);
    return !stopped && panels.size > 0;
  };

  // Account names the person chose (e.g. "Codex A"), keyed by Orca account id, kept in plugin storage.
  async function storedNicknames(): Promise<Record<string, string>> {
    try {
      return orca.storage ? cleanNicknames(await orca.storage.get(NICKNAMES_KEY)) : {};
    } catch {
      return {};
    }
  }

  async function readAccounts(): Promise<void> {
    const refreshed = await readAccountSnapshot(sources, await storedNicknames());
    if (refreshed.errors.some((error) => error.source === 'accounts'))
      refreshed.accounts = accounts.accounts;
    if (
      refreshed.errors.some(
        (error) =>
          error.source === 'accounts' ||
          error.source === 'terminals' ||
          error.source === 'paneAccounts',
      )
    ) {
      // Keep known badges; fresh mappings that did arrive still win.
      refreshed.terminalAccounts = {
        ...accounts.terminalAccounts,
        ...refreshed.terminalAccounts,
      };
    }
    accounts = refreshed;
    accountReadAt = sources.now();
  }

  async function collect(): Promise<OfficeSnapshot> {
    if (!isOpen()) return snapshot;
    if (sources.now() - accountReadAt >= 10_000 && !accountsInFlight) {
      // The orca CLI takes seconds per call. Read accounts in the background so the office draws
      // at once from the fast host API; badges and the limits board follow in the next update.
      accountsInFlight = readAccounts()
        .catch(() => {})
        .finally(() => {
          accountsInFlight = undefined;
          schedule();
        });
    }
    // A failed API call preserves the last complete snapshot; it must not remove live agents.
    const hostRows = async (
      method: 'workspace.list' | 'agents.list',
      options: { includeStatus?: true; workspaceId?: string },
      key: string,
    ) => {
      const payload = await orca.host.call(method, options);
      const root = record(payload);
      const data = root.result ?? payload;
      if (root.ok === false || !Array.isArray(Array.isArray(data) ? data : record(data)[key]))
        throw new Error('Invalid host snapshot');
      return payload;
    };
    const workspaces = rows(
      await hostRows('workspace.list', { includeStatus: true }, 'workspaces'),
      'workspaces',
    );
    const local = await Promise.all(
      workspaces
        .filter((workspace) => {
          const count = record(workspace.status).terminalCount ?? workspace.terminalCount;
          return count !== 0;
        })
        .map(async (workspace) => {
          const workspaceId = sourceId(workspace.id) ?? sourceId(workspace.workspaceId);
          if (!workspaceId) return [];
          return localAgents(
            workspace,
            await hostRows('agents.list', { workspaceId }, 'agents'),
            accounts,
            tools,
            sources.now(),
          );
        }),
    );
    const next: OfficeSnapshot = {
      // Rebuild the account allowlist at the panel boundary, including nested usage.
      accounts: accounts.accounts.map(({ id, agentKind, label, active, usage }) => ({
        id,
        agentKind,
        label,
        active,
        usage:
          usage === 'unknown'
            ? usage
            : {
                fiveHourPct: usage.fiveHourPct,
                weeklyPct: usage.weeklyPct,
                resetsAt: usage.resetsAt,
                stale: usage.stale,
              },
      })),
      agents: local.flat().sort((a, b) => a.id.localeCompare(b.id)),
    };
    // A host timestamp wins. Keep the previous one only when the host gave none (0).
    for (const agent of next.agents) {
      const previous = snapshot.agents.find((row) => row.id === agent.id);
      const noHostTime = agent.stateStartedAt === 0;
      if (previous?.state === agent.state && noHostTime)
        agent.stateStartedAt = previous.stateStartedAt;
      if (agent.stateStartedAt === 0) agent.stateStartedAt = sources.now();
    }
    for (const key of tools.keys())
      if (!next.agents.some((agent) => agent.id === key)) tools.delete(key);
    collected = true;
    if (isOpen() && JSON.stringify(next) !== JSON.stringify(snapshot)) {
      snapshot = next;
      await orca.panels.post('office.update', snapshot);
    }
    return snapshot;
  }
  function refresh(): Promise<OfficeSnapshot> {
    if (inFlight) {
      refreshAgain = true;
      return inFlight;
    }
    inFlight = collect()
      .catch(() => snapshot)
      .finally(() => {
        inFlight = undefined;
        if (refreshAgain && isOpen()) {
          refreshAgain = false;
          schedule();
        }
      });
    return inFlight;
  }
  // Bounded debounce: a continuous event stream still yields an update every 250 ms.
  function schedule() {
    if (!isOpen() || debounce) return;
    debounce = setTimeout(() => {
      debounce = undefined;
      void refresh();
    }, 250);
  }
  const disposers = [
    orca.panels.handle('office.ping', () => ({ ok: true })),
    orca.panels.handle('office.snapshot', (_input, context) => {
      panels.set(context.panel.id, sources.now());
      const fresh = refresh();
      // A panel shown again gets the last office at once; the refresh follows as office.update.
      return collected ? snapshot : fresh;
    }),
    orca.panels.handle('office.setNicknames', async (input) => {
      const nicknames = cleanNicknames(input);
      if (!orca.storage) return { ok: false, count: 0 };
      await orca.storage.set(NICKNAMES_KEY, nicknames);
      accountReadAt = 0;
      return { ok: true, count: Object.keys(nicknames).length };
    }),
    orca.panels.handle('office.close', (_input, context) => {
      panels.delete(context.panel.id);
      return { ok: true };
    }),
    orca.panels.handle('office.loadState', () => officeStorage.loadState()),
    orca.panels.handle('office.saveLayout', (input) => officeStorage.saveLayout(input)),
    orca.panels.handle('office.saveCharacters', (input) => officeStorage.saveCharacters(input)),
    orca.panels.handle('office.saveSettings', (input) => officeStorage.saveSettings(input)),
    orca.events.on('agent.status.changed', schedule),
    orca.hooks.on('agent.tool.after', (payload) => {
      if (!isOpen()) return;
      const event = record(payload);
      const workspaceId = sourceId(event.workspaceListId) ?? sourceId(event.workspaceId);
      const terminalId = sourceId(event.terminalId);
      if (terminalId) {
        const known = snapshot.agents.find(
          (agent) => agent.host === 'local' && agent.id.endsWith(`:${publicId(terminalId)}`),
        );
        const key =
          known?.id ??
          (workspaceId ? `local:${publicId(workspaceId)}:${publicId(terminalId)}` : undefined);
        if (!key) return;
        tools.set(key, toolCategory(event.toolName ?? event.tool));
        schedule();
      }
      // Observation only: no hook result, tool input or output is retained.
    }),
  ];
  const poll = setInterval(() => {
    if (isOpen()) void refresh();
  }, 10_000);
  return () => {
    stopped = true;
    clearInterval(poll);
    clearTimeout(debounce);
    for (const disposable of disposers) disposable?.dispose();
  };
}

let stop: (() => void) | undefined;
export function deactivate(): void {
  stop?.();
  stop = undefined;
}

export default function activate(orca: OrcaWorkerApi): void {
  stop = createOfficeWorker(orca, {
    run: createCommandRunner(),
    now: Date.now,
    readPaneAccounts: () => {
      const appData = workerAppData();
      return appData
        ? readFile(join(appData, 'orca', 'codex-pane-accounts.json'), 'utf8')
        : Promise.reject(new Error('APPDATA unavailable'));
    },
  });
}
