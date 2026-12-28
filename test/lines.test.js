'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Tail, linesBack, firstLine, entryOf } = require('../src/core/lines');
const { tempDir } = require('./helpers');

function fileWith(text) {
  const file = path.join(tempDir(), 'chat.jsonl');
  fs.writeFileSync(file, text);
  return file;
}

async function backwards(file, options) {
  const lines = [];
  for await (const line of linesBack(file, options)) lines.push(line.toString());
  return lines;
}

test('backwards: the same lines from last to first, wherever the pieces are cut', async () => {
  const lines = ['{"a":1}', '', 'ein längerer Text mit ✓ und 日本語', 'x'.repeat(50), '', '{"b":2}'];
  const expected = [...lines].reverse();
  for (const text of [lines.join('\n'), `${lines.join('\n')}\n`]) {
    const file = fileWith(text);
    const last = text.endsWith('\n') ? ['', ...expected] : expected;
    for (const atOnce of [1, 2, 3, 7, 16, 49, 50, 51, 52, 1000]) {
      assert.deepEqual(await backwards(file, { atOnce }), last, `${atOnce} bytes at once`);
    }
  }
  assert.deepEqual(await backwards(fileWith('')), ['']);
});

test('backwards: it gives up after a while, without a line that is cut in half', async () => {
  const file = fileWith('first line\nsecond line\nthird line');
  assert.deepEqual(await backwards(file, { most: 15, atOnce: 4 }), ['third line']);
  assert.deepEqual(await backwards(file, { most: 1000, atOnce: 4 }), ['third line', 'second line', 'first line']);
});

test('backwards: stopping early closes the file', async () => {
  const file = fileWith('one\ntwo\nthree\n');
  for await (const line of linesBack(file)) if (line.toString() === 'two') break;
  fs.rmSync(file); // Windows refuses this while the file is open
  await assert.rejects(backwards(file), { code: 'ENOENT' });
});

test('following: only what comes after the start, and only whole lines', () => {
  const file = fileWith('old\nolder\n');
  const tail = new Tail(file);
  assert.deepEqual(tail.read(), []);
  fs.appendFileSync(file, 'new\nhal');
  assert.deepEqual(tail.read().filter(Boolean), ['new']);
  fs.appendFileSync(file, 'f\n');
  assert.deepEqual(tail.read().filter(Boolean), ['half']);
  const back = new Tail(file, { back: 9 });
  assert.deepEqual(back.read().filter(Boolean), ['new', 'half']);
  assert.deepEqual(new Tail(path.join(tempDir(), 'none.jsonl')).read(), [], 'not there yet');
});

test('the first line, unless it is endless', async () => {
  assert.equal(await firstLine(fileWith('{"id":"✓"}\nrest\n')), '{"id":"✓"}');
  assert.equal(await firstLine(fileWith('no line break')), null);
  assert.equal(await firstLine(fileWith(`${'x'.repeat(100)}\n`), { most: 50 }), null);
});

test('a line that is not an entry is null', () => {
  assert.deepEqual(entryOf('{"a":1}'), { a: 1 });
  assert.deepEqual(entryOf(Buffer.from('{"a":"✓"}')), { a: '✓' });
  for (const line of ['', '{"a":', 'null', '42', '"text"']) assert.equal(entryOf(line), null, line);
});
