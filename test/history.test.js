'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { normalize } = require('../src/core/normalize');
const { History, redact, toCSV, csvCell } = require('../src/core/history');
const { demoPayloads } = require('../src/core/demo');
const { tempDir } = require('./helpers');

const card = (command, agent = 'codex') =>
  normalize(agent, { tool_name: 'Bash', tool_input: { command }, cwd: '/home/dev/acme' });

function store(options = {}) {
  let clock = 1_700_000_000_000;
  const file = path.join(tempDir(), 'history.jsonl');
  const history = new History({ file, now: () => (clock += 1000), ...options });
  return { file, history };
}

test('records who answered what, newest first', () => {
  const { history } = store();
  history.record({ card: card('npm test'), outcome: 'allowed', by: 'you', waitedMs: 2400 });
  history.record({
    card: card('npm publish'),
    outcome: 'rule-denied',
    by: 'rule',
    rule: { id: 'r_abc123', action: 'deny', pattern: 'npm publish*' },
  });
  const [latest, first] = history.list();
  assert.equal(latest.subject, 'npm publish');
  assert.equal(latest.by, 'rule');
  assert.deepEqual(latest.rule, { id: 'r_abc123', action: 'deny', pattern: 'npm publish*' });
  assert.equal(first.outcome, 'allowed');
  assert.equal(first.waitedMs, 2400);
  assert.equal(first.project, 'acme');
  assert.equal(first.agentName, 'Codex');
  assert.deepEqual(first.target, { command: 'npm test' });
});

test("remembers why Nod asked, also when it wasn't one of your rules", () => {
  const { history } = store();
  history.record({ card: card('git push'), outcome: 'allowed', by: 'you', rule: { id: 'r_abc123', action: 'ask', pattern: 'git push*', note: 'x' } });
  history.record({ card: card('ls'), outcome: 'allowed', by: 'you', rule: { id: 'nod', action: 'ask', pattern: '*', note: "Can't read it", builtIn: true } });
  const [builtIn, yours] = history.list().map((e) => e.rule);
  assert.deepEqual(yours, { id: 'r_abc123', action: 'ask', pattern: 'git push*' });
  assert.deepEqual(builtIn, { id: 'nod', action: 'ask', pattern: '*', note: "Can't read it" });
});

test('secrets are masked before anything is written', () => {
  const { file, history } = store();
  const leaks = [
    'curl -H "Authorization: Bearer abcdefghijklmnop1234" https://api.example.com',
    'OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwx npm start',
    'git clone https://dev:hunter2secret@github.com/acme/app.git',
    'mysql --password hunter2 -u root',
    'gh auth login --with-token ghp_abcdefghijklmnopqrstuvwxyz0123',
    'aws configure set aws_access_key_id AKIAABCDEFGHIJKLMNOP',
  ];
  for (const command of leaks) history.record({ card: card(command), outcome: 'denied', by: 'you' });
  const written = fs.readFileSync(file, 'utf8');
  for (const secret of ['abcdefghijklmnop1234', 'sk-proj-abcdefghijklmnopqrstuvwx', 'hunter2', 'ghp_abcdefghijklmnopqrstuvwxyz0123', 'AKIAABCDEFGHIJKLMNOP']) {
    assert.equal(written.includes(secret), false, `${secret} leaked`);
  }
  assert.match(written, /github\.com\/acme\/app\.git/, 'the rest of the command stays readable');
});

test('a question is kept with its answer, once you gave one', () => {
  const { history } = store();
  const { payload } = demoPayloads('linux').find((demo) => demo.name === 'claude-questions');
  const questions = normalize('claude', payload);
  const [first, second, third] = questions.questions.map((q) => q.question);
  history.record({ card: questions, outcome: 'elsewhere', by: 'agent' });
  history.record({ card: questions, outcome: 'answered', by: 'you', answers: { [first]: 'One page', [second]: 'Cards, PayPal', [third]: 'token: hunter2secret' } });
  const [answered, elsewhere] = history.list();
  assert.equal(elsewhere.subject, [first, second, third].join('\n'));
  assert.equal(answered.outcome, 'answered');
  assert.equal(answered.subject, `${first} → One page\n${second} → Cards, PayPal\n${third} → token: •••`);
  assert.equal(history.verify().ok, true);
});

test('your note with a no is kept too, masked like the rest', () => {
  const { history } = store();
  history.record({ card: card('npm install zod'), outcome: 'denied', by: 'you', note: 'Use pnpm.\nIts token is npm_abcdefghijklmnopqrstuvwxyz0123456789' });
  history.record({ card: card('npm test'), outcome: 'denied', by: 'you', note: '' });
  const [plain, noted] = history.list();
  assert.equal(noted.note, 'Use pnpm.\nIts token is npm_•••');
  assert.equal('note' in plain, false);
  assert.equal(history.verify().ok, true);
  const [columns, , withNote] = toCSV([plain, noted]).split('\r\n');
  assert.match(columns, /,note$/);
  assert.match(withNote, /,"Use pnpm\.\nIts token is npm_•••"$/);
});

test('stopping everything is part of the history, and so is what it blocked', () => {
  const { history } = store();
  history.recordSwitch(true);
  history.record({ card: card('npm test'), outcome: 'denied', by: 'stop' });
  history.recordSwitch(false);
  const entries = history.list();
  assert.deepEqual(entries.map((e) => [e.subject, e.outcome, e.by]), [
    ['You let agents work again', 'resumed', 'you'],
    ['npm test', 'denied', 'stop'],
    ['You stopped all agents', 'stopped', 'you'],
  ]);
  assert.equal(history.verify().ok, true);
  assert.match(toCSV(entries), /Nod,,switch,Stop everything,You stopped all agents,none,stopped,you/);
  history.setEnabled(false);
  assert.equal(history.recordSwitch(true), null);
});

test('masking keeps ordinary commands as they are', () => {
  for (const plain of ['npm test -- --watch=false', 'git push origin main', 'node scripts/token-report.js', 'cat README.md']) {
    assert.equal(redact(plain), plain);
  }
});

test('keeps only the newest entries', () => {
  const { history } = store({ maxEntries: 5 });
  for (let i = 1; i <= 12; i += 1) history.record({ card: card(`echo ${i}`), outcome: 'allowed', by: 'you' });
  const subjects = history.list().map((e) => e.subject);
  assert.ok(subjects.length <= 6, `kept ${subjects.length}`);
  assert.equal(subjects[0], 'echo 12');
  assert.ok(!subjects.includes('echo 1'));
});

test('turned off, it writes nothing', () => {
  const { file, history } = store({ enabled: false });
  assert.equal(history.record({ card: card('npm test'), outcome: 'allowed', by: 'you' }), null);
  assert.equal(fs.existsSync(file), false);
});

test('damaged lines are skipped, and clear removes everything', () => {
  const { file, history } = store();
  history.record({ card: card('npm test'), outcome: 'allowed', by: 'you' });
  fs.appendFileSync(file, '{ damaged\n');
  history.record({ card: card('npm run lint'), outcome: 'denied', by: 'you' });
  assert.deepEqual(history.list().map((e) => e.subject), ['npm run lint', 'npm test']);
  history.clear();
  assert.deepEqual(history.list(), []);
});

test('CSV export is spreadsheet-safe', () => {
  assert.equal(csvCell('=HYPERLINK("http://evil","x")'), `"'=HYPERLINK(""http://evil"",""x"")"`);
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('plain'), 'plain');
  const { history } = store();
  history.record({ card: card('=cmd|calc'), outcome: 'denied', by: 'you' });
  const csv = toCSV(history.list());
  assert.match(csv.split('\r\n')[0], /^time,agent,project/);
  assert.match(csv, /'=cmd\|calc/);
});

test('exports JSON or CSV by file extension', () => {
  const { history } = store();
  history.record({ card: card('npm test'), outcome: 'allowed', by: 'you' });
  const dir = tempDir();
  assert.equal(history.exportTo(path.join(dir, 'nod.json')), 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'nod.json'), 'utf8'))[0].subject, 'npm test');
  history.exportTo(path.join(dir, 'nod.csv'));
  assert.match(fs.readFileSync(path.join(dir, 'nod.csv'), 'utf8'), /npm test/);
});

test('each entry is chained to the one before, so edits and deletions show', () => {
  const { file, history } = store();
  for (const cmd of ['npm test', 'npm run lint', 'npm run build']) history.record({ card: card(cmd), outcome: 'allowed', by: 'you' });
  assert.deepEqual(history.verify(), { ok: true, checked: 3, brokenAt: null });

  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  const edited = JSON.parse(lines[1]);
  edited.outcome = 'denied';
  fs.writeFileSync(file, [lines[0], JSON.stringify(edited), lines[2]].join('\n') + '\n');
  assert.equal(history.verify().ok, false, 'an edited entry is caught');

  fs.writeFileSync(file, [lines[0], lines[2]].join('\n') + '\n');
  assert.deepEqual(history.verify(), { ok: false, checked: 2, brokenAt: 1 }, 'a deleted entry is caught');
});

test('trimming old entries keeps the chain intact', () => {
  const { history } = store({ maxEntries: 4 });
  for (let i = 0; i < 15; i += 1) history.record({ card: card(`echo ${i}`), outcome: 'allowed', by: 'you' });
  assert.equal(history.verify().ok, true);
});
