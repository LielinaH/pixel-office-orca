import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { LIMITS_BOARD_FALLBACK_WIDTH_PX, LIMITS_BOARD_Z_INDEX } from '../constants.js';
import type { OfficeState } from '../office/engine/officeState.js';
import { LimitsBoard } from './LimitsBoard.js';
import type { Account, WallAnchor, WallAnchorMemo } from './limitsBoardModel.js';
import {
  computeWallBoardPlacement,
  createWallAnchorMemo,
  estimateWallBoardNaturalHeight,
  normalizeWallAnchor,
} from './limitsBoardModel.js';
import { LimitsBoardOverlay } from './LimitsBoardOverlay.js';

interface WallLimitsBoardProps {
  officeState: OfficeState;
  accounts: readonly Account[];
  containerRef: React.RefObject<HTMLDivElement | null>;
  zoom: number;
  panRef: React.RefObject<{ x: number; y: number }>;
  /** Optional explicit world-space anchor; defaults to a clear spot on the top wall. */
  anchor?: Partial<WallAnchor> & { x: number; y: number };
  /** Render the empty board when no accounts are present (false by default). */
  showWhenEmpty?: boolean;
  /** Fixed timestamp in ms for deterministic rendering/tests. */
  nowMs?: number;
  /** Optional external overlay handler; when omitted, manages its own modal state. */
  onOpenOverlay?: () => void;
}

/**
 * Projects `<LimitsBoard>` onto the office wall in world coordinates so it pans,
 * scales with office zoom, and stays anchored inside the wall band.
 */
export function WallLimitsBoard({
  officeState,
  accounts,
  containerRef,
  zoom,
  panRef,
  anchor,
  showWhenEmpty = false,
  nowMs,
  onOpenOverlay,
}: WallLimitsBoardProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const anchorMemoRef = useRef<WallAnchorMemo | null>(null);
  if (!anchorMemoRef.current) {
    anchorMemoRef.current = createWallAnchorMemo();
  }
  const [internalOpen, setInternalOpen] = useState(false);

  useEffect(() => {
    if (accounts.length === 0 && !showWhenEmpty) return;
    let rafId = 0;
    let lastLeft = '';
    let lastTop = '';
    let lastTransform = '';

    const syncPosition = () => {
      const container = containerRef.current;
      const wrapper = wrapperRef.current;
      if (container && wrapper) {
        const layout = officeState.getLayout();
        const wallPoint = anchor
          ? normalizeWallAnchor(anchor)
          : anchorMemoRef.current!.get(layout, officeState.layoutVersion ?? 0);
        const dpr = window.devicePixelRatio || 1;
        const boardWidth = wrapper.offsetWidth || LIMITS_BOARD_FALLBACK_WIDTH_PX;
        const boardHeight = wrapper.offsetHeight || estimateWallBoardNaturalHeight(accounts.length);
        const placement = computeWallBoardPlacement({
          anchor: wallPoint,
          layout,
          containerRect: container.getBoundingClientRect(),
          zoom,
          pan: panRef.current,
          dpr,
          boardWidth,
          boardHeight,
        });
        const left = `${Math.round(placement.left)}px`;
        const top = `${Math.round(placement.top)}px`;
        const transform = `translate(-50%, -50%) scale(${placement.scale.toFixed(4)})`;
        if (left !== lastLeft) {
          wrapper.style.left = left;
          lastLeft = left;
        }
        if (top !== lastTop) {
          wrapper.style.top = top;
          lastTop = top;
        }
        if (transform !== lastTransform) {
          wrapper.style.transform = transform;
          lastTransform = transform;
        }
      }
      rafId = requestAnimationFrame(syncPosition);
    };

    syncPosition();
    return () => cancelAnimationFrame(rafId);
  }, [officeState, accounts.length, showWhenEmpty, containerRef, zoom, panRef, anchor]);

  if (accounts.length === 0 && !showWhenEmpty) {
    return null;
  }

  const handleBoardClick = () => {
    if (onOpenOverlay) {
      onOpenOverlay();
    } else {
      setInternalOpen(true);
    }
  };

  const overlay =
    onOpenOverlay === undefined ? (
      <LimitsBoardOverlay
        isOpen={internalOpen}
        onClose={() => setInternalOpen(false)}
        accounts={accounts}
        nowMs={nowMs}
      />
    ) : null;

  return (
    <>
      <div
        ref={wrapperRef}
        className="absolute pointer-events-auto"
        style={{ zIndex: LIMITS_BOARD_Z_INDEX, transformOrigin: 'center center' }}
        data-testid="wall-limits-board-anchor"
      >
        <LimitsBoard accounts={accounts} nowMs={nowMs} onClick={handleBoardClick} />
      </div>
      {overlay && typeof document !== 'undefined' ? createPortal(overlay, document.body) : overlay}
    </>
  );
}
