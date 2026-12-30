'use strict';

// Runs the rule check the way an agent does: as a separate program, from the single file Nod
// installs, with nothing else of Nod next to it.

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { tempDir, codexShells } = require('./helpers');
const { installCheck, checkedAt, claudeCheck, codexCommand } = require('../src/core/setup');
const { saveConfig } = require('../src/core/config');
const { NodServer } = require('../src/core/server');
const { Controller } = require('../src/core/controller');
const { RuleStore } = require('../src/core/rules');
const { isStopped, setStopped } = require('../src/core/stop');
const { buildStop } = require('../src/core/decisions');
const { demoPayloads } = require('../src/core/demo');

const TOKEN = 'b'.repeat(64);
let shared;

/** A Nod folder with the installed check and these rules. */
function home(rules, { port = 1, raw, folder = '' } = {}) {
  const dir = path.join(tempDir(), folder);
  const env = { NOD_HOME: dir };
  const script = installCheck({ env });
  saveConfig({ port, token: TOKEN }, { env });
  if (raw !== undefined) fs.writeFileSync(path.join(dir, 'rules.json'), raw);
  else if (rules) fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ version: 1, rules }));
  return { dir, env, script };
}

const run = (script, args, payload, options) => start(process.execPath, [script, ...args], payload, options);

function start(program, args, payload, { env = {}, ...options } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(program, args, { cwd: path.parse(__dirname).root, env: { ...process.env, ...env }, ...options });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => resolve({ code, err, ms: Date.now() - started, answer: out.trim() ? JSON.parse(out) : null }));
    child.stdin.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
  });
}

const action = (command, more = {}) => ({
  hook_event_name: 'PreToolUse',
  session_id: 's1',
  turn_id: 't1',
  cwd: process.platform === 'win32' ? 'C:\\work\\app' : '/work/app',
  permission_mode: 'auto',
  tool_name: 'Bash',
  tool_input: { command },
  ...more,
});
const decisionOf = ({ answer }) => (answer ? answer.hookSpecificOutput.permissionDecision : null);
const reasonOf = ({ answer }) => answer.hookSpecificOutput.permissionDecisionReason;

const never = { action: 'deny', kind: 'shell', pattern: 'npm publish*', note: 'Releases go through CI' };
const always = { action: 'ask', kind: 'shell', pattern: 'git push*' };
const allow = { action: 'allow', kind: 'shell', pattern: 'npm test*' };

/** A running Nod for a home folder: the real server and controller, and what they reported. */
async function nod(where) {
  const stopped = () => isStopped(where.dir);
  const server = new NodServer({ port: 0, token: TOKEN, stopped });
  await server.start();
  saveConfig({ port: server.port, token: TOKEN }, { env: where.env });
  const rules = new RuleStore({ file: path.join(where.dir, 'rules.json') }).load();
  const controller = new Controller({ server, rules, armMs: { normal: 0, danger: 0 }, stopped });
  const decided = [];
  const ruled = [];
  controller.on('decided', (d) => decided.push(d));
  controller.on('ruled', (r) => ruled.push(r));
  return { server, controller, decided, ruled, stop: () => server.stop() };
}

/** Waits for the next card and answers it. */
function answerNext(controller, act) {
  return new Promise((resolve) => {
    const onChange = () => {
      const top = controller.top();
      if (!top) return;
      controller.off('change', onChange);
      controller.markShown(top.id);
      resolve({ card: controller.cards()[0], result: controller.decide(top.id, act) });
    };
    controller.on('change', onChange);
  });
}

before(() => {
  shared = home([never, always, allow]);
});

test('a never-allow rule blocks both agents, with Nod closed', async () => {
  for (const agent of ['claude', 'codex']) {
    const result = await run(shared.script, [agent, '600'], action('cd ui && npm publish --access public'));
    assert.equal(result.code, 0);
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result), /npm publish\*.*Releases go through CI.*don't retry/);
  }
});

test('it starts from any folder, the way each agent starts it', async () => {
  const { script } = home([never], { folder: "it's R & D (x64)" });
  const own = { script, node: process.execPath, runAsNode: true };
  const claude = claudeCheck(own);
  const codex = codexShells(codexCommand({ ...own, args: 'codex 600' }));
  for (const [program, args, options] of [[claude.command, claude.args], ...codex]) {
    assert.equal(decisionOf(await start(program, args, action('npm publish'), options)), 'deny', program);
  }
});

test('it stays quiet about everything else, and never says "allow"', async () => {
  for (const command of ['npm test', 'ls', 'git commit -m "npm publish later"']) {
    assert.equal((await run(shared.script, ['claude'], action(command))).answer, null, command);
  }
});

test('rules are about actions: a question always comes to you', async () => {
  const everything = { action: 'deny', agent: 'any', kind: 'any', pattern: '*', project: null };
  const question = demoPayloads('linux').find((demo) => demo.name === 'claude-question').payload;
  for (const where of [shared, home([everything]), home(null, { raw: '[' })]) {
    const result = await run(where.script, ['claude'], action('', { tool_name: question.tool_name, tool_input: question.tool_input }));
    assert.deepEqual([result.code, result.answer], [0, null]);
  }
});

test('without rules that stop or ask, it does nothing', async () => {
  for (const where of [home(null), home([allow])]) {
    const result = await run(where.script, ['claude'], action('npm publish'));
    assert.deepEqual([result.code, result.answer], [0, null]);
  }
});

test('an always-ask rule makes Claude Code ask', async () => {
  const result = await run(shared.script, ['claude'], action('git push origin main'));
  assert.equal(decisionOf(result), 'ask');
  assert.match(reasonOf(result), /git push\*/);
});

test('rules cover files, not only commands', async () => {
  const where = home([{ action: 'deny', kind: 'edit', pattern: '.env*' }]);
  const cwd = action('').cwd;
  const write = action('', { tool_name: 'Write', tool_input: { file_path: path.join(cwd, '.env'), content: 'A=1' } });
  assert.equal(decisionOf(await run(where.script, ['claude'], write)), 'deny');
  const patch = '*** Begin Patch\n*** Update File: .env\n@@\n-A=1\n+A=2\n*** End Patch';
  assert.equal(decisionOf(await run(where.script, ['codex', '600'], action(patch, { tool_name: 'apply_patch' }))), 'deny');
});

test('the rules come from the folder the check is installed in, whatever NOD_HOME says', async () => {
  const elsewhere = home(null);
  const result = await run(shared.script, ['claude'], action('npm publish'), { env: { NOD_HOME: elsewhere.dir } });
  assert.equal(decisionOf(result), 'deny');
});

test('a rules file that cannot be read makes everything ask', async () => {
  const where = home(null, { raw: '{ "rules": [' });
  const claude = await run(where.script, ['claude'], action('ls'));
  assert.equal(decisionOf(claude), 'ask');
  assert.match(reasonOf(claude), /rules\.json/);
  // Codex can't ask, so a running Nod does.
  const app = await nod(where);
  try {
    const yes = answerNext(app.controller, 'allow');
    assert.equal((await run(where.script, ['codex', '600'], action('ls'))).answer, null);
    assert.match((await yes).card.rule.note, /rules\.json/);
  } finally {
    await app.stop();
  }
});

test('an action it cannot make sense of is blocked while there are rules', async () => {
  const broken = await run(shared.script, ['codex', '600'], 'not json');
  assert.equal(decisionOf(broken), 'deny');
  assert.match(reasonOf(broken), /couldn't check/);
  const none = home([allow]);
  assert.equal((await run(none.script, ['codex', '600'], 'not json')).answer, null);
});

test('it leaves a note that the agent runs it', async () => {
  const where = home([never]);
  assert.equal(checkedAt('codex', where.env), null);
  await run(where.script, ['codex', '600'], action('ls'));
  assert.ok(Date.now() - checkedAt('codex', where.env) < 60000);
  assert.equal(checkedAt('claude', where.env), null);
});

test('a running Nod hears about a block, also while paused', async () => {
  const where = home([never]);
  const app = await nod(where);
  try {
    await run(where.script, ['claude'], action('npm publish'));
    assert.equal(app.decided.length, 1);
    assert.deepEqual([app.decided[0].outcome, app.decided[0].by, app.decided[0].card.agent], ['rule-denied', 'rule', 'claude']);
    assert.equal(app.ruled.length, 1, 'the note on screen');
    app.server.setPaused(true);
    const paused = await run(where.script, ['codex', '600'], action('npm publish'));
    assert.equal(decisionOf(paused), 'deny');
    assert.equal(app.decided.length, 2, 'kept in the history');
    assert.equal(app.ruled.length, 1, 'no note while paused');
  } finally {
    await app.stop();
  }
});

test('for Codex, an always-ask rule waits for your answer on the card', async () => {
  const where = home([always]);
  const app = await nod(where);
  try {
    const yes = answerNext(app.controller, 'allow');
    const allowed = await run(where.script, ['codex', '600'], action('git push'));
    assert.equal((await yes).result.ok, true);
    assert.equal(allowed.answer, null, 'nothing to say: the command runs');

    const no = answerNext(app.controller, 'deny');
    const denied = await run(where.script, ['codex', '600'], action('git push'));
    assert.equal((await no).card.rule.pattern, 'git push*');
    assert.equal(decisionOf(denied), 'deny');
    assert.deepEqual(app.decided.map((d) => [d.outcome, d.by]), [['allowed', 'you'], ['denied', 'you']]);
  } finally {
    await app.stop();
  }
});

test('while everything is stopped, nothing gets past it, with Nod closed', async () => {
  const everything = [
    action('ls'),
    action('npm test'),
    action('', { tool_name: 'Read', tool_input: { file_path: 'README.md' } }),
    action('', { tool_name: 'ExitPlanMode', tool_input: { plan: 'x' } }),
    action('', { tool_name: 'AskUserQuestion', tool_input: demoPayloads('linux').find((demo) => demo.name === 'claude-question').payload.tool_input }),
    action('', { tool_name: 'Agent', tool_input: { prompt: 'x' } }),
    action('', { tool_name: 'mcp__github__create_issue', tool_input: {} }),
    'not json',
    '',
  ];
  // No rules at all, a rule that allows, and rules nobody can read.
  const places = [home(null), home([allow]), home(null, { raw: '[' })];
  for (const { dir } of places) setStopped(dir, true);
  const runs = everything.flatMap((payload, i) => ['claude', 'codex'].map((agent) => [places[i % 3].script, agent, payload]));
  await Promise.all(
    runs.map(async ([script, agent, payload]) => {
      const { code, answer } = await run(script, [agent, '600'], payload);
      assert.deepEqual([code, answer], [0, buildStop(agent, 'PreToolUse')], `${agent}: ${JSON.stringify(payload)}`);
    }),
  );
  setStopped(places[1].dir, false);
  assert.equal((await run(places[1].script, ['claude'], action('ls'))).answer, null, 'and then agents work again');
});

test('a running Nod notes what a stop blocked, also while paused', async () => {
  const where = home([always]);
  const app = await nod(where);
  try {
    setStopped(where.dir, true);
    const stopped = await run(where.script, ['codex', '600'], action('git push'));
    assert.deepEqual(stopped.answer, buildStop('codex', 'PreToolUse'), 'even an always-ask rule brings up no card');
    app.server.setPaused(true);
    await run(where.script, ['claude'], action('ls'));
    assert.deepEqual(app.decided.map((d) => [d.outcome, d.by, d.card.agent]), [['denied', 'stop', 'codex'], ['denied', 'stop', 'claude']]);
    assert.deepEqual(app.ruled.map((r) => [r.action, r.card.agent]), [['stop', 'codex']], 'no note while paused');
  } finally {
    await app.stop();
  }
});

test('stopping everything ends the wait of an action Codex is holding', async () => {
  const where = home([always]);
  const app = await nod(where);
  try {
    app.controller.on('change', () => app.controller.size && setStopped(where.dir, true));
    app.controller.on('change', () => app.controller.size && app.controller.stopAll());
    const held = await run(where.script, ['codex', '600'], action('git push'));
    assert.deepEqual(held.answer, buildStop('codex', 'PreToolUse'));
  } finally {
    await app.stop();
  }
});

test('for Codex, no answer means no: closed, paused, or nobody there in time', async () => {
  const where = home([always]);
  const closed = await run(where.script, ['codex', '600'], action('git push'));
  assert.equal(decisionOf(closed), 'deny');
  assert.match(reasonOf(closed), /open Nod/i);

  const app = await nod(where);
  try {
    app.server.setPaused(true);
    assert.equal(decisionOf(await run(where.script, ['codex', '600'], action('git push'))), 'deny');
    app.server.setPaused(false);
    const late = await run(where.script, ['codex', '6'], action('git push'));
    assert.equal(decisionOf(late), 'deny');
    assert.ok(late.ms < 5500, `answered before the hook's own 6 s limit (${late.ms} ms)`);
  } finally {
    await app.stop();
  }
});
