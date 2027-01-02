'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sanitize } = require('../src/core/config');
const { summarizeWeek } = require('../src/core/insights');
const { requestSound, explainCommand } = require('../src/renderer/attention');

test('agent sounds respect global mute, focus and warning priority', () => {
  const ui = sanitize({ ui: { sound: 'own', claudeSound: 'off', codexSound: 'mmhm' } }).ui;
  assert.equal(requestSound(ui, 'claude', 'request'), 'off');
  assert.equal(requestSound(ui, 'codex', 'request'), 'mmhm');
  assert.equal(requestSound(ui, 'other', 'request'), 'own');
  ui.focus = true;
  for (const kind of ['finished', 'reminder', 'request']) assert.equal(requestSound(ui, 'codex', kind), 'off');
  assert.equal(requestSound(ui, 'claude', 'danger'), 'original');
  ui.sound = 'off';
  assert.equal(requestSound(ui, 'claude', 'danger'), 'off');
});

test('attention settings require explicit opt-in', () => {
  const ui = sanitize({ ui: { island: 1, translate: {}, focus: 'true', codexSound: 'invalid' } }).ui;
  assert.deepEqual([ui.island, ui.translate, ui.focus, ui.codexSound], [false, false, false, 'default']);
});

test('translator declines partial explanations of unfamiliar shell input', () => {
  assert.match(explainCommand('git push -u origin fix/test'), /upstream/);
  assert.match(explainCommand('npm test'), /execute code/);
  for (const command of ['git push --force', 'git status && npm test', 'ls > file', 'git status\nls',
    'npm test | cat', 'git push origin --delete', 'git push origin $(pwd)', 'git status\u202e']) {
    assert.equal(explainCommand(command), null);
  }
});

test('weekly recap covers seven local dates across New Year and returns only counts', () => {
  const now = new Date(2026, 0, 2, 10).getTime();
  const first = new Date(2025, 11, 27).getTime();
  const event = (t, outcome) => ({ agent: 'codex', subject: 'private', t, outcome });
  assert.deepEqual(summarizeWeek([
    event(first - 1, 'allowed'), event(first, 'rule-allowed'), event(now, 'denied'), event(now, 'answered'),
    event(now, 'rule-denied'), event(now + 1, 'allowed'), event(now, 'stopped'), event(now, 'unknown'),
  ], now), { daily: [1, 0, 0, 0, 0, 0, 3], allowed: 1, denied: 2, other: 1 });
});
