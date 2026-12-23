'use strict';
// Pauses Steam downloads while a game runs and/or a client streams.
// decide() is pure and unit-tested; DownloadPolicy does the I/O.
const fs = require('fs');
const { RUN } = require('./util');
const { log } = require('./logger');

const POLICIES = ['playingOrStreaming', 'playing', 'never'];

// owned    = we paused the queue, so we are the ones who must resume it
// override = the user resumed it by hand; leave it alone until the reason ends
function decide({ policy, playing, streaming, queued, paused, owned, override, settled }) {
  const want = policy === 'never' ? false : playing || (policy !== 'playing' && streaming);
  if (!want) return { action: owned ? 'resume' : null, owned: false, override: false };
  if (override) return { action: null, owned: false, override: true };
  if (owned) {
    if (!paused && queued && settled) return { action: null, owned: false, override: true };
    return { action: null, owned: true, override: false };
  }
  if (queued && !paused) return { action: 'pause', owned: true, override: false };
  return { action: null, owned: false, override: false };
}

// Survives a launcher restart: otherwise a crash would leave downloads paused forever.
const FLAG = `${RUN}/launcher-downloads-paused`;

class DownloadPolicy {
  constructor({ config, steam, lifecycle, isStreaming, onUpdate }) {
    Object.assign(this, { config, steam, lifecycle, isStreaming, onUpdate });
    this.owned = fs.existsSync(FLAG);
    this.override = false;
    this.pausedAt = 0;
    this.last = null;
  }

  start() {
    const loop = async () => {
      try { await this.tick(); } catch { /* Steam off, frozen or starting */ this.publish(null); }
      this.timer = setTimeout(loop, 4000);
    };
    loop();
  }

  stop() { clearTimeout(this.timer); }

  publish(d) {
    if (d === null && this.last === null) return;
    this.last = d;
    this.onUpdate?.(d);
  }

  async tick() {
    if (!this.lifecycle.steam.running || this.lifecycle.steam.frozen) { this.publish(null); return; }
    const d = await this.steam.downloads();
    const playing = Object.values(this.lifecycle.snapshot().games).some((g) => ['RUNNING', 'LAUNCHING', 'RESUMING'].includes(g.state));
    const streaming = await this.isStreaming();
    const r = decide({
      policy: this.config.get().steam?.downloadPolicy, playing, streaming, queued: !!d.appid, paused: d.paused,
      owned: this.owned, override: this.override, settled: Date.now() - this.pausedAt > 12000,
    });
    if (r.action) {
      await this.steam.setDownloadsEnabled(r.action === 'resume');
      if (r.action === 'pause') this.pausedAt = Date.now();
      log('downloads', `${r.action} (playing=${playing}, streaming=${streaming})`);
    }
    this.owned = r.owned; this.override = r.override;
    try { if (r.owned) fs.writeFileSync(FLAG, ''); else fs.rmSync(FLAG, { force: true }); } catch { /* tmpfs hiccup */ }
    this.publish({ ...d, held: r.owned ? (playing ? 'playing' : 'streaming') : null });
  }
}

module.exports = { DownloadPolicy, decide, POLICIES };
