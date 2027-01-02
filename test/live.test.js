'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { summarizeLive } = require('../src/core/live');

test('live view reports only counts and oldest open request time per agent', () => {
  const requests = [
    { agent: 'claude', receivedAt: 500, cwd: 'private' },
    { agent: 'codex', receivedAt: 700, detail: { text: 'secret' } },
    { agent: 'claude', receivedAt: 100, project: 'private' },
  ];
  const done = [{ agent: 'codex', title: 'private' }];
  assert.deepEqual(summarizeLive(requests, done), [
    { agent: 'claude', waiting: 2, finished: 0, oldest: 100 },
    { agent: 'codex', waiting: 1, finished: 1, oldest: 700 },
  ]);
  assert.deepEqual(summarizeLive([], done)[1], { agent: 'codex', waiting: 0, finished: 1, oldest: null });
  assert.equal(summarizeLive([], [])[1].finished, 0);
});
