'use strict';

// A local record of every permission request and who answered it: you, a rule, the agent's
// own prompt, or the timeout. It lives in ~/.nod/history.jsonl, one JSON object per line,
// and never leaves your computer. Anything that looks like a secret is masked before it's
// written. Each entry carries the hash of the one before it, so an edited or deleted entry
// shows up as a broken chain.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { nodHome } = require('./config');
const { str, displayPath } = require('./paths');

const OUTCOMES = Object.freeze(['allowed', 'always', 'denied', 'answered', 'deferred', 'elsewhere', 'expired', 'rule-allowed', 'rule-denied', 'stopped', 'resumed']);
const BY = Object.freeze(['you', 'rule', 'agent', 'timeout', 'pause', 'stop']);
const MAX_SUBJECT = 2000;
const MAX_PATHS = 20;

function historyPath(env = process.env) {
  return path.join(nodHome(env), 'history.jsonl');
}

// ---------- masking secrets ----------

const MASK = '•••';
const SECRETS = [
  // Private key blocks
  [/(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----)/g, `$1${MASK}$2`],
  // Well-known token formats
  [/\b(sk|rk|pk)-[A-Za-z0-9_-]{16,}/g, `$1-${MASK}`],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, `gh_${MASK}`],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, `github_pat_${MASK}`],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, `glpat-${MASK}`],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, `xox-${MASK}`],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, `$1${MASK}`],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, `AIza${MASK}`],
  [/\bnpm_[A-Za-z0-9]{30,}/g, `npm_${MASK}`],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, `eyJ${MASK}`],
  // Credentials in URLs: https://user:password@host
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, `$1${MASK}@`],
  // Authorization headers
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${MASK}`],
  // --password hunter2, --token=abc
  [/(--?(?:api[-_]?key|access[-_]?key|token|secret|password|passwd|pass|auth)[=\s]+)("[^"]*"|'[^']*'|[^\s"']+)/gi, `$1${MASK}`],
  // API_KEY=..., password: ..., "token": "..."
  [/((?:api[_-]?key|access[_-]?key|secret|token|passw(?:or)?d|pwd|auth[a-z_-]*)["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s"',;&]+)/gi, `$1${MASK}`],
];

/** Masks values that look like secrets. Errs on the side of masking. */
function redact(text) {
  let s = str(text);
  for (const [re, replacement] of SECRETS) s = s.replace(re, replacement);
  return s;
}

const clip = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

// ---------- entries ----------

/** What the request touched, masked and shortened, in a form the rules can work from. */
function targetOf(card) {
  const subject = (card.private && card.private.subject) || {};
  const target = {};
  if (subject.command) target.command = clip(redact(subject.command), MAX_SUBJECT);
  if (Array.isArray(subject.paths) && subject.paths.length) {
    target.paths = subject.paths.slice(0, MAX_PATHS).map((p) => displayPath(p, card.cwd));
  }
  if (subject.host) target.host = subject.host;
  if (subject.mcp) target.mcp = subject.mcp;
  return target;
}

/** What was asked, on one line. A question gets its own line, with your answer if you gave one. */
function summarize(card, target, answers) {
  if (card.questions) {
    const lines = card.questions.map(({ question }) => (answers ? `${question} → ${answers[question]}` : question));
    return clip(redact(lines.join('\n')), MAX_SUBJECT);
  }
  if (target.command) return target.command;
  if (target.paths) return target.paths.join(', ');
  if (card.detail && card.detail.type === 'url') return clip(redact(card.detail.url), MAX_SUBJECT);
  if (target.mcp) return card.via ? `${card.via}: ${target.mcp}` : target.mcp;
  if (card.detail && card.detail.type === 'text') return clip(redact(card.detail.text), 300);
  return card.toolName || card.title || '';
}

function makeEntry({ card, outcome, by, rule = null, waitedMs = 0, answers = null, note = '', now }) {
  const target = targetOf(card);
  return {
    id: crypto.randomBytes(6).toString('hex'),
    t: now,
    agent: card.agent,
    agentName: card.agentName,
    project: card.project || null,
    cwd: card.cwd || null,
    kind: card.kind,
    title: card.title,
    subject: summarize(card, target, answers),
    target,
    risk: (card.risk && card.risk.level) || 'none',
    reasons: ((card.risk && card.risk.reasons) || []).map((r) => str(r.text || r)).slice(0, 5),
    outcome: OUTCOMES.includes(outcome) ? outcome : 'elsewhere',
    by: BY.includes(by) ? by : 'you',
    rule: rule ? { id: rule.id, action: rule.action, pattern: rule.pattern, ...(rule.builtIn && { note: rule.note }) } : null,
    waitedMs: Math.max(0, Math.round(Number(waitedMs) || 0)),
    // What you told the agent with your no.
    ...(note && { note: clip(redact(note), MAX_SUBJECT) }),
  };
}

/** You stopped everything, or let agents work again. */
function switchEntry({ stopped, now }) {
  return {
    id: crypto.randomBytes(6).toString('hex'),
    t: now,
    agent: null,
    agentName: 'Nod',
    project: null,
    cwd: null,
    kind: 'switch',
    title: 'Stop everything',
    subject: stopped ? 'You stopped all agents' : 'You let agents work again',
    target: {},
    risk: 'none',
    reasons: [],
    outcome: stopped ? 'stopped' : 'resumed',
    by: 'you',
    rule: null,
    waitedMs: 0,
  };
}

// ---------- the chain ----------

const GENESIS = '0'.repeat(64);

function hashEntry(entry) {
  const { hash, ...rest } = entry;
  return crypto.createHash('sha256').update(JSON.stringify(rest)).digest('hex');
}

/**
 * Checks that each entry still matches its hash and points at the one before it.
 * The oldest kept entry is the anchor: trimming old entries is normal and doesn't break it.
 * @returns {{ok: boolean, checked: number, brokenAt: number|null}} brokenAt counts from the newest.
 */
function verifyChain(entries) {
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i];
    const intact = e.hash === hashEntry(e) && (i === 0 || e.prev === entries[i - 1].hash);
    if (!intact) return { ok: false, checked: entries.length, brokenAt: entries.length - i };
  }
  return { ok: true, checked: entries.length, brokenAt: null };
}

// ---------- exports ----------

// A cell starting with one of these could run as a formula when the CSV is opened in a
// spreadsheet. Agents choose the text in these cells, so that's never allowed.
const FORMULA = /^[=+\-@\t\r]/;

function csvCell(value) {
  let s = value == null ? '' : String(value);
  if (FORMULA.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCSV(entries) {
  const columns = ['time', 'agent', 'project', 'kind', 'title', 'request', 'risk', 'outcome', 'answered by', 'rule', 'seconds waited', 'note'];
  const rows = entries.map((e) => [
    new Date(e.t).toISOString(),
    e.agentName || e.agent,
    e.project,
    e.kind,
    e.title,
    e.subject,
    e.risk,
    e.outcome,
    e.by,
    e.rule ? e.rule.pattern : '',
    (e.waitedMs / 1000).toFixed(1),
    e.note,
  ]);
  return [columns, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function toJSON(entries) {
  return `${JSON.stringify(entries, null, 2)}\n`;
}

// ---------- the store ----------

class History {
  /**
   * @param {object} [o]
   * @param {string} [o.file]
   * @param {number} [o.maxEntries]  The newest this many entries are kept.
   * @param {boolean} [o.enabled]
   * @param {() => number} [o.now]
   */
  constructor({ file = historyPath(), maxEntries = 5000, enabled = true, now = () => Date.now() } = {}) {
    this.file = file;
    this.maxEntries = Math.max(1, maxEntries);
    this.slack = Math.max(1, Math.floor(this.maxEntries / 5));
    this.enabled = Boolean(enabled);
    this.now = now;
    this.count = null;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
  }

  /** Records a request and its answer. */
  record({ card, ...answer }) {
    return card ? this.add(() => makeEntry({ card, ...answer, now: this.now() })) : null;
  }

  /** Records that you stopped everything, or let agents work again. */
  recordSwitch(stopped) {
    return this.add(() => switchEntry({ stopped, now: this.now() }));
  }

  /** Adds an entry, unless history is turned off. Never throws: history must not break answers. */
  add(make) {
    if (!this.enabled) return null;
    try {
      const entry = make();
      if (this.lastHash === undefined) {
        const existing = this.readAll();
        this.lastHash = existing.length ? existing[existing.length - 1].hash || GENESIS : GENESIS;
      }
      entry.prev = this.lastHash;
      entry.hash = hashEntry(entry);
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
      if (this.count === null) this.count = this.readAll().length;
      else this.count += 1;
      this.lastHash = entry.hash;
      if (this.count > this.maxEntries + this.slack) this.compact();
      return entry;
    } catch {
      return null;
    }
  }

  /** Every entry, oldest first. Lines that can't be read are skipped. */
  readAll() {
    let text;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch {
      return [];
    }
    const entries = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        if (entry && typeof entry === 'object' && Number.isFinite(entry.t)) entries.push(entry);
      } catch {
        /* a damaged line: skip it */
      }
    }
    return entries;
  }

  /** The newest entries first. */
  list({ limit = 1000 } = {}) {
    return this.readAll().slice(-limit).reverse();
  }

  /** Keeps only the newest entries. */
  compact() {
    const keep = this.readAll().slice(-this.maxEntries);
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, keep.map((e) => JSON.stringify(e)).join('\n') + (keep.length ? '\n' : ''), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.count = keep.length;
  }

  clear() {
    fs.rmSync(this.file, { force: true });
    this.count = 0;
    this.lastHash = GENESIS;
  }

  /** Whether the kept entries are untouched since they were written. */
  verify() {
    return verifyChain(this.readAll());
  }

  /** Writes the history to a file, as JSON or CSV (by the file's extension). */
  exportTo(file) {
    const entries = this.list({ limit: this.maxEntries + this.slack });
    const text = /\.csv$/i.test(file) ? toCSV(entries) : toJSON(entries);
    fs.writeFileSync(file, text, { mode: 0o600 });
    return entries.length;
  }
}

module.exports = { History, historyPath, redact, toCSV, toJSON, csvCell, verifyChain, hashEntry, OUTCOMES, BY };
