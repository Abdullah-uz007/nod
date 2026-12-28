'use strict';

// Agents often change files with a few lines of Python or JavaScript on the command line
// (python -c, node -e, a here-document). This looks for calls in such a script that write,
// delete or move files or start programs. It's a light scan, not an interpreter: names are
// followed through simple variables and loops, and anything fancier counts as "could be any
// file this script names".

const LITERAL = /(['"`])((?:\\[\s\S]|(?!\1)[^\\\n])*)\1/g;
const TOKEN = /(['"`])((?:\\[\s\S]|(?!\1)[^\\\n])*)\1|([A-Za-z_$][\w$]*)|([+,/])/g;

const ASSIGNMENT = /(?:^|[\n;{(,])[ \t]{0,60}(?:(?:const|let|var)[ \t]{1,9})?\$?([A-Za-z_]\w{0,60})[ \t]{0,9}=(?![=>])[ \t]{0,9}([^\n;]{1,300})/g;
const LOOP = /\bfor\s{0,5}\(?\s{0,5}(?:(?:const|let|var)\s{1,5})?\$?(\w{1,60})\s{1,5}(?:in|of)\s{1,5}(?:[[(]([^\])]{1,2000})[\])]|([A-Za-z_]\w{0,60}))/g;

// Calls that change the file their first argument names.
const WRITES =
  /(?:\b(?:writeFile|appendFile|outputFile|writeJson|outputJson|writeTextFile|createWriteStream|truncate|unlink|rmdir|rm)(?:Sync)?|\bfile_put_contents|\bos\.(?:remove|truncate)|\bshutil\.rmtree|\b(?:File|IO)\.(?:write|binwrite|delete)|::(?:WriteAll\w{0,20}|AppendAll\w{0,20}|AppendText|CreateText|Create|Delete|OpenWrite))\s{0,5}\(/g;
// Calls that take a file from their first argument to their second.
const MOVES =
  /(?:\b(?:rename|copyFile|cp)(?:Sync)?|\bos\.replace|\bshutil\.(?:copy\w{0,8}|move)|\bFileUtils\.(?:cp|mv)|::(?:Move|Copy|Replace))\s{0,5}\(/g;
const COPIES = /cop(?:y|ie)|\bcp/i;
const OPENS = /\bopen(?:Sync)?\s{0,5}\(/g;
const WRITE_MODE = /^\s*(?:mode\s*=\s*)?['"][rbtU]*[wax+]/;
// pathlib: the file comes before the dot.
const PATH_METHODS =
  /(?:\bPath\(([^()\n]{1,300})\)|\b([A-Za-z_]\w{0,60}))\.(write_text|write_bytes|unlink|touch|rename|rmdir)\s{0,5}\(/g;
const STARTS =
  /\b(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|execa|system|popen|Popen|run|call|check_call|check_output|getoutput|shell_exec|passthru)\s{0,5}\(/g;

// Python keeps the backslash of an escape it doesn't know, so "C:\proj" stays a path.
// Without one of these, a web address in a script is just text.
const GOES_ONLINE =
  /\b(?:fetch|axios|got|ky|requests?|httpx|aiohttp|urlopen|urlretrieve|https?\.(?:get|request)|WebSocket|XMLHttpRequest|WebClient|DownloadString|DownloadFile|Net::HTTP|file_get_contents|curl_init)\s{0,5}[.(:]/;

const unescape = (s) => s.replace(/\\([\s\S])/g, (all, c) => ({ n: '\n', t: '\t', '\\': '\\', "'": "'", '"': '"', '`': '`', '\n': '' })[c] ?? all);

const looksLikeFile = (s) => s.length > 1 && s.length <= 300 && !/\s/.test(s) && /[./\\]/.test(s) && !/^[a-z]+:\/\//i.test(s);

/** The arguments of a call whose "(" is just before `from`, split at its own commas. */
function callArguments(code, from, max = 600) {
  const args = [];
  const end = Math.min(code.length, from + max);
  let depth = 0;
  let quote = null;
  let start = from;
  for (let i = from; i < end; i += 1) {
    const c = code[i];
    if (quote) {
      if (c === '\\') i += 1;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return [...args, code.slice(start, i)];
      depth -= 1;
    } else if (c === ',' && depth === 0) {
      args.push(code.slice(start, i));
      start = i + 1;
    }
  }
  return [...args, code.slice(start, end)];
}

/**
 * @param {string} code
 * @param {string[]} [names]  Arguments the script gets, which it can also open.
 * @param {{raw?: boolean}} [options]  raw: a backslash is an ordinary character, as in PowerShell.
 * @returns {{changes: string[], reads: string[], commands: string[], online: boolean}}
 */
function scanCode(code, names = [], { raw = false } = {}) {
  const text = raw ? (s) => s : unescape;
  const literals = (s) => [...s.matchAll(LITERAL)].map((m) => text(m[2]));

  /** The file names an expression can stand for, or null when the script doesn't say. */
  const valuesOf = (expression) => {
    let results = null;
    let glue = '/';
    for (const m of expression.matchAll(TOKEN)) {
      if (m[4]) {
        glue = m[4] === '+' ? '' : '/';
        continue;
      }
      const values = m[1] ? [text(m[2])] : vars.get(m[3]);
      if (!values) continue;
      results = results ? results.flatMap((r) => values.map((v) => `${r}${glue}${v}`.slice(0, 1000))).slice(0, 40) : values;
      glue = '/';
    }
    return results;
  };

  const vars = new Map();
  for (const m of code.matchAll(ASSIGNMENT)) {
    const list = /^[[(]/.test(m[2]) ? literals(m[2]) : null;
    const values = list && list.length ? list : valuesOf(m[2]);
    if (values) vars.set(m[1], values);
  }
  for (const m of code.matchAll(LOOP)) {
    const values = m[2] ? literals(m[2]) : vars.get(m[3]);
    if (values && values.length) vars.set(m[1], values.slice(0, 40));
  }

  const mentioned = [...new Set([...literals(code).filter(looksLikeFile), ...names])];
  const changes = new Set();
  const change = (values) => (values || mentioned).forEach((v) => changes.add(v));

  for (const m of code.matchAll(WRITES)) {
    const [file] = callArguments(code, m.index + m[0].length);
    if (file.trim()) change(valuesOf(file));
  }
  for (const m of code.matchAll(OPENS)) {
    const [file, ...rest] = callArguments(code, m.index + m[0].length);
    if (rest.some((a) => WRITE_MODE.test(a))) change(valuesOf(file));
  }
  for (const m of code.matchAll(MOVES)) {
    const [from, to] = callArguments(code, m.index + m[0].length);
    if (!to) continue;
    change(valuesOf(to));
    if (!COPIES.test(m[0])) change(valuesOf(from));
  }
  for (const m of code.matchAll(PATH_METHODS)) {
    const values = m[1] ? valuesOf(m[1]) : vars.get(m[2]);
    // x.unlink() can be anything, but only a file has write_text().
    if (values || m[1] || m[3].startsWith('write_')) change(values);
  }

  const commands = [];
  for (const m of code.matchAll(STARTS)) {
    const [first, second = ''] = callArguments(code, m.index + m[0].length, 2000);
    const parts = literals(first);
    if (!parts.length) continue;
    const list = /^\s*\[/.test(first) ? parts : [parts[0]];
    if (/^\s*\[/.test(second)) list.push(...literals(second));
    commands.push(list.join(' '));
  }
  return { changes: [...changes], reads: mentioned, commands: commands.slice(0, 50), online: GOES_ONLINE.test(code) };
}

module.exports = { scanCode };
