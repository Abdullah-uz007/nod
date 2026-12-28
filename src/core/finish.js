'use strict';

// Works out what a finished card says. The hook only brings the agent's last words. The rest is
// in the chat's transcript: when you last wrote, which files have changed since, and what still
// runs. Nod reads it from the end back to your message, and keeps nothing.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { linesBack, firstLine, entryOf } = require('./lines');
const { transcriptOf } = require('./transcript');
const { AGENT_NAMES } = require('./normalize');
const { str, normPath, displayPath, baseName, isInside, looksWindows } = require('./paths');
const { redact } = require('./history');

const MAX_WORDS = 300; // characters: more than the three lines the card shows
const ENOUGH = 60; // characters: "Done." alone doesn't say much, so the card goes on reading
const MAX_NAMES = 3; // files the card names

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clip = (s, max) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** "45 s", "12 min", "1 h 5 min" */
function span(ms) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return [hours && `${hours} h`, minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(' ');
}

// ---------- the agent's words ----------

const HTML = /<\/?(?:a|b|br|code|details|div|em|i|img|kbd|p|span|strong|sub|summary|sup|u)\b[^<>]*>/gi;

/** Takes the Markdown out of a line, except inside `code`, where such characters are meant. */
function plain(line) {
  const code = [];
  return line
    .replace(/(`+) ?([^`]+?) ?\1/g, (_all, _ticks, text) => `\uE000${code.push(text) - 1}\uE001`)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(HTML, '')
    .replace(/(?<![\w/])\*\*(?=\S)|(?<=\S)\*\*(?![\w/])|~~/g, '')
    .replace(/(?<![\w*/])\*(?=[^\s*])([^*]+?)(?<=[^\s*])\*(?![\w*/])/g, '$1')
    .replace(/(?<!\w)(_{1,2})(?=[^\s_])([^_]+?)(?<=[^\s_])\1(?!\w)/g, '$2')
    .replace(/\\([\\`*_{}[\]()#+\-.!~|<>])/g, '$1')
    .replace(/\uE000(\d+)\uE001/g, (_all, i) => code[i] ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

const FENCE = /^\s*(`{3,}(?=[^`]*$)|~{3,})\s*(.*)$/;
const NOT_PROSE = /^(?:#{1,6}\s|\||(?:[-*_]\s*){3,}$|::[\w-]+\{|<!--)/; // headings, tables, lines, app commands
const ITEM = /^(?:[-*+•]|\d{1,3}[.)])\s+/;
const UNFINISHED = /[\p{L}\p{N})\]]$/u; // no full stop

/**
 * What the agent said, in a sentence or two of plain text. That's how its last message starts;
 * headings, tables and code are left out. Null if it said nothing.
 */
function gist(markdown) {
  let words = '';
  let heading = '';
  let fence = null; // what closes the code we're in
  let gap = false; // the line before was empty, or not prose
  let listing = null; // 'next' after "I changed:", 'item' inside the list
  for (const raw of str(markdown).replace(/\r/g, '').split('\n')) {
    const [, ticks, after] = FENCE.exec(raw) || [];
    if (fence) {
      if (ticks?.startsWith(fence) && !after) fence = null;
      continue;
    }
    const line = raw.trim().replace(/^(?:>\s*)+/, '');
    if (ticks || !line || NOT_PROSE.test(line)) {
      if (ticks) fence = ticks;
      if (line.startsWith('#')) heading ||= plain(line.replace(/^#+\s*/, ''));
      gap = true;
      continue;
    }
    const item = ITEM.test(line);
    const text = plain(line.replace(ITEM, ''));
    if (!text) continue;
    // A new paragraph, and the ones before say enough. A list that was announced belongs to them.
    if (gap && words.length >= ENOUGH && !(item && listing)) break;
    if (item && listing === 'item') words = `${words.replace(/[.;,]$/, '')}; ${text}`;
    else if (gap && UNFINISHED.test(words)) words += `. ${text}`;
    else words = words ? `${words} ${text}` : text;
    if (item) listing = 'item';
    else if (gap || listing !== 'item') listing = text.endsWith(':') ? 'next' : null;
    gap = false;
    if (words.length > MAX_WORDS) break;
  }
  words = (words || heading).replace(/\s*:$/, '');
  return words ? clip(redact(words), MAX_WORDS) : null;
}

// ---------- the files ----------

/** Scratch paper. It counts only when the chat itself is about a folder in there. */
const SCRATCH = /^(?:\/private)?(?:\/tmp|\/var\/tmp|\/var\/folders)\/|^[a-z]:\/(?:.*\/)?(?:appdata\/local|windows)\/temp\//i;

/** A helper can work in a copy of the project. When its work is merged, that's the same file. */
const COPY = /\/\.claude\/worktrees\/[^/]+(?=\/)/i;

/** Collects changed files. */
class ChangedFiles {
  /**
   * @param {string} cwd    The folder the chat works in.
   * @param {string[]} own  Folders where the agent keeps things for itself, like its memory.
   */
  constructor(cwd, own = []) {
    this.cwd = cwd;
    this.skip = [os.tmpdir(), ...own];
    this.files = new Map();
  }

  /**
   * @param {string} file
   * @param {'created'|'changed'|'deleted'} [how]
   * @param {number} [at]  When, because the changes don't come in order.
   */
  add(file, how = 'changed', at = 0) {
    if (typeof file !== 'string' || !file) return;
    const full = normPath(file);
    const elsewhere = !this.cwd || !isInside(file, this.cwd);
    if (elsewhere && (SCRATCH.test(full) || this.skip.some((folder) => isInside(file, folder)))) return;
    const key = (looksWindows(file) ? full.toLowerCase() : full).replace(COPY, '');
    const known = this.files.get(key) || { path: file, times: 0, made: false, gone: false, last: -1 };
    known.times += 1;
    if (how === 'created') known.made = true;
    if (at > known.last) Object.assign(known, { last: at, gone: how === 'deleted' });
    this.files.set(key, known);
  }

  /** What the card shows: how many files, and the names of those it changed most often. */
  summary() {
    // A file that came and went again isn't a change.
    const files = [...this.files.values()].filter(({ made, gone }) => !(made && gone)).sort((a, b) => b.times - a.times);
    if (!files.length) return null;
    const shown = files.slice(0, MAX_NAMES).map((file) => file.path);
    const names = shown.map(baseName);
    const name = (file, i) => {
      if (files.length === 1) return displayPath(file, this.cwd);
      const twins = names.filter((other) => other === names[i]).length > 1;
      return twins ? normPath(file).split('/').slice(-2).join('/') : names[i];
    };
    return { count: files.length, files: shown.map((file, i) => ({ name: name(file, i), path: file })) };
  }
}

// ---------- Claude Code ----------

/** You wrote this one. Tasks that end, schedules and other agents write to a chat too. */
const isYours = (entry) => entry.origin?.kind === 'human';

const EDITS = /^(?:Write|Edit|MultiEdit|NotebookEdit)$/;

/**
 * Adds the files that changed, as the entries of a transcript tell from the last to the first.
 * @param {Map<string, string>} done  The tools that worked. Going backwards, their results come first.
 */
function addClaudeFiles(files, entry, done) {
  const at = Date.parse(entry.timestamp);
  const result = isObj(entry.toolUseResult) ? entry.toolUseResult : {};
  for (const block of Array.isArray(entry.message?.content) ? entry.message.content : []) {
    if (block.type === 'tool_result' && !block.is_error) {
      done.set(block.tool_use_id, [result.type, entry.toolResultWriteKind].includes('create') ? 'created' : 'changed');
    } else if (block.type === 'tool_use' && done.has(block.id) && EDITS.test(block.name)) {
      files.add(block.input?.file_path || block.input?.notebook_path, done.get(block.id), at);
    }
  }
  const diff = result.bashEditDiff || entry.bashEditDiff; // what commands changed, noted in Git projects only
  if (!isObj(diff) || !Array.isArray(diff.changedFiles)) return;
  const has = (list, file) => Array.isArray(list) && list.includes(file);
  for (const file of diff.changedFiles) {
    files.add(file, has(diff.createdFiles, file) ? 'created' : has(diff.deletedFiles, file) ? 'deleted' : 'changed', at);
  }
}

/** Helpers have their own transcripts, in a folder next to the chat's. */
async function addHelperFiles(files, file, startedAt) {
  const folder = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
  const names = await fs.promises.readdir(folder, { recursive: true }).catch(() => []);
  for (const name of names.filter((n) => /^agent-.*\.jsonl$/.test(path.basename(n)))) {
    const helper = path.join(folder, name);
    const done = new Map();
    if ((await fs.promises.stat(helper)).mtimeMs < startedAt) continue;
    for await (const line of linesBack(helper)) {
      const entry = entryOf(line);
      if (Date.parse(entry?.timestamp) < startedAt) break;
      if (entry) addClaudeFiles(files, entry, done);
    }
  }
}

/**
 * The work Claude Code just finished, or null when there's nothing to tell: a script started it,
 * or it already goes on.
 * @param {number} since  When this chat last finished, if you've been told. If something else than
 *   you woke it up after that, this is where the work starts.
 */
async function claudeWork(file, { payload, finishedAt, since }) {
  const config = path.dirname(path.dirname(path.dirname(file)));
  const files = new ChangedFiles(payload.cwd, [path.join(config, 'projects'), path.join(config, 'plans')]);
  const begun = new Set(); // what tools returned: the ids of tasks they started are among it
  const done = new Map();
  let startedAt = null;
  let woken = null;
  let inApp = false;
  let title = null;
  let generated = null;

  for await (const line of linesBack(file)) {
    const kind = line.subarray(0, 40);
    if (kind.includes('"custom-title"')) title ??= entryOf(line)?.customTitle || null;
    else if (kind.includes('"ai-title"')) generated ??= entryOf(line)?.aiTitle || null;
    else if (startedAt === null) {
      const entry = entryOf(line);
      if (!entry) continue;
      const at = entry.type === 'user' && !entry.isSidechain ? Date.parse(entry.timestamp) : null;
      if (at > finishedAt) return null;
      if (at && at <= since) {
        if (!woken) return null;
        startedAt = woken;
        continue;
      }
      addClaudeFiles(files, entry, done);
      if (isObj(entry.toolUseResult)) Object.values(entry.toolUseResult).forEach((value) => begun.add(value));
      inApp ||= entry.entrypoint === 'claude-desktop';
      if (at) woken = at;
      if (at && isYours(entry)) startedAt = at;
    }
    // The title can be far back. It's the only thing still missing then.
    if (startedAt !== null && title) break;
  }
  if (startedAt === null) return null;
  await addHelperFiles(files, file, startedAt);
  const tasks = Array.isArray(payload.background_tasks) ? payload.background_tasks : [];
  return { startedAt, files, title: title || generated, inApp, running: tasks.filter((task) => isObj(task) && begun.has(task.id)) };
}

/** It goes on once there's a new message, whoever wrote it. */
const claudeGoesOn = (line, finishedAt) => {
  if (!line.includes('"type":"user"')) return false;
  const entry = entryOf(line);
  return entry?.type === 'user' && !entry.isSidechain && Date.parse(entry.timestamp) > finishedAt;
};

// ---------- Codex ----------

/** What starts a turn when it isn't you: a script, or something scheduled in the app. */
const AUTOMATIC = /^(?:exec$|automation_)/;

async function codexWork(file, { payload, finishedAt }) {
  const chat = entryOf(await firstLine(file))?.payload;
  if (!isObj(chat) || chat.source === 'exec' || (chat.thread_source && chat.thread_source !== 'user')) return null;
  const files = new ChangedFiles(payload.cwd);
  for await (const line of linesBack(file)) {
    if (!line.includes('"task_started"') && !line.includes('"FileChange"')) continue;
    const { type, timestamp, payload: event } = entryOf(line) || {};
    if (type !== 'event_msg' || !isObj(event)) continue;
    if (event.type === 'item_completed' && event.item?.type === 'FileChange' && event.item.status === 'completed') {
      for (const [name, change] of Object.entries(event.item.changes || {})) {
        files.add(name, { add: 'created', delete: 'deleted' }[change?.type], Date.parse(timestamp));
      }
    } else if (event.type === 'task_started') {
      const startedAt = Date.parse(timestamp);
      // Another turn started since, or this one isn't in there.
      if (event.turn_id !== payload.turn_id || !(startedAt <= finishedAt)) return null;
      if (AUTOMATIC.test(str(event.turn_attribution?.turn_trigger))) return null;
      return { startedAt, files, title: await codexTitle(file, payload.session_id), inApp: chat.originator === 'Codex Desktop', running: [] };
    }
  }
  return null;
}

/** Codex keeps its chats' names in a small file next to them. */
async function codexTitle(file, id) {
  const [home, rest] = file.split(/[\\/]sessions[\\/]/);
  if (!rest || !id) return null;
  try {
    for await (const line of linesBack(path.join(home, 'session_index.jsonl'))) {
      const entry = line.includes(id) ? entryOf(line) : null;
      if (entry?.id === id) return entry.thread_name || null;
    }
  } catch {
    /* older versions don't have it */
  }
  return null;
}

const codexGoesOn = (line, finishedAt) =>
  line.includes('"task_started"') && Date.parse(entryOf(line)?.timestamp) > finishedAt;

// ---------- the card ----------

/** Links that bring up a chat in the agent's own app. They open it and nothing else. */
const LINKS = { claude: 'claude://resume?session=', codex: 'codex://threads/' };
const APPS = { claude: 'Claude', codex: 'Codex' };
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** These always tell the agent when they're done, and it goes on then. */
const HELPERS = new Set(['subagent', 'workflow']);

/** Commands that run until somebody stops them, like a dev server. (`gh run watch` ends by itself, and /dev/null is none.) */
const STAYS =
  /^(?!\s*gh\s).*\b(?:dev(?!\/)|start(?!-sleep)|serve|server|preview|watch|up|http\.server|runserver|nodemon|uvicorn|gunicorn|vite|storybook)\b/is;

/**
 * What to know about work that just finished, or null when there's nothing to tell.
 * @param {object} o
 * @param {'claude'|'codex'} o.agent
 * @param {object} o.payload          The payload of the Stop hook, or of StopFailure.
 * @param {number} o.finishedAt
 * @param {number} [o.since]          See claudeWork.
 * @returns {Promise<{card: object, link: string|null, tookMs: number, waitsFor: 'helpers'|'task'|null} | null>}
 *   `waitsFor`: something it started still runs, and the agent will probably go on after that.
 */
async function readFinish({ agent, payload, finishedAt, since = 0 }) {
  const file = transcriptOf(payload);
  const work = file && (await (agent === 'codex' ? codexWork : claudeWork)(file, { payload, finishedAt, since }));
  if (!work) return null;
  const failed = payload.hook_event_name === 'StopFailure';
  const tookMs = Math.max(0, finishedAt - work.startedAt);
  const label = (task) => clip(redact(plain(str(task.description || task.name || task.command || task.type))), 80);
  const card = {
    agent,
    agentName: AGENT_NAMES[agent] || agent,
    kind: 'finished',
    project: payload.cwd ? baseName(payload.cwd) : null,
    cwd: str(payload.cwd) || null,
    model: str(payload.model) || null,
    title: `${failed ? 'Stopped after' : 'Finished in'} ${span(tookMs)}`,
    failed,
    chat: clip(str(work.title).trim(), 120) || null,
    words: gist(payload.last_assistant_message),
    changed: work.files.summary(),
    running: work.running.map(label),
    app: null,
    risk: { level: 'none', reasons: [] },
    receivedAt: finishedAt,
  };
  const link = work.inApp && UUID.test(str(payload.session_id)) ? LINKS[agent] + payload.session_id : null;
  if (link) card.app = APPS[agent];
  const waitsFor = work.running.some((task) => HELPERS.has(task.type))
    ? 'helpers'
    : work.running.some((task) => !STAYS.test(str(task.command)))
      ? 'task'
      : null;
  return { card, link, tookMs, waitsFor };
}

/** Whether a new line in the transcript means that a chat goes on after it had finished. */
function goesOn(agent, line, finishedAt) {
  return agent === 'codex' ? codexGoesOn(line, finishedAt) : claudeGoesOn(line, finishedAt);
}

module.exports = { readFinish, goesOn, gist, span, ChangedFiles };
