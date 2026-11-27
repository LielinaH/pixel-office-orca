import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  ACCOUNT_BADGE_COLORS,
  LIMITS_BAR_COLOR_DANGER,
  LIMITS_BAR_COLOR_OK,
  LIMITS_BAR_COLOR_UNKNOWN,
  LIMITS_BAR_COLOR_WARN,
  LIMITS_OVERLAY_ACCOUNT_MIN_WIDTH_PX,
  LIMITS_OVERLAY_MIN_BAR_WIDTH_PX,
  LIMITS_STALE_OPACITY,
} from '../src/constants.js';
import {
  type Account,
  accountBadgeColor,
  buildLimitBar,
  buildLimitsBoardRows,
  computeOverlayLayout,
  computeWallBoardPlacement,
  createWallAnchorMemo,
  findWallBoardAnchor,
  formatResetLong,
  formatResetShort,
  limitBarColor,
  limitBarLevel,
  LimitsBoard,
  LimitsBoardOverlay,
  sortAccountsForBoard,
} from '../src/limits/index.js';
import { OfficeState } from '../src/office/engine/officeState.js';
import { TILE_SIZE, TileType } from '../src/office/types.js';

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function makeFixtureAccounts(): Account[] {
  return [
    {
      id: 'acc-codex-server',
      agentKind: 'codex',
      label: 'Server codex',
      active: false,
      usage: 'unknown',
    },
    {
      id: 'acc-codex-b',
      agentKind: 'codex',
      label: 'Codex B',
      active: false,
      usage: {
        fiveHourPct: 90,
        weeklyPct: 89,
        resetsAt: NOW + 45 * MIN,
        stale: true,
      },
    },
    {
      id: 'acc-claude-1',
      agentKind: 'claude',
      label: 'Claude',
      active: true,
      usage: {
        fiveHourPct: 69,
        weeklyPct: 70,
        resetsAt: NOW + 2 * HOUR + 14 * MIN,
      },
    },
    {
      id: 'acc-codex-a',
      agentKind: 'codex',
      label: 'Codex A',
      active: true,
      usage: {
        fiveHourPct: 12,
        weeklyPct: 95,
        resetsAt: NOW + 3 * DAY + 11 * HOUR,
      },
    },
    {
      id: 'acc-agy-1',
      agentKind: 'antigravity',
      label: 'Antigravity A',
      active: true,
      usage: {
        fiveHourPct: 0,
        weeklyPct: 69,
        resetsAt: NOW + 20_000,
      },
    },
  ];
}

function extractAttrValues(html: string, attr: string): string[] {
  const re = new RegExp(`${attr}="([^"]*)"`, 'g');
  const values: string[] = [];
  for (const match of html.matchAll(re)) {
    values.push(match[1]);
  }
  return values;
}

describe('colour thresholds at 69 / 70 / 89 / 90', () => {
  it('maps percentages to green (<70), amber (70-89), and red (>=90)', () => {
    expect(limitBarLevel(0)).toBe('ok');
    expect(limitBarLevel(69)).toBe('ok');
    expect(limitBarLevel(70)).toBe('warn');
    expect(limitBarLevel(89)).toBe('warn');
    expect(limitBarLevel(90)).toBe('danger');
    expect(limitBarLevel(100)).toBe('danger');

    expect(limitBarColor('ok')).toBe(LIMITS_BAR_COLOR_OK);
    expect(limitBarColor('warn')).toBe(LIMITS_BAR_COLOR_WARN);
    expect(limitBarColor('danger')).toBe(LIMITS_BAR_COLOR_DANGER);
    expect(limitBarColor('unknown')).toBe(LIMITS_BAR_COLOR_UNKNOWN);
  });

  it('clamps out-of-range percentages and treats non-finite/undefined as unknown', () => {
    expect(buildLimitBar(-5)).toMatchObject({ pct: 0, level: 'ok', color: LIMITS_BAR_COLOR_OK });
    expect(buildLimitBar(120)).toMatchObject({
      pct: 100,
      level: 'danger',
      color: LIMITS_BAR_COLOR_DANGER,
    });
    expect(buildLimitBar(undefined)).toEqual({
      pct: null,
      level: 'unknown',
      color: LIMITS_BAR_COLOR_UNKNOWN,
      text: '?',
    });
    expect(buildLimitBar(Number.NaN)).toEqual({
      pct: null,
      level: 'unknown',
      color: LIMITS_BAR_COLOR_UNKNOWN,
      text: '?',
    });
  });

  it('renders exact threshold colours on LimitsBoard bars', () => {
    const accounts: Account[] = [
      {
        id: 't-ok-warn',
        agentKind: 'claude',
        label: 'Claude A',
        active: true,
        usage: { fiveHourPct: 69, weeklyPct: 70, resetsAt: NOW + HOUR },
      },
      {
        id: 't-warn-danger',
        agentKind: 'codex',
        label: 'Codex A',
        active: true,
        usage: { fiveHourPct: 89, weeklyPct: 90, resetsAt: NOW + HOUR },
      },
    ];

    const html = renderToStaticMarkup(React.createElement(LimitsBoard, { accounts, nowMs: NOW }));

    expect(html).toContain(`data-bar-level="ok" data-bar-pct="69"`);
    expect(html).toContain(`data-bar-level="warn" data-bar-pct="70"`);
    expect(html).toContain(`data-bar-level="warn" data-bar-pct="89"`);
    expect(html).toContain(`data-bar-level="danger" data-bar-pct="90"`);
    expect(html).toContain(`background:${LIMITS_BAR_COLOR_OK}`);
    expect(html).toContain(`background:${LIMITS_BAR_COLOR_WARN}`);
    expect(html).toContain(`background:${LIMITS_BAR_COLOR_DANGER}`);
  });
});

describe('unknown and stale rendering', () => {
  it('renders grey "?" bars and "--" reset for unknown usage', () => {
    const unknownAccount: Account = {
      id: 'acc-unk',
      agentKind: 'codex',
      label: 'Server codex',
      active: false,
      usage: 'unknown',
    };

    const boardHtml = renderToStaticMarkup(
      React.createElement(LimitsBoard, { accounts: [unknownAccount], nowMs: NOW }),
    );
    const overlayHtml = renderToStaticMarkup(
      React.createElement(LimitsBoardOverlay, {
        isOpen: true,
        onClose: () => {},
        accounts: [unknownAccount],
        nowMs: NOW,
      }),
    );

    expect(boardHtml).toContain(`background:${LIMITS_BAR_COLOR_UNKNOWN}`);
    expect(boardHtml).toContain('data-bar-level="unknown" data-bar-pct="unknown"');
    expect(boardHtml).toContain('>?<');
    expect(boardHtml).toContain('data-stale="false"');
    expect(boardHtml).toContain('<span class="sr-only">--</span>');

    expect(overlayHtml).toContain(`background:${LIMITS_BAR_COLOR_UNKNOWN}`);
    expect(overlayHtml).toContain('data-bar-level="unknown" data-bar-pct="unknown"');
    expect(overlayHtml).toContain('>?<');
  });

  it('handles partial usage and preserves 0% as a known green bar', () => {
    const partial: Account = {
      id: 'acc-partial',
      agentKind: 'claude',
      label: 'Claude',
      active: true,
      usage: { fiveHourPct: 0, resetsAt: NOW + HOUR },
    };

    const [row] = buildLimitsBoardRows([partial], NOW);
    expect(row.fiveHour).toMatchObject({ pct: 0, level: 'ok', color: LIMITS_BAR_COLOR_OK });
    expect(row.weekly).toMatchObject({
      pct: null,
      level: 'unknown',
      color: LIMITS_BAR_COLOR_UNKNOWN,
      text: '?',
    });
    expect(row.unknown).toBe(false);
  });

  it('renders stale rows faded in both wall board and overlay', () => {
    const staleAccount: Account = {
      id: 'acc-stale',
      agentKind: 'claude',
      label: 'Claude Old',
      active: false,
      usage: { fiveHourPct: 45, weeklyPct: 75, resetsAt: NOW + HOUR, stale: true },
    };

    const boardHtml = renderToStaticMarkup(
      React.createElement(LimitsBoard, { accounts: [staleAccount], nowMs: NOW }),
    );
    const overlayHtml = renderToStaticMarkup(
      React.createElement(LimitsBoardOverlay, {
        isOpen: true,
        onClose: () => {},
        accounts: [staleAccount],
        nowMs: NOW,
      }),
    );

    expect(boardHtml).toContain('data-stale="true"');
    expect(boardHtml).toContain(`opacity:${LIMITS_STALE_OPACITY}`);
    expect(overlayHtml).toContain('data-stale="true"');
    expect(overlayHtml).toContain(`opacity:${LIMITS_STALE_OPACITY}`);
    expect(overlayHtml).toContain('data-testid="stale-badge"');
    expect(overlayHtml).toContain('>STALE<');
  });
});

describe('stable badge colour', () => {
  it('returns the same colour for the same account id regardless of list order or siblings', () => {
    const ids = ['codex-a', 'codex-b', 'claude-main', 'server-codex', 'agy-1', ''];
    for (const id of ids) {
      const first = accountBadgeColor(id);
      const second = accountBadgeColor(id);
      expect(first).toBe(second);
      expect(ACCOUNT_BADGE_COLORS).toContain(first);
    }

    const forwardRows = buildLimitsBoardRows(makeFixtureAccounts(), NOW);
    const reversedRows = buildLimitsBoardRows([...makeFixtureAccounts()].reverse(), NOW);
    for (const row of forwardRows) {
      const match = reversedRows.find((r) => r.id === row.id);
      expect(match?.badgeColor).toBe(row.badgeColor);
    }
  });

  it('distributes typical account ids across multiple distinct palette colours', () => {
    const paletteHits = new Set(
      ['codex-a', 'codex-b', 'claude-main', 'server-codex', 'agy-1', 'agy-2', 'work-claude'].map(
        accountBadgeColor,
      ),
    );
    expect(paletteHits.size).toBeGreaterThan(2);
  });
});

describe('row order (by tool, then label) and active marker', () => {
  it('sorts rows by agentKind then naturally by label across board and overlay', () => {
    const unsorted: Account[] = [
      { id: 'c2', agentKind: 'codex', label: 'Server codex', active: false, usage: 'unknown' },
      { id: 'c1', agentKind: 'codex', label: 'Codex B', active: false, usage: 'unknown' },
      { id: 'c0', agentKind: 'codex', label: 'Codex A', active: true, usage: 'unknown' },
      { id: 'l0', agentKind: 'claude', label: 'Claude', active: true, usage: 'unknown' },
      {
        id: 'a10',
        agentKind: 'antigravity',
        label: 'Antigravity 10',
        active: false,
        usage: 'unknown',
      },
      {
        id: 'a2',
        agentKind: 'antigravity',
        label: 'Antigravity 2',
        active: true,
        usage: 'unknown',
      },
    ];

    expect(sortAccountsForBoard(unsorted).map((a) => a.label)).toEqual([
      'Antigravity 2',
      'Antigravity 10',
      'Claude',
      'Codex A',
      'Codex B',
      'Server codex',
    ]);

    const boardHtml = renderToStaticMarkup(
      React.createElement(LimitsBoard, { accounts: unsorted, nowMs: NOW }),
    );
    const overlayHtml = renderToStaticMarkup(
      React.createElement(LimitsBoardOverlay, {
        isOpen: true,
        onClose: () => {},
        accounts: unsorted,
        nowMs: NOW,
      }),
    );

    const expectedIds = ['a2', 'a10', 'l0', 'c0', 'c1', 'c2'];
    expect(extractAttrValues(boardHtml, 'data-account-id')).toEqual(expectedIds);
    expect(extractAttrValues(overlayHtml, 'data-account-id')).toEqual(expectedIds);
  });

  it('shows active markers only for active accounts', () => {
    const accounts: Account[] = [
      { id: 'active-1', agentKind: 'claude', label: 'Claude A', active: true, usage: 'unknown' },
      { id: 'idle-1', agentKind: 'claude', label: 'Claude B', active: false, usage: 'unknown' },
    ];
    const html = renderToStaticMarkup(React.createElement(LimitsBoard, { accounts, nowMs: NOW }));
    const markers = html.match(/data-testid="active-marker"/g) ?? [];
    expect(markers).toHaveLength(1);
    expect(extractAttrValues(html, 'data-active')).toEqual(['true', 'false']);
  });
});

describe('reset time formatting and wall anchor placement', () => {
  it('formats short and long reset times consistently', () => {
    expect(formatResetShort(undefined, NOW)).toBe('--');
    expect(formatResetLong(undefined, NOW)).toBe('--');
    expect(formatResetShort(NOW - 1, NOW)).toBe('NOW');
    expect(formatResetLong(NOW, NOW)).toBe('NOW');
    expect(formatResetShort(NOW + 30_000, NOW)).toBe('<1m');
    expect(formatResetLong(NOW + 30_000, NOW)).toBe('<1m');
    expect(formatResetShort(NOW + 45 * MIN, NOW)).toBe('45m');
    expect(formatResetLong(NOW + 45 * MIN, NOW)).toBe('45m');
    expect(formatResetShort(NOW + 2 * HOUR + 14 * MIN, NOW)).toBe('2h');
    expect(formatResetLong(NOW + 2 * HOUR + 14 * MIN, NOW)).toBe('2h 14m');
    expect(formatResetShort(NOW + 3 * DAY + 11 * HOUR, NOW)).toBe('3d');
    expect(formatResetLong(NOW + 3 * DAY + 11 * HOUR, NOW)).toBe('3d 11h');
  });

  it('finds a clear wall anchor avoiding wall furniture and handles VOID/wall-less layouts', () => {
    const W = TileType.WALL;
    const F = TileType.FLOOR_1;
    const V = TileType.VOID;
    const layout = {
      cols: 10,
      rows: 4,
      tiles: [
        V,
        V,
        V,
        V,
        V,
        V,
        V,
        V,
        V,
        V,
        W,
        W,
        W,
        W,
        W,
        W,
        W,
        W,
        W,
        W,
        W,
        F,
        F,
        F,
        F,
        F,
        F,
        F,
        F,
        W,
        W,
        W,
        W,
        W,
        W,
        W,
        W,
        W,
        W,
        W,
      ],
      furniture: [
        { uid: 'clock', type: 'CLOCK', col: 2, row: 1 },
        { uid: 'painting', type: 'SMALL_PAINTING', col: 3, row: 1 },
      ],
    };

    const anchor = findWallBoardAnchor(layout);
    expect(anchor.y).toBe(1 * TILE_SIZE);
    expect(anchor.wallTopY).toBe(0);
    expect(anchor.wallBottomY).toBe(2 * TILE_SIZE);
    // Free interior cols on row 1 are 1, and 4..8 -> longest run is 4..8 (center 6.5 tiles).
    expect(anchor.x).toBe(6.5 * TILE_SIZE);
    expect(anchor.spanWidth).toBe(5 * TILE_SIZE);

    const noWallAnchor = findWallBoardAnchor({
      cols: 6,
      rows: 4,
      tiles: new Array<TileType>(24).fill(F),
      furniture: [],
    });
    expect(noWallAnchor).toEqual({
      x: 3 * TILE_SIZE,
      y: TILE_SIZE,
      wallTopY: 0,
      wallBottomY: 2 * TILE_SIZE,
      spanWidth: 6 * TILE_SIZE,
    });
  });
});

describe('wall board placement and zoom scaling', () => {
  const W = TileType.WALL;
  const F = TileType.FLOOR_1;
  const V = TileType.VOID;

  it('keeps the board inside the wall band across zoom 1-4 and scales linearly with zoom', () => {
    const layouts = [
      {
        cols: 12,
        rows: 6,
        tiles: [
          ...new Array<TileType>(12).fill(V),
          ...new Array<TileType>(12).fill(W),
          W,
          ...new Array<TileType>(10).fill(F),
          W,
          W,
          ...new Array<TileType>(10).fill(F),
          W,
          W,
          ...new Array<TileType>(10).fill(F),
          W,
          ...new Array<TileType>(12).fill(W),
        ],
        furniture: [],
      },
      {
        cols: 12,
        rows: 5,
        tiles: [
          ...new Array<TileType>(12).fill(W),
          W,
          ...new Array<TileType>(10).fill(F),
          W,
          W,
          ...new Array<TileType>(10).fill(F),
          W,
          W,
          ...new Array<TileType>(10).fill(F),
          W,
          ...new Array<TileType>(12).fill(W),
        ],
        furniture: [],
      },
    ];

    for (const layout of layouts) {
      const anchor = findWallBoardAnchor(layout);
      for (const dpr of [1, 2]) {
        for (const boardHeight of [51, 81, 180]) {
          const scales: number[] = [];
          const heights: number[] = [];
          for (const zoom of [1, 2, 3, 4]) {
            const placement = computeWallBoardPlacement({
              anchor,
              layout,
              containerRect: { width: 1024, height: 768 },
              zoom,
              pan: { x: 15, y: -10 },
              dpr,
              boardWidth: 212,
              boardHeight,
            });
            expect(placement.renderedTop).toBeGreaterThanOrEqual(placement.wallTopScreenY);
            expect(placement.renderedBottom).toBeLessThanOrEqual(placement.wallBottomScreenY);
            expect(placement.renderedHeight).toBeGreaterThan(0);
            scales.push(placement.scale);
            heights.push(placement.renderedHeight);
          }

          expect(scales[1]).toBeCloseTo(scales[0] * 2, 5);
          expect(scales[2]).toBeCloseTo(scales[0] * 3, 5);
          expect(scales[3]).toBeCloseTo(scales[0] * 4, 5);
          expect(heights[3]).toBeCloseTo(heights[0] * 4, 5);
        }
      }
    }
  });

  it('grows sideways into columns of at most 3 rows while preserving sorted order', () => {
    const accounts = makeFixtureAccounts();
    const html = renderToStaticMarkup(React.createElement(LimitsBoard, { accounts, nowMs: NOW }));
    expect(html).toContain('data-testid="limits-board-columns"');
    const columnHeaders = html.match(/>5H</g) ?? [];
    expect(columnHeaders).toHaveLength(2);
    expect(extractAttrValues(html, 'data-account-id')).toEqual([
      'acc-agy-1',
      'acc-claude-1',
      'acc-codex-a',
      'acc-codex-b',
      'acc-codex-server',
    ]);
  });
});

describe('responsive LimitsBoardOverlay at 320 px width', () => {
  it('fits all columns within 320 px without horizontal overflow and wraps reset below', () => {
    const narrow = computeOverlayLayout(320);
    expect(narrow.modalWidth).toBeLessThanOrEqual(320);
    expect(narrow.resetWrapsBelow).toBe(true);
    expect(narrow.barWidth).toBeGreaterThanOrEqual(LIMITS_OVERLAY_MIN_BAR_WIDTH_PX);
    expect(narrow.accountColWidth).toBeGreaterThanOrEqual(LIMITS_OVERLAY_ACCOUNT_MIN_WIDTH_PX);
    expect(narrow.minRequiredRowWidth).toBeLessThanOrEqual(narrow.availableRowWidth);
    expect(narrow.totalRowWidth).toBeLessThanOrEqual(narrow.availableRowWidth);

    for (let width = 280; width <= 640; width += 20) {
      const m = computeOverlayLayout(width);
      expect(m.totalRowWidth).toBeLessThanOrEqual(m.availableRowWidth);
      expect(m.modalWidth).toBeLessThanOrEqual(width);
    }

    const wide = computeOverlayLayout(640);
    expect(wide.resetWrapsBelow).toBe(false);
    expect(wide.totalRowWidth).toBeLessThanOrEqual(wide.availableRowWidth);
  });

  it('renders truncated labels with hover title and wrapped reset time at 320 px', () => {
    const longLabel = 'VeryLongOrganizationAccountNicknameThatOverflowsSidebar';
    const html = renderToStaticMarkup(
      React.createElement(LimitsBoardOverlay, {
        isOpen: true,
        onClose: () => {},
        accounts: [
          {
            id: 'acc-long',
            agentKind: 'codex',
            label: longLabel,
            active: true,
            usage: { fiveHourPct: 40, weeklyPct: 80, resetsAt: NOW + 2 * HOUR },
          },
        ],
        nowMs: NOW,
        panelWidth: 320,
      }),
    );

    expect(html).toContain('data-reset-layout="below"');
    expect(html).toContain('data-testid="overlay-reset-time"');
    expect(html).toContain(`title="${longLabel}"`);
    expect(html).toContain('truncate');
    expect(html).not.toContain('86px');
  });
});

describe('wall anchor memoization', () => {
  it('computes the wall anchor once per layout and only recomputes when layout changes', () => {
    const W = TileType.WALL;
    const F = TileType.FLOOR_1;
    const layoutA = {
      version: 1 as const,
      cols: 8,
      rows: 5,
      tiles: [
        ...new Array<TileType>(8).fill(W),
        W,
        ...new Array<TileType>(6).fill(F),
        W,
        W,
        ...new Array<TileType>(6).fill(F),
        W,
        W,
        ...new Array<TileType>(6).fill(F),
        W,
        ...new Array<TileType>(8).fill(W),
      ],
      furniture: [],
    };
    const layoutB = {
      ...layoutA,
      furniture: [{ uid: 'clk-1', type: 'CLOCK', col: 3, row: 1 }],
    };

    const officeState = new OfficeState(layoutA);
    const computeSpy = vi.fn(findWallBoardAnchor);
    const memo = createWallAnchorMemo(computeSpy);

    const first = memo.get(officeState.getLayout(), officeState.layoutVersion);
    for (let frame = 0; frame < 60; frame++) {
      const cached = memo.get(officeState.getLayout(), officeState.layoutVersion);
      expect(cached).toBe(first);
    }
    expect(computeSpy).toHaveBeenCalledTimes(1);

    officeState.rebuildFromLayout(layoutB);
    expect(officeState.layoutVersion).toBe(1);
    const second = memo.get(officeState.getLayout(), officeState.layoutVersion);
    expect(second).not.toBe(first);
    for (let frame = 0; frame < 60; frame++) {
      const cached = memo.get(officeState.getLayout(), officeState.layoutVersion);
      expect(cached).toBe(second);
    }
    expect(computeSpy).toHaveBeenCalledTimes(2);

    // Rebuilding with the same layout reference still increments layoutVersion.
    officeState.rebuildFromLayout(layoutB);
    expect(officeState.layoutVersion).toBe(2);
    memo.get(officeState.getLayout(), officeState.layoutVersion);
    expect(computeSpy).toHaveBeenCalledTimes(3);
  });
});

describe('snapshot rendering', () => {
  it('matches the wall LimitsBoard snapshot', () => {
    const html = renderToStaticMarkup(
      React.createElement(LimitsBoard, {
        accounts: makeFixtureAccounts(),
        nowMs: NOW,
      }),
    );
    expect(html).toMatchSnapshot();
  });

  it('matches the expanded LimitsBoardOverlay snapshot', () => {
    const html = renderToStaticMarkup(
      React.createElement(LimitsBoardOverlay, {
        isOpen: true,
        onClose: () => {},
        accounts: makeFixtureAccounts(),
        nowMs: NOW,
      }),
    );
    expect(html).toMatchSnapshot();
  });
});
