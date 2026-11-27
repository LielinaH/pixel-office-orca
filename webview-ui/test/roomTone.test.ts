import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { test } from 'vitest';

import { officeTone, planOfficeRooms } from '../src/office/rooms/index.js';
import type { OfficeLayout } from '../src/office/types.js';
import { TileType } from '../src/office/types.js';

const base = JSON.parse(
  readFileSync(new URL('../public/assets/default-layout-1.json', import.meta.url), 'utf8'),
) as OfficeLayout;

test('new project rooms take the office tone (dark walls, matching floor), only the hue is their own', () => {
  const now = 100 * 3600_000;
  const agents = ['a', 'b'].map((id) => ({
    id,
    projectId: 'p',
    projectName: 'project',
    title: 'Claude',
    agentKind: 'claude' as const,
    state: 'working' as const,
    stateStartedAt: now - 1000,
    tool: 'read' as const,
    host: 'local' as const,
  }));
  const plan = planOfficeRooms({
    baseLayout: base,
    agents,
    now,
    options: { connectedRooms: true },
  });
  const tone = officeTone(base);
  // The default office is dark: walls far below the editor default brightness.
  assert.ok(tone.wall.b < -50, `office wall tone ${JSON.stringify(tone.wall)}`);
  const b = plan.roomsByProjectId.p.bounds!;
  const L = plan.layout;
  let walls = 0;
  let floors = 0;
  for (let r = b.row; r < b.row + b.rows; r++) {
    for (let c = b.col; c < b.col + b.cols; c++) {
      const i = r * L.cols + c;
      const color = L.tileColors![i]!;
      const want = L.tiles[i] === TileType.WALL ? tone.wall : tone.floor;
      if (L.tiles[i] === TileType.WALL) walls++;
      else floors++;
      assert.deepEqual([color.b, color.c], [want.b, want.c], `tile ${c},${r}`);
    }
  }
  assert.ok(walls > 0 && floors > 0);
  // Doors and corridors cut into the office use the office floor.
  for (let i = 0; i < L.tiles.length; i++) {
    if (i >= base.tiles.length || L.tiles[i] === base.tiles[i]) continue;
    const r = Math.floor(i / L.cols);
    const c = i % L.cols;
    if (r >= b.row && r < b.row + b.rows && c >= b.col && c < b.col + b.cols) continue;
    if (L.tiles[i] !== TileType.VOID && L.tiles[i] !== TileType.WALL) {
      assert.deepEqual(L.tileColors![i], tone.floor, `door ${c},${r}`);
    }
  }
});

test('officeTone falls back to the editor defaults for an office with no colours', () => {
  const tone = officeTone({ ...base, tileColors: undefined });
  assert.equal(tone.wall.b, 0);
});
