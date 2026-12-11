'use strict';

// Signing in, and everything that isn't about one list or one sheet.

// keepSheet: the session ran out with unsaved changes, so leave them on screen behind the sign-in.
async function showSignIn(message, { showServer = false, keepSheet = false } = {}) {
  state.user = null;
  state.turn += 1;
  if (!keepSheet) {
    closeSheet();
    state.rows = [];
  }
  dismissDialog?.();
  $('app').hidden = true;
  $('sign-in').hidden = false;
  $('sign-in-error').hidden = !message;
  $('sign-in-error').textContent = message || '';
  $('server-details').open = showServer;
  $('password').value = '';
  ($('email').value ? $('password') : $('email')).focus();
  $('server-url').value = (await window.desk.serverUrl()).data || '';
}

$('sign-in-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('sign-in-button').disabled = true;
  $('sign-in-button').textContent = 'Signing in…';
  const reply = await window.desk.signIn({ url: $('server-url').value, email: $('email').value, password: $('password').value });
  $('sign-in-button').disabled = false;
  $('sign-in-button').textContent = 'Sign in';
  if (reply.ok) start(reply.data);
  else showSignIn(reply.message, { showServer: reply.code !== 'signed-out' && reply.code !== 'forbidden', keepSheet: Boolean(state.sheet) });
});

async function signOut() {
  if (!(await leaveSheet())) return;
  await window.desk.signOut();
  showSignIn();
}

function start(user) {
  state.user = user;
  $('user-name').textContent = user.name;
  $('user-role').textContent = user.roles.join(', ');
  $('user-letter').textContent = user.name.slice(0, 1);
  $('password').value = '';
  $('sign-in').hidden = true;
  $('app').hidden = false;
  renderMenus();

  if (state.sheet?.user === user.email) renderRibbon(); // back from signing in again with unsaved changes
  else {
    closeSheet();
    showView('sheets');
  }
}

async function refresh() {
  const { sheet } = state;
  if (!sheet) { loadView(); return; }
  finishCell();
  if (sheet.dirty) toast('Save or discard your changes first.');
  else openSheet(sheet.id);
}

function menuAction(action) {
  if (!state.user || $('dialog').open) return;
  if (action === 'refresh') refresh();
  if (action === 'new' && state.user.can.create) newSheet();
  if (action === 'pdf') savePdf();
  if (action === 'excel') saveExcel();
  if (action === 'ribbon') setCollapsed(!$('ribbon').classList.contains('collapsed'));
  if (action === 'find') $('search')?.select();
  if (action === 'save') {
    if (state.sheet?.editable) saveSheet();
    else toast(state.sheet ? 'This sheet can’t be changed.' : 'Open a salary sheet first.');
  }
}
window.desk.onMenu(menuAction);

// Something may have been added or changed on the website.
window.desk.onWebsiteClosed(async () => {
  const { sheet } = state;
  if (!state.user) return;
  if (!sheet?.dirty) { refresh(); return; }
  const lookups = await ask(window.desk.lookups());
  if (lookups) sheet.lookups = lookups;
});

document.body.classList.toggle('mac', window.desk.platform === 'darwin');
fill($('file'), icon('bars'), 'File');
$('pin').addEventListener('click', () => setCollapsed(!$('ribbon').classList.contains('collapsed')));
setCollapsed(false);

(async () => {
  const reply = await window.desk.me();
  if (reply.ok) start(reply.data);
  else showSignIn(reply.code === 'signed-out' ? '' : reply.message, { showServer: reply.code === 'offline' });
})();
