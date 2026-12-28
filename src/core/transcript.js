'use strict';

// Notices when you answer Claude Code's question in its own window while the card is up.
// Claude Code doesn't tell its hooks about that, but it writes the next step to the chat's
// transcript: that the action started, what came of it, or your no. So while a card waits, Nod
// follows the end of that file. It looks for this one action and keeps nothing else.

const path = require('node:path');
const { Tail, entryOf } = require('./lines');

const BACK = 4 * 1024 * 1024; // bytes: how far back it looks for the action

/**
 * The transcript a question comes from, or null. A subagent writes its own. Never one on the
 * network: only opening such a path can make Windows send your login to whoever is there.
 */
function transcriptOf({ transcript_path: file, agent_id: subagent }) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || /^[\\/]{2}/.test(file) || !file.endsWith('.jsonl')) return null;
  if (!subagent) return file;
  return /^[\w-]+$/.test(subagent) ? path.join(file.slice(0, -'.jsonl'.length), 'subagents', `agent-${subagent}.jsonl`) : null;
}

/** Hooks see what the transcript has, but with full paths, and sometimes with defaults filled in. */
function sameInput(written, seen, key = '') {
  if (written === null || typeof written !== 'object') {
    return /path$/.test(key) ? path.basename(String(written)) === path.basename(String(seen)) : written === seen;
  }
  if (seen === null || typeof seen !== 'object' || written.length !== seen.length) return false;
  return Object.entries(written).every(([name, value]) => sameInput(value, seen[name], name));
}

/**
 * Calls `onAnswered` when the question in a PermissionRequest payload was answered in Claude
 * Code itself. Returns a function that stops looking.
 */
function followAnswer(payload, onAnswered, { everyMs = 500 } = {}) {
  const file = transcriptOf(payload);
  if (!file) return () => {};
  let action = null; // the id of the action the question is about
  let before = true; // still reading what was written before the question
  let answered = false;
  const tail = new Tail(file, { back: BACK });

  const note = (line) => {
    if (!/"(?:tool_use|tool_result|call-started)"/.test(line)) return;
    const entry = entryOf(line);
    if (!entry) return;
    const blocks = Array.isArray(entry.message?.content) ? entry.message.content : [];
    for (const block of blocks) {
      const asked = block.type === 'tool_use' && block.name === payload.tool_name && sameInput(block.input, payload.tool_input);
      if (asked && (before || !action)) action = block.id;
    }
    const goesOn = entry.type === 'call-started' ? [entry.toolUseId] : blocks.map((block) => block.tool_use_id);
    if (!action || !goesOn.includes(action)) return;
    // The same action from earlier in the chat has nothing to do with this question.
    if (before) action = null;
    else answered = true;
  };

  tail.read().forEach(note);
  before = false;
  const timer = setInterval(() => {
    tail.read().forEach(note);
    if (!answered) return;
    clearInterval(timer);
    onAnswered();
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

module.exports = { followAnswer, transcriptOf };
