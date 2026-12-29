#!/usr/bin/env node
'use strict';

// Sends sample permission requests to a running Nod, exactly like an agent would, and prints
// what you answered. Good for trying Nod out, and for recording a demo.
//
//   npm run demo                         five cards: a command, a question, a Codex patch, a risky
//                                        push, and an agent that has finished
//   npm run demo -- codex-push           just one (see --list for names)
//   npm run demo -- --all                every sample
//   npm run demo -- --gap 2000           wait 2 s between cards (default 600 ms)

const http = require('node:http');
const os = require('node:os');
const brand = require('../src/core/brand');
const { loadConfig } = require('../src/core/config');
const { demoPayloads, demoFinish } = require('../src/core/demo');
const { AGENT_NAMES, normalize } = require('../src/core/normalize');
const { NOTE_LEAD } = require('../src/core/decisions');

const DEFAULT = ['claude-bash', 'claude-question', 'codex-patch', 'codex-push', 'claude-finished'];
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const dim = paint('2');
const green = paint('32');
const red = paint('31');
const yellow = paint('33');

function post(config, { agent, route = 'hooks', payload }) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: config.port,
        method: 'POST',
        path: `/v1/${route}/${agent}`,
        agent: false,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Authorization: `Bearer ${config.token}`,
        },
      },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode, text }));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

function describe({ status, text }) {
  if (status !== 200) return red(`error ${status}`);
  if (!text) return yellow('passed back to the agent');
  const decision = JSON.parse(text).hookSpecificOutput?.decision || {};
  const answers = decision.updatedInput?.answers;
  if (answers) return green(`answered: ${Object.values(answers).join(' / ')}`);
  if (decision.behavior === 'allow') return green(decision.updatedPermissions ? 'always allowed' : 'allowed');
  if (decision.behavior === 'deny') return red(['denied', decision.message.split(NOTE_LEAD)[1]].filter(Boolean).join(': '));
  return text;
}

const isFinish = (demo) => demo.route === 'finished';
const titleOf = (demo) => (isFinish(demo) ? 'Has finished' : normalize(demo.agent, demo.payload).title);

async function main(argv) {
  const all = [...demoPayloads(process.platform), demoFinish({ dir: os.tmpdir() })];
  if (argv.includes('--list')) {
    for (const d of all) console.log(`${d.name.padEnd(20)} ${dim(titleOf(d))}`);
    return;
  }
  const gapIndex = argv.indexOf('--gap');
  const gap = gapIndex >= 0 ? Math.max(0, Number(argv[gapIndex + 1]) || 0) : 600;
  const names = argv.includes('--all')
    ? all.map((d) => d.name)
    : argv.filter((a, i) => !a.startsWith('-') && argv[i - 1] !== '--gap');
  const chosen = (names.length ? names : DEFAULT).map((name) => {
    const demo = all.find((d) => d.name === name);
    if (!demo) throw new Error(`No sample called "${name}". Try --list.`);
    return demo;
  });

  const config = loadConfig({ create: false });
  if (!config.token) throw new Error(`${brand.name} hasn't been set up yet. Start it once with: npm start`);

  console.log(dim(`Sending ${chosen.length} sample request${chosen.length > 1 ? 's' : ''} to ${brand.name}…\n`));
  const answers = chosen.map(
    (demo, i) =>
      new Promise((resolve) => setTimeout(resolve, i * gap)).then(async () => {
        const label = `${AGENT_NAMES[demo.agent]} · ${titleOf(demo)}`;
        try {
          const res = await post(config, demo);
          console.log(`  ${label.padEnd(34)} → ${isFinish(demo) && res.status === 200 ? dim('nothing to answer') : describe(res)}`);
        } catch (err) {
          if (err.code === 'ECONNREFUSED') {
            console.log(`  ${label.padEnd(34)} → ${red(`${brand.name} isn't running (start it with npm start)`)}`);
          } else {
            console.log(`  ${label.padEnd(34)} → ${red(err.message)}`);
          }
        }
      }),
  );
  await Promise.all(answers);
  console.log('');
}

main(process.argv.slice(2)).catch((err) => {
  console.error(red(err.message));
  process.exitCode = 1;
});
