'use strict';

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** Sends a request and returns { status, text, req }. `req` lets a test hang up early. */
function send(port, { method = 'POST', path: p = '/v1/hooks/claude', body = {}, headers = {} } = {}) {
  const data = typeof body === 'string' ? body : JSON.stringify(body);
  let req;
  const done = new Promise((resolve, reject) => {
    req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: p,
        method,
        agent: false,
        headers: method === 'GET' ? headers : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode, text }));
      },
    );
    req.on('error', reject);
    if (method === 'GET') req.end();
    else req.end(data);
  });
  return { done, req };
}

const temps = [];

/** A new empty folder, which goes away when the test file is done. */
function tempDir(prefix = 'nod-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

process.on('exit', () => {
  for (const dir of temps) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* something still has it open */
    }
  }
});

function once(emitter, event) {
  return new Promise((resolve) => emitter.once(event, resolve));
}

/**
 * The ways Codex starts a hook command, as arguments for spawn: in the shell of the session,
 * which is PowerShell on Windows, or in cmd.exe when it knows none. (In Codex's source:
 * codex-rs/hooks/src/engine/command_runner.rs.)
 */
function codexShells(command) {
  if (process.platform !== 'win32') return [['/bin/sh', ['-c', command], {}]];
  const script = `${command}\nif ($?) { exit 0 }\nif ($LASTEXITCODE) { exit $LASTEXITCODE }\nexit 1`;
  return [
    ['powershell.exe', ['-NoProfile', '-Command', script], {}],
    [process.env.ComSpec || 'cmd.exe', ['/C', `"${command}"`], { windowsVerbatimArguments: true }],
  ];
}

module.exports = { send, tempDir, once, codexShells };
