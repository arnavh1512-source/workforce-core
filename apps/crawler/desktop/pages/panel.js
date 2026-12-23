import { buildPanel } from '../../js/panel.js';

const kind = new URLSearchParams(location.search).get('kind');
let { env, settings } = await window.desk.start();
window.desk.on('env', (next) => { env = next; });
window.desk.on('settings', (s) => { settings = s; });
document.body.append(buildPanel(kind, {
  desktop: true,
  state: () => env,
  settings: () => settings,
  save: (patch) => { settings = { ...settings, ...patch }; window.desk.send('save', patch); },
  open: () => window.desk.send('open'),
  close: () => window.close(),
}));
