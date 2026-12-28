'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalize, commandText } = require('../src/core/normalize');
const { buildResponse, DENY_MESSAGE } = require('../src/core/decisions');
const { parsePatch } = require('../src/core/patch');
const { lineDiff, compact } = require('../src/core/diff');
const { demoPayloads } = require('../src/core/demo');

const base = {
  session_id: 'abc12345-xyz',
  cwd: '/Users/dev/code/app',
  hook_event_name: 'PermissionRequest',
  permission_mode: 'default',
};

test('claude Bash becomes a command card with an always-allow option', () => {
  const card = normalize('claude', {
    ...base,
    tool_name: 'Bash',
    tool_input: { command: 'npm test', description: 'Run the tests' },
    permission_suggestions: [
      { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow', destination: 'localSettings' },
    ],
  });
  assert.equal(card.kind, 'shell');
  assert.equal(card.title, 'Run a command');
  assert.equal(card.summary, 'Run the tests');
  assert.equal(card.project, 'app');
  assert.equal(card.sessionId, 'abc12345');
  assert.deepEqual(card.detail, { type: 'command', text: 'npm test', shell: 'bash' });
  assert.equal(card.alwaysAllow.label, 'Always allow');
  assert.match(card.alwaysAllow.hint, /Bash\(npm test:\*\)/);
  assert.equal(card.private.suggestion.type, 'addRules');
  // The suggestion never travels with the card itself.
  assert.ok(!JSON.stringify(card).includes('"suggestion"'));
});

test('claude Edit becomes a diff relative to the project', () => {
  const card = normalize('claude', {
    ...base,
    tool_name: 'Edit',
    tool_input: { file_path: '/Users/dev/code/app/src/a.js', old_string: 'one\ntwo\nthree', new_string: 'one\n2\nthree' },
  });
  assert.equal(card.kind, 'edit');
  const file = card.detail.files[0];
  assert.equal(file.display, 'src/a.js');
  assert.deepEqual(
    file.lines.map((l) => l.t + l.s),
    [' one', '-two', '+2', ' three'],
  );
  assert.equal(file.added, 1);
  assert.equal(file.removed, 1);
});

test("Claude's questions become a card of their own kind", () => {
  const [one, three] = ['claude-question', 'claude-questions'].map((name) => {
    const { payload } = demoPayloads('linux').find((demo) => demo.name === name);
    return { asked: payload.tool_input.questions, card: normalize('claude', payload) };
  });
  assert.equal(one.card.kind, 'question');
  assert.equal(one.card.title, 'Ask a question');
  assert.equal(three.card.title, 'Ask 3 questions');
  assert.deepEqual(three.card.questions.map((q) => q.question), three.asked.map((q) => q.question));
  assert.equal(one.card.risk.level, 'none');
  assert.equal(one.card.detail, null);
  assert.equal(one.card.alwaysAllow, null);
});

test('plans, and questions the card could not show, stay with the agent', () => {
  assert.equal(normalize('claude', { ...base, tool_name: 'AskUserQuestion', tool_input: {} }), null);
  assert.equal(normalize('claude', { ...base, tool_name: 'ExitPlanMode', tool_input: { plan: 'x' } }), null);
  assert.equal(normalize('codex', { ...base, tool_name: 'request_user_input', tool_input: { questions: [] } }), null);
});

test('MCP tools get a readable title', () => {
  const card = normalize('claude', { ...base, tool_name: 'mcp__github__create_pull_request', tool_input: { title: 'Fix' } });
  assert.equal(card.kind, 'mcp');
  assert.equal(card.title, 'Create pull request');
  assert.equal(card.via, 'GitHub');
  assert.equal(card.detail.type, 'json');

  const other = normalize('claude', { ...base, tool_name: 'mcp__my-crm__contact_lookup', tool_input: {} });
  assert.equal(other.title, 'Use contact lookup');
  assert.equal(other.via, 'My crm');
});

test('codex argv commands are unwrapped', () => {
  assert.deepEqual(commandText(['bash', '-lc', 'npm test']), { text: 'npm test', shell: 'bash' });
  assert.deepEqual(commandText(['powershell.exe', '-NoProfile', '-Command', 'Get-ChildItem']), {
    text: 'Get-ChildItem',
    shell: 'powershell',
  });
  assert.deepEqual(commandText(['ls', '-la', 'my dir']), { text: 'ls -la "my dir"', shell: 'shell' });
  assert.deepEqual(commandText('git status'), { text: 'git status', shell: 'shell' });
});

test('codex Bash with a force push is flagged as risky', () => {
  const card = normalize('codex', {
    ...base,
    model: 'gpt-5.5-codex',
    tool_name: 'Bash',
    tool_input: { command: 'git push --force origin main' },
  });
  assert.equal(card.agentName, 'Codex');
  assert.equal(card.risk.level, 'danger');
  assert.equal(card.alwaysAllow, null);
});

test('codex apply_patch becomes per-file diffs', () => {
  const patch = [
    '*** Begin Patch',
    '*** Update File: src/a.js',
    '@@',
    '-const a = 1;',
    '+const a = 2;',
    '*** Add File: src/b.js',
    '+export {};',
    '*** Delete File: src/c.js',
    '*** Update File: src/d.js',
    '*** Move to: src/e.js',
    '@@ function x',
    ' keep',
    '*** End Patch',
  ].join('\n');
  const files = parsePatch(patch);
  assert.deepEqual(
    files.map((f) => [f.path, f.status]),
    [
      ['src/a.js', 'update'],
      ['src/b.js', 'add'],
      ['src/c.js', 'delete'],
      ['src/d.js', 'move'],
    ],
  );
  assert.equal(files[3].movedTo, 'src/e.js');
  const card = normalize('codex', { ...base, tool_name: 'apply_patch', tool_input: { command: patch } });
  assert.equal(card.title, 'Change 4 files');
  assert.ok(card.risk.reasons.some((r) => r.text === 'Deletes a file'));
});

test('a single added file is titled as creating it', () => {
  const card = normalize('codex', {
    ...base,
    tool_name: 'apply_patch',
    tool_input: { command: '*** Begin Patch\n*** Add File: x.md\n+hi\n*** End Patch' },
  });
  assert.equal(card.title, 'Create a file');
  assert.equal(card.kind, 'write');
});

test('diff folds long unchanged runs', () => {
  const a = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');
  const b = a.replace('line 15', 'LINE 15');
  const lines = compact(lineDiff(a, b));
  assert.equal(lines[0].t, '…');
  assert.match(lines[0].s, /13 unchanged lines/);
  assert.ok(lines.some((l) => l.t === '-' && l.s === 'line 15'));
  assert.ok(lines.some((l) => l.t === '+' && l.s === 'LINE 15'));
});

test('decisions match each agent', () => {
  const allow = buildResponse('codex', 'allow');
  assert.deepEqual(allow, { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
  const deny = buildResponse('claude', 'deny');
  assert.equal(deny.hookSpecificOutput.decision.behavior, 'deny');
  assert.equal(deny.hookSpecificOutput.decision.message, DENY_MESSAGE);
  const suggestion = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'ls' }], behavior: 'allow', destination: 'session' };
  assert.deepEqual(buildResponse('claude', 'always', { suggestion }).hookSpecificOutput.decision.updatedPermissions, [suggestion]);
  // Codex rejects updatedPermissions, so "always" falls back to a plain allow.
  assert.deepEqual(buildResponse('codex', 'always', { suggestion }), allow);
  assert.equal(buildResponse('claude', 'defer'), null);
});

test('every demo payload produces a card', () => {
  for (const platform of ['win32', 'darwin']) {
    for (const demo of demoPayloads(platform)) {
      const card = normalize(demo.agent, demo.payload);
      assert.ok(card, demo.name);
      assert.ok(card.title, demo.name);
    }
  }
});
