import { Fragment, useEffect, useRef, useState } from 'react';

import { Button } from '../../components/ui/Button.js';
import { PixelIcon } from '../../components/ui/PixelIcon.js';
import {
  BUBBLE_FADE_DURATION_SEC,
  BUBBLE_SITTING_OFFSET_PX,
  BUBBLE_VERTICAL_OFFSET_PX,
  CHARACTER_SITTING_OFFSET_PX,
  CONTEXT_GAUGE_GAP_PX,
  CONTEXT_GAUGE_HEIGHT_PX,
  CONTEXT_GAUGE_WIDTH_PX,
  OVERLAY_BUBBLE_Z_INDEX,
  OVERLAY_LABEL_SELECTED_Z_INDEX,
  OVERLAY_LABEL_Z_INDEX,
  TEAM_LEAD_COLOR,
  TEAM_ROLE_COLOR,
  TOOL_OVERLAY_GAP_PX,
  TOOL_OVERLAY_VERTICAL_OFFSET,
} from '../../constants.js';
import type { SubagentCharacter } from '../../hooks/useExtensionMessages.js';
import { accountBadgeColor } from '../../limits/limitsBoardModel.js';
import { startVisibleAnimation } from '../../visibility.js';
import { ContextBar } from '../ContextBar.js';
import { contextLeft } from '../contextGauge.js';
import type { OfficeState } from '../engine/officeState.js';
import { overlayProjection } from '../projection.js';
import { getCachedSprite } from '../sprites/spriteCache.js';
import { BUBBLE_PERMISSION_SPRITE, BUBBLE_WAITING_SPRITE } from '../sprites/spriteData.js';
import type { ToolActivity } from '../types.js';
import { CharacterState } from '../types.js';

function resolveAgentKind(agentKind?: string, accountId?: string): string | undefined {
  const raw = agentKind?.toLowerCase();
  if (raw) return raw === 'agy' ? 'antigravity' : raw;
  const id = accountId?.toLowerCase() ?? '';
  if (id.includes('claude')) return 'claude';
  if (id.includes('antigravity') || id.includes('agy')) return 'antigravity';
  if (id.includes('codex')) return 'codex';
  if (id.includes('copilot')) return 'copilot';
  if (id.includes('opencode')) return 'opencode';
  return undefined;
}

function PixelAgentLogo({ kind }: { kind?: string }) {
  if (!kind) return null;
  const props = {
    width: 14,
    height: 14,
    viewBox: '0 0 12 12',
    shapeRendering: 'crispEdges' as const,
    className: 'shrink-0',
    'aria-hidden': true as const,
  };
  if (kind === 'claude') {
    return (
      <svg {...props}>
        <rect x="5" y="1" width="2" height="10" fill="#D97757" />
        <rect x="1" y="5" width="10" height="2" fill="#D97757" />
        <rect x="2" y="2" width="2" height="2" fill="#D97757" />
        <rect x="8" y="2" width="2" height="2" fill="#D97757" />
        <rect x="2" y="8" width="2" height="2" fill="#D97757" />
        <rect x="8" y="8" width="2" height="2" fill="#D97757" />
        <rect x="4" y="4" width="4" height="4" fill="#E89173" />
        <rect x="5" y="5" width="2" height="2" fill="#F8C8B8" />
      </svg>
    );
  }
  if (kind === 'antigravity' || kind === 'gemini') {
    return (
      <svg {...props}>
        <rect x="5" y="0" width="2" height="12" fill="#60A5FA" />
        <rect x="0" y="5" width="12" height="2" fill="#60A5FA" />
        <rect x="4" y="3" width="4" height="6" fill="#818CF8" />
        <rect x="3" y="4" width="6" height="4" fill="#818CF8" />
        <rect x="5" y="4" width="2" height="4" fill="#C4B5FD" />
        <rect x="4" y="5" width="4" height="2" fill="#C4B5FD" />
        <rect x="5" y="5" width="2" height="2" fill="#FFFFFF" />
      </svg>
    );
  }
  if (kind === 'codex') {
    return (
      <svg {...props}>
        <rect x="3" y="1" width="6" height="2" fill="#10B981" />
        <rect x="3" y="9" width="6" height="2" fill="#10B981" />
        <rect x="1" y="3" width="2" height="6" fill="#10B981" />
        <rect x="9" y="3" width="2" height="6" fill="#10B981" />
        <rect x="4" y="3" width="4" height="1" fill="#6EE7B7" />
        <rect x="4" y="8" width="4" height="1" fill="#6EE7B7" />
        <rect x="5" y="5" width="2" height="2" fill="#A7F3D0" />
      </svg>
    );
  }
  if (kind === 'copilot') {
    return (
      <svg {...props}>
        <rect x="2" y="2" width="8" height="2" fill="#38BDF8" />
        <rect x="1" y="4" width="10" height="5" fill="#38BDF8" />
        <rect x="2" y="5" width="3" height="3" fill="#0F172A" />
        <rect x="7" y="5" width="3" height="3" fill="#0F172A" />
        <rect x="3" y="6" width="1" height="2" fill="#E0F2FE" />
        <rect x="8" y="6" width="1" height="2" fill="#E0F2FE" />
        <rect x="3" y="9" width="6" height="1" fill="#0284C7" />
      </svg>
    );
  }
  if (kind === 'opencode' || kind === 'opencode2') {
    return (
      <svg {...props}>
        <rect x="1" y="2" width="10" height="8" fill="#1E293B" />
        <rect x="2" y="4" width="1" height="1" fill="#A3E635" />
        <rect x="3" y="5" width="1" height="1" fill="#A3E635" />
        <rect x="4" y="6" width="1" height="1" fill="#A3E635" />
        <rect x="3" y="7" width="1" height="1" fill="#A3E635" />
        <rect x="2" y="8" width="1" height="1" fill="#A3E635" />
        <rect x="6" y="8" width="4" height="1" fill="#A3E635" />
      </svg>
    );
  }
  return null;
}

// Both turn-end states show the green checkmark bubble. A finished turn (Stop)
// shows ONLY the checkmark (the label falls through to its normal idle text);
// going idle waiting on the user (Notification(idle_prompt)) additionally
// surfaces this label. Driven by Character.waitingAwaitingInput.
const WAITING_INPUT_ACTIVITY_TEXT = 'Waiting for input';

interface ToolOverlayProps {
  officeState: OfficeState;
  agents: number[];
  agentTools: Record<number, ToolActivity[]>;
  subagentTools: Record<number, Record<string, ToolActivity[]>>;
  subagentCharacters: SubagentCharacter[];
  containerRef: React.RefObject<HTMLDivElement | null>;
  zoom: number;
  panRef: React.RefObject<{ x: number; y: number }>;
  onCloseAgent: (id: number) => void;
  alwaysShowOverlay: boolean;
}

/** Derive a short human-readable activity string from tools/status */
function getActivityText(
  agentId: number,
  agentTools: Record<number, ToolActivity[]>,
  isActive: boolean,
  bubbleType: 'permission' | 'waiting' | null,
  waitingAwaitingInput: boolean,
): string {
  if (bubbleType === 'permission') return 'Needs approval';
  // Only the idle case ("Waiting for input") gets a dedicated label. A finished
  // turn (Stop, waitingAwaitingInput=false) falls through so the checkmark alone
  // signals "done", same as the original behavior.
  if (bubbleType === 'waiting' && waitingAwaitingInput) return WAITING_INPUT_ACTIVITY_TEXT;

  const tools = agentTools[agentId];
  if (tools && tools.length > 0) {
    // Find the latest non-done tool
    const activeTool = [...tools].reverse().find((t) => !t.done);
    if (activeTool) {
      if (activeTool.permissionWait) return 'Needs approval';
      return activeTool.status;
    }
    // All tools done but agent still active (mid-turn) — keep showing last tool status
    if (isActive) {
      const lastTool = tools[tools.length - 1];
      if (lastTool) return lastTool.status;
    }
  }

  return 'Idle';
}

/** A speech-bubble sprite blitted into a DOM canvas. Bubbles live in the DOM
 *  (not the office canvas) so they can stack ABOVE the status label panels —
 *  canvas content can never out-paint the DOM overlay. */
function OverlayBubble({ cached, dpr }: { cached: HTMLCanvasElement; dpr: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = cached.width;
    canvas.height = cached.height;
    canvas.getContext('2d')?.drawImage(cached, 0, 0);
  }, [cached]);
  return (
    <canvas
      ref={canvasRef}
      className="block"
      style={{ width: cached.width / dpr, height: cached.height / dpr }}
    />
  );
}

export function ToolOverlay({
  officeState,
  agents,
  agentTools,
  subagentTools,
  subagentCharacters,
  containerRef,
  zoom,
  panRef,
  onCloseAgent,
  alwaysShowOverlay,
}: ToolOverlayProps) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const tick = () => {
      setTick((n) => n + 1);
    };
    return startVisibleAnimation(tick, {
      element: containerRef.current ?? undefined,
      idle: () =>
        officeState.characters.size === 0 && !officeState.greeter && officeState.pets.length === 0,
    });
  }, [officeState, containerRef]);

  const el = containerRef.current;
  if (!el) return null;
  // dpr is also needed to size the bubble canvases in CSS px (OverlayBubble).
  const dpr = window.devicePixelRatio || 1;
  const project = overlayProjection(
    officeState.getLayout(),
    el.getBoundingClientRect(),
    zoom,
    panRef.current,
    dpr,
  );

  const selectedId = officeState.selectedAgentId;
  const hoveredId = officeState.hoveredAgentId;
  // Hovering a sub-agent swaps its lead's label for its own (they'd overlap).
  const hoveredSubParentId =
    hoveredId !== null
      ? subagentCharacters.find((s) => s.id === hoveredId)?.parentAgentId
      : undefined;

  // All character IDs
  const allIds = [...agents, ...subagentCharacters.map((s) => s.id)];

  return (
    <>
      {allIds.map((id) => {
        const ch = officeState.characters.get(id);
        if (!ch) return null;

        const isSelected = selectedId === id;
        const isHovered = hoveredId === id;
        const isSub = ch.isSubagent;

        // Speech bubble (permission dots / done checkmark) — rendered here in
        // the DOM, above the label panels (OVERLAY_BUBBLE_Z_INDEX over the label panels), for every
        // character regardless of label visibility. Mirrors the geometry the
        // canvas renderer used. The idle "Waiting for input" state speaks
        // through its label, not a bubble.
        let bubbleNode = null;
        // Screen y of the bubble's top edge, when one shows: the label stacks above it.
        let bubbleTop: number | null = null;
        if (ch.bubbleType && !(ch.bubbleType === 'waiting' && ch.waitingAwaitingInput)) {
          const cachedBubble = getCachedSprite(
            ch.bubbleType === 'permission' ? BUBBLE_PERMISSION_SPRITE : BUBBLE_WAITING_SPRITE,
            zoom,
          );
          const bubbleSittingOff = ch.state === CharacterState.TYPE ? BUBBLE_SITTING_OFFSET_PX : 0;
          const alpha =
            ch.bubbleType === 'waiting' && ch.bubbleTimer < BUBBLE_FADE_DURATION_SEC
              ? ch.bubbleTimer / BUBBLE_FADE_DURATION_SEC
              : 1;
          bubbleTop =
            project.toScreenY(ch.y + bubbleSittingOff - BUBBLE_VERTICAL_OFFSET_PX) -
            (cachedBubble.height + zoom) / dpr;
          bubbleNode = (
            <div
              className="absolute -translate-x-1/2 pointer-events-none"
              style={{
                left: project.toScreenX(ch.x),
                // Bubble bottom sits one sprite pixel above the character's
                // anchor: project the anchor, then lift by the bubble's own
                // device-pixel height plus one zoomed pixel, in CSS px.
                top: bubbleTop,
                opacity: alpha,
                zIndex: OVERLAY_BUBBLE_Z_INDEX,
              }}
            >
              <OverlayBubble cached={cachedBubble} dpr={dpr} />
            </div>
          );
        }

        // Orca uses explicit question/blocked markers while keeping the same core bubble states.
        if (
          ch.accountLabel &&
          (ch.bubbleType === 'permission' ||
            (ch.bubbleType === 'waiting' && ch.waitingAwaitingInput))
        ) {
          const marker = ch.bubbleType === 'permission' ? '!' : '?';
          bubbleTop = project.toScreenY(ch.y - BUBBLE_VERTICAL_OFFSET_PX) - 24;
          bubbleNode = (
            <div
              className="absolute -translate-x-1/2 pointer-events-none pixel-panel text-center"
              aria-label={marker === '!' ? 'Blocked' : 'Waiting for input'}
              style={{
                left: project.toScreenX(ch.x),
                top: bubbleTop,
                width: 24,
                height: 24,
                fontSize: 20,
                lineHeight: '24px',
                color: 'var(--color-status-permission)',
                zIndex: OVERLAY_BUBBLE_Z_INDEX,
              }}
            >
              {marker}
            </div>
          );
        }

        // Only show the label for hovered or selected agents (unless
        // always-show is on) — the bubble renders regardless.
        if (!alwaysShowOverlay && !isSelected && !isHovered) {
          return bubbleNode && <Fragment key={id}>{bubbleNode}</Fragment>;
        }

        // Position above character: the sprite's top edge (the tallest hair
        // reaches it), or the bubble's when one shows over the head.
        const sittingOffset = ch.state === CharacterState.TYPE ? CHARACTER_SITTING_OFFSET_PX : 0;
        const screenX = project.toScreenX(ch.x);
        const screenY = project.toScreenY(ch.y + sittingOffset - TOOL_OVERLAY_VERTICAL_OFFSET);
        const labelBottom = Math.min(screenY, bubbleTop ?? screenY) - TOOL_OVERLAY_GAP_PX;

        // A "Done" agent (finished turn: waiting bubble without awaitingInput)
        // shows ONLY its floating green checkmark bubble, never the label panel
        // (the panel would cover the bubble). Render an empty positioned marker
        // so overlay counts stay stable and hover/select can still bring the
        // panel back. When always-show is off, the early return above already
        // keeps the panel hidden for idle agents.
        // Likewise for a label that gives way: a sub-agent's shows only while
        // hovered or selected, even with always-show on (the lead's label
        // already names the subtask), and a hovered sub-agent's lead hides
        // its own so the sub's isn't covered.
        const isDone = ch.bubbleType === 'waiting' && !ch.waitingAwaitingInput;
        const givesWay = (isSub && !isSelected && !isHovered) || id === hoveredSubParentId;
        if ((isDone && !isSelected && !isHovered) || givesWay) {
          return (
            <Fragment key={id}>
              {bubbleNode}
              <div
                className="absolute"
                style={{ left: screenX, top: screenY, pointerEvents: 'none' }}
                data-testid="agent-overlay"
                data-agent-id={id}
              />
            </Fragment>
          );
        }

        // Get activity text
        const hasWaitingBubble = ch.bubbleType === 'waiting';
        const subHasPermission = isSub && ch.bubbleType === 'permission';
        let activityText: string;
        if (hasWaitingBubble && ch.waitingAwaitingInput) {
          // Idle, waiting on the user -> dedicated label. A finished turn (Stop)
          // shows only the checkmark and falls through to the normal idle text.
          activityText = WAITING_INPUT_ACTIVITY_TEXT;
        } else if (isSub) {
          if (subHasPermission) {
            activityText = 'Needs approval';
          } else {
            // Hover shows the subtask title; SELECTING the sub reveals its live
            // tool activity (watched sub-agents stream it via subagentToolStart).
            const sub = subagentCharacters.find((s) => s.id === id);
            const rows = sub ? subagentTools[sub.parentAgentId]?.[sub.parentToolId] : undefined;
            const activeRow =
              isSelected && rows ? [...rows].reverse().find((t) => !t.done) : undefined;
            activityText = activeRow?.status ?? (sub?.label || 'Subtask');
          }
        } else {
          activityText = getActivityText(
            id,
            agentTools,
            ch.isActive,
            ch.bubbleType,
            ch.waitingAwaitingInput ?? false,
          );
        }

        // Determine dot color
        const tools = agentTools[id];
        const hasPermission = subHasPermission || tools?.some((t) => t.permissionWait && !t.done);
        const hasActiveTools = tools?.some((t) => !t.done);
        const isActive = ch.isActive;
        const hasWaiting = ch.bubbleType === 'waiting';

        let dotColor: string | null = null;
        if (hasPermission || hasWaiting) {
          dotColor = 'var(--color-status-permission)';
        } else if (isActive && hasActiveTools) {
          dotColor = 'var(--color-status-active)';
        }

        // Team info
        const teamRoleLabel = ch.isTeamLead
          ? 'LEAD'
          : ch.agentName && ch.agentName !== ch.accountLabel
            ? ch.agentName
            : null;
        const logoKind = resolveAgentKind(ch.agentKind, ch.accountId);
        const logoNode = PixelAgentLogo({ kind: logoKind });

        // Context gauge. Every agent gets one — lead, teammate, adopted,
        // headless — as soon as the server reports its context (a cleared
        // session's 0 included: a full gauge). Sub-agents never do: they have
        // no session of their own, so nothing is ever reported for them.
        // Drawn as a health bar: full when the context is empty, draining as
        // it fills (the colour still warns by the share used).
        const contextRatio = ch.contextTokens / ch.maxContextTokens;
        const showContextGauge = !isSub && ch.contextReported === true;

        return (
          <Fragment key={id}>
            {bubbleNode}
            <div
              // The label grows upward from labelBottom, so extra lines and the
              // context gauge never reach down over the head.
              className="absolute flex flex-col items-center -translate-x-1/2 -translate-y-full"
              style={{
                left: screenX,
                top: labelBottom,
                pointerEvents: isSelected ? 'auto' : 'none',
                opacity: alwaysShowOverlay && !isSelected && !isHovered ? 0.75 : 1,
                zIndex: isSelected ? OVERLAY_LABEL_SELECTED_Z_INDEX : OVERLAY_LABEL_Z_INDEX,
              }}
              data-testid="agent-overlay"
              data-agent-id={id}
            >
              <div className="flex items-center border-border px-8 py-4 gap-5 pixel-panel whitespace-nowrap max-w-2xs">
                <div className="flex flex-col gap-1 overflow-hidden">
                  {ch.accountLabel && (
                    <span
                      className="text-2xs flex items-center gap-5 leading-none"
                      data-testid="agent-account-badge"
                    >
                      <span className="w-[14px] h-[14px] flex items-center justify-center shrink-0">
                        {logoNode ?? (
                          <span
                            className="w-6 h-6 rounded-full shrink-0"
                            style={{
                              background: accountBadgeColor(ch.accountId ?? ch.accountLabel),
                            }}
                          />
                        )}
                      </span>
                      <span className="overflow-hidden text-ellipsis">{ch.accountLabel}</span>
                    </span>
                  )}
                  {teamRoleLabel && (
                    <span
                      className={`overflow-hidden text-ellipsis block leading-none ${ch.accountLabel ? 'pl-[19px]' : ''}`}
                      style={{
                        fontSize: '18px',
                        color: ch.isTeamLead ? TEAM_LEAD_COLOR : TEAM_ROLE_COLOR,
                        fontWeight: ch.isTeamLead ? 'bold' : undefined,
                      }}
                    >
                      {teamRoleLabel}
                    </span>
                  )}
                  <span
                    className="flex items-center gap-5 leading-none overflow-hidden"
                    style={{
                      fontSize: isSub ? '20px' : '22px',
                      fontStyle: isSub ? 'italic' : undefined,
                    }}
                  >
                    {(dotColor || ch.accountLabel) && (
                      <span className="w-[14px] h-[14px] flex items-center justify-center shrink-0">
                        {dotColor && (
                          <span
                            className={`w-6 h-6 rounded-full shrink-0 ${isActive && !hasPermission && !hasWaiting ? 'pixel-pulse' : ''}`}
                            style={{ background: dotColor }}
                          />
                        )}
                      </span>
                    )}
                    <span className="overflow-hidden text-ellipsis">{activityText}</span>
                  </span>
                  {ch.directoryName && (
                    <span
                      className={`text-2xs leading-none overflow-hidden text-ellipsis block opacity-70 ${dotColor || ch.accountLabel ? 'pl-[19px]' : ''}`}
                    >
                      {ch.directoryName}
                    </span>
                  )}
                </div>
                {isSelected && !isSub && (
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseAgent(id);
                    }}
                    title="Close agent"
                    className="ml-2 shrink-0"
                  >
                    {/* The panel's padding favours the text (pb > pt) and the × fills
                        rows 1–5 of its grid: 3px lower centres it on the label line. */}
                    <PixelIcon name="close" className="translate-y-3" />
                  </Button>
                )}
              </div>
              {showContextGauge && (
                <ContextBar
                  used={contextRatio}
                  width={CONTEXT_GAUGE_WIDTH_PX}
                  height={CONTEXT_GAUGE_HEIGHT_PX}
                  style={{ marginTop: CONTEXT_GAUGE_GAP_PX }}
                  title={`${Math.round(contextLeft(contextRatio) * 100)}% context left (${(ch.contextTokens / 1000).toFixed(0)}k of ${(ch.maxContextTokens / 1000).toFixed(0)}k tokens used)`}
                  testId="context-gauge"
                  pct={Math.round(contextRatio * 100)}
                />
              )}
            </div>
          </Fragment>
        );
      })}
    </>
  );
}
