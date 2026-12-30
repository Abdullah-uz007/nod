'use strict';

// Checks your never-allow and always-ask rules before an agent does anything, in every mode,
// including the ones where the agent never asks (Claude Code's auto mode, Codex's full access).
// While you've stopped everything (see stop.js), it blocks every action.
//
//   node nod-rules.js claude         reads the PreToolUse payload on stdin and prints an answer,
//   node nod-rules.js codex 600      but only when a rule applies (600: the hook's time limit).
//
// Agents run a one-file copy of this from Nod's own folder (see bundle.js), so all of this also
// holds while Nod is paused or closed. It never says "allow": without a rule, the agent's own
// settings decide.

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { loadConfig, checkedPath } = require('./config');
const { normalize, AGENT_NAMES } = require('./normalize');
const { buildCheck, buildStop } = require('./decisions');
const { RuleStore, isBroad, denyMessage, askMessage, unansweredMessage } = require('./rules');
const { isStopped } = require('./stop');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    const done = () => resolve(Buffer.concat(chunks).toString('utf8').replace(/^﻿/, ''));
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', done);
    process.stdin.on('error', done);
  });
}

/** Resolves once the text has left this process: stdout to a pipe can be asynchronous. */
function print(answer) {
  return new Promise((resolve) => process.stdout.write(`${JSON.stringify(answer)}\n`, resolve));
}

/** The user's rules. A file someone is saving right now gets a few more tries. */
async function readRules(home) {
  for (let tries = 1; ; tries += 1) {
    const store = new RuleStore({ file: path.join(home, 'rules.json') }).load();
    if (!store.error || tries === 4) return store;
    await sleep(50);
  }
}

/** Lets Nod show that this agent really runs the check. Written at most once a minute. */
function leaveMark(home, agent) {
  const file = checkedPath(home, agent);
  try {
    if (Date.now() - fs.statSync(file).mtimeMs < 60000) return;
  } catch {
    /* the first time */
  }
  try {
    fs.writeFileSync(file, `${new Date().toISOString()}\n`);
  } catch {
    /* only the note in Nod's window depends on it */
  }
}

/**
 * Sends the action to a running Nod, which has `waitSec` to answer. Resolves with the answer,
 * or null without one.
 */
function askNod({ home, agent, text, waitSec }) {
  return new Promise((resolve) => {
    let config = null;
    try {
      config = loadConfig({ env: { NOD_HOME: home }, create: false });
    } catch {
      /* no settings yet */
    }
    if (!config || !config.token) return resolve(null);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: config.port,
        method: 'POST',
        path: `/v1/hooks/${agent}?wait=${waitSec}`,
        agent: false,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(text),
          Authorization: `Bearer ${config.token}`,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('error', () => resolve(null));
        res.on('end', () => {
          try {
            resolve(res.statusCode === 200 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null);
          } catch {
            resolve(null);
          }
        });
      },
    );
    // Nod ends the wait itself. This is for a Nod that hangs.
    const timer = setTimeout(() => req.destroy(), (waitSec + 1) * 1000);
    req.on('close', () => clearTimeout(timer));
    req.on('error', () => resolve(null));
    req.end(text);
  });
}

/** The rule that stops this action or asks about it: {action: 'deny'|'ask', rule}, or null. */
function verdictOn(agent, text, store) {
  const card = normalize(agent, JSON.parse(text));
  if (!card) return null;
  const { action, rule } = store.evaluate(card);
  return rule && action !== 'allow' ? { action, rule } : null;
}

async function main({ home, args = process.argv.slice(2) }) {
  const agent = args[0];
  if (!AGENT_NAMES[agent]) return;
  const text = await readStdin();
  leaveMark(home, agent);
  // This comes before anything that can go wrong or make an exception.
  if (isStopped(home)) {
    await print(buildStop(agent, 'PreToolUse'));
    await askNod({ home, agent, text, waitSec: 1 });
    return;
  }
  const store = await readRules(home);
  if (!store.error && !store.rules.some(isBroad)) return;

  let verdict;
  try {
    verdict = verdictOn(agent, text, store);
  } catch (err) {
    const reason = `Nod couldn't check this action against the user's rules (${err.message}), so it was blocked. Tell the user.`;
    await print(buildCheck('deny', reason));
    return;
  }
  if (!verdict) return;

  if (verdict.action === 'deny') {
    await print(buildCheck('deny', denyMessage(verdict.rule)));
    // For the note on screen and the history. The answer is already out.
    await askNod({ home, agent, text, waitSec: 1 });
    return;
  }
  if (agent === 'claude') {
    // Claude Code asks, and its question reaches you on Nod's card like any other.
    await print(buildCheck('ask', askMessage(verdict.rule)));
    return;
  }
  // Codex can't be told to ask from here, so the action waits while Nod shows the card. An
  // answer has to come before the hook's own time limit: Codex would let the action run.
  const waitSec = Math.max(1, (Number(args[1]) || 600) - 5);
  const answer = await askNod({ home, agent, text, waitSec });
  const decision = answer && answer.hookSpecificOutput && answer.hookSpecificOutput.permissionDecision;
  if (decision === 'allow') return;
  await print(decision === 'deny' ? answer : buildCheck('deny', unansweredMessage(verdict.rule)));
}

module.exports = { main };
