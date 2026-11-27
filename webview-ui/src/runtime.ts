/**
 * Runtime detection, provider-agnostic
 *
 * Single source of truth for determining whether the webview is running
 * inside an IDE extension (VS Code, Cursor, Windsurf, etc.) or standalone
 * in a browser.
 */

declare function acquireVsCodeApi(): unknown;
declare const __ORCA_BUILD__: boolean | undefined;

type Runtime = 'vscode' | 'browser' | 'orca';
// Future: 'cursor' | 'windsurf' | 'electron' | etc.

const orcaBuild = typeof __ORCA_BUILD__ === 'boolean' ? __ORCA_BUILD__ : false;

const runtime: Runtime = orcaBuild
  ? 'orca'
  : typeof window !== 'undefined' && 'orca' in window && window.orca != null
    ? 'orca'
    : typeof acquireVsCodeApi !== 'undefined'
      ? 'vscode'
      : 'browser';

export const isBrowserRuntime = runtime === 'browser';
export const isOrcaRuntime = runtime === 'orca';

/**
 * True only under the Playwright e2e harness, which sets `__PIXEL_AGENTS_E2E`
 * via `addInitScript` before any app code runs (so it's set in every frame,
 * including the VS Code webview iframe). Gates test-only diagnostics
 * (window.__pixelAgentsTestHooks message/sound logs, the addAgent wrapper) so
 * they never run, and never grow unbounded, in a real user's session.
 */
export const isE2E: boolean =
  typeof window !== 'undefined' &&
  (window as unknown as { __PIXEL_AGENTS_E2E?: boolean }).__PIXEL_AGENTS_E2E === true;
