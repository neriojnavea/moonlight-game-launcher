// Settings: full-screen, two panes (categories left, options right). Opened with Start
// from the Library. Controller: up/down move, right/A enter a category, B/left go back,
// left/right cycle a multi-choice row. Dumb view: host rules live in the host scripts
// (audio-output.sh, display-mode.sh) and config persistence in main/config.js.
import { toast } from '../components/toast.js';
import { sfx } from '../input/sfx.js';
import { getVolume, volumeHtml, volumeCmdFor, changeVolume } from '../components/volume.js';

const CATEGORIES = [
  { id: 'audio', icon: '🔊', label: 'Audio' },
  { id: 'display', icon: '🖥\uFE0F', label: 'Display' },
  { id: 'downloads', icon: '⤓', label: 'Downloads' },
  { id: 'interface', icon: '✨', label: 'Interface' },
  { id: 'debug', icon: '🐞', label: 'Debug' },
];

const GLYPHS = [
  { value: 'auto', label: 'Automatic' },
  { value: 'xbox', label: 'Xbox' },
  { value: 'ps', label: 'PlayStation' },
  { value: 'nintendo', label: 'Nintendo' },
  { value: 'generic', label: 'Generic' },
];

const POLICIES = [
  { value: 'playingOrStreaming', label: 'While playing or streaming' },
  { value: 'playing', label: 'While playing' },
  { value: 'never', label: 'Never' },
];

export class SettingsScreen {
  constructor({ el, store, openDebug, close }) {
    this.el = el;
    this.store = store;
    this.openDebug = openDebug;
    this.close = close;
    this.cat = 0;
    this.focus = 'nav';      // 'nav' | 'panel'
    this.row = 0;            // index into focusable rows of the panel
    this.audio = null;       // last audio-output.sh list
    this.display = null;     // last display-mode status
    this.volume = null;      // last audio-output.sh volume get
    this.steam = null;       // {status, folders}
    this.busy = false;
    this.el.innerHTML = `
      <div class="set-header"><div class="set-title">Settings</div></div>
      <div class="set-body">
        <nav class="set-nav"></nav>
        <div class="set-panel"></div>
      </div>
      <div class="hints"></div>`;
  }

  async enter() {
    this.focus = 'nav';
    this.row = 0;
    sfx.open();
    this.render();
    await this.refresh();
  }

  async refresh() {
    this.refreshSteam();
    const [audio, display, volume] = await Promise.all([
      window.launcher.audio.list().catch((e) => ({ ok: false, error: e.message })),
      window.launcher.display.status().catch((e) => ({ ok: false, error: e.message })),
      getVolume(),
    ]);
    this.audio = audio;
    this.display = display;
    this.volume = volume;
    this.render();
  }

  async refreshSteam() {
    const status = await window.launcher.steam.status().catch(() => 'off');
    const f = status === 'ready' ? await window.launcher.steam.folders() : null;
    this.steam = { status, folders: f?.ok ? f.folders : [] };
    if (this.store.screen === 'settings') this.render();
  }

  // ---- panel model: rows; focusable rows have an `act` ----
  rows() {
    const cfg = this.store.config || {};
    switch (CATEGORIES[this.cat].id) {
      case 'audio': {
        const a = this.audio;
        if (!a) return [{ kind: 'note', text: 'Loading…' }];
        if (!a.ok) return [{ kind: 'note', text: `Audio unavailable: ${a.error}`, warn: true }];
        const rows = [
          { kind: 'heading', text: 'Volume' },
          { kind: 'volume', act: (action) => this.adjustVolume(action) },
          { kind: 'heading', text: 'Output' },
        ];
        for (const o of a.outputs) {
          rows.push({
            kind: 'option', label: o.label, selected: o.id === a.choice,
            detail: o.id === 'auto' ? o.detail : (o.id === a.current ? 'playing now' : ''),
            act: () => this.setAudio(o.id, o.label),
          });
        }
        rows.push({
          kind: 'note',
          text: a.streaming
            ? 'A stream is live: Sunshine owns the audio right now. A change is saved and applies when the stream ends.'
            : 'Where this PC plays sound when nobody is streaming. Streams always receive the audio.',
        });
        return rows;
      }
      case 'display': {
        const d = this.display;
        if (!d) return [{ kind: 'note', text: 'Loading…' }];
        const modeLabel = { local: 'LG monitor (local)', stream: 'Streaming display', both: 'Both (unexpected)', none: 'No output (!)' }[d.mode] || d.mode;
        const rows = [
          { kind: 'heading', text: 'Current' },
          { kind: 'info', label: 'Mode', value: modeLabel },
          { kind: 'info', label: 'Output', value: d.output || '—' },
          { kind: 'info', label: 'Resolution', value: d.resolution || '—' },
          { kind: 'info', label: 'Refresh rate', value: d.rate ? `${d.rate} Hz` : '—' },
          { kind: 'info', label: 'Stream', value: d.streaming ? 'live' : 'none' },
          { kind: 'heading', text: 'Actions' },
        ];
        const can = d.mode !== 'local' && !d.streaming;
        rows.push({
          kind: 'action', label: 'Switch to LG now',
          detail: d.streaming ? 'not while streaming' : d.mode === 'local' ? 'already on the LG' : 'turn the LG on and the streaming display off',
          disabled: !can, act: can ? () => this.switchLocal() : null,
        });
        rows.push({ kind: 'action', label: 'Refresh', detail: 're-read the display state', act: () => this.refresh() });
        rows.push({ kind: 'note', text: 'The display switches automatically: streaming display while a client is connected, LG when it disconnects.' });
        return rows;
      }
      case 'downloads': {
        const s = this.steam, sc = cfg.steam || {};
        if (!s) return [{ kind: 'note', text: 'Loading…' }];
        const p = POLICIES.find((x) => x.value === sc.downloadPolicy) || POLICIES[0];
        const rows = [
          { kind: 'heading', text: 'Downloads' },
          { kind: 'choice', label: 'Pause downloads', value: p.label, act: (dir = 1) => {
            const i = (POLICIES.indexOf(p) + dir + POLICIES.length) % POLICIES.length;
            return this.setConfig({ steam: { downloadPolicy: POLICIES[i].value } });
          } },
          { kind: 'heading', text: 'Default install drive' },
          ...s.folders.map((f) => ({ kind: 'option', label: f.label, detail: `${(f.free / 1e9).toFixed(0)} GB free`, selected: f.isDefault,
            act: async () => { await this.setConfig({ steam: { installFolder: f.path } }); await this.refreshSteam(); } })),
        ];
        if (!s.folders.length) rows.push({ kind: 'note', text: 'Drives are listed while Steam is running and not frozen.' });
        rows.push({ kind: 'heading', text: 'Steam' }, { kind: 'info', label: 'Status', value: { ready: 'Connected', 'no-port': 'Running without library access', off: 'Off', frozen: 'Frozen with a suspended game', starting: 'Starting', 'signed-out': 'Not signed in' }[s.status] || s.status });
        if (s.status === 'no-port') rows.push({ kind: 'action', label: 'Restart Steam', detail: 'needed once when Steam was not started by the launcher', act: () => this.restartSteam() });
        rows.push({ kind: 'note', text: 'You can still pick another drive each time you install. The launcher only resumes downloads it paused itself.' });
        return rows;
      }
      case 'interface': {
        const anim = cfg.animations || {};
        const g = GLYPHS.find((x) => x.value === (cfg.glyphs || 'auto')) || GLYPHS[0];
        return [
          { kind: 'heading', text: 'Look' },
          { kind: 'toggle', label: 'Animations', on: anim.enabled !== false,
            act: () => this.setConfig({ animations: { enabled: anim.enabled === false } }) },
          { kind: 'toggle', label: 'Ambient background', on: anim.ambientBackground !== false,
            act: () => this.setConfig({ animations: { ambientBackground: anim.ambientBackground === false } }) },
          { kind: 'choice', label: 'Button glyphs', value: g.label,
            act: (dir = 1) => this.cycleGlyphs(dir) },
          { kind: 'heading', text: 'Games' },
          { kind: 'toggle', label: 'Single-game mode', on: cfg.singleGameMode !== false,
            detail: cfg.singleGameMode !== false
              ? 'only one game open at a time; starting another closes the current one (saves VRAM)'
              : 'Xbox-style: starting another game suspends the current one',
            act: () => this.setConfig({ singleGameMode: cfg.singleGameMode === false }) },
        ];
      }
      case 'debug':
        return [
          { kind: 'heading', text: 'Debug' },
          { kind: 'action', label: 'Open Debug screen', detail: 'state, logs, controller input, rescue actions', act: () => this.openDebug() },
          { kind: 'note', text: 'Shortcut from anywhere: hold View and press Start.' },
        ];
      default: return [];
    }
  }

  focusable(rows) { return rows.map((r, i) => (r.act ? i : -1)).filter((i) => i >= 0); }

  // ---- render ----
  render() {
    const nav = this.el.querySelector('.set-nav');
    nav.innerHTML = CATEGORIES.map((c, i) =>
      `<div class="set-cat${i === this.cat ? ' current' : ''}${i === this.cat && this.focus === 'nav' ? ' focused' : ''}">` +
      `<span class="set-cat-icon">${c.icon}</span>${c.label}</div>`).join('');

    const rows = this.rows();
    const foc = this.focusable(rows);
    if (this.row >= foc.length) this.row = Math.max(0, foc.length - 1);
    const focusedIdx = this.focus === 'panel' ? foc[this.row] : -1;
    const panel = this.el.querySelector('.set-panel');
    panel.innerHTML = '';
    rows.forEach((r, i) => {
      const el = document.createElement('div');
      el.className = `set-row set-${r.kind}` + (i === focusedIdx ? ' focused' : '') +
        (r.disabled ? ' disabled' : '') + (r.selected ? ' selected' : '') + (r.warn ? ' warn' : '');
      const detail = r.detail ? `<span class="set-detail">${esc(r.detail)}</span>` : '';
      switch (r.kind) {
        case 'heading': el.textContent = r.text; break;
        case 'volume': el.innerHTML = volumeHtml(this.volume); break;
        case 'note': el.textContent = r.text; break;
        case 'info': el.innerHTML = `<span class="set-label">${esc(r.label)}</span><span class="set-value">${esc(r.value)}</span>`; break;
        case 'toggle': el.innerHTML = `<span class="set-main"><span class="set-label">${esc(r.label)}</span>${detail}</span><span class="set-switch${r.on ? ' on' : ''}"><i></i></span>`; break;
        case 'choice': el.innerHTML = `<span class="set-label">${esc(r.label)}</span><span class="set-value">‹ ${esc(r.value)} ›</span>`; break;
        case 'option': el.innerHTML = `<span class="set-check">${r.selected ? '✓' : ''}</span><span class="set-main"><span class="set-label">${esc(r.label)}</span>${detail}</span>`; break;
        case 'action': el.innerHTML = `<span class="set-main"><span class="set-label">${esc(r.label)}</span>${detail}</span><span class="set-chev">›</span>`; break;
        default: break;
      }
      panel.appendChild(el);
    });
    const f = panel.querySelector('.focused');
    if (f) f.scrollIntoView({ block: 'nearest' });
    this.renderHints(rows[focusedIdx]);
  }

  renderHints(row) {
    const gs = this.store.glyphs;
    const hints = this.focus === 'nav'
      ? [[gs.confirm, 'Open'], [gs.cancel, 'Back to Library']]
      : row && row.kind === 'volume'
        ? [[{ text: '◀ ▶', cls: '' }, 'Adjust'], [gs.confirm, this.volume && this.volume.muted ? 'Unmute' : 'Mute'], [gs.cancel, 'Back']]
      : row && row.kind === 'choice'
        ? [[{ text: '◀ ▶', cls: '' }, 'Change'], [gs.cancel, 'Back']]
        : [[gs.confirm, 'Select'], [gs.cancel, 'Back']];
    this.el.querySelector('.hints').innerHTML = hints.map(([glyph, label]) =>
      `<span class="hint"><span class="glyph ${glyph.cls}">${glyph.text}</span>${label}</span>`).join('');
  }

  renderStats() { /* no resource monitor here */ }

  // ---- input ----
  async handleAction(action) {
    if (this.busy) return;
    if (this.focus === 'nav') return this.handleNav(action);
    const rows = this.rows();
    const foc = this.focusable(rows);
    const row = rows[foc[this.row]];
    if (row && row.kind === 'volume' && volumeCmdFor(action)) { await row.act(action); return; }
    switch (action) {
      case 'up': if (this.row > 0) { this.row--; sfx.move(); this.render(); } break;
      case 'down': if (this.row < foc.length - 1) { this.row++; sfx.move(); this.render(); } break;
      case 'left':
        if (row && row.kind === 'choice') { sfx.move(); await row.act(-1); }
        else { this.focus = 'nav'; sfx.cancel(); this.render(); }
        break;
      case 'right':
        if (row && row.kind === 'choice') { sfx.move(); await row.act(1); }
        break;
      case 'confirm':
        if (!row || row.disabled) { sfx.error(); break; }
        sfx.confirm(); await row.act(1); break;
      case 'cancel': this.focus = 'nav'; sfx.cancel(); this.render(); break;
      default: break;
    }
  }

  async handleNav(action) {
    switch (action) {
      case 'up': if (this.cat > 0) { this.cat--; this.row = 0; sfx.move(); this.render(); } break;
      case 'down': if (this.cat < CATEGORIES.length - 1) { this.cat++; this.row = 0; sfx.move(); this.render(); } break;
      case 'right': case 'confirm': {
        if (!this.focusable(this.rows()).length) { sfx.error(); break; }
        this.focus = 'panel'; this.row = 0; sfx.confirm();
        if (CATEGORIES[this.cat].id === 'audio' || CATEGORIES[this.cat].id === 'display') await this.refresh();
        this.render();
        break;
      }
      case 'cancel': sfx.cancel(); await this.close(); break;
      default: break;
    }
  }

  // ---- actions ----
  async withBusy(fn) {
    this.busy = true;
    try { return await fn(); } finally { this.busy = false; }
  }

  async setAudio(id, label) {
    if (this.audio && id === this.audio.choice) return;
    await this.withBusy(async () => {
      const r = await window.launcher.audio.set({ id });
      if (!r || !r.ok) { sfx.error(); toast(`Audio switch failed: ${r ? r.error : 'no response'}`, 'error'); return; }
      toast(r.deferred ? `${label}: applies when the stream ends` : `Audio → ${label}`, 'ok');
    });
    await this.refresh();
  }

  async restartSteam() {
    toast('Restarting Steam…');
    const r = await this.withBusy(() => window.launcher.steam.restart());
    if (!r?.ok) { sfx.error(); toast(`Steam: ${r?.error || 'no response'}`, 'error'); } else toast('Steam connected', 'ok');
    await this.refreshSteam();
  }

  async switchLocal() {
    toast('Switching to the LG…');
    const r = await this.withBusy(() => window.launcher.display.switchLocal());
    if (!r || !r.ok) { sfx.error(); toast(r ? r.error : 'no response', 'error'); }
    else toast(`LG on: ${r.resolution} @ ${r.rate} Hz`, 'ok');
    await this.refresh();
  }

  async adjustVolume(action) {
    this.volume = await changeVolume(volumeCmdFor(action), this.volume);
    this.render();
  }

  async setConfig(patch) {
    const cfg = await window.launcher.config.set(patch);
    this.store.config = cfg;   // config:updated also arrives and applies it globally
    this.render();
  }

  async cycleGlyphs(dir) {
    const cur = GLYPHS.findIndex((x) => x.value === ((this.store.config || {}).glyphs || 'auto'));
    const next = GLYPHS[(Math.max(0, cur) + dir + GLYPHS.length) % GLYPHS.length];
    await this.setConfig({ glyphs: next.value });
  }
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
