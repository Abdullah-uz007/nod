'use strict';

// Nod's own settings: the server port, its auth token and the widget preferences.
// Stored in ~/.nod/config.json (or $NOD_HOME/config.json), readable only by you.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const brand = require('./brand');
const { DEFAULT_KEYS, isValidAccelerator } = require('./keys');

const POSITIONS = ['top-right', 'top-center', 'bottom-right', 'bottom-center'];
const THEMES = ['system', 'dark', 'light'];

function nodHome(env = process.env) {
  return env.NOD_HOME ? path.resolve(env.NOD_HOME) : path.join(os.homedir(), `.${brand.id}`);
}

function configPath(env = process.env) {
  return path.join(nodHome(env), 'config.json');
}

/** Touched when an agent runs the rule check, so Nod can show whether it really does. */
function checkedPath(home, agent) {
  return path.join(home, 'bridge', `checked-${agent}`);
}

function defaultPosition(platform = process.platform) {
  return platform === 'darwin' ? 'top-right' : 'bottom-right';
}

function defaults(platform = process.platform) {
  return {
    port: brand.defaultPort,
    token: null,
    hookTimeoutSec: 600,
    ui: {
      position: defaultPosition(platform),
      theme: 'system',
      sound: 'original',
      soundName: null,
      focus: false,
      island: false,
      islandAutoHide: false,
      islandAnchor: null,
      translate: false,
      claudeSound: 'default',
      codexSound: 'default',
      reminders: 'off',
      volume: 100,
      accent: null,
      shortcuts: true,
      allowKey: DEFAULT_KEYS.allow,
      denyKey: DEFAULT_KEYS.deny,
      paused: false,
      ruleToasts: true,
      finishedAfterSec: 60, // how long an agent has to work for a finished card; 0: always, null: never
    },
    history: { enabled: true },
  };
}

const isSeconds = (v) => Number.isInteger(v) && v >= 0 && v <= 86400;

function newToken() {
  return crypto.randomBytes(32).toString('hex');
}

function sanitize(raw, platform) {
  const base = defaults(platform);
  const cfg = raw && typeof raw === 'object' ? raw : {};
  const ui = cfg.ui && typeof cfg.ui === 'object' ? cfg.ui : {};
  const history = cfg.history && typeof cfg.history === 'object' ? cfg.history : {};
  const port = Number.isInteger(cfg.port) && cfg.port > 1023 && cfg.port < 65536 ? cfg.port : base.port;
  const timeout = Number.isInteger(cfg.hookTimeoutSec) && cfg.hookTimeoutSec >= 30 && cfg.hookTimeoutSec <= 86400
    ? cfg.hookTimeoutSec
    : base.hookTimeoutSec;
  const agentSound = value => ['original', 'mmhm', 'off'].includes(value) ? value : 'default';
  const allowKey = isValidAccelerator(ui.allowKey) ? ui.allowKey : base.ui.allowKey;
  const denyKey =
    isValidAccelerator(ui.denyKey) && ui.denyKey.toLowerCase() !== allowKey.toLowerCase() ? ui.denyKey : base.ui.denyKey;
  return {
    port,
    token: typeof cfg.token === 'string' && /^[a-f0-9]{32,128}$/.test(cfg.token) ? cfg.token : null,
    hookTimeoutSec: timeout,
    ui: {
      position: POSITIONS.includes(ui.position) ? ui.position : base.ui.position,
      theme: THEMES.includes(ui.theme) ? ui.theme : base.ui.theme,
      sound: ui.sound === false ? 'off' : ['original', 'mmhm', 'own', 'off'].includes(ui.sound)
        ? ui.sound : base.ui.sound,
      focus: ui.focus === true,
      island: ui.island === true,
      islandAutoHide: ui.islandAutoHide === true,
      islandAnchor: Array.isArray(ui.islandAnchor) && ui.islandAnchor.length === 2 &&
        ui.islandAnchor.every(v => Number.isFinite(v) && v >= 0 && v <= 1) ? ui.islandAnchor : null,
      translate: ui.translate === true,
      claudeSound: agentSound(ui.claudeSound),
      codexSound: agentSound(ui.codexSound),
      reminders: ['quiet', 'once', 'twice'].includes(ui.reminders) ? ui.reminders : 'off',
      volume: Number.isInteger(ui.volume) && ui.volume >= 0 && ui.volume <= 100 ? ui.volume : base.ui.volume,
      accent: typeof ui.accent === 'string' && /^#[a-f0-9]{6}$/i.test(ui.accent) ? ui.accent : null,
      soundName: typeof ui.soundName === 'string' && ui.soundName.length > 0 && ui.soundName.length <= 80
        && !/[\x00-\x1f\x7f-\x9f]/.test(ui.soundName) ? ui.soundName : null,
      shortcuts: typeof ui.shortcuts === 'boolean' ? ui.shortcuts : base.ui.shortcuts,
      allowKey,
      denyKey,
      paused: typeof ui.paused === 'boolean' ? ui.paused : base.ui.paused,
      ruleToasts: typeof ui.ruleToasts === 'boolean' ? ui.ruleToasts : base.ui.ruleToasts,
      finishedAfterSec: isSeconds(ui.finishedAfterSec) || ui.finishedAfterSec === null ? ui.finishedAfterSec : base.ui.finishedAfterSec,
    },
    history: { enabled: typeof history.enabled === 'boolean' ? history.enabled : base.history.enabled },
  };
}

function writeJsonAtomic(file, data, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, mode); } catch { /* best effort on Windows */ }
}

/** Reads the config, filling in defaults. Creates the file and a token when `create` is true. */
function loadConfig({ env = process.env, platform = process.platform, create = true } = {}) {
  const file = configPath(env);
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch (err) {
    if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
  }
  const cfg = sanitize(raw, platform);
  if (!cfg.token && create) {
    cfg.token = newToken();
    writeJsonAtomic(file, cfg);
  }
  return cfg;
}

function saveConfig(cfg, { env = process.env, platform = process.platform } = {}) {
  const clean = sanitize(cfg, platform);
  writeJsonAtomic(configPath(env), clean);
  return clean;
}

module.exports = {
  POSITIONS,
  THEMES,
  nodHome,
  configPath,
  checkedPath,
  defaults,
  defaultPosition,
  loadConfig,
  saveConfig,
  sanitize,
  newToken,
  writeJsonAtomic,
};
