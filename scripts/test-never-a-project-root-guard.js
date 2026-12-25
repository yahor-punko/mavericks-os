'use strict';
// Regression test: T-624 — Mutating operator commands refuse a
// never-a-project repo root; repo-identity line duplicated to stderr.
//
// Covers:
//   1. Unit: checkNeverAProjectRoot() discriminator (a) — PROCESS_STATE.json
//      exists and carries the literal shipped placeholder in mavericks_version.
//   2. Unit: checkNeverAProjectRoot() discriminator (a) negative — a real
//      version string proceeds (not blocked).
//   3. Unit: checkNeverAProjectRoot() — a MISSING PROCESS_STATE.json never
//      triggers discriminator (a).
//   4. Unit: checkNeverAProjectRoot() discriminator (b) — root realpath-equals
//      an injected $HOME/.mavericks (no real ~/.mavericks needed).
//   5. Unit: guardMutatingRoot() override env var permits the write.
//   6. Unit: printRepoIdentityHeader({mutating:true}) duplicates its line to
//      stderr; printRepoIdentityHeader() (no options / mutating:false) stays
//      stdout-only (read-only-surface shape, unchanged).
//   7. RED end-to-end: --set-status against a fixture repo whose
//      PROCESS_STATE.json carries the placeholder exits 1 BEFORE any file
//      write (BACKLOG.md/TASK_STATUS.md byte-identical after), and stderr
//      names the resolved path.
//   8. GREEN end-to-end: the canonical repo shape (real version string)
//      proceeds — --set-status actually updates the Status field.
//   9. GREEN end-to-end: the override env var permits the fixture write even
//      though PROCESS_STATE.json still carries the placeholder.
//
// T-670 additions — discriminator (c), linked-worktree refusal:
//  10. RED end-to-end + unit: a real `git worktree add` linked worktree
//      blocks (discriminator "linked_worktree", primaryWorktreePath set);
//      --set-status pointed at the linked worktree exits 1 BEFORE any file
//      write, byte-unchanged, stderr names the primary checkout path.
//  11. GREEN end-to-end: the override env var permits the write against the
//      same linked-worktree root.
//  12. GREEN end-to-end + unit: the PRIMARY checkout of that same repo
//      proceeds (not blocked) and --set-status actually updates Status.
//  13. Unit: bare-repo-plus-worktrees layout (git init --bare, then `git
//      worktree add` off the bare clone) proceeds — the bare-primary
//      exemption, so this layout is never permanently blocked.
//  14. Unit: a non-git directory (and one that no longer exists) proceeds
//      without throwing — listGitWorktrees()/checkNeverAProjectRoot() degrade
//      silently.
//
// T-743 additions — discriminator (d), CALLER-side refusal. Discriminators
// (a)-(c) judge only the write TARGET, and a primary checkout is a perfectly
// valid target, so a worktree sub-agent invoking a gated operator script by
// absolute path into the shared primary checkout passed the guard. That is
// the vector of the one successful worktree escape (a strategy note written
// into the primary checkout's tracked PROCESS_STATE.json).
//  15. RED unit + end-to-end: cwd inside a linked worktree while the target
//      is that repo's primary checkout blocks (discriminator
//      "caller_in_linked_worktree", both callerWorktreePath and
//      primaryWorktreePath set); --set-strategy-note (the actual escape
//      vector) refuses exit 1 BEFORE any write, with the primary's
//      PROCESS_STATE.json byte-identical, and the refusal naming the caller
//      worktree path, the targeted primary path, and a one-line remedy.
//  15b. RED (THE ANTI-INERTNESS CASE): the same block from a nested
//      SUBDIRECTORY of the linked worktree. `git worktree list` reports
//      worktree ROOTS while a sub-agent's cwd is frequently a subdirectory,
//      so an implementation comparing cwd for exact equality against a
//      worktree-list entry would pass Test 15 and never fire in the field.
//      This part asserts that no worktree-list entry equals the subdirectory
//      (i.e. exact equality provably could not have matched) AND that the
//      guard still blocks.
//  16. FALSE-POSITIVE 1: cwd at the primary's own root, target = primary —
//      proceeds unrefused and --set-strategy-note actually writes.
//  17. FALSE-POSITIVE 2 (cross-repo): cwd inside repo X's linked worktree
//      while the target is a SEPARATE validly-adopted repo Y — proceeds. Y
//      carries a real mavericks_version (asserted) so discriminator (a)
//      cannot mask the result and hand this part a false pass.
//  18. FALSE-POSITIVE 3: bare-primary layout — cwd inside a worktree off a
//      bare primary proceeds for any in-repo target (the same exemption
//      discriminator (c) already makes).
//  19. FALSE-POSITIVE 4: a real mutating ritual (--set-strategy-note, the
//      escape script itself) on a validly-adopted primary checkout, run from
//      that primary's own cwd, proceeds unrefused and writes.
//  20. Unit: discriminator (d) degrades silently to not-blocked on a non-git
//      cwd, a removed cwd, and an empty-string cwd.
//  21. Unit: the MAVERICKS_ALLOW_NEVER_PROJECT_ROOT override still bypasses
//      discriminator (d) (checked in guardMutatingRoot() BEFORE any
//      discriminator runs — ordering unchanged by T-743).
//
// T-1084 additions - the worktree remedy names the subshell form:
//  22. (extended) the placeholder and dot_mavericks refusals are pinned byte
//      for byte.
//  23. A coordinator standing in a linked worktree: the guard blocks and both
//      worktree discriminators print the whole contract refusal, subshell
//      statement included; the same call with the caller at the primary
//      checkout (what the advised subshell does) is not blocked.
//
// T-1091 addition - the step when the harness refuses the subshell too:
//  23. (extended) both worktree remedies close with that statement, after the
//      subshell statement, on the same one line.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');

const {
  checkNeverAProjectRoot,
  guardMutatingRoot,
  printRepoIdentityHeader,
  listGitWorktrees,
  gitWorktreeToplevel,
  NEVER_PROJECT_ROOT_OVERRIDE_ENV,
  NEVER_PROJECT_VERSION_PLACEHOLDER,
} = require('./mavp-operator-lib.js');

const SCRIPTS_DIR = __dirname;
const SET_STATUS_PATH = path.join(SCRIPTS_DIR, 'mavp-operator-set-status.js');
// T-743: the escape vector was a gated ritual script invoked by absolute path
// from inside a worktree. --set-strategy-note is that exact script, and it
// writes PROCESS_STATE.json directly (no validator run, so its exit code is
// its own), which makes it the faithful end-to-end vehicle for (d).
const SET_STRATEGY_NOTE_PATH = path.join(SCRIPTS_DIR, 'mavp-operator-set-strategy-note.js');
const NODE_BIN = process.execPath;

function readUtf8(p) { return fs.readFileSync(p, 'utf8'); }
function writeUtf8(p, c) { fs.writeFileSync(p, c, 'utf8'); }

function captureStdout(fn) {
  const originalWrite = process.stdout.write;
  let captured = '';
  process.stdout.write = (chunk, ...args) => { captured += chunk; return true; };
  try { fn(); } finally { process.stdout.write = originalWrite; }
  return captured;
}

function captureStdoutAndStderr(fn) {
  const originalOut = process.stdout.write;
  const originalErr = process.stderr.write;
  let out = '';
  let err = '';
  process.stdout.write = (chunk, ...args) => { out += chunk; return true; };
  process.stderr.write = (chunk, ...args) => { err += chunk; return true; };
  try { fn(); } finally {
    process.stdout.write = originalOut;
    process.stderr.write = originalErr;
  }
  return { out, err };
}

function writeFixture(root, taskId, status) {
  writeUtf8(path.join(root, 'BACKLOG.md'), `# BACKLOG

## Selection rules

- unblockers first

## Active Wave

### ${taskId} — Fixture task
- **Status:** ${status}
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime
`);
  writeUtf8(path.join(root, 'TASK_STATUS.md'), `# TASK_STATUS

## Active tasks

### ${taskId} — Fixture task
- **Status:** ${status}
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** qa
- **Evidence:** —
- **Notes:** —

## Recently completed tasks
`);
}

function runSetStatus(args, cwd, env) {
  const result = spawnSync(NODE_BIN, [SET_STATUS_PATH, ...args], { cwd, env, encoding: 'utf8' });
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
  };
}

function runSetStrategyNote(args, cwd, env) {
  const result = spawnSync(NODE_BIN, [SET_STRATEGY_NOTE_PATH, ...args], { cwd, env, encoding: 'utf8' });
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
  };
}

// T-670: real `git` invocations for building linked-worktree fixtures.
// Throws (via a non-zero exit) if the underlying git command fails — callers
// are setting up fixtures, so a setup failure should fail the test loudly
// rather than degrade silently (degrade-silently is a property of the guard
// under test, not of this fixture helper).
function runGit(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} (cwd=${cwd}) failed:\n${result.stderr || result.stdout}`);
  }
  return result.stdout || '';
}

function initGitRepoWithCommit(dir) {
  runGit(['init', '-q', '-b', 'main'], dir);
  runGit(['config', 'user.email', 'test@example.com'], dir);
  runGit(['config', 'user.name', 'Test'], dir);
  writeUtf8(path.join(dir, 'seed.txt'), 'seed\n');
  runGit(['add', 'seed.txt'], dir);
  runGit(['commit', '-q', '-m', 'init'], dir);
}

// ---------------------------------------------------------------------------
// Part 1 — unit: discriminator (a), the shipped placeholder blocks.
// ---------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't624-placeholder-'));
  writeUtf8(path.join(dir, 'PROCESS_STATE.json'), JSON.stringify({ mavericks_version: NEVER_PROJECT_VERSION_PLACEHOLDER, wave: 1 }));
  const result = checkNeverAProjectRoot(dir);
  assert.strictEqual(result.blocked, true, 'Test 1 FAIL: placeholder mavericks_version must block');
  assert.strictEqual(result.discriminator, 'placeholder', 'Test 1 FAIL: expected discriminator "placeholder"');
  console.log('Test 1 passed: shipped placeholder mavericks_version blocks with discriminator "placeholder"');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 2 — unit: discriminator (a) negative, a real version string proceeds.
// ---------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't624-real-version-'));
  writeUtf8(path.join(dir, 'PROCESS_STATE.json'), JSON.stringify({ mavericks_version: '0.44.2', wave: 1 }));
  const result = checkNeverAProjectRoot(dir);
  assert.strictEqual(result.blocked, false, 'Test 2 FAIL: a real version string must not block');
  console.log('Test 2 passed: a real mavericks_version string proceeds (not blocked)');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 3 — unit: a MISSING PROCESS_STATE.json never triggers discriminator (a).
// ---------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't624-missing-ps-'));
  const result = checkNeverAProjectRoot(dir);
  assert.strictEqual(result.blocked, false, 'Test 3 FAIL: a missing PROCESS_STATE.json must never block via discriminator (a)');
  assert.strictEqual(result.discriminator, null, 'Test 3 FAIL: expected no discriminator match');
  console.log('Test 3 passed: missing PROCESS_STATE.json never triggers the placeholder discriminator');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 4 — unit: discriminator (b), root realpath-equals injected $HOME/.mavericks.
// ---------------------------------------------------------------------------
{
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 't624-fakehome-'));
  const fakeDotMavericks = path.join(fakeHome, '.mavericks');
  fs.mkdirSync(fakeDotMavericks);
  const result = checkNeverAProjectRoot(fakeDotMavericks, { homeDir: fakeHome });
  assert.strictEqual(result.blocked, true, 'Test 4 FAIL: root resolving to $HOME/.mavericks must block');
  assert.strictEqual(result.discriminator, 'dot_mavericks', 'Test 4 FAIL: expected discriminator "dot_mavericks"');

  // Sibling directory (NOT .mavericks itself) must not block.
  const siblingDir = path.join(fakeHome, 'not-mavericks');
  fs.mkdirSync(siblingDir);
  const siblingResult = checkNeverAProjectRoot(siblingDir, { homeDir: fakeHome });
  assert.strictEqual(siblingResult.blocked, false, 'Test 4 FAIL: a sibling directory must not be misidentified as $HOME/.mavericks');

  console.log('Test 4 passed: root realpath-equal to injected $HOME/.mavericks blocks with discriminator "dot_mavericks"; a sibling directory does not');
  fs.rmSync(fakeHome, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 5 — unit: guardMutatingRoot() override env var permits the write.
// ---------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't624-override-'));
  writeUtf8(path.join(dir, 'PROCESS_STATE.json'), JSON.stringify({ mavericks_version: NEVER_PROJECT_VERSION_PLACEHOLDER, wave: 1 }));

  const blockedResult = guardMutatingRoot(dir, '--set-status', { env: {} });
  assert.strictEqual(blockedResult.blocked, true, 'Test 5 FAIL: no override env var set must block');

  const overriddenResult = guardMutatingRoot(dir, '--set-status', { env: { [NEVER_PROJECT_ROOT_OVERRIDE_ENV]: '1' } });
  assert.strictEqual(overriddenResult.blocked, false, 'Test 5 FAIL: override env var set to "1" must permit the write');
  assert.strictEqual(overriddenResult.overridden, true, 'Test 5 FAIL: expected overridden:true when the env var is set');

  console.log('Test 5 passed: guardMutatingRoot() blocks without the override env var and permits the write when it is set');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 6 — unit: printRepoIdentityHeader duplicates to stderr only when
// mutating:true; read-only-surface shape (no options) stays stdout-only.
// ---------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't624-header-mutating-'));
  writeUtf8(path.join(dir, 'PROCESS_STATE.json'), JSON.stringify({ wave: 5, initiative: 'T-624 fixture' }));

  const readOnly = captureStdoutAndStderr(() => printRepoIdentityHeader(dir));
  assert.strictEqual(readOnly.err, '', 'Test 6 FAIL: read-only-surface call (no options) must not write to stderr');
  assert.ok(readOnly.out.includes(`repo: ${dir}`), 'Test 6 FAIL: stdout must still contain the identity line');

  const mutating = captureStdoutAndStderr(() => printRepoIdentityHeader(dir, { mutating: true }));
  assert.strictEqual(mutating.out, mutating.err, 'Test 6 FAIL: mutating:true must duplicate the identity line byte-for-byte to stderr');
  assert.ok(mutating.out.includes(`repo: ${dir} | wave: 5 | initiative: T-624 fixture`), 'Test 6 FAIL: expected full header content');

  console.log('Test 6 passed: printRepoIdentityHeader duplicates to stderr only when mutating:true');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 7 — RED end-to-end: --set-status against a placeholder-carrying
// fixture refuses BEFORE any write; BACKLOG.md/TASK_STATUS.md byte-identical;
// stderr names the resolved path.
// ---------------------------------------------------------------------------
{
  const REPO = fs.mkdtempSync(path.join(os.tmpdir(), 't624-red-'));
  writeFixture(REPO, 'T-960', 'in_progress');
  writeUtf8(path.join(REPO, 'PROCESS_STATE.json'), JSON.stringify({ mavericks_version: NEVER_PROJECT_VERSION_PLACEHOLDER, wave: 1, initiative: 'T-624 red fixture' }));

  const beforeBacklog = readUtf8(path.join(REPO, 'BACKLOG.md'));
  const beforeTaskStatus = readUtf8(path.join(REPO, 'TASK_STATUS.md'));

  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: REPO };
  delete env[NEVER_PROJECT_ROOT_OVERRIDE_ENV];
  const r = runSetStatus(['T-960', 'dev_done'], REPO, env);

  assert.strictEqual(r.status, 1, `Test 7 FAIL: expected exit 1, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

  const afterBacklog = readUtf8(path.join(REPO, 'BACKLOG.md'));
  const afterTaskStatus = readUtf8(path.join(REPO, 'TASK_STATUS.md'));
  assert.strictEqual(afterBacklog, beforeBacklog, 'Test 7 FAIL: BACKLOG.md must be byte-identical after a refused run');
  assert.strictEqual(afterTaskStatus, beforeTaskStatus, 'Test 7 FAIL: TASK_STATUS.md must be byte-identical after a refused run');

  assert.ok(r.stderr.includes(REPO), `Test 7 FAIL: stderr must name the resolved path. stderr:\n${r.stderr}`);
  assert.ok(r.stderr.includes('REFUSED'), 'Test 7 FAIL: stderr must contain the refusal message');
  assert.ok(r.stderr.includes(NEVER_PROJECT_ROOT_OVERRIDE_ENV), 'Test 7 FAIL: stderr must name the override env var');
  assert.ok(r.stdout.includes(REPO), 'Test 7 FAIL: stdout must also name the resolved path (BOTH stdout and stderr required)');

  console.log('Test 7 (RED) passed: --set-status refuses exit 1 before any write against a placeholder-carrying fixture; BACKLOG.md/TASK_STATUS.md byte-identical; stderr names the path');
  fs.rmSync(REPO, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 8 — GREEN end-to-end: the canonical repo shape (real version string)
// proceeds — --set-status actually updates Status.
// ---------------------------------------------------------------------------
{
  const REPO = fs.mkdtempSync(path.join(os.tmpdir(), 't624-green-canonical-'));
  writeFixture(REPO, 'T-961', 'in_progress');
  writeUtf8(path.join(REPO, 'PROCESS_STATE.json'), JSON.stringify({ mavericks_version: '0.44.2', wave: 1, initiative: 'T-624 green fixture' }));

  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: REPO };
  delete env[NEVER_PROJECT_ROOT_OVERRIDE_ENV];
  const r = runSetStatus(['T-961', 'dev_done'], REPO, env);

  // Note: --set-status forwards the VALIDATOR's own exit code (which may
  // legitimately be 1 for an unrelated drifting warning, e.g.
  // dev_done_without_qa on this minimal fixture) — so exit code alone can't
  // distinguish "refused" from "proceeded with a validator warning". The
  // absence of the REFUSED message is what proves the guard did not block.
  assert.ok(!r.stdout.includes('REFUSED'), `Test 8 FAIL: canonical repo shape must not print the refusal message. stdout:\n${r.stdout}`);

  const afterBacklog = readUtf8(path.join(REPO, 'BACKLOG.md'));
  assert.ok(afterBacklog.includes('**Status:** dev_done'), 'Test 8 FAIL: BACKLOG.md Status must actually be updated to dev_done');

  console.log('Test 8 (GREEN) passed: canonical repo shape (real mavericks_version) proceeds and --set-status updates Status');
  fs.rmSync(REPO, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 9 — GREEN end-to-end: the override env var permits the fixture write
// even though PROCESS_STATE.json still carries the placeholder.
// ---------------------------------------------------------------------------
{
  const REPO = fs.mkdtempSync(path.join(os.tmpdir(), 't624-green-override-'));
  writeFixture(REPO, 'T-962', 'in_progress');
  writeUtf8(path.join(REPO, 'PROCESS_STATE.json'), JSON.stringify({ mavericks_version: NEVER_PROJECT_VERSION_PLACEHOLDER, wave: 1, initiative: 'T-624 override fixture' }));

  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: REPO, [NEVER_PROJECT_ROOT_OVERRIDE_ENV]: '1' };
  const r = runSetStatus(['T-962', 'dev_done'], REPO, env);

  assert.ok(!r.stdout.includes('REFUSED'), `Test 9 FAIL: override env var must suppress the refusal. stdout:\n${r.stdout}`);

  const afterBacklog = readUtf8(path.join(REPO, 'BACKLOG.md'));
  assert.ok(afterBacklog.includes('**Status:** dev_done'), 'Test 9 FAIL: BACKLOG.md Status must actually be updated to dev_done when the override permits the write');

  console.log('Test 9 (GREEN) passed: override env var permits the write against a placeholder-carrying fixture');
  fs.rmSync(REPO, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 10 — RED end-to-end + unit: a real linked git worktree blocks.
// ---------------------------------------------------------------------------
{
  const PRIMARY = fs.mkdtempSync(path.join(os.tmpdir(), 't670-primary-'));
  initGitRepoWithCommit(PRIMARY);
  writeFixture(PRIMARY, 'T-970', 'in_progress');
  writeUtf8(path.join(PRIMARY, 'PROCESS_STATE.json'), JSON.stringify({ mavericks_version: '0.44.2', wave: 1, initiative: 'T-670 primary fixture' }));

  const LINKED = fs.mkdtempSync(path.join(os.tmpdir(), 't670-linked-'));
  fs.rmdirSync(LINKED); // `git worktree add` requires the target path not exist yet.
  runGit(['worktree', 'add', '-q', LINKED, '-b', 't670-linked-branch'], PRIMARY);
  // The linked worktree checks out only what's tracked by git (seed.txt);
  // BACKLOG.md/TASK_STATUS.md/PROCESS_STATE.json are untracked fixtures we
  // add directly, mirroring the real-world case: an operator invocation
  // whose cwd sits inside a linked worktree that has its OWN untracked
  // state artifacts (or none at all yet) — the guard must still catch it.
  writeFixture(LINKED, 'T-970', 'in_progress');
  writeUtf8(path.join(LINKED, 'PROCESS_STATE.json'), JSON.stringify({ mavericks_version: '0.44.2', wave: 1, initiative: 'T-670 linked fixture' }));

  // Unit: checkNeverAProjectRoot() directly.
  const unitResult = checkNeverAProjectRoot(LINKED);
  assert.strictEqual(unitResult.blocked, true, 'Test 10 FAIL: a linked worktree root must block');
  assert.strictEqual(unitResult.discriminator, 'linked_worktree', 'Test 10 FAIL: expected discriminator "linked_worktree"');
  assert.strictEqual(fs.realpathSync(unitResult.primaryWorktreePath), fs.realpathSync(PRIMARY), 'Test 10 FAIL: primaryWorktreePath must name the primary checkout');

  // End-to-end (RED): --set-status against the linked worktree refuses
  // BEFORE any write.
  const beforeBacklog = readUtf8(path.join(LINKED, 'BACKLOG.md'));
  const beforeTaskStatus = readUtf8(path.join(LINKED, 'TASK_STATUS.md'));

  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: LINKED };
  delete env[NEVER_PROJECT_ROOT_OVERRIDE_ENV];
  const r = runSetStatus(['T-970', 'dev_done'], LINKED, env);

  assert.strictEqual(r.status, 1, `Test 10 FAIL: expected exit 1, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

  const afterBacklog = readUtf8(path.join(LINKED, 'BACKLOG.md'));
  const afterTaskStatus = readUtf8(path.join(LINKED, 'TASK_STATUS.md'));
  assert.strictEqual(afterBacklog, beforeBacklog, 'Test 10 FAIL: BACKLOG.md must be byte-identical after a refused run');
  assert.strictEqual(afterTaskStatus, beforeTaskStatus, 'Test 10 FAIL: TASK_STATUS.md must be byte-identical after a refused run');

  assert.ok(r.stderr.includes('REFUSED'), 'Test 10 FAIL: stderr must contain the refusal message');
  assert.ok(r.stderr.includes(fs.realpathSync(PRIMARY)) || r.stderr.includes(PRIMARY), `Test 10 FAIL: stderr must name the primary checkout path. stderr:\n${r.stderr}`);
  assert.ok(r.stderr.includes(NEVER_PROJECT_ROOT_OVERRIDE_ENV), 'Test 10 FAIL: stderr must name the override env var');
  assert.ok(r.stdout.includes('REFUSED'), 'Test 10 FAIL: stdout must also contain the refusal message (BOTH stdout and stderr required)');

  console.log('Test 10 (RED) passed: a real `git worktree add` linked worktree blocks with discriminator "linked_worktree"; --set-status refuses exit 1 before any write; stderr names the primary checkout path');

  // ---------------------------------------------------------------------------
  // Part 11 — GREEN end-to-end: the override env var permits the write
  // against the same linked-worktree root.
  // ---------------------------------------------------------------------------
  const overrideEnv = { ...process.env, MAVERICKS_PROJECT_ROOT: LINKED, [NEVER_PROJECT_ROOT_OVERRIDE_ENV]: '1' };
  const overrideResult = runSetStatus(['T-970', 'dev_done'], LINKED, overrideEnv);
  assert.ok(!overrideResult.stdout.includes('REFUSED'), `Test 11 FAIL: override env var must suppress the refusal. stdout:\n${overrideResult.stdout}`);
  const overriddenBacklog = readUtf8(path.join(LINKED, 'BACKLOG.md'));
  assert.ok(overriddenBacklog.includes('**Status:** dev_done'), 'Test 11 FAIL: BACKLOG.md Status must actually be updated when the override permits the write');
  console.log('Test 11 (GREEN) passed: override env var permits the write against a linked-worktree root');

  // ---------------------------------------------------------------------------
  // Part 12 — GREEN end-to-end + unit: the PRIMARY checkout proceeds.
  // ---------------------------------------------------------------------------
  const primaryUnitResult = checkNeverAProjectRoot(PRIMARY);
  assert.strictEqual(primaryUnitResult.blocked, false, 'Test 12 FAIL: the primary checkout must not be blocked as a linked worktree');

  const primaryEnv = { ...process.env, MAVERICKS_PROJECT_ROOT: PRIMARY };
  delete primaryEnv[NEVER_PROJECT_ROOT_OVERRIDE_ENV];
  const primaryResult = runSetStatus(['T-970', 'dev_done'], PRIMARY, primaryEnv);
  assert.ok(!primaryResult.stdout.includes('REFUSED'), `Test 12 FAIL: the primary checkout must not print the refusal message. stdout:\n${primaryResult.stdout}`);
  const primaryBacklog = readUtf8(path.join(PRIMARY, 'BACKLOG.md'));
  assert.ok(primaryBacklog.includes('**Status:** dev_done'), 'Test 12 FAIL: BACKLOG.md Status must actually be updated to dev_done at the primary checkout');
  console.log('Test 12 (GREEN) passed: the primary checkout of the same repo proceeds and --set-status updates Status');

  fs.rmSync(LINKED, { recursive: true, force: true });
  runGit(['worktree', 'prune'], PRIMARY);
  fs.rmSync(PRIMARY, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 13 — unit: bare-repo-plus-worktrees layout proceeds (kills the
// bare-layout false positive — the bare-primary exemption).
// ---------------------------------------------------------------------------
{
  const SRC = fs.mkdtempSync(path.join(os.tmpdir(), 't670-bare-src-'));
  initGitRepoWithCommit(SRC);

  const BARE = fs.mkdtempSync(path.join(os.tmpdir(), 't670-bare-'));
  fs.rmdirSync(BARE);
  runGit(['clone', '-q', '--bare', SRC, BARE]);

  const WT = fs.mkdtempSync(path.join(os.tmpdir(), 't670-bare-wt-'));
  fs.rmdirSync(WT);
  runGit(['worktree', 'add', '-q', WT], BARE);

  // Sanity: confirm the primary entry really is reported bare before relying
  // on the exemption it feeds.
  const worktrees = listGitWorktrees(WT);
  assert.ok(worktrees.length >= 2, 'Test 13 FAIL: expected at least the bare primary + the linked worktree entry');
  assert.strictEqual(worktrees[0].bare, true, 'Test 13 FAIL: expected the first (primary) entry to be reported bare');

  writeFixture(WT, 'T-971', 'in_progress');
  writeUtf8(path.join(WT, 'PROCESS_STATE.json'), JSON.stringify({ mavericks_version: '0.44.2', wave: 1, initiative: 'T-670 bare-layout fixture' }));

  const unitResult = checkNeverAProjectRoot(WT);
  assert.strictEqual(unitResult.blocked, false, 'Test 13 FAIL: a worktree off a bare primary must not be blocked as "linked_worktree" (bare-primary exemption)');

  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: WT };
  delete env[NEVER_PROJECT_ROOT_OVERRIDE_ENV];
  const r = runSetStatus(['T-971', 'dev_done'], WT, env);
  assert.ok(!r.stdout.includes('REFUSED'), `Test 13 FAIL: bare-repo-plus-worktrees layout must not be refused. stdout:\n${r.stdout}`);
  const afterBacklog = readUtf8(path.join(WT, 'BACKLOG.md'));
  assert.ok(afterBacklog.includes('**Status:** dev_done'), 'Test 13 FAIL: BACKLOG.md Status must actually be updated in the bare-repo-plus-worktrees layout');

  console.log('Test 13 passed: bare-repo-plus-worktrees layout proceeds (bare-primary exemption) — checked directly via listGitWorktrees() and end-to-end via --set-status');

  fs.rmSync(WT, { recursive: true, force: true });
  runGit(['worktree', 'prune'], BARE);
  fs.rmSync(BARE, { recursive: true, force: true });
  fs.rmSync(SRC, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 14 — unit: a non-git directory (and one that no longer exists)
// proceeds without throwing.
// ---------------------------------------------------------------------------
{
  const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 't670-nongit-'));
  assert.doesNotThrow(() => listGitWorktrees(nonGitDir), 'Test 14 FAIL: listGitWorktrees() must never throw on a non-git directory');
  assert.deepStrictEqual(listGitWorktrees(nonGitDir), [], 'Test 14 FAIL: listGitWorktrees() must degrade to [] on a non-git directory');

  let nonGitResult;
  assert.doesNotThrow(() => { nonGitResult = checkNeverAProjectRoot(nonGitDir); }, 'Test 14 FAIL: checkNeverAProjectRoot() must never throw on a non-git directory');
  assert.strictEqual(nonGitResult.blocked, false, 'Test 14 FAIL: a non-git directory must not be blocked');
  fs.rmSync(nonGitDir, { recursive: true, force: true });

  // A path that no longer exists at all (already removed above) — the
  // guard must still degrade silently rather than throw.
  let missingResult;
  assert.doesNotThrow(() => { missingResult = checkNeverAProjectRoot(nonGitDir); }, 'Test 14 FAIL: checkNeverAProjectRoot() must never throw on a removed/non-existent path');
  assert.strictEqual(missingResult.blocked, false, 'Test 14 FAIL: a removed/non-existent path must not be blocked');

  console.log('Test 14 passed: a non-git directory (and a removed path) proceed without throwing');
}

// ===========================================================================
// T-743 — discriminator (d): the CALLER sits inside a linked worktree and is
// targeting that same repo's PRIMARY checkout.
// ===========================================================================

// A validly-adopted primary checkout: a real mavericks_version (so
// discriminator (a) can never mask a (d) result) plus a NON-NULL
// wave_strategy_note. The non-null note matters: the escape incident's
// improvised "restore" re-ran the buggy script with an empty argument, which
// only worked because `note || null` cleared the field and the prior value
// happened to already be null. A non-null prior value here makes the
// byte-identity assertion below a real assertion about a real value.
function writeAdoptedProcessState(root, initiative) {
  writeUtf8(
    path.join(root, 'PROCESS_STATE.json'),
    JSON.stringify(
      {
        mavericks_version: '0.48.0',
        wave: 1,
        initiative,
        wave_strategy_note: 'pre-existing non-null note that must survive a refused run',
      },
      null,
      2
    ) + '\n'
  );
}

function envFor(root, extra) {
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: root, ...(extra || {}) };
  if (!extra || !(NEVER_PROJECT_ROOT_OVERRIDE_ENV in extra)) {
    delete env[NEVER_PROJECT_ROOT_OVERRIDE_ENV];
  }
  return env;
}

{
  const PRIMARY = fs.mkdtempSync(path.join(os.tmpdir(), 't743-primary-'));
  initGitRepoWithCommit(PRIMARY);
  writeFixture(PRIMARY, 'T-980', 'in_progress');
  writeAdoptedProcessState(PRIMARY, 'T-743 primary fixture');

  const LINKED = fs.mkdtempSync(path.join(os.tmpdir(), 't743-linked-'));
  fs.rmdirSync(LINKED); // `git worktree add` requires the target path not exist yet.
  runGit(['worktree', 'add', '-q', LINKED, '-b', 't743-linked-branch'], PRIMARY);

  // A nested subdirectory of the linked worktree — the real shape of a
  // sub-agent's cwd, and the case an exact-equality implementation misses.
  const LINKED_SUBDIR = path.join(LINKED, 'scripts', 'nested', 'deep');
  fs.mkdirSync(LINKED_SUBDIR, { recursive: true });

  // -------------------------------------------------------------------------
  // Part 15 — RED unit + end-to-end: cwd = the linked worktree ROOT.
  // -------------------------------------------------------------------------
  {
    const unit = checkNeverAProjectRoot(PRIMARY, { cwd: LINKED });
    assert.strictEqual(unit.blocked, true, 'Test 15 FAIL: cwd inside a linked worktree targeting that repo\'s primary must block');
    assert.strictEqual(unit.discriminator, 'caller_in_linked_worktree', 'Test 15 FAIL: expected discriminator "caller_in_linked_worktree"');
    assert.strictEqual(fs.realpathSync(unit.primaryWorktreePath), fs.realpathSync(PRIMARY), 'Test 15 FAIL: primaryWorktreePath must name the targeted primary checkout');
    assert.strictEqual(fs.realpathSync(unit.callerWorktreePath), fs.realpathSync(LINKED), 'Test 15 FAIL: callerWorktreePath must name the caller\'s own linked worktree');

    const beforePs = readUtf8(path.join(PRIMARY, 'PROCESS_STATE.json'));
    const beforeBacklog = readUtf8(path.join(PRIMARY, 'BACKLOG.md'));
    assert.ok(beforePs.includes('pre-existing non-null note'), 'Test 15 setup FAIL: the primary\'s wave_strategy_note must be non-null before the refused run');

    const r = runSetStrategyNote(['escaped note from a worktree'], LINKED, envFor(PRIMARY));
    assert.strictEqual(r.status, 1, `Test 15 FAIL: expected exit 1, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

    const afterPs = readUtf8(path.join(PRIMARY, 'PROCESS_STATE.json'));
    assert.strictEqual(afterPs, beforePs, 'Test 15 FAIL: the primary\'s PROCESS_STATE.json must be byte-identical after a refused run');
    assert.strictEqual(readUtf8(path.join(PRIMARY, 'BACKLOG.md')), beforeBacklog, 'Test 15 FAIL: the primary\'s BACKLOG.md must be byte-identical after a refused run');
    assert.ok(!afterPs.includes('escaped note from a worktree'), 'Test 15 FAIL: the escaping note must never reach the primary checkout');

    for (const stream of ['stdout', 'stderr']) {
      const text = r[stream];
      assert.ok(text.includes('REFUSED'), `Test 15 FAIL: ${stream} must contain the refusal message. ${stream}:\n${text}`);
      assert.ok(text.includes(LINKED) || text.includes(fs.realpathSync(LINKED)), `Test 15 FAIL: ${stream} must name the caller's worktree path. ${stream}:\n${text}`);
      assert.ok(text.includes(PRIMARY) || text.includes(fs.realpathSync(PRIMARY)), `Test 15 FAIL: ${stream} must name the targeted primary path. ${stream}:\n${text}`);
      assert.ok(/\n\s*remedy: /.test(text), `Test 15 FAIL: ${stream} must carry a one-line remedy. ${stream}:\n${text}`);
      assert.ok(text.includes(NEVER_PROJECT_ROOT_OVERRIDE_ENV), `Test 15 FAIL: ${stream} must still name the override env var`);
    }

    console.log('Test 15 (RED) passed: cwd at a linked-worktree ROOT targeting that repo\'s primary blocks with discriminator "caller_in_linked_worktree"; --set-strategy-note refuses exit 1 before any write; the primary\'s PROCESS_STATE.json is byte-identical; the refusal names the caller worktree, the primary, and a remedy');
  }

  // -------------------------------------------------------------------------
  // Part 15b — RED, THE ANTI-INERTNESS CASE: cwd = a nested SUBDIRECTORY of
  // the linked worktree. An implementation comparing cwd for exact equality
  // against a `git worktree list` entry would pass Part 15 and never fire in
  // the field, because a sub-agent's cwd is frequently a subdirectory.
  // -------------------------------------------------------------------------
  {
    // First, prove exact equality provably could NOT have matched here.
    const entries = listGitWorktrees(LINKED);
    const resolvedSubdir = fs.realpathSync(LINKED_SUBDIR);
    assert.notStrictEqual(resolvedSubdir, fs.realpathSync(LINKED), 'Test 15b setup FAIL: the subdirectory must not equal the worktree root');
    assert.ok(
      entries.every((wt) => fs.realpathSync(wt.path) !== resolvedSubdir),
      'Test 15b setup FAIL: no worktree-list entry may equal the subdirectory — otherwise this part would not distinguish exact-equality from top-level resolution'
    );
    // And prove the caller-side resolution step recovers the worktree root
    // from that subdirectory (the boundary-correct step (d) depends on).
    assert.strictEqual(
      fs.realpathSync(gitWorktreeToplevel(LINKED_SUBDIR)),
      fs.realpathSync(LINKED),
      'Test 15b FAIL: gitWorktreeToplevel() must resolve a nested subdirectory back to its worktree root'
    );

    const unit = checkNeverAProjectRoot(PRIMARY, { cwd: LINKED_SUBDIR });
    assert.strictEqual(unit.blocked, true, 'Test 15b FAIL: a cwd in a SUBDIRECTORY of the linked worktree must still block');
    assert.strictEqual(unit.discriminator, 'caller_in_linked_worktree', 'Test 15b FAIL: expected discriminator "caller_in_linked_worktree" from a subdirectory cwd');
    assert.strictEqual(fs.realpathSync(unit.callerWorktreePath), fs.realpathSync(LINKED), 'Test 15b FAIL: callerWorktreePath must be the worktree ROOT, not the subdirectory');

    const beforePs = readUtf8(path.join(PRIMARY, 'PROCESS_STATE.json'));
    const r = runSetStrategyNote(['escaped note from a worktree subdirectory'], LINKED_SUBDIR, envFor(PRIMARY));
    assert.strictEqual(r.status, 1, `Test 15b FAIL: expected exit 1 from a subdirectory cwd, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    const afterPs = readUtf8(path.join(PRIMARY, 'PROCESS_STATE.json'));
    assert.strictEqual(afterPs, beforePs, 'Test 15b FAIL: the primary\'s PROCESS_STATE.json must be byte-identical after a refused subdirectory run');
    assert.ok(r.stderr.includes('REFUSED'), 'Test 15b FAIL: stderr must contain the refusal message');
    assert.ok(r.stderr.includes(LINKED) || r.stderr.includes(fs.realpathSync(LINKED)), 'Test 15b FAIL: stderr must name the caller\'s worktree ROOT');

    console.log('Test 15b (RED, anti-inertness) passed: a cwd in a nested SUBDIRECTORY of the linked worktree still blocks — no worktree-list entry equals that subdirectory, so exact equality could not have matched; --set-strategy-note refuses exit 1 and the primary\'s PROCESS_STATE.json is byte-identical');
  }

  // -------------------------------------------------------------------------
  // Part 21 — the override still bypasses (d). Run here, while the fixture
  // exists, but BEFORE the false-positive parts so the write it permits does
  // not confuse their assertions.
  // -------------------------------------------------------------------------
  {
    const overridden = guardMutatingRoot(PRIMARY, '--set-strategy-note', {
      cwd: LINKED,
      env: { [NEVER_PROJECT_ROOT_OVERRIDE_ENV]: '1' },
    });
    assert.strictEqual(overridden.blocked, false, 'Test 21 FAIL: the override env var must bypass discriminator (d)');
    assert.strictEqual(overridden.overridden, true, 'Test 21 FAIL: expected overridden:true, proving the override is checked BEFORE any discriminator runs');

    const withoutOverride = guardMutatingRoot(PRIMARY, '--set-strategy-note', { cwd: LINKED, env: {} });
    assert.strictEqual(withoutOverride.blocked, true, 'Test 21 FAIL: without the override, (d) must still block');
    assert.strictEqual(withoutOverride.discriminator, 'caller_in_linked_worktree', 'Test 21 FAIL: expected discriminator "caller_in_linked_worktree"');

    const r = runSetStrategyNote(['note permitted by the override'], LINKED, envFor(PRIMARY, { [NEVER_PROJECT_ROOT_OVERRIDE_ENV]: '1' }));
    assert.strictEqual(r.status, 0, `Test 21 FAIL: the override must let the write proceed, got exit ${r.status}. stderr:\n${r.stderr}`);
    assert.ok(!r.stdout.includes('REFUSED'), 'Test 21 FAIL: the override must suppress the refusal');
    assert.ok(readUtf8(path.join(PRIMARY, 'PROCESS_STATE.json')).includes('note permitted by the override'), 'Test 21 FAIL: the override must permit the actual write');

    console.log('Test 21 passed: MAVERICKS_ALLOW_NEVER_PROJECT_ROOT still bypasses discriminator (d), and is checked before any discriminator runs');
  }

  // -------------------------------------------------------------------------
  // Part 16 — FALSE-POSITIVE 1: cwd at the primary's own root, target =
  // primary. This is the Main Agent's own legitimate invocation shape.
  // -------------------------------------------------------------------------
  {
    const unit = checkNeverAProjectRoot(PRIMARY, { cwd: PRIMARY });
    assert.strictEqual(unit.blocked, false, 'Test 16 FAIL: the Main Agent shape (cwd = primary, target = primary) must NOT be blocked');
    assert.strictEqual(unit.discriminator, null, 'Test 16 FAIL: expected no discriminator match at the primary\'s own cwd');

    const r = runSetStrategyNote(['a legitimate note written from the primary cwd'], PRIMARY, envFor(PRIMARY));
    assert.strictEqual(r.status, 0, `Test 16 FAIL: expected exit 0, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.ok(!r.stdout.includes('REFUSED'), `Test 16 FAIL: the primary cwd must not print the refusal message. stdout:\n${r.stdout}`);
    assert.ok(readUtf8(path.join(PRIMARY, 'PROCESS_STATE.json')).includes('a legitimate note written from the primary cwd'), 'Test 16 FAIL: the write must actually land');

    console.log('Test 16 (FALSE-POSITIVE 1) passed: cwd at the primary\'s own root targeting the primary proceeds unrefused and --set-strategy-note actually writes');
  }

  // -------------------------------------------------------------------------
  // Part 17 — FALSE-POSITIVE 2 (cross-repo): cwd inside repo X's linked
  // worktree while the target is a SEPARATE validly-adopted repo Y.
  // -------------------------------------------------------------------------
  {
    const REPO_Y = fs.mkdtempSync(path.join(os.tmpdir(), 't743-repo-y-'));
    initGitRepoWithCommit(REPO_Y);
    writeFixture(REPO_Y, 'T-981', 'in_progress');
    writeAdoptedProcessState(REPO_Y, 'T-743 separate adopted repo Y');

    // Guard the guard: Y must carry a REAL mavericks_version, otherwise
    // discriminator (a) would block Y and hand this part a false pass.
    const yState = JSON.parse(readUtf8(path.join(REPO_Y, 'PROCESS_STATE.json')));
    assert.notStrictEqual(yState.mavericks_version, NEVER_PROJECT_VERSION_PLACEHOLDER, 'Test 17 setup FAIL: repo Y must carry a real mavericks_version so discriminator (a) cannot mask the result');
    // And Y must be a genuinely separate repo, not a worktree of X.
    assert.ok(
      listGitWorktrees(REPO_Y).every((wt) => fs.realpathSync(wt.path) !== fs.realpathSync(PRIMARY)),
      'Test 17 setup FAIL: repo Y must be a separate repository, not a worktree sharing X\'s worktree list'
    );

    for (const [label, callerCwd] of [['worktree root', LINKED], ['worktree subdirectory', LINKED_SUBDIR]]) {
      const unit = checkNeverAProjectRoot(REPO_Y, { cwd: callerCwd });
      assert.strictEqual(unit.blocked, false, `Test 17 FAIL: a cross-repo call (cwd in X's ${label}, target = repo Y) must NOT be blocked`);
      assert.strictEqual(unit.discriminator, null, `Test 17 FAIL: expected no discriminator match for the cross-repo case from the ${label}`);
    }

    const r = runSetStrategyNote(['a legitimate cross-repo note'], LINKED, envFor(REPO_Y));
    assert.strictEqual(r.status, 0, `Test 17 FAIL: expected exit 0, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.ok(!r.stdout.includes('REFUSED'), `Test 17 FAIL: the cross-repo case must not print the refusal message. stdout:\n${r.stdout}`);
    assert.ok(readUtf8(path.join(REPO_Y, 'PROCESS_STATE.json')).includes('a legitimate cross-repo note'), 'Test 17 FAIL: the cross-repo write must actually land in repo Y');
    // X's primary must be untouched by a write aimed at Y.
    assert.ok(!readUtf8(path.join(PRIMARY, 'PROCESS_STATE.json')).includes('a legitimate cross-repo note'), 'Test 17 FAIL: the cross-repo write must not touch repo X\'s primary');

    console.log('Test 17 (FALSE-POSITIVE 2, cross-repo) passed: cwd inside repo X\'s linked worktree (root AND subdirectory) targeting a separate validly-adopted repo Y proceeds unrefused; the write lands in Y and X\'s primary is untouched');
    fs.rmSync(REPO_Y, { recursive: true, force: true });
  }

  fs.rmSync(LINKED, { recursive: true, force: true });
  runGit(['worktree', 'prune'], PRIMARY);
  fs.rmSync(PRIMARY, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 18 — FALSE-POSITIVE 3: bare-primary layout. Every checkout is linked
// and there is no primary checkout to name, so (d) never fires there — the
// same exemption discriminator (c) already makes.
// ---------------------------------------------------------------------------
{
  const SRC = fs.mkdtempSync(path.join(os.tmpdir(), 't743-bare-src-'));
  initGitRepoWithCommit(SRC);

  const BARE = fs.mkdtempSync(path.join(os.tmpdir(), 't743-bare-'));
  fs.rmdirSync(BARE);
  runGit(['clone', '-q', '--bare', SRC, BARE]);

  const WT_A = fs.mkdtempSync(path.join(os.tmpdir(), 't743-bare-wt-a-'));
  fs.rmdirSync(WT_A);
  runGit(['worktree', 'add', '-q', WT_A, '-b', 't743-bare-a'], BARE);
  const WT_B = fs.mkdtempSync(path.join(os.tmpdir(), 't743-bare-wt-b-'));
  fs.rmdirSync(WT_B);
  runGit(['worktree', 'add', '-q', WT_B, '-b', 't743-bare-b'], BARE);

  const worktrees = listGitWorktrees(WT_A);
  assert.strictEqual(worktrees[0].bare, true, 'Test 18 setup FAIL: expected the first (primary) entry to be reported bare');

  writeFixture(WT_B, 'T-982', 'in_progress');
  writeAdoptedProcessState(WT_B, 'T-743 bare-layout sibling worktree');

  const WT_A_SUBDIR = path.join(WT_A, 'nested', 'deep');
  fs.mkdirSync(WT_A_SUBDIR, { recursive: true });

  // Target = the bare primary itself, and target = a sibling worktree, from
  // both the worktree root and a subdirectory of it: none may block via (d).
  for (const target of [BARE, WT_B]) {
    for (const [label, callerCwd] of [['worktree root', WT_A], ['worktree subdirectory', WT_A_SUBDIR]]) {
      const unit = checkNeverAProjectRoot(target, { cwd: callerCwd });
      assert.notStrictEqual(unit.discriminator, 'caller_in_linked_worktree', `Test 18 FAIL: the bare-primary layout must never block via discriminator (d) (target=${target}, cwd=${label})`);
      assert.strictEqual(unit.blocked, false, `Test 18 FAIL: the bare-primary layout must proceed (target=${target}, cwd=${label})`);
    }
  }

  const r = runSetStrategyNote(['a legitimate note in a bare-primary layout'], WT_A_SUBDIR, envFor(WT_B));
  assert.strictEqual(r.status, 0, `Test 18 FAIL: expected exit 0, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.ok(!r.stdout.includes('REFUSED'), `Test 18 FAIL: the bare-primary layout must not be refused. stdout:\n${r.stdout}`);
  assert.ok(readUtf8(path.join(WT_B, 'PROCESS_STATE.json')).includes('a legitimate note in a bare-primary layout'), 'Test 18 FAIL: the write must actually land in the bare layout');

  console.log('Test 18 (FALSE-POSITIVE 3) passed: a bare-primary layout proceeds for every in-repo target from both a worktree root and a subdirectory (bare-primary exemption), and --set-strategy-note actually writes');

  fs.rmSync(WT_A, { recursive: true, force: true });
  fs.rmSync(WT_B, { recursive: true, force: true });
  runGit(['worktree', 'prune'], BARE);
  fs.rmSync(BARE, { recursive: true, force: true });
  fs.rmSync(SRC, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 19 — FALSE-POSITIVE 4: one real mutating ritual on a validly-adopted
// primary checkout, run from that primary's own cwd, proceeds unrefused. Uses
// --set-strategy-note (the escape script itself) and --set-status (a
// full BACKLOG/TASK_STATUS-writing ritual), both against a repo whose primary
// is its ONLY worktree — the ordinary single-checkout shape.
// ---------------------------------------------------------------------------
{
  const REPO = fs.mkdtempSync(path.join(os.tmpdir(), 't743-canonical-shape-'));
  initGitRepoWithCommit(REPO);
  writeFixture(REPO, 'T-983', 'in_progress');
  writeAdoptedProcessState(REPO, 'T-743 single-checkout adopted repo');

  const unit = checkNeverAProjectRoot(REPO, { cwd: REPO });
  assert.strictEqual(unit.blocked, false, 'Test 19 FAIL: an ordinary single-checkout repo operated on from its own cwd must not be blocked');

  const noteResult = runSetStrategyNote(['a real ritual run from the primary cwd'], REPO, envFor(REPO));
  assert.strictEqual(noteResult.status, 0, `Test 19 FAIL: --set-strategy-note expected exit 0, got ${noteResult.status}. stderr:\n${noteResult.stderr}`);
  assert.ok(!noteResult.stdout.includes('REFUSED'), `Test 19 FAIL: --set-strategy-note must not be refused. stdout:\n${noteResult.stdout}`);
  assert.ok(readUtf8(path.join(REPO, 'PROCESS_STATE.json')).includes('a real ritual run from the primary cwd'), 'Test 19 FAIL: --set-strategy-note must actually write');

  const statusResult = runSetStatus(['T-983', 'dev_done'], REPO, envFor(REPO));
  assert.ok(!statusResult.stdout.includes('REFUSED'), `Test 19 FAIL: --set-status must not be refused from the primary cwd. stdout:\n${statusResult.stdout}`);
  assert.ok(readUtf8(path.join(REPO, 'BACKLOG.md')).includes('**Status:** dev_done'), 'Test 19 FAIL: --set-status must actually update Status from the primary cwd');

  console.log('Test 19 (FALSE-POSITIVE 4) passed: real mutating rituals (--set-strategy-note and --set-status) on an adopted primary checkout, run from that primary\'s own cwd, proceed unrefused and write');
  fs.rmSync(REPO, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 20 — unit: discriminator (d) degrades silently to not-blocked on a
// non-git cwd, a removed cwd, and an empty-string cwd.
// ---------------------------------------------------------------------------
{
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 't743-degrade-target-'));
  writeAdoptedProcessState(target, 'T-743 degrade-path target');

  const nonGitCwd = fs.mkdtempSync(path.join(os.tmpdir(), 't743-degrade-cwd-'));
  assert.strictEqual(gitWorktreeToplevel(nonGitCwd), null, 'Test 20 FAIL: gitWorktreeToplevel() must return null for a non-git directory');
  let r1;
  assert.doesNotThrow(() => { r1 = checkNeverAProjectRoot(target, { cwd: nonGitCwd }); }, 'Test 20 FAIL: a non-git cwd must never throw');
  assert.strictEqual(r1.blocked, false, 'Test 20 FAIL: a non-git cwd must degrade to not-blocked');

  fs.rmSync(nonGitCwd, { recursive: true, force: true });
  assert.strictEqual(gitWorktreeToplevel(nonGitCwd), null, 'Test 20 FAIL: gitWorktreeToplevel() must return null for a removed directory');
  let r2;
  assert.doesNotThrow(() => { r2 = checkNeverAProjectRoot(target, { cwd: nonGitCwd }); }, 'Test 20 FAIL: a removed cwd must never throw');
  assert.strictEqual(r2.blocked, false, 'Test 20 FAIL: a removed cwd must degrade to not-blocked');

  let r3;
  assert.doesNotThrow(() => { r3 = checkNeverAProjectRoot(target, { cwd: '' }); }, 'Test 20 FAIL: an empty-string cwd must never throw');
  assert.strictEqual(r3.blocked, false, 'Test 20 FAIL: an empty-string cwd must degrade to not-blocked');

  console.log('Test 20 passed: discriminator (d) degrades silently to not-blocked on a non-git cwd, a removed cwd, and an empty-string cwd');
  fs.rmSync(target, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 22 — T-1026: refusal line ORDER. For every discriminator the remedy is
// the second line (right after REFUSED), the override line is the LAST line
// and says it is not the fix for a wrong directory, on BOTH stdout and
// stderr. The two worktree discriminators address both readers (coordinator:
// run from the primary; sub-agent: do not run, report the change). The
// returned object and the override behaviour are unchanged.
// ---------------------------------------------------------------------------
{
  const PRIMARY = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1026-primary-')));
  initGitRepoWithCommit(PRIMARY);
  writeAdoptedProcessState(PRIMARY, 'T-1026 primary fixture');
  const LINKED = fs.mkdtempSync(path.join(os.tmpdir(), 't1026-linked-'));
  fs.rmdirSync(LINKED);
  runGit(['worktree', 'add', '-q', LINKED, '-b', 't1026-linked-branch'], PRIMARY);
  writeAdoptedProcessState(LINKED, 'T-1026 linked fixture');

  const PLACEHOLDER = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1026-placeholder-')));
  writeUtf8(path.join(PLACEHOLDER, 'PROCESS_STATE.json'), JSON.stringify({ mavericks_version: NEVER_PROJECT_VERSION_PLACEHOLDER, wave: 1 }));

  const FAKE_HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1026-home-')));
  const DOT_MAVERICKS = path.join(FAKE_HOME, '.mavericks');
  fs.mkdirSync(DOT_MAVERICKS);

  const CMD = '--set-status';
  const cases = [
    { name: 'placeholder', root: PLACEHOLDER, opts: { homeDir: FAKE_HOME, cwd: FAKE_HOME }, worktree: false },
    { name: 'dot_mavericks', root: DOT_MAVERICKS, opts: { homeDir: FAKE_HOME, cwd: FAKE_HOME }, worktree: false },
    { name: 'linked_worktree', root: LINKED, opts: { homeDir: FAKE_HOME, cwd: FAKE_HOME }, worktree: true },
    { name: 'caller_in_linked_worktree', root: PRIMARY, opts: { homeDir: FAKE_HOME, cwd: LINKED }, worktree: true },
  ];

  for (const c of cases) {
    const noEnv = { ...c.opts, env: {} };
    const expectedCheck = checkNeverAProjectRoot(c.root, noEnv);
    assert.strictEqual(expectedCheck.discriminator, c.name, `Test 22 setup FAIL: ${c.name} fixture must trigger its own discriminator, got ${expectedCheck.discriminator}`);

    let result;
    const captured = captureStdoutAndStderr(() => { result = guardMutatingRoot(c.root, CMD, noEnv); });

    // Returned object: exactly the three keys, same values as before T-1026.
    assert.deepStrictEqual(result, { blocked: true, discriminator: c.name, resolvedRoot: expectedCheck.resolvedRoot }, `Test 22 FAIL (${c.name}): returned object must be { blocked, discriminator, resolvedRoot } only`);

    assert.strictEqual(captured.out, captured.err, `Test 22 FAIL (${c.name}): stdout and stderr must carry the same refusal text`);
    for (const [stream, text] of [['stdout', captured.out], ['stderr', captured.err]]) {
      const lines = text.replace(/\n$/, '').split('\n');
      assert.ok(lines[0].startsWith('REFUSED: '), `Test 22 FAIL (${c.name}, ${stream}): line 1 must be the REFUSED line:\n${text}`);
      assert.ok(/^ {2}remedy: /.test(lines[1]), `Test 22 FAIL (${c.name}, ${stream}): line 2 must be the remedy line:\n${text}`);
      assert.strictEqual(lines.filter((l) => /^ {2}remedy: /.test(l)).length, 1, `Test 22 FAIL (${c.name}, ${stream}): exactly one remedy line`);
      const last = lines[lines.length - 1];
      assert.ok(/^ {2}override /.test(last) && last.includes(NEVER_PROJECT_ROOT_OVERRIDE_ENV), `Test 22 FAIL (${c.name}, ${stream}): the override line must be the LAST line:\n${text}`);
      assert.ok(last.includes('not the fix for a wrong directory'), `Test 22 FAIL (${c.name}, ${stream}): the override line must say it is not the fix for a wrong directory:\n${text}`);
      assert.strictEqual(lines.filter((l) => l.includes(NEVER_PROJECT_ROOT_OVERRIDE_ENV)).length, 1, `Test 22 FAIL (${c.name}, ${stream}): the override variable is named on the last line only`);
      assert.ok(lines.some((l) => l.startsWith('  resolved path: ')) && lines.some((l) => l.startsWith('  matched discriminator: ')), `Test 22 FAIL (${c.name}, ${stream}): evidence lines must remain`);

      if (c.worktree) {
        assert.ok(lines[1].includes(PRIMARY), `Test 22 FAIL (${c.name}, ${stream}): the remedy line must hold the primary checkout path:\n${text}`);
        assert.ok(/a coordinator runs --set-status from the primary checkout/.test(lines[1]), `Test 22 FAIL (${c.name}, ${stream}): the remedy must send the coordinator to the primary checkout:\n${text}`);
        assert.ok(/a sub-agent working in a worktree does not run it and reports the change it needs to the coordinator/.test(lines[1]), `Test 22 FAIL (${c.name}, ${stream}): the remedy must carry the sub-agent sentence:\n${text}`);
        assert.ok(!/cd into|re-run/.test(lines[1]), `Test 22 FAIL (${c.name}, ${stream}): the remedy must not tell a caller to re-run in the primary:\n${text}`);
      } else {
        assert.ok(lines[1].includes("project's own checkout"), `Test 22 FAIL (${c.name}, ${stream}): the remedy must name the project's own checkout:\n${text}`);
        // T-1084: the worktree-only statement must not reach these refusals.
        const discriminatorText = c.name === 'placeholder'
          ? `PROCESS_STATE.json's mavericks_version is the shipped placeholder "${NEVER_PROJECT_VERSION_PLACEHOLDER}" (never installed/adopted)`
          : 'root resolves to $HOME/.mavericks (the adopter-resolved framework-source clone)';
        assert.strictEqual(text, [
          `REFUSED: ${CMD} refuses to run against a never-a-project repo root.`,
          `  remedy: run ${CMD} from the project's own checkout, not from this tree.`,
          `  resolved path: ${c.root}`,
          `  matched discriminator: ${discriminatorText}`,
          `  override (not the fix for a wrong directory): ${NEVER_PROJECT_ROOT_OVERRIDE_ENV}=1 exists only for deliberately operating on such a tree by hand.`,
        ].join('\n') + '\n', `Test 22 FAIL (${c.name}, ${stream}): the refusal must be byte-identical to the contract text`);
      }
    }

    // Override still proceeds exactly as before.
    let overridden;
    const quiet = captureStdoutAndStderr(() => { overridden = guardMutatingRoot(c.root, CMD, { ...c.opts, env: { [NEVER_PROJECT_ROOT_OVERRIDE_ENV]: '1' } }); });
    assert.deepStrictEqual(overridden, { blocked: false, overridden: true }, `Test 22 FAIL (${c.name}): the override must still return { blocked: false, overridden: true }`);
    assert.strictEqual(quiet.out + quiet.err, '', `Test 22 FAIL (${c.name}): the override must print no refusal`);
  }

  // End-to-end for the linked-worktree root: the real script prints the same
  // ordering on both streams and still exits 1.
  writeFixture(LINKED, 'T-1026', 'in_progress');
  const e2e = runSetStatus(['T-1026', 'dev_done'], LINKED, envFor(LINKED));
  assert.strictEqual(e2e.status, 1, `Test 22 FAIL: --set-status against a linked worktree must still exit 1, got ${e2e.status}`);
  for (const stream of ['stdout', 'stderr']) {
    const lines = e2e[stream].split('\n').filter((l) => l !== '');
    const refusedIdx = lines.findIndex((l) => l.startsWith('REFUSED: '));
    assert.ok(refusedIdx >= 0, `Test 22 FAIL: e2e ${stream} must carry the refusal`);
    assert.ok(/^ {2}remedy: /.test(lines[refusedIdx + 1]) && lines[refusedIdx + 1].includes(PRIMARY), `Test 22 FAIL: e2e ${stream} remedy must be the line after REFUSED and hold the primary path`);
    assert.ok(/^ {2}override /.test(lines[refusedIdx + 4]), `Test 22 FAIL: e2e ${stream} override must close the five-line refusal`);
  }

  console.log('Test 22 (T-1026) passed: for placeholder, dot_mavericks, linked_worktree and caller_in_linked_worktree the remedy is line 2 and the override (marked not the fix for a wrong directory) is the last line on stdout and stderr; worktree remedies address coordinator and sub-agent; returned object and override behaviour unchanged; e2e exit 1');
  runGit(['worktree', 'remove', '--force', LINKED], PRIMARY);
  fs.rmSync(PRIMARY, { recursive: true, force: true });
  fs.rmSync(PLACEHOLDER, { recursive: true, force: true });
  fs.rmSync(FAKE_HOME, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 23 — T-1084: a coordinator whose shell stands in a linked worktree is
// told how to run the command without moving that shell. Both worktree
// discriminators print the whole contract refusal (five lines, one remedy
// line, the primary path once on it); the same guard call with the caller at
// the primary checkout - where the advised subshell stands - is not blocked.
// ---------------------------------------------------------------------------
{
  const PRIMARY = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1084-primary-')));
  initGitRepoWithCommit(PRIMARY);
  writeAdoptedProcessState(PRIMARY, 'T-1084 primary fixture');
  const LINKED_PARENT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1084-linked-')));
  const LINKED = path.join(LINKED_PARENT, 'wt');
  runGit(['worktree', 'add', '-q', LINKED, '-b', 't1084-linked-branch'], PRIMARY);
  writeAdoptedProcessState(LINKED, 'T-1084 linked fixture');
  const INSIDE_LINKED = path.join(LINKED, 'nested');
  fs.mkdirSync(INSIDE_LINKED);

  const CMD = '--set-status';
  const SUBSHELL_STATEMENT = 'A coordinator whose shell stands in a worktree runs it from the primary checkout inside a parenthesised subshell, which leaves the shell where it is, and reads a worktree with git -C, an absolute path or a subshell instead of cd.';
  const REFUSED_SUBSHELL_STATEMENT = 'If the harness refuses that subshell too, the coordinator stops retrying, tells the operator once that its shell stands in a worktree and that the return needs the operator\'s approval, and does not set the override.';
  const expectedRemedy = `  remedy: a coordinator runs ${CMD} from the primary checkout at ${PRIMARY}; a sub-agent working in a worktree does not run it and reports the change it needs to the coordinator. ${SUBSHELL_STATEMENT} ${REFUSED_SUBSHELL_STATEMENT}`;

  const cases = [
    {
      name: 'caller_in_linked_worktree',
      root: PRIMARY,
      cwd: INSIDE_LINKED,
      discriminatorText: `caller is inside the linked (non-primary) git worktree at ${LINKED}, targeting that repo's primary checkout at ${PRIMARY}`,
    },
    {
      name: 'linked_worktree',
      root: LINKED,
      cwd: PRIMARY,
      discriminatorText: `root is a linked (non-primary) git worktree; the primary checkout is at ${PRIMARY}`,
    },
  ];

  for (const c of cases) {
    let result;
    const captured = captureStdoutAndStderr(() => { result = guardMutatingRoot(c.root, CMD, { cwd: c.cwd, env: {} }); });
    assert.strictEqual(result.blocked, true, `Test 23 FAIL (${c.name}): the guard must block`);
    assert.strictEqual(result.discriminator, c.name, `Test 23 FAIL (${c.name}): wrong discriminator ${result.discriminator}`);
    for (const [stream, text] of [['stdout', captured.out], ['stderr', captured.err]]) {
      const lines = text.replace(/\n$/, '').split('\n');
      assert.ok(lines[1].includes(SUBSHELL_STATEMENT), `Test 23 FAIL (${c.name}, ${stream}): the remedy line must hold the subshell statement:\n${text}`);
      assert.ok(lines[1].endsWith(`${SUBSHELL_STATEMENT} ${REFUSED_SUBSHELL_STATEMENT}`), `Test 23 FAIL (${c.name}, ${stream}): the remedy line must close with the refused-subshell statement, after the subshell statement (T-1091):\n${text}`);
      assert.deepStrictEqual(lines, [
        `REFUSED: ${CMD} refuses to run against a never-a-project repo root.`,
        expectedRemedy,
        `  resolved path: ${c.root}`,
        `  matched discriminator: ${c.discriminatorText}`,
        `  override (not the fix for a wrong directory): ${NEVER_PROJECT_ROOT_OVERRIDE_ENV}=1 exists only for deliberately operating on such a tree by hand.`,
      ], `Test 23 FAIL (${c.name}, ${stream}): the refusal must be the contract text`);
    }
  }

  let fromPrimary;
  const quiet = captureStdoutAndStderr(() => { fromPrimary = guardMutatingRoot(PRIMARY, CMD, { cwd: PRIMARY, env: {} }); });
  assert.deepStrictEqual(fromPrimary, { blocked: false }, 'Test 23 FAIL: the same call with the caller at the primary checkout must not be blocked');
  assert.strictEqual(quiet.out + quiet.err, '', 'Test 23 FAIL: a call from the primary checkout must print nothing');

  console.log('Test 23 (T-1084) passed: from inside a linked worktree both worktree refusals carry the subshell statement and then the refused-subshell statement (T-1091) on the one remedy line; the same call from the primary checkout is not blocked');
  runGit(['worktree', 'remove', '--force', LINKED], PRIMARY);
  fs.rmSync(PRIMARY, { recursive: true, force: true });
  fs.rmSync(LINKED_PARENT, { recursive: true, force: true });
}

console.log('\nAll T-624/T-670/T-743/T-1026/T-1084/T-1091 assertions passed.');
