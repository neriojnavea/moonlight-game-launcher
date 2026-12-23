// All games: every owned Steam game, with filters, sort and search.
import { FILTERS, SORTS, selectGames, moveGrid, esc, fileUrl } from '../catalog.mjs';
import { openOsk, oskOpen } from '../components/osk.mjs';
import { badgeHtml } from '../components/badge.js';
import { sfx } from '../input/sfx.js';

const STEAM_NOTE = {
  starting: 'Starting Steam…',
  off: 'Steam is off. Showing the saved list',
  frozen: 'Steam is frozen with your suspended game. Showing the saved list',
  'no-port': 'Steam needs a restart for installs: Settings → Downloads',
  'signed-out': 'Steam is not signed in. Showing the saved list',
};

export class AllGamesScreen {
  constructor({ el, store, openGame, close }) {
    Object.assign(this, { el, store, openGame, close });
    this.filter = 0; this.sort = 0; this.query = '';
    this.index = 0; this.bar = -1;   // bar: focused chip, -1 = grid
    this.list = [];
    el.innerHTML = `
      <div class="lib-top"><div class="tabs"><span class="tab">Library</span><span class="tab current">All games</span></div>
        <div class="lib-status"><span class="ag-note"></span><span class="ag-count"></span></div></div>
      <div class="ag-bar"></div>
      <div class="ag-view"><div class="ag-grid"></div><div class="ag-empty"></div></div>
      <div class="osk"></div>
      <div class="ag-name"></div>
      <div class="hints"></div>`;
    this.grid = el.querySelector('.ag-grid');
    window.addEventListener('resize', () => { if (this.store.screen === 'all') this.focusCard(); });
  }

  enter() {
    this.bar = -1;
    sfx.open();
    this.rebuild();
    window.launcher.steam.refresh();
  }

  current() { return this.list[this.index] || null; }
  playable(g) { return this.store.library.games.some((x) => x.appid === g.appid); }

  // Keeps focus on the same game when the list changes underneath.
  rebuild(keep = true) {
    const was = keep ? this.current()?.appid : null;
    this.list = selectGames(this.store.all.games, { filter: FILTERS[this.filter].id, sort: SORTS[this.sort].id, query: this.query });
    this.index = Math.max(0, this.list.findIndex((g) => g.appid === was));
    this.grid.innerHTML = this.list.map((g) => `
      <div class="ag-card" data-id="${g.appid}"><div class="ag-art">${g.cover
    ? `<img loading="lazy" src="${fileUrl(g.cover)}" alt="" draggable="false">` : `<div class="card-fallback">${esc(g.name)}</div>`}</div><span class="badge-slot"></span></div>`).join('');
    const empty = this.el.querySelector('.ag-empty');
    empty.textContent = this.list.length ? '' : this.store.all.games.length ? 'No games match.' : 'Loading your Steam library…';
    this.update();
  }

  update() {
    [...this.grid.children].forEach((el, i) => {
      const g = this.list[i];
      const live = (this.store.game.games || {})[g.appid]?.state;
      const playable = this.playable(g);
      el.classList.toggle('missing', !g.installed);
      el.querySelector('.badge-slot').innerHTML = badgeHtml(live) ||
        (playable ? '<span class="badge running">Installed</span>' : g.installed ? '<span class="badge busy">Downloading</span>' : '');
    });
    this.el.querySelector('.ag-note').textContent = STEAM_NOTE[this.store.all.status] || '';
    this.el.querySelector('.ag-count').textContent = `${this.list.length} game${this.list.length === 1 ? '' : 's'}`;
    this.renderBar();
    this.focusCard();
  }

  chips() {
    return [
      { id: 'search', label: this.query || oskOpen() ? `🔍 ${this.query}${oskOpen() ? '▏' : ''}` : '🔍 Search', on: !!this.query || oskOpen() },
      ...FILTERS.map((f, i) => ({ id: 'filter', i, label: f.label, on: i === this.filter })),
      { id: 'sort', label: `Sort: ${SORTS[this.sort].label}` },
    ];
  }

  renderBar() {
    this.el.querySelector('.ag-bar').innerHTML = this.chips().map((c, i) =>
      `<span class="chip${c.on ? ' on' : ''}${i === this.bar ? ' focused' : ''}">${esc(c.label)}</span>`).join('');
  }

  focusCard() {
    const kids = this.grid.children;
    for (let i = 0; i < kids.length; i++) kids[i].classList.toggle('focused', this.bar < 0 && i === this.index);
    kids[this.index]?.scrollIntoView({ block: 'center' });
    this.el.querySelector('.ag-name').textContent = this.current()?.name || '';
    this.renderHints();
  }

  cols() {
    return getComputedStyle(this.grid).gridTemplateColumns.split(' ').length;
  }

  renderHints() {
    const gs = this.store.glyphs;
    const h = [[gs.confirm, this.bar < 0 ? 'Open' : 'Select'], [gs.alt2, 'Search'], [gs.alt, 'Sort'], [{ text: 'LB', cls: 'wide' }, 'Library'], [gs.cancel, this.query ? 'Clear search' : 'Back']];
    this.el.querySelector('.hints').innerHTML = h.map(([g, l]) => `<span class="hint"><span class="glyph ${g.cls}">${g.text}</span>${l}</span>`).join('');
  }

  search() {
    sfx.confirm();
    this.bar = -1;
    this.el.classList.add('searching');
    openOsk({
      el: this.el.querySelector('.osk'), text: this.query, glyphs: this.store.glyphs, sfx,
      onChange: (t) => { this.query = t; this.rebuild(false); },
      onClose: () => { this.query = this.query.trim(); this.el.classList.remove('searching'); this.update(); },
    });
    this.renderBar();
  }

  cycleSort() { this.sort = (this.sort + 1) % SORTS.length; sfx.move(); this.rebuild(false); }

  async handleAction(action) {
    if (action === 'alt2') return this.search();
    if (action === 'alt') return this.cycleSort();
    if (action === 'lb') return this.close();
    if (action === 'cancel') {
      if (this.query) { this.query = ''; sfx.cancel(); return this.rebuild(); }
      if (this.bar >= 0) { this.bar = -1; sfx.cancel(); return this.update(); }
      sfx.cancel();
      return this.close();
    }
    if (this.bar >= 0) return this.handleBar(action);
    if (action === 'confirm') {
      const g = this.current();
      if (g) { sfx.confirm(); await this.openGame(g.appid); }
      return;
    }
    const next = moveGrid(this.index, action, this.cols(), this.list.length);
    if (next === 'top') { this.bar = 1 + this.filter; sfx.move(); this.renderBar(); this.focusCard(); }
    else if (next !== this.index) { this.index = next; sfx.move(); this.focusCard(); }
  }

  handleBar(action) {
    const chips = this.chips();
    if (action === 'left' && this.bar > 0) { this.bar--; sfx.move(); }
    else if (action === 'right' && this.bar < chips.length - 1) { this.bar++; sfx.move(); }
    else if (action === 'down' && this.list.length) { this.bar = -1; sfx.move(); }
    else if (action === 'confirm') {
      const c = chips[this.bar];
      if (c.id === 'search') return this.search();
      if (c.id === 'sort') return this.cycleSort();
      this.filter = c.i; sfx.confirm(); return this.rebuild(false);
    }
    this.renderBar();
    this.focusCard();
  }
}
