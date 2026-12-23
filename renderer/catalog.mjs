// Pure list logic for the All games screen and shared formatting (unit-tested).
export const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'installed', label: 'Installed' },
  { id: 'missing', label: 'Not installed' },
  { id: 'unplayed', label: 'Never played' },
];
export const SORTS = [
  { id: 'name', label: 'Name' },
  { id: 'recent', label: 'Last played' },
  { id: 'hours', label: 'Most played' },
  { id: 'size', label: 'Size on disk' },
];

// "Pokémon™" matches "pokemon"
export function norm(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f™®©]/g, '').toLowerCase();
}

export function selectGames(games, { filter = 'all', sort = 'name', query = '' } = {}) {
  const words = norm(query).split(/\s+/).filter(Boolean);
  const out = games.filter((g) => {
    if (filter === 'installed' && !g.installed) return false;
    if (filter === 'missing' && g.installed) return false;
    if (filter === 'unplayed' && g.minutes > 0) return false;
    const n = norm(g.name);
    return words.every((w) => n.includes(w));
  });
  const name = (a, b) => a.sortAs.localeCompare(b.sortAs);
  const by = {
    name,
    recent: (a, b) => b.lastPlayed - a.lastPlayed || name(a, b),
    hours: (a, b) => b.minutes - a.minutes || name(a, b),
    size: (a, b) => (b.installed ? b.size : 0) - (a.installed ? a.size : 0) || name(a, b),
  };
  return out.sort(by[sort] || name);
}

// Grid movement. Returns the new index, or 'top' when moving up out of the first row.
export function moveGrid(i, action, cols, count) {
  switch (action) {
    case 'left': return i % cols > 0 ? i - 1 : i;
    case 'right': return i % cols < cols - 1 && i < count - 1 ? i + 1 : i;
    case 'up': return i >= cols ? i - cols : 'top';
    case 'down': {
      if (i + cols < count) return i + cols;
      return Math.floor(i / cols) < Math.floor((count - 1) / cols) ? count - 1 : i;
    }
    default: return i;
  }
}

export function hours(min) {
  if (!min) return '0 h';
  if (min < 60) return `${min} min`;
  const h = min / 60;
  return `${h < 10 ? h.toFixed(1) : Math.round(h).toLocaleString('en')} h`;
}
export function bytes(n) {
  if (!n) return '—';
  return n >= 1e9 ? `${(n / 1e9).toFixed(n >= 1e11 ? 0 : 1)} GB` : `${Math.round(n / 1e6)} MB`;
}
export function ago(ts, now = Date.now()) {
  if (!ts) return 'Never';
  const day = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const n = Math.round((day(now) - day(ts * 1000)) / 864e5);
  if (n <= 0) return 'Today';
  if (n === 1) return 'Yesterday';
  if (n < 30) return `${n} days ago`;
  return new Date(ts * 1000).toLocaleDateString('en', { month: 'short', year: 'numeric' });
}

// What the game page offers. state = launcher lifecycle state; playable = fully installed;
// onDisk = Steam has files for it (true during a first download).
export function actionsFor({ state, playable, onDisk, downloading, paused }) {
  switch (state) {
    case 'RUNNING': return ['return', 'suspend', 'close'];
    case 'SUSPENDED': case 'FROZEN_EXTERN': return ['resume', 'close'];
    case 'STALE': return ['play', 'clear'];
    case 'LAUNCHING': case 'SUSPENDING': case 'RESUMING': case 'CLOSING': return [];
    default: break;
  }
  const dl = downloading ? [paused ? 'dlresume' : 'dlpause'] : [];
  if (playable) return ['play', ...dl, 'uninstall'];
  if (onDisk) return [...dl, 'cancel'];
  return ['install'];
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// file:// URL for an absolute path (spaces, #, ? and quotes escaped)
export function fileUrl(p) { return `file://${encodeURI(p).replace(/[#?'"()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`; }
