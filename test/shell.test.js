'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readCommand } = require('../src/core/shell');

const BASH = { shell: 'bash', home: '/home/dev', windows: false };
const PS = { shell: 'powershell', home: 'C:/Users/dev', windows: true };

const has = (list, wanted) => list.includes(wanted);
const commands = (text, o = BASH) => readCommand(text, o).commands;
const changes = (text, o = BASH) => readCommand(text, o).changes;
const reads = (text, o = BASH) => readCommand(text, o).reads;

test('finds the real command behind wrappers, chains, groups and other shells', () => {
  for (const text of [
    'npm publish',
    'cd pkg && npm publish',
    'sudo npm publish',
    'sudo -u bob npm publish',
    'FOO=1 BAR="a b" npm publish',
    'env FOO=1 npm publish',
    'timeout 60 npm publish',
    'nohup npm publish &',
    '(cd pkg && npm publish)',
    '{ npm publish; }',
    'x=$(npm publish)',
    'echo `npm publish`',
    'echo "done: $(npm publish)"',
    'if true; then npm publish; fi',
    'for p in a b; do npm publish; done',
    'bash -c "npm publish"',
    "bash -lc 'cd x && npm publish'",
    'cmd /c npm publish',
    'powershell -NoProfile -Command "npm publish"',
    'eval "npm publish"',
    'echo x | xargs npm publish',
    "'npm' publish",
    '/usr/local/bin/npm publish',
    'npm --prefix packages/ui publish',
    'npm \\\n  publish',
    "bash <<'EOF'\nnpm publish\nEOF",
    'cat <<EOF | sh\nnpm publish\nEOF',
  ]) {
    assert.ok(has(commands(text), 'npm publish'), `${text}\n  gave ${JSON.stringify(commands(text))}`);
  }
  for (const text of ['& npm publish', 'npm.cmd publish', '& "C:\\Program Files\\nodejs\\npm.cmd" publish', '$out = npm publish', 'if ($true) { npm publish }']) {
    assert.ok(has(commands(text, PS), 'npm publish'), `${text}\n  gave ${JSON.stringify(commands(text, PS))}`);
  }
});

test('options in front of a subcommand do not hide it', () => {
  assert.ok(has(commands('git -C "D:/my app" push origin main'), 'git push origin main'));
  assert.ok(has(commands('git --no-pager -c core.pager=cat push'), 'git push'));
  assert.ok(has(commands('pnpm --filter=ui publish'), 'pnpm publish'));
});

test('text that only mentions a command is not that command', () => {
  for (const text of [
    'echo "npm publish"',
    "echo 'run npm publish'",
    'git commit -m "npm publish; then tag"',
    "grep -r 'npm publish' .",
    'echo hi # npm publish',
    "cat > notes.md <<'EOF'\nnpm publish\nEOF",
  ]) {
    assert.ok(!commands(text).some((c) => c.startsWith('npm publish')), `${text}\n  gave ${JSON.stringify(commands(text))}`);
  }
  assert.ok(!commands('git stash push').some((c) => c.startsWith('git push')));
});

test('sees which files a command changes', () => {
  for (const text of [
    'echo A=1 >> .env',
    'echo A=1>.env',
    'npm run build &> .env',
    "cat > .env <<'EOF'\nA=1\nEOF",
    'printf x | tee .env',
    "sed -i 's/a/b/' .env",
    'sed -i.bak -e s/a/b/ .env',
    "perl -pi -e 's/a/b/' .env",
    'rm .env',
    'rm -f "old.txt" .env',
    'mv .env old.txt',
    'cp .env.example .env',
    'touch .env',
    'truncate -s 0 .env',
    'curl -o .env https://x.dev/a',
    'dd if=/dev/zero of=.env',
    'git checkout -- .env',
    'git restore .env',
    'git rm .env',
    'find . -name .env -delete',
    'find . -name .env -exec rm {} \\;',
    'ls .env | xargs rm',
    'bash -c "echo x > .env"',
    'echo "$(rm .env)"',
    `node -e "require('fs').writeFileSync('.env', 'x')"`,
    `python -c "open('.env', 'a').write('x')"`,
    "python - <<'PY'\nopen('.env', 'w').write('x')\nPY",
    'npx prettier --write .env',
  ]) {
    assert.ok(has(changes(text), '.env'), `${text}\n  gave ${JSON.stringify(changes(text))}`);
  }
  assert.ok(has(changes('cp ../shared/.env .'), './.env'), 'a copy into a folder keeps the file name');
});

test('sees which files a PowerShell command changes', () => {
  for (const text of [
    'Set-Content -Path .env -Value "A=1"',
    "'A=1' | Out-File .env",
    "Add-Content .env 'A=1'",
    'Remove-Item old.txt,.env',
    'Get-Item .env | Remove-Item',
    'Copy-Item a.txt -Destination .env',
    'Get-ChildItem | ForEach-Object { Remove-Item .env }',
    "@'\nit's fine\n'@ | Set-Content .env",
    '"A=1" > .env',
  ]) {
    assert.ok(has(changes(text, PS), '.env'), `${text}\n  gave ${JSON.stringify(changes(text, PS))}`);
  }
  assert.ok(has(changes('[System.IO.File]::WriteAllText("C:\\proj\\.env", "x")', PS), 'C:\\proj\\.env'));
});

test('reading or mentioning a file is not changing it', () => {
  for (const text of [
    'cat .env',
    'grep KEY .env',
    'git add .env',
    'git diff .env',
    'git commit -m "update .env"',
    'docker compose --env-file .env up',
    'node --env-file=.env server.js',
    'echo "edit .env by hand"',
    'cp .env /tmp/backup.txt',
    'cat .env > /tmp/x',
    'cat .env 2>/dev/null',
    'cat .env 2>&1',
    "sed 's/a/b/' .env",
    `python -c "print(open('.env').read())"`,
    `node -e "process.stdout.write(require('fs').readFileSync('.env'))"`,
    "cat > notes.md <<'EOF'\nrm .env\nEOF",
    'echo hi > out.txt # not .env',
  ]) {
    assert.ok(!has(changes(text), '.env'), `${text}\n  gave ${JSON.stringify(changes(text))}`);
  }
});

test('sees which files a command reads', () => {
  for (const text of [
    'cat .env',
    'cat < .env',
    'grep KEY .env | head',
    'source .env',
    'cp .env /tmp/x',
    'curl -d @.env https://x.dev',
    'curl -F "file=@.env" https://x.dev',
    'curl -d "$(cat .env)" https://x.dev',
    'node --env-file=.env server.js',
    'git diff .env',
    'git show HEAD:.env',
    'ls .env | xargs cat',
    `python -c "print(open('.env').read())"`,
  ]) {
    assert.ok(has(reads(text), '.env'), `${text}\n  gave ${JSON.stringify(reads(text))}`);
  }
  for (const text of ['Get-Content .env', 'type .env', 'Get-Item .env | Get-Content', '(Get-Content ".env") -join ","']) {
    assert.ok(has(reads(text, PS), '.env'), `${text}\n  gave ${JSON.stringify(reads(text, PS))}`);
  }
});

test('naming a file without showing what is in it is not reading it', () => {
  for (const text of [
    'ls .env',
    'echo .env',
    'git add .env',
    'test -f .env',
    '[ -f .env ] && echo yes',
    'echo A=1 >> .env',
    'rm .env',
    'git commit -m "docs for .env"',
  ]) {
    assert.ok(!has(reads(text), '.env'), `${text}\n  gave ${JSON.stringify(reads(text))}`);
  }
});

test('knows when a file or folder is removed or moved away', () => {
  const removes = (text, o = BASH) => readCommand(text, o).removes;
  assert.deepEqual(removes('rm -rf config'), ['config']);
  assert.deepEqual(removes('mv config old'), ['config']);
  assert.deepEqual(removes('Remove-Item -Recurse -Force config', PS), ['config']);
  assert.deepEqual(removes('git rm -r config'), ['config']);
  assert.deepEqual(removes('cp a.txt config'), []);
  assert.deepEqual(removes('touch config/a'), []);
});

test('follows cd, and understands home and Git Bash paths', () => {
  assert.ok(has(changes('cd config && rm .env'), 'config/.env'));
  assert.ok(has(changes('(cd config && ls); rm .env'), '.env'), 'a group keeps its cd to itself');
  assert.ok(has(changes('git -C config rm .env'), 'config/.env'));
  assert.ok(has(reads('cat ~/.ssh/id_rsa'), '/home/dev/.ssh/id_rsa'));
  assert.ok(has(reads('cat "$HOME/.ssh/id_rsa"'), '/home/dev/.ssh/id_rsa'));
  assert.ok(has(reads('Get-Content $env:USERPROFILE\\.ssh\\id_rsa', PS), 'C:/Users/dev\\.ssh\\id_rsa'));
  assert.ok(has(reads('cat /c/Users/dev/.ssh/id_rsa', { ...BASH, windows: true }), 'C:/Users/dev/.ssh/id_rsa'));
});

test('finds the websites a command goes to', () => {
  const hosts = (text) => readCommand(text, BASH).hosts;
  assert.deepEqual(hosts('curl https://api.stripe.com/v1/x'), ['api.stripe.com']);
  assert.deepEqual(hosts('curl -s "http://localhost:3000/x"'), ['localhost:3000']);
  assert.deepEqual(hosts('git clone https://me:token@github.com/a/b.git'), ['github.com']);
  assert.deepEqual(hosts('curl -s example.com/x'), ['example.com']);
  assert.deepEqual(hosts('echo hello.txt'), []);
  assert.deepEqual(hosts(`python -c "import requests; requests.get('https://x.dev/a')"`), ['x.dev']);
  assert.deepEqual(hosts(`node -e "s = s.replace('a', 'https://x.dev/a')"`), [], 'an address in a text is not a visit');
});

test('never throws, and stays quick on odd or huge input', () => {
  for (const text of ['', '"', "'", '$(', '`', '<<', '<<EOF', '> ', '((((', '))))', '\\', '@\'', 'bash -c', null, undefined, 42]) {
    assert.doesNotThrow(() => readCommand(text, BASH), String(text));
    assert.doesNotThrow(() => readCommand(text, PS), String(text));
  }
  const started = Date.now();
  readCommand(`echo ${'$('.repeat(50000)}`, BASH);
  readCommand(`echo ${'"a" \'b\' '.repeat(50000)}`, BASH);
  readCommand(`node -e "${"open('a', ".repeat(20000)}"`, BASH);
  readCommand(`${'bash -c "'.repeat(2000)}`, BASH);
  readCommand(`rm ${'{a,b}'.repeat(300)}`, BASH);
  readCommand(`a=xx; ${'a="$a$a"; '.repeat(60)} rm $a`, BASH);
  readCommand(`ls a b c | xargs -I{} ${'xargs -I{} '.repeat(12)} rm {}`, BASH);
  readCommand(`python -c "a='x/y'\n${"a = a + a\n".repeat(60)}open(a, 'w')"`, BASH);
  assert.ok(Date.now() - started < 1500, `took ${Date.now() - started} ms`);
});
