'use strict';
// Local audio output picker — a thin client of the host's
// ~/moonlight/audio/audio-output.sh, which owns ALL the rules (never touch the default
// sink while a stream is live, never offer VirtualSurround71 / sink-sunshine-*, fall back
// when a chosen device is missing). Do not re-implement any of that here: one source of
// truth, same as suspend/resume going through the host scripts.
const { run, MOON } = require('./util');
const { log } = require('./logger');

const SCRIPT = `${MOON}/audio/audio-output.sh`;
// Force the LOCAL PipeWire socket, never the ~/.zshrc Mac tunnel (host CLAUDE.md §2.3).
const opts = { env: { ...process.env, PULSE_SERVER: 'unix:/run/user/1000/pulse/native' }, timeout: 15000 };

async function list() {
  const r = await run(SCRIPT, ['list', '--json'], opts);
  if (r.code !== 0) return { ok: false, error: (r.stderr || 'audio-output.sh failed').trim() };
  try { return { ok: true, ...JSON.parse(r.stdout) }; }
  catch (e) { return { ok: false, error: `bad JSON from audio-output.sh: ${e.message}` }; }
}

async function set(id) {
  if (typeof id !== 'string' || !id || /[\s'"`$\\]/.test(id)) return { ok: false, error: 'bad output id' };
  const r = await run(SCRIPT, ['set', id], opts);
  log('audio', `set ${id} -> code ${r.code}: ${(r.stdout || r.stderr).trim()}`);
  if (r.code !== 0) return { ok: false, error: (r.stderr || r.stdout).trim() };
  const deferred = /applies when the stream ends/.test(r.stdout);
  return { ok: true, deferred, message: r.stdout.trim(), ...(await list()) };
}

// Volume of the current local output device. cmd: get | up | down | mute | set (with level).
// The host script refuses while streaming / when the output is "Stream only" and returns the
// state as JSON either way, so the UI can always render it.
async function volume(cmd = 'get', level) {
  if (!['get', 'up', 'down', 'mute', 'set'].includes(cmd)) return { ok: false, error: 'bad volume cmd' };
  const args = ['volume', cmd];
  if (cmd === 'set') {
    const n = Number(level);
    if (!Number.isInteger(n) || n < 0 || n > 100) return { ok: false, error: 'bad level' };
    args.push(String(n));
  }
  const r = await run(SCRIPT, args, opts);
  try { return JSON.parse(r.stdout); }
  catch { return { ok: false, error: (r.stderr || 'audio-output.sh volume failed').trim() }; }
}

module.exports = { list, set, volume };
