import type { readAccountSnapshot } from '../accounts/snapshot';
import type { AgentState, OfficeAgent, ToolCategory } from './types';
export type { AgentState, OfficeAgent, OfficeSnapshot, ToolCategory } from './types';
export type AccountSnapshot = Awaited<ReturnType<typeof readAccountSnapshot>>;
export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export function rows(value: unknown, key: string): Record<string, unknown>[] {
  const root = record(value);
  if (root.ok === false) return [];
  const data = root.result ?? value;
  const list = Array.isArray(data) ? data : record(data)[key];
  return Array.isArray(list) ? list.map(record) : [];
}
/** Labels are untrusted: never send a path, email, URL, or control character to the panel. */
export function label(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const clean = value.trim();
  if (!clean || /[@/\\:\x00-\x1f\x7f]/.test(clean)) return fallback;
  return clean.slice(0, 40);
}
export function identifier(value: unknown): string | undefined {
  return typeof value === 'string' && /^[\w.:-]{1,200}$/.test(value) ? value : undefined;
}
/** Host workspace IDs may themselves contain a worktree path. Keep those only for host calls. */
export function sourceId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 ? value : undefined;
}
export function publicId(value: string): string {
  return identifier(value) ?? `opaque-${stableHash(value).toString(16)}`;
}
export function toolCategory(name: unknown): ToolCategory {
  if (typeof name !== 'string') return 'other';
  if (/exec|bash|shell|terminal|run|command|write_stdin/i.test(name)) return 'run';
  if (/edit|write|patch|create_file|delete_file/i.test(name)) return 'edit';
  if (/read|search|grep|glob|find|list|view|open|fetch/i.test(name)) return 'read';
  return 'other';
}
export function stableHash(text: string): number {
  let hash = 2166136261;
  for (const ch of text) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619);
  return hash >>> 0;
}
/** A character's name tag: agent kind and account only. Task and terminal titles can hold prompt text. */
export function nameTag(kind: string, accountLabel?: string): string {
  const name = kind ? kind[0].toUpperCase() + kind.slice(1) : 'Agent';
  if (!accountLabel) return label(name, 'Agent');
  // "Codex A" already says Codex; "Codex · Codex A" would say it twice.
  if (accountLabel.toLowerCase().startsWith(kind.toLowerCase())) return label(accountLabel, name);
  return label(`${name} · ${accountLabel}`, 'Agent');
}
const timestamp = (value: unknown, now: number): number => {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : now;
};

export function localAgents(
  workspace: Record<string, unknown>,
  payload: unknown,
  accounts: AccountSnapshot,
  tools: ReadonlyMap<string, ToolCategory>,
  _now: number,
): OfficeAgent[] {
  const workspaceId = sourceId(workspace.id) ?? sourceId(workspace.workspaceId);
  if (!workspaceId) return [];
  const project = record(workspace.project);
  const projectId = publicId(sourceId(workspace.projectId) ?? sourceId(project.id) ?? workspaceId);
  const projectName = label(project.name ?? workspace.projectName ?? workspace.project, 'Project');
  return rows(payload, 'agents').flatMap((raw) => {
    const terminalId = sourceId(raw.terminalId);
    // Chat agents have no terminal; the host puts their session id in sessionId.
    const handle = terminalId ?? sourceId(raw.sessionId);
    if (!handle) return [];
    const kind = label(raw.agent, 'agent').toLowerCase();
    const id = `local:${publicId(workspaceId)}:${publicId(handle)}`;
    const state = ['working', 'waiting', 'blocked', 'done', 'idle'].includes(String(raw.state))
      ? (raw.state as AgentState)
      : 'idle';
    const normalizedKind = kind === 'agy' ? 'antigravity' : kind;
    const fallbackAccount = accounts.accounts.find(
      (account) => account.agentKind === normalizedKind && account.active,
    );
    const accountId =
      (terminalId ? identifier(accounts.terminalAccounts[terminalId]) : undefined) ??
      fallbackAccount?.id;
    const account = accounts.accounts.find((account) => account.id === accountId);
    const accountLabel = accountId ? label(account?.label, 'Account') : undefined;
    return [
      {
        id,
        projectId,
        projectName,
        title: nameTag(kind, accountLabel),
        agentKind: label(kind, 'agent'),
        state,
        // 0 = the host gave no time; the worker keeps the previous one or uses now.
        stateStartedAt: timestamp(raw.stateStartedAt ?? record(raw.mainAgent).stateStartedAt, 0),
        tool: state === 'working' ? (tools.get(id) ?? 'other') : 'other',
        ...(accountId && accountLabel ? { accountId, accountLabel } : {}),
        host: 'local' as const,
      },
    ];
  });
}
