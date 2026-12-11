'use strict';

const $ = (id) => document.getElementById(id);

const STATUS = {
  // Salary sheets
  draft: 'Draft', complete: 'Complete', approve: 'Approved', paid: 'Paid', reject: 'Rejected',
  // Jobs
  pending: 'Pending', in_progress: 'In Progress', completed: 'Completed', cancelled: 'Cancelled',
  // People and brands
  active: 'Active', inactive: 'Inactive', suspended: 'Suspended',
};

const state = {
  user: null,
  tab: 'event', // ribbon tab
  view: 'sheets', // list on screen, or the one to go back to from a sheet
  rows: [], // rows of that list
  search: {}, // per list
  filter: {}, // per list
  sheet: null, // the open salary sheet (see sheet.js)
  turn: 0, // goes up with every move, so late replies to an earlier one are dropped
};

// ---- Building elements ----------------------------------------------------

function build(node, props, children) {
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat(Infinity).filter((child) => child != null && child !== false));
  return node;
}
const h = (tag, props, ...children) => build(document.createElement(tag), props, children);
const s = (tag, props, ...children) => build(document.createElementNS('http://www.w3.org/2000/svg', tag), props, children);
const fill = (node, ...children) => { node.replaceChildren(); return build(node, {}, children); };

function icon(name) {
  const [width, path] = ICONS[name];
  return s('svg', { class: 'icon', viewBox: `0 0 ${width} 512`, 'aria-hidden': 'true' }, s('path', { d: path }));
}

const button = (name, label, run, props = {}) => h('button', { type: 'button', class: 'button', onclick: run, ...props }, name && icon(name), label);

// ---- Formatting -----------------------------------------------------------

const money = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const short = new Intl.NumberFormat('en-LK', { maximumFractionDigits: 2 });
const plural = (n, word) => `${short.format(n)} ${word}${n === 1 ? '' : 's'}`;
const sumOf = (items, pick) => items.reduce((total, item) => total + pick(item), 0);
const round2 = (value) => Math.round(value * 100) / 100;
const num = (value) => Number(value) || 0;

const toDate = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(y, m - 1, d); };
const dateText = (ymd, options) => new Intl.DateTimeFormat('en-GB', options).format(toDate(ymd));
const longDate = (ymd) => dateText(ymd, { day: 'numeric', month: 'short', year: 'numeric' });
const shortDate = (ymd) => dateText(ymd, { day: 'numeric', month: 'short' });

function period(start, end) {
  if (!start && !end) return null;
  if (!start || !end || start === end) return longDate(start || end);
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).formatRange(toDate(start), toDate(end));
}

// "1,250.50" -> 1250.5, or null when it isn't an amount of money.
function parseAmount(text) {
  const plain = text.replace(/[,\s]/g, '').replace(/^rs\.?/i, '');
  if (!/^\d*\.?\d{0,2}$/.test(plain) || plain === '.') return null;
  return Number(plain) <= 99999999 ? Number(plain) : null;
}

function statusLabel(status) {
  if (status === 'complete' && state.user?.roles.includes('reporter')) return 'Pending approval';
  return STATUS[status] || status;
}
const badge = (status) => status && h('span', { class: `badge ${status}` }, statusLabel(status));

// ---- Talking to the user --------------------------------------------------

let toastTimer;
function toast(message, action) {
  fill($('toast'), h('span', {}, message), action && h('button', { type: 'button', onclick: () => { hideToast(); action.run(); } }, action.label));
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 6000);
}
const hideToast = () => $('toast').classList.remove('show');

// Unwraps { ok, data }. Returns undefined on failure, after telling the user.
async function ask(request, onError = (error) => toast(error.message)) {
  const reply = await request;
  if (reply.ok) return reply.data;
  if (reply.code === 'signed-out' || reply.code === 'forbidden') showSignIn(reply.message, { keepSheet: Boolean(state.sheet?.dirty) });
  else onError(reply);
  return undefined;
}

let dismissDialog = null; // closes the open box as if it was cancelled

// Opens a box over the app. Resolves to true when its main button is used.
// check() can return a message to keep the box open.
function openDialog({ icon: iconName, title, body, confirm, cancel = 'Cancel', check, wide = false }) {
  const dialog = $('dialog');
  const problem = h('p', { class: 'dialog-problem', role: 'alert', hidden: true });
  dismissDialog?.();

  return new Promise((resolve) => {
    // The close event comes a moment late, by when another box may be open, so it isn't used.
    const finish = (sure) => {
      dismissDialog = null;
      dialog.close();
      dialog.replaceChildren();
      resolve(sure);
    };
    const submit = (event) => {
      event.preventDefault();
      const message = check?.();
      if (!message) { finish(true); return; }
      problem.hidden = false;
      problem.textContent = message;
    };
    dismissDialog = () => finish(false);
    dialog.oncancel = (event) => { event.preventDefault(); dismissDialog?.(); }; // Escape
    fill(dialog, h('form', { novalidate: true, onsubmit: submit },
      h('header', {}, iconName && icon(iconName), h('h2', {}, title), h('button', { type: 'button', class: 'close', 'aria-label': 'Close', onclick: () => finish(false) }, icon('xmark'))),
      h('div', { class: 'dialog-body' }, problem, body),
      h('footer', {}, button(null, cancel, () => finish(false)), h('button', { class: 'button primary' }, confirm))));
    dialog.classList.toggle('wide', wide);
    dialog.showModal();
    dialog.querySelector('.dialog-body :is(input, select, textarea):enabled, footer button')?.focus();
  });
}

// ---- Search box with a list of matches ------------------------------------

let comboCount = 0;

// find(text) returns [{ label, note, value }], now or later.
function combo({ label, placeholder, value = '', find, onpick, onkeydown }) {
  const id = `combo-${++comboCount}`;
  let options = [];
  let active = 0;
  let search = 0;

  // A popover, so it isn't cut off by the scrolling grid or dialog it sits in.
  const list = h('div', { id, class: 'options', role: 'listbox', popover: 'manual' });
  const isOpen = () => list.isConnected && list.matches(':popover-open');
  const input = h('input', {
    type: 'text', role: 'combobox', 'aria-label': label, 'aria-expanded': 'false', 'aria-controls': id, 'aria-autocomplete': 'list',
    placeholder, value, autocomplete: 'off', spellcheck: 'false',
    oninput: () => update(input.value.trim()),
    onfocus: () => update(''),
    onblur: hide,
    onkeydown: (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        active = Math.max(0, Math.min(options.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1)));
        draw();
      } else if (event.key === 'Enter' && isOpen()) {
        event.preventDefault();
        if (options[active]) pick(options[active]);
      } else if (event.key === 'Escape' && isOpen() && !onkeydown) {
        event.preventDefault(); // close the list, not the box it's in
        hide();
      } else {
        onkeydown?.(event);
      }
    },
  });

  function hide() {
    search += 1; // ignore results still on their way
    if (isOpen()) list.hidePopover();
    input.setAttribute('aria-expanded', 'false');
  }
  async function update(text) {
    const mine = ++search;
    const found = await find(text);
    if (mine !== search || document.activeElement !== input) return;
    options = found;
    active = Math.max(0, text ? 0 : options.findIndex((option) => option.label === value));
    draw();
    if (!isOpen()) list.showPopover();
    place();
    input.setAttribute('aria-expanded', 'true');
    list.children[active]?.scrollIntoView({ block: 'nearest' });
  }
  function place() {
    const box = input.getBoundingClientRect();
    const below = window.innerHeight - box.bottom - 12;
    const up = below < 180 && box.top > below;
    Object.assign(list.style, {
      left: `${Math.max(8, Math.min(box.left, window.innerWidth - Math.max(box.width, 260) - 8))}px`,
      minWidth: `${Math.max(box.width, 260)}px`,
      maxHeight: `${Math.min(280, up ? box.top - 12 : below)}px`,
      top: up ? 'auto' : `${box.bottom + 3}px`,
      bottom: up ? `${window.innerHeight - box.top + 3}px` : 'auto',
    });
  }
  function draw() {
    fill(list, options.length ? options.map((option, index) => h('div', {
      id: `${id}-${index}`, class: 'option', role: 'option', 'aria-selected': String(index === active),
      onpointerdown: (event) => { event.preventDefault(); pick(option); },
    }, h('span', {}, option.label), option.note && h('small', {}, option.note))) : h('p', { class: 'option none' }, 'No matches'));
    if (options.length) input.setAttribute('aria-activedescendant', `${id}-${active}`);
    list.children[active]?.scrollIntoView({ block: 'nearest' });
  }
  function pick(option) {
    hide();
    onpick(option, input);
  }
  return { input, list, place, isOpen, choose: () => { if (isOpen() && options[active]) pick(options[active]); } };
}
