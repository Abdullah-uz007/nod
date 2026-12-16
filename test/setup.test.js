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
const backups = (file) => fs.readdirSync(path.dirname(file)).filter((f) => f.includes('.nod-backup-'));

test('claude: adds an HTTP hook to a fresh settings file', () => {
  const { env } = envFor();
  const res = setup.installClaude({ env, port: 46630, token: 'b'.repeat(64) });
  assert.equal(res.changed, true);
  assert.equal(res.backup, null);
  const data = read(setup.claudeSettingsPath(env));
  const handler = data.hooks.PermissionRequest[0].hooks[0];
  assert.equal(handler.type, 'http');
  assert.equal(handler.url, 'http://127.0.0.1:46630/v1/hooks/claude');
  assert.equal(handler.headers.Authorization, `Bearer ${'b'.repeat(64)}`);
  assert.equal(handler.timeout, 600);
  assert.equal(setup.statusClaude({ env, port: 46630, token: 'b'.repeat(64) }), 'on');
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
      Stop: [{ hooks: [{ type: 'command', command: 'notify.sh' }] }],
    },
  };
  fs.writeFileSync(file, JSON.stringify(mine));

  const first = setup.installClaude({ env, port: 46630, token: 'b'.repeat(64) });
  assert.equal(first.changed, true);
  assert.ok(first.backup && fs.existsSync(first.backup));
  const data = read(file);
  assert.equal(data.theme, 'dark');
  assert.deepEqual(data.permissions, mine.permissions);
  assert.deepEqual(data.hooks.Stop, mine.hooks.Stop);
  assert.equal(data.hooks.PermissionRequest.length, 2);
  assert.deepEqual(data.hooks.PermissionRequest[0], mine.hooks.PermissionRequest[0]);

  const second = setup.installClaude({ env, port: 46630, token: 'b'.repeat(64) });
  assert.equal(second.changed, false);
  assert.equal(backups(file).length, 1, 'no new backup when nothing changes');

  const moved = setup.installClaude({ env, port: 47000, token: 'b'.repeat(64) });
  assert.equal(moved.changed, true);
  assert.equal(read(file).hooks.PermissionRequest.length, 2, 'replaces rather than duplicates');

  const removed = setup.uninstallClaude({ env });
  assert.equal(removed.changed, true);
  assert.deepEqual(read(file), mine);
  assert.equal(setup.statusClaude({ env, port: 47000, token: 'b'.repeat(64) }), 'off');
});

test('claude: uninstall cleans up empty hook sections', () => {
  const { env } = envFor();
  setup.installClaude({ env, port: 46630, token: 'b'.repeat(64) });
  setup.uninstallClaude({ env });
  assert.deepEqual(read(setup.claudeSettingsPath(env)), {});
});

test('claude: refuses to touch a file it cannot parse', () => {
  const { env } = envFor();
  const file = setup.claudeSettingsPath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ "theme": "dark", }');
  assert.throws(() => setup.installClaude({ env, port: 46630, token: 'b'.repeat(64) }), { code: 'NOD_BAD_JSON' });
  assert.equal(fs.readFileSync(file, 'utf8'), '{ "theme": "dark", }');
});

test('codex: appends after your hooks and keeps their positions', () => {
  const { env } = envFor();
  const file = setup.codexHooksPath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const theirs = {
    hooks: {
      PermissionRequest: [{ matcher: '^Bash$', hooks: [{ type: 'command', command: 'policy.py', timeout: 30 }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
    },
  };
  fs.writeFileSync(file, JSON.stringify(theirs));

  const command = setup.codexCommand({ hookPath: '/opt/nod/bridge/nod-hook.js', platform: 'linux' });
  const res = setup.installCodex({ env, command });
  assert.equal(res.changed, true);
  assert.equal(res.needsTrust, true);
  let data = read(file);
  assert.deepEqual(data.hooks.PermissionRequest[0], theirs.hooks.PermissionRequest[0]);
  assert.equal(data.hooks.PermissionRequest[1].hooks[0].command, command);
  assert.equal(data.hooks.PermissionRequest[1].hooks[0].timeout, 600);
  assert.equal(setup.statusCodex({ env, command }), 'on');

  const again = setup.installCodex({ env, command });
  assert.equal(again.changed, false, 'unchanged hooks keep their Codex trust');

  const command2 = setup.codexCommand({ hookPath: '/new/place/nod-hook.js', platform: 'linux' });
  setup.installCodex({ env, command: command2 });
  data = read(file);
  assert.equal(data.hooks.PermissionRequest.length, 2, 'updates in place');
  assert.equal(data.hooks.PermissionRequest[1].hooks[0].command, command2);

  setup.uninstallCodex({ env });
  assert.deepEqual(read(file), theirs);
});

test('codex: warns when hooks are turned off', () => {
  const { env } = envFor();
  fs.mkdirSync(setup.codexDir(env), { recursive: true });
  fs.writeFileSync(setup.codexConfigPath(env), 'model = "x"\n\n[features]\nhooks = false\n');
  const res = setup.installCodex({ env, command: 'node /x/nod-hook.js codex' });
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /turned off/);
});

test('codex: command quoting for each platform', () => {
  assert.equal(
    setup.codexCommand({ hookPath: 'C:\\Program Files\\Nod\\bridge\\nod-hook.js', platform: 'win32' }),
    'node "C:\\Program Files\\Nod\\bridge\\nod-hook.js" codex',
  );
  assert.equal(
    setup.codexCommand({ hookPath: "/Users/o'neil/nod/bridge/nod-hook.js", platform: 'darwin' }),
    `node '/Users/o'\\''neil/nod/bridge/nod-hook.js' codex`,
  );
  assert.equal(
    setup.codexCommand({ hookPath: 'C:\\Nod\\nod-hook.js', node: 'C:\\Nod\\Nod.exe', runAsNode: true, platform: 'win32' }),
    'set ELECTRON_RUN_AS_NODE=1&& C:\\Nod\\Nod.exe C:\\Nod\\nod-hook.js codex',
  );
  assert.equal(
    setup.codexCommand({ hookPath: '/opt/nod/bridge/nod-hook.js', platform: 'linux' }),
    'node /opt/nod/bridge/nod-hook.js codex',
    'plain paths stay unquoted',
  );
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
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ['nod-hook.js'], 'no temporary files left behind');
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
