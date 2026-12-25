'use strict';

// Builds the exact JSON each agent expects back from its hooks. From PermissionRequest, null
// means "no decision": the agent shows its own prompt instead.

const ACTIONS = Object.freeze(['allow', 'always', 'deny', 'defer']);

const DENY_MESSAGE =
  "The user denied this request from Nod. Don't retry the same action. Try a different approach, or ask the user what they'd like to do.";

function decision(fields) {
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: fields } };
}

/**
 * @param {'claude'|'codex'} agent
 * @param {'allow'|'always'|'deny'|'defer'} action
 * @param {{ suggestion?: object, message?: string }} [options]
 */
function buildResponse(agent, action, { suggestion = null, message = null } = {}) {
  switch (action) {
    case 'allow':
      return decision({ behavior: 'allow' });
    case 'always':
      // Only Claude Code accepts updatedPermissions; Codex rejects unknown fields.
      if (agent === 'claude' && suggestion) return decision({ behavior: 'allow', updatedPermissions: [suggestion] });
      return decision({ behavior: 'allow' });
    case 'deny':
      return decision({ behavior: 'deny', message: message || DENY_MESSAGE });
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

module.exports = { buildResponse, buildCheck, ACTIONS, DENY_MESSAGE };
