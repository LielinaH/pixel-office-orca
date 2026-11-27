import type { DependencyList, EffectCallback } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { CONVERSATION_SIDEBAR_SHUT_KEY } from '../src/constants.js';
import { useConversationSidebar } from '../src/conversations/useConversationSidebar.js';
import { useTerminalDrawer } from '../src/hooks/useTerminalDrawer.js';
import type { OfficeState } from '../src/office/engine/officeState.js';

// Stateful hook runner: retain state/refs across renders and run changed effects.
const hooks = vi.hoisted(() => ({
  index: 0,
  slots: [] as unknown[],
  effects: [] as Array<() => void>,
  cleanups: [] as Array<() => void>,
}));
vi.mock('react', () => ({
  useState: (initial: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.slots))
      hooks.slots[index] = typeof initial === 'function' ? initial() : initial;
    return [
      hooks.slots[index],
      (value: unknown) => {
        hooks.slots[index] = typeof value === 'function' ? value(hooks.slots[index]) : value;
      },
    ];
  },
  useRef: (initial: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.slots)) hooks.slots[index] = { current: initial };
    return hooks.slots[index];
  },
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: EffectCallback, deps: DependencyList) => {
    const index = hooks.index++;
    const previous = hooks.slots[index] as DependencyList | undefined;
    if (!previous || deps.some((value, i) => !Object.is(value, previous[i]))) {
      hooks.slots[index] = deps;
      hooks.effects.push(() => {
        const cleanup = effect();
        if (cleanup) hooks.cleanups.push(cleanup);
      });
    }
  },
}));
function render<T>(hook: () => T): T {
  hooks.index = 0;
  hook();
  for (const effect of hooks.effects.splice(0)) effect();
  hooks.index = 0;
  return hook();
}
let events: EventTarget;
let storage: Map<string, string>;
function resize(width: number) {
  window.innerWidth = width;
  events.dispatchEvent(new Event('resize'));
}
const useSidebar = () => useConversationSidebar(true, false);
let ids: number[];
const useDrawer = () =>
  useTerminalDrawer({
    terminalAgentIds: ids,
    getOfficeState: () => ({ selectAndFollow: vi.fn() }) as unknown as OfficeState,
    agentTools: {},
    agentStatuses: {},
    agentSeenActivity: {},
  });
beforeEach(() => {
  hooks.index = 0;
  hooks.slots = [];
  ids = [];
  events = new EventTarget();
  storage = new Map();
  vi.stubGlobal('window', {
    innerWidth: 1200,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key),
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
});
afterEach(() => {
  for (const cleanup of hooks.cleanups.splice(0)) cleanup();
  hooks.effects = [];
  vi.unstubAllGlobals();
});

it('folds the sidebar on a narrow crossing without storing the fold or reopening on growth', () => {
  expect(render(useSidebar).open).toBe(true);
  resize(859);
  expect(render(useSidebar).open).toBe(false);
  expect(storage.has(CONVERSATION_SIDEBAR_SHUT_KEY)).toBe(false);
  resize(1200);
  expect(render(useSidebar).open).toBe(false);
  resize(800);
  render(useSidebar).toggle();
  resize(750);
  expect(render(useSidebar).open).toBe(true);
  resize(1200);
  expect(render(useSidebar).open).toBe(true);
  render(useSidebar).toggle();
  resize(1300);
  expect(render(useSidebar).open).toBe(false);
  expect(storage.get(CONVERSATION_SIDEBAR_SHUT_KEY)).toBe('1');
});

it('folds an open drawer on crossing, preserving manual reveal and close through resizes', () => {
  ids = [1];
  expect(render(useDrawer).isOpen).toBe(true);
  resize(859);
  expect(render(useDrawer).isOpen).toBe(false);
  resize(1200);
  expect(render(useDrawer).isOpen).toBe(false);
  resize(800);
  render(useDrawer).reveal(1);
  resize(750);
  expect(render(useDrawer).isOpen).toBe(true);
  resize(1200);
  expect(render(useDrawer).isOpen).toBe(true);
  render(useDrawer).close();
  resize(1300);
  expect(render(useDrawer).isOpen).toBe(false);
});

it('keeps separately restored and newly announced terminals folded at narrow startup', () => {
  resize(800);
  render(useDrawer);
  ids = [1];
  expect(render(useDrawer).isOpen).toBe(false);
  ids = [1, 2];
  expect(render(useDrawer).isOpen).toBe(false);
  expect(render(useDrawer).activeAgentId).toBe(2);
  render(useDrawer).reveal(1);
  ids = [1, 2, 3];
  expect(render(useDrawer).isOpen).toBe(true);
  render(useDrawer).close();
  ids = [1, 2, 3, 4];
  expect(render(useDrawer).isOpen).toBe(false);
  render(useDrawer).expectLaunch();
  ids = [1, 2, 3, 4, 5];
  expect(render(useDrawer).isOpen).toBe(true);
  expect(render(useDrawer).lastLaunched?.agentId).toBe(5);
});

it('does not reopen a resize-folded drawer for another terminal announcement', () => {
  ids = [1];
  render(useDrawer);
  resize(800);
  ids = [1, 2];
  expect(render(useDrawer).isOpen).toBe(false);
});
