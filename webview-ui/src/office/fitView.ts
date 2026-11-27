/**
 * Orca only: keep the whole used office in view while project rooms open and fold, until the person moves
 * the view themselves. Pure math plus a tiny state machine; the canvas loop feeds it each frame.
 */
import { mapOffset } from './projection.js';
import { TILE_SIZE, TileType } from './types.js';

export interface FitInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}
export interface FitInput {
  cols: number;
  rows: number;
  tiles: ArrayLike<number>;
  canvasWidth: number;
  canvasHeight: number;
  /** Device pixels kept clear for overlaid UI (toolbar, zoom buttons, agent list). */
  insets: FitInsets;
  minZoom: number;
  maxZoom: number;
}
export interface FitResult {
  zoom: number;
  panX: number;
  panY: number;
}

/** Bounding box of every non-VOID tile, or null for an empty map. */
export function usedBounds(
  cols: number,
  rows: number,
  tiles: ArrayLike<number>,
): { col: number; row: number; cols: number; rows: number } | null {
  let minC = Infinity;
  let minR = Infinity;
  let maxC = -1;
  let maxR = -1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (tiles[r * cols + c] === TileType.VOID) continue;
      if (c < minC) minC = c;
      if (c > maxC) maxC = c;
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
    }
  }
  if (maxC < 0) return null;
  return { col: minC, row: minR, cols: maxC - minC + 1, rows: maxR - minR + 1 };
}

/** Largest whole zoom (pixel art stays crisp) that fits the used area, centred in the free space. */
export function fitView(input: FitInput): FitResult | null {
  const { cols, rows, tiles, canvasWidth: w, canvasHeight: h, insets } = input;
  const bounds = usedBounds(cols, rows, tiles);
  const availW = w - insets.left - insets.right;
  const availH = h - insets.top - insets.bottom;
  if (!bounds || availW <= 0 || availH <= 0) return null;
  const fit = Math.floor(
    Math.min(availW / (bounds.cols * TILE_SIZE), availH / (bounds.rows * TILE_SIZE)),
  );
  const zoom = Math.max(input.minZoom, Math.min(input.maxZoom, fit));
  // Where the bounds' centre lands with no pan, versus the centre of the free space.
  const base = mapOffset(w, h, cols, rows, zoom, 0, 0);
  const centreX = base.offsetX + (bounds.col + bounds.cols / 2) * TILE_SIZE * zoom;
  const centreY = base.offsetY + (bounds.row + bounds.rows / 2) * TILE_SIZE * zoom;
  return {
    zoom,
    panX: Math.round(insets.left + availW / 2 - centreX),
    panY: Math.round(insets.top + availH / 2 - centreY),
  };
}

/**
 * Decides each frame whether to move the camera. It stops for good once the view differs from where it
 * last put it (the person zoomed, dragged or followed an agent); a new panel starts a new FitFollower.
 */
export class FitFollower {
  private last: FitResult | null = null;
  private stopped = false;

  get active(): boolean {
    return !this.stopped;
  }

  /** Returns the view to apply this frame, or null to leave the camera alone. */
  next(current: FitResult, target: FitResult | null): FitResult | null {
    if (this.stopped) return null;
    if (this.last) {
      // A zoom change asked for last frame may not have reached React yet; only pan is ours to compare then.
      const zoomPending = current.zoom !== this.last.zoom;
      const moved =
        Math.abs(current.panX - this.last.panX) > 0.5 ||
        Math.abs(current.panY - this.last.panY) > 0.5 ||
        (zoomPending && !this.pendingZoom(current.zoom));
      if (moved) {
        this.stopped = true;
        return null;
      }
    }
    if (!target) return null;
    if (
      this.last &&
      target.zoom === this.last.zoom &&
      target.panX === this.last.panX &&
      target.panY === this.last.panY
    )
      return null;
    this.previousZoom = this.last?.zoom ?? current.zoom;
    this.last = target;
    return target;
  }

  /** Camera stopped following us because of something other than the person (e.g. the intro). */
  reset(): void {
    this.last = null;
  }

  private previousZoom: number | null = null;
  private pendingZoom(zoom: number): boolean {
    return zoom === this.previousZoom;
  }
}
