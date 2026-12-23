// Renderer entry: store, screen router, input routing, ambient background.
import { InputManager } from './input/gamepad.js';
import { glyphSet } from './input/brand.mjs';
import { setSfxEnabled } from './input/sfx.js';
import { dialogOpen, dialogHandle } from './components/dialog.js';
import { dropReason } from './input/gate.mjs';
import { LibraryScreen } from './screens/library.js';
import { OverlayScreen } from './screens/overlay.js';
import { DebugScreen } from './screens/debug.js';
import { SettingsScreen } from './screens/settings.js';
import { AllGamesScreen } from './screens/all-games.js';
import { GameScreen } from './screens/game.js';
import { oskOpen, oskHandle } from './components/osk.mjs';
import { fileUrl } from './catalog.mjs';

const store = {
  library: { games: [] },
  all: { games: [], status: null },   // every owned Steam game
  downloads: null,
  game: { games: {}, steam: {}, lastParked: null, currentGame: null },
  config: null,
  stats: null,
  glyphs: glyphSet('generic'),
  screen: 'library',
  prevScreen: 'library',
};

const input = new InputManager();

// The game page returns to whichever list opened it.
let gameFrom = 'library';
const openGame = (appid) => { gameFrom = store.screen; return switchScreen('game', appid); };

const screens = {
  library: new LibraryScreen({ el: document.getElementById('screen-library'), store, openGame, openAll: () => switchScreen('all') }),
  all: new AllGamesScreen({ el: document.getElementById('screen-all'), store, openGame, close: () => switchScreen('library') }),
  game: new GameScreen({ el: document.getElementById('screen-game'), store, close: () => switchScreen(gameFrom) }),
  overlay: new OverlayScreen({ el: document.getElementById('screen-overlay'), store }),
  debug: new DebugScreen({ el: document.getElementById('screen-debug'), store }),
  settings: new SettingsScreen({
    el: document.getElementById('screen-settings'), store,
    openDebug: () => switchScreen('debug'),          // Debug's B returns to Settings (prevScreen)
    close: () => switchScreen('library'),
  }),
};

// ---- ambient background (cross-fading pair of layers) ----
let ambientCurrent = 'a';
let ambientUrl = null;
function setAmbient(url) {
  if (url === ambientUrl) return;
  ambientUrl = url;
  const next = ambientCurrent === 'a' ? 'b' : 'a';
  const nextEl = document.getElementById(`ambient-${next}`);
  const curEl = document.getElementById(`ambient-${ambientCurrent}`);
  nextEl.style.backgroundImage = url ? `url("${fileUrl(url)}")` : 'none';
  nextEl.classList.add('visible');
  curEl.classList.remove('visible');
  ambientCurrent = next;
}

function refreshAmbient() {
  if (!store.config || store.config.animations.ambientBackground === false) return;
  let g = null;
  if (store.screen === 'overlay') g = store.library.games.find((x) => x.appid === screens.overlay.appid);
  else g = store.library.games[screens.library.focused];
  if (store.screen === 'game') return setAmbient(screens.game.cover());
  if (store.screen === 'all') g = screens.all.current();
  setAmbient(g && g.cover ? g.cover : null);
}

// ---- screen routing ----
async function switchScreen(name, arg) {
  if (store.screen === name) return;
  if (store.screen === 'debug') await screens.debug.exit();
  store.prevScreen = store.screen;
  store.screen = name;
  for (const [n, s] of Object.entries(screens)) {
    s.el.classList.toggle('active', n === name);
  }
  if (name === 'overlay') screens.overlay.enter(arg);
  if (name === 'debug') await screens.debug.enter();
  if (name === 'settings') await screens.settings.enter();
  if (name === 'library') screens.library.update();
  if (name === 'all') { if (store.prevScreen === 'game') screens.all.rebuild(); else screens.all.enter(); }
  if (name === 'game' && arg) screens.game.enter(arg);
  else if (name === 'game') screens.game.render();
  refreshAmbient();
}

// ---- input routing ----
// 'menu' (Start) is deferred 250 ms: the Debug chord is View+Start, and pressing Start
// first would otherwise open the audio picker mid-chord. A 'debug' within the window cancels it.
let pendingMenu = null;
input.onAction(async (action) => {
  if (action === 'menu' && !dialogOpen()) {
    clearTimeout(pendingMenu);
    pendingMenu = setTimeout(() => { pendingMenu = null; routeAction('menu'); }, 250);
    return;
  }
  if (action === 'debug' && pendingMenu) { clearTimeout(pendingMenu); pendingMenu = null; }
  await routeAction(action);
});

async function routeAction(action) {
  const why = dropReason({ paused: document.body.classList.contains('paused') });
  if (why) { console.warn(`action '${action}' dropped: ${why}`); return; }
  if (dialogOpen()) { dialogHandle(action); return; }
  if (oskOpen()) { oskHandle(action); return; }
  if (action === 'debug') {
    if (store.screen === 'debug') await switchScreen(store.prevScreen === 'debug' ? 'library' : store.prevScreen);
    else await switchScreen('debug');
    return;
  }
  if (action === 'menu' && store.screen === 'library') { await switchScreen('settings'); return; }
  if (store.screen === 'debug' && action === 'cancel') {
    await switchScreen(store.prevScreen === 'debug' ? 'library' : store.prevScreen);
    return;
  }
  await screens[store.screen].handleAction(action);
  if (store.screen === 'library') refreshAmbient();
}

input.onBrand((brand) => {
  store.glyphs = glyphSet(brand);
  screens.library.renderHints();
  if (store.screen === 'all') screens.all.renderHints();
  if (store.screen === 'game') screens.game.renderHints();
  if (store.screen === 'overlay') screens.overlay.renderHints();
});

// Controller events arrive from the main process's evdev reader — the web
// Gamepad API is unreliable here once Steam Input attaches to the pad.
window.launcher.input.onAction((action) => input.feedAction(action));
window.launcher.input.onDirs((dirs) => input.feedDirs(dirs));
window.launcher.input.onBrand((brand) => input.setDetectedBrand(brand));
window.launcher.input.onResync(() => { input.stop(); input.start(); });

// ---- main-process events ----
window.launcher.nav.onVisibility(async ({ visible, mode, appid }) => {
  document.body.classList.toggle('paused', !visible);
  if (!visible) { input.stop(); return; }
  input.start();
  if (mode === 'overlay') await switchScreen('overlay', appid);
  else if (store.screen === 'game') screens.game.render();   // came back from the game: stay on its page
  else if (store.screen !== 'all') await switchScreen('library');
  refreshAmbient();
});

window.launcher.library.onUpdated((snap) => {
  store.library = snap;
  screens.library.rebuild();
  if (store.screen === 'overlay') screens.overlay.render();
  if (store.screen === 'all') screens.all.update();
  if (store.screen === 'game') screens.game.render();
  refreshAmbient();
});

window.launcher.state.onUpdated((snap) => {
  store.game = snap;
  screens.library.update();
  if (store.screen === 'overlay') screens.overlay.render();
  if (store.screen === 'all') screens.all.update();
  if (store.screen === 'game') screens.game.render();
});

window.launcher.steam.onLibrary((snap) => {
  store.all = snap;
  if (store.screen === 'all') screens.all.rebuild();
  if (store.screen === 'game') screens.game.render();
});
window.launcher.steam.onDetails((d) => { if (store.screen === 'game') screens.game.onDetails(d); });
window.launcher.steam.onDownloads((d) => {
  store.downloads = d;
  if (store.screen === 'game') screens.game.renderActions();
});

window.launcher.config.onUpdated((cfg) => applyConfig(cfg));

window.launcher.sys.onStats((stats) => {
  store.stats = stats;
  if (store.screen === 'library') screens.library.renderStats();
  else if (store.screen === 'overlay') screens.overlay.renderStats();
});

function applyConfig(cfg) {
  store.config = cfg;
  document.body.classList.toggle('no-ambient', cfg.animations.ambientBackground === false);
  document.body.classList.toggle('reduced-motion', cfg.animations.enabled === false);
  setSfxEnabled(cfg.animations.enabled !== false);
  input.setBrandOverride(cfg.glyphs);
}

// ---- boot ----
(async function boot() {
  applyConfig(await window.launcher.config.get());
  store.library = await window.launcher.library.get();
  store.game = await window.launcher.state.get();
  store.all = await window.launcher.steam.library();
  store.stats = await window.launcher.sys.stats();
  screens.library.rebuild();
  document.getElementById('screen-library').classList.add('active');
  input.start();
  refreshAmbient();
})();
