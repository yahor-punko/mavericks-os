'use strict';
// Regression test: T-567 — the `--integrate` operator command removes the
// cwd-dependent hand-typed cherry-pick class from worktree integration.
//
// Executes, against throwaway git fixtures (never mavericks' own checkout),
// the seven UNEXECUTED assertions named in the T-567 BACKLOG block:
//   1. cwd inside a linked worktree: --integrate lands the commit on the
//      fixture's PRIMARY main, the printed hash differs from the worktree's
//      own commit hash, and getPatchEquivalenceStatus() reports 'integrated'
//      — by PATCH EQUIVALENCE, not reachability. A `git merge-base
//      --is-ancestor` check on the same pair is asserted FALSE in the same
//      block, proving the two checks disagree and confirming --integrate's
//      own claim is checked against the right one.
//   2. the same invocation from an unrelated cwd behaves identically.
//   3. a resolved root that IS a linked worktree exits 1, PRIMARY's HEAD
//      unchanged.
//   4. an in-progress pick (CHERRY_PICK_HEAD already present, from a git
//      operation outside --integrate) refuses.
//   5. a conflicting pick driven THROUGH --integrate exits non-zero, names
//      `--abort`/`--continue` with no auto-abort, and a second invocation
//      refuses.
//   6. the range form prints one `integrated:` line per commit.
//   7. a placeholder-version fixture root refuses.
// Plus two extra checks not in the numbered list but named directly in the
// acceptance criteria: the optional `--task` suggestion line (Test 8) and
// that --integrate writes no state artifact (Test 9).
//
// Invocation-form note (T-567's own corrected pre-gate text, item (1)):
// ROOT resolution (`MAVERICKS_PROJECT_ROOT` env var, or `__dirname/..`) is
// NOT itself cwd-proof — a relative invocation from inside a linked worktree
// still resolves ROOT to the worktree, which is exactly why
// guardMutatingRoot()'s discriminator (c) exists (T-670, exercised end-to-end
// in Part 3 below). What THIS file pins explicitly, per fixture, is which
// mechanism fixes ROOT before the assertion runs: every fixture sets
// `MAVERICKS_PROJECT_ROOT` EXPLICITLY in the child process env, so ROOT is
// never left to accidentally resolve correctly (or incorrectly) via cwd.
// Parts 1/2 then vary the CHILD PROCESS'S OWN cwd (inside the linked
// worktree, and an unrelated tmp dir) to prove the git subprocesses this
// script spawns are pinned to `{ cwd: ROOT }` and never inherit that ambient
// cwd — the concrete mutant this kills is "a git subprocess call site drops
// its `cwd` option," which would make the cherry-pick land wherever the
// caller's shell happened to be instead of the resolved root.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');

const { getPatchEquivalenceStatus, NEVER_PROJECT_VERSION_PLACEHOLDER } = require('./mavp-operator-lib.js');

const SCRIPTS_DIR = __dirname;
const INTEGRATE_PATH = path.join(SCRIPTS_DIR, 'mavp-operator-integrate.js');
const NODE_BIN = process.execPath;

function readUtf8(p) {
  return fs.readFileSync(p, 'utf8');
}
function writeUtf8(p, c) {
  fs.writeFileSync(p, c, 'utf8');
}

// Throws loudly on failure — used for fixture SETUP, where a failure means
// the test itself is broken, not a property under test.
function runGit(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} (cwd=${cwd}) failed:\n${result.stderr || result.stdout}`);
  }
  return (result.stdout || '').trim();
}

// Never throws — used where a non-zero git exit IS the expected outcome
// (e.g. a deliberately conflicting cherry-pick, or an ancestor check
// expected to be false).
function tryGit(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function runIntegrate(args, cwd, env) {
  const result = spawnSync(NODE_BIN, [INTEGRATE_PATH, ...args], { cwd, env, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function initPrimary() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't567-primary-'));
  runGit(['init', '-q', '-b', 'main'], dir);
  runGit(['config', 'user.email', 'test@example.com'], dir);
  runGit(['config', 'user.name', 'Test'], dir);
  writeUtf8(path.join(dir, 'seed.txt'), 'seed\n');
  runGit(['add', 'seed.txt'], dir);
  runGit(['commit', '-q', '-m', 'init'], dir);
  return dir;
}

function addLinkedWorktree(primary, branchName) {
  const linked = fs.mkdtempSync(path.join(os.tmpdir(), 't567-linked-'));
  fs.rmdirSync(linked); // `git worktree add` requires the target path not exist yet.
  runGit(['worktree', 'add', '-q', linked, '-b', branchName], primary);
  return linked;
}

function baseEnv(root) {
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: root };
  delete env.MAVERICKS_ALLOW_NEVER_PROJECT_ROOT;
  return env;
}

function cleanupWorktree(primary, linked) {
  tryGit(['worktree', 'remove', '--force', linked], primary);
  fs.rmSync(linked, { recursive: true, force: true });
  fs.rmSync(primary, { recursive: true, force: true });
}

function extractIntegratedHashes(stdout) {
  return [...stdout.matchAll(/^integrated: ([0-9a-f]+)$/gm)].map((m) => m[1]);
}

// ---------------------------------------------------------------------------
// Part 1 — cwd inside the linked worktree; hash differs from the worktree's
// own commit hash; patch-equivalence (not reachability) reports integrated.
// ---------------------------------------------------------------------------
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't567-branch-1');

  writeUtf8(path.join(LINKED, 'feature-1.txt'), 'feature one\n');
  runGit(['add', 'feature-1.txt'], LINKED);
  runGit(['commit', '-q', '-m', 'feature one'], LINKED);
  const worktreeHash = runGit(['rev-parse', 'HEAD'], LINKED);

  // A sibling commit lands on PRIMARY after the worktree branched — the
  // actual motivating scenario (another task merges while a sub-agent's
  // worktree still sits on the old base) — so PRIMARY's HEAD has genuinely
  // diverged from the worktree commit's own parent before --integrate runs,
  // guaranteeing the cherry-picked commit gets a NEW parent (and therefore a
  // new hash) rather than merely a same-second timestamp coincidence.
  writeUtf8(path.join(PRIMARY, 'sibling-1.txt'), 'sibling task landed first\n');
  runGit(['add', 'sibling-1.txt'], PRIMARY);
  runGit(['commit', '-q', '-m', 'sibling task'], PRIMARY);

  const primaryHeadBefore = runGit(['rev-parse', 'HEAD'], PRIMARY);

  const env = baseEnv(PRIMARY);
  const r = runIntegrate([worktreeHash], LINKED, env); // cwd = INSIDE the worktree

  assert.strictEqual(r.status, 0, `Test 1 FAIL: expected exit 0, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

  const hashes = extractIntegratedHashes(r.stdout);
  assert.strictEqual(hashes.length, 1, `Test 1 FAIL: expected exactly one "integrated:" line. stdout:\n${r.stdout}`);
  const printedHash = hashes[0];

  assert.ok(!worktreeHash.startsWith(printedHash), 'Test 1 FAIL: printed hash must differ from (not be a prefix of) the worktree commit hash');

  const primaryHeadAfter = runGit(['rev-parse', 'HEAD'], PRIMARY);
  assert.notStrictEqual(primaryHeadAfter, primaryHeadBefore, 'Test 1 FAIL: PRIMARY HEAD must have advanced');
  assert.ok(primaryHeadAfter.startsWith(printedHash), 'Test 1 FAIL: printed hash must be a prefix of PRIMARY\'s actual new HEAD');

  // cwd being inside the worktree must not mutate the worktree itself.
  const worktreeHashAfter = runGit(['rev-parse', 'HEAD'], LINKED);
  assert.strictEqual(worktreeHashAfter, worktreeHash, "Test 1 FAIL: the worktree's own HEAD must be unchanged by --integrate");

  // Patch-equivalence, not reachability: the worktree branch tip is a cherry-
  // picked commit, so it is NOT a raw-reachability ancestor of PRIMARY main
  // (a fresh commit object, different parent) — while patch-equivalence
  // (git cherry, patch-id comparison) correctly reports it integrated. This
  // is the property that makes patch-equivalence, not reachability, the
  // right check for a cherry-pick-based integration model.
  const ancestorCheck = tryGit(['merge-base', '--is-ancestor', 't567-branch-1', 'main'], PRIMARY);
  assert.notStrictEqual(
    ancestorCheck.status,
    0,
    'Test 1 FAIL: the worktree branch must NOT be a raw-reachability ancestor of main — this is exactly what makes patch-equivalence necessary'
  );

  const patchStatus = getPatchEquivalenceStatus(PRIMARY, 'main', 't567-branch-1');
  assert.strictEqual(patchStatus, 'integrated', `Test 1 FAIL: getPatchEquivalenceStatus() must report 'integrated', got '${patchStatus}'`);

  console.log(
    'Test 1 passed: cwd-inside-the-worktree invocation lands the commit on PRIMARY main with a differing hash; not a reachability-ancestor of main, yet reported integrated by patch-equivalence'
  );

  cleanupWorktree(PRIMARY, LINKED);
}

// ---------------------------------------------------------------------------
// Part 2 — the same invocation from an unrelated cwd behaves identically.
// ---------------------------------------------------------------------------
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't567-branch-2');

  writeUtf8(path.join(LINKED, 'feature-2.txt'), 'feature two\n');
  runGit(['add', 'feature-2.txt'], LINKED);
  runGit(['commit', '-q', '-m', 'feature two'], LINKED);
  const worktreeHash = runGit(['rev-parse', 'HEAD'], LINKED);

  // Same divergence rationale as Part 1 — see its comment.
  writeUtf8(path.join(PRIMARY, 'sibling-2.txt'), 'sibling task landed first\n');
  runGit(['add', 'sibling-2.txt'], PRIMARY);
  runGit(['commit', '-q', '-m', 'sibling task'], PRIMARY);

  const primaryHeadBefore = runGit(['rev-parse', 'HEAD'], PRIMARY);

  const env = baseEnv(PRIMARY);
  const unrelatedCwd = os.tmpdir(); // not PRIMARY, not LINKED
  const r = runIntegrate([worktreeHash], unrelatedCwd, env);

  assert.strictEqual(r.status, 0, `Test 2 FAIL: expected exit 0, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

  const hashes = extractIntegratedHashes(r.stdout);
  assert.strictEqual(hashes.length, 1, `Test 2 FAIL: expected exactly one "integrated:" line. stdout:\n${r.stdout}`);
  assert.ok(!worktreeHash.startsWith(hashes[0]), 'Test 2 FAIL: printed hash must differ from the worktree commit hash');

  const primaryHeadAfter = runGit(['rev-parse', 'HEAD'], PRIMARY);
  assert.notStrictEqual(primaryHeadAfter, primaryHeadBefore, 'Test 2 FAIL: PRIMARY HEAD must have advanced even when cwd is unrelated to either checkout');
  assert.ok(primaryHeadAfter.startsWith(hashes[0]), "Test 2 FAIL: printed hash must be a prefix of PRIMARY's actual new HEAD");

  console.log('Test 2 passed: an invocation from a cwd unrelated to either checkout behaves identically to Part 1');

  cleanupWorktree(PRIMARY, LINKED);
}

// ---------------------------------------------------------------------------
// Part 3 — a resolved root that IS a linked worktree exits 1, PRIMARY's HEAD
// unchanged.
// ---------------------------------------------------------------------------
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't567-branch-3');

  writeUtf8(path.join(LINKED, 'feature-3.txt'), 'feature three\n');
  runGit(['add', 'feature-3.txt'], LINKED);
  runGit(['commit', '-q', '-m', 'feature three'], LINKED);
  const worktreeHash = runGit(['rev-parse', 'HEAD'], LINKED);
  const linkedHeadBefore = worktreeHash;
  const primaryHeadBefore = runGit(['rev-parse', 'HEAD'], PRIMARY);

  // ROOT is pinned EXPLICITLY to the linked worktree itself, exercising
  // guardMutatingRoot()'s discriminator (c) end-to-end through --integrate.
  const env = baseEnv(LINKED);
  const r = runIntegrate([worktreeHash], PRIMARY, env);

  assert.strictEqual(r.status, 1, `Test 3 FAIL: expected exit 1, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.ok(r.stderr.includes('REFUSED'), `Test 3 FAIL: stderr must contain the refusal message. stderr:\n${r.stderr}`);
  assert.ok(
    r.stderr.includes(fs.realpathSync(PRIMARY)) || r.stderr.includes(PRIMARY),
    `Test 3 FAIL: refusal must name the primary checkout path. stderr:\n${r.stderr}`
  );

  const primaryHeadAfter = runGit(['rev-parse', 'HEAD'], PRIMARY);
  const linkedHeadAfter = runGit(['rev-parse', 'HEAD'], LINKED);
  assert.strictEqual(primaryHeadAfter, primaryHeadBefore, "Test 3 FAIL: PRIMARY's HEAD must be unchanged after a refused run");
  assert.strictEqual(linkedHeadAfter, linkedHeadBefore, "Test 3 FAIL: LINKED's HEAD must also be unchanged after a refused run");

  console.log("Test 3 passed: a resolved root that IS a linked worktree exits 1 before any git operation; both checkouts' HEADs unchanged");

  cleanupWorktree(PRIMARY, LINKED);
}

// ---------------------------------------------------------------------------
// Part 4 — an in-progress pick (started outside --integrate) refuses.
// ---------------------------------------------------------------------------
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't567-branch-4');

  // Build a genuine conflict: PRIMARY and LINKED both edit the same file.
  writeUtf8(path.join(PRIMARY, 'conflict.txt'), 'primary version\n');
  runGit(['add', 'conflict.txt'], PRIMARY);
  runGit(['commit', '-q', '-m', 'primary edits conflict.txt'], PRIMARY);

  writeUtf8(path.join(LINKED, 'conflict.txt'), 'linked version\n');
  runGit(['add', 'conflict.txt'], LINKED);
  runGit(['commit', '-q', '-m', 'linked edits conflict.txt'], LINKED);
  const conflictingHash = runGit(['rev-parse', 'HEAD'], LINKED);

  // Start a conflicting cherry-pick DIRECTLY (not through --integrate), and
  // leave it unresolved — this is the "in progress from any source" case.
  const directPick = tryGit(['cherry-pick', conflictingHash], PRIMARY);
  assert.notStrictEqual(directPick.status, 0, 'Test 4 setup FAIL: the direct cherry-pick was expected to conflict');
  assert.ok(fs.existsSync(path.join(PRIMARY, '.git', 'CHERRY_PICK_HEAD')), 'Test 4 setup FAIL: CHERRY_PICK_HEAD must exist after the conflicting pick');

  const primaryHeadBefore = runGit(['rev-parse', 'HEAD'], PRIMARY);

  const env = baseEnv(PRIMARY);
  const r = runIntegrate([conflictingHash], PRIMARY, env);

  assert.strictEqual(r.status, 1, `Test 4 FAIL: expected exit 1, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.ok(
    r.stderr.toLowerCase().includes('already in progress'),
    `Test 4 FAIL: stderr must name the in-progress pick. stderr:\n${r.stderr}`
  );

  const primaryHeadAfter = runGit(['rev-parse', 'HEAD'], PRIMARY);
  assert.strictEqual(primaryHeadAfter, primaryHeadBefore, 'Test 4 FAIL: --integrate must not touch PRIMARY while a pick is already in progress');
  assert.ok(fs.existsSync(path.join(PRIMARY, '.git', 'CHERRY_PICK_HEAD')), 'Test 4 FAIL: the in-progress pick must still be present (no auto-abort)');

  console.log('Test 4 passed: an in-progress pick started outside --integrate causes --integrate to refuse, exit 1, untouched');

  runGit(['cherry-pick', '--abort'], PRIMARY);
  cleanupWorktree(PRIMARY, LINKED);
}

// ---------------------------------------------------------------------------
// Part 5 — a conflicting pick driven THROUGH --integrate exits non-zero,
// names --abort/--continue with no auto-abort, and a second invocation
// refuses.
// ---------------------------------------------------------------------------
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't567-branch-5');

  writeUtf8(path.join(PRIMARY, 'conflict.txt'), 'primary version\n');
  runGit(['add', 'conflict.txt'], PRIMARY);
  runGit(['commit', '-q', '-m', 'primary edits conflict.txt'], PRIMARY);

  writeUtf8(path.join(LINKED, 'conflict.txt'), 'linked version\n');
  runGit(['add', 'conflict.txt'], LINKED);
  runGit(['commit', '-q', '-m', 'linked edits conflict.txt'], LINKED);
  const conflictingHash = runGit(['rev-parse', 'HEAD'], LINKED);

  const env = baseEnv(PRIMARY);
  const r1 = runIntegrate([conflictingHash], PRIMARY, env);

  assert.notStrictEqual(r1.status, 0, `Test 5 FAIL: a conflicting pick must exit non-zero. stdout:\n${r1.stdout}\nstderr:\n${r1.stderr}`);
  const combined1 = r1.stdout + r1.stderr;
  assert.ok(combined1.includes('cherry-pick --abort'), `Test 5 FAIL: must name "cherry-pick --abort". output:\n${combined1}`);
  assert.ok(combined1.includes('cherry-pick --continue'), `Test 5 FAIL: must name "cherry-pick --continue". output:\n${combined1}`);
  assert.ok(fs.existsSync(path.join(PRIMARY, '.git', 'CHERRY_PICK_HEAD')), 'Test 5 FAIL: the conflict must be left unresolved (no auto-abort)');

  // A second invocation, of ANY spec, must refuse rather than pile a second
  // pick on top of the first.
  const r2 = runIntegrate([conflictingHash], PRIMARY, env);
  assert.strictEqual(r2.status, 1, `Test 5 FAIL: the second invocation must refuse (exit 1), got ${r2.status}`);
  assert.ok(
    r2.stderr.toLowerCase().includes('already in progress'),
    `Test 5 FAIL: the second invocation's stderr must name the in-progress pick. stderr:\n${r2.stderr}`
  );

  console.log('Test 5 passed: a conflicting pick through --integrate exits non-zero naming --abort/--continue with no auto-abort; a second invocation refuses');

  runGit(['cherry-pick', '--abort'], PRIMARY);
  cleanupWorktree(PRIMARY, LINKED);
}

// ---------------------------------------------------------------------------
// Part 6 — the range form prints one `integrated:` line per commit.
// ---------------------------------------------------------------------------
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't567-branch-6');
  const baseHash = runGit(['rev-parse', 'HEAD'], LINKED); // shared ancestor with PRIMARY

  writeUtf8(path.join(LINKED, 'range-a.txt'), 'range a\n');
  runGit(['add', 'range-a.txt'], LINKED);
  runGit(['commit', '-q', '-m', 'range commit A'], LINKED);

  writeUtf8(path.join(LINKED, 'range-b.txt'), 'range b\n');
  runGit(['add', 'range-b.txt'], LINKED);
  runGit(['commit', '-q', '-m', 'range commit B'], LINKED);
  const tipHash = runGit(['rev-parse', 'HEAD'], LINKED);

  const env = baseEnv(PRIMARY);
  const r = runIntegrate([`${baseHash}..${tipHash}`], PRIMARY, env);

  assert.strictEqual(r.status, 0, `Test 6 FAIL: expected exit 0, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  const hashes = extractIntegratedHashes(r.stdout);
  assert.strictEqual(hashes.length, 2, `Test 6 FAIL: expected exactly two "integrated:" lines, got ${hashes.length}. stdout:\n${r.stdout}`);

  const commitCount = runGit(['rev-list', '--count', `main`], PRIMARY);
  // init commit + 2 cherry-picked commits = 3
  assert.strictEqual(commitCount, '3', `Test 6 FAIL: PRIMARY main must now have 3 commits, has ${commitCount}`);

  console.log('Test 6 passed: the range form prints one "integrated:" line per commit, in order, and both land on PRIMARY main');

  cleanupWorktree(PRIMARY, LINKED);
}

// ---------------------------------------------------------------------------
// Part 7 — a placeholder-version fixture root refuses.
// ---------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't567-placeholder-'));
  writeUtf8(path.join(dir, 'PROCESS_STATE.json'), JSON.stringify({ mavericks_version: NEVER_PROJECT_VERSION_PLACEHOLDER, wave: 1 }));

  const env = baseEnv(dir);
  const r = runIntegrate(['HEAD'], dir, env);

  assert.strictEqual(r.status, 1, `Test 7 FAIL: expected exit 1, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.ok(r.stderr.includes('REFUSED'), `Test 7 FAIL: stderr must contain the refusal message. stderr:\n${r.stderr}`);
  assert.ok(r.stdout.includes('REFUSED'), `Test 7 FAIL: stdout must also contain the refusal message. stdout:\n${r.stdout}`);
  assert.ok(r.stderr.includes(NEVER_PROJECT_VERSION_PLACEHOLDER), `Test 7 FAIL: refusal must name the matched placeholder. stderr:\n${r.stderr}`);

  console.log('Test 7 passed: a placeholder-version fixture root refuses, proving guardMutatingRoot() is actually wired into --integrate');

  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 8 (additional, named in the acceptance criteria) — the optional
// --task suggestion line: present + correct when the task resolves to
// exactly one block; absent with a named warning when it does not.
// ---------------------------------------------------------------------------
{
  const PRIMARY = initPrimary();
  writeUtf8(
    path.join(PRIMARY, 'BACKLOG.md'),
    `# BACKLOG

## Active Wave

### T-901 — Fixture task
- **Status:** in_progress
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** unit
`
  );
  runGit(['add', 'BACKLOG.md'], PRIMARY);
  runGit(['commit', '-q', '-m', 'add fixture BACKLOG.md'], PRIMARY);

  const LINKED = addLinkedWorktree(PRIMARY, 't567-branch-8');
  writeUtf8(path.join(LINKED, 'feature-8.txt'), 'feature eight\n');
  runGit(['add', 'feature-8.txt'], LINKED);
  runGit(['commit', '-q', '-m', 'feature eight'], LINKED);
  const worktreeHash = runGit(['rev-parse', 'HEAD'], LINKED);

  const env = baseEnv(PRIMARY);

  // 8a — a valid, present task prints the suggestion with the landed hash.
  const rValid = runIntegrate([worktreeHash, '--task', 'T-901'], PRIMARY, env);
  assert.strictEqual(rValid.status, 0, `Test 8a FAIL: expected exit 0, got ${rValid.status}. stdout:\n${rValid.stdout}`);
  const landedHash = extractIntegratedHashes(rValid.stdout)[0];
  assert.ok(
    rValid.stdout.includes(`--set-status T-901 merged --commit ${landedHash}`),
    `Test 8a FAIL: expected a --set-status suggestion naming T-901 and the landed hash. stdout:\n${rValid.stdout}`
  );
  console.log('Test 8a passed: --task T-901 (present) prints a --set-status suggestion naming the landed hash');

  // 8b — a task id that does not resolve prints a named warning, not a
  // suggestion, and does not fail the run.
  writeUtf8(path.join(LINKED, 'feature-8b.txt'), 'feature eight b\n');
  runGit(['add', 'feature-8b.txt'], LINKED);
  runGit(['commit', '-q', '-m', 'feature eight b'], LINKED);
  const worktreeHash2 = runGit(['rev-parse', 'HEAD'], LINKED);

  const rMissing = runIntegrate([worktreeHash2, '--task', 'T-999'], PRIMARY, env);
  assert.strictEqual(rMissing.status, 0, `Test 8b FAIL: expected exit 0, got ${rMissing.status}. stdout:\n${rMissing.stdout}`);
  assert.ok(!rMissing.stdout.includes('--set-status T-999'), `Test 8b FAIL: no suggestion should be printed for an unresolved task. stdout:\n${rMissing.stdout}`);
  assert.ok(rMissing.stdout.includes('T-999') && rMissing.stdout.includes('not found'), `Test 8b FAIL: expected a named warning for T-999. stdout:\n${rMissing.stdout}`);
  console.log('Test 8b passed: --task T-999 (absent) prints a named warning, no suggestion, and does not fail the run');

  // 8c — omitting --task entirely integrates with no suggestion at all
  // (--task is OPTIONAL — integrating a non-task commit never requires
  // inventing a task id).
  writeUtf8(path.join(LINKED, 'feature-8c.txt'), 'feature eight c\n');
  runGit(['add', 'feature-8c.txt'], LINKED);
  runGit(['commit', '-q', '-m', 'feature eight c'], LINKED);
  const worktreeHash3 = runGit(['rev-parse', 'HEAD'], LINKED);

  const rNoTask = runIntegrate([worktreeHash3], PRIMARY, env);
  assert.strictEqual(rNoTask.status, 0, `Test 8c FAIL: expected exit 0, got ${rNoTask.status}`);
  assert.ok(!rNoTask.stdout.includes('--set-status'), `Test 8c FAIL: no --set-status suggestion should appear when --task is omitted. stdout:\n${rNoTask.stdout}`);
  console.log('Test 8c passed: omitting --task integrates the commit with no suggestion printed — never required');

  cleanupWorktree(PRIMARY, LINKED);
}

// ---------------------------------------------------------------------------
// Part 9 (additional, named in the acceptance criteria) — --integrate writes
// NO state artifact: BACKLOG.md/TASK_STATUS.md are byte-identical before and
// after a successful integration.
// ---------------------------------------------------------------------------
{
  const PRIMARY = initPrimary();
  const backlogContent = `# BACKLOG

## Active Wave

### T-902 — Fixture task
- **Status:** in_progress
`;
  const taskStatusContent = `# TASK_STATUS

## Active tasks

### T-902 — Fixture task
- **Status:** in_progress
- **Evidence:** —
`;
  writeUtf8(path.join(PRIMARY, 'BACKLOG.md'), backlogContent);
  writeUtf8(path.join(PRIMARY, 'TASK_STATUS.md'), taskStatusContent);
  runGit(['add', 'BACKLOG.md', 'TASK_STATUS.md'], PRIMARY);
  runGit(['commit', '-q', '-m', 'add fixture state artifacts'], PRIMARY);

  const LINKED = addLinkedWorktree(PRIMARY, 't567-branch-9');
  writeUtf8(path.join(LINKED, 'feature-9.txt'), 'feature nine\n');
  runGit(['add', 'feature-9.txt'], LINKED);
  runGit(['commit', '-q', '-m', 'feature nine'], LINKED);
  const worktreeHash = runGit(['rev-parse', 'HEAD'], LINKED);

  const env = baseEnv(PRIMARY);
  const r = runIntegrate([worktreeHash, '--task', 'T-902'], PRIMARY, env);
  assert.strictEqual(r.status, 0, `Test 9 FAIL: expected exit 0, got ${r.status}. stdout:\n${r.stdout}`);

  const backlogAfter = readUtf8(path.join(PRIMARY, 'BACKLOG.md'));
  const taskStatusAfter = readUtf8(path.join(PRIMARY, 'TASK_STATUS.md'));
  assert.strictEqual(backlogAfter, backlogContent, 'Test 9 FAIL: BACKLOG.md must be byte-identical — --integrate must write no state artifact');
  assert.strictEqual(taskStatusAfter, taskStatusContent, 'Test 9 FAIL: TASK_STATUS.md must be byte-identical — --integrate must write no state artifact');

  console.log('Test 9 passed: --integrate writes no state artifact even when --task resolves and a suggestion is printed');

  cleanupWorktree(PRIMARY, LINKED);
}

// ---------------------------------------------------------------------------
// Part 10 (T-899) — every commit --integrate lands carries, as a WHOLE LINE of
// its message, the origin record `(cherry picked from commit <full-hash>)`
// naming the picked commit (the range form records each commit's own hash).
// The hashes are produced at runtime; no literal hash appears in this file.
// ---------------------------------------------------------------------------
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't899-branch-10');
  const baseHash = runGit(['rev-parse', 'HEAD'], LINKED);

  writeUtf8(path.join(LINKED, 'origin-a.txt'), 'origin a\n');
  runGit(['add', 'origin-a.txt'], LINKED);
  runGit(['commit', '-q', '-m', 'origin commit A'], LINKED);
  const hashA = runGit(['rev-parse', 'HEAD'], LINKED);
  writeUtf8(path.join(LINKED, 'origin-b.txt'), 'origin b\n');
  runGit(['add', 'origin-b.txt'], LINKED);
  runGit(['commit', '-q', '-m', 'origin commit B', '-m', 'Co-Authored-By: Fixture User <fixture@example.com>'], LINKED);
  const hashB = runGit(['rev-parse', 'HEAD'], LINKED);

  const env = baseEnv(PRIMARY);
  const r = runIntegrate([`${baseHash}..${hashB}`], PRIMARY, env);
  assert.strictEqual(r.status, 0, `Test 10 FAIL: expected exit 0, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.strictEqual(extractIntegratedHashes(r.stdout).length, 2, `Test 10 FAIL: both "integrated:" lines must still print. stdout:\n${r.stdout}`);

  const messageLines = (rev) => runGit(['log', '-1', '--format=%B', rev], PRIMARY).split('\n');
  const landedB = messageLines('HEAD');
  const landedA = messageLines('HEAD~1');
  assert.ok(
    landedA.includes(`(cherry picked from commit ${hashA})`),
    `Test 10 FAIL: commit A's landed message must carry its origin line as a whole line. lines:\n${landedA.join('\n')}`
  );
  assert.ok(
    landedB.includes(`(cherry picked from commit ${hashB})`),
    `Test 10 FAIL: commit B's landed message must carry its origin line as a whole line. lines:\n${landedB.join('\n')}`
  );
  assert.strictEqual(
    landedB.filter((l) => l.startsWith('(cherry picked from commit ')).length,
    1,
    'Test 10 FAIL: exactly one origin line per landed commit'
  );

  console.log('Test 10 passed: --integrate lands each commit (range form) with its whole-line origin record naming the picked commit');
  cleanupWorktree(PRIMARY, LINKED);
}

// Part 10b (T-899) — the conflict output gains one line saying the origin
// record is already in the pending message and survives --continue, while
// abort-and-reapply-by-hand loses it; git really does hold the line in the
// pending message at that point.
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't899-branch-10b');

  writeUtf8(path.join(PRIMARY, 'conflict.txt'), 'primary version\n');
  runGit(['add', 'conflict.txt'], PRIMARY);
  runGit(['commit', '-q', '-m', 'primary edits conflict.txt'], PRIMARY);
  writeUtf8(path.join(LINKED, 'conflict.txt'), 'linked version\n');
  runGit(['add', 'conflict.txt'], LINKED);
  runGit(['commit', '-q', '-m', 'linked edits conflict.txt'], LINKED);
  const conflictingHash = runGit(['rev-parse', 'HEAD'], LINKED);

  const r = runIntegrate([conflictingHash], PRIMARY, baseEnv(PRIMARY));
  assert.notStrictEqual(r.status, 0, 'Test 10b FAIL: a conflicting pick must exit non-zero');
  const combined = r.stdout + r.stderr;
  assert.ok(
    /origin record is already in the pending message and survives `cherry-pick --continue`/.test(combined) &&
      /abort-and-reapply-by-hand loses it/.test(combined),
    `Test 10b FAIL: the conflict output must carry the origin-record line. output:\n${combined}`
  );
  const pending = fs.readFileSync(path.join(PRIMARY, '.git', 'MERGE_MSG'), 'utf8').split('\n');
  assert.ok(
    pending.includes(`(cherry picked from commit ${conflictingHash})`),
    `Test 10b FAIL: git must already hold the origin line in the pending message. MERGE_MSG:\n${pending.join('\n')}`
  );

  console.log('Test 10b passed: the conflict output states the origin record survives --continue, and the pending message holds it');
  runGit(['cherry-pick', '--abort'], PRIMARY);
  cleanupWorktree(PRIMARY, LINKED);
}

// ===========================================================================
// T-970 — --integrate lands every commit it is given and refuses with a named
// cause before any pick. Parts 11 to 20 below pin acceptance criteria (a) to
// (j); Parts 1 to 10b above are unchanged. Every hash is produced at runtime.
// ===========================================================================

function commitFile(dir, name, content, message) {
  writeUtf8(path.join(dir, name), content);
  runGit(['add', name], dir);
  runGit(['commit', '-q', '-m', message], dir);
  return runGit(['rev-parse', 'HEAD'], dir);
}

function cleanupExtra(primary, linked) {
  tryGit(['worktree', 'remove', '--force', linked], primary);
  fs.rmSync(linked, { recursive: true, force: true });
}

const NO_CONFLICT_WORDING = /CONFLICT|abort|continue/i;

// Part 11 (a) — two positional commits both land, in order, each with the
// whole-line origin record, and two `integrated:` lines print.
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't970-branch-11');
  const hashA = commitFile(LINKED, 'a.txt', 'a\n', 'pos commit A');
  const hashB = commitFile(LINKED, 'b.txt', 'b\n', 'pos commit B');

  const r = runIntegrate([hashA, hashB], PRIMARY, baseEnv(PRIMARY));
  assert.strictEqual(r.status, 0, `Test 11 FAIL: expected exit 0, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.strictEqual(extractIntegratedHashes(r.stdout).length, 2, `Test 11 FAIL: two "integrated:" lines expected. stdout:\n${r.stdout}`);
  assert.strictEqual(runGit(['rev-list', '--count', 'main'], PRIMARY), '3', 'Test 11 FAIL: PRIMARY main must hold init + A + B');
  const msg = (rev) => runGit(['log', '-1', '--format=%B', rev], PRIMARY).split('\n');
  assert.ok(msg('HEAD~1').includes(`(cherry picked from commit ${hashA})`), 'Test 11 FAIL: A must land first with its origin line');
  assert.ok(msg('HEAD').includes(`(cherry picked from commit ${hashB})`), 'Test 11 FAIL: B must land second with its origin line');
  console.log('Test 11 passed: two positional commits both land in order, each with the whole-line origin record');
  cleanupWorktree(PRIMARY, LINKED);
}

// Part 12 (b) — --branch lands HEAD..<name> oldest first; zero ahead exits 0
// with the nothing-to-integrate wording; --branch plus a positional refuses.
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't970-branch-12');
  const EMPTY = addLinkedWorktree(PRIMARY, 't970-branch-12-empty');
  const hashA = commitFile(LINKED, 'a.txt', 'a\n', 'branch commit A');
  const hashB = commitFile(LINKED, 'b.txt', 'b\n', 'branch commit B');
  const hashC = commitFile(LINKED, 'c.txt', 'c\n', 'branch commit C');
  const env = baseEnv(PRIMARY);
  const before = runGit(['rev-parse', 'HEAD'], PRIMARY);

  const refused = runIntegrate(['--branch', 't970-branch-12', hashA], PRIMARY, env);
  assert.notStrictEqual(refused.status, 0, 'Test 12 FAIL: --branch with a positional spec must be refused');
  assert.ok(/--branch/.test(refused.stderr) && /positional/i.test(refused.stderr), `Test 12 FAIL: refusal must name the combination. stderr:\n${refused.stderr}`);
  assert.strictEqual(runGit(['rev-parse', 'HEAD'], PRIMARY), before, 'Test 12 FAIL: a refused combination must land nothing');

  const none = runIntegrate(['--branch', 't970-branch-12-empty'], PRIMARY, env);
  assert.strictEqual(none.status, 0, `Test 12 FAIL: zero commits ahead must exit 0. stderr:\n${none.stderr}`);
  assert.ok(/nothing to integrate/.test(none.stdout), `Test 12 FAIL: nothing-to-integrate wording expected. stdout:\n${none.stdout}`);

  const r = runIntegrate(['--branch', 't970-branch-12'], PRIMARY, env);
  assert.strictEqual(r.status, 0, `Test 12 FAIL: expected exit 0, got ${r.status}. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.strictEqual(extractIntegratedHashes(r.stdout).length, 3, `Test 12 FAIL: three "integrated:" lines expected. stdout:\n${r.stdout}`);
  const origin = (rev) => runGit(['log', '-1', '--format=%B', rev], PRIMARY).split('\n');
  assert.ok(origin('HEAD~2').includes(`(cherry picked from commit ${hashA})`), 'Test 12 FAIL: oldest commit must land first');
  assert.ok(origin('HEAD~1').includes(`(cherry picked from commit ${hashB})`), 'Test 12 FAIL: middle commit second');
  assert.ok(origin('HEAD').includes(`(cherry picked from commit ${hashC})`), 'Test 12 FAIL: tip lands last');
  console.log('Test 12 passed: --branch lands every commit oldest first; zero ahead is a no-op; --branch plus a positional refuses');
  cleanupExtra(PRIMARY, EMPTY);
  cleanupWorktree(PRIMARY, LINKED);
}

// Part 13 (c) — a single positional naming a local branch more than one commit
// ahead is refused before any pick, naming --branch; one commit ahead proceeds.
{
  const PRIMARY = initPrimary();
  const TWO = addLinkedWorktree(PRIMARY, 't970-branch-13-two');
  const ONE = addLinkedWorktree(PRIMARY, 't970-branch-13-one');
  commitFile(TWO, 'a.txt', 'a\n', 'two ahead A');
  commitFile(TWO, 'b.txt', 'b\n', 'two ahead B');
  commitFile(ONE, 'c.txt', 'c\n', 'one ahead');
  const env = baseEnv(PRIMARY);
  const before = runGit(['rev-parse', 'HEAD'], PRIMARY);

  const refused = runIntegrate(['t970-branch-13-two'], PRIMARY, env);
  assert.notStrictEqual(refused.status, 0, 'Test 13 FAIL: a branch two commits ahead named positionally must be refused');
  assert.ok(refused.stderr.includes('--branch'), `Test 13 FAIL: refusal must name --branch. stderr:\n${refused.stderr}`);
  assert.strictEqual(runGit(['rev-parse', 'HEAD'], PRIMARY), before, 'Test 13 FAIL: nothing may land before the refusal');

  const ok = runIntegrate(['t970-branch-13-one'], PRIMARY, env);
  assert.strictEqual(ok.status, 0, `Test 13 FAIL: a branch one commit ahead must proceed. stderr:\n${ok.stderr}`);
  assert.strictEqual(extractIntegratedHashes(ok.stdout).length, 1, 'Test 13 FAIL: one "integrated:" line expected');
  console.log('Test 13 passed: a branch more than one commit ahead is refused naming --branch; one commit ahead proceeds');
  cleanupExtra(PRIMARY, ONE);
  cleanupWorktree(PRIMARY, TWO);
}

// Part 14 (d) — a range whose left endpoint is neither an ancestor of HEAD nor
// a recorded pick origin in HEAD's history is refused, naming first^..tip.
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't970-branch-14');
  const hashA = commitFile(LINKED, 'a.txt', 'a\n', 'range commit A');
  const hashB = commitFile(LINKED, 'b.txt', 'b\n', 'range commit B');
  const env = baseEnv(PRIMARY);
  const before = runGit(['rev-parse', 'HEAD'], PRIMARY);

  const refused = runIntegrate([`${hashA}..${hashB}`], PRIMARY, env);
  assert.notStrictEqual(refused.status, 0, 'Test 14 FAIL: a range with a foreign left endpoint must be refused');
  assert.ok(refused.stderr.includes('first^..tip'), `Test 14 FAIL: refusal must name the first^..tip form. stderr:\n${refused.stderr}`);
  assert.strictEqual(runGit(['rev-parse', 'HEAD'], PRIMARY), before, 'Test 14 FAIL: nothing may land before the refusal');

  const caret = runIntegrate([`${hashA}^..${hashB}`], PRIMARY, env);
  assert.strictEqual(caret.status, 0, `Test 14 FAIL: the first^..tip form must work. stderr:\n${caret.stderr}`);
  assert.strictEqual(extractIntegratedHashes(caret.stdout).length, 2, 'Test 14 FAIL: both commits must land for first^..tip');
  cleanupWorktree(PRIMARY, LINKED);

  // A left endpoint recorded as a pick origin in HEAD's history is accepted.
  const P2 = initPrimary();
  const L2 = addLinkedWorktree(P2, 't970-branch-14b');
  const a2 = commitFile(L2, 'a.txt', 'a\n', 'range commit A');
  const b2 = commitFile(L2, 'b.txt', 'b\n', 'range commit B');
  commitFile(P2, 'sibling.txt', 's\n', 'sibling lands first');
  const first = runIntegrate([a2], P2, baseEnv(P2));
  assert.strictEqual(first.status, 0, `Test 14 FAIL: setup pick of A failed. stderr:\n${first.stderr}`);
  const second = runIntegrate([`${a2}..${b2}`], P2, baseEnv(P2));
  assert.strictEqual(second.status, 0, `Test 14 FAIL: a left endpoint recorded as a pick origin must be accepted. stderr:\n${second.stderr}`);
  assert.strictEqual(extractIntegratedHashes(second.stdout).length, 1, 'Test 14 FAIL: only B lands for A..B');
  console.log('Test 14 passed: a foreign left endpoint is refused naming first^..tip; an ancestor-free recorded origin is accepted');
  cleanupWorktree(P2, L2);
}

// Part 15 (e) — an index differing from HEAD refuses before any pick with a
// REFUSED line naming the staged paths; a stale index names `git reset -q`.
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't970-branch-15');
  const hashA = commitFile(LINKED, 'a.txt', 'a\n', 'index fixture commit');
  const env = baseEnv(PRIMARY);
  const before = runGit(['rev-parse', 'HEAD'], PRIMARY);
  const check = (label, r) => {
    assert.notStrictEqual(r.status, 0, `Test 15 FAIL (${label}): must exit non-zero. stdout:\n${r.stdout}`);
    const out = r.stdout + r.stderr;
    assert.ok(/^REFUSED:/m.test(r.stderr), `Test 15 FAIL (${label}): a line must begin with REFUSED:. stderr:\n${r.stderr}`);
    assert.ok(out.includes('seed.txt'), `Test 15 FAIL (${label}): the staged path must be named. output:\n${out}`);
    assert.ok(/no pick was started/.test(out), `Test 15 FAIL (${label}): must say no pick was started. output:\n${out}`);
    assert.ok(!NO_CONFLICT_WORDING.test(out), `Test 15 FAIL (${label}): no conflict, abort or continue wording allowed. output:\n${out}`);
    assert.ok(!fs.existsSync(path.join(PRIMARY, '.git', 'CHERRY_PICK_HEAD')), `Test 15 FAIL (${label}): no pick may be in progress`);
    assert.strictEqual(runGit(['rev-parse', 'HEAD'], PRIMARY), before, `Test 15 FAIL (${label}): HEAD must not move`);
  };

  // Staged and the working tree carries the same edit: real work, not stale.
  writeUtf8(path.join(PRIMARY, 'seed.txt'), 'edited\n');
  runGit(['add', 'seed.txt'], PRIMARY);
  const real = runIntegrate([hashA], PRIMARY, env);
  check('real staged change', real);
  assert.ok(!/reset -q/.test(real.stdout + real.stderr) && !/stale/.test(real.stdout + real.stderr), 'Test 15 FAIL: a real staged edit must not be called stale');

  // Index differs, working tree equals HEAD for the path: the index alone is stale.
  writeUtf8(path.join(PRIMARY, 'seed.txt'), 'seed\n');
  const stale = runIntegrate([hashA], PRIMARY, env);
  check('stale index', stale);
  assert.ok(/index alone is stale/.test(stale.stderr) && /git reset -q/.test(stale.stderr), `Test 15 FAIL: stale index must say so and name git reset -q. stderr:\n${stale.stderr}`);
  console.log('Test 15 passed: a differing index refuses before any pick with REFUSED, the staged paths, no conflict wording; a stale index names git reset -q');
  runGit(['reset', '-q'], PRIMARY);
  cleanupWorktree(PRIMARY, LINKED);
}

// Part 16 (f) — with --branch a dirty source worktree refuses naming the
// worktree and the paths; the positional form does not inspect it.
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't970-branch-16');
  const hashA = commitFile(LINKED, 'a.txt', 'a\n', 'dirty source commit');
  writeUtf8(path.join(LINKED, 'untracked-notes.txt'), 'not committed\n');
  const env = baseEnv(PRIMARY);
  const before = runGit(['rev-parse', 'HEAD'], PRIMARY);

  const refused = runIntegrate(['--branch', 't970-branch-16'], PRIMARY, env);
  assert.notStrictEqual(refused.status, 0, 'Test 16 FAIL: --branch with a dirty source worktree must be refused');
  const out = refused.stdout + refused.stderr;
  assert.ok(out.includes(path.basename(LINKED)), `Test 16 FAIL: the worktree must be named. output:\n${out}`);
  assert.ok(out.includes('untracked-notes.txt'), `Test 16 FAIL: the paths must be named. output:\n${out}`);
  assert.strictEqual(runGit(['rev-parse', 'HEAD'], PRIMARY), before, 'Test 16 FAIL: nothing may land');

  const positional = runIntegrate([hashA], PRIMARY, env);
  assert.strictEqual(positional.status, 0, `Test 16 FAIL: the positional form must not inspect the source worktree. stderr:\n${positional.stderr}`);
  console.log('Test 16 passed: --branch refuses a dirty source worktree naming it and the paths; the positional form does not inspect it');
  cleanupWorktree(PRIMARY, LINKED);
}

// Part 17 (g) — a pick that fails with no pick in progress prints git's stderr
// verbatim with no conflict wording (a merge commit picked without -m).
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't970-branch-17');
  const baseHash = runGit(['rev-parse', 'HEAD'], LINKED);
  commitFile(LINKED, 'a.txt', 'a\n', 'merge fixture main side');
  runGit(['checkout', '-q', '-b', 't970-side-17', baseHash], LINKED);
  commitFile(LINKED, 'side.txt', 's\n', 'merge fixture side');
  runGit(['checkout', '-q', 't970-branch-17'], LINKED);
  runGit(['merge', '-q', '--no-ff', '-m', 'merge fixture', 't970-side-17'], LINKED);
  const mergeHash = runGit(['rev-parse', 'HEAD'], LINKED);

  const r = runIntegrate([mergeHash], PRIMARY, baseEnv(PRIMARY));
  assert.notStrictEqual(r.status, 0, 'Test 17 FAIL: picking a merge commit without -m must fail');
  assert.ok(!fs.existsSync(path.join(PRIMARY, '.git', 'CHERRY_PICK_HEAD')), 'Test 17 FAIL: fixture must leave no pick in progress');
  assert.ok(/is a merge but no -m option was given/.test(r.stderr), `Test 17 FAIL: git's stderr must appear verbatim. stderr:\n${r.stderr}`);
  assert.ok(!NO_CONFLICT_WORDING.test(r.stdout + r.stderr), `Test 17 FAIL: no conflict, abort or continue wording when no pick is in progress. output:\n${r.stdout}${r.stderr}`);
  console.log('Test 17 passed: a failed pick with none in progress prints git stderr verbatim without the conflict wording');
  cleanupWorktree(PRIMARY, LINKED);
}

// Part 18 (h) — a spec or --branch value beginning with a dash is refused
// before any git call (a fake git on PATH records every call it receives).
{
  const PRIMARY = initPrimary();
  const SHIM = fs.mkdtempSync(path.join(os.tmpdir(), 't970-shim-'));
  const LOG = path.join(SHIM, 'calls.log');
  writeUtf8(path.join(SHIM, 'git'), `#!/bin/sh\necho "$@" >> "${LOG}"\nexit 1\n`);
  fs.chmodSync(path.join(SHIM, 'git'), 0o755);
  const env = { ...baseEnv(PRIMARY), PATH: `${SHIM}${path.delimiter}${process.env.PATH}` };

  for (const args of [['--upload-pack=x'], ['--branch', '-x'], ['-n']]) {
    const r = runIntegrate(args, PRIMARY, env);
    assert.notStrictEqual(r.status, 0, `Test 18 FAIL: ${args.join(' ')} must be refused`);
    assert.ok(/dash/i.test(r.stderr), `Test 18 FAIL: the refusal must name the leading dash. stderr:\n${r.stderr}`);
    assert.ok(!fs.existsSync(LOG), `Test 18 FAIL: no git call may precede the refusal of ${args.join(' ')}; calls:\n${fs.existsSync(LOG) ? readUtf8(LOG) : ''}`);
  }
  console.log('Test 18 passed: a spec or --branch value beginning with a dash is refused before any git call');
  fs.rmSync(SHIM, { recursive: true, force: true });
  fs.rmSync(PRIMARY, { recursive: true, force: true });
}

// Part 19 (i) — the plan (count plus one short-hash and subject line per
// commit) prints before picking; the `integrated:` lines stay byte-identical.
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't970-branch-19');
  const hashA = commitFile(LINKED, 'a.txt', 'a\n', 'plan subject alpha');
  const hashB = commitFile(LINKED, 'b.txt', 'b\n', 'plan subject beta');
  const r = runIntegrate([hashA, hashB], PRIMARY, baseEnv(PRIMARY));
  assert.strictEqual(r.status, 0, `Test 19 FAIL: expected exit 0. stderr:\n${r.stderr}`);
  const lines = r.stdout.split('\n');
  const countIdx = lines.findIndex((l) => /^Integrating 2 commit\(s\)/.test(l));
  assert.ok(countIdx >= 0, `Test 19 FAIL: a line with the commit count must print. stdout:\n${r.stdout}`);
  const shortA = runGit(['rev-parse', '--short', hashA], LINKED);
  const shortB = runGit(['rev-parse', '--short', hashB], LINKED);
  assert.strictEqual(lines[countIdx + 1], `  ${shortA} plan subject alpha`, `Test 19 FAIL: first plan line. stdout:\n${r.stdout}`);
  assert.strictEqual(lines[countIdx + 2], `  ${shortB} plan subject beta`, `Test 19 FAIL: second plan line. stdout:\n${r.stdout}`);
  const firstIntegrated = lines.findIndex((l) => /^integrated: /.test(l));
  assert.ok(countIdx < firstIntegrated, 'Test 19 FAIL: the plan must print before the first pick');
  const landed = [runGit(['rev-parse', '--short', 'HEAD~1'], PRIMARY), runGit(['rev-parse', '--short', 'HEAD'], PRIMARY)];
  assert.deepStrictEqual(
    lines.filter((l) => /^integrated: /.test(l)),
    landed.map((h) => `integrated: ${h}`),
    'Test 19 FAIL: the integrated lines must keep their exact form'
  );
  console.log('Test 19 passed: the plan prints the count and one short-hash and subject line per commit; integrated lines unchanged');
  cleanupWorktree(PRIMARY, LINKED);
}

// Part 20 (j) — the usage text, both wrappers' help and the command doc state
// the new forms and refusals.
{
  const REPO = path.resolve(SCRIPTS_DIR, '..');
  const help = spawnSync(NODE_BIN, [INTEGRATE_PATH, '--help'], { encoding: 'utf8' });
  assert.ok(help.stdout.includes('--branch') && /REFUSED|refuses/.test(help.stdout), `Test 20 FAIL: script usage must state --branch and the refusals. stdout:\n${help.stdout}`);
  const canonical = readUtf8(path.join(REPO, 'scripts', 'mavp-operator'));
  const canonicalHelp = canonical.slice(canonical.indexOf('--integrate      Cherry-pick'), canonical.indexOf('--worktree-report'));
  assert.ok(canonicalHelp.includes('--branch'), 'Test 20 FAIL: the canonical wrapper help must state --branch');
  const installer = readUtf8(path.join(REPO, 'scripts', 'mavp-install.js'));
  const installerHelp = installer.slice(installer.indexOf('--integrate      Cherry-pick'), installer.indexOf('--worktree-report', installer.indexOf('--integrate      Cherry-pick')));
  assert.ok(installerHelp.includes('--branch'), 'Test 20 FAIL: the adopter wrapper help must state --branch');
  const doc = readUtf8(path.join(REPO, 'docs', 'core', 'OPERATOR_COMMANDS.md'));
  const start = doc.indexOf('### --integrate');
  const section = doc.slice(start, doc.indexOf('\n### ', start + 5));
  for (const needle of ['--branch', 'first^..tip', 'REFUSED', 'git reset -q', 'dash']) {
    assert.ok(section.includes(needle), `Test 20 FAIL: the ### --integrate section must mention ${needle}`);
  }
  console.log('Test 20 passed: the usage text, both wrapper helps and the command doc state the new forms and refusals');
}
