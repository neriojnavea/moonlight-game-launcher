'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { decide } = require('../../main/download-policy');
const { parseStore, decodeEntities } = require('../../main/catalog');
const { toHours } = require('../../main/timetobeat');

const G = (name, o = {}) => ({ appid: name, name, sortAs: name.toLowerCase(), installed: false, minutes: 0, lastPlayed: 0, size: 0, ...o });

test('filter, sort and search', async () => {
  const { selectGames } = await import('../../renderer/catalog.mjs');
  const games = [G('Zelda', { minutes: 5, lastPlayed: 9 }), G('Pokémon™ Red', { installed: true, size: 3 }), G('Doom', { minutes: 50, installed: true, size: 9 })];
  const names = (o) => selectGames(games, o).map((g) => g.name);
  assert.deepEqual(names({}), ['Doom', 'Pokémon™ Red', 'Zelda']);
  assert.deepEqual(names({ filter: 'missing' }), ['Zelda']);
  assert.deepEqual(names({ filter: 'unplayed' }), ['Pokémon™ Red']);
  assert.deepEqual(names({ sort: 'hours' }), ['Doom', 'Zelda', 'Pokémon™ Red']);
  assert.deepEqual(names({ query: 'red poke' }), ['Pokémon™ Red']);
});

test('grid movement stays inside, and up leaves from the first row', async () => {
  const { moveGrid } = await import('../../renderer/catalog.mjs');
  assert.equal(moveGrid(0, 'up', 4, 10), 'top');
  assert.equal(moveGrid(3, 'right', 4, 10), 3);
  assert.equal(moveGrid(7, 'down', 4, 10), 9);   // short last row
  assert.equal(moveGrid(9, 'down', 4, 10), 9);
  assert.equal(moveGrid(9, 'right', 4, 10), 9);
});

test('page actions: never uninstall an open game, never play a partial one', async () => {
  const { actionsFor } = await import('../../renderer/catalog.mjs');
  assert.deepEqual(actionsFor({ state: 'NOT_RUNNING' }), ['install']);
  assert.deepEqual(actionsFor({ state: 'NOT_RUNNING', playable: true, onDisk: true }), ['play', 'uninstall']);
  assert.deepEqual(actionsFor({ state: 'NOT_RUNNING', onDisk: true, downloading: true }), ['dlpause', 'cancel']);
  for (const state of ['RUNNING', 'SUSPENDED', 'LAUNCHING']) {
    assert.ok(!actionsFor({ state, playable: true, onDisk: true }).includes('uninstall'));
  }
});

test('on-screen keyboard: movement wraps and keeps the column; editing', async () => {
  const { moveKey, applyKey, ROWS } = await import('../../renderer/components/osk.mjs');
  assert.deepEqual(moveKey({ r: 1, c: 0 }, 'left'), { r: 1, c: 9 });
  assert.deepEqual(moveKey({ r: 3, c: 9 }, 'down'), { r: 4, c: 3 });   // '.' → Done
  assert.deepEqual(moveKey({ r: 0, c: 0 }, 'up'), { r: 4, c: 0 });
  for (const row of ROWS) assert.equal(row.reduce((n, k) => n + (k.span || 1), 0), 10);
  assert.equal(applyKey('ab', 'back'), 'a');
  assert.equal(applyKey('ab ', 'space'), 'ab ');
});

test('downloads: pause for a stream, resume after, respect a manual resume', () => {
  const b = { policy: 'playingOrStreaming', playing: false, streaming: false, queued: true, paused: false, owned: false, override: false, settled: true };
  assert.equal(decide(b).action, null);
  assert.deepEqual(decide({ ...b, streaming: true }), { action: 'pause', owned: true, override: false });
  assert.equal(decide({ ...b, streaming: true, policy: 'playing' }).action, null);
  assert.equal(decide({ ...b, paused: true, owned: true }).action, 'resume');
  assert.equal(decide({ ...b, paused: true }).action, null);                    // the user paused it: not ours
  assert.equal(decide({ ...b, streaming: true, owned: true }).override, true);  // the user resumed it by hand
  assert.equal(decide({ ...b, streaming: true, override: true }).action, null);
  assert.equal(decide({ ...b, playing: true, policy: 'never' }).action, null);
});

test('store text is decoded to plain text; IGDB seconds become hours', () => {
  assert.equal(decodeEntities('A &quot;big&quot; <b>game</b> &amp;lt;'), 'A "big" game &lt;');
  assert.deepEqual(parseStore({}).shots, []);
  assert.deepEqual(toHours({ hastily: 36000, normally: 90000 }), { main: 10, extra: 25, complete: null });
  assert.equal(toHours({}), null);
});
