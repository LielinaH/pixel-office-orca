import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext, Script } from 'node:vm';

import { build } from 'esbuild';
import { afterAll, beforeAll, test } from 'vitest';

import type { ServerMessage } from '../../core/src/messages.js';
import { OrcaTransport } from '../src/transport/orcaTransport.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const output = mkdtempSync(path.join(os.tmpdir(), 'pixel-office-test-'));
let html: string;
let startup: ServerMessage[];

beforeAll(() => {
  const script = new URL('../../office/scripts/build-plugin.mjs', import.meta.url).href;
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { buildPlugin } from ${JSON.stringify(script)}; await buildPlugin(${JSON.stringify(output)});`,
    ],
    { cwd: root, stdio: 'pipe', timeout: 120_000 },
  );
  html = readFileSync(path.join(output, 'index.html'), 'utf8');
  const snapshot =
    /<script id="pixel-office-startup" type="application\/json">(.*?)<\/script>/s.exec(html);
  assert.ok(snapshot);
  startup = JSON.parse(snapshot[1]) as ServerMessage[];
}, 120_000);

afterAll(() => rmSync(output, { recursive: true, force: true }));

test('Orca sends the embedded startup snapshot on ready in dependency order, with no agents', async () => {
  const transport = new OrcaTransport(startup);
  const received: ServerMessage[] = [];
  const unsubscribe = transport.onMessage((message) => received.push(message));
  transport.send({ type: 'launchAgent' });
  await Promise.resolve();
  assert.equal(received.length, 0);
  transport.send({ type: 'webviewReady' });
  assert.equal(received.length, 0);
  await Promise.resolve();
  assert.deepEqual(
    received.map((message) => message.type),
    [
      'settingsLoaded',
      'officeAccess',
      'terminalAvailability',
      'characterProfilesLoaded',
      'characterSpritesLoaded',
      'petSpritesLoaded',
      'floorTilesLoaded',
      'wallTilesLoaded',
      'carpetTilesLoaded',
      'furnitureAssetsLoaded',
      'layoutLoaded',
      'existingAgents',
    ],
  );
  const layout = received.find((message) => message.type === 'layoutLoaded');
  assert.ok(layout?.layout?.furniture.length > 0);
  const access = received.find((message) => message.type === 'officeAccess');
  assert.equal(access?.readOnly, false);
  const furniture = received.find((message) => message.type === 'furnitureAssetsLoaded');
  assert.ok(furniture && furniture.catalog.length > 0);
  for (const entry of furniture.catalog) assert.ok(furniture.sprites[entry.id]);
  assert.deepEqual(received.find((message) => message.type === 'existingAgents')?.agents, []);
  unsubscribe();
  transport.send({ type: 'webviewReady' });
  await Promise.resolve();
  assert.equal(received.length, startup.length);
  transport.dispose();
});

test('built panel is one offline HTML file with embedded scripts, styles, sprites and font', () => {
  assert.deepEqual(readdirSync(output), ['index.html']);
  const withoutLicense = html.replace(/<!--.*?-->/gs, '').replace(/\/\*![\s\S]*?\*\//g, '');
  // React's diagnostic URL and XML namespaces are strings, not requests.
  // Keep them visible in the artifact; blanket escaping would hide new URLs too.
  const inertUrls = new Set([
    'https://react.dev/errors/',
    'http://www.w3.org/2000/svg',
    'http://www.w3.org/1998/Math/MathML',
    'http://www.w3.org/1999/xlink',
    'http://www.w3.org/XML/1998/namespace',
  ]);
  const decoded = withoutLicense
    .replace(/\\x([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  for (const match of decoded.matchAll(/https?:\/\/[^\s"'`<>\\]+/gi)) {
    assert.ok(inertUrls.has(match[0]), `Unexpected bundled URL: ${match[0]}`);
  }
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=/i);
  assert.doesNotMatch(html, /<link\b[^>]*\bhref\s*=/i);
  // The pixel font ships as WOFF2 ('wOF2' is 'd09GMg' in base64), never as the 1 MB TTF.
  assert.match(html, /url\("data:font\/woff2;base64,d09GMg[^"]*"\) format\("woff2"\)/);
  assert.doesNotMatch(html, /data:font\/ttf|format\(["']?truetype/);
  assert.ok(Buffer.byteLength(html) < 2_000_000, `panel is ${Buffer.byteLength(html)} bytes`);
  assert.match(html, /data:image\/png;base64,/);
  assert.match(html, /Copyright \(c\) 2026 Pablo De Lucca/);
  assert.match(html, /Copyright NZWStudios2024 2025/);
  assert.match(html, /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(html, /connect-src 'none'/);
  assert.doesNotMatch(html, /media-src/);
  assert.doesNotMatch(html, /process\.env\.NODE_ENV/);
  assert.doesNotMatch(html, /xterm/i);
  assert.doesNotMatch(
    html,
    /AudioContext|playDoneSound|playPermissionSound|officeRadio|pixel-agents\.radio/i,
  );
  assert.doesNotMatch(html, /tailscale|\.ts\.net/i);
  assert.doesNotMatch(html, /new Worker\(/);
  assert.doesNotMatch(
    html,
    /Instant Detection \(Hooks\)|Add Asset Directory|Open Sessions Folder/i,
  );
  for (const script of html.matchAll(/<script>(.*?)<\/script>/gs)) {
    assert.doesNotThrow(() => new Script(script[1]));
  }
  const styles = /<style>(.*?)<\/style>/s.exec(html)?.[1] ?? '';
  for (const match of styles.matchAll(/url\(["']?([^"')]+)/g)) {
    assert.ok(match[1].startsWith('data:'), `Unbundled CSS asset: ${match[1]}`);
  }
});

test('runtime and transport agree for Orca, VS Code and standalone, including empty Orca markers', async () => {
  const bundle = await build({
    stdin: {
      contents:
        "import { transport } from './src/transport/index.ts'; import { isBrowserRuntime } from './src/runtime.ts'; globalThis.selected = transport; globalThis.browser = isBrowserRuntime;",
      resolveDir: path.join(root, 'webview-ui'),
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    define: { 'import.meta.env.DEV': 'false' },
  });
  const scenarios = [
    { orca: {}, vscode: false, transport: 'OrcaTransport' },
    { orca: {}, vscode: true, transport: 'OrcaTransport' },
    { vscode: true, transport: 'PostMessageTransport' },
    { vscode: false, transport: 'WebSocketTransport' },
    { orca: undefined, vscode: true, transport: 'PostMessageTransport' },
    { orca: null, vscode: true, transport: 'PostMessageTransport' },
    { orca: undefined, vscode: false, transport: 'WebSocketTransport' },
    { orca: null, vscode: false, transport: 'WebSocketTransport' },
  ];
  for (const scenario of scenarios) {
    let vscodeCalls = 0;
    const sockets: string[] = [];
    const context = {
      window: {
        ...('orca' in scenario ? { orca: scenario.orca } : {}),
        location: { search: '', protocol: 'http:', host: 'standalone.test' },
      },
      document: { getElementById: () => ({ textContent: '[]' }) },
      ...(scenario.vscode
        ? {
            acquireVsCodeApi: () => {
              vscodeCalls++;
              return { postMessage() {} };
            },
          }
        : {}),
      WebSocket: class {
        constructor(url: string) {
          sockets.push(url);
        }
      },
      URLSearchParams,
      selected: undefined as unknown as { constructor: { name: string }; state: string },
      browser: false,
    };
    runInNewContext(bundle.outputFiles[0].text, context);
    assert.equal(context.selected.constructor.name, scenario.transport);
    const browser = scenario.transport === 'WebSocketTransport';
    assert.equal(context.browser, browser);
    assert.deepEqual(sockets, browser ? ['ws://standalone.test/ws'] : []);
    assert.equal(vscodeCalls, scenario.transport === 'PostMessageTransport' ? 1 : 0);
    if (!browser) assert.equal(context.selected.state, 'connected');
  }
});
