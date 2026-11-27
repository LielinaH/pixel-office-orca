import assert from 'node:assert/strict';

import { test } from 'vitest';

import type { ServerMessage } from '../../core/src/messages';
import type { OfficeAgent } from '../../office/plugin/src/agents/types';
import { OfficeState } from '../src/office/engine/officeState';
import { buildDynamicCatalog } from '../src/office/layout/furnitureCatalog';
import { ROOM_CHAIR_TYPE, ROOM_DESK_TYPE, ROOM_PC_TYPE } from '../src/office/rooms';
import type { OfficeLayout } from '../src/office/types';
import {
  accountPalette,
  applyOrcaRoomMessage,
  DONE_VISIBLE_MS,
  OrcaAgentMessages,
} from '../src/transport/orcaAgents';
import type { OrcaPanelBridge } from '../src/transport/orcaTransport';
import { OrcaTransport } from '../src/transport/orcaTransport';

const base: OfficeLayout = {
  version: 1,
  cols: 4,
  rows: 4,
  tiles: Array(16).fill(8),
  furniture: [],
  areas: [],
  areaTiles: Array(16).fill(null),
};
const startup: ServerMessage[] = [
  { type: 'layoutLoaded', layout: base },
  { type: 'characterProfilesLoaded', profiles: Array(8).fill({ body: 'body' }) },
];
const agent = (id: string, projectId = 'project-1'): OfficeAgent => ({
  id,
  projectId,
  projectName: projectId,
  title: 'Worker',
  agentKind: 'codex',
  state: 'working',
  stateStartedAt: 1000,
  tool: 'read',
  accountId: 'work',
  accountLabel: 'Work',
  host: 'local',
});

test('maps stable identities, project seats, accounts, working tools, waiting, blocked, done and removal into core messages', () => {
  const mapper = new OrcaAgentMessages(startup);
  const first = mapper.update({ agents: [agent('a'), agent('b', 'project-2')] }, 2000);
  const created = first.filter((m) => m.type === 'agentCreated');
  assert.equal(created.length, 2);
  assert.notEqual(created[0].seatId, created[1].seatId);
  assert.notDeepEqual(
    [created[0].palette, created[0].repeat],
    [created[1].palette, created[1].repeat],
  );
  assert.ok(
    first.some(
      (m) => m.type === 'agentTeamInfo' && m.accountLabel === 'Work' && m.agentName === 'Worker',
    ),
  );
  assert.ok(first.some((m) => m.type === 'agentToolStart' && m.toolName === 'read'));
  assert.equal(
    first.findIndex((m) => m.type === 'existingAgents') <
      first.findIndex((m) => m.type === 'agentCreated'),
    true,
  );
  const second = mapper.update({ agents: [{ ...agent('a'), state: 'waiting' }] }, 3000);
  assert.ok(second.some((m) => m.type === 'agentClosed' && m.id === created[1].id));
  assert.ok(
    second.some((m) => m.type === 'agentStatus' && m.id === created[0].id && m.awaitingInput),
  );
  assert.equal(
    second.some((m) => m.type === 'agentCreated'),
    false,
  );
  const blocked = mapper.update({ agents: [{ ...agent('a'), state: 'blocked' }] }, 4000);
  assert.ok(blocked.some((m) => m.type === 'agentToolPermission'));
  const done = mapper.update({ agents: [{ ...agent('a'), state: 'done' }] }, 5000);
  assert.ok(
    done.some((m) => m.type === 'agentStatus' && m.status === 'waiting' && !m.awaitingInput),
  );
  const removed = mapper.update({ agents: [] }, 6000);
  assert.ok(removed.some((m) => m.type === 'agentClosed' && m.id === created[0].id));
  const readded = mapper.update({ agents: [agent('a')] }, 7000);
  assert.equal(readded.find((m) => m.type === 'agentCreated')?.id, created[0].id);
});

test('core restore messages actually put agents in distinct project seats and reassign after a new arrival', () => {
  buildDynamicCatalog({
    catalog: [
      {
        id: ROOM_DESK_TYPE,
        label: 'Table',
        category: 'desks',
        width: 32,
        height: 32,
        footprintW: 2,
        footprintH: 2,
        isDesk: true,
        backgroundTiles: 1,
        orientation: 'front',
      },
      {
        id: ROOM_CHAIR_TYPE,
        label: 'Chair',
        category: 'chairs',
        width: 16,
        height: 16,
        footprintW: 1,
        footprintH: 1,
        isDesk: false,
        backgroundTiles: 0,
        orientation: 'back',
      },
      {
        id: ROOM_PC_TYPE,
        label: 'PC',
        category: 'electronics',
        width: 16,
        height: 32,
        footprintW: 1,
        footprintH: 2,
        isDesk: false,
        backgroundTiles: 1,
        canPlaceOnSurfaces: true,
        orientation: 'front',
      },
    ],
    sprites: { [ROOM_DESK_TYPE]: [['']], [ROOM_CHAIR_TYPE]: [['']], [ROOM_PC_TYPE]: [['']] },
  });
  const mapper = new OrcaAgentMessages(startup);
  const office = new OfficeState(base);
  const apply = (messages: ServerMessage[]) => {
    for (const message of messages) {
      if (message.type === 'agentStatus' && message.releaseSeat) {
        office.setAgentActive(message.id, false);
        office.releaseAgentSeat(message.id);
      }
      if (message.type === 'layoutLoaded') office.rebuildFromLayout(message.layout as OfficeLayout);
      if (message.type === 'agentCreated')
        office.addAgent(
          message.id,
          message.palette,
          message.repeat,
          message.seatId,
          true,
          message.directoryName,
        );
      if (message.type === 'existingAgents') applyOrcaRoomMessage(office, message);
    }
  };
  apply(mapper.update({ agents: [agent('a'), agent('b', 'project-2')] }, 2000));
  const initial = [...office.characters.values()];
  assert.ok(initial.every((ch) => ch.seatId));
  assert.notEqual(initial[0].seatId, initial[1].seatId);
  apply(mapper.update({ agents: [agent('a'), agent('b', 'project-2'), agent('c')] }, 3000));
  const current = [...office.characters.values()];
  assert.equal(current.length, 3);
  assert.equal(new Set(current.map((ch) => ch.seatId)).size, 3);
  apply(
    mapper.update(
      { agents: [{ ...agent('a'), state: 'done' }, agent('b', 'project-2'), agent('c')] },
      4000,
    ),
  );
  assert.equal(office.characters.get(1)?.seatId, null);
  apply(
    mapper.update(
      {
        agents: [{ ...agent('a'), state: 'done' }, agent('b', 'project-2'), agent('c'), agent('d')],
      },
      5000,
    ),
  );
  assert.ok(office.characters.get(4)?.seatId);
  assert.equal(office.characters.get(1)?.seatId, null);
});

test('stable account colour is independent of agent identity and valid for any cast size', () => {
  assert.equal(accountPalette('work', 8), accountPalette('work', 8));
  for (const count of [0, 1, 8, 100])
    assert.ok(
      accountPalette('account', count) >= 0 &&
        accountPalette('account', count) < Math.max(1, count),
    );
});

test('panel requests a snapshot, subscribes before requesting and receives updates through the core transport', async () => {
  const callbacks = new Map<string, (payload: unknown) => void>();
  const calls: string[] = [];
  let disposed = false;
  const bridge: OrcaPanelBridge = {
    request: async (method) => {
      calls.push(method);
      assert.ok(callbacks.has('office.update'));
      return { agents: [agent('a')] };
    },
    on: (event, handler) => {
      callbacks.set(event, handler);
      return {
        dispose: () => {
          disposed = true;
        },
      };
    },
  };
  const transport = new OrcaTransport(startup, bridge);
  const received: ServerMessage[] = [];
  transport.onMessage((m) => received.push(m));
  transport.send({ type: 'webviewReady' });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(calls.includes('office.snapshot'));
  assert.ok(received.some((m) => m.type === 'agentCreated'));
  callbacks.get('office.update')!({ agents: [] });
  assert.ok(received.some((m) => m.type === 'agentClosed'));
  transport.dispose();
  assert.equal(disposed, true);
  assert.ok(calls.includes('office.close'));
});

test('shared project names route by projectId, stable rooms never accumulate, done agents stay as characters', () => {
  const mapper = new OrcaAgentMessages(startup);
  const office = new OfficeState(base);
  const a = { ...agent('same-a', 'p1'), projectName: 'shared' };
  const b = { ...agent('same-b', 'p2'), projectName: 'shared' };
  const apply = (agents: OfficeAgent[], now: number) => {
    const messages = mapper.update({ agents }, now);
    const roster = messages.find((m) => m.type === 'existingAgents')!;
    applyOrcaRoomMessage(office, roster);
    return roster;
  };
  apply([a, b], 2000);
  const initial = JSON.stringify(office.getLayout());
  const ids = [...office.characters.keys()];
  assert.notEqual(office.characters.get(ids[0])!.seatId, office.characters.get(ids[1])!.seatId);
  for (let i = 0; i < 5; i++) apply([a, b], 3000 + i);
  assert.equal(JSON.stringify(office.getLayout()), initial);
  const done = { ...a, state: 'done' as const, stateStartedAt: 4000 };
  apply([done, b], 4000);
  const ch = office.characters.get(ids[0])!;
  assert.equal(ch.seatId, null);
  assert.equal(ch.deskReleased, true);
  assert.ok(ch.loungeAreaLabel);
  // Walk for long enough to reach the room and repeatedly wander. Never leave it afterwards.
  ch.matrixEffect = null;
  let arrived = false;
  for (let i = 0; i < 3000; i++) {
    office.update(0.05);
    const l = office.getLayout();
    const inRoom: boolean = l.areaTiles?.[ch.tileRow * l.cols + ch.tileCol] === ch.loungeAreaLabel;
    if (inRoom) arrived = true;
    if (arrived) assert.ok(inRoom, 'finished agent left its room');
  }
  assert.ok(arrived, 'finished agent never reached its room');
  apply([done, b], 4000 + DONE_VISIBLE_MS - 1);
  assert.notEqual(office.characters.get(ids[0])?.matrixEffect, 'despawn');
  // Hours later the agent is still open in Orca, so it is still on the floor.
  const roster = apply([done, b], 4000 + DONE_VISIBLE_MS + 3 * 3600_000);
  assert.ok(roster.type === 'existingAgents' && roster.agents.includes(ids[0]));
  for (let i = 0; i < 100; i++) office.update(0.05);
  assert.ok(office.characters.has(ids[0]), 'an open, finished agent vanished from the office');
  assert.notEqual(office.characters.get(ids[0])?.matrixEffect, 'despawn');
  apply([a, b], 4000 + DONE_VISIBLE_MS + 3 * 3600_000 + 1000);
  assert.ok(office.characters.get(ids[0])?.seatId, 'resumed agent must return to its project desk');
});

test('agents that finished long before the panel opened are still characters, beside working ones', () => {
  const mapper = new OrcaAgentMessages(startup);
  const office = new OfficeState(base);
  const now = 100 * 3600_000;
  const agents: OfficeAgent[] = [
    { ...agent('w', 'p1'), stateStartedAt: now - 5000 },
    { ...agent('d1', 'p1'), state: 'done', stateStartedAt: now - 69 * 3600_000 },
    { ...agent('d2', 'p1'), state: 'done', stateStartedAt: now - 3 * 3600_000 },
  ];
  const messages = mapper.update({ agents }, now);
  assert.equal(messages.filter((m) => m.type === 'agentCreated').length, 3);
  applyOrcaRoomMessage(
    office,
    messages.find((m) => m.type === 'existingAgents')!,
  );
  assert.equal(office.characters.size, 3);
  for (const ch of office.characters.values()) assert.notEqual(ch.matrixEffect, 'despawn');
});

test('once every agent of a project has been done a while, its folded room no longer holds them', () => {
  const mapper = new OrcaAgentMessages(startup);
  const office = new OfficeState(base);
  const now = 100 * 3600_000;
  const agents: OfficeAgent[] = [
    { ...agent('d1', 'p1'), state: 'done', stateStartedAt: now - 3 * 3600_000 },
    { ...agent('w', 'p2'), stateStartedAt: now - 5000 },
  ];
  const messages = mapper.update({ agents }, now);
  const roster = messages.find((m) => m.type === 'existingAgents')!;
  applyOrcaRoomMessage(office, roster);
  const plan = (
    roster as unknown as {
      orcaRooms: { plan: { roomsByProjectId: Record<string, { folded: boolean }> } };
    }
  ).orcaRooms.plan;
  assert.equal(plan.roomsByProjectId.p1?.folded, true);
  assert.equal(office.characters.size, 2);
  const ch = [...office.characters.values()].find((c) => c.seatId === null)!;
  assert.equal(ch.loungeAreaLabel, undefined);
});
