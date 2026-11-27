import type { OfficeLayout } from '../types.js';
import type { PlanRoomsResult } from './types.js';

/** Minimal structural subset of `OfficeState` needed to apply a planned room layout and seat map. */
export interface PlannedSeatTarget {
  characters: Map<number, { seatId: string | null }>;
  seats: Map<string, { assigned: boolean }>;
  setAreaMappings(mappings: Record<string, string[]>): void;
  rebuildFromLayout(layout: OfficeLayout): void;
  addAgent(
    id: number,
    preferredPalette?: number,
    preferredRepeat?: number,
    preferredSeatId?: string,
    skipSpawnEffect?: boolean,
    directoryName?: string,
  ): void;
  reassignSeat(agentId: number, seatId: string): void;
}

/** Options controlling how {@link applyRoomPlan} reconciles an office engine state. */
export interface ApplyRoomPlanOptions {
  /** Rebuild the target layout before applying seats (e.g., on subsequent planning ticks). */
  rebuildLayout?: boolean;
  /** Skip the matrix spawn effect when adding new characters. */
  skipSpawnEffect?: boolean;
  /** Optional per-agent palette/repeat overrides keyed by agentId. */
  palettes?: Readonly<Record<string, { palette?: number; repeat?: number }>>;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Apply planned area mappings and exact per-agent seat assignments to an engine target,
 * bypassing ambiguous name-based seat routing.
 */
export function applyRoomPlan(
  target: PlannedSeatTarget,
  plan: PlanRoomsResult,
  agentEngineIds: ReadonlyMap<string, number> | Readonly<Record<string, number>>,
  options?: ApplyRoomPlanOptions,
): void {
  target.setAreaMappings(plan.areaMappings);
  if (options?.rebuildLayout) {
    target.rebuildFromLayout(plan.layout);
  }

  const entries = (
    agentEngineIds instanceof Map
      ? Array.from(agentEngineIds.entries())
      : Object.entries(agentEngineIds)
  ).sort((a, b) => compareStrings(a[0], b[0]));

  // Pass 1: release seats that will change so agent swaps never collide on occupied seats.
  for (const [agentId, engineId] of entries) {
    const ch = target.characters.get(engineId);
    if (!ch || ch.seatId === null) continue;
    const desiredSeatUid = Object.hasOwn(plan.seatAssignmentsByAgentId, agentId)
      ? plan.seatAssignmentsByAgentId[agentId].seatUid
      : null;
    if (ch.seatId !== desiredSeatUid) {
      const seat = target.seats.get(ch.seatId);
      if (seat) seat.assigned = false;
      ch.seatId = null;
    }
  }

  // Pass 2: add new characters with their planned preferredSeatId or reassign existing ones.
  const palettes = options?.palettes;
  for (const [agentId, engineId] of entries) {
    const assignment = Object.hasOwn(plan.seatAssignmentsByAgentId, agentId)
      ? plan.seatAssignmentsByAgentId[agentId]
      : undefined;
    const ch = target.characters.get(engineId);
    if (!ch) {
      const pal = palettes && Object.hasOwn(palettes, agentId) ? palettes[agentId] : undefined;
      target.addAgent(
        engineId,
        pal?.palette,
        pal?.repeat,
        assignment?.seatUid,
        options?.skipSpawnEffect,
        assignment?.projectId,
      );
    } else if (assignment && ch.seatId !== assignment.seatUid) {
      target.reassignSeat(engineId, assignment.seatUid);
    }
  }
}
