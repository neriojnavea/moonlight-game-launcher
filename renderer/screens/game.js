// Game page: actions, playtime, time to beat, achievements, screenshots, details.
import { actionsFor, hours, bytes, ago, esc, fileUrl } from '../catalog.mjs';
import { badgeHtml } from '../components/badge.js';
import { confirmDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { startGame, closeGame } from '../start-game.js';
import { sfx } from '../input/sfx.js';

const LABEL = {
  play: ['▶', 'Play'], return: ['▶', 'Back to game'], resume: ['▶', 'Resume'], suspend: ['⏸', 'Suspend'],
  close: ['✕', 'Close'], clear: ['✕', 'Clear stale state'], install: ['⤓', 'Install'], uninstall: ['🗑', 'Uninstall'],
  cancel: ['✕', 'Cancel install'], dlpause: ['⏸', 'Pause downloads'], dlresume: ['▶', 'Resume downloads'],
};
const DANGER = new Set(['close', 'uninstall', 'cancel']);
const PROTON = { platinum: 'Platinum', gold: 'Gold', silver: 'Silver', bronze: 'Bronze', borked: 'Borked', native: 'Native', pending: 'Pending' };

export class GameScreen {
  constructor({ el, store, close }) {
    Object.assign(this, { el, store, close });
    this.appid = null; this.d = null; this.zone = 'actions'; this.col = 0; this.shot = 0; this.viewer = false; this.busy = '';
    el.innerHTML = `
      <div class="gp-hero"></div><div class="gp-shade"></div>
      <div class="gp-scroll">
        <div class="gp-title"></div><div class="gp-meta"></div>
        <div class="gp-actions"></div><div class="gp-progress"></div>
        <div class="gp-tiles"></div>
        <div class="gp-shots"></div>
        <div class="gp-info"><div class="gp-about"></div><div class="gp-ach"></div></div>
      </div>
      <div class="gp-viewer"></div>
      <div class="hints"></div>`;
  }

  q(s) { return this.el.querySelector(s); }
  owned() { return this.store.all.games.find((g) => g.appid === this.appid) || null; }
  local() { return this.store.library.games.find((g) => g.appid === this.appid) || null; }
  name() { return this.owned()?.name || this.local()?.name || `App ${this.appid}`; }
  cover() { return this.owned()?.cover || this.local()?.cover || null; }
  state() { return (this.store.game.games || {})[this.appid]?.state || 'NOT_RUNNING'; }
  download() { const d = this.store.downloads; return d && d.appid === this.appid ? d : null; }

  actions() {
    const dl = this.download(), playable = !!this.local();
    const onDisk = !!this.owned()?.installed || !!dl;
    // Steam reports no current download while the queue is paused.
    const waiting = onDisk && !playable && !!this.store.downloads?.paused;
    return actionsFor({ state: this.state(), playable, onDisk, downloading: !!dl || waiting, paused: waiting || !!dl?.paused });
  }

  async enter(appid) {
    this.appid = String(appid);
    this.d = null; this.zone = 'actions'; this.col = 0; this.shot = 0; this.viewer = false; this.heroSrc = null; this.shotKey = null;
    this.q('.gp-hero').style.backgroundImage = 'none';
    this.q('.gp-shots').innerHTML = '';
    this.q('.gp-scroll').scrollTop = 0;
    this.render();
    const id = this.appid;
    const d = await window.launcher.steam.details({ appid: id });
    if (this.appid === id && !this.d) { this.d = d; this.render(); }
  }

  onDetails(d) { if (d.appid === this.appid) { this.d = d; this.render(); } }

  render() {
    const g = this.owned() || {}, d = this.d || {}, s = d.store || {};
    if (d.hero && d.hero !== this.heroSrc) { this.heroSrc = d.hero; this.q('.gp-hero').style.backgroundImage = `url("${fileUrl(d.hero)}")`; }
    this.q('.gp-title').textContent = this.name();
    const year = /\d{4}/.exec(s.release || '')?.[0] || (g.released ? new Date(g.released * 1000).getFullYear() : '');
    const bits = [d.steam?.developer || s.developers?.[0], year, (s.genres || []).slice(0, 3).join(', ')].filter(Boolean);
    this.q('.gp-meta').innerHTML = `${badgeHtml(this.state())}<span>${esc(bits.join('  ·  '))}</span>`;
    this.renderActions();
    this.renderTiles(g, d, s);
    this.renderShots(d);
    this.q('.gp-about').innerHTML = s.about ? `<h3>About</h3><p>${esc(s.about)}</p>` : '';
    const a = d.steam?.achievements;
    this.q('.gp-ach').innerHTML = a?.recent?.length ? `<h3>Achievements to show off</h3>${a.recent.map((x) =>
      `<div class="gp-ach-row"><b>${esc(x.name)}</b><span>${esc(x.desc)}</span><i>${x.pct ? `${x.pct.toFixed(x.pct < 10 ? 1 : 0)}% of players` : ''}</i></div>`).join('')}` : '';
    this.renderHints();
  }

  renderActions() {
    const acts = this.actions();
    this.col = Math.min(this.col, Math.max(0, acts.length - 1));
    if (!this.d?.shots?.length) this.zone = 'actions';
    this.q('.gp-actions').innerHTML = this.busy ? `<span class="gp-busy">${esc(this.busy)}</span>` : acts.map((a, i) =>
      `<span class="gp-btn${i === 0 ? ' main' : ''}${DANGER.has(a) ? ' danger' : ''}${this.zone === 'actions' && i === this.col ? ' focused' : ''}"><i>${LABEL[a][0]}</i>${LABEL[a][1]}</span>`).join('');
    const dl = this.download();
    const queued = !dl && this.state() === 'NOT_RUNNING' && this.owned()?.installed && !this.local();
    const held = { playing: 'Waiting: downloads pause while a game runs', streaming: 'Waiting: downloads pause while streaming (Settings → Downloads)' };
    const why = this.store.downloads?.held;
    this.q('.gp-progress').innerHTML = !dl && !queued ? '' : `
      <div class="gp-bar"><i style="width:${dl ? dl.percent : 0}%"></i></div><span>${dl
    ? `${dl.percent}%  ·  ${why ? held[why] : dl.paused ? 'Paused' : `${(dl.bps / 1e6).toFixed(1)} MB/s${dl.eta > 0 ? `  ·  ${dl.eta < 90 ? `${dl.eta} s` : `${Math.round(dl.eta / 60)} min`} left` : ''}`}`
    : why ? held[why] : this.store.downloads?.paused ? 'Paused' : 'Queued in Steam'}</span>`;
  }

  renderTiles(g, d, s) {
    const tile = (label, value, sub = '', extra = '') => `<div class="gp-tile"><label>${label}</label><b>${esc(value)}</b><span>${esc(sub)}</span>${extra}</div>`;
    const bar = (pct) => `<div class="gp-bar"><i style="width:${Math.min(100, pct)}%"></i></div>`;
    const t = [tile('Played', hours(g.minutes), g.minutes2w ? `${hours(g.minutes2w)} in the last 2 weeks` : ''), tile('Last played', ago(g.lastPlayed), g.purchased ? `Owned since ${new Date(g.purchased * 1000).getFullYear()}` : '')];
    const b = d.ttb;
    if (b?.status === 'ok') {
      const h = (x) => (x ? `${Math.round(x)} h` : '—');
      const pct = b.main ? Math.round((g.minutes || 0) / 60 / b.main * 100) : 0;
      t.push(`<div class="gp-tile wide"><label>Time to beat</label><div class="gp-ttb"><span><b>${h(b.main)}</b>Main</span><span><b>${h(b.extra)}</b>Main + Extras</span><span><b>${h(b.complete)}</b>Completionist</span></div>${b.main ? `${bar(pct)}<span>You are at ${pct}% of the main story time</span>` : ''}</div>`);
    } else if (b?.status === 'unconfigured') t.push(tile('Time to beat', 'Not set up', 'Needs a free IGDB key (see README)'));
    const a = d.steam?.achievements;
    if (a) t.push(tile('Achievements', `${a.done} / ${a.total}`, `${Math.round(a.done / a.total * 100)}% complete`, bar(a.done / a.total * 100)));
    const size = d.steam?.size || (g.installed ? g.size : 0);
    if (g.installed || this.local()) t.push(tile('Size on disk', bytes(size), d.steam?.folder ? d.steam.folder.split('/steamapps/')[0] : ''));
    if (d.proton?.tier) t.push(tile('Runs on Linux', PROTON[d.proton.tier] || d.proton.tier, `ProtonDB, ${d.proton.total.toLocaleString('en')} reports`));
    if (g.review || s.metacritic) t.push(tile('Reviews', g.review ? `${g.review}% positive` : `${s.metacritic}`, g.review && s.metacritic ? `Metacritic ${s.metacritic}` : ''));
    if (s.controller) t.push(tile('Controller', s.controller === 'full' ? 'Full support' : 'Partial support', d.steam?.cloud ? 'Steam Cloud saves on' : ''));
    this.q('.gp-tiles').innerHTML = t.join('');
  }

  renderShots(d) {
    const shots = d.shots || [];
    const key = shots.join('|');
    if (key !== this.shotKey) {
      this.shotKey = key;
      this.q('.gp-shots').innerHTML = shots.map((p) => `<div class="gp-shot"><img src="${fileUrl(p)}" alt=""></div>`).join('');
    }
    [...this.q('.gp-shots').children].forEach((el, i) => el.classList.toggle('focused', this.zone === 'shots' && i === this.shot));
    const v = this.q('.gp-viewer');
    v.classList.toggle('open', this.viewer);
    v.style.backgroundImage = this.viewer && shots[this.shot] ? `url("${fileUrl(shots[this.shot])}")` : 'none';
  }

  renderHints() {
    const gs = this.store.glyphs;
    const h = this.viewer ? [[{ text: '◀ ▶', cls: 'wide' }, 'Browse'], [gs.cancel, 'Close']]
      : [[gs.confirm, this.zone === 'shots' ? 'View' : 'Select'], [gs.cancel, 'Back']];
    this.q('.hints').innerHTML = h.map(([g, l]) => `<span class="hint"><span class="glyph ${g.cls}">${g.text}</span>${l}</span>`).join('');
  }

  async handleAction(action) {
    const shots = this.d?.shots || [];
    if (action === 'cancel') {
      sfx.cancel();
      if (this.viewer) { this.viewer = false; this.render(); return; }
      return this.close();
    }
    const scroll = this.q('.gp-scroll');
    if (this.zone === 'shots') {
      if (action === 'left' && this.shot > 0) { this.shot--; sfx.move(); }
      else if (action === 'right' && this.shot < shots.length - 1) { this.shot++; sfx.move(); }
      else if (action === 'confirm') { this.viewer = !this.viewer; sfx.confirm(); }
      else if (action === 'up' && !this.viewer) {
        this.zone = 'actions'; sfx.move(); scroll.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (action === 'down' && !this.viewer) scroll.scrollBy({ top: innerHeight * 0.4, behavior: 'smooth' });
      this.render();
      if (action === 'left' || action === 'right') this.q('.gp-shots').children[this.shot]?.scrollIntoView({ inline: 'center', block: 'nearest' });
      return;
    }
    const acts = this.actions();
    if (action === 'left' && this.col > 0) { this.col--; sfx.move(); }
    else if (action === 'right' && this.col < acts.length - 1) { this.col++; sfx.move(); }
    else if (action === 'down') {
      if (shots.length) { this.zone = 'shots'; sfx.move(); this.q('.gp-shots').scrollIntoView({ block: 'center', behavior: 'smooth' }); }
      else scroll.scrollBy({ top: innerHeight * 0.4, behavior: 'smooth' });
    } else if (action === 'up') scroll.scrollBy({ top: -innerHeight * 0.4, behavior: 'smooth' });
    else if (action === 'confirm' && acts[this.col] && !this.busy) { sfx.confirm(); await this.run(acts[this.col]); return; }
    this.render();
  }

  async withBusy(text, fn) {
    this.busy = text; this.render();
    try { return await fn(); } finally { this.busy = ''; this.render(); }
  }

  fail(what, r) { sfx.error(); toast(`${what}: ${r?.error || 'no response'}`, 'error', 7000); }

  async run(act) {
    const appid = this.appid, name = this.name(), S = window.launcher.steam;
    switch (act) {
      case 'play': case 'return': case 'resume':
        await startGame({ store: this.store, appid, name }); break;
      case 'suspend': {
        const r = await window.launcher.game.suspend({ appid });
        if (r?.ok) toast(`${name} suspended`, 'ok'); else this.fail('Suspend failed', r);
        break;
      }
      case 'close': await closeGame({ appid, name }); break;
      case 'clear': await window.launcher.game.clearStale({ appid }); break;
      case 'install': await this.install(appid, name); break;
      case 'dlpause': case 'dlresume': {
        const r = await S.setDownloads({ on: act === 'dlresume' });
        if (!r.ok) this.fail('Steam', r);
        break;
      }
      case 'uninstall': case 'cancel': {
        const un = act === 'uninstall';
        const cloud = this.d?.steam?.cloud;
        const c = await confirmDialog({
          title: un ? `Uninstall ${name}?` : `Cancel installing ${name}?`,
          body: !un ? 'The files downloaded so far are deleted.'
            : `Frees ${bytes(this.d?.steam?.size || this.owned()?.size)}. ${cloud ? 'Steam Cloud is on for this game, so synced saves are kept.' : 'This game does not use Steam Cloud here: saves stored only on this PC may be lost.'}`,
          buttons: [{ label: un ? 'Uninstall' : 'Cancel install', value: 'go', danger: true }, { label: 'Keep it', value: null }],
        });
        if (c !== 'go') break;
        const r = await this.withBusy(un ? 'Uninstalling…' : 'Canceling…', () => S.uninstall({ appid }));
        if (r?.ok) toast(un ? `${name} uninstalled` : 'Install canceled', 'ok'); else this.fail('Uninstall failed', r);
        break;
      }
      default: break;
    }
    this.render();
  }

  async install(appid, name) {
    const f = await this.withBusy('Asking Steam…', () => window.launcher.steam.folders());
    if (!f?.ok) { this.fail('Cannot install', f); return; }
    if (this.appid !== appid || this.store.screen !== 'game') return;
    const folders = [...f.folders].sort((a, b) => b.isDefault - a.isDefault);
    const pick = await confirmDialog({
      title: `Install ${name}?`, body: 'Choose the drive.', vertical: true, focused: 0,
      buttons: [...folders.map((x) => ({ label: x.label, detail: `${bytes(x.free)} free${x.isDefault ? '  ·  default' : ''}`, value: x.path })), { label: 'Cancel', value: null }],
    });
    if (!pick) return;
    const r = await this.withBusy('Starting the install…', () => window.launcher.steam.install({ appid, folder: pick }));
    if (r?.ok) toast(`Installing ${name}`, 'ok');
    else if (r?.needsUser) toast('Steam needs you to accept a license. Press Guide to come back here.', 'info', 9000);
    else this.fail('Install failed', r);
  }
}
