import { useEffect, useRef, useState } from 'react';

import { Modal } from '../components/ui/Modal.js';
import { colorRuns } from '../components/ui/pixelGrid.js';
import { PixelSvg } from '../components/ui/PixelSvg.js';
import { PixelText } from '../components/ui/PixelText.js';
import {
  LIMITS_ACTIVE_MARKER_COLOR,
  LIMITS_BAR_BORDER_COLOR,
  LIMITS_BAR_COLOR_DANGER,
  LIMITS_BAR_COLOR_OK,
  LIMITS_BAR_COLOR_UNKNOWN,
  LIMITS_BAR_COLOR_WARN,
  LIMITS_BAR_TRACK_COLOR,
  LIMITS_BAR_UNKNOWN_TEXT_COLOR,
  LIMITS_BOARD_DIVIDER_COLOR,
  LIMITS_BOARD_FRAME_OUTER,
  LIMITS_BOARD_HEADER_BG,
  LIMITS_BOARD_SURFACE_BG,
  LIMITS_BOARD_TICK_MS,
  LIMITS_OVERLAY_BAR_HEIGHT_PX,
  LIMITS_OVERLAY_MAX_WIDTH_PX,
  LIMITS_OVERLAY_Z_INDEX,
  LIMITS_STALE_OPACITY,
} from '../constants.js';
import type { Account, LimitBarView } from './limitsBoardModel.js';
import {
  buildLimitsBoardRows,
  computeOverlayLayout,
  computeOverlayLayoutForContentWidth,
} from './limitsBoardModel.js';

interface LimitsBoardOverlayProps {
  isOpen: boolean;
  onClose: () => void;
  accounts: readonly Account[];
  /** Fixed timestamp in ms for deterministic rendering/tests. */
  nowMs?: number;
  /** Optional containing panel width (CSS px) for deterministic responsive testing. */
  panelWidth?: number;
}

const ACTIVE_DIAMOND_GRID = ['..a..', '.aaa.', 'aaaaa', '.aaa.', '..a..'] as const;

function useNow(isOpen: boolean, fixedNowMs: number | undefined): number {
  const [now, setNow] = useState(() => fixedNowMs ?? Date.now());
  useEffect(() => {
    if (!isOpen || fixedNowMs !== undefined) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), LIMITS_BOARD_TICK_MS);
    return () => clearInterval(id);
  }, [isOpen, fixedNowMs]);
  return fixedNowMs ?? now;
}

function OverlayBar({
  windowName,
  bar,
  width,
}: {
  windowName: '5h' | 'weekly';
  bar: LimitBarView;
  width: number;
}) {
  const isUnknown = bar.level === 'unknown' || bar.pct === null;
  return (
    <div
      className="relative flex items-center justify-center shrink-0 overflow-hidden"
      style={{
        width,
        height: LIMITS_OVERLAY_BAR_HEIGHT_PX,
        background: isUnknown ? LIMITS_BAR_COLOR_UNKNOWN : LIMITS_BAR_TRACK_COLOR,
        border: `2px solid ${LIMITS_BAR_BORDER_COLOR}`,
      }}
      data-testid={`overlay-limit-bar-${windowName}`}
      data-bar-level={bar.level}
      data-bar-pct={bar.pct ?? 'unknown'}
    >
      {isUnknown ? (
        <span
          className="text-2xs leading-none select-none"
          style={{ color: LIMITS_BAR_UNKNOWN_TEXT_COLOR }}
        >
          ?
        </span>
      ) : (
        <>
          <div
            className="absolute left-0 top-0 bottom-0"
            style={{
              width: `${bar.pct}%`,
              background: bar.color,
            }}
          />
          <PixelText text={bar.text} scale={1.5} shadow className="relative text-2xs text-text" />
        </>
      )}
    </div>
  );
}

/**
 * Expanded HTML overlay modal opened when clicking the wall-mounted limits board.
 * Renders the exact same sorted account rows with larger bars, tool labels, and detailed reset times.
 */
export function LimitsBoardOverlay({
  isOpen,
  onClose,
  accounts,
  nowMs,
  panelWidth,
}: LimitsBoardOverlayProps) {
  const effectiveNow = useNow(isOpen, nowMs);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [measuredContentWidth, setMeasuredContentWidth] = useState<number | null>(null);

  useEffect(() => {
    if (!isOpen || panelWidth !== undefined) return;
    const el = overlayRef.current;
    if (!el) return;

    const updateWidth = () => {
      const width = el.clientWidth || el.getBoundingClientRect().width;
      if (width > 0) {
        setMeasuredContentWidth(width);
      }
    };
    updateWidth();

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isOpen, panelWidth]);

  const layout =
    panelWidth !== undefined
      ? computeOverlayLayout(panelWidth)
      : measuredContentWidth !== null
        ? computeOverlayLayoutForContentWidth(measuredContentWidth)
        : computeOverlayLayout(
            typeof window !== 'undefined' ? window.innerWidth : LIMITS_OVERLAY_MAX_WIDTH_PX,
          );

  const rows = buildLimitsBoardRows(accounts, effectiveNow);
  const activeRects = colorRuns(ACTIVE_DIAMOND_GRID).map(
    ([x, y, w]) => [x, y, w, LIMITS_ACTIVE_MARKER_COLOR] as const,
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Account Limits"
      zIndex={LIMITS_OVERLAY_Z_INDEX}
      className="w-[min(640px,100%)]"
    >
      <div
        ref={overlayRef}
        className="pb-6 flex flex-col gap-6 min-w-0"
        style={{ paddingLeft: layout.paddingX, paddingRight: layout.paddingX }}
        data-testid="limits-overlay"
      >
        <div
          className="border-2 min-w-0 max-w-full overflow-hidden"
          style={{
            background: LIMITS_BOARD_SURFACE_BG,
            borderColor: LIMITS_BOARD_FRAME_OUTER,
          }}
        >
          <div
            className="grid items-center py-4 text-xs text-text-muted"
            style={{
              gridTemplateColumns: layout.gridTemplateColumns,
              columnGap: layout.colGap,
              paddingLeft: layout.paddingX,
              paddingRight: layout.paddingX,
              background: LIMITS_BOARD_HEADER_BG,
              borderBottom: `1px solid ${LIMITS_BOARD_DIVIDER_COLOR}`,
            }}
          >
            <span className="min-w-0 truncate">Account</span>
            <span
              className="text-center shrink-0"
              style={{ width: layout.barWidth }}
              title="5-hour"
            >
              {layout.resetWrapsBelow ? '5h' : '5-hour'}
            </span>
            <span
              className="text-center shrink-0"
              style={{ width: layout.barWidth }}
              title="Weekly"
            >
              {layout.resetWrapsBelow ? 'Wk' : 'Weekly'}
            </span>
            {!layout.resetWrapsBelow && <span className="text-right">Resets</span>}
          </div>

          {rows.length === 0 ? (
            <div className="px-10 py-12 text-sm text-text-muted text-center">
              No accounts reported yet.
            </div>
          ) : (
            <div className="flex flex-col">
              {rows.map((row, idx) => (
                <div
                  key={row.id}
                  className="grid items-center py-6 min-w-0"
                  style={{
                    gridTemplateColumns: layout.gridTemplateColumns,
                    columnGap: layout.colGap,
                    paddingLeft: layout.paddingX,
                    paddingRight: layout.paddingX,
                    borderTop: idx > 0 ? `1px solid ${LIMITS_BOARD_DIVIDER_COLOR}` : undefined,
                  }}
                  data-testid="limits-overlay-row"
                  data-account-id={row.id}
                  data-agent-kind={row.agentKind}
                  data-active={String(row.active)}
                  data-stale={String(row.stale)}
                  data-reset-layout={layout.resetWrapsBelow ? 'below' : 'inline'}
                >
                  <div className="flex items-start gap-4 min-w-0">
                    <span className="w-10 h-10 flex items-center justify-center shrink-0 mt-2">
                      {row.active && (
                        <span
                          className="inline-flex items-center justify-center"
                          data-testid="overlay-active-marker"
                          title={`Active ${row.toolLabel} account`}
                        >
                          <PixelSvg
                            rects={activeRects}
                            width={ACTIVE_DIAMOND_GRID[0].length}
                            height={ACTIVE_DIAMOND_GRID.length}
                            unit={2}
                          />
                        </span>
                      )}
                    </span>
                    <span
                      className="shrink-0 mt-3"
                      style={{
                        width: 12,
                        height: 12,
                        background: row.badgeColor,
                        border: `1px solid ${LIMITS_BOARD_FRAME_OUTER}`,
                      }}
                      data-testid="overlay-badge-swatch"
                      data-badge-color={row.badgeColor}
                    />
                    <div className="flex flex-col min-w-0 flex-1">
                      <div className="flex items-center gap-4 min-w-0">
                        <span
                          className={`${layout.resetWrapsBelow ? 'text-xs' : 'text-base'} leading-none text-text truncate min-w-0`}
                          title={row.label}
                        >
                          {row.label}
                        </span>
                        {!layout.resetWrapsBelow && row.active && (
                          <span
                            className="px-3 py-1 leading-none border shrink-0"
                            style={{
                              fontSize: '11px',
                              color: LIMITS_ACTIVE_MARKER_COLOR,
                              borderColor: LIMITS_ACTIVE_MARKER_COLOR,
                            }}
                          >
                            ACTIVE
                          </span>
                        )}
                        {!layout.resetWrapsBelow && row.stale && (
                          <span
                            className="px-3 py-1 leading-none border text-text-muted shrink-0"
                            style={{
                              fontSize: '11px',
                              borderColor: LIMITS_BAR_BORDER_COLOR,
                            }}
                            data-testid="stale-badge"
                          >
                            STALE
                          </span>
                        )}
                      </div>
                      {!layout.resetWrapsBelow && (
                        <span className="text-2xs leading-none text-text-muted mt-2 truncate">
                          {row.toolLabel}
                        </span>
                      )}
                    </div>
                  </div>

                  <div
                    className="contents"
                    style={{ opacity: row.stale ? LIMITS_STALE_OPACITY : 1 }}
                    data-testid="overlay-usage-metrics"
                    data-stale={String(row.stale)}
                  >
                    <div style={{ opacity: row.stale ? LIMITS_STALE_OPACITY : 1 }}>
                      <OverlayBar windowName="5h" bar={row.fiveHour} width={layout.barWidth} />
                    </div>
                    <div style={{ opacity: row.stale ? LIMITS_STALE_OPACITY : 1 }}>
                      <OverlayBar windowName="weekly" bar={row.weekly} width={layout.barWidth} />
                    </div>
                    {!layout.resetWrapsBelow && (
                      <div
                        className="text-right flex justify-end"
                        style={{ opacity: row.stale ? LIMITS_STALE_OPACITY : 1 }}
                        data-testid="overlay-reset-time"
                      >
                        <PixelText
                          text={row.resetLong}
                          scale={1.5}
                          className="text-xs text-text-muted leading-none"
                        />
                      </div>
                    )}
                  </div>

                  {layout.resetWrapsBelow && (
                    <div className="col-span-full flex flex-wrap items-center justify-between gap-x-6 gap-y-2 mt-3 pl-26 min-w-0">
                      <div className="flex flex-wrap items-center gap-4 min-w-0">
                        <span className="text-2xs leading-none text-text-muted truncate">
                          {row.toolLabel}
                        </span>
                        {row.active && (
                          <span
                            className="px-3 py-1 leading-none border shrink-0"
                            style={{
                              fontSize: '11px',
                              color: LIMITS_ACTIVE_MARKER_COLOR,
                              borderColor: LIMITS_ACTIVE_MARKER_COLOR,
                            }}
                          >
                            ACTIVE
                          </span>
                        )}
                        {row.stale && (
                          <span
                            className="px-3 py-1 leading-none border text-text-muted shrink-0"
                            style={{
                              fontSize: '11px',
                              borderColor: LIMITS_BAR_BORDER_COLOR,
                            }}
                            data-testid="stale-badge"
                          >
                            STALE
                          </span>
                        )}
                      </div>
                      <div
                        className="text-right inline-flex items-center gap-3 text-2xs text-text-muted shrink-0"
                        style={{ opacity: row.stale ? LIMITS_STALE_OPACITY : 1 }}
                        data-testid="overlay-reset-time"
                      >
                        <span>Resets</span>
                        <PixelText
                          text={row.resetLong}
                          scale={1.5}
                          className="text-2xs text-text-muted leading-none"
                        />
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Colour legend */}
        <div className="flex flex-wrap items-center gap-10 text-2xs text-text-muted">
          <span className="inline-flex items-center gap-4">
            <span className="w-8 h-8 inline-block" style={{ background: LIMITS_BAR_COLOR_OK }} />
            <span>{'<70%'}</span>
          </span>
          <span className="inline-flex items-center gap-4">
            <span className="w-8 h-8 inline-block" style={{ background: LIMITS_BAR_COLOR_WARN }} />
            <span>70–89%</span>
          </span>
          <span className="inline-flex items-center gap-4">
            <span
              className="w-8 h-8 inline-block"
              style={{ background: LIMITS_BAR_COLOR_DANGER }}
            />
            <span>90%+</span>
          </span>
          <span className="inline-flex items-center gap-4">
            <span
              className="w-8 h-8 inline-block"
              style={{ background: LIMITS_BAR_COLOR_UNKNOWN }}
            />
            <span>? unknown</span>
          </span>
          <span style={{ opacity: LIMITS_STALE_OPACITY }}>Faded = stale</span>
        </div>
      </div>
    </Modal>
  );
}
