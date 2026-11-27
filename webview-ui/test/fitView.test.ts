import { describe, expect, it } from 'vitest';

import { FitFollower, fitView, usedBounds } from '../src/office/fitView.js';
import { mapOffset } from '../src/office/projection.js';
import { TILE_SIZE, TileType } from '../src/office/types.js';

const V = TileType.VOID;
const F = 1;
/** A cols x rows void map with floor in the given rectangle. */
function map(cols: number, rows: number, col: number, row: number, w: number, h: number) {
  const tiles = new Array(cols * rows).fill(V);
  for (let r = row; r < row + h; r++) for (let c = col; c < col + w; c++) tiles[r * cols + c] = F;
  return tiles;
}
const insets = { top: 20, right: 140, bottom: 160, left: 100 };

describe('usedBounds', () => {
  it('finds the floor and ignores void', () => {
    expect(usedBounds(10, 8, map(10, 8, 2, 3, 4, 2))).toEqual({ col: 2, row: 3, cols: 4, rows: 2 });
    expect(usedBounds(3, 3, new Array(9).fill(V))).toBeNull();
  });
});

describe('fitView', () => {
  it('fits a grown office (rooms added below) fully inside the free space', () => {
    // 40x30 map; original office at the top, a project room far below it.
    const tiles = map(40, 30, 0, 0, 40, 30);
    const w = 1828;
    const h = 1864;
    const fit = fitView({
      cols: 40,
      rows: 30,
      tiles,
      canvasWidth: w,
      canvasHeight: h,
      insets,
      minZoom: 1,
      maxZoom: 4,
    })!;
    const { offsetX, offsetY } = mapOffset(w, h, 40, 30, fit.zoom, fit.panX, fit.panY);
    const right = offsetX + 40 * TILE_SIZE * fit.zoom;
    const bottom = offsetY + 30 * TILE_SIZE * fit.zoom;
    expect(offsetX).toBeGreaterThanOrEqual(insets.left);
    expect(offsetY).toBeGreaterThanOrEqual(insets.top);
    expect(right).toBeLessThanOrEqual(w - insets.right);
    expect(bottom).toBeLessThanOrEqual(h - insets.bottom);
    expect(fit.zoom).toBe(2);
  });
  it('centres on the used area, not on surrounding void', () => {
    const tiles = map(60, 60, 40, 40, 10, 10);
    const fit = fitView({
      cols: 60,
      rows: 60,
      tiles,
      canvasWidth: 1000,
      canvasHeight: 1000,
      insets,
      minZoom: 1,
      maxZoom: 3,
    })!;
    const { offsetX, offsetY } = mapOffset(1000, 1000, 60, 60, fit.zoom, fit.panX, fit.panY);
    const cx = offsetX + 45 * TILE_SIZE * fit.zoom;
    const cy = offsetY + 45 * TILE_SIZE * fit.zoom;
    expect(
      Math.abs(cx - (insets.left + (1000 - insets.left - insets.right) / 2)),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(cy - (insets.top + (1000 - insets.top - insets.bottom) / 2)),
    ).toBeLessThanOrEqual(1);
  });
  it('never zooms past the cap or below the minimum', () => {
    const small = fitView({
      cols: 4,
      rows: 4,
      tiles: map(4, 4, 0, 0, 4, 4),
      canvasWidth: 2000,
      canvasHeight: 2000,
      insets,
      minZoom: 1,
      maxZoom: 4,
    })!;
    expect(small.zoom).toBe(4);
    const huge = fitView({
      cols: 400,
      rows: 400,
      tiles: map(400, 400, 0, 0, 400, 400),
      canvasWidth: 500,
      canvasHeight: 500,
      insets,
      minZoom: 1,
      maxZoom: 4,
    })!;
    expect(huge.zoom).toBe(1);
  });
});

describe('FitFollower', () => {
  const a = { zoom: 2, panX: 10, panY: 20 };
  const b = { zoom: 2, panX: 10, panY: -300 };
  it('moves the camera when rooms change, and not when nothing changed', () => {
    const f = new FitFollower();
    expect(f.next({ zoom: 2, panX: 0, panY: 0 }, a)).toEqual(a);
    expect(f.next(a, a)).toBeNull();
    expect(f.next(a, b)).toEqual(b);
  });
  it('waits for a zoom it asked for without mistaking the delay for the person', () => {
    const f = new FitFollower();
    const zoomed = { zoom: 1, panX: 5, panY: 5 };
    expect(f.next({ zoom: 2, panX: 0, panY: 0 }, zoomed)).toEqual(zoomed);
    // React has not applied zoom 1 yet: same pan, old zoom.
    expect(f.next({ zoom: 2, panX: 5, panY: 5 }, zoomed)).toBeNull();
    expect(f.active).toBe(true);
    expect(f.next(zoomed, b)).toEqual(b);
  });
  it('stops for good once the person drags or zooms', () => {
    const f = new FitFollower();
    f.next({ zoom: 2, panX: 0, panY: 0 }, a);
    expect(f.next({ ...a, panX: a.panX + 40 }, b)).toBeNull();
    expect(f.active).toBe(false);
    expect(f.next(b, a)).toBeNull();
    const g = new FitFollower();
    g.next({ zoom: 2, panX: 0, panY: 0 }, a);
    expect(g.next({ ...a, zoom: 3 }, b)).toBeNull();
    expect(g.active).toBe(false);
  });
  it('refits after the intro camera without stopping', () => {
    const f = new FitFollower();
    f.next({ zoom: 2, panX: 0, panY: 0 }, a);
    f.reset();
    expect(f.next({ zoom: 2, panX: 999, panY: 999 }, a)).toEqual(a);
    expect(f.active).toBe(true);
  });
});
