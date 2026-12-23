// Controller on-screen keyboard. Edits the text live; a real keyboard works too.
// Confirm = key, alt (X/□) = delete, alt2 (Y/△) = space, menu/cancel = done.
export const ROWS = [
  [...'1234567890'],
  [...'qwertyuiop'],
  [...'asdfghjkl', "'"],
  [...'zxcvbnm', '-', ':', '.'],
  [{ id: 'space', label: 'Space', span: 4 }, { id: 'back', label: '⌫ Delete', span: 2 }, { id: 'clear', label: 'Clear', span: 2 }, { id: 'done', label: 'Done', span: 2 }],
];
const span = (k) => k.span || 1;
const start = (row, c) => ROWS[row].slice(0, c).reduce((n, k) => n + span(k), 0);

// Pure: move between keys, keeping the column across rows of different widths.
export function moveKey({ r, c }, action) {
  const n = ROWS[r].length;
  if (action === 'left') return { r, c: (c + n - 1) % n };
  if (action === 'right') return { r, c: (c + 1) % n };
  const nr = (r + (action === 'up' ? ROWS.length - 1 : 1)) % ROWS.length;
  const x = start(r, c);
  let nc = 0;
  ROWS[nr].forEach((k, i) => { if (start(nr, i) <= x) nc = i; });
  return { r: nr, c: nc };
}

export function applyKey(text, key) {
  if (key === 'space') return text && !text.endsWith(' ') ? `${text} ` : text;
  if (key === 'back') return text.slice(0, -1);
  if (key === 'clear') return '';
  return text.length < 60 ? text + key : text;
}

let st = null;
export const oskOpen = () => st !== null;

export function openOsk({ el, text = '', glyphs, sfx, onChange, onClose }) {
  st = { el, text, sfx, onChange, onClose, pos: { r: 1, c: 0 } };
  const g = (k, label) => `<span class="hint"><span class="glyph ${glyphs[k].cls}">${glyphs[k].text}</span>${label}</span>`;
  el.innerHTML = `<div class="osk-keys">${ROWS.map((row, r) => row.map((k, c) =>
    `<div class="osk-key" data-k="${r}-${c}" style="grid-column:span ${span(k)}">${k.label || k}</div>`).join('')).join('')}</div>
    <div class="osk-hints">${g('confirm', 'Type')}${g('alt', 'Delete')}${g('alt2', 'Space')}${g('cancel', 'Done')}</div>`;
  el.classList.add('open');
  window.addEventListener('keydown', onKey, true);
  paint();
}

export function closeOsk() {
  if (!st) return;
  const { el, onClose } = st;
  st = null;
  window.removeEventListener('keydown', onKey, true);
  el.classList.remove('open');
  el.innerHTML = '';
  onClose();
}

function paint() {
  st.el.querySelectorAll('.osk-key').forEach((k) => k.classList.toggle('focused', k.dataset.k === `${st.pos.r}-${st.pos.c}`));
}

function type(key) {
  if (key === 'done') { st.sfx.confirm(); closeOsk(); return; }
  st.text = applyKey(st.text, key);
  st.sfx.move();
  st.onChange(st.text);
}

export function oskHandle(action) {
  switch (action) {
    case 'left': case 'right': case 'up': case 'down': st.pos = moveKey(st.pos, action); st.sfx.move(); paint(); break;
    case 'confirm': { const k = ROWS[st.pos.r][st.pos.c]; type(k.id || k); break; }
    case 'alt': type('back'); break;
    case 'alt2': type('space'); break;
    case 'menu': case 'cancel': st.sfx.cancel(); closeOsk(); break;
    default: break;
  }
}

// Physical keyboard: runs before the launcher's shortcut keys (S, X, Q, E…).
function onKey(e) {
  let key = null;
  if (e.key === 'Escape' || e.key === 'Enter') key = 'done';
  else if (e.key === 'Backspace') key = 'back';
  else if (e.key === ' ') key = 'space';
  else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) key = e.key.toLowerCase();
  if (!key) return;
  e.preventDefault(); e.stopImmediatePropagation();
  type(key);
}
