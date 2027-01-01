'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { summarizeMonths } = require('../src/core/insights');
const { project } = require('../src/core/demo');

const now = new Date(2024, 2, 1, 12).getTime();
const card = {
  t: now, agent: 'claude', outcome: 'denied', by: 'you', subject: 'private', note: 'private', waitedMs: 350,
};

test('Insights uses local months and counts decisions separately from rules and timeouts', () => {
  const months = summarizeMonths([
    card, { ...card, by: 'timeout' }, { ...card, by: 'agent', outcome: 'elsewhere' },
    { ...card, by: 'rule', outcome: 'rule-denied', waitedMs: 0 },
    { ...card, by: 'rule', outcome: 'rule-allowed', waitedMs: 0 },
    { ...card, agent: 'codex', outcome: 'always' },
    { ...card, outcome: 'answered', t: new Date(2024, 2, 1).getTime() - 1 },
  ], now);
  assert.equal(months.length, 2);
  const [march, feb] = months;
  assert.equal(march.month, '2024-03');
  assert.equal(march.total, 6);
  assert.equal(march.daily[0], 6);
  assert.equal(march.answered, 2);
  assert.equal(march.denied, 1);
  assert.equal(march.codex, 1);
  assert.equal(march.claude, 5);
  assert.equal(march.ruleBlocked, 1);
  assert.equal(march.ruleAllowed, 1);
  assert.equal(march.waitedMs, 1400);
  assert.equal(feb.daily.length, 29);
  assert.equal(feb.daily[28], 1);
  assert.equal(feb.answered, 1);
  assert.ok(!JSON.stringify(months).includes('private'));
});

test('Empty history, demos, switches and invalid entries never invent activity', () => {
  const ignored = [
    { ...card, cwd: project('win32') }, { ...card, cwd: project('linux') },
    { ...card, t: now + 1 }, { ...card, outcome: 'resumed' }, { ...card, agent: '__proto__' }, {},
  ];
  assert.deepEqual(summarizeMonths(ignored, now), summarizeMonths([], now));
  const [empty] = summarizeMonths([], now);
  assert.equal(empty.total, 0);
  assert.equal(empty.daily.length, 31);
});
