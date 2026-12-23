'use strict';
// Pure focus/visibility policy helpers — no Electron, no I/O, unit-tested.
//
// Background (2026-12-06): the launcher could be left hidden or behind another
// window with the controller "dead". Root causes this module covers:
//   1. A game that exits on its own never re-showed the launcher.
//   2. Input was dropped silently at three layers (hidden window, hidden
//      document, paused renderer) with nothing in the log.
//   3. The display refit after every client connect re-sized the window but
//      never re-activated it.

const MISSES_BEFORE_EXIT = 2; // a one-tick pgrep/ps hiccup must not look like an exit

// Detects "a RUNNING game disappeared on its own".
// update(derived, leases) is called once per reconcile; derived is
// Map<appid, {state}>, leases is Map<appid, state> (ops in flight own their
// own show/hide handling, so they are never reported).
class ExitTracker {
  constructor({ misses = MISSES_BEFORE_EXIT } = {}) {
    this.misses = misses;
    this.running = new Set();   // appids last seen RUNNING (with no lease)
    this.missing = new Map();   // appid -> consecutive ticks not RUNNING
  }

  update(derived, leases = new Map()) {
    const exited = [];
    const nowRunning = new Set();
    for (const [appid, info] of derived) {
      if (info.state === 'RUNNING' && !leases.has(appid)) nowRunning.add(appid);
    }
    for (const appid of nowRunning) {
      this.running.add(appid);
      this.missing.delete(appid);
    }
    for (const appid of [...this.running]) {
      if (nowRunning.has(appid)) continue;
      const info = derived.get(appid);
      // Parked / mid-op / frozen games are not "exited" — the launcher drives those.
      if (leases.has(appid) || (info && info.state !== 'NOT_RUNNING')) {
        this.running.delete(appid);
        this.missing.delete(appid);
        continue;
      }
      const n = (this.missing.get(appid) || 0) + 1;
      if (n >= this.misses) {
        this.running.delete(appid);
        this.missing.delete(appid);
        exited.push(appid);
      } else {
        this.missing.set(appid, n);
      }
    }
    return { exited, anyRunning: nowRunning.size > 0 };
  }
}

// Should the launcher come forward because a game exited?
function shouldShowAfterExit({ exited, anyRunning, mode }) {
  if (!exited || exited.length === 0) return false;
  if (anyRunning) return false;          // another game is still up: stay out of its way
  return true;                            // mode decides HOW (show vs re-activate), not WHETHER
}

// Display refit: only re-activate when the launcher is the thing on screen.
function shouldReactivateOnRefit({ mode, visible }) {
  return mode === 'library' && !!visible;
}

// Rate-limited "why was input dropped" logger: one line per reason per window.
class DropLog {
  constructor({ windowMs = 5000, now = Date.now, log }) {
    this.windowMs = windowMs; this.now = now; this.logFn = log;
    this.state = new Map(); // reason -> { t, suppressed }
  }
  drop(reason, detail = '') {
    const t = this.now();
    const s = this.state.get(reason);
    if (!s || t - s.t >= this.windowMs) {
      const extra = s && s.suppressed ? ` (+${s.suppressed} more)` : '';
      this.state.set(reason, { t, suppressed: 0 });
      this.logFn(`input dropped: ${reason}${detail ? ' — ' + detail : ''}${extra}`);
      return true;
    }
    s.suppressed++;
    return false;
  }
}

module.exports = { ExitTracker, shouldShowAfterExit, shouldReactivateOnRefit, DropLog, MISSES_BEFORE_EXIT };
