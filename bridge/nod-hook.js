#!/usr/bin/env node
'use strict';

// Nod hook bridge, for hooks that can only run a command: all of Codex's, and the ones that
// tell Nod when Claude Code has finished (over HTTP it would complain whenever Nod is closed).
//
//   node nod-hook.js codex             reads the hook payload on stdin, forwards it to Nod,
//                                      and prints Nod's answer on stdout.
//   node nod-hook.js finished codex    forwards it too, but there's nothing to answer.
//
// It always fails open: if Nod isn't running, is paused, or anything goes wrong, it prints
// nothing and exits 0, so the agent shows its normal approval prompt. It has no dependencies
// and doesn't load anything from the rest of the app, so it also works from a packaged build.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const AGENTS = new Set(['claude', 'codex']);
const FINISHED_SEC = 3; // nobody has to answer, so don't keep the agent waiting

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

function forward({ port, token }, route, body, waitSec) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: route,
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
    req.setTimeout(waitSec * 1000, () => req.destroy());
    req.on('error', (err) => {
      note(err.code === 'ECONNREFUSED' ? 'Nod is not running' : err.message);
      resolve('');
    });
    req.end(body);
  });
}

async function main() {
  const words = process.argv.slice(2).map((word) => word.toLowerCase());
  const finished = words[0] === 'finished';
  const agent = words[finished ? 1 : 0] || 'codex';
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

  if (finished) {
    await forward(cfg, `/v1/finished/${agent}`, body, FINISHED_SEC);
    return quietExit(); // never an answer, because that could make the agent go on
  }
  // Give up a little before the agent's own hook timeout so we exit cleanly.
  const answer = (await forward(cfg, `/v1/hooks/${agent}`, body, Math.max(5, cfg.timeoutSec - 5))).trim();
  if (!answer.startsWith('{')) return quietExit();
  // Exit only once the answer is flushed; stdout to a pipe can be asynchronous.
  process.stdout.write(`${answer}\n`, () => process.exit(0));
}

main().catch(() => quietExit());
