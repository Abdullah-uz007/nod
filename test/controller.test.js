'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Controller } = require('../src/core/controller');
const { demoPayloads } = require('../src/core/demo');

const demos = Object.fromEntries(demoPayloads('linux').map((d) => [d.name, d]));

/** A stand-in for NodServer that records what it was asked to send. */
class FakeServer extends EventEmitter {
  constructor() {
    super();
    this.sent = new Map();
    this.gone = new Set();
  }
  respond(id, body) {
    if (this.gone.has(id) || this.sent.has(id)) return false;
    this.sent.set(id, body);
    return true;
  }
}

function setup() {
  const server = new FakeServer();
  let clock = 1_000_000;
  const controller = new Controller({ server, now: () => clock });
  const events = [];
  controller.on('outcome', (o) => events.push(o));
  const ask = (id, name) => server.emit('request', { id, agent: demos[name].agent, payload: demos[name].payload, receivedAt: clock });
  return { server, controller, events, ask, tick: (ms) => (clock += ms) };
}

test('queues requests in arrival order and hides the private suggestion', () => {
  const { controller, ask } = setup();
  ask('a', 'claude-bash');
  ask('b', 'codex-push');
  const cards = controller.cards();
  assert.deepEqual(cards.map((c) => c.id), ['a', 'b']);
  assert.equal(cards[0].alwaysAllow.label, 'Always allow');
  assert.equal('private' in cards[0], false);
  assert.equal(JSON.stringify(cards).includes('permission_suggestions'), false);
});

test('Allow is refused until the card has been on screen long enough', () => {
  const { controller, server, ask, tick } = setup();
  ask('a', 'claude-bash');
  assert.deepEqual(controller.decide('a', 'allow'), { ok: false, reason: 'arming' }, 'not shown yet');
  controller.markShown('a');
  tick(300);
  assert.deepEqual(controller.decide('a', 'allow'), { ok: false, reason: 'arming' });
  tick(400);
  assert.deepEqual(controller.decide('a', 'allow'), { ok: true, outcome: 'allowed' });
  assert.equal(server.sent.get('a').hookSpecificOutput.decision.behavior, 'allow');
  assert.equal(controller.size, 0);
});

test('risky requests stay armed longer', () => {
  const { controller, ask, tick } = setup();
  ask('a', 'codex-push');
  controller.markShown('a');
  tick(800);
  assert.equal(controller.decide('a', 'allow').reason, 'arming');
  tick(500);
  assert.equal(controller.decide('a', 'allow').ok, true);
});

test('Deny works right away, and only the card on top can be answered', () => {
  const { controller, server, ask } = setup();
  ask('a', 'claude-bash');
  ask('b', 'codex-patch');
  assert.equal(controller.decide('b', 'deny').reason, 'not-current');
  assert.equal(controller.decide('a', 'nonsense').reason, 'unknown-action');
  assert.deepEqual(controller.decide('a', 'deny'), { ok: true, outcome: 'denied' });
  assert.equal(server.sent.get('a').hookSpecificOutput.decision.behavior, 'deny');
  assert.equal(controller.top().id, 'b');
});

test('"Always allow" sends the suggestion back to Claude Code only', () => {
  const { controller, server, ask, tick } = setup();
  ask('a', 'claude-bash');
  controller.markShown('a');
  tick(700);
  assert.equal(controller.decide('a', 'always').ok, true);
  const decision = server.sent.get('a').hookSpecificOutput.decision;
  assert.deepEqual(decision.updatedPermissions, [demos['claude-bash'].payload.permission_suggestions[0]]);

  ask('b', 'codex-push');
  assert.equal(controller.decide('b', 'always').reason, 'no-always', 'Codex has no rules to save');
});

test('"Answer in the agent" sends no decision', () => {
  const { controller, server, events, ask } = setup();
  ask('a', 'claude-web');
  assert.deepEqual(controller.decide('a', 'defer'), { ok: true, outcome: 'deferred' });
  assert.equal(server.sent.get('a'), null);
  assert.deepEqual(events, [{ id: 'a', outcome: 'deferred' }]);
});

test('a request the agent already dropped reports "elsewhere"', () => {
  const { controller, server, ask } = setup();
  ask('a', 'claude-bash');
  server.gone.add('a');
  assert.deepEqual(controller.decide('a', 'deny'), { ok: true, outcome: 'elsewhere' });
});

test('hang-ups remove cards; only the top one gets an outcome', () => {
  const { controller, server, events, ask } = setup();
  ask('a', 'claude-bash');
  ask('b', 'codex-push');
  ask('c', 'claude-web');
  server.emit('cancel', { id: 'b', reason: 'closed' });
  assert.deepEqual(controller.cards().map((c) => c.id), ['a', 'c']);
  assert.deepEqual(events, []);
  server.emit('cancel', { id: 'a', reason: 'expired' });
  assert.deepEqual(events, [{ id: 'a', outcome: 'expired' }]);
  server.emit('cancel', { id: 'zzz', reason: 'closed' });
  assert.equal(controller.size, 1);
});

test('questions and plans go straight back to the agent', () => {
  const { controller, server } = setup();
  server.emit('request', { id: 'q', agent: 'claude', payload: { tool_name: 'AskUserQuestion', tool_input: {} }, receivedAt: 1 });
  assert.equal(controller.size, 0);
  assert.equal(server.sent.get('q'), null);
});

test('pausing hands every waiting request back', () => {
  const { controller, server, events, ask } = setup();
  ask('a', 'claude-bash');
  ask('b', 'codex-push');
  assert.equal(controller.releaseAll(), 2);
  assert.equal(controller.size, 0);
  assert.equal(server.sent.get('a'), null);
  assert.equal(server.sent.get('b'), null);
  assert.deepEqual(events, [{ id: 'a', outcome: 'deferred' }]);
});
