'use strict';

// Keeps the requests waiting for an answer, in arrival order, and turns your clicks into
// hook responses. No Electron in here, so all of it is covered by plain Node tests.

const { EventEmitter } = require('node:events');
const { normalize } = require('./normalize');
const { buildResponse, ACTIONS } = require('./decisions');

/** How long Allow stays disabled after a card appears, so a stray click or keypress can't approve it. */
const ARM_MS = Object.freeze({ normal: 600, danger: 1200 });

const OUTCOME_FOR = Object.freeze({ allow: 'allowed', always: 'always', deny: 'denied', defer: 'deferred' });

class Controller extends EventEmitter {
  /**
   * @param {object} o
   * @param {import('./server').NodServer} o.server
   * @param {number} [o.timeoutMs]  How long the agent waits for an answer (shown as the time bar).
   * @param {{normal:number, danger:number}} [o.armMs]
   * @param {() => number} [o.now]
   */
  constructor({ server, timeoutMs = 600000, armMs = ARM_MS, now = () => Date.now() }) {
    super();
    this.server = server;
    this.timeoutMs = timeoutMs;
    this.armMs = armMs;
    this.now = now;
    this.queue = [];
    this.onRequest = (request) => this.add(request);
    this.onCancel = (cancel) => this.cancel(cancel);
    server.on('request', this.onRequest);
    server.on('cancel', this.onCancel);
  }

  dispose() {
    this.server.off('request', this.onRequest);
    this.server.off('cancel', this.onCancel);
  }

  get size() {
    return this.queue.length;
  }

  top() {
    return this.queue[0] || null;
  }

  /** Cards as the window shows them, oldest first. The private "always" suggestion is never included. */
  cards() {
    return this.queue.map((entry) => ({ ...entry.card, id: entry.id }));
  }

  add({ id, agent, payload, receivedAt }) {
    let card = null;
    try {
      card = normalize(agent, payload, { now: receivedAt, timeoutMs: this.timeoutMs });
    } catch {
      card = null;
    }
    if (!card) {
      // Questions and plans, or something we can't show: the agent asks you itself.
      this.server.respond(id, null);
      return null;
    }
    const entry = { id, agent, card, receivedAt, shownAt: null };
    this.queue.push(entry);
    this.emit('change');
    return entry;
  }

  /** The agent hung up (you answered there, pressed Esc, or it gave up waiting). */
  cancel({ id, reason }) {
    const index = this.queue.findIndex((entry) => entry.id === id);
    if (index === -1) return;
    this.queue.splice(index, 1);
    if (index === 0) this.emit('outcome', { id, outcome: reason === 'expired' ? 'expired' : 'elsewhere' });
    this.emit('change');
  }

  /** The window reports when a card is actually on screen; arming counts from then. */
  markShown(id) {
    const top = this.top();
    if (top && top.id === id && !top.shownAt) top.shownAt = this.now();
  }

  armFor(entry) {
    return entry.card.risk.level === 'danger' ? this.armMs.danger : this.armMs.normal;
  }

  /**
   * Answers the card on top. Only the visible card can be answered, and Allow only after
   * it has been on screen for the arming delay.
   * @returns {{ok: true, outcome: string} | {ok: false, reason: string}}
   */
  decide(id, action) {
    const entry = this.top();
    if (!entry || entry.id !== id) return { ok: false, reason: 'not-current' };
    if (!ACTIONS.includes(action)) return { ok: false, reason: 'unknown-action' };
    if (action === 'always' && !entry.card.alwaysAllow) return { ok: false, reason: 'no-always' };
    if (action === 'allow' || action === 'always') {
      if (!entry.shownAt || this.now() - entry.shownAt < this.armFor(entry)) return { ok: false, reason: 'arming' };
    }
    const body = buildResponse(entry.agent, action, { suggestion: entry.card.private?.suggestion || null });
    const delivered = this.server.respond(id, body);
    this.queue.shift();
    const outcome = delivered ? OUTCOME_FOR[action] : 'elsewhere';
    this.emit('outcome', { id, outcome });
    this.emit('change');
    return { ok: true, outcome };
  }

  /** Hands every waiting request back to its agent's own prompt (used by Pause). */
  releaseAll() {
    const entries = this.queue.splice(0);
    entries.forEach((entry, i) => {
      this.server.respond(entry.id, null);
      if (i === 0) this.emit('outcome', { id: entry.id, outcome: 'deferred' });
    });
    if (entries.length) this.emit('change');
    return entries.length;
  }
}

module.exports = { Controller, ARM_MS, OUTCOME_FOR };
