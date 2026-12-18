'use strict';

// Keeps the requests waiting for an answer, in arrival order, and turns your clicks into
// hook responses. No Electron in here, so all of it is covered by plain Node tests.

const { EventEmitter } = require('node:events');
const { normalize } = require('./normalize');
const { buildResponse, ACTIONS } = require('./decisions');
const { denyMessage } = require('./rules');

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
   * @param {{evaluate: Function, suggest?: Function, add?: Function}} [o.rules]  The user's rules (a RuleStore).
   */
  constructor({ server, timeoutMs = 600000, armMs = ARM_MS, now = () => Date.now(), rules = null }) {
    super();
    this.server = server;
    this.rules = rules;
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
    const verdict = this.check(card);
    if (verdict.action === 'deny' || verdict.action === 'allow') {
      // A rule you wrote answers for you. It's still shown briefly, and kept in the history.
      const body =
        verdict.action === 'deny' ? buildResponse(agent, 'deny', { message: denyMessage(verdict.rule) }) : buildResponse(agent, 'allow');
      const delivered = this.server.respond(id, body);
      const outcome = !delivered ? 'elsewhere' : verdict.action === 'deny' ? 'rule-denied' : 'rule-allowed';
      this.emit('decided', { card, outcome, by: 'rule', rule: verdict.rule, waitedMs: 0 });
      if (delivered) this.emit('ruled', { card: { ...card, id }, action: verdict.action, rule: verdict.rule });
      return null;
    }
    this.offerRule(card);
    const entry = { id, agent, card, receivedAt, shownAt: null };
    this.queue.push(entry);
    this.emit('change');
    return entry;
  }

  /** What the user's rules say about a request. Any trouble means "ask", never an answer. */
  check(card) {
    if (!this.rules) return { action: 'ask', rule: null };
    try {
      return this.rules.evaluate(card) || { action: 'ask', rule: null };
    } catch {
      return { action: 'ask', rule: null };
    }
  }

  /** Where the agent offers no "always allow" of its own (Codex never does), offer a Nod rule. */
  offerRule(card) {
    if (card.alwaysAllow || !this.rules || typeof this.rules.suggest !== 'function') return;
    let rule = null;
    try {
      rule = this.rules.suggest(card, 'allow');
    } catch {
      rule = null;
    }
    if (!rule) return;
    card.alwaysAllow = {
      label: 'Always allow',
      hint: `Nod will allow "${rule.pattern}" in ${card.project || 'this project'} from now on`,
    };
    card.private.rule = rule;
  }

  /** The agent hung up (you answered there, pressed Esc, or it gave up waiting). */
  cancel({ id, reason }) {
    const index = this.queue.findIndex((entry) => entry.id === id);
    if (index === -1) return;
    const [entry] = this.queue.splice(index, 1);
    this.emit('decided', {
      card: entry.card,
      outcome: reason === 'expired' ? 'expired' : 'elsewhere',
      by: reason === 'expired' ? 'timeout' : 'agent',
      rule: null,
      waitedMs: this.now() - entry.receivedAt,
    });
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
    if (action === 'always' && entry.card.private?.rule && this.rules && typeof this.rules.add === 'function') {
      try {
        this.rules.add({ ...entry.card.private.rule, source: 'card' });
      } catch {
        /* the rule couldn't be saved; the answer still goes through */
      }
    }
    const body = buildResponse(entry.agent, action, { suggestion: entry.card.private?.suggestion || null });
    const delivered = this.server.respond(id, body);
    this.queue.shift();
    const outcome = delivered ? OUTCOME_FOR[action] : 'elsewhere';
    this.emit('decided', { card: entry.card, outcome, by: 'you', rule: null, waitedMs: this.now() - entry.receivedAt });
    this.emit('outcome', { id, outcome });
    this.emit('change');
    return { ok: true, outcome };
  }

  /** Hands every waiting request back to its agent's own prompt (used by Pause). */
  releaseAll() {
    const entries = this.queue.splice(0);
    entries.forEach((entry, i) => {
      this.server.respond(entry.id, null);
      this.emit('decided', { card: entry.card, outcome: 'deferred', by: 'pause', rule: null, waitedMs: this.now() - entry.receivedAt });
      if (i === 0) this.emit('outcome', { id: entry.id, outcome: 'deferred' });
    });
    if (entries.length) this.emit('change');
    return entries.length;
  }
}

module.exports = { Controller, ARM_MS, OUTCOME_FOR };
