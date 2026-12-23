// Shared volume row (Settings → Audio and the Guide overlay). Spec (approved 2026-11-08):
// controls the CURRENT LOCAL OUTPUT DEVICE only; ◀ ▶ = 5% steps 0–100, A = mute toggle, soft
// tick at the new level; disabled while a stream is live ("adjust on your device") or when the
// output is "Stream only". All rules live in the host's audio-output.sh `volume`; this is a view.
import { toast } from './toast.js';
import { sfx } from '../input/sfx.js';

let inFlight = false;

export async function getVolume() {
  try { return await window.launcher.audio.volume({ cmd: 'get' }); }
  catch (e) { return { ok: false, error: e.message }; }
}

export function volumeUsable(v) { return !!(v && v.local && !v.streaming); }

function volIcon(v) {
  if (!v || v.muted || v.volume === 0) return '🔇';
  if (v.volume < 34) return '🔈';
  if (v.volume < 67) return '🔉';
  return '🔊';
}

export function volumeNote(v) {
  if (!v) return 'loading…';
  if (v.streaming) return 'stream live: adjust on your device';
  if (!v.local) return 'no local output (Stream only)';
  return v.label || '';
}

// Inner HTML for a volume row. Caller provides the container + focus class.
export function volumeHtml(v) {
  const usable = volumeUsable(v);
  const pct = v && typeof v.volume === 'number' ? v.volume : 0;
  const pctTxt = !usable ? '' : v.muted ? 'Muted' : `${pct}%`;
  return `<span class="vol-icon">${volIcon(v)}</span>` +
    `<span class="vol-main"><span class="vol-label">Volume</span><span class="vol-note">${esc(volumeNote(v))}</span></span>` +
    `<span class="vol-ctl${usable ? '' : ' off'}${v && v.muted ? ' muted' : ''}">` +
      `<span class="vol-arrow">◀</span>` +
      `<span class="vol-bar"><i style="width:${usable ? pct : 0}%"></i></span>` +
      `<span class="vol-arrow">▶</span>` +
      `<span class="vol-pct">${pctTxt}</span>` +
    `</span>`;
}

// Map a controller action on a focused volume row to a host command (null = not a volume action).
export function volumeCmdFor(action) {
  return { left: 'down', right: 'up', confirm: 'mute' }[action] || null;
}

// Run a volume command; returns the new state (or the old one on refusal / busy).
export async function changeVolume(cmd, current) {
  if (!volumeUsable(current)) {
    sfx.error();
    toast(current && current.streaming ? 'Stream live: adjust the volume on your device' : 'No local output: pick one in Settings → Audio', 'error');
    return current;
  }
  if (inFlight) return current;          // holding the D-pad: drop repeats while one is applying
  inFlight = true;
  try {
    const v = await window.launcher.audio.volume({ cmd });
    if (!v || !v.ok) { sfx.error(); toast(v && v.error ? v.error : 'volume change failed', 'error'); return v && 'volume' in v ? v : current; }
    if (cmd !== 'mute' || !v.muted) sfx.tick();   // tick at the new level (not when muting)
    return v;
  } finally { inFlight = false; }
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
