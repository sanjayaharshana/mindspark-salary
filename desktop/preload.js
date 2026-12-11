const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('desk', {
  platform: process.platform,
  serverUrl: call('server-url'),
  signIn: call('sign-in'),
  signOut: call('sign-out'),
  me: call('me'),
  sheets: call('sheets'),
  sheet: call('sheet'),
  lookups: call('lookups'),
  jobs: call('jobs'),
  job: call('job'),
  list: call('list'),
  openForm: call('open-form'),
  saveSheet: call('save-sheet'),
  saveExcel: call('save-excel'),
  savePdf: call('save-pdf'),
  showFile: call('show-file'),
  openWebsite: call('open-website'),
  onMenu: (fn) => ipcRenderer.on('menu', (_event, action) => fn(action)),
  onWebsiteClosed: (fn) => ipcRenderer.on('website-closed', () => fn()),
});
