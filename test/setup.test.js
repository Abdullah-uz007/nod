'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const setup = require('../src/core/setup');
const config = require('../src/core/config');
const { tempDir } = require('./helpers');

function envFor() {
  const root = tempDir();
  return {
    root,
    env: {
      CLAUDE_CONFIG_DIR: path.join(root, 'claude'),
      CODEX_HOME: path.join(root, 'codex'),
      NOD_HOME: path.join(root, 'nod'),
      PATH: '',
    },
  };
}

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const TOKEN = 'b'.repeat(64);
/** Nod's bridge in this test's folders. */
const bridgeIn = (env) => {
  const source = path.join(tempDir(), 'nod-hook.js');
  fs.writeFileSync(source, '// bridge');
  return setup.installBridge({ source, env });
};
/** Connects Claude Code the way the tray does, with this test's folders. */
const connectClaude = (env, more = {}) => {
  const node = process.execPath;
  const check = setup.claudeCheck({ script: setup.installCheck({ env }), node });
  const report = setup.claudeReport({ script: bridgeIn(env), node });
  return setup.installClaude({ env, port: 46630, token: TOKEN, check, report, ...more });
};
/** The commands for a Codex connection, from scripts that are really there. */
const codexCommands = (env) => {
  const node = { node: 'node', platform: 'linux' };
  return {
    command: setup.codexCommand({ ...node, script: bridgeIn(env) }),
    reportCommand: setup.codexCommand({ ...node, script: bridgeIn(env), args: 'finished codex' }),
    checkCommand: setup.codexCommand({ ...node, script: setup.installCheck({ env }), args: 'codex 600' }),
  };
};
const backups = (file) => fs.readdirSync(path.dirname(file)).filter((f) => f.includes('.nod-backup-'));

test('claude: adds its hooks to a fresh settings file', () => {
  const { env } = envFor();
  const res = connectClaude(env);
  assert.equal(res.changed, true);
  assert.equal(res.backup, null);
  const data = read(setup.claudeSettingsPath(env));
  const handler = data.hooks.PermissionRequest[0].hooks[0];
  assert.equal(handler.type, 'http');
  assert.equal(handler.url, 'http://127.0.0.1:46630/v1/hooks/claude');
  assert.equal(handler.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(handler.timeout, 600);
  const [check] = data.hooks.PreToolUse[0].hooks;
  assert.deepEqual([check.type, check.command, check.args], ['command', process.execPath, [setup.installedCheckPath(env), 'claude']]);
  assert.equal(check.onFailure, 'block', 'a check that cannot run must not let the action through');
  const report = { type: 'command', command: process.execPath, args: [setup.installedBridgePath(env), 'finished', 'claude'], timeout: 10 };
  for (const event of ['Stop', 'StopFailure']) assert.deepEqual(data.hooks[event], [{ matcher: '*', hooks: [report] }], event);
  assert.equal(setup.statusClaude({ env, port: 46630, token: TOKEN }), 'on');
  assert.equal(setup.statusClaude({ env, port: 46630, token: 'c'.repeat(64) }), 'outdated');
});

test('claude: keeps your settings and hooks, backs up, and is idempotent', () => {
  const { env } = envFor();
  const file = setup.claudeSettingsPath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const mine = {
    theme: 'dark',
    permissions: { allow: ['Bash(npm test:*)'] },
    hooks: {
      PermissionRequest: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-hook.sh' }] }],
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-check.sh' }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'notify.sh' }] }],
    },
  };
  fs.writeFileSync(file, JSON.stringify(mine));

  const first = connectClaude(env);
  assert.equal(first.changed, true);
  assert.ok(first.backup && fs.existsSync(first.backup));
  const data = read(file);
  assert.equal(data.theme, 'dark');
  assert.deepEqual(data.permissions, mine.permissions);
  assert.equal(data.hooks.Stop.length, 2);
  assert.deepEqual(data.hooks.Stop[0], mine.hooks.Stop[0]);
  assert.equal(data.hooks.PermissionRequest.length, 2);
  assert.deepEqual(data.hooks.PermissionRequest[0], mine.hooks.PermissionRequest[0]);
  assert.equal(data.hooks.PreToolUse.length, 2);
  assert.deepEqual(data.hooks.PreToolUse[0], mine.hooks.PreToolUse[0]);

  const second = connectClaude(env);
  assert.equal(second.changed, false);
  assert.equal(backups(file).length, 1, 'no new backup when nothing changes');

  const moved = connectClaude(env, { port: 47000 });
  assert.equal(moved.changed, true);
  assert.equal(read(file).hooks.PermissionRequest.length, 2, 'replaces rather than duplicates');
  assert.equal(read(file).hooks.PreToolUse.length, 2);
  assert.equal(read(file).hooks.Stop.length, 2);

  const removed = setup.uninstallClaude({ env });
  assert.equal(removed.changed, true);
  assert.deepEqual(read(file), mine);
  assert.equal(setup.statusClaude({ env, port: 47000, token: TOKEN }), 'off');
});

test('claude: a connection without a working rule check needs reconnecting', () => {
  const { env } = envFor();
  const file = setup.claudeSettingsPath(env);
  const status = () => setup.statusClaude({ env, port: 46630, token: TOKEN });
  connectClaude(env);
  const { PermissionRequest, PreToolUse } = read(file).hooks;
  fs.writeFileSync(file, JSON.stringify({ hooks: { PermissionRequest } }));
  assert.equal(status(), 'outdated', 'connected by a Nod from before the check');
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse } }));
  assert.equal(status(), 'outdated');
  connectClaude(env);
  assert.equal(status(), 'on');
  fs.rmSync(setup.installedCheckPath(env));
  assert.equal(status(), 'outdated', 'the script is gone');
  connectClaude(env, { check: { command: path.join(env.NOD_HOME, 'no-node.exe'), args: [setup.installCheck({ env }), 'claude'] } });
  assert.equal(status(), 'outdated', 'the program is gone');
});

test('claude: without the hooks for finished cards, everything else still counts as connected', () => {
  const { env } = envFor();
  const file = setup.claudeSettingsPath(env);
  const status = () => setup.statusClaude({ env, port: 46630, token: TOKEN });
  connectClaude(env);
  fs.writeFileSync(config.checkedPath(env.NOD_HOME, 'claude'), '');
  const { hooks } = read(file);
  for (const missing of [['Stop'], ['StopFailure'], ['Stop', 'StopFailure']]) {
    const rest = Object.fromEntries(Object.entries(hooks).filter(([event]) => !missing.includes(event)));
    fs.writeFileSync(file, JSON.stringify({ hooks: rest }));
    assert.equal(status(), 'partly', missing.join(' and '));
  }
  assert.equal(connectClaude(env).changed, true);
  assert.equal(status(), 'on');
  assert.ok(setup.checkedAt('claude', env), 'the rule check is the same, so it still counts as tried');
  fs.rmSync(setup.installedBridgePath(env));
  assert.equal(status(), 'partly', 'the script is gone');
});

test('claude: uninstall cleans up empty hook sections', () => {
  const { env } = envFor();
  connectClaude(env);
  setup.uninstallClaude({ env });
  assert.deepEqual(read(setup.claudeSettingsPath(env)), {});
});

test('claude: refuses to touch a file it cannot parse', () => {
  const { env } = envFor();
  const file = setup.claudeSettingsPath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ "theme": "dark", }');
  assert.throws(() => connectClaude(env), { code: 'NOD_BAD_JSON' });
  assert.equal(fs.readFileSync(file, 'utf8'), '{ "theme": "dark", }');
});

test('codex: appends after your hooks and keeps their positions', () => {
  const { env } = envFor();
  const file = setup.codexHooksPath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const theirs = {
    hooks: {
      PermissionRequest: [{ matcher: '^Bash$', hooks: [{ type: 'command', command: 'policy.py', timeout: 30 }] }],
      PreToolUse: [{ matcher: '^Bash$', hooks: [{ type: 'command', command: 'audit.py', timeout: 30 }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
    },
  };
  fs.writeFileSync(file, JSON.stringify(theirs));

  const commands = codexCommands(env);
  const { command, checkCommand, reportCommand } = commands;
  const res = setup.installCodex({ env, ...commands });
  assert.equal(res.changed, true);
  assert.equal(res.needsTrust, true);
  let data = read(file);
  assert.deepEqual(data.hooks.PermissionRequest[0], theirs.hooks.PermissionRequest[0]);
  assert.equal(data.hooks.PermissionRequest[1].hooks[0].command, command);
  assert.equal(data.hooks.PermissionRequest[1].hooks[0].timeout, 600);
  assert.deepEqual(data.hooks.PreToolUse[0], theirs.hooks.PreToolUse[0]);
  assert.equal(data.hooks.PreToolUse[1].hooks[0].command, checkCommand);
  assert.equal(data.hooks.PreToolUse[1].hooks[0].timeout, 600);
  assert.deepEqual(data.hooks.Stop[0], theirs.hooks.Stop[0]);
  const [finished] = data.hooks.Stop[1].hooks;
  assert.deepEqual([finished.command, finished.timeout], [reportCommand, 10]);
  assert.equal('StopFailure' in data.hooks, false, 'Codex has no such hook');
  assert.equal(setup.statusCodex({ env, command, checkCommand }), 'on');

  const again = setup.installCodex({ env, ...commands });
  assert.equal(again.changed, false, 'unchanged hooks keep their Codex trust');

  const command2 = setup.codexCommand({ script: '/new/place/nod-hook.js', node: 'node', platform: 'linux' });
  setup.installCodex({ env, ...commands, command: command2 });
  data = read(file);
  assert.equal(data.hooks.PermissionRequest.length, 2, 'updates in place');
  assert.equal(data.hooks.PermissionRequest[1].hooks[0].command, command2);

  setup.uninstallCodex({ env });
  assert.deepEqual(read(file), theirs);
});

test('codex: adding the hook for finished cards leaves the ones Codex already trusts untouched', () => {
  const { env } = envFor();
  const file = setup.codexHooksPath(env);
  const commands = codexCommands(env);
  setup.installCodex({ env, ...commands });
  fs.writeFileSync(config.checkedPath(env.NOD_HOME, 'codex'), '');
  const { Stop, ...before } = read(file).hooks;
  fs.writeFileSync(file, JSON.stringify({ hooks: before }));
  assert.equal(setup.statusCodex({ env }), 'partly', 'connected by a Nod from before the finished cards');
  assert.equal(setup.installCodex({ env, ...commands }).needsTrust, true);
  assert.deepEqual(read(file).hooks, { ...before, Stop });
  assert.equal(setup.statusCodex({ env }), 'on');
  assert.ok(setup.checkedAt('codex', env));
});

test('codex: adding the rule check leaves a hook Codex already trusts untouched', () => {
  const { env } = envFor();
  const file = setup.codexHooksPath(env);
  const commands = codexCommands(env);
  const before = { hooks: { PermissionRequest: [{ matcher: '*', hooks: [setup.codexHandler({ command: commands.command })] }] } };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(before));
  assert.equal(setup.statusCodex({ env }), 'outdated', 'connected by a Nod from before the check');
  assert.equal(setup.installCodex({ env, ...commands }).needsTrust, true);
  assert.deepEqual(read(file).hooks.PermissionRequest, before.hooks.PermissionRequest);
  assert.equal(setup.statusCodex({ env }), 'on');
  fs.rmSync(setup.installedCheckPath(env));
  assert.equal(setup.statusCodex({ env }), 'outdated');
});

test('codex: warns when hooks are turned off', () => {
  const { env } = envFor();
  fs.mkdirSync(setup.codexDir(env), { recursive: true });
  fs.writeFileSync(setup.codexConfigPath(env), 'model = "x"\n\n[features]\nhooks = false\n');
  const res = setup.installCodex({ env, ...codexCommands(env) });
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /turned off/);
});

test('codex: a command for each platform', () => {
  const cmd = process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe';
  assert.equal(
    setup.codexCommand({ script: 'C:\\N\\nod-hook.js', node: 'C:\\PROGRA~1\\nodejs\\node.exe', platform: 'win32' }),
    'C:\\PROGRA~1\\nodejs\\node.exe C:\\N\\nod-hook.js codex',
    'PowerShell and cmd.exe both understand plain words',
  );
  assert.equal(
    setup.codexCommand({ script: 'C:\\R & D\\nod-hook.js', node: 'C:\\N\\node.exe', platform: 'win32' }),
    `${cmd} /d /c "set PATH=C:\\N&& cd /d C:\\R ^& D&& node.exe nod-hook.js codex"`,
  );
  assert.equal(
    setup.codexCommand({ script: 'C:\\N\\nod-rules.js', node: 'D:\\My Apps\\Nod.exe', runAsNode: true, args: 'codex 600', platform: 'win32' }),
    `${cmd} /d /c "set ELECTRON_RUN_AS_NODE=1&& set PATH=D:\\My Apps&& cd /d C:\\N&& Nod.exe nod-rules.js codex 600"`,
  );
  assert.equal(
    setup.codexCommand({ script: "/Users/o'neil/nod/bridge/nod-hook.js", node: 'node', platform: 'darwin' }),
    `node '/Users/o'\\''neil/nod/bridge/nod-hook.js' codex`,
  );
  assert.equal(
    setup.codexCommand({ script: '/opt/nod/bridge/nod-hook.js', node: 'node', platform: 'linux' }),
    'node /opt/nod/bridge/nod-hook.js codex',
    'plain paths stay unquoted',
  );
  assert.equal(
    setup.codexCommand({ script: '/opt/nod/bridge/nod-rules.js', node: '/opt/nod/nod', runAsNode: true, args: 'codex 600', platform: 'linux' }),
    'ELECTRON_RUN_AS_NODE=1 /opt/nod/nod /opt/nod/bridge/nod-rules.js codex 600',
    'the rule check learns how long its hook may take',
  );
});

test('node: the saved path is one that keeps working', () => {
  const root = tempDir();
  const versions = path.join(root, 'versions', 'v24');
  const shims = path.join(root, 'shims');
  const shell = path.join(root, 'fnm_multishells', '123_456');
  for (const dir of [versions, shims, path.dirname(shell)]) fs.mkdirSync(dir, { recursive: true });
  const real = path.join(versions, process.platform === 'win32' ? 'node.exe' : 'node');
  fs.writeFileSync(real, '');
  fs.writeFileSync(path.join(shims, 'node.cmd'), '');
  fs.symlinkSync(versions, shell, 'junction');
  assert.equal(setup.findNode({ PATH: versions }), real);
  assert.equal(setup.findNode({ PATH: shell }), fs.realpathSync(real), 'fnm removes that folder when the terminal closes');
  assert.equal(setup.findNode({ PATH: shims }, 'win32'), null, "a .cmd file can't be started without a shell");
  assert.equal(setup.findNode({ PATH: '' }), null);
});

test('a changed rule check counts as not run yet', () => {
  const { env } = envFor();
  const ran = (agent) => fs.writeFileSync(config.checkedPath(env.NOD_HOME, agent), '');
  const commands = codexCommands(env);
  connectClaude(env);
  setup.installCodex({ env, ...commands });
  ran('claude');
  ran('codex');
  connectClaude(env);
  setup.installCodex({ env, ...commands });
  connectClaude(env, { port: 47000 });
  assert.ok(setup.checkedAt('claude', env) && setup.checkedAt('codex', env), 'the check itself is still the same');
  connectClaude(env, { check: { command: process.execPath, args: [setup.installCheck({ env }), 'claude', '--new'] } });
  setup.installCodex({ env, ...commands, checkCommand: `${commands.checkCommand} --new` });
  assert.deepEqual([setup.checkedAt('claude', env), setup.checkedAt('codex', env)], [null, null]);
});

test('claude: Nod\'s scripts start without a shell, also from Nod\'s own runtime', () => {
  const script = '/home/me/.nod/bridge/nod-rules.js';
  const report = setup.claudeReport({ script: '/home/me/.nod/bridge/nod-hook.js', node: '/usr/bin/node', platform: 'linux' });
  const args = ['/home/me/.nod/bridge/nod-hook.js', 'finished', 'claude'];
  assert.deepEqual(report, { command: '/usr/bin/node', args }, 'a report that fails must not stop anything');
  assert.deepEqual(setup.claudeCheck({ script, node: '/usr/bin/node', platform: 'linux' }), {
    command: '/usr/bin/node',
    args: [script, 'claude'],
    onFailure: 'block',
  });
  assert.deepEqual(setup.claudeCheck({ script, node: '/opt/Nod/nod', runAsNode: true, platform: 'linux' }), {
    command: '/usr/bin/env',
    args: ['ELECTRON_RUN_AS_NODE=1', '/opt/Nod/nod', script, 'claude'],
  });
  const windows = setup.claudeCheck({ script: 'C:\\N\\nod-rules.js', node: 'C:\\N\\Nod.exe', runAsNode: true, platform: 'win32' });
  assert.match(windows.command, /cmd\.exe$/i);
  assert.deepEqual(windows.args, ['/d', '/c', 'set', 'ELECTRON_RUN_AS_NODE=1&&', 'C:\\N\\Nod.exe', 'C:\\N\\nod-rules.js', 'claude']);
});

test('a connection from a folder with an unusual name counts as working', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  for (const name of ['a b', 'R&D', 'R & D (x64)', 'a^b', 'a^b c']) {
    const { env } = envFor();
    env.NOD_HOME = path.join(env.NOD_HOME, name);
    const script = setup.installCheck({ env });
    const bridge = path.join(path.dirname(script), 'nod-hook.js');
    fs.writeFileSync(bridge, '// bridge');
    const own = { node: process.execPath, runAsNode: true };
    connectClaude(env, { check: setup.claudeCheck({ script, ...own }), report: setup.claudeReport({ script: bridge, ...own }) });
    fs.writeFileSync(bridge, '// bridge');
    setup.installCodex({
      env,
      command: setup.codexCommand({ script: bridge, ...own }),
      checkCommand: setup.codexCommand({ script, ...own, args: 'codex 600' }),
      reportCommand: setup.codexCommand({ script: bridge, ...own, args: 'finished codex' }),
    });
    const status = () => [setup.statusClaude({ env, port: 46630, token: TOKEN }), setup.statusCodex({ env })];
    assert.deepEqual(status(), ['on', 'on'], name);
    fs.rmSync(script);
    assert.deepEqual(status(), ['outdated', 'outdated'], name);
  }
});

test('bridge: setup copies it into Nod\'s folder and keeps it current', () => {
  const { env } = envFor();
  const source = path.join(tempDir(), 'nod-hook.js');
  assert.equal(setup.refreshBridge({ source, env }), false, 'nothing to refresh before setup');
  fs.writeFileSync(source, '// version 1');
  const target = setup.installBridge({ source, env });
  assert.equal(target, path.join(env.NOD_HOME, 'bridge', 'nod-hook.js'));
  assert.equal(fs.readFileSync(target, 'utf8'), '// version 1');
  fs.writeFileSync(source, '// version 2');
  assert.equal(setup.refreshBridge({ source, env }), true);
  assert.equal(fs.readFileSync(target, 'utf8'), '// version 2');
  fs.writeFileSync(setup.installCheck({ env }), '// an older check');
  assert.equal(setup.refreshBridge({ source, env }), true);
  assert.match(fs.readFileSync(setup.installedCheckPath(env), 'utf8'), /never-allow and always-ask/);
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ['nod-hook.js', 'nod-rules.js'], 'no temporary files left behind');
});

test('config: creates a private token once and keeps it', () => {
  const { env } = envFor();
  const first = config.loadConfig({ env, platform: 'win32' });
  assert.match(first.token, /^[a-f0-9]{64}$/);
  assert.equal(first.ui.position, 'bottom-right');
  const second = config.loadConfig({ env, platform: 'win32' });
  assert.equal(second.token, first.token);
  const saved = config.saveConfig({ ...second, ui: { ...second.ui, position: 'nowhere', theme: 'dark' } }, { env });
  assert.equal(saved.ui.position, config.defaultPosition());
  assert.equal(saved.ui.theme, 'dark');
  assert.equal(config.loadConfig({ env, platform: 'darwin' }).ui.theme, 'dark');
});

test('config: finished cards come after a minute of work, unless you say otherwise', () => {
  const after = (finishedAfterSec) => config.sanitize({ ui: { finishedAfterSec } }, 'win32').ui.finishedAfterSec;
  assert.deepEqual([after(undefined), after(0), after(300), after(null)], [60, 0, 300, null]);
  assert.deepEqual([after('5'), after(-1), after(1.5), after(1e9)], [60, 60, 60, 60]);
});
