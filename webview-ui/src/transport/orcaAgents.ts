import type { ServerMessage } from '../../../core/src/messages.js';
import type { OfficeAgent, OfficeSnapshot } from '../../../office/plugin/src/agents/types';
import type { OfficeState } from '../office/engine/officeState.js';
import type { PlanRoomsResult } from '../office/rooms/index.js';
import type { RoomsState } from '../office/rooms/index.js';
import { applyRoomPlan } from '../office/rooms/index.js';
import { planOfficeRooms } from '../office/rooms/index.js';
import type { OfficeLayout } from '../office/types.js';
/** Stable sprite choice, independent of account badge colours. */
export function accountPalette(accountId: string, count: number): number {
  let hash = 2166136261;
  for (const ch of accountId) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619);
  return (hash >>> 0) % Math.max(1, count);
}

export const DONE_VISIBLE_MS = 10 * 60 * 1000;

interface OrcaRoomMessage extends Extract<ServerMessage, { type: 'existingAgents' }> {
  orcaRooms: {
    plan: PlanRoomsResult;
    agents: readonly OfficeAgent[];
    ids: Record<string, number>;
    rebuild: boolean;
    now: number;
  };
}

/** Reconcile Orca by stable IDs and exact planned seats, never display names. */
export function applyOrcaRoomMessage(
  office: OfficeState,
  message: ServerMessage,
  skipLayoutRebuild = false,
): boolean {
  if (message.type !== 'existingAgents' || !('orcaRooms' in message)) return false;
  const { plan, agents, ids, rebuild } = (message as OrcaRoomMessage).orcaRooms;
  // Every open Orca agent stays a character; only its room folds when the project goes quiet.
  const visible = agents;
  const visibleIds = new Set(visible.map((a) => ids[a.id]));
  for (const id of office.characters.keys()) {
    if (!visibleIds.has(id)) office.removeAgent(id);
  }
  // Release finished desks before a rebuild can provision seats to characters.
  for (const agent of visible) {
    const id = ids[agent.id];
    const inactive = agent.state === 'done' || agent.state === 'idle';
    const present = office.characters.get(id);
    if (present?.matrixEffect === 'despawn') present.matrixEffect = null;
    office.setAgentActive(id, agent.state === 'working' || agent.state === 'blocked');
    if (inactive) {
      if (!office.characters.has(id)) {
        const meta = message.agentMeta[id];
        office.addAgent(id, meta.palette, meta.repeat);
      }
      if (!office.characters.get(id)?.deskReleased) office.releaseAgentSeat(id);
    } else {
      const ch = office.characters.get(id);
      if (ch) ch.deskReleased = false;
    }
  }
  applyRoomPlan(office, plan, Object.fromEntries(visible.map((a) => [a.id, ids[a.id]])), {
    rebuildLayout: rebuild && !skipLayoutRebuild,
    palettes: Object.fromEntries(visible.map((a) => [a.id, message.agentMeta[ids[a.id]]])),
  });
  for (const agent of visible) {
    const id = ids[agent.id];
    const meta = message.agentMeta[id];
    office.setAgentLook(id, meta.palette!, meta.repeat!);
    const ch = office.characters.get(id)!;
    ch.accountId = agent.accountId ?? `${agent.host}:${agent.agentKind}`;
    ch.accountLabel = agent.accountLabel ?? 'Unmapped account';
    ch.agentKind = agent.agentKind;
    ch.agentName = agent.title;
    ch.directoryName = agent.projectName;
    // Finished agents rest in their project's room while it is open; once it folds shut they
    // wander the shared office instead of being boxed in.
    const room = plan.roomsByProjectId[agent.projectId];
    office.setAgentLounge(
      id,
      (agent.state === 'done' || agent.state === 'idle') && room && !room.folded
        ? room.areaLabel
        : undefined,
    );
  }
  return true;
}

/** Orca's string identities are mapped once into the numeric IDs used by every office provider. */
export class OrcaAgentMessages {
  private ids = new Map<string, number>();
  private nextId = 1;
  private previous = new Map<string, OfficeAgent>();
  private roomState?: RoomsState;
  private layout?: OfficeLayout;
  private layoutJson = '';
  private paletteCount = 1;

  constructor(startup: readonly ServerMessage[]) {
    for (const message of startup) {
      if (message.type === 'layoutLoaded' && message.layout)
        this.layout = message.layout as OfficeLayout;
      if (message.type === 'characterProfilesLoaded') this.paletteCount = message.profiles.length;
    }
  }
  reset(): void {
    this.previous.clear();
    this.layoutJson = '';
  }

  setLayout(layout: OfficeLayout): void {
    this.layout = layout;
    this.layoutJson = '';
  }

  setPaletteCount(count: number): void {
    this.paletteCount = Math.max(1, count);
  }

  update(snapshot: Pick<OfficeSnapshot, 'agents'>, now = Date.now()): ServerMessage[] {
    if (!this.layout) return [];
    const messages: ServerMessage[] = [];
    const planned = planOfficeRooms({
      baseLayout: this.layout,
      agents: snapshot.agents,
      now,
      previousState: this.roomState,
      options: { connectedRooms: true, doneLoungeMs: DONE_VISIBLE_MS },
    });
    this.roomState = planned.state;

    const current = new Map(snapshot.agents.map((agent) => [agent.id, agent]));
    // A closed Orca agent leaves both the roster and the canvas.
    for (const [key] of this.previous) {
      const next = current.get(key);
      if (!next) messages.push({ type: 'agentClosed', id: this.ids.get(key)! });
    }
    const layoutJson = JSON.stringify(planned.layout);
    const rebuild = layoutJson !== this.layoutJson;
    this.layoutJson = layoutJson;
    const meta: Record<string, { palette: number; repeat: number; seatId?: string }> = {};
    for (const agent of snapshot.agents) {
      let id = this.ids.get(agent.id);
      if (id === undefined) {
        id = this.nextId++;
        this.ids.set(agent.id, id);
      }
      const palette = accountPalette(agent.id, this.paletteCount);
      const seatId = planned.seatAssignmentsByAgentId[agent.id]?.seatUid;
      const repeat = accountPalette(`clothes:${agent.id}`, 9);
      meta[id] = { palette, repeat, seatId };
      const previous = this.previous.get(agent.id);
      if (!previous || previous.projectId !== agent.projectId) {
        messages.push({
          type: 'agentCreated',
          id,
          palette,
          repeat,
          seatId,
        });
      }
    }
    // Apply the exact room plan before creation events update selection and roster UI.
    const roomMessage: OrcaRoomMessage = {
      type: 'existingAgents',
      agents: snapshot.agents.map((agent) => this.ids.get(agent.id)!),
      agentMeta: meta,
      directoryNames: {},
      externalAgents: {},
      orcaRooms: {
        plan: planned,
        agents: snapshot.agents,
        ids: Object.fromEntries(this.ids),
        rebuild,
        now,
      },
    };
    messages.unshift(roomMessage);
    for (const agent of snapshot.agents) {
      const id = this.ids.get(agent.id)!;
      const previous = this.previous.get(agent.id);
      if (JSON.stringify(previous) === JSON.stringify(agent)) continue;
      messages.push({
        type: 'agentTeamInfo',
        id,
        agentName: agent.title,
        accountId: agent.accountId ?? `${agent.host}:${agent.agentKind}`,
        accountLabel: agent.accountLabel ?? 'Unmapped account',
        agentKind: agent.agentKind,
      });
      messages.push({ type: 'agentToolsClear', id });
      messages.push({ type: 'agentToolPermissionClear', id });
      if (agent.state === 'working') {
        messages.push({ type: 'agentStatus', id, status: 'active' });
        messages.push({
          type: 'agentToolStart',
          id,
          toolId: 'orca-current',
          toolName: agent.tool,
          status:
            agent.tool === 'read'
              ? 'Reading'
              : agent.tool === 'edit'
                ? 'Editing'
                : agent.tool === 'run'
                  ? 'Running'
                  : 'Working',
        });
      } else if (agent.state === 'blocked') {
        messages.push({ type: 'agentStatus', id, status: 'active' });
        messages.push({ type: 'agentToolPermission', id });
      } else {
        messages.push({
          type: 'agentStatus',
          id,
          status: 'waiting',
          awaitingInput: agent.state === 'waiting',

          silent: agent.state === 'idle',
        });
      }
    }
    this.previous = current;
    return messages;
  }
}
