import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';

import type { Account } from '../src/limits/limitsBoardModel.js';
import { buildLimitsBoardRows } from '../src/limits/limitsBoardModel.js';
import { renderScene } from '../src/office/engine/renderer.js';
import type { Character } from '../src/office/types.js';
import { CharacterState } from '../src/office/types.js';
import type { OrcaPanelBridge } from '../src/transport/orcaTransport.js';
import { OrcaTransport } from '../src/transport/orcaTransport.js';
import type { MessageTransport } from '../src/transport/types.js';
import { useOrcaAccounts } from '../src/transport/useOrcaAccounts.js';

vi.mock('../src/office/sprites/spriteCache.js', () => ({
  getCachedSprite: () => ({ width: 16, height: 24 }),
  getOutlineSprite: vi.fn(),
}));
vi.mock('../src/office/sprites/spriteData.js', () => ({
  getCharacterSprites: vi.fn(),
  BUBBLE_HEART_SPRITE: [],
}));
vi.mock('../src/office/engine/characters.js', () => ({ getCharacterSprite: () => [] }));

const accounts: Account[] = [
  {
    id: 'work-codex',
    agentKind: 'codex',
    label: 'Codex A',
    active: true,
    usage: { fiveHourPct: 0, weeklyPct: 75, resetsAt: 123456, stale: true },
  },
  {
    id: 'personal-claude',
    agentKind: 'claude',
    label: 'Claude A',
    active: false,
    usage: 'unknown',
  },
];

test('board row and rendered character badge use the same account colour', () => {
  for (const account of accounts) {
    const colors: string[] = [];
    const context = {
      fillStyle: '',
      save() {},
      restore() {},
      drawImage() {},
      fillRect() {
        colors.push(this.fillStyle);
      },
    };
    renderScene(
      context as unknown as CanvasRenderingContext2D,
      [],
      [
        {
          id: 1,
          accountId: account.id,
          state: CharacterState.IDLE,
          x: 0,
          y: 0,
          palette: 0,
          repeat: 0,
          blinkShut: 0,
        } as Character,
      ],
      0,
      0,
      1,
      null,
      null,
    );
    expect(colors.at(-1)).toBe(buildLimitsBoardRows([account], 0)[0].badgeColor);
  }
});

// This is the same hook App uses to feed both the wall board and expanded overlay.
function AppAccounts({ transport }: { transport: MessageTransport }) {
  return React.createElement('output', null, JSON.stringify(useOrcaAccounts(transport)));
}
const renderAccounts = (transport: MessageTransport) =>
  renderToStaticMarkup(React.createElement(AppAccounts, { transport }));

test('App account hook receives initial and updated Orca transport messages, including removal', async () => {
  let update: ((payload: unknown) => void) | undefined;
  const bridge: OrcaPanelBridge = {
    request: async (method) => (method === 'office.snapshot' ? { agents: [], accounts } : {}),
    on: (_event, handler) => {
      update = handler;
    },
  };
  const transport = new OrcaTransport([], bridge);
  const changed = vi.fn();
  const unsubscribe = transport.subscribeAccounts(changed);
  try {
    expect(renderAccounts(transport)).toContain('[]');
    transport.send({ type: 'webviewReady' });
    await Promise.resolve();
    await Promise.resolve();
    expect(transport.getAccounts()).toEqual(accounts);
    expect(renderAccounts(transport)).toContain('work-codex');
    expect(renderAccounts(transport)).toContain('fiveHourPct');
    update!({ agents: [], accounts: [accounts[1]] });
    expect(renderAccounts(transport)).not.toContain('work-codex');
    expect(renderAccounts(transport)).toContain('personal-claude');
    update!({ agents: [], accounts: [] });
    expect(renderAccounts(transport)).toContain('[]');
    expect(changed).toHaveBeenCalledTimes(3);
    unsubscribe();
    update!({ agents: [], accounts });
    expect(changed).toHaveBeenCalledTimes(3);
  } finally {
    transport.dispose();
  }
});

test('App account hook returns an empty list for other transports', () => {
  expect(renderAccounts({} as MessageTransport)).toContain('[]');
});
