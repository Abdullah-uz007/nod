'use strict';

// A small line diff (longest common subsequence) for showing edits on the card.
// Line arrays use { t, s }: t is ' ' (same), '-' (removed), '+' (added) or '…' (gap).

function splitLines(text) {
  if (text == null || text === '') return [];
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function lineDiff(oldText, newText, { maxCells = 400000 } = {}) {
  const a = splitLines(oldText);
  const b = splitLines(newText);

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const out = [];
  for (let i = 0; i < start; i++) out.push({ t: ' ', s: a[i] });

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;

  if (n * m > maxCells) {
    for (const s of midA) out.push({ t: '-', s });
    for (const s of midB) out.push({ t: '+', s });
  } else {
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        out.push({ t: ' ', s: midA[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ t: '-', s: midA[i++] });
      } else {
        out.push({ t: '+', s: midB[j++] });
      }
    }
    while (i < n) out.push({ t: '-', s: midA[i++] });
    while (j < m) out.push({ t: '+', s: midB[j++] });
  }

  for (let i = endA; i < a.length; i++) out.push({ t: ' ', s: a[i] });
  return out;
}

function gapLabel(count) {
  return `${count} unchanged line${count === 1 ? '' : 's'}`;
}

/** Keeps changed lines and `context` lines around them; folds the rest into gap markers. */
function compact(lines, context = 2) {
  const keep = new Array(lines.length).fill(false);
  lines.forEach((line, i) => {
    if (line.t === '+' || line.t === '-' || line.t === '…') {
      const from = line.t === '…' ? i : Math.max(0, i - context);
      const to = line.t === '…' ? i : Math.min(lines.length - 1, i + context);
      for (let k = from; k <= to; k++) keep[k] = true;
    }
  });
  const out = [];
  let skipped = 0;
  lines.forEach((line, i) => {
    if (!keep[i]) {
      skipped++;
      return;
    }
    if (skipped) {
      out.push({ t: '…', s: gapLabel(skipped) });
      skipped = 0;
    }
    out.push(line);
  });
  if (skipped) out.push({ t: '…', s: gapLabel(skipped) });
  return out;
}

function stats(lines) {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.t === '+') added++;
    else if (line.t === '-') removed++;
  }
  return { added, removed };
}

/** Caps a line list for display, ending with a marker that says how much was cut. */
function capLines(lines, max) {
  if (lines.length <= max) return lines;
  const rest = lines.length - max;
  return [...lines.slice(0, max), { t: '…', s: `${rest} more line${rest === 1 ? '' : 's'}` }];
}

module.exports = { splitLines, lineDiff, compact, stats, capLines };
