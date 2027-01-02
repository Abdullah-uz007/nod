'use strict';

// Nod's main process. It runs the local approval server, shows the card when an agent asks
// for permission, and waits in the tray (the menu bar on macOS) the rest of the time.

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {
  app,
  BaseWindow,
  BrowserWindow,
  Menu,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
  powerMonitor,
  screen,
  session,
  shell,
} = require('electron');

const brand = require('../core/brand');
const { summarizeLive } = require('../core/live');
const { summarizeMonths, summarizeWeek } = require('../core/insights');
const sounds = require('../core/sound');
const { loadConfig, saveConfig, configPath, nodHome, POSITIONS, THEMES } = require('../core/config');
const { NodServer } = require('../core/server');
const { Controller, ARM_MS } = require('../core/controller');
const { followAnswer } = require('../core/transcript');
const { Finished } = require('../core/finished');
const { span } = require('../core/finish');
const { cardBounds, islandAnchor, WINDOW_WIDTH } = require('../core/layout');
const { keyLabel } = require('../core/keys');
const { demoPayloads, demoFinish, isDemo } = require('../core/demo');
const { RuleStore, rulesPath } = require('../core/rules');
const { History, historyPath } = require('../core/history');
const { isStopped, setStopped, watchStop, stopGaps } = require('../core/stop');
const { NodTray } = require('./tray');
const { Panel } = require('./panel');
const agents = require('./agents');

const ROOT = path.join(__dirname, '..', '..');
const PAGE = path.join(ROOT, 'src', 'renderer', 'index.html');
const PRELOAD = path.join(ROOT, 'src', 'preload', 'preload.js');
const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';
const DEBUG = Boolean(process.env.NOD_DEBUG);
const DEMO_SEQUENCE = ['claude-bash', 'claude-question', 'codex-patch', 'codex-push'];
const POSITION_LABELS = {
  'top-right': 'Top right',
  'top-center': 'Top center',
  'bottom-right': 'Bottom right',
  'bottom-center': 'Bottom center',
};
const THEME_LABELS = { system: 'Match system', dark: 'Dark', light: 'Light' };
const FINISHED_AFTER = [null, 60, 300, 0]; // seconds of work, for Settings
const AWAY_SEC = 10; // no mouse and no keys for this long: you may not be looking
const OPENING_MS = 2000; // for the agent's app to come up

const log = (...args) => {
  if (DEBUG) console.log('[nod]', ...args);
};

// NOD_HOME keeps everything (config and browser data) in one folder: handy for tests and
// for running a second, separate copy.
if (process.env.NOD_HOME) app.setPath('userData', path.join(path.resolve(process.env.NOD_HOME), 'electron'));

let config;
let server;
let controller;
let finished;
let rules;
let history;
let panel = null;
let tray = null;
let win = null;
let windowReady = false;
let visible = false;
let lastHeight = 0;
let lastWidth = WINDOW_WIDTH;
let displayId = null;
let showingIsland = false;
let islandDrag = null;
let serverError = null;
let shortcuts = { allow: false, deny: false };
let writingOn = null; // the card you're writing on
let presence = null;
let stoppedSince = null; // when Nod saw that you've stopped everything
let unwatchStop = null;
let opening = false;
let stopping = false;
let soundId = 0;
const soundWaiters = new Map();
let pickingSound = false;
let soundQuiet = false; // only the debug test can set this

function trySound(kind, bytes = null) {
  if (!windowReady || !win || win.isDestroyed()) return Promise.resolve('unreadable');
  const id = ++soundId;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      soundWaiters.delete(id);
      resolve('unreadable');
    }, 5000);
    soundWaiters.set(id, (result) => {
      clearTimeout(timer);
      soundWaiters.delete(id);
      resolve(result);
    });
    send('nod:try-sound', { id, kind, bytes, quiet: soundQuiet });
  });
}

async function pickSound(file) {
  if (pickingSound) return 'busy';
  pickingSound = true;
  const previous = sounds.readOwn();
  let saved = false;
  try {
    const bytes = sounds.readPicked(file);
    const result = await trySound('own', bytes);
    if (result !== 'ok') return result;
    sounds.saveOwn(bytes);
    saved = true;
    const name = path.basename(file).replace(/[\x00-\x1f\x7f-\x9f]/g, '').slice(0, 80) || 'Your sound';
    config = saveConfig({ ...config, ui: { ...config.ui, sound: 'own', soundName: name } });
    send('nod:own-sound', bytes);
    pushState();
    tray.refresh();
    return 'ok';
  } catch (err) {
    if (saved) {
      try {
        if (previous) sounds.saveOwn(previous);
        else fs.unlinkSync(sounds.ownPath());
      } catch (restoreError) { log('could not restore sound', restoreError); }
    }
    log('could not choose sound', err);
    return err.message === 'big' ? 'big' : 'unreadable';
  } finally { pickingSound = false; }
}

async function chooseSound() {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Choose your sound',
    properties: ['openFile'],
    filters: [{ name: 'Audio', extensions: ['wav', 'mp3', 'm4a', 'ogg', 'flac', 'mp4'] }],
  });
  if (canceled || !filePaths[0]) return;
  const result = await pickSound(filePaths[0]);
  if (result === 'ok' || result === 'busy') return;
  const messages = {
    long: "That sound is too long. Pick one that's 3 seconds or shorter.",
    silent: 'That file is silent.',
    big: "That file is too big. Pick one under 2 MB.",
    unreadable: "Nod can't open that file. Try a WAV or MP3.",
  };
  await dialog.showMessageBox({ type: 'info', message: messages[result], noLink: true });
}

// ---------- the card window ----------

function createWindow() {
  win = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: 240,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    acceptFirstMouse: true,
    title: brand.name,
    ...(IS_MAC ? { type: 'panel' } : IS_WIN ? { type: 'toolbar' } : {}),
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
      zoomFactor: 1,
      devTools: DEBUG,
    },
  });
  win.setAlwaysOnTop(true, IS_MAC ? 'floating' : 'screen-saver');
  if (IS_MAC) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.webContents.on('did-finish-load', () => win.webContents.setVisualZoomLevelLimits(1, 1));
  win.webContents.on('render-process-gone', (_event, details) => {
    log('renderer gone', details.reason);
    windowReady = false;
    hideWindow();
    if (win && !win.isDestroyed()) win.loadFile(PAGE);
  });
  win.on('closed', () => {
    win = null;
    windowReady = false;
    visible = false;
  });
  win.loadFile(PAGE);
}

function send(channel, payload) {
  if (win && !win.isDestroyed() && windowReady) win.webContents.send(channel, payload);
}

function displayById(id) {
  return screen.getAllDisplays().find((d) => d.id === id) || screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

function placeWindow(display = displayById(displayId)) {
  if (!win || !lastHeight) return;
  const bounds = cardBounds({
    position: config.ui.position, workArea: display.workArea, height: lastHeight, width: lastWidth,
    anchor: config.ui.island ? islandDrag?.anchor || config.ui.islandAnchor : null,
  });
  win.setBounds(bounds, false);
  log('bounds', JSON.stringify(bounds), 'scale', display.scaleFactor);
}

/** Shows the card on the screen you're working on, without taking focus from your app. */
function showWindow() {
  if (!win || visible) return;
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  displayId = display.id;
  placeWindow(display);
  win.showInactive();
  win.setAlwaysOnTop(true, IS_MAC ? 'floating' : 'screen-saver');
  visible = true;
  send('nod:visible', true);
}

/**
 * A click on the card gives it the keyboard, and your app should get it back once you've answered.
 * Windows leaves the keyboard with a window even when it hides. Only when a window closes does it
 * go back to the one before. So a tiny window, too small to see, opens and closes. The card is
 * switched off for that moment, because otherwise the keyboard would come back to the card.
 */
function returnKeyboard() {
  if (!IS_WIN || opening || !win?.isFocused()) return;
  const [x, y] = win.getPosition();
  win.setEnabled(false);
  try {
    new BaseWindow({ x, y, width: 1, height: 1, frame: false, transparent: true, skipTaskbar: true, type: 'toolbar' }).destroy();
  } finally {
    win.setEnabled(true);
  }
}

function hideWindow() {
  if (!win || !visible) return;
  returnKeyboard();
  win.hide();
  visible = false;
  send('nod:visible', false);
}

/** The page reports the room it needs. A height of 0 means it has nothing to show. */
function onSize({ width, height, idle }) {
  // The pill keeps the window visible between requests, bypassing hideWindow and showWindow.
  if (visible && idle && !showingIsland) returnKeyboard();
  if (visible && !idle && showingIsland && height > 0) {
    displayId = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;
  }
  if (!idle) islandDrag = null;
  showingIsland = idle;
  if (!(height > 0)) {
    lastHeight = 0;
    hideWindow();
    return;
  }
  lastHeight = height;
  lastWidth = width > 0 ? Math.min(width, WINDOW_WIDTH) : WINDOW_WIDTH;
  // The page only reports a height while it shows something: a card, a note or the label.
  if (visible) placeWindow();
  else showWindow();
}

/** One line saying what a request was, for the note a rule leaves. */
function summaryOf(card) {
  const d = card.detail || {};
  if (d.type === 'command') return d.text.replace(/\s+/g, ' ').slice(0, 200);
  if (d.type === 'diff') return d.files.map((f) => f.display).join(', ');
  if (d.type === 'file') return d.display;
  if (d.type === 'url') return d.url;
  return card.via ? `${card.via}: ${card.title}` : card.title;
}

/** Shows briefly that a rule or your stop answered, so nothing happens out of sight. */
function showRuleNote({ card, action, rule }) {
  if (config.ui.focus || !config.ui.ruleToasts) return;
  send('nod:toast', {
    id: card.id,
    agent: card.agent,
    agentName: card.agentName,
    project: card.project,
    title: card.title,
    subject: summaryOf(card),
    action,
    pattern: rule?.pattern,
    note: rule?.note,
  });
}

// ---------- stop everything ----------

/** The switch is a file (see stop.js). This brings the app in line with it, however it changed. */
function followStop() {
  const stopped = isStopped(nodHome());
  if (stopped === Boolean(stoppedSince)) return;
  stoppedSince = stopped ? Date.now() : null;
  if (stopped) controller.stopAll();
  tray.refresh();
  pushState();
}

function stopEverything(stop) {
  if (stop !== isStopped(nodHome())) {
    try {
      setStopped(nodHome(), stop);
    } catch (err) {
      agents.bringForward();
      dialog.showErrorBox(stop ? "Your agents aren't stopped" : 'Your agents are still stopped', err.message);
      return;
    }
    history.recordSwitch(stop);
    panel.refresh();
    if (!stop) send('nod:toast', { action: 'resume', note: "Tell each one to go on. They don't start again by themselves." });
  }
  followStop();
}

function setHistoryEnabled(on) {
  config.history = { ...config.history, enabled: on };
  persist();
  history.setEnabled(on);
  panel?.refresh();
}

function rendererSettings() {
  return {
    position: config.ui.position,
    focus: config.ui.focus,
    islandAutoHide: config.ui.islandAutoHide,
    islandAnchor: config.ui.islandAnchor,
    island: config.ui.island && !serverError && !config.ui.paused,
    translate: config.ui.translate,
    claudeSound: config.ui.claudeSound,
    codexSound: config.ui.codexSound,
    reminders: config.ui.reminders,
    volume: config.ui.volume,
    accent: config.ui.accent,
    sound: config.ui.sound,
    soundQuiet: DEBUG && soundQuiet,
    shortcuts: {
      allow: shortcuts.allow ? keyLabel(config.ui.allowKey) : null,
      deny: shortcuts.deny ? keyLabel(config.ui.denyKey) : null,
    },
    armMs: ARM_MS,
    // A card with long questions scrolls before it outgrows your smallest screen.
    room: Math.min(...screen.getAllDisplays().map((display) => display.workArea.height)),
  };
}

function liveState() {
  const status = stoppedSince ? 'Stopped' : serverError ? 'Unavailable' : config.ui.paused ? 'Paused' : 'Listening';
  return { status, focus: config.ui.focus, rows: summarizeLive(controller.cards(), finished.cards()) };
}

/** Requests come first: an agent waits for those. */
function pushState() {
  if (preferences && !preferences.isDestroyed()) preferences.webContents.send('nod:live', liveState());
  send('nod:state', {
    cards: [...controller.cards(), ...finished.cards()],
    settings: rendererSettings(),
    stopped: stoppedSince ? { gaps: stopGaps(agents.coverage(config)) } : null,
  });
}

/** Messages count only if they come from our own page in our own window. */
function fromCard(event) {
  const frame = event.senderFrame;
  return Boolean(win) && event.sender === win.webContents && Boolean(frame) && frame.parent === null && frame.url.startsWith('file:');
}

function wireIpc() {
  ipcMain.handle('nod:preferences', async (event, key, value) => {
    if (!preferences || event.sender !== preferences.webContents ||
        event.senderFrame !== preferences.webContents.mainFrame) throw new Error('Invalid settings window');
    if (key === 'live') return liveState();
    if (key === 'insights') {
      const entries = history.readAll();
      return { enabled: history.enabled, months: summarizeMonths(entries), week: summarizeWeek(entries) };
    }
    if (key === 'save-recap') return saveRecap(value);
    if (key === 'creator') return shell.openExternal('https://github.com/Abdullah-uz007');
    if (key === 'repository' && brand.repoUrl) return shell.openExternal(brand.repoUrl);
    await changeSetting(key, value);
    return settingsState();
  });
  ipcMain.on('nod:sound-result', (event, value) => {
    if (!fromCard(event) || !value || !Number.isSafeInteger(value.id)
      || !['ok', 'long', 'silent', 'unreadable'].includes(value.result)) return;
    soundWaiters.get(value.id)?.(value.result);
  });
  ipcMain.on('nod:ready', (event) => {
    if (!fromCard(event)) return;
    windowReady = true;
    send('nod:visible', visible);
    send('nod:own-sound', sounds.readOwn());
    pushState();
  });
  ipcMain.on('nod:size', (event, size) => {
    if (fromCard(event)) {
      onSize({ width: Number(size?.width), height: Number(size?.height), idle: size?.idle === true });
    }
  });
  ipcMain.on('nod:island-drag', (event, phase) => {
    if (!fromCard(event) || !visible || !showingIsland || !config.ui.island || controller.size) return;
    const point = screen.getCursorScreenPoint();
    if (phase === 'start') {
      islandDrag = { point, bounds: win.getBounds() };
    } else if (islandDrag && phase === 'move') {
      const { point: start, bounds } = islandDrag;
      const display = displayById(displayId);
      islandDrag.anchor = islandAnchor(display.workArea, bounds, point.x - start.x, point.y - start.y);
      placeWindow(display);
    } else if (islandDrag && (phase === 'end' || phase === 'cancel')) {
      const { anchor } = islandDrag;
      islandDrag = null;
      if (phase === 'end' && anchor) {
        setUi({ islandAnchor: anchor });
        preferences?.webContents.send('nod:position-changed');
        pushState();
      }
      placeWindow();
    }
  });
  ipcMain.on('nod:settings', (event) => {
    if (fromCard(event)) openSettings();
  });
  ipcMain.on('nod:resume', (event) => {
    // The label can come up right under your mouse. A click that early wasn't meant for it.
    if (!fromCard(event) || !stoppedSince || Date.now() - stoppedSince < ARM_MS.normal) return;
    stopEverything(false);
    returnKeyboard();
  });
  ipcMain.on('nod:shown', (event, id) => {
    if (!fromCard(event)) return;
    controller.markShown(String(id));
    finished.markShown(String(id));
  });
  ipcMain.on('nod:close', (event, id) => {
    if (fromCard(event) && finished.close(String(id))) returnKeyboard();
  });
  ipcMain.on('nod:open', (event, id) => {
    if (fromCard(event)) openChat(String(id));
  });
  ipcMain.on('nod:decide', (event, message) => {
    if (!fromCard(event) || !message || typeof message !== 'object') return;
    decide(String(message.id), String(message.action), message.extra);
  });
  ipcMain.on('nod:writing', (event, id) => {
    if (!fromCard(event)) return;
    writingOn = id;
    updateShortcuts();
  });
}

function decide(id, action, extra) {
  const result = controller.decide(id, action, extra);
  log('decide', action, result);
  if (result.ok) returnKeyboard();
  return result;
}

// ---------- finished cards ----------

/**
 * Brings up a card's chat in the agent's own app. Windows lets that app come to the front only
 * because you just clicked in the window that has the keyboard, so the card keeps it for now.
 */
function openChat(id) {
  const closed = finished.close(id);
  if (!closed) return;
  if (!closed.link || isDemo(closed.link)) {
    returnKeyboard();
    return;
  }
  opening = true;
  shell.openExternal(closed.link).catch((err) => log('could not open the chat', err.message));
  setTimeout(() => {
    opening = false;
    returnKeyboard(); // only if the app didn't come up
  }, OPENING_MS);
}

/** A finished card leaves after a while, but its time only runs while you're there to see it. */
function watchPresence() {
  clearInterval(presence);
  if (!finished.size) return;
  const look = () => send('nod:away', powerMonitor.getSystemIdleTime() >= AWAY_SEC);
  look();
  presence = setInterval(look, 1000);
}

// ---------- global shortcuts (only while a request is waiting) ----------

/** A question needs more than a yes: the "allow" keys hand it the keyboard, the "deny" keys pass it on. */
function onShortcut(action) {
  const top = controller.top();
  if (!top) return;
  if (!top.card.questions) decide(top.id, action);
  else if (action === 'deny') decide(top.id, 'defer');
  else if (top.shownAt) {
    win.focus();
    send('nod:keyboard');
  }
}

function register(accelerator, action) {
  try {
    return globalShortcut.register(accelerator, () => onShortcut(action));
  } catch {
    return false;
  }
}

function unregisterShortcuts() {
  if (shortcuts.allow) globalShortcut.unregister(config.ui.allowKey);
  if (shortcuts.deny) globalShortcut.unregister(config.ui.denyKey);
  shortcuts = { allow: false, deny: false };
}

/** While you write on the card they're off: where Ctrl+Alt is AltGr, they're letters, not answers. */
function updateShortcuts() {
  const want = config.ui.shortcuts && controller.size > 0 && controller.top().id !== writingOn;
  const active = shortcuts.allow || shortcuts.deny;
  if (want && !active) {
    shortcuts = { allow: register(config.ui.allowKey, 'allow'), deny: register(config.ui.denyKey, 'deny') };
    if (!shortcuts.allow || !shortcuts.deny) log('a shortcut is taken by another app');
  } else if (!want && active) {
    unregisterShortcuts();
  }
}

// ---------- settings ----------

function persist() {
  config = saveConfig(config);
}

function setUi(patch) {
  config = saveConfig({ ...config, ui: { ...config.ui, ...patch } });
}

function setPaused(paused) {
  setUi({ paused });
  server.setPaused(paused);
  if (paused) {
    controller.releaseAll();
    finished.clear();
  }
  pushState();
  tray.refresh();
}

function setFinishedAfter(sec) {
  setUi({ finishedAfterSec: sec });
  if (sec === null) finished.clear();
}

function setPosition(position) {
  islandDrag = null;
  setUi({ position, islandAnchor: null });
  if (visible) placeWindow();
  pushState();
}

function setTheme(theme) {
  setUi({ theme });
  nativeTheme.themeSource = theme;
}

function setShortcuts(on) {
  setUi({ shortcuts: on });
  if (!on) unregisterShortcuts();
  updateShortcuts();
  pushState();
}

// ---------- demo ----------

/** Sends sample requests through the real server, exactly as an agent would. */
function showDemo(names = DEMO_SEQUENCE) {
  const all = demoPayloads(process.platform);
  const demos = names.map((name) => all.find((d) => d.name === name)).filter(Boolean);
  // Your own setting decides whether finished cards come up, so the demo keeps to it.
  if (config.ui.finishedAfterSec !== null) demos.push(demoFinish({ dir: app.getPath('temp') }));
  demos.forEach((demo, i) => {
    setTimeout(() => {
      const body = JSON.stringify(demo.payload);
      const req = http.request(
        {
          host: '127.0.0.1',
          port: server.port,
          method: 'POST',
          path: `/v1/${demo.route || 'hooks'}/${demo.agent}`,
          agent: false,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
            Authorization: `Bearer ${config.token}`,
          },
        },
        (res) => res.resume(),
      );
      req.on('error', () => {});
      req.end(body);
    }, i * 450);
  });
}

// ---------- tray ----------

function trayStatus() {
  const count = controller ? controller.size : 0;
  if (stoppedSince) return { state: 'stopped', tooltip: `${brand.name}: all agents are stopped`, count: 0 };
  if (serverError) return { state: 'paused', tooltip: `${brand.name}: ${serverError}`, count: 0 };
  if (config.ui.paused) return { state: 'paused', tooltip: `${brand.name} is paused`, count: 0 };
  const live = summarizeLive(controller?.cards() || [], finished?.cards() || []);
  if (live.some(row => row.waiting || row.finished)) {
    const counts = live.map(({ agent, waiting, finished: done }) => {
      const label = agent === 'claude' ? 'Claude' : 'Codex';
      const parts = [waiting && waiting + ' waiting', done && done + ' finished'].filter(Boolean);
      return parts.length ? label + ' · ' + parts.join(', ') : '';
    });
    return { state: count ? 'alert' : 'normal', tooltip: ['Nod Live', ...counts].filter(Boolean).join('\n'), count };
  }
  if (count) return { state: 'alert', tooltip: `${brand.name}: ${count} waiting`, count };
  return { state: 'normal', tooltip: config.ui.focus ? 'Nod · Focus mode' : `${brand.name}: listening`, count: 0 };
}

function agentItem(label, state, installed, connect, disconnect) {
  if (state === 'on') return { label: `${label}: connected`, type: 'checkbox', checked: true, click: disconnect };
  if (state === 'outdated') return { label: `${label}: reconnect`, type: 'checkbox', checked: false, click: connect };
  if (state === 'partly') return { label: `${label}: reconnect for finished cards`, type: 'checkbox', checked: false, click: connect };
  if (!installed) return { label: `${label}: not found`, enabled: false };
  return { label: `Connect ${label}`, type: 'checkbox', checked: false, click: connect };
}

function after(promise) {
  promise
    .then(() => {
      tray.refresh();
      pushState();
    })
    .catch((err) => log(err));
}

function trayMenu() {
  const status = agents.status(config);
  const waiting = controller.size;
  const stopped = Boolean(stoppedSince);
  const connected = status.claude !== 'off' || status.codex !== 'off';
  const headline = stopped
    ? 'All agents are stopped'
    : serverError
      ? serverError
      : config.ui.paused
        ? 'Cards paused'
        : waiting
          ? `${waiting} waiting for you`
          : connected ? 'Listening for requests' : 'Connect an agent to get started';
  return [
    { label: `${brand.name} · ${headline}`, enabled: false },
    { type: 'separator' },
    {
      label: stopped ? 'Let agents work again' : 'Stop everything',
      enabled: stopped || connected,
      click: () => stopEverything(!stopped),
    },
    { type: 'separator' },
    {
      label: 'Focus mode', type: 'checkbox', checked: config.ui.focus,
      click: () => {
        setUi({ focus: !config.ui.focus });
        pushState();
        tray.refresh();
        preferences?.webContents.send('nod:focus', config.ui.focus);
      },
    },
    { label: 'Nod Live', click: () => openSettings(false, 'live') },
    { label: 'History & rules…', click: () => panel.open() },
    ...(rules.error ? [{ label: "rules.json can't be read: asking about everything", click: () => panel.open() }] : []),
    {
      label: config.ui.paused ? 'Resume cards' : 'Pause cards',
      enabled: !serverError,
      click: () => setPaused(!config.ui.paused),
    },
    { label: 'Show a demo', enabled: !serverError && !config.ui.paused && !stopped, click: () => showDemo() },
    { type: 'separator' },
    agentItem(
      'Claude Code',
      status.claude,
      status.installed.claude,
      () => after(agents.connectClaude(config)),
      () => after(agents.disconnectClaude()),
    ),
    agentItem(
      'Codex',
      status.codex,
      status.installed.codex,
      () => after(agents.connectCodex()),
      () => after(agents.disconnectCodex()),
    ),
    { type: 'separator' },
    { label: 'Settings', click: () => openSettings() },
    ...(brand.repoUrl ? [{ label: 'Source code', click: () => shell.openExternal(brand.repoUrl) }] : []),
    { type: 'separator' },
    { label: `Quit ${brand.name}${stopped ? ' (agents stay stopped)' : ''}`, click: () => app.quit() },
  ];
}

// The settings page supplies the preview pixels. Only the native dialog can choose a destination.
async function saveRecap(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 24 || bytes.length > 6 * 1024 * 1024) {
    throw new Error('Invalid recap');
  }
  const png = Buffer.from(bytes);
  if (png.readUInt32BE(0) !== 0x89504e47 || png.readUInt32BE(16) !== 1080 || png.readUInt32BE(20) !== 1350) {
    throw new Error('Invalid recap size');
  }
  const image = nativeImage.createFromBuffer(png);
  if (image.isEmpty()) throw new Error('Invalid image');
  const { canceled, filePath } = await dialog.showSaveDialog(preferences, {
    title: 'Save Nod Wrapped',
    defaultPath: path.join(app.getPath('pictures'), 'Nod Wrapped.png'),
    filters: [{ name: 'PNG image', extensions: ['png'] }],
  });
  if (canceled || !filePath) return false;
  if (!/\.png$/i.test(filePath)) throw new Error('Choose a PNG file');
  const temp = filePath + '.' + require('node:crypto').randomUUID() + '.tmp';
  try {
    await fs.promises.writeFile(temp, image.toPNG(), { flag: 'wx', mode: 0o600 });
    await fs.promises.rename(temp, filePath);
  } finally {
    await fs.promises.unlink(temp).catch(() => {});
  }
  return true;
}

let preferences;
const supportsLogin = app.isPackaged && process.platform !== 'linux';

function openSettings(welcome = false, page = '') {
  if (preferences) {
    if (page === 'live') preferences.webContents.send('nod:open-live');
    preferences.show();
    preferences.focus();
    return;
  }
  preferences = new BrowserWindow({
    title: welcome ? 'Welcome to Nod' : 'Nod settings',
    width: 940, height: 740, minWidth: 560, minHeight: 440,
    autoHideMenuBar: true, show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/settings.js'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  const window = preferences;
  window.once('ready-to-show', () => { if (!window.isDestroyed()) window.show(); });
  window.once('closed', () => { preferences = null; });
  window.loadFile(path.join(__dirname, '../renderer/settings.html'), { hash: welcome ? 'welcome' : page });
}

function settingsState() {
  const ui = config.ui;
  const status = agents.status(config);
  const choices = { default: 'Use request sound', original: 'Original', mmhm: 'Mm-hm?', off: 'Silent' };
  return {
    ui, version: app.getVersion(),
    login: supportsLogin ? app.getLoginItemSettings().openAtLogin : null,
    demo: !serverError && !ui.paused && !stoppedSince,
    installed: status.installed, claude: status.claude, codex: status.codex,
    keys: keyLabel(ui.allowKey) + ' allow, ' + keyLabel(ui.denyKey) + ' deny',
    options: {
      claudeSound: choices,
      codexSound: choices,
      reminders: {
        off: 'Off', quiet: 'Highlight after 30 sec', once: 'Highlight + chime at 2 min',
        twice: 'Highlight + chimes at 2 and 5 min',
      },
      position: POSITION_LABELS,
      theme: THEME_LABELS,
      finishedAfterSec: [...new Set([...FINISHED_AFTER, ui.finishedAfterSec])].map((sec) => [
        sec, sec === null ? 'Off' : sec ? 'After ' + span(sec * 1000) + ' of work' : 'Every time',
      ]),
      sound: { original: 'Original', mmhm: 'Mm-hm?',
        ...(ui.soundName ? { own: 'Your sound (' + ui.soundName + ')' } : {}), off: 'Off' },
    },
  };
}

async function changeSetting(key, value) {
  switch (key) {
    case 'read': return;
    case 'position':
      if (POSITIONS.includes(value)) setPosition(value);
      break;
    case 'theme':
      if (THEMES.includes(value)) setTheme(value);
      break;
    case 'finishedAfterSec':
      if (FINISHED_AFTER.includes(value)) setFinishedAfter(value);
      break;
    case 'shortcuts':
      if (typeof value === 'boolean') setShortcuts(value);
      break;
    case 'ruleToasts':
      if (typeof value === 'boolean') setUi({ ruleToasts: value });
      break;
    case 'login':
      if (supportsLogin && typeof value === 'boolean') app.setLoginItemSettings({ openAtLogin: value });
      break;
    case 'focus':
    case 'translate':
    case 'islandAutoHide':
    case 'island':
      if (typeof value === 'boolean') {
        setUi({ [key]: value });
        if (key === 'island' && visible) placeWindow();
      }
      break;
    case 'claudeSound':
    case 'codexSound':
      if (['default', 'original', 'mmhm', 'off'].includes(value)) setUi({ [key]: value });
      break;
    case 'reminders':
      if (['off', 'quiet', 'once', 'twice'].includes(value)) setUi({ reminders: value });
      break;
    case 'volume':
      if (Number.isInteger(value) && value >= 0 && value <= 100) setUi({ volume: value });
      break;
    case 'accent':
      if (value === null || (typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value))) setUi({ accent: value });
      break;
    case 'sound':
      if (!['original', 'mmhm', 'off'].includes(value) && !(value === 'own' && config.ui.soundName)) return;
      setUi({ sound: value });
      pushState();
      if (value !== 'off') await trySound(value);
      break;
    case 'preview': {
      const ui = config.ui;
      const choice = value === 'claude' ? ui.claudeSound : value === 'codex' ? ui.codexSound : 'default';
      const sound = choice === 'default' ? ui.sound : choice;
      if (ui.sound === 'off' || sound === 'off' || !ui.volume) return;
      if (await trySound(sound) !== 'ok') throw new Error('Preview failed');
      break;
    }
    case 'choose': await chooseSound(); break;
    case 'file': shell.showItemInFolder(configPath()); break;
    case 'demo':
      if (!serverError && !config.ui.paused && !stoppedSince) showDemo();
      break;
    case 'connect': {
      const status = agents.status(config);
      if (value === 'claude' && status.installed.claude) await agents.connectClaude(config);
      if (value === 'codex' && status.installed.codex) await agents.connectCodex();
      break;
    }
    default: return;
  }
  pushState();
  tray.refresh();
}

// ---------- startup ----------

function harden() {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
}

function checkHealth(port, token) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/v1/health', agent: false, timeout: 1500, headers: { Authorization: `Bearer ${token}` } },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(text).app === brand.id);
          } catch {
            resolve(false);
          }
        });
      },
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

async function explainPortInUse() {
  const ours = await checkHealth(config.port, config.token);
  const detail = ours
    ? `Another copy of ${brand.name} is already answering on port ${config.port}. Quit it first, then start ${brand.name} again.`
    : `Another program is using port ${config.port}, which ${brand.name} listens on.\n\n` +
      `Pick a free port by changing "port" in:\n${configPath()}\n\n` +
      `Then restart ${brand.name} and reconnect your agents from the ${IS_MAC ? 'menu bar' : 'tray'} icon.`;
  agents.bringForward();
  dialog.showMessageBox({ type: 'warning', title: brand.name, message: `${brand.name} can't listen for requests`, detail, noLink: true });
  return `Port ${config.port} is busy`;
}

async function start() {
  if (IS_WIN) app.setAppUserModelId('dev.nod.desktop');
  if (IS_MAC) app.dock?.hide();
  Menu.setApplicationMenu(IS_MAC ? Menu.buildFromTemplate([{ role: 'editMenu' }]) : null);
  harden();

  const firstRun = !fs.existsSync(configPath());
  config = loadConfig();
  try {
    agents.refreshBridge();
  } catch (err) {
    log('could not update the Codex bridge', err);
  }
  nativeTheme.themeSource = config.ui.theme;

  const stopped = () => isStopped(nodHome());
  server = new NodServer({
    port: config.port,
    token: config.token,
    version: app.getVersion(),
    maxHoldMs: (config.hookTimeoutSec + 30) * 1000,
    stopped,
  });
  server.setPaused(config.ui.paused);
  server.on('error', (err) => log('server error', err));
  server.on('request', ({ agent, payload }) => {
    log('request', agent, payload?.hook_event_name, payload?.tool_name);
    // Full payloads include commands and paths, so they're logged only when asked for.
    if (process.env.NOD_DEBUG_PAYLOADS) log('payload', JSON.stringify(payload));
    // The label says which agents a stop may not reach. It just reached this one.
    if (stoppedSince) pushState();
  });
  server.on('cancel', ({ reason }) => log('cancel', reason));
  server.on('finish', ({ agent, payload }) => log('finish', agent, payload.hook_event_name));
  rules = new RuleStore({ file: rulesPath() }).load();
  if (rules.error) log('rules', rules.error);
  rules.watch();
  history = new History({ file: historyPath(), enabled: config.history.enabled });
  panel = new Panel({ rules, history, setHistoryEnabled, coverage: () => agents.coverage(config), debug: DEBUG });
  rules.on('change', () => {
    panel.refresh();
    tray?.refresh();
  });

  controller = new Controller({ server, timeoutMs: config.hookTimeoutSec * 1000, rules, follow: followAnswer, stopped });
  controller.on('outcome', (outcome) => send('nod:outcome', outcome));
  controller.on('ruled', showRuleNote);
  controller.on('decided', (decision) => {
    history.record(decision);
    panel.refresh();
  });
  controller.on('change', () => {
    updateShortcuts();
    pushState();
    tray?.refresh();
  });
  finished = new Finished({ server, after: () => config.ui.finishedAfterSec });
  finished.on('change', () => {
    watchPresence();
    tray?.refresh();
    pushState();
  });

  wireIpc();
  createWindow();
  tray = new NodTray({ menu: trayMenu, status: trayStatus });
  followStop();
  unwatchStop = watchStop(nodHome(), followStop);

  try {
    await server.start();
    log(`listening on 127.0.0.1:${server.port}`);
  } catch (err) {
    serverError = err.code === 'EADDRINUSE' ? await explainPortInUse() : `Could not start: ${err.message}`;
  }
  tray.refresh();

  nativeTheme.on('updated', () => tray.refresh());
  screen.on('display-metrics-changed', () => visible && placeWindow());
  screen.on('display-removed', () => visible && placeWindow(screen.getDisplayNearestPoint(screen.getCursorScreenPoint())));

  if (process.argv.includes('--demo')) showDemo();
  else if (firstRun && !serverError) openSettings(true);
}

// With NOD_DEBUG set, the end-to-end test builds and clicks the real tray menu through the
// main-process inspector.
function outline(menu) {
  return menu.items.map((item) => ({
    label: item.label,
    type: item.type,
    checked: item.checked,
    enabled: item.enabled,
    ...(item.submenu ? { submenu: outline(item.submenu) } : {}),
  }));
}

function findItem(menu, label) {
  for (const item of menu.items) {
    if (item.label === label) return item;
    const inner = item.submenu && findItem(item.submenu, label);
    if (inner) return inner;
  }
  return null;
}

if (DEBUG) {
  global.nodDebug = {
    pickSound,
    settingsState,
    changeSetting,
    quietSound: () => { soundQuiet = true; win.webContents.setAudioMuted(true); pushState(); },
    menu: () => outline(Menu.buildFromTemplate(trayMenu())),
    click: (label) => {
      const item = findItem(Menu.buildFromTemplate(trayMenu()), label);
      if (item) item.click();
      return Boolean(item);
    },
    status: () => trayStatus(),
    shortcut: (action) => onShortcut(action),
    hasKeyboard: () => win.isFocused(),
    connect: () => ({ claude: agents.installClaude(config), codex: agents.installCodex() }),
    openPanel: () => panel.open(),
    rules: () => rules.list(),
    addRule: (rule) => rules.add(rule),
    history: () => history.list(),
    // The test plays your part here: whether you're there, what a link opens, and your keyboard.
    powerMonitor,
    shell,
    globalShortcut,
    dialog,
  };
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => tray?.popUp());
  app.on('window-all-closed', () => {
    /* stay in the tray */
  });
  app.on('will-quit', (event) => {
    globalShortcut.unregisterAll();
    rules?.close();
    unwatchStop?.();
    finished?.dispose();
    if (stopping || !server) return;
    // Hand every waiting request back to its agent before the server closes.
    event.preventDefault();
    stopping = true;
    controller?.releaseAll();
    Promise.race([server.stop(), new Promise((resolve) => setTimeout(resolve, 1500))]).finally(() => {
      tray?.destroy();
      // Electron can ignore a second quit while it's still handling the cancelled one.
      setTimeout(() => app.quit(), 0);
    });
  });
  app.whenReady().then(start, (err) => {
    console.error(err);
    app.exit(1);
  });
}
