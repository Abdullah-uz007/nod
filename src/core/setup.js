'use strict';

// Adds and removes Nod's PermissionRequest hooks in each agent's config.
//
// Rules this module follows:
// - Back up a file before changing it, and never touch a file it can't parse.
// - Change nothing when the right hook is already there (so Codex keeps trusting it).
// - Remove only Nod's own entries, and never shift the position of other Codex hooks,
//   because Codex keys its trust records by position.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { nodHome } = require('./config');

const STATUS_MESSAGE = 'Waiting for your answer in Nod';
const CLAUDE_URL_RE = /^http:\/\/(127\.0\.0\.1|localhost):\d+\/v1\/hooks\/claude$/;
const CODEX_CMD_RE = /nod-hook\.js/;

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// ---------- locations ----------

function claudeDir(env = process.env) {
  return env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(os.homedir(), '.claude');
}

function claudeSettingsPath(env = process.env) {
  return path.join(claudeDir(env), 'settings.json');
}

function codexDir(env = process.env) {
  return env.CODEX_HOME ? path.resolve(env.CODEX_HOME) : path.join(os.homedir(), '.codex');
}

function codexHooksPath(env = process.env) {
  return path.join(codexDir(env), 'hooks.json');
}

function codexConfigPath(env = process.env) {
  return path.join(codexDir(env), 'config.toml');
}

function onPath(command, env = process.env, platform = process.platform) {
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.join(dir, command + ext);
      try {
        if (fs.statSync(full).isFile()) return full;
      } catch {
        /* keep looking */
      }
    }
  }
  return null;
}

/** Which agents look installed on this machine. */
function detect(env = process.env) {
  return {
    claude: fs.existsSync(claudeDir(env)) || Boolean(onPath('claude', env)),
    codex: fs.existsSync(codexDir(env)) || Boolean(onPath('codex', env)),
  };
}

// ---------- file helpers ----------

function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { exists: false, data: {} };
    throw err;
  }
  text = text.replace(/^﻿/, '');
  if (!text.trim()) return { exists: true, data: {} };
  try {
    const data = JSON.parse(text);
    if (!isObj(data)) throw new Error('the top level must be an object');
    return { exists: true, data };
  } catch (err) {
    const e = new Error(`${file} isn't valid JSON, so Nod didn't change it. Fix the file and try again. (${err.message})`);
    e.code = 'NOD_BAD_JSON';
    throw e;
  }
}

function backup(file) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = `${file}.nod-backup-${stamp}`;
  fs.copyFileSync(file, dest);
  return dest;
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.nod-tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Removes handlers matching `isOurs`. A group left empty by that is dropped. */
function stripHandlers(groups, isOurs) {
  const out = [];
  let removed = 0;
  for (const g of Array.isArray(groups) ? groups : []) {
    if (!isObj(g) || !Array.isArray(g.hooks)) {
      out.push(g);
      continue;
    }
    const kept = g.hooks.filter((h) => !isOurs(h));
    removed += g.hooks.length - kept.length;
    if (kept.length === g.hooks.length) out.push(g);
    else if (kept.length) out.push({ ...g, hooks: kept });
  }
  return { groups: out, removed };
}

function findOurs(groups, isOurs) {
  const found = [];
  (Array.isArray(groups) ? groups : []).forEach((g, gi) => {
    if (isObj(g) && Array.isArray(g.hooks)) {
      g.hooks.forEach((h, hi) => {
        if (isOurs(h)) found.push({ gi, hi, handler: h, group: g });
      });
    }
  });
  return found;
}

function applyChange(file, exists, before, next) {
  if (same(before, next)) return { file, changed: false, backup: null };
  const bk = exists ? backup(file) : null;
  writeJson(file, next);
  return { file, changed: true, backup: bk };
}

// ---------- Claude Code ----------

function isNodClaude(h) {
  return isObj(h) && h.type === 'http' && typeof h.url === 'string' && CLAUDE_URL_RE.test(h.url);
}

function claudeHandler({ port, token, timeoutSec = 600 }) {
  return {
    type: 'http',
    url: `http://127.0.0.1:${port}/v1/hooks/claude`,
    headers: { Authorization: `Bearer ${token}` },
    timeout: timeoutSec,
    statusMessage: STATUS_MESSAGE,
  };
}

function installClaude({ env = process.env, port, token, timeoutSec = 600 }) {
  if (!port || !token) throw new Error('installClaude needs a port and a token');
  const file = claudeSettingsPath(env);
  const { exists, data } = readJson(file);
  const next = structuredClone(data);
  next.hooks = isObj(next.hooks) ? next.hooks : {};
  const wanted = { matcher: '*', hooks: [claudeHandler({ port, token, timeoutSec })] };
  const ours = findOurs(next.hooks.PermissionRequest, isNodClaude);

  if (ours.length === 1 && same(ours[0].group, wanted)) return { file, changed: false, backup: null };
  const { groups } = stripHandlers(next.hooks.PermissionRequest, isNodClaude);
  groups.push(wanted);
  next.hooks.PermissionRequest = groups;
  return applyChange(file, exists, data, next);
}

function uninstallClaude({ env = process.env } = {}) {
  const file = claudeSettingsPath(env);
  const { exists, data } = readJson(file);
  if (!exists || !isObj(data.hooks)) return { file, changed: false, backup: null };
  const next = structuredClone(data);
  const { groups, removed } = stripHandlers(next.hooks.PermissionRequest, isNodClaude);
  if (!removed) return { file, changed: false, backup: null };
  if (groups.length) next.hooks.PermissionRequest = groups;
  else delete next.hooks.PermissionRequest;
  if (!Object.keys(next.hooks).length) delete next.hooks;
  return applyChange(file, exists, data, next);
}

/** 'on' (matches this Nod), 'outdated' (another port or token), or 'off'. */
function statusClaude({ env = process.env, port, token, timeoutSec = 600 } = {}) {
  let data;
  try {
    ({ data } = readJson(claudeSettingsPath(env)));
  } catch {
    return 'off';
  }
  const ours = findOurs(isObj(data.hooks) ? data.hooks.PermissionRequest : null, isNodClaude);
  if (!ours.length) return 'off';
  const wanted = claudeHandler({ port, token, timeoutSec });
  return ours.some((o) => o.handler.url === wanted.url && same(o.handler.headers, wanted.headers)) ? 'on' : 'outdated';
}

// ---------- Codex ----------

/**
 * On Windows, the short 8.3 form of a path that contains spaces (C:\PROGRA~1\nodejs\node.exe).
 * A command with no quotes in it reaches cmd.exe intact however the agent passes it along.
 * Returns the path unchanged anywhere else, or if Windows has no short name for it.
 */
function windowsShortPath(p, platform = process.platform) {
  const full = String(p);
  if (platform !== 'win32' || !/\s/.test(full) || /["%]/.test(full) || !fs.existsSync(full)) return full;
  try {
    const out = execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', `for %A in ("${full}") do @echo %~sA`], {
      encoding: 'utf8',
      windowsVerbatimArguments: true,
      windowsHide: true,
      timeout: 5000,
    }).trim();
    return out && !/\s/.test(out) && fs.existsSync(out) ? out : full;
  } catch {
    return full;
  }
}

// Quote only when needed. Plain paths then survive however the agent hands the command
// to the shell, including cmd.exe's own rules for quotes after /C. (`~` is fine unquoted, which
// matters because every 8.3 short name has one.)
function quoteFor(platform, s) {
  const text = String(s);
  if (platform === 'win32') return /[\s"&()[\]{}^=;!'+,`%<>|]/.test(text) ? `"${text}"` : text;
  return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`;
}

/**
 * The command Codex runs for each approval. Codex runs hooks with cmd.exe on Windows and
 * the user's shell on macOS and Linux.
 * @param {object} o
 * @param {string} o.hookPath   Absolute path to bridge/nod-hook.js
 * @param {string} [o.node]     'node' to use PATH, or an absolute path to a Node-compatible runtime
 * @param {boolean} [o.runAsNode] Set when `node` is the packaged Nod app (Electron) itself
 */
function codexCommand({ hookPath, node = 'node', runAsNode = false, platform = process.platform }) {
  const exe = node === 'node' ? 'node' : quoteFor(platform, node);
  const cmd = `${exe} ${quoteFor(platform, hookPath)} codex`;
  if (!runAsNode) return cmd;
  // No quotes on Windows, so the line survives being escaped on its way to cmd.exe.
  // `1&&` with no space keeps the space out of the value.
  return platform === 'win32' ? `set ELECTRON_RUN_AS_NODE=1&& ${cmd}` : `ELECTRON_RUN_AS_NODE=1 ${cmd}`;
}

function isNodCodex(h) {
  return isObj(h) && h.type === 'command' && typeof h.command === 'string' && CODEX_CMD_RE.test(h.command);
}

function codexHandler({ command, timeoutSec = 600 }) {
  return { type: 'command', command, timeout: timeoutSec, statusMessage: STATUS_MESSAGE };
}

function codexWarnings(env) {
  const warnings = [];
  let toml = '';
  try {
    toml = fs.readFileSync(codexConfigPath(env), 'utf8');
  } catch {
    return warnings;
  }
  const features = /^\s*\[features\]\s*$([\s\S]*?)(?=^\s*\[|(?![\s\S]))/m.exec(toml);
  if (features && /^\s*(hooks|codex_hooks)\s*=\s*false\b/m.test(features[1])) {
    warnings.push('Hooks are turned off in config.toml ([features] hooks = false). Turn them on for Nod to work.');
  }
  if (/^\s*\[\[hooks\.(?!state\b)/m.test(toml)) {
    warnings.push('config.toml also defines hooks inline. Codex will load both files and warn at startup.');
  }
  return warnings;
}

function installCodex({ env = process.env, command, timeoutSec = 600 }) {
  if (!command) throw new Error('installCodex needs the bridge command');
  const file = codexHooksPath(env);
  const { exists, data } = readJson(file);
  const next = structuredClone(data);
  next.hooks = isObj(next.hooks) ? next.hooks : {};
  const groups = Array.isArray(next.hooks.PermissionRequest) ? next.hooks.PermissionRequest : [];
  const wanted = { matcher: '*', hooks: [codexHandler({ command, timeoutSec })] };
  const ours = findOurs(groups, isNodCodex);
  const ownGroup = ours.find((o) => o.group.hooks.length === 1);

  let nextGroups;
  if (ours.length === 1 && ownGroup) {
    // Replace in place so no other hook moves.
    nextGroups = groups.slice();
    nextGroups[ownGroup.gi] = wanted;
  } else {
    // Append at the end, so other hooks keep their positions and their trust.
    nextGroups = stripHandlers(groups, isNodCodex).groups;
    nextGroups.push(wanted);
  }
  next.hooks.PermissionRequest = nextGroups;
  const result = applyChange(file, exists, data, next);
  return { ...result, warnings: codexWarnings(env), needsTrust: result.changed };
}

function uninstallCodex({ env = process.env } = {}) {
  const file = codexHooksPath(env);
  const { exists, data } = readJson(file);
  if (!exists || !isObj(data.hooks)) return { file, changed: false, backup: null };
  const next = structuredClone(data);
  const { groups, removed } = stripHandlers(next.hooks.PermissionRequest, isNodCodex);
  if (!removed) return { file, changed: false, backup: null };
  if (groups.length) next.hooks.PermissionRequest = groups;
  else delete next.hooks.PermissionRequest;
  return applyChange(file, exists, data, next);
}

// ---------- the bridge copy ----------

/** Where the Codex hook's copy of the bridge script lives. */
function installedBridgePath(env = process.env) {
  return path.join(nodHome(env), 'bridge', 'nod-hook.js');
}

/**
 * Copies the bridge script into Nod's own folder and returns the copy's path. The Codex hook
 * runs this copy, so its command stays the same when Nod updates or the project moves. That
 * matters because Codex ties its trust to the exact command.
 */
function installBridge({ source, env = process.env }) {
  const target = installedBridgePath(env);
  const text = fs.readFileSync(source);
  let current = null;
  try {
    current = fs.readFileSync(target);
  } catch {
    /* not there yet */
  }
  if (!current || !current.equals(text)) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temp, text);
    try {
      fs.renameSync(temp, target);
    } catch {
      fs.rmSync(temp, { force: true });
      fs.writeFileSync(target, text);
    }
  }
  return target;
}

/** Brings an installed copy up to date with `source`. Returns false when there's no copy. */
function refreshBridge({ source, env = process.env }) {
  if (!fs.existsSync(installedBridgePath(env))) return false;
  installBridge({ source, env });
  return true;
}

/** The bridge script path inside a hook command, if there is one. */
function bridgePathIn(command) {
  const m = /"([^"]*nod-hook\.js)"|'([^']*nod-hook\.js)'|(\S*nod-hook\.js)/.exec(String(command));
  return m ? m[1] || m[2] || m[3] : null;
}

/**
 * 'on', 'outdated' or 'off'. With `command`, 'on' means exactly that command is installed.
 * Without it, 'on' means a Nod hook is installed and the bridge script it runs still exists.
 */
function statusCodex({ env = process.env, command } = {}) {
  let data;
  try {
    ({ data } = readJson(codexHooksPath(env)));
  } catch {
    return 'off';
  }
  const ours = findOurs(isObj(data.hooks) ? data.hooks.PermissionRequest : null, isNodCodex);
  if (!ours.length) return 'off';
  if (command) return ours.some((o) => o.handler.command === command) ? 'on' : 'outdated';
  return ours.some((o) => {
    const target = bridgePathIn(o.handler.command);
    return Boolean(target) && fs.existsSync(target);
  })
    ? 'on'
    : 'outdated';
}

module.exports = {
  STATUS_MESSAGE,
  claudeDir,
  claudeSettingsPath,
  codexDir,
  codexHooksPath,
  codexConfigPath,
  onPath,
  detect,
  claudeHandler,
  installClaude,
  uninstallClaude,
  statusClaude,
  codexCommand,
  codexHandler,
  installCodex,
  uninstallCodex,
  statusCodex,
  bridgePathIn,
  windowsShortPath,
  installedBridgePath,
  installBridge,
  refreshBridge,
  isNodClaude,
  isNodCodex,
};
