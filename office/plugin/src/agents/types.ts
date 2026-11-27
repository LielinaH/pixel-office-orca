import type { Account } from '../accounts';

/** Allowlisted worker-to-panel protocol. Never extend with raw host payloads. */
export type AgentState = 'working' | 'waiting' | 'blocked' | 'done' | 'idle';
export type ToolCategory = 'edit' | 'read' | 'run' | 'other';
export interface OfficeAgent {
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  agentKind: string;
  state: AgentState;
  stateStartedAt: number;
  tool: ToolCategory;
  accountId?: string;
  accountLabel?: string;
  host: 'local';
}
export interface OfficeSnapshot {
  agents: OfficeAgent[];
  accounts: Account[];
}
