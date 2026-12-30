'use strict';

// The switch behind "Stop everything". It's a file in Nod's folder: while it's there, the rule
// check (check.js) blocks everything an agent wants to do. So it holds in every mode, while Nod
// is closed and after a restart, until you turn it off.

const fs = require('node:fs');
const path = require('node:path');
const { AGENT_NAMES } = require('./normalize');

const ABOUT = `Nod has stopped your agents: while this file is here, everything they try to do is blocked.
To let them work again, choose "Let agents work again" in Nod's menu, or delete this file.
`;

const stopPath = (home) => path.join(home, 'stopped');

/** Only a file that's really missing means that agents can work. Any other trouble counts as a stop. */
function isStopped(home) {
  try {
    fs.statSync(stopPath(home));
    return true;
  } catch (err) {
    return !['ENOENT', 'ENOTDIR'].includes(err.code);
  }
}

/** Throws when the file can't be written or deleted: then nothing has changed, and you should know. */
function setStopped(home, stopped) {
  if (stopped) fs.writeFileSync(stopPath(home), ABOUT, { mode: 0o600 });
  else fs.rmSync(stopPath(home), { force: true });
}

/** Tells you when the file comes or goes without Nod, for example because you deleted it. */
function watchStop(home, onChange) {
  try {
    const watcher = fs.watch(home, (_event, name) => (!name || name === path.basename(stopPath(home))) && onChange());
    watcher.on('error', () => {});
    return () => watcher.close();
  } catch {
    return () => {};
  }
}

/**
 * The agents on this computer that a stop doesn't reach, or might not, in words for the label.
 * @param {{agent: string, state: string}[]} coverage  Where the rule check runs (see agents.js).
 */
function stopGaps(coverage) {
  const why = {
    waiting: "may not be: it hasn't run Nod's check yet",
    outdated: "isn't: reconnect it in Nod's menu",
    off: "isn't: it's not connected to Nod",
  };
  return coverage.filter(({ state }) => why[state]).map(({ agent, state }) => `${AGENT_NAMES[agent]} ${why[state]}`);
}

module.exports = { stopPath, isStopped, setStopped, watchStop, stopGaps };
