'use strict';
// Regression test: T-1058 - the shared-checkout guard PreToolUse hook
// (scripts/mavp-shared-checkout-guard-hook.js).
//
// Fixture: a temp git repository P used as the project root, with a tracked file
// f, branches some-branch and x, one linked worktree W outside P and one linked
// worktree WI inside P (where the harness places worktrees), plus a second
// repository Q and a plain directory N that is no git work tree. Every case runs
// the real hook as a child process: node <hook> <P>, payload on stdin.
//
//   (a) refused: exit 2, one stderr line naming the command class and the three
//       sanctioned forms, nothing on stdout
//   (b) allowed with exit 0 and no output: the Main Agent (agent_type absent or
//       empty), another effective directory (W, WI, Q), and the path / read-only
//       forms with a sub-agent identity in P
//   (c) fail open with exit 0 and no output: empty stdin, malformed JSON, another
//       tool, another event, a cwd that does not exist or is not a work tree, a
//       directory through a variable or a command substitution, and stdin that
//       never ends (the hook returns within its own deadline; elapsed printed)
//   (d) no payload text reaches a shell: the source starts git through spawnSync
//       with an argument array only, and commands and a cwd carrying quotes,
//       backticks and $(...) create no file
//   (e) no git process is started for a command naming none of the four
//       subcommands (a logging git wrapper first on PATH; a positive control
//       proves the wrapper is reached)
//
// T-1075 additions:
//   (f) a line break in the project path: a primary checkout in a directory whose
//       name holds a line break is refused (decide() and exit 2), a linked
//       worktree of it passes; git's own rev-parse output for it is printed
//   (g) no count cap: a command of 17 (and 40) guarded invocations of which only
//       the last acts in P is refused; with a git runner whose budget is spent
//       (the hook's own runner past its end, and an injected one) the call passes
//   (h) no lazy fetch: in a blob-less partial clone, a sub-agent `git checkout
//       <id of a blob the clone lacks>` leaves the blob absent after decide()
//       (in process and as a child process), and fetches it when the hook's git
//       runner runs without GIT_NO_LAZY_FETCH; a git that does not honour the
//       variable stands the case down through the runner's skip convention
//
// T-1087 addition:
//   (i) the Main Agent rule: a payload with neither agent_type nor agent_id is
//       refused (exit 2, one constant stderr line) for a cd or pushd, in the shell
//       that outlives the command, into a linked worktree it does not stand in;
//       the same cd in a subshell, a pipeline, a background list or a function,
//       every other target, a sub-agent payload and every doubt pass silently
//
// T-1090 addition:
//   (j) the Main Agent rule for a worktree the same command creates: a cd or pushd
//       that counts, into the literal path of an earlier `git worktree add` run in
//       the project's repository, is refused with the same line; a cd in a subshell,
//       a cd before the add, another repository, another directory, a dynamic word,
//       an unknown option, a failing git call and a spent budget pass silently
//
// Plain node, no npm deps.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const HOOK = path.join(__dirname, 'mavp-shared-checkout-guard-hook.js');
const { STDIN_DEADLINE_MS, REFUSAL_CLASSES } = require('./mavp-shared-checkout-guard-hook.js');
const { decide, refusalText, makeGit, gitEnv } = require('./mavp-shared-checkout-guard-hook.js');
const { MAIN_AGENT_CD_REFUSAL } = require('./mavp-shared-checkout-guard-hook.js');

const cleanup = [];
function scratch(prefix) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanup.push(d);
  return d;
}

// The hook and the fixture git calls must not inherit a repository location from
// whatever runs this test (a git hook, for one).
const BASE_ENV = Object.assign({}, process.env);
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY']) delete BASE_ENV[key];

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: BASE_ENV });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

function initRepo(dir) {
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'fixture@example.com']);
  git(dir, ['config', 'user.name', 'Fixture']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  fs.writeFileSync(path.join(dir, 'f'), 'one\n');
  git(dir, ['add', 'f']);
  git(dir, ['commit', '-q', '-m', 'one']);
  fs.writeFileSync(path.join(dir, 'f'), 'two\n');
  git(dir, ['commit', '-q', '-am', 'two']);
}

const root = scratch('mavp-scg-');
const P = path.join(root, 'project');
const W = path.join(root, 'task-worktree');
const Q = path.join(root, 'other-repo');
const N = path.join(root, 'not-a-repo');
for (const d of [P, Q, N]) fs.mkdirSync(d);
initRepo(P);
initRepo(Q);
git(P, ['branch', 'some-branch']);
git(P, ['branch', 'x']);
git(P, ['worktree', 'add', '-q', W, '-b', 'wt-outside']);
const WI = path.join(P, '.claude', 'worktrees', 'agent-fixture');
fs.mkdirSync(path.dirname(WI), { recursive: true });
git(P, ['worktree', 'add', '-q', WI, '-b', 'wt-inside']);

// The hook runs with this directory as its own cwd, so a relative `touch` that ever
// reached a shell would land here, and every absolute one names this directory.
const pwn = path.join(root, 'pwned');
fs.mkdirSync(pwn);

const SUB = { agent_type: 'qa', agent_id: 'a0123456789abcdef' };

function payload(command, cwd, identity) {
  return Object.assign({ session_id: 's', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd },
    identity === undefined ? SUB : identity);
}

function runHook(input, env) {
  const text = typeof input === 'string' ? input : JSON.stringify(input);
  const r = spawnSync('node', [HOOK, P], { input: text, encoding: 'utf8', env: env || BASE_ENV, timeout: 20000, cwd: pwn });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function expectRefused(command, cwd, cls, label) {
  const r = runHook(payload(command, cwd));
  const where = `${label || command} (cwd ${path.relative(root, cwd) || '.'})`;
  assert.strictEqual(r.status, 2, `FAIL (a) ${where}: expected exit 2, got ${r.status}\n${r.stderr}`);
  assert.strictEqual(r.stdout, '', `FAIL (a) ${where}: stdout must be empty`);
  const lines = r.stderr.split('\n').filter(Boolean);
  assert.strictEqual(lines.length, 1, `FAIL (a) ${where}: expected one stderr line\n${r.stderr}`);
  assert.ok(lines[0].includes(REFUSAL_CLASSES[cls]), `FAIL (a) ${where}: the line must name ${REFUSAL_CLASSES[cls]}\n${lines[0]}`);
  for (const form of ['`git show <rev>:<path>`', '`git diff <base>...<rev>`', '`git -C <worktree> ...`', 'subshell `(cd <worktree> && ...)`']) {
    assert.ok(lines[0].includes(form), `FAIL (a) ${where}: the line must name ${form}\n${lines[0]}`);
  }
  return lines[0];
}

function expectAllowed(input, label, env) {
  const r = runHook(input, env);
  assert.strictEqual(r.status, 0, `FAIL ${label}: expected exit 0, got ${r.status}\n${r.stderr}`);
  assert.strictEqual(r.stdout, '', `FAIL ${label}: stdout must be empty\n${r.stdout}`);
  assert.strictEqual(r.stderr, '', `FAIL ${label}: stderr must be empty\n${r.stderr}`);
}

function headOf(dir) {
  return git(dir, ['rev-parse', 'HEAD']).trim() + ' ' + git(dir, ['symbolic-ref', '-q', 'HEAD']).trim();
}

(async () => {
  try {
    const headBefore = headOf(P);

    // ---------------- (a) refused ----------------
    const REFUSED = [
      ['git checkout --detach some-branch', 'checkout'],
      ['git checkout some-branch', 'checkout'],
      ['git checkout -b x', 'checkout'],
      ['git switch main', 'switch'],
      ['git reset --hard HEAD~1', 'reset'],
      ['git stash', 'stash'],
    ];
    let sample = null;
    for (const [command, cls] of REFUSED) sample = expectRefused(command, P, cls) || sample;
    expectRefused(`git -C ${P} switch main`, W, 'switch');
    expectRefused(`cd ${P} && git reset --hard`, W, 'reset');
    // the same rule, a few more shapes: a subdirectory of P, a quoted -C, a chain
    fs.mkdirSync(path.join(P, 'sub'), { recursive: true });
    expectRefused('git checkout -', path.join(P, 'sub'), 'checkout');
    expectRefused(`git -C '${P}' stash pop`, W, 'stash');
    expectRefused('git status && git switch some-branch', P, 'switch');
    expectRefused('git reset', P, 'reset');
    expectRefused('git checkout some-branch --', P, 'checkout');
    expectRefused(`(cd ${W} && git log -1); git switch main`, P, 'switch', 'subshell cd does not leak');
    assert.strictEqual(headOf(P), headBefore, 'FAIL: the fixture HEAD moved (the hook must never run the command)');
    console.log('(a) passed: 15 refusals, exit 2, one stderr line, nothing on stdout. The line:');
    console.log('    ' + sample);

    // ---------------- (b) allowed ----------------
    const ALL_A = REFUSED.map(([c]) => c);
    const mainAgentForms = [
      ['agent_type absent', { agent_id: 'a1' }],
      ['agent_type empty', { agent_type: '', agent_id: 'a1' }],
      ['no identity at all', {}],
      ['agent_id absent', { agent_type: 'qa' }],
    ];
    let bCount = 0;
    for (const [label, identity] of mainAgentForms) {
      for (const command of ALL_A.concat([`git -C ${P} switch main`])) { expectAllowed(payload(command, P, identity), `(b) ${label}: ${command}`); bCount++; }
      expectAllowed(payload(`cd ${P} && git reset --hard`, W, identity), `(b) ${label}: cd P && reset from W`); bCount++;
    }
    for (const [dirLabel, dir] of [['W', W], ['WI (worktree inside P)', WI], ['Q (another repository)', Q]]) {
      for (const command of ALL_A) { expectAllowed(payload(command, dir), `(b) cwd ${dirLabel}: ${command}`); bCount++; }
      expectAllowed(payload(`git -C ${dir} switch main`, P), `(b) git -C ${dirLabel} from P`); bCount++;
      expectAllowed(payload(`cd ${dir} && git reset --hard`, P), `(b) cd ${dirLabel} from P`); bCount++;
      expectAllowed(payload(`(cd ${dir} && git checkout some-branch)`, P), `(b) subshell into ${dirLabel} from P`); bCount++;
    }
    const READ_FORMS = [
      'git show x:f', 'git diff main...x', 'git log -1', 'git status',
      'git checkout -- f', 'git checkout HEAD -- f', 'git checkout f', 'git reset -- f',
      'git stash list', 'git add f', 'git commit -m m', 'ls -la',
      // and a few more path / read forms
      'git checkout x -- f', 'git reset HEAD -- f', 'git reset f', 'git stash show -p', 'git checkout --help',
      'echo git switch main', 'git switch --help',
    ];
    for (const command of READ_FORMS) { expectAllowed(payload(command, P), `(b) sub-agent in P: ${command}`); bCount++; }
    // `git checkout f` when f is tracked but deleted from the working tree is the path form too
    fs.unlinkSync(path.join(P, 'f'));
    expectAllowed(payload('git checkout f', P), '(b) git checkout of a deleted tracked file'); bCount++;
    git(P, ['checkout', '--', 'f']);
    assert.strictEqual(headOf(P), headBefore, 'FAIL: the fixture HEAD moved');
    console.log(`(b) passed: ${bCount} allowed calls (Main Agent, W, WI, Q, and ${READ_FORMS.length + 1} path/read forms in P), exit 0, no output`);

    // ---------------- (c) fail open ----------------
    const missing = path.join(root, 'does-not-exist');
    const C_CASES = [
      ['empty stdin', ''],
      ['malformed JSON', '{"hook_event_name": "PreToolUse", '],
      ['a JSON array', '[1,2]'],
      ['tool_name Read', Object.assign(payload('git switch main', P), { tool_name: 'Read' })],
      ['event PostToolUse', Object.assign(payload('git switch main', P), { hook_event_name: 'PostToolUse' })],
      ['cwd does not exist', payload('git switch main', missing)],
      ['cwd relative', payload('git switch main', 'project')],
      ['cwd not a work tree', payload('git switch main', N)],
      ['directory through a variable (cd)', payload('cd "$PROJECT" && git switch main', W)],
      ['directory through a variable (-C)', payload('git -C "$PROJECT" switch main', W)],
      ['directory through a command substitution', payload(`cd $(echo ${P}) && git reset --hard`, W)],
      ['directory through a backtick substitution', payload(`git -C \`echo ${P}\` switch main`, W)],
      ['unbalanced quote', payload("git switch 'main", P)],
      ['--git-dir global option', payload(`git --git-dir=${P}/.git switch main`, W)],
      ['GIT_DIR assignment', payload(`GIT_DIR=${P}/.git git switch main`, W)],
      ['tool_input missing', { hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: P, agent_type: 'qa', agent_id: 'a1' }],
    ];
    for (const [label, input] of C_CASES) expectAllowed(input, `(c) ${label}`);
    // a project root that is no git repository: nothing is refused
    {
      const r = spawnSync('node', [HOOK, N], { input: JSON.stringify(payload('git switch main', P)), encoding: 'utf8', env: BASE_ENV });
      assert.strictEqual(r.status, 0, '(c) project root not a repository'); assert.strictEqual(r.stdout + r.stderr, '');
    }
    // GIT_DIR in the hook's own environment: the cwd analysis is not trusted
    expectAllowed(payload('git switch main', P), '(c) GIT_DIR in the environment', Object.assign({}, BASE_ENV, { GIT_DIR: path.join(P, '.git') }));

    // stdin that never ends
    const endless = await new Promise((resolve) => {
      const started = Date.now();
      const child = spawn('node', [HOOK, P], { stdio: ['pipe', 'pipe', 'pipe'], env: BASE_ENV });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      child.stdin.write(JSON.stringify(payload('git switch main', P)).slice(0, 40));
      const killer = setTimeout(() => child.kill('SIGKILL'), 15000);
      child.on('exit', (code, signal) => {
        clearTimeout(killer);
        resolve({ code, signal, out, err, elapsed: Date.now() - started });
      });
    });
    assert.strictEqual(endless.signal, null, '(c) endless stdin: the hook had to be killed');
    assert.strictEqual(endless.code, 0, '(c) endless stdin: exit 0');
    assert.strictEqual(endless.out + endless.err, '', '(c) endless stdin: no output');
    assert.ok(endless.elapsed >= STDIN_DEADLINE_MS && endless.elapsed < STDIN_DEADLINE_MS + 3000, `(c) endless stdin: returned after ${endless.elapsed} ms`);
    console.log(`(c) passed: ${C_CASES.length + 2} fail-open cases exit 0 with no output; endless stdin returned in ${endless.elapsed} ms (deadline ${STDIN_DEADLINE_MS} ms)`);

    // ---------------- (d) no payload text reaches a shell ----------------
    const source = fs.readFileSync(HOOK, 'utf8');
    const spawnLines = source.split('\n').filter((l) => /spawnSync\(|execSync|execFileSync|(^|[^.\w])exec\(|shell:/.test(l) && !l.trim().startsWith('*') && !l.trim().startsWith('//'));
    assert.deepStrictEqual(spawnLines.map((l) => l.trim()), ["r = spawnSync('git', ['-c', 'core.fsmonitor=false', '-C', dir].concat(args), {"], '(d) git must be started only through spawnSync with an argument array');
    assert.ok(!/require\('child_process'\)\.exec\b|shell:\s*true/.test(source), '(d) no shell option and no exec');
    const weirdName = 'dir\'q"b`touch PWNED_W1`$(touch PWNED_W2)';
    const weirdDir = path.join(P, weirdName);
    fs.mkdirSync(weirdDir);
    const D_CASES = [
      [`git checkout 'x$(touch ${pwn}/c1)y'`, P, 0],
      [`git checkout "\`touch ${pwn}/c2\`"`, P, 0],
      [`git reset 'q\`touch ${pwn}/c3\`'`, P, 0],
      [`git checkout 'it'"'"'s"$(touch ${pwn}/c4)"'`, P, 0],
      ['git switch main', weirdDir, 2],
      [`git -C '${weirdName.replace(/'/g, "'\\''")}' stash pop`, P, 2],
      [`git -C ${P} checkout "\\$(touch ${pwn}/c5)"`, W, 0],
    ];
    for (const [command, cwd, code] of D_CASES) {
      const r = runHook(payload(command, cwd));
      assert.strictEqual(r.status, code, `(d) ${command}: exit ${r.status}\n${r.stderr}`);
    }
    const planted = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name.startsWith('PWNED')) planted.push(path.join(d, e.name)); if (e.isDirectory() && e.name !== '.git') walk(path.join(d, e.name)); } };
    walk(root);
    assert.deepStrictEqual(fs.readdirSync(pwn), [], '(d) a payload created a file in the hook cwd');
    assert.deepStrictEqual(planted, [], '(d) a payload created a file in the fixture');
    console.log(`(d) passed: git is started by spawnSync with an argument array only; ${D_CASES.length} payloads carrying quotes, backticks and $(...) created no file`);

    // ---------------- (e) no git process for other commands ----------------
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8', env: BASE_ENV }).stdout.trim();
    assert.ok(path.isAbsolute(realGit), 'real git not found on PATH');
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const gitLog = path.join(root, 'git-calls.log');
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${gitLog}'\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
    // macOS checks a new executable at its first run, which can outlast the hook's 1.5 s git limit: run it once here.
    assert.strictEqual(spawnSync(path.join(bin, 'git'), ['--version'], { env: BASE_ENV, timeout: 30000 }).status, 0, '(e) first run of the git wrapper');
    fs.rmSync(gitLog);
    const loggedEnv = Object.assign({}, BASE_ENV, { PATH: bin + path.delimiter + BASE_ENV.PATH });
    const E_CASES = ['git status', 'git log -1', 'git show x:f', 'git diff main...x', 'git add f', 'git commit -m m', 'ls -la', 'echo checkout switch reset stash', 'git branch -a'];
    for (const command of E_CASES) expectAllowed(payload(command, P), `(e) ${command}`, loggedEnv);
    assert.ok(!fs.existsSync(gitLog), `(e) git was started for a command naming none of the four subcommands:\n${fs.existsSync(gitLog) ? fs.readFileSync(gitLog, 'utf8') : ''}`);
    const control = runHook(payload('git switch main', P), loggedEnv);
    assert.strictEqual(control.status, 2, '(e) positive control refused');
    assert.ok(fs.existsSync(gitLog) && fs.readFileSync(gitLog, 'utf8').includes('rev-parse'), '(e) positive control: the logging git wrapper must be reached');
    console.log(`(e) passed: ${E_CASES.length} commands naming none of the four subcommands started no git process; the positive control did (${fs.readFileSync(gitLog, 'utf8').trim().split('\n').length} calls)`);

    // ---------------- (f) a line break in the project path (T-1075) ----------------
    console.log('    ' + spawnSync('git', ['--version'], { encoding: 'utf8', env: BASE_ENV }).stdout.trim());
    {
      const nlRoot = scratch('mavp-scg-nl-');
      const NLP = path.join(nlRoot, 'line\nbreak');
      const NLW = path.join(nlRoot, 'task\nworktree');
      fs.mkdirSync(NLP);
      initRepo(NLP);
      git(NLP, ['worktree', 'add', '-q', NLW, '-b', 'wt-nl']);
      const printed = git(NLP, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
      console.log('    git rev-parse --path-format=absolute --git-common-dir in it prints ' + JSON.stringify(printed));
      assert.strictEqual(printed, path.join(NLP, '.git') + '\n', '(f) git is expected to print the common dir unquoted, line break and all');
      const runAt = (projectRoot, input) => spawnSync('node', [HOOK, projectRoot], { input: JSON.stringify(input), encoding: 'utf8', env: BASE_ENV, timeout: 20000, cwd: pwn });
      const inPrimary = payload('git switch main', NLP);
      assert.strictEqual(decide(inPrimary, NLP), refusalText('switch'), '(f) decide() must refuse git switch main in a primary checkout whose path holds a line break');
      const r1 = runAt(NLP, inPrimary);
      assert.strictEqual(r1.status, 2, `(f) the hook must exit 2 in the primary checkout, got ${r1.status}\n${r1.stderr}`);
      assert.strictEqual(r1.stdout, '', '(f) stdout must be empty');
      assert.strictEqual(r1.stderr, refusalText('switch') + '\n', '(f) one refusal line on stderr');
      const inWorktree = payload('git switch main', NLW);
      assert.strictEqual(decide(inWorktree, NLP), null, '(f) decide() must let git switch main pass in a linked worktree');
      const r2 = runAt(NLP, inWorktree);
      assert.strictEqual(r2.status, 0, `(f) the hook must exit 0 in the linked worktree, got ${r2.status}\n${r2.stderr}`);
      assert.strictEqual(r2.stdout + r2.stderr, '', '(f) no output in the linked worktree');
      console.log('(f) passed: a primary checkout whose path holds a line break is refused (decide() and exit 2); its linked worktree passes');
    }

    // ---------------- (g) no count cap; the time budget is the only bound (T-1075) ----------------
    {
      const chain = (n) => Array(n - 1).fill(`git -C ${W} switch main`).concat(['git switch main']).join('; ');
      expectRefused(chain(17), P, 'switch', '17 guarded invocations, only the last in P');
      expectRefused(chain(40), P, 'switch', '40 guarded invocations, only the last in P');
      assert.strictEqual(decide(payload(chain(17), P), P), refusalText('switch'), '(g) decide() refuses the 17-invocation chain');
      // The hook's own runner past its budget end answers nothing: the call passes.
      assert.strictEqual(decide(payload(chain(17), P), P, { git: makeGit(Date.now() - 1) }), null, '(g) budget spent (hook runner): pass');
      assert.strictEqual(decide(payload('git switch main', P), P, { git: makeGit(Date.now() - 1) }), null, '(g) budget spent (hook runner), one invocation: pass');
      // An injected runner that reports the budget as spent after the project-root query.
      const live = makeGit(Date.now() + 5000);
      let calls = 0;
      const spentAfterOne = (dir, args) => (calls++ < 1 ? live(dir, args) : null);
      assert.strictEqual(decide(payload(chain(17), P), P, { git: spentAfterOne }), null, '(g) budget spent mid-call (injected runner): pass');
      assert.ok(calls > 1, '(g) the injected runner must have been asked past its first answer');
      assert.strictEqual(decide(payload(chain(17), P), P, { git: () => null }), null, '(g) budget spent from the start (injected runner): pass');
      console.log('(g) passed: 17 and 40 guarded invocations with only the last in P are refused; a spent git budget lets the call pass');
    }

    // ---------------- (h) no lazy fetch in a partial clone (T-1075) ----------------
    {
      const skipLabel = '[' + 'SKIP' + ']';
      const lfRoot = scratch('mavp-scg-lazy-');
      const SRC = path.join(lfRoot, 'source');
      fs.mkdirSync(SRC);
      initRepo(SRC);
      git(SRC, ['config', 'uploadpack.allowFilter', 'true']);
      const blob = git(SRC, ['rev-parse', 'HEAD~1:f']).trim(); // `one\n`: not in HEAD, so a blob-less clone lacks it
      const hEnv = Object.assign({}, BASE_ENV);
      delete hEnv.GIT_NO_LAZY_FETCH;
      const clone = (name) => {
        const d = path.join(lfRoot, name);
        git(lfRoot, ['clone', '-q', '--filter=blob:none', 'file://' + SRC, d]);
        return d;
      };
      // rev-list --missing=print never fetches: it reports a missing object as `?<id>`.
      const present = (d) => {
        const r = spawnSync('git', ['rev-list', '--objects', '--all', '--missing=print'], { cwd: d, encoding: 'utf8', env: hEnv });
        assert.strictEqual(r.status, 0, `(h) rev-list --missing=print: ${r.stderr}`);
        return !r.stdout.split('\n').includes('?' + blob);
      };
      const probe = clone('probe');
      assert.strictEqual(present(probe), false, '(h) fixture: the blob-less clone must lack the old blob');
      spawnSync('git', ['cat-file', '-t', blob], { cwd: probe, encoding: 'utf8', env: Object.assign({}, hEnv, { GIT_NO_LAZY_FETCH: '1' }) });
      if (present(probe)) {
        const version = spawnSync('git', ['--version'], { encoding: 'utf8', env: BASE_ENV }).stdout.trim();
        console.log(`${skipLabel} (h) the installed git (${version}) does not honour GIT_NO_LAZY_FETCH; the lazy-fetch case stands down`);
      } else {
        const command = 'git checkout ' + blob;
        // as a child process: the installed hook, end to end
        const c1 = clone('child');
        const r = spawnSync('node', [HOOK, c1], { input: JSON.stringify(payload(command, c1)), encoding: 'utf8', env: hEnv, timeout: 20000, cwd: pwn });
        assert.strictEqual(r.status, 0, `(h) child: exit ${r.status}\n${r.stderr}`);
        assert.strictEqual(present(c1), false, '(h) child: the hook fetched the missing blob');
        // in process, through the hook's own default runner
        const c2 = clone('in-process');
        assert.strictEqual(decide(payload(command, c2), c2), null, '(h) a blob id is no commit: pass');
        assert.strictEqual(present(c2), false, '(h) in process: the hook fetched the missing blob');
        // control: the same runner without the variable does fetch it
        const c3 = clone('control');
        const withoutVar = gitEnv();
        delete withoutVar.GIT_NO_LAZY_FETCH;
        assert.strictEqual(decide(payload(command, c3), c3, { git: makeGit(Date.now() + 5000, withoutVar) }), null, '(h) control: pass');
        assert.strictEqual(present(c3), true, '(h) control: without GIT_NO_LAZY_FETCH the runner must have fetched the blob (else this case proves nothing)');
        console.log('(h) passed: in a blob-less clone the hook leaves a missing blob absent (child process and in process); without GIT_NO_LAZY_FETCH its runner fetches it');
      }
    }

    // ---------------- (i) the Main Agent's cd into a linked worktree (T-1087) ----------------
    {
      const MAIN = {};
      const expectCdRefused = (command, cwd, env) => {
        const r = runHook(payload(command, cwd, MAIN), env);
        const where = `FAIL (i) Main Agent: ${JSON.stringify(command)} (cwd ${path.relative(root, cwd) || '.'})`;
        assert.strictEqual(r.status, 2, `${where}: expected exit 2, got ${r.status}\n${r.stderr}`);
        assert.strictEqual(r.stdout, '', `${where}: stdout must be empty`);
        assert.strictEqual(r.stderr, MAIN_AGENT_CD_REFUSAL + '\n', `${where}: the one constant line on stderr`);
      };
      assert.ok(!MAIN_AGENT_CD_REFUSAL.includes('\n'), '(i) the refusal is one line');
      for (const form of ['`git -C <worktree> ...`', 'an absolute path', 'parenthesised subshell `(cd <worktree> && ...)`']) {
        assert.ok(MAIN_AGENT_CD_REFUSAL.includes(form), `(i) the line must name ${form}`);
      }
      fs.mkdirSync(path.join(W, 'sub'));
      fs.mkdirSync(path.join(WI, 'sub'));
      const relWI = path.relative(P, WI);
      const link = path.join(root, 'link-to-worktree');
      fs.symlinkSync(W, link);

      // The known inputs of the contract come first.
      const CD_REFUSED = [
        [`cd ${W} && git status`, P],
        [`cd ${W}`, P],
        [`cd ${WI} && git status`, P],
        [`cd ${relWI}`, P],
        [`cd '${W}/sub'`, P],
        [`cd ${link}`, P],
        [`cd -P -- ${W}`, P],
        [`pushd ${W} >/dev/null`, P],
        [`cd ${W}`, Q],
        [`cd ${W}`, N],
        [`cd ${WI}`, W], // another linked worktree than the one the shell stands in
        [`git status\ncd ${W}\nls`, P],
        [`git status; cd ${W} || exit 1; ls`, P],
        [`cd ${W} && git log | cat`, P], // the pipeline is the second command only
        [`cd ${W}; sleep 0 &`, P], // the background job is the second command only
        [`cd ${P}/.claude && cd worktrees/agent-fixture`, Q],
        [`{ cd ${W}; ls; }`, P],
        [`if [ -d ${W} ]; then cd ${W}; fi`, P],
        [`for i in 1; do cd ${W}; done`, P],
        [`(cd ${W} && ls); cd ${W}`, P],
        [`cd ${W} && ls && cd ${P}`, P], // each cd is judged by itself, not by where the command ends
        [`cd ${W} && cat <<EOF\nbody\nEOF`, P],
      ];
      for (const [command, cwd] of CD_REFUSED) expectCdRefused(command, cwd);

      const CD_ALLOWED = [
        [`(cd ${W} && git status)`, P],
        [`git -C ${W} status`, P],
        [`cd ${W}/sub`, W],
        ['cd sub', W],
        [`cd ${W}`, path.join(W, 'sub')],
        [`cd ${P}`, P],
        [`cd ${P} && git status`, W],
        [`cd ${P}/sub`, P],
        [`cd ${Q}`, P],
        [`cd ${N}`, P],
        // a subshell, a substitution, a pipeline segment, a background list
        [`git status && ( ls; (cd ${W}; ls) )`, P],
        [`x=$(cd ${W} && git rev-parse HEAD); echo "$x"`, P],
        [`echo "$(cd ${W} && pwd)"`, P],
        [`diff <(cd ${W} && ls) <(ls)`, P],
        [`cd ${W} | cat`, P],
        [`ls | cd ${W}`, P],
        [`{ cd ${W}; ls; } | cat`, P],
        [`ls |\nwhile read -r x; do cd ${W}; done`, P],
        [`cd ${W} &`, P],
        [`cd ${W} && npm run dev &`, P],
        [`cd ${W} &&\n\nnpm run dev &`, P],
        [`{ cd ${W}; npm run dev; } &`, P],
        [`if true; then cd ${W}; fi > log 2>&1 &`, P],
        // a subshell's or a pipeline's directory does not leak into a later relative cd
        [`(cd ${P}/.claude); cd worktrees`, P],
        [`cd ${P}/.claude/worktrees | cat; cd agent-fixture`, P],
        // not a cd of this shell
        [`f() { cd ${W}; }`, P],
        [`f () { cd ${W}; }`, P],
        [`f ()\n{\n  cd ${W}\n}`, P],
        [`function f { cd ${W}; }`, P],
        [`function f {\n cd ${W}\n}`, P],
        [`case x in (y) cd ${W} ;; esac`, P],
        [`case x in (y)\n cd ${W}\n esac`, P],
        [`sh -c 'cd ${W} && ls'`, P],
        [`bash -c "cd ${W}"`, P],
        [`eval "cd ${W}"`, P],
        [`echo cd ${W}`, P],
        [`ls # cd ${W}`, P],
        [`cat <<EOF\ncd ${W}\nEOF`, P],
        [`{ cd ${W}; cat <<EOF\nbody\nEOF\n} | cat`, P], // the end of the group is past the here-document
        [`cd ${W} && { cat <<EOF\nbody\nEOF\n} &`, P],
        // a target that is not known
        [`W=${W}; cd "$W"`, P],
        [`cd $(echo ${W})`, P],
        [`cd \`echo ${W}\``, P],
        ['cd ~/task-worktree', P],
        [`cd ${root}/task-w*`, P],
        [`cd ${W} extra`, P],
        ['cd', P], ['cd -', P], ['popd', P], ['pushd +1', P],
        [`cd ${W}/does-not-exist`, P],
        [`cd '${W}`, P],
        [`cd "${W}`, P],
        [`CDPATH=${root} cd task-worktree`, P],
        [`cd ${Q} || cd ../project/${relWI}`, P], // relative after ||: from where is not known
      ];
      for (const [command, cwd] of CD_ALLOWED) expectAllowed(payload(command, cwd, MAIN), `(i) Main Agent: ${JSON.stringify(command)} (cwd ${path.relative(root, cwd)})`);

      // Identity: a sub-agent, and a payload whose identity is in doubt.
      for (const [label, identity] of [['sub-agent', SUB], ['agent_type only', { agent_type: 'qa' }], ['agent_id only', { agent_id: 'a1' }],
        ['empty agent_type', { agent_type: '' }], ['null fields', { agent_type: null, agent_id: null }]]) {
        expectAllowed(payload(`cd ${W}`, P, identity), `(i) ${label}: cd W`);
        expectAllowed(payload(`cd ${W} && git status`, P, identity), `(i) ${label}: cd W && git status`);
      }
      const enter = payload(`cd ${W}`, P, MAIN);
      expectAllowed(Object.assign({}, enter, { tool_name: 'Read' }), '(i) another tool');
      expectAllowed(Object.assign({}, enter, { hook_event_name: 'PostToolUse' }), '(i) another event');
      expectAllowed(Object.assign({}, enter, { cwd: missing }), '(i) cwd does not exist');
      expectAllowed(enter, '(i) GIT_DIR in the environment', Object.assign({}, BASE_ENV, { GIT_DIR: path.join(P, '.git') }));
      expectAllowed(payload('cd ' + relWI, P, MAIN), '(i) CDPATH in the environment', Object.assign({}, BASE_ENV, { CDPATH: root }));

      // A project installed in a linked worktree: its Main Agent may return to its own root.
      assert.strictEqual(decide(payload(`cd ${W}`, N, MAIN), W), null, '(i) the project root itself is a linked worktree: pass');
      assert.strictEqual(decide(payload(`cd ${WI}`, W, MAIN), W), MAIN_AGENT_CD_REFUSAL, '(i) ... and a sibling worktree is still refused');

      // The git budget, and an answer that is missing half way.
      assert.strictEqual(decide(enter, P), MAIN_AGENT_CD_REFUSAL, '(i) decide() refuses');
      assert.strictEqual(decide(enter, P, { git: makeGit(Date.now() - 1) }), null, '(i) budget spent: pass');
      const live = makeGit(Date.now() + 5000);
      let total = 0;
      assert.strictEqual(decide(enter, P, { git: (d, a) => { total++; return live(d, a); } }), MAIN_AGENT_CD_REFUSAL, '(i) counted run refuses');
      for (let n = 0; n < total; n++) {
        let calls = 0;
        assert.strictEqual(decide(enter, P, { git: (d, a) => (calls++ < n ? live(d, a) : null) }), null, `(i) budget spent after ${n} of ${total} git calls: pass`);
      }

      // No payload text reaches a shell, and no git runs without a cd that counts.
      expectAllowed(payload(`cd '${W}$(touch ${pwn}/i1)' && cd "\\\`touch ${pwn}/i2\\\`"`, P, MAIN), '(i) shell text in a target');
      assert.deepStrictEqual(fs.readdirSync(pwn), [], '(i) a payload created a file');
      fs.writeFileSync(gitLog, '');
      for (const command of ['git status', `(cd ${W} && git status)`, `git -C ${W} status`, `echo cd ${W}`]) expectAllowed(payload(command, P, MAIN), `(i) no git: ${command}`, loggedEnv);
      assert.strictEqual(fs.readFileSync(gitLog, 'utf8'), '', '(i) git was started for a command with no cd that counts');
      expectCdRefused(`cd ${W}`, P, loggedEnv);
      assert.ok(fs.readFileSync(gitLog, 'utf8').includes('rev-parse'), '(i) positive control: the logging git wrapper must be reached');
      assert.strictEqual(headOf(P), headBefore, '(i) the fixture HEAD moved');
      console.log(`(i) passed: ${CD_REFUSED.length} Main Agent cd forms refused, ${CD_ALLOWED.length} passed, identity and fail-open cases pass, budget spent after any of ${total} git calls passes. The line:`);
      console.log('    ' + MAIN_AGENT_CD_REFUSAL);
    }

    // ---------------- (j) a cd into a worktree the same command creates (T-1090) ----------------
    {
      const MAIN = {};
      const NEW = path.join(root, 'new-worktree'); // never created: the hook does not run the command
      const EMPTY = path.join(P, 'made-beforehand');
      fs.mkdirSync(EMPTY);
      const linkRoot = path.join(root, 'link-to-root');
      fs.symlinkSync(root, linkRoot);
      const linkSub = path.join(root, 'link-to-sub');
      fs.symlinkSync(path.join(P, 'sub'), linkSub);
      assert.ok(!fs.existsSync(NEW), '(j) fixture: the new path must not exist');

      // The known inputs of the contract come first.
      const ADD_REFUSED = [
        [`git worktree add ${NEW} && cd ${NEW}`, P],
        ['git worktree add ../new-worktree && cd ../new-worktree/scripts', P],
        [`git -C ${P} worktree add ${NEW} -b topic && pushd ${NEW}`, Q],
        [`(cd ${P} && git worktree add ${NEW}) && cd ${NEW}`, Q],
        [`git worktree add ${EMPTY} && cd ${EMPTY}`, P],
        [`cd ${W}`, P],
        // options before and after the path, their values skipped
        [`git worktree add -b topic ${NEW} main && cd ${NEW}`, P],
        [`git worktree add -fB topic ${NEW}; cd ${NEW}`, P],
        [`git worktree add -btopic --lock --reason 'a reason' ${NEW}; cd ${NEW}`, P],
        [`git worktree add ${NEW} --detach --reason=why -q HEAD~1; cd ${NEW}`, P],
        [`git worktree add --no-checkout -- ${NEW} main; cd ${NEW}`, P],
        [`git worktree add ${NEW} -b "$BRANCH" "$REV"; cd ${NEW}`, P], // the path itself is literal
        [`git -c core.quotePath=false worktree add '${NEW} x' 2>/dev/null; cd "${NEW} x"`, P],
        // where the add stands and which work tree it runs in
        [`git worktree add ${NEW} | tail -1; cd ${NEW}`, P],
        [`if git worktree add ${NEW}; then cd ${NEW}; fi`, P],
        [`git -C ${W} worktree add ${NEW}; cd ${NEW}`, Q], // a linked worktree of the same repository
        [`cd ${P}\ngit worktree add ../new-worktree\ncd ../new-worktree`, Q],
        [`git -C ${Q} worktree add ${NEW}-q; git worktree add ${NEW}; cd ${NEW}`, P],
        [`{ cd ${Q}; ls; } | cat; git worktree add ${NEW}; cd ${NEW}`, P], // the pipeline's cd does not leak
        // compared as real paths: a symbolic-linked parent on either side
        [`git worktree add ${linkRoot}/new-worktree; cd ${NEW}`, P],
        [`git worktree add ${NEW}; cd ${linkRoot}/new-worktree/sub`, P],
        [`git -C ${linkSub} worktree add ../in-project; cd ${P}/in-project`, Q], // git reads .. from the real directory
      ];
      for (const [command, cwd] of ADD_REFUSED) {
        const r = runHook(payload(command, cwd, MAIN));
        const where = `FAIL (j) Main Agent: ${JSON.stringify(command)} (cwd ${path.relative(root, cwd)})`;
        assert.strictEqual(r.status, 2, `${where}: expected exit 2, got ${r.status}\n${r.stderr}`);
        assert.strictEqual(r.stdout, '', `${where}: stdout must be empty`);
        assert.strictEqual(r.stderr, MAIN_AGENT_CD_REFUSAL + '\n', `${where}: the one constant line on stderr`);
      }

      const ADD_ALLOWED = [
        [`git worktree add ${NEW} && (cd ${NEW} && ls)`, P],
        [`git worktree add ${NEW} && git -C ${NEW} status`, P],
        [`git worktree add ${NEW}`, P],
        [`mkdir ${NEW} && cd ${NEW}`, P],
        [`git worktree add ${NEW} && cd ${NEW}`, Q],
        [`git -C ${P} worktree add rel && cd rel`, Q], // the cd lands under Q
        [`cd ${NEW}; git worktree add ${NEW}`, P],
        [`cd ${NEW}; git -C ${P} worktree add ${NEW}`, P], // the add's directory is known: only the order lets it pass
        [`NEW=${NEW}; git worktree add "$NEW" && cd ${NEW}`, P],
        [`git worktree add ${NEW} && cd "$NEW"`, P],
        [`git worktree add $OPTS ${NEW} && cd ${NEW}`, P],
        // another path, another verb, a cd that does not count
        [`git worktree add ${NEW} && cd ${NEW}-other`, P],
        [`git worktree add ${NEW}/deep && cd ${NEW}`, P],
        [`git worktree remove ${NEW}; cd ${NEW}`, P],
        [`git worktree add ${NEW} && cd ${NEW} | cat`, P],
        [`git worktree add ${NEW} && cd ${NEW} &`, P],
        [`{ cd ${P}; ls; } | cat; git worktree add ${NEW}; cd ${NEW}`, Q],
        // a doubt
        [`git worktree add --unknown-option ${NEW}; cd ${NEW}`, P],
        [`git worktree add ${NEW} --unknown-option; cd ${NEW}`, P],
        [`git worktree add -xb topic ${NEW}; cd ${NEW}`, P],
        [`git worktree add -b ${NEW}; cd ${NEW}`, P], // the value of -b, no path
        [`git --git-dir=${P}/.git worktree add ${NEW}; cd ${NEW}`, P],
        [`GIT_DIR=${Q}/.git git worktree add ${NEW}; cd ${NEW}`, P],
        [`git -C "$REPO" worktree add ${NEW}; cd ${NEW}`, P],
        [`git -C ${missing} worktree add ${NEW}; cd ${NEW}`, P],
        [`git worktree add '${NEW}; cd ${NEW}`, P],
        [`git worktree add ${NEW}; cd "${NEW}`, P],
        [`git worktree add /${'x/'.repeat(4000)}; cd /${'x/'.repeat(4000)}`, P],
        [`sh -c 'git worktree add ${NEW}'; cd ${NEW}`, P],
        // the other known misses the header names
        [`git worktree add --lock --reason="$WHY" ${NEW}; cd ${NEW}`, P],
        [`env git worktree add ${NEW}; cd ${NEW}`, P],
        [`sudo git worktree add ${NEW}; cd ${NEW}`, P],
        [`time -p git worktree add ${NEW}; cd ${NEW}`, P],
        [`nohup git worktree add ${NEW}; cd ${NEW}`, P],
        [`git worktree move ${NEW} ${NEW}-moved; cd ${NEW}-moved`, P],
        [`git worktree add ${NEW}; cd ${NEW}`, path.join(P, '.git')],
        [`git worktree add ${NEW}; cd ${path.join(root, 'NEW-Worktree')}`, P],
      ];
      for (const [command, cwd] of ADD_ALLOWED) expectAllowed(payload(command, cwd, MAIN), `(j) Main Agent: ${JSON.stringify(command.slice(0, 300))} (cwd ${path.relative(root, cwd)})`);

      const first = payload(ADD_REFUSED[0][0], P, MAIN);
      expectAllowed(payload(ADD_REFUSED[0][0], P, SUB), '(j) a sub-agent payload');
      expectAllowed(payload(ADD_REFUSED[0][0], P, { agent_type: 'qa' }), '(j) agent_type only');

      // A spent budget, and a git call that fails at any point.
      assert.strictEqual(decide(first, P, { git: makeGit(Date.now() - 1) }), null, '(j) budget spent: pass');
      const live = makeGit(Date.now() + 5000);
      let total = 0;
      assert.strictEqual(decide(first, P, { git: (d, a) => { total++; return live(d, a); } }), MAIN_AGENT_CD_REFUSAL, '(j) counted run refuses');
      for (let n = 0; n < total; n++) {
        let calls = 0;
        assert.strictEqual(decide(first, P, { git: (d, a) => (calls++ < n ? live(d, a) : null) }), null, `(j) budget spent after ${n} of ${total} git calls: pass`);
        calls = 0;
        assert.strictEqual(decide(first, P, { git: (d, a) => (calls++ === n ? { status: 128, stdout: '' } : live(d, a)) }), null, `(j) git call ${n + 1} of ${total} fails: pass`);
      }

      // The existing-worktree rule is judged first and costs nothing for the adds; the
      // work for the adds is counted, not timed: the hook looks a path up for them
      // through fs.lstatSync, which nothing else in the Main Agent rule calls.
      const measure = (command, opts) => {
        const seen = { lstat: 0, git: [] };
        const lstatSync = fs.lstatSync;
        fs.lstatSync = (...a) => { seen.lstat++; return lstatSync(...a); };
        try {
          const runner = makeGit(Date.now() + 60000);
          seen.verdict = decide(payload(command, P, MAIN), P, Object.assign({ budgetEnd: Date.now() + 60000, git: (d, a) => { seen.git.push(d); return runner(d, a); } }, opts));
        } finally {
          fs.lstatSync = lstatSync;
        }
        return seen;
      };
      const bare = measure(`cd ${W}`);
      const afterAdds = measure(`git worktree add ${NEW}; git -C ${Q} worktree add ${NEW}; cd ${NEW}; cd ${W}`);
      assert.strictEqual(afterAdds.verdict, MAIN_AGENT_CD_REFUSAL, '(j) adds before a cd into an existing worktree: refused');
      assert.strictEqual(afterAdds.lstat, 0, '(j) the existing-worktree rule refuses before any path of an add is looked up');
      assert.deepStrictEqual(afterAdds.git, bare.git, '(j) ... and with the same git calls as the bare cd');
      const once = measure(`git worktree add ${NEW}; cd ${NEW}`);
      assert.strictEqual(once.verdict, MAIN_AGENT_CD_REFUSAL, '(j) counted run refuses');
      assert.ok(once.lstat > 0, '(j) control: the lookups for an add are counted');
      const many = measure(`git worktree add ${NEW};`.repeat(500) + `cd ${NEW};`.repeat(500));
      assert.strictEqual(many.verdict, MAIN_AGENT_CD_REFUSAL, '(j) 500 adds and 500 cds: refused');
      assert.strictEqual(many.lstat, once.lstat, '(j) each distinct path is looked up once');
      const siblings = measure(Array.from({ length: 500 }, (_, i) => `git worktree add ${NEW}-${i};`).join('') + `cd ${NEW}-499`);
      assert.strictEqual(siblings.verdict, MAIN_AGENT_CD_REFUSAL, '(j) 500 distinct adds: refused');
      assert.strictEqual(siblings.lstat, once.lstat + 499, '(j) a further path in the same directory costs one lookup');
      // One budget for the git calls and the path work: spent, it stops both (the git runner here still answers).
      const spent = measure(`git worktree add ${NEW}; cd ${NEW}`, { budgetEnd: Date.now() - 1 });
      assert.strictEqual(spent.verdict, null, '(j) budget spent before the path work: pass');
      assert.strictEqual(spent.lstat + spent.git.length, 0, '(j) ... with no lookup and no git call');
      const slowEnd = Date.now() + 500;
      const slow = measure(`git worktree add ${NEW}; cd ${NEW}`, { budgetEnd: Date.now() + 400, git: (d, a) => { while (Date.now() < slowEnd) { /* a slow git */ } return live(d, a); } });
      assert.strictEqual(slow.verdict, null, '(j) budget spent by the first git call: pass');

      // No payload text reaches a shell, and no git runs unless a move enters the new path.
      const shellText = `${NEW}\`touch ${pwn}/j1\`$(touch ${pwn}/j2)`;
      const r = runHook(payload(`git worktree add '${shellText}' && cd '${shellText}'`, P, MAIN));
      assert.strictEqual(r.status, 2, '(j) shell text in a quoted path is a literal path');
      assert.strictEqual(r.stderr, MAIN_AGENT_CD_REFUSAL + '\n', '(j) no payload text in the refusal');
      assert.deepStrictEqual(fs.readdirSync(pwn), [], '(j) a payload created a file');
      fs.writeFileSync(gitLog, '');
      for (const command of [`git worktree add ${NEW}`, `git worktree add ${NEW}; cd ${NEW}-other`]) expectAllowed(payload(command, P, MAIN), `(j) no git: ${command}`, loggedEnv);
      assert.strictEqual(fs.readFileSync(gitLog, 'utf8'), '', '(j) git was started though no move enters the new path');
      assert.ok(!fs.existsSync(NEW), '(j) the hook must never run the command');
      console.log(`(j) passed: ${ADD_REFUSED.length} forms refused, ${ADD_ALLOWED.length} passed; identity, a failing git call and a budget spent at any of ${total} git calls pass`);
    }

    console.log('\nAll T-1058 shared-checkout guard hook assertions passed.');
  } catch (e) {
    console.error(e && e.stack ? e.stack : e);
    process.exitCode = 1;
  } finally {
    for (const d of cleanup) fs.rmSync(d, { recursive: true, force: true });
  }
})();
