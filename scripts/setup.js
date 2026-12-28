#!/usr/bin/env node
'use strict';

// Connects Claude Code and Codex to Nod from the command line.
//
//   npm run setup                     show what's connected
//   npm run setup -- claude           connect Claude Code
//   npm run setup -- codex            connect Codex
//   npm run setup -- all              connect every agent found on this machine
//   npm run setup -- claude --remove  disconnect (also: codex --remove, all --remove)

const path = require('node:path');
const brand = require('../src/core/brand');
const { loadConfig, configPath } = require('../src/core/config');
const setup = require('../src/core/setup');

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const bold = paint('1');
const dim = paint('2');
const green = paint('32');
const yellow = paint('33');
const red = paint('31');

const HOOK_SCRIPT = path.resolve(__dirname, '..', 'bridge', 'nod-hook.js');
const NODE = setup.findNode() || process.execPath;

const installBridge = () => setup.installBridge({ source: HOOK_SCRIPT });

function codexCommand(script, args) {
  const short = setup.windowsShortPath;
  return setup.codexCommand({ script: short(script), node: short(NODE), args });
}

const STATE = {
  on: green('connected'),
  partly: yellow('connected, but without finished cards: connect again'),
  outdated: yellow('needs reconnecting'),
  off: dim('not connected'),
};

function showStatus(config) {
  const found = setup.detect();
  const claude = setup.statusClaude({ port: config.port, token: config.token, timeoutSec: config.hookTimeoutSec });
  const codex = setup.statusCodex({});
  console.log(`\n${bold(brand.name)} ${dim(`· listens on 127.0.0.1:${config.port} · settings in ${configPath()}`)}\n`);
  console.log(`  Claude Code  ${found.claude ? STATE[claude] : dim('not found on this machine')}`);
  console.log(`  Codex        ${found.codex ? STATE[codex] : dim('not found on this machine')}`);
  console.log(`\n${dim('Connect with:')} npm run setup -- claude ${dim('|')} codex ${dim('|')} all\n`);
}

function reportChange(result, verb) {
  if (!result.changed) {
    console.log(`  ${dim('Already up to date:')} ${result.file}`);
    return;
  }
  console.log(`  ${green('✓')} ${verb} ${result.file}`);
  if (result.backup) console.log(`    ${dim(`backup: ${result.backup}`)}`);
}

function connectClaude(config) {
  console.log(bold('\nClaude Code'));
  const result = setup.installClaude({
    port: config.port,
    token: config.token,
    timeoutSec: config.hookTimeoutSec,
    check: setup.claudeCheck({ script: setup.installCheck(), node: NODE }),
    report: setup.claudeReport({ script: installBridge(), node: NODE }),
  });
  reportChange(result, 'Added the Nod hooks to');
  console.log(`  ${dim('Restart running Claude Code sessions to pick it up.')}`);
}

function connectCodex() {
  console.log(bold('\nCodex'));
  const result = setup.installCodex({
    command: codexCommand(installBridge()),
    checkCommand: codexCommand(setup.installCheck(), `codex ${setup.CODEX_TIMEOUT_SEC}`),
    reportCommand: codexCommand(installBridge(), 'finished codex'),
  });
  reportChange(result, 'Added the Nod hooks to');
  for (const warning of result.warnings) console.log(`  ${yellow('!')} ${warning}`);
  console.log(`  ${yellow('One more step:')} Codex runs a new hook only after you approve it.`);
  console.log(`    Codex app: Settings → Hooks (or the "Review hooks" prompt), then trust the Nod hooks.`);
  console.log(`    Codex CLI: run /hooks and trust them.`);
}

function disconnect(agent) {
  console.log(bold(`\n${agent === 'claude' ? 'Claude Code' : 'Codex'}`));
  const result = agent === 'claude' ? setup.uninstallClaude() : setup.uninstallCodex();
  if (!result.changed) console.log(`  ${dim('Nothing to remove.')}`);
  else reportChange(result, 'Removed the Nod hooks from');
}

function main(argv) {
  const args = argv.filter((a) => !a.startsWith('-'));
  const remove = argv.includes('--remove') || argv.includes('--uninstall');
  const target = (args[0] || 'status').toLowerCase();
  const config = loadConfig();
  const found = setup.detect();

  if (target === 'status') return showStatus(config);
  if (!['claude', 'codex', 'all'].includes(target)) {
    console.error(`${red('Unknown target:')} ${target}. Use claude, codex, all or status.`);
    process.exitCode = 2;
    return;
  }

  const agentsToChange = target === 'all' ? ['claude', 'codex'].filter((a) => found[a] || remove) : [target];
  if (!agentsToChange.length) {
    console.log('No supported agents were found on this machine.');
    return;
  }
  for (const agent of agentsToChange) {
    try {
      if (remove) disconnect(agent);
      else if (agent === 'claude') connectClaude(config);
      else connectCodex();
    } catch (err) {
      console.error(`  ${red('✗')} ${err.message}`);
      process.exitCode = 1;
    }
  }
  if (!remove) console.log(`\n${dim(`Start ${brand.name} with`)} npm start ${dim('and try it with')} npm run demo\n`);
  else console.log('');
}

main(process.argv.slice(2));
