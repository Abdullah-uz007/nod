'use strict';

// Renders the "History & rules" window for the README (npm run screenshots:panel).
// Starts a throwaway copy of Nod with its own NOD_HOME, fills in sample rules and history by
// sending real hook requests and clicking real buttons, then captures the window into
// docs/images. Nothing outside the temporary folders is touched, and your own agent settings
// are never read.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const http = require('node:http');
const root = path.join(__dirname, '..');
const out = path.join(root, 'docs', 'images');
const electron = require(path.join(root, 'node_modules/electron'));
const { demoPayloads } = require(path.join(root, 'src/core/demo'));
const { checkedPath } = require(path.join(root, 'src/core/config'));
const demos = Object.fromEntries(demoPayloads('win32').map((d) => [d.name, d]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
class Cdp {
  static async connect(port, match) {
    for (let i = 0; i < 100; i++) { try { const t = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(match); if (t) { const c = new Cdp(new WebSocket(t.webSocketDebuggerUrl)); await new Promise((r) => (c.ws.onopen = r)); return c; } } catch {} await sleep(100); }
    throw new Error('no target');
  }
  constructor(ws) { this.ws = ws; this.id = 0; this.w = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); this.w.get(m.id)?.(m.result); }; }
  send(method, params = {}) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params })); return new Promise((r) => this.w.set(id, r)); }
  async eval(expr) { const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); return r?.result?.value; }
}
(async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nod-shots-'));
  const agentHome = fs.mkdtempSync(path.join(os.tmpdir(), 'nod-shots-agents-'));
  const port = await freePort(); const dbg = await freePort(); const insp = await freePort(); const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port, token, ui: { sound: false } }));
  const app = spawn(electron, [`--inspect=${insp}`, root, `--remote-debugging-port=${dbg}`], { env: { ...process.env, NOD_HOME: home, NOD_DEBUG: '1', CLAUDE_CONFIG_DIR: path.join(agentHome, 'claude'), CODEX_HOME: path.join(agentHome, 'codex') }, detached: false });
  const post = (route, body) => new Promise((resolve) => { const t = JSON.stringify(body); const q = http.request({ host: '127.0.0.1', port, method: 'POST', path: route, agent: false, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(t), Authorization: 'Bearer ' + token } }, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve(d)); }); q.on('error', () => resolve('')); q.end(t); });
  await sleep(2500);
  const card = await Cdp.connect(dbg, (t) => t.type === 'page' && t.url.includes('index.html'));
  const main = await Cdp.connect(insp, (t) => t.type === 'node');
  // Both agents connected, and both have run the rule check.
  await main.eval('nodDebug.connect()');
  for (const agent of ['claude', 'codex']) fs.writeFileSync(checkedPath(home, agent), '');
  for (const r of [
    { action: 'deny', kind: 'shell', pattern: 'npm publish*', note: 'Releases go through CI' },
    { action: 'deny', kind: 'edit', pattern: '.env*', note: 'Secrets stay out of agent edits' },
    { action: 'ask', kind: 'shell', pattern: 'git push*', note: 'I want to see every push' },
    { action: 'ask', kind: 'edit', pattern: 'migrations/**', project: 'C:/Users/dev/code/acme-web' },
    { action: 'allow', kind: 'shell', pattern: 'npm test*', project: 'C:/Users/dev/code/acme-web' },
    { action: 'allow', kind: 'web', pattern: '*.stripe.com' },
  ]) await main.eval(`nodDebug.addRule(${JSON.stringify(r)})`);
  const shell = (agent, command, cwd = 'C:\\Users\\dev\\code\\acme-web') => ({ ...demos[agent === 'codex' ? 'codex-push' : 'claude-bash'].payload, cwd, tool_input: { command, description: 'x' } });
  // answered by rules
  await post('/v1/hooks/codex', shell('codex', 'npm test -- --watch=false'));
  await post('/v1/hooks/claude', shell('claude', 'npm publish --access public'));
  // answered by "you": start, then deny/allow via the card
  const click = (selector) => card.eval(`document.querySelector('.card:not(.done) ${selector}').click()`);
  const answer = async (route, body, button, note) => { const p = post(route, body); for (let i = 0; i < 60 && !(await card.eval(`Boolean(document.querySelector('.card:not(.done) ${button}'))`)); i++) await sleep(50); await sleep(1300); await click(button); if (note) { await card.send('Input.insertText', { text: note }); await click('.btn-send'); } await p; await sleep(1200); };
  await answer('/v1/hooks/claude', shell('claude', 'git push origin feature/checkout'), '.btn-allow');
  await answer('/v1/hooks/codex', demos['codex-push'].payload, '.btn-note', 'Push to a new branch and open a pull request');
  await answer('/v1/hooks/claude', demos['claude-question'].payload, '.option');
  await answer('/v1/hooks/codex', demos['codex-patch'].payload, '.btn-allow');
  await answer('/v1/hooks/claude', demos['claude-web'].payload, '.btn-allow');
  let shot;
  await main.eval('nodDebug.openPanel()');
  const panel = await Cdp.connect(dbg, (t) => t.type === 'page' && t.url.includes('panel.html'));
  for (const [scheme, tab, height] of [['dark', 'history', 692], ['light', 'history', 692], ['dark', 'rules', 820]]) {
    await panel.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await panel.eval(`document.querySelector('#tab-${tab}').click()`);
    await sleep(400);
    await panel.send('Emulation.setDeviceMetricsOverride', { width: 880, height, deviceScaleFactor: 1.5, mobile: false });
    shot = await panel.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(out, `${tab}-${scheme}.png`), Buffer.from(shot.data, 'base64'));
    console.log(`saved docs/images/${tab}-${scheme}.png`);
  }
  app.kill(); await sleep(800); for (const dir of [home, agentHome]) fs.rmSync(dir, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
