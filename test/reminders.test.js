'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const schedule = require('../src/renderer/reminders');
const { sanitize } = require('../src/core/config');

const card = { receivedAt: 0, timeoutMs: 600000 };

test('reminders default to off and reject unknown settings', () => {
  for (const reminders of [undefined, true, 'always', 'once', 'quiet', 'twice']) {
    const expected = typeof reminders === 'string' && reminders !== 'always' ? reminders : 'off';
    assert.equal(sanitize({ ui: { reminders } }, 'win32').ui.reminders, expected);
  }
});

test('reminders highlight before chiming and stop on handback', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const events = [];
  const stop = schedule(card, 'twice', sound => events.push(sound));
  t.mock.timers.tick(29999);
  assert.deepEqual(events, []);
  t.mock.timers.tick(1);
  assert.deepEqual(events, [false]);
  t.mock.timers.tick(90000);
  assert.deepEqual(events, [false, true]);
  stop();
  t.mock.timers.tick(180000);
  assert.deepEqual(events, [false, true]);
});

test('skip finished, muted schedules, missed deadlines and stale wake-up alerts', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const events = [];
  const notify = sound => events.push(sound);
  schedule({ ...card, kind: 'finished' }, 'twice', notify);
  schedule({ ...card, timeoutMs: 30000 }, 'once', notify);
  schedule(card, 'off', notify);
  schedule(card, 'quiet', notify);
  t.mock.timers.tick(60000);
  assert.deepEqual(events, []);
  schedule(card, 'twice', notify);
  schedule(card, 'once', notify);
  t.mock.timers.tick(60000);
  assert.deepEqual(events, [true, true]);
  t.mock.timers.tick(180000);
  assert.deepEqual(events, [true, true, true]);
});
