'use strict';

// The "History & rules" window: browse and export the decision history, and add or remove
// rules. Like the card, the page is sandboxed and can only call the handful of functions its
// preload script exposes. Every message is checked to come from this window's own page.

const path = require('node:path');
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme } = require('electron');
const { describeRule, ACTIONS } = require('../core/rules');

const ROOT = path.join(__dirname, '..', '..');
const PAGE = path.join(ROOT, 'src', 'renderer', 'panel.html');
const PRELOAD = path.join(ROOT, 'src', 'preload', 'panel-preload.js');
const ICON = path.join(ROOT, 'assets', 'icon-256.png');

/** Only the fields a rule has, as plain strings: nothing else from the page gets through. */
function pickRule(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const text = (v) => (v == null ? '' : String(v));
  return {
    action: text(o.action),
    agent: text(o.agent) || 'any',
    kind: text(o.kind),
    pattern: text(o.pattern),
    project: o.project ? text(o.project) : null,
    note: text(o.note),
    source: o.source === 'history' ? 'history' : 'panel',
  };
}

/** Rebuilds what a history entry asked for, so a rule can be suggested from it. */
function targetFromEntry(entry) {
  const t = entry.target || {};
  return {
    agent: entry.agent,
    cwd: entry.cwd,
    kind: entry.kind,
    risk: { level: entry.risk },
    private: { subject: { command: t.command || null, paths: t.paths || null, host: t.host || null, mcp: t.mcp || null } },
  };
}

class Panel {
  /**
   * @param {object} o
   * @param {import('../core/rules').RuleStore} o.rules
   * @param {import('../core/history').History} o.history
   * @param {(on: boolean) => void} o.setHistoryEnabled
   * @param {() => {agent: string, state: string, checkedAt: number|null}[]} o.coverage  Where rules hold.
   * @param {boolean} [o.debug]
   */
  constructor({ rules, history, setHistoryEnabled, coverage, debug = false }) {
    this.rules = rules;
    this.history = history;
    this.setHistoryEnabled = setHistoryEnabled;
    this.coverage = coverage;
    this.debug = debug;
    this.win = null;
    this.wire();
  }

  fromPanel(event) {
    const frame = event.senderFrame;
    return (
      Boolean(this.win) &&
      !this.win.isDestroyed() &&
      event.sender === this.win.webContents &&
      Boolean(frame) &&
      frame.parent === null &&
      frame.url.startsWith('file:') &&
      frame.url.endsWith('panel.html')
    );
  }

  state() {
    return {
      history: this.history.list({ limit: 1000 }),
      historyEnabled: this.history.enabled,
      chain: this.history.verify(),
      rules: this.rules.list().map((r) => ({ ...r, description: describeRule(r) })),
      problems: this.rules.problems,
      rulesError: this.rules.error,
      coverage: this.coverage(),
    };
  }

  wire() {
    const handle = (channel, fn) =>
      ipcMain.handle(channel, (event, ...args) => {
        if (!this.fromPanel(event)) throw new Error('Not allowed');
        return fn(...args);
      });

    handle('panel:load', () => this.state());

    handle('panel:add-rule', (raw) => {
      try {
        return { ok: true, rule: this.rules.add(pickRule(raw)) };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    });

    handle('panel:remove-rule', (id) => ({ ok: this.rules.remove(String(id)) }));

    handle('panel:suggest', (entryId, action) => {
      if (!ACTIONS.includes(action)) return null;
      const entry = this.history.readAll().find((e) => e.id === String(entryId));
      return entry ? this.rules.suggest(targetFromEntry(entry), action) : null;
    });

    handle('panel:clear-history', async () => {
      const { response } = await dialog.showMessageBox(this.win, {
        type: 'warning',
        title: 'Clear history',
        message: 'Clear the whole history?',
        detail: "Every recorded request and answer is deleted from this computer. This can't be undone.",
        buttons: ['Clear history', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (response !== 0) return { ok: false };
      this.history.clear();
      this.refresh();
      return { ok: true };
    });

    handle('panel:export', async () => {
      const day = new Date().toISOString().slice(0, 10);
      const { canceled, filePath } = await dialog.showSaveDialog(this.win, {
        title: 'Export history',
        defaultPath: path.join(app.getPath('documents'), `nod-history-${day}.csv`),
        filters: [
          { name: 'Spreadsheet (CSV)', extensions: ['csv'] },
          { name: 'JSON', extensions: ['json'] },
        ],
      });
      if (canceled || !filePath) return { ok: false };
      const count = this.history.exportTo(filePath);
      shell.showItemInFolder(filePath);
      return { ok: true, count, file: path.basename(filePath) };
    });

    handle('panel:set-history', (on) => {
      this.setHistoryEnabled(Boolean(on));
      return { ok: true };
    });

    handle('panel:reveal', (which) => {
      shell.showItemInFolder(which === 'history' ? this.history.file : this.rules.file);
      return { ok: true };
    });
  }

  open() {
    if (this.win && !this.win.isDestroyed()) {
      if (this.win.isMinimized()) this.win.restore();
      this.win.show();
      this.win.focus();
      return;
    }
    this.win = new BrowserWindow({
      width: 880,
      height: 640,
      minWidth: 640,
      minHeight: 440,
      show: false,
      title: 'Nod: history and rules',
      icon: process.platform === 'darwin' ? undefined : ICON,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#111114' : '#f6f6f8',
      autoHideMenuBar: true,
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
        devTools: this.debug,
      },
    });
    this.win.setMenuBarVisibility(false);
    this.win.once('ready-to-show', () => {
      if (!this.win) return;
      this.win.show();
      if (process.platform === 'darwin') app.focus({ steal: true });
    });
    this.win.on('closed', () => {
      this.win = null;
    });
    this.win.loadFile(PAGE);
  }

  /** Tells an open window that the history or the rules changed. */
  refresh() {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send('panel:changed');
  }

  close() {
    if (this.win && !this.win.isDestroyed()) this.win.close();
  }
}

module.exports = { Panel, pickRule, targetFromEntry };
