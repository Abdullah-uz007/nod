'use strict';

// Path helpers that work the same for Windows and POSIX paths, whatever OS Nod runs on.
// Agents report paths in their own OS's format, so these never call into `path`.

function str(v) {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

function looksWindows(p) {
  return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\');
}

/** Forward slashes, no slash at the end, and "." and ".." resolved. */
function normPath(p) {
  let s = str(p).replace(/\\/g, '/');
  if (/(?:^|\/)\.{1,2}(?:\/|$)/.test(s)) s = withoutDots(s);
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s;
}

function withoutDots(s) {
  const root = (/^(?:[a-zA-Z]:\/|\/{1,2})/.exec(s) || [''])[0];
  const out = [];
  for (const part of s.slice(root.length).split('/')) {
    if (part === '' || part === '.') continue;
    const last = out[out.length - 1];
    if (part !== '..') out.push(part);
    else if (last && last !== '..' && last !== '~') out.pop();
    else if (!root) out.push(part);
  }
  return root + out.join('/') || '.';
}

function isAbsolute(p) {
  return /^([a-zA-Z]:[\\/]|[\\/]|~([\\/]|$))/.test(str(p));
}

function baseName(p) {
  const parts = str(p).split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : str(p);
}

/** True when `child` is `parent` or inside it. Relative paths count as inside. */
function isInside(child, parent) {
  const c0 = str(child);
  const p0 = str(parent);
  if (!c0 || !p0) return true;
  if (!isAbsolute(c0)) return !/^\.\.(\/|$)/.test(normPath(c0));
  if (c0.startsWith('~')) return false;
  const win = looksWindows(c0) || looksWindows(p0);
  let c = normPath(c0);
  let p = normPath(p0);
  if (win) {
    c = c.toLowerCase();
    p = p.toLowerCase();
  }
  return c === p || c.startsWith(p.endsWith('/') ? p : `${p}/`);
}

/** Shortens a path to be relative to `cwd` when it lives inside it. */
function displayPath(p, cwd) {
  const s = str(p);
  if (cwd && isAbsolute(s) && !s.startsWith('~') && isInside(s, cwd)) {
    const rel = normPath(s).slice(normPath(cwd).length).replace(/^\//, '');
    return rel || baseName(s);
  }
  return s;
}

module.exports = { str, looksWindows, normPath, isAbsolute, baseName, isInside, displayPath };
