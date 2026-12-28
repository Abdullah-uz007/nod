'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readFinish, goesOn, gist, span, ChangedFiles } = require('../src/core/finish');
const { demoFinish, isDemo } = require('../src/core/demo');
const { tempDir } = require('./helpers');

const CHAT = '11111111-2222-4333-8444-555555555555';
const START = Date.parse('2026-01-05T10:00:00Z');
const at = (sec) => new Date(START + sec * 1000).toISOString();
const CWD = process.platform === 'win32' ? 'C:\\code\\shop' : '/code/shop';
const inside = (file) => path.join(CWD, file);

// ---------- Claude Code: entries as 2.1.330 to 2.1.358 write them ----------

const user = (sec, more = {}) => ({
  type: 'user',
  timestamp: at(sec),
  entrypoint: 'claude-desktop',
  message: { role: 'user', content: 'text' },
  ...more,
});
const you = (sec, more) => user(sec, { origin: { kind: 'human' }, ...more });
const wakes = (sec) => user(sec, { origin: { kind: 'task-notification' } });
const result = (sec, toolUseResult) => user(sec, { toolUseResult });
let calls = 0;
/** A tool's call and its result. Helpers' transcripts have them too, without the "toolUseResult". */
const tool = (sec, name, input, { is_error, ...more } = {}) => {
  const id = `toolu_${(calls += 1)}`;
  return [
    { type: 'assistant', timestamp: at(sec), message: { content: [{ type: 'tool_use', id, name, input }] } },
    user(sec, { message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error }] }, ...more }),
  ];
};
const edit = (sec, file, type = 'update') => tool(sec, type === 'create' ? 'Write' : 'Edit', { file_path: file }, { toolUseResult: { type } });
const diff = (changedFiles, more = {}) => ({ bashEditDiff: { changedFiles, createdFiles: [], deletedFiles: [], ...more } });
const says = (sec, text = 'Done.') => ({ type: 'assistant', timestamp: at(sec), message: { content: [{ type: 'text', text }] } });
const named = (customTitle) => ({ type: 'custom-title', customTitle, sessionId: CHAT });
const generated = (aiTitle) => ({ type: 'ai-title', aiTitle, sessionId: CHAT });

const write = (file, entries) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, entries.flat().map((entry) => `${JSON.stringify(entry)}\n`).join(''));
};

function claude(entries, { sec = 100, since, helpers = {}, ...payload } = {}) {
  const folder = path.join(tempDir(), '.claude', 'projects', 'shop');
  const file = path.join(folder, `${CHAT}.jsonl`);
  write(file, entries);
  for (const [name, own] of Object.entries(helpers)) write(path.join(folder, CHAT, 'subagents', name), own);
  return readFinish({
    agent: 'claude',
    finishedAt: START + sec * 1000,
    since,
    payload: {
      session_id: CHAT,
      transcript_path: file,
      cwd: CWD,
      hook_event_name: 'Stop',
      last_assistant_message: 'All 48 tests pass.',
      background_tasks: [],
      ...payload,
    },
  });
}

test('claude: how long it took, in which chat, and what it says', async () => {
  const { card, link, tookMs, waitsFor } = await claude([
    named('Old name'),
    you(0),
    says(5),
    you(40),
    named('New checkout page'),
    generated('Checkout things'),
    says(90),
  ]);
  assert.equal(tookMs, 60000, "since your last message, not the chat's first one");
  assert.equal(card.title, 'Finished in 1 min');
  assert.deepEqual([card.agentName, card.project, card.kind, card.failed], ['Claude Code', 'shop', 'finished', false]);
  assert.equal(card.chat, 'New checkout page', 'the name you gave it counts more than a generated one');
  assert.equal(card.words, 'All 48 tests pass.');
  assert.deepEqual([card.changed, card.running, waitsFor], [null, [], null]);
  assert.deepEqual([card.app, link], ['Claude', `claude://resume?session=${CHAT}`]);
});

test('claude: a generated name is better than none, wherever it is in the file', async () => {
  const chatter = Array.from({ length: 40 }, (_, i) => says(i, 'x'.repeat(50000)));
  const old = await claude([generated('Fix the login'), ...chatter, you(50), says(90)]);
  assert.equal(old.card.chat, 'Fix the login');
  assert.equal((await claude([you(50), says(90)])).card.chat, null);
});

test('claude: the button is there only when the app can open the chat', async () => {
  const cli = { entrypoint: 'cli' };
  const terminal = await claude([you(0, cli), user(5, cli)]);
  assert.deepEqual([terminal.card.app, terminal.link], [null, null]);
  const odd = await claude([you(0)], { session_id: 'x&command=rm' });
  assert.deepEqual([odd.card.app, odd.link], [null, null], 'nothing but an id gets into the link');
});

test('claude: an error is a stop, not a finish', async () => {
  const { card } = await claude([you(0)], { sec: 420, hook_event_name: 'StopFailure', last_assistant_message: 'API Error: 529 Overloaded.' });
  assert.deepEqual([card.title, card.failed, card.words], ['Stopped after 7 min', true, 'API Error: 529 Overloaded.']);
});

test('claude: counts the files that changed since your message', async () => {
  const { card } = await claude([
    you(0),
    edit(1, inside('before.js')),
    you(10),
    edit(11, inside('src/cart.js')),
    edit(12, inside('src/total.js')),
    edit(13, inside('src/total.js')),
    result(14, { stdout: '', ...diff([inside('src/total.js'), inside('docs/new.md')], { createdFiles: [inside('docs/new.md')] }) }),
    tool(15, 'NotebookEdit', { notebook_path: inside('sales.ipynb') }),
    { type: 'system', subtype: 'subagent_file_changes', timestamp: at(16), ...diff([inside('src/helper.js')]) },
    tool(17, 'Edit', { file_path: inside('failed.js') }, { is_error: true, toolUseResult: 'Error: the file has changed' }),
    tool(18, 'Read', { file_path: inside('only-read.js') }, { toolUseResult: { type: 'text' } }),
    tool(19, 'Write', { file_path: inside('interrupted.js') }).slice(0, 1),
    says(20),
  ]);
  assert.equal(card.changed.count, 5);
  assert.deepEqual(card.changed.files[0], { name: 'total.js', path: inside('src/total.js') }, 'the one it changed most often first');
  assert.equal(card.changed.files.length, 3);
});

test('claude: files that came and went again, and scratch paper, are not changes', async () => {
  const { card } = await claude([
    you(0),
    edit(1, inside('try.js'), 'create'),
    edit(2, inside('try.js')),
    result(3, diff([inside('try.js'), inside('old.js')], { deletedFiles: [inside('try.js'), inside('old.js')] })),
    edit(4, path.join(os.tmpdir(), 'scratch', 'notes.txt'), 'create'),
  ]);
  assert.deepEqual(card.changed, { count: 1, files: [{ name: 'old.js', path: inside('old.js') }] });
});

test('claude: files that helpers changed count too', async () => {
  const copy = (file) => inside(`.claude/worktrees/agent-a2/${file}`);
  const change = (sec, file) => tool(sec, 'Edit', { file_path: file });
  const create = (sec, file) => tool(sec, 'Write', { file_path: file }, { toolResultWriteKind: 'create' });
  const { card } = await claude([you(10), edit(11, inside('mine.js')), edit(90, inside('merged.js')), result(91, diff([inside('try.js')], { deletedFiles: [inside('try.js')] }))], {
    helpers: {
      'agent-a1.jsonl': [change(5, inside('before.js')), change(20, inside('one.js')), create(21, inside('try.js')), says(22)],
      'workflows/w1/agent-a2.jsonl': [change(30, copy('merged.js')), says(31)],
      'workflows/w1/journal.jsonl': [change(32, inside('no-transcript.js'))],
    },
  });
  assert.deepEqual(card.changed.files.map((f) => f.name).sort(), ['merged.js', 'mine.js', 'one.js']);
  assert.equal(card.changed.count, 3);
});

test('claude: nothing to tell when you did not start it', async () => {
  assert.equal(await claude([user(0, { turnOrigin: 'sdk' }), says(5)]), null, 'a script');
  assert.equal(await claude([wakes(0), says(5)]), null, 'a schedule in a new chat');
  assert.equal(await claude([says(5)]), null);
  assert.equal(await claude([you(0)], { transcript_path: path.join(tempDir(), 'x.txt') }), null, 'not a transcript');
});

test('claude: nothing to tell when it already goes on', async () => {
  assert.equal(await claude([you(0), says(99), you(101)]), null);
  assert.equal(await claude([you(0), says(99), wakes(101)]), null);
  assert.ok(await claude([you(0), says(99), user(101, { isSidechain: true })]), "a helper's own messages don't count");
});

test('claude: woken by a task, the time runs from your message, or from there if you knew', async () => {
  const chat = [you(0), says(20), wakes(300), edit(310, inside('a.js')), says(320)];
  assert.equal((await claude(chat, { sec: 330 })).tookMs, 330000);
  const told = await claude(chat, { sec: 330, since: START + 21000 });
  assert.equal(told.tookMs, 30000, 'you were told about the first part');
  assert.equal(told.card.changed.count, 1);
  assert.equal(await claude([you(0), says(20)], { since: START + 21000 }), null, 'nothing new since');
  assert.equal((await claude([...chat, you(340)], { sec: 400, since: START + 330000 })).tookMs, 60000, 'your own message always counts');
});

const task = (id, type, more) => ({ id, type, status: 'running', description: 'Something', ...more });
const shell = (command, more) => task('b1', 'shell', { command, ...more });
const started = [you(0), result(5, { stdout: '', backgroundTaskId: 'b1' }), says(20)];

test('claude: what it started and left running', async () => {
  const run = (background_tasks, entries = started) => claude(entries, { background_tasks });
  const server = await run([shell('npm run dev', { description: 'Start the shop' })]);
  assert.deepEqual([server.card.running, server.waitsFor], [['Start the shop'], null], 'a server stays, so nothing waits for it');
  const tests = await run([shell('npm test 2>/dev/null')]);
  assert.deepEqual([tests.card.running, tests.waitsFor], [['Something'], 'task'], 'tests end, and then it goes on');
  assert.equal((await run([shell('gh run watch 42')])).waitsFor, 'task');
  const earlier = await run([shell('npm test')], [result(-60, { backgroundTaskId: 'b1' }), ...started.toSpliced(1, 1)]);
  assert.deepEqual([earlier.card.running, earlier.waitsFor], [[], null], "it was started for an earlier message");
  const helper = await claude([you(0), result(5, { agentId: 'a1' })], { background_tasks: [task('a1', 'subagent')] });
  assert.equal(helper.waitsFor, 'helpers');
  const secret = await run([shell('x', { description: `Use ghp_${'a'.repeat(36)}` })]);
  assert.equal(secret.card.running[0].includes('aaaa'), false, 'no keys on the card');
});

test('claude: the made-up chat of the demo gives a full card', async () => {
  const { payload } = demoFinish({ dir: tempDir() });
  const { card, link } = await readFinish({ agent: 'claude', payload, finishedAt: Date.now() });
  assert.deepEqual([card.title, card.chat, card.changed.count, card.app], ['Finished in 12 min', 'New checkout page', 6, 'Claude']);
  assert.equal(isDemo(link), true);
  assert.equal(isDemo(`claude://resume?session=${CHAT}`), false);
});

test('claude: only a new message means that it goes on', () => {
  const line = (entry) => JSON.stringify(entry);
  const on = (entry) => goesOn('claude', line(entry), START);
  assert.equal(on(you(1)), true);
  assert.equal(on(wakes(1)), true);
  assert.equal(on(you(0)), false, 'the message it has just finished with');
  assert.equal(on(user(1, { isSidechain: true })), false);
  assert.equal(on(says(1)), false);
  assert.equal(on({ type: 'system', timestamp: at(1), content: '"type":"user"' }), false);
  assert.equal(goesOn('claude', '{"type":"user","timest', START), false);
});

// ---------- Codex: entries as the app 26.1218 writes them ----------

const TURN = '22222222-2222-4333-8444-555555555555';
const event = (sec, payload) => ({ timestamp: at(sec), type: 'event_msg', payload });
const turn = (sec, trigger = 'composer', turn_id = TURN) => event(sec, { type: 'task_started', turn_id, turn_attribution: { turn_trigger: trigger } });
const patch = (sec, changes, status = 'completed') => event(sec, { type: 'item_completed', item: { type: 'FileChange', changes, status } });

function codex(entries, { meta = {}, sec = 100, titles = [], ...payload } = {}) {
  const home = path.join(tempDir(), '.codex');
  const file = path.join(home, 'sessions', '2026', '01', '05', `rollout-${CHAT}.jsonl`);
  const first = { timestamp: at(-9), type: 'session_meta', payload: { id: CHAT, originator: 'Codex Desktop', source: 'vscode', thread_source: 'user', ...meta } };
  write(file, [first, ...entries]);
  if (titles.length) write(path.join(home, 'session_index.jsonl'), titles);
  return readFinish({
    agent: 'codex',
    finishedAt: START + sec * 1000,
    payload: { session_id: CHAT, turn_id: TURN, transcript_path: file, cwd: CWD, hook_event_name: 'Stop', last_assistant_message: 'Fixed.', ...payload },
  });
}

test('codex: time, files, name and link', async () => {
  const { card, link, tookMs, waitsFor } = await codex(
    [
      turn(0, 'composer', 'earlier'),
      patch(1, { [inside('before.js')]: { type: 'update' } }),
      turn(10),
      patch(20, { [inside('a.js')]: { type: 'update' }, [inside('try.js')]: { type: 'add' } }),
      patch(30, { [inside('b.js')]: { type: 'update' } }, 'failed'),
      patch(40, { [inside('try.js')]: { type: 'delete' } }),
    ],
    {
      titles: [
        { id: CHAT, thread_name: 'First name' },
        { id: CHAT, thread_name: 'Speed up the import' },
        { id: 'other', thread_name: 'Another chat' },
      ],
    },
  );
  assert.deepEqual([tookMs, card.title, waitsFor], [90000, 'Finished in 2 min', null]);
  assert.deepEqual(card.changed, { count: 1, files: [{ name: 'a.js', path: inside('a.js') }] });
  assert.deepEqual([card.agentName, card.chat, card.words], ['Codex', 'Speed up the import', 'Fixed.']);
  assert.deepEqual([card.app, link], ['Codex', `codex://threads/${CHAT}`]);
});

test('codex: only what you started, and only the turn that has finished', async () => {
  assert.ok(await codex([turn(0, 'composer_queue')]));
  assert.ok(await codex([event(0, { type: 'task_started', turn_id: TURN })]), 'older versions do not say what started it');
  assert.equal(await codex([turn(0, 'automation_cron_scheduled')]), null);
  assert.equal(await codex([turn(0, 'exec')]), null);
  assert.equal(await codex([turn(0)], { meta: { source: 'exec' } }), null);
  assert.equal(await codex([turn(0)], { meta: { thread_source: 'subagent' } }), null);
  assert.equal(await codex([turn(0), turn(50, 'composer', 'next')]), null, 'it already goes on');
  assert.equal(await codex([]), null);
  const terminal = await codex([turn(0)], { meta: { originator: 'codex_cli_rs', source: 'cli' } });
  assert.deepEqual([terminal.card.app, terminal.card.chat], [null, null]);
});

test('codex: a new turn means that it goes on', () => {
  assert.equal(goesOn('codex', JSON.stringify(turn(1)), START), true);
  assert.equal(goesOn('codex', JSON.stringify(turn(0)), START), false);
  assert.equal(goesOn('codex', JSON.stringify(patch(1, {})), START), false);
});

// ---------- small things ----------

test('how long: rounded, without zeros', () => {
  const cases = { 0: '1 s', 45400: '45 s', 59400: '59 s', 59600: '1 min', 89000: '1 min', 720000: '12 min', 3599000: '1 h', 3900000: '1 h 5 min', 7200000: '2 h' };
  for (const [ms, text] of Object.entries(cases)) assert.equal(span(Number(ms)), text, ms);
});

test('its words: the first sentences, without the Markdown', () => {
  const cases = [
    ['**Fixed** the `cart_total` in [cart.js](src/cart.js:12), see <https://x.dev/a_b_c>.', 'Fixed the cart_total in cart.js, see <https://x.dev/a_b_c>.'],
    ['## Summary\n\nAll good.\n\nNothing else to do here, and the tests pass as before.', 'All good. Nothing else to do here, and the tests pass as before.'],
    ['The checkout is on one page now, and it works with Apple Pay.\n\nMore about that.', 'The checkout is on one page now, and it works with Apple Pay.'],
    ['I changed:\n\n- the cart\n- the total\n\nAnd more.', 'I changed: the cart; the total. And more.'],
    ['Here it is:\n\n```js\nconst a = 1;\n```\n\nIt runs.', 'Here it is: It runs.'],
    ['| a | b |\n|---|---|\n| 1 | 2 |\n\nThe table shows it.', 'The table shows it.'],
    ['# Only a heading', 'Only a heading'],
    ['5 * 3 = 15 and snake_case_name and a*b*c stay', '5 * 3 = 15 and snake_case_name and a*b*c stay'],
    ['`Map<string>` and Map<string> stay, <b>bold</b> goes', 'Map<string> and Map<string> stay, bold goes'],
    ['Done.\n::git-commit{cwd="/x"}', 'Done.'],
    ['', null],
    ['   \n\n', null],
    [undefined, null],
  ];
  for (const [markdown, text] of cases) assert.equal(gist(markdown), text, markdown);
  const long = gist('word '.repeat(200));
  assert.ok(long.length <= 300 && long.endsWith('…'));
  assert.equal(gist(`The key is ghp_${'b'.repeat(36)}.`).includes('bbbb'), false, 'keys are masked');
});

test('files: names tell them apart', () => {
  const own = ['/home/me/.claude/projects', '/home/me/.claude/plans'];
  const names = (cwd, ...paths) => {
    const files = new ChangedFiles(cwd, own);
    for (const file of paths) files.add(file);
    return files.summary()?.files.map((file) => file.name);
  };
  assert.deepEqual(names('/code/shop', '/code/shop/src/cart.js'), ['src/cart.js'], 'one file: where it is');
  assert.deepEqual(names('/code/shop', '/code/shop/a/index.js', '/code/shop/b/index.js', '/code/shop/c.js'), ['a/index.js', 'b/index.js', 'c.js']);
  assert.deepEqual(names('C:\\code\\shop', 'C:\\code\\shop\\Cart.js', 'c:/code/shop/cart.js'), ['Cart.js'], 'the same file on Windows');
  assert.equal(names('/code/shop', '/tmp/a.txt', '', undefined), undefined);
  assert.deepEqual(names('/tmp/try', '/tmp/try/a.txt'), ['a.txt'], 'the chat is about this folder');
  assert.deepEqual(
    names('/code/shop', '/home/me/.claude/projects/shop/memory/MEMORY.md', '/home/me/.claude/plans/a.md', '/home/me/.claude/CLAUDE.md'),
    ['/home/me/.claude/CLAUDE.md'],
    'what the agent keeps for itself',
  );
});
