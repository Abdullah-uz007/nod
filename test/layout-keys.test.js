'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cardBounds, WINDOW_WIDTH, EDGE_GAP } = require('../src/core/layout');
const { isValidAccelerator, keyLabel, DEFAULT_KEYS } = require('../src/core/keys');
const { sanitize } = require('../src/core/config');

const workArea = { x: 0, y: 0, width: 1536, height: 912 };

test('cards sit in the chosen corner of the work area', () => {
  assert.deepEqual(cardBounds({ position: 'bottom-right', workArea, height: 300 }), {
    x: 1536 - WINDOW_WIDTH - EDGE_GAP,
    y: 912 - 300 - EDGE_GAP,
    width: WINDOW_WIDTH,
    height: 300,
  });
  assert.deepEqual(cardBounds({ position: 'top-center', workArea, height: 300 }), {
    x: Math.round((1536 - WINDOW_WIDTH) / 2),
    y: EDGE_GAP,
    width: WINDOW_WIDTH,
    height: 300,
  });
});

test('without a card, the window can be narrower and stays in its corner', () => {
  const small = { workArea, height: 76, width: 347 };
  assert.equal(cardBounds({ ...small, position: 'bottom-right' }).x, 1536 - 347 - EDGE_GAP);
  assert.equal(cardBounds({ ...small, position: 'top-center' }).x, Math.round((1536 - 347) / 2));
  assert.equal(cardBounds({ ...small, position: 'top-center' }).width, 347);
});

test('second monitors and offsets are respected, and tall cards are capped', () => {
  const second = { x: 1920, y: -200, width: 1280, height: 600 };
  const b = cardBounds({ position: 'top-right', workArea: second, height: 900 });
  assert.equal(b.x, 1920 + 1280 - WINDOW_WIDTH - EDGE_GAP);
  assert.equal(b.y, -200 + EDGE_GAP);
  assert.equal(b.height, 600 - EDGE_GAP * 2);
});

test('shortcuts must include Ctrl, Cmd, Alt or Super', () => {
  assert.equal(isValidAccelerator(DEFAULT_KEYS.allow), true);
  assert.equal(isValidAccelerator('Ctrl+Shift+F12'), true);
  assert.equal(isValidAccelerator('Shift+Y'), false, 'Shift alone would swallow typing');
  assert.equal(isValidAccelerator('Y'), false);
  assert.equal(isValidAccelerator('Ctrl+Alt+Shift+Super+Y'), false);
  assert.equal(isValidAccelerator('Ctrl+Alt+Yes'), false);
  assert.equal(isValidAccelerator(42), false);
});

test('shortcut labels follow each platform', () => {
  assert.equal(keyLabel('CommandOrControl+Alt+Y', 'darwin'), '⌥⌘Y');
  assert.equal(keyLabel('CommandOrControl+Alt+Y', 'win32'), 'Ctrl+Alt+Y');
  assert.equal(keyLabel('Super+Shift+Return', 'linux'), 'Super+Shift+Enter');
  assert.equal(keyLabel('Control+Option+Shift+N', 'darwin'), '⌃⌥⇧N');
  assert.equal(keyLabel('nope', 'win32'), '');
});

test('config keeps valid custom shortcuts and rejects clashes', () => {
  const custom = sanitize({ ui: { allowKey: 'Ctrl+Shift+F9', denyKey: 'Ctrl+Shift+F10' } }, 'win32');
  assert.equal(custom.ui.allowKey, 'Ctrl+Shift+F9');
  assert.equal(custom.ui.denyKey, 'Ctrl+Shift+F10');
  const clash = sanitize({ ui: { allowKey: 'Ctrl+Shift+F9', denyKey: 'ctrl+shift+f9' } }, 'win32');
  assert.equal(clash.ui.denyKey, DEFAULT_KEYS.deny);
  const junk = sanitize({ ui: { allowKey: 'Y', denyKey: null } }, 'win32');
  assert.equal(junk.ui.allowKey, DEFAULT_KEYS.allow);
  assert.equal(junk.ui.denyKey, DEFAULT_KEYS.deny);
});
