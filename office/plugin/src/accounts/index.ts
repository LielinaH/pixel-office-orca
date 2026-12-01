export type AgentKind = 'claude' | 'codex' | 'antigravity';
export interface AccountUsage {
  fiveHourPct?: number;
  weeklyPct?: number;
  /** Earliest reset among the recognized windows, in Unix milliseconds. */
  resetsAt?: number;
  stale?: boolean;
}
export interface Account {
  id: string;
  agentKind: AgentKind;
  label: string;
  active: boolean;
  usage: AccountUsage | 'unknown';
}
type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as RecordValue)
    : {};
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const string = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;
function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
function unwrap(text: string): unknown {
  const value = parse(text);
  const root = record(value);
  if (root.ok === false) return undefined;
  return root.result ?? value;
}
const kinds: AgentKind[] = ['claude', 'codex', 'antigravity'];
const names: Record<AgentKind, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
};
function ordinal(index: number): string {
  let result = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    result = String.fromCharCode(65 + ((n - 1) % 26)) + result;
  }
  return result;
}
function usage(value: unknown): Account['usage'] {
  const limits = record(value);
  const result: AccountUsage = {};
  for (const candidate of [limits.session, limits.weekly]) {
    const window = record(candidate);
    const pct = window.usedPercent;
    if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || pct > 100) continue;
    if (window.windowMinutes === 300) result.fiveHourPct = pct;
    else if (window.windowMinutes === 10080) result.weeklyPct = pct;
    else continue;
    if (
      typeof window.resetsAt === 'number' &&
      Number.isFinite(window.resetsAt) &&
      window.resetsAt >= 0
    ) {
      result.resetsAt = Math.min(result.resetsAt ?? Infinity, window.resetsAt);
    }
  }
  if (result.fiveHourPct === undefined && result.weeklyPct === undefined) return 'unknown';
  result.stale =
    limits.stale === true ||
    (limits.status !== undefined && limits.status !== 'ok') ||
    Boolean(limits.error);
  return result;
}

/** Only explicitly selected fields leave this boundary; no provider identity metadata is copied. */
export function parseAccounts(
  text: string,
  nicknames: Readonly<Record<string, string>> = {},
): Account[] {
  const root = record(unwrap(text));
  const limits = record(root.rateLimits);
  return kinds.flatMap((agentKind) => {
    const section = record(root[agentKind]);
    const activeId = string(section.activeAccountId);
    const perAccount = [
      ...array(
        limits[
          agentKind === 'claude'
            ? 'inactiveClaudeAccounts'
            : agentKind === 'codex'
              ? 'inactiveCodexAccounts'
              : 'antigravityAccounts'
        ],
      ),
    ].map(record);
    const seen = new Set<string>();
    const saved: Account[] = array(section.accounts).flatMap((entry) => {
      const raw = record(entry);
      const id = string(raw.id);
      if (!id || seen.has(id)) return [];
      seen.add(id);
      const specific = perAccount.find((item) => item.accountId === id);
      const active = activeId === id || (!activeId && specific?.active === true);
      const providerLimits = record(limits[agentKind]);
      const readingId =
        string(record(record(providerLimits.usageMetadata).readingAccount).accountId) ??
        string(record(record(providerLimits.usageMetadata).account).id);
      // Never assign the active account's usage to another account.
      const selectedLimits =
        specific?.rateLimits ??
        raw.usage ??
        (readingId === id || (!readingId && active) ? providerLimits : undefined);
      const nickname = Object.prototype.hasOwnProperty.call(nicknames, id)
        ? safeNickname(string(nicknames[id]))
        : undefined;
      return [
        {
          id,
          agentKind,
          label: nickname || `${names[agentKind]} ${ordinal(seen.size - 1)}`,
          active,
          usage: usage(selectedLimits),
        },
      ];
    });
    // No saved account is active: Orca runs this kind on its System default login. Show that login
    // as the active account, so its agents get a badge and the board shows the limits they really use.
    const hasProviderSection =
      'accounts' in section || (agentKind === 'antigravity' && 'antigravityAccounts' in limits);
    if (!hasProviderSection || saved.some((account) => account.active)) return saved;
    const id = `system-${agentKind}`;
    const nickname = Object.prototype.hasOwnProperty.call(nicknames, id)
      ? safeNickname(string(nicknames[id]))
      : undefined;
    return [
      ...saved,
      {
        id,
        agentKind,
        label: nickname || `${names[agentKind]} default`,
        active: true,
        usage: usage(limits[agentKind]),
      },
    ];
  });
}

export interface Terminal {
  terminalId: string;
  ptyId?: string;
  agentKind: AgentKind;
  executionHostId?: string;
  lastOutputAt?: number;
}
/** Accepts bare arrays and the CLI envelope { result: { terminals: [] } }. */
export function parseTerminals(text: string): Terminal[] {
  const root = unwrap(text);
  return array(Array.isArray(root) ? root : record(root).terminals).flatMap((item) => {
    const raw = record(item);
    const terminalId = string(raw.handle);
    const identity =
      typeof raw.agentIdentity === 'string' ? raw.agentIdentity : record(raw.agentIdentity).kind;
    const agentKind = identity === 'agy' ? 'antigravity' : identity;
    if (!terminalId || !kinds.includes(agentKind as AgentKind)) return [];
    const timestamp =
      typeof raw.lastOutputAt === 'number'
        ? raw.lastOutputAt
        : typeof raw.lastOutputAt === 'string'
          ? Date.parse(raw.lastOutputAt)
          : NaN;
    return [
      {
        terminalId,
        agentKind: agentKind as AgentKind,
        ptyId: string(raw.ptyId),
        executionHostId: string(raw.executionHostId),
        lastOutputAt: Number.isFinite(timestamp) ? timestamp : undefined,
      },
    ];
  });
}

export function mapTerminalAccounts(
  terminals: readonly Terminal[],
  paneText: string,
  accounts: readonly Account[],
): Record<string, string> {
  const paneFile = record(parse(paneText));
  const panes = paneFile.version === 2 ? record(paneFile.panes) : {};
  const result: Record<string, string> = Object.create(null);
  for (const terminal of terminals) {
    const id =
      terminal.agentKind === 'codex'
        ? string(record(terminal.ptyId ? panes[terminal.ptyId] : undefined).accountId)
        : accounts.find((account) => account.agentKind === terminal.agentKind && account.active)
            ?.id;
    if (id) result[terminal.terminalId] = id;
  }
  return result;
}

/** A nickname is shown in the office, so it must not carry an email, a path or a long string. */
export function safeNickname(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length > 32 || /[@/\:]/.test(trimmed)) return undefined;
  return trimmed;
}
