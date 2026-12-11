'use strict';

// The boxes a salary sheet opens: new sheet, dates, setup and finish.

const field = (text, input) => h('label', { class: 'field' }, h('span', {}, text), input);
const dateInput = (value) => h('input', { type: 'date', value });

function periodProblem(start, end) {
  if (!start && !end) return null;
  if (!start || !end) return 'Choose both a first and a last day, or leave both empty.';
  if (end < start) return 'The last day is before the first day.';
  return daysBetween(start, end).length ? null : `A sheet can have ${MAX_DAYS} dates at most.`;
}

// ---- New sheet ------------------------------------------------------------

async function newSheet() {
  if (!(await leaveSheet())) return;
  let job = null;

  const location = h('input', { type: 'text', maxlength: 255 });
  const start = dateInput('');
  const end = dateInput('');
  const search = combo({
    label: 'Job',
    placeholder: 'Search by job name, number or brand',
    find: async (text) => ((await ask(window.desk.jobs(text))) || []).map((found) => ({
      label: found.name || found.number,
      note: [found.client, found.number].filter(Boolean).join(', '),
      value: found.id,
    })),
    onpick: async (option, input) => {
      input.value = option.label;
      const found = await ask(window.desk.job(option.value));
      if (!found || input.value !== option.label) return; // they've typed something else since
      job = found;
      location.value ||= job.location || '';
      if (!start.value && !end.value && job.start_date && job.end_date) {
        start.value = job.start_date;
        end.value = job.end_date;
      }
    },
  });
  search.input.addEventListener('input', () => { job = null; });

  const sure = await openDialog({
    icon: 'table-cells',
    title: 'New Salary Sheet',
    body: [
      field('Job', h('div', {}, search.input, search.list)),
      field('Location', location),
      h('div', { class: 'pair' }, field('Start Date', start), field('End Date', end)),
      h('p', { class: 'hint' }, 'Leave the dates empty for a flat fee, or add single dates later with Add Dates.'),
    ],
    confirm: 'Create Sheet',
    check: () => (job ? periodProblem(start.value, end.value) : 'Choose a job first.'),
  });
  if (!sure) return;

  const lookups = await ask(window.desk.lookups());
  if (!lookups) return;
  state.turn += 1;
  closeSheet();
  state.view = 'sheets';
  showSheet(blankSheet(job, lookups, { location: location.value.trim(), start_date: start.value, end_date: end.value }));
}

// ---- Dates ----------------------------------------------------------------

async function datesDialog() {
  const { sheet } = state;
  finishCell();
  let dates = [...sheet.dates];

  const first = dateInput('');
  const last = dateInput('');
  const chips = h('div', { class: 'chips' });
  const note = h('p', { class: 'hint caution', role: 'status' });
  const marks = (ymd) => sheet.rows.filter((row) => num(row.attendance[ymd]) > 0).length;

  const draw = () => {
    fill(chips, dates.length ? dates.map((ymd) => h('span', { class: 'chip' }, longDate(ymd), marks(ymd) > 0 && h('small', {}, `${marks(ymd)} marked`),
      h('button', { type: 'button', 'aria-label': `Remove ${longDate(ymd)}`, onclick: () => { dates = dates.filter((date) => date !== ymd); draw(); } }, icon('xmark')))) : h('span', { class: 'hint' }, 'No dates added yet'));
    const lost = sheet.dates.filter((ymd) => !dates.includes(ymd) && marks(ymd) > 0);
    note.textContent = lost.length ? `Removing ${lost.map(shortDate).join(', ')} also clears who was marked present.` : '';
  };
  // Returns a message when the dates in the boxes can't be added.
  const add = () => {
    if (!first.value && !last.value) return 'Pick a date first.';
    const problem = last.value ? periodProblem(first.value, last.value) : null;
    if (problem) return problem;
    dates = [...new Set([...dates, ...(last.value ? daysBetween(first.value, last.value) : [first.value])])].sort();
    first.value = '';
    last.value = '';
    draw();
    return null;
  };
  draw();

  const sure = await openDialog({
    icon: 'calendar-plus',
    title: 'Attendance Dates',
    body: [
      h('p', { class: 'hint' }, 'Each date becomes a column. Pick one date, or a first and last date to add every day between them.'),
      h('div', { class: 'pair add' }, field('Date', first), field('To (optional)', last), button('plus', 'Add', () => { note.textContent = add() || note.textContent; })),
      chips,
      note,
    ],
    confirm: 'Apply Dates',
    check: () => (first.value || last.value ? add() : null) || datesProblem(dates),
  });
  if (!sure || dates.join() === sheet.dates.join()) return;
  setDates(dates);
  drawGrid();
  changed();
}

// ---- Setup ----------------------------------------------------------------

async function setupDialog() {
  const { sheet } = state;
  const { can } = state.user;
  finishCell();

  // General
  const [firstDay, lastDay] = [sheet.dates[0] || '', sheet.dates.at(-1) || ''];
  const location = h('input', { type: 'text', maxlength: 255, value: sheet.location });
  const start = dateInput(firstDay);
  const end = dateInput(lastDay);
  const notes = h('textarea', { rows: 3, maxlength: 1000 }, sheet.notes);
  const general = [
    field('Job', h('input', { type: 'text', value: [sheet.job.name, sheet.job.client, sheet.job.number].filter(Boolean).join(', '), disabled: true })),
    field('Location', location),
    h('div', { class: 'pair' }, field('Start Date', start), field('End Date', end)),
    field('Notes', notes),
  ];

  // A table of rows that can be added to and removed.
  const table = (headings, list, draw, empty) => {
    const body = h('tbody');
    const redraw = () => fill(body, list.length ? list.map((entry) => draw(entry, redraw)) : h('tr', {}, h('td', { class: 'none', colspan: headings.length }, empty)));
    redraw();
    return { redraw, node: h('table', { class: 'list' }, h('thead', {}, h('tr', {}, headings.map((heading) => h('th', { scope: 'col' }, heading)))), body) };
  };
  const bind = (entry, key, props) => h('input', { type: 'text', value: entry[key], oninput: (event) => { entry[key] = event.target.value; }, ...props });

  // Allowances
  const rules = sheet.job.allowances.map((rule) => ({ ...rule, was: rule.name, amount: String(rule.amount) }));
  const locked = { disabled: !can.allowances };
  const allowances = table(['Allowance Type', 'Amount', 'Every day worked', ''], rules, (rule, redraw) => h('tr', {},
    h('td', {}, bind(rule, 'name', { 'aria-label': 'Allowance type', placeholder: 'e.g. Transport', maxlength: 255, ...locked })),
    h('td', {}, bind(rule, 'amount', { 'aria-label': 'Amount', inputmode: 'decimal', placeholder: '0.00', class: 'amount', ...locked })),
    h('td', { class: 'center' }, h('input', { type: 'checkbox', 'aria-label': 'Every day worked', checked: rule.per_day, onchange: (event) => { rule.per_day = event.target.checked; }, ...locked })),
    h('td', {}, can.allowances && h('button', { type: 'button', class: 'icon-button', 'aria-label': `Remove ${rule.name || 'allowance'}`, onclick: () => { rules.splice(rules.indexOf(rule), 1); redraw(); } }, icon('trash')))), 'No allowances yet.');

  // Position rules
  const known = [...new Set([...Object.keys(sheet.rates).map(Number), ...sheet.rows.map((row) => row.position_id).filter(Boolean)])];
  const rates = known.map((id) => ({ id, amount: sheet.rates[id] == null ? '' : String(sheet.rates[id]) }));
  const positions = table(['Position', 'Day Rate', ''], rates, (rate, redraw) => h('tr', {},
    h('td', {}, rate.fresh
      ? h('select', { 'aria-label': 'Position', onchange: (event) => { rate.id = Number(event.target.value) || null; } },
        h('option', { value: '' }, 'Choose a position'),
        sheet.lookups.positions.filter((position) => position.id === rate.id || !rates.some((other) => other.id === position.id)).map((position) => h('option', { value: position.id, selected: position.id === rate.id }, position.name)))
      : positionName(rate.id)),
    h('td', {}, bind(rate, 'amount', { 'aria-label': `Day rate${rate.id ? ` for ${positionName(rate.id)}` : ''}`, inputmode: 'decimal', placeholder: 'Not set', class: 'amount', disabled: !can.rates })),
    h('td', {}, rate.fresh && h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Remove rule', onclick: () => { rates.splice(rates.indexOf(rate), 1); redraw(); } }, icon('trash')))), 'No rules yet.');

  const panels = {
    general: ['sliders', 'General', general],
    allowances: ['coins', 'Allowances', [
      h('div', { class: 'panel-top' }, h('p', { class: 'hint' }, can.allowances ? 'These apply to every new row on this job’s sheets.' : 'Your account can’t change a job’s allowances.'),
        can.allowances && button('plus', 'Add Row', () => { rules.push({ name: '', amount: '', per_day: false }); allowances.redraw(); })),
      allowances.node,
    ]],
    positions: ['scale-balanced', 'Position Rules', [
      h('div', { class: 'panel-top' }, h('p', { class: 'hint' }, can.rates ? 'The day rate for each position on this job.' : 'Your account can’t change day rates.'),
        can.rates && button('plus', 'Add Rule', () => { rates.push({ id: null, amount: '', fresh: true }); positions.redraw(); })),
      positions.node,
    ]],
  };
  const tabs = h('div', { class: 'dialog-tabs', role: 'tablist' });
  const panel = h('div', { class: 'dialog-panel', role: 'tabpanel' });
  const show = (id) => {
    fill(tabs, Object.entries(panels).map(([key, [name, text]]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(key === id), onclick: () => show(key) }, icon(name), text)));
    fill(panel, panels[id][2]);
  };
  show('general');

  const check = () => {
    const at = (tab, message) => { show(tab); return message; };
    const dates = start.value !== firstDay || end.value !== lastDay ? periodProblem(start.value, end.value) : null;
    if (dates) return at('general', dates);
    if (rules.some((rule) => !rule.name.trim())) return at('allowances', 'Give every allowance a name, or remove it.');
    if (rules.some((rule) => parseAmount(rule.amount) === null)) return at('allowances', 'One of the allowance amounts isn’t a number.');
    if (new Set(rules.map((rule) => rule.name.trim().toLowerCase())).size < rules.length) return at('allowances', 'Two allowances have the same name.');
    if (rates.some((rate) => !rate.id)) return at('positions', 'Choose a position for every rule, or remove it.');
    if (new Set(rates.map((rate) => rate.id)).size < rates.length) return at('positions', 'Two rules are for the same position.');
    if (rates.some((rate) => parseAmount(rate.amount) === null || (rate.fresh && !rate.amount.trim()))) return at('positions', 'One of the day rates isn’t a number.');
    return null;
  };

  const sure = await openDialog({ icon: 'gear', title: 'Salary Sheet Setup', body: [tabs, panel], confirm: 'Apply', check, wide: true });
  if (!sure) return;

  let edited = location.value.trim() !== sheet.location || notes.value.trim() !== sheet.notes;
  sheet.location = location.value.trim();
  sheet.notes = notes.value.trim();

  if ((start.value !== firstDay || end.value !== lastDay) && start.value) {
    const worked = sheet.dates.filter((ymd) => sheet.rows.some((row) => num(row.attendance[ymd]) > 0)); // never drop a worked day silently
    setDates([...new Set([...daysBetween(start.value, end.value), ...worked])].sort());
    edited = true;
  }

  const next = rules.map((rule) => ({ name: rule.name.trim(), amount: parseAmount(rule.amount), per_day: rule.per_day, was: rule.was }));
  if (can.allowances && JSON.stringify(next) !== JSON.stringify(sheet.job.allowances.map(({ name, amount, per_day }) => ({ name, amount, per_day, was: name })))) {
    applyAllowances(next);
    edited = true;
  }

  for (const rate of rates) {
    const amount = parseAmount(rate.amount);
    if (!can.rates || !rate.amount.trim() || amount === sheet.rates[rate.id]) continue;
    setRate(rate.id, amount);
    edited = true;
  }

  if (!edited) return;
  drawGrid();
  changed();
}

// Changes the job's allowances, and the amounts on this sheet that still follow them.
function applyAllowances(rules) {
  const { sheet } = state;
  const owed = (rule, row) => (rule.per_day ? round2(rule.amount * row.days) : rule.amount);
  const old = new Map(sheet.job.allowances.map((rule) => [rule.name, rule]));

  for (const row of sheet.rows) {
    const amounts = Object.fromEntries(Object.entries(row.allowances).filter(([name]) => !old.has(name)));
    for (const rule of rules) {
      const before = old.get(rule.was);
      const current = num(row.allowances[rule.was]);
      // Leave amounts someone typed by hand alone.
      amounts[rule.name] = !before || current === owed(before, row) ? owed(rule, row) : current;
    }
    row.allowances = amounts;
  }
  sheet.job.allowances = rules.map(({ name, amount, per_day }) => ({ name, amount, per_day }));
  sheet.allowanceRules = sheet.job.allowances;
}

// ---- Finish ---------------------------------------------------------------

async function finishSheet() {
  const { sheet } = state;
  finishCell();
  const problem = sheetProblem(true);
  showSheetError(problem);
  if (problem) return;

  const unpaid = sheet.rows.filter((row) => row.net <= 0).map((row) => row.name);
  const reporter = h('select', {},
    !sheet.job.reporter_id && h('option', { value: '' }, 'Nobody (no email is sent)'),
    sheet.lookups.reporters.map((person) => h('option', { value: person.id, selected: person.id === sheet.job.reporter_id }, person.name)));

  const sure = await openDialog({
    icon: 'flag-checkered',
    title: `Submit ${sheet.sheet_no || 'this sheet'} for approval?`,
    body: [
      h('p', {}, `Total payout is Rs. ${money.format(sheet.payout)} for ${plural(sheet.people, 'promoter')}. The sheet is locked once it's submitted.`),
      unpaid.length > 0 && h('p', { class: 'notice caution' }, icon('triangle-exclamation'), h('span', {}, h('strong', {}, 'No pay: '), unpaid.join(', '))),
      doubleBooked(),
      field('Email this reporter for approval', reporter),
    ],
    confirm: 'Submit for Approval',
    cancel: 'Keep Editing',
  });
  if (sure) saveSheet({ submit: true, reporter: Number(reporter.value) || null });
}
