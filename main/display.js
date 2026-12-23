'use strict';
// Display info for Settings — thin client of the host's ~/moonlight/display-mode.sh
// (which owns all switching rules: exact-rate modes, VRAM-safe xr_switch, EDID check).
const { run, MOON, RUN } = require('./util');
const { log } = require('./logger');

const DM = `${MOON}/display-mode.sh`;
const AUDIO = `${MOON}/audio/audio-output.sh`;
const PULSE = { env: { ...process.env, PULSE_SERVER: `unix:${RUN}/pulse/native` }, timeout: 15000 };

// "local   HDMI-0 3840x2160 60.00Hz" | "stream  DP-0 2868x1320 120.00Hz" | "NONE ..."
function parseStatus(line) {
  const m = /^(\w+)\s+(\S+)\s+(\d+x\d+)\s+([\d.]+)Hz/.exec(line || '');
  if (!m) return { mode: (line || '').split(/\s+/)[0]?.toLowerCase() || 'unknown', raw: line };
  return { mode: m[1], output: m[2], resolution: m[3], rate: m[4], raw: line };
}

// A stream is live iff Sunshine owns the default sink (sink-sunshine-*): same signal
// audio-output.sh uses. Never switch displays under a live stream.
async function streaming() {
  const r = await run('pactl', ['get-default-sink'], PULSE);
  return /^sink-sunshine-/.test(r.stdout.trim());
}

async function status() {
  const r = await run(DM, ['status']);
  return { ok: r.code === 0, ...parseStatus(r.stdout.trim()), streaming: await streaming() };
}

// Bring off-screen windows back inside the screen. Shares display-mode.sh's lock so it
// never runs in the middle of a resolution switch.
async function arrangeWindows() {
  const r = await run('flock', ['-w', '10', `${RUN}/display-mode.lock`, `${MOON}/window-layout.py`, 'arrange']);
  const moved = Number.parseInt(r.stdout, 10);
  if (r.code !== 0 || Number.isNaN(moved)) return { ok: false, error: r.stderr?.trim() || 'window-layout.py failed' };
  log('display', `arrange windows: moved ${moved}`);
  const message = moved ? `Moved ${moved} window${moved === 1 ? '' : 's'} back on screen` : 'All windows are already on screen';
  return { ok: true, moved, message };
}

async function switchLocal() {
  if (await streaming()) return { ok: false, error: 'a stream is live — the display switches back to the LG when it ends' };
  log('display', 'manual switch to LG requested');
  await run(DM, ['local'], { timeout: 30000 });
  const s = await status();
  if (s.mode !== 'local') {
    return { ok: false, ...s, error: 'LG could not be enabled (not attached, or a game is using too much VRAM — it retries automatically)' };
  }
  return { ok: true, ...s };
}

module.exports = { streaming, status, switchLocal, arrangeWindows, parseStatus, AUDIO };
