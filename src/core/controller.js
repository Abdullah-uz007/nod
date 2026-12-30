'use strict';

// Keeps the requests waiting for an answer, in arrival order, and turns your clicks into
// hook responses. No Electron in here, so all of it is covered by plain Node tests.

const { EventEmitter } = require('node:events');
const { normalize } = require('./normalize');
const { buildResponse, buildCheck, buildStop, readNote, denial, ACTIONS } = require('./decisions');
const { denyMessage } = require('./rules');
const { answersTo } = require('./questions');

/** How long a new card ignores a yes or an answer, so a stray click or keypress can't give one. */
const ARM_MS = Object.freeze({ normal: 600, danger: 1200 });

/** How long a yes to a held action also covers Codex's own question about it. */
const YES_MS = 120000;

const OUTCOME_FOR = Object.freeze({ allow: 'allowed', always: 'always', deny: 'denied', answer: 'answered', defer: 'deferred' });

/** Identifies one action. Codex adds a reason, and the wish to leave its sandbox, only when it asks itself. */
function actionKey(agent, payload) {
  const { description, justification, sandbox_permissions: _sandbox, ...input } = payload.tool_input || {};
  return JSON.stringify([agent, payload.session_id, payload.turn_id, payload.cwd, payload.tool_name, input]);
}

class Controller extends EventEmitter {
  /**
   * @param {object} o
   * @param {import('./server').NodServer} o.server
   * @param {number} [o.timeoutMs]  How long the agent waits for an answer (shown as the time bar).
   * @param {{normal:number, danger:number}} [o.armMs]
   * @param {() => number} [o.now]
   * @param {{evaluate: Function, suggest?: Function, add?: Function}} [o.rules]  The user's rules (a RuleStore).
   * @param {(payload: object, onAnswered: () => void) => () => void} [o.follow]  Notices an answer
   *   given in Claude Code itself (see transcript.js).
   * @param {() => boolean} [o.stopped]  Whether you've stopped everything (see stop.js).
   */
  constructor({ server, timeoutMs = 600000, armMs = ARM_MS, now = () => Date.now(), rules = null, follow = null, stopped = () => false }) {
    super();
    this.server = server;
    this.rules = rules;
    this.follow = follow;
    this.timeoutMs = timeoutMs;
    this.armMs = armMs;
    this.now = now;
    this.stopped = stopped;
    this.queue = [];
    this.yeses = new Map();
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

  add({ id, agent, payload, receivedAt, waitMs = null, paused = false }) {
    let card = null;
    try {
      card = normalize(agent, payload, { now: receivedAt, timeoutMs: waitMs || this.timeoutMs });
    } catch {
      card = null;
    }
    if (this.stopped()) return this.refuse({ id, agent, payload, card, paused });
    if (!card) {
      // A plan, or something the card can't show: the agent asks you itself.
      this.server.respond(id, null);
      return null;
    }
    const verdict = this.check(card);
    if (payload.hook_event_name === 'PreToolUse') return this.addCheck({ id, agent, payload, card, verdict, receivedAt, paused });
    if (verdict.action !== 'deny' && this.useYes(actionKey(agent, payload))) {
      this.server.respond(id, buildResponse(agent, 'allow'));
      return null;
    }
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
    return this.enqueue({ id, agent, payload, card, receivedAt, rule: verdict.rule });
  }

  /** Everything is stopped, so this doesn't run, whatever it is. */
  refuse({ id, agent, payload, card, paused }) {
    const delivered = this.server.respond(id, buildStop(agent, payload.hook_event_name));
    if (!card) return null;
    this.emit('decided', { card, outcome: delivered ? 'denied' : 'elsewhere', by: 'stop', waitedMs: 0 });
    if (delivered && !paused) this.emit('ruled', { card: { ...card, id }, action: 'stop', rule: null });
    return null;
  }

  /**
   * The rule check (check.js) reports here before an action runs, in every mode. It has already
   * decided, so Nod only notes a block, or shows the card for an action Codex is holding.
   */
  addCheck({ id, agent, payload, card, verdict, receivedAt, paused }) {
    if (verdict.action === 'ask' && verdict.rule && agent === 'codex' && !paused) {
      return this.enqueue({ id, agent, payload, card, receivedAt, rule: verdict.rule, held: actionKey(agent, payload) });
    }
    if (verdict.action !== 'deny') {
      this.server.respond(id, null);
      return null;
    }
    this.server.respond(id, buildCheck('deny', denyMessage(verdict.rule)));
    this.emit('decided', { card, outcome: 'rule-denied', by: 'rule', rule: verdict.rule, waitedMs: 0 });
    if (!paused) this.emit('ruled', { card: { ...card, id }, action: 'deny', rule: verdict.rule });
    return null;
  }

  /**
   * Puts a card on screen. `rule` is the always-ask rule behind it, if there is one. `held` is
   * set for an action the agent is holding: it runs or it doesn't, there's no prompt to fall
   * back on.
   */
  enqueue({ id, agent, payload, card, receivedAt, rule, held = null }) {
    if (rule) {
      card.rule = { pattern: rule.pattern, note: rule.note || '', builtIn: Boolean(rule.builtIn) };
      card.alwaysAllow = null;
    } else {
      this.offerRule(card);
    }
    card.held = Boolean(held);
    const entry = { id, agent, payload, card, receivedAt, rule, held, shownAt: null, unfollow: null };
    this.queue.push(entry);
    // Codex waits for the card. Claude Code also asks in its own window, so you can answer there.
    if (agent === 'claude' && this.follow) entry.unfollow = this.follow(payload, () => this.answeredThere(id));
    this.emit('change');
    return entry;
  }

  /** Codex can ask about an action you just allowed on a rule's card. That yes counts, once. */
  useYes(key) {
    const until = this.yeses.get(key);
    this.yeses.delete(key);
    return until !== undefined && this.now() < until;
  }

  keepYes(key) {
    for (const [other, until] of this.yeses) if (this.now() >= until) this.yeses.delete(other);
    this.yeses.set(key, this.now() + YES_MS);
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

  /** You answered in Claude Code's own window. It has stopped listening, but doesn't hang up. */
  answeredThere(id) {
    this.server.respond(id, null);
    this.cancel({ id, reason: 'answered' });
  }

  /** The agent moved on (you answered there, pressed Esc, or it gave up waiting). */
  cancel({ id, reason }) {
    const index = this.queue.findIndex((entry) => entry.id === id);
    if (index === -1) return;
    const [entry] = this.queue.splice(index, 1);
    entry.unfollow?.();
    const outcome = reason === 'expired' ? 'expired' : 'elsewhere';
    this.emit('decided', {
      card: entry.card,
      // Out of time, the agent asks you itself. An action it was holding just doesn't run.
      outcome: outcome === 'expired' && entry.held ? 'denied' : outcome,
      by: outcome === 'expired' ? 'timeout' : 'agent',
      rule: entry.rule,
      waitedMs: this.now() - entry.receivedAt,
    });
    if (index === 0) this.emit('outcome', { id, outcome, ...(entry.held && { held: true }) });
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
   * Answers the card on top. Only the visible card can be answered, and only a no works before
   * it has been on screen for the arming delay.
   * @param {object[]|string} [extra]  What goes with it: your choices, when the card asks questions
   *   (see questions.js), or a note for the agent with your no.
   * @returns {{ok: true, outcome: string} | {ok: false, reason: string}}
   */
  decide(id, action, extra) {
    const entry = this.top();
    if (!entry || entry.id !== id) return { ok: false, reason: 'not-current' };
    if (!ACTIONS.includes(action)) return { ok: false, reason: 'unknown-action' };
    if (action === 'defer' && entry.held) return { ok: false, reason: 'no-defer' };
    // A question takes an answer, and nothing else does.
    const { questions } = entry.card;
    if (action !== 'defer' && (action === 'answer') !== Boolean(questions)) return { ok: false, reason: 'unknown-action' };
    if (action === 'always' && !entry.card.alwaysAllow) return { ok: false, reason: 'no-always' };
    if (action !== 'deny' && action !== 'defer') {
      if (!entry.shownAt || this.now() - entry.shownAt < this.armFor(entry)) return { ok: false, reason: 'arming' };
    }
    const answers = action === 'answer' ? answersTo(questions, extra) : null;
    if (action === 'answer' && !answers) return { ok: false, reason: 'no-answer' };
    if (action === 'always' && entry.card.private?.rule && this.rules && typeof this.rules.add === 'function') {
      try {
        this.rules.add({ ...entry.card.private.rule, source: 'card' });
      } catch {
        /* the rule couldn't be saved; the answer still goes through */
      }
    }
    const note = action === 'deny' ? readNote(entry.agent, extra) : '';
    const message = action === 'deny' ? denial(note) : undefined;
    const body = entry.held
      ? buildCheck(action, message)
      : buildResponse(entry.agent, action, {
          message,
          suggestion: entry.card.private?.suggestion || null,
          // Nothing else from the input goes back: the model could have written it in your name.
          input: answers && { questions: entry.payload.tool_input.questions, answers },
        });
    const delivered = this.server.respond(id, body);
    this.queue.shift();
    entry.unfollow?.();
    if (delivered && entry.held && action === 'allow') this.keepYes(entry.held);
    const outcome = delivered ? OUTCOME_FOR[action] : 'elsewhere';
    // What you wrote or chose only counts if the agent was still there to hear it.
    const said = delivered && { answers, note };
    this.emit('decided', { card: entry.card, outcome, by: 'you', rule: entry.rule, waitedMs: this.now() - entry.receivedAt, ...said });
    this.emit('outcome', { id, outcome });
    this.emit('change');
    return { ok: true, outcome };
  }

  /**
   * Hands every waiting request back to its agent's own prompt (used by Pause). An action the
   * agent is holding has no prompt, so without your answer it doesn't run.
   */
  releaseAll() {
    return this.answerAll('pause', ({ held }) => ({ body: null, outcome: held ? 'denied' : 'deferred', held }));
  }

  /** You stopped everything, so every waiting request gets a no. */
  stopAll() {
    this.yeses.clear();
    return this.answerAll('stop', ({ agent, payload }) => ({
      body: buildStop(agent, payload.hook_event_name),
      outcome: 'denied',
      shown: 'stopped',
    }));
  }

  /** Answers every waiting request at once. The card on top shows what happened to it. */
  answerAll(by, answerTo) {
    const entries = this.queue.splice(0);
    entries.forEach((entry, i) => {
      const { body, outcome, shown = outcome, held } = answerTo(entry);
      entry.unfollow?.();
      this.server.respond(entry.id, body);
      this.emit('decided', { card: entry.card, outcome, by, rule: entry.rule, waitedMs: this.now() - entry.receivedAt });
      if (i === 0) this.emit('outcome', { id: entry.id, outcome: shown, ...(held && { held: true }) });
    });
    if (entries.length) this.emit('change');
    return entries.length;
  }
}

module.exports = { Controller, ARM_MS, OUTCOME_FOR };
