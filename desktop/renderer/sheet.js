'use strict';

// The salary sheet grid. A sheet that can be edited is editable as soon as it opens.
// state.sheet holds the open sheet, including changes that aren't saved yet.

const MAX_DAYS = 92;

// ---- Opening and leaving --------------------------------------------------

async function openSheet(id) {
  if (!(await leaveSheet())) return;
  const turn = ++state.turn;
  setStatus('Opening…');
  const sheet = await ask(window.desk.sheet(id));
  const lookups = sheet?.can_edit ? await ask(window.desk.lookups()) : null;
  if (turn !== state.turn || !state.user) return;
  if (!sheet || (sheet.can_edit && !lookups)) { setStatus(); return; }
  showSheet(fromServer(sheet, lookups));
}

function fromServer(sheet, lookups) {
  return {
    ...sheet,
    job: { ...sheet.job, ...sheet.settings },
    location: sheet.location || '',
    notes: sheet.notes || '',
    editable: sheet.can_edit,
    dates: datesOf(sheet.rows, sheet.start_date, sheet.end_date),
    rows: sheet.rows.map((row) => ({ ...row, key: `saved-${row.id}`, attendance: { ...row.attendance }, allowances: { ...row.allowances } })),
    ...editing(sheet.settings, lookups),
  };
}

function blankSheet(job, lookups, { location, start_date, end_date }) {
  return {
    id: null, sheet_no: null, status: 'draft', job, location, start_date, end_date, notes: '',
    editable: true, dates: daysBetween(start_date, end_date), rows: [],
    ...editing(job, lookups), dirty: true,
  };
}

const editing = (settings, lookups) => ({
  lookups,
  user: state.user.email,
  rates: { ...settings?.rates },
  savedRates: { ...settings?.rates },
  allowanceRules: null, // set when the job's allowances are changed
  dirty: false,
  saving: false,
  nextKey: 1,
});

function showSheet(sheet) {
  state.sheet = sheet;
  state.tab = 'sheet';
  renderRibbon();
  renderSheet();
}

// Resolves to false when the user would rather stay.
async function leaveSheet() {
  const { sheet } = state;
  if (!sheet) return true;
  if (sheet.saving) return false;
  finishCell();
  return !sheet.dirty || confirmDiscard();
}

function confirmDiscard() {
  const { sheet } = state;
  return openDialog({
    icon: 'triangle-exclamation',
    title: 'Discard your changes?',
    body: h('p', {}, sheet.id ? `Your changes to ${sheet.sheet_no} haven't been saved.` : "This new sheet hasn't been saved."),
    confirm: 'Discard Changes',
    cancel: 'Keep Editing',
  });
}

function closeSheet() {
  state.sheet = null;
  $('main').inert = false;
}

async function discardChanges() {
  const { sheet } = state;
  finishCell();
  if (!sheet.dirty) { toast('There are no changes to discard.'); return; }
  if (!(await confirmDiscard())) return;
  sheet.dirty = false;
  if (sheet.id) openSheet(sheet.id);
  else showView('sheets');
}

window.addEventListener('beforeunload', (event) => { if (state.sheet?.dirty) event.preventDefault(); });

// ---- Dates ----------------------------------------------------------------

function daysBetween(start, end) {
  const days = [];
  if (!start || !end) return days;
  for (const date = toDate(start); days.length <= MAX_DAYS; date.setDate(date.getDate() + 1)) {
    const ymd = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
    if (ymd > end) return days;
    days.push(ymd);
  }
  return []; // too long to be a real pay period
}

// A sheet's date columns are the days its rows have. The period only matters while there are none.
function datesOf(rows, start, end) {
  const days = [...new Set(rows.flatMap((row) => Object.keys(row.attendance)))].sort();
  return days.length ? days : daysBetween(start, end);
}

// Returns a message when the dates can't be used.
function datesProblem(dates) {
  return dates.length > MAX_DAYS ? `A sheet can have ${MAX_DAYS} dates at most.` : null;
}

function setDates(dates) {
  const { sheet } = state;
  sheet.dates = dates;
  sheet.start_date = dates[0] || '';
  sheet.end_date = dates.at(-1) || '';
  for (const row of sheet.rows) {
    const before = row.days;
    row.attendance = Object.fromEntries(dates.map((ymd) => [ymd, num(row.attendance[ymd])]));
    if (sumOf(Object.values(row.attendance), num) !== before) recalculate(row);
  }
}

// ---- Pay ------------------------------------------------------------------

const allowancesOf = (row) => row.food + row.accommodation + sumOf(Object.values(row.allowances), num);
const netOf = (row) => round2(row.base + allowancesOf(row) + row.expenses - row.hold);

// Pay follows the day rate. With no dates on the sheet at all it is a flat fee of one rate.
const ratePay = (row, rate) => (state.sheet.dates.length ? round2(rate * row.days) : rate);

// Run when something pay depends on changes. Amounts typed by hand last until then.
function recalculate(row) {
  const { job, rates } = state.sheet;
  row.days = sumOf(Object.values(row.attendance), num);
  const rate = rates[row.position_id];
  if (rate != null) row.base = ratePay(row, rate);
  row.attendance_amount = rate != null ? round2(rate * row.days) : row.base;
  for (const rule of job.allowances) if (rule.per_day) row.allowances[rule.name] = round2(rule.amount * row.days);
  if (row.coordinator_id && job.coordinator_fee) row.coordination = round2(job.coordinator_fee * row.days);
}

function setRate(positionId, rate) {
  const { sheet } = state;
  const before = sheet.rates[positionId];
  sheet.rates[positionId] = rate;
  for (const row of sheet.rows) {
    if (row.position_id !== positionId) continue;
    row.attendance_amount = round2(rate * row.days);
    // Leave amounts someone typed by hand alone.
    if (row.base === 0 || (before != null && row.base === ratePay(row, before))) row.base = ratePay(row, rate);
  }
}

function updateTotals() {
  const { sheet } = state;
  if (sheet.editable) for (const row of sheet.rows) row.net = netOf(row);
  sheet.net = sumOf(sheet.rows, (row) => row.net);
  sheet.coordination = sumOf(sheet.rows, (row) => row.coordination);
  sheet.payout = round2(sheet.net + sheet.coordination);
  sheet.people = new Set(sheet.rows.map((row) => row.promoter_id).filter(Boolean)).size;
}

// The same promoter marked on the same day in two rows is often a double payment.
function doubleBooked() {
  const seen = new Set();
  const clashes = new Map();
  for (const row of state.sheet.rows) {
    if (!row.promoter_id) continue;
    for (const [ymd, value] of Object.entries(row.attendance)) {
      if (!value) continue;
      const key = `${row.promoter_id}|${ymd}`;
      if (seen.has(key)) clashes.set(row.name, (clashes.get(row.name) || new Set()).add(ymd));
      seen.add(key);
    }
  }
  if (!clashes.size) return null;
  const who = [...clashes].map(([name, dates]) => `${name} on ${[...dates].sort().map(shortDate).join(', ')}`);
  return h('p', { class: 'notice caution' }, icon('triangle-exclamation'), h('span', {}, h('strong', {}, 'Marked more than once on the same day: '), `${who.join('; ')}. Check they aren't being paid twice.`));
}

const positionName = (id) => state.sheet.lookups.positions.find((position) => position.id === id)?.name
  || state.sheet.rows.find((row) => row.position_id === id)?.position || 'Position';

// ---- Columns --------------------------------------------------------------

// Columns before and after the dates. `edit` is 'text', 'money' or 'pick'.
function columnsOf(sheet) {
  const allowances = [...new Set([...(sheet.job.allowances || []).map((rule) => rule.name), ...sheet.rows.flatMap((row) => Object.keys(row.allowances))])];
  const some = (pick) => sheet.rows.some((row) => pick(row) !== 0);
  const inAllowances = { group: 'Dynamic Allowances' };

  return {
    left: [
      { id: 'no', label: 'Item #', text: (row) => row.no || 'New', class: 'item' },
      { id: 'location', label: 'Location', edit: 'text', text: (row) => row.location, set: (row, value) => { row.location = value; } },
      { id: 'position', label: 'Position', edit: 'pick', text: (row) => row.position, missing: 'Choose position', options: positionOptions, set: pickPosition },
      { id: 'name', label: 'Promoter', edit: 'pick', class: 'pin-left', text: (row) => row.name, missing: 'Choose promoter', options: promoterOptions, set: pickPromoter },
      { id: 'bank', label: 'Bank Name', text: (row) => row.bank.name },
      { id: 'branch', label: 'Bank Branch', text: (row) => row.bank.branch },
      { id: 'account', label: 'Account No.', text: (row) => row.bank.account },
    ],
    right: [
      { id: 'days', label: 'Total\nDays', count: (row) => row.days },
      { id: 'attendance', label: 'Attendance\nAmount', money: (row) => row.attendance_amount, class: 'good' },
      { id: 'base', label: 'Base\nAmount', edit: 'money', money: (row) => row.base, class: 'good strong', set: (row, value) => { row.base = value; } },
      ...allowances.map((name) => ({ id: `allowance:${name}`, label: name, ...inAllowances, edit: 'money', money: (row) => num(row.allowances[name]), set: (row, value) => { row.allowances[name] = value; } })),
      some((row) => row.food) && { id: 'food', label: 'Food', ...inAllowances, money: (row) => row.food },
      some((row) => row.accommodation) && { id: 'accommodation', label: 'Accommodation', ...inAllowances, money: (row) => row.accommodation },
      { id: 'expenses', label: 'Expenses', edit: 'money', money: (row) => row.expenses, set: (row, value) => { row.expenses = value; } },
      { id: 'hold', label: 'Hold For\nWeeks', edit: 'money', money: (row) => row.hold, set: (row, value) => { row.hold = value; } },
      { id: 'net', label: 'Net\nAmount', money: (row) => row.net, class: 'pin-right strong' },
      { id: 'coordinator', label: 'Coordinator', edit: 'pick', text: (row) => row.coordinator, options: coordinatorOptions, set: pickCoordinator },
      { id: 'coordination', label: 'Coordination\nFee', edit: 'money', money: (row) => row.coordination, set: (row, value) => { row.coordination = value; } },
      { id: 'coordinator_bank', label: 'Coordinator\nBank Details', text: (row) => row.coordinator_bank, class: 'quiet' },
    ].filter(Boolean),
  };
}

const matches = (text, ...values) => text.toLowerCase().split(/\s+/).filter(Boolean).every((word) => values.join(' ').toLowerCase().includes(word));

function promoterOptions(text) {
  const { lookups, rows } = state.sheet;
  return lookups.promoters.filter((promoter) => matches(text, promoter.name, promoter.code)).slice(0, 60).map((promoter) => ({
    label: promoter.name,
    note: [promoter.code, rows.some((row) => row.promoter_id === promoter.id) && 'already on this sheet'].filter(Boolean).join(', '),
    value: promoter,
  }));
}

function positionOptions(text) {
  const { lookups, rates } = state.sheet;
  return lookups.positions.filter((position) => matches(text, position.name)).map((position) => ({
    label: position.name,
    note: rates[position.id] == null ? 'No day rate' : `Rs. ${money.format(rates[position.id])} a day`,
    value: position,
  }));
}

function coordinatorOptions(text) {
  const none = { label: 'No coordinator', value: null };
  const found = state.sheet.lookups.coordinators.filter((coordinator) => matches(text, coordinator.name)).map((coordinator) => ({ label: coordinator.name, value: coordinator }));
  return matches(text, none.label) ? [none, ...found] : found;
}

function pickPromoter(row, promoter) {
  row.promoter_id = promoter.id;
  row.name = promoter.name;
  row.bank = promoter.bank;
  if (!row.position_id && promoter.position_id) pickPosition(row, { id: promoter.position_id, name: positionName(promoter.position_id) });
}

function pickPosition(row, position) {
  row.position_id = position.id;
  row.position = position.name;
  recalculate(row);
}

function pickCoordinator(row, coordinator) {
  row.coordinator_id = coordinator?.id ?? null;
  row.coordinator = coordinator?.name ?? null;
  row.coordinator_bank = coordinator?.bank ?? '';
  row.coordination = coordinator ? round2(state.sheet.job.coordinator_fee * row.days) : 0;
}

// ---- Drawing --------------------------------------------------------------

function renderSheet() {
  const { sheet } = state;
  const locked = lockedReason(sheet);
  fill($('main'),
    h('div', { class: 'sheet-head' },
      button('arrow-left', 'Back', () => showView('sheets'), { class: 'button back no-print' }),
      h('div', { id: 'sheet-title', class: 'title' }),
      h('dl', { id: 'sheet-sum', class: 'sum' })),
    locked && h('p', { class: 'notice lock no-print' }, icon('lock'), h('span', {}, locked)),
    sheet.decline_reason && h('p', { class: 'notice bad' }, icon('triangle-exclamation'), h('span', {}, h('strong', {}, 'Declined: '), sheet.decline_reason)),
    h('p', { id: 'sheet-error', class: 'notice bad', role: 'alert', hidden: true }),
    h('div', { id: 'grid', class: 'grid-wrap' }),
    h('div', { id: 'sheet-notes' }));

  const grid = $('grid');
  if (sheet.editable) {
    grid.addEventListener('pointerdown', paintStart);
    grid.addEventListener('click', gridClick);
  }
  grid.addEventListener('keydown', gridKey);
  grid.addEventListener('scroll', hidePicker);
  drawGrid();
}

function lockedReason(sheet) {
  if (sheet.editable) return null;
  if (sheet.status === 'complete') return 'This sheet has been submitted and is waiting for approval, so it can’t be changed.';
  if (sheet.status === 'approve') return 'This sheet is approved, so it can’t be changed.';
  if (sheet.status === 'paid') return 'This sheet is paid, so it can’t be changed.';
  return state.user.can.edit ? 'This sheet’s job is completed, so it can’t be changed.' : 'Your account can view this sheet but not change it.';
}

// Draws the whole grid. Needed when its rows or columns change; patchRow() covers the rest.
function drawGrid() {
  const { sheet } = state;
  finishCell();
  sheet.columns = columnsOf(sheet);
  const { left, right } = sheet.columns;
  const { dates } = sheet;
  const inGroup = right.filter((column) => column.group);
  const firstInGroup = right.find((column) => column.group);
  const deep = dates.length > 0 || inGroup.length > 0;

  const head = (column) => h('th', { scope: 'col', class: [column.class, blankCell(column) && 'blank'].filter(Boolean).join(' '), rowspan: deep && !column.group ? 2 : null }, label(column.label));
  const dateHead = (ymd) => {
    const text = dateText(ymd, { month: 'short', day: '2-digit' }).split(' ').reverse().join(' ');
    const weekend = [0, 6].includes(toDate(ymd).getDay()) ? 'weekend' : null;
    return h('th', { scope: 'col', class: weekend, title: dateText(ymd, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) },
      sheet.editable ? h('button', { type: 'button', 'data-column': ymd, 'aria-label': `Mark everyone on ${longDate(ymd)}` }, text) : text);
  };

  const width = left.length + dates.length + right.length + (sheet.editable ? 1 : 0);
  fill($('grid'), h('table', { class: 'grid' },
    h('thead', {},
      h('tr', {},
        left.map(head),
        dates.length > 0 && h('th', { scope: 'colgroup', colspan: dates.length }, 'Daily Attendance'),
        right.map((column) => (!column.group ? head(column) : column === firstInGroup && h('th', { scope: 'colgroup', colspan: inGroup.length }, column.group))),
        sheet.editable && h('th', { class: 'no-print', rowspan: deep ? 2 : null }, h('span', { class: 'sr' }, 'Remove'))),
      deep && h('tr', {}, dates.map(dateHead), inGroup.map(head))),
    h('tbody', {}, sheet.rows.length ? sheet.rows.map(rowNode) : h('tr', {}, h('td', { class: 'none', colspan: width },
      sheet.editable ? ['No rows yet. Click ', h('strong', {}, 'Add Row'), ' to begin.'] : 'No rows on this sheet.'))),
    h('tfoot', { id: 'grid-total' })));
  drawTotals();
}

// A column with nothing in it is left out of PDFs.
const blankCell = (column) => !column.money && !column.count && state.sheet.rows.every((row) => !column.text(row));

function rowNode(row) {
  const { sheet } = state;
  const { left, right } = sheet.columns;

  const cell = (column) => {
    const value = column.money ? money.format(column.money(row)) : column.count ? short.format(column.count(row)) : column.text(row) || '';
    const missing = !value && column.missing && sheet.editable;
    const classes = [column.class, column.money && 'amount', column.count && 'count', column.money && column.money(row) === 0 && 'zero', missing && 'missing', blankCell(column) && 'blank'].filter(Boolean).join(' ');
    if (!sheet.editable || !column.edit) return h('td', { class: classes }, value || (column.missing ? '—' : ''));
    const heading = column.label.replace('\n', ' ');
    return h('td', { class: `${classes} editable` }, h('button', {
      type: 'button', class: 'cell', 'data-row': row.key, 'data-field': column.id, 'aria-label': `${heading}, ${row.name || 'new row'}: ${value || 'empty'}`,
    }, missing ? column.missing : value));
  };

  const day = (ymd, index) => {
    const value = num(row.attendance[ymd]);
    const mark = value === 0 ? 'A' : value === 1 ? 'P' : short.format(value); // some sheets count a day more than once
    const present = value > 0 ? 'att present' : 'att';
    if (!sheet.editable) return h('td', { class: present }, mark);
    return h('td', { class: present }, h('button', {
      type: 'button', class: 'day', 'data-row': row.key, 'data-date': ymd, 'aria-pressed': String(value > 0),
      'aria-label': `${row.name || 'New row'}, ${longDate(ymd)}`,
      tabindex: index === 0 ? 0 : -1, // Tab skips along the row; arrow keys move between days
    }, mark));
  };

  return h('tr', { 'data-key': row.key },
    left.map(cell), sheet.dates.map(day), right.map(cell),
    sheet.editable && h('td', { class: 'no-print' }, h('button', { type: 'button', class: 'remove', 'data-remove': row.key, title: 'Remove row', 'aria-label': `Remove ${row.name || 'new row'}` }, icon('trash'))));
}

// Updates a row's cells in place. Replacing them would lose the focus, or a click that has only half happened.
function patchRow(row) {
  const line = $('grid').querySelector(`tr[data-key="${row.key}"]`);
  const fresh = rowNode(row);
  [...line.children].forEach((cell, index) => {
    const next = fresh.children[index];
    if (cell.isEqualNode(next) || cell.querySelector('input')) return;
    cell.className = next.className;
    const [from, to] = [next.firstElementChild, cell.firstElementChild];
    if (from && to) {
      for (const { name, value } of from.attributes) to.setAttribute(name, value);
      to.replaceChildren(...from.childNodes);
    } else {
      cell.replaceChildren(...next.childNodes);
    }
  });
}

const drawn = new WeakMap(); // row => what it showed when last drawn, so only rows that changed are drawn again

function drawTotals() {
  const { sheet } = state;
  updateTotals();
  const { left, right } = sheet.columns;
  const blanks = [...left, ...right].map(blankCell).join();
  for (const row of sheet.rows) {
    const shown = blanks + JSON.stringify(row);
    if (drawn.get(row) !== shown) patchRow(row);
    drawn.set(row, shown);
  }
  const { rows } = sheet;

  const total = (column) => {
    const classes = [column.class, column.money && 'amount', column.count && 'count', blankCell(column) && 'blank'].filter(Boolean).join(' ');
    if (column.money) return h('td', { class: classes }, money.format(sumOf(rows, column.money)));
    if (column.count) return h('td', { class: classes }, short.format(sumOf(rows, column.count)));
    return h('td', { class: classes }, column.id === 'name' ? 'Total' : '');
  };
  fill($('grid-total'), rows.length > 0 && h('tr', {},
    left.map(total),
    sheet.dates.map((ymd) => h('td', { class: 'count' }, short.format(sumOf(rows, (row) => (num(row.attendance[ymd]) > 0 ? 1 : 0))))),
    right.map(total),
    sheet.editable && h('td', { class: 'no-print' })));

  drawHead();
  fill($('sheet-notes'), doubleBooked(), sheet.notes && h('p', { class: 'notice' }, h('span', {}, h('strong', {}, 'Notes: '), sheet.notes)));
}

function drawHead() {
  const { sheet } = state;
  const { job } = sheet;
  const about = [job.name, job.client, job.number].filter(Boolean).join('  ·  ');
  const people = [['Officer', sheet.officer], ['Reporter', sheet.reporter], ['Created by', sheet.created_by]].filter(([, name]) => name).map(([role, name]) => `${role}: ${name}`).join('   ');
  const sum = [['Net', sheet.net], sheet.coordination > 0 && ['Coordination', sheet.coordination]].filter(Boolean);

  fill($('sheet-title'),
    h('div', {}, h('h1', {}, sheet.sheet_no || 'New Salary Sheet'), badge(sheet.status), sheet.dirty && h('span', { class: 'unsaved no-print' }, sheet.saving ? 'Saving…' : 'Unsaved changes')),
    h('p', {}, [about, period(sheet.dates[0], sheet.dates.at(-1)), sheet.location].filter(Boolean).join('  ·  ')),
    people && h('p', {}, people));
  fill($('sheet-sum'),
    sum.length > 1 && sum.map(([name, amount]) => h('div', {}, h('dt', {}, name), h('dd', {}, money.format(amount)))),
    h('div', { class: 'payout' }, h('dt', {}, 'Total Payout'), h('dd', {}, `Rs. ${money.format(sheet.payout)}`)));

  setStatus(sheet.saving ? 'Saving…' : sheet.dirty ? 'Unsaved changes' : sheet.editable ? 'Ready' : 'Locked');
  $('status-right').textContent = [plural(sheet.rows.length, 'row'), plural(sumOf(sheet.rows, (row) => row.days), 'day'), `Net Rs. ${money.format(sheet.net)}`].join('   ');
}

// After any edit.
function changed() {
  state.sheet.dirty = true;
  showSheetError(null);
  drawTotals();
}

function showSheetError(message) {
  $('sheet-error').hidden = !message;
  fill($('sheet-error'), message && [icon('triangle-exclamation'), h('span', {}, message)]);
}

// ---- Marking days ---------------------------------------------------------

const rowOf = (node) => state.sheet.rows.find((row) => row.key === node.dataset.row);

function setWorked(row, ymd, worked) {
  if ((num(row.attendance[ymd]) > 0) === worked) return false;
  row.attendance[ymd] = worked ? 1 : 0;
  recalculate(row);
  return true;
}

// Press a day to switch it, or drag across days to mark or clear them all.
function paintStart(event) {
  const day = event.target.closest('.day');
  if (!day || event.button !== 0) return;
  const worked = day.getAttribute('aria-pressed') !== 'true';
  const paint = (target) => {
    if (target && setWorked(rowOf(target), target.dataset.date, worked)) changed();
  };
  const move = (moving) => paint(document.elementFromPoint(moving.clientX, moving.clientY)?.closest('#grid .day'));
  const stop = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', stop);
    window.removeEventListener('pointercancel', stop);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', stop);
  window.addEventListener('pointercancel', stop);
  finishCell();
  day.focus({ preventScroll: true });
  event.preventDefault();
  paint(day);
}

function gridClick(event) {
  const target = event.target.closest('button');
  if (!target) return;
  const { column, remove } = target.dataset;
  if (column) {
    const { rows } = state.sheet;
    const worked = rows.some((row) => !num(row.attendance[column])); // everyone on, or if already so, everyone off
    for (const row of rows) setWorked(row, column, worked);
    changed();
  } else if (remove) {
    removeRow(state.sheet.rows.find((row) => row.key === remove));
  } else if (target.matches('.cell')) {
    openCell(target);
  } else if (target.matches('.day') && event.detail === 0) { // Space or Enter; the mouse is handled by paintStart
    if (setWorked(rowOf(target), target.dataset.date, target.getAttribute('aria-pressed') !== 'true')) changed();
  }
}

const cellsIn = (line) => [...line.querySelectorAll('.cell, .day')];

function gridKey(event) {
  const target = event.target.closest('.cell, .day');
  if (!target) return;
  const step = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[event.key];
  if (step) {
    event.preventDefault();
    const lines = [...$('grid').querySelectorAll('tbody tr')].map(cellsIn);
    const y = lines.findIndex((line) => line.includes(target));
    lines[y + step[0]]?.[lines[y].indexOf(target) + step[1]]?.focus();
  } else if (target.matches('.cell') && event.key.length === 1 && event.key !== ' ' && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault();
    openCell(target, event.key); // start typing to replace what's there
  }
}

// ---- Editing a cell -------------------------------------------------------

let openedCell = null; // { finish, picker }

const finishCell = () => openedCell?.finish(true);
const hidePicker = () => { if (openedCell?.picker?.isOpen()) openedCell.picker.place(); };

function openCell(target, typed) {
  finishCell();
  const row = rowOf(target);
  const column = [...state.sheet.columns.left, ...state.sheet.columns.right].find(({ id }) => id === target.dataset.field);
  const cell = target.parentElement;
  const before = column.edit === 'money' ? column.money(row) : column.text(row) || '';
  const start = column.edit === 'money' ? (before ? String(before) : '') : before;
  let picker = null;
  let input;

  // step moves on to the next (1) or previous (-1) cell; 0 stays on this one.
  const finish = (keep, step) => {
    if (openedCell?.input !== input) return;
    openedCell = null;
    if (picker?.isOpen()) picker.list.hidePopover();
    cell.replaceChildren(target);
    if (keep && !picker) keepTyped();
    if (step != null) moveFrom(target, step);
  };
  const keepTyped = () => {
    let value = input.value.trim();
    if (column.edit === 'money') {
      value = parseAmount(value);
      if (value === null) { toast(`“${input.value}” isn't an amount, so it wasn't changed.`); return; }
    }
    if (value === before) return;
    column.set(row, value);
    changed();
  };
  const keys = (event) => {
    if (event.key === 'Enter') { event.preventDefault(); finish(true, 0); }
    if (event.key === 'Escape') { event.stopPropagation(); finish(false, 0); }
    if (event.key === 'Tab') {
      event.preventDefault();
      const step = event.shiftKey ? -1 : 1;
      if (picker && input.value.trim() !== start) picker.choose();
      if (openedCell) finish(true, step);
      else moveFrom(target, step); // choosing closed the cell
    }
  };

  if (column.edit === 'pick') {
    picker = combo({
      label: column.label,
      value: start,
      find: (text) => column.options(text === start ? '' : text),
      onpick: ({ value }) => {
        finish(false, 0);
        column.set(row, value);
        changed();
      },
      onkeydown: keys,
    });
    input = picker.input;
  } else {
    input = h('input', { type: 'text', inputmode: column.edit === 'money' ? 'decimal' : null, maxlength: 255, spellcheck: 'false', 'aria-label': column.label.replace('\n', ' '), value: start, onkeydown: keys });
  }
  input.classList.add('cell-input');
  if (column.edit === 'money') input.classList.add('amount');
  input.style.minWidth = `${Math.max(cell.clientWidth, picker ? 160 : 80)}px`; // so the column doesn't jump
  input.addEventListener('blur', () => finish(true));

  openedCell = { input, finish, picker };
  cell.replaceChildren(input, ...(picker ? [picker.list] : []));
  input.focus();
  input.select();
  if (typed != null) {
    input.value = typed;
    input.dispatchEvent(new Event('input'));
  }
}

function moveFrom(target, step) {
  if (step === 0) { target.focus({ preventScroll: true }); return; }
  const cells = [...$('grid').querySelectorAll('.cell')];
  const next = cells[cells.indexOf(target) + step];
  if (!next) { target.focus(); return; }
  next.focus();
  openCell(next);
}

// ---- Rows -----------------------------------------------------------------

function addRow() {
  const { sheet } = state;
  const { job } = sheet;
  const row = {
    key: `new-${sheet.nextKey++}`, id: null, no: null,
    promoter_id: null, name: null, bank: {},
    position_id: null, position: null,
    location: sheet.location || job.location || '',
    attendance: Object.fromEntries(sheet.dates.map((ymd) => [ymd, 0])), days: 0,
    attendance_amount: 0, base: 0, food: 0, accommodation: 0,
    allowances: Object.fromEntries(job.allowances.map((rule) => [rule.name, rule.per_day ? 0 : rule.amount])),
    expenses: job.expenses, hold: job.hold,
    coordinator_id: null, coordinator: null, coordinator_bank: '', coordination: 0,
  };
  finishCell();
  sheet.rows.push(row);
  drawGrid();
  changed();
  const cell = $('grid').querySelector(`.cell[data-row="${row.key}"][data-field="name"]`);
  cell.scrollIntoView({ block: 'nearest' });
  openCell(cell);
}

function removeRow(row) {
  const { sheet } = state;
  const index = sheet.rows.indexOf(row);
  sheet.rows.splice(index, 1);
  drawGrid();
  changed();
  toast(`Removed ${row.name || 'the row'}`, {
    label: 'Undo',
    run: () => {
      if (state.sheet !== sheet) return;
      sheet.rows.splice(index, 0, row);
      drawGrid();
      changed();
    },
  });
}

// ---- Saving ---------------------------------------------------------------

// Returns a message when the sheet isn't ready to save.
function sheetProblem(submit) {
  const { sheet } = state;
  if (!sheet.rows.length && (submit || !sheet.id)) return 'Add at least one row first.';
  const unnamed = sheet.rows.findIndex((row) => !row.promoter_id);
  if (unnamed >= 0) return `Choose a promoter for row ${unnamed + 1}, or remove it.`;
  const noPosition = sheet.rows.find((row) => !row.position_id);
  if (noPosition) return `Choose a position for ${noPosition.name}.`;
  return null;
}

async function saveSheet({ submit = false, reporter = null } = {}) {
  const { sheet } = state;
  if (!sheet?.editable || sheet.saving || $('dialog').open) return;
  finishCell();
  if (!sheet.dirty && !submit) { toast('Everything is already saved.'); return; }
  const problem = sheetProblem(submit);
  showSheetError(problem);
  if (problem) return;

  sheet.saving = true;
  $('main').inert = true;
  drawHead();
  const reply = await window.desk.saveSheet(sheet.id, {
    ...(sheet.id ? { revision: sheet.revision } : { job_id: sheet.job.id }),
    submit,
    reporter_id: reporter,
    location: sheet.location,
    start_date: sheet.start_date || null,
    end_date: sheet.end_date || null,
    notes: sheet.notes,
    rates: Object.fromEntries(Object.entries(sheet.rates).filter(([id, rate]) => rate !== sheet.savedRates[id])),
    allowance_rules: sheet.allowanceRules,
    rows: sheet.rows.map((row) => ({
      id: row.id,
      promoter_id: row.promoter_id,
      position_id: row.position_id,
      coordinator_id: row.coordinator_id,
      location: row.location,
      attendance: Object.fromEntries(sheet.dates.map((ymd) => [ymd, num(row.attendance[ymd])])),
      allowances: Object.fromEntries(Object.entries(row.allowances).map(([name, amount]) => [name, num(amount)])),
      base: row.base,
      expenses: row.expenses,
      hold: row.hold,
      coordination: row.coordination,
    })),
  });
  sheet.saving = false;
  $('main').inert = false;

  if (!reply.ok) {
    drawHead();
    if (reply.code === 'signed-out') showSignIn(reply.message, { keepSheet: true });
    else showSheetError(reply.code === 'offline' ? `${reply.message} Your changes are still here, so you can try saving again.` : reply.message);
    return;
  }

  const { sheet: saved, warning } = reply.data;
  const done = `${saved.sheet_no} ${submit ? 'submitted for approval' : 'saved'}`;
  const nobody = submit && !reporter && !sheet.job.reporter_id; // they chose not to email anyone
  const { scrollLeft, scrollTop } = $('grid');
  showSheet(fromServer(saved, sheet.lookups));
  Object.assign($('grid'), { scrollLeft, scrollTop });
  toast(nobody ? `${done}. No email was sent.` : warning ? `${done}. ${warning}` : done);
}

// ---- Exporting ------------------------------------------------------------

async function exportFile(request) {
  const file = await ask(request);
  if (file) toast(`Saved ${file.split(/[\\/]/).pop()}`, { label: 'Show File', run: () => window.desk.showFile(file) });
}

function canExport() {
  const { sheet } = state;
  if (!sheet) toast('Open a salary sheet first.');
  else if (sheet.dirty) toast('Save your changes first.');
  return Boolean(sheet && !sheet.dirty);
}

function saveExcel() {
  if (canExport()) exportFile(window.desk.saveExcel(state.sheet.id, state.sheet.sheet_no));
}

function savePdf() {
  if (!canExport()) return;
  const pageWidth = 1030; // A4 landscape inside its margins, in CSS pixels
  const cells = [...($('grid').querySelector('tbody tr')?.children || [])].filter((cell) => !cell.matches('.blank, .no-print'));
  const width = sumOf(cells, (cell) => cell.offsetWidth);
  document.documentElement.style.setProperty('--print-zoom', Math.min(1, pageWidth / Math.max(width, 1)).toFixed(3));
  exportFile(window.desk.savePdf(state.sheet.sheet_no));
}
