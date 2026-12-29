'use strict';

// Turns each agent's PermissionRequest payload into one "card" the widget can show.
// The renderer only ever sees cards, never raw payloads.

const { lineDiff, compact, stats, capLines, splitLines } = require('./diff');
const { parsePatch } = require('./patch');
const { assessRisk } = require('./risk');
const { str, baseName, displayPath } = require('./paths');
const { readQuestions } = require('./questions');
const { MAX_NOTE } = require('./decisions');

const AGENT_NAMES = Object.freeze({ claude: 'Claude Code', codex: 'Codex' });

const LIMITS = Object.freeze({
  command: 20000,
  json: 8000,
  text: 4000,
  summary: 400,
  previewLines: 40,
  diffLines: 400,
});

// Tools that need more than the card can give. The agent's own UI handles these.
const PASSTHROUGH = Object.freeze({
  claude: new Set(['ExitPlanMode']),
  codex: new Set(['request_user_input']),
});

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function clip(value, max) {
  const s = str(value);
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n… ${s.length - max} more characters`;
}

function oneLine(value, max = LIMITS.summary) {
  const s = str(value).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function prettyJson(value) {
  try {
    return clip(JSON.stringify(value, null, 2), LIMITS.json);
  } catch {
    return clip(str(value), LIMITS.json);
  }
}

function humanize(name) {
  return str(name)
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase();
}

function parseMcpName(toolName) {
  const parts = str(toolName).split('__');
  if (parts[0] !== 'mcp' || parts.length < 3) return null;
  return { server: parts[1], tool: parts.slice(2).join('__') };
}

function quoteArg(arg) {
  const s = str(arg);
  return /^[\w@%+=:,./\\-]+$/.test(s) ? s : `"${s.replace(/(["\\$`])/g, '\\$1')}"`;
}

/** Codex can send a command as a string or as argv like ["bash", "-lc", "npm test"]. */
function commandText(cmd) {
  if (!Array.isArray(cmd)) return { text: str(cmd), shell: 'shell' };
  const parts = cmd.map(str);
  const exe = baseName(parts[0] || '').toLowerCase().replace(/\.exe$/, '');
  const flag = parts.findIndex((p, i) => i > 0 && /^(-l?c|-command|\/c)$/i.test(p));
  const script = flag > 0 ? parts.slice(flag + 1).join(' ') : null;
  if (script !== null && ['bash', 'sh', 'zsh', 'fish', 'dash'].includes(exe)) return { text: script, shell: 'bash' };
  if (script !== null && ['powershell', 'pwsh'].includes(exe)) return { text: script, shell: 'powershell' };
  if (script !== null && exe === 'cmd') return { text: script, shell: 'cmd' };
  return { text: parts.map(quoteArg).join(' '), shell: 'shell' };
}

function commandDetail(text, shell) {
  return { type: 'command', text: clip(text, LIMITS.command), shell };
}

function diffFile(path, cwd, lines, status = 'update', movedTo = null) {
  const counts = stats(lines);
  return {
    path: str(path),
    display: displayPath(path, cwd),
    status,
    movedTo: movedTo ? str(movedTo) : null,
    movedToDisplay: movedTo ? displayPath(movedTo, cwd) : null,
    added: counts.added,
    removed: counts.removed,
    lines: capLines(lines, LIMITS.diffLines),
  };
}

function fileDetail(path, cwd, content) {
  const all = splitLines(content);
  const preview = all.slice(0, LIMITS.previewLines).map((s) => (s.length > 400 ? `${s.slice(0, 399)}…` : s));
  return {
    type: 'file',
    path: str(path),
    display: displayPath(path, cwd),
    preview,
    lineCount: all.length,
    truncated: all.length > preview.length,
  };
}

// Tool names that start with one of these read as an action already: "create_issue" -> "Create issue".
const ACTION_VERBS = new Set(
  (
    'add append approve archive assign book cancel clear click close comment commit copy create delete deploy download ' +
    'drop edit execute fetch fill find fork get grant insert install invite label list lock login merge move navigate ' +
    'open pay post publish purchase push query read rebase refund reject remove rename reply request reset restart ' +
    'revoke run save schedule search select send set share start stop submit sync take transfer trash trigger type ' +
    'uninstall unlock update upload upsert write'
  ).split(' '),
);

// Server names people write in lowercase that have a well-known spelling.
const SERVER_NAMES = {
  github: 'GitHub',
  gitlab: 'GitLab',
  bitbucket: 'Bitbucket',
  slack: 'Slack',
  linear: 'Linear',
  notion: 'Notion',
  jira: 'Jira',
  atlassian: 'Atlassian',
  figma: 'Figma',
  stripe: 'Stripe',
  sentry: 'Sentry',
  supabase: 'Supabase',
  postgres: 'Postgres',
  postgresql: 'PostgreSQL',
  mysql: 'MySQL',
  sqlite: 'SQLite',
  mongodb: 'MongoDB',
  vercel: 'Vercel',
  netlify: 'Netlify',
  cloudflare: 'Cloudflare',
  aws: 'AWS',
  gcp: 'Google Cloud',
  gmail: 'Gmail',
  playwright: 'Playwright',
  puppeteer: 'Puppeteer',
  openai: 'OpenAI',
  hubspot: 'HubSpot',
  paypal: 'PayPal',
  youtube: 'YouTube',
};

function serverLabel(server) {
  const known = SERVER_NAMES[str(server).toLowerCase()];
  if (known) return known;
  const words = humanize(server);
  return words ? words[0].toUpperCase() + words.slice(1) : str(server);
}

function actionTitle(tool) {
  const words = humanize(tool);
  if (!words) return 'Use a tool';
  return ACTION_VERBS.has(words.split(' ')[0]) ? words[0].toUpperCase() + words.slice(1) : `Use ${words}`;
}

function mcpCard(toolName, input) {
  const mcp = parseMcpName(toolName);
  return {
    kind: 'mcp',
    title: actionTitle(mcp ? mcp.tool : toolName),
    via: mcp ? serverLabel(mcp.server) : null,
    detail: { type: 'json', text: prettyJson(input) },
  };
}

function genericCard(toolName, input) {
  return {
    kind: 'other',
    title: `Use ${toolName || 'a tool'}`,
    detail: { type: 'json', text: prettyJson(input) },
  };
}

function pageCard(url, note) {
  let host = '';
  try {
    host = new URL(str(url)).host;
  } catch {
    host = '';
  }
  return { kind: 'web', title: 'Open a web page', detail: { type: 'url', url: clip(url, 2000), host, note: oneLine(note, 300) || null } };
}

function claudeCard(tool, input, cwd) {
  switch (tool) {
    case 'Bash':
    case 'Monitor':
      if (!input.command && isObj(input.ws)) return { ...pageCard(input.ws.url, input.description), title: 'Watch a web address' };
      return {
        kind: 'shell',
        title: 'Run a command',
        summary: input.description,
        detail: commandDetail(input.command, 'bash'),
      };
    case 'PowerShell':
      return {
        kind: 'shell',
        title: 'Run a command',
        summary: input.description,
        detail: commandDetail(input.command, 'powershell'),
      };
    case 'Edit': {
      const lines = compact(lineDiff(input.old_string, input.new_string));
      return {
        kind: 'edit',
        title: 'Edit a file',
        summary: input.replace_all ? 'Replaces every match in the file' : null,
        detail: { type: 'diff', files: [diffFile(input.file_path, cwd, lines)] },
      };
    }
    case 'MultiEdit': {
      const edits = Array.isArray(input.edits) ? input.edits : [];
      const lines = [];
      edits.forEach((e, i) => {
        if (i > 0) lines.push({ t: '…', s: `Edit ${i + 1} of ${edits.length}` });
        lines.push(...compact(lineDiff(e && e.old_string, e && e.new_string)));
      });
      return {
        kind: 'edit',
        title: 'Edit a file',
        summary: edits.length > 1 ? `${edits.length} changes in one file` : null,
        detail: { type: 'diff', files: [diffFile(input.file_path, cwd, lines)] },
      };
    }
    case 'Write':
      return { kind: 'write', title: 'Write a file', detail: fileDetail(input.file_path, cwd, input.content) };
    case 'NotebookEdit':
      return {
        kind: 'edit',
        title: 'Edit a notebook',
        summary: input.edit_mode ? `${humanize(input.edit_mode)} a cell` : null,
        detail: fileDetail(input.notebook_path, cwd, input.new_source),
      };
    case 'Read':
      return {
        kind: 'read',
        title: 'Read a file',
        detail: { type: 'path', path: str(input.file_path), display: displayPath(input.file_path, cwd) },
      };
    case 'Glob':
      return {
        kind: 'read',
        title: 'Find files',
        detail: { type: 'text', text: clip(input.path ? `${input.pattern}  in  ${input.path}` : input.pattern, LIMITS.text) },
      };
    case 'Grep':
      return {
        kind: 'read',
        title: 'Search in files',
        detail: { type: 'text', text: clip(input.path ? `${input.pattern}  in  ${input.path}` : input.pattern, LIMITS.text) },
      };
    case 'WebFetch':
      return pageCard(input.url, input.prompt);
    case 'WebSearch':
      return { kind: 'web', title: 'Search the web', detail: { type: 'text', text: clip(input.query, LIMITS.text) } };
    case 'Task':
    case 'Agent':
      return {
        kind: 'agent',
        title: 'Start a subagent',
        summary: input.description,
        detail: { type: 'text', text: clip(input.prompt, LIMITS.text) },
      };
    case 'AskUserQuestion': {
      const questions = readQuestions(input);
      if (!questions) return null;
      return { kind: 'question', title: questions.length === 1 ? 'Ask a question' : `Ask ${questions.length} questions`, questions };
    }
    case 'Skill':
      return { kind: 'agent', title: 'Use a skill', detail: { type: 'text', text: clip(input.skill || input.command, LIMITS.text) } };
    case 'SlashCommand':
      return { kind: 'agent', title: 'Run a slash command', detail: { type: 'text', text: clip(input.command, LIMITS.text) } };
    default:
      if (tool.startsWith('mcp__')) return mcpCard(tool, input);
      if (typeof input.command === 'string') {
        return { kind: 'shell', title: 'Run a command', summary: input.description, detail: commandDetail(input.command, 'bash') };
      }
      return genericCard(tool, input);
  }
}

function codexCard(tool, input, cwd) {
  if (tool === 'Bash' || tool === 'shell' || tool === 'exec_command' || tool === 'local_shell') {
    const { text, shell } = commandText(input.command !== undefined ? input.command : input.cmd);
    return { kind: 'shell', title: 'Run a command', summary: input.description || input.justification, detail: commandDetail(text, shell) };
  }
  if (tool === 'apply_patch' || tool === 'Edit' || tool === 'Write') {
    const patchText = typeof input.command === 'string' ? input.command : str(input.patch || input.input);
    const parsed = parsePatch(patchText);
    if (!parsed) {
      return { kind: 'edit', title: 'Change files', summary: input.description, detail: { type: 'text', text: clip(patchText, LIMITS.text) } };
    }
    const files = parsed.map((f) => diffFile(f.path, cwd, compact(f.lines), f.status, f.movedTo));
    let title = `Change ${files.length} files`;
    if (files.length === 1) {
      title = { add: 'Create a file', delete: 'Delete a file', move: 'Move a file' }[files[0].status] || 'Edit a file';
    }
    return { kind: files.length === 1 && files[0].status === 'add' ? 'write' : 'edit', title, summary: input.description, detail: { type: 'diff', files } };
  }
  if (tool.startsWith('mcp__')) return mcpCard(tool, input);
  return genericCard(tool, input);
}

// MCP tools, and tools Nod has no card for, name files in inputs such as `path` or
// `source_file`, and say in their own name whether they change them.
const FILE_INPUT = /^(?:\w+_)?(?:files?|paths?|filename|filepath|source|destination|src|dest|uri)$/i;
const CHANGING_TOOL = /write|edit|create|delete|remove|move|rename|update|append|patch|save|put|upload|copy|replace|insert/i;

function toolInputs(tool, input) {
  const texts = [];
  const files = [];
  const visit = (value, key, depth) => {
    if (texts.length >= 200 || depth > 4) return;
    if (typeof value === 'string') {
      if (value.length > 20000) return;
      texts.push(value);
      if (FILE_INPUT.test(key) && value.length <= 1000 && !value.includes('\n')) {
        files.push(value.replace(/^file:\/\/(?:\/(?=[a-z]:))?/i, ''));
      }
    } else if (Array.isArray(value)) value.forEach((v) => visit(v, key, depth + 1));
    else if (isObj(value)) for (const [k, v] of Object.entries(value)) visit(v, k, depth + 1);
  };
  visit(input, '', 0);
  return CHANGING_TOOL.test(tool) ? { texts, changes: files, reads: [] } : { texts, changes: [], reads: files };
}

/**
 * What a request touches, in full: the whole command (never the shortened text the card
 * shows), every file path, the web host and the MCP tool. Rules match against this. `more`
 * holds what only never-allow and always-ask rules look at.
 */
function subjectOf(agent, tool, input, base) {
  const subject = { command: null, shell: null, paths: null, host: null, mcp: null, more: null };
  const detail = base.detail || {};
  if (base.kind === 'shell') {
    subject.command =
      agent === 'codex' ? commandText(input.command !== undefined ? input.command : input.cmd).text : str(input.command);
    subject.shell = detail.shell || null;
  }
  if (detail.type === 'diff') {
    subject.paths = detail.files.flatMap((f) => [f.path, f.movedTo]).filter(Boolean);
  } else if (detail.type === 'file') {
    subject.paths = [detail.path].filter(Boolean);
  } else if (base.kind === 'read' || base.kind === 'edit' || base.kind === 'write') {
    const p = str(input.file_path || input.notebook_path || input.path);
    if (p) subject.paths = [p];
  }
  if (detail.type === 'url' && detail.host) subject.host = str(detail.host).toLowerCase();
  const mcp = parseMcpName(tool);
  if (mcp) {
    subject.mcp = `${mcp.server}/${mcp.tool}`;
    subject.more = toolInputs(mcp.tool, input);
  } else if (tool === 'Grep' && input.glob) {
    subject.more = { texts: [], changes: [], reads: str(input.glob).split(/[\s,]+/).filter(Boolean) };
  } else if (base.kind === 'other') {
    subject.more = toolInputs(tool, input);
  }
  return subject;
}

/** Picks the "always allow" option Claude Code itself offered, and explains it in plain words. */
function alwaysAllowFrom(suggestions) {
  if (!Array.isArray(suggestions)) return null;
  const where = {
    session: 'for the rest of this session',
    localSettings: 'in this project (just for you)',
    projectSettings: 'in this project (shared settings)',
    userSettings: 'in all your projects',
  };
  for (const s of suggestions) {
    if (!isObj(s)) continue;
    const dest = where[s.destination] || '';
    if (s.type === 'addRules' && s.behavior === 'allow' && Array.isArray(s.rules) && s.rules.length) {
      const rules = s.rules
        .filter(isObj)
        .map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : str(r.toolName)))
        .join(', ');
      return { label: 'Always allow', hint: `Allows ${rules} ${dest}`.trim(), suggestion: s };
    }
    if (s.type === 'setMode' && s.mode === 'acceptEdits') {
      return { label: 'Allow all edits', hint: `Accepts every file edit ${dest || 'for this session'}`.trim(), suggestion: s };
    }
    if (s.type === 'addDirectories' && Array.isArray(s.directories) && s.directories.length) {
      return { label: 'Always allow folder', hint: `Gives access to ${s.directories.join(', ')} ${dest}`.trim(), suggestion: s };
    }
  }
  return null;
}

/**
 * Returns a card, or null when the request should go straight back to the agent's own UI.
 * The `suggestion` used by "Always allow" stays in `card.private` and never reaches the renderer.
 */
function normalize(agent, payload, { now = Date.now(), timeoutMs = 600000 } = {}) {
  const p = isObj(payload) ? payload : {};
  const tool = str(p.tool_name);
  const input = isObj(p.tool_input) ? p.tool_input : {};
  const cwd = str(p.cwd);
  if (PASSTHROUGH[agent] && PASSTHROUGH[agent].has(tool)) return null;

  const base = agent === 'codex' ? codexCard(tool, input, cwd) : claudeCard(tool, input, cwd);
  if (!base) return null;
  const always = agent === 'claude' ? alwaysAllowFrom(p.permission_suggestions) : null;

  const card = {
    agent,
    agentName: AGENT_NAMES[agent] || agent,
    toolName: tool,
    project: cwd ? baseName(cwd) : null,
    cwd: cwd || null,
    sessionId: str(p.session_id).slice(0, 8) || null,
    model: str(p.model) || null,
    kind: base.kind,
    title: base.title,
    via: base.via || null,
    summary: base.summary ? oneLine(base.summary) : null,
    detail: base.detail || null,
    questions: base.questions || null,
    alwaysAllow: always ? { label: always.label, hint: always.hint } : null,
    receivedAt: now,
    timeoutMs,
    noteMax: MAX_NOTE[agent],
  };
  card.risk = assessRisk(card);
  Object.defineProperty(card, 'private', {
    value: { suggestion: always ? always.suggestion : null, subject: subjectOf(agent, tool, input, base) },
    enumerable: false,
  });
  return card;
}

module.exports = { normalize, commandText, alwaysAllowFrom, AGENT_NAMES, PASSTHROUGH };
