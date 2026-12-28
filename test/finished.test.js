'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Finished } = require('../src/core/finished');
const { tempDir } = require('./helpers');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The list with a stand-in for the server, and for what a transcript says about each finish. */
function setup(t, { after = 60, finish = {}, ...more } = {}) {
  const server = new EventEmitter();
  const file = path.join(tempDir(), 'chat.jsonl');
  fs.writeFileSync(file, '');
  const reads = [];
  const state = { after, finish: { tookMs: 90000, waitsFor: null, link: 'claude://x', card: { title: 'Finished in 2 min' }, ...finish } };
  const finished = new Finished({
    server,
    after: () => state.after,
    read: async (o) => {
      reads.push(o);
      return state.finish;
    },
    writeMs: 1,
    quietMs: 300,
    everyMs: 5,
    armMs: 40,
    ...more,
  });
  t.after(() => finished.dispose());
  const changes = [];
  finished.on('change', () => changes.push(finished.size));
  return {
    server,
    finished,
    reads,
    state,
    changes,
    titles: () => finished.cards().map((card) => card.title),
    stops: (chat = 'a', agent = 'claude') =>
      server.emit('finish', { agent, payload: { session_id: chat, transcript_path: file }, receivedAt: Date.now() }),
    asks: (chat = 'a', payload = {}) => server.emit('request', { agent: 'claude', payload: { session_id: chat, ...payload } }),
    goesOn: () =>
      fs.appendFileSync(file, `${JSON.stringify({ type: 'user', timestamp: new Date(Date.now() + 1000).toISOString() })}\n`),
  };
}

test('longer work gets a card, a short answer does not', async (t) => {
  const { finished, stops, state, changes } = setup(t);
  stops();
  await sleep(30);
  assert.equal(finished.size, 1);
  assert.deepEqual(changes, [1]);
  assert.match(finished.cards()[0].id, /^[0-9a-f-]{36}$/);
  state.finish.tookMs = 59000;
  stops('b');
  await sleep(30);
  assert.equal(finished.size, 1);
  state.after = 0;
  stops('b');
  await sleep(30);
  assert.equal(finished.size, 2, 'every time');
  state.after = null;
  stops('c');
  await sleep(30);
  assert.equal(finished.size, 2, 'never');
});

test('nothing to tell, or an unreadable transcript, is no card', async (t) => {
  const { finished, stops, state, changes } = setup(t);
  state.finish = null;
  stops();
  await sleep(30);
  const broken = setup(t, { read: () => Promise.reject(new Error('gone')) });
  broken.stops();
  await sleep(30);
  assert.deepEqual([finished.size, broken.finished.size, changes], [0, 0, []]);
});

test('the card goes when its chat goes on', async (t) => {
  const { finished, stops, asks, goesOn } = setup(t);
  stops();
  stops('b');
  await sleep(30);
  asks('a', { agent_id: 'helper' });
  assert.equal(finished.size, 2, 'a helper in the background can ask at any time');
  asks('b');
  assert.equal(finished.size, 1, 'a request from the same chat');
  goesOn();
  await sleep(40);
  assert.equal(finished.size, 0, 'a new message in the same chat');
});

test('one card per chat: the newest finish', async (t) => {
  const { finished, stops, state, titles } = setup(t);
  stops();
  await sleep(30);
  const [{ id }] = finished.cards();
  state.finish = { ...state.finish, card: { title: 'Finished in 3 min' } };
  stops();
  assert.equal(finished.size, 0, 'the old one leaves at once');
  await sleep(30);
  assert.deepEqual(titles(), ['Finished in 3 min']);
  assert.notEqual(finished.cards()[0].id, id);
  stops('a', 'codex');
  await sleep(30);
  assert.equal(finished.size, 2, 'the same id in another agent is another chat');
});

test('a click counts once the card has been up for a moment', async (t) => {
  const { finished, stops } = setup(t);
  stops();
  await sleep(30);
  const [{ id }] = finished.cards();
  assert.equal(finished.close(id), null, "it isn't on screen yet");
  finished.markShown(id);
  assert.equal(finished.close(id), null, 'too early');
  await sleep(60);
  finished.markShown(id);
  assert.equal(finished.close(id), null, 'it came back after a request, so it starts anew');
  await sleep(60);
  assert.deepEqual(finished.close(id), { link: 'claude://x' });
  assert.equal(finished.close(id), null);
  assert.equal(finished.size, 0);
});

test('what you were told about does not count again', async (t) => {
  const { finished, stops, reads, state } = setup(t);
  const close = async () => {
    const [{ id }] = finished.cards();
    finished.markShown(id);
    await sleep(50);
    finished.close(id);
  };
  stops();
  await sleep(30);
  stops(); // the first card left by itself: the chat went on
  await sleep(30);
  assert.deepEqual([reads[0].since, reads[1].since], [undefined, undefined]);
  await close();
  stops();
  await sleep(30);
  assert.equal(reads[2].since, reads[1].finishedAt, 'you closed the second card');
  state.finish = { ...state.finish, tookMs: 5000 };
  stops();
  await sleep(30);
  stops();
  await sleep(30);
  assert.equal(reads[4].since, reads[3].finishedAt, 'a short answer: you were still there');
  state.finish = { ...state.finish, waitsFor: 'task' };
  stops();
  await sleep(30);
  stops();
  await sleep(30);
  assert.equal(reads[6].since, reads[4].finishedAt, 'but not while something it waits for still runs');
});

test('work that waits for something is not over yet', async (t) => {
  const helpers = setup(t, { finish: { waitsFor: 'helpers' } });
  helpers.stops();
  const task = setup(t, { finish: { waitsFor: 'task' } });
  task.stops();
  const goesOn = setup(t, { finish: { waitsFor: 'task' } });
  goesOn.stops();
  await sleep(50);
  assert.equal(task.finished.size, 0, 'it usually goes on by itself');
  goesOn.goesOn();
  await sleep(400);
  assert.equal(task.finished.size, 1, 'nothing happened, so here is the card');
  assert.equal(goesOn.finished.size, 0);
  assert.equal(helpers.finished.size, 0, 'helpers always report back');
});

test('a late card goes to the end of the line', async (t) => {
  const { stops, state, titles } = setup(t, { finish: { waitsFor: 'task', card: { title: 'late' } } });
  stops('a');
  await sleep(30);
  state.finish = { ...state.finish, waitsFor: null, card: { title: 'on screen' } };
  stops('b');
  await sleep(400);
  assert.deepEqual(titles(), ['on screen', 'late']);
});

test('pausing clears the list, and what was still on its way', async (t) => {
  const { finished, stops, server } = setup(t);
  stops();
  await sleep(30);
  stops('b');
  finished.clear();
  await sleep(30);
  assert.equal(finished.size, 0);
  finished.dispose();
  stops();
  await sleep(30);
  assert.deepEqual([finished.size, server.listenerCount('finish'), server.listenerCount('request')], [0, 0, 0]);
});
