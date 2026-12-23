// Controller-navigable modal confirm. While open it takes input priority
// (app.js routes actions here first).
import { sfx } from '../input/sfx.js';

let state = null; // { buttons:[{label,value,danger}], focused, resolve }

const root = () => document.getElementById('dialog-root');

export function dialogOpen() { return state !== null; }

// vertical: stack buttons as a list (pickers); focused: initial index (default = last).
export function confirmDialog({ title, body, buttons, vertical = false, focused }) {
  return new Promise((resolve) => {
    const f = Number.isInteger(focused) && focused >= 0 && focused < buttons.length ? focused : buttons.length - 1;
    state = { buttons, focused: f, resolve };
    const r = root();
    r.innerHTML = `
      <div class="dialog">
        <h2></h2>
        <p></p>
        <div class="dialog-buttons"></div>
      </div>`;
    r.querySelector('h2').textContent = title;
    r.querySelector('p').textContent = body || '';
    const btnRow = r.querySelector('.dialog-buttons');
    btnRow.classList.toggle('vertical', vertical);
    buttons.forEach((b, i) => {
      const el = document.createElement('div');
      el.className = 'dialog-btn' + (b.danger ? ' danger' : '');
      el.textContent = b.label;
      if (b.detail) {
        const d = document.createElement('span');
        d.className = 'dialog-btn-detail';
        d.textContent = b.detail;
        el.appendChild(d);
      }
      if (b.selected) el.classList.add('selected');
      el.dataset.i = i;
      btnRow.appendChild(el);
    });
    r.classList.add('open');
    render();
    sfx.open();
  });
}

function render() {
  root().querySelectorAll('.dialog-btn').forEach((el, i) => {
    el.classList.toggle('focused', i === state.focused);
  });
}

function close(value) {
  const { resolve } = state;
  state = null;
  root().classList.remove('open');
  root().innerHTML = '';
  resolve(value);
}

// Returns true if the action was consumed.
export function dialogHandle(action) {
  if (!state) return false;
  switch (action) {
    case 'left': case 'up':
      state.focused = (state.focused + state.buttons.length - 1) % state.buttons.length;
      sfx.move(); render(); break;
    case 'right': case 'down':
      state.focused = (state.focused + 1) % state.buttons.length;
      sfx.move(); render(); break;
    case 'confirm':
      sfx.confirm(); close(state.buttons[state.focused].value); break;
    case 'cancel':
      sfx.cancel(); close(null); break;
    default: break;
  }
  return true;
}
