'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sanitize } = require('../src/core/config');
const { MAX_BYTES, readPicked, readOwn, saveOwn, ownPath } = require('../src/core/sound');

test('sound settings preserve old choices and reject unsafe names', () => {
  for (const [raw, expected] of [[true, 'original'], [false, 'off'], ['mmhm', 'mmhm'],
    ['own', 'own'], ['off', 'off'], ['unknown', 'original'], [null, 'original']]) {
    assert.equal(sanitize({ ui: { sound: raw } }).ui.sound, expected);
  }
  for (const soundName of ['', 'a\nb', 'a'.repeat(81), null, 123]) {
    assert.equal(sanitize({ ui: { soundName } }).ui.soundName, null);
  }
  assert.equal(sanitize({ ui: { soundName: 'my sound.wav' } }).ui.soundName, 'my sound.wav');
});

test('volume and accent accept bounded values and preserve a muted volume', () => {
  for (const volume of [0, 55, 100]) {
    const ui = sanitize({ ui: { volume, accent: '#34aAbb' } }).ui;
    assert.equal(ui.volume, volume);
    assert.equal(ui.accent, '#34aAbb');
  }
  for (const volume of [-1, 101, 3.5, '80', undefined]) {
    const ui = sanitize({ ui: { volume, accent: 'red' } }).ui;
    assert.equal(ui.volume, 100);
    assert.equal(ui.accent, null);
  }
});

test('sound files are bounded and a failed save preserves the previous copy', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nod-sound-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.equal(readOwn(home), null);
  const file = path.join(home, 'picked');
  fs.writeFileSync(file, '');
  assert.throws(() => readPicked(file));
  assert.throws(() => readPicked(home));
  fs.writeFileSync(file, Buffer.alloc(MAX_BYTES + 1));
  assert.throws(() => readPicked(file), /big/);
  saveOwn(Buffer.from('old'), home);
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('disk failure'); });
  assert.throws(() => saveOwn(Buffer.from('new'), home), /disk failure/);
  rename.mock.restore();
  assert.deepEqual(readOwn(home), Buffer.from('old'));
  assert.deepEqual(fs.readdirSync(path.dirname(ownPath(home))), ['own']);
  assert.throws(() => saveOwn(Buffer.alloc(MAX_BYTES + 1), home));
  assert.deepEqual(readOwn(home), Buffer.from('old'));
  fs.renameSync(ownPath(home), file);
  fs.mkdirSync(ownPath(home));
  assert.throws(() => saveOwn(Buffer.from('new'), home));
  assert.equal(readOwn(home), null);
});
