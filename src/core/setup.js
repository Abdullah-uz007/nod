'use strict';

// Adds and removes Nod's hooks in each agent's config: PermissionRequest brings the agent's
// questions to the card, PreToolUse checks your rules before every action, and Stop tells Nod
// that the agent has finished. (Claude Code has a second one, StopFailure, for when an error
// ended the work.)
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
const { nodHome, checkedPath } = require('./config');
const { bundle } = require('./bundle');

const STATUS_MESSAGE = 'Waiting for your answer in Nod';
const CHECK_MESSAGE = 'Checking your Nod rules';
const FINISHED_MESSAGE = 'Telling Nod it has finished';
const FINISHED_SEC = 10; // Nod answers at once
const FINISHED = { claude: ['Stop', 'StopFailure'], codex: ['Stop'] };
const CLAUDE_URL_RE = /^http:\/\/(127\.0\.0\.1|localhost):\d+\/v1\/hooks\/claude$/;
const BRIDGE_RE = /nod-hook\.js/;
const CHECK_RE = /nod-rules\.js/;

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

/**
 * Node's full path, for hooks that have to keep finding it, or null. The entry on PATH outlives
 * updates, where the real folder often has the version in its name.
 */
function findNode(env = process.env, platform = process.platform) {
  const node = onPath('node', env, platform);
  // Claude Code starts the program without a shell, so a .cmd file won't do.
  if (!node || (platform === 'win32' && !/\.exe$/i.test(node))) return null;
  // fnm's entry is the exception: it lasts as long as the terminal it was made for.
  return node.includes('fnm_multishells') ? fs.realpathSync(node) : node;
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

/**
 * Puts `wanted` where Nod's group already is, or at the end. Other hooks never move, because
 * Codex ties its trust to a hook's position.
 */
function placeGroup(groups, isOurs, wanted) {
  const list = Array.isArray(groups) ? groups : [];
  const ours = findOurs(list, isOurs);
  if (ours.length === 1 && ours[0].group.hooks.length === 1) return list.map((g, i) => (i === ours[0].gi ? wanted : g));
  return [...stripHandlers(list, isOurs).groups, wanted];
}

/** Takes Nod's hooks out of an event, and the event itself when nothing else is left in it. */
function dropHooks(hooks, event, isOurs) {
  const { groups, removed } = stripHandlers(hooks[event], isOurs);
  if (!removed) return 0;
  if (groups.length) hooks[event] = groups;
  else delete hooks[event];
  return removed;
}

/** Whether what an installed hook runs is still there. */
function runs(handler) {
  const args = Array.isArray(handler.args) ? handler.args.map(String) : [];
  const script = args.find((a) => /nod-(?:hook|rules)\.js$/.test(a)) || scriptIn(commandOf(handler));
  if (!script || ![script, fromCmd(script)].some((file) => fs.existsSync(file))) return false;
  return !args.length || !path.isAbsolute(handler.command) || fs.existsSync(handler.command);
}

/** Whether Nod hears when an agent has finished. */
function reportsFinish(agent, hooks) {
  return FINISHED[agent].every((event) => findOurs(hooks[event], isNodBridge).some(({ handler }) => runs(handler)));
}

function applyChange(file, exists, before, next) {
  if (same(before, next)) return { file, changed: false, backup: null };
  const bk = exists ? backup(file) : null;
  writeJson(file, next);
  return { file, changed: true, backup: bk };
}

// What a hook runs: Claude Code has a program and its arguments, Codex a command.
const commandOf = (h) => [h.command, ...(Array.isArray(h.args) ? h.args : [])].join(' ');

/** Nod's rule check in either agent's config. */
function isNodCheck(h) {
  return isObj(h) && h.type === 'command' && CHECK_RE.test(commandOf(h));
}

/** Nod's bridge in either agent's config. It brings Codex's questions, and tells Nod when an agent has finished. */
function isNodBridge(h) {
  return isObj(h) && h.type === 'command' && BRIDGE_RE.test(commandOf(h));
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

/**
 * How Claude Code starts one of Nod's scripts: a program and its arguments, with no shell between.
 * @param {object} o
 * @param {string} o.script       Absolute path to nod-hook.js or nod-rules.js
 * @param {string[]} [o.words]    What the script gets
 * @param {string} o.node         Absolute path to a Node-compatible runtime
 * @param {boolean} [o.runAsNode] Set when `node` is the packaged Nod app (Electron) itself
 */
function claudeCommand({ script, words = ['claude'], node, runAsNode = false, platform = process.platform }) {
  if (!runAsNode) return { command: node, args: [script, ...words] };
  // Nod's own runtime needs a variable set, which these programs do.
  if (platform === 'win32') {
    // Claude Code puts quotes around arguments with spaces, so each path is an argument of its own.
    const word = (file) => (/\s/.test(file) ? file : forCmd(file));
    const args = ['/d', '/c', 'set', 'ELECTRON_RUN_AS_NODE=1&&', word(node), word(script), ...words];
    return { command: comspec(), args };
  }
  return { command: '/usr/bin/env', args: ['ELECTRON_RUN_AS_NODE=1', node, script, ...words] };
}

/** The rule check's command. "block": if the check can't run, the action doesn't either. */
function claudeCheck(o) {
  // Not with Nod's own runtime: removing the app would leave Claude Code unable to do anything.
  return { ...claudeCommand(o), ...(!o.runAsNode && { onFailure: 'block' }) };
}

/** What Claude Code runs when it has finished. */
function claudeReport(o) {
  return claudeCommand({ ...o, words: ['finished', 'claude'] });
}

/**
 * @param {object} o
 * @param {object} o.check   What runs the rule check (see claudeCheck)
 * @param {object} o.report  What tells Nod that Claude Code has finished (see claudeReport)
 */
function installClaude({ env = process.env, port, token, timeoutSec = 600, check, report }) {
  if (!port || !token || !check || !report) throw new Error('installClaude needs a port, a token and both commands');
  const file = claudeSettingsPath(env);
  const { exists, data } = readJson(file);
  const next = structuredClone(data);
  next.hooks = isObj(next.hooks) ? next.hooks : {};
  const card = { matcher: '*', hooks: [claudeHandler({ port, token, timeoutSec })] };
  next.hooks.PermissionRequest = placeGroup(next.hooks.PermissionRequest, isNodClaude, card);
  const rules = { matcher: '*', hooks: [{ type: 'command', ...check, timeout: 30 }] };
  next.hooks.PreToolUse = placeGroup(next.hooks.PreToolUse, isNodCheck, rules);
  const finished = { matcher: '*', hooks: [{ type: 'command', ...report, timeout: FINISHED_SEC }] };
  for (const event of FINISHED.claude) next.hooks[event] = placeGroup(next.hooks[event], isNodBridge, finished);
  const result = applyChange(file, exists, data, next);
  if (!same(data.hooks?.PreToolUse, next.hooks.PreToolUse)) forgetCheck('claude', env);
  return result;
}

function uninstallClaude({ env = process.env } = {}) {
  const file = claudeSettingsPath(env);
  const { exists, data } = readJson(file);
  if (!exists || !isObj(data.hooks)) return { file, changed: false, backup: null };
  const next = structuredClone(data);
  let removed = dropHooks(next.hooks, 'PermissionRequest', isNodClaude) + dropHooks(next.hooks, 'PreToolUse', isNodCheck);
  for (const event of FINISHED.claude) removed += dropHooks(next.hooks, event, isNodBridge);
  if (removed && !Object.keys(next.hooks).length) delete next.hooks;
  return applyChange(file, exists, data, next);
}

/** A hook that changed hasn't run yet. In Codex it also has to be trusted again. */
function forgetCheck(agent, env) {
  fs.rmSync(checkedPath(nodHome(env), agent), { force: true });
}

/**
 * 'on' (matches this Nod), 'partly' (only the hooks that report a finish are missing or broken),
 * 'outdated' (another port or token, or no working rule check), or 'off'.
 */
function statusClaude({ env = process.env, port, token, timeoutSec = 600 } = {}) {
  let data;
  try {
    ({ data } = readJson(claudeSettingsPath(env)));
  } catch {
    return 'off';
  }
  const hooks = isObj(data.hooks) ? data.hooks : {};
  const cards = findOurs(hooks.PermissionRequest, isNodClaude);
  const checks = findOurs(hooks.PreToolUse, isNodCheck);
  if (!cards.length && !checks.length) return 'off';
  const wanted = claudeHandler({ port, token, timeoutSec });
  const current = cards.some((o) => o.handler.url === wanted.url && same(o.handler.headers, wanted.headers));
  if (!current || !checks.some((o) => runs(o.handler))) return 'outdated';
  return reportsFinish('claude', hooks) ? 'on' : 'partly';
}

// ---------- Codex ----------

/** How long Codex lets a Nod hook run. The rule check gets it too, to answer before it's over. */
const CODEX_TIMEOUT_SEC = 600;

const comspec = () => process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe';

// A caret makes cmd.exe's own characters ordinary.
const forCmd = (text) => String(text).replace(/[&()^<>|;,=]/g, '^$&');
const fromCmd = (text) => String(text).replace(/\^(.)/g, '$1');

/**
 * On Windows, the short 8.3 form of a path that contains spaces (C:\PROGRA~1\nodejs\node.exe).
 * Every shell understands it without quotes. Returns the path unchanged anywhere else, or if
 * Windows has no short name for it: drives other than C: often don't.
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

function quoted(s) {
  const text = String(s);
  return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`;
}

/** Paths that PowerShell and cmd.exe both take as they are. */
const PLAIN = /^[\p{L}\p{N}\\/:._~+-]+$/u;

/**
 * The command for one of Codex's hooks. Codex runs hooks in the shell it uses for the session:
 * PowerShell on Windows, or cmd.exe when it knows none, and the user's shell on macOS and Linux.
 * @param {object} o
 * @param {string} o.script     Absolute path to nod-hook.js or nod-rules.js
 * @param {string} [o.args]     What the script gets: the agent, "finished codex" when it reports a
 *   finish, or for the rule check the agent and its time limit
 * @param {string} o.node       Absolute path to a Node-compatible runtime
 * @param {boolean} [o.runAsNode] Set when `node` is the packaged Nod app (Electron) itself
 */
function codexCommand({ script, args = 'codex', node, runAsNode = false, platform = process.platform }) {
  if (platform !== 'win32') return `${runAsNode ? 'ELECTRON_RUN_AS_NODE=1 ' : ''}${quoted(node)} ${quoted(script)} ${args}`;
  if (!runAsNode && [node, script].every((file) => PLAIN.test(file))) return `${node} ${script} ${args}`;
  // PowerShell and cmd.exe write everything else differently, so it goes to a cmd.exe of its own,
  // in one pair of quotes. There's no room for more quotes in there, so the script and the
  // program are found by name: in Nod's folder, and on a PATH with only the program's folder.
  // Never in the folder Codex works in, where a project could have put its own node.exe.
  const { dirname, basename } = path.win32;
  const steps = [
    ...(runAsNode ? ['set ELECTRON_RUN_AS_NODE=1'] : []),
    `set PATH=${forCmd(dirname(node))}`,
    `cd /d ${forCmd(dirname(script))}`,
    `${basename(node)} ${basename(script)} ${args}`,
  ];
  // `&&` right after a value keeps the space out of it.
  return `${comspec()} /d /c "${steps.join('&& ')}"`;
}

function codexHandler({ command, timeoutSec = 600, statusMessage = STATUS_MESSAGE }) {
  return { type: 'command', command, timeout: timeoutSec, statusMessage };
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

/**
 * @param {object} o
 * @param {string} o.command        What brings questions to the card
 * @param {string} o.checkCommand   What runs the rule check
 * @param {string} o.reportCommand  What tells Nod that Codex has finished
 */
function installCodex({ env = process.env, command, checkCommand, reportCommand }) {
  if (!command || !checkCommand || !reportCommand) throw new Error('installCodex needs all three commands');
  const file = codexHooksPath(env);
  const { exists, data } = readJson(file);
  const next = structuredClone(data);
  next.hooks = isObj(next.hooks) ? next.hooks : {};
  const card = { matcher: '*', hooks: [codexHandler({ command, timeoutSec: CODEX_TIMEOUT_SEC })] };
  next.hooks.PermissionRequest = placeGroup(next.hooks.PermissionRequest, isNodBridge, card);
  const rules = { matcher: '*', hooks: [codexHandler({ command: checkCommand, timeoutSec: CODEX_TIMEOUT_SEC, statusMessage: CHECK_MESSAGE })] };
  next.hooks.PreToolUse = placeGroup(next.hooks.PreToolUse, isNodCheck, rules);
  const finished = { matcher: '*', hooks: [codexHandler({ command: reportCommand, timeoutSec: FINISHED_SEC, statusMessage: FINISHED_MESSAGE })] };
  for (const event of FINISHED.codex) next.hooks[event] = placeGroup(next.hooks[event], isNodBridge, finished);
  const result = applyChange(file, exists, data, next);
  if (!same(data.hooks?.PreToolUse, next.hooks.PreToolUse)) forgetCheck('codex', env);
  return { ...result, warnings: codexWarnings(env), needsTrust: result.changed };
}

function uninstallCodex({ env = process.env } = {}) {
  const file = codexHooksPath(env);
  const { exists, data } = readJson(file);
  if (!exists || !isObj(data.hooks)) return { file, changed: false, backup: null };
  const next = structuredClone(data);
  dropHooks(next.hooks, 'PreToolUse', isNodCheck);
  for (const event of ['PermissionRequest', ...FINISHED.codex]) dropHooks(next.hooks, event, isNodBridge);
  return applyChange(file, exists, data, next);
}

// ---------- the bridge copy ----------

/** Where the hooks' copy of the bridge script lives. */
function installedBridgePath(env = process.env) {
  return path.join(nodHome(env), 'bridge', 'nod-hook.js');
}

/**
 * Copies the bridge script into Nod's own folder and returns the copy's path. The hooks run
 * this copy, so their command stays the same when Nod updates or the project moves. That
 * matters because Codex ties its trust to the exact command.
 */
function installBridge({ source, env = process.env }) {
  return writeOwn(installedBridgePath(env), fs.readFileSync(source));
}

/** Writes one of Nod's own scripts in one step, and only when it changed. */
function writeOwn(target, text) {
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

/** Where the rule check lives: next to the bridge, as one file that needs nothing else. */
function installedCheckPath(env = process.env) {
  return path.join(nodHome(env), 'bridge', 'nod-rules.js');
}

/** Writes the rule check into Nod's own folder and returns its path. */
function installCheck({ env = process.env } = {}) {
  // The rules are the ones next to the script, whatever NOD_HOME says where the agent runs.
  const text = bundle('check', "load('check').main({ home: require('node:path').dirname(__dirname) });");
  return writeOwn(installedCheckPath(env), Buffer.from(text));
}

/** When this agent last ran the rule check (a time in ms), or null if it never did. */
function checkedAt(agent, env = process.env) {
  try {
    return fs.statSync(checkedPath(nodHome(env), agent)).mtimeMs;
  } catch {
    return null;
  }
}

/** Brings installed copies up to date. Returns false when there are none. */
function refreshBridge({ source, env = process.env }) {
  const bridge = fs.existsSync(installedBridgePath(env));
  const check = fs.existsSync(installedCheckPath(env));
  if (bridge) installBridge({ source, env });
  if (check) installCheck({ env });
  return bridge || check;
}

/** The path of Nod's script inside a hook command, if there is one. */
function scriptIn(command) {
  const m = /"([^"]*nod-(?:hook|rules)\.js)"|'([^']*nod-(?:hook|rules)\.js)'|(\S*nod-(?:hook|rules)\.js)/.exec(String(command));
  if (!m) return null;
  const folder = /\bcd \/d (.+?)&& /.exec(command);
  return folder ? path.win32.join(fromCmd(folder[1]), m[3]) : m[1] || m[2] || m[3];
}

/**
 * 'on', 'partly', 'outdated' or 'off', like statusClaude. With the commands, 'on' means exactly
 * those are installed. Without them, 'on' means that the scripts Nod's hooks run still exist.
 */
function statusCodex({ env = process.env, command, checkCommand } = {}) {
  let data;
  try {
    ({ data } = readJson(codexHooksPath(env)));
  } catch {
    return 'off';
  }
  const hooks = isObj(data.hooks) ? data.hooks : {};
  const cards = findOurs(hooks.PermissionRequest, isNodBridge);
  const checks = findOurs(hooks.PreToolUse, isNodCheck);
  if (!cards.length && !checks.length) return 'off';
  const works = (found, wanted) => found.some(({ handler }) => (wanted ? handler.command === wanted : runs(handler)));
  if (!works(cards, command) || !works(checks, checkCommand)) return 'outdated';
  return reportsFinish('codex', hooks) ? 'on' : 'partly';
}

module.exports = {
  STATUS_MESSAGE,
  claudeDir,
  claudeSettingsPath,
  codexDir,
  codexHooksPath,
  codexConfigPath,
  onPath,
  findNode,
  detect,
  CODEX_TIMEOUT_SEC,
  claudeHandler,
  claudeCheck,
  claudeReport,
  installClaude,
  uninstallClaude,
  statusClaude,
  codexCommand,
  codexHandler,
  installCodex,
  uninstallCodex,
  statusCodex,
  scriptIn,
  windowsShortPath,
  installedBridgePath,
  installBridge,
  installedCheckPath,
  installCheck,
  checkedAt,
  refreshBridge,
  isNodClaude,
  isNodBridge,
  isNodCheck,
};
