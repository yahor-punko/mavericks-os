'use strict';
// mavp-declared-in: CLAUDE.md :: Worktree integration
// Regression test: T-971 — .claude/hooks/prepare-commit-msg refuses a raw
// `git cherry-pick` of commits held by a linked worktree when the message has
// no origin record, and stands down everywhere else.
//
// Runs real git in fixture repositories through this repository's own hook
// file, copied into a fixture hooks directory at run time (never
// re-implemented here) and wired through core.hooksPath. The hook source is
// overridable via MAVP_TEST_PCM_HOOK_SRC so the same suite can be run against
// a deliberately mutated copy to show it is able to fail.
//
// Also covers the installer side: fresh install and --update place the hook
// with the executable bit, a foreign file of that name is left byte-identical
// with one notice line, and an adopter-owned .local file is never touched.
//
// Plain node + git subprocess, no npm deps. Every fixture git init pins the
// initial branch (.claude/rules/scripts.md).

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.join(__dirname, '..');
const REAL_HOOK_SRC = path.join(REPO_ROOT, '.claude', 'hooks', 'prepare-commit-msg');
const HOOK_SRC = process.env.MAVP_TEST_PCM_HOOK_SRC
  ? path.resolve(process.env.MAVP_TEST_PCM_HOOK_SRC)
  : REAL_HOOK_SRC;
const INSTALL = path.join(REPO_ROOT, 'scripts', 'mavp-install.js');
assert.ok(fs.existsSync(HOOK_SRC), `hook source not found: ${HOOK_SRC}`);

const tmpDirs = [];
function scratch(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

// A clean git environment: no inherited repository variables, no host config.
function gitEnv(extra) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('GIT_')) env[k] = v;
  }
  return Object.assign(env, {
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    GIT_EDITOR: 'true',
  }, extra || {});
}

function git(cwd, args, extraEnv) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: gitEnv(extraEnv) });
  return { status: r.status, out: r.stdout || '', err: r.stderr || '' };
}

function gitOk(cwd, args, extraEnv) {
  const r = git(cwd, args, extraEnv);
  assert.strictEqual(r.status, 0, `git ${args.join(' ')} failed in ${cwd}: ${r.err}`);
  return r.out.trim();
}

function write(dir, rel, text) {
  fs.writeFileSync(path.join(dir, rel), text, 'utf8');
}

function commitFile(dir, rel, text, msg) {
  write(dir, rel, text);
  gitOk(dir, ['add', rel]);
  gitOk(dir, ['commit', '-q', '-m', msg]);
  return gitOk(dir, ['rev-parse', 'HEAD']);
}

// A primary checkout on main with one base commit, wired to a hooks directory
// holding a copy of the hook under test.
function makeRepo(extraHookFiles) {
  const root = scratch('mavp-pcm-');
  const hooksDir = path.join(root, 'hooks');
  fs.mkdirSync(hooksDir);
  fs.copyFileSync(HOOK_SRC, path.join(hooksDir, 'prepare-commit-msg'));
  fs.chmodSync(path.join(hooksDir, 'prepare-commit-msg'), 0o755);
  const primary = path.join(root, 'primary');
  fs.mkdirSync(primary);
  gitOk(primary, ['init', '-q', '-b', 'main']);
  gitOk(primary, ['config', 'core.hooksPath', hooksDir]);
  gitOk(primary, ['config', 'commit.gpgsign', 'false']);
  commitFile(primary, 'base.txt', 'line one\nline two\nline three\n', 'base commit');
  // adopter-owned extras go in after the base commit so a failing one cannot block the fixture setup
  for (const [name, body, mode] of extraHookFiles || []) {
    fs.writeFileSync(path.join(hooksDir, name), body);
    fs.chmodSync(path.join(hooksDir, name), mode);
  }
  return { root, hooksDir, primary };
}

function addWorktree(repo, name, args, commitish) {
  const dir = path.join(repo.root, name);
  gitOk(repo.primary, ['worktree', 'add', '-q', ...args, dir, ...(commitish ? [commitish] : [])]);
  return dir;
}

let failures = 0;
function check(condition, message) {
  if (!condition) {
    failures += 1;
    console.error('FAIL: ' + message);
  } else {
    console.log('PASS: ' + message);
  }
}

function headOf(dir) {
  return gitOk(dir, ['rev-parse', 'HEAD']);
}

function statusClean(dir) {
  return gitOk(dir, ['status', '--porcelain']) === '';
}

function recordLine(sha) {
  return `(cherry picked from commit ${sha})`;
}

function hasWholeLine(text, line) {
  return text.split('\n').some((l) => l === line);
}

try {
  // ---- (a), (b): refusal of a raw pick, abort, then a -x pick lands ----
  {
    const repo = makeRepo();
    const wt = addWorktree(repo, 'wt-feature', ['-b', 'feature']);
    const picked = commitFile(wt, 'feature.txt', 'feature\n', 'feature commit');
    const headBefore = headOf(repo.primary);

    const r = git(repo.primary, ['cherry-pick', picked]);
    check(r.status !== 0, `(a) raw pick of a linked-worktree commit exits non-zero (got ${r.status})`);
    check(headOf(repo.primary) === headBefore, '(a) HEAD is unchanged after the refused pick');
    const refusal = r.err.split('\n').find((l) => l.startsWith('PICK REFUSED:')) || '';
    console.log('refusal line: ' + refusal);
    check(refusal !== '', '(a) stderr carries a line beginning "PICK REFUSED:"');
    check(refusal.includes(picked), '(a) the refusal line names the full commit hash');
    check(refusal.includes('git cherry-pick --abort'), '(a) the refusal line names "git cherry-pick --abort"');
    check(refusal.includes('./scripts/mavp-operator --integrate'), '(a) the refusal line names "./scripts/mavp-operator --integrate"');
    check(fs.existsSync(path.join(repo.primary, '.git', 'CHERRY_PICK_HEAD')), '(a) the refused pick is left in progress');

    const abort = git(repo.primary, ['cherry-pick', '--abort']);
    check(abort.status === 0, `(b) git cherry-pick --abort succeeds (got ${abort.status}: ${abort.err})`);
    check(statusClean(repo.primary), '(b) the tree is clean after the abort');
    check(headOf(repo.primary) === headBefore, '(b) HEAD is still unchanged after the abort');

    const x = git(repo.primary, ['cherry-pick', '-x', picked]);
    check(x.status === 0, `(b) the same commit picked with -x lands (got ${x.status}: ${x.err})`);
    check(headOf(repo.primary) !== headBefore, '(b) HEAD moved after the -x pick');
    check(hasWholeLine(gitOk(repo.primary, ['log', '-1', '--format=%B']), recordLine(picked)), '(b) the landed commit carries the origin record as a whole line');

    // The hook only runs shell and plumbing when no pick is in progress: a plain commit passes (d).
    const plain = commitFile(repo.primary, 'plain.txt', 'plain\n', 'plain commit');
    check(plain !== headBefore, '(d) a plain commit passes untouched');

    // A revert passes untouched (d).
    const rev = git(repo.primary, ['revert', '--no-edit', 'HEAD']);
    check(rev.status === 0, `(d) a revert passes untouched (got ${rev.status}: ${rev.err})`);
  }

  // ---- (c): a conflicting -x pick, resolved and continued, lands with the record ----
  {
    const repo = makeRepo();
    const wt = addWorktree(repo, 'wt-conflict', ['-b', 'feature']);
    const picked = commitFile(wt, 'base.txt', 'line one\nworktree two\nline three\n', 'worktree edit');
    commitFile(repo.primary, 'base.txt', 'line one\nprimary two\nline three\n', 'primary edit');
    const pick = git(repo.primary, ['cherry-pick', '-x', picked]);
    check(pick.status !== 0 && fs.existsSync(path.join(repo.primary, '.git', 'CHERRY_PICK_HEAD')),
      '(c) the conflicting -x pick stops with the pick in progress');
    write(repo.primary, 'base.txt', 'line one\nresolved two\nline three\n');
    gitOk(repo.primary, ['add', 'base.txt']);
    const cont = git(repo.primary, ['cherry-pick', '--continue']);
    check(cont.status === 0, `(c) the resolved pick continues (got ${cont.status}: ${cont.err})`);
    check(hasWholeLine(gitOk(repo.primary, ['log', '-1', '--format=%B']), recordLine(picked)), '(c) the continued commit carries the origin record');
  }

  // ---- (d): picks and rebases that must pass untouched ----
  {
    const repo = makeRepo();
    // a linked worktree exists, one commit ahead on its own branch
    const wt = addWorktree(repo, 'wt-feature', ['-b', 'feature']);
    commitFile(wt, 'feature.txt', 'feature\n', 'feature commit');
    // an ordinary branch, checked out in no linked worktree
    gitOk(repo.primary, ['checkout', '-q', '-b', 'side']);
    const sidePick = commitFile(repo.primary, 'side.txt', 'side\n', 'side commit');
    gitOk(repo.primary, ['checkout', '-q', 'main']);

    const before = headOf(repo.primary);
    const ordinary = git(repo.primary, ['cherry-pick', sidePick]);
    check(ordinary.status === 0, `(d) a raw pick from an ordinary branch no linked worktree holds passes (got ${ordinary.status}: ${ordinary.err})`);
    check(headOf(repo.primary) !== before && !ordinary.err.includes('PICK REFUSED'), '(d) the ordinary-branch pick landed without a refusal');

    // a raw pick made inside a linked worktree
    const wtBefore = headOf(wt);
    const inWt = git(wt, ['cherry-pick', sidePick]);
    check(inWt.status === 0, `(d) a raw pick made inside a linked worktree passes (got ${inWt.status}: ${inWt.err})`);
    check(headOf(wt) !== wtBefore, '(d) the in-worktree pick landed');
  }

  {
    // a rebase in the primary replays a commit contained in a linked worktree's HEAD
    const repo = makeRepo();
    gitOk(repo.primary, ['checkout', '-q', '-b', 'topic']);
    const replayed = commitFile(repo.primary, 'topic.txt', 'topic\n', 'topic commit');
    const wt = addWorktree(repo, 'wt-detached', ['--detach'], 'topic');
    check(headOf(wt) === replayed, 'fixture: the linked worktree HEAD holds the commit the rebase will replay');
    gitOk(repo.primary, ['checkout', '-q', 'main']);
    commitFile(repo.primary, 'main-only.txt', 'main\n', 'main advances');
    gitOk(repo.primary, ['checkout', '-q', 'topic']);
    const rb = git(repo.primary, ['rebase', 'main']);
    check(rb.status === 0, `(d) a rebase replaying a linked-worktree-held commit passes (got ${rb.status}: ${rb.err})`);
    check(!rb.err.includes('PICK REFUSED'), '(d) the rebase prints no refusal');
    check(headOf(repo.primary) !== replayed && gitOk(repo.primary, ['log', '-1', '--format=%s']) === 'topic commit', '(d) the rebase replayed the commit');
  }

  // ---- (h): the adopter-owned .local file ----
  {
    const argsFile = scratch('mavp-pcm-args-');
    const argsPath = path.join(argsFile, 'args.txt');
    const okLocal = `#!/bin/sh\nprintf '%s\\n' "$#" "$2" > '${argsPath}'\nexit 0\n`;
    const repo = makeRepo([['prepare-commit-msg.local', okLocal, 0o755]]);
    const c = commitFile(repo.primary, 'a.txt', 'a\n', 'commit with a passing local');
    check(c !== '' && fs.existsSync(argsPath), '(h) an executable .local runs after the framework check');
    const argLines = fs.existsSync(argsPath) ? fs.readFileSync(argsPath, 'utf8').split('\n') : [];
    check(argLines[0] === '2' || argLines[0] === '1' || argLines[0] === '3', '(h) the .local receives the hook arguments (' + argLines[0] + ' of them)');
  }
  {
    const repo = makeRepo([['prepare-commit-msg.local', '#!/bin/sh\necho local-says-no >&2\nexit 7\n', 0o755]]);
    write(repo.primary, 'b.txt', 'b\n');
    gitOk(repo.primary, ['add', 'b.txt']);
    const before = headOf(repo.primary);
    const r = git(repo.primary, ['commit', '-q', '-m', 'blocked by local']);
    check(r.status !== 0 && r.err.includes('local-says-no'), '(h) a failing .local propagates its non-zero exit and blocks the commit');
    check(headOf(repo.primary) === before, '(h) no commit landed when the .local failed');
  }
  {
    const repo = makeRepo([['prepare-commit-msg.local', '#!/bin/sh\nexit 7\n', 0o644]]);
    write(repo.primary, 'c.txt', 'c\n');
    gitOk(repo.primary, ['add', 'c.txt']);
    const r = git(repo.primary, ['commit', '-q', '-m', 'local not executable']);
    check(r.status === 0 && r.err.includes('not executable'), '(h) a non-executable .local is skipped with a warning');
  }
  {
    // the refusal itself never reaches the .local
    const marker = path.join(scratch('mavp-pcm-mk-'), 'ran');
    const repo = makeRepo([['prepare-commit-msg.local', `#!/bin/sh\ntouch '${marker}'\nexit 0\n`, 0o755]]);
    const wt = addWorktree(repo, 'wt-feature', ['-b', 'feature']);
    const picked = commitFile(wt, 'feature.txt', 'feature\n', 'feature commit');
    fs.rmSync(marker, { force: true });
    const r = git(repo.primary, ['cherry-pick', picked]);
    check(r.status !== 0 && !fs.existsSync(marker), '(h) a refused pick does not run the .local');
  }

  // ---- (g), (h): installer behaviour, through the real installer ----
  {
    const adopter = scratch('mavp-pcm-adopter-');
    const hooks = path.join(adopter, '.claude', 'hooks');
    const run = (args) => spawnSync('node', [INSTALL, ...args], { encoding: 'utf8', env: gitEnv() });
    const fresh = run([adopter, '--stale-source-ok']);
    check(fresh.status === 0, `(g) fresh install exits 0 (got ${fresh.status}: ${fresh.stderr})`);
    const placed = path.join(hooks, 'prepare-commit-msg');
    check(fs.existsSync(placed) && (fs.statSync(placed).mode & 0o111) === 0o111, '(g) fresh install places the hook with the executable bit');
    check(fs.readFileSync(placed, 'utf8') === fs.readFileSync(REAL_HOOK_SRC, 'utf8'), '(g) the placed hook is the framework file');

    fs.rmSync(placed, { force: true });
    const upd = run(['--update', adopter, '--stale-source-ok']);
    check(upd.status === 0, `(g) --update exits 0 (got ${upd.status}: ${upd.stderr})`);
    check(fs.existsSync(placed) && (fs.statSync(placed).mode & 0o111) === 0o111, '(g) --update places the hook with the executable bit');

    // a framework hook of an older version (marker present) is overwritten by --update
    fs.writeFileSync(placed, '#!/bin/sh\n# mavp-managed-hook: prepare-commit-msg\n# an older framework version\nexit 0\n');
    run(['--update', adopter, '--stale-source-ok']);
    check(fs.readFileSync(placed, 'utf8') === fs.readFileSync(REAL_HOOK_SRC, 'utf8'), '(h) --update refreshes a framework-managed hook that carries the marker');

    // a foreign file of that name stays byte-identical on --update, with one notice line
    const foreign = '#!/bin/sh\n# the adopter\'s own hook\nexit 0\n';
    fs.writeFileSync(placed, foreign);
    fs.chmodSync(placed, 0o750);
    const localBody = '#!/bin/sh\n# adopter local check\nexit 0\n';
    const localPath = path.join(hooks, 'prepare-commit-msg.local');
    fs.writeFileSync(localPath, localBody);
    const upd2 = run(['--update', adopter, '--stale-source-ok']);
    check(fs.readFileSync(placed, 'utf8') === foreign, '(h) --update leaves a foreign prepare-commit-msg byte-identical');
    const notice = (upd2.stdout || '').split('\n').filter((l) => l.includes('prepare-commit-msg') && l.includes('.local'));
    check(notice.length === 1, `(h) --update prints one line naming the file and the local-file alternative (got ${notice.length})`);
    check(fs.readFileSync(localPath, 'utf8') === localBody, '(h) --update never touches prepare-commit-msg.local');

    // same on a fresh install into a directory that already holds a foreign file
    const adopter2 = scratch('mavp-pcm-adopter2-');
    fs.mkdirSync(path.join(adopter2, '.claude', 'hooks'), { recursive: true });
    const placed2 = path.join(adopter2, '.claude', 'hooks', 'prepare-commit-msg');
    fs.writeFileSync(placed2, foreign);
    const fresh2 = run([adopter2, '--stale-source-ok']);
    check(fresh2.status === 0 && fs.readFileSync(placed2, 'utf8') === foreign, '(h) fresh install leaves a foreign prepare-commit-msg byte-identical');
    const notice2 = (fresh2.stdout || '').split('\n').filter((l) => l.includes('prepare-commit-msg') && l.includes('.local'));
    check(notice2.length === 1, `(h) fresh install prints one line naming the file and the local-file alternative (got ${notice2.length})`);
  }

  // ---- (g): tracked mode and classification ----
  {
    const rel = '.claude/hooks/prepare-commit-msg';
    check((fs.statSync(REAL_HOOK_SRC).mode & 0o111) === 0o111, '(g) the hook file is executable on disk');
    const ls = git(REPO_ROOT, ['ls-files', '-s', '--', rel]);
    if (ls.out.trim()) check(ls.out.startsWith('100755 '), `(g) the hook is tracked at mode 100755 (got ${ls.out.slice(0, 7)})`);
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'publish-manifest.json'), 'utf8'));
    check(manifest.ship.includes(rel), '(g) the hook is classified ship');
    const lib = require('./mavp-operator-lib.js');
    check(lib.HOOK_NAMES.includes('prepare-commit-msg'), '(g) the installer hook-name list includes the hook');
  }

  // ---- (e): the header names what it relies on ----
  {
    const src = fs.readFileSync(REAL_HOOK_SRC, 'utf8');
    check(/Worktree integration/.test(src) && /CLAUDE\.md/.test(src), '(e) the header names the CLAUDE.md Worktree integration convention');
    check(/OBSERVED/.test(src) && /not(?:\s|#)+guaranteed/.test(src), '(e) the header says the git behaviours are observed, not guaranteed');
    check(/no-commit pick/.test(src) && /residual/.test(src), '(e) the header states the no-commit-pick residual');
  }

  // ======== T-986 cases ========
  const T986_REFUSAL = 'PICK REFUSED:';
  const refusalOf = (r) => r.err.split('\n').find((l) => l.startsWith(T986_REFUSAL)) || '';

  // ---- T-986 (a), (b): primary on a release branch cut from main's first commit,
  // main one commit further, a linked worktree branched from main's tip with one commit of its own ----
  {
    const repo = makeRepo();
    gitOk(repo.primary, ['branch', 'release']); // cut from main's first commit
    const mainNew = commitFile(repo.primary, 'main-new.txt', 'main new\n', 'main one commit further');
    gitOk(repo.primary, ['checkout', '-q', 'release']);
    const wt = addWorktree(repo, 'wt-from-main', ['-b', 'wtbranch'], 'main');
    const wtCommit = commitFile(wt, 'wt-own.txt', 'worktree own\n', 'worktree own commit');
    const before = headOf(repo.primary);

    const a = git(repo.primary, ['cherry-pick', mainNew]);
    check(a.status === 0, `T-986 (a) a raw pick of main's newer commit lands at exit 0 (got ${a.status}: ${a.err})`);
    check(!a.err.includes(T986_REFUSAL), 'T-986 (a) the raw pick of main\'s newer commit prints no PICK REFUSED line');
    check(headOf(repo.primary) !== before, 'T-986 (a) HEAD moved after the raw pick of main\'s newer commit');

    // (b) the worktree's own commit is still refused, with a reason that is true for the narrowed condition
    const before2 = headOf(repo.primary);
    const b = git(repo.primary, ['cherry-pick', wtCommit]);
    check(b.status !== 0, `T-986 (b) a raw pick of the worktree's own commit exits non-zero (got ${b.status})`);
    check(headOf(repo.primary) === before2, 'T-986 (b) HEAD is unchanged after the refused pick');
    const line = refusalOf(b);
    check(line !== '' && line.includes(wtCommit), 'T-986 (b) stderr carries a PICK REFUSED line naming the commit');
    check(/held only by a linked worktree/.test(line) && /no branch outside the linked worktrees/.test(line)
      && /no remote-tracking branch/.test(line) && /no tag/.test(line),
    'T-986 (b) the refusal reason states the narrowed condition (held only by a linked worktree; no ordinary branch, remote-tracking branch or tag)');
    check(git(repo.primary, ['cherry-pick', '--abort']).status === 0, 'T-986 (b) the refused pick aborts cleanly');
    const bx = git(repo.primary, ['cherry-pick', '-x', wtCommit]);
    check(bx.status === 0, `T-986 (b) the same pick with -x lands (got ${bx.status}: ${bx.err})`);
    check(headOf(repo.primary) !== before2, 'T-986 (b) HEAD moved after the -x pick');
  }

  // ---- T-986 (c): a linked worktree holds the commit, and one ordinary ref of each kind also does: the pick passes ----
  for (const kind of ['a local branch checked out in no linked worktree', 'a remote-tracking branch', 'a tag']) {
    const repo = makeRepo();
    const wt = addWorktree(repo, 'wt-feature', ['-b', 'feature']);
    const picked = commitFile(wt, 'feature.txt', 'feature\n', 'feature commit');
    if (kind.startsWith('a local')) gitOk(repo.primary, ['branch', 'side', picked]);
    else if (kind.startsWith('a remote')) gitOk(repo.primary, ['update-ref', 'refs/remotes/origin/feature', picked]);
    else gitOk(repo.primary, ['tag', 'v-fixture', picked]);
    const before = headOf(repo.primary);
    const r = git(repo.primary, ['cherry-pick', picked]);
    check(r.status === 0 && !r.err.includes(T986_REFUSAL), `T-986 (c) a raw pick passes when ${kind} also contains the commit (got ${r.status}: ${r.err})`);
    check(headOf(repo.primary) !== before, `T-986 (c) the pick landed when ${kind} also contains the commit`);
  }

  // ---- T-986 (d): the only refs containing the commit are branches checked out in linked worktrees: refused, the documented limit ----
  {
    const repo = makeRepo();
    const wt = addWorktree(repo, 'wt-one', ['-b', 'feature']);
    const picked = commitFile(wt, 'feature.txt', 'feature\n', 'feature commit');
    addWorktree(repo, 'wt-two', ['-b', 'feature-two'], 'feature');
    const before = headOf(repo.primary);
    const r = git(repo.primary, ['cherry-pick', picked]);
    check(r.status !== 0 && refusalOf(r).startsWith(T986_REFUSAL), `T-986 (d) a raw pick is refused when only linked-worktree branches contain the commit (got ${r.status})`);
    check(headOf(repo.primary) === before, 'T-986 (d) HEAD is unchanged after the refusal');
  }

  // ---- T-986 (e): a commit held only by a linked worktree whose HEAD is detached is refused ----
  {
    const repo = makeRepo();
    const wt = addWorktree(repo, 'wt-detached', ['--detach'], 'main');
    const picked = commitFile(wt, 'detached.txt', 'detached\n', 'detached-only commit');
    check(gitOk(repo.primary, ['for-each-ref', '--contains', picked, '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags']) === '',
      'fixture: no branch, remote-tracking branch or tag contains the detached-only commit');
    const before = headOf(repo.primary);
    const r = git(repo.primary, ['cherry-pick', picked]);
    check(r.status !== 0 && refusalOf(r).startsWith(T986_REFUSAL), `T-986 (e) a raw pick of a commit held only by a detached linked worktree is refused (got ${r.status})`);
    check(headOf(repo.primary) === before, 'T-986 (e) HEAD is unchanged after the refusal');
  }

  // ---- T-986 (f): the header restates the fourth condition and names the path-newline assumption ----
  {
    const src = fs.readFileSync(REAL_HOOK_SRC, 'utf8');
    const header = src.split('\n').filter((l) => l.startsWith('#')).map((l) => l.replace(/^#\s?/, '')).join(' ').replace(/\s+/g, ' ');
    check(/no branch outside the linked worktrees, no remote-tracking branch\s+and no tag contains it/.test(header),
      'T-986 (f) the header restates the fourth condition (no ordinary branch, remote-tracking branch or tag contains the commit)');
    check(/paths are ASSUMED to contain no newline/.test(header) && /does not quote it/.test(header) && /add or hide an entry/.test(header),
      'T-986 (f) the header lists the newline-free worktree-path assumption, the unquoted list form, and the add-or-hide effect');
  }

  // ---- T-986 (g): no pick in progress runs no ref enumeration; with a pick it runs only after a containing linked worktree is found ----
  {
    // git prepends its own exec path to PATH for a hook, so a PATH shim is bypassed; GIT_TRACE is inherited by
    // every child git process, the hook's own calls included, and names each built-in it runs.
    const traceDir = scratch('mavp-pcm-trace-');
    const logPath = path.join(traceDir, 'git-trace.log');
    const shimEnv = { GIT_TRACE: logPath };
    const enumerated = () => fs.existsSync(logPath) && /built-in: git for-each-ref/.test(fs.readFileSync(logPath, 'utf8'));
    const reset = () => fs.rmSync(logPath, { force: true });

    const repo = makeRepo();
    const wt = addWorktree(repo, 'wt-feature', ['-b', 'feature']);
    const held = commitFile(wt, 'feature.txt', 'feature\n', 'feature commit');
    gitOk(repo.primary, ['checkout', '-q', '-b', 'side']);
    const free = commitFile(repo.primary, 'side.txt', 'side\n', 'side commit');
    gitOk(repo.primary, ['checkout', '-q', 'main']);

    reset();
    write(repo.primary, 'plain.txt', 'plain\n');
    gitOk(repo.primary, ['add', 'plain.txt'], shimEnv);
    gitOk(repo.primary, ['commit', '-q', '-m', 'plain commit'], shimEnv);
    check(fs.existsSync(logPath) && /built-in: git rev-parse/.test(fs.readFileSync(logPath, 'utf8')) && !enumerated(), '(g) T-986 a plain commit runs the hook through git plumbing only, with no ref enumeration');

    reset();
    const pickFree = git(repo.primary, ['cherry-pick', free], shimEnv);
    check(pickFree.status === 0 && fs.existsSync(logPath) && !enumerated(), '(g) T-986 a pick of a commit no linked worktree holds runs no ref enumeration');

    reset();
    const pickHeld = git(repo.primary, ['cherry-pick', held], shimEnv);
    check(pickHeld.status !== 0 && enumerated(), '(g) T-986 the ref enumeration runs once a linked worktree containing the commit is found');
  }

  // ---- T-986 (h): an unreadable foreign hook file is treated as foreign by install and --update ----
  {
    const faultDir = scratch('mavp-pcm-fault-');
    const preload = path.join(faultDir, 'read-fault.js');
    fs.writeFileSync(preload, [
      "const fs = require('fs'); const real = fs.readFileSync;",
      'fs.readFileSync = function (p) {',
      "  if (String(p) === process.env.FIXTURE_READ_FAULT) { const e = new Error('EACCES: permission denied, open'); e.code = 'EACCES'; throw e; }",
      '  return real.apply(this, arguments);',
      '};',
      '',
    ].join('\n'));
    const foreignBody = '#!/bin/sh\n# the adopter\'s own hook, unreadable to the installer\nexit 0\n';
    const privileged = typeof process.getuid === 'function' && process.getuid() === 0;

    for (const how of ['mode 000', 'injected read error']) {
      for (const leg of ['fresh install', '--update']) {
        const label = `T-986 (h) ${leg}, unreadable foreign hook (${how})`;
        if (how === 'mode 000' && privileged) {
          console.log(`SKIP-NOTE: ${label} not run as a privileged user; the injected leg covers it`);
          continue;
        }
        const adopter = scratch('mavp-pcm-unread-');
        gitOk(adopter, ['init', '-q', '-b', 'main']);
        const hooks = path.join(adopter, '.claude', 'hooks');
        const placed = path.join(hooks, 'prepare-commit-msg');
        const run = (extraEnv, nodeArgs, args) => spawnSync(process.execPath, [...nodeArgs, INSTALL, ...args], { cwd: adopter, encoding: 'utf8', env: gitEnv(extraEnv), timeout: 120000 });
        if (leg === '--update') {
          const first = run({}, [], [adopter, '--stale-source-ok']);
          assert.strictEqual(first.status, 0, `fixture install failed: ${first.stderr}`);
          fs.rmSync(path.join(hooks, 'pre-commit'), { force: true });
          fs.rmSync(path.join(hooks, 'pre-push'), { force: true });
          gitOk(adopter, ['config', '--unset', 'core.hooksPath']);
        } else {
          fs.mkdirSync(hooks, { recursive: true });
        }
        fs.writeFileSync(placed, foreignBody);
        fs.chmodSync(placed, how === 'mode 000' ? 0o000 : 0o640);
        const modeBefore = fs.statSync(placed).mode & 0o777;
        let nodeArgs = [];
        let env = {};
        if (how === 'mode 000') {
          let readable = true;
          try { fs.readFileSync(placed); } catch { readable = false; }
          if (readable) { console.log(`SKIP-NOTE: ${label} — mode 000 is still readable here`); fs.chmodSync(placed, 0o640); continue; }
        } else {
          nodeArgs = ['--require', preload];
          env = { FIXTURE_READ_FAULT: placed };
        }
        const r = run(env, nodeArgs, leg === '--update' ? ['--update', adopter, '--stale-source-ok'] : [adopter, '--stale-source-ok']);
        const all = (r.stdout || '') + (r.stderr || '');
        check(r.status === 0, `${label}: exits 0 as for a readable foreign file (got ${r.status}) ${r.status === 0 ? '' : all.split('\n').filter((l) => /fail|EACCES/.test(l)).join(' | ')}`);
        const notice = all.split('\n').filter((l) => l.includes('prepare-commit-msg') && l.includes('.local'));
        check(notice.length === 1, `${label}: prints the one foreign-file notice line naming it (got ${notice.length})`);
        check((fs.statSync(placed).mode & 0o777) === modeBefore, `${label}: leaves the file mode unchanged`);
        fs.chmodSync(placed, 0o640);
        check(fs.readFileSync(placed, 'utf8') === foreignBody, `${label}: leaves the file bytes unchanged`);
        check(fs.existsSync(path.join(hooks, 'pre-commit')) && fs.existsSync(path.join(hooks, 'pre-push')), `${label}: installs pre-commit and pre-push`);
        check(git(adopter, ['config', 'core.hooksPath']).out.trim() === '.claude/hooks/', `${label}: leaves core.hooksPath set to .claude/hooks/`);
      }
    }
  }
} finally {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log('\nPASS: test-prepare-commit-msg-guard');
