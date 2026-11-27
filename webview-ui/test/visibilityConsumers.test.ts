import type { EffectCallback } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { ServerMessage } from '../../core/src/messages.js';
import { CONVERSATIONS_REFRESH_DEBOUNCE_MS, USAGE_BAR_TICK_MS } from '../src/constants.js';
import { useConversations } from '../src/conversations/useConversations.js';
import { transport } from '../src/transport/index.js';
import { UsageBars } from '../src/usage/UsageBars.js';

// Run the consumers' effects without a DOM renderer; exercise their real timers,
// visibility subscriptions, and transport listeners rather than React rendering.
const hooks = vi.hoisted(() => ({ effects: [] as EffectCallback[], setState: vi.fn() }));
vi.mock('react', () => ({
  useEffect: (effect: EffectCallback) => hooks.effects.push(effect),
  useRef: (value: unknown) => ({ current: value }),
  useState: (initial: unknown) => [
    typeof initial === 'function' ? initial() : initial,
    hooks.setState,
  ],
}));
const messages = vi.hoisted(() => new Set<(message: ServerMessage) => void>());
vi.mock('../src/transport/index.js', () => ({
  transport: {
    send: vi.fn(),
    onMessage: (listener: (message: ServerMessage) => void) => {
      messages.add(listener);
      return () => messages.delete(listener);
    },
  },
}));

let hidden: boolean;
let size: number;
let events: EventTarget;
let observers: Set<() => void>;
const cleanups: Array<() => void> = [];
function visible(value: boolean) {
  hidden = !value;
  events.dispatchEvent(new Event('visibilitychange'));
}
function collapse(value: boolean) {
  size = value ? 0 : 500;
  for (const observer of observers) observer();
}
function mountEffects() {
  for (const effect of hooks.effects.splice(0)) {
    const cleanup = effect();
    if (cleanup) cleanups.push(cleanup);
  }
}
function message(value: ServerMessage) {
  for (const listener of messages) listener(value);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  hidden = false;
  size = 500;
  events = new EventTarget();
  observers = new Set();
  vi.stubGlobal('document', {
    get hidden() {
      return hidden;
    },
    documentElement: { getBoundingClientRect: () => ({ width: size, height: size }) },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: () => void) {}
      observe() {
        observers.add(this.callback);
      }
      disconnect() {
        observers.delete(this.callback);
      }
    },
  );
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  expect(vi.getTimerCount()).toBe(0);
  expect(observers.size).toBe(0);
  expect(messages.size).toBe(0);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('UsageBars leaves no hidden clock and refreshes the time on return', () => {
  visible(false);
  UsageBars({ limits: undefined, providerName: 'Test', mobile: false });
  mountEffects();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(USAGE_BAR_TICK_MS * 3);
  expect(hooks.setState).not.toHaveBeenCalled();
  visible(true);
  expect(hooks.setState).toHaveBeenLastCalledWith(Date.now());
  vi.advanceTimersByTime(USAGE_BAR_TICK_MS);
  expect(hooks.setState).toHaveBeenCalledTimes(2);
  collapse(true);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['hidden', 'collapsed'])('conversations cancel debounce work while %s', (mode) => {
  useConversations(true);
  mountEffects();
  expect(transport.send).toHaveBeenCalledTimes(1);
  message({ type: 'agentStatus', id: 1, status: 'waiting' });
  expect(vi.getTimerCount()).toBe(2); // Poll plus event debounce.
  if (mode === 'hidden') visible(false);
  else collapse(true);
  expect(vi.getTimerCount()).toBe(0);
  for (let i = 0; i < 5; i++) {
    message({ type: 'agentStatus', id: 1, status: 'waiting' });
    vi.advanceTimersByTime(CONVERSATIONS_REFRESH_DEBOUNCE_MS);
  }
  expect(vi.getTimerCount()).toBe(0);
  expect(transport.send).toHaveBeenCalledTimes(1);
  message({ type: 'conversationsLoaded', directories: [] });
  expect(hooks.setState).toHaveBeenCalledWith({ directories: [], receivedAt: Date.now() });
  if (mode === 'hidden') visible(true);
  else collapse(false);
  expect(transport.send).toHaveBeenCalledTimes(2);
});
