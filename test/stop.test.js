'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isStopped, setStopped, stopPath, watchStop, stopGaps } = require('../src/core/stop');
const { buildStop, STOP_MESSAGE, DENY_MESSAGE } = require('../src/core/decisions');
const { tempDir } = require('./helpers');

test('the switch is a file that says what it does', () => {
  const home = tempDir();
  assert.equal(isStopped(home), false);
  setStopped(home, true);
  setStopped(home, true);
  assert.equal(isStopped(home), true);
  assert.match(fs.readFileSync(stopPath(home), 'utf8'), /Let agents work again.*delete this file/s);
  setStopped(home, false);
  setStopped(home, false);
  assert.equal(isStopped(home), false);
  assert.equal(isStopped(path.join(home, 'nothing', 'here')), false, 'no folder, no stop');
});

test('only a missing file means that agents can work', (t) => {
  const home = tempDir();
  for (const [code, stopped] of [['ENOENT', false], ['ENOTDIR', false], ['EPERM', true], ['EACCES', true], ['EIO', true]]) {
    const stat = t.mock.method(fs, 'statSync', () => {
      throw Object.assign(new Error(code), { code });
    });
    assert.equal(isStopped(home), stopped, code);
    stat.mock.restore();
  }
});

test('a stop that cannot be saved says so', () => {
  assert.throws(() => setStopped(path.join(tempDir(), 'missing'), true), { code: 'ENOENT' });
});

test('it notices when the file comes or goes without Nod', async () => {
  const home = tempDir();
  let seen = 0;
  const unwatch = watchStop(home, () => (seen += 1));
  const change = async (act) => {
    const before = seen;
    act();
    for (let i = 0; i < 100 && seen === before; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(seen > before);
  };
  await new Promise((resolve) => setTimeout(resolve, 100)); // macOS needs a moment to start watching
  await change(() => fs.writeFileSync(stopPath(home), ''));
  await change(() => fs.rmSync(stopPath(home)));
  unwatch();
  assert.doesNotThrow(watchStop(path.join(home, 'missing'), () => {}));
});

test('the label names the agents a stop may not reach', () => {
  assert.deepEqual(stopGaps([{ agent: 'claude', state: 'on' }, { agent: 'codex', state: 'on' }]), []);
  const gaps = stopGaps([{ agent: 'claude', state: 'outdated' }, { agent: 'codex', state: 'waiting' }, { agent: 'codex', state: 'off' }]);
  assert.match(gaps[0], /^Claude Code isn't: reconnect/);
  assert.match(gaps[1], /^Codex may not be: /);
  assert.match(gaps[2], /^Codex isn't: it's not connected/);
});

test('each agent gets the answer that stops it', () => {
  const claude = buildStop('claude', 'PreToolUse');
  assert.equal(claude.hookSpecificOutput.permissionDecision, 'deny', 'without this, Claude Code would run the action and stop after it');
  assert.equal(claude.continue, false);
  assert.match(claude.stopReason, /Nod/);
  // With anything more in it, Codex drops the whole answer and runs the action.
  assert.deepEqual(buildStop('codex', 'PreToolUse'), {
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: STOP_MESSAGE },
  });
  const card = (agent) => buildStop(agent, 'PermissionRequest').hookSpecificOutput;
  assert.deepEqual(card('claude').decision, { behavior: 'deny', message: STOP_MESSAGE, interrupt: true });
  assert.deepEqual(card('codex').decision, { behavior: 'deny', message: STOP_MESSAGE });
});

test('the message asks for the opposite of what a normal no does', () => {
  assert.match(DENY_MESSAGE, /Try a different approach/);
  assert.match(STOP_MESSAGE, /Don't try anything else.*wait until the user tells you to go on/);
  // When Codex itself asks, its model gets no more than 900 bytes of an answer.
  assert.ok(Buffer.byteLength(STOP_MESSAGE) < 600);
});
