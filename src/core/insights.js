'use strict';

const { project } = require('./demo');
const { OUTCOMES } = require('./history');

const demoFolders = new Set([project('win32'), project('darwin')]);
const directAnswers = new Set(['allowed', 'always', 'answered', 'denied']);

function monthKey(date) {
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0');
}

function emptyMonth(date) {
  const days = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  return {
    month: monthKey(date), daily: Array(days).fill(0),
    total: 0, answered: 0, denied: 0, ruleBlocked: 0, ruleAllowed: 0,
    claude: 0, codex: 0, waitedMs: 0,
  };
}

// Return only counters and calendar dates. No agent-supplied strings cross into Settings.
function summarizeMonths(entries, now = Date.now()) {
  const current = emptyMonth(new Date(now));
  const months = new Map([[current.month, current]]);
  for (const entry of entries) {
    if (!['claude', 'codex'].includes(entry.agent) || demoFolders.has(entry.cwd)) continue;
    if (!OUTCOMES.includes(entry.outcome) || ['stopped', 'resumed'].includes(entry.outcome)) continue;
    if (!Number.isSafeInteger(entry.t) || entry.t < 0 || entry.t > now) continue;
    const date = new Date(entry.t);
    const key = monthKey(date);
    if (!months.has(key)) months.set(key, emptyMonth(date));
    const summary = months.get(key);
    summary.daily[date.getDate() - 1]++;
    summary.total++;
    summary[entry.agent]++;
    if (entry.by === 'you' && directAnswers.has(entry.outcome)) summary.answered++;
    if (entry.outcome === 'denied' && entry.by === 'you') summary.denied++;
    if (entry.outcome === 'rule-denied') summary.ruleBlocked++;
    if (entry.outcome === 'rule-allowed') summary.ruleAllowed++;
    if (Number.isSafeInteger(entry.waitedMs) && entry.waitedMs > 0) summary.waitedMs += entry.waitedMs;
  }
  return [...months.values()].sort((a, b) => b.month.localeCompare(a.month));
}

// Local calendar days, including today. Midnight boundaries can be 23 or 25 hours apart.
function summarizeWeek(entries, now = Date.now()) {
  const today = new Date(now);
  const days = Array.from({ length: 7 }, (_, index) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + index).getTime());
  const week = { daily: Array(7).fill(0), allowed: 0, denied: 0, other: 0 };
  for (const entry of entries) {
    if (!['claude', 'codex'].includes(entry.agent) || demoFolders.has(entry.cwd)) continue;
    if (!OUTCOMES.includes(entry.outcome) || ['stopped', 'resumed'].includes(entry.outcome)) continue;
    if (!Number.isSafeInteger(entry.t) || entry.t < days[0] || entry.t > now) continue;
    week.daily[days.findLastIndex(start => entry.t >= start)]++;
    if (['allowed', 'always', 'rule-allowed'].includes(entry.outcome)) week.allowed++;
    else if (['denied', 'rule-denied'].includes(entry.outcome)) week.denied++;
    else week.other++;
  }
  return week;
}

module.exports = { summarizeMonths, summarizeWeek };
