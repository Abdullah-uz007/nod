'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { followAnswer, transcriptOf } = require('../src/core/transcript');
const { tempDir } = require('./helpers');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The lines below have the shape Claude Code 2.1.330 to 2.1.358 writes.
const asks = (id, input, name = 'Bash') => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const starts = (id) => ({ type: 'call-started', toolUseId: id, name: 'Bash' });
const ends = (id, more = {}) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'done', ...more }] } });

function setup(t, before = [], more = {}) {
  const file = path.join(tempDir(), 'chat.jsonl');
  const payload = { transcript_path: file, tool_name: 'Bash', tool_input: { command: 'git push' }, ...more };
  const target = transcriptOf(payload);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const write = (...entries) => fs.appendFileSync(target, entries.map((e) => `${JSON.stringify(e)}\n`).join(''));
  if (before.length) write(...before);
  const seen = { answers: 0 };
  const stop = followAnswer(payload, () => (seen.answers += 1), { everyMs: 10 });
  t.after(stop);
  return { write, seen, stop, target };
}

test('a yes in Claude Code shows as soon as the action starts', async (t) => {
  const { write, seen } = setup(t, [asks('t1', { command: 'git push' })]);
  await sleep(40);
  assert.equal(seen.answers, 0, 'still waiting for an answer');
  write(starts('t1'));
  await sleep(40);
  assert.equal(seen.answers, 1);
  write(ends('t1'));
  await sleep(40);
  assert.equal(seen.answers, 1, 'only once');
});

test('a no, or a version that only writes results, shows with the result', async (t) => {
  const { write, seen } = setup(t, [asks('t1', { command: 'git push' })]);
  write(ends('t1', { is_error: true }));
  await sleep(40);
  assert.equal(seen.answers, 1);
});

test('other actions, and the same one from earlier, mean nothing', async (t) => {
  const earlier = [asks('t0', { command: 'git push' }), starts('t0'), ends('t0')];
  const { write, seen } = setup(t, [...earlier, asks('t1', { command: 'ls' }), asks('t2', { command: 'git push' })]);
  write(starts('t1'), ends('t1'), ends('t0'));
  await sleep(40);
  assert.equal(seen.answers, 0);
  write(starts('t2'));
  await sleep(40);
  assert.equal(seen.answers, 1);
});

test('Claude Code can write the question down later than it asks', async (t) => {
  const { write, seen, target } = setup(t);
  await sleep(30);
  write(asks('t1', { command: 'git push' }), starts('t1'));
  await sleep(40);
  assert.equal(seen.answers, 1, 'question and answer in one go');
  assert.ok(fs.existsSync(target));
});

test('lines that arrive in pieces are put together, also inside a character', async (t) => {
  const { seen, target } = setup(t, [asks('t1', { command: 'git push' })]);
  const line = Buffer.from(`${JSON.stringify(ends('t1', { content: 'fertig ✓' }))}\n`);
  const cut = line.indexOf(0xe2) + 1;
  fs.appendFileSync(target, line.subarray(0, cut));
  await sleep(40);
  assert.equal(seen.answers, 0);
  fs.appendFileSync(target, line.subarray(cut));
  await sleep(40);
  assert.equal(seen.answers, 1);
});

test('full paths and defaults that only hooks see make no difference', async (t) => {
  const edit = { file_path: 'src/a.js', old_string: 'a', new_string: 'b' };
  const tool_input = { ...edit, file_path: path.resolve('src/a.js'), replace_all: false };
  const other = { ...edit, new_string: 'c' };
  const { write, seen } = setup(t, [asks('t1', edit, 'Edit'), asks('t2', other, 'Edit')], { tool_name: 'Edit', tool_input });
  write(starts('t2'));
  await sleep(40);
  assert.equal(seen.answers, 0, 'another change to the same file');
  write(starts('t1'));
  await sleep(40);
  assert.equal(seen.answers, 1);
});

test('so do defaults deep inside, but not a different question', async (t) => {
  const ask = (question, more) => ({ questions: [{ question, options: [{ label: 'Yes' }, { label: 'No' }], ...more }] });
  const before = [asks('t1', ask('Ship it?'), 'AskUserQuestion'), asks('t2', { questions: [] }, 'AskUserQuestion'), asks('t3', ask('Ship what?'), 'AskUserQuestion')];
  const { write, seen } = setup(t, before, { tool_name: 'AskUserQuestion', tool_input: ask('Ship it?', { multiSelect: false }) });
  write(ends('t2'), ends('t3'));
  await sleep(40);
  assert.equal(seen.answers, 0);
  write(ends('t1'));
  await sleep(40);
  assert.equal(seen.answers, 1);
});

test("a subagent's question is followed in the subagent's own transcript", async (t) => {
  const { write, seen, target } = setup(t, [asks('t1', { command: 'git push' })], { agent_id: 'a1b2' });
  assert.ok(target.endsWith(path.join('chat', 'subagents', 'agent-a1b2.jsonl')));
  write(ends('t1'));
  await sleep(40);
  assert.equal(seen.answers, 1);
});

test('nothing happens after stopping, or without a usable transcript', async (t) => {
  const { write, seen, stop } = setup(t, [asks('t1', { command: 'git push' })]);
  stop();
  write(starts('t1'));
  await sleep(40);
  assert.equal(seen.answers, 0);
  const unusable = [undefined, 7, 'chat.jsonl', path.resolve('a.txt'), '\\\\server\\share\\chat.jsonl', '//server/share/chat.jsonl'];
  for (const payload of unusable.map((file) => ({ transcript_path: file }))) {
    assert.equal(transcriptOf(payload), null, payload.transcript_path);
    followAnswer(payload, () => assert.fail('no answer to see'))();
  }
  assert.equal(transcriptOf({ transcript_path: path.resolve('chat.jsonl'), agent_id: '../../x' }), null);
});
