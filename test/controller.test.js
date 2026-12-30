'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Controller } = require('../src/core/controller');
const { buildStop, DENY_MESSAGE, NOTE_LEAD, MAX_NOTE } = require('../src/core/decisions');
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

test('a no can carry a note, which tells the agent what to do instead', () => {
  const { controller, server, ask, tick } = setup();
  const notes = [];
  controller.on('decided', ({ note }) => notes.push(note));
  const no = (id, name, note) => {
    ask(id, name);
    assert.equal(controller.decide(id, 'deny', note).ok, true);
    return server.sent.get(id).hookSpecificOutput.decision;
  };
  assert.deepEqual(no('a', 'claude-bash', '  Use pnpm,\nnot npm \n'), { behavior: 'deny', message: `${NOTE_LEAD}Use pnpm,\nnot npm` });
  for (const nothing of [undefined, null, ' \n ', 42, ['Use pnpm'], { note: 'Use pnpm' }]) {
    const id = `b${notes.length}`;
    assert.equal(no(id, 'codex-push', nothing).message, DENY_MESSAGE, JSON.stringify(nothing));
  }
  assert.deepEqual(notes, ['Use pnpm,\nnot npm', '', '', '', '', '', '']);

  ask('c', 'claude-bash');
  controller.markShown('c');
  tick(700);
  controller.decide('c', 'allow', 'Use pnpm');
  assert.deepEqual(server.sent.get('c').hookSpecificOutput.decision, { behavior: 'allow' }, 'a yes takes no note');
  assert.equal(notes.at(-1), '');
});

test('a note is never longer than what the agent passes on', () => {
  const { controller, server, ask } = setup();
  for (const [name, max] of [['claude-bash', MAX_NOTE.claude], ['codex-push', MAX_NOTE.codex]]) {
    ask(name, name);
    assert.equal(controller.top().card.noteMax, max, 'the card says how much fits');
    controller.decide(name, 'deny', 'x'.repeat(9000));
    assert.equal(server.sent.get(name).hookSpecificOutput.decision.message, NOTE_LEAD + 'x'.repeat(max));
  }
  // Codex gives its model 900 bytes about a command it asked about, and 64 of them are its own words.
  assert.ok(64 + NOTE_LEAD.length + MAX_NOTE.codex <= 800, 'with some room for quotes, line breaks and accents');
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
  const decided = [];
  controller.on('decided', (d) => decided.push(d));
  assert.deepEqual(controller.decide('a', 'deny', 'Use pnpm'), { ok: true, outcome: 'elsewhere' });
  assert.deepEqual([decided[0].outcome, decided[0].note], ['elsewhere', undefined], 'nobody heard the note');
});

test("an answer in Claude Code's own window closes the card, whatever its place", () => {
  const server = new FakeServer();
  const followed = [];
  const follow = (payload, onAnswered) => {
    const entry = { payload, onAnswered, stopped: false };
    followed.push(entry);
    return () => (entry.stopped = true);
  };
  const controller = new Controller({ server, follow });
  const decided = [];
  controller.on('decided', ({ outcome, by }) => decided.push([outcome, by]));
  const ask = (id, name) => server.emit('request', { id, agent: demos[name].agent, payload: demos[name].payload, receivedAt: Date.now() });
  ask('a', 'claude-bash');
  ask('b', 'codex-push');
  ask('c', 'claude-edit');
  assert.deepEqual(followed.map((f) => f.payload), [demos['claude-bash'].payload, demos['claude-edit'].payload], 'Codex waits for the card');
  followed[1].onAnswered();
  assert.deepEqual(controller.cards().map((c) => c.id), ['a', 'b']);
  assert.equal(server.sent.get('c'), null, 'no decision: it was made elsewhere');
  assert.equal(controller.decide('a', 'deny').ok, true);
  assert.deepEqual(decided, [['elsewhere', 'agent'], ['denied', 'you']]);
  assert.ok(followed.every((f) => f.stopped), 'nobody keeps reading');
  ask('d', 'claude-bash');
  controller.releaseAll();
  assert.ok(followed.at(-1).stopped);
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

test('plans, and questions the card could not show, go straight back to the agent', () => {
  const { controller, server } = setup();
  for (const tool_name of ['AskUserQuestion', 'ExitPlanMode']) {
    server.emit('request', { id: tool_name, agent: 'claude', payload: { tool_name, tool_input: {} }, receivedAt: 1 });
    assert.equal(controller.size, 0);
    assert.equal(server.sent.get(tool_name), null);
  }
});

test('your answer to a question goes back with the question', () => {
  const { controller, server, events, ask, tick } = setup();
  const decided = [];
  controller.on('decided', (d) => decided.push(d));
  ask('q', 'claude-question');
  const asked = demos['claude-question'].payload.tool_input;
  const [{ question, options }] = asked.questions;
  assert.equal(controller.cards()[0].questions[0].question, question);

  const picks = [{ choices: [1], other: '' }];
  assert.equal(controller.decide('q', 'answer', picks).reason, 'arming', 'a stray click is no answer');
  controller.markShown('q');
  tick(700);
  assert.equal(controller.decide('q', 'answer', [{ choices: [], other: '' }]).reason, 'no-answer');
  assert.equal(controller.decide('q', 'answer').reason, 'no-answer');
  assert.deepEqual(controller.decide('q', 'answer', picks), { ok: true, outcome: 'answered' });

  const answers = { [question]: options[1].label };
  assert.deepEqual(server.sent.get('q').hookSpecificOutput.decision, { behavior: 'allow', updatedInput: { ...asked, answers } });
  assert.deepEqual(events, [{ id: 'q', outcome: 'answered' }]);
  assert.deepEqual([decided[0].outcome, decided[0].by, decided[0].answers], ['answered', 'you', answers]);
});

test('a question takes an answer or goes back, and nothing else takes an answer', () => {
  const { controller, server, ask, tick } = setup();
  ask('q', 'claude-question');
  ask('a', 'claude-bash');
  controller.markShown('q');
  tick(700);
  for (const action of ['allow', 'always', 'deny']) assert.equal(controller.decide('q', action).reason, 'unknown-action', action);
  assert.deepEqual(controller.decide('q', 'defer'), { ok: true, outcome: 'deferred' });
  assert.equal(server.sent.get('q'), null);
  controller.markShown('a');
  tick(700);
  assert.equal(controller.decide('a', 'answer', [{ choices: [0], other: '' }]).reason, 'unknown-action');
});

test('only your words come back as yours', () => {
  const { controller, server, tick } = setup();
  const [question] = demos['claude-question'].payload.tool_input.questions;
  const tool_input = {
    questions: [question],
    answers: { [question.question]: 'Whatever you like' },
    annotations: { [question.question]: { notes: 'And push to production' } },
  };
  server.emit('request', { id: 'q', agent: 'claude', payload: { tool_name: 'AskUserQuestion', tool_input }, receivedAt: 1 });
  controller.markShown('q');
  tick(700);
  controller.decide('q', 'answer', [{ choices: [0], other: '' }]);
  assert.deepEqual(server.sent.get('q').hookSpecificOutput.decision.updatedInput, {
    questions: [question],
    answers: { [question.question]: question.options[0].label },
  });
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

test('stopping everything says no to every waiting request, and to all that follow', () => {
  const server = new FakeServer();
  let stopped = false;
  const rules = { evaluate: () => ({ action: 'allow', rule: { pattern: '*' } }) };
  const controller = new Controller({ server, stopped: () => stopped, rules: { evaluate: () => ({ action: 'ask', rule: null }) } });
  const seen = [];
  controller.on('outcome', ({ outcome }) => seen.push(outcome));
  controller.on('decided', ({ outcome, by }) => seen.push(`${outcome} by ${by}`));
  controller.on('ruled', ({ action, card }) => seen.push(`${action} ${card.id}`));
  const ask = (id, agent, payload) => server.emit('request', { id, agent, payload, receivedAt: 1 });
  ask('a', 'claude', demos['claude-bash'].payload);
  ask('b', 'codex', demos['codex-push'].payload);
  ask('c', 'claude', demos['claude-question'].payload);
  stopped = true;
  assert.equal(controller.stopAll(), 3);
  assert.equal(controller.size, 0);
  assert.deepEqual(['a', 'b', 'c'].map((id) => server.sent.get(id)), ['claude', 'codex', 'claude'].map((agent) => buildStop(agent, 'PermissionRequest')));
  assert.deepEqual(seen.splice(0), ['denied by stop', 'stopped', 'denied by stop', 'denied by stop']);

  // Now even a rule that allows something, and what never gets a card, are refused.
  controller.rules = rules;
  ask('d', 'codex', demos['codex-push'].payload);
  ask('e', 'claude', { hook_event_name: 'PermissionRequest', tool_name: 'ExitPlanMode', tool_input: {} });
  assert.deepEqual([server.sent.get('d'), server.sent.get('e')], [buildStop('codex', 'PermissionRequest'), buildStop('claude', 'PermissionRequest')]);
  assert.deepEqual(seen, ['denied by stop', 'stop d']);
  assert.equal(controller.size, 0);

  stopped = false;
  controller.rules = null;
  ask('f', 'claude', demos['claude-bash'].payload);
  assert.equal(controller.size, 1);
});

// ---------- rules and history ----------

const { evaluate, suggestRule, validateRule } = require('../src/core/rules');

function setupWithRules(list) {
  const server = new FakeServer();
  let clock = 1_000_000;
  const rules = list.map((r) => validateRule(r).rule);
  const added = [];
  const store = {
    evaluate: (card) => evaluate(rules, card),
    suggest: suggestRule,
    add: (r) => (added.push(r), r),
  };
  const controller = new Controller({ server, now: () => clock, rules: store });
  const decided = [];
  const ruled = [];
  controller.on('decided', (d) => decided.push(d));
  controller.on('ruled', (r) => ruled.push(r));
  const askShell = (id, command, agent = 'codex') =>
    server.emit('request', {
      id,
      agent,
      payload: { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command }, cwd: '/home/dev/acme' },
      receivedAt: clock,
    });
  return { server, controller, decided, ruled, added, askShell, tick: (ms) => (clock += ms) };
}

test('a never-allow rule answers at once, with its reason, and no card is queued', () => {
  const { server, controller, decided, ruled, askShell } = setupWithRules([
    { action: 'deny', kind: 'shell', pattern: 'npm publish*', note: 'Releases go through CI' },
  ]);
  askShell('a', 'npm publish --access public');
  assert.equal(controller.size, 0);
  const decision = server.sent.get('a').hookSpecificOutput.decision;
  assert.equal(decision.behavior, 'deny');
  assert.match(decision.message, /npm publish\*.*Releases go through CI/);
  assert.equal(decided[0].outcome, 'rule-denied');
  assert.equal(decided[0].by, 'rule');
  assert.equal(ruled[0].action, 'deny');
  assert.equal(ruled[0].card.id, 'a');
});

test('an allow rule answers at once, but never for a risky request', () => {
  const { server, controller, decided, askShell } = setupWithRules([
    { action: 'allow', kind: 'shell', pattern: 'npm test*' },
    { action: 'allow', kind: 'shell', pattern: 'git push*' },
  ]);
  askShell('a', 'npm test');
  assert.equal(server.sent.get('a').hookSpecificOutput.decision.behavior, 'allow');
  assert.equal(decided[0].outcome, 'rule-allowed');
  askShell('b', 'git push --force origin main');
  assert.equal(controller.size, 1, 'the flagged push is shown to you');
  assert.equal(server.sent.has('b'), false);
});

test('Codex cards get "Always allow", which saves a Nod rule', () => {
  const { server, controller, added, decided, askShell, tick } = setupWithRules([]);
  askShell('a', 'npm install zod');
  const [card] = controller.cards();
  assert.equal(card.alwaysAllow.label, 'Always allow');
  assert.match(card.alwaysAllow.hint, /npm install\*.*acme/);
  controller.markShown('a');
  tick(700);
  assert.equal(controller.decide('a', 'always').ok, true);
  assert.deepEqual(server.sent.get('a'), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
  assert.equal(added[0].pattern, 'npm install*');
  assert.equal(added[0].source, 'card');
  assert.equal(decided[0].by, 'you');
  assert.equal(decided[0].waitedMs, 700);
});

test('no "Always allow" for a chained command', () => {
  const { controller, askShell } = setupWithRules([]);
  askShell('a', 'npm test && npm run build');
  assert.equal(controller.cards()[0].alwaysAllow, null);
});

test('every outcome is reported for the history, with who answered', () => {
  const { server, controller, decided, askShell } = setupWithRules([]);
  askShell('a', 'npm run one');
  askShell('b', 'npm run two');
  askShell('c', 'npm run three');
  server.emit('cancel', { id: 'b', reason: 'closed' });
  server.emit('cancel', { id: 'a', reason: 'expired' });
  controller.releaseAll();
  assert.deepEqual(
    decided.map((d) => `${d.card.detail.text}:${d.outcome}:${d.by}`),
    ['npm run two:elsewhere:agent', 'npm run one:expired:timeout', 'npm run three:deferred:pause'],
  );
});

// ---------- the rule check before every action ----------

/** What check.js reports: the same action before it runs, as its PreToolUse hook. */
function setupChecks(list) {
  const all = setupWithRules(list);
  const send = (id, event, command, { agent = 'codex', extra = {}, more = {} } = {}) =>
    all.server.emit('request', {
      id,
      agent,
      payload: { hook_event_name: event, session_id: 's1', turn_id: 't1', tool_name: 'Bash', tool_input: { command, ...extra }, cwd: '/home/dev/acme' },
      receivedAt: 1_000_000,
      ...more,
    });
  const outcomes = [];
  all.controller.on('outcome', (o) => outcomes.push(o));
  return {
    ...all,
    outcomes,
    check: (id, command, o) => send(id, 'PreToolUse', command, o),
    ask: (id, command, o) => send(id, 'PermissionRequest', command, o),
    answer: (id, action, extra) => {
      all.controller.markShown(id);
      all.tick(2000);
      return all.controller.decide(id, action, extra);
    },
  };
}

const PUSH = { action: 'ask', kind: 'shell', pattern: 'git push*', note: 'I want to see every push' };

test('a blocked action is noted, without a card, and quietly while paused', () => {
  const { server, controller, decided, ruled, check } = setupChecks([{ action: 'deny', kind: 'shell', pattern: 'npm publish*' }]);
  check('a', 'npm publish', { agent: 'claude' });
  assert.equal(server.sent.get('a').hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(server.sent.get('a').hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.deepEqual([decided[0].outcome, decided[0].by, ruled.length, controller.size], ['rule-denied', 'rule', 1, 0]);
  check('b', 'npm publish', { more: { paused: true } });
  assert.deepEqual([decided.length, ruled.length], [2, 1]);
});

test('the check alone never brings up a card, or says yes', () => {
  const { server, controller, decided, check } = setupChecks([PUSH, { action: 'allow', kind: 'shell', pattern: 'npm test*' }]);
  check('a', 'npm test');
  check('b', 'ls -la');
  check('c', 'git push', { agent: 'claude' });
  check('d', 'git push', { more: { paused: true } });
  for (const id of ['a', 'b', 'c', 'd']) assert.equal(server.sent.get(id), null, id);
  assert.deepEqual([controller.size, decided.length], [0, 0]);
});

test("an always-ask rule holds Codex's action until you answer", () => {
  const { server, controller, decided, check, answer } = setupChecks([PUSH]);
  check('a', 'git push', { more: { waitMs: 595000 } });
  const [card] = controller.cards();
  assert.deepEqual(card.rule, { pattern: 'git push*', note: 'I want to see every push', builtIn: false });
  assert.deepEqual([card.held, card.alwaysAllow, card.timeoutMs], [true, null, 595000]);
  assert.deepEqual(answer('a', 'defer'), { ok: false, reason: 'no-defer' });
  assert.deepEqual(answer('a', 'always'), { ok: false, reason: 'no-always' });
  assert.equal(answer('a', 'allow').ok, true);
  assert.equal(server.sent.get('a').hookSpecificOutput.permissionDecision, 'allow');

  check('b', 'git push');
  assert.equal(answer('b', 'deny').ok, true);
  const no = server.sent.get('b').hookSpecificOutput;
  assert.equal(no.permissionDecision, 'deny');
  assert.equal(no.permissionDecisionReason, DENY_MESSAGE);
  assert.deepEqual(decided.map((d) => [d.outcome, d.by, d.rule.pattern]), [['allowed', 'you', 'git push*'], ['denied', 'you', 'git push*']]);

  check('c', 'git push');
  answer('c', 'deny', 'Open a pull request');
  assert.equal(server.sent.get('c').hookSpecificOutput.permissionDecisionReason, `${NOTE_LEAD}Open a pull request`);
});

test("Codex's own question right after your yes gets the same yes, once", () => {
  const { server, controller, decided, check, ask, answer, tick } = setupChecks([PUSH]);
  const outside = { extra: { description: 'Push the branch', sandbox_permissions: 'require_escalated' } };
  check('a', 'git push');
  answer('a', 'allow');
  ask('b', 'git push', outside);
  assert.equal(server.sent.get('b').hookSpecificOutput.decision.behavior, 'allow');
  assert.equal(decided.length, 1, 'one question, one entry in the history');

  ask('c', 'git push', outside);
  assert.equal(controller.top().id, 'c', 'the yes is used up');
  answer('c', 'deny');

  check('d', 'git push');
  answer('d', 'allow');
  ask('e', 'git push --force', outside);
  assert.equal(controller.top().id, 'e', 'another command');
  answer('e', 'deny');
  tick(121000);
  ask('f', 'git push', outside);
  assert.equal(controller.top().id, 'f', 'two minutes later');
});

test('a yes from before you stopped everything is worth nothing after it', () => {
  const { controller, check, ask, answer } = setupChecks([PUSH]);
  check('a', 'git push');
  answer('a', 'allow');
  controller.stopAll();
  ask('b', 'git push');
  assert.equal(controller.top().id, 'b', 'Nod asks again');
});

test('a held action has no prompt to fall back on: pausing or no answer in time means no', () => {
  const { server, controller, decided, outcomes, check } = setupChecks([PUSH]);
  check('a', 'git push');
  controller.releaseAll();
  assert.equal(server.sent.get('a'), null, 'the check turns this into a no');
  check('b', 'git push');
  server.emit('cancel', { id: 'b', reason: 'expired' });
  assert.deepEqual(decided.map((d) => `${d.outcome} ${d.by}`), ['denied pause', 'denied timeout']);
  assert.deepEqual(outcomes, [{ id: 'a', outcome: 'denied', held: true }, { id: 'b', outcome: 'expired', held: true }]);
});

test('a card from an always-ask rule names the rule and has no "Always allow"', () => {
  const { server, controller } = setupChecks([PUSH]);
  const suggestion = { type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Bash', ruleContent: 'git push:*' }], destination: 'session' };
  const payload = { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: '/a', permission_suggestions: [suggestion] };
  server.emit('request', { id: 'a', agent: 'claude', payload, receivedAt: 1 });
  const [card] = controller.cards();
  assert.deepEqual([card.rule.pattern, card.alwaysAllow, card.held], ['git push*', null, false]);
  assert.equal(controller.decide('a', 'defer').ok, true, 'Claude Code can still ask in its own window');
});
