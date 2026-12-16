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

function tempDir(prefix = 'nod-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function once(emitter, event) {
  return new Promise((resolve) => emitter.once(event, resolve));
}

module.exports = { send, tempDir, once };
