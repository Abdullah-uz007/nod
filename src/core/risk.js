'use strict';

// Plain-language warnings for risky requests. These are hints, never verdicts:
// Nod doesn't block anything, it only explains and makes "Allow" wait a little longer.

const { isAbsolute, isInside } = require('./paths');

const LEVELS = { none: 0, careful: 1, danger: 2 };

// Command position: start of a line, or after a separator, pipe, or `(`.
const CMD = String.raw`(?:^|[\s;&|(])`;
// `git` plus optional global options like `-C path` or `--no-pager`.
const GIT = String.raw`\bgit(?:\s+-[Cc]\s+\S+|\s+--[\w-]+(?:=\S+)?)*\s+`;

function re(source, flags = 'i') {
  return new RegExp(source, flags);
}

// Rules in the same `group` are exclusive: only the first match in a group counts.
const SHELL_RULES = [
  {
    level: 'danger',
    reason: 'Runs a script downloaded from the internet',
    test: [
      re(String.raw`\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\n;&]*\|\s*(sudo\s+)?(sh|bash|zsh|fish|dash|python3?|perl|ruby|node|iex|invoke-expression|powershell|pwsh)\b`),
      re(String.raw`\b(iex|invoke-expression)\b[^\n;]*\b(iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring|net\.webclient)\b`),
      re(String.raw`\b(sh|bash|zsh)\b[^\n;]*(<\(|\$\()\s*(curl|wget)\b`),
    ],
  },
  {
    level: 'danger',
    reason: 'Runs hidden (encoded) code',
    test: [
      re(String.raw`\b(powershell|pwsh)(\.exe)?\b[^\n]*\s-(e|ec|enc|encodedcommand)\s+[A-Za-z0-9+/=]{16,}`),
      re(String.raw`\bbase64\s+(-d|--decode|-D)\b[^\n]*\|\s*(sh|bash|zsh|python3?)\b`),
    ],
  },
  {
    group: 'push',
    level: 'danger',
    reason: 'Force-pushes and can overwrite history',
    test: [re(String.raw`${GIT}push\b[^\n;&|]*(\s--force(?![-\w])|\s-f\b|\s\+\S)`)],
  },
  {
    group: 'push',
    level: 'careful',
    reason: 'Force-pushes (with lease)',
    test: [re(String.raw`${GIT}push\b[^\n;&|]*--force-with-lease`)],
  },
  { group: 'push', level: 'careful', reason: 'Pushes to a remote', test: [re(String.raw`${GIT}push\b`)] },
  { level: 'careful', reason: 'Throws away uncommitted changes', test: [re(String.raw`${GIT}reset\b[^\n;&|]*--hard\b`)] },
  { level: 'careful', reason: 'Deletes untracked files', test: [re(String.raw`${GIT}clean\b[^\n;&|]*\s-[a-z]*f`)] },
  {
    level: 'careful',
    reason: 'Discards local changes',
    test: [re(String.raw`${GIT}(checkout|restore)\b[^\n;&|]*\s(--\s+)?\.(?=\s|$|;|&|\|)`)],
  },
  { level: 'careful', reason: 'Deletes a branch', test: [re(String.raw`${GIT}branch\b[^\n;&|]*\s-D\b`, '')] },
  { level: 'careful', reason: 'Skips git safety hooks', test: [re(String.raw`--no-verify\b`)] },
  {
    group: 'delete',
    level: 'danger',
    reason: 'Could delete a whole folder tree',
    test: [
      (cmd) =>
        re(String.raw`${CMD}rm\s+(?:[^\n;&|]*\s)?-(?:-recursive\b|[a-zA-Z]*[rR])`).test(cmd) &&
        re(String.raw`${CMD}rm\s+[^\n;&|]*\s(\/\*?|~\/?\*?|\$HOME\/?\*?|\*|\.\.?\/?)(?=\s|$|;|&|\|)`).test(cmd),
    ],
  },
  {
    group: 'delete',
    level: 'careful',
    reason: 'Deletes files recursively',
    test: [
      re(String.raw`${CMD}rm\s+(?:[^\n;&|]*\s)?-(?:-recursive\b|[a-zA-Z]*[rR])`),
      re(String.raw`\b(remove-item|ri)\b[^\n;|]*\s-(recurse|r)\b`),
      re(String.raw`${CMD}(rd|rmdir)\s+\/s\b|${CMD}(del|erase)\s+(\/\w\s+)*\/s\b`),
    ],
  },
  {
    group: 'delete',
    level: 'careful',
    reason: 'Deletes files',
    test: [re(String.raw`${CMD}(rm|unlink|del|erase|rd|rmdir|remove-item|ri)\s`)],
  },
  {
    level: 'danger',
    reason: 'Runs with admin rights',
    test: [re(String.raw`${CMD}(sudo|doas|runas|pkexec)\s`), re(String.raw`\bstart-process\b[^\n;|]*-verb\s+runas`)],
  },
  {
    level: 'danger',
    reason: 'Writes to a disk directly',
    test: [re(String.raw`\b(mkfs(\.\w+)?|diskpart|fdisk|parted)\b|${CMD}format\s+[a-z]:|\bdd\b[^\n;&|]*\bof=\/dev\/`)],
  },
  {
    level: 'danger',
    reason: 'Shuts down or restarts the computer',
    test: [re(String.raw`${CMD}(shutdown|reboot|halt|poweroff)\b|\b(restart-computer|stop-computer)\b`)],
  },
  {
    level: 'danger',
    reason: 'Changes or deletes cloud resources',
    test: [
      re(String.raw`\bkubectl\s+delete\b|\bterraform\s+destroy\b|\bterraform\s+apply\b[^\n;&|]*-auto-approve|\bhelm\s+(uninstall|delete)\b`),
      re(String.raw`\b(aws|gcloud|az|doctl|flyctl|heroku)\b[^\n;&|]*\b(delete|destroy|terminate|remove|rm)\b`),
    ],
  },
  {
    level: 'danger',
    reason: 'Deletes database data',
    test: [re(String.raw`\b(drop\s+(table|database|schema|collection)|truncate\s+table)\b|\bdropdb\b|\.drop\(\)`)],
  },
  {
    level: 'careful',
    reason: 'Deletes every row in a table',
    test: [re(String.raw`\bdelete\s+from\s+[\w."\x60\[\]]+\s*(;|$|["'])`, 'im')],
  },
  {
    level: 'danger',
    reason: 'Touches credentials',
    test: [
      re(String.raw`(\.ssh[\/\\]|\bid_(rsa|ed25519|ecdsa)\b|\.aws[\/\\]credentials|\.npmrc\b|\.pypirc\b|\.netrc\b|\.git-credentials\b|\.docker[\/\\]config\.json|\.kube[\/\\]config|\.gnupg[\/\\])`),
    ],
  },
  {
    level: 'danger',
    reason: "Changes the agent's own permissions",
    test: [
      re(String.raw`\.claude[\/\\](settings(\.local)?\.json|hooks\b)|\.codex[\/\\](config\.toml|hooks\.json)`),
      re(String.raw`--dangerously-skip-permissions|--dangerously-bypass|\bbypassPermissions\b`),
    ],
  },
  { level: 'careful', reason: 'Touches secrets (.env)', test: [re(String.raw`(^|[\s"'=\/\\<>])\.env(\.[\w-]+)?(?=$|[\s"';|&>)])`, 'im')] },
  {
    level: 'careful',
    reason: 'Changes what runs on your computer',
    test: [
      re(String.raw`\bcrontab\b|\bschtasks\b[^\n]*\/create|\blaunchctl\s+(load|bootstrap)\b|\bsystemctl\s+(enable|start)\b|\bset-executionpolicy\b`),
      re(String.raw`\breg\s+add\b[^\n]*\\run\b`),
    ],
  },
  {
    level: 'careful',
    reason: 'Edits your shell startup file',
    test: [re(String.raw`>>?\s*["']?(~|\$HOME|%USERPROFILE%)?[\/\\]?\.(bashrc|zshrc|profile|bash_profile|zprofile)\b|\$profile\b`)],
  },
  { level: 'careful', reason: 'Lets anyone change these files', test: [re(String.raw`\bchmod\s+(-R\s+)?(0?777|a\+rwx)\b`)] },
  {
    level: 'careful',
    reason: 'Publishes a package or release',
    test: [
      re(String.raw`\b(npm|pnpm|yarn|bun)\s+publish\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bgem\s+push\b|\bgh\s+release\s+create\b|\bdotnet\s+nuget\s+push\b|\bdocker\s+push\b|\bvsce\s+publish\b`),
    ],
  },
  {
    level: 'careful',
    reason: 'Installs software on your computer',
    test: [
      re(String.raw`\b(npm|pnpm)\s+(i|install|add)\b[^\n;&|]*\s(-g|--global)\b|\byarn\s+global\s+add\b`),
      re(String.raw`${CMD}(brew|apt|apt-get|yum|dnf|pacman|choco|winget|scoop|snap)\s+(install|upgrade|remove|uninstall)\b`),
    ],
  },
  {
    level: 'careful',
    reason: 'Sends data over the internet',
    test: [
      re(String.raw`\b(curl|wget)\b[^\n;&|]*\s(-d|--data(-[\w-]+)?|-F|--form|-T|--upload-file|-X\s*(POST|PUT|PATCH|DELETE))\b`),
      re(String.raw`\b(invoke-webrequest|invoke-restmethod|iwr|irm)\b[^\n;|]*-method\s+(post|put|patch|delete)\b`),
    ],
  },
  {
    level: 'careful',
    reason: 'Stops running programs',
    test: [re(String.raw`${CMD}(kill|pkill|killall|taskkill)\b|\bstop-process\b`)],
  },
  {
    level: 'careful',
    reason: 'Prints environment variables, which can include secrets',
    test: [re(String.raw`${CMD}(printenv|env)\s*($|[;|&>])|\b(get-childitem|gci|dir|ls)\s+env:`, 'im')],
  },
];

const PATH_RULES = [
  {
    level: 'danger',
    reason: "Changes the agent's own permissions",
    re: /(^|[/\\])\.claude[/\\](settings(\.local)?\.json$|hooks([/\\]|$))|(^|[/\\])\.codex[/\\](config\.toml|hooks\.json)$/i,
  },
  {
    level: 'danger',
    reason: 'Touches credentials',
    re: /(^|[/\\])(\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker)([/\\]|$)|(^|[/\\])id_(rsa|ed25519|ecdsa)(\.pub)?$|(^|[/\\])(\.npmrc|\.pypirc|\.netrc|\.git-credentials)$/i,
  },
  {
    level: 'danger',
    reason: 'Touches system files',
    re: /^(\/etc|\/usr|\/bin|\/sbin|\/boot|\/System|\/Library)(\/|$)|^[a-z]:[/\\](windows|program files( \(x86\))?|programdata)([/\\]|$)/i,
  },
  { level: 'careful', reason: 'Touches secrets (.env)', re: /(^|[/\\])\.env(\.[\w.-]+)?$/i },
  { level: 'careful', reason: 'Changes git hooks', re: /(^|[/\\])\.git[/\\]hooks([/\\]|$)/i },
  { level: 'careful', reason: 'Changes CI workflows', re: /(^|[/\\])\.github[/\\]workflows[/\\]/i },
  {
    level: 'careful',
    reason: 'Edits your shell startup file',
    re: /(^|[/\\])(\.bashrc|\.zshrc|\.profile|\.bash_profile|\.zprofile|config\.fish|Microsoft\.PowerShell_profile\.ps1)$/i,
  },
];

const MCP_RULES = [
  { level: 'careful', reason: 'May delete data', re: /(delete|remove|drop|destroy|purge|truncate|wipe|archive)/i },
  {
    level: 'careful',
    reason: 'Acts for you outside this computer',
    re: /(send|post|publish|email|message|tweet|comment|reply|merge|deploy|transfer|pay|charge|refund|invite|share)/i,
  },
];

function matches(test, text) {
  return test.some((t) => (typeof t === 'function' ? t(text) : t.test(text)));
}

function checkShell(text, add) {
  const cmd = String(text || '');
  if (!cmd) return;
  const usedGroups = new Set();
  for (const rule of SHELL_RULES) {
    if (rule.group && usedGroups.has(rule.group)) continue;
    if (matches(rule.test, cmd)) {
      add(rule.level, rule.reason);
      if (rule.group) usedGroups.add(rule.group);
    }
  }
}

function checkPath(p, cwd, add) {
  const file = String(p || '');
  if (!file) return;
  for (const rule of PATH_RULES) if (rule.re.test(file)) add(rule.level, rule.reason);
  if ((isAbsolute(file) && cwd && !isInside(file, cwd)) || (!isAbsolute(file) && !isInside(file, cwd))) {
    add('careful', 'Outside the project folder');
  }
}

function checkUrl(url, add) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return;
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (u.protocol === 'http:' && !local) add('careful', 'Unencrypted connection (http)');
  if (u.protocol === 'file:') add('careful', 'Opens a local file');
  if (!local && (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':'))) add('careful', 'Goes to a raw IP address');
}

function checkMcp(toolName, add) {
  const name = String(toolName || '').split('__').slice(2).join('__') || String(toolName || '');
  for (const rule of MCP_RULES) if (rule.re.test(name)) add(rule.level, rule.reason);
}

function pathsOf(card) {
  const d = card.detail || {};
  const out = [];
  if (d.type === 'diff') {
    for (const f of d.files || []) {
      out.push(f.path);
      if (f.movedTo) out.push(f.movedTo);
    }
  }
  if ((d.type === 'file' || d.type === 'path') && d.path) out.push(d.path);
  return out;
}

/** Returns { level: 'none'|'careful'|'danger', reasons: [{ level, text }] }, most serious first. */
function assessRisk(card) {
  const found = new Map();
  const add = (level, reason) => {
    if (!found.has(reason) || LEVELS[level] > LEVELS[found.get(reason)]) found.set(reason, level);
  };
  const d = card.detail || {};
  if (d.type === 'command') checkShell(d.text, add);
  for (const p of pathsOf(card)) checkPath(p, card.cwd, add);
  if (d.type === 'url') checkUrl(d.url, add);
  if (card.kind === 'mcp') checkMcp(card.toolName, add);
  if (d.type === 'diff') {
    for (const f of d.files || []) if (f.status === 'delete') add('careful', 'Deletes a file');
  }
  const reasons = [...found.entries()]
    .sort((a, b) => LEVELS[b[1]] - LEVELS[a[1]])
    .map(([text, level]) => ({ level, text }));
  return { level: reasons.length ? reasons[0].level : 'none', reasons };
}

module.exports = { assessRisk, checkShell, LEVELS };
