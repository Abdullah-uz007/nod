'use strict';

// Exact forms only. Never infer the effect of a pipeline, alias or extra flags.
function explainCommand(text) {
  if (typeof text !== 'string' || /[^a-zA-Z0-9_ ./-]/.test(text)) return null;
  const clean = text.trim().replace(/ +/g, ' ');
  const descriptions = new Map([
    ['git status', 'Shows changed files and the current branch.'],
    ['git status -sb', 'Lists branch and file changes in a short format.'],
    ['git diff', 'Shows unstaged changes to tracked files.'],
    ['git diff --stat', 'Summarizes unstaged changes by file.'],
    ['git diff --cached', 'Shows changes staged for the next commit.'],
    ['git log --oneline', 'Lists recent commits in a compact format.'],
    ['git fetch origin', 'Downloads updates from origin without merging them.'],
    ['git push', 'Sends local commits to the configured remote.'],
    ['npm test', 'Runs the project’s test scripts, which can execute code.'],
    ['npm start', 'Runs the project’s start scripts, which can execute code.'],
    ['npm install', 'Installs dependencies and may run package scripts.'],
    ['pwd', 'Shows the current folder.'],
    ['ls', 'Lists items in the current folder.'],
  ]);
  if (/^git push (?:-u )?origin [a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(clean)) {
    return 'Pushes the named branch or tag to origin.' +
      (clean.includes(' -u ') ? ' Also requests upstream tracking.' : '');
  }
  return descriptions.get(clean) || null;
}

function requestSound(settings, agent, kind) {
  if (settings.sound === 'off' || settings.sound === false) return 'off';
  if (kind === 'danger') return 'original';
  if (settings.focus) return 'off';
  if (kind === 'finished') return 'original';
  const choice = agent === 'claude' ? settings.claudeSound : agent === 'codex' ? settings.codexSound : null;
  return !choice || choice === 'default' ? settings.sound : choice;
}

if (typeof module !== 'undefined') module.exports = { explainCommand, requestSound };
