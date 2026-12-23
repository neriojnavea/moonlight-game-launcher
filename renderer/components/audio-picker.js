// Local audio output picker (Library: Start/Menu button, Overlay: "Audio output").
// Dumb view: the host's ~/moonlight/audio/audio-output.sh decides what is selectable
// and when a change may be applied (never mid-stream — it is saved and applied on
// disconnect). This only lists, shows the current choice, and sends the pick.
import { confirmDialog } from './dialog.js';
import { toast } from './toast.js';
import { sfx } from '../input/sfx.js';

export async function openAudioPicker() {
  const info = await window.launcher.audio.list();
  if (!info || !info.ok) {
    sfx.error();
    toast(`Audio outputs unavailable: ${info ? info.error : 'no response'}`, 'error');
    return;
  }
  const outputs = info.outputs || [];
  const buttons = outputs.map((o) => ({
    label: o.label,
    detail: o.id === 'auto' ? o.detail : (o.id === info.current ? 'playing now' : ''),
    value: o.id,
    selected: o.id === info.choice,
  }));
  const focused = Math.max(0, outputs.findIndex((o) => o.id === info.choice));
  const body = info.streaming
    ? 'A stream is live — Sunshine owns the audio right now. Your choice is saved and takes effect when the stream ends.'
    : 'Where this PC plays sound when nobody is streaming. Streams always get the audio regardless.';

  const pick = await confirmDialog({ title: 'Audio output', body, buttons, vertical: true, focused });
  if (pick === null || pick === undefined || pick === info.choice) return;

  const r = await window.launcher.audio.set({ id: pick });
  const label = (outputs.find((o) => o.id === pick) || {}).label || pick;
  if (!r || !r.ok) { sfx.error(); toast(`Audio switch failed: ${r ? r.error : 'no response'}`, 'error'); return; }
  toast(r.deferred ? `${label} — applies when the stream ends` : `Audio → ${label}`, 'ok');
}
