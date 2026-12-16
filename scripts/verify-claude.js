#!/usr/bin/env node
'use strict';

// Live check against your installed Claude Code. It starts Nod's server on a random port,
// runs one headless `claude -p` session whose PermissionRequest hook points at it (through
// --settings, so your own settings files are untouched), and DENIES every request.
// It approves nothing. It prints the real payloads Claude Code sent and what Claude said.
//
//   node scripts/verify-claude.js
//
// It uses a small amount of your Claude usage (Haiku, a few turns).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { NodServer } = require('../src/core/server');
const { buildResponse } = require('../src/core/decisions');
const { normalize } = require('../src/core/normalize');

async function main() {
  const token = crypto.randomBytes(32).toString('hex');
  const server = new NodServer({ port: 0, token, version: 'verify' });
  const port = await server.start();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nod-verify-'));
  const settingsFile = path.join(work, 'nod-settings.json');
  fs.writeFileSync(
    settingsFile,
    JSON.stringify({
      hooks: {
        PermissionRequest: [
          {
            matcher: '*',
            hooks: [
              {
                type: 'http',
                url: `http://127.0.0.1:${port}/v1/hooks/claude`,
                headers: { Authorization: `Bearer ${token}` },
                timeout: 60,
                statusMessage: 'Waiting for your answer in Nod',
              },
            ],
          },
        ],
      },
    }),
  );

  const seen = [];
  server.on('request', ({ id, agent, payload }) => {
    seen.push(payload);
    const card = normalize(agent, payload);
    console.log(`\n--- PermissionRequest #${seen.length} (${payload.tool_name}) -> deny`);
    console.log(JSON.stringify(payload, null, 2));
    console.log('card:', card ? `${card.title} | risk=${card.risk.level} | always=${card.alwaysAllow ? card.alwaysAllow.hint : 'none'}` : 'passthrough');
    server.respond(id, buildResponse(agent, 'deny', { message: 'Denied by the Nod verification script. Stop and report what happened.' }));
  });
  server.on('cancel', (e) => console.log('cancelled:', e));

  const prompt =
    'This is an automated integration test. Use the Bash tool to run exactly this command: git init nod-verify-repo . ' +
    'If that is denied, use the Write tool to create a file named hello.txt containing the word hi. ' +
    'If both are denied, reply with the single word DENIED.';
  const args = ['-p', prompt, '--settings', settingsFile, '--model', 'haiku', '--max-turns', '4', '--output-format', 'json'];
  console.log(`Running claude in ${work} (server on port ${port})`);

  const child = spawn('claude', args, { cwd: work, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (c) => (out += c));
  child.stderr.on('data', (c) => (err += c));
  const killer = setTimeout(() => child.kill(), 180000);
  const code = await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(killer);
  await server.stop();

  console.log(`\nclaude exited with ${code}`);
  try {
    const result = JSON.parse(out);
    console.log('result:', result.result);
    console.log('permission_denials:', JSON.stringify(result.permission_denials || [], null, 2));
  } catch {
    console.log('stdout:', out.slice(0, 2000));
  }
  if (err.trim()) console.log('stderr:', err.slice(0, 2000));
  const created = fs.existsSync(path.join(work, 'hello.txt')) || fs.existsSync(path.join(work, 'nod-verify-repo'));
  console.log(`\nrequests seen: ${seen.length}; anything created on disk: ${created}`);
  process.exit(seen.length > 0 && !created ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
