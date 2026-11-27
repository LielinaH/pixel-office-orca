import type { ColorValue } from '../../components/ui/types.js';
import {
  AREA_DEFAULT_COLORS,
  DEFAULT_FLOOR_COLOR,
  DEFAULT_WALL_COLOR,
  MAX_COLS,
  MAX_ROWS,
} from '../../constants.js';
import { layoutToSeats } from '../layout/layoutSerializer.js';
import type {
  AreaDefinition,
  AutoRoomOverlay,
  CarpetTile,
  OfficeLayout,
  PlacedFurniture,
  TileType as TileTypeVal,
} from '../types.js';
import { TileType } from '../types.js';
import {
  AUTO_ROOM_FURNITURE_PREFIX,
  DEFAULT_WORKSTATION_FOOTPRINTS,
  FOLDED_OUTER_SIZE,
  INITIAL_DESK_COLS,
  INITIAL_DESK_ROWS,
  ROOM_CHAIR_TYPE,
  ROOM_DESK_TYPE,
  ROOM_FOLD_AFTER_MS,
  ROOM_GAP_TILES,
  ROOM_PC_TYPE,
  WORKSTATION_HEIGHT,
  WORKSTATION_WIDTH,
} from './constants.js';
import type {
  FurnitureFootprint,
  PlanRoomsInput,
  PlanRoomsResult,
  ProjectRoom,
  RoomAgent,
  RoomAgentState,
  RoomMemory,
  RoomRect,
  RoomSeatAssignment,
} from './types.js';

interface SeatInfo {
  uid: string;
  col: number;
  row: number;
}

interface AreaMetrics {
  minCol: number;
  minRow: number;
  maxCol: number;
  maxRow: number;
  floorTileCount: number;
}

interface ProjectBucket {
  projectId: string;
  projectName: string;
  activeAgents: RoomAgent[];
  inactiveAgents: RoomAgent[];
}

/**
 * Incremental 2D prefix-sum occupancy index over the MAX_COLS x MAX_ROWS placement grid.
 * Tracks failed (w, h, margin) queries so once the grid cannot fit a minimum size,
 * subsequent placement attempts stop in O(1).
 */
class OccupancyIndex {
  readonly reserved = new Uint8Array(MAX_COLS * MAX_ROWS);
  private readonly prefix = new Int32Array((MAX_COLS + 1) * (MAX_ROWS + 1));
  private readonly noFitMargin0 = new Int32Array(MAX_ROWS + 1).fill(MAX_COLS + 1);
  private readonly noFitMargin1 = new Int32Array(MAX_ROWS + 1).fill(MAX_COLS + 1);
  private dirty = true;

  reserve(col: number, row: number, w: number, h: number, gap: number): void {
    const minC = Math.max(0, col - gap);
    const maxC = Math.min(MAX_COLS - 1, col + w - 1 + gap);
    const minR = Math.max(0, row - gap);
    const maxR = Math.min(MAX_ROWS - 1, row + h - 1 + gap);
    for (let r = minR; r <= maxR; r++) {
      const rowOffset = r * MAX_COLS;
      for (let c = minC; c <= maxC; c++) {
        this.reserved[rowOffset + c] = 1;
      }
    }
    this.dirty = true;
  }

  isRectFree(col: number, row: number, w: number, h: number): boolean {
    if (w <= 0 || h <= 0) return false;
    if (col < 0 || row < 0 || col + w > MAX_COLS || row + h > MAX_ROWS) return false;
    for (let r = row; r < row + h; r++) {
      const rowOffset = r * MAX_COLS;
      for (let c = col; c < col + w; c++) {
        if (this.reserved[rowOffset + c] !== 0) return false;
      }
    }
    return true;
  }

  canFit(w: number, h: number, margin: number): boolean {
    if (w <= 0 || h <= 0 || w > MAX_COLS || h > MAX_ROWS) return false;
    if (margin === 0) return w < this.noFitMargin0[h];
    if (margin === 1) return w < this.noFitMargin1[h];
    return true;
  }

  private markNoFit(w: number, h: number, margin: number): void {
    if (margin !== 0 && margin !== 1) return;
    for (let hh = h; hh <= MAX_ROWS; hh++) {
      if (w < this.noFitMargin1[hh]) {
        this.noFitMargin1[hh] = w;
      }
      if (margin === 0 && w < this.noFitMargin0[hh]) {
        this.noFitMargin0[hh] = w;
      }
    }
  }

  private ensurePrefix(): void {
    if (!this.dirty) return;
    const stride = MAX_COLS + 1;
    for (let r = 0; r < MAX_ROWS; r++) {
      let rowSum = 0;
      const srcRowOffset = r * MAX_COLS;
      const prevPrefixRow = r * stride;
      const currPrefixRow = (r + 1) * stride;
      for (let c = 0; c < MAX_COLS; c++) {
        rowSum += this.reserved[srcRowOffset + c];
        this.prefix[currPrefixRow + c + 1] = this.prefix[prevPrefixRow + c + 1] + rowSum;
      }
    }
    this.dirty = false;
  }

  /** Find the top-most, left-most unreserved rectangle of size w x h within 64x64, keeping `margin` clear around it. */
  findFreeRect(w: number, h: number, margin = 0): { col: number; row: number } | null {
    if (!this.canFit(w, h, margin)) return null;
    this.ensurePrefix();

    const stride = MAX_COLS + 1;
    const maxStartRow = MAX_ROWS - h;
    const maxStartCol = MAX_COLS - w;

    for (let r = 0; r <= maxStartRow; r++) {
      const r0 = Math.max(0, r - margin);
      const r1 = Math.min(MAX_ROWS, r + h + margin);
      const r0Stride = r0 * stride;
      const r1Stride = r1 * stride;
      const bandMaxReserved = (r1 - r0) * (MAX_COLS - w);
      if (this.prefix[r1Stride + MAX_COLS] - this.prefix[r0Stride + MAX_COLS] > bandMaxReserved) {
        continue;
      }
      for (let c = 0; c <= maxStartCol; c++) {
        const c0 = Math.max(0, c - margin);
        const c1 = Math.min(MAX_COLS, c + w + margin);
        const sum =
          this.prefix[r1Stride + c1] -
          this.prefix[r0Stride + c1] -
          this.prefix[r1Stride + c0] +
          this.prefix[r0Stride + c0];
        if (sum === 0) return { col: c, row: r };
      }
    }

    this.markNoFit(w, h, margin);
    return null;
  }
}

interface WorkingGrid {
  packing?: { startCol: number; col: number; row: number; height: number };
  cols: number;
  rows: number;
  tiles: TileTypeVal[];
  tileColors: Array<ColorValue | null>;
  areaTiles: Array<string | null>;
  carpetTiles: Array<CarpetTile | null> | undefined;
  areas: AreaDefinition[];
  furniture: PlacedFurniture[];
  occupancy: OccupancyIndex;
  occStride: number;
  occRows: number;
  occupiedByFurniture: Uint8Array;
  overlayRects: RoomRect[];
  overlayPatchedTiles: AutoRoomOverlay['patchedTiles'];
  patchedTileKeys: Set<number>;
}

/** Stable code-unit string comparator (independent of locale). */
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Deterministic FNV-1a 32-bit hash for stable area color selection. */
function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Whether an agent state requires a desk and keeps its project room open. */
export function isAgentActive(state: RoomAgentState): boolean {
  return state === 'working' || state === 'waiting' || state === 'blocked';
}

/**
 * The office's own wall and floor tone: the most common colour on its wall and floor tiles. New rooms
 * keep this brightness and contrast and only change hue, so they match a dark (or light) office instead
 * of the washed-out editor defaults.
 */
export function officeTone(layout: OfficeLayout): { wall: ColorValue; floor: ColorValue } {
  const pick = (wanted: (tile: TileTypeVal) => boolean, fallback: ColorValue): ColorValue => {
    const counts = new Map<string, { color: ColorValue; n: number }>();
    layout.tiles.forEach((tile, i) => {
      const color = layout.tileColors?.[i];
      if (!color || !wanted(tile)) return;
      const key = `${color.h},${color.s},${color.b},${color.c}`;
      const entry = counts.get(key) ?? { color, n: 0 };
      entry.n++;
      counts.set(key, entry);
    });
    let best: { color: ColorValue; n: number } | undefined;
    for (const entry of counts.values()) if (!best || entry.n > best.n) best = entry;
    return { ...(best?.color ?? fallback) };
  };
  return {
    wall: pick((t) => t === TileType.WALL, DEFAULT_WALL_COLOR),
    floor: pick(isFloorVal, DEFAULT_FLOOR_COLOR),
  };
}

function isFloorVal(tile: TileTypeVal | undefined): boolean {
  return tile !== undefined && tile !== TileType.WALL && tile !== TileType.VOID;
}

function cloneColor(color: ColorValue | null | undefined): ColorValue | null {
  return color ? { ...color } : null;
}

function cloneCarpetTile(carpet: CarpetTile | null | undefined): CarpetTile | null {
  if (!carpet) return null;
  return {
    ...carpet,
    ...(carpet.color ? { color: { ...carpet.color } } : {}),
    ...(carpet.accentColor ? { accentColor: { ...carpet.accentColor } } : {}),
  };
}

/**
 * Strip all planner-generated rooms, areas, furniture, corridor patches, and
 * grid growth from `layout`, leaving user edits and base geometry intact.
 */
export function stripAutoGeneratedRooms(layout: OfficeLayout): OfficeLayout {
  const overlay = layout.autoRoomOverlay;
  const sourceAreas = layout.areas ?? [];
  const hasAutoAreas = sourceAreas.some((a) => a.autoGenerated);
  const hasAutoFurniture = layout.furniture.some((f) =>
    f.uid.startsWith(AUTO_ROOM_FURNITURE_PREFIX),
  );

  if (!overlay && !hasAutoAreas && !hasAutoFurniture) {
    return layout;
  }

  const cols = layout.cols;
  const rows = layout.rows;
  const tiles = layout.tiles.slice();
  const tileColors = layout.tileColors ? layout.tileColors.map(cloneColor) : undefined;
  const areaTiles = layout.areaTiles ? layout.areaTiles.slice() : undefined;
  const carpetTiles = layout.carpetTiles ? layout.carpetTiles.map(cloneCarpetTile) : undefined;

  const autoAreaLabels = new Set<string>();
  for (const area of sourceAreas) {
    if (area.autoGenerated) {
      autoAreaLabels.add(area.label);
    }
  }

  const clearTile = (idx: number): void => {
    tiles[idx] = TileType.VOID;
    if (tileColors) tileColors[idx] = null;
    if (areaTiles) areaTiles[idx] = null;
    if (carpetTiles) carpetTiles[idx] = null;
  };

  if (overlay) {
    for (const rect of overlay.rects) {
      const minC = Math.max(0, rect.col);
      const maxC = Math.min(cols, rect.col + rect.cols);
      const minR = Math.max(0, rect.row);
      const maxR = Math.min(rows, rect.row + rect.rows);
      for (let r = minR; r < maxR; r++) {
        const rowOffset = r * cols;
        for (let c = minC; c < maxC; c++) {
          clearTile(rowOffset + c);
        }
      }
    }

    for (const patch of overlay.patchedTiles) {
      if (patch.col < 0 || patch.col >= cols || patch.row < 0 || patch.row >= rows) continue;
      const idx = patch.row * cols + patch.col;
      tiles[idx] = patch.tile;
      if (tileColors) tileColors[idx] = cloneColor(patch.color);
      if (areaTiles) areaTiles[idx] = patch.area;
    }
  } else if (hasAutoAreas && areaTiles) {
    // Legacy fallback for polluted layouts saved without `autoRoomOverlay`:
    // clear each auto-area's interior tiles and its 1-tile perimeter wall/doorway.
    const boxes = new Map<
      string,
      { minCol: number; minRow: number; maxCol: number; maxRow: number }
    >();
    for (let r = 0; r < rows; r++) {
      const rowOffset = r * cols;
      for (let c = 0; c < cols; c++) {
        const label = areaTiles[rowOffset + c];
        if (!label || !autoAreaLabels.has(label)) continue;
        let box = boxes.get(label);
        if (!box) {
          box = { minCol: c, minRow: r, maxCol: c, maxRow: r };
          boxes.set(label, box);
        } else {
          if (c < box.minCol) box.minCol = c;
          if (r < box.minRow) box.minRow = r;
          if (c > box.maxCol) box.maxCol = c;
          if (r > box.maxRow) box.maxRow = r;
        }
      }
    }

    for (const box of boxes.values()) {
      const minC = Math.max(0, box.minCol - 1);
      const maxC = Math.min(cols - 1, box.maxCol + 1);
      const minR = Math.max(0, box.minRow - 1);
      const maxR = Math.min(rows - 1, box.maxRow + 1);
      for (let r = minR; r <= maxR; r++) {
        const rowOffset = r * cols;
        for (let c = minC; c <= maxC; c++) {
          const idx = rowOffset + c;
          const label = areaTiles[idx];
          if (label === null || autoAreaLabels.has(label)) {
            clearTile(idx);
          }
        }
      }
    }
  }

  if (areaTiles && autoAreaLabels.size > 0) {
    for (let i = 0; i < areaTiles.length; i++) {
      const label = areaTiles[i];
      if (label && autoAreaLabels.has(label)) {
        areaTiles[i] = null;
      }
    }
  }

  const areas = layout.areas
    ? sourceAreas
        .filter((a) => !a.autoGenerated)
        .map((a) => ({
          ...a,
          ...(a.roomSign ? { roomSign: { ...a.roomSign } } : {}),
        }))
    : undefined;
  const furniture = layout.furniture
    .filter((f) => !f.uid.startsWith(AUTO_ROOM_FURNITURE_PREFIX))
    .map((f) => ({
      ...f,
      ...(f.color ? { color: { ...f.color } } : {}),
    }));

  let targetCols = cols;
  let targetRows = rows;
  if (overlay || hasAutoAreas) {
    let maxCol = -1;
    let maxRow = -1;
    for (let r = 0; r < rows; r++) {
      const rowOffset = r * cols;
      for (let c = 0; c < cols; c++) {
        if (tiles[rowOffset + c] !== TileType.VOID) {
          if (c > maxCol) maxCol = c;
          if (r > maxRow) maxRow = r;
        }
      }
    }
    for (const item of furniture) {
      if (item.col > maxCol) maxCol = item.col;
      if (item.row > maxRow) maxRow = item.row;
    }
    for (const area of areas ?? []) {
      if (area.roomSign) {
        if (area.roomSign.col > maxCol) maxCol = area.roomSign.col;
        if (area.roomSign.row > maxRow) maxRow = area.roomSign.row;
      }
    }

    if (overlay) {
      targetCols = Math.min(cols, Math.max(1, overlay.baseCols, maxCol + 1));
      targetRows = Math.min(rows, Math.max(1, overlay.baseRows, maxRow + 1));
    } else if (maxCol >= 0 && maxRow >= 0) {
      targetCols = Math.min(cols, Math.max(1, maxCol + 1));
      targetRows = Math.min(rows, Math.max(1, maxRow + 1));
    }
  }

  let finalTiles = tiles;
  let finalTileColors = tileColors;
  let finalAreaTiles = areaTiles;
  let finalCarpetTiles = carpetTiles;
  if (targetCols !== cols || targetRows !== rows) {
    const newSize = targetCols * targetRows;
    finalTiles = new Array<TileTypeVal>(newSize);
    finalTileColors = tileColors ? new Array<ColorValue | null>(newSize) : undefined;
    finalAreaTiles = areaTiles ? new Array<string | null>(newSize) : undefined;
    finalCarpetTiles = carpetTiles ? new Array<CarpetTile | null>(newSize) : undefined;
    for (let r = 0; r < targetRows; r++) {
      const oldRow = r * cols;
      const newRow = r * targetCols;
      for (let c = 0; c < targetCols; c++) {
        const oldIdx = oldRow + c;
        const newIdx = newRow + c;
        finalTiles[newIdx] = tiles[oldIdx];
        if (finalTileColors && tileColors) finalTileColors[newIdx] = tileColors[oldIdx];
        if (finalAreaTiles && areaTiles) finalAreaTiles[newIdx] = areaTiles[oldIdx];
        if (finalCarpetTiles && carpetTiles) finalCarpetTiles[newIdx] = carpetTiles[oldIdx];
      }
    }
  }

  const stripped: OfficeLayout = {
    ...layout,
    cols: targetCols,
    rows: targetRows,
    tiles: finalTiles,
    furniture,
    ...(finalTileColors ? { tileColors: finalTileColors } : {}),
    ...(areas ? { areas } : {}),
    ...(finalAreaTiles ? { areaTiles: finalAreaTiles } : {}),
    ...(finalCarpetTiles ? { carpetTiles: finalCarpetTiles } : {}),
    ...(layout.pets ? { pets: layout.pets.map((p) => ({ ...p })) } : {}),
  };
  delete stripped.autoRoomOverlay;
  return stripped;
}

function boundsFromMetrics(metrics: AreaMetrics): RoomRect {
  return {
    col: metrics.minCol,
    row: metrics.minRow,
    cols: metrics.maxCol - metrics.minCol + 1,
    rows: metrics.maxRow - metrics.minRow + 1,
  };
}

function createWorkingGrid(
  baseLayout: OfficeLayout,
  lookup: (type: string) => FurnitureFootprint | undefined,
): WorkingGrid {
  const cols = baseLayout.cols;
  const rows = baseLayout.rows;
  const size = cols * rows;

  const tiles = baseLayout.tiles.slice();
  const baseColors = baseLayout.tileColors;
  const tileColors: Array<ColorValue | null> = new Array(size);
  for (let i = 0; i < size; i++) {
    tileColors[i] = baseColors ? cloneColor(baseColors[i]) : null;
  }

  const baseAreaTiles = baseLayout.areaTiles;
  const areaTiles: Array<string | null> = new Array(size);
  for (let i = 0; i < size; i++) {
    areaTiles[i] = baseAreaTiles ? (baseAreaTiles[i] ?? null) : null;
  }

  const carpetTiles = baseLayout.carpetTiles
    ? baseLayout.carpetTiles.map(cloneCarpetTile)
    : undefined;

  const areas: AreaDefinition[] = (baseLayout.areas ?? []).map((a) => ({
    ...a,
    ...(a.roomSign ? { roomSign: { ...a.roomSign } } : {}),
  }));
  const furniture: PlacedFurniture[] = baseLayout.furniture.map((f) => ({
    ...f,
    ...(f.color ? { color: { ...f.color } } : {}),
  }));

  const occupancy = new OccupancyIndex();
  for (let r = 0; r < rows && r < MAX_ROWS; r++) {
    const srcRow = r * cols;
    const dstRow = r * MAX_COLS;
    for (let c = 0; c < cols && c < MAX_COLS; c++) {
      if (tiles[srcRow + c] !== TileType.VOID) {
        occupancy.reserved[dstRow + c] = 1;
      }
    }
  }

  const occStride = Math.max(MAX_COLS, cols);
  const occRows = Math.max(MAX_ROWS, rows);
  const occupiedByFurniture = new Uint8Array(occStride * occRows);
  for (const item of furniture) {
    const entry = lookup(item.type);
    const w = entry?.footprintW ?? 1;
    const h = entry?.footprintH ?? 1;
    for (let dr = 0; dr < h; dr++) {
      const r = item.row + dr;
      if (r < 0 || r >= occRows) continue;
      for (let dc = 0; dc < w; dc++) {
        const c = item.col + dc;
        if (c < 0 || c >= occStride) continue;
        occupiedByFurniture[r * occStride + c] = 1;
      }
    }
  }

  return {
    cols,
    rows,
    tiles,
    tileColors,
    areaTiles,
    carpetTiles,
    areas,
    furniture,
    occupancy,
    occStride,
    occRows,
    occupiedByFurniture,
    overlayRects: [],
    overlayPatchedTiles: [],
    patchedTileKeys: new Set<number>(),
  };
}

/** Expand the grid right and/or down (capped at MAX_COLS x MAX_ROWS) without shifting existing tiles. */
function ensureGridSize(grid: WorkingGrid, targetCols: number, targetRows: number): void {
  const newCols = Math.min(MAX_COLS, Math.max(grid.cols, targetCols));
  const newRows = Math.min(MAX_ROWS, Math.max(grid.rows, targetRows));
  if (newCols === grid.cols && newRows === grid.rows) return;

  const newSize = newCols * newRows;
  const newTiles: TileTypeVal[] = new Array(newSize).fill(TileType.VOID as TileTypeVal);
  const newColors: Array<ColorValue | null> = new Array(newSize).fill(null);
  const newAreaTiles: Array<string | null> = new Array(newSize).fill(null);
  const newCarpets = grid.carpetTiles
    ? new Array<CarpetTile | null>(newSize).fill(null)
    : undefined;

  for (let r = 0; r < grid.rows; r++) {
    for (let c = 0; c < grid.cols; c++) {
      const oldIdx = r * grid.cols + c;
      const newIdx = r * newCols + c;
      newTiles[newIdx] = grid.tiles[oldIdx];
      newColors[newIdx] = grid.tileColors[oldIdx];
      newAreaTiles[newIdx] = grid.areaTiles[oldIdx];
      if (newCarpets && grid.carpetTiles) {
        newCarpets[newIdx] = grid.carpetTiles[oldIdx];
      }
    }
  }

  grid.cols = newCols;
  grid.rows = newRows;
  grid.tiles = newTiles;
  grid.tileColors = newColors;
  grid.areaTiles = newAreaTiles;
  if (newCarpets) grid.carpetTiles = newCarpets;
}

function setGridTile(
  grid: WorkingGrid,
  col: number,
  row: number,
  tileType: TileTypeVal,
  color: ColorValue | null,
  areaLabel: string | null,
): void {
  if (col < 0 || col >= grid.cols || row < 0 || row >= grid.rows) return;
  const idx = row * grid.cols + col;
  grid.tiles[idx] = tileType;
  grid.tileColors[idx] = color ? { ...color } : null;
  grid.areaTiles[idx] = areaLabel;
}

/** Analyze hand-painted Area floor metrics in a single pass over `baseLayout`. */
function analyzeBaseHandAreas(
  baseLayout: OfficeLayout,
  baseAutoAreaLabels: ReadonlySet<string>,
): Map<string, AreaMetrics> {
  const metricsByLabel = new Map<string, AreaMetrics>();
  const { cols, rows, tiles, areaTiles } = baseLayout;
  if (!areaTiles) return metricsByLabel;

  for (let r = 0; r < rows; r++) {
    const rowOffset = r * cols;
    for (let c = 0; c < cols; c++) {
      const idx = rowOffset + c;
      const label = areaTiles[idx];
      if (!label || baseAutoAreaLabels.has(label) || !isFloorVal(tiles[idx])) continue;
      let m = metricsByLabel.get(label);
      if (!m) {
        m = { minCol: c, minRow: r, maxCol: c, maxRow: r, floorTileCount: 1 };
        metricsByLabel.set(label, m);
      } else {
        m.floorTileCount++;
        if (c < m.minCol) m.minCol = c;
        if (r < m.minRow) m.minRow = r;
        if (c > m.maxCol) m.maxCol = c;
        if (r > m.maxRow) m.maxRow = r;
      }
    }
  }

  return metricsByLabel;
}

/** Collect hand-placed seats per hand Area once via shared `layoutToSeats`. */
function collectHandAreaSeats(
  baseLayout: OfficeLayout,
  baseAutoAreaLabels: ReadonlySet<string>,
  lookup: (type: string) => FurnitureFootprint | undefined,
): Map<string, SeatInfo[]> {
  const seatsByArea = new Map<string, SeatInfo[]>();
  const { cols, rows, tiles, areaTiles, furniture } = baseLayout;
  if (!areaTiles || furniture.length === 0) return seatsByArea;

  const allSeats = layoutToSeats(furniture, lookup);
  for (const seat of allSeats.values()) {
    if (seat.seatCol < 0 || seat.seatCol >= cols || seat.seatRow < 0 || seat.seatRow >= rows) {
      continue;
    }
    const idx = seat.seatRow * cols + seat.seatCol;
    if (!isFloorVal(tiles[idx])) continue;
    const label = areaTiles[idx];
    if (!label || baseAutoAreaLabels.has(label)) continue;

    let bucket = seatsByArea.get(label);
    if (!bucket) {
      bucket = [];
      seatsByArea.set(label, bucket);
    }
    bucket.push({ uid: seat.uid, col: seat.seatCol, row: seat.seatRow });
  }

  for (const bucket of seatsByArea.values()) {
    bucket.sort((a, b) => a.row - b.row || a.col - b.col || compareStrings(a.uid, b.uid));
  }

  return seatsByArea;
}

/** Check whether a 2x3 workstation fits cleanly inside `areaLabel` floor tiles. */
function canPlaceWorkstationAt(
  grid: WorkingGrid,
  areaLabel: string,
  col: number,
  row: number,
): boolean {
  if (
    col < 0 ||
    row < 0 ||
    col + WORKSTATION_WIDTH > grid.cols ||
    row + WORKSTATION_HEIGHT > grid.rows
  ) {
    return false;
  }
  for (let dr = 0; dr < WORKSTATION_HEIGHT; dr++) {
    const r = row + dr;
    const gridRow = r * grid.cols;
    const occRow = r * grid.occStride;
    for (let dc = 0; dc < WORKSTATION_WIDTH; dc++) {
      const c = col + dc;
      const idx = gridRow + c;
      if (!isFloorVal(grid.tiles[idx])) return false;
      if (grid.areaTiles[idx] !== areaLabel) return false;
      if (grid.occupiedByFurniture[occRow + c] !== 0) return false;
    }
  }
  return true;
}

/** Place up to `neededCount` workstations onto empty floor tiles tagged with `areaLabel` inside `searchBounds`. */
function placeDesksInArea(
  grid: WorkingGrid,
  areaLabel: string,
  roomKey: string,
  neededCount: number,
  startIndex: number,
  searchBounds: RoomRect,
): { seats: SeatInfo[]; placedCount: number } {
  const seats: SeatInfo[] = [];
  if (neededCount <= 0) return { seats, placedCount: 0 };

  const minRow = Math.max(0, searchBounds.row);
  const maxRow = Math.min(grid.rows, searchBounds.row + searchBounds.rows) - WORKSTATION_HEIGHT;
  const minCol = Math.max(0, searchBounds.col);
  const maxCol = Math.min(grid.cols, searchBounds.col + searchBounds.cols) - WORKSTATION_WIDTH;
  if (maxRow < minRow || maxCol < minCol) return { seats, placedCount: 0 };

  let nextIdx = startIndex;
  for (let r = minRow; r <= maxRow && seats.length < neededCount; r++) {
    for (let c = minCol; c <= maxCol && seats.length < neededCount; c++) {
      if (!canPlaceWorkstationAt(grid, areaLabel, c, r)) continue;

      for (let dr = 0; dr < WORKSTATION_HEIGHT; dr++) {
        const occRow = (r + dr) * grid.occStride;
        for (let dc = 0; dc < WORKSTATION_WIDTH; dc++) {
          grid.occupiedByFurniture[occRow + c + dc] = 1;
        }
      }

      const deskIndex = nextIdx++;
      const chairUid = `${AUTO_ROOM_FURNITURE_PREFIX}${roomKey}:chair:${deskIndex}`;
      grid.furniture.push(
        {
          uid: `${AUTO_ROOM_FURNITURE_PREFIX}${roomKey}:desk:${deskIndex}`,
          type: ROOM_DESK_TYPE,
          col: c,
          row: r,
        },
        {
          uid: `${AUTO_ROOM_FURNITURE_PREFIX}${roomKey}:pc:${deskIndex}`,
          type: ROOM_PC_TYPE,
          col: c,
          row: r,
        },
        {
          uid: chairUid,
          type: ROOM_CHAIR_TYPE,
          col: c,
          row: r + 2,
        },
      );
      seats.push({ uid: chairUid, col: c, row: r + 2 });
    }
  }

  return { seats, placedCount: seats.length };
}

/** Choose a balanced (deskCols, deskRows) capacity for `minDesks`, clamped to 64x64 outer bounds. */
function computeOpenDeskGrid(minDesks: number): { deskCols: number; deskRows: number } {
  let deskCols = INITIAL_DESK_COLS;
  let deskRows = INITIAL_DESK_ROWS;

  while (deskCols * deskRows < minDesks) {
    const outerW = deskCols * WORKSTATION_WIDTH + 3;
    const outerH = deskRows * WORKSTATION_HEIGHT + 3;
    const canGrowW = outerW + WORKSTATION_WIDTH <= MAX_COLS;
    const canGrowH = outerH + WORKSTATION_HEIGHT <= MAX_ROWS;
    if (!canGrowW && !canGrowH) break;
    if (canGrowW && (!canGrowH || outerW <= outerH)) {
      deskCols++;
    } else {
      deskRows++;
    }
  }

  return { deskCols, deskRows };
}

function outerSizeForDeskGrid(
  deskCols: number,
  deskRows: number,
): { outerW: number; outerH: number } {
  // +1 interior aisle column (right) and +1 aisle row (bottom), plus 2 outer wall tiles each axis.
  return {
    outerW: deskCols * WORKSTATION_WIDTH + 3,
    outerH: deskRows * WORKSTATION_HEIGHT + 3,
  };
}

/** Shelf packing starts immediately below the existing building, with one corridor tile. */
function findRoomPosition(
  grid: WorkingGrid,
  w: number,
  h: number,
): { col: number; row: number } | null {
  const pack = grid.packing;
  if (pack) {
    if (pack.col + w > MAX_COLS) {
      pack.col = pack.startCol;
      pack.row += pack.height + 1;
      pack.height = 0;
    }
    if (grid.occupancy.isRectFree(pack.col, pack.row, w, h)) {
      const pos = { col: pack.col, row: pack.row };
      pack.col += w + 1;
      pack.height = Math.max(pack.height, h);
      return pos;
    }
  }
  return grid.occupancy.findFreeRect(w, h, ROOM_GAP_TILES) ?? grid.occupancy.findFreeRect(w, h, 0);
}

/** Join open room doors to the building through the one-tile gaps, avoiding furniture. */
function connectRoomDoors(grid: WorkingGrid, rooms: ProjectRoom[], base: OfficeLayout): void {
  const doorFloor = officeTone(base).floor;
  const generated = new Set(rooms.filter((r) => !r.hasHandArea).map((r) => r.areaLabel));
  const connected = new Set<number>();
  for (let r = 0; r < base.rows; r++)
    for (let c = 0; c < base.cols; c++) {
      const i = r * grid.cols + c;
      if (
        isFloorVal(base.tiles[r * base.cols + c]) &&
        !grid.occupiedByFurniture[r * grid.occStride + c]
      )
        connected.add(i);
    }
  for (const room of rooms) {
    const b = room.bounds;
    if (!b || room.folded || room.hasHandArea) continue;
    const start = b.row * grid.cols + b.col + b.cols - 2;
    const queue = [start];
    const parents = new Map<number, number>([[start, -1]]);
    let goal = -1;
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q];
      if (connected.has(i)) {
        goal = i;
        break;
      }
      const col = i % grid.cols,
        row = Math.floor(i / grid.cols);
      for (const [c, r] of [
        [col, row - 1],
        [col - 1, row],
        [col + 1, row],
        [col, row + 1],
      ]) {
        if (c < 0 || r < 0 || c >= grid.cols || r >= grid.rows) continue;
        const n = r * grid.cols + c;
        if (parents.has(n) || grid.occupiedByFurniture[r * grid.occStride + c]) continue;
        // Keep generated walls and rooms intact. A base perimeter wall may become a door.
        if (
          grid.tiles[n] === TileType.WALL &&
          !(c < base.cols && r < base.rows && base.tiles[r * base.cols + c] === TileType.WALL)
        )
          continue;
        if (generated.has(grid.areaTiles[n] ?? '')) continue;
        parents.set(n, i);
        queue.push(n);
      }
    }
    for (let i = goal; i !== -1; i = parents.get(i) ?? -1) {
      if (!isFloorVal(grid.tiles[i])) {
        const c = i % grid.cols;
        const r = Math.floor(i / grid.cols);
        const key = r * grid.occStride + c;
        if (!grid.patchedTileKeys.has(key)) {
          grid.patchedTileKeys.add(key);
          const inBase = c < base.cols && r < base.rows;
          const baseIdx = r * base.cols + c;
          grid.overlayPatchedTiles.push({
            col: c,
            row: r,
            tile: inBase ? base.tiles[baseIdx] : TileType.VOID,
            color: inBase && base.tileColors ? cloneColor(base.tileColors[baseIdx]) : null,
            area: inBase && base.areaTiles ? (base.areaTiles[baseIdx] ?? null) : null,
          });
        }
        setGridTile(grid, c, r, TileType.FLOOR_2, doorFloor, null);
      }
      connected.add(i);
    }
  }
}

/** Find and place an open walled auto-room, shrinking desk capacity if needed to fit 64x64. */
function placeOpenAutoRoom(
  grid: WorkingGrid,
  areaLabel: string,
  neededDesks: number,
): { rect: RoomRect } | null {
  const minSize = outerSizeForDeskGrid(1, 1);
  if (!grid.occupancy.canFit(minSize.outerW, minSize.outerH, 0)) {
    return null;
  }

  let { deskCols, deskRows } = computeOpenDeskGrid(Math.max(1, neededDesks));

  while (deskCols >= 1 && deskRows >= 1) {
    const { outerW, outerH } = outerSizeForDeskGrid(deskCols, deskRows);
    const pos = findRoomPosition(grid, outerW, outerH);
    if (pos) {
      ensureGridSize(grid, pos.col + outerW, pos.row + outerH);
      const doorCol = pos.col + outerW - 2;
      const doorRow = grid.packing ? pos.row : pos.row + outerH - 1;

      for (let dr = 0; dr < outerH; dr++) {
        for (let dc = 0; dc < outerW; dc++) {
          const c = pos.col + dc;
          const r = pos.row + dr;
          const isBorder = dc === 0 || dc === outerW - 1 || dr === 0 || dr === outerH - 1;
          if (c === doorCol && r === doorRow) {
            // Open doorway on the bottom wall aligned with the right interior aisle.
            setGridTile(grid, c, r, TileType.FLOOR_1, DEFAULT_FLOOR_COLOR, null);
          } else if (isBorder) {
            setGridTile(grid, c, r, TileType.WALL, DEFAULT_WALL_COLOR, null);
          } else {
            setGridTile(grid, c, r, TileType.FLOOR_1, DEFAULT_FLOOR_COLOR, areaLabel);
          }
        }
      }

      grid.occupancy.reserve(pos.col, pos.row, outerW, outerH, 0);
      const rect = { col: pos.col, row: pos.row, cols: outerW, rows: outerH };
      grid.overlayRects.push(rect);
      return { rect };
    }

    if (deskCols === 1 && deskRows === 1) break;
    if (deskCols >= deskRows && deskCols > 1) {
      deskCols--;
    } else {
      deskRows--;
    }
  }

  return null;
}

/** Find and place a small 3x3 shut-door folded room. */
function placeFoldedAutoRoom(grid: WorkingGrid, areaLabel: string): { rect: RoomRect } | null {
  const pos = findRoomPosition(grid, FOLDED_OUTER_SIZE, FOLDED_OUTER_SIZE);
  if (!pos) return null;

  ensureGridSize(grid, pos.col + FOLDED_OUTER_SIZE, pos.row + FOLDED_OUTER_SIZE);
  for (let dr = 0; dr < FOLDED_OUTER_SIZE; dr++) {
    for (let dc = 0; dc < FOLDED_OUTER_SIZE; dc++) {
      const c = pos.col + dc;
      const r = pos.row + dr;
      const isCenter = dc === 1 && dr === 1;
      if (isCenter) {
        setGridTile(grid, c, r, TileType.FLOOR_1, DEFAULT_FLOOR_COLOR, areaLabel);
      } else {
        setGridTile(grid, c, r, TileType.WALL, DEFAULT_WALL_COLOR, null);
      }
    }
  }

  grid.occupancy.reserve(pos.col, pos.row, FOLDED_OUTER_SIZE, FOLDED_OUTER_SIZE, 0);
  const rect = {
    col: pos.col,
    row: pos.row,
    cols: FOLDED_OUTER_SIZE,
    rows: FOLDED_OUTER_SIZE,
  };
  grid.overlayRects.push(rect);
  return { rect };
}

/** Grow an existing hand-painted area with extra floor tiles when it overflows. */
function growHandArea(
  grid: WorkingGrid,
  areaLabel: string,
  metrics: AreaMetrics,
  neededAdditionalDesks: number,
): boolean {
  if (!grid.occupancy.canFit(WORKSTATION_WIDTH, WORKSTATION_HEIGHT, 0)) {
    return false;
  }

  const handBounds = boundsFromMetrics(metrics);
  let extCols = Math.ceil(Math.sqrt(neededAdditionalDesks));
  let extRows = Math.ceil(neededAdditionalDesks / extCols);

  const paintExtension = (col: number, row: number, extW: number, extH: number): void => {
    ensureGridSize(grid, col + extW, row + extH);
    for (let dr = 0; dr < extH; dr++) {
      for (let dc = 0; dc < extW; dc++) {
        setGridTile(grid, col + dc, row + dr, TileType.FLOOR_1, DEFAULT_FLOOR_COLOR, areaLabel);
      }
    }
    grid.occupancy.reserve(col, row, extW, extH, 0);
    grid.overlayRects.push({ col, row, cols: extW, rows: extH });
    metrics.floorTileCount += extW * extH;
    if (col < metrics.minCol) metrics.minCol = col;
    if (row < metrics.minRow) metrics.minRow = row;
    if (col + extW - 1 > metrics.maxCol) metrics.maxCol = col + extW - 1;
    if (row + extH - 1 > metrics.maxRow) metrics.maxRow = row + extH - 1;
  };

  while (extCols >= 1 && extRows >= 1) {
    const extW = extCols * WORKSTATION_WIDTH;
    const extH = extRows * WORKSTATION_HEIGHT;

    if (grid.occupancy.canFit(extW, extH, 0)) {
      // Prefer extending immediately adjacent to the existing hand-painted area.
      const adjacentCandidates = [
        { col: handBounds.col + handBounds.cols, row: handBounds.row },
        { col: handBounds.col, row: handBounds.row + handBounds.rows },
      ];
      for (const cand of adjacentCandidates) {
        if (grid.occupancy.isRectFree(cand.col, cand.row, extW, extH)) {
          paintExtension(cand.col, cand.row, extW, extH);
          return true;
        }
      }

      const free =
        grid.occupancy.findFreeRect(extW, extH, ROOM_GAP_TILES) ??
        grid.occupancy.findFreeRect(extW, extH, 0);
      if (free) {
        paintExtension(free.col, free.row, extW, extH);
        return true;
      }
    }

    if (extCols === 1 && extRows === 1) break;
    if (extCols >= extRows && extCols > 1) {
      extCols--;
    } else {
      extRows--;
    }
  }

  return false;
}

/** Allocate globally unique Area labels across all project buckets and existing base Areas. */
function allocateAreaLabels(
  sortedBuckets: readonly ProjectBucket[],
  baseAutoAreaLabels: ReadonlySet<string>,
  baseHandAreaDefLabels: ReadonlySet<string>,
  handAreaMetrics: ReadonlyMap<string, AreaMetrics>,
): {
  assignedLabel: Map<string, string>;
  matchedHandArea: Map<string, boolean>;
} {
  const nameCounts = new Map<string, number>();
  for (const bucket of sortedBuckets) {
    nameCounts.set(bucket.projectName, (nameCounts.get(bucket.projectName) ?? 0) + 1);
  }

  const assignedLabel = new Map<string, string>();
  const matchedHandArea = new Map<string, boolean>();
  const usedLabels = new Set<string>(baseAutoAreaLabels);

  // Reserve un-tiled hand Area definitions so generated labels never collide with them.
  for (const label of baseHandAreaDefLabels) {
    if (!handAreaMetrics.has(label)) {
      usedLabels.add(label);
    }
  }

  // Pass 1: assign literal projectName when unique across projects and not reserved.
  for (const bucket of sortedBuckets) {
    if ((nameCounts.get(bucket.projectName) ?? 0) === 1 && !usedLabels.has(bucket.projectName)) {
      assignedLabel.set(bucket.projectId, bucket.projectName);
      matchedHandArea.set(bucket.projectId, handAreaMetrics.has(bucket.projectName));
      usedLabels.add(bucket.projectName);
    }
  }

  // Reserve all hand-painted Area labels before disambiguating remaining projects.
  for (const label of handAreaMetrics.keys()) {
    usedLabels.add(label);
  }

  // Pass 2: assign globally unique disambiguated labels for duplicate or colliding names.
  for (const bucket of sortedBuckets) {
    if (assignedLabel.has(bucket.projectId)) continue;
    const base = `${bucket.projectName} (${bucket.projectId})`;
    let candidate = base;
    let suffix = 2;
    while (usedLabels.has(candidate)) {
      candidate = `${base} #${suffix++}`;
    }
    assignedLabel.set(bucket.projectId, candidate);
    matchedHandArea.set(bucket.projectId, false);
    usedLabels.add(candidate);
  }

  return { assignedLabel, matchedHandArea };
}

function computeRoomQuietTiming(
  bucket: ProjectBucket,
  prev: RoomMemory | undefined,
  now: number,
  foldAfterMs: number,
): {
  quietSince: number | null;
  folded: boolean;
  lastActiveAt: number | null;
} {
  if (bucket.activeAgents.length > 0) {
    return { quietSince: null, folded: false, lastActiveAt: now };
  }

  const lastActiveAt = prev?.lastActiveAt ?? null;

  // Continuously quiet across inactive-to-inactive transitions or agent removals.
  if (prev && prev.quietSince !== null) {
    const quietSince = prev.quietSince;
    return { quietSince, folded: now - quietSince >= foldAfterMs, lastActiveAt };
  }

  // Last active agent(s) just left (switch, done/idle transition, or removal).
  if (prev && prev.quietSince === null) {
    const prevActiveIds = prev.activeAgentIds ?? [];
    let quietSince: number;
    if (prevActiveIds.length === 0) {
      quietSince = now;
    } else {
      const inactiveById = new Map<string, RoomAgent>();
      for (const inactive of bucket.inactiveAgents) {
        inactiveById.set(inactive.id, inactive);
      }
      let departedAt = -Infinity;
      for (const prevId of prevActiveIds) {
        const inactive = inactiveById.get(prevId);
        const agentDepartedAt = inactive
          ? prev.lastActiveAt != null
            ? Math.max(inactive.stateStartedAt, prev.lastActiveAt)
            : inactive.stateStartedAt
          : now;
        if (agentDepartedAt > departedAt) {
          departedAt = agentDepartedAt;
        }
      }
      quietSince = departedAt === -Infinity ? now : departedAt;
    }
    return { quietSince, folded: now - quietSince >= foldAfterMs, lastActiveAt };
  }

  // First time seeing this project and it has no active agents.
  let latestInactiveAt: number | null = null;
  for (const inactive of bucket.inactiveAgents) {
    if (latestInactiveAt === null || inactive.stateStartedAt > latestInactiveAt) {
      latestInactiveAt = inactive.stateStartedAt;
    }
  }
  const quietSince = latestInactiveAt ?? now;
  return { quietSince, folded: now - quietSince >= foldAfterMs, lastActiveAt };
}

/**
 * Compute the office's project rooms, Area definitions, automatic workstations,
 * folding state, and deterministic seat assignments from the current agent list.
 *
 * Pure and deterministic: never reads `Date.now()` or mutable engine globals,
 * never mutates inputs, and leaves hand-edited tiles, furniture, carpets, pets,
 * and areas untouched.
 */
export function planOfficeRooms(input: PlanRoomsInput): PlanRoomsResult {
  const { agents, now, previousState, options } = input;
  const baseLayout = stripAutoGeneratedRooms(input.baseLayout);
  const tone = officeTone(baseLayout);
  const foldAfterMs = options?.foldAfterMs ?? ROOM_FOLD_AFTER_MS;
  const customMetadata = options?.furnitureMetadata;
  const customLookup = options?.catalogLookup;
  const lookup = (type: string): FurnitureFootprint | undefined => {
    if (customLookup) {
      const resolved = customLookup(type);
      if (resolved !== undefined) return resolved;
    }
    if (customMetadata && Object.hasOwn(customMetadata, type)) {
      const resolved = customMetadata[type];
      if (resolved !== undefined) return resolved;
    }
    return Object.hasOwn(DEFAULT_WORKSTATION_FOOTPRINTS, type)
      ? DEFAULT_WORKSTATION_FOOTPRINTS[type]
      : undefined;
  };

  const baseAutoAreaLabels = new Set<string>();
  const baseHandAreaDefLabels = new Set<string>();
  for (const area of baseLayout.areas ?? []) {
    if (area.autoGenerated) {
      baseAutoAreaLabels.add(area.label);
    } else {
      baseHandAreaDefLabels.add(area.label);
    }
  }

  const handAreaMetrics = analyzeBaseHandAreas(baseLayout, baseAutoAreaLabels);
  const handAreaSeats = collectHandAreaSeats(baseLayout, baseAutoAreaLabels, lookup);
  const grid = createWorkingGrid(baseLayout, lookup);
  if (options?.connectedRooms) {
    let minCol = MAX_COLS,
      maxRow = -1;
    for (let r = 0; r < baseLayout.rows; r++)
      for (let c = 0; c < baseLayout.cols; c++) {
        if (baseLayout.tiles[r * baseLayout.cols + c] !== TileType.VOID) {
          minCol = Math.min(minCol, c);
          maxRow = Math.max(maxRow, r);
        }
      }
    const startCol = minCol === MAX_COLS ? 0 : minCol;
    grid.packing = { startCol, col: startCol, row: maxRow + 2, height: 0 };
  }

  // Deduplicate agents by id deterministically (if duplicate id appears, keep sorted-last state).
  const byAgentId = new Map<string, RoomAgent>();
  for (const agent of agents) {
    byAgentId.set(agent.id, agent);
  }
  const uniqueAgents = Array.from(byAgentId.values()).sort((a, b) => compareStrings(a.id, b.id));

  const previousRooms = new Map<string, RoomMemory>(
    previousState ? Object.entries(previousState.rooms) : [],
  );

  // Collect projects from live agents and previous room memory.
  const buckets = new Map<string, ProjectBucket>();
  for (const mem of previousRooms.values()) {
    buckets.set(mem.projectId, {
      projectId: mem.projectId,
      projectName: mem.projectName,
      activeAgents: [],
      inactiveAgents: [],
    });
  }

  for (const agent of uniqueAgents) {
    let bucket = buckets.get(agent.projectId);
    if (!bucket) {
      bucket = {
        projectId: agent.projectId,
        projectName: agent.projectName || agent.projectId,
        activeAgents: [],
        inactiveAgents: [],
      };
      buckets.set(agent.projectId, bucket);
    } else if (
      agent.projectName &&
      (!bucket.projectName || bucket.projectName === bucket.projectId)
    ) {
      bucket.projectName = agent.projectName;
    }

    if (isAgentActive(agent.state)) {
      bucket.activeAgents.push(agent);
    } else {
      bucket.inactiveAgents.push(agent);
    }
  }

  const sortedBuckets = Array.from(buckets.values()).sort(
    (a, b) =>
      compareStrings(a.projectName, b.projectName) || compareStrings(a.projectId, b.projectId),
  );

  const { assignedLabel, matchedHandArea } = allocateAreaLabels(
    sortedBuckets,
    baseAutoAreaLabels,
    baseHandAreaDefLabels,
    handAreaMetrics,
  );

  const existingAreaColor = new Map<string, string>();
  for (const area of grid.areas) {
    existingAreaColor.set(area.label, area.color);
  }

  const rooms: ProjectRoom[] = [];
  const roomsByProjectId = new Map<string, ProjectRoom>();
  const seatAssignments: RoomSeatAssignment[] = [];
  const seatAssignmentsByAgentId = new Map<string, RoomSeatAssignment>();
  const unseatedAgentIds: string[] = [];
  const areaMappings = new Map<string, string[]>();
  const nextMemory = new Map<string, RoomMemory>();

  for (const bucket of sortedBuckets) {
    const areaLabel = assignedLabel.get(bucket.projectId)!;
    const hasHandArea = matchedHandArea.get(bucket.projectId) ?? false;

    const color =
      existingAreaColor.get(areaLabel) ??
      AREA_DEFAULT_COLORS[hashString(bucket.projectId) % AREA_DEFAULT_COLORS.length];

    if (!existingAreaColor.has(areaLabel)) {
      grid.areas.push(
        hasHandArea
          ? { label: areaLabel, color }
          : { label: areaLabel, color, autoGenerated: true, projectId: bucket.projectId },
      );
      existingAreaColor.set(areaLabel, color);
    }

    areaMappings.set(bucket.projectId, [areaLabel]);

    const timing = computeRoomQuietTiming(
      bucket,
      previousRooms.get(bucket.projectId),
      now,
      foldAfterMs,
    );

    const { quietSince, lastActiveAt } = timing;
    const folded =
      timing.folded &&
      !bucket.inactiveAgents.some(
        (a) => a.state === 'done' && now - a.stateStartedAt < (options?.doneLoungeMs ?? 0),
      );

    const activeAgentIds = bucket.activeAgents.map((a) => a.id);
    nextMemory.set(bucket.projectId, {
      projectId: bucket.projectId,
      projectName: bucket.projectName,
      quietSince,
      folded,
      activeAgentIds,
      lastActiveAt,
    });

    const roomKey = encodeURIComponent(bucket.projectId);
    const roomSeats: SeatInfo[] = [];
    let autoDeskCount = 0;
    let roomBounds: RoomRect | null = null;
    let finalFloorTileCount = 0;

    if (hasHandArea) {
      const metrics = handAreaMetrics.get(areaLabel)!;
      const handSeats = handAreaSeats.get(areaLabel) ?? [];
      roomSeats.push(...handSeats);

      if (!folded) {
        const neededAuto = Math.max(0, bucket.activeAgents.length - handSeats.length);
        if (neededAuto > 0) {
          const initial = placeDesksInArea(
            grid,
            areaLabel,
            roomKey,
            neededAuto,
            0,
            boundsFromMetrics(metrics),
          );
          roomSeats.push(...initial.seats);
          autoDeskCount += initial.placedCount;

          const remaining = neededAuto - initial.placedCount;
          if (remaining > 0) {
            const grew = growHandArea(grid, areaLabel, metrics, remaining);
            if (grew) {
              const extra = placeDesksInArea(
                grid,
                areaLabel,
                roomKey,
                remaining,
                autoDeskCount,
                boundsFromMetrics(metrics),
              );
              roomSeats.push(...extra.seats);
              autoDeskCount += extra.placedCount;
            }
          }
        }
      }
      roomBounds = boundsFromMetrics(metrics);
      finalFloorTileCount = metrics.floorTileCount;
    } else if (folded) {
      const placed = placeFoldedAutoRoom(grid, areaLabel);
      if (placed) {
        roomBounds = placed.rect;
        finalFloorTileCount = 1;
      }
    } else {
      const neededAuto = Math.max(1, bucket.activeAgents.length);
      const placed = placeOpenAutoRoom(grid, areaLabel, neededAuto);
      if (placed) {
        roomBounds = placed.rect;
        const interiorCols = placed.rect.cols - 2;
        const interiorRows = placed.rect.rows - 2;
        finalFloorTileCount = interiorCols * interiorRows;
        const result = placeDesksInArea(grid, areaLabel, roomKey, bucket.activeAgents.length, 0, {
          col: placed.rect.col + 1,
          row: placed.rect.row + 1,
          cols: interiorCols,
          rows: interiorRows,
        });
        roomSeats.push(...result.seats);
        autoDeskCount += result.placedCount;
      }
    }

    if (!hasHandArea && roomBounds) {
      const hash = hashString(bucket.projectId);
      const floorColor = { ...tone.floor, h: hash % 360, s: 22 + (hash % 18) };
      const wallColor = { ...tone.wall, h: (hash + 35) % 360 };
      for (let r = roomBounds.row; r < roomBounds.row + roomBounds.rows; r++) {
        for (let c = roomBounds.col; c < roomBounds.col + roomBounds.cols; c++) {
          const i = r * grid.cols + c;
          if (grid.tiles[i] === TileType.WALL) grid.tileColors[i] = { ...wallColor };
          else {
            grid.tiles[i] = (2 + (hash % 7)) as TileTypeVal;
            grid.tileColors[i] = { ...floorColor };
          }
        }
      }
      const area = grid.areas.find((a) => a.label === areaLabel)!;
      area.roomSign = {
        col: roomBounds.col + 1,
        row: roomBounds.row,
        name: bucket.projectName,
        width: Math.max(1, roomBounds.cols - 3),
      };
    }

    for (let i = 0; i < bucket.activeAgents.length; i++) {
      const agent = bucket.activeAgents[i];
      const seat = roomSeats[i];
      if (seat) {
        const assignment: RoomSeatAssignment = {
          agentId: agent.id,
          projectId: bucket.projectId,
          areaLabel,
          seatUid: seat.uid,
          seatCol: seat.col,
          seatRow: seat.row,
        };
        seatAssignments.push(assignment);
        seatAssignmentsByAgentId.set(agent.id, assignment);
      } else {
        unseatedAgentIds.push(agent.id);
      }
    }

    const room: ProjectRoom = {
      projectId: bucket.projectId,
      projectName: bucket.projectName,
      areaLabel,
      color,
      folded,
      doorShut: folded,
      quietSince,
      activeAgentIds,
      seatUids: roomSeats.map((s) => s.uid),
      autoDeskCount,
      floorTileCount: finalFloorTileCount,
      bounds: roomBounds,
      hasHandArea,
    };
    rooms.push(room);
    roomsByProjectId.set(bucket.projectId, room);
  }

  if (options?.connectedRooms) connectRoomDoors(grid, rooms, baseLayout);

  const hasOverlay =
    grid.overlayRects.length > 0 ||
    grid.overlayPatchedTiles.length > 0 ||
    grid.cols !== baseLayout.cols ||
    grid.rows !== baseLayout.rows;

  const layout: OfficeLayout = {
    ...baseLayout,
    cols: grid.cols,
    rows: grid.rows,
    tiles: grid.tiles,
    tileColors: grid.tileColors,
    furniture: grid.furniture,
    areas: grid.areas,
    areaTiles: grid.areaTiles,
    ...(grid.carpetTiles ? { carpetTiles: grid.carpetTiles } : {}),
    ...(baseLayout.pets ? { pets: baseLayout.pets.map((p) => ({ ...p })) } : {}),
    ...(hasOverlay
      ? {
          autoRoomOverlay: {
            baseCols: baseLayout.cols,
            baseRows: baseLayout.rows,
            rects: grid.overlayRects,
            patchedTiles: grid.overlayPatchedTiles,
          },
        }
      : {}),
  };
  if (!hasOverlay) {
    delete layout.autoRoomOverlay;
  }

  return {
    layout,
    rooms,
    roomsByProjectId: Object.fromEntries(roomsByProjectId),
    seatAssignments,
    seatAssignmentsByAgentId: Object.fromEntries(seatAssignmentsByAgentId),
    unseatedAgentIds,
    areaMappings: Object.fromEntries(areaMappings),
    state: { rooms: Object.fromEntries(nextMemory) },
  };
}
