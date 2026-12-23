'use strict';
// "All games" list + game page data. Serves the last good copy from disk at once
// (Steam may be off or frozen), then refreshes and emits an update.
const fs = require('fs');
const { EventEmitter } = require('events');
const cache = require('./cache');
const ttb = require('./timetobeat');
const { HOME, MOON } = require('./util');
const { log } = require('./logger');

const LIBCACHE = `${HOME}/.local/share/Steam/appcache/librarycache`;
const CDN = 'https://shared.steamstatic.com/store_item_assets/steam/apps';
const DAY = 864e5;
const TTL = { store: 14 * DAY, proton: 7 * DAY, ttb: 30 * DAY };
const exists = (f) => (fs.existsSync(f) ? f : null);
const SAFE_ASSET = /^([0-9a-f]{40}\/)?[\w.-]+\.(jpg|png)$/;

function decodeEntities(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&(quot|apos|lt|gt|nbsp|amp);/g, (_, k) => ({ quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', amp: '&' }[k]))
    .replace(/\s+/g, ' ').trim();
}

function parseStore(d) {
  return {
    about: decodeEntities(d.short_description),
    developers: d.developers || [], publishers: d.publishers || [],
    genres: (d.genres || []).map((g) => g.description),
    release: d.release_date?.date || '',
    metacritic: d.metacritic?.score || 0,
    controller: d.controller_support || '',
    shots: (d.screenshots || []).slice(0, 6).map((s) => s.path_full),
  };
}

class Catalog extends EventEmitter {
  constructor({ steam }) {
    super();
    this.steam = steam;
    this.file = cache.file('library.json');
    this.games = cache.readJson(this.file) || [];
    this.refreshing = null;
    this.detailJobs = new Map();
  }

  cover(g) {
    const asset = SAFE_ASSET.test(g.capsule) ? g.capsule : 'library_600x900.jpg';
    return exists(`${LIBCACHE}/${g.appid}/${asset}`) || exists(`${MOON}/covers/${g.appid}.png`) || exists(cache.file('covers', `${g.appid}.jpg`));
  }

  async snapshot() {
    return { games: this.games.map((g) => ({ ...g, cover: this.cover(g) })), status: await this.steam.status() };
  }

  async publish() { this.emit('updated', await this.snapshot()); }

  // start:true also starts Steam when it is off.
  refresh({ start = false } = {}) {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        if (start && (await this.steam.ensure()) === 'starting') { await this.publish(); await this.steam.starting; }
        const games = await this.steam.games();
        if (games.length) { this.games = games; cache.writeJson(this.file, games); }
        log('catalog', `${games.length} owned games`);
      } catch (e) { log('catalog', 'using cached list:', e.message); }
      await this.publish();
      this.fetchCovers();
    })().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  async fetchCovers() {
    if (this.fetching) return;
    this.fetching = true;
    try {
      const missing = this.games.filter((g) => !this.cover(g));
      let got = 0;
      await cache.pool(missing, 4, async (g) => {
        const dest = cache.file('covers', `${g.appid}.jpg`);
        const asset = SAFE_ASSET.test(g.capsule) ? g.capsule : 'library_600x900.jpg';
        for (const a of new Set([asset, 'library_600x900.jpg', 'header.jpg'])) {
          if (await cache.image(`${CDN}/${g.appid}/${a}`, dest)) { got++; break; }
        }
      });
      if (got) { log('catalog', `fetched ${got} covers`); await this.publish(); }
    } finally { this.fetching = false; }
  }

  // ---- game page ----
  async details(appid) {
    const id = String(Number(appid));
    const f = cache.file('details', `${id}.json`);
    const saved = cache.readJson(f) || {};
    if (!this.detailJobs.has(id)) {
      this.detailJobs.set(id, this._refreshDetails(id, f, saved)
        .catch((e) => log('catalog', `details ${id}:`, e.message))
        .finally(() => this.detailJobs.delete(id)));
    }
    return this.view(id, saved);
  }

  view(id, d) {
    const hero = /libraryhero\/\d+\/(.+)$/.exec(d.steam?.hero || '')?.[1] || 'library_hero.jpg';
    return {
      appid: id, ...d,
      ttb: ttb.configured() ? d.ttb : { status: 'unconfigured' },
      hero: (SAFE_ASSET.test(hero) && exists(`${LIBCACHE}/${id}/${hero}`)) || exists(cache.file('heroes', `${id}.jpg`)),
      shots: (d.store?.shots || []).map((_, i) => exists(cache.file('shots', `${id}-${i}.jpg`))).filter(Boolean),
      loading: this.detailJobs.has(id),
    };
  }

  async _refreshDetails(id, f, d) {
    const push = () => this.emit('details', this.view(id, d));
    const stale = (k) => !d[k] || Date.now() - (d[`${k}At`] || 0) > TTL[k];
    // A failed source keeps its old value and is retried next time.
    const part = async (k, fn) => {
      try { const v = await fn(); if (v !== undefined) { d[k] = v; d[`${k}At`] = Date.now(); push(); } }
      catch (e) { log('catalog', `${k} ${id}: ${e.message}`); }
    };
    await Promise.all([
      part('steam', async () => (await this.steam.details(id)) || undefined),
      stale('store') && part('store', async () => {
        const r = (await cache.fetchJson(`https://store.steampowered.com/api/appdetails?appids=${id}&l=english`))?.[id];
        return r?.success ? parseStore(r.data) : { delisted: true };
      }),
      stale('proton') && part('proton', async () => {
        try {
          const r = await cache.fetchJson(`https://www.protondb.com/api/v1/reports/summaries/${id}.json`);
          return { tier: r.tier, total: r.total };
        } catch (e) { if (e.status === 404) return { tier: null }; throw e; }
      }),
      ttb.configured() && (stale('ttb') || d.ttb.status === 'unconfigured') && part('ttb', () => ttb.lookup(id)),
    ]);
    cache.writeJson(f, d);
    const hero = this.view(id, d).hero || await cache.image(`${CDN}/${id}/library_hero.jpg`, cache.file('heroes', `${id}.jpg`));
    if (hero) push();
    await cache.pool((d.store?.shots || []).map((u, i) => [u, i]), 3, ([u, i]) => cache.image(u, cache.file('shots', `${id}-${i}.jpg`)));
    this.detailJobs.delete(id);
    push();
  }
}

module.exports = { Catalog, parseStore, decodeEntities };
