'use strict';

// One set of rules for every agent:
//   deny  ("never allow"): the answer is no, with the rule's note as the reason.
//   ask   ("always ask me"): a card, even when the agent wouldn't have asked.
//   allow ("allow without asking"): only for simple, fully visible requests that Nod's risk
//         check doesn't flag.
// Never-allow and always-ask rules are checked before every action, in every mode (see
// check.js). docs/DESIGN.md ("Rules and history") spells out the guarantees;
// test/rules.test.js checks each of them.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { nodHome, writeJsonAtomic } = require('./config');
const { str, normPath, looksWindows, isInside, baseName } = require('./paths');
const { readCommand } = require('./shell');

const ACTIONS = Object.freeze(['allow', 'ask', 'deny']);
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

// Steps that only prepare a command. A suggested rule names the part that matters.
const PREPARING = new Set(['cd', 'pushd', 'echo', 'printf', 'export', 'set', 'source', 'sleep', 'mkdir', 'test', 'true', 'ls', 'pwd']);

/** Rules that stop or ask match as broadly as they can; allow rules match narrowly. */
const isBroad = (rule) => rule.action !== 'allow';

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
const HOME = os.homedir().replace(/\\/g, '/');
const withHome = (p) => p.replace(/^~(?=\/|$)/, () => HOME);

/**
 * A path relative to the project (forward slashes) when it's inside it, and in full.
 * Agents send both absolute paths and paths relative to the project.
 */
function pathForms(p, cwd) {
  const raw = withHome(normPath(p));
  if (!raw) return { rel: null, abs: null };
  const base = normPath(cwd);
  if (ABSOLUTE.test(raw)) {
    const inside = Boolean(base) && isInside(raw, base) && raw.length > base.length;
    return { abs: raw, rel: inside ? raw.slice(base.length).replace(/^\/+/, '') : null };
  }
  const abs = base ? normPath(`${base}/${raw}`) : null;
  return { rel: abs && /^\.\.(?:\/|$)/.test(raw) ? null : raw, abs };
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

const folderPattern = (pattern) => withHome(pattern.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''));

/**
 * The same for rules that stop or ask, which cover more: everything inside a folder the pattern
 * names, and files a command only names with a wildcard, like "rm .env*".
 */
function pathReached(pattern, p, cwd) {
  const wanted = folderPattern(pattern);
  const forms = formsOf(p, cwd);
  if (!wanted || !forms.length) return false;
  const re = compile(wanted, 'path', true);
  const inFolder = (form) => {
    const parts = form.split('/');
    return parts.some((_, i) => re.test(parts.slice(0, i + 1).join('/')));
  };
  if (forms.some(inFolder)) return true;
  const anywhere = !wanted.includes('/');
  if (anywhere && forms[0].split('/').some((part) => re.test(part))) return true;
  const last = baseName(forms[0]);
  if (!/[*?]/.test(last) || /^[*?]/.test(last)) return false;
  return anywhere ? compile(last, 'path', true).test(wanted) : forms.some((f) => compile(f, 'path', true).test(wanted));
}

/** Deleting or moving a folder does the same to what's in it: "rm -rf config" for config/.env. */
function folderRemoved(pattern, p, cwd) {
  const wanted = folderPattern(pattern).toLowerCase();
  const named = wanted.replace(/[*?].*$/s, '');
  const folder = named.slice(0, named.lastIndexOf('/') + 1);
  if (!folder) return false;
  const places = [folder, ...(ABSOLUTE.test(folder) || !cwd ? [] : [`${normPath(cwd)}/${folder}`.toLowerCase()])];
  return formsOf(p, cwd).some((f) => places.some((place) => place.startsWith(`${f.toLowerCase()}/`)));
}

// ---------- matching ----------

/** The rule kind a card falls under: new files count as edits. */
function ruleKindOf(card) {
  if (card.kind === 'write') return 'edit';
  return KINDS.includes(card.kind) && card.kind !== 'any' ? card.kind : null;
}

const pathsOf = (subject) => (Array.isArray(subject.paths) ? subject.paths.filter(Boolean) : []);

/** Allow rules: the whole request has to match, and nothing in it may be hidden. */
function allowMatches(rule, card, subject) {
  if (rule.kind !== ruleKindOf(card)) return false;
  switch (rule.kind) {
    case 'shell': {
      const full = normCommand(subject.command);
      return Boolean(full) && isSimpleCommand(full) && compile(rule.pattern, 'text', false).test(full);
    }
    case 'edit':
    case 'read': {
      const paths = pathsOf(subject);
      // Windows paths ignore case, like Windows itself.
      const ignoreCase = (p) => looksWindows(str(p)) || looksWindows(str(card.cwd));
      return paths.length > 0 && paths.every((p) => pathMatches(rule.pattern, p, card.cwd, ignoreCase(p)));
    }
    case 'web':
      return Boolean(subject.host) && compile(rule.pattern, 'text', true).test(subject.host);
    case 'mcp':
      return Boolean(subject.mcp) && compile(rule.pattern, 'text', true).test(subject.mcp);
    default:
      return false;
  }
}

const reached = new WeakMap();

/** Everything a request touches, also through a shell command or a tool. Worked out once. */
function reachOf(card, subject) {
  const known = reached.get(subject);
  if (known) return known;
  const full = normCommand(subject.command);
  const windows = card.cwd ? looksWindows(card.cwd) : process.platform === 'win32';
  let seen = { commands: [], changes: [], removes: [], reads: [], hosts: [], complete: !full };
  try {
    if (full) seen = readCommand(subject.command, { shell: subject.shell || '', home: HOME, windows });
  } catch {
    /* it counts as a command Nod couldn't read to the end */
  }
  const more = subject.more || { texts: [], changes: [], reads: [] };
  const kind = ruleKindOf(card);
  const hosts = [subject.host, ...seen.hosts].filter(Boolean);
  const reach = {
    // A command that couldn't be read to the end is also split the simple way.
    commands: full ? [full, ...seen.commands, ...(seen.complete ? [] : commandParts(full))] : [],
    edit: [...(kind === 'edit' ? pathsOf(subject) : []), ...seen.changes, ...more.changes],
    read: [...(kind === 'read' ? pathsOf(subject) : []), ...seen.reads, ...more.reads],
    removed: seen.removes,
    hosts: [...hosts, ...hosts.map((h) => h.replace(/:\d+$/, ''))],
    texts: more.texts,
    complete: seen.complete,
  };
  reached.set(subject, reach);
  return reach;
}

/** Never-allow and always-ask rules: any part of the request is enough. */
function broadMatches(rule, card, subject, kind = rule.kind) {
  const reach = reachOf(card, subject);
  const text = (values, pattern = rule.pattern) => {
    const re = compile(pattern, 'text', true);
    return values.some((v) => re.test(v));
  };
  switch (kind) {
    case 'shell':
      // "npm publish" also covers "npm publish --access public".
      return text(reach.commands) || (!rule.pattern.endsWith('*') && text(reach.commands, `${rule.pattern} *`));
    case 'edit':
      return (
        reach.edit.some((p) => pathReached(rule.pattern, p, card.cwd)) ||
        reach.removed.some((p) => folderRemoved(rule.pattern, p, card.cwd))
      );
    case 'read':
      return reach.read.some((p) => pathReached(rule.pattern, p, card.cwd));
    case 'web':
      return text(reach.hosts);
    case 'mcp':
      return Boolean(subject.mcp) && text([subject.mcp]);
    case 'any': {
      if (['shell', 'edit', 'read', 'web', 'mcp'].some((k) => broadMatches(rule, card, subject, k))) return true;
      // Here * also crosses folders.
      return text(reach.texts) || text([...reach.edit, ...reach.read].flatMap((p) => formsOf(p, card.cwd)));
    }
    default:
      return false;
  }
}

function matchesRule(rule, card, subject) {
  try {
    return isBroad(rule) ? broadMatches(rule, card, subject) : allowMatches(rule, card, subject);
  } catch {
    return false;
  }
}

function inProject(rule, card) {
  if (!rule.project) return true;
  return Boolean(card.cwd) && isInside(card.cwd, rule.project);
}

const UNREADABLE = Object.freeze({
  id: 'nod',
  action: 'ask',
  agent: 'any',
  kind: 'shell',
  pattern: '*',
  project: null,
  note: "Nod can't read this command to the end, so it can't tell whether your rules cover it",
  builtIn: true,
});

/** What the store answers with while rules.json is broken: it can't know what you never allow. */
const BROKEN_FILE = Object.freeze({
  ...UNREADABLE,
  kind: 'any',
  note: "Nod can't read rules.json, so it asks about everything until the file is fixed",
});

/**
 * Decides whether a request can skip the card. "ask" with a rule means the user always wants to
 * see it; "ask" without one means no rule applies.
 * @returns {{action: 'deny'|'allow'|'ask', rule: object|null}}
 */
function evaluate(rules, card) {
  if (!card || !Array.isArray(rules) || !rules.length) return { action: 'ask', rule: null };
  const subject = (card.private && card.private.subject) || {};
  const relevant = rules.filter((r) => (r.agent === 'any' || r.agent === card.agent) && inProject(r, card));
  const first = (action) => relevant.find((r) => r.action === action && matchesRule(r, card, subject));
  // 1. Never-allow rules win, then always-ask rules.
  const deny = first('deny');
  if (deny) return { action: 'deny', rule: deny };
  const ask = first('ask');
  if (ask) return { action: 'ask', rule: ask };
  // A command Nod can't read to the end could hide exactly what a rule is about.
  if (relevant.some(isBroad) && !reachOf(card, subject).complete) return { action: 'ask', rule: UNREADABLE };
  // 2. Rules never override a risk warning.
  if (!card.risk || card.risk.level !== 'none') return { action: 'ask', rule: null };
  // 3. Allow rules, for simple and fully visible requests only.
  const allow = first('allow');
  return allow ? { action: 'allow', rule: allow } : { action: 'ask', rule: null };
}

/**
 * Rules that stop or ask would mean little if an agent could quietly edit them, or unplug Nod.
 * So with at least one of them, changing the files that switch them off always asks too.
 */
function protectedRules(rules, home = nodHome()) {
  if (!rules.some(isBroad)) return rules;
  const own = [`${normPath(home)}/**`, '**/.claude/settings*.json', '**/.codex/hooks.json', '**/.codex/config.toml'];
  const note = 'Nod asks before a change that could switch your rules off';
  return [
    ...rules,
    ...own.map((pattern) => ({ id: 'nod', action: 'ask', agent: 'any', kind: 'edit', pattern, project: null, note, builtIn: true })),
  ];
}

// ---------- validation ----------

/** Checks a rule from a file, the card or the window. Returns {rule} or {error}. */
function validateRule(raw, { now = Date.now() } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'A rule must be an object' };
  const action = str(raw.action).toLowerCase();
  if (!ACTIONS.includes(action)) return { error: 'Choose "allow", "ask" or "deny"' };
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

/** The first step of a chained command that does more than prepare: the publish in "cd ui && npm publish". */
function mainPart(command) {
  const parts = commandParts(command);
  return parts.find((part) => !PREPARING.has(part.split(' ')[0].toLowerCase())) || parts[0] || command;
}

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
 * @param {'allow'|'ask'|'deny'} action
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
      const prefix = commandPrefix(action === 'allow' ? cmd : mainPart(cmd));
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
  const verb = { deny: 'Never allow', ask: 'Always ask about', allow: 'Always allow' }[rule.action];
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

const why = (rule) => (rule.note ? ` (${rule.note})` : '');

/** The reason an agent sees when a never-allow rule blocks it. */
function denyMessage(rule) {
  return `Blocked by the user's Nod rule "${rule.pattern}"${why(rule)}. The user never allows this, so don't retry it or get the same result another way. If the task needs it, stop and ask the user.`;
}

/** The reason you see in the agent's own prompt when an always-ask rule brings it up. */
function askMessage(rule) {
  return rule.builtIn ? `${rule.note}.` : `Your Nod rule "${rule.pattern}"${why(rule)} always asks you first.`;
}

/** The reason Codex sees when an always-ask rule applied and no answer came. */
function unansweredMessage(rule) {
  const asked = rule.builtIn ? `${rule.note}. Nobody answered` : `The user's Nod rule "${rule.pattern}"${why(rule)} always asks them first, and nobody answered`;
  return `Blocked: ${asked[0].toLowerCase()}${asked.slice(1)}. Nod may be closed or paused. Don't retry it or get the same result another way. Tell the user to open Nod, then ask you to try again.`;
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
    // Rules are about actions. A question does nothing by itself, so it always comes to you.
    if (card.questions) return { action: 'ask', rule: null };
    if (this.error) return { action: 'ask', rule: BROKEN_FILE };
    return evaluate(protectedRules(this.rules, path.dirname(this.file)), card);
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
  protectedRules,
  isBroad,
  validateRule,
  suggestRule,
  describeRule,
  denyMessage,
  askMessage,
  unansweredMessage,
  isSimpleCommand,
  commandParts,
  commandPrefix,
  compile,
  pathForms,
};
