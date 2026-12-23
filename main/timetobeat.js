'use strict';
// Time to beat from IGDB's official API (free; needs a Twitch client id + secret in
// secrets.json). HowLongToBeat is deliberately NOT used: its robots.txt prohibits
// automated retrieval without written permission.
const fs = require('fs');
const path = require('path');
const { fetchJson } = require('./cache');

const SECRETS = path.join(__dirname, '..', 'secrets.json');
const STEAM_SOURCE = 1;
let token = null;

function creds() {
  try {
    const { igdb } = JSON.parse(fs.readFileSync(SECRETS, 'utf8'));
    return igdb?.clientId && igdb?.clientSecret ? igdb : null;
  } catch { return null; }
}

async function query(c, endpoint, body) {
  if (!token || token.id !== c.clientId || Date.now() > token.exp) {
    const t = await fetchJson('https://id.twitch.tv/oauth2/token', {
      method: 'POST',
      body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'client_credentials' }),
    });
    token = { id: c.clientId, value: t.access_token, exp: Date.now() + (t.expires_in - 300) * 1000 };
  }
  return fetchJson(`https://api.igdb.com/v4/${endpoint}`, {
    method: 'POST', headers: { 'Client-ID': c.clientId, Authorization: `Bearer ${token.value}` }, body,
  });
}

// IGDB rows (seconds) → hours
function toHours(row) {
  if (!row) return null;
  const h = (s) => (s > 0 ? Math.round(s / 360) / 10 : null);
  const out = { main: h(row.hastily), extra: h(row.normally), complete: h(row.completely) };
  return out.main || out.extra || out.complete ? out : null;
}

// {status: 'ok'|'none'|'unconfigured', main, extra, complete}
async function lookup(appid) {
  const c = creds();
  if (!c) return { status: 'unconfigured' };
  const ext = await query(c, 'external_games', `fields game; where uid = "${Number(appid)}" & external_game_source = ${STEAM_SOURCE}; limit 1;`);
  if (!ext[0]?.game) return { status: 'none' };
  const rows = await query(c, 'game_time_to_beats', `fields hastily,normally,completely; where game_id = ${Number(ext[0].game)}; limit 1;`);
  const t = toHours(rows[0]);
  return t ? { status: 'ok', ...t } : { status: 'none' };
}

module.exports = { lookup, toHours, configured: () => !!creds() };
