'use strict';

// The ribbon, its tabs, and the menus and bars around it.

const label = (text) => text.split('\n').flatMap((line, index) => (index ? [h('br'), line] : [line]));
const large = (name, text, run, props = {}) => h('button', { type: 'button', class: 'rb-large', 'aria-label': text.replace('\n', ' '), onclick: run, ...props }, icon(name), h('span', {}, label(text)));
const small = (name, text, run, props = {}) => h('button', { type: 'button', class: 'rb-small', onclick: run, ...props }, icon(name), text);

function stack(...buttons) {
  const shown = buttons.filter(Boolean);
  return shown.length > 0 && h('div', { class: 'rb-stack' }, shown);
}
function group(name, ...items) {
  const shown = items.filter(Boolean);
  return shown.length > 0 && h('div', { class: 'rb-group', role: 'group', 'aria-label': name }, h('div', { class: 'rb-items' }, shown), h('div', { class: 'rb-label', 'aria-hidden': 'true' }, name));
}

function eventTab() {
  const { lists, can } = state.user;
  const show = (make, list, text) => lists[list].view && make(LISTS[list].icon, text, () => showView(list));
  const add = (list) => lists[list].view && lists[list].create && small('plus', `New ${LISTS[list].one}`, () => ask(window.desk.openForm(list, null)));

  return [
    group('Brands', show(large, 'brands', 'All\nBrands'), stack(add('brands'))),
    group('Reporters & Officers', show(large, 'reporters', 'All\nReporters'), stack(add('reporters'), show(small, 'officers', 'All Officers'), add('officers'))),
    group('Coordinators & Promoters', show(large, 'coordinators', 'All\nCoordinators'), stack(add('coordinators'), show(small, 'promoters', 'All Promoters'), add('promoters'))),
    group('Positions', show(large, 'positions', 'Manage\nPositions')),
    group('Jobs', show(large, 'jobs', 'All\nJobs'), stack(add('jobs'))),
    group('Salary Sheets', large('table-cells', 'All\nSheets', () => showView('sheets')), stack(can.create && small('plus', 'New Sheet', newSheet))),
    group('Actions', large('rotate', 'Refresh', refresh)),
  ];
}

function sheetTab() {
  const { editable, id } = state.sheet;
  const off = { disabled: !editable };
  const unsaved = { disabled: !id };
  return [
    group('Sheet', large('floppy-disk', 'Save', () => saveSheet(), off), stack(small('rotate-left', 'Discard Changes', discardChanges, off), small('arrow-left', 'All Sheets', () => showView('sheets')))),
    group('Rows & Dates', large('user-plus', 'Add\nRow', addRow, off), large('calendar-plus', 'Add\nDates', datesDialog, off)),
    group('Setup', large('gear', 'Setup', setupDialog, off)),
    group('Approval', large('flag-checkered', 'Finish', finishSheet, off)),
    group('Export', large('file-pdf', 'Save as\nPDF', savePdf, unsaved), large('file-excel', 'Save as\nExcel', saveExcel, unsaved), stack(small('globe', 'Open on Website', () => ask(window.desk.openWebsite(state.sheet.id)), unsaved))),
  ];
}

// Only for a change of tab, or opening or closing a sheet: redrawing a button that is being pressed would lose the click.
function renderRibbon() {
  if (!state.sheet) state.tab = 'event';
  const tab = (id, text) => h('button', { type: 'button', role: 'tab', class: 'tab', 'aria-selected': String(state.tab === id), 'aria-controls': 'ribbon-body', onclick: () => { state.tab = id; setCollapsed(false); renderRibbon(); } }, text);
  fill($('tabs'), tab('event', 'Event'), state.sheet && tab('sheet', 'Salary Sheet'));
  fill($('ribbon-body'), state.tab === 'sheet' ? sheetTab() : eventTab());

  fill($('subnav'), Object.entries(LISTS).filter(([id]) => id === 'sheets' || state.user.lists[id].view).map(([id, list]) => h('button', {
    type: 'button', class: 'subnav-item', 'aria-current': id === state.view ? 'page' : null, onclick: () => showView(id),
  }, icon(list.icon), list.label)));
}

function setCollapsed(collapsed) {
  $('ribbon').classList.toggle('collapsed', collapsed);
  $('pin').title = collapsed ? 'Show the ribbon' : 'Collapse the ribbon';
  $('pin').setAttribute('aria-label', $('pin').title);
  fill($('pin'), icon(collapsed ? 'chevron-down' : 'chevron-up'));
}

function renderMenus() {
  const item = (menu, name, text, run, hint) => h('button', { type: 'button', onclick: () => { $(menu).hidePopover(); run(); } }, icon(name), h('span', {}, text), hint && h('kbd', {}, hint));
  const key = (letter) => (window.desk.platform === 'darwin' ? `⌘${letter}` : `Ctrl+${letter}`);

  fill($('file-menu'),
    state.user.can.create && item('file-menu', 'plus', 'New Salary Sheet', newSheet, key('N')),
    item('file-menu', 'floppy-disk', 'Save', () => menuAction('save'), key('S')),
    item('file-menu', 'rotate', 'Refresh', refresh, key('R')),
    h('hr'),
    item('file-menu', 'file-pdf', 'Save as PDF', () => menuAction('pdf'), key('P')),
    item('file-menu', 'file-excel', 'Save as Excel', () => menuAction('excel'), key('E')),
    h('hr'),
    item('file-menu', 'right-from-bracket', 'Sign Out', signOut));

  fill($('profile-menu'),
    h('div', { class: 'menu-head' }, h('strong', {}, state.user.name), h('span', {}, state.user.email)),
    item('profile-menu', 'right-from-bracket', 'Sign Out', signOut));

  fill($('quick'),
    h('button', { type: 'button', title: 'Refresh', 'aria-label': 'Refresh', onclick: refresh }, icon('rotate')),
    h('button', { type: 'button', title: 'Save', 'aria-label': 'Save', onclick: () => menuAction('save') }, icon('floppy-disk')));
}

function setStatus(text = 'Ready') {
  fill($('status'), icon('circle-info'), `MindSpark Salary  ·  ${text}`);
}
