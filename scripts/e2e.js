'use strict';

// End-to-end check of the real app (npm run e2e).
// Starts Nod with a throwaway NOD_HOME, sends hook requests over HTTP like an agent would,
// clicks the real buttons through the DevTools protocol, and checks each hook response.
// Nothing outside the temporary folder is touched.
//
// To test a packaged build instead of the source, point NOD_E2E_APP at its executable:
//   NOD_E2E_APP=dist/win-unpacked/Nod.exe npm run e2e

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const electron = require('electron');
const { demoPayloads, demoFinish } = require('../src/core/demo');
const { DENY_MESSAGE, NOTE_LEAD, STOP_MESSAGE } = require('../src/core/decisions');
const { codexShells } = require('../test/helpers');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const demos = Object.fromEntries(demoPayloads(process.platform).map((d) => [d.name, d]));
const codexShell = (command) => ({ ...demos['codex-push'].payload, tool_input: { command, description: 'End-to-end test' } });
const claudeShell = (command) => ({ ...demos['claude-bash'].payload, tool_input: { command, description: 'End-to-end test' } });

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function request(port, token, { method = 'POST', route, body, signal }) {
  const answer = new Promise((resolve, reject) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: route,
        agent: false,
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(method === 'POST' ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) } : {}),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      },
    );
    req.on('error', reject);
    req.end(text);
  });
  // When a step fails, the app goes, and so do the requests that still wait for an answer.
  answer.catch(() => {});
  return answer;
}

const KEYS = {
  Enter: { windowsVirtualKeyCode: 13, text: '\r' },
  Escape: { windowsVirtualKeyCode: 27 },
  Home: { windowsVirtualKeyCode: 36 },
  End: { windowsVirtualKeyCode: 35 },
  ArrowDown: { windowsVirtualKeyCode: 40 },
  '.': { windowsVirtualKeyCode: 190, text: '.' },
};

class Cdp {
  static async connect(debugPort, match = (t) => t.type === 'page' && t.url.includes('renderer/index.html')) {
    for (let i = 0; i < 100; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
        const page = list.find(match);
        if (page) {
          const cdp = new Cdp(new WebSocket(page.webSocketDebuggerUrl));
          await new Promise((resolve, reject) => {
            cdp.ws.onopen = resolve;
            cdp.ws.onerror = reject;
          });
          return cdp;
        }
      } catch {
        /* not up yet */
      }
      await sleep(100);
    }
    throw new Error('the card page never showed up in DevTools');
  }

  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.waiting = new Map();
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      const pending = this.waiting.get(msg.id);
      if (!pending) return;
      this.waiting.delete(msg.id);
      if (msg.error) pending.reject(new Error(msg.error.message));
      else pending.resolve(msg.result);
    };
  }

  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.waiting.set(id, { resolve, reject }));
  }

  async eval(expression) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  }

  /** Real mouse and key events: to the page they look exactly like yours. */
  async click(element) {
    const { x, y } = await this.eval(`(({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 }))(${element}.getBoundingClientRect())`);
    for (const type of ['mousePressed', 'mouseReleased']) await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }

  async press(key, { heldMs = 0, shift = false } = {}) {
    const { windowsVirtualKeyCode, text } = KEYS[key] || { windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), text: key };
    const modifiers = shift ? 8 : 0;
    const down = { type: 'keyDown', key, windowsVirtualKeyCode, text, modifiers };
    await this.send('Input.dispatchKeyEvent', down);
    for (const until = Date.now() + heldMs; Date.now() < until; await sleep(40)) {
      await this.send('Input.dispatchKeyEvent', { ...down, autoRepeat: true });
    }
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode, modifiers });
  }

  async type(text) {
    for (const key of text) await this.press(key);
  }

  async waitFor(expression, what, timeout = 5000) {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      const value = await this.eval(expression);
      if (value) return value;
      await sleep(50);
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  close() {
    this.ws.close();
  }
}

const topCard = (selector = '') => `document.querySelector('.card:not(.done) ${selector}')`;

/** Starts a hook the way its agent does: Claude Code runs the program itself, Codex goes through the shell. */
function startHook({ command, args }, payload, env) {
  const [file, argv, options] = args ? [command, args, {}] : codexShells(command)[0];
  const hook = spawn(file, argv, { env: { ...process.env, ...env }, ...options });
  let out = '';
  hook.stdout.on('data', (d) => (out += d));
  const done = new Promise((resolve, reject) => {
    hook.on('error', reject);
    hook.on('close', (code) => resolve({ code, answer: out.trim() ? JSON.parse(out).hookSpecificOutput : null }));
  });
  hook.stdin.end(JSON.stringify(payload));
  return done;
}

const beforeAction = (payload, permission_mode) => ({ ...payload, hook_event_name: 'PreToolUse', permission_mode });

/**
 * Stops the app and every helper process it started. On macOS and Linux, Electron's helpers
 * can outlive the main process and hold its output pipes open, which would keep this script
 * running forever, so the whole process group goes.
 */
function stopApp(child) {
  try {
    if (process.platform === 'win32') child.kill();
    else process.kill(-child.pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
  child.stdout?.destroy();
  child.stderr?.destroy();
}

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nod-e2e-'));
  const port = await freePort();
  const debugPort = await freePort();
  const inspectPort = await freePort();
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({ port, token, hookTimeoutSec: 600, ui: { sound: false, shortcuts: false, position: 'bottom-right' } }),
  );

  // Agent settings point at empty folders, so the real ones are never read or written.
  const agentHome = fs.mkdtempSync(path.join(os.tmpdir(), 'nod-e2e-agents-'));
  const packaged = process.env.NOD_E2E_APP ? path.resolve(process.env.NOD_E2E_APP) : null;
  const app = spawn(
    packaged || electron,
    packaged
      ? [`--inspect=${inspectPort}`, `--remote-debugging-port=${debugPort}`]
      : [`--inspect=${inspectPort}`, ROOT, `--remote-debugging-port=${debugPort}`],
    {
      env: {
        ...process.env,
        NOD_HOME: home,
        NOD_DEBUG: '1',
        CLAUDE_CONFIG_DIR: path.join(agentHome, 'claude'),
        CODEX_HOME: path.join(agentHome, 'codex'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      // Its own process group on macOS and Linux, so stopApp can end all of it.
      detached: process.platform !== 'win32',
    },
  );
  // Never let a stuck run hang around: CI would wait for hours.
  const watchdog = setTimeout(() => {
    console.error('\nFAILED: the end-to-end test took longer than 5 minutes');
    stopApp(app);
    process.exit(1);
  }, 5 * 60 * 1000);
  watchdog.unref();
  const logs = [];
  app.stdout.on('data', (d) => logs.push(String(d)));
  app.stderr.on('data', (d) => logs.push(String(d)));

  let cdp;
  let main;
  let panel;
  let restarted;
  const results = [];
  const step = async (name, fn) => {
    const started = Date.now();
    await fn();
    results.push(name);
    console.log(`  ok  ${name} (${Date.now() - started} ms)`);
  };

  try {
    for (let i = 0; ; i++) {
      try {
        const health = await request(port, token, { method: 'GET', route: '/v1/health' });
        if (health.status === 200) break;
      } catch {
        if (i > 150) throw new Error('Nod did not start');
      }
      await sleep(100);
    }
    cdp = await Cdp.connect(debugPort);
    main = await Cdp.connect(inspectPort, (t) => t.type === 'node');
    await main.eval('nodDebug.quietSound()');
    console.log(`Nod is up on port ${port}${packaged ? ` (packaged: ${path.basename(packaged)})` : ''}`);

    await step('Claude command: Allow is armed late, then allows', async () => {
      const pending = request(port, token, { route: '/v1/hooks/claude', body: demos['claude-bash'].payload });
      await cdp.waitFor(topCard('.btn-allow'), 'the card');
      assert.equal(await cdp.eval(`${topCard('.title')}.textContent`), 'Run a command');
      assert.equal(await cdp.eval(`${topCard('.btn-allow span')}.textContent`), 'Allow once');
      assert.equal(await cdp.eval(`${topCard('.btn-note span')}.textContent`), 'Note');
      assert.equal(await cdp.eval(`${topCard('.code')}.textContent.trim()`), '$ npm install zod @tanstack/react-query');
      // Too early: both the page and the app must ignore it.
      await cdp.eval(`${topCard('.btn-allow')}.click()`);
      const id = await cdp.eval(`${topCard()}.dataset.id`);
      await cdp.eval(`window.nod.decide(${JSON.stringify(id)}, 'allow')`);
      const early = await Promise.race([pending.then(() => 'answered'), sleep(350).then(() => 'still waiting')]);
      assert.equal(early, 'still waiting', 'an early Allow must be ignored');
      await sleep(400);
      await cdp.eval(`${topCard('.btn-allow')}.click()`);
      const res = await pending;
      assert.deepEqual(JSON.parse(res.body), {
        hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
      });
      await cdp.waitFor(`document.querySelector('.outcome-text')?.textContent === 'Allowed'`, 'the Allowed outcome');
      await cdp.waitFor(`!document.querySelector('.card')`, 'the card to leave');
      await cdp.waitFor(`document.body.classList.contains('is-hidden')`, 'the window to hide');
    });

    await step('Answer in Codex hands the request back without a decision', async () => {
      const pending = request(port, token, { route: '/v1/hooks/codex', body: codexShell('echo handoff') });
      const button = topCard('.link-defer');
      await cdp.waitFor(button, 'the Codex handoff button');
      assert.equal(await cdp.eval(`${button}.textContent`), 'Answer in Codex');
      await cdp.click(button);
      const response = await pending;
      assert.equal(response.status, 200);
      assert.equal(response.body, '');
      await cdp.waitFor("!document.querySelector('.card')", 'the Codex card to leave');
    });

    await step('Codex force push: Deny sends a reason', async () => {
      const pending = request(port, token, { route: '/v1/hooks/codex', body: demos['codex-push'].payload });
      await cdp.waitFor(topCard('.btn-deny'), 'the card');
      assert.equal(await cdp.eval(`${topCard()}.dataset.risk`), 'danger');
      assert.equal(await cdp.eval(`${topCard('.btn-allow span')}.textContent`), 'Allow anyway');
      await cdp.eval(`${topCard('.btn-deny')}.click()`);
      const decision = JSON.parse((await pending).body).hookSpecificOutput.decision;
      assert.equal(decision.behavior, 'deny');
      assert.match(decision.message, /denied/);
    });

    await step('Claude "Always allow" sends the rule back', async () => {
      await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
      const payload = demos['claude-bash'].payload;
      const pending = request(port, token, { route: '/v1/hooks/claude', body: payload });
      await cdp.waitFor(topCard('.link-always'), 'the Always allow link');
      await sleep(700);
      await cdp.eval(`${topCard('.link-always')}.click()`);
      const decision = JSON.parse((await pending).body).hookSpecificOutput.decision;
      assert.equal(decision.behavior, 'allow');
      assert.deepEqual(decision.updatedPermissions, [payload.permission_suggestions[0]]);
    });

    await step('"Answer in Claude Code" passes it back with no decision', async () => {
      await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
      const pending = request(port, token, { route: '/v1/hooks/claude', body: demos['claude-web'].payload });
      await cdp.waitFor(topCard('.link-defer'), 'the card');
      await cdp.eval(`${topCard('.link-defer')}.click()`);
      const res = await pending;
      assert.equal(res.status, 200);
      assert.equal(res.body, '');
    });

    await step('Requests queue up and are answered in order', async () => {
      await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
      const first = request(port, token, { route: '/v1/hooks/claude', body: demos['claude-edit'].payload });
      await sleep(150);
      const second = request(port, token, { route: '/v1/hooks/codex', body: demos['codex-patch'].payload });
      await cdp.waitFor(`${topCard('.counter')}?.textContent === '1 of 2'`, 'the 1 of 2 counter');
      assert.equal(await cdp.eval(`${topCard('.title')}.textContent`), 'Edit a file');
      await cdp.click(topCard('.btn-deny'));
      assert.equal(JSON.parse((await first).body).hookSpecificOutput.decision.behavior, 'deny');
      await cdp.waitFor(`${topCard('.title')}?.textContent === 'Change 2 files'`, 'the second card');
      assert.equal(await cdp.eval(`Boolean(${topCard('.counter')})`), false);
      // What you type after an answer is meant for your own app, not for the next card.
      await sleep(700);
      await cdp.press('y');
      const typed = await Promise.race([second.then(() => 'answered'), sleep(250).then(() => 'still waiting')]);
      assert.equal(typed, 'still waiting', "a key must not answer a card you didn't turn to");
      await cdp.click(topCard('.title'));
      await cdp.press('n');
      assert.equal(JSON.parse((await second).body).hookSpecificOutput.decision.behavior, 'deny');
    });

    const noteField = topCard('.note textarea');
    const writing = () => cdp.waitFor(`document.activeElement === ${noteField}`, 'the note field to have the keyboard');
    const visible = (selector) => cdp.eval(`${topCard(selector)}.checkVisibility()`);
    const decisionOf = async (pending) => JSON.parse((await pending).body).hookSpecificOutput.decision;
    const stillWaits = async (pending, why) => {
      const state = await Promise.race([pending.then(() => 'answered'), sleep(250).then(() => 'still waiting')]);
      assert.equal(state, 'still waiting', why);
    };

    await step('Deny with a note: the agent hears what to do instead', async () => {
      await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
      const pending = request(port, token, { route: '/v1/hooks/claude', body: demos['claude-bash'].payload });
      await cdp.waitFor(topCard('.btn-note'), 'the card');
      await cdp.click(topCard('.btn-note'));
      await writing();
      assert.deepEqual([await visible('.btn-send'), await visible('.btn-allow'), await visible('.links')], [true, false, false]);
      // On the card, y and n are answers. Here they are letters, and only Enter sends them.
      await cdp.type('Use pnpm, not any npm.');
      await cdp.press('Enter', { shift: true });
      await cdp.type('And only in packages/web');
      await stillWaits(pending, 'typing is no answer');
      await cdp.press('Enter');
      const note = 'Use pnpm, not any npm.\nAnd only in packages/web';
      assert.deepEqual(await decisionOf(pending), { behavior: 'deny', message: NOTE_LEAD + note });
      await cdp.waitFor(`document.querySelector('.outcome-text')?.textContent === 'Denied'`, 'the outcome');
      assert.equal(await cdp.eval(`document.querySelector('.outcome-sub').textContent`), note);
    });

    await step('Back from the note: your words stay in the field, and a plain no leaves them out', async () => {
      await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
      const pending = request(port, token, { route: '/v1/hooks/codex', body: demos['codex-push'].payload });
      await cdp.waitFor(topCard('.btn-note'), 'the card');
      await cdp.click(topCard('.title'));
      await cdp.press('N', { shift: true });
      await writing();
      await cdp.type('Open a pull request');
      await cdp.press('Escape');
      await cdp.waitFor(`document.activeElement === ${topCard('.btn-note')}`, 'the button to have the keyboard again');
      assert.deepEqual([await visible('.btn-send'), await visible('.btn-allow'), await visible('.links')], [false, true, true]);
      await cdp.press('Enter');
      await writing();
      assert.equal(await cdp.eval(`${noteField}.value`), 'Open a pull request');
      await sleep(300);
      // The second half of a double click on Back ends up on Deny.
      await cdp.click(topCard('.btn-back'));
      await cdp.click(topCard('.btn-deny'));
      await stillWaits(pending, 'a double click on Back is no answer');
      await cdp.click(topCard('.btn-deny'));
      assert.equal((await decisionOf(pending)).message, DENY_MESSAGE);
    });

    await step('While you write on a card, its global shortcuts are off', async () => {
      await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
      // Not the real ones: they would catch your own keys while this runs.
      await main.eval(`
        nodDebug.keys = [];
        nodDebug.globalShortcut.register = (key) => { nodDebug.keys.push(key); return true; };
        nodDebug.globalShortcut.unregister = (key) => { nodDebug.keys = nodDebug.keys.filter((other) => other !== key); };
        0`);
      const active = async (count, when) => {
        for (const until = Date.now() + 2000; (await main.eval('nodDebug.keys.length')) !== count; await sleep(30)) assert.ok(Date.now() < until, `${count} shortcuts ${when}`);
      };
      await main.eval("nodDebug.changeSetting('shortcuts', true)");
      const first = request(port, token, { route: '/v1/hooks/claude', body: demos['claude-bash'].payload });
      await cdp.waitFor(topCard('.btn-note'), 'the card');
      await active(2, 'while a card waits');
      await cdp.click(topCard('.btn-note'));
      await active(0, 'while you write');
      await cdp.eval(`${noteField}.blur()`);
      await active(2, 'when the keyboard is somewhere else');
      await cdp.click(noteField);
      await active(0, 'when you write on');
      const second = request(port, token, { route: '/v1/hooks/claude', body: demos['claude-question'].payload });
      await cdp.waitFor(`${topCard('.counter')}?.textContent === '1 of 2'`, 'the 1 of 2 counter');
      await active(0, 'when another request comes in');
      await cdp.press('Escape');
      await active(2, 'back at the buttons');
      await cdp.press('Enter');
      await active(0, 'in the field again');
      await cdp.press('Enter');
      assert.equal((await decisionOf(first)).message, DENY_MESSAGE, 'nothing written is a plain no');
      await active(2, 'on the next card');
      await cdp.waitFor(topCard('.own textarea'), 'the question');
      await cdp.click(topCard('.own textarea'));
      await active(0, 'while you write your own answer');
      await cdp.eval(`${topCard('.link-defer')}.click()`);
      await second;
      await active(0, 'without a card');
      await main.eval("nodDebug.changeSetting('shortcuts', false)");
    });

    await step('If the agent hangs up, the card goes away', async () => {
      await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
      const controller = new AbortController();
      const pending = request(port, token, { route: '/v1/hooks/claude', body: demos['claude-mcp'].payload, signal: controller.signal });
      await cdp.waitFor(topCard('.btn-deny'), 'the card');
      controller.abort();
      await pending.catch(() => {});
      await cdp.waitFor(`document.querySelector('.outcome-text')?.textContent === 'Handled in Claude Code'`, 'the outcome');
      await cdp.waitFor(`!document.querySelector('.card')`, 'the card to leave');
    });

    await step("If you answer in Claude Code's own window, the card goes away too", async () => {
      const transcript = path.join(agentHome, 'chat.jsonl');
      const payload = { ...claudeShell('mkdir docs'), transcript_path: transcript };
      const write = (entry) => fs.appendFileSync(transcript, `${JSON.stringify(entry)}\n`);
      write({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: payload.tool_input }] } });
      const pending = request(port, token, { route: '/v1/hooks/claude', body: payload });
      await cdp.waitFor(topCard('.btn-deny'), 'the card');
      write({ type: 'call-started', toolUseId: 'toolu_1', name: 'Bash' });
      assert.equal((await pending).body, '', 'no decision from Nod');
      await cdp.waitFor(`document.querySelector('.outcome-text')?.textContent === 'Handled in Claude Code'`, 'the outcome');
      await cdp.waitFor(`!document.querySelector('.card')`, 'the card to leave');
    });

    const ask = (name) => request(port, token, { route: '/v1/hooks/claude', body: demos[name].payload });
    const questionsOf = (name) => demos[name].payload.tool_input.questions;
    const answersIn = async (pending) => JSON.parse((await pending).body).hookSpecificOutput.decision.updatedInput.answers;

    await step('Claude asks a question: one click on the card answers it', async () => {
      const questions = questionsOf('claude-question');
      const pending = ask('claude-question');
      await cdp.waitFor(topCard('.option'), 'the options');
      assert.equal(await cdp.eval(`${topCard('.title')}.textContent`), questions[0].question);
      assert.equal(await cdp.eval(`Boolean(${topCard('.btn-deny')})`), false, 'a question has no Deny');
      // Too early: both the page and the app must ignore it.
      await cdp.eval(`${topCard('.option')}.click()`);
      await cdp.eval(`window.nod.decide(${topCard()}.dataset.id, 'answer', [{ choices: [0], other: '' }])`);
      const early = await Promise.race([pending.then(() => 'answered'), sleep(350).then(() => 'still waiting')]);
      assert.equal(early, 'still waiting', 'an early answer must be ignored');
      await sleep(400);
      await cdp.click(topCard('.option:nth-child(2)'));
      assert.deepEqual(JSON.parse((await pending).body).hookSpecificOutput.decision, {
        behavior: 'allow',
        updatedInput: { questions, answers: { [questions[0].question]: 'Email link' } },
      });
      await cdp.waitFor(`document.querySelector('.outcome-text')?.textContent === 'Answer sent'`, 'the outcome');
      assert.equal(await cdp.eval(`document.querySelector('.outcome-sub').textContent`), 'Email link');
    });

    await step('Several questions: choose, tick, write your own, change your mind, send', async () => {
      await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
      const [layout, payment, rollout] = questionsOf('claude-questions').map((q) => q.question);
      const here = (selector) => topCard(`.question:not([inert]) ${selector}`);
      // A click right after a question appears may be the second half of a double click, so it's ignored.
      const onQuestion = async (question) => {
        await cdp.waitFor(`${here('.title')}?.textContent === ${JSON.stringify(question)}`, question);
        await sleep(300);
      };
      const pending = ask('claude-questions');
      await onQuestion(layout);
      // Simulate a short work area. The options should scroll, keeping Send and the handoff visible.
      const fits = await cdp.eval(`(() => {
        const card = ${topCard()};
        card.style.setProperty('--room', '400px');
        const options = card.querySelector('.questions');
        const fits = options.scrollHeight > options.clientHeight && card.offsetHeight <= 400 - 32 - 12
          && card.scrollHeight === card.clientHeight;
        card.style.removeProperty('--room');
        return fits;
      })()`);
      assert.ok(fits, 'the action row should stay visible on short screens');
      await sleep(400);
      await cdp.click(here('.option:nth-child(2)'));
      await onQuestion(payment);
      await cdp.click(here('.option:nth-child(1)'));
      await cdp.click(here('.option:nth-child(3)'));
      await cdp.click(here('textarea'));
      // On other cards y and n are answers. Here they are letters.
      await cdp.type('any money');
      const other = request(port, token, { route: '/v1/hooks/codex', body: demos['codex-push'].payload });
      await cdp.waitFor(`${topCard('.counter')}?.textContent === '1 of 2'`, 'the 1 of 2 counter');
      await cdp.type(' order');
      assert.equal(await cdp.eval(`${here('textarea')}.value`), 'any money order', 'a new request must not disturb your text');
      await cdp.press('Enter');
      await onQuestion(rollout);
      await cdp.click(topCard('.tab'));
      await onQuestion(layout);
      await cdp.press('1');
      await onQuestion(rollout);
      assert.equal(await cdp.eval(`${topCard('.actions .btn-allow')}.disabled`), true, 'nothing to send yet');
      await cdp.press('2');
      await cdp.click(topCard('.actions .btn-allow'));
      assert.deepEqual(await answersIn(pending), {
        [layout]: 'One page (Recommended)',
        [payment]: 'Cards, PayPal, any money order',
        [rollout]: '10% of visitors',
      });
      await cdp.waitFor(topCard('.btn-deny'), 'the request that waited');
      await cdp.eval(`${topCard('.btn-deny')}.click()`);
      assert.equal(JSON.parse((await other).body).hookSpecificOutput.decision.behavior, 'deny');
    });

    await step('Questions by keyboard: one shortcut hands over the keys, the other passes it on', async () => {
      const show = async (name) => {
        await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
        const pending = ask(name);
        await cdp.waitFor(topCard('.option'), 'the options');
        await sleep(700);
        await main.eval("nodDebug.shortcut('allow')");
        await cdp.waitFor(`document.activeElement === ${topCard('.option')}`, 'the first option to have the focus');
        return { pending };
      };
      const one = await show('claude-question');
      await cdp.press('ArrowDown');
      await cdp.press('Enter');
      assert.deepEqual(await answersIn(one.pending), { [questionsOf('claude-question')[0].question]: 'Email link' });

      const several = await show('claude-questions');
      await cdp.press('Enter'); // chooses the first option
      await cdp.press('Enter', { heldMs: 500 }); // goes on, and stays down a little too long
      const [, second] = await cdp.eval(`[...document.querySelectorAll('.tab')].map((tab) => [tab.ariaSelected, tab.classList.contains('answered')])`);
      assert.deepEqual(second, ['true', false], 'a key held down must not answer the next question');
      await main.eval("nodDebug.shortcut('deny')");
      assert.equal((await several.pending).body, '');
    });

    await step("Plans, and questions the card can't show, go straight to the agent", async () => {
      await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
      for (const body of [
        { ...demos['claude-question'].payload, tool_input: { questions: [] } },
        { ...demos['claude-question'].payload, tool_name: 'ExitPlanMode', tool_input: { plan: '# The plan' } },
      ]) {
        const res = await request(port, token, { route: '/v1/hooks/claude', body });
        assert.equal(res.status, 200);
        assert.equal(res.body, '');
      }
      assert.equal(await cdp.eval(`Boolean(document.querySelector('.card'))`), false);
    });

    await step('Settings opens from the tray and saves card, setup and sound preferences', async () => {
      const menu = await main.eval('nodDebug.menu()');
      const labels = menu.map((m) => m.label);
      for (const label of ['Stop everything', 'Pause cards', 'History & rules…', 'Show a demo', 'Settings', 'Quit Nod']) {
        assert.ok(labels.includes(label), `missing "${label}"`);
      }
      assert.ok(labels.some((l) => /Claude Code/.test(l)) && labels.some((l) => /Codex/.test(l)), 'agent items');
      assert.ok(!menu.find((m) => m.label === 'Settings').submenu);
      await main.eval("nodDebug.click('Settings')");
      const prefs = await Cdp.connect(debugPort, (t) => t.type === 'page' && t.url.includes('settings.html'));
      await prefs.waitFor("document.querySelector('#position')?.value === 'bottom-right'", 'settings to load', 15000);
      assert.deepEqual(await prefs.eval("[...document.querySelector('#finishedAfterSec').options].map(o => o.text)"),
        ['Off', 'After 1 min of work', 'After 5 min of work', 'Every time']);
      assert.equal(await prefs.eval("document.querySelector('#finishedAfterSec').value"), '60');
      assert.match(await prefs.eval("document.querySelector('#keys').textContent"), /Y allow/);
      await prefs.eval("document.querySelector('[data-page=welcome]').click(); pending");
      await prefs.eval("document.querySelector('#next').click()");
      assert.ok(await prefs.eval("!document.querySelector('#demoStep').hidden"));
      await prefs.eval("document.querySelector('#finish').click()");
      assert.ok(await prefs.eval("!document.querySelector('#cards').hidden"));
      await prefs.eval("$('island').click(); pending");
      await prefs.eval("$('focus').click(); pending");
      await prefs.eval("$('translate').click(); pending");
      await prefs.eval("$('codexSound').value = 'mmhm'; $('codexSound').onchange(); pending");
      await prefs.eval("$('reminders').value = 'quiet'; $('reminders').onchange(); pending");
      assert.equal(await main.eval('nodDebug.settingsState().ui.codexSound'), 'mmhm');
      await cdp.waitFor("!document.querySelector('#island').hidden", 'island while idle');
      assert.ok(await cdp.eval(`(() => {
        const pill = document.querySelector('#island');
        const bar = pill.querySelector('.island-bar');
        return pill.offsetWidth >= 150 && pill.offsetWidth <= 168 && pill.offsetHeight <= 36 && bar.scrollWidth <= bar.clientWidth;
      })()`), 'the compact pill fits the Focus mode label');
      const moveIsland = (x, y) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await moveIsland(0, 0);
      await moveIsland(65, 30);
      await cdp.waitFor("document.querySelector('#island.peek')", 'hover activity');
      assert.equal(await cdp.eval("document.querySelector('#last-codex').textContent"), 'No cards yet');
      await moveIsland(0, 0);
      await cdp.waitFor("!document.querySelector('#island.peek')", 'pill to shrink');
      await prefs.eval("$('palette').children[2].click(); pending");
      assert.equal(await main.eval('nodDebug.settingsState().ui.accent'), '#138078');
      await prefs.eval("$('reset').click(); pending");
      await moveIsland(60, 30);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1,
        x: 60, y: 30, clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, x: 40, y: 34 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', x: 40, y: 34, clickCount: 1 });
      await prefs.waitFor("$('position').value === 'custom'", 'custom position after dragging');
      await prefs.eval("$('position').value = 'bottom-right'; $('position').onchange(); pending");
      assert.equal(await main.eval('nodDebug.settingsState().ui.islandAnchor'), null);
      await moveIsland(0, 0);
      await prefs.eval("$('islandAutoHide').click(); pending");
      await cdp.waitFor("document.querySelector('#island').hidden", 'auto-hide while idle', 9000);
      await prefs.eval("$('islandAutoHide').click(); pending");
      await cdp.waitFor("!document.querySelector('#island').hidden", 'disable auto-hide');
      await main.eval("nodDebug.click('Nod Live')");
      await prefs.waitFor("!$('live').hidden && $('liveHeadline').textContent === 'Queue clear'", 'live view');
      assert.match(await prefs.eval("$('liveStatus').textContent"), /Focus/);
      await main.eval("nodDebug.click('Pause cards')");
      await cdp.waitFor("document.querySelector('#island').hidden", 'island to hide on pause');
      await prefs.waitFor("$('liveStatus').textContent.startsWith('Paused')", 'live pause');
      await main.eval("nodDebug.click('Resume cards')");
      await cdp.waitFor("!document.querySelector('#island').hidden", 'island on resume');
      const probe = request(port, token, { route: '/v1/hooks/codex', body: codexShell('git status') });
      await cdp.waitFor(topCard('.translation'), 'command explanation');
      assert.equal(await cdp.eval("document.querySelector('.pending-count').textContent"), '1 waiting');
      assert.ok(await cdp.eval("document.querySelector('.card.unfold') !== null"));
      await prefs.waitFor("$('codexWaiting').textContent === '1'", 'live Codex count');
      assert.match(await prefs.eval("$('codexAge').textContent"), /Oldest wait/);
      assert.equal(await prefs.eval("$('claudeWaiting').textContent"), '0');
      assert.ok(await cdp.eval("document.querySelector('#island').hidden"));
      assert.match(await main.eval('nodDebug.status().tooltip'), /Codex · 1 waiting/);
      await cdp.eval(`${topCard('.link-defer')}.click()`);
      assert.equal((await probe).body, '');
      await cdp.waitFor("!document.querySelector('#island').hidden", 'island after handback');
      await prefs.waitFor("$('codexWaiting').textContent === '0'", 'live handback');
      assert.match(await cdp.eval("document.querySelector('#last-codex').textContent"), /^Last card/);
      await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      assert.equal(await cdp.eval("getComputedStyle(document.querySelector('.wave i')).animationName"), 'none');
      await cdp.send('Emulation.setEmulatedMedia', { features: [] });
      await prefs.eval("document.querySelector('[data-page=cards]').click(); pending");
      await prefs.eval("$('island').click(); pending");
      await prefs.eval("$('focus').click(); pending");
      await prefs.eval("$('translate').click(); pending");
      await prefs.eval("$('codexSound').value = 'default'; $('codexSound').onchange(); pending");
      await prefs.eval("$('reminders').value = 'off'; $('reminders').onchange(); pending");
      await prefs.eval("$('accent').value = '#459f76'; $('accent').onchange(); pending");
      await cdp.waitFor("document.documentElement.classList.contains('custom')", 'custom color');
      await prefs.eval("document.querySelector('[data-page=sound]').click(); pending");
      assert.ok(await prefs.eval("$('preview').disabled"));
      await prefs.eval("$('volume').value = 37; $('volume').onchange(); pending");
      assert.equal(await main.eval('nodDebug.settingsState().ui.volume'), 37);
      await prefs.eval("$('soundChoice').value = 'mmhm'; $('soundChoice').onchange(); pending");
      await main.eval("nodDebug.click('Focus mode')");
      await prefs.waitFor("$('focus').checked", 'tray focus on');
      await prefs.eval("$('claudeSound').value = 'off'; $('claudeSound').onchange(); pending");
      assert.ok(await prefs.eval("$('claudePreview').disabled && !$('codexPreview').disabled"));
      await prefs.eval("$('codexPreview').click(); pending");
      assert.equal(await prefs.eval("$('status').textContent"), 'Preview played');
      await prefs.eval("$('claudeSound').value = 'default'; $('claudeSound').onchange(); pending");
      await main.eval("nodDebug.click('Focus mode')");
      await prefs.waitFor("!$('focus').checked", 'tray focus off');
      await prefs.eval("$('preview').click(); pending");
      assert.equal(await prefs.eval("$('status').textContent"), 'Preview played');
      await prefs.eval("$('soundChoice').value = 'off'; $('soundChoice').onchange(); pending");
      await prefs.eval("document.querySelector('[data-page=about]').click(); pending");
      assert.ok(await prefs.eval("$('about').innerText.includes('Abdullah Uzair')"));
      await prefs.eval("document.querySelector('[data-page=insights]').click(); pending");
      await prefs.waitFor("!$('empty').hidden", 'demo history excluded');
      const body = { ...demos['claude-write'].payload, cwd: home };
      const sample = request(port, token, { route: '/v1/hooks/claude', body });
      await cdp.waitFor(topCard('.btn-deny'), 'a request for Insights');
      await cdp.eval(`${topCard('.btn-deny')}.click()`);
      await sample;
      await prefs.eval("document.querySelector('[data-page=insights]').click(); pending");
      await prefs.waitFor("$('requests').textContent === '1'", 'one recorded request');
      assert.equal(await prefs.eval("$('denied').textContent"), '1');
      assert.match(await prefs.eval("$('weekCounts').textContent"), /1 denied/);
      assert.equal(await prefs.eval("$('weekBars').children.length"), 7);
      assert.equal(await prefs.eval("$('active').textContent"), '1');
      assert.equal(await prefs.eval("$('claudeCount').textContent"), '1');
      assert.equal(await prefs.eval("$('codexCount').textContent"), '0');
      await prefs.eval("$('cursor').focus()");
      await prefs.press('Home');
      await prefs.waitFor("$('cursor').value === '1'", 'the first day by keyboard');
      assert.match(await prefs.eval("$('cursor').getAttribute('aria-valuetext')"), / 1 · /);
      await prefs.press('End');
      await prefs.waitFor("$('cursor').value === $('cursor').max", 'the last available day');
      await prefs.eval("$('wrap').click()");
      const recap = path.join(home, 'recap.png');
      await main.eval(`(() => {
        nodDebug.restoreSave = nodDebug.dialog.showSaveDialog;
        nodDebug.dialog.showSaveDialog = async () => ({ canceled: false, filePath: ${JSON.stringify(recap)} });
      })()`);
      await prefs.eval("$('saveRecap').onclick()");
      await main.eval('nodDebug.dialog.showSaveDialog = nodDebug.restoreSave; true');
      const png = fs.readFileSync(recap);
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1080, 1350]);
      await prefs.eval('setTimeout(() => window.close(), 20); true');
      prefs.close();
    });

    await step('Changing the position moves the card', async () => {
      const pending = request(port, token, { route: '/v1/hooks/claude', body: demos['claude-write'].payload });
      await cdp.waitFor(topCard('.btn-deny'), 'the card');
      const bottom = await cdp.eval('window.screenY');
      await main.eval("nodDebug.changeSetting('position', 'top-center')");
      await cdp.waitFor(`window.screenY < ${bottom} - 100`, 'the window to move up');
      const { x, w, sw } = await cdp.eval('({ x: window.screenX, w: window.outerWidth, sw: screen.availWidth })');
      assert.ok(Math.abs(x + w / 2 - sw / 2) < 40, `centered (x=${x}, w=${w}, screen=${sw})`);
      await cdp.eval(`${topCard('.btn-deny')}.click()`);
      await pending;
      await main.eval("nodDebug.changeSetting('position', 'bottom-right')");
    });

    await step('Pause hands waiting requests back, and new ones go straight through', async () => {
      await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
      const pending = request(port, token, { route: '/v1/hooks/codex', body: demos['codex-push'].payload });
      await cdp.waitFor(topCard('.btn-deny'), 'the card');
      assert.ok(await main.eval("nodDebug.click('Pause cards')"));
      assert.equal((await pending).body, '');
      assert.equal((await main.eval('nodDebug.status()')).state, 'paused');
      const whilePaused = await request(port, token, { route: '/v1/hooks/claude', body: demos['claude-bash'].payload });
      assert.equal(whilePaused.body, '');
      assert.ok(await main.eval("nodDebug.click('Resume cards')"));
      assert.equal((await main.eval('nodDebug.status()')).state, 'normal');
      await cdp.waitFor(`!document.querySelector('.card')`, 'the card to leave');
    });

    const hooks = {};
    await step("Connecting adds Nod's hooks to each agent", async () => {
      await main.eval('nodDebug.connect()');
      const read = (...file) => JSON.parse(fs.readFileSync(path.join(agentHome, ...file), 'utf8')).hooks;
      hooks.claude = read('claude', 'settings.json');
      hooks.codex = read('codex', 'hooks.json');
      hooks.claudeCheck = hooks.claude.PreToolUse[0].hooks[0];
      hooks.codexAsk = hooks.codex.PermissionRequest[0].hooks[0];
      hooks.codexCheck = hooks.codex.PreToolUse[0].hooks[0];
      hooks.claudeStop = hooks.claude.Stop[0].hooks[0];
      hooks.codexStop = hooks.codex.Stop[0].hooks[0];
      assert.equal(hooks.claude.PermissionRequest[0].hooks[0].url, `http://127.0.0.1:${port}/v1/hooks/claude`);
      assert.match(hooks.codexAsk.command, /nod-hook\.js codex"?$/);
      assert.match(hooks.codexCheck.command, /nod-rules\.js codex 600"?$/);
      assert.match(hooks.claudeStop.args.join(' '), /nod-hook\.js finished claude$/);
      assert.deepEqual(hooks.claude.StopFailure, hooks.claude.Stop);
      assert.match(hooks.codexStop.command, /nod-hook\.js finished codex"?$/);
      const labels = (await main.eval('nodDebug.menu()')).map((m) => m.label);
      assert.ok(labels.includes('Claude Code: connected') && labels.includes('Codex: connected'), labels.join(', '));
    });

    await step('The Codex hook command runs through the shell and gets an answer', async () => {
      await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
      const hook = startHook(hooks.codexAsk, demos['codex-push'].payload, { NOD_HOME: home });
      await cdp.waitFor(topCard('.btn-deny'), 'the card from the hook command', 15000);
      await cdp.eval(`${topCard('.btn-deny')}.click()`);
      const { code, answer } = await hook;
      assert.equal(code, 0);
      assert.equal(answer.decision.behavior, 'deny');
    });

    const finishedCard = (selector = '') => `document.querySelector('.card.finished:not(.leaving) ${selector}')`;
    const noCard = () => cdp.waitFor(`!document.querySelector('.card')`, 'the card to leave');
    const opened = () => main.eval('nodDebug.opened');
    /** Claude Code stops after some minutes of work in a new chat, and runs the hook for that. */
    const finish = async (more = {}) => {
      const { payload } = demoFinish({ dir: agentHome, session_id: crypto.randomUUID(), ...more });
      const hook = hooks.claude[payload.hook_event_name][0].hooks[0];
      assert.deepEqual(await startHook(hook, payload, { NOD_HOME: home }), { code: 0, answer: null });
      return payload;
    };

    await step('Claude Code finishes: the card says what it did, and opens the chat', async () => {
      await noCard();
      await main.eval(`
        nodDebug.opened = [];
        nodDebug.shell.openExternal = async (link) => { nodDebug.opened.push(link); };
        nodDebug.idle = 0;
        nodDebug.powerMonitor.getSystemIdleTime = () => nodDebug.idle;
        0`);
      const { session_id: chat } = await finish();
      await cdp.waitFor(finishedCard('.btn-open'), 'the finished card');
      const text = (selector) => cdp.eval(`${finishedCard(selector)}.textContent`);
      assert.equal(await text('.title'), 'Finished in 12 min');
      assert.equal(await text('.summary'), 'New checkout page');
      assert.match(await text('.words'), /^The checkout now fits on one page, and all 48 tests pass\./);
      assert.match(await text('.changed'), /^6 files changed.*page\.tsx/);
      assert.match(await cdp.eval(`document.querySelector('[aria-live]').textContent`), /^Claude Code finished in 12 min in acme-web\.$/);
      // Too early: both the page and the app must ignore it.
      await cdp.eval(`${finishedCard('.btn-open')}.click()`);
      await cdp.eval(`window.nod.openChat(${finishedCard()}.dataset.id)`);
      await sleep(350);
      assert.deepEqual(await opened(), [], 'an early click must be ignored');
      await sleep(400);
      await cdp.click(finishedCard('.btn-open'));
      await noCard();
      assert.deepEqual(await opened(), [`claude://resume?session=${chat}`]);
      await cdp.waitFor(`document.body.classList.contains('is-hidden')`, 'the window to hide');
    });

    await step('An error stops Claude Code: the card says so, and Close closes it', async () => {
      await finish({ minutes: 7, hook_event_name: 'StopFailure', last_assistant_message: 'API Error: 529 Overloaded.' });
      await cdp.waitFor(finishedCard('.btn-close'), 'the card');
      assert.equal(await cdp.eval(`${finishedCard('.title')}.textContent`), 'Stopped after 7 min');
      assert.equal(await cdp.eval(`${finishedCard()}.classList.contains('failed')`), true);
      await sleep(700);
      await cdp.click(finishedCard('.btn-close'));
      await noCard();
      assert.equal((await opened()).length, 1, 'Close opens nothing');
    });

    await step('Codex finishes: its card leads to its own app', async () => {
      const id = '01a2b3c4-d5e6-7f80-9a1b-2c3d4e5f6071';
      const transcript = path.join(agentHome, 'codex', 'sessions', `rollout-${id}.jsonl`);
      const started = new Date(Date.now() - 3 * 60000).toISOString();
      const entries = [
        { timestamp: started, type: 'session_meta', payload: { id, originator: 'Codex Desktop', source: 'vscode', thread_source: 'user' } },
        { timestamp: started, type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-1', turn_attribution: { turn_trigger: 'composer' } } },
      ];
      fs.mkdirSync(path.dirname(transcript), { recursive: true });
      fs.writeFileSync(transcript, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
      const { cwd } = demos['codex-push'].payload;
      const payload = { session_id: id, turn_id: 'turn-1', transcript_path: transcript, cwd, hook_event_name: 'Stop', last_assistant_message: 'The import is twice as fast.' };
      assert.deepEqual(await startHook(hooks.codexStop, payload, { NOD_HOME: home }), { code: 0, answer: null });
      await cdp.waitFor(finishedCard('.btn-open'), 'the card');
      assert.equal(await cdp.eval(`${finishedCard('.title')}.textContent`), 'Finished in 3 min');
      await sleep(700);
      await cdp.click(finishedCard('.btn-open'));
      await noCard();
      assert.equal((await opened()).at(-1), `codex://threads/${id}`);
    });

    await step('A finished card leaves by itself, but not while you are away or point at it', async () => {
      const bar = `${finishedCard('.timebar i')}?.getAnimations()[0]`;
      const until = (state) => cdp.waitFor(`${bar}?.playState === '${state}'`, `the time to be ${state}`);
      await main.eval('nodDebug.idle = 60');
      await finish();
      await until('paused');
      await main.eval('nodDebug.idle = 0');
      await until('running');
      const point = async (element) => {
        const { x, y } = await cdp.eval(`(({ x, y }) => ({ x: x + 5, y: y + 5 }))(${element}.getBoundingClientRect())`);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      };
      await point(finishedCard('.title'));
      await until('paused');
      await point('document.body');
      await until('running');
      await cdp.eval(`${bar}.finish()`);
      await noCard();
    });

    await step('Requests come first, and a finished card leaves when its chat goes on', async () => {
      const { session_id } = await finish();
      await cdp.waitFor(finishedCard(), 'the finished card');
      const other = request(port, token, { route: '/v1/hooks/codex', body: demos['codex-push'].payload });
      await cdp.waitFor(`${topCard('.counter')}?.textContent === '1 of 2' && !${finishedCard()}`, 'the request, in front');
      await cdp.eval(`${topCard('.btn-deny')}.click()`);
      await other;
      await cdp.waitFor(finishedCard(), 'the finished card again');
      const same = request(port, token, { route: '/v1/hooks/claude', body: { ...claudeShell('npm test'), session_id } });
      await cdp.waitFor(`${topCard('.btn-allow')} && !${finishedCard()}`, 'the request of the same chat');
      assert.equal(await cdp.eval(`Boolean(${topCard('.counter')})`), false, 'nothing waits behind it');
      await cdp.eval(`${topCard('.btn-deny')}.click()`);
      await same;
      await noCard();

      const { transcript_path: transcript } = await finish();
      await cdp.waitFor(finishedCard(), 'the finished card');
      fs.appendFileSync(transcript, `${JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), origin: { kind: 'human' } })}\n`);
      await noCard();
    });

    await step('Your setting decides which finishes get a card, and pausing hides them', async () => {
      const none = async (why) => {
        await sleep(900);
        assert.equal(await cdp.eval(`Boolean(document.querySelector('.card'))`), false, why);
      };
      await finish({ minutes: 0.5 });
      await none('less than a minute');
      await main.eval("nodDebug.changeSetting('finishedAfterSec', 0)");
      await finish({ minutes: 0.5 });
      await cdp.waitFor(`${finishedCard('.title')}?.textContent === 'Finished in 30 s'`, 'the card');
      await main.eval("nodDebug.changeSetting('finishedAfterSec', null)");
      await noCard();
      await finish();
      await none('switched off');
      await main.eval("nodDebug.changeSetting('finishedAfterSec', 60)");
      await finish();
      await cdp.waitFor(finishedCard(), 'the card');
      await main.eval("nodDebug.click('Pause cards')");
      await noCard();
      await finish();
      await none('paused');
      await main.eval("nodDebug.click('Resume cards')");
    });

    await step("The demo's finished card doesn't open a chat that isn't there", async () => {
      const before = await opened();
      const { payload } = demoFinish({ dir: agentHome });
      await startHook(hooks.claudeStop, payload, { NOD_HOME: home });
      await cdp.waitFor(finishedCard('.btn-open'), 'the card');
      await sleep(700);
      await cdp.click(finishedCard('.btn-open'));
      await noCard();
      assert.deepEqual(await opened(), before);
    });

    await step('A never-allow rule blocks a request without a card, and says so', async () => {
      await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
      await main.eval("nodDebug.addRule({ action: 'deny', kind: 'shell', pattern: 'npm publish*', note: 'Releases go through CI' })");
      const res = await request(port, token, { route: '/v1/hooks/codex', body: codexShell('npm publish --access public') });
      const decision = JSON.parse(res.body).hookSpecificOutput.decision;
      assert.equal(decision.behavior, 'deny');
      assert.match(decision.message, /Releases go through CI/);
      await cdp.waitFor(`document.querySelector('.toast.blocked')?.textContent.includes('npm publish')`, 'the "Blocked by your rule" note');
      assert.equal(await cdp.eval(`Boolean(document.querySelector('.card'))`), false, 'no card for a blocked request');
    });

    await step('Never-allow rules also hold when the agent runs without asking', async () => {
      await cdp.waitFor(`!document.querySelector('.toast')`, 'the last note to leave', 15000);
      const [claude, codex] = await Promise.all([
        startHook(hooks.claudeCheck, beforeAction(claudeShell('cd ui && npm publish'), 'bypassPermissions')),
        startHook(hooks.codexCheck, beforeAction(codexShell('npm publish'), 'default')),
      ]);
      for (const { code, answer } of [claude, codex]) {
        assert.equal(code, 0);
        assert.equal(answer.permissionDecision, 'deny');
        assert.match(answer.permissionDecisionReason, /Releases go through CI/);
      }
      await cdp.waitFor(`document.querySelector('.toast.blocked')?.textContent.includes('npm publish')`, 'the "Blocked by your rule" note');
      const other = await startHook(hooks.claudeCheck, beforeAction(claudeShell('npm test'), 'auto'));
      assert.deepEqual(other, { code: 0, answer: null }, 'everything else is up to the agent');
    });

    const stopLabel = `document.querySelector('#stopped:not([hidden])')`;
    const menuLabels = async () => (await main.eval('nodDebug.menu()')).map((m) => m.label);

    await step('Stop everything: waiting cards get a no, a label stays, and nothing runs', async () => {
      await cdp.waitFor(`!document.querySelector('.toast')`, 'the last note to leave', 15000);
      const first = request(port, token, { route: '/v1/hooks/claude', body: claudeShell('npm test') });
      const behind = request(port, token, { route: '/v1/hooks/codex', body: codexShell('npm test') });
      await cdp.waitFor(topCard('.btn-deny'), 'the card');
      const cardWidth = await cdp.eval('window.outerWidth');
      assert.ok(await main.eval("nodDebug.click('Stop everything')"));
      assert.deepEqual(await decisionOf(first), { behavior: 'deny', message: STOP_MESSAGE, interrupt: true });
      assert.deepEqual(await decisionOf(behind), { behavior: 'deny', message: STOP_MESSAGE });
      await cdp.waitFor(`document.querySelector('.outcome-text')?.textContent === 'Stopped'`, 'the Stopped outcome');
      await cdp.waitFor(stopLabel, 'the label');
      await noCard();
      await cdp.waitFor(`window.outerWidth < ${cardWidth}`, 'the window to get as small as the label');
      assert.equal(await cdp.eval(`document.querySelectorAll('.stopped-gap').length`), 0, 'it reaches both agents');
      assert.equal((await main.eval('nodDebug.status()')).state, 'stopped');
      const labels = await menuLabels();
      assert.ok(labels.includes('Let agents work again') && labels.includes('Quit Nod (agents stay stopped)'), labels.join(', '));

      const [claude, codex] = await Promise.all([
        startHook(hooks.claudeCheck, beforeAction(claudeShell('ls'), 'bypassPermissions')),
        startHook(hooks.codexCheck, beforeAction(codexShell('ls'), 'default')),
      ]);
      for (const { code, answer } of [claude, codex]) {
        assert.deepEqual([code, answer.permissionDecision, answer.permissionDecisionReason], [0, 'deny', STOP_MESSAGE]);
      }
      await cdp.waitFor(`document.querySelectorAll('.toast.blocked').length === 2`, 'the notes about what was stopped');
      await cdp.waitFor(`window.outerWidth === ${cardWidth}`, 'room for the notes');
      assert.ok(await cdp.eval(stopLabel), 'the label is still there');
    });

    await step('The label lets agents work again, and says that they need a word from you', async () => {
      await cdp.waitFor(`!document.querySelector('.toast')`, 'the notes to leave', 15000);
      await cdp.click(`document.querySelector('.btn-resume')`);
      await cdp.waitFor(`!${stopLabel}`, 'the label to leave');
      await cdp.waitFor(`document.querySelector('.toast.allowed')?.textContent.includes('Tell each one to go on')`, 'the note');
      const { answer } = await startHook(hooks.claudeCheck, beforeAction(claudeShell('ls'), 'bypassPermissions'));
      assert.equal(answer, null, 'agents can work');
      assert.ok((await menuLabels()).includes('Stop everything'));
      await cdp.waitFor(`document.body.classList.contains('is-hidden')`, 'the window to hide', 15000);
    });

    await step('A click right as the label comes up is ignored, and deleting the file works too', async () => {
      await main.eval("nodDebug.click('Stop everything')");
      await cdp.waitFor(stopLabel, 'the label');
      await cdp.eval('window.nod.resume()');
      await sleep(300);
      assert.ok(await cdp.eval(stopLabel), 'an early click must be ignored');
      fs.rmSync(path.join(home, 'stopped'));
      await cdp.waitFor(`!${stopLabel}`, 'the label to leave');
      assert.equal((await main.eval('nodDebug.status()')).state, 'normal');
      fs.writeFileSync(path.join(home, 'stopped'), '');
      await cdp.waitFor(stopLabel, 'the label to come back');
      await main.eval("nodDebug.click('Let agents work again')");
      await cdp.waitFor(`!${stopLabel}`, 'the label to leave');
      await cdp.waitFor(`!document.querySelector('.toast')`, 'the note to leave', 15000);
    });

    await step('An always-ask rule: Claude Code asks, and its card names the rule', async () => {
      await main.eval("nodDebug.addRule({ action: 'ask', kind: 'shell', pattern: 'git push*', note: 'Check the branch' })");
      const { answer } = await startHook(hooks.claudeCheck, beforeAction(claudeShell('git push origin main'), 'auto'));
      assert.equal(answer.permissionDecision, 'ask');
      const pending = request(port, token, { route: '/v1/hooks/claude', body: claudeShell('git push origin main') });
      const why = await cdp.waitFor(`${topCard('.rule-why')}?.textContent`, 'the rule on the card');
      assert.match(why, /always ask about git push\*.*Check the branch/);
      assert.equal(await cdp.eval(`Boolean(${topCard('.link-always')})`), false, 'no "Always allow" against your own rule');
      await cdp.eval(`${topCard('.btn-deny')}.click()`);
      assert.equal(JSON.parse((await pending).body).hookSpecificOutput.decision.behavior, 'deny');
    });

    await step('An always-ask rule: Codex waits for your answer', async () => {
      for (const [button, expected] of [['.btn-allow', null], ['.btn-deny', 'deny']]) {
        await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
        const hook = startHook(hooks.codexCheck, beforeAction(codexShell('git push origin main'), 'default'));
        await cdp.waitFor(topCard(button), 'the card', 15000);
        assert.equal(await cdp.eval(`Boolean(${topCard('.link-defer')})`), false, 'Codex has no prompt of its own here');
        await sleep(700);
        await cdp.eval(`${topCard(button)}.click()`);
        const { code, answer } = await hook;
        assert.equal(code, 0);
        assert.equal(answer ? answer.permissionDecision : null, expected);
      }
      await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
      const hook = startHook(hooks.codexCheck, beforeAction(codexShell('git push origin main'), 'default'));
      await cdp.waitFor(topCard('.btn-note'), 'the card', 15000);
      await cdp.click(topCard('.btn-note'));
      await writing();
      await cdp.type('Open a pull request');
      await sleep(300);
      await cdp.click(topCard('.btn-send'));
      assert.equal((await hook).answer.permissionDecisionReason, `${NOTE_LEAD}Open a pull request`);
    });

    await step('Discuss in Codex drafts a note without approving a held action', async () => {
      await cdp.waitFor("!document.querySelector('.card')", 'the prior card to leave');
      const hook = startHook(hooks.codexCheck, beforeAction(codexShell('git push origin main'), 'default'));
      await cdp.waitFor(topCard('.link-discuss'), 'the discussion button', 15000);
      await cdp.eval(`${topCard('.link-discuss')}.click()`);
      await writing();
      const draft = await cdp.eval(`${topCard('.note textarea')}.value`);
      assert.match(draft, /Ask me in Codex chat/);
      await sleep(350);
      await cdp.click(topCard('.btn-send'));
      const { answer } = await hook;
      assert.equal(answer.permissionDecision, 'deny');
      assert.equal(answer.permissionDecisionReason, NOTE_LEAD + draft);
    });

    await step('An allow rule answers simple commands, never chained ones', async () => {
      await main.eval("nodDebug.addRule({ action: 'allow', kind: 'shell', pattern: 'npm run lint*' })");
      const ok = await request(port, token, { route: '/v1/hooks/claude', body: claudeShell('npm run lint') });
      assert.equal(JSON.parse(ok.body).hookSpecificOutput.decision.behavior, 'allow');
      const pending = request(port, token, { route: '/v1/hooks/claude', body: claudeShell('npm run lint && echo done') });
      await cdp.waitFor(topCard('.btn-deny'), 'the card for the chained command');
      await cdp.eval(`${topCard('.btn-deny')}.click()`);
      assert.equal(JSON.parse((await pending).body).hookSpecificOutput.decision.behavior, 'deny');
    });

    await step('"Always allow" on a Codex card saves a rule that answers next time', async () => {
      await cdp.waitFor(`!document.querySelector('.card')`, 'the previous card to leave');
      const pending = request(port, token, { route: '/v1/hooks/codex', body: codexShell('npm install zod') });
      await cdp.waitFor(topCard('.link-always'), 'the Always allow link on a Codex card');
      await sleep(700);
      await cdp.eval(`${topCard('.link-always')}.click()`);
      assert.equal(JSON.parse((await pending).body).hookSpecificOutput.decision.behavior, 'allow');
      assert.ok((await main.eval('nodDebug.rules().map((r) => r.pattern)')).includes('npm install*'));
      const again = await request(port, token, { route: '/v1/hooks/codex', body: codexShell('npm install react') });
      assert.equal(JSON.parse(again.body).hookSpecificOutput.decision.behavior, 'allow');
    });

    await step('The history records every answer and who gave it', async () => {
      const entries = await main.eval('nodDebug.history()');
      const seen = new Set(entries.map((e) => `${e.outcome}:${e.by}`));
      for (const expected of ['allowed:you', 'denied:you', 'always:you', 'answered:you', 'deferred:you', 'elsewhere:agent', 'rule-denied:rule', 'rule-allowed:rule', 'stopped:you', 'denied:stop', 'resumed:you']) {
        assert.ok(seen.has(expected), `missing ${expected}`);
      }
    });

    await step('The History & rules window shows both, and adds a rule', async () => {
      await main.eval('nodDebug.openPanel()');
      panel = await Cdp.connect(debugPort, (t) => t.type === 'page' && t.url.includes('panel.html'));
      // A new window is a new process, and that can take seconds to start on a busy computer.
      await panel.waitFor(`document.querySelectorAll('#history-list .row').length >= 8`, 'the history rows', 15000);
      await panel.waitFor(`document.querySelector('#chain')?.textContent.includes('passed')`, 'the tamper check');
      await panel.eval(`(() => {
        const input = document.querySelector('#search');
        input.value = 'no-such-request-7ab13';
        input.dispatchEvent(new Event('input'));
      })()`);
      assert.equal(await panel.eval("document.querySelector('#match-count').textContent"), '0 results');
      await panel.eval("document.querySelector('#reset-search').click()");
      assert.ok(await panel.eval("document.querySelectorAll('#history-list .row').length >= 8"));
      const [passedOn, answered, ruleButtons] = await panel.eval(`(() => {
        const rows = [...document.querySelectorAll('.row')].filter((r) => r.querySelector('.kind').textContent === 'Ask 3 questions');
        return [...rows.map((r) => r.querySelector('.subject').textContent), rows.filter((r) => r.querySelector('.actions')).length];
      })()`);
      assert.match(passedOn, /^Which layout[^→]*\nWhich ways[^→]*\nWho [^→]*$/);
      assert.match(answered, /^Which layout.* → One page \(Recommended\)\nWhich ways.* → Cards, PayPal, any money order\nWho .* → 10% of visitors$/);
      assert.equal(ruleButtons, 0, 'rules have nothing to do with questions');
      const notes = await panel.eval(`[...document.querySelectorAll('.said')].map((n) => n.textContent)`);
      assert.deepEqual(notes, [
        'You said: Pause this action. Ask me in Codex chat how to proceed and wait for my reply.',
        'You said: Open a pull request',
        'You said: Use pnpm, not any npm.\nAnd only in packages/web',
      ]);
      await panel.eval(`document.querySelector('#tab-rules').click()`);
      await panel.waitFor(`document.querySelectorAll('#rule-list .rule').length === 4`, 'the four rules');
      assert.deepEqual(await panel.eval(`[...document.querySelectorAll('#rule-list .chip')].map((n) => n.textContent)`), ['Never allow', 'Always ask', 'Always allow', 'Always allow']);
      assert.equal(await panel.eval(`document.querySelectorAll('#coverage .on').length`), 2, 'both agents run the check');
      await panel.eval(`(() => { document.querySelector('#pattern').value = 'terraform destroy*'; document.querySelector('#rule-form').requestSubmit(); })()`);
      await panel.waitFor(`[...document.querySelectorAll('#rule-list .pattern')].some((n) => n.textContent === 'terraform destroy*')`, 'the new rule in the list');
      assert.ok((await main.eval('nodDebug.rules().map((r) => r.pattern)')).includes('terraform destroy*'));
      await panel.eval(`(() => { document.querySelector('[data-action="ask"]').click(); document.querySelector('#pattern').value = 'docker push*'; document.querySelector('#rule-form').requestSubmit(); })()`);
      await panel.waitFor(`[...document.querySelectorAll('#rule-list .rule.ask .pattern')].some((n) => n.textContent === 'docker push*')`, 'the new always-ask rule');
    });

    await step('Sound choices validate local files and preserve the last good choice', async () => {
      await main.eval(`(() => {
        nodDebug.savedSoundDialog = nodDebug.dialog.showOpenDialog;
        nodDebug.dialog.showOpenDialog = () => new Promise((resolve) => { nodDebug.dismissSoundDialog = resolve; });
        void nodDebug.changeSetting('choose');
      })()`);
      const duringDialog = request(port, token, { route: '/v1/hooks/claude', body: demos['claude-write'].payload });
      await cdp.waitFor(topCard('.btn-deny'), 'a card while the picker waits');
      await cdp.eval(`${topCard('.btn-deny')}.click()`);
      await duringDialog;
      await main.eval(`(() => {
        nodDebug.dismissSoundDialog({ canceled: true, filePaths: [] });
        nodDebug.dialog.showOpenDialog = nodDebug.savedSoundDialog;
      })()`);
      await cdp.waitFor('!document.querySelector(".card")', 'the picker test card to leave');
      const sound = () => main.eval('nodDebug.settingsState().ui.sound');
      assert.deepEqual(await main.eval('Object.values(nodDebug.settingsState().options.sound)'),
        ['Original', 'Mm-hm?', 'Off']);
      assert.equal(await sound(), 'off');
      await main.eval("nodDebug.changeSetting('sound', 'mmhm')");
      assert.equal(await sound(), 'mmhm');
      // This WAV is generated here. No third-party recording is used by tests.
      const wav = (seconds, silent = false) => {
        const rate = 8000;
        const bytes = Buffer.alloc(44 + Math.round(seconds * rate) * 2);
        bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
        bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
        bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28);
        bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36);
        bytes.writeUInt32LE(bytes.length - 44, 40);
        for (let i = 44; i < bytes.length; i += 2) {
          bytes.writeInt16LE(silent ? 0 : Math.round(Math.sin((i - 44) / 2 / rate * 440 * Math.PI * 2) * 2000), i);
        }
        return bytes;
      };
      const picked = path.join(home, 'sample.wav');
      const choose = () => main.eval(`nodDebug.pickSound(${JSON.stringify(picked)})`);
      fs.writeFileSync(picked, wav(0.2));
      assert.equal(await choose(), 'ok');
      const saved = fs.readFileSync(path.join(home, 'sound', 'own'));
      assert.equal(await sound(), 'own');
      for (const [bytes, expected] of [[wav(3.2), 'long'], [wav(0.2, true), 'silent'],
        [Buffer.from('broken'), 'unreadable'], [Buffer.alloc(2 * 1024 * 1024 + 1), 'big']]) {
        fs.writeFileSync(picked, bytes);
        assert.equal(await choose(), expected);
        assert.deepEqual(fs.readFileSync(path.join(home, 'sound', 'own')), saved);
        assert.equal(await sound(), 'own');
      }
      // Reloading the card must decode the stored copy without any relaxed page policy.
      const reloadSoundCard = async () => {
        await cdp.eval('window.beforeSoundReload = true');
        await cdp.send('Page.reload');
        const until = Date.now() + 5000;
        while (Date.now() < until) {
          try {
            if (await cdp.eval('!window.beforeSoundReload && document.body?.dataset.soundReady === "yes"')) return;
          } catch { /* the previous context is going away */ }
          await sleep(50);
        }
        throw new Error('the reloaded sound was not ready');
      };
      await reloadSoundCard();
      for (const [demo, expected] of [['claude-bash', 'own'], ['codex-push', 'danger']]) {
        const agent = demo === 'claude-bash' ? 'claude' : 'codex';
        const body = demo === 'claude-bash' ? claudeShell('echo sound-check') : demos[demo].payload;
        const pending = request(port, token, { route: '/v1/hooks/' + agent, body });
        await cdp.waitFor(topCard('.btn-deny'), 'a card with a custom sound');
        await cdp.waitFor(`document.body.dataset.soundKind === '${expected}'`, 'the correct sound');
        await cdp.eval(`${topCard('.btn-deny')}.click()`);
        await pending;
        await cdp.waitFor('!document.querySelector(".card")', 'the card to leave');
      }
      fs.unlinkSync(path.join(home, 'sound', 'own'));
      await reloadSoundCard();
      const pending = request(port, token, { route: '/v1/hooks/claude', body: demos['claude-write'].payload });
      await cdp.waitFor(topCard('.btn-deny'), 'the card without its sound file');
      await cdp.eval(`${topCard('.btn-deny')}.click()`);
      await pending;
      await cdp.waitFor('!document.querySelector(".card")', 'the card without a file to leave');
      assert.equal(await cdp.eval('document.body.dataset.soundKind'), 'original');
      fs.writeFileSync(picked, wav(0.2));
      assert.equal(await choose(), 'ok');
    });

    await step('Requests without the token are refused', async () => {
      const res = await request(port, 'f'.repeat(64), { route: '/v1/hooks/claude', body: demos['claude-bash'].payload });
      assert.equal(res.status, 401);
    });

    await step('Quit Nod exits the app from the tray', async () => {
      const exited = new Promise((resolve) => app.once('exit', (code) => resolve(code)));
      // Disconnect the inspector before Electron exits so it never waits for the debugger.
      await main.eval("setTimeout(() => nodDebug.click('Quit Nod'), 0); true");
      main.close();
      const code = await Promise.race([exited, sleep(5000).then(() => 'timeout')]);
      assert.notEqual(code, 'timeout', 'Quit Nod left the app running');
      assert.equal(code, 0);
    });

    await step('A picked sound survives a full restart', async () => {
      cdp.close();
      panel.close();
      restarted = spawn(packaged || electron,
        packaged ? [`--inspect=${inspectPort}`, `--remote-debugging-port=${debugPort}`]
          : [`--inspect=${inspectPort}`, ROOT, `--remote-debugging-port=${debugPort}`],
        { env: { ...process.env, NOD_HOME: home, NOD_DEBUG: '1',
          CLAUDE_CONFIG_DIR: path.join(agentHome, 'claude'), CODEX_HOME: path.join(agentHome, 'codex') },
        stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
      restarted.stdout.on('data', (d) => logs.push(String(d)));
      restarted.stderr.on('data', (d) => logs.push(String(d)));
      cdp = await Cdp.connect(debugPort);
      main = await Cdp.connect(inspectPort, (t) => t.type === 'node');
      await main.eval('nodDebug.quietSound()');
      await cdp.waitFor('document.body?.dataset.soundReady === "yes"', 'the stored sound after restart');
      const saved = await main.eval('nodDebug.settingsState().ui');
      assert.equal(saved.sound, 'own');
      assert.equal(saved.soundName, 'sample.wav');
      assert.equal(saved.volume, 37);
      assert.equal(saved.accent, '#459f76');
      const pending = request(port, token, { route: '/v1/hooks/claude', body: demos['claude-write'].payload });
      await cdp.waitFor(topCard('.btn-deny'), 'a card after restart');
      await cdp.waitFor('document.body.dataset.soundKind === "own"', 'the stored audio to decode');
      await cdp.eval(`${topCard('.btn-deny')}.click()`);
      await pending;
      const exited = new Promise((resolve) => restarted.once('exit', resolve));
      await main.eval("setTimeout(() => nodDebug.click('Quit Nod'), 0); true");
      main.close();
      assert.equal(await Promise.race([exited, sleep(5000).then(() => 'timeout')]), 0);
    });

    console.log(`\n${results.length} checks passed.`);
  } catch (err) {
    console.error(`\nFAILED: ${err.message}`);
    console.error(logs.join('').split('\n').slice(-30).join('\n'));
    process.exitCode = 1;
  } finally {
    cdp?.close();
    main?.close();
    panel?.close();
    if (app.exitCode === null && app.signalCode === null) stopApp(app);
    if (restarted && restarted.exitCode === null && restarted.signalCode === null) stopApp(restarted);
    await sleep(500);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    fs.rmSync(agentHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

// Exit explicitly: nothing left over may keep the process alive.
main().then(() => process.exit(process.exitCode || 0));
