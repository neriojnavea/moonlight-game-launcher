'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { ExitTracker, shouldShowAfterExit, shouldReactivateOnRefit, DropLog } = require('../../main/focus-policy');

const D = (obj) => new Map(Object.entries(obj).map(([k, v]) => [k, { state: v }]));
const L = (obj = {}) => new Map(Object.entries(obj));

test('exit: needs 2 consecutive misses (single tick hiccup is ignored)', () => {
  const t = new ExitTracker();
  assert.deepEqual(t.update(D({ 1: 'RUNNING' }), L()).exited, []);
  assert.deepEqual(t.update(D({ 1: 'NOT_RUNNING' }), L()).exited, []);   // miss 1
  assert.deepEqual(t.update(D({ 1: 'NOT_RUNNING' }), L()).exited, ['1']); // miss 2 → exit
  assert.deepEqual(t.update(D({ 1: 'NOT_RUNNING' }), L()).exited, []);   // reported once
});

test('exit: hiccup then recovery is not an exit', () => {
  const t = new ExitTracker();
  t.update(D({ 1: 'RUNNING' }), L());
  t.update(new Map(), L());                                  // pgrep blip: game absent
  assert.deepEqual(t.update(D({ 1: 'RUNNING' }), L()).exited, []);
  assert.deepEqual(t.update(new Map(), L()).exited, []);     // counter was reset
});

test('exit: absent from derived counts as gone', () => {
  const t = new ExitTracker();
  t.update(D({ 1: 'RUNNING' }), L());
  t.update(new Map(), L());
  assert.deepEqual(t.update(new Map(), L()).exited, ['1']);
});

test('exit: launcher-driven suspend is NOT an exit', () => {
  const t = new ExitTracker();
  t.update(D({ 1: 'RUNNING' }), L());
  t.update(D({ 1: 'SUSPENDING' }), L({ 1: 'SUSPENDING' }));
  t.update(D({ 1: 'SUSPENDED' }), L());
  assert.deepEqual(t.update(D({ 1: 'SUSPENDED' }), L()).exited, []);
});

test('exit: launcher-driven close (lease held) is NOT an exit', () => {
  const t = new ExitTracker();
  t.update(D({ 1: 'RUNNING' }), L());
  assert.deepEqual(t.update(D({ 1: 'CLOSING' }), L({ 1: 'CLOSING' })).exited, []);
  assert.deepEqual(t.update(new Map(), L()).exited, []);
  assert.deepEqual(t.update(new Map(), L()).exited, []);
});

test('exit: a game that never reached RUNNING (launch failed) is not an exit', () => {
  const t = new ExitTracker();
  t.update(D({ 1: 'LAUNCHING' }), L({ 1: 'LAUNCHING' }));
  t.update(D({ 1: 'NOT_RUNNING' }), L());
  assert.deepEqual(t.update(D({ 1: 'NOT_RUNNING' }), L()).exited, []);
});

test('exit: two games, one exits, anyRunning reflects the other', () => {
  const t = new ExitTracker();
  t.update(D({ 1: 'RUNNING', 2: 'RUNNING' }), L());
  t.update(D({ 1: 'NOT_RUNNING', 2: 'RUNNING' }), L());
  const r = t.update(D({ 1: 'NOT_RUNNING', 2: 'RUNNING' }), L());
  assert.deepEqual(r.exited, ['1']);
  assert.equal(r.anyRunning, true);
  assert.equal(shouldShowAfterExit({ ...r, mode: 'hidden' }), false);
});

test('shouldShowAfterExit: shows when nothing else runs, regardless of mode', () => {
  for (const mode of ['hidden', 'overlay', 'library']) {
    assert.equal(shouldShowAfterExit({ exited: ['1'], anyRunning: false, mode }), true);
  }
  assert.equal(shouldShowAfterExit({ exited: [], anyRunning: false, mode: 'hidden' }), false);
});

test('refit reactivation only when launcher is the visible library', () => {
  assert.equal(shouldReactivateOnRefit({ mode: 'library', visible: true }), true);
  assert.equal(shouldReactivateOnRefit({ mode: 'hidden', visible: false }), false);   // game in front: don't steal
  assert.equal(shouldReactivateOnRefit({ mode: 'overlay', visible: true }), false);
  assert.equal(shouldReactivateOnRefit({ mode: 'library', visible: false }), false);
});

test('DropLog: rate-limits per reason and reports suppressed count', () => {
  let t = 0; const lines = [];
  const d = new DropLog({ windowMs: 5000, now: () => t, log: (m) => lines.push(m) });
  assert.equal(d.drop('a', 'x'), true);
  t = 1000; assert.equal(d.drop('a'), false);
  t = 2000; assert.equal(d.drop('a'), false);
  t = 2500; assert.equal(d.drop('b'), true);        // different reason logs immediately
  t = 6000; assert.equal(d.drop('a'), true);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /input dropped: a — x/);
  assert.match(lines[2], /\(\+2 more\)/);
});
