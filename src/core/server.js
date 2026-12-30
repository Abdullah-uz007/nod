'use strict';

// Nod's local server. Agents POST a hook's payload and the request stays open until you
// decide. The response body is the hook's answer, so there's no other protocol. Most of them
// are PermissionRequest hooks; the rule check (check.js) reports PreToolUse ones. When an agent
// has finished, there's nothing to decide, and it gets its empty answer right away.
//
//   POST /v1/hooks/claude       Claude Code (native HTTP hook)
//   POST /v1/hooks/codex        Codex (through bridge/nod-hook.js)
//   POST /v1/finished/<agent>   either of them has finished (through bridge/nod-hook.js)
//   GET  /v1/health             liveness check for setup and the bridge
//
// HTTP can only ask. Nothing here can approve a request; decisions come from the app's UI.

const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const AGENTS = new Set(['claude', 'codex']);
const MAX_BODY_BYTES = 8 * 1024 * 1024;

function digest(s) {
  return crypto.createHash('sha256').update(String(s)).digest();
}

function safeEqual(a, b) {
  return crypto.timingSafeEqual(digest(a), digest(b));
}

class NodServer extends EventEmitter {
  /**
   * @param {object} opts
   * @param {number} opts.port
   * @param {string} opts.token
   * @param {string} [opts.version]
   * @param {number} [opts.maxHoldMs]  Answer with "no decision" after this long, as a backstop.
   * @param {number} [opts.requestTimeoutMs]  Time allowed to receive a request body.
   * @param {() => boolean} [opts.stopped]  Whether you've stopped everything (see stop.js).
   */
  constructor({ port, token, version = '0.0.0', maxHoldMs = 630000, requestTimeoutMs = 30000, stopped = () => false }) {
    super();
    if (!token) throw new Error('A token is required');
    this.port = port;
    this.token = token;
    this.version = version;
    this.maxHoldMs = maxHoldMs;
    this.requestTimeoutMs = requestTimeoutMs;
    this.stopped = stopped;
    this.paused = false;
    this.pending = new Map();
    this.server = null;
  }

  start() {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this._handle(req, res));
      server.requestTimeout = this.requestTimeoutMs;
      server.headersTimeout = Math.min(this.requestTimeoutMs, 20000);
      server.keepAliveTimeout = 5000;
      server.timeout = 0;
      const onError = (err) => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        server.on('error', (err) => this.emit('error', err));
        this.server = server;
        this.port = server.address().port;
        resolve(this.port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(this.port, '127.0.0.1');
    });
  }

  stop() {
    for (const id of [...this.pending.keys()]) this.respond(id, null);
    if (!this.server) return Promise.resolve();
    const server = this.server;
    this.server = null;
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
  }

  /** Ends a held request. `body` null means "no decision". Returns false if it was already gone. */
  respond(id, body) {
    const entry = this.pending.get(id);
    if (!entry) return false;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    entry.settled = true;
    const res = entry.res;
    if (res.writableEnded || res.destroyed) return false;
    if (body == null) {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': 0 });
      res.end();
    } else {
      const text = JSON.stringify(body);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
      res.end(text);
    }
    return true;
  }

  _reject(res, status, message) {
    const text = JSON.stringify({ error: message });
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text), Connection: 'close' });
    res.end(text);
  }

  _checkHeaders(req) {
    // Browsers attach Origin and Sec-Fetch-* headers; agents and the bridge never do.
    if (req.headers.origin !== undefined) return [403, 'Requests from browsers are not allowed'];
    if (req.headers['sec-fetch-site'] !== undefined || req.headers['sec-fetch-mode'] !== undefined) {
      return [403, 'Requests from browsers are not allowed'];
    }
    // A Host check blocks DNS rebinding.
    const host = String(req.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return [403, 'Unexpected Host header'];
    const auth = String(req.headers.authorization || '');
    const match = /^Bearer\s+(\S+)$/i.exec(auth);
    if (!match || !safeEqual(match[1], this.token)) return [401, 'Missing or wrong token'];
    return null;
  }

  _handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const problem = this._checkHeaders(req);
    if (problem) return this._reject(res, problem[0], problem[1]);

    if (req.method === 'GET' && url.pathname === '/v1/health') {
      const text = JSON.stringify({ ok: true, app: 'nod', version: this.version, paused: this.paused });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
      return res.end(text);
    }

    const route = /^\/v1\/(hooks|finished)\/([a-z0-9-]+)$/.exec(url.pathname);
    if (!route) return this._reject(res, 404, 'Not found');
    if (req.method !== 'POST') return this._reject(res, 405, 'Use POST');
    const [, kind, agent] = route;
    if (!AGENTS.has(agent)) return this._reject(res, 404, `Unknown agent: ${agent}`);
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
      return this._reject(res, 415, 'Send application/json');
    }

    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooBig = true;
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', () => {});
    req.on('end', () => {
      if (tooBig) return;
      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^﻿/, ''));
      } catch {
        return this._reject(res, 400, 'Body is not valid JSON');
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return this._reject(res, 400, 'Body must be a JSON object');
      }
      if (kind === 'finished') return this._finish(agent, payload, res);
      // The rule check says how long it can wait: it has to answer before its hook's time limit.
      const wait = Number(url.searchParams.get('wait'));
      this._hold(agent, payload, res, wait >= 1 && wait <= 86400 ? wait * 1000 : null);
    });
  }

  _finish(agent, payload, res) {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': 0 });
    res.end();
    if (!this.paused) this.emit('finish', { agent, payload, receivedAt: Date.now() });
  }

  _hold(agent, payload, res, waitMs) {
    // Pausing hides the cards. Your rules and your stop still hold, so what they answer gets through.
    if (this.paused && payload.hook_event_name !== 'PreToolUse' && !this.stopped()) {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': 0 });
      return res.end();
    }
    const id = crypto.randomUUID();
    const entry = { id, agent, payload, res, receivedAt: Date.now(), settled: false, timer: null };
    this.pending.set(id, entry);

    // The agent hung up first: you answered in the agent, pressed Esc, or its hook timed out.
    res.on('close', () => {
      if (entry.settled || res.writableEnded) return;
      entry.settled = true;
      clearTimeout(entry.timer);
      this.pending.delete(id);
      this.emit('cancel', { id, reason: 'closed', heldMs: Date.now() - entry.receivedAt });
    });

    entry.timer = setTimeout(() => {
      if (this.respond(id, null)) this.emit('cancel', { id, reason: 'expired', heldMs: Date.now() - entry.receivedAt });
    }, waitMs || this.maxHoldMs);
    entry.timer.unref?.();

    this.emit('request', { id, agent, payload, receivedAt: entry.receivedAt, waitMs, paused: this.paused });
  }
}

module.exports = { NodServer, AGENTS, MAX_BODY_BYTES };
