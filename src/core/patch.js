'use strict';

// Parses Codex's apply_patch format into per-file diffs:
//
//   *** Begin Patch
//   *** Update File: src/app.js
//   @@ function main
//   -old line
//   +new line
//   *** Add File: notes.md
//   +hello
//   *** Delete File: old.txt
//   *** End Patch

function parsePatch(text) {
  const src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  const begin = src.indexOf('*** Begin Patch');
  if (begin === -1) return null;

  const lines = src.slice(begin).split('\n');
  const files = [];
  let current = null;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('*** End Patch')) break;

    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (header) {
      current = { path: header[2].trim(), status: header[1].toLowerCase(), movedTo: null, lines: [] };
      files.push(current);
      continue;
    }
    if (!current) continue;

    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (move) {
      current.movedTo = move[1].trim();
      current.status = 'move';
      continue;
    }
    if (line.startsWith('*** End of File')) continue;

    if (line.startsWith('@@')) {
      const label = line.slice(2).trim();
      if (current.lines.length || label) current.lines.push({ t: '…', s: label });
      continue;
    }

    const sign = line[0];
    if (sign === '+' || sign === '-' || sign === ' ') {
      current.lines.push({ t: sign, s: line.slice(1) });
    }
  }

  return files.length ? files : null;
}

module.exports = { parsePatch };
