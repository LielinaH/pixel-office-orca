import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import 'tsx';
import { build } from 'vite';

const root = fileURLToPath(new URL('../../', import.meta.url));
const assets = path.join(root, 'webview-ui/public/assets');
const { buildAssetIndex, buildFurnitureCatalog } = await import(
  new URL('../../core/src/assets/build.ts', import.meta.url)
);
const { decodeAllFloors, decodeAllWalls, decodeAllCarpets, decodeAllFurniture } = await import(
  new URL('../../core/src/assets/loader.ts', import.meta.url)
);
const { decodePetPng } = await import(
  new URL('../../core/src/assets/pngDecoder.ts', import.meta.url)
);
const { DEFAULT_CHARACTER_PROFILES } = await import(
  new URL('../../core/src/defaultCharacterProfiles.ts', import.meta.url)
);

// Upstream ships its pixel font as a 1 MB TTF. The panel inlines every font, so the Orca build uses
// the WOFF2 copy in office/fonts instead: the same glyphs, 93% smaller. The hash catches an upstream
// font change that would leave the copy stale.
const WOFF2_COPIES = new Map([
  [
    'fonts/FSPixelSansUnicode-Regular.ttf',
    {
      file: 'office/fonts/FSPixelSansUnicode-Regular.woff2',
      sourceSha256: '3b4e53ff037fc509b24688029948b55111a5e6089f56d669f356864b4dccd819',
    },
  ],
]);

const STUB_PREFIX = '\0orca-strip:';

const ORCA_STRIPPED_MODULES = {
  '@xterm/xterm/css/xterm.css': '',
  'terminal/terminal.css': '',
  'characters/ui/characters.phone.css': '',
  'music/MusicPlayer': 'export function MusicPlayer() { return null; }',
  'music/musicEngine':
    'export const officeRadio = { subscribe: () => () => {}, getState: () => ({ playing: false, song: null, progress: 0, volume: 0, mood: "auto", hidden: true }), toggle: async () => {}, skip: () => {}, playCode: () => false, setHidden: () => {}, toggleMute: () => {}, readBands: (out) => out.fill(0), setVolume: () => {}, setMood: () => {} };',
  'music/useOfficeRadio':
    'export function useOfficeRadio() { return { playing: false, song: null, progress: 0, volume: 0, mood: "auto", hidden: true }; }',
  'music/radioLift':
    'export const aboveRadio = (px) => `${px}px`; export const RIDE_ABOVE_RADIO = "none";',
  notificationSound:
    'export function setSoundEnabled() {} export function isSoundEnabled() { return false; } export async function playDoneSound() {} export async function playPermissionSound() {} export function unlockAudio() {}',
  'components/TerminalDrawer': 'export function TerminalDrawer() { return null; }',
  'components/TerminalHideRibbon': 'export function TerminalHideRibbon() { return null; }',
  'hooks/useTerminalDrawer': `export function useTerminalDrawer({ getOfficeState, agentTools, agentStatuses, agentSeenActivity }) {
  return {
    activeAgentId: null,
    shownAgentId: null,
    isOpen: false,
    widthPx: 0,
    lastOpened: null,
    lastLaunched: null,
    expectLaunch: () => {},
    reveal: () => {},
    select: () => {},
    close: () => {},
    onResizeStart: () => {},
    getAppearance: (id) => {
      const ch = getOfficeState().characters.get(id);
      return ch ? { palette: ch.palette, repeat: ch.repeat } : { palette: 0, repeat: 0 };
    },
    statusFor: (id) => {
      if (!agentSeenActivity[id]) return null;
      const tools = agentTools[id];
      if (tools?.some((t) => t.permissionWait && !t.done)) return 'attention';
      if (tools?.some((t) => !t.done)) return 'working';
      if (agentStatuses[id] === 'waiting') return 'idle';
      return 'working';
    },
    onStatusChange: () => {},
  };
}`,
  'mobile/MobileShell': 'export function MobileShell() { return null; }',
  'mobile/MobileMenu':
    'export function MobileMenu() { return null; } export function MobileMenuButton() { return null; }',
  'mobile/useMobileShell':
    'export function useMobileShell() { return { view: "office", showTerminal: () => {}, toggleView: () => {}, selectCard: () => {}, launch: () => {}, openAgent: () => {} }; }',
  'mobile/useMobileMenu':
    'export function useMobileMenu() { return { open: false, show: () => {}, close: () => {}, swipe: { current: null } }; }',
  'hooks/useIsMobile': 'export function useIsMobile() { return false; }',
  'hooks/useKeyboardViewport':
    'export function useKeyboardViewport() { return { keyboardOpen: false, clampHeight: null }; }',
  'components/IntroBubble': 'export function IntroBubble() { return null; }',
  'hooks/useIntroTour':
    'export function useIntroTour() { return { intro: null, installFailed: false, installPending: false, onChoice: () => {}, onClose: () => {} }; }',
  'usage/UsageBars': 'export function UsageBars() { return null; }',
  'usage/useUsageBridge':
    'export function useUsageBridge() { return { status: undefined, limits: undefined, pending: false, setEnabled: () => {} }; }',
  'usage/usageStore': 'export function handleUsageMessage() { return false; }',
  'conversations/ConversationSidebar': 'export function ConversationSidebar() { return null; }',
  'conversations/ConversationSearch': 'export function ConversationSearch() { return null; }',
  'conversations/useConversationSidebar':
    'export function useConversationSidebar() { return { hasSidebar: false, open: false, toggle: () => {} }; }',
  'hooks/useLaunchActions':
    'export function useLaunchActions() { return { launch: () => {}, resume: () => {} }; }',
  'components/DirectoryModal': 'export function DirectoryModal() { return null; }',
  'components/LaunchDrawer': 'export function LaunchDrawer() { return null; }',
  'hooks/useDirectoryEditor':
    'export function useDirectoryEditor() { return { modal: { open: false, editing: null }, error: null, assignedAreas: [], add: () => {}, edit: () => {}, close: () => {}, submit: () => {}, remove: () => {} }; }',
  'components/ConnectionIndicator': 'export function ConnectionIndicator() { return null; }',
  'transport/webSocketTransport':
    'export class WebSocketTransport { constructor() {} connect() {} send() {} onMessage() { return () => {}; } onStateChange() { return () => {}; } dispose() {} deliver() {} }',
  'transport/postMessageTransport':
    'export class PostMessageTransport { send() {} onMessage() { return () => {}; } onStateChange() { return () => {}; } dispose() {} }',
  'transport/serverToken': 'export const serverToken = "";',
  'transport/onReconnect': 'export function onReconnect() { return () => {}; }',
};

function orcaStripPlugin(webviewSrcDir) {
  const normalizedSrc = webviewSrcDir.replace(/\\/g, '/');
  return {
    name: 'pixel-office-orca-strip',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === '@xterm/xterm/css/xterm.css' || source.startsWith('@xterm/')) {
        return `${STUB_PREFIX}${source}`;
      }
      if (!importer || !source.startsWith('.')) return null;
      const cleanImporter = importer.replace(/\\/g, '/').split('?')[0];
      if (!cleanImporter.startsWith(normalizedSrc)) return null;
      const resolved = path.resolve(path.dirname(cleanImporter), source).replace(/\\/g, '/');
      if (!resolved.startsWith(`${normalizedSrc}/`)) return null;
      const rel = resolved.slice(normalizedSrc.length + 1);
      if (Object.hasOwn(ORCA_STRIPPED_MODULES, rel)) return `${STUB_PREFIX}${rel}`;
      const stem = rel.replace(/\.(tsx?|jsx?)$/, '');
      if (Object.hasOwn(ORCA_STRIPPED_MODULES, stem)) return `${STUB_PREFIX}${stem}`;
      return null;
    },
    load(id) {
      if (!id.startsWith(STUB_PREFIX)) return null;
      const key = id.slice(STUB_PREFIX.length);
      return ORCA_STRIPPED_MODULES[key] ?? null;
    },
  };
}

export async function startupMessages() {
  const catalog = buildFurnitureCatalog(assets);
  const index = buildAssetIndex(assets);
  if (!index.defaultLayout) throw new Error('Missing bundled default layout');
  const sprites = decodeAllFurniture(assets, catalog);
  for (const entry of catalog) {
    if (!sprites[entry.id]) throw new Error(`Missing furniture sprite: ${entry.id}`);
  }
  const petDirectories = (await readdir(path.join(assets, 'pets'), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const pets = [];
  const petNames = [];
  for (const directory of petDirectories) {
    const petPath = path.join(assets, 'pets', directory);
    const manifest = JSON.parse(await readFile(path.join(petPath, 'manifest.json'), 'utf8'));
    pets.push(decodePetPng(await readFile(path.join(petPath, 'pet.png'))));
    petNames.push(manifest.name);
  }
  return [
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
    { type: 'terminalAvailability', available: false },
    { type: 'characterProfilesLoaded', profiles: DEFAULT_CHARACTER_PROFILES },
    { type: 'characterSpritesLoaded', characters: [] },
    { type: 'petSpritesLoaded', pets, petNames },
    { type: 'floorTilesLoaded', sprites: decodeAllFloors(assets) },
    { type: 'wallTilesLoaded', sets: decodeAllWalls(assets) },
    { type: 'carpetTilesLoaded', sets: decodeAllCarpets(assets) },
    { type: 'furnitureAssetsLoaded', catalog, sprites },
    {
      type: 'layoutLoaded',
      layout: JSON.parse(await readFile(path.join(assets, index.defaultLayout), 'utf8')),
    },
    { type: 'existingAgents', agents: [], agentMeta: {}, directoryNames: {}, externalAgents: {} },
  ];
}

export async function buildPlugin(outputDir = path.join(root, 'office/plugin/panel')) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'pixel-office-'));
  try {
    // Reuse upstream Vite transforms (React, wardrobe glob and inline PNGs).
    // A single IIFE also folds dynamic imports into the panel's one script.
    await build({
      root: path.join(root, 'webview-ui'),
      configFile: path.join(root, 'webview-ui/vite.config.ts'),
      logLevel: 'warn',
      define: {
        'process.env.NODE_ENV': JSON.stringify('production'),
        __ORCA_BUILD__: 'true',
      },
      plugins: [
        orcaStripPlugin(path.join(root, 'webview-ui/src')),
        {
          name: 'pixel-office-local-links',
          enforce: 'pre',
          transform(code, id) {
            if (/\/src\/(constants|changelogData)\.ts$/.test(id)) {
              return code.replace(/https?:\/\/[^'"\s]+/g, 'about:blank');
            }
          },
        },
      ],
      build: {
        outDir: temporary,
        emptyOutDir: true,
        copyPublicDir: false,
        assetsInlineLimit: Number.MAX_SAFE_INTEGER,
        cssCodeSplit: false,
        lib: {
          entry: path.join(root, 'webview-ui/src/main.tsx'),
          name: 'PixelOffice',
          formats: ['iife'],
          fileName: () => 'panel.js',
        },
      },
    });
    let js = await readFile(path.join(temporary, 'panel.js'), 'utf8');
    let css = await readFile(path.join(temporary, 'webview-ui.css'), 'utf8');
    // Public fonts use an absolute CSS path upstream; resolve them at build time.
    for (const match of [
      ...css.matchAll(/url\((['"]?)([^)'"\s]+)\1\)(\s*format\((['"]?)[\w-]+\4\))?/g),
    ]) {
      const filename = match[2];
      if (filename.startsWith('data:')) continue;
      if (/^[a-z]+:/i.test(filename)) throw new Error(`Non-local CSS asset: ${filename}`);
      const publicPath = filename.replace(/^(?:(?:\.\.?\/)|\/)+/, '');
      const data = await readFile(path.join(root, 'webview-ui/public', publicPath));
      const copy = WOFF2_COPIES.get(publicPath);
      if (copy) {
        if (createHash('sha256').update(data).digest('hex') !== copy.sourceSha256) {
          throw new Error(
            `${publicPath} changed upstream; regenerate ${copy.file} (office/fonts/README.md)`,
          );
        }
        const woff2 = (await readFile(path.join(root, copy.file))).toString('base64');
        css = css.replace(match[0], `url("data:font/woff2;base64,${woff2}") format("woff2")`);
        continue;
      }
      const mime = filename.endsWith('.ttf') ? 'font/ttf' : 'application/octet-stream';
      css = css.replace(
        match[0],
        `url("data:${mime};base64,${data.toString('base64')}")${match[3] ?? ''}`,
      );
    }
    js = js.replace(/<\/script/gi, '<\\/script');
    const snapshot = JSON.stringify(await startupMessages()).replace(/</g, '\\u003c');
    const comment = async (file) =>
      `<!-- ${(await readFile(path.join(root, file), 'utf8')).replace(/-->/g, '-- >')} -->`;
    const licenses = `${await comment('LICENSE')}\n${await comment('office/fonts/OFL.txt')}`;
    const html = `<!doctype html>\n${licenses}\n<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none';"><title>Pixel Office</title><style>${css}</style></head><body><div id="root"></div><script id="pixel-office-startup" type="application/json">${snapshot}</script><script>${js}</script></body></html>\n`;
    await mkdir(outputDir, { recursive: true });
    await writeFile(path.join(outputDir, 'index.html'), html);
    console.log(
      `Pixel Office: ${Buffer.byteLength(html).toLocaleString('en-US')} bytes (${path.join(outputDir, 'index.html')})`,
    );
    return html;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildPlugin();
}
