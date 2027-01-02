'use strict';

const $ = (id) => document.getElementById(id);
const pages = document.querySelectorAll('[data-page]');
let pending = Promise.resolve();

let liveTimer;
let liveRevision = 0;

function updateLivePage(name) {
  const revision = ++liveRevision;
  clearInterval(liveTimer);
  if (name !== 'live') return;
  window.preferences.request('live').then(snapshot => {
    if (revision === liveRevision) renderLive(snapshot);
  }).catch(() => {
    if (revision === liveRevision) renderLive({ status: 'Unavailable', rows: [] });
  });
}

function renderLive({ status, focus, rows }) {
  clearInterval(liveTimer);
  const count = rows.reduce((sum, row) => sum + row.waiting, 0);
  $('liveStatus').textContent = status + (focus ? ' · Focus' : '');
  $('liveStatus').dataset.active = String(status === 'Listening');
  $('liveHeadline').textContent = count ? count + (count === 1 ? ' request waiting' : ' requests waiting') :
    status === 'Listening' ? 'Queue clear' : 'Nod is ' + status.toLowerCase();
  $('liveHint').textContent = count ? 'Answer in the floating permission card.' :
    status === 'Listening' ? 'New requests will appear here.' : 'Check Nod in the tray.';
  for (const agent of ['claude', 'codex']) {
    const row = rows.find(item => item.agent === agent);
    $(agent + 'Waiting').textContent = row?.waiting ?? '—';
    $(agent + 'Done').textContent = row?.finished ?? '—';
    $(agent + 'Age').textContent = row ? row.waiting ? 'Waiting' : 'No requests pending' : 'Unavailable';
  }
  const ticking = rows.filter(row => row.oldest !== null);
  function tick() {
    for (const row of ticking) {
      const seconds = Math.max(0, Math.floor((Date.now() - row.oldest) / 1000));
      $(row.agent + 'Age').textContent = 'Oldest wait · ' + Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's';
    }
  }
  if (ticking.length) {
    tick();
    liveTimer = setInterval(tick, 1000);
  }
}

window.preferences.onLive(snapshot => {
  if ($('live').hidden) return;
  liveRevision++;
  renderLive(snapshot);
});
window.preferences.openLive(() => showPage('live'));

function showPage(name) {
  for (const button of pages) {
    const active = button.dataset.page === name;
    $(button.dataset.page).hidden = !active;
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  updateLivePage(name);
  $('status').textContent = '';
  document.title = name === 'welcome' ? 'Welcome to Nod' : 'Nod settings';
  document.querySelector('main').scrollTop = 0;
}

function applyAccent(value) {
  const root = document.documentElement;
  root.classList.toggle('custom', Boolean(value));
  root.style.setProperty('--accent', value || 'transparent');
}

window.preferences.onPositionChanged(() => request('read'));
$('tryCard').onclick = () => request('demo');
for (const [name, value] of Object.entries({
  Indigo: '#606ada', Azure: '#2785da', Teal: '#138078', Plum: '#9257be', Rose: '#c45270',
})) {
  const swatch = document.createElement('button');
  swatch.title = name;
  swatch.setAttribute('aria-label', name);
  swatch.style.backgroundColor = value;
  swatch.dataset.color = value;
  swatch.onclick = () => request('accent', value);
  $('palette').append(swatch);
}

window.preferences.onFocus(enabled => { $('focus').checked = enabled; });

function displayVolume() {
  document.querySelector('output').textContent = $('volume').value + '%';
  $('preview').disabled = $('soundChoice').value === 'off' || $('volume').value === '0';
  for (const agent of ['claude', 'codex']) {
    $(agent + 'Preview').disabled = $('preview').disabled || $(agent + 'Sound').value === 'off';
  }
}

function render(state) {
  const { ui, options } = state;
  for (const [key, choices] of Object.entries(options)) {
    const select = $(key === 'sound' ? 'soundChoice' : key);
    const entries = Array.isArray(choices) ? choices : Object.entries(choices);
    select.replaceChildren(...entries.map(([value, label]) => new Option(label, String(value))));
    select.value = String(ui[key]);
  }
  const custom = ui.island && ui.islandAnchor;
  $('positionHint').hidden = !custom;
  if (custom) {
    const option = new Option('Custom', 'custom', true, true);
    option.disabled = true;
    $('position').prepend(option);
    $('position').value = 'custom';
  }
  $('hideRow').hidden = !ui.island;
  $('islandAutoHide').checked = ui.islandAutoHide;
  $('tryCard').disabled = !state.demo;
  for (const button of $('palette').children) {
    button.setAttribute('aria-pressed', String(button.dataset.color === ui.accent?.toLowerCase()));
  }
  $('keys').textContent = state.keys;
  $('version').textContent = 'Nod ' + state.version;
  $('volume').value = ui.volume;
  for (const id of ['focus', 'island', 'translate']) $(id).checked = ui[id];
  displayVolume();
  $('accent').value = ui.accent || '#5865ce';
  applyAccent(ui.accent);
  $('shortcuts').checked = ui.shortcuts;
  $('ruleToasts').checked = ui.ruleToasts;
  $('login').parentElement.hidden = state.login === null;
  $('login').checked = Boolean(state.login);
  for (const agent of ['claude', 'codex']) {
    const connected = state[agent] === 'on';
    $(agent).disabled = connected || !state.installed[agent];
    $(agent).textContent = connected ? 'Connected' : !state.installed[agent] ? 'Not detected' :
      state[agent] === 'off' ? 'Connect' : 'Reconnect';
  }
  $('hint').textContent = state.installed.claude || state.installed.codex ? '' :
    'Install Claude Code or Codex, then reopen Setup guide to connect.';
  $('demo').disabled = !state.demo;
  $('demo').textContent = state.demo ? 'Show a demo' : 'Demo unavailable';
}

function request(key, value) {
  // Keep rapid changes in order and only repaint from the latest saved state.
  const operation = pending.then(() => window.preferences.request(key, value));
  const done = operation.then((state) => {
    if (pending !== done) return;
    render(state);
    $('status').textContent = key === 'preview' ? 'Preview played' : '';
  }).catch(async () => {
    if (pending !== done) return;
    $('status').textContent = 'Couldn’t apply this change. Please try again.';
    if (key !== 'read') {
      const saved = await window.preferences.request('read').catch(() => null);
      if (saved && pending === done) render(saved);
    }
  });
  pending = done;
  return done;
}

for (const button of pages) {
  button.onclick = () => {
    showPage(button.dataset.page);
    request('read');
  };
}
for (const id of ['theme', 'position', 'accent', 'claudeSound', 'codexSound', 'reminders', 'volume', 'soundChoice', 'finishedAfterSec']) {
  $(id).onchange = () => {
    let value = $(id).value;
    if (id === 'volume') value = Number(value);
    if (id === 'finishedAfterSec') value = value === 'null' ? null : Number(value);
    request(id === 'soundChoice' ? 'sound' : id, value);
  };
}
for (const id of ['focus', 'island', 'islandAutoHide', 'translate', 'shortcuts', 'ruleToasts', 'login']) {
  $(id).onchange = () => request(id, $(id).checked);
}
for (const id of ['choose', 'file', 'demo', 'preview']) {
  $(id).onclick = () => request(id);
}
for (const agent of ['claude', 'codex']) {
  $(agent + 'Preview').onclick = () => request('preview', agent);
  $(agent).onclick = () => {
    $(agent).disabled = true;
    request('connect', agent);
  };
}
$('accent').oninput = () => applyAccent($('accent').value);
$('reset').onclick = () => request('accent', null);
$('volume').oninput = displayVolume;
$('soundChoice').oninput = displayVolume;

function setupStep(demo) {
  $('connectStep').hidden = demo;
  $('demoStep').hidden = !demo;
  $(demo ? 'demo' : 'next').focus();
}
$('next').onclick = () => setupStep(true);
$('back').onclick = () => setupStep(false);
$('finish').onclick = () => {
  setupStep(false);
  showPage('cards');
  pages[0].focus();
};
showPage(location.hash === '#welcome' ? 'welcome' : location.hash === '#live' ? 'live' : 'cards');
request('read');
