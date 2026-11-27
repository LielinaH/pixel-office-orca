import type { OfficeLayout } from '../types.js';

/** Agent lifecycle states reported to the room planner. */
export type RoomAgentState = 'working' | 'waiting' | 'blocked' | 'done' | 'idle';

/** Minimal agent descriptor consumed by the pure room planner. */
export interface RoomAgent {
  id: string;
  projectId: string;
  projectName: string;
  state: RoomAgentState;
  stateStartedAt: number;
}

/** Axis-aligned tile rectangle on the office grid. */
export interface RoomRect {
  col: number;
  row: number;
  cols: number;
  rows: number;
}

/** Deterministic assignment of an active agent to a seat inside its project's room. */
export interface RoomSeatAssignment {
  agentId: string;
  projectId: string;
  areaLabel: string;
  seatUid: string;
  seatCol: number;
  seatRow: number;
}

/** Summary of a single project's room after planning. */
export interface ProjectRoom {
  projectId: string;
  projectName: string;
  areaLabel: string;
  color: string;
  folded: boolean;
  doorShut: boolean;
  quietSince: number | null;
  activeAgentIds: string[];
  seatUids: string[];
  autoDeskCount: number;
  floorTileCount: number;
  bounds: RoomRect | null;
  hasHandArea: boolean;
}

/** Persisted per-room timing memory across pure planning calls. */
export interface RoomMemory {
  projectId: string;
  projectName: string;
  quietSince: number | null;
  folded: boolean;
  activeAgentIds?: string[];
  lastActiveAt?: number | null;
}

/** Pure state carried from one planning tick to the next. */
export interface RoomsState {
  rooms: Record<string, RoomMemory>;
}

/** Structural furniture metadata needed for collision & seat detection. */
export interface FurnitureFootprint {
  footprintW: number;
  footprintH: number;
  backgroundTiles?: number;
  category?: string;
  isDesk?: boolean;
  canPlaceOnSurfaces?: boolean;
  orientation?: string;
}

/** Optional configuration for {@link planOfficeRooms}. */
export interface PlanRoomsOptions {
  /** Pack rooms beside the base office and join them with a walkable corridor. */
  connectedRooms?: boolean;
  /** Keep a lounge open while a recently finished agent is still visible. */
  doneLoungeMs?: number;
  /** Duration of inactivity before an empty room folds (defaults to 10 minutes). */
  foldAfterMs?: number;
  /** Explicit furniture metadata map keyed by furniture type ID. */
  furnitureMetadata?: Readonly<Record<string, FurnitureFootprint>>;
  /** Optional catalog lookup override; returning undefined falls back deterministically to furnitureMetadata / DEFAULT_WORKSTATION_FOOTPRINTS (never reads mutable engine globals). */
  catalogLookup?: (type: string) => FurnitureFootprint | undefined;
}

/** Input to {@link planOfficeRooms}. */
export interface PlanRoomsInput {
  baseLayout: OfficeLayout;
  agents: readonly RoomAgent[];
  now: number;
  previousState?: RoomsState;
  options?: PlanRoomsOptions;
}

/** Output of {@link planOfficeRooms}. */
export interface PlanRoomsResult {
  layout: OfficeLayout;
  rooms: ProjectRoom[];
  roomsByProjectId: Record<string, ProjectRoom>;
  seatAssignments: RoomSeatAssignment[];
  seatAssignmentsByAgentId: Record<string, RoomSeatAssignment>;
  unseatedAgentIds: string[];
  /** Area mappings keyed by stable projectId (`projectId -> [areaLabel]`). */
  areaMappings: Record<string, string[]>;
  state: RoomsState;
}
