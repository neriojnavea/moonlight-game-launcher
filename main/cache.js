'use strict';
// Disk cache for artwork and per-game info (~/.cache/moonlight-launcher).
const fs = require('fs');
const path = require('path');
const { HOME } = require('./util');

const DIR = path.join(process.env.XDG_CACHE_HOME || `${HOME}/.cache`, 'moonlight-launcher');
const IMG_HOSTS = /^https:\/\/([a-z0-9-]+\.)*steamstatic\.com\//;

function file(...p) { return path.join(DIR, ...p); }

function writeAtomic(f, data) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, f);
}

function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
function writeJson(f, v) { writeAtomic(f, JSON.stringify(v)); }

async function fetchJson(url, opts = {}) {
  const r = await fetch(url, { signal: AbortSignal.timeout(12000), ...opts });
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
  return r.json();
}

// Download an image once; resolves to its path, or null.
async function image(url, dest) {
  if (fs.existsSync(dest)) return dest;
  if (!IMG_HOSTS.test(url)) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) return null;
    writeAtomic(dest, Buffer.from(await r.arrayBuffer()));
    return dest;
  } catch { return null; }
}

async function pool(items, n, fn) {
  const q = [...items];
  await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); }));
}

module.exports = { file, readJson, writeJson, fetchJson, image, pool };
