'use strict';

// One set of rules for every agent, checked before a card is shown:
//   deny  ("never allow"): Nod answers no at once, with the rule's note as the reason.
//   allow ("allow without asking"): only for simple, fully visible requests that Nod's risk
//         check doesn't flag.
// docs/DESIGN.md ("Rules and history") spells out the guarantees; test/rules.test.js checks
// each of them.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { nodHome, writeJsonAtomic } = require('./config');
const { str, normPath, looksWindows, isInside, baseName } = require('./paths');

const ACTIONS = Object.freeze(['allow', 'deny']);
const AGENTS = Object.freeze(['any', 'claude', 'codex']);
const KINDS = Object.freeze(['shell', 'edit', 'read', 'web', 'mcp', 'any']);
const SOURCES = Object.freeze(['card', 'history', 'panel', 'file']);
const MAX_RULES = 500;
const MAX_PATTERN = 500;
const MAX_NOTE = 200;

// Shell syntax that chains, pipes, redirects or substitutes. An allow rule never covers a
// command that contains any of it: its wildcard would otherwise swallow whatever follows.
const SHELL_SYNTAX = /&&|\|\||[;&|<>`\n\r]|\$\(/;
const CHAIN_SPLIT = /&&|\|\||[;&|\n\r]/;

// Programs that run whatever code their arguments say. A prefix rule for them would allow any
// script, so suggestions for them use the exact command.
const RUNNERS = new Set([
  'bash', 'sh', 'zsh', 'fish', 'dash', 'ksh', 'cmd', 'powershell', 'pwsh', 'wsl',
  'node', 'nodejs', 'deno', 'bun', 'python', 'python3', 'py', 'ruby', 'perl', 'php', 'lua', 'java',
  'npx', 'bunx', 'pnpx', 'uvx', 'pipx', 'sudo', 'doas', 'su', 'runas', 'env', 'xargs', 'eval', 'exec',
  'nohup', 'time', 'watch', 'ssh', 'docker', 'podman', 'kubectl', 'osascript', 'wscript', 'cscript',
  'mshta', 'rundll32', 'regsvr32', 'invoke-expression', 'iex', 'start-process', 'start',
]);

function rulesPath(env = process.env) {
  return path.join(nodHome(env), 'rules.json');
}

const normCommand = (s) => str(s).replace(/\s+/g, ' ').trim();

/** The parts of a chained command: `a && b | c` gives a, b and c. */
function commandParts(command) {
  return command.split(CHAIN_SPLIT).map(normCommand).filter(Boolean);
}

/** True when a command has no chaining, pipes, redirection or substitution. */
function isSimpleCommand(command) {
  return !SHELL_SYNTAX.test(str(command));
}

// ---------- patterns ----------

const compiled = new Map();

/**
 * Wildcard pattern to RegExp. In "text" mode `*` matches anything. In "path" mode `*` stays
 * within one folder and `**` crosses folders, like .gitignore.
 */
function compile(pattern, mode, ignoreCase) {
  const key = `${mode}:${ignoreCase ? 'i' : 's'}:${pattern}`;
  let re = compiled.get(key);
  if (re) return re;
  let src = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i];
    if (c === '*') {
      if (mode === 'path' && pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          src += '(?:.*/)?';
          i += 2;
        } else {
          src += '.*';
          i += 1;
        }
      } else {
        src += mode === 'path' ? '[^/]*' : '.*';
      }
    } else if (c === '?') {
      src += mode === 'path' ? '[^/]' : '.';
    } else {
      src += c.replace(/[.+^${}()|[\]\\/]/g, '\\$&');
    }
  }
  re = new RegExp(`^${src}$`, ignoreCase ? 'is' : 's');
  if (compiled.size > 2000) compiled.clear();
  compiled.set(key, re);
  return re;
}

const ABSOLUTE = /^(?:[a-zA-Z]:\/|\/)/;

/**
 * A path relative to the project (forward slashes) when it's inside it, and in full.
 * Agents send both absolute paths and paths relative to the project.
 */
function pathForms(p, cwd) {
  const raw = normPath(p);
  if (!raw) return { rel: null, abs: null };
  const base = normPath(cwd);
  if (ABSOLUTE.test(raw)) {
    const inside = Boolean(base) && isInside(raw, base) && raw.length > base.length;
    return { abs: raw, rel: inside ? raw.slice(base.length).replace(/^\/+/, '') : null };
  }
  const rel = raw.replace(/^\.\//, '');
  return { rel, abs: base ? `${base}/${rel}` : null };
}

const formsOf = (p, cwd) => {
  const { rel, abs } = pathForms(p, cwd);
  return [rel, abs].filter(Boolean);
};

function pathMatches(pattern, p, cwd, ignoreCase) {
  const forms = formsOf(p, cwd);
  if (!forms.length) return false;
  const re = compile(pattern, 'path', ignoreCase);
  if (forms.some((f) => re.test(f))) return true;
  // A pattern without a folder matches the file name anywhere, like .gitignore.
  return !pattern.includes('/') && re.test(baseName(forms[0]));
}

// ---------- matching ----------

/** The rule kind a card falls under: new files count as edits. */
function ruleKindOf(card) {
  if (card.kind === 'write') return 'edit';
  return KINDS.includes(card.kind) && card.kind !== 'any' ? card.kind : null;
}

function matchKind(kind, rule, card, subject) {
  const deny = rule.action === 'deny';
  switch (kind) {
    case 'shell': {
      const full = normCommand(subject.command);
      if (!full) return false;
      if (deny) {
        const re = compile(rule.pattern, 'text', true);
        return re.test(full) || commandParts(full).some((part) => re.test(part));
      }
      if (!isSimpleCommand(full)) return false;
      return compile(rule.pattern, 'text', false).test(full);
    }
    case 'edit':
    case 'read': {
      const paths = Array.isArray(subject.paths) ? subject.paths.filter(Boolean) : [];
      if (!paths.length) return false;
      // Rules of kind "any" use plain wildcards, where * also crosses folders. Windows paths
      // ignore case, like Windows itself.
      const test =
        rule.kind === 'any'
          ? (p) => formsOf(p, card.cwd).some((f) => compile(rule.pattern, 'text', true).test(f))
          : (p) => pathMatches(rule.pattern, p, card.cwd, deny || looksWindows(str(p)) || looksWindows(str(card.cwd)));
      // Never-allow if any file matches; allow only if every file does.
      return deny ? paths.some(test) : paths.every(test);
    }
    case 'web':
      return Boolean(subject.host) && compile(rule.pattern.toLowerCase(), 'text', true).test(subject.host.toLowerCase());
    case 'mcp':
      return Boolean(subject.mcp) && compile(rule.pattern, 'text', true).test(subject.mcp);
    default:
      return false;
  }
}

function matchesRule(rule, card, subject) {
  try {
    if (rule.kind === 'any') {
      return ['shell', 'edit', 'read', 'web', 'mcp'].some((kind) => matchKind(kind, rule, card, subject));
    }
    return rule.kind === ruleKindOf(card) && matchKind(rule.kind, rule, card, subject);
  } catch {
    return false;
  }
}

function inProject(rule, card) {
  if (!rule.project) return true;
  return Boolean(card.cwd) && isInside(card.cwd, rule.project);
}

/**
 * Decides whether a request can skip the card.
 * @returns {{action: 'deny'|'allow'|'ask', rule: object|null}}
 */
function evaluate(rules, card) {
  if (!card || !Array.isArray(rules) || !rules.length) return { action: 'ask', rule: null };
  const subject = (card.private && card.private.subject) || {};
  const relevant = rules.filter((r) => (r.agent === 'any' || r.agent === card.agent) && inProject(r, card));
  // 1. Never-allow rules win.
  const deny = relevant.find((r) => r.action === 'deny' && matchesRule(r, card, subject));
  if (deny) return { action: 'deny', rule: deny };
  // 2. Rules never override a risk warning.
  if (!card.risk || card.risk.level !== 'none') return { action: 'ask', rule: null };
  // 3. Allow rules, for simple and fully visible requests only (enforced in matchKind).
  const allow = relevant.find((r) => r.action === 'allow' && matchesRule(r, card, subject));
  return allow ? { action: 'allow', rule: allow } : { action: 'ask', rule: null };
}

// ---------- validation ----------

/** Checks a rule from a file, the card or the window. Returns {rule} or {error}. */
function validateRule(raw, { now = Date.now() } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'A rule must be an object' };
  const action = str(raw.action).toLowerCase();
  if (!ACTIONS.includes(action)) return { error: 'Choose "allow" or "deny"' };
  const agent = raw.agent == null || raw.agent === '' ? 'any' : str(raw.agent).toLowerCase();
  if (!AGENTS.includes(agent)) return { error: 'The agent must be "any", "claude" or "codex"' };
  let kind = str(raw.kind).toLowerCase();
  if (kind === 'write') kind = 'edit';
  if (!KINDS.includes(kind)) return { error: 'The kind must be shell, edit, read, web, mcp or any' };
  if (kind === 'any' && action === 'allow') return { error: 'An allow rule needs a specific kind' };
  const pattern = str(raw.pattern).trim();
  if (!pattern) return { error: 'The pattern is empty' };
  if (pattern.length > MAX_PATTERN) return { error: `The pattern is longer than ${MAX_PATTERN} characters` };
  if (action === 'allow') {
    if (pattern.replace(/[*?\s/.\\-]/g, '').length < 2) return { error: 'An allow rule must be specific, not just wildcards' };
    if (kind === 'shell' && SHELL_SYNTAX.test(pattern)) {
      return { error: "Allow rules can't cover chained, piped or redirected commands" };
    }
  }
  let project = null;
  if (raw.project != null && raw.project !== '') {
    project = normPath(str(raw.project));
    if (!ABSOLUTE.test(project) && !project.startsWith('//')) return { error: 'The project must be a full folder path' };
  }
  const note = str(raw.note).replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE);
  const id = /^r_[a-z0-9]{4,32}$/.test(str(raw.id)) ? raw.id : `r_${crypto.randomBytes(5).toString('hex')}`;
  const createdAt = Number.isFinite(raw.createdAt) ? raw.createdAt : now;
  const source = SOURCES.includes(raw.source) ? raw.source : 'file';
  return { rule: { id, action, agent, kind, pattern, project, note, createdAt, source } };
}

// ---------- suggestions ----------

/** The part of a command a rule should name: "npm install", or the whole command for runners. */
function commandPrefix(command) {
  const cmd = normCommand(command);
  const tokens = cmd.split(' ');
  const exe = baseName(tokens[0] || '').toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
  if (!exe) return null;
  if (RUNNERS.has(exe)) return { exact: true, text: cmd };
  const sub = tokens[1];
  return { exact: false, text: sub && /^[a-z][a-z0-9:._-]*$/i.test(sub) ? `${tokens[0]} ${sub}` : tokens[0] };
}

/**
 * A rule that would cover this request, for "Always allow" on a card or the history's quick
 * actions. Returns null when no safe rule fits (for example a chained command or a risky one).
 * @param {object} target  A card, or {agent, cwd, kind, risk, private: {subject}}
 * @param {'allow'|'deny'} action
 */
function suggestRule(target, action) {
  const subject = (target.private && target.private.subject) || {};
  const kind = ruleKindOf(target);
  const base = { action, agent: 'any', kind, project: target.cwd || null, note: '' };
  if (action === 'allow' && (!target.risk || target.risk.level !== 'none')) return null;
  switch (kind) {
    case 'shell': {
      const cmd = normCommand(subject.command);
      if (!cmd) return null;
      if (action === 'allow' && !isSimpleCommand(cmd)) return null;
      const prefix = commandPrefix(action === 'deny' ? commandParts(cmd)[0] || cmd : cmd);
      if (!prefix || /[*?]/.test(prefix.text)) return null;
      return { ...base, pattern: prefix.exact ? prefix.text : `${prefix.text}*` };
    }
    case 'edit':
    case 'read': {
      const paths = Array.isArray(subject.paths) ? subject.paths.filter(Boolean) : [];
      if (paths.length !== 1) return null;
      const { rel, abs } = pathForms(paths[0], target.cwd);
      const pattern = rel || abs;
      if (!pattern || /[*?]/.test(pattern)) return null;
      return { ...base, pattern };
    }
    case 'web':
      return subject.host ? { ...base, pattern: subject.host.toLowerCase() } : null;
    case 'mcp':
      return subject.mcp && !/[*?]/.test(subject.mcp) ? { ...base, pattern: subject.mcp } : null;
    default:
      return null;
  }
}

/** How a rule reads in plain words, for hints and the window. */
function describeRule(rule) {
  const verb = rule.action === 'deny' ? 'Never allow' : 'Always allow';
  const what = {
    shell: 'commands',
    edit: 'changes to',
    read: 'reading',
    web: 'pages on',
    mcp: 'the tool',
    any: 'anything matching',
  }[rule.kind];
  return `${verb} ${what} ${rule.pattern}`;
}

/** The reason an agent sees when a never-allow rule blocks it. */
function denyMessage(rule) {
  const why = rule.note ? ` (${rule.note})` : '';
  return `Blocked by the user's Nod rule "${rule.pattern}"${why}. The user never allows this, so don't retry it. Find another way, or ask the user.`;
}

// ---------- storage ----------

/** The rules file, kept in memory and reloaded when it's edited by hand. */
class RuleStore extends EventEmitter {
  constructor({ file = rulesPath(), now = () => Date.now() } = {}) {
    super();
    this.file = file;
    this.now = now;
    this.rules = [];
    this.problems = [];
    this.invalid = [];
    this.error = null;
    this.watcher = null;
    this.lastSaved = 0;
  }

  load() {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8').replace(/^﻿/, ''));
    } catch (err) {
      this.rules = [];
      this.problems = [];
      this.invalid = [];
      this.error = err.code === 'ENOENT' ? null : `${path.basename(this.file)} can't be read: ${err.message}`;
      return this;
    }
    const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.rules) ? raw.rules : [];
    const rules = [];
    const problems = [];
    const invalid = [];
    const ids = new Set();
    list.slice(0, MAX_RULES).forEach((item, index) => {
      const { rule, error } = validateRule(item, { now: this.now() });
      if (!rule) {
        problems.push({ index, error });
        invalid.push(item);
        return;
      }
      if (ids.has(rule.id)) rule.id = `r_${crypto.randomBytes(5).toString('hex')}`;
      ids.add(rule.id);
      rules.push(rule);
    });
    this.rules = rules;
    this.problems = problems;
    this.invalid = invalid;
    this.error = null;
    return this;
  }

  list() {
    return this.rules.map((r) => ({ ...r }));
  }

  evaluate(card) {
    return evaluate(this.rules, card);
  }

  suggest(target, action) {
    return suggestRule(target, action);
  }

  /** Adds a rule and saves. An identical rule isn't added twice. */
  add(raw) {
    if (this.error) throw new Error(`Fix ${path.basename(this.file)} first: ${this.error}`);
    const { rule, error } = validateRule(raw, { now: this.now() });
    if (!rule) throw new Error(error);
    const same = this.rules.find(
      (r) => r.action === rule.action && r.agent === rule.agent && r.kind === rule.kind && r.pattern === rule.pattern && r.project === rule.project,
    );
    if (same) return same;
    if (this.rules.length >= MAX_RULES) throw new Error(`You can have up to ${MAX_RULES} rules`);
    this.rules.push(rule);
    this.save();
    this.emit('change');
    return rule;
  }

  remove(id) {
    const before = this.rules.length;
    this.rules = this.rules.filter((r) => r.id !== id);
    if (this.rules.length === before) return false;
    this.save();
    this.emit('change');
    return true;
  }

  save() {
    // Rules that didn't validate stay in the file as written, so a typo made by hand is never
    // lost. They keep being reported until they're fixed.
    writeJsonAtomic(this.file, { version: 1, rules: [...this.rules, ...this.invalid] });
    this.lastSaved = Date.now();
  }

  /** Reloads when the file changes on disk, for people who edit it by hand. */
  watch() {
    if (this.watcher) return;
    const dir = path.dirname(this.file);
    const name = path.basename(this.file);
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      this.watcher = fs.watch(dir, (_event, changed) => {
        if (changed && changed !== name) return;
        clearTimeout(this.reloadTimer);
        this.reloadTimer = setTimeout(() => {
          if (Date.now() - this.lastSaved < 400) return;
          this.load();
          this.emit('change');
        }, 150);
      });
      this.watcher.on('error', () => {});
    } catch {
      this.watcher = null;
    }
  }

  close() {
    clearTimeout(this.reloadTimer);
    if (this.watcher) this.watcher.close();
    this.watcher = null;
  }
}

module.exports = {
  ACTIONS,
  AGENTS,
  KINDS,
  MAX_RULES,
  RuleStore,
  rulesPath,
  evaluate,
  validateRule,
  suggestRule,
  describeRule,
  denyMessage,
  isSimpleCommand,
  commandParts,
  commandPrefix,
  compile,
  pathForms,
};
