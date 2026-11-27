/**
 * Pure data model for the wall-mounted account limits board and its overlay.
 * DOM-free so all threshold, sorting, badge colour, and anchor rules are Node-tested.
 */

import {
  ACCOUNT_BADGE_COLORS,
  LIMITS_BAR_COLOR_DANGER,
  LIMITS_BAR_COLOR_OK,
  LIMITS_BAR_COLOR_UNKNOWN,
  LIMITS_BAR_COLOR_WARN,
  LIMITS_BAR_DANGER_PCT,
  LIMITS_BAR_WARN_PCT,
  LIMITS_BOARD_DESIGN_ZOOM,
  LIMITS_BOARD_WALL_MARGIN_WORLD,
  LIMITS_BOARD_WALL_ROWS_PER_COL,
  LIMITS_OVERLAY_ACCOUNT_MIN_WIDTH_PX,
  LIMITS_OVERLAY_BAR_WIDTH_PX,
  LIMITS_OVERLAY_COMPACT_BAR_WIDTH_PX,
  LIMITS_OVERLAY_MAX_WIDTH_PX,
  LIMITS_OVERLAY_MIN_BAR_WIDTH_PX,
  LIMITS_OVERLAY_MODAL_INNER_CHROME_X_PX,
  LIMITS_OVERLAY_MODAL_OUTER_MARGIN_X_PX,
  LIMITS_OVERLAY_NARROW_GAP_PX,
  LIMITS_OVERLAY_NARROW_PADDING_X_PX,
  LIMITS_OVERLAY_RESET_COL_WIDTH_PX,
  LIMITS_OVERLAY_TABLE_BORDER_X_PX,
  LIMITS_OVERLAY_WIDE_GAP_PX,
  LIMITS_OVERLAY_WIDE_MIN_WIDTH_PX,
  LIMITS_OVERLAY_WIDE_PADDING_X_PX,
} from '../constants.js';
import { overlayProjection } from '../office/projection.js';
import type { OfficeLayout } from '../office/types.js';
import { TILE_SIZE, TileType } from '../office/types.js';

export type AgentKind = 'claude' | 'codex' | 'antigravity';

export interface AccountUsage {
  fiveHourPct?: number;
  weeklyPct?: number;
  /** Earliest reset among the recognized windows, in Unix milliseconds. */
  resetsAt?: number;
  stale?: boolean;
}

export interface Account {
  id: string;
  agentKind: AgentKind;
  label: string;
  active: boolean;
  usage: AccountUsage | 'unknown';
}

export type LimitBarLevel = 'ok' | 'warn' | 'danger' | 'unknown';

export interface LimitBarView {
  pct: number | null;
  level: LimitBarLevel;
  color: string;
  text: string;
}

export interface LimitsBoardRow {
  id: string;
  agentKind: AgentKind;
  toolLabel: string;
  label: string;
  active: boolean;
  badgeColor: string;
  fiveHour: LimitBarView;
  weekly: LimitBarView;
  resetShort: string;
  resetLong: string;
  stale: boolean;
  unknown: boolean;
}

export interface WallAnchor {
  /** Horizontal center of the chosen wall span, in world px. */
  x: number;
  /** Vertical center of the 2-tile wall band (`wallRow * TILE_SIZE`), in world px. */
  y: number;
  /** Top edge of the wall band (`(wallRow - 1) * TILE_SIZE`), in world px. */
  wallTopY: number;
  /** Bottom edge of the wall band (`(wallRow + 1) * TILE_SIZE`), in world px. */
  wallBottomY: number;
  /** Width of the chosen free wall span, in world px. */
  spanWidth: number;
}

export interface WallBoardPlacementInput {
  anchor: WallAnchor;
  layout: { cols: number; rows: number };
  containerRect: { width: number; height: number };
  zoom: number;
  pan: { x: number; y: number };
  dpr: number;
  boardWidth: number;
  boardHeight: number;
}

export interface WallBoardPlacement {
  left: number;
  top: number;
  scale: number;
  renderedWidth: number;
  renderedHeight: number;
  renderedLeft: number;
  renderedRight: number;
  renderedTop: number;
  renderedBottom: number;
  wallTopScreenY: number;
  wallBottomScreenY: number;
}

export interface WallAnchorMemo {
  get(
    layout: Pick<OfficeLayout, 'cols' | 'rows' | 'tiles' | 'furniture'>,
    layoutVersion: number,
  ): WallAnchor;
}

export interface OverlayLayoutMetrics {
  /** Total modal width in CSS px (panelWidth minus modal outer margin, capped at 640). */
  modalWidth: number;
  /** Inner width available to `<div data-testid="limits-overlay">` in CSS px. */
  overlayContentWidth: number;
  /** Horizontal padding (each side) on the overlay wrapper & rows. */
  paddingX: number;
  /** Column gap inside header and data rows. */
  colGap: number;
  /** Available width inside a single row (excluding padding and table border). */
  availableRowWidth: number;
  /** Computed bar width (each of 5-hour and weekly bars). */
  barWidth: number;
  /** Reset column width (86px in wide mode, 0 when reset wraps below). */
  resetColWidth: number;
  /** True when panel is narrow (< 480px) and reset time wraps below the main row. */
  resetWrapsBelow: boolean;
  /** Remaining width for the account column (`>= LIMITS_OVERLAY_ACCOUNT_MIN_WIDTH_PX` when space allows). */
  accountColWidth: number;
  /** Minimum width required by all columns + gaps (with account at min width). */
  minRequiredRowWidth: number;
  /** Sum of all columns + gaps (`<= availableRowWidth` whenever `availableRowWidth > 0`). */
  totalRowWidth: number;
  /** CSS `gridTemplateColumns` string matching the computed columns. */
  gridTemplateColumns: string;
}

const TOOL_LABELS: Record<AgentKind, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
};

function toolDisplayName(agentKind: AgentKind): string {
  return TOOL_LABELS[agentKind] ?? agentKind.charAt(0).toUpperCase() + agentKind.slice(1);
}

/**
 * Deterministic badge colour for an account id, stable across sessions and
 * independent of account list ordering. Reused by agent characters.
 */
export function accountBadgeColor(accountId: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < accountId.length; i++) {
    hash ^= accountId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return ACCOUNT_BADGE_COLORS[(hash >>> 0) % ACCOUNT_BADGE_COLORS.length];
}

/** Colour band for a usage percentage: ok (<70%), warn (70-89%), danger (>=90%), or unknown. */
export function limitBarLevel(pct: number | undefined): LimitBarLevel {
  if (pct === undefined || !Number.isFinite(pct)) return 'unknown';
  const clamped = Math.max(0, Math.min(100, pct));
  if (clamped >= LIMITS_BAR_DANGER_PCT) return 'danger';
  if (clamped >= LIMITS_BAR_WARN_PCT) return 'warn';
  return 'ok';
}

/** Fill colour for a usage bar level. */
export function limitBarColor(level: LimitBarLevel): string {
  switch (level) {
    case 'ok':
      return LIMITS_BAR_COLOR_OK;
    case 'warn':
      return LIMITS_BAR_COLOR_WARN;
    case 'danger':
      return LIMITS_BAR_COLOR_DANGER;
    case 'unknown':
      return LIMITS_BAR_COLOR_UNKNOWN;
  }
}

/** View state for a single 5-hour or weekly usage bar. */
export function buildLimitBar(pct: number | undefined): LimitBarView {
  if (pct === undefined || !Number.isFinite(pct)) {
    return {
      pct: null,
      level: 'unknown',
      color: LIMITS_BAR_COLOR_UNKNOWN,
      text: '?',
    };
  }
  const clamped = Math.max(0, Math.min(100, pct));
  const level = limitBarLevel(clamped);
  return {
    pct: clamped,
    level,
    color: limitBarColor(level),
    text: `${Math.round(clamped)}%`,
  };
}

/** Compact reset countdown for the wall board ("3d", "2h", "45m", "<1m", "NOW", or "--"). */
export function formatResetShort(resetsAtMs: number | undefined, nowMs: number): string {
  if (resetsAtMs === undefined || !Number.isFinite(resetsAtMs)) return '--';
  const diff = resetsAtMs - nowMs;
  if (diff <= 0) return 'NOW';
  if (diff < 60_000) return '<1m';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
  return `${Math.floor(diff / 86_400_000)}d`;
}

/** Detailed reset countdown for the expanded overlay ("3d 11h", "2h 14m", "45m", "<1m", "NOW", or "--"). */
export function formatResetLong(resetsAtMs: number | undefined, nowMs: number): string {
  if (resetsAtMs === undefined || !Number.isFinite(resetsAtMs)) return '--';
  const diff = resetsAtMs - nowMs;
  if (diff <= 0) return 'NOW';
  if (diff < 60_000) return '<1m';
  const totalMinutes = Math.floor(diff / 60_000);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const totalHours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (totalHours < 24) return mins > 0 ? `${totalHours}h ${mins}m` : `${totalHours}h`;
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Sort accounts by tool (`agentKind`) ascending, then by `label` naturally, then by `id`. */
export function sortAccountsForBoard(accounts: readonly Account[]): Account[] {
  return [...accounts].sort((a, b) => {
    const kindCmp = compareAscii(a.agentKind.toLowerCase(), b.agentKind.toLowerCase());
    if (kindCmp !== 0) return kindCmp;
    const labelCmp = a.label.localeCompare(b.label, 'en', {
      sensitivity: 'base',
      numeric: true,
    });
    if (labelCmp !== 0) return labelCmp;
    const exactLabelCmp = compareAscii(a.label, b.label);
    if (exactLabelCmp !== 0) return exactLabelCmp;
    return compareAscii(a.id, b.id);
  });
}

/** Build ordered row models for both the wall board and the expanded overlay. */
export function buildLimitsBoardRows(
  accounts: readonly Account[],
  nowMs: number,
): LimitsBoardRow[] {
  return sortAccountsForBoard(accounts).map((account) => {
    const badgeColor = accountBadgeColor(account.id);
    const toolLabel = toolDisplayName(account.agentKind);
    if (account.usage === 'unknown') {
      const unknownBar = buildLimitBar(undefined);
      return {
        id: account.id,
        agentKind: account.agentKind,
        toolLabel,
        label: account.label,
        active: account.active,
        badgeColor,
        fiveHour: unknownBar,
        weekly: unknownBar,
        resetShort: '--',
        resetLong: '--',
        stale: false,
        unknown: true,
      };
    }

    const fiveHour = buildLimitBar(account.usage.fiveHourPct);
    const weekly = buildLimitBar(account.usage.weeklyPct);
    return {
      id: account.id,
      agentKind: account.agentKind,
      toolLabel,
      label: account.label,
      active: account.active,
      badgeColor,
      fiveHour,
      weekly,
      resetShort: formatResetShort(account.usage.resetsAt, nowMs),
      resetLong: formatResetLong(account.usage.resetsAt, nowMs),
      stale: account.usage.stale === true,
      unknown: fiveHour.level === 'unknown' && weekly.level === 'unknown',
    };
  });
}

function longestWallRun(cols: readonly number[]): { start: number; length: number } | null {
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;

  for (const col of cols) {
    if (curStart === -1 || col !== curStart + curLen) {
      curStart = col;
      curLen = 1;
    } else {
      curLen++;
    }
    if (curLen > bestLen) {
      bestStart = curStart;
      bestLen = curLen;
    }
  }

  return bestLen > 0 ? { start: bestStart, length: bestLen } : null;
}

/**
 * Find a clear world-space anchor along the topmost wall row of the office layout
 * where the limits board can hang without colliding with wall-mounted furniture.
 */
export function findWallBoardAnchor(
  layout: Pick<OfficeLayout, 'cols' | 'rows' | 'tiles' | 'furniture'>,
): WallAnchor {
  let wallRow = -1;
  const wallCols: number[] = [];

  for (let r = 0; r < layout.rows; r++) {
    for (let c = 0; c < layout.cols; c++) {
      if (layout.tiles[r * layout.cols + c] === TileType.WALL) {
        wallCols.push(c);
      }
    }
    if (wallCols.length > 0) {
      wallRow = r;
      break;
    }
  }

  if (wallRow === -1) {
    return {
      x: (layout.cols * TILE_SIZE) / 2,
      y: TILE_SIZE,
      wallTopY: 0,
      wallBottomY: 2 * TILE_SIZE,
      spanWidth: layout.cols * TILE_SIZE,
    };
  }

  const occupiedCols = new Set<number>();
  for (const item of layout.furniture) {
    if (item.row <= wallRow && item.row >= wallRow - 1) {
      occupiedCols.add(item.col);
    }
  }

  const wallColSet = new Set(wallCols);
  const interiorCols = wallCols.filter((c) => wallColSet.has(c - 1) && wallColSet.has(c + 1));
  const candidatePool = interiorCols.length > 0 ? interiorCols : wallCols;
  const freeCols = candidatePool.filter((c) => !occupiedCols.has(c));

  const freeRun = longestWallRun(freeCols);
  const chosen =
    freeRun && freeRun.length >= 2
      ? freeRun
      : (longestWallRun(candidatePool) ?? longestWallRun(wallCols)!);

  return {
    x: (chosen.start + chosen.length / 2) * TILE_SIZE,
    y: wallRow * TILE_SIZE,
    wallTopY: (wallRow - 1) * TILE_SIZE,
    wallBottomY: (wallRow + 1) * TILE_SIZE,
    spanWidth: chosen.length * TILE_SIZE,
  };
}

/** Normalize an anchor (possibly containing only `{ x, y }`) to full wall-band bounds. */
export function normalizeWallAnchor(
  anchor: Partial<WallAnchor> & { x: number; y: number },
): WallAnchor {
  return {
    x: anchor.x,
    y: anchor.y,
    wallTopY: anchor.wallTopY ?? anchor.y - TILE_SIZE,
    wallBottomY: anchor.wallBottomY ?? anchor.y + TILE_SIZE,
    spanWidth: anchor.spanWidth ?? 2 * TILE_SIZE,
  };
}

/** Fallback unscaled board height (CSS px) before DOM measurement, based on column row count. */
export function estimateWallBoardNaturalHeight(accountCount: number): number {
  const rowsInCol = Math.max(1, Math.min(accountCount, LIMITS_BOARD_WALL_ROWS_PER_COL));
  return 36 + rowsInCol * 15;
}

/**
 * Compute screen-space position and zoom-proportional scale for the wall limits board
 * so that it scales with office zoom while staying vertically inside the wall band.
 */
export function computeWallBoardPlacement(input: WallBoardPlacementInput): WallBoardPlacement {
  const proj = overlayProjection(
    input.layout,
    input.containerRect,
    input.zoom,
    input.pan,
    input.dpr,
  );
  const wallTopScreenY = proj.toScreenY(input.anchor.wallTopY);
  const wallBottomScreenY = proj.toScreenY(input.anchor.wallBottomY);
  const wallBandScreenHeight = Math.max(0, wallBottomScreenY - wallTopScreenY);
  const marginScreen = (LIMITS_BOARD_WALL_MARGIN_WORLD * input.zoom) / input.dpr;
  const maxBoardScreenHeight = Math.max(0, wallBandScreenHeight - 2 * marginScreen);

  const zoomScale = input.zoom / input.dpr / LIMITS_BOARD_DESIGN_ZOOM;
  const fitHeightScale =
    input.boardHeight > 0 && maxBoardScreenHeight > 0
      ? maxBoardScreenHeight / input.boardHeight
      : zoomScale;
  const scale = Math.min(zoomScale, fitHeightScale);

  const renderedWidth = input.boardWidth * scale;
  const renderedHeight = input.boardHeight * scale;
  const left = proj.toScreenX(input.anchor.x);
  const top = (wallTopScreenY + wallBottomScreenY) / 2;

  return {
    left,
    top,
    scale,
    renderedWidth,
    renderedHeight,
    renderedLeft: left - renderedWidth / 2,
    renderedRight: left + renderedWidth / 2,
    renderedTop: top - renderedHeight / 2,
    renderedBottom: top + renderedHeight / 2,
    wallTopScreenY,
    wallBottomScreenY,
  };
}

/**
 * Memoize wall-anchor calculation by layout version and layout object reference so
 * the per-frame position sync never rescans wall tiles and furniture.
 */
export function createWallAnchorMemo(
  compute: (
    layout: Pick<OfficeLayout, 'cols' | 'rows' | 'tiles' | 'furniture'>,
  ) => WallAnchor = findWallBoardAnchor,
): WallAnchorMemo {
  let cachedLayout: Pick<OfficeLayout, 'cols' | 'rows' | 'tiles' | 'furniture'> | null = null;
  let cachedVersion = -1;
  let cachedAnchor: WallAnchor | null = null;

  return {
    get(layout, layoutVersion) {
      if (cachedAnchor === null || cachedVersion !== layoutVersion || cachedLayout !== layout) {
        cachedAnchor = compute(layout);
        cachedLayout = layout;
        cachedVersion = layoutVersion;
      }
      return cachedAnchor;
    },
  };
}

/** Compute responsive overlay column metrics from the inner overlay content width (CSS px). */
export function computeOverlayLayoutForContentWidth(
  overlayContentWidth: number,
  modalWidth?: number,
  isWideHint?: boolean,
): OverlayLayoutMetrics {
  const safeContentWidth = Math.max(0, overlayContentWidth);
  const resolvedModalWidth =
    modalWidth ?? Math.max(0, safeContentWidth + LIMITS_OVERLAY_MODAL_INNER_CHROME_X_PX);
  const isWide =
    isWideHint ??
    safeContentWidth +
      LIMITS_OVERLAY_MODAL_OUTER_MARGIN_X_PX +
      LIMITS_OVERLAY_MODAL_INNER_CHROME_X_PX >=
      LIMITS_OVERLAY_WIDE_MIN_WIDTH_PX;

  const paddingX = isWide ? LIMITS_OVERLAY_WIDE_PADDING_X_PX : LIMITS_OVERLAY_NARROW_PADDING_X_PX;
  const colGap = isWide ? LIMITS_OVERLAY_WIDE_GAP_PX : LIMITS_OVERLAY_NARROW_GAP_PX;
  const availableRowWidth = Math.max(
    0,
    safeContentWidth - paddingX * 2 - LIMITS_OVERLAY_TABLE_BORDER_X_PX - paddingX * 2,
  );

  if (isWide) {
    const resetWrapsBelow = false;
    const resetColWidth = LIMITS_OVERLAY_RESET_COL_WIDTH_PX;
    const barWidth = LIMITS_OVERLAY_BAR_WIDTH_PX;
    const fixedPart = 2 * barWidth + resetColWidth + 3 * colGap;
    const accountColWidth = Math.max(0, availableRowWidth - fixedPart);
    const minRequiredRowWidth = LIMITS_OVERLAY_ACCOUNT_MIN_WIDTH_PX + fixedPart;
    const totalRowWidth = accountColWidth + fixedPart;
    return {
      modalWidth: resolvedModalWidth,
      overlayContentWidth: safeContentWidth,
      paddingX,
      colGap,
      availableRowWidth,
      barWidth,
      resetColWidth,
      resetWrapsBelow,
      accountColWidth,
      minRequiredRowWidth,
      totalRowWidth,
      gridTemplateColumns: `minmax(0, 1fr) ${barWidth}px ${barWidth}px ${resetColWidth}px`,
    };
  }

  const resetWrapsBelow = true;
  const resetColWidth = 0;
  const maxBarForSpace = Math.floor(
    (availableRowWidth - LIMITS_OVERLAY_ACCOUNT_MIN_WIDTH_PX - 2 * colGap) / 2,
  );
  let barWidth = Math.max(
    LIMITS_OVERLAY_MIN_BAR_WIDTH_PX,
    Math.min(LIMITS_OVERLAY_COMPACT_BAR_WIDTH_PX, maxBarForSpace),
  );
  if (2 * barWidth + 2 * colGap > availableRowWidth) {
    barWidth = Math.max(0, Math.floor((availableRowWidth - 2 * colGap) / 2));
  }
  const fixedPart = 2 * barWidth + 2 * colGap;
  const accountColWidth = Math.max(0, availableRowWidth - fixedPart);
  const minRequiredRowWidth = LIMITS_OVERLAY_ACCOUNT_MIN_WIDTH_PX + fixedPart;
  const totalRowWidth = accountColWidth + fixedPart;

  return {
    modalWidth: resolvedModalWidth,
    overlayContentWidth: safeContentWidth,
    paddingX,
    colGap,
    availableRowWidth,
    barWidth,
    resetColWidth,
    resetWrapsBelow,
    accountColWidth,
    minRequiredRowWidth,
    totalRowWidth,
    gridTemplateColumns: `minmax(0, 1fr) ${barWidth}px ${barWidth}px`,
  };
}

/** Compute responsive overlay column metrics from the containing panel/viewport width (CSS px). */
export function computeOverlayLayout(panelWidth: number): OverlayLayoutMetrics {
  const modalWidth = Math.max(
    0,
    Math.min(panelWidth - LIMITS_OVERLAY_MODAL_OUTER_MARGIN_X_PX, LIMITS_OVERLAY_MAX_WIDTH_PX),
  );
  const overlayContentWidth = Math.max(0, modalWidth - LIMITS_OVERLAY_MODAL_INNER_CHROME_X_PX);
  return computeOverlayLayoutForContentWidth(
    overlayContentWidth,
    modalWidth,
    panelWidth >= LIMITS_OVERLAY_WIDE_MIN_WIDTH_PX,
  );
}
