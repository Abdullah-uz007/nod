'use strict';

// Packs one of Nod's modules, and everything it needs from this folder, into a single file.
// The rule check runs from such a file in Nod's own folder: it works wherever the app lives,
// and an update replaces it in one step, so an agent never runs half of one.

const fs = require('node:fs');
const path = require('node:path');

const LOCAL = /require\('\.\/([\w-]+)'\)/g;

/**
 * @param {string} name   A module in this folder, for example "check".
 * @param {string} start  The code that runs it. `load(name)` gives a packed module's exports.
 */
function bundle(name, start) {
  const sources = new Map();
  const add = (id) => {
    if (sources.has(id)) return;
    const source = fs.readFileSync(path.join(__dirname, `${id}.js`), 'utf8').replace(/\r\n/g, '\n');
    sources.set(id, source);
    for (const [, needed] of source.matchAll(LOCAL)) add(needed);
  };
  add(name);
  const packed = [...sources].map(([id, source]) => `files['${id}'] = (module, exports, require) => {\n${source}};\n`);
  return `#!/usr/bin/env node
'use strict';

// Made by Nod from its own source (src/core/${name}.js). Nod writes this file again when it
// starts, so changes made here are lost.

const files = {};
const loaded = {};
const load = (id) => {
  if (!loaded[id]) {
    loaded[id] = { exports: {} };
    files[id](loaded[id], loaded[id].exports, (other) => (other.startsWith('./') ? load(other.slice(2)) : require(other)));
  }
  return loaded[id].exports;
};

${packed.join('\n')}
${start}
`;
}

module.exports = { bundle };
