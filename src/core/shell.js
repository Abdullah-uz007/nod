'use strict';

// Reads a shell command the way a careful person would: which programs it starts (also behind
// sudo, xargs or "bash -c"), which files it changes or reads, and which websites it goes to.
// Never-allow and always-ask rules match against this.
//
// It knows the common programs and sees what the command says. It can't see what a script file
// or an unknown program does once it runs.

const { lex, fill, assignedName } = require('./shell-lexer');
const { scanCode } = require('./shell-code');
const { parsePatch } = require('./patch');
const { baseName } = require('./paths');

const MAX_DEPTH = 8;
const MAX_FOUND = 2000;
const MAX_INPUT = 50;
const MAX_STEPS = 6000;

const words = (s) => new Set(s.split(' '));
const NONE = new Set();
const squash = (s) => s.replace(/\s+/g, ' ').trim();

// Programs that start another program. `values`: options of theirs that take a value. `skip`:
// plain arguments before the program's name. `input`: what's piped in becomes its arguments.
const WRAPPERS = {
  sudo: { values: words('-u -g -h -p -C -T -r -t -U -D -R --user --group --host --prompt --chdir') },
  doas: { values: words('-u -C') },
  env: { values: words('-u -C --unset --chdir') },
  timeout: { values: words('-s -k --signal --kill-after'), skip: 1 },
  gtimeout: { values: words('-s -k --signal --kill-after'), skip: 1 },
  nice: { values: words('-n --adjustment') },
  ionice: { values: words('-c -n -p') },
  stdbuf: { values: words('-i -o -e') },
  time: { values: words('-f -o') },
  watch: { values: words('-n --interval') },
  caffeinate: { values: words('-t -w') },
  nohup: {},
  setsid: {},
  command: {},
  builtin: {},
  exec: { values: words('-a') },
  winpty: {},
  'cross-env': {},
  npx: { values: words('-p --package -w --workspace') },
  bunx: {},
  pnpx: {},
  uvx: { values: words('--from --with -p --python') },
  wsl: { values: words('-d -u --cd --distribution --user') },
  xargs: { values: words('-I -n -P -L -d -E -s -a --max-args --max-procs --max-lines --delimiter --arg-file'), input: true },
  parallel: { values: words('-j -a --jobs --arg-file'), input: true },
};

// "npm exec x", "docker exec box x": the program follows this subcommand, after so many plain
// arguments.
const CONTAINER = words('-e -u -w -v -p -n -c --name --network --env --user --workdir --volume --publish --entrypoint --env-file --platform --mount --namespace --container');
const RUNS_AFTER = {
  npm: { exec: 0, x: 0 },
  pnpm: { exec: 0, dlx: 0 },
  yarn: { exec: 0, dlx: 0 },
  bun: { x: 0 },
  uv: { run: 0 },
  poetry: { run: 0 },
  pipenv: { run: 0 },
  pipx: { run: 0 },
  bundle: { exec: 0 },
  docker: { exec: 1, run: 1 },
  podman: { exec: 1, run: 1 },
  kubectl: { exec: 1 },
};
// "dotenv -- x": whatever follows the two dashes.
const RUNS_AFTER_DASHES = words('dotenv dotenvx doppler op infisical aws-vault env-cmd chamber direnv conda mamba nix devbox');

// Options with a value that can come before a subcommand: "git -C folder push" is a push.
const OPTIONS_WITH_VALUE = {
  git: words('-C -c --git-dir --work-tree --namespace --super-prefix --config-env --attr-source'),
  npm: words('--prefix -w --workspace --registry --userconfig --globalconfig --cache --tag --otp --loglevel'),
  pnpm: words('--filter -F -C --dir'),
  yarn: words('--cwd'),
  docker: words('-H -c -l --host --context --config --log-level'),
  kubectl: words('-n -s --namespace --context --cluster --server --kubeconfig --user --token'),
  gh: words('-R --repo'),
  cargo: words('-Z -C --config --color'),
  aws: words('--profile --region --output --endpoint-url --query'),
  gcloud: words('--project --account --configuration'),
};

const SHELLS = words('bash sh zsh dash ksh fish ash');
const POWERSHELLS = words('powershell pwsh');
const BASH_WORDS = words('if then elif else while until do ! coproc fi done esac in');
const PS_WORDS = words('return else throw exit finally try do');

const CODE_OPTION = {
  python: /^-\w*c$/,
  pypy: /^-\w*c$/,
  py: /^-\w*c$/,
  node: /^(?:-e|-p|-pe|--eval|--print)$/,
  bun: /^(?:-e|-p|--eval|--print)$/,
  tsx: /^(?:-e|-p|--eval|--print)$/,
  deno: /^eval$/,
  ruby: /^-\w*e$/,
  perl: /^-\w*[eE]$/,
  php: /^-r$/,
  osascript: /^-e$/,
};

// PowerShell's short names, and the names it shares with other shells.
const PS_ALIASES = Object.fromEntries(
  Object.entries({
    'remove-item': 'rm ri del erase rd rmdir',
    'copy-item': 'cp copy cpi',
    'move-item': 'mv move mi',
    'rename-item': 'ren rni',
    'set-content': 'sc',
    'add-content': 'ac',
    'clear-content': 'clc',
    'new-item': 'ni',
    'tee-object': 'tee',
    'get-content': 'cat gc type',
    'get-childitem': 'ls dir gci',
    'get-item': 'gi',
    'select-string': 'sls',
    'set-location': 'cd chdir sl',
    'push-location': 'pushd',
    'pop-location': 'popd',
    'invoke-expression': 'iex',
    'invoke-webrequest': 'iwr',
    'invoke-restmethod': 'irm',
    'start-process': 'saps start',
    'write-output': 'echo write',
  }).flatMap(([name, short]) => short.split(' ').map((s) => [s, name])),
);
const PS_VALUES =
  'path literalpath filepath destination value encoding itemtype type name newname filter include exclude erroraction outfile infile uri method body headers contenttype argumentlist workingdirectory inputobject stream width delimiter pattern depth destinationpath'.split(' ');

// Programs that change every file they're given, and the ones that copy or move.
const CHANGERS = words('rm unlink rmdir rd del erase shred touch truncate tee ed ex vi vim nvim nano emacs sponge');
const REMOVERS = words('rm unlink rmdir rd del erase shred');
const CHANGER_VALUES = { touch: words('-d -t -r'), truncate: words('-s -r'), shred: words('-n -s'), vim: words('-c -S -u'), vi: words('-c') };
const COPIERS = words('cp copy install ln rsync scp');
const MOVERS = words('mv move ren rename');
const COPY_VALUES = words('-t -S -m -o -g -e -i -P -l --target-directory --suffix --rsh --exclude --include --mode --owner --group');
const PS_WRITERS = words('set-content add-content out-file clear-content new-item tee-object export-csv export-clixml set-item');

// Programs whose first plain argument is an expression, not a file.
const SEARCHERS = words('grep egrep fgrep rg ag ack awk gawk jq yq sed gsed');
const SEARCH_VALUES = words('-e -f -A -B -C -m -g -t -T -d -F -v -l --regexp --file --include --exclude --exclude-dir --glob --type --max-count --expression');

// They name files without showing what's in them.
const QUIET = words(
  'echo printf write-output write-host write-error write-verbose write-warning ls dir ll la vdir tree get-childitem get-item test-path ' +
    'resolve-path split-path join-path stat test [ [[ true false : mkdir md pwd which where whereis get-command type basename dirname ' +
    'realpath readlink chmod chown chgrp attrib icacls export unset set alias unalias declare local typeset readonly shift sleep wait ' +
    'kill pkill killall jobs fg bg trap exit return break continue throw history clear foreach-object where-object',
);
const DOWNLOAD_VALUES = words(
  '-o -d -H -X -F -T -u -A -e -b -c -K -m -w -x -P -Q -r --output --output-document --data --data-raw --data-binary --data-urlencode --json ' +
    '--header --request --form --form-string --upload-file --user --user-agent --referer --cookie --cookie-jar --config --max-time --write-out ' +
    '--proxy --post-data --post-file --connect-timeout --retry --directory-prefix --range --cacert --cert --key',
);

const OUTPUT_OPTION = /^(?:-o|--output|--out|--outfile|--out-file|--output-file|-out)$/i;
const OUTPUT_ATTACHED = /^--(?:output|out|outfile|out-file|output-file)=(.+)$/i;
const NO_OUTPUT_OPTION = words('grep egrep fgrep rg ag ls ps set find sort-object ssh mount');
const IN_PLACE = /^(?:--write|--fix|--in-place(?:=.*)?|--inplace)$/;
const NOWHERE = /^(?:-|\/dev\/(?:null|stdout|stderr|stdin|tty|fd\/\d+)|nul|\$null)$/i;
const FOLDER_LIKE = /(?:^|[\\/])(?:\.{1,2}|[^.\\/]+)$|[\\/]$|^\$/;
const URL_HOST = /\b(?:https?|wss?|ftp):\/\/([^\s/"'`<>?#\\]+)/gi;

const exeName = (v) => baseName(v).toLowerCase().replace(/\.(?:exe|cmd|bat|ps1|com)$/, '');
const texts = (list) => list.map((w) => w.v);

/** Index of the first plain argument, past the options and their values. */
function firstPlain(args, values = NONE, assignments = false) {
  let i = 0;
  while (i < args.length) {
    const v = args[i].v;
    if (v === '--') return i + 1;
    if (v.length > 1 && v[0] === '-') i += values.has(v) ? 2 : 1;
    else if (assignments && /^[A-Za-z_]\w*=/.test(v)) i += 1;
    else break;
  }
  return i;
}

/** The plain arguments: no options, and no values of the options in `values`. */
function plain(args, values = NONE, shell = 'bash') {
  const out = [];
  let rest = false;
  for (let i = 0; i < args.length; i += 1) {
    const v = args[i].v;
    if (rest) out.push(v);
    else if (v === '--') rest = true;
    else if (v.length > 1 && v[0] === '-') i += values.has(v) ? 1 : 0;
    else if (shell === 'cmd' && /^\/{1,2}[a-z?]+(?::.*)?$/i.test(v)) continue;
    else if (v && !args[i].group) out.push(v);
  }
  return out;
}

/** The values of an option: `-t x`, `--target x` and `--target=x`. */
function optionValues(args, names) {
  const out = [];
  args.forEach(({ v }, i) => {
    if (names.has(v)) out.push(args[i + 1] ? args[i + 1].v : '');
    const eq = v.startsWith('--') ? v.indexOf('=') : -1;
    if (eq > 0 && names.has(v.slice(0, eq))) out.push(v.slice(eq + 1));
  });
  return out.filter(Boolean);
}

/** PowerShell arguments: `-Name value` pairs, and the plain ones as lists (`a,b` is one list). */
function psArguments(args) {
  const named = {};
  const lists = [];
  const listFrom = (i) => {
    const list = [];
    let k = i;
    for (; k < args.length; k += 1) {
      if (!args[k].group) list.push(args[k].v);
      if (!args[k].comma) break;
    }
    return { list, last: k };
  };
  for (let i = 0; i < args.length; i += 1) {
    const m = args[i].q ? null : /^-([A-Za-z]\w*)(?::(.*))?$/s.exec(args[i].v);
    if (!m) {
      const { list, last } = listFrom(i);
      lists.push(list);
      i = last;
      continue;
    }
    // PowerShell accepts shortened names. -File is a switch, not a short -FilePath.
    const short = m[1].toLowerCase();
    const name = short.length > 1 && short !== 'file' ? PS_VALUES.find((p) => p.startsWith(short)) : null;
    if (!name) continue;
    if (m[2]) (named[name] ||= []).push(m[2]);
    else {
      const { list, last } = listFrom(i + 1);
      (named[name] ||= []).push(...list);
      i = last;
    }
  }
  return { named, lists, files: [...(named.path || []), ...(named.literalpath || []), ...(named.filepath || [])] };
}

/** "npm --prefix x publish" is also "npm publish": the arguments without the options in front. */
function withoutLeadingOptions(exe, args) {
  const known = OPTIONS_WITH_VALUE[exe];
  if (known) {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) i += known.has(args[i]) ? 2 : 1;
    return i ? [args.slice(i)] : [];
  }
  // An unknown option may take a value or not, so both readings count.
  const out = [];
  for (let i = 0; i < Math.min(args.length, 12); i += 1) {
    const valueBefore = i > 0 && args[i - 1].startsWith('-') && !args[i - 1].includes('=');
    if (!args[i].startsWith('-') && !valueBefore) break;
    out.push(args.slice(i + 1));
  }
  return out;
}

/** `{a,b}` in a bash word stands for two words. Stops expanding at `max` of them. */
function braces(value, max = 40) {
  let list = [value];
  while (list.length < max && value.length < 2000) {
    const next = list.flatMap((v) => {
      const m = /^([^{}]*)\{([^{}]*,[^{}]*)\}([\s\S]*)$/.exec(v);
      return m ? m[2].split(',').map((part) => `${m[1]}${part}${m[3]}`) : [v];
    });
    if (next.length === list.length) break;
    list = next;
  }
  return list.slice(0, max);
}

/** The files a unified diff changes, for `git apply` and `patch` fed from a here-document. */
function diffPaths(text) {
  return [...String(text || '').matchAll(/^(?:---|\+\+\+) (?:[ab]\/)?([^\t\r\n]+)/gm)].map((m) => m[1]).filter((p) => p !== '/dev/null');
}

function join(base, p) {
  if (!base || /^(?:[\\/~]|[a-zA-Z]:)/.test(p)) return p;
  return `${base.replace(/[\\/]+$/, '')}/${p.replace(/^(?:\.[\\/])+/, '')}`;
}

/**
 * @param {string} text
 * @param {{shell?: string, home?: string|null, windows?: boolean}} [options]
 *   shell: 'bash', 'powershell', 'cmd', or anything else for the system's usual one.
 * @returns {{commands: string[], changes: string[], removes: string[], reads: string[], hosts: string[], complete: boolean}}
 *   commands: every command it starts, as plain text, also without wrappers and leading options.
 *   removes: the changed files and folders that are deleted or moved away.
 *   complete: false when it couldn't be read to the end (an open quote, or very deep nesting).
 */
function readCommand(text, { shell = '', home = null, windows = false } = {}) {
  const found = { commands: new Set(), changes: new Set(), removes: new Set(), reads: new Set(), hosts: new Set() };
  const vars = new Map([
    ['pwd', ['.']],
    ['cd', ['.']],
  ]);
  if (home) for (const name of ['home', 'userprofile']) vars.set(name, [home]);
  let complete = true;
  let steps = 0;
  /** Counts the work, so a command that multiplies itself can't take forever. */
  const step = () => {
    steps += 1;
    if (steps > MAX_STEPS) throw new Error('Too much to read');
  };

  const lookup = (name) => vars.get(name) || null;
  const remember = (name, values) => vars.set(name.toLowerCase(), values.slice(0, 40).filter((v) => v.length <= 2000));
  const add = (set, value) => {
    if (set.size >= MAX_FOUND) complete = false;
    else set.add(value);
  };

  // ---------- files and websites ----------

  const place = (file, ctx) => {
    let p = file;
    // Git Bash writes C:\ as /c/, and WSL as /mnt/c/.
    if (windows && ctx.shell === 'bash') p = p.replace(/^\/(?:mnt\/|cygdrive\/)?([a-zA-Z])(?=\/|$)/, (_, d) => `${d.toUpperCase()}:`);
    return join(ctx.cwd, p);
  };
  const note = (set, file, ctx) => {
    if (file && file.length <= 1000 && !NOWHERE.test(file)) add(set, place(file, ctx));
  };
  const change = (file, ctx) => note(found.changes, file, ctx);
  const read = (file, ctx) => note(found.reads, file, ctx);
  const remove = (file, ctx) => {
    change(file, ctx);
    note(found.removes, file, ctx);
  };
  /** A file can also hide in `name=file`, `@file`, `name=@file`, `-d@file` and `HEAD:file`. */
  const readFrom = (word, ctx, named = false) => {
    if (word.length > 1000 || word.includes('\n')) return;
    if (!named && /\s/.test(word) && !/^(?:[\\/~]|[a-zA-Z]:[\\/]|\.{1,2}[\\/])/.test(word)) return;
    const option = word[0] === '-';
    if (!option) read(word, ctx);
    const value = word.slice(word.indexOf('=') + 1);
    if (value !== word) read(value.replace(/^@/, ''), ctx);
    const marked = /^(?:-\w)?@(.+)$/.exec(word);
    if (marked) read(marked[1], ctx);
    const colon = word.lastIndexOf(':');
    if (!option && colon > 1) read(word.slice(colon + 1), ctx);
  };
  const sites = (value) => {
    for (const m of value.matchAll(URL_HOST)) add(found.hosts, m[1].replace(/^.*@/, '').toLowerCase());
  };
  const bareSite = (value) => {
    const m = /^((?:[a-z0-9-]+\.)+[a-z0-9-]+(?::\d+)?|localhost(?::\d+)?)(?:[/?#]|$)/i.exec(value);
    if (m) add(found.hosts, m[1].toLowerCase());
  };
  /** cp and mv: into a folder the file keeps its name, so that's a change to folder/name too. */
  const transfer = (sources, target, { move = false, folder = false } = {}, ctx) => {
    for (const s of sources) (move ? remove : readFrom)(s, ctx, true);
    if (!target) return;
    change(target, ctx);
    if (!folder && sources.length < 2 && !FOLDER_LIKE.test(target)) return;
    for (const s of sources) change(join(target, baseName(s)), ctx);
  };
  const inline = (code, names, ctx, options) => {
    const seen = scanCode(code, names, options);
    for (const f of seen.changes) change(f, ctx);
    for (const f of seen.reads) read(f, ctx);
    for (const c of seen.commands) run(c, { ...ctx, shell: 'bash', depth: ctx.depth + 1, input: [] });
    if (seen.online) sites(code);
  };

  // ---------- commands ----------

  /** Runs through a script. Returns every word in it, for whatever it's piped into. */
  function run(script, ctx) {
    step();
    if (ctx.depth > MAX_DEPTH) {
      complete = false;
      return [];
    }
    const { tokens, balanced } = lex(script, ctx.shell);
    if (!balanced) complete = false;
    const seen = [];
    let piped = { words: ctx.input, text: null };
    let stage = { items: [], redirects: [], here: null };
    let redirect = null;
    const finish = (op) => {
      const done = stage.items.length || stage.redirects.length ? pipelineStage(stage, piped, script, ctx) : { words: [], text: null };
      for (const w of done.words) seen.push(w);
      piped = op === '|' ? { words: piped.words.concat(done.words).slice(0, 1000), text: done.text } : { words: ctx.input, text: null };
      stage = { items: [], redirects: [], here: null };
      redirect = null;
    };
    for (const token of tokens) {
      if (token.t === 'op') {
        finish(token.v);
        continue;
      }
      if (token.t === 'redirect') redirect = token.v;
      else if (token.t === 'here') stage.here = token;
      else if (redirect && token.t === 'word') {
        stage.redirects.push({ op: redirect, word: token });
        redirect = null;
      } else stage.items.push(token);
      stage.start ??= token.start;
      stage.end = token.end;
    }
    finish(';');
    return seen;
  }

  const listOf = (script, ctx) => lex(script, ctx.shell).tokens.filter((t) => t.t === 'word').flatMap((t) => fill(t.v, lookup));

  /** One command of a pipeline: what's nested in it first, then its redirections, then itself. */
  function pipelineStage(stage, piped, script, ctx) {
    const inner = [];
    const nested = (code) => {
      for (const w of run(code, { ...ctx, depth: ctx.depth + 1, input: piped.words })) inner.push(w);
    };
    let items = stage.items;
    let assigned = null;
    if (ctx.shell === 'powershell') {
      if (piped.words.length) remember('_', piped.words);
      // foreach ($file in 'a','b') { … }
      const loop = items[0]?.v === 'foreach' && items[1]?.t === 'group' ? /^\s*\$(\w+)\s+in\s+([\s\S]*)$/i.exec(items[1].text) : null;
      if (loop) remember(loop[1], listOf(loop[2], ctx));
      // $name = …
      const target = assignedName(items);
      if (target) {
        assigned = target.name;
        items = target.items;
      }
    }
    for (const item of [...items, ...stage.redirects.map((r) => r.word)]) {
      if (item.t === 'word') item.subs.forEach(nested);
      else if (item.name) remember(item.name, listOf(item.text, ctx));
      else nested(item.text);
    }

    const list = [];
    for (const item of items) {
      if (item.t === 'group') {
        if (!item.name) list.push({ v: '()', q: true, comma: false, group: true });
        continue;
      }
      const values = fill(item.v, lookup).flatMap((v) => (ctx.shell === 'bash' && !item.q ? braces(v) : [v]));
      values.forEach((v, i) => list.push({ v, q: item.q, comma: item.comma || i < values.length - 1, group: false }));
    }

    let stdin = piped.text;
    if (stage.here) {
      stdin = stage.here.text;
      // Commands inside a here-document still run, unless its marker is quoted.
      if (!stage.here.quoted) lex(`"${stdin.replace(/"/g, '\\"')}"`, 'bash').tokens.forEach((t) => (t.subs || []).forEach(nested));
    }
    for (const { op, word } of stage.redirects) {
      for (const v of fill(word.v, lookup)) {
        if (op === '<<<') stdin = v;
        if (op === '>' || op === '<>') change(v, ctx);
        if (op === '<' || op === '<>') read(v, ctx);
      }
    }

    const all = inner.concat(texts(list));
    if (assigned) remember(assigned, all);
    if (list.length) add(found.commands, squash(script.slice(stage.start, stage.end)));
    // A quoted string on its own is a value in PowerShell, not a command.
    const output = assigned && list[0]?.q ? null : command(list, { input: piped.words, stdin, extra: [] }, ctx);
    return { words: all, text: output };
  }

  /** Bash keywords and NAME=value in front. Returns what's left: the command itself. */
  function withoutPrefix(list, ctx) {
    let rest = list;
    if (ctx.shell === 'powershell') {
      while (rest.length && !rest[0].q && PS_WORDS.has(rest[0].v.toLowerCase())) rest = rest.slice(1);
      return rest;
    }
    if (ctx.shell !== 'bash') return rest;
    const assignments = [];
    while (rest.length) {
      const { v, q } = rest[0];
      const set = /^([A-Za-z_]\w*)\+?=([\s\S]*)$/.exec(v);
      if (set) assignments.push([set[1], set[2]]);
      else if (q) break;
      else if ((v === 'for' || v === 'select') && rest[1]) {
        remember(rest[1].v, texts(rest.slice(3)));
        return [];
      } else if (v === 'case' || v === 'function') return [];
      else if (!BASH_WORDS.has(v)) break;
      rest = rest.slice(1);
    }
    if (!rest.length) for (const [name, value] of assignments) remember(name, [value]);
    return rest;
  }

  function record(exe, args) {
    add(found.commands, squash([exe, ...args].join(' ')));
    for (const tail of withoutLeadingOptions(exe, args)) if (tail.length) add(found.commands, squash([exe, ...tail].join(' ')));
  }

  /** Runs `code` as a script of another shell (or of the same one). */
  const script = (code, shellName, ctx) => {
    run(code, { ...ctx, shell: shellName, depth: ctx.depth + 1, input: [] });
    return null;
  };

  /**
   * What one command does. Returns the text it prints when that's plain to see (echo, or cat
   * with a here-document), because the next program in the pipeline may run it.
   */
  function command(given, io, ctx) {
    step();
    const list = withoutPrefix(given, ctx);
    if (!list.length || list[0].group || !list[0].v) return null;
    const exe = exeName(list[0].v);
    const args = list.slice(1);
    const argv = texts(args);
    if (squash(texts(list).join(' ')) !== squash([exe, ...argv].join(' '))) add(found.commands, squash(texts(list).join(' ')));
    record(exe, argv);

    const ps = ctx.shell === 'powershell';
    const name = (ps && PS_ALIASES[exe]) || exe;
    const files = (values) => plain(args, values, ctx.shell).concat(io.extra);

    // Moving around: later file names are relative to the new folder.
    if (['cd', 'chdir', 'pushd', 'set-location', 'push-location'].includes(name)) {
      const [to] = ps ? [...psArguments(args).files, ...files()] : files();
      ctx.back.push(ctx.cwd);
      if (to) ctx.cwd = place(to, ctx);
      return null;
    }
    if (name === 'popd' || name === 'pop-location') {
      ctx.cwd = ctx.back.pop() ?? ctx.cwd;
      return null;
    }

    // Programs that run something else.
    if (SHELLS.has(exe)) {
      const c = args.findIndex((a) => /^-[a-z]*c$/i.test(a.v));
      if (c >= 0) return args[c + 1] ? script(args[c + 1].v, 'bash', ctx) : null;
      const [file] = files();
      if (file && file !== '-') read(file, ctx);
      else if (io.stdin) return script(io.stdin, 'bash', ctx);
      return null;
    }
    if (POWERSHELLS.has(exe)) {
      const encoded = args.findIndex((a) => /^-e(?:c|nc|ncodedcommand)?$/i.test(a.v));
      if (encoded >= 0) return script(Buffer.from(argv[encoded + 1] || '', 'base64').toString('utf16le'), 'powershell', ctx);
      const file = args.findIndex((a) => /^-f(?:ile)?$/i.test(a.v));
      if (file >= 0) {
        read(argv[file + 1], ctx);
        return null;
      }
      const c = args.findIndex((a) => /^-c(?:ommand)?$/i.test(a.v));
      const from = c >= 0 ? c + 1 : firstPlain(args, words('-ExecutionPolicy -ep -WindowStyle -w -Version -OutputFormat -InputFormat -WorkingDirectory -wd'));
      const code = argv.slice(from).join(' ');
      return code && code !== '-' ? script(code, 'powershell', ctx) : io.stdin ? script(io.stdin, 'powershell', ctx) : null;
    }
    if (exe === 'cmd') {
      const c = args.findIndex((a) => /^\/{1,2}[ck]$/i.test(a.v));
      return c >= 0 ? script(argv.slice(c + 1).join(' '), 'cmd', ctx) : null;
    }
    if (exe === 'eval' || name === 'invoke-expression') {
      return script(argv.concat(argv.length ? [] : io.stdin || []).join(' '), ctx.shell, ctx);
    }
    if (name === 'start-process') {
      const { named, lists } = psArguments(args);
      const parts = [named.filepath?.[0] ?? lists[0]?.[0], ...(named.argumentlist ?? lists[1] ?? [])];
      return script(parts.filter(Boolean).join(' '), 'powershell', ctx);
    }
    if (exe === 'ssh') {
      const from = firstPlain(args, words('-i -p -l -o -F -J -L -R -D -b -c -E -e -I -m -O -Q -S -W -w -B'));
      bareSite((argv[from] || '').replace(/^.*@/, ''));
      const remote = argv.slice(from + 1).join(' ');
      return remote ? script(remote, 'bash', { ...ctx, cwd: '' }) : null;
    }
    const wrapper = WRAPPERS[exe];
    if (wrapper) {
      const rest = args.slice(firstPlain(args, wrapper.values, true) + (wrapper.skip || 0));
      if (!wrapper.input) return command(rest, io, ctx);
      const mark = optionValues(args, words('-I --replace'))[0] || '{}';
      if (!rest.some((a) => a.v.includes(mark))) return command(rest, { ...io, extra: io.input.slice(0, MAX_INPUT) }, ctx);
      for (const x of io.input.slice(0, MAX_INPUT)) command(rest.map((a) => ({ ...a, v: a.v.split(mark).join(x) })), io, ctx);
      return null;
    }
    const start = firstPlain(args, OPTIONS_WITH_VALUE[exe]);
    const skip = args[start] ? RUNS_AFTER[exe]?.[args[start].v] : undefined;
    if (skip !== undefined) {
      const after = args.slice(start + 1);
      let from = firstPlain(after, CONTAINER) + skip;
      if (after[from]?.v === '--') from += 1;
      command(after.slice(from), io, ctx);
    }
    const dashes = RUNS_AFTER_DASHES.has(exe) ? argv.indexOf('--') : -1;
    if (dashes >= 0) command(args.slice(dashes + 1), io, ctx);

    // Programs with their own way of naming files.
    if (exe === 'find') return find(args, io, ctx);
    if (exe === 'git') return git(args, start, io, ctx);
    if (exe === 'read') {
      for (const v of files(words('-d -n -p -t -u -a'))) remember(v, io.input);
      return null;
    }
    if (exe === 'dd') {
      for (const v of argv) {
        if (v.startsWith('of=')) change(v.slice(3), ctx);
        if (v.startsWith('if=')) read(v.slice(3), ctx);
      }
      return null;
    }
    if (exe === 'patch' || exe === 'apply_patch' || exe === 'applypatch') {
      const text = [...argv, io.stdin || ''].join('\n');
      for (const f of parsePatch(text) || []) [f.path, f.movedTo].filter(Boolean).forEach((p) => change(p, ctx));
      for (const f of [...diffPaths(io.stdin), ...(exe === 'patch' ? files(words('-p -i -d -o')) : [])]) change(f, ctx);
      return null;
    }
    if (['curl', 'wget', 'http', 'https', 'xh'].includes(exe)) return download(exe, args, ctx);
    if (ps && (name === 'invoke-webrequest' || name === 'invoke-restmethod')) {
      const { named, lists } = psArguments(args);
      for (const f of named.outfile || []) change(f, ctx);
      for (const f of named.infile || []) read(f, ctx);
      for (const u of named.uri || lists[0] || []) {
        sites(u);
        bareSite(u);
      }
      return null;
    }
    if (ps && PS_WRITERS.has(name)) {
      const { named, lists, files: paths } = psArguments(args);
      const targets = paths.length ? paths : lists[0] || (name === 'clear-content' ? io.input : []);
      for (const t of named.name ? (targets.length ? targets : ['.']).map((t) => join(t, named.name[0])) : targets) change(t, ctx);
      return null;
    }
    if (name === 'remove-item') {
      const { lists, files: paths } = psArguments(args);
      const targets = paths.concat(...lists);
      for (const t of targets.length ? targets : io.input) remove(t, ctx);
      return null;
    }
    if (name === 'copy-item' || name === 'move-item' || name === 'rename-item') {
      const { named, lists, files: paths } = psArguments(args);
      const rest = paths.length ? lists : lists.slice(1);
      const sources = paths.length ? paths : lists[0] || [];
      const target = named.destination?.[0] ?? named.newname?.[0] ?? rest[0]?.[0];
      transfer(sources.length ? sources : io.input, target, { move: name !== 'copy-item' }, ctx);
      return null;
    }
    if (CHANGERS.has(exe)) {
      for (const f of files(CHANGER_VALUES[exe])) (REMOVERS.has(exe) ? remove : change)(f, ctx);
      return null;
    }
    if (COPIERS.has(exe) || MOVERS.has(exe)) {
      const all = files(COPY_VALUES);
      const [folder] = optionValues(args, words('-t --target-directory'));
      const target = folder ?? (all.length > 1 ? all.pop() : undefined);
      transfer(all, target, { move: MOVERS.has(exe), folder: folder !== undefined }, ctx);
      for (const v of argv) bareSite((/^[\w.-]+@([\w.-]+)(?=:)/.exec(v) || [])[1] || '');
      return null;
    }
    // sed -i, perl -pi and ruby -i change the files they're given.
    if (/^(?:g?sed|perl|ruby)$/.test(exe) && args.some((a) => /^(?:-(?![MI-])\w*i|--in-place)/.test(a.v))) {
      const takesScript = exe === 'perl' || exe === 'ruby' ? /^-\w*[eE]$/ : /^(?:-\w*[ef]|--expression|--file)$/;
      const values = new Set(argv.filter((v) => takesScript.test(v)));
      const hasScript = values.size > 0 || argv.some((v) => /^--(?:expression|file)=/.test(v));
      for (const f of files(values.size ? values : NONE).slice(hasScript ? 0 : 1)) change(f, ctx);
      return null;
    }
    const codeOption = CODE_OPTION[exe.replace(/[\d.]+$/, '')];
    if (codeOption) {
      const c = args.findIndex((a) => codeOption.test(a.v));
      if (c >= 0) {
        inline(argv[c + 1] || '', plain(args.slice(c + 2)).concat(io.extra), ctx);
        return null;
      }
      const names = files();
      if (io.stdin && (!names.length || names[0] === '-')) {
        inline(io.stdin, names.slice(1), ctx);
        return null;
      }
    }

    // Everything else: a file it's given is one it reads, unless an option says it writes.
    if (!QUIET.has(name) || (name === 'type' && ctx.shell === 'cmd')) {
      argv.forEach(sites);
      const searches = SEARCHERS.has(exe) || name === 'select-string';
      if (searches) {
        const globs = optionValues(args, words('-g --glob --include'));
        const listed = files(SEARCH_VALUES);
        const hasPattern = argv.some((v) => /^(?:-\w*[ef]|--regexp|--file|--expression)(?:=|$)/.test(v)) || (ps && psArguments(args).named.pattern);
        for (const f of [...globs, ...listed.slice(hasPattern ? 0 : 1)]) readFrom(f, ctx, true);
      } else {
        const known = argv.length ? argv : ps ? io.input : [];
        for (const v of [...known, ...io.extra]) readFrom(v, ctx, exe === 'cat' || name === 'get-content');
      }
      if (!NO_OUTPUT_OPTION.has(exe)) {
        for (const v of optionValues(args, new Set(argv.filter((a) => OUTPUT_OPTION.test(a))))) change(v, ctx);
        for (const v of argv) if (OUTPUT_ATTACHED.test(v)) change(OUTPUT_ATTACHED.exec(v)[1], ctx);
      }
      const writes = argv.some((v) => IN_PLACE.test(v)) || (/^(?:gofmt|goimports|shfmt)$/.test(exe) && argv.includes('-w')) || (exe === 'yq' && argv.includes('-i'));
      if (writes) for (const f of files()) change(f, ctx);
    }
    if (exe === 'cat' && io.stdin !== null && !files().length) return io.stdin;
    if (exe === 'echo' || exe === 'printf' || name === 'write-output') return argv.filter((v) => !/^-[neE]+$/.test(v)).join(' ');
    return null;
  }

  function find(args, io, ctx) {
    const argv = texts(args);
    const names = optionValues(args, words('-name -iname -path -ipath -wholename -regex -iregex'));
    const roots = argv.slice(0, Math.max(0, argv.findIndex((v) => /^[-(!]/.test(v))));
    const targets = names.length ? names : roots;
    if (argv.includes('-delete')) for (const t of targets) remove(t, ctx);
    argv.forEach((v, i) => {
      if (!/^-(?:exec|execdir|ok|okdir)$/.test(v)) return;
      let end = i + 1;
      while (end < argv.length && argv[end] !== ';' && argv[end] !== '+') end += 1;
      const inner = args.slice(i + 1, end);
      const uses = inner.some((a) => a.v.includes('{}'));
      for (const t of uses ? targets.slice(0, MAX_INPUT) : ['']) command(inner.map((a) => ({ ...a, v: a.v.split('{}').join(t) })), { ...io, extra: [] }, ctx);
    });
    return null;
  }

  function git(args, start, io, ctx) {
    let cwd = ctx.cwd;
    args.slice(0, start).forEach((a, i) => {
      if (a.v === '-C' && args[i + 1]) cwd = place(args[i + 1].v, { ...ctx, cwd });
    });
    const here = { ...ctx, cwd };
    const sub = args[start]?.v;
    const rest = args.slice(start + 1);
    const has = (...names) => rest.some((a) => names.includes(a.v));
    const paths = plain(rest, words('-m -b -B -s --source --message --pathspec-from-file --conflict')).concat(io.extra);
    if (sub === 'rm' && has('--cached')) return null;
    if (sub === 'restore' && has('--staged', '-S') && !has('--worktree', '-W')) return null;
    if (sub === 'mv') transfer(paths.slice(0, -1), paths[paths.length - 1], { move: true }, here);
    if (sub === 'rm' || sub === 'clean') for (const p of paths) remove(p, here);
    if (sub === 'checkout' || sub === 'restore') for (const p of paths) change(p, here);
    if (sub === 'apply' || sub === 'am') for (const p of diffPaths(io.stdin)) change(p, here);
    if (['diff', 'show', 'blame', 'annotate', 'log', 'cat-file', 'grep', 'archive'].includes(sub)) for (const p of paths) readFrom(p, here);
    if (['clone', 'fetch', 'pull', 'push', 'ls-remote', 'remote', 'submodule'].includes(sub)) {
      for (const { v } of rest) {
        sites(v);
        bareSite((/^[\w.-]+@([\w.-]+)(?=:)/.exec(v) || [])[1] || '');
      }
    }
    return null;
  }

  function download(exe, args, ctx) {
    const argv = texts(args);
    const values = exe === 'wget' ? new Set([...DOWNLOAD_VALUES, '-O']) : DOWNLOAD_VALUES;
    const saves = words(exe === 'wget' ? '-O --output-document -o' : '-o --output -c --cookie-jar -OutFile');
    for (const f of optionValues(args, saves)) change(f, ctx);
    for (const v of argv) if (/^-o./.test(v)) change(v.slice(2), ctx);
    for (const f of optionValues(args, words('-T --upload-file -K --config --post-file --cacert --cert --key'))) read(f, ctx);
    for (const v of argv) if (v.includes('@')) readFrom(v.slice(Math.max(0, v.search(/(?:^|=|^-\w)@/))), ctx);
    argv.forEach(sites);
    const keepsName = exe === 'wget' ? !optionValues(args, saves).length : argv.some((v) => /^-\w*O$|^--remote-name$/.test(v));
    for (const u of plain(args, values)) {
      bareSite(u);
      const file = keepsName ? /^(?:https?:\/\/)?[^/]+\/(?:[^?#]*\/)?([^/?#]+)/.exec(u) : null;
      if (file) change(file[1], ctx);
    }
    return null;
  }

  const kind = ['bash', 'powershell', 'cmd'].includes(shell) ? shell : windows ? 'powershell' : 'bash';
  const source = typeof text === 'string' ? text : '';
  try {
    run(source, { shell: kind, cwd: '', depth: 0, input: [], back: [] });
    // [System.IO.File]::WriteAllText(…) and friends.
    if (kind === 'powershell' && source.includes('::')) inline(source, [], { shell: kind, cwd: '', depth: MAX_DEPTH, input: [], back: [] }, { raw: true });
  } catch {
    complete = false;
  }
  return {
    commands: [...found.commands],
    changes: [...found.changes],
    removes: [...found.removes],
    reads: [...found.reads],
    hosts: [...found.hosts],
    complete,
  };
}

module.exports = { readCommand };
