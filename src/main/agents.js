'use strict';

// Connects and disconnects Claude Code and Codex from the tray. Every change is confirmed
// first, names the exact file it touches, and backs that file up.

const path = require('node:path');
const { app, dialog } = require('electron');
const brand = require('../core/brand');
const setup = require('../core/setup');

// The hooks run copies of Nod's scripts kept in its own folder (see setup.installBridge and
// setup.installCheck), so their commands survive app updates and project moves. (An AppImage
// even runs from a new temporary folder every time it starts.)
const bridgeSource = () =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'bridge', 'nod-hook.js')
    : path.join(app.getAppPath(), 'bridge', 'nod-hook.js');

/** Keeps installed copies of Nod's scripts in step with this version of Nod. */
function refreshBridge() {
  setup.refreshBridge({ source: bridgeSource() });
}

/** Nod's own runtime, so Node doesn't need to be installed. */
const ownRuntime = () => ({ node: process.env.APPIMAGE || process.execPath, runAsNode: true });

function nodeOnPath() {
  const node = setup.findNode();
  return node ? { node } : null;
}

/** Node starts faster, if it's there. That counts for what the agent waits for each time. */
const fastRuntime = () => nodeOnPath() || ownRuntime();

function codexCommand(script, { node, runAsNode }, args) {
  const short = setup.windowsShortPath;
  return setup.codexCommand({ script: short(script), node: short(node), runAsNode, args });
}

const installBridge = () => setup.installBridge({ source: bridgeSource() });

/** The command Codex runs for each approval, or when it has finished. */
function bridgeCommand(args) {
  const runtime = (!app.isPackaged && nodeOnPath()) || ownRuntime();
  return codexCommand(installBridge(), runtime, args);
}

/** The command Codex runs before each action. */
function checkCommand() {
  return codexCommand(setup.installCheck(), fastRuntime(), `codex ${setup.CODEX_TIMEOUT_SEC}`);
}

/** The program Claude Code runs before each action. */
function claudeCheck() {
  return setup.claudeCheck({ script: setup.installCheck(), ...fastRuntime() });
}

/** The program Claude Code runs when it has finished. */
function claudeReport() {
  return setup.claudeReport({ script: installBridge(), ...fastRuntime() });
}

function safely(fn, fallback) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function status(config) {
  return {
    installed: safely(() => setup.detect(), { claude: false, codex: false }),
    claude: safely(() => setup.statusClaude({ port: config.port, token: config.token, timeoutSec: config.hookTimeoutSec }), 'off'),
    codex: safely(() => setup.statusCodex({}), 'off'),
    checked: { claude: setup.checkedAt('claude'), codex: setup.checkedAt('codex') },
  };
}

/**
 * Whether never-allow and always-ask rules hold in every mode, for each agent on this computer:
 * 'on', 'waiting' (connected, but the check hasn't run yet), 'outdated' (reconnect) or 'off'.
 */
function coverage(config) {
  const now = status(config);
  return ['claude', 'codex']
    .filter((agent) => now.installed[agent] || now[agent] !== 'off')
    .map((agent) => ({
      agent,
      state: ['on', 'partly'].includes(now[agent]) ? (now.checked[agent] ? 'on' : 'waiting') : now[agent],
      checkedAt: now.checked[agent],
    }));
}

function installClaude(config) {
  return setup.installClaude({
    port: config.port,
    token: config.token,
    timeoutSec: config.hookTimeoutSec,
    check: claudeCheck(),
    report: claudeReport(),
  });
}

function installCodex() {
  return setup.installCodex({
    command: bridgeCommand('codex'),
    checkCommand: checkCommand(),
    reportCommand: bridgeCommand('finished codex'),
  });
}

/** A menu bar app isn't the active app on macOS, so its dialogs could open behind other windows. */
function bringForward() {
  if (process.platform === 'darwin') app.focus({ steal: true });
}

async function confirm({ title, message, detail, ok }) {
  bringForward();
  const { response } = await dialog.showMessageBox({
    type: 'question',
    title,
    message,
    detail,
    buttons: [ok, 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  return response === 0;
}

function inform({ title, message, detail }) {
  return dialog.showMessageBox({ type: 'info', title, message, detail, buttons: ['OK'], noLink: true });
}

function fail(title, err) {
  dialog.showErrorBox(title, err && err.message ? err.message : String(err));
}

function backupNote(result) {
  return result.backup ? `\n\nThe previous version was saved as:\n${result.backup}` : '';
}

/** What Nod's hooks are for, in the words of the dialogs that ask you about them. */
const purposes = (agentName, delay) =>
  `• Permission requests${agentName === 'Claude Code' ? ' and questions' : ''} come up on the card.\n` +
  '• Your never-allow and always-ask rules are checked before every action, in every mode. ' +
  `This adds about a ${delay} of a second to each.\n` +
  `• When ${agentName} is done with something longer, a card tells you.\n\n`;

async function connectClaude(config) {
  const file = setup.claudeSettingsPath();
  const go = await confirm({
    title: 'Connect Claude Code',
    message: `Connect Claude Code to ${brand.name}?`,
    detail:
      `${brand.name} will add its hooks to:\n${file}\n\n` +
      purposes('Claude Code', 'tenth') +
      'Your other settings stay as they are, and the file is backed up first. ' +
      `If ${brand.name} isn't running, Claude Code asks you in its own window as usual, and those rules still hold.`,
    ok: 'Connect',
  });
  if (!go) return false;
  try {
    const result = installClaude(config);
    await inform({
      title: 'Claude Code connected',
      message: 'Claude Code is connected',
      detail: `Restart any Claude Code sessions that are already running so they pick it up.${backupNote(result)}`,
    });
    return true;
  } catch (err) {
    fail('Could not connect Claude Code', err);
    return false;
  }
}

async function disconnectClaude() {
  const file = setup.claudeSettingsPath();
  const go = await confirm({
    title: 'Disconnect Claude Code',
    message: 'Disconnect Claude Code?',
    detail:
      `${brand.name} will remove its hooks from:\n${file}\n\n` +
      'Claude Code goes back to asking in its own window, and your Nod rules no longer apply to it.',
    ok: 'Disconnect',
  });
  if (!go) return false;
  try {
    setup.uninstallClaude();
    return true;
  } catch (err) {
    fail('Could not disconnect Claude Code', err);
    return false;
  }
}

const CODEX_TRUST =
  'Codex runs a new hook only after you approve it:\n' +
  '• Codex app: open Settings → Hooks (or the "Review hooks" prompt) and trust the Nod hooks.\n' +
  '• Codex CLI: run /hooks and trust them.\n\n' +
  'Until then, Codex works as if they weren\'t there: it asks you in its own window, and your rules don\'t apply to it.';

async function connectCodex() {
  const file = setup.codexHooksPath();
  const go = await confirm({
    title: 'Connect Codex',
    message: `Connect Codex to ${brand.name}?`,
    detail:
      `${brand.name} will add its hooks to:\n${file}\n\n` +
      purposes('Codex', process.platform === 'win32' ? 'third' : 'tenth') +
      'Other hooks stay as they are, and the file is backed up first. ' +
      'Codex will ask you to approve the new hooks once.',
    ok: 'Connect',
  });
  if (!go) return false;
  try {
    const result = installCodex();
    const warnings = result.warnings.length ? `\n\nHeads up:\n• ${result.warnings.join('\n• ')}` : '';
    await inform({
      title: 'Codex connected',
      message: result.changed ? 'One more step in Codex' : 'Codex is already connected',
      detail: `${CODEX_TRUST}${warnings}${backupNote(result)}`,
    });
    return true;
  } catch (err) {
    fail('Could not connect Codex', err);
    return false;
  }
}

async function disconnectCodex() {
  const file = setup.codexHooksPath();
  const go = await confirm({
    title: 'Disconnect Codex',
    message: 'Disconnect Codex?',
    detail:
      `${brand.name} will remove its hooks from:\n${file}\n\n` +
      'Codex goes back to asking in its own window, and your Nod rules no longer apply to it.',
    ok: 'Disconnect',
  });
  if (!go) return false;
  try {
    setup.uninstallCodex();
    return true;
  } catch (err) {
    fail('Could not disconnect Codex', err);
    return false;
  }
}

module.exports = {
  status,
  coverage,
  installClaude,
  installCodex,
  refreshBridge,
  bringForward,
  connectClaude,
  disconnectClaude,
  connectCodex,
  disconnectCodex,
};
