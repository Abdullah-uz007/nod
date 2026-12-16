'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { NodServer } = require('../src/core/server');
const { buildResponse } = require('../src/core/decisions');
const setup = require('../src/core/setup');
const { tempDir } = require('./helpers');

const HOOK = path.join(__dirname, '..', 'bridge', 'nod-hook.js');
const TOKEN = 'd'.repeat(64);
let server;
let nodHome;

function runBridge(input, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK, 'codex'], {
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

// Codex runs the hook command through the system shell. Build the command exactly like setup
// does and run it the ways a shell might receive it, to be sure it arrives intact.
function shellRuns(command) {
  if (process.platform !== 'win32') {
    return [{ name: 'sh -c', file: '/bin/sh', args: ['-c', command], verbatim: false }];
  }
  const comspec = process.env.ComSpec || 'cmd.exe';
  return [
    { name: 'cmd /C <command>', file: comspec, args: ['/d', '/c', command], verbatim: true },
    { name: 'cmd /C "<command>"', file: comspec, args: ['/d', '/c', `"${command}"`], verbatim: true },
    { name: 'cmd /S /C "<command>"', file: comspec, args: ['/d', '/s', '/c', `"${command}"`], verbatim: true },
    // How a program that quotes each argument C-style (Rust's .arg) would pass it.
    { name: 'cmd /C "escaped"', file: comspec, args: ['/d', '/c', command], verbatim: false, escaped: true },
  ];
}

let electronBinary = null;
try {
  electronBinary = require('electron');
  if (typeof electronBinary !== 'string' || !fs.existsSync(electronBinary)) electronBinary = null;
} catch {
  /* Electron's binary isn't downloaded; skip the packaged-app check */
}

async function survivesShell(command) {
  // A command with quotes in it can't survive C-style escaping on its way to cmd.exe. Setup
  // avoids quotes with short 8.3 paths, but some drives have those turned off.
  const quoted = /["']/.test(command);
  for (const run of shellRuns(command)) {
    if (quoted && run.escaped) continue;
    server.once('request', (r) => server.respond(r.id, buildResponse('codex', 'allow')));
    const res = await new Promise((resolve) => {
      const child = spawn(run.file, run.args, {
        env: { ...process.env, NOD_HOME: nodHome },
        windowsVerbatimArguments: run.verbatim,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.on('close', (code) => resolve({ code, stdout }));
      child.stdin.end(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npm test' } }));
    });
    assert.equal(res.code, 0, run.name);
    assert.equal(JSON.parse(res.stdout).hookSpecificOutput.decision.behavior, 'allow', run.name);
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
    setup.codexCommand({ hookPath: setup.windowsShortPath(HOOK), node: setup.windowsShortPath(process.execPath) }),
  ));

test('the packaged-app command survives the shell too', { skip: !electronBinary && 'Electron is not installed' }, () =>
  survivesShell(
    setup.codexCommand({
      hookPath: setup.windowsShortPath(HOOK),
      node: setup.windowsShortPath(electronBinary),
      runAsNode: true,
    }),
  ));
