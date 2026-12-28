'use strict';

// Renders every card type in a hidden window and saves PNGs to docs/images/ (npm run screenshots).
// It uses the real renderer and the real normalizer, fed with the demo payloads.
// Nothing is shown on screen and nothing is sent anywhere.
//
//   npm run screenshots                 all scenes
//   npm run screenshots -- claude-edit  only scenes whose file name contains "claude-edit"

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, nativeTheme } = require('electron');
const { normalize } = require('../src/core/normalize');
const { readFinish } = require('../src/core/finish');
const { demoPayloads, demoFinish } = require('../src/core/demo');

// A throwaway browser profile, so zoom levels or caches never leak in from (or out to) other runs.
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nod-shots-'));
app.setPath('userData', TEMP);

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'images');
const SCALE = 2;
const WIDTH = 380 + 64 * 2; // card + capture padding, in CSS pixels
const SETTLE_MS = 700;

const SCENES = [
  { file: 'hero-dark.png', theme: 'dark', demos: ['codex-push', 'claude-edit', 'claude-web'] },
  { file: 'hero-light.png', theme: 'light', demos: ['claude-bash', 'codex-patch'] },
  { file: 'claude-command-dark.png', theme: 'dark', demos: ['claude-bash'] },
  { file: 'claude-command-light.png', theme: 'light', demos: ['claude-bash'] },
  { file: 'claude-question-dark.png', theme: 'dark', demos: ['claude-question'] },
  // The first question is answered, and the second has two answers ticked.
  { file: 'claude-questions-light.png', theme: 'light', demos: ['claude-questions'], choose: [0, 0, 2] },
  { file: 'claude-edit-dark.png', theme: 'dark', demos: ['claude-edit'] },
  { file: 'codex-patch-dark.png', theme: 'dark', demos: ['codex-patch'] },
  { file: 'codex-patch-light.png', theme: 'light', demos: ['codex-patch'] },
  { file: 'claude-web-light.png', theme: 'light', demos: ['claude-web'] },
  { file: 'claude-write-dark.png', theme: 'dark', demos: ['claude-write'] },
  { file: 'claude-mcp-light.png', theme: 'light', demos: ['claude-mcp'] },
  { file: 'claude-powershell-dark.png', theme: 'dark', demos: ['claude-powershell'] },
  {
    file: 'codex-always-ask-dark.png',
    theme: 'dark',
    demos: ['codex-push'],
    card: { rule: { pattern: 'git push*', note: 'I want to see every push' }, held: true, alwaysAllow: null },
  },
  { file: 'claude-finished-dark.png', theme: 'dark', demos: ['claude-finished'] },
  {
    file: 'codex-finished-light.png',
    theme: 'light',
    demos: ['claude-finished'],
    card: {
      agent: 'codex',
      agentName: 'Codex',
      title: 'Finished in 4 min',
      chat: 'Flaky sign-in test',
      words: 'The test failed whenever midnight passed while it ran. It uses a fixed time now, and 50 runs in a row passed.',
      changed: { count: 1, files: [{ name: 'tests/sign-in.test.ts', path: 'tests/sign-in.test.ts' }] },
      app: 'Codex',
    },
  },
  { file: 'outcome-allowed-dark.png', theme: 'dark', demos: ['claude-bash'], outcome: 'allowed' },
  { file: 'outcome-denied-light.png', theme: 'light', demos: ['codex-push'], outcome: 'denied' },
];

const filter = process.argv.slice(2).find((a) => !a.startsWith('-') && !a.endsWith('.js'));

async function cardFor({ name, agent, payload }, now) {
  if (name === 'claude-finished') return (await readFinish({ agent, payload, finishedAt: now })).card;
  return normalize(agent, payload, { now: now - 95000, timeoutMs: 600000 });
}

function cardsFor(names, extra = {}) {
  const all = [...demoPayloads('darwin'), demoFinish({ dir: TEMP, platform: 'darwin' })];
  const now = Date.now();
  return Promise.all(
    names.map(async (name, i) => {
      const card = await cardFor(all.find((d) => d.name === name), now);
      return { ...JSON.parse(JSON.stringify(card)), ...extra, id: `demo-${i}-${name}` };
    }),
  );
}

async function shoot(scene) {
  const cards = await cardsFor(scene.demos, scene.card);
  return new Promise((resolve, reject) => {
    nativeTheme.themeSource = scene.theme;
    const win = new BrowserWindow({
      width: WIDTH,
      height: 700,
      show: false,
      frame: false,
      webPreferences: {
        preload: path.join(ROOT, 'src', 'preload', 'preload.js'),
        contextIsolation: true,
        sandbox: true,
        offscreen: true,
        backgroundThrottling: false,
        zoomFactor: 1,
      },
    });
    const failsafe = setTimeout(() => finish(new Error(`timed out: ${scene.file}`)), 20000);
    let height = 0;
    let settle = null;

    function finish(error) {
      clearTimeout(failsafe);
      clearTimeout(settle);
      ipcMain.removeListener('nod:ready', onReady);
      ipcMain.removeListener('nod:size', onSize);
      if (!win.isDestroyed()) win.destroy();
      if (error) reject(error);
      else resolve();
    }

    async function capture() {
      try {
        ipcMain.removeListener('nod:size', onSize);
        for (const option of scene.choose || []) {
          await win.webContents.executeJavaScript(`document.querySelectorAll('.question:not([inert]) .option')[${option}].click()`);
          await new Promise((r) => setTimeout(r, 600));
        }
        const dbg = win.webContents.debugger;
        dbg.attach('1.3');
        await dbg.sendCommand('Emulation.setDeviceMetricsOverride', {
          width: WIDTH,
          height: Math.ceil(height),
          deviceScaleFactor: SCALE,
          mobile: false,
        });
        await new Promise((r) => setTimeout(r, 250));
        const { data } = await dbg.sendCommand('Page.captureScreenshot', { format: 'png' });
        dbg.detach();
        fs.writeFileSync(path.join(OUT, scene.file), Buffer.from(data, 'base64'));
        finish();
      } catch (error) {
        finish(error);
      }
    }

    function onReady(event) {
      if (event.sender !== win.webContents) return;
      event.sender.send('nod:state', {
        cards,
        settings: {
          capture: true,
          sound: false,
          position: 'bottom-right',
          shortcuts: { allow: 'Ctrl+Alt+Y', deny: 'Ctrl+Alt+N' },
        },
      });
      if (scene.outcome) event.sender.send('nod:outcome', { id: cards[0].id, outcome: scene.outcome, hold: true });
    }

    // Wait until the reported height stops changing, then capture at 2x.
    function onSize(event, h) {
      if (event.sender !== win.webContents || !h) return;
      height = h;
      win.setContentSize(WIDTH, Math.ceil(h));
      clearTimeout(settle);
      settle = setTimeout(capture, SETTLE_MS);
    }

    ipcMain.on('nod:ready', onReady);
    ipcMain.on('nod:size', onSize);
    win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
  });
}

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const scenes = SCENES.filter((s) => !filter || s.file.includes(filter));
  try {
    for (const scene of scenes) {
      await shoot(scene);
      console.log(`saved docs/images/${scene.file}`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
  app.quit();
});

app.on('window-all-closed', () => {});
