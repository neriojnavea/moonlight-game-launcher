'use strict';
const { test } = require('node:test');
const assert = require('node:assert');

test('renderer gate: only main-process pause drops input, never document.hidden', async () => {
  const { dropReason } = await import('../../renderer/input/gate.mjs');
  assert.equal(dropReason({ paused: false }), null);
  assert.match(dropReason({ paused: true }), /paused/);
  // Regression guard: routeAction must not consult document.hidden again.
  const src = require('fs').readFileSync(require('path').join(__dirname, '../../renderer/app.js'), 'utf8');
  assert.ok(!/document\.hidden/.test(src), 'document.hidden gate must stay removed (X11 occlusion killed input)');
});

test('wiring guards: policy is actually hooked up', () => {
  const fs = require('fs'), path = require('path');
  const rd = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
  assert.match(rd('main/lifecycle.js'), /exitTracker\.update\(derived, this\.leases\)/);
  assert.match(rd('main/lifecycle.js'), /emit\('game-exited'/);
  assert.match(rd('main/index.js'), /lifecycle\.on\('game-exited'/);
  assert.match(rd('main/window.js'), /reassertFocus\('display change'\)/);
  assert.match(rd('main/window.js'), /backgroundThrottling: false/);
  assert.match(rd('main/evdev.js'), /emit\('pad-open'/);
  assert.match(rd('preload/preload.js'), /onResync: on\('pad:resync'\)/);
});
