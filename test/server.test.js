'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { NodServer } = require('../src/core/server');
const { send, once } = require('./helpers');

const TOKEN = 'a'.repeat(64);
let server;
let port;
const auth = { Authorization: `Bearer ${TOKEN}` };

before(async () => {
  server = new NodServer({ port: 0, token: TOKEN, version: 'test', maxHoldMs: 60000, requestTimeoutMs: 300 });
  port = await server.start();
});

after(() => server.stop());

test('rejects requests without the right token', async () => {
  assert.equal((await send(port, {}).done).status, 401);
  assert.equal((await send(port, { headers: { Authorization: 'Bearer nope' } }).done).status, 401);
});

test('rejects anything that looks like a browser', async () => {
  const fromPage = await send(port, { headers: { ...auth, Origin: 'https://evil.example' } }).done;
  assert.equal(fromPage.status, 403);
  const fetchMeta = await send(port, { headers: { ...auth, 'Sec-Fetch-Site': 'cross-site' } }).done;
  assert.equal(fetchMeta.status, 403);
  const rebinding = await send(port, { headers: { ...auth, Host: `evil.example:${port}` } }).done;
  assert.equal(rebinding.status, 403);
});

test('validates the route, method, content type and body', async () => {
  assert.equal((await send(port, { path: '/v1/hooks/other', headers: auth }).done).status, 404);
  assert.equal((await send(port, { method: 'GET', path: '/v1/hooks/claude', headers: auth }).done).status, 405);
  assert.equal((await send(port, { headers: { ...auth, 'Content-Type': 'text/plain' } }).done).status, 415);
  assert.equal((await send(port, { body: '{oops', headers: auth }).done).status, 400);
  assert.equal((await send(port, { body: '[1,2]', headers: auth }).done).status, 400);
});

test('health needs the token too', async () => {
  assert.equal((await send(port, { method: 'GET', path: '/v1/health' }).done).status, 401);
  const ok = await send(port, { method: 'GET', path: '/v1/health', headers: auth }).done;
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.text).app, 'nod');
});

test('holds the request open until a decision arrives', async () => {
  const seen = once(server, 'request');
  const { done } = send(port, { body: { tool_name: 'Bash', tool_input: { command: 'ls' } }, headers: auth });
  const request = await seen;
  assert.equal(request.agent, 'claude');
  assert.equal(request.payload.tool_name, 'Bash');
  // Waiting longer than requestTimeoutMs must not cut off a held request.
  await new Promise((r) => setTimeout(r, 700));
  const answer = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'no' } } };
  assert.equal(server.respond(request.id, answer), true);
  const res = await done;
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.text), answer);
  assert.equal(server.respond(request.id, answer), false, 'a second answer is ignored');
});

test('an agent that has finished gets its answer at once', async (t) => {
  t.after(() => (server.paused = false));
  const finished = [];
  const onFinish = (finish) => finished.push(finish);
  const onRequest = () => assert.fail('there is nothing to decide');
  server.on('finish', onFinish).on('request', onRequest);
  t.after(() => server.off('finish', onFinish).off('request', onRequest));
  const stop = (agent, headers = auth) =>
    send(port, { path: `/v1/finished/${agent}`, body: { session_id: 'a', hook_event_name: 'Stop' }, headers }).done;
  for (const agent of ['claude', 'codex']) {
    const { status, text } = await stop(agent);
    assert.deepEqual([status, text], [200, ''], agent);
  }
  assert.deepEqual(finished.map((f) => [f.agent, f.payload.session_id]), [['claude', 'a'], ['codex', 'a']]);
  assert.ok(Math.abs(Date.now() - finished[0].receivedAt) < 5000);
  assert.equal((await stop('claude', {})).status, 401);
  assert.equal((await stop('someone')).status, 404);
  server.paused = true;
  assert.equal((await stop('claude')).status, 200);
  assert.equal(finished.length, 2, 'nothing while you have paused Nod');
});

test('"no decision" is an empty 200', async () => {
  const seen = once(server, 'request');
  const { done } = send(port, { path: '/v1/hooks/codex', body: { tool_name: 'Bash' }, headers: auth });
  const request = await seen;
  assert.equal(request.agent, 'codex');
  server.respond(request.id, null);
  const res = await done;
  assert.equal(res.status, 200);
  assert.equal(res.text, '');
});

test('notices when the agent hangs up first', async () => {
  const seen = once(server, 'request');
  const { req, done } = send(port, { body: { tool_name: 'Bash' }, headers: auth });
  done.catch(() => {});
  const request = await seen;
  const cancelled = once(server, 'cancel');
  req.destroy();
  const event = await cancelled;
  assert.equal(event.id, request.id);
  assert.equal(event.reason, 'closed');
  assert.equal(server.pending.size, 0);
});

test('answers at once with no decision while paused', async () => {
  server.setPaused(true);
  let fired = false;
  const listener = () => (fired = true);
  server.on('request', listener);
  const res = await send(port, { body: { tool_name: 'Bash' }, headers: auth }).done;
  server.off('request', listener);
  server.setPaused(false);
  assert.equal(res.status, 200);
  assert.equal(res.text, '');
  assert.equal(fired, false);
});

test('a stop holds while paused', async (t) => {
  server.setPaused(true);
  server.stopped = () => true;
  t.after(() => {
    server.setPaused(false);
    server.stopped = () => false;
  });
  const seen = once(server, 'request');
  const { done } = send(port, { body: { tool_name: 'Bash', hook_event_name: 'PermissionRequest' }, headers: auth });
  const { id, paused } = await seen;
  assert.equal(paused, true);
  server.respond(id, { no: true });
  assert.equal((await done).text, '{"no":true}');
});

test('what the rule check reports gets through while paused', async () => {
  server.setPaused(true);
  const seen = once(server, 'request');
  const { done } = send(port, { body: { hook_event_name: 'PreToolUse', tool_name: 'Bash' }, headers: auth });
  const request = await seen;
  server.setPaused(false);
  assert.equal(request.paused, true);
  server.respond(request.id, null);
  assert.equal((await done).status, 200);
});

test('the rule check can ask for a shorter wait', async () => {
  const seen = once(server, 'request');
  const cancelled = once(server, 'cancel');
  const res = await send(port, { path: '/v1/hooks/codex?wait=1', body: { tool_name: 'Bash' }, headers: auth }).done;
  assert.equal(res.text, '');
  assert.equal((await seen).waitMs, 1000);
  assert.equal((await cancelled).reason, 'expired');
});

test('gives up with no decision after maxHoldMs', async () => {
  const short = new NodServer({ port: 0, token: TOKEN, maxHoldMs: 150 });
  const p = await short.start();
  try {
    const cancelled = once(short, 'cancel');
    const res = await send(p, { body: { tool_name: 'Bash' }, headers: auth }).done;
    assert.equal(res.status, 200);
    assert.equal(res.text, '');
    assert.equal((await cancelled).reason, 'expired');
  } finally {
    await short.stop();
  }
});

test('reports a port that is already taken', async () => {
  const clash = new NodServer({ port, token: TOKEN });
  await assert.rejects(clash.start(), { code: 'EADDRINUSE' });
});
