import type { FurnitureFootprint } from './types.js';

/** Default quiet duration before a room with no active agents folds (10 minutes). */
export const ROOM_FOLD_AFTER_MS = 10 * 60 * 1000;

/** Prefix used on all automatically generated furniture UIDs. */
export const AUTO_ROOM_FURNITURE_PREFIX = 'auto-room:';

/** Catalog asset IDs used for automatically generated workstations. */
export const ROOM_DESK_TYPE = 'SMALL_TABLE_FRONT';
export const ROOM_CHAIR_TYPE = 'CUSHIONED_CHAIR_BACK';
export const ROOM_PC_TYPE = 'PC_FRONT_OFF';

/** Tile footprint of one automatic workstation (2x2 desk + 1x1 chair below). */
export const WORKSTATION_WIDTH = 2;
export const WORKSTATION_HEIGHT = 3;

/** Initial desk grid capacity when a project opens its first auto-room (2 desks). */
export const INITIAL_DESK_COLS = 2;
export const INITIAL_DESK_ROWS = 1;

/** Outer dimensions (walls enclosing a 1x1 floor tile with no doorway) when folded. */
export const FOLDED_OUTER_SIZE = 3;

/** Minimum empty tile margin preserved between separate auto-generated rooms. */
export const ROOM_GAP_TILES = 1;

/**
 * Fallback footprint metadata matching the bundled manifests in
 * `webview-ui/public/assets/furniture/`, so pure room planning works in Node/Vitest
 * without requiring sprite assets to be loaded first.
 */
export const DEFAULT_WORKSTATION_FOOTPRINTS: Readonly<Record<string, FurnitureFootprint>> =
  Object.freeze({
    [ROOM_DESK_TYPE]: Object.freeze({
      footprintW: 2,
      footprintH: 2,
      backgroundTiles: 1,
      category: 'desks',
      isDesk: true,
      orientation: 'front',
    }),
    [ROOM_CHAIR_TYPE]: Object.freeze({
      footprintW: 1,
      footprintH: 1,
      backgroundTiles: 0,
      category: 'chairs',
      isDesk: false,
      orientation: 'back',
    }),
    [ROOM_PC_TYPE]: Object.freeze({
      footprintW: 1,
      footprintH: 2,
      backgroundTiles: 1,
      category: 'electronics',
      isDesk: false,
      canPlaceOnSurfaces: true,
      orientation: 'front',
    }),
  });
