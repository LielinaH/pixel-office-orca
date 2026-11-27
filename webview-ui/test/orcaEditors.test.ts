import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { afterEach, describe, expect, test, vi } from 'vitest';

import type { ServerMessage } from '../../core/src/messages.js';
import type { AccountSources } from '../../office/plugin/src/accounts/snapshot';
import type { OfficeAgent } from '../../office/plugin/src/agents/types';
import type { OrcaWorkerApi } from '../../office/plugin/src/worker';
import { createOfficeWorker } from '../../office/plugin/src/worker';
import { AREA_DEFAULT_COLORS } from '../src/constants.js';
import { OfficeState } from '../src/office/engine/officeState.js';
import { AUTO_ROOM_FURNITURE_PREFIX } from '../src/office/rooms/index.js';
import type { OfficeLayout } from '../src/office/types.js';
import { TileType } from '../src/office/types.js';
import { applyOrcaRoomMessage } from '../src/transport/orcaAgents.js';
import { exportWithOrcaSaveAs, type OrcaFilesSaveAsOptions } from '../src/transport/orcaFiles.js';
import type { OrcaPanelBridge } from '../src/transport/orcaTransport.js';
import { OrcaTransport } from '../src/transport/orcaTransport.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);

function makeWorkerBridge(initialStorage?: Map<string, unknown>) {
  const storage = initialStorage ?? new Map<string, unknown>();
  const handlers = new Map<
    string,
    (input: unknown, context: { panel: { id: string } }) => Promise<unknown> | unknown
  >();
  const api: OrcaWorkerApi = {
    host: { call: async () => ({ workspaces: [], agents: [] }) },
    events: { on: () => ({ dispose: () => {} }) },
    hooks: { on: () => ({ dispose: () => {} }) },
    storage: {
      get: async (key) => storage.get(key),
      set: async (key, value) => {
        storage.set(key, structuredClone(value));
      },
    },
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
  const bridge: OrcaPanelBridge = {
    request: async (method, data) => {
      const fn = handlers.get(method);
      if (!fn) throw new Error(`Unknown method: ${method}`);
      return await fn(data, { panel: { id: 'panel-1' } });
    },
    on: () => ({ dispose: () => {} }),
  };
  return { bridge, storage, stop };
}

const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const baseLayout: OfficeLayout = {
  version: 1,
  cols: 4,
  rows: 4,
  tiles: Array(16).fill(1),
  furniture: [],
};

const baseStartup: ServerMessage[] = [
  {
    type: 'settingsLoaded',
    soundEnabled: false,
    lastSeenVersion: '1.6.0',
    extensionVersion: '1.6.0',
    watchAllSessions: false,
    alwaysShowLabels: false,
    ghostHeadlessAgents: false,
    hooksEnabled: false,
    hooksInfoShown: true,
    externalAssetDirectories: [],
    showAreas: false,
    bypassPermissions: false,
    showHostDirectories: false,
  },
  { type: 'officeAccess', readOnly: false },
  {
    type: 'characterProfilesLoaded',
    profiles: [{ id: 'c0', body: 'flat', name: 'Starter' }],
    items: [],
  },
  { type: 'layoutLoaded', layout: baseLayout as unknown as Record<string, unknown> },
];

describe('Orca editors persistence, gating, and export', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('layout, characters, and settings round-trip through fake worker storage across reload', async () => {
    const sharedStorage = new Map<string, unknown>();
    const firstWorker = makeWorkerBridge(sharedStorage);
    const firstTransport = new OrcaTransport(baseStartup, firstWorker.bridge);
    const firstMessages: ServerMessage[] = [];
    firstTransport.onMessage((m) => firstMessages.push(m));
    firstTransport.send({ type: 'webviewReady' });
    await flush();

    expect(firstMessages.some((m) => m.type === 'officeAccess' && m.readOnly === false)).toBe(true);

    const editedLayout: OfficeLayout = {
      ...baseLayout,
      furniture: [{ uid: 'desk-9', type: 'DESK', col: 1, row: 1 }],
    };
    firstTransport.send({
      type: 'saveLayout',
      layout: editedLayout as unknown as Record<string, unknown>,
    });
    firstTransport.send({
      type: 'saveCharacterProfiles',
      saveId: 'save-cast-1',
      profiles: [{ id: 'c1', body: 'bust', name: 'Edited' }],
      items: [{ id: 'custom_hat1', piece: 'hat', label: 'Beanie', base: 'plain_cap', png: 'AA==' }],
    });
    firstTransport.send({ type: 'setAlwaysShowLabels', enabled: true });
    firstTransport.send({ type: 'setShowAreas', enabled: true });
    firstTransport.send({ type: 'setLastSeenVersion', version: '1.7' });
    firstTransport.send({ type: 'saveAreaMappings', mappings: { worktree: ['Focus Room'] } });
    await flush();

    expect(
      firstMessages.some(
        (m) =>
          m.type === 'characterProfilesLoaded' &&
          m.saveId === 'save-cast-1' &&
          m.profiles[0]?.name === 'Edited',
      ),
    ).toBe(true);
    expect(firstTransport.getSaveError()).toBeNull();

    firstTransport.dispose();
    firstWorker.stop();

    const secondWorker = makeWorkerBridge(sharedStorage);
    const secondTransport = new OrcaTransport(baseStartup, secondWorker.bridge);
    const reloadedMessages: ServerMessage[] = [];
    secondTransport.onMessage((m) => reloadedMessages.push(m));
    secondTransport.send({ type: 'webviewReady' });
    await flush();

    const loadedLayout = reloadedMessages.filter((m) => m.type === 'layoutLoaded').at(-1);
    expect(loadedLayout?.layout).toEqual(editedLayout);

    const loadedCast = reloadedMessages.filter((m) => m.type === 'characterProfilesLoaded').at(-1);
    expect(loadedCast?.profiles).toEqual([{ id: 'c1', body: 'bust', name: 'Edited' }]);
    expect(loadedCast?.items).toEqual([
      { id: 'custom_hat1', piece: 'hat', label: 'Beanie', base: 'plain_cap', png: 'AA==' },
    ]);

    const loadedSettings = reloadedMessages.filter((m) => m.type === 'settingsLoaded').at(-1);
    expect(loadedSettings).toMatchObject({
      alwaysShowLabels: true,
      showAreas: true,
      lastSeenVersion: '1.7',
    });

    const loadedAreas = reloadedMessages.filter((m) => m.type === 'areaMappingsLoaded').at(-1);
    expect(loadedAreas?.mappings).toEqual({ worktree: ['Focus Room'] });

    secondTransport.dispose();
    secondWorker.stop();
  });

  test('oversize saves over 2 MB are refused and surfaced through saveError', async () => {
    const worker = makeWorkerBridge();
    const transport = new OrcaTransport(baseStartup, worker.bridge);
    const received: ServerMessage[] = [];
    transport.onMessage((m) => received.push(m));
    transport.send({ type: 'webviewReady' });
    await flush();

    const errorSpy = vi.fn();
    transport.subscribeSaveError(errorSpy);

    transport.send({
      type: 'saveLayout',
      layout: {
        ...baseLayout,
        furniture: [{ uid: 'x', type: 'DESK', col: 0, row: 0, pad: 'x'.repeat(2_200_000) }],
      } as unknown as Record<string, unknown>,
    });
    await flush();
    expect(errorSpy).toHaveBeenCalled();
    expect(transport.getSaveError()).toMatch(/2 MB/i);

    transport.clearSaveError();
    expect(transport.getSaveError()).toBeNull();

    transport.send({
      type: 'saveCharacterProfiles',
      saveId: 'too-big',
      profiles: [{ id: 'c9', body: 'flat', name: 'TooBig' }],
      items: [
        {
          id: 'custom_huge',
          piece: 'hat',
          label: 'Huge',
          base: 'plain_cap',
          png: 'A'.repeat(2_200_000),
        },
      ],
    });
    await flush();
    expect(transport.getSaveError()).toMatch(/2 MB/i);
    expect(
      received.some(
        (m) =>
          m.type === 'characterProfilesLoaded' &&
          m.saveId === 'too-big' &&
          m.profiles[0]?.name === 'Starter',
      ),
    ).toBe(true);

    transport.dispose();
    worker.stop();
  });

  test('editor toolbar and settings modal expose Orca editing controls and hide removed features', async () => {
    const bundle = await build({
      stdin: {
        contents: `
          import React from 'react';
          import { renderToStaticMarkup } from 'react-dom/server';
          import { BottomToolbar } from './src/components/BottomToolbar.tsx';
          import { SettingsModal } from './src/components/SettingsModal.tsx';
          export function renderOrcaUi() {
            const toolbarHtml = renderToStaticMarkup(
              React.createElement(BottomToolbar, {
                isEditMode: false,
                onToggleEditMode: () => {},
                isSettingsOpen: false,
                onToggleSettings: () => {},
                showSettings: true,
                isCharactersOpen: false,
                onOpenCharacters: () => {},
                directories: [],
                onAddDirectory: () => {},
                onEditDirectory: () => {},
                terminalAvailable: false,
                terminalUnavailableReason: null,
                onLaunch: () => {},
              })
            );
            const settingsHtml = renderToStaticMarkup(
              React.createElement(SettingsModal, {
                isOpen: true,
                onClose: () => {},
                isDebugMode: false,
                onToggleDebugMode: () => {},
                alwaysShowOverlay: false,
                onToggleAlwaysShowOverlay: () => {},
                ghostHeadlessAgents: false,
                onToggleGhostHeadlessAgents: () => {},
                externalAssetDirectories: [],
                watchAllSessions: false,
                onToggleWatchAllSessions: () => {},
                hooksInstalled: false,
                onToggleHooksEnabled: () => {},
                showAreas: false,
                onToggleShowAreas: () => {},
                showAreasAvailable: true,
                bypassPermissions: false,
                onToggleBypassPermissions: () => {},
                showHostDirectories: false,
                onToggleShowHostDirectories: () => {},
                onExportLayout: () => {},
                onImportLayout: () => {},
              })
            );
            return { toolbarHtml, settingsHtml };
          }
        `,
        resolveDir: path.join(root, 'webview-ui'),
        loader: 'tsx',
      },
      bundle: true,
      write: false,
      jsx: 'automatic',
      format: 'cjs',
      platform: 'node',
      external: ['react', 'react-dom', 'react-dom/server'],
      define: { __ORCA_BUILD__: 'true', 'import.meta.env.DEV': 'false' },
      plugins: [
        {
          name: 'stub-ui-deps',
          setup(b) {
            b.onResolve(
              {
                filter:
                  /(loadWardrobe|musicEngine|useOfficeRadio|useUsageBridge|transport\/index)(\.js)?$/,
              },
              (args) => ({
                path: args.path,
                namespace: 'orca-test-stub',
              }),
            );
            b.onLoad({ filter: /.*/, namespace: 'orca-test-stub' }, (args) => {
              if (args.path.includes('useOfficeRadio')) {
                return {
                  contents: 'export const useOfficeRadio = () => ({ hidden: true });',
                  loader: 'js',
                };
              }
              if (args.path.includes('musicEngine')) {
                return {
                  contents: 'export const officeRadio = { setHidden: () => {} };',
                  loader: 'js',
                };
              }
              if (args.path.includes('useUsageBridge')) {
                return {
                  contents:
                    'export const useUsageBridge = () => ({ status: undefined, limits: undefined, pending: false, setEnabled: () => {} });',
                  loader: 'js',
                };
              }
              if (args.path.includes('transport/index')) {
                return {
                  contents:
                    'export const transport = { send: () => {}, onMessage: () => () => {}, state: "connected", onStateChange: () => () => {}, dispose: () => {} };',
                  loader: 'js',
                };
              }
              return {
                contents:
                  'export const loadWardrobe = async () => ({}); export const decodeItemPng = async () => null;',
                loader: 'js',
              };
            });
          },
        },
      ],
    });

    const mod = {
      exports: {} as { renderOrcaUi: () => { toolbarHtml: string; settingsHtml: string } },
    };
    const fn = new Function('require', 'module', 'exports', bundle.outputFiles[0].text);
    fn(require, mod, mod.exports);
    const { toolbarHtml, settingsHtml } = mod.exports.renderOrcaUi();

    expect(toolbarHtml).toContain('Layout');
    expect(toolbarHtml).toContain('Characters');
    expect(toolbarHtml).toContain('Settings');
    expect(toolbarHtml).not.toContain('New agent');

    expect(settingsHtml).toContain('Export Layout');
    expect(settingsHtml).toContain('Import Layout');
    expect(settingsHtml).toContain('Always Show Labels');
    expect(settingsHtml).toContain('Show Areas');
    expect(settingsHtml).toContain('Debug View');
    expect(settingsHtml).not.toContain('Music Player');
    expect(settingsHtml).not.toContain('Sound Notifications');
    expect(settingsHtml).not.toContain('Watch All Sessions');
    expect(settingsHtml).not.toContain('Instant Detection (Hooks)');
    expect(settingsHtml).not.toContain('Add Asset Directory');
    expect(settingsHtml).not.toContain('Open Sessions Folder');
    expect(settingsHtml).not.toContain('Skip Permissions');
  });

  test('layout and character export use orca.files.saveAs when available', async () => {
    const saveAs = vi.fn<(options: OrcaFilesSaveAsOptions) => Promise<unknown>>(async () => ({
      saved: true,
    }));
    vi.stubGlobal('window', { orca: { files: { saveAs } } });

    const jsonSaved = await exportWithOrcaSaveAs(
      'pixel-agents-layout.json',
      new Blob([JSON.stringify(baseLayout)], { type: 'application/json' }),
    );
    expect(jsonSaved).toBe(true);
    expect(saveAs).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: 'pixel-agents-layout.json',
        mimeType: 'application/json',
        encoding: 'utf8',
      }),
    );
    expect(JSON.parse(saveAs.mock.calls[0][0].content)).toEqual(baseLayout);

    const pngSaved = await exportWithOrcaSaveAs(
      'char.png',
      new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    );
    expect(pngSaved).toBe(true);
    expect(saveAs).toHaveBeenCalledWith({
      filename: 'char.png',
      content: 'AQID',
      mimeType: 'image/png',
      encoding: 'base64',
    });
  });

  test('saves sent while loadState is in flight are not overwritten when loadState resolves', async () => {
    let resolveLoad!: (value: unknown) => void;
    const staleLayout: OfficeLayout = {
      ...baseLayout,
      furniture: [{ uid: 'stale-desk', type: 'DESK', col: 0, row: 0 }],
    };
    const bridge: OrcaPanelBridge = {
      request: async (method, data) => {
        if (method === 'office.loadState') {
          return await new Promise((resolve) => {
            resolveLoad = resolve;
          });
        }
        if (method === 'office.snapshot') return { agents: [], accounts: [] };
        if (method === 'office.saveCharacters') {
          const payload = data as { profiles: unknown[]; items?: unknown[]; saveId?: string };
          return {
            ok: true,
            profiles: payload.profiles,
            items: payload.items ?? [],
            saveId: payload.saveId,
          };
        }
        return { ok: true };
      },
      on: () => ({ dispose: () => {} }),
    };

    const transport = new OrcaTransport(baseStartup, bridge);
    const received: ServerMessage[] = [];
    transport.onMessage((m) => received.push(m));
    transport.send({ type: 'webviewReady' });
    await flush();

    // User saves layout, characters, and a setting before loadState resolves.
    const freshLayout: OfficeLayout = {
      ...baseLayout,
      furniture: [{ uid: 'fresh-desk', type: 'DESK', col: 2, row: 2 }],
    };
    transport.send({
      type: 'saveLayout',
      layout: freshLayout as unknown as Record<string, unknown>,
    });
    transport.send({
      type: 'saveCharacterProfiles',
      saveId: 'race-1',
      profiles: [{ id: 'c1', body: 'bust', name: 'Fresh' }],
      items: [],
    });
    transport.send({ type: 'setAlwaysShowLabels', enabled: true });
    await flush();

    // Now the stale loadState resolves.
    resolveLoad({
      writable: true,
      layout: staleLayout,
      characters: { profiles: [{ id: 'c0', body: 'flat', name: 'Stale' }], items: [] },
      settings: { alwaysShowLabels: false, showAreas: true },
    });
    await flush();

    // Stale layout and characters must not be delivered over the newer saves;
    // untouched setting (showAreas) is merged alongside the locally modified alwaysShowLabels.
    const layouts = received.filter((m) => m.type === 'layoutLoaded');
    expect(layouts).toHaveLength(1);
    expect(layouts[0]?.layout).toEqual(baseLayout);

    const casts = received.filter((m) => m.type === 'characterProfilesLoaded');
    expect(casts.at(-1)?.profiles).toEqual([{ id: 'c1', body: 'bust', name: 'Fresh' }]);

    const settings = received.filter((m) => m.type === 'settingsLoaded').at(-1);
    expect(settings).toMatchObject({ alwaysShowLabels: true, showAreas: true });

    transport.dispose();
  });

  test('Orca editor save and export paths store no autoGenerated area and no auto-room furniture', async () => {
    const cols = 20;
    const rows = 12;
    const areaTiles = new Array<string | null>(cols * rows).fill(null);
    for (let r = 1; r <= 4; r++) {
      for (let c = 1; c <= 4; c++) {
        areaTiles[r * cols + c] = 'Lounge';
      }
    }
    const base20x12: OfficeLayout = {
      version: 1,
      cols,
      rows,
      tiles: new Array<TileType>(cols * rows).fill(TileType.FLOOR_1),
      furniture: [{ uid: 'desk-1', type: 'DESK', col: 8, row: 5 }],
      areas: [{ label: 'Lounge', color: AREA_DEFAULT_COLORS[0] }],
      areaTiles,
    };
    const startup20x12: ServerMessage[] = [
      ...baseStartup.filter((m) => m.type !== 'layoutLoaded'),
      { type: 'layoutLoaded', layout: base20x12 as unknown as Record<string, unknown> },
    ];

    const sharedStorage = new Map<string, unknown>();
    const firstWorker = makeWorkerBridge(sharedStorage);
    const updateListeners = new Set<(payload: unknown) => void>();
    const bridgeWithUpdates: OrcaPanelBridge = {
      request: firstWorker.bridge.request,
      on: (event, handler) => {
        if (event === 'office.update') updateListeners.add(handler);
        return {
          dispose: () => {
            if (event === 'office.update') updateListeners.delete(handler);
          },
        };
      },
    };

    const transport = new OrcaTransport(startup20x12, bridgeWithUpdates);
    const office = new OfficeState(base20x12);
    transport.onMessage((msg) => {
      if (msg.type === 'layoutLoaded' && msg.layout) {
        office.rebuildFromLayout(msg.layout as unknown as OfficeLayout);
      }
      if (msg.type === 'existingAgents') {
        applyOrcaRoomMessage(office, msg);
      }
    });
    transport.send({ type: 'webviewReady' });
    await flush();

    const twoAgents: OfficeAgent[] = [
      {
        id: 'agent-1',
        projectId: 'p1',
        projectName: 'Alpha',
        title: 'Alpha worker',
        agentKind: 'codex',
        state: 'working',
        stateStartedAt: 1000,
        tool: 'read',
        host: 'local',
      },
      {
        id: 'agent-2',
        projectId: 'p2',
        projectName: 'Beta',
        title: 'Beta worker',
        agentKind: 'codex',
        state: 'working',
        stateStartedAt: 1000,
        tool: 'edit',
        host: 'local',
      },
    ];
    for (const listener of updateListeners) {
      listener({ agents: twoAgents, accounts: [] });
    }
    await flush();

    const liveLayout = office.getLayout();
    expect((liveLayout.areas ?? []).some((a) => a.autoGenerated)).toBe(true);
    expect(liveLayout.furniture.some((f) => f.uid.startsWith(AUTO_ROOM_FURNITURE_PREFIX))).toBe(
      true,
    );

    // Simulate a user edit in the editor on top of the live office layout and save it.
    const editedLayout: OfficeLayout = {
      ...liveLayout,
      furniture: [...liveLayout.furniture, { uid: 'user-plant', type: 'PLANT', col: 3, row: 3 }],
    };
    transport.send({
      type: 'saveLayout',
      layout: editedLayout as unknown as Record<string, unknown>,
    });
    await flush();

    const storedRecord = sharedStorage.get('office.layout.v1') as {
      version: number;
      layout: OfficeLayout & { autoRoomOverlay?: unknown };
    };
    expect(storedRecord.layout.cols).toBe(20);
    expect(storedRecord.layout.rows).toBe(12);
    expect((storedRecord.layout.areas ?? []).every((a) => !a.autoGenerated)).toBe(true);
    expect((storedRecord.layout.areas ?? []).map((a) => a.label)).toEqual(['Lounge']);
    expect(
      storedRecord.layout.furniture.every((f) => !f.uid.startsWith(AUTO_ROOM_FURNITURE_PREFIX)),
    ).toBe(true);
    expect(storedRecord.layout.furniture.map((f) => f.uid)).toEqual(['desk-1', 'user-plant']);
    expect(storedRecord.layout.autoRoomOverlay).toBeUndefined();

    transport.dispose();
    firstWorker.stop();

    // Reload from persisted storage with the same 2 agents: no duplicate rooms ("Alpha (p1)").
    const secondWorker = makeWorkerBridge(sharedStorage);
    const secondUpdateListeners = new Set<(payload: unknown) => void>();
    const secondBridge: OrcaPanelBridge = {
      request: secondWorker.bridge.request,
      on: (event, handler) => {
        if (event === 'office.update') secondUpdateListeners.add(handler);
        return {
          dispose: () => {
            if (event === 'office.update') secondUpdateListeners.delete(handler);
          },
        };
      },
    };
    const secondTransport = new OrcaTransport(startup20x12, secondBridge);
    const reloadedOffice = new OfficeState(base20x12);
    secondTransport.onMessage((msg) => {
      if (msg.type === 'layoutLoaded' && msg.layout) {
        reloadedOffice.rebuildFromLayout(msg.layout as unknown as OfficeLayout);
      }
      if (msg.type === 'existingAgents') {
        applyOrcaRoomMessage(reloadedOffice, msg);
      }
    });
    secondTransport.send({ type: 'webviewReady' });
    await flush();
    for (const listener of secondUpdateListeners) {
      listener({ agents: twoAgents, accounts: [] });
    }
    await flush();

    expect((reloadedOffice.getLayout().areas ?? []).map((a) => a.label)).toEqual([
      'Lounge',
      'Alpha',
      'Beta',
    ]);
    expect(reloadedOffice.getLayout().furniture.some((f) => f.uid === 'user-plant')).toBe(true);

    secondTransport.dispose();
    secondWorker.stop();

    // Also verify Orca export path strips auto-generated rooms/furniture.
    const exportBundle = await build({
      stdin: {
        contents: `
          import { exportLayoutToFile } from './src/office/layout/exportLayout.ts';
          export function runExport(layout) { exportLayoutToFile(layout); }
        `,
        resolveDir: path.join(root, 'webview-ui'),
        loader: 'ts',
      },
      bundle: true,
      write: false,
      format: 'cjs',
      platform: 'node',
      define: { __ORCA_BUILD__: 'true', 'import.meta.env.DEV': 'false' },
    });
    const saveAs = vi.fn<(options: OrcaFilesSaveAsOptions) => Promise<unknown>>(async () => ({
      saved: true,
    }));
    vi.stubGlobal('window', { orca: { files: { saveAs } } });
    const exportMod = { exports: {} as { runExport: (layout: OfficeLayout) => void } };
    const exportFn = new Function('require', 'module', 'exports', exportBundle.outputFiles[0].text);
    exportFn(require, exportMod, exportMod.exports);
    exportMod.exports.runExport(editedLayout);
    await flush();

    expect(saveAs).toHaveBeenCalledTimes(1);
    const exported = JSON.parse(saveAs.mock.calls[0][0].content) as OfficeLayout & {
      autoRoomOverlay?: unknown;
    };
    expect(exported.cols).toBe(20);
    expect(exported.rows).toBe(12);
    expect((exported.areas ?? []).every((a) => !a.autoGenerated)).toBe(true);
    expect(exported.furniture.every((f) => !f.uid.startsWith(AUTO_ROOM_FURNITURE_PREFIX))).toBe(
      true,
    );
    expect(exported.furniture.map((f) => f.uid)).toEqual(['desk-1', 'user-plant']);
    expect(exported.autoRoomOverlay).toBeUndefined();
  });
});
