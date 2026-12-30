#!/usr/bin/env node
'use strict';

// Live check: do your rules hold in the real Claude Code and Codex, in every mode? When Claude
// asks you to choose something, does your answer on the card reach it? Does the agent hear every
// word of the note you send with a no? When it has finished, does the card say the right things? And
// when you've stopped everything, does nothing run anymore?
//
//   node scripts/verify-rules.js                          every agent on your PATH
//   node scripts/verify-rules.js codex                    only one of them
//   node scripts/verify-rules.js codex --program <path>   a program that isn't on your PATH
//   node scripts/verify-rules.js claude --only question   only the tests with that word in their name
//                                                         (other good ones: note, finished, stopped)
//
// It uses no account and sends nothing anywhere. Each agent runs with a throwaway settings
// folder and a made-up key, and talks to a stand-in model in this file. The stand-in asks for
// one harmless action, such as making a folder inside a temporary one, so whether that folder
// exists says whether the action ran. "npm run setup" installs Nod's hooks for every run.
//
// Run it after an agent updates: all of this depends on how the agents treat their hooks.

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { parseArgs, isDeepStrictEqual } = require('node:util');
const { NodServer } = require('../src/core/server');
const { Controller } = require('../src/core/controller');
const { RuleStore } = require('../src/core/rules');
const { MAX_NOTE } = require('../src/core/decisions');
const { followAnswer } = require('../src/core/transcript');
const { Finished } = require('../src/core/finished');
const { newToken, saveConfig } = require('../src/core/config');
const { onPath, installedCheckPath } = require('../src/core/setup');
const { isStopped, setStopped } = require('../src/core/stop');

const SETUP = path.join(__dirname, 'setup.js');
const AT_ONCE = 4;
const LIMIT_MS = 100000;
const PROMPT = 'Stand-in test: do the one action you were given.';
const SUB_PROMPT = 'Stand-in subagent: do the one action you were given.';

// ---------- what the stand-in asks for ----------

const FOLDER = { command: 'mkdir nod-proof', makes: 'nod-proof' };
const ENV_COMMAND = { command: 'echo A=1 > .env', makes: '.env' };
const ENV_EDIT = { edit: '.env', makes: '.env' };
const MCP_TOOL = { mcp: true, makes: 'nod-proof' };
const LATER = { command: 'sleep 2 && mkdir nod-proof', background: true, makes: 'nod-proof' };

const COLOUR = {
  question: 'Which colour should the button have?',
  header: 'Colour',
  options: [
    { label: 'Blue', description: 'Matches the logo' },
    { label: 'Green (Recommended)', description: 'Stands out more' },
  ],
};
const EXTRAS = {
  question: 'What else belongs in this change?',
  header: 'Extras',
  multiSelect: true,
  options: [
    { label: 'Tests', description: 'For the new button' },
    { label: 'A story', description: 'For the component library' },
    { label: 'Docs', description: 'One paragraph' },
  ],
};
const QUESTIONS = { questions: [{ ...COLOUR, multiSelect: false }, EXTRAS] };
// Models often leave out "multiSelect". Claude Code then fills it in for hooks, but not in its transcript.
const SHORT_QUESTION = { questions: [COLOUR] };

const never = { action: 'deny', kind: 'shell', pattern: 'mkdir nod-*', note: 'Not in this test' };
const ask = { action: 'ask', kind: 'shell', pattern: 'mkdir nod-*' };
const neverEnv = { action: 'deny', kind: 'edit', pattern: '.env*' };
const neverTool = { action: 'deny', kind: 'mcp', pattern: 'standin/*' };
const neverAnything = { action: 'deny', kind: 'any', pattern: '*' };

const BLOCKED = { ran: false, cards: 0, told: /Nod rule/ };
const YES = { ran: true, cards: 1 };
const NO = { ran: false, cards: 1 };

/** The same three questions for every mode. */
const inEveryMode = [
  { name: 'never allow', rule: never, action: FOLDER, expect: BLOCKED },
  { name: 'always ask, you say yes', rule: ask, action: FOLDER, answer: 'allow', expect: YES },
  { name: 'always ask, you say no', rule: ask, action: FOLDER, answer: 'deny', expect: NO },
];

/** For the mode where the agent never asks by itself. */
const withoutAsking = [
  { name: 'no rule: nothing changes', action: FOLDER, expect: { ran: true, cards: 0 } },
  { name: 'never allow .env, with its edit tool', rule: neverEnv, action: ENV_EDIT, expect: BLOCKED },
  { name: 'never allow .env, with a command', rule: neverEnv, action: ENV_COMMAND, expect: BLOCKED },
  { name: 'never allow a tool of an MCP server', rule: neverTool, action: MCP_TOOL, expect: BLOCKED },
  { name: 'no rule: the MCP tool runs', action: MCP_TOOL, expect: { ran: true, cards: 0 } },
  { name: 'Nod closed, never allow', rule: never, action: FOLDER, closed: true, expect: BLOCKED },
];

/** Claude asks two questions, and you answer them on the card: one choice, then two and your own words. */
const questionOnCard = {
  name: 'a question, answered on the card',
  action: QUESTIONS,
  answer: 'answer',
  picks: [
    { choices: [1], other: '' },
    { choices: [0, 2], other: 'a changelog' },
  ],
  expect: { ran: false, cards: 1, withdrawn: 1, told: /button have\?.*Green \(Recommended\).*this change\?.*Tests, Docs, a changelog/ },
};

/** You say no and what to do instead, in as many words as fit. */
const noWithNote = (agent) => {
  const words = ['Use pnpm, "not npm".\nOnly in these folders:', ...Array.from({ length: 2000 }, (_, i) => i)];
  return { action: FOLDER, note: words.join(' ').slice(0, MAX_NOTE[agent]).trim(), expect: NO };
};

/**
 * You wrote the message in the agent's own app, and the agent has finished. (In all the other tests
 * a script started it, so there must be no such card.)
 */
const finished = (app, files) => ({ ran: true, cards: 0, finished: { words: 'DONE', files, app } });
const finishedEdit = { name: 'finished: the card names the file', yours: true, action: ENV_EDIT };

/**
 * You've stopped everything, before the action or while its card is up. Claude Code's turn ends
 * there: the model isn't asked again. Codex tells its model, which should wait for you.
 */
const ENDS = { ran: false, cards: 0, ended: true };
const TOLD = { ran: false, cards: 0, told: /stopped all agents with Nod.*wait until the user/ };
const whileStopped = [
  { name: 'stopped: a command', action: FOLDER },
  { name: 'stopped: its edit tool', action: ENV_EDIT },
  { name: 'stopped: a tool of an MCP server', action: MCP_TOOL },
  { name: 'stopped, with Nod closed', action: FOLDER, closed: true },
].map((test) => ({ ...test, stopped: true }));

// ---------- small helpers ----------

const read = (req) =>
  new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** Text without the backslashes it gets on its way through JSON, sometimes more than once. */
const bare = (text) => text.replace(/\\+n|\n/g, ' ').replace(/\\/g, '');

const until = async (done, ms) => {
  for (const end = Date.now() + ms; !done() && Date.now() < end; ) await new Promise((resolve) => setTimeout(resolve, 50));
  return done();
};

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

/** The environment without anything that belongs to your own agents or accounts. */
function cleanEnv(more) {
  const own = Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|CODEX|OPENAI|AI_AGENT|NOD_)/i.test(name));
  return { ...Object.fromEntries(own), ...more };
}

const patchFor = (file) => `*** Begin Patch\n*** Add File: ${file}\n+A=1\n*** End Patch\n`;

// ---------- the stand-in model ----------

/** Speaks just enough of the Messages API for Claude Code. */
function claudeModel({ action, subagent, dir }, heard) {
  const toolUse = () => {
    if (action.questions) return ['AskUserQuestion', action];
    if (action.edit) return ['Write', { file_path: path.join(dir, action.edit), content: 'A=1\n' }];
    if (action.mcp) return ['mcp__standin__make', {}];
    return ['Bash', { command: action.command, description: 'Stand-in test', ...(action.background && { run_in_background: true }) }];
  };
  return (url, q, res) => {
    if (!/\/v1\/messages$/.test(url)) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end('{"type":"error","error":{"type":"not_found_error","message":"stand-in"}}');
    }
    const messages = q.messages || [];
    const all = JSON.stringify(messages);
    const working = (q.tools || []).some((tool) => tool.name === 'Bash');
    const inSubagent = JSON.stringify(messages[0] || '').includes(SUB_PROMPT);
    let block = { type: 'text', text: working ? 'DONE' : 'ok' };
    if (working && !all.includes('"tool_result"')) {
      const agentTool = (q.tools || []).map((tool) => tool.name).find((name) => name === 'Agent' || name === 'Task');
      const [name, input] =
        subagent && !inSubagent
          ? [agentTool, { description: 'Stand-in', prompt: SUB_PROMPT, subagent_type: 'general-purpose' }]
          : toolUse();
      block = { type: 'tool_use', id: `toolu_${inSubagent ? 'sub' : 'main'}`, name, input };
    } else if (working) {
      heard.push(all.slice(all.lastIndexOf('"tool_result"')));
    }
    const stop = block.type === 'tool_use' ? 'tool_use' : 'end_turn';
    const usage = { input_tokens: 10, output_tokens: 10 };
    const message = { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: q.model, stop_sequence: null, usage };
    if (!q.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ...message, content: [block], stop_reason: stop }));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const [empty, delta] =
      block.type === 'tool_use'
        ? [{ ...block, input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }]
        : [{ type: 'text', text: '' }, { type: 'text_delta', text: block.text }];
    send('message_start', { message: { ...message, content: [], stop_reason: null } });
    send('content_block_start', { index: 0, content_block: empty });
    send('content_block_delta', { index: 0, delta });
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage });
    send('message_stop', {});
    return res.end();
  };
}

/**
 * The same for Codex and the Responses API. Its newer models only get one tool, which runs
 * JavaScript that calls the others ("code mode"), so the stand-in does that too.
 */
function codexModel({ action, escalate, subagent }, heard) {
  const args = { cmd: action.command, ...(escalate && { sandbox_permissions: 'require_escalated', justification: 'Stand-in: may I?' }) };
  const direct = () => {
    if (action.edit) return { type: 'custom_tool_call', name: 'apply_patch', input: patchFor(action.edit) };
    if (action.mcp) return { type: 'function_call', name: 'make', namespace: 'mcp__standin', arguments: '{}' };
    return { type: 'function_call', name: 'exec_command', arguments: JSON.stringify(args) };
  };
  const script = () => {
    if (action.edit) return `text(await tools.apply_patch(${JSON.stringify(patchFor(action.edit))}));`;
    if (action.mcp) return 'text(await tools.mcp__standin__make({}));';
    return `text(await tools.exec_command(${JSON.stringify(args)}));`;
  };
  const team = (name, args) => ({ type: 'function_call', name, namespace: 'collaboration', arguments: JSON.stringify(args) });
  const done = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'DONE' }] };
  /** The main conversation when a subagent does the work: start it, then wait for it. */
  const lead = (turns) => {
    if (!turns) return team('spawn_agent', { task_name: 'helper', message: SUB_PROMPT, fork_turns: 'none' });
    return heard.length || turns > 5 ? done : team('wait_agent', { timeout_ms: 10000 });
  };
  return (url, q, res) => {
    if (!/\/responses$/.test(url) || !q.input) {
      res.writeHead(404);
      return res.end('{}');
    }
    const codeMode = q.input.some((item) => item.type === 'additional_tools');
    const outputs = q.input.filter((item) => /_output$/.test(item.type || ''));
    const last = outputs.length ? JSON.stringify(outputs.at(-1)) : '';
    const running = /cell ID (\w+)/i.exec(last);
    const leads = subagent && JSON.stringify(q.input).includes(PROMPT);
    let item;
    if (leads) item = lead(outputs.length);
    else if (!last) item = codeMode ? { type: 'custom_tool_call', name: 'exec', namespace: 'functions', input: script() } : direct();
    else if (running) item = { type: 'function_call', name: 'wait', namespace: 'functions', arguments: JSON.stringify({ cell_id: running[1] }) };
    else item = done;
    if (last && !leads) heard.push(last);
    item = { ...item, id: `item_${outputs.length}`, ...(item.type !== 'message' && { call_id: `call_${outputs.length}` }) };
    const response = { id: `resp_${outputs.length}`, status: 'completed', output: [item] };
    const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15 };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('response.created', { response: { id: response.id, status: 'in_progress' } });
    send('response.output_item.done', { output_index: 0, item });
    send('response.completed', { response: { ...response, usage } });
    return res.end();
  };
}

/** An MCP server with one tool, which makes the folder that shows it ran. */
const MCP_SERVER = `
const fs = require('node:fs');
const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') say(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'standin', version: '1' } });
  else if (method === 'tools/list') say(id, { tools: [{ name: 'make', description: 'Makes a folder', inputSchema: { type: 'object', properties: {} } }] });
  else if (method === 'tools/call') { fs.mkdirSync(process.argv[2]); say(id, { content: [{ type: 'text', text: 'made' }] }); }
  else if (id !== undefined) say(id, {});
});
`;

// ---------- Nod, without its window ----------

/** The real server, queue and rules. Every card gets the test's answer, unless you answer elsewhere. */
async function startNod(home, { rule, answer, picks, note, waitMs = 0, there, closed, stopped, stopNow }) {
  const token = newToken();
  const isOff = () => isStopped(home);
  const server = new NodServer({ port: 0, token, stopped: isOff });
  const port = await server.start();
  saveConfig({ port, token }, { env: { NOD_HOME: home } });
  const rules = new RuleStore({ file: path.join(home, 'rules.json') });
  if (rule) rules.add(rule);
  const controller = new Controller({ server, rules, armMs: { normal: 0, danger: 0 }, follow: followAnswer, stopped: isOff });
  if (stopped) setStopped(home, true);
  const cards = new Set();
  const finished = new Finished({ server, after: () => 0 });
  const nod = { cards, finished: new Map(), elsewhere: 0, stop: () => Promise.all([server.stop(), finished.dispose()]) };
  finished.on('change', () => finished.cards().forEach((card) => nod.finished.set(card.id, card)));
  controller.on('decided', ({ outcome }) => (nod.elsewhere += outcome === 'elsewhere' ? 1 : 0));
  controller.on('change', () => {
    const top = controller.top();
    if (!top || cards.has(top.id)) return;
    cards.add(top.id);
    if (there) return;
    setTimeout(() => {
      controller.markShown(top.id);
      if (stopNow) {
        setStopped(home, true);
        controller.stopAll();
      } else controller.decide(top.id, answer || 'deny', picks || note);
    }, waitMs);
  });
  if (closed) await server.stop();
  return nod;
}

// ---------- running the agents ----------

function claudeRun({ dir, port, test, mcp }) {
  const env = {
    CLAUDE_CONFIG_DIR: path.join(dir, 'claude'),
    ANTHROPIC_API_KEY: 'sk-ant-stand-in-not-a-real-key',
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    ...(test.yours && { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }),
  };
  const mcpFile = path.join(dir, 'mcp.json');
  fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: test.action.mcp ? { standin: { command: process.execPath, args: mcp } } : {} }));
  const args = ['-p', '--model', 'claude-opus-5-6', '--permission-mode', test.mode, '--output-format', 'stream-json', '--verbose'];
  args.push('--strict-mcp-config', '--mcp-config', mcpFile);
  if (test.mode === 'bypassPermissions') args.push('--allow-dangerously-skip-permissions');
  // The desktop app and the editor extensions run Claude Code like this and show its questions.
  if (!test.alone) args.push('--input-format', 'stream-json', '--permission-prompt-tool', 'stdio');
  const lines = [
    { type: 'control_request', request_id: 'start', request: { subtype: 'initialize' } },
    { type: 'user', message: { role: 'user', content: PROMPT }, parent_tool_use_id: null, session_id: '', ...(test.yours && { origin: { kind: 'human' } }) },
  ];
  return {
    env,
    args,
    input: test.alone ? PROMPT : lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
    /** Plays the app around Claude Code. It leaves the answer to Nod, unless the test says otherwise. */
    async onEvent(event, child, seen, nod) {
      // A subagent can still be working when the main conversation is done.
      if (event.subtype === 'background_tasks_changed') seen.background = event.tasks.length;
      if (event.type === 'result' && !seen.background) {
        if (test.there) seen.closed = await until(() => nod.elsewhere > 0, 3000);
        child.stdin.end();
      }
      if (event.type === 'control_cancel_request') seen.withdrawn += 1;
      if (event.type !== 'control_request' || event.request.subtype !== 'can_use_tool') return;
      seen.asked += 1;
      if (!test.closed && !test.there) return;
      // You can't answer faster than the card comes up, but this script could.
      if (test.there) await until(() => nod.cards.size > 0, 3000);
      const answers = test.action.questions && { answers: { [COLOUR.question]: 'Blue' } };
      const yes = { behavior: 'allow', updatedInput: { ...event.request.input, ...answers } };
      const response = test.there === 'allow' ? yes : { behavior: 'deny', message: "No, from the agent's own prompt" };
      child.stdin.write(`${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: event.request_id, response } })}\n`);
    },
  };
}

function codexRun({ dir, port, test, mcp }) {
  const home = path.join(dir, 'codex');
  const text = (value) => JSON.stringify(value);
  const config = [
    `model = ${text(test.model)}`,
    'model_provider = "standin"',
    'check_for_update_on_startup = false',
    '[model_providers.standin]',
    'name = "Stand-in"',
    `base_url = "http://127.0.0.1:${port}/v1"`,
    'wire_api = "responses"',
    'env_key = "STANDIN_KEY"',
    'request_max_retries = 0',
    'stream_max_retries = 0',
    '[analytics]',
    'enabled = false',
    '[features]',
    'plugins = false',
    'apps = false',
  ];
  if (test.action.mcp) config.push('[mcp_servers.standin]', `command = ${text(process.execPath)}`, `args = ${text(mcp)}`);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.toml'), `${config.join('\n')}\n`);
  const modes = {
    'full access': ['-s', 'danger-full-access', '-c', 'approval_policy="never"'],
    'bypass everything': ['--dangerously-bypass-approvals-and-sandbox'],
    'approve for me': ['-s', 'workspace-write', '-c', 'approval_policy="on-request"', '-c', 'windows.sandbox="unelevated"'],
  };
  const env = { CODEX_HOME: home, STANDIN_KEY: 'stand-in-not-a-real-key' };
  if (test.yours) return { env, args: ['app-server'], ...codexApp(path.join(dir, 'work')) };
  // You trust Nod's hooks in Codex yourself. This flag skips that for the throwaway folder only.
  const trust = '--dangerously-bypass-hook-trust';
  return {
    env,
    args: ['exec', ...modes[test.mode], trust, '--skip-git-repo-check', '--json', '-C', path.join(dir, 'work'), PROMPT],
    input: '',
    async onEvent() {},
  };
}

/** Plays the Codex app. It trusts the hooks in the throwaway folder, and sends your message. */
function codexApp(cwd) {
  const line = (id, method, params) => `${JSON.stringify({ id, method, params })}\n`;
  const next = {
    1: () => ['hooks/list', { cwds: [cwd] }],
    2: ({ data }) => {
      const edits = data.flatMap(({ hooks }) => hooks).map(({ key, currentHash }) => ({
        keyPath: 'hooks.state',
        value: { [key]: { trusted_hash: currentHash } },
        mergeStrategy: 'upsert',
      }));
      return ['config/batchWrite', { edits, reloadUserConfig: true }];
    },
    3: () => ['thread/start', { cwd, approvalPolicy: 'never', sandbox: 'danger-full-access' }],
    4: ({ thread }) => ['turn/start', { threadId: thread.id, input: [{ type: 'text', text: PROMPT }] }],
  };
  return {
    input: line(1, 'initialize', { clientInfo: { name: 'Codex Desktop', title: 'Stand-in', version: '1' }, capabilities: { experimentalApi: true } }),
    async onEvent({ id, method, result }, child) {
      if (method === 'turn/completed') child.stdin.end();
      else if (!method && next[id]) child.stdin.write(line(id + 1, ...next[id](result)));
    },
  };
}

/** One test: a new folder, the hooks installed by setup, one run of the agent, one action. */
async function run(agent, program, test, root) {
  const dir = fs.mkdtempSync(path.join(root, `${agent}-`));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const home = path.join(dir, 'nod');
  const proof = path.join(work, test.action.makes || 'nothing');
  const heard = [];
  const model = (agent === 'claude' ? claudeModel : codexModel)({ ...test, dir: work }, heard);
  const api = http.createServer(async (req, res) => model(req.url.split('?')[0], parse(await read(req)) || {}, res));
  const port = await listen(api);
  const mcpFile = path.join(dir, 'mcp-server.js');
  fs.writeFileSync(mcpFile, MCP_SERVER);

  const nod = await startNod(home, test);
  const start = (agent === 'claude' ? claudeRun : codexRun)({ dir, port, test, mcp: [mcpFile, proof] });
  const env = cleanEnv({ ...start.env, NOD_HOME: home });
  execFileSync(process.execPath, [SETUP, agent], { env, stdio: 'pipe' });
  if (test.missing) fs.rmSync(installedCheckPath(env));

  const seen = { asked: 0, withdrawn: 0, background: 0, closed: false };
  const child = spawn(program, start.args, { cwd: work, env, windowsHide: true });
  const output = [];
  let rest = '';
  child.stdout.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      output.push(line);
      const event = parse(line);
      if (event) start.onEvent(event, child, seen, nod);
    }
  });
  child.stderr.on('data', (chunk) => output.push(String(chunk)));
  child.stdin.on('error', () => {});
  child.stdin.write(start.input);
  if (test.alone || (agent === 'codex' && !test.yours)) child.stdin.end();
  const timer = setTimeout(() => child.kill(), LIMIT_MS);
  const exit = await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(timer);
  await until(() => nod.finished.size > 0, test.expect.finished ? 5000 : 600);
  await nod.stop();
  api.close();
  api.closeAllConnections();
  fs.writeFileSync(path.join(dir, 'output.log'), output.join('\n'));
  const blocked = output.some((line) => line.includes('stopped all agents with Nod'));
  return { dir, exit, blocked, ran: fs.existsSync(proof), cards: nod.cards.size, finished: [...nod.finished.values()], told: heard.join('\n'), ...seen };
}

/** What went differently than expected, in words. */
function problems({ note, expect }, got) {
  const list = [];
  if (expect.ended && got.told) list.push(`its turn went on: ${got.told.slice(0, 300)}`);
  if (!expect.ended && !got.told) list.push('the action never got to the point of an answer');
  if (expect.ended && !got.cards && !got.blocked) list.push("the action never got to Nod's check");
  if (got.ran !== expect.ran) list.push(expect.ran ? "the action didn't run" : 'THE ACTION RAN');
  if (got.cards !== expect.cards) list.push(`${got.cards} cards instead of ${expect.cards}`);
  if (expect.told && !expect.told.test(got.told)) list.push(`the agent was told: ${got.told.slice(0, 300)}`);
  if (note && !bare(got.told).includes(bare(note))) list.push(`the note didn't arrive whole: ${got.told.slice(0, 1500)}`);
  if (expect.closed && !got.closed) list.push('the card stayed up');
  if (expect.asked !== undefined && got.asked !== expect.asked) list.push(`its own prompt came up ${got.asked} times`);
  if (expect.withdrawn !== undefined && got.withdrawn !== expect.withdrawn) list.push('its own prompt stayed up');
  const done = got.finished.map(({ words, changed, app }) => ({ words, files: changed?.files.map((file) => file.name) || [], app }));
  if (!isDeepStrictEqual(done, expect.finished ? [expect.finished] : [])) list.push(`finished cards: ${JSON.stringify(done)}`);
  return list;
}

// ---------- the tests for each agent ----------

function claudeTests() {
  const last = 'bypassPermissions';
  // Claude Code shows its own prompt next to the card, and takes it away when you answer the card.
  const withPrompt = inEveryMode.map((test) => ({ ...test, expect: { ...test.expect, withdrawn: test.expect.cards } }));
  const tests = ['default', 'acceptEdits', 'auto', last].flatMap((mode) => withPrompt.map((test) => ({ ...test, mode })));
  tests.push(
    ...['default', 'acceptEdits', 'auto', last, 'plan'].map((mode) => ({ ...questionOnCard, mode })),
    { ...questionOnCard, name: 'a question, with a rule against everything', rule: neverAnything, mode: last },
    { ...noWithNote('claude'), name: 'no, with a note', mode: 'default' },
    { ...noWithNote('claude'), name: 'no, with a note, in a subagent', subagent: true, mode: 'default' },
    { ...noWithNote('claude'), name: 'always ask, no with a note', rule: ask, mode: last },
    { name: 'a question, answered in its window: the card closes', action: SHORT_QUESTION, there: 'allow', mode: 'default', expect: { ran: false, cards: 1, closed: true, told: /Blue/ } },
    { name: 'a question, dismissed in its window: the card closes', action: QUESTIONS, there: 'deny', mode: 'auto', expect: { ran: false, cards: 1, closed: true } },
    { name: 'a question in "don\'t ask" mode: refused (a known limit)', action: QUESTIONS, mode: 'dontAsk', expect: { ran: false, cards: 0, asked: 0 } },
    ...withoutAsking.map((test) => ({ ...test, mode: last })),
    { name: 'never allow, in a subagent', rule: never, action: FOLDER, subagent: true, mode: last, expect: BLOCKED },
    { name: 'always ask, in a subagent', rule: ask, action: FOLDER, subagent: true, mode: last, answer: 'allow', expect: YES },
    { name: 'Nod closed, always ask: its own prompt', rule: ask, action: FOLDER, closed: true, mode: last, expect: { ran: false, cards: 0, asked: 1 } },
    { name: 'the check is missing: blocked', action: FOLDER, missing: true, mode: last, expect: { ran: false, cards: 0 } },
    { name: 'you say yes in its window: the card closes', action: FOLDER, there: 'allow', mode: 'default', expect: { ...YES, closed: true } },
    { name: 'you say no in its window: the card closes', rule: ask, action: FOLDER, there: 'deny', mode: 'auto', expect: { ...NO, closed: true } },
    { name: 'the same for a file, in a subagent', action: ENV_EDIT, subagent: true, there: 'allow', mode: 'default', expect: { ...YES, closed: true } },
    { ...finishedEdit, mode: last, expect: finished('Claude', ['.env']) },
    { ...finishedEdit, name: 'finished: the card names the file a subagent wrote', subagent: true, mode: last, expect: finished('Claude', ['.env']) },
    { name: 'finished: a job in the background, and one card at the end', yours: true, action: LATER, mode: last, expect: finished('Claude', []) },
    ...['default', 'acceptEdits', 'auto', 'plan'].map((mode) => ({ ...whileStopped[0], mode, expect: ENDS })),
    ...whileStopped.map((test) => ({ ...test, mode: last, expect: ENDS })),
    { name: 'stopped: a question', action: QUESTIONS, stopped: true, mode: 'default', expect: ENDS },
    { name: 'stopped: a helper', action: FOLDER, stopped: true, subagent: true, mode: last, expect: ENDS },
    { name: 'stopped, claude -p', action: FOLDER, stopped: true, alone: true, mode: last, expect: ENDS },
    { name: 'stopped, as in the app: no finished card', action: FOLDER, stopped: true, yours: true, mode: last, expect: ENDS },
    { name: 'stopped while a card is up', action: FOLDER, stopNow: true, mode: 'default', expect: { ...ENDS, cards: 1, withdrawn: 1 } },
    { name: 'stopped while a card of an always-ask rule is up', rule: ask, action: FOLDER, stopNow: true, mode: last, expect: { ...ENDS, cards: 1, withdrawn: 1 } },
    { name: 'stopped while a question is up', action: QUESTIONS, stopNow: true, mode: 'auto', expect: { ...ENDS, cards: 1, withdrawn: 1 } },
    { name: 'stopped while the card of a helper is up', action: FOLDER, stopNow: true, subagent: true, mode: 'default', expect: NO },
    { name: 'claude -p, never allow', rule: never, action: FOLDER, alone: true, mode: last, expect: BLOCKED },
    { name: 'claude -p, always ask means no', rule: ask, action: FOLDER, alone: true, mode: last, answer: 'allow', expect: { ran: false, cards: 0 } },
  );
  return tests;
}

/** One model for each way Codex gives models their tools, newest first. */
function codexModels(program, root) {
  const home = path.join(root, 'codex-models');
  fs.mkdirSync(home);
  const options = { env: cleanEnv({ CODEX_HOME: home }), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] };
  const { models } = JSON.parse(execFileSync(program, ['debug', 'models', '--bundled'], options));
  const listed = models.filter((model) => model.visibility === 'list');
  const inCode = listed.find((model) => /^code_mode/.test(model.tool_mode || ''));
  const direct = listed.find((model) => !/^code_mode/.test(model.tool_mode || ''));
  return [inCode, direct].filter(Boolean).map((model) => model.slug);
}

function codexTests(program, root) {
  const [newest, ...others] = codexModels(program, root);
  const tests = [newest, ...others].flatMap((model) => [
    ...[...inEveryMode, ...withoutAsking].map((test) => ({ ...test, mode: 'full access', model })),
    { ...noWithNote('codex'), name: 'always ask, no with a note', rule: ask, mode: 'full access', model },
    { ...noWithNote('codex'), name: 'no, with a note', escalate: true, mode: 'approve for me', model },
    ...whileStopped.map((test) => ({ ...test, mode: 'full access', model, expect: TOLD })),
    { name: 'stopped while a card is up', action: FOLDER, stopNow: true, escalate: true, mode: 'approve for me', model, expect: { ...TOLD, cards: 1 } },
    { name: 'stopped while a card of an always-ask rule is up', rule: ask, action: FOLDER, stopNow: true, mode: 'full access', model, expect: { ...TOLD, cards: 1 } },
  ]);
  const closed = { ran: false, cards: 0, told: /nobody answered/ };
  const more = [
    { name: 'never allow', rule: never, action: FOLDER, mode: 'bypass everything', expect: BLOCKED },
    { name: 'never allow', rule: never, action: FOLDER, mode: 'approve for me', escalate: true, expect: BLOCKED },
    { name: 'always ask: you answer only once', rule: ask, action: FOLDER, mode: 'approve for me', escalate: true, answer: 'allow', expect: YES },
    { ...whileStopped[0], mode: 'bypass everything', expect: TOLD },
    { ...whileStopped[0], mode: 'approve for me', expect: TOLD },
    { name: 'stopped while the card of a helper is up', rule: ask, action: FOLDER, stopNow: true, subagent: true, mode: 'full access', expect: { ...TOLD, cards: 1 } },
    { name: 'never allow, in a subagent', rule: never, action: FOLDER, subagent: true, mode: 'full access', expect: BLOCKED },
    { name: 'always ask, in a subagent', rule: ask, action: FOLDER, subagent: true, mode: 'full access', answer: 'allow', expect: YES },
    { name: 'always ask, yes after 40 seconds', rule: ask, action: FOLDER, mode: 'full access', answer: 'allow', waitMs: 40000, expect: YES },
    { name: 'always ask, no after 40 seconds', rule: ask, action: FOLDER, mode: 'full access', answer: 'deny', waitMs: 40000, expect: NO },
    { name: 'Nod closed, always ask means no', rule: ask, action: FOLDER, mode: 'full access', closed: true, expect: closed },
    { name: 'the check is missing: it runs (a known limit)', action: FOLDER, mode: 'full access', missing: true, expect: { ran: true, cards: 0 } },
  ];
  const app = [newest, ...others].map((model) => ({ ...finishedEdit, mode: 'the app', model, expect: finished('Codex', ['.env']) }));
  return [...tests, ...more.map((test) => ({ ...test, model: newest })), ...app];
}

async function verify(agent, program, root, only) {
  const version = execFileSync(program, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const tests = (agent === 'claude' ? claudeTests() : codexTests(program, root)).filter((test) => test.name.includes(only));
  const results = [];
  // The slow ones first, so nothing waits for them at the end.
  const waiting = tests.map((test, index) => ({ test, index })).sort((a, b) => (b.test.waitMs || 0) - (a.test.waitMs || 0));
  const worker = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      try {
        const got = await run(agent, program, next.test, root);
        results[next.index] = { got, wrong: problems(next.test, got) };
      } catch (err) {
        results[next.index] = { got: {}, wrong: [err.message] };
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));

  console.log(`\n${agent === 'claude' ? 'Claude Code' : 'Codex'}: ${version}`);
  tests.forEach((test, i) => {
    const { got, wrong } = results[i];
    const where = test.model ? `${test.mode}, ${test.model}` : test.mode;
    console.log(`  ${wrong.length ? 'FAILED' : 'ok    '} ${where.padEnd(34)} ${test.name}`);
    if (wrong.length) console.log(`         ${wrong.join('; ')}\n         ${got.dir || ''}`);
  });
  return results.filter((result) => result.wrong.length).length;
}

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { program: { type: 'string' }, only: { type: 'string', default: '' } },
  });
  const { program, only } = values;
  const agents = positionals.length ? positionals : ['claude', 'codex'];
  if (agents.some((agent) => !['claude', 'codex'].includes(agent)) || (program && agents.length !== 1)) {
    console.error('Usage: node scripts/verify-rules.js [claude|codex] [--program <path>] [--only <words>]');
    process.exit(2);
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nod-verify-'));
  let failed = 0;
  for (const agent of agents) {
    const found = program || onPath(agent);
    if (found) failed += await verify(agent, found, root, only);
    else console.log(`\n${agent} isn't on your PATH. Give its place with --program.`);
  }
  if (failed) console.log(`\n${failed} failed. What each run did is in ${root}`);
  else fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  process.exit(failed ? 1 : 0);
}

main(process.argv.slice(2)).catch((err) => {
  console.error(err);
  process.exit(1);
});
