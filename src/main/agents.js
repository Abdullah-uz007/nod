'use strict';

// Connects and disconnects Claude Code and Codex from the tray. Every change is confirmed
// first, names the exact file it touches, and backs that file up.

const path = require('node:path');
const { app, dialog } = require('electron');
const brand = require('../core/brand');
const setup = require('../core/setup');

// The Codex hook runs a copy of the bridge kept in Nod's own folder (see setup.installBridge),
// so its command survives app updates and project moves. (An AppImage even runs from a new
// temporary folder every time it starts.)
const bridgeSource = () =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'bridge', 'nod-hook.js')
    : path.join(app.getAppPath(), 'bridge', 'nod-hook.js');

/** Keeps an installed bridge copy in step with this version of Nod. */
function refreshBridge() {
  setup.refreshBridge({ source: bridgeSource() });
}

/** The command Codex runs for each approval. */
function bridgeCommand() {
  const short = setup.windowsShortPath;
  const hookPath = short(setup.installBridge({ source: bridgeSource() }));
  if (!app.isPackaged) {
    const node = setup.onPath('node');
    if (node) return setup.codexCommand({ hookPath, node: short(node) });
  }
  // Packaged builds run the bridge with Nod's own runtime, so Node doesn't need to be installed.
  const runtime = process.env.APPIMAGE || process.execPath;
  return setup.codexCommand({ hookPath, node: short(runtime), runAsNode: true });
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
  };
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

async function connectClaude(config) {
  const file = setup.claudeSettingsPath();
  const go = await confirm({
    title: 'Connect Claude Code',
    message: `Connect Claude Code to ${brand.name}?`,
    detail:
      `${brand.name} will add a permission hook to:\n${file}\n\n` +
      'Your other settings stay as they are, and the file is backed up first. ' +
      `If ${brand.name} isn't running, Claude Code asks you in its own window as usual.`,
    ok: 'Connect',
  });
  if (!go) return false;
  try {
    const result = setup.installClaude({ port: config.port, token: config.token, timeoutSec: config.hookTimeoutSec });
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
    detail: `${brand.name} will remove its hook from:\n${file}\n\nClaude Code goes back to asking in its own window.`,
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
  '• Codex app: open Settings → Hooks (or the "Review hooks" prompt) and trust the Nod hook.\n' +
  '• Codex CLI: run /hooks and trust it.\n\n' +
  'Until then, Codex keeps asking you in its own window.';

async function connectCodex() {
  const file = setup.codexHooksPath();
  const go = await confirm({
    title: 'Connect Codex',
    message: `Connect Codex to ${brand.name}?`,
    detail:
      `${brand.name} will add a permission hook to:\n${file}\n\n` +
      'Other hooks stay as they are, and the file is backed up first. ' +
      'Codex will ask you to approve the new hook once.',
    ok: 'Connect',
  });
  if (!go) return false;
  try {
    const result = setup.installCodex({ command: bridgeCommand() });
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
    detail: `${brand.name} will remove its hook from:\n${file}\n\nCodex goes back to asking in its own window.`,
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

module.exports = { status, bridgeCommand, refreshBridge, bringForward, connectClaude, disconnectClaude, connectCodex, disconnectCodex };
