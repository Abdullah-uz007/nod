'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { islandAnchor, cardBounds } = require('../src/core/layout');
const { sanitize } = require('../src/core/config');

test('dragging Island clamps to the work area and scales across displays', () => {
  const workArea = { x: -1920, y: 30, width: 1920, height: 1080 };
  const bounds = cardBounds({ position: 'top-center', workArea, width: 218, height: 76 });
  assert.deepEqual(islandAnchor(workArea, bounds, 0, 0), [0.5, 0]);
  assert.deepEqual(islandAnchor(workArea, bounds, -9000, 9000), [0, 1]);
  const anchor = islandAnchor(workArea, bounds, 9000, 9000);
  const small = { x: 0, y: 0, width: 800, height: 600 };
  assert.deepEqual(cardBounds({ workArea: small, height: 900, anchor }), { x: 382, y: 6, width: 412, height: 588 });
});

test('Island accepts only bounded anchors and explicit auto-hide', () => {
  for (const islandAnchor of [null, [], [1], [0, 2], ['1', 0], [0, NaN], [1, 0, 0]]) {
    const ui = sanitize({ ui: { islandAnchor, islandAutoHide: 1 } }).ui;
    assert.equal(ui.islandAnchor, null);
    assert.equal(ui.islandAutoHide, false);
  }
  const ui = sanitize({ ui: { islandAnchor: [0.25, 1], islandAutoHide: true } }).ui;
  assert.deepEqual(ui.islandAnchor, [0.25, 1]);
  assert.equal(ui.islandAutoHide, true);
});
