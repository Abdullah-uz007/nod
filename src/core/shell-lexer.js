'use strict';

// Splits a shell command into words, operators, redirections, groups and here-documents, for
// bash-like shells, PowerShell and cmd. Quotes and escapes are resolved the way the shell does
// it. Variables stay in the text as markers, so shell.js can fill in the ones it knows.
//
// Every scan here is a single pass, so odd or huge input stays quick.

const OPEN = '\u0001';
const CLOSE = '\u0002';

const ESCAPE = Object.freeze({ bash: '\\', powershell: '`', cmd: '^' });

const PLAIN = /[A-Za-z0-9_./:=+-]+/y;
const PLAIN_IN_QUOTES = /[^"\\$`%]+/y;
const HERE_DOC = /<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|(\\?)([^\s;&|<>()'"\\]+))/y;
const HERE_STRING = /@(['"])[ \t]*\r?\n/y;
const VARIABLE = /\$(?:\{([^}\n]*)\}|(\w+|[@*#?!$]))/y;
const PS_VARIABLE = /\$(?:env:(\w+)|\{(?:env:)?([^}\n]*)\}|(\w+|[$?^]))/iy;
const PS_ITEM_PROPERTY = /\.(?:FullName|Name|Path|PSPath|PSChildName)\b/iy;
const CMD_VARIABLE = /%(\w+)%/y;
const COPY_OF_STREAM = /[<>]&\s*(?:\d+|-)/y;

function at(re, text, index) {
  re.lastIndex = index;
  return re.exec(text);
}

const variable = (name) => `${OPEN}${name.toLowerCase()}${CLOSE}`;

/** `${NAME:-x}`, `${NAME%.txt}` and `${NAME[@]}` all start from NAME. */
function innerName(text) {
  const m = /^[!#]?(\w+)/.exec(text);
  return m ? m[1] : '';
}

function endOfLine(text, from) {
  const end = text.indexOf('\n', from);
  return end === -1 ? text.length : end;
}

/** Where a single-quoted string ends (the index of the closing quote). */
function endOfSingle(text, from, { escapes = false, doubled = false } = {}) {
  let i = from;
  while (i < text.length) {
    if (escapes && text[i] === '\\') i += 2;
    else if (text[i] === "'") {
      if (!doubled || text[i + 1] !== "'") return i;
      i += 2;
    } else i += 1;
  }
  return text.length;
}

function endOfBacktick(text, from) {
  let i = from;
  while (i < text.length && text[i] !== '`') i += text[i] === '\\' ? 2 : 1;
  return Math.min(i, text.length);
}

function hereDoc(m) {
  const quoted = m[2] !== undefined || m[3] !== undefined || Boolean(m[4]);
  return { tabs: m[1] === '-', end: m[2] ?? m[3] ?? m[5], quoted };
}

/** The body of a here-document that starts at `from`, and where the text goes on after it. */
function hereBody(text, from, doc) {
  const word = doc.end.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = at(new RegExp(`^${doc.tabs ? '\\t*' : ''}${word}(?=\\r?$|\\))`, 'gm'), text, from);
  if (!m) return { body: text.slice(from), next: text.length };
  return { body: text.slice(from, m.index), next: m.index + m[0].length };
}

/**
 * Where a group opened just before `from` closes: the index of its `)` or `}`, or the end of the
 * text. Quotes, comments and here-documents inside it are skipped.
 */
function closing(text, from, closer, shell) {
  const escape = ESCAPE[shell];
  const stack = [closer];
  let docs = [];
  let i = from;
  while (i < text.length) {
    const c = text[i];
    const want = stack[stack.length - 1];
    if (want === '"') {
      if (c === escape && shell !== 'cmd') i += 1;
      else if (c === '"') stack.pop();
      else if (c === '$' && text[i + 1] === '(' && shell !== 'cmd') {
        stack.push(')');
        i += 1;
      }
      i += 1;
      continue;
    }
    if (c === want) {
      stack.pop();
      if (!stack.length) return i;
    } else if (c === escape) i += 1;
    else if (c === '"') stack.push('"');
    else if (c === "'" && shell !== 'cmd') {
      i = endOfSingle(text, i + 1, { escapes: shell === 'bash' && text[i - 1] === '$', doubled: shell === 'powershell' });
    } else if (c === '`' && shell === 'bash') i = endOfBacktick(text, i + 1);
    else if (c === '(') stack.push(')');
    else if (c === '{' && shell === 'powershell') stack.push('}');
    else if (c === '@' && shell === 'powershell' && at(HERE_STRING, text, i)) {
      const end = text.indexOf(`\n${text[i + 1]}@`, i + 2);
      i = end === -1 ? text.length : end + 2;
    } else if (c === '#' && shell !== 'cmd' && /[\s;(]/.test(text[i - 1] || ' ')) i = endOfLine(text, i) - 1;
    else if (c === '<' && shell === 'bash' && text[i + 1] === '<') {
      const m = text[i + 2] === '<' ? null : at(HERE_DOC, text, i);
      if (m) docs.push(hereDoc(m));
      i += m ? m[0].length - 1 : 2;
    } else if (c === '\n' && docs.length) {
      let next = i + 1;
      for (const doc of docs) next = hereBody(text, next, doc).next;
      docs = [];
      i = next - 1;
    }
    i += 1;
  }
  return text.length;
}

const ANSI = { n: '\n', t: '\t', r: '\r', a: '', b: '', e: '', f: '', v: '' };

/** The text of a `$'...'` string. */
function ansiText(s) {
  return s.replace(/\\(?:x([0-9a-f]{1,2})|u([0-9a-f]{1,4})|([0-7]{1,3})|([\s\S]))/gi, (_, x, u, o, c) => {
    if (x || u) return String.fromCharCode(parseInt(x || u, 16));
    if (o) return String.fromCharCode(parseInt(o, 8));
    return ANSI[c] ?? c;
  });
}

/**
 * Tokens, in order:
 *   word   {v, q, subs, comma}  v: its text, q: any of it was quoted, subs: commands inside it,
 *                               comma: a PowerShell list goes on after it
 *   group  {text, name}         ( … ), a PowerShell { … }, or a bash array NAME=( … )
 *   redirect {v}                '>', '<', '<>' or '<<<'; the word after it is the target
 *   here   {text, quoted}       a here-document
 *   op     {v}                  ';', '&&', '||' or '|'
 * All of them have start and end, their place in the text.
 */
function lex(source, shell) {
  const text = source.replace(/[\u0001\u0002]/g, '');
  const n = text.length;
  const escape = ESCAPE[shell];
  const tokens = [];
  let docs = [];
  let word = null;
  let balanced = true;
  let i = 0;

  const need = () => (word ||= { t: 'word', v: '', q: false, subs: [], comma: false, start: i, end: i });
  const flush = () => {
    if (!word) return;
    word.end = i;
    // In bash a lone { or } groups commands, like ; does.
    if (shell === 'bash' && !word.q && (word.v === '{' || word.v === '}')) tokens.push({ t: 'op', v: ';', start: word.start, end: i });
    else tokens.push(word);
    word = null;
  };
  const push = (token, length) => {
    flush();
    tokens.push({ start: i, end: i + length, ...token });
    i += length;
  };
  const limit = (end) => {
    if (end >= n) balanced = false;
    return end;
  };
  const nested = (inner) => {
    if (/^\s*(?:pwd|get-location)\s*$/i.test(inner)) need().v += variable('pwd');
    else {
      need().v += '$()';
      word.subs.push(inner);
    }
  };

  /** A substitution or variable at `j`. Returns where the text goes on, or 0 for a plain character. */
  const expansion = (j) => {
    if (text[j] === '`') {
      const end = limit(endOfBacktick(text, j + 1));
      nested(text.slice(j + 1, end).replace(/\\([`\\$])/g, '$1'));
      return end + 1;
    }
    if (text[j + 1] === '(') {
      const end = limit(closing(text, j + 2, ')', shell));
      nested(text.slice(j + 2, end));
      return end + 1;
    }
    const m = at(shell === 'powershell' ? PS_VARIABLE : VARIABLE, text, j);
    if (!m) return 0;
    const name = shell === 'powershell' ? m[1] ?? (m[2] !== undefined ? innerName(m[2]) : m[3]) : m[1] !== undefined ? innerName(m[1]) : m[2];
    need().v += variable(name);
    let end = j + m[0].length;
    if (shell === 'powershell' && name === '_') end += (at(PS_ITEM_PROPERTY, text, end) || [''])[0].length;
    return end;
  };

  const doubleQuoted = (from) => {
    need().q = true;
    let j = from;
    while (j < n) {
      const c = text[j];
      const next = text[j + 1];
      if (c === '"') {
        if (shell !== 'powershell' || next !== '"') return j + 1;
        word.v += '"';
        j += 2;
      } else if (c === '\\' && shell === 'bash') {
        if (next === '\n') j += 2;
        else if (next !== undefined && '$`"\\'.includes(next)) {
          word.v += next;
          j += 2;
        } else {
          word.v += c;
          j += 1;
        }
      } else if (c === '`' && shell === 'powershell') {
        word.v += ANSI[next] ?? next ?? '';
        j += 2;
      } else if ((c === '$' && shell !== 'cmd') || (c === '`' && shell === 'bash')) {
        const end = expansion(j);
        if (!end) word.v += c;
        j = end || j + 1;
      } else {
        const m = (c === '%' && shell === 'cmd' && at(CMD_VARIABLE, text, j)) || null;
        const run = m ? m[0] : (at(PLAIN_IN_QUOTES, text, j) || [c])[0];
        word.v += m ? variable(m[1]) : run;
        j += run.length;
      }
    }
    balanced = false;
    return n;
  };

  const group = (closer, from) => {
    const end = limit(closing(text, from, closer, shell));
    // NAME=( … ) is a bash array.
    const array = shell === 'bash' && word && /^\w+\+?=$/.test(word.v) ? word.v.replace(/\+?=$/, '') : null;
    if (array) word = null;
    flush();
    tokens.push({ t: 'group', text: text.slice(from, end), name: array, start: i, end: Math.min(end + 1, n) });
    i = end + 1;
  };

  while (i < n) {
    const c = text[i];
    const next = text[i + 1];

    const plain = at(PLAIN, text, i);
    if (plain) {
      need().v += plain[0];
      i += plain[0].length;
      continue;
    }

    if (c === '\n') {
      push({ t: 'op', v: ';' }, 1);
      for (const doc of docs) {
        const { body, next: after } = hereBody(text, i, doc.doc);
        doc.token.text = body;
        i = after;
      }
      docs = [];
    } else if (/\s/.test(c)) {
      flush();
      i += 1;
    } else if (c === escape) {
      const lineEnd = next === '\r' && text[i + 2] === '\n' ? 3 : next === '\n' ? 2 : 0;
      if (!lineEnd) need().v += next ?? '';
      i += lineEnd || 2;
    } else if (c === "'" && shell !== 'cmd') {
      const end = limit(endOfSingle(text, i + 1, { doubled: shell === 'powershell' }));
      const inner = text.slice(i + 1, end);
      need().v += shell === 'powershell' ? inner.replace(/''/g, "'") : inner;
      word.q = true;
      i = end + 1;
    } else if (c === '"') {
      i = doubleQuoted(i + 1);
    } else if (c === '$' && next === "'" && shell === 'bash') {
      const end = limit(endOfSingle(text, i + 2, { escapes: true }));
      need().v += ansiText(text.slice(i + 2, end));
      word.q = true;
      i = end + 1;
    } else if ((c === '$' && shell !== 'cmd') || (c === '`' && shell === 'bash')) {
      const end = expansion(i);
      if (!end) need().v += c;
      i = end || i + 1;
    } else if (c === '%' && shell === 'cmd' && at(CMD_VARIABLE, text, i)) {
      const m = at(CMD_VARIABLE, text, i);
      need().v += variable(m[1]);
      i += m[0].length;
    } else if (c === '~' && !word && shell !== 'cmd' && (next === undefined || /[\s/\\;&|)]/.test(next))) {
      need().v += variable('home');
      i += 1;
    } else if (c === '#' && !word && shell !== 'cmd') {
      i = endOfLine(text, i);
    } else if (c === '<' && next === '#' && shell === 'powershell') {
      const end = text.indexOf('#>', i + 2);
      i = end === -1 ? n : end + 2;
    } else if (c === '@' && !word && shell === 'powershell' && (next === '(' || next === '{')) {
      i += 1;
    } else if (c === '@' && !word && shell === 'powershell' && at(HERE_STRING, text, i)) {
      const from = i + at(HERE_STRING, text, i)[0].length;
      const found = text.indexOf(`\n${next}@`, from - 1);
      const end = limit(found === -1 ? n : found);
      need().v += text.slice(from, Math.max(from, end));
      word.q = true;
      i = end + 3;
    } else if (c === '<' || c === '>' || (c === '&' && next === '>' && shell === 'bash')) {
      // 2> and *> say which stream is redirected; the number isn't a word of the command.
      if (word && !word.q && /^(?:\d+|\*)$/.test(word.v)) word = null;
      const copy = at(COPY_OF_STREAM, text, i);
      if (copy) {
        flush();
        i += copy[0].length;
      } else if (next === '(' && shell === 'bash') {
        const end = limit(closing(text, i + 2, ')', shell));
        nested(text.slice(i + 2, end));
        i = end + 1;
      } else if (c === '<' && next === '<' && shell === 'bash') {
        const m = text[i + 2] === '<' ? null : at(HERE_DOC, text, i);
        if (m) {
          const doc = hereDoc(m);
          push({ t: 'here', text: '', quoted: doc.quoted }, m[0].length);
          docs.push({ doc, token: tokens[tokens.length - 1] });
        } else push({ t: 'redirect', v: '<<<' }, text[i + 2] === '<' ? 3 : 2);
      } else {
        const m = /^(?:&>>?|<>|>>|>\||>&|[<>])/.exec(text.slice(i, i + 3))[0];
        push({ t: 'redirect', v: m === '<>' ? '<>' : m[0] === '<' ? '<' : '>' }, m.length);
      }
    } else if (c === '&') {
      if (next === '&') push({ t: 'op', v: '&&' }, 2);
      else if (shell === 'powershell' && !word && (!tokens.length || tokens[tokens.length - 1].t === 'op')) i += 1;
      else push({ t: 'op', v: ';' }, 1);
    } else if (c === '|') {
      if (next === '|') push({ t: 'op', v: '||' }, 2);
      else push({ t: 'op', v: '|' }, next === '&' ? 2 : 1);
    } else if (c === ';' && shell !== 'cmd') {
      push({ t: 'op', v: ';' }, 1);
    } else if (c === '(') {
      group(')', i + 1);
    } else if (c === '{' && shell === 'powershell') {
      group('}', i + 1);
    } else if (c === ')' || (c === '}' && shell === 'powershell')) {
      push({ t: 'op', v: ';' }, 1);
    } else if (c === ',' && shell === 'powershell') {
      const last = word || tokens[tokens.length - 1];
      if (last && last.t === 'word') last.comma = true;
      flush();
      i += 1;
    } else {
      need().v += c;
      i += 1;
    }
  }
  i = n;
  flush();
  return { tokens, balanced };
}

const MAX_FILLED = 100000;

/** Fills in the variable markers. `lookup(name)` returns a list of values, or null if unknown. */
function fill(value, lookup, max = 40) {
  let results = [value];
  const seen = new Set();
  for (const m of value.matchAll(/\u0001([^\u0002]*)\u0002/g)) {
    if (seen.has(m[0])) continue;
    seen.add(m[0]);
    const values = lookup(m[1]) || [`$${m[1]}`];
    const uses = value.split(m[0]).length;
    if (values.some((v) => v.length * uses > MAX_FILLED)) continue;
    results = results.flatMap((r) => values.map((v) => r.split(m[0]).join(v))).slice(0, max);
  }
  return results;
}

/** For PowerShell's `$name = …`: the name, and the words after the equals sign. */
function assignedName(items) {
  if (!items[0] || items[0].t !== 'word') return null;
  const m = /^\u0001([^\u0002]*)\u0002(?:\+?=([\s\S]*))?$/.exec(items[0].v);
  if (!m) return null;
  if (m[2] !== undefined) return { name: m[1], items: m[2] ? [{ ...items[0], v: m[2] }, ...items.slice(1)] : items.slice(1) };
  return items[1] && items[1].t === 'word' && /^\+?=$/.test(items[1].v) ? { name: m[1], items: items.slice(2) } : null;
}

module.exports = { lex, fill, assignedName };
