import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AccountSources } from '../accounts/snapshot';
import {
  checkSizeLimit,
  createOfficeStorage,
  MAX_STORAGE_SAVE_BYTES,
  STORAGE_KEYS,
} from '../storage';
import type { OrcaWorkerApi } from '../worker';
import { createOfficeWorker } from '../worker';

function makeFakeStorage(initial?: Record<string, unknown>) {
  const store = new Map<string, unknown>(Object.entries(initial ?? {}));
  return {
    store,
    api: {
      get: vi.fn(async (key: string) => store.get(key)),
      set: vi.fn(async (key: string, value: unknown) => {
        store.set(key, structuredClone(value));
      }),
    },
  };
}

function makeWorkerHarness(storage?: ReturnType<typeof makeFakeStorage>['api']) {
  const handlers = new Map<
    string,
    (input: unknown, context: { panel: { id: string } }) => Promise<unknown> | unknown
  >();
  const api: OrcaWorkerApi = {
    host: { call: async () => ({ workspaces: [], agents: [] }) },
    events: { on: () => ({ dispose: () => {} }) },
    hooks: { on: () => ({ dispose: () => {} }) },
    ...(storage ? { storage } : {}),
    panels: {
      post: () => {},
      handle: (name, handler) => {
        handlers.set(name, handler);
        return { dispose: () => {} };
      },
    },
  };
  const sources: AccountSources = {
    run: async () => ({ ok: true, value: '{}' }),
    now: Date.now,
    readPaneAccounts: async () => '{}',
  };
  const stop = createOfficeWorker(api, sources);
  const request = (method: string, input?: unknown) =>
    handlers.get(method)!(input, { panel: { id: 'panel-1' } });
  return { stop, request };
}

const sampleLayout = {
  version: 1,
  cols: 4,
  rows: 4,
  tiles: Array(16).fill(1),
  furniture: [{ uid: 'desk-1', type: 'desk', col: 1, row: 1 }],
};

describe('office plugin storage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('round-trips layout, characters, and settings through versioned keys', async () => {
    const fake = makeFakeStorage();
    const first = makeWorkerHarness(fake.api);

    expect(await first.request('office.loadState')).toEqual({
      writable: true,
      layout: null,
      characters: null,
      settings: null,
    });

    const layoutRes = (await first.request('office.saveLayout', { layout: sampleLayout })) as {
      ok: boolean;
    };
    expect(layoutRes.ok).toBe(true);
    expect(fake.store.has(STORAGE_KEYS.layout)).toBe(true);

    const charRes = (await first.request('office.saveCharacters', {
      profiles: [{ id: 'c1', body: 'flat', name: 'Ada' }],
      items: [{ id: 'custom_hat1', piece: 'hat', label: 'Cap', base: 'plain_cap', png: 'AA==' }],
      saveId: 'save-1',
    })) as { ok: boolean; saveId?: string };
    expect(charRes).toMatchObject({ ok: true, saveId: 'save-1' });
    expect(fake.store.has(STORAGE_KEYS.characters)).toBe(true);

    // Omitting items preserves existing custom wardrobe items.
    const charUpdate = (await first.request('office.saveCharacters', {
      profiles: [{ id: 'c1', body: 'bust', name: 'Grace' }],
      saveId: 'save-2',
    })) as { ok: boolean; items?: unknown[] };
    expect(charUpdate.ok).toBe(true);
    expect(charUpdate.items).toHaveLength(1);

    await first.request('office.saveSettings', {
      alwaysShowLabels: true,
      ignoredSecret: 'drop-me',
    });
    await first.request('office.saveSettings', {
      showAreas: true,
      lastSeenVersion: '1.6',
      areaMappings: { repo: ['Desk Area'] },
    });
    expect(fake.store.has(STORAGE_KEYS.settings)).toBe(true);
    first.stop();

    const reloaded = makeWorkerHarness(fake.api);
    const loaded = await reloaded.request('office.loadState');
    expect(loaded).toEqual({
      writable: true,
      layout: sampleLayout,
      characters: {
        profiles: [{ id: 'c1', body: 'bust', name: 'Grace' }],
        items: [{ id: 'custom_hat1', piece: 'hat', label: 'Cap', base: 'plain_cap', png: 'AA==' }],
      },
      settings: {
        alwaysShowLabels: true,
        showAreas: true,
        lastSeenVersion: '1.6',
        areaMappings: { repo: ['Desk Area'] },
      },
    });
    reloaded.stop();
  });

  it('refuses saves over 2 MB with a clear message and preserves prior data', async () => {
    const fake = makeFakeStorage();
    const worker = makeWorkerHarness(fake.api);

    await worker.request('office.saveLayout', { layout: sampleLayout });
    await worker.request('office.saveCharacters', {
      profiles: [{ id: 'c1', body: 'flat' }],
      items: [],
      saveId: 'seed',
    });
    fake.api.set.mockClear();

    const hugeLayout = {
      ...sampleLayout,
      furniture: [{ uid: 'big', type: 'desk', col: 0, row: 0, pad: 'x'.repeat(2_200_000) }],
    };
    const layoutRefusal = (await worker.request('office.saveLayout', { layout: hugeLayout })) as {
      ok: boolean;
      code?: string;
      error?: string;
    };
    expect(layoutRefusal.ok).toBe(false);
    expect(layoutRefusal.code).toBe('SIZE_LIMIT');
    expect(layoutRefusal.error).toMatch(/2 MB/i);

    const hugeCharacters = (await worker.request('office.saveCharacters', {
      profiles: [{ id: 'c2', body: 'flat', name: 'Big' }],
      items: [
        {
          id: 'custom_big',
          piece: 'hat',
          label: 'Big',
          base: 'plain_cap',
          png: 'A'.repeat(2_200_000),
        },
      ],
      saveId: 'too-big',
    })) as { ok: boolean; code?: string; error?: string; profiles?: unknown[]; saveId?: string };
    expect(hugeCharacters.ok).toBe(false);
    expect(hugeCharacters.code).toBe('SIZE_LIMIT');
    expect(hugeCharacters.error).toMatch(/2 MB/i);
    expect(hugeCharacters.saveId).toBe('too-big');
    expect(hugeCharacters.profiles).toEqual([{ id: 'c1', body: 'flat' }]);

    const hugeSettings = (await worker.request('office.saveSettings', {
      areaMappings: { big: ['x'.repeat(2_200_000)] },
    })) as { ok: boolean; code?: string; error?: string };
    expect(hugeSettings.ok).toBe(false);
    expect(hugeSettings.code).toBe('SIZE_LIMIT');
    expect(hugeSettings.error).toMatch(/2 MB/i);

    expect(fake.api.set).not.toHaveBeenCalled();
    expect(fake.store.get(STORAGE_KEYS.layout)).toEqual({ version: 1, layout: sampleLayout });
    worker.stop();
  });

  it('reports writable false when storage capability is missing and isolates corrupted keys', async () => {
    const readOnly = makeWorkerHarness(undefined);
    expect(await readOnly.request('office.loadState')).toEqual({
      writable: false,
      layout: null,
      characters: null,
      settings: null,
    });
    expect(await readOnly.request('office.saveLayout', { layout: sampleLayout })).toMatchObject({
      ok: false,
      code: 'UNAVAILABLE',
    });
    readOnly.stop();

    const fake = makeFakeStorage({
      [STORAGE_KEYS.layout]: { version: 99, layout: sampleLayout },
      [STORAGE_KEYS.characters]: {
        version: 99,
        profiles: [{ id: 'c1', body: 'flat' }],
        items: [],
      },
      [STORAGE_KEYS.settings]: { alwaysShowLabels: true },
    });
    const storage = createOfficeStorage(fake.api);
    expect(await storage.loadState()).toEqual({
      writable: true,
      layout: null,
      characters: null,
      settings: { alwaysShowLabels: true },
    });
    expect(
      await storage.saveSettings({ alwaysShowLabels: 'yes' as unknown as boolean }),
    ).toMatchObject({
      ok: false,
      code: 'INVALID',
    });
    expect(
      await storage.saveLayout({
        ...sampleLayout,
        furniture: [{ uid: 'bad', type: 'desk', col: 'x', row: 0 }],
      }),
    ).toMatchObject({
      ok: false,
      code: 'INVALID',
    });

    // Exact 2 MB boundary check: 2,097,152 bytes succeeds, 2,097,153 bytes is refused.
    const exactPad = 'a'.repeat(MAX_STORAGE_SAVE_BYTES - 2);
    expect(checkSizeLimit(exactPad, MAX_STORAGE_SAVE_BYTES)).toEqual({
      ok: true,
      bytes: MAX_STORAGE_SAVE_BYTES,
    });
    expect(checkSizeLimit(`${exactPad}a`, MAX_STORAGE_SAVE_BYTES)).toMatchObject({
      ok: false,
      bytes: MAX_STORAGE_SAVE_BYTES + 1,
    });
  });
});
