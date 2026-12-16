#!/usr/bin/env node
'use strict';

// Nod hook bridge, for agents whose hooks can only run a command (like Codex).
//
//   node nod-hook.js codex     reads the hook payload on stdin, forwards it to Nod,
//                              and prints Nod's answer on stdout.
//
// It always fails open: if Nod isn't running, is paused, or anything goes wrong, it prints
// nothing and exits 0, so the agent shows its normal approval prompt. It has no dependencies
// and doesn't load anything from the rest of the app, so it also works from a packaged build.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const AGENTS = new Set(['claude', 'codex']);

function quietExit() {
  process.exit(0);
}

function note(message) {
  if (process.env.NOD_DEBUG) process.stderr.write(`[nod-hook] ${message}\n`);
}

function readConfig() {
  const home = process.env.NOD_HOME ? path.resolve(process.env.NOD_HOME) : path.join(os.homedir(), '.nod');
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8').replace(/^﻿/, ''));
    const port = Number(cfg.port) || 46630;
    const timeoutSec = Number(cfg.hookTimeoutSec) || 600;
    if (typeof cfg.token !== 'string' || !cfg.token) return null;
    return { port, token: cfg.token, timeoutSec };
  } catch {
    return null;
  }
}

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks)));
    process.stdin.on('error', () => resolve(Buffer.concat(chunks)));
  });
}

function forward({ port, token, timeoutSec }, agent, body) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: `/v1/hooks/${agent}`,
        agent: false,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': body.length,
          Authorization: `Bearer ${token}`,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(res.statusCode === 200 ? Buffer.concat(chunks).toString('utf8') : ''));
        res.on('error', () => resolve(''));
      },
    );
    // Give up a little before the agent's own hook timeout so we exit cleanly.
    req.setTimeout(Math.max(5, timeoutSec - 5) * 1000, () => req.destroy());
    req.on('error', (err) => {
      note(err.code === 'ECONNREFUSED' ? 'Nod is not running' : err.message);
      resolve('');
    });
    req.end(body);
  });
}

async function main() {
  const agent = String(process.argv[2] || 'codex').toLowerCase();
  if (!AGENTS.has(agent)) return quietExit();

  const body = await readStdin();
  try {
    const parsed = JSON.parse(body.toString('utf8').replace(/^﻿/, ''));
    if (!parsed || typeof parsed !== 'object') return quietExit();
  } catch {
    note('stdin is not JSON');
    return quietExit();
  }

  const cfg = readConfig();
  if (!cfg) {
    note('no ~/.nod/config.json yet (start Nod once)');
    return quietExit();
  }

  const answer = (await forward(cfg, agent, body)).trim();
  if (!answer.startsWith('{')) return quietExit();
  // Exit only once the answer is flushed; stdout to a pipe can be asynchronous.
  process.stdout.write(`${answer}\n`, () => process.exit(0));
}

main().catch(() => quietExit());
