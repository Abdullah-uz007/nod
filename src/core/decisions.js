'use strict';

// Builds the exact JSON each agent expects back from its hooks. From PermissionRequest, null
// means "no decision": the agent shows its own prompt instead.

const ACTIONS = Object.freeze(['allow', 'always', 'deny', 'answer', 'defer']);

const DENY_MESSAGE =
  "The user denied this request from Nod. Don't retry the same action. Try a different approach, or ask the user what they'd like to do.";

// The second sentence is Claude Code's own, for a note you write in its window.
const NOTE_LEAD = 'The user denied this request from Nod. To tell you how to proceed, the user said:\n';

// The most a note can have. When Codex itself asks about a command, its model gets no more than 900
// bytes of the answer, with a hole in the middle. 600 letters fit, together with the words around
// them. (In an alphabet with more bytes per letter it's about half. The model can see the hole.)
const MAX_NOTE = Object.freeze({ claude: 4000, codex: 600 });

// While everything is stopped. The agent may read this much later, when you tell it to go on.
const STOP_MESSAGE =
  "The user stopped all agents with Nod, so this didn't run. Don't try anything else, not even another way. " +
  'Say in one sentence where you left off, then wait until the user tells you to go on. ' +
  '(Agents can work again once the user chooses "Let agents work again" in Nod\'s menu.)';

const STOP_NOTE = 'You stopped all agents with Nod.';

/** Your note with a no, or ''. It comes from the card's page, so it's checked like anything from there. */
function readNote(agent, note) {
  return typeof note === 'string' ? note.trim().slice(0, MAX_NOTE[agent]) : '';
}

/** What the agent hears with your no. A note says what to do instead. */
const denial = (note) => (note ? NOTE_LEAD + note : DENY_MESSAGE);

function decision(fields) {
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: fields } };
}

/**
 * @param {'claude'|'codex'} agent
 * @param {'allow'|'always'|'deny'|'answer'|'defer'} action
 * @param {{ suggestion?: object, message?: string, input?: object }} [options]
 */
function buildResponse(agent, action, { suggestion = null, message = null, input = null } = {}) {
  switch (action) {
    case 'allow':
      return decision({ behavior: 'allow' });
    case 'always':
      // Only Claude Code accepts updatedPermissions; Codex rejects unknown fields.
      if (agent === 'claude' && suggestion) return decision({ behavior: 'allow', updatedPermissions: [suggestion] });
      return decision({ behavior: 'allow' });
    case 'deny':
      return decision({ behavior: 'deny', message: message || DENY_MESSAGE });
    case 'answer':
      // Claude Code reads your answers from the question's own input.
      return decision({ behavior: 'allow', updatedInput: input });
    case 'defer':
      return null;
    default:
      throw new Error(`Unknown action: ${action}`);
  }
}

/**
 * The answer to the check before each action (the PreToolUse hook, see check.js).
 * @param {'allow'|'ask'|'deny'} permissionDecision  "ask" is for Claude Code only.
 */
function buildCheck(permissionDecision, permissionDecisionReason) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } };
}

/**
 * The answer to anything an agent wants while everything is stopped. Claude Code's turn ends right
 * there, as if you had pressed Esc. Codex can't be told that. Worse, it takes an answer with
 * "continue" in it for a mistake and runs the action, so it only gets the no and the message.
 * @param {'claude'|'codex'} agent
 * @param {string} hookEventName  The hook that asks: PreToolUse or PermissionRequest.
 */
function buildStop(agent, hookEventName) {
  const claude = agent === 'claude';
  if (hookEventName === 'PreToolUse') {
    return { ...buildCheck('deny', STOP_MESSAGE), ...(claude && { continue: false, stopReason: STOP_NOTE }) };
  }
  return decision({ behavior: 'deny', message: STOP_MESSAGE, ...(claude && { interrupt: true }) });
}

module.exports = { buildResponse, buildCheck, buildStop, readNote, denial, ACTIONS, DENY_MESSAGE, STOP_MESSAGE, NOTE_LEAD, MAX_NOTE };
