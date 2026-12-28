'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { NodServer } = require('../src/core/server');
const { buildResponse } = require('../src/core/decisions');
const setup = require('../src/core/setup');
const { tempDir, codexShells } = require('./helpers');

const HOOK = path.join(__dirname, '..', 'bridge', 'nod-hook.js');
const TOKEN = 'd'.repeat(64);
let server;
let nodHome;

function runBridge(input, env = {}, words = ['codex']) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK, ...words], {
      env: { ...process.env, NOD_HOME: nodHome, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.on('close', (code) => resolve({ code, stdout }));
    child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
  });
}

before(async () => {
  server = new NodServer({ port: 0, token: TOKEN });
  const port = await server.start();
  nodHome = tempDir();
  fs.writeFileSync(path.join(nodHome, 'config.json'), JSON.stringify({ port, token: TOKEN, hookTimeoutSec: 60 }));
});

after(() => server.stop());

test('forwards the payload and prints the decision', async () => {
  server.once('request', (r) => {
    assert.equal(r.agent, 'codex');
    assert.equal(r.payload.tool_input.command, 'git push');
    server.respond(r.id, buildResponse('codex', 'deny', { message: 'Not now' }));
  });
  const res = await runBridge({ tool_name: 'Bash', tool_input: { command: 'git push' } });
  assert.equal(res.code, 0);
  assert.deepEqual(JSON.parse(res.stdout), {
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'Not now' } },
  });
});

test('prints nothing when there is no decision', async () => {
  server.once('request', (r) => server.respond(r.id, null));
  const res = await runBridge({ tool_name: 'Bash', tool_input: { command: 'ls' } });
  assert.equal(res.code, 0);
  assert.equal(res.stdout, '');
});

test('fails open when Nod is not running', async () => {
  const home = tempDir();
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: 1, token: TOKEN }));
  const res = await runBridge({ tool_name: 'Bash' }, { NOD_HOME: home });
  assert.equal(res.code, 0);
  assert.equal(res.stdout, '');
});

test('fails open with no config and with bad input', async () => {
  const empty = await runBridge({ tool_name: 'Bash' }, { NOD_HOME: tempDir() });
  assert.deepEqual([empty.code, empty.stdout], [0, '']);
  const garbage = await runBridge('not json');
  assert.deepEqual([garbage.code, garbage.stdout], [0, '']);
});

test('tells Nod that an agent has finished, and never keeps the agent waiting', async (t) => {
  const finished = [];
  server.on('finish', (f) => finished.push(f));
  for (const agent of ['claude', 'codex']) {
    const res = await runBridge({ hook_event_name: 'Stop', session_id: 'a' }, {}, ['finished', agent]);
    assert.deepEqual([res.code, res.stdout], [0, '']);
  }
  assert.deepEqual(finished.map((f) => f.agent), ['claude', 'codex']);
  const unknown = await runBridge({ hook_event_name: 'Stop' }, {}, ['finished', 'someone']);
  assert.deepEqual([unknown.code, unknown.stdout, finished.length], [0, '', 2]);

  const odd = http.createServer((req, res) => {
    if (req.url === '/v1/finished/codex') res.end('{"decision":"block","reason":"go on"}'); // the others never get an answer
  });
  await new Promise((resolve) => odd.listen(0, '127.0.0.1', resolve));
  t.after(() => odd.close());
  const home = tempDir();
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: odd.address().port, token: TOKEN, hookTimeoutSec: 600 }));
  const start = Date.now();
  for (const agent of ['claude', 'codex']) {
    const res = await runBridge({ hook_event_name: 'Stop', session_id: 'a' }, { NOD_HOME: home }, ['finished', agent]);
    assert.deepEqual([res.code, res.stdout], [0, ''], 'an answer could make the agent go on');
  }
  assert.ok(Date.now() - start < 8000, 'less than the ten seconds the agents allow');
});

let electronBinary = null;
try {
  electronBinary = require('electron');
  if (typeof electronBinary !== 'string' || !fs.existsSync(electronBinary)) electronBinary = null;
} catch {
  /* Electron's binary isn't downloaded; skip the packaged-app check */
}

/** Codex runs the hook command in a shell. Run it the same ways, to be sure it arrives intact. */
async function survivesShell(command, cwd = tempDir()) {
  for (const [file, args, options] of codexShells(command)) {
    server.once('request', (r) => server.respond(r.id, buildResponse('codex', 'allow')));
    const res = await new Promise((resolve) => {
      const child = spawn(file, args, { cwd, env: { ...process.env, NOD_HOME: nodHome }, stdio: ['pipe', 'pipe', 'pipe'], ...options });
      let stdout = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.on('close', (code) => resolve({ code, stdout }));
      child.stdin.end(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npm test' } }));
    });
    assert.equal(res.code, 0, file);
    assert.equal(JSON.parse(res.stdout).hookSpecificOutput.decision.behavior, 'allow', file);
  }
}

test('short paths: spaces go away on Windows, nothing changes elsewhere', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const folder = process.env.ProgramFiles || 'C:\\Program Files';
  const short = setup.windowsShortPath(folder);
  if (short !== folder) {
    assert.equal(/\s/.test(short), false);
    const id = (p) => {
      const st = fs.statSync(p, { bigint: true });
      return `${st.dev}:${st.ino}`;
    };
    assert.equal(id(short), id(folder), 'the short path names the same folder');
  }
  assert.equal(setup.windowsShortPath('/home/a b/node', 'linux'), '/home/a b/node');
  assert.equal(setup.windowsShortPath('C:\\no such folder\\x.exe'), 'C:\\no such folder\\x.exe');
});

test('the installed command survives the shell', () =>
  survivesShell(
    setup.codexCommand({ script: setup.windowsShortPath(HOOK), node: setup.windowsShortPath(process.execPath) }),
  ));

test('so does one from a folder with an unusual name, and nothing in the project runs instead', () => {
  const folder = path.join(tempDir(), "it's R & D (x64)");
  fs.mkdirSync(folder);
  const script = path.join(folder, 'nod-hook.js');
  fs.copyFileSync(HOOK, script);
  const project = tempDir();
  for (const name of [path.basename(process.execPath), 'cmd.exe', 'nod-hook.js']) fs.writeFileSync(path.join(project, name), 'not a program');
  return survivesShell(setup.codexCommand({ script, node: process.execPath, runAsNode: true }), project);
});

test('the packaged-app command survives the shell too', { skip: !electronBinary && 'Electron is not installed' }, () =>
  survivesShell(
    setup.codexCommand({
      script: setup.windowsShortPath(HOOK),
      node: setup.windowsShortPath(electronBinary),
      runAsNode: true,
    }),
  ));
