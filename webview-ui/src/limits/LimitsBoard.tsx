import type { CSSProperties } from 'react';
import { useEffect, useState } from 'react';

import { colorRuns } from '../components/ui/pixelGrid.js';
import { devicePixelsPerArtPixel } from '../components/ui/pixelSnap.js';
import { PixelSvg } from '../components/ui/PixelSvg.js';
import { PixelText } from '../components/ui/PixelText.js';
import {
  LIMITS_ACTIVE_MARKER_COLOR,
  LIMITS_BAR_BORDER_COLOR,
  LIMITS_BAR_COLOR_UNKNOWN,
  LIMITS_BAR_TRACK_COLOR,
  LIMITS_BAR_UNKNOWN_TEXT_COLOR,
  LIMITS_BOARD_BAR_HEIGHT_PX,
  LIMITS_BOARD_BAR_WIDTH_PX,
  LIMITS_BOARD_DIVIDER_COLOR,
  LIMITS_BOARD_FRAME_HIGHLIGHT,
  LIMITS_BOARD_FRAME_OUTER,
  LIMITS_BOARD_FRAME_SHADOW,
  LIMITS_BOARD_FRAME_WOOD,
  LIMITS_BOARD_HEADER_BG,
  LIMITS_BOARD_PIN_COLOR,
  LIMITS_BOARD_SURFACE_BG,
  LIMITS_BOARD_TICK_MS,
  LIMITS_BOARD_WALL_ROWS_PER_COL,
  LIMITS_STALE_OPACITY,
  PIXEL_ICON_SCALE,
} from '../constants.js';
import { useDevicePixelRatio } from '../hooks/useDevicePixelRatio.js';
import type { Account, LimitBarView, LimitsBoardRow } from './limitsBoardModel.js';
import { buildLimitsBoardRows } from './limitsBoardModel.js';

interface LimitsBoardProps {
  accounts: readonly Account[];
  /** Fixed timestamp in ms for deterministic rendering/tests. */
  nowMs?: number;
  onClick?: () => void;
  className?: string;
  style?: CSSProperties;
}

const HANGER_GRID = [
  '.....pp.....',
  '....p..p....',
  '...o....o...',
  '..o......o..',
  '.o........o.',
] as const;

const ACTIVE_DIAMOND_GRID = ['..a..', '.aaa.', 'aaaaa', '.aaa.', '..a..'] as const;

function useNow(fixedNowMs: number | undefined): number {
  const [now, setNow] = useState(() => fixedNowMs ?? Date.now());
  useEffect(() => {
    if (fixedNowMs !== undefined) return;
    const id = setInterval(() => setNow(Date.now()), LIMITS_BOARD_TICK_MS);
    return () => clearInterval(id);
  }, [fixedNowMs]);
  return fixedNowMs ?? now;
}

function CompactBar({ windowName, bar }: { windowName: '5h' | 'weekly'; bar: LimitBarView }) {
  const isUnknown = bar.level === 'unknown' || bar.pct === null;
  const label = isUnknown ? 'Unknown usage' : `${bar.pct}% used`;
  return (
    <div
      className="relative flex items-center justify-center shrink-0 overflow-hidden"
      style={{
        width: LIMITS_BOARD_BAR_WIDTH_PX,
        height: LIMITS_BOARD_BAR_HEIGHT_PX,
        background: isUnknown ? LIMITS_BAR_COLOR_UNKNOWN : LIMITS_BAR_TRACK_COLOR,
        border: `1px solid ${LIMITS_BAR_BORDER_COLOR}`,
      }}
      data-testid={`limit-bar-${windowName}`}
      data-bar-level={bar.level}
      data-bar-pct={bar.pct ?? 'unknown'}
      title={`${windowName === '5h' ? '5-hour' : 'Weekly'}: ${label}`}
    >
      {isUnknown ? (
        <span
          className="text-2xs leading-none select-none"
          style={{
            fontSize: '10px',
            color: LIMITS_BAR_UNKNOWN_TEXT_COLOR,
          }}
        >
          ?
        </span>
      ) : (
        <div
          className="absolute left-0 top-0 bottom-0"
          style={{
            width: `${bar.pct}%`,
            background: bar.color,
          }}
        />
      )}
    </div>
  );
}

/**
 * Pixel-art framed bulletin board hanging on the office wall, showing one row
 * per account with badge colour, active marker, 5-hour & weekly bars, and short reset time.
 */
export function LimitsBoard({ accounts, nowMs, onClick, className = '', style }: LimitsBoardProps) {
  const effectiveNow = useNow(nowMs);
  const dpr = useDevicePixelRatio();
  const artUnit = devicePixelsPerArtPixel(PIXEL_ICON_SCALE, dpr) / dpr;
  const rows = buildLimitsBoardRows(accounts, effectiveNow);

  const hangerColors: Record<string, string> = {
    p: LIMITS_BOARD_PIN_COLOR,
    o: LIMITS_BOARD_FRAME_OUTER,
  };
  const hangerRects = colorRuns(HANGER_GRID).map(
    ([x, y, w, ch]) => [x, y, w, hangerColors[ch]] as const,
  );
  const activeRects = colorRuns(ACTIVE_DIAMOND_GRID).map(
    ([x, y, w]) => [x, y, w, LIMITS_ACTIVE_MARKER_COLOR] as const,
  );

  const columns: LimitsBoardRow[][] = [];
  for (let i = 0; i < rows.length; i += LIMITS_BOARD_WALL_ROWS_PER_COL) {
    columns.push(rows.slice(i, i + LIMITS_BOARD_WALL_ROWS_PER_COL));
  }

  const renderHeaderStrip = (showTitle: boolean) => (
    <div
      className="flex items-center justify-between gap-4 px-4 py-1"
      style={{
        background: LIMITS_BOARD_HEADER_BG,
        borderBottom: `1px solid ${LIMITS_BOARD_DIVIDER_COLOR}`,
      }}
    >
      {showTitle ? (
        <span className="leading-none text-text-muted" style={{ fontSize: '12px' }}>
          LIMITS
        </span>
      ) : (
        <span aria-hidden="true" />
      )}
      <div
        className="flex items-center gap-3 leading-none text-text-muted"
        style={{ fontSize: '11px' }}
      >
        <span className="text-center" style={{ width: LIMITS_BOARD_BAR_WIDTH_PX }}>
          5H
        </span>
        <span className="text-center" style={{ width: LIMITS_BOARD_BAR_WIDTH_PX }}>
          WK
        </span>
        <span className="text-right min-w-[28px]">RST</span>
      </div>
    </div>
  );

  return (
    <button
      type="button"
      onClick={onClick}
      className={`group relative flex flex-col items-center p-0 border-0 bg-transparent appearance-none cursor-pointer text-left select-none ${className}`}
      style={style}
      data-testid="limits-board"
      aria-label="Account limits board — click to expand"
      title="Account limits — click to expand"
    >
      {/* Brass mounting nail + cord */}
      <PixelSvg
        rects={hangerRects}
        width={HANGER_GRID[0].length}
        height={HANGER_GRID.length}
        unit={artUnit}
        className="pointer-events-none block"
      />

      {/* Wooden pixel-art frame */}
      <div
        className="relative shadow-pixel"
        style={{
          padding: 3,
          background: LIMITS_BOARD_FRAME_WOOD,
          outline: `2px solid ${LIMITS_BOARD_FRAME_OUTER}`,
          borderTop: `2px solid ${LIMITS_BOARD_FRAME_HIGHLIGHT}`,
          borderLeft: `2px solid ${LIMITS_BOARD_FRAME_HIGHLIGHT}`,
          borderRight: `2px solid ${LIMITS_BOARD_FRAME_SHADOW}`,
          borderBottom: `2px solid ${LIMITS_BOARD_FRAME_SHADOW}`,
        }}
      >
        {/* Four brass corner pins */}
        <span
          className="absolute top-1 left-1 w-2 h-2 pointer-events-none"
          style={{ background: LIMITS_BOARD_PIN_COLOR }}
        />
        <span
          className="absolute top-1 right-1 w-2 h-2 pointer-events-none"
          style={{ background: LIMITS_BOARD_PIN_COLOR }}
        />
        <span
          className="absolute bottom-1 left-1 w-2 h-2 pointer-events-none"
          style={{ background: LIMITS_BOARD_PIN_COLOR }}
        />
        <span
          className="absolute bottom-1 right-1 w-2 h-2 pointer-events-none"
          style={{ background: LIMITS_BOARD_PIN_COLOR }}
        />

        {/* Dark slate board face */}
        <div
          className="flex flex-col"
          style={{
            background: LIMITS_BOARD_SURFACE_BG,
            border: `2px solid ${LIMITS_BOARD_FRAME_OUTER}`,
          }}
        >
          {/* Account rows grouped into sideways columns so the board stays within the wall band */}
          {rows.length === 0 ? (
            <>
              {renderHeaderStrip(true)}
              <div className="px-6 py-4 text-2xs leading-none text-text-muted whitespace-nowrap">
                No accounts
              </div>
            </>
          ) : (
            <div className="flex flex-row items-stretch" data-testid="limits-board-columns">
              {columns.map((colRows, colIdx) => (
                <div
                  key={colIdx}
                  className="flex flex-col"
                  style={
                    colIdx > 0
                      ? { borderLeft: `1px solid ${LIMITS_BOARD_DIVIDER_COLOR}` }
                      : undefined
                  }
                >
                  {renderHeaderStrip(colIdx === 0)}
                  <div className="flex flex-col">
                    {colRows.map((row, idx) => (
                      <div
                        key={row.id}
                        className="flex items-center justify-between gap-4 px-4 py-1 whitespace-nowrap"
                        style={
                          idx > 0
                            ? { borderTop: `1px solid ${LIMITS_BOARD_DIVIDER_COLOR}` }
                            : undefined
                        }
                        data-testid="limits-board-row"
                        data-account-id={row.id}
                        data-agent-kind={row.agentKind}
                        data-active={String(row.active)}
                        data-stale={String(row.stale)}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="w-8 h-8 flex items-center justify-center shrink-0">
                            {row.active && (
                              <span
                                className="inline-flex items-center justify-center"
                                data-testid="active-marker"
                                title={`Active ${row.toolLabel} account`}
                              >
                                <PixelSvg
                                  rects={activeRects}
                                  width={ACTIVE_DIAMOND_GRID[0].length}
                                  height={ACTIVE_DIAMOND_GRID.length}
                                  unit={1.5}
                                />
                              </span>
                            )}
                          </span>
                          <span
                            className="shrink-0"
                            style={{
                              width: 8,
                              height: 8,
                              background: row.badgeColor,
                              border: `1px solid ${LIMITS_BOARD_FRAME_OUTER}`,
                            }}
                            data-testid="badge-swatch"
                            data-badge-color={row.badgeColor}
                          />
                          <span
                            className="leading-none text-text truncate max-w-[76px]"
                            style={{ fontSize: '12px' }}
                            title={`${row.label} (${row.toolLabel})`}
                          >
                            {row.label}
                          </span>
                        </div>

                        <div
                          className="flex items-center gap-3 shrink-0"
                          style={{ opacity: row.stale ? LIMITS_STALE_OPACITY : 1 }}
                          data-testid="usage-metrics"
                          data-stale={String(row.stale)}
                        >
                          <CompactBar windowName="5h" bar={row.fiveHour} />
                          <CompactBar windowName="weekly" bar={row.weekly} />
                          <span className="min-w-[28px] text-right inline-flex justify-end">
                            <PixelText
                              text={row.resetShort}
                              scale={1.5}
                              className="text-text-muted leading-none"
                              style={{ fontSize: '12px' }}
                            />
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </button>
  );
}
