'use strict';

// The Event tab's lists. Each column is [heading, value(row), draw(row)]; draw is only for more than plain text.

const strong = (pick) => (row) => h('strong', {}, pick(row));
const statusColumn = ['Status', (row) => statusLabel(row.status), (row) => badge(row.status)];

const LISTS = {
  brands: {
    label: 'Brands', one: 'Brand', icon: 'tag',
    columns: [['Brand Name', (r) => r.name, strong((r) => r.name)], ['Short Code', (r) => r.code], ['Email', (r) => r.email], ['Phone', (r) => r.phone], ['Company', (r) => r.company], ['Contact Person', (r) => r.contact], statusColumn],
  },
  reporters: {
    label: 'Reporters', one: 'Reporter', icon: 'microphone',
    columns: [['Full Name', (r) => r.name, strong((r) => r.name)], ['Email Address', (r) => r.email]],
  },
  officers: {
    label: 'Officers', one: 'Officer', icon: 'user-tie',
    columns: [['Full Name', (r) => r.name, strong((r) => r.name)], ['Email Address', (r) => r.email]],
  },
  coordinators: {
    label: 'Coordinators', one: 'Coordinator', icon: 'headset',
    columns: [['ID', (r) => r.code], ['Coordinator Name', (r) => r.name, strong((r) => r.name)], ['NIC No.', (r) => r.nic], ['Phone', (r) => r.phone], ['Bank Name', (r) => r.bank], ['Account No.', (r) => r.account], statusColumn],
  },
  promoters: {
    label: 'Promoters', one: 'Promoter', icon: 'person-walking',
    columns: [['ID', (r) => r.code], ['Full Name', (r) => r.name, strong((r) => r.name)], ['Position', (r) => r.position], ['NIC No.', (r) => r.nic], ['Phone', (r) => r.phone], ['Bank Name', (r) => r.bank], ['Account No.', (r) => r.account], statusColumn],
  },
  positions: {
    label: 'Positions', one: 'Position', icon: 'list-ul',
    columns: [['Position', (r) => r.name, strong((r) => r.name)], ['Description', (r) => r.description], statusColumn],
  },
  jobs: {
    label: 'Jobs', one: 'Job', icon: 'briefcase', filter: true,
    columns: [['Job Ref', (r) => r.number, (r) => h('span', { class: 'ref' }, r.number)], ['Job Name', (r) => r.name, strong((r) => r.name)], ['Client (Brand)', (r) => r.client], ['Officer', (r) => r.officer], ['Reporter', (r) => r.reporter], statusColumn, ['Start Date', (r) => (r.start_date ? longDate(r.start_date) : null), (r) => h('span', { class: 'nowrap' }, longDate(r.start_date))]],
  },
  sheets: {
    label: 'Salary Sheets', one: 'Salary Sheet', icon: 'table-cells', filter: true,
    columns: [
      ['Sheet No.', (r) => r.sheet_no, (r) => h('button', { type: 'button', class: 'ref link' }, r.sheet_no)],
      ['Location', (r) => r.location],
      ['Date Range', (r) => period(r.start_date || r.first_day, r.end_date || r.last_day)],
      ['Rows', (r) => String(r.rows_count)],
      ['Total Payout', (r) => `Rs. ${money.format(r.payout)}`, (r) => h('strong', {}, `Rs. ${money.format(r.payout)}`)],
      statusColumn,
    ],
    group: (r) => ({ key: r.job.id, name: r.job.name || r.job.number || 'No Job Linked', note: r.job.name ? [r.job.client, r.job.number].filter(Boolean).join(', ') : r.job.client }),
  },
};

async function showView(view) {
  if (!(await leaveSheet())) return;
  closeSheet();
  if (view !== state.view) state.rows = [];
  state.view = view;
  renderRibbon();
  $('status-right').textContent = '';
  fill($('main'), h('p', { class: 'message' }, 'Loading…'));
  await loadView();
}

async function loadView() {
  const { view } = state;
  const turn = ++state.turn;
  setStatus('Loading…');
  const rows = await ask(view === 'sheets' ? window.desk.sheets() : window.desk.list(view), (error) => {
    if (turn !== state.turn) return;
    fill($('main'), h('div', { class: 'message' }, h('p', {}, error.message), button('rotate', 'Try Again', loadView)));
    setStatus(error.message);
  });
  if (!rows || turn !== state.turn) return;
  state.rows = rows;
  renderList();
}

function renderList() {
  const { view, rows } = state;
  const list = LISTS[view];
  const typing = document.activeElement?.id === 'search';
  const canAdd = view === 'sheets' ? state.user.can.create : state.user.lists[view].create;

  const statuses = list.filter ? Object.keys(STATUS).filter((status) => rows.some((row) => row.status === status)) : [];
  if (!statuses.includes(state.filter[view])) state.filter[view] = '';

  const body = h('tbody');
  const draw = () => {
    const found = matchingRows();
    fill(body, found.length ? tableRows(list, found) : h('tr', {}, h('td', { class: 'none', colspan: list.columns.length + 1 },
      rows.length ? `No ${list.label.toLowerCase()} match.` : `No ${list.label.toLowerCase()} yet.`)));
    setStatus(found.length === rows.length ? plural(rows.length, list.one.toLowerCase()) : `${found.length} of ${plural(rows.length, list.one.toLowerCase())}`);
  };

  fill($('main'),
    h('div', { class: 'list-tools' },
      h('label', { class: 'search' }, icon('magnifying-glass'), h('input', {
        id: 'search', type: 'text', placeholder: `Search ${list.label.toLowerCase()}…`, 'aria-label': `Search ${list.label.toLowerCase()}`, spellcheck: 'false',
        value: state.search[view] || '', oninput: (event) => { state.search[view] = event.target.value; draw(); },
      })),
      statuses.length > 1 && h('select', { id: 'filter', 'aria-label': 'Status', onchange: (event) => { state.filter[view] = event.target.value; draw(); } },
        h('option', { value: '' }, `All statuses (${rows.length})`),
        statuses.map((status) => h('option', { value: status, selected: state.filter[view] === status }, `${statusLabel(status)} (${rows.filter((row) => row.status === status).length})`))),
      canAdd && button('plus', `New ${list.one}`, () => (view === 'sheets' ? newSheet() : ask(window.desk.openForm(view, null))), { class: 'button primary push' })),
    h('div', { class: 'list-wrap' }, h('table', { class: 'list' },
      h('thead', {}, h('tr', {}, list.columns.map(([heading]) => h('th', { scope: 'col' }, heading)), h('th', { scope: 'col', class: 'actions' }, 'Actions'))),
      body)));
  draw();
  if (typing) $('search').focus();
}

function matchingRows() {
  const { view, rows } = state;
  const { columns, group } = LISTS[view];
  const words = (state.search[view] || '').toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    if (state.filter[view] && row.status !== state.filter[view]) return false;
    const { name, note } = group ? group(row) : {};
    const text = [name, note, ...columns.map(([, value]) => value(row))].join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

function tableRows(list, rows) {
  const { view } = state;
  const isSheets = view === 'sheets';
  const canEdit = isSheets || state.user.lists[view].edit;
  const open = (row) => (isSheets ? openSheet(row.id) : ask(window.desk.openForm(view, row.id)));

  const line = (row) => h('tr', { class: isSheets ? 'opens' : null, onclick: isSheets ? () => open(row) : null },
    list.columns.map(([, value, draw]) => h('td', {}, (draw ? value(row) && draw(row) : value(row)) || '—')),
    h('td', { class: 'actions' }, canEdit && h('button', {
      type: 'button', class: 'icon-button', title: isSheets ? 'Open sheet' : 'Edit', 'aria-label': `${isSheets ? 'Open' : 'Edit'} ${isSheets ? row.sheet_no : row.name}`,
      onclick: isSheets ? null : () => open(row),
    }, icon(isSheets ? 'table-cells' : 'pencil'))));

  if (!list.group) return rows.map(line);

  const groups = new Map(); // newest sheet first, so jobs end up newest first too
  for (const row of rows) {
    const { key, name, note } = list.group(row);
    if (!groups.has(key)) groups.set(key, { name, note, rows: [] });
    groups.get(key).rows.push(row);
  }
  return [...groups.values()].map(({ name, note, rows: inGroup }) => [
    h('tr', { class: 'group' }, h('th', { scope: 'rowgroup', colspan: list.columns.length + 1 }, icon('briefcase'), name, note && h('span', {}, ` (${note})`), h('small', {}, plural(inGroup.length, 'sheet')))),
    inGroup.map(line),
  ]);
}
