import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_DELTA_TIME_SEC, VISIBLE_MAX_FPS } from '../src/constants.js';
import { startGameLoop } from '../src/office/engine/gameLoop.js';
import { observeOfficeActivity } from '../src/office/engine/officeActivity.js';
import { startVisibleAnimation, startVisibleInterval } from '../src/visibility.js';

const messages = vi.hoisted(() => new Set<() => void>());
vi.mock('../src/transport/index.js', () => ({
  transport: {
    onMessage: (listener: () => void) => {
      messages.add(listener);
      return () => messages.delete(listener);
    },
  },
}));

// A 120 Hz display: fake timers drive both the display and the scheduler clock.
const DISPLAY_MS = 1000 / 120;
let hidden: boolean;
let width: number;
let height: number;
let documentEvents: EventTarget;
let resizes: Set<() => void>;
let rafCallbacks: number;
const rect = () => ({ width, height });
const element = { getBoundingClientRect: rect } as unknown as HTMLElement;
const stops: Array<() => void> = [];
function visibility(value: boolean) {
  hidden = !value;
  documentEvents.dispatchEvent(new Event('visibilitychange'));
}
function resize(w: number, h: number) {
  width = w;
  height = h;
  for (const callback of resizes) callback();
}
function canvas() {
  return {
    getContext: () => ({ imageSmoothingEnabled: true }),
    parentElement: element,
    width: 500,
    height: 500,
  } as unknown as HTMLCanvasElement;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  vi.setSystemTime(0);
  hidden = false;
  width = height = 500;
  rafCallbacks = 0;
  resizes = new Set();
  documentEvents = new EventTarget();
  vi.stubGlobal('document', {
    get hidden() {
      return hidden;
    },
    documentElement: element,
    addEventListener: documentEvents.addEventListener.bind(documentEvents),
    removeEventListener: documentEvents.removeEventListener.bind(documentEvents),
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: () => void) {}
      observe() {
        resizes.add(this.callback);
      }
      disconnect() {
        resizes.delete(this.callback);
      }
    },
  );
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    setTimeout(() => {
      rafCallbacks++;
      callback(performance.now());
    }, DISPLAY_MS),
  );
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
});
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  expect(vi.getTimerCount()).toBe(0);
  expect(resizes.size).toBe(0);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('quiet office scheduling', () => {
  it.each(['agent message', 'pan', 'zoom', 'click', 'touch', 'resize'])(
    '%s during idle draws within one frame and returns to active mode',
    (activity) => {
      let state = 'old';
      const render = vi.fn(() => state);
      const loop = startGameLoop(canvas(), { update: vi.fn(), render, isIdle: () => true });
      stops.push(loop.stop);
      const input = new EventTarget();
      stops.push(observeOfficeActivity(input as HTMLCanvasElement, loop.wake));
      vi.advanceTimersByTime(200);
      render.mockClear();
      state = 'new';
      if (activity === 'agent message') for (const listener of messages) listener();
      else if (activity === 'resize')
        loop.wake(); // Canvas ResizeObserver wakes after resizing.
      else
        input.dispatchEvent(
          new Event(
            { pan: 'mousemove', zoom: 'wheel', click: 'click', touch: 'touchmove' }[activity]!,
          ),
        );
      vi.advanceTimersByTime(DISPLAY_MS + 1);
      expect(render).toHaveReturnedWith('new');
      expect(render).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(500);
      expect(render.mock.calls.length).toBeGreaterThan(10);
      expect(render.mock.calls.length).toBeLessThanOrEqual(1 + VISIBLE_MAX_FPS / 2);
      vi.advanceTimersByTime(1500);
      render.mockClear();
      vi.advanceTimersByTime(500);
      expect(render.mock.calls.length).toBeLessThanOrEqual(1);
    },
  );

  it('coalesces wake bursts, retains the frame cap, and ignores hidden or stopped wakes', () => {
    const render = vi.fn();
    const loop = startGameLoop(canvas(), { update: vi.fn(), render, isIdle: () => true });
    stops.push(loop.stop);
    vi.advanceTimersByTime(DISPLAY_MS + 1);
    for (let i = 0; i < 100; i++) loop.wake();
    vi.advanceTimersByTime(20);
    expect(render).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20);
    expect(render).toHaveBeenCalledTimes(2);
    visibility(false);
    loop.wake();
    expect(vi.getTimerCount()).toBe(0);
    visibility(true);
    loop.stop();
    loop.wake();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels pending rAFs and timers when hidden, then resumes with zero delta', () => {
    const update = vi.fn();
    const render = vi.fn();
    const loop = startGameLoop(canvas(), { update, render });
    stops.push(loop.stop);
    visibility(false); // Cancel the very first pending rAF too.
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(10_000);
    expect(update).not.toHaveBeenCalled();
    visibility(true);
    vi.advanceTimersByTime(100);
    expect(update.mock.calls[0][0]).toBe(0);
    const count = update.mock.calls.length;
    visibility(false);
    loop.redraw();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(update).toHaveBeenCalledTimes(count);
    expect(render).toHaveBeenCalledTimes(count);
    visibility(true);
    vi.advanceTimersByTime(DISPLAY_MS + 1);
    expect(update.mock.calls[count][0]).toBe(0);
  });

  it.each([
    [0, 500],
    [500, 0],
    [0, 0],
  ])('suspends at size %i × %i and resumes', (w, h) => {
    const update = vi.fn();
    const loop = startGameLoop(canvas(), { update, render: vi.fn() });
    stops.push(loop.stop);
    vi.advanceTimersByTime(100);
    resize(w, h);
    const count = update.mock.calls.length;
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(10_000);
    expect(update).toHaveBeenCalledTimes(count);
    resize(500, 500);
    vi.advanceTimersByTime(10);
    expect(update.mock.calls[count][0]).toBe(0);
  });

  it('does not redraw a collapsed viewport with an old nonzero backing store', () => {
    const render = vi.fn();
    const loop = startGameLoop(canvas(), { update: vi.fn(), render });
    stops.push(loop.stop);
    vi.advanceTimersByTime(100);
    const count = render.mock.calls.length;
    resize(0, 500);
    loop.redraw();
    expect(render).toHaveBeenCalledTimes(count);
    resize(500, 500);
    loop.redraw();
    expect(render).toHaveBeenCalledTimes(count + 1);
  });

  it('renders the latest state on the first frame after a hidden update', () => {
    let status = 'working';
    const render = vi.fn(() => status);
    const update = vi.fn();
    const loop = startGameLoop(canvas(), { update, render });
    stops.push(loop.stop);
    vi.advanceTimersByTime(100);
    visibility(false);
    status = 'waiting'; // Message handlers still mutate state while hidden.
    vi.advanceTimersByTime(60_000);
    render.mockClear();
    update.mockClear();
    visibility(true);
    vi.advanceTimersByTime(DISPLAY_MS + 1);
    expect(render).toHaveReturnedWith('waiting');
    expect(update).toHaveBeenCalledWith(0);
  });

  it('caps visible frames and clamps idle deltas, then detects new activity', () => {
    let idle = true;
    const update = vi.fn();
    const loop = startGameLoop(canvas(), { update, render: vi.fn(), isIdle: () => idle });
    stops.push(loop.stop);
    vi.advanceTimersByTime(3000);
    expect(update.mock.calls.length).toBeLessThanOrEqual(3);
    expect(update.mock.calls[1][0]).toBe(MAX_DELTA_TIME_SEC);
    idle = false;
    vi.advanceTimersByTime(1100);
    const before = update.mock.calls.length;
    vi.advanceTimersByTime(1000);
    expect(update.mock.calls.length - before).toBeGreaterThan(20);
    expect(update.mock.calls.length - before).toBeLessThanOrEqual(VISIBLE_MAX_FPS);
    const activeDeltas = update.mock.calls.slice(before).map(([dt]) => dt);
    expect(Math.min(...activeDeltas)).toBeGreaterThanOrEqual(1 / VISIBLE_MAX_FPS);
  });

  it('pauses polling alongside animation and cleans up observers', () => {
    const poll = vi.fn();
    stops.push(startVisibleInterval(poll, 100));
    vi.advanceTimersByTime(200);
    expect(poll).toHaveBeenCalledTimes(3);
    visibility(false);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(10_000);
    expect(poll).toHaveBeenCalledTimes(3);
    visibility(true);
    expect(poll).toHaveBeenCalledTimes(4);
    resize(0, 0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('honours a configurable frame cap', () => {
    const frame = vi.fn();
    stops.push(startVisibleAnimation(frame, { fps: 10 }));
    vi.advanceTimersByTime(10_000);
    expect(frame.mock.calls.length).toBeLessThanOrEqual(100);
    expect(frame.mock.calls.length).toBeGreaterThan(85);
  });

  it.each(['active', 'idle', 'hidden', 'collapsed'] as const)(
    'measures rAF callbacks over 10 s: %s',
    (mode) => {
      if (mode === 'hidden') visibility(false);
      if (mode === 'collapsed') resize(0, 0);
      stops.push(startVisibleAnimation(() => {}, { idle: () => mode === 'idle' }));
      vi.advanceTimersByTime(10_000);
      console.log(`10 s ${mode}: ${rafCallbacks} rAF callbacks (120 Hz display)`);
      if (mode === 'hidden' || mode === 'collapsed') expect(rafCallbacks).toBe(0);
      else if (mode === 'idle') expect(rafCallbacks).toBe(10);
      else expect(rafCallbacks).toBeLessThanOrEqual(300);
    },
  );
});
