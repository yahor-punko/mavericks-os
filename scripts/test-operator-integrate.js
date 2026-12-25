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
// verbatim with no conflict wording. T-1024: a merge commit can no longer reach
// the pick (it is refused or left out of the plan first), so the failure is
// produced by an unstaged local change in the root to a file the pick edits.
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't970-branch-17');
  const hashA = commitFile(LINKED, 'seed.txt', 'seed changed on the branch\n', 'failing pick fixture');
  writeUtf8(path.join(PRIMARY, 'seed.txt'), 'unstaged local change in the root\n');

  const r = runIntegrate([hashA], PRIMARY, baseEnv(PRIMARY));
  assert.notStrictEqual(r.status, 0, 'Test 17 FAIL: a pick over an unstaged local change must fail');
  assert.ok(!fs.existsSync(path.join(PRIMARY, '.git', 'CHERRY_PICK_HEAD')), 'Test 17 FAIL: fixture must leave no pick in progress');
  assert.ok(/would be overwritten/.test(r.stderr), `Test 17 FAIL: git's stderr must appear verbatim. stderr:\n${r.stderr}`);
  // Git's own text for this failure ends with the word "Aborting", so the check names the script's wording, not that word.
  assert.ok(!/CONFLICT|Resolve the conflict|cherry-pick --(abort|continue)/.test(r.stdout + r.stderr), `Test 17 FAIL: no conflict, abort or continue wording when no pick is in progress. output:\n${r.stdout}${r.stderr}`);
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

// ===========================================================================
// T-1024 — a plan leaves out commits already landed (whole-line origin record
// in HEAD's history, carried by a commit with the same author time and subject)
// and never holds a merge commit that is not the automatic merge, so a re-run
// after a resolved conflict resumes. Parts 21 to 33. Every hash is produced at
// runtime. The verdicts come from the script's own output and exit code, not
// from git alone: git only builds the fixtures.
// ===========================================================================

function originRecordCount(dir) {
  return runGit(['log', '--format=%B', 'HEAD'], dir).split('\n').filter((l) => l.startsWith('(cherry picked from commit ')).length;
}

// A branch holding c1, a merge of main, then c2. withContent adds a file in
// the merge commit that neither parent holds.
function mergeFixture(tag, withContent, mergeSubject) {
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, tag);
  const c1 = commitFile(LINKED, 'a.txt', 'a\n', 'merge fixture c1');
  commitFile(PRIMARY, 'main-only.txt', 'main side\n', 'merge fixture main commit');
  let merge;
  if (withContent) {
    runGit(['merge', '--no-commit', '--no-ff', 'main'], LINKED);
    writeUtf8(path.join(LINKED, 'evil.txt'), 'only in the merge\n');
    runGit(['add', 'evil.txt'], LINKED);
    runGit(['commit', '-q', '-m', mergeSubject || 'merge main with its own content'], LINKED);
    merge = runGit(['rev-parse', 'HEAD'], LINKED);
  } else {
    runGit(['merge', '--no-ff', '-q', '-m', mergeSubject || 'merge main without content', 'main'], LINKED);
    merge = runGit(['rev-parse', 'HEAD'], LINKED);
  }
  const c2 = commitFile(LINKED, 'b.txt', 'b\n', 'merge fixture c2');
  return { PRIMARY, LINKED, c1, merge, c2 };
}

// Part 21 (1) — resume after a resolved conflict: the second run of the same
// --branch command lists c1 and c2 as already landed, lands only c3, exits 0,
// and HEAD's history holds exactly one commit per branch commit.
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't1024-branch-21');
  const c1 = commitFile(LINKED, 'a.txt', 'a\n', 'resume c1');
  const c2 = commitFile(LINKED, 'conflict.txt', 'linked version\n', 'resume c2');
  const c3 = commitFile(LINKED, 'c.txt', 'c\n', 'resume c3');
  commitFile(PRIMARY, 'conflict.txt', 'primary version\n', 'main side of the conflict');
  const env = baseEnv(PRIMARY);

  const first = runIntegrate(['--branch', 't1024-branch-21'], PRIMARY, env);
  assert.strictEqual(first.status, 1, `Test 21 FAIL: the first run must stop on the conflict. stdout:\n${first.stdout}\nstderr:\n${first.stderr}`);
  assert.ok(/CONFLICT/.test(first.stderr), `Test 21 FAIL: conflict expected. stderr:\n${first.stderr}`);
  assert.ok(
    /run the same --integrate command again/.test(first.stderr) && /already landed are skipped/.test(first.stderr),
    `Test 21 FAIL: the conflict output must say the same command is run again after --continue and landed commits are skipped. stderr:\n${first.stderr}`
  );
  writeUtf8(path.join(PRIMARY, 'conflict.txt'), 'resolved version\n');
  runGit(['add', 'conflict.txt'], PRIMARY);
  runGit(['-c', 'core.editor=true', 'cherry-pick', '--continue'], PRIMARY);
  const headAfterResolve = runGit(['rev-parse', 'HEAD'], PRIMARY);

  const second = runIntegrate(['--branch', 't1024-branch-21'], PRIMARY, env);
  assert.strictEqual(second.status, 0, `Test 21 FAIL: the resumed run must exit 0. stdout:\n${second.stdout}\nstderr:\n${second.stderr}`);
  const landedLines = second.stdout.split('\n').filter((l) => /^already landed: /.test(l));
  assert.strictEqual(landedLines.length, 2, `Test 21 FAIL: one already-landed line each for c1 and c2. stdout:\n${second.stdout}`);
  const shortOf = (h) => runGit(['rev-parse', '--short', h], LINKED);
  assert.ok(landedLines[0].includes(shortOf(c1)) && landedLines[0].includes('resume c1'), `Test 21 FAIL: first line must name c1. line: ${landedLines[0]}`);
  assert.ok(landedLines[1].includes(shortOf(c2)) && landedLines[1].includes('resume c2'), `Test 21 FAIL: second line must name c2. line: ${landedLines[1]}`);
  const carrierOf = (h) => runGit(['log', '-1', '--format=%h', '--fixed-strings', `--grep=(cherry picked from commit ${h})`, 'HEAD'], PRIMARY);
  assert.ok(landedLines[0].includes(carrierOf(c1)), `Test 21 FAIL: c1's line must name the landed commit carrying the record (${carrierOf(c1)}). line: ${landedLines[0]}`);
  assert.ok(landedLines[1].includes(carrierOf(c2)), `Test 21 FAIL: c2's line must name the landed commit carrying the record (${carrierOf(c2)}). line: ${landedLines[1]}`);
  assert.ok(/^Integrating 1 commit\(s\)/m.test(second.stdout), `Test 21 FAIL: the plan must count only c3. stdout:\n${second.stdout}`);
  assert.strictEqual(extractIntegratedHashes(second.stdout).length, 1, `Test 21 FAIL: one integrated line (c3). stdout:\n${second.stdout}`);
  assert.notStrictEqual(runGit(['rev-parse', 'HEAD'], PRIMARY), headAfterResolve, 'Test 21 FAIL: c3 must have landed');
  assert.strictEqual(runGit(['log', '-1', '--format=%B', 'HEAD'], PRIMARY).split('\n').filter((l) => l === `(cherry picked from commit ${c3})`).length, 1, 'Test 21 FAIL: HEAD must be c3 with its record');
  for (const h of [c1, c2, c3]) {
    const n = runGit(['log', '--format=%B', 'HEAD'], PRIMARY).split('\n').filter((l) => l === `(cherry picked from commit ${h})`).length;
    assert.strictEqual(n, 1, `Test 21 FAIL: exactly one landed commit per branch commit (${h} found ${n})`);
  }
  assert.strictEqual(originRecordCount(PRIMARY), 3, 'Test 21 FAIL: three records in total');
  assert.strictEqual(runGit(['rev-list', '--count', 'main'], PRIMARY), '5', 'Test 21 FAIL: init, the main commit and three landed commits');
  console.log('Test 21 passed: after a resolved conflict the same --branch command skips c1 and c2 (naming their carriers), lands c3 and exits 0; one commit per branch commit');
  cleanupWorktree(PRIMARY, LINKED);
}

// Part 22 (2) — a merge of main with no content of its own is listed as not
// picked; c1 and c2 land; exit 0; no merge commit lands.
{
  const { PRIMARY, LINKED, c1, merge, c2 } = mergeFixture('t1024-branch-22', false);
  const r = runIntegrate(['--branch', 't1024-branch-22'], PRIMARY, baseEnv(PRIMARY));
  assert.strictEqual(r.status, 0, `Test 22 FAIL: expected exit 0. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  const notPicked = r.stdout.split('\n').filter((l) => /^not picked: /.test(l));
  assert.strictEqual(notPicked.length, 1, `Test 22 FAIL: one not-picked line for the merge. stdout:\n${r.stdout}`);
  assert.ok(notPicked[0].includes(runGit(['rev-parse', '--short', merge], LINKED)), `Test 22 FAIL: the line must name the merge. line: ${notPicked[0]}`);
  assert.ok(/^Integrating 2 commit\(s\)/m.test(r.stdout), `Test 22 FAIL: the plan counts c1 and c2 only. stdout:\n${r.stdout}`);
  assert.strictEqual(extractIntegratedHashes(r.stdout).length, 2, `Test 22 FAIL: two integrated lines. stdout:\n${r.stdout}`);
  assert.strictEqual(runGit(['rev-list', '--merges', '--count', 'main'], PRIMARY), '0', 'Test 22 FAIL: no merge commit may land');
  assert.ok(runGit(['log', '-1', '--format=%B', 'HEAD~1'], PRIMARY).includes(`(cherry picked from commit ${c1})`), 'Test 22 FAIL: c1 lands');
  assert.ok(runGit(['log', '-1', '--format=%B', 'HEAD'], PRIMARY).includes(`(cherry picked from commit ${c2})`), 'Test 22 FAIL: c2 lands');
  console.log('Test 22 passed: a merge with no content of its own is listed as not picked; c1 and c2 land; exit 0');
  cleanupWorktree(PRIMARY, LINKED);
}

const integrateModule = require('./mavp-operator-integrate.js');
const { execFileSync } = require('node:child_process');

const DATE_1 = '2024-03-01T10:00:00+0000';
const DATE_2 = '2024-03-02T11:30:00+0000';

// A git runner for the exported predicates: throws on a non-zero exit, with the
// error carrying status, stdout and stderr, like the script's own runner.
function runnerFor(dir) {
  return (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 30 });
}

// Commit with an explicit author and committer date and a message read from stdin.
function commitAt(dir, name, content, message, isoDate) {
  writeUtf8(path.join(dir, name), content);
  runGit(['add', name], dir);
  const r = spawnSync('git', ['commit', '-q', '-F', '-'], {
    cwd: dir,
    input: message,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_DATE: isoDate, GIT_COMMITTER_DATE: isoDate },
  });
  assert.strictEqual(r.status, 0, `fixture commit failed: ${r.stderr}`);
  return runGit(['rev-parse', 'HEAD'], dir);
}

const READY_COMMAND = /--integrate\s+[0-9a-f]{7,}|mavp-operator/;

// A primary with f.txt in its base commit plus a linked worktree on `tag`.
function shapeBase(tag) {
  const PRIMARY = initPrimary();
  commitFile(PRIMARY, 'f.txt', 'one\ntwo\nthree\n', 'shape base with f.txt');
  const LINKED = addLinkedWorktree(PRIMARY, tag);
  return { PRIMARY, LINKED };
}

// The common assertions for a merge that must be refused: exit 1, HEAD unmoved,
// no pick in progress, nothing integrated, the merge named with its short hash
// and subject, no ready-to-run command, and the plan's non-merge commits listed
// for information with the sentence that picking them does not reproduce the tip.
function assertMergeRefused(label, r, PRIMARY, headBefore, spec) {
  const out = r.stdout + r.stderr;
  assert.strictEqual(r.status, 1, `${label} FAIL: expected exit 1. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.strictEqual(runGit(['rev-parse', 'HEAD'], PRIMARY), headBefore, `${label} FAIL: HEAD must not move`);
  assert.ok(!fs.existsSync(path.join(PRIMARY, '.git', 'CHERRY_PICK_HEAD')), `${label} FAIL: no pick may be in progress`);
  assert.strictEqual(extractIntegratedHashes(r.stdout).length, 0, `${label} FAIL: nothing may be picked`);
  assert.ok(/^REFUSED: /m.test(r.stderr), `${label} FAIL: a REFUSED line expected. stderr:\n${r.stderr}`);
  assert.ok(out.includes(spec.mergeLine), `${label} FAIL: the merge must be named by short hash and subject (${spec.mergeLine}). output:\n${out}`);
  assert.ok(spec.reason.test(out), `${label} FAIL: the reason must match ${spec.reason}. output:\n${out}`);
  for (const p of spec.paths || []) assert.ok(out.includes(p), `${label} FAIL: the output must name ${p}. output:\n${out}`);
  for (const l of spec.listed || []) assert.ok(out.includes(l), `${label} FAIL: the plan's non-merge commit "${l}" must be listed. output:\n${out}`);
  if ((spec.listed || []).length > 0) {
    assert.ok(/does not reproduce the branch tip/.test(out), `${label} FAIL: must say picking them one by one does not reproduce the branch tip. output:\n${out}`);
  }
  assert.ok(!READY_COMMAND.test(out), `${label} FAIL: no line may be a ready-to-run command. output:\n${out}`);
}

// Part 23 (3a to 3e) — a merge in a branch plan that is not the automatic
// merge is refused before any pick, naming the merge, the reason and the paths,
// with no ready-to-run command. The verdict is the script's own.
{
  // 3a — the merge of main keeps main's f.txt and so drops c1's edit.
  {
    const { PRIMARY, LINKED } = shapeBase('t1024-branch-23a');
    commitFile(LINKED, 'f.txt', 'one\ntwo-branch\nthree\n', 'shape 3a c1 edits f.txt');
    commitFile(PRIMARY, 'other.txt', 'other\n', 'shape 3a main adds other.txt');
    runGit(['merge', '--no-commit', '--no-ff', 'main'], LINKED);
    runGit(['checkout', 'main', '--', 'f.txt'], LINKED);
    runGit(['commit', '-q', '-m', 'shape 3a merge keeping main f.txt'], LINKED);
    const merge = runGit(['rev-parse', 'HEAD'], LINKED);
    commitFile(LINKED, 'b.txt', 'b\n', 'shape 3a c2');
    const before = runGit(['rev-parse', 'HEAD'], PRIMARY);
    const r = runIntegrate(['--branch', 't1024-branch-23a'], PRIMARY, baseEnv(PRIMARY));
    assertMergeRefused('Test 23 (3a)', r, PRIMARY, before, {
      mergeLine: `${runGit(['rev-parse', '--short', merge], LINKED)} shape 3a merge keeping main f.txt`,
      reason: /differs from the automatic merge/,
      paths: ['f.txt'],
      listed: ['shape 3a c1 edits f.txt', 'shape 3a c2'],
    });
    assert.strictEqual(readUtf8(path.join(PRIMARY, 'f.txt')), 'one\ntwo\nthree\n', "Test 23 (3a) FAIL: the target's f.txt must be unchanged");
    cleanupWorktree(PRIMARY, LINKED);
  }
  // 3b — an ours-strategy merge of a branch whose commit adds x.txt.
  {
    const { PRIMARY, LINKED } = shapeBase('t1024-branch-23b');
    const base = runGit(['rev-parse', 'HEAD'], LINKED);
    commitFile(LINKED, 'a.txt', 'a\n', 'shape 3b c1');
    runGit(['checkout', '-q', '-b', 't1024-x-23b', base], LINKED);
    commitFile(LINKED, 'x.txt', 'x\n', 'shape 3b x commit adds x.txt');
    runGit(['checkout', '-q', 't1024-branch-23b'], LINKED);
    runGit(['merge', '-s', 'ours', '--no-ff', '-q', '-m', 'shape 3b ours merge of x', 't1024-x-23b'], LINKED);
    const merge = runGit(['rev-parse', 'HEAD'], LINKED);
    commitFile(LINKED, 'b.txt', 'b\n', 'shape 3b c2');
    const before = runGit(['rev-parse', 'HEAD'], PRIMARY);
    const r = runIntegrate(['--branch', 't1024-branch-23b'], PRIMARY, baseEnv(PRIMARY));
    assertMergeRefused('Test 23 (3b)', r, PRIMARY, before, {
      mergeLine: `${runGit(['rev-parse', '--short', merge], LINKED)} shape 3b ours merge of x`,
      reason: /differs from the automatic merge/,
      paths: ['x.txt'],
      listed: ['shape 3b c1', 'shape 3b c2'],
    });
    assert.ok(!fs.existsSync(path.join(PRIMARY, 'x.txt')), 'Test 23 (3b) FAIL: x.txt must be absent from the target');
    tryGit(['branch', '-D', 't1024-x-23b'], PRIMARY);
    cleanupWorktree(PRIMARY, LINKED);
  }
  // 3c — both parents change the same line and the merge was resolved by hand.
  {
    const { PRIMARY, LINKED } = shapeBase('t1024-branch-23c');
    commitFile(LINKED, 'f.txt', 'one\ntwo-branch\nthree\n', 'shape 3c c1 edits line 2');
    commitFile(PRIMARY, 'f.txt', 'one\ntwo-main\nthree\n', 'shape 3c main edits line 2');
    const merging = tryGit(['merge', '--no-edit', 'main'], LINKED);
    assert.notStrictEqual(merging.status, 0, 'Test 23 (3c) FIXTURE: the merge must conflict');
    writeUtf8(path.join(LINKED, 'f.txt'), 'one\ntwo-resolved\nthree\n');
    runGit(['add', 'f.txt'], LINKED);
    runGit(['commit', '-q', '-m', 'shape 3c merge resolved by hand'], LINKED);
    const merge = runGit(['rev-parse', 'HEAD'], LINKED);
    commitFile(LINKED, 'b.txt', 'b\n', 'shape 3c c2');
    const before = runGit(['rev-parse', 'HEAD'], PRIMARY);
    const r = runIntegrate(['--branch', 't1024-branch-23c'], PRIMARY, baseEnv(PRIMARY));
    assertMergeRefused('Test 23 (3c)', r, PRIMARY, before, {
      mergeLine: `${runGit(['rev-parse', '--short', merge], LINKED)} shape 3c merge resolved by hand`,
      reason: /parents conflict/,
      paths: ['f.txt'],
      listed: ['shape 3c c1 edits line 2', 'shape 3c c2'],
    });
    cleanupWorktree(PRIMARY, LINKED);
  }
  // 3d — the merge adds a file neither parent holds.
  {
    const { PRIMARY, LINKED, merge } = mergeFixture('t1024-branch-23d', true);
    const before = runGit(['rev-parse', 'HEAD'], PRIMARY);
    const r = runIntegrate(['--branch', 't1024-branch-23d'], PRIMARY, baseEnv(PRIMARY));
    assertMergeRefused('Test 23 (3d)', r, PRIMARY, before, {
      mergeLine: `${runGit(['rev-parse', '--short', merge], LINKED)} merge main with its own content`,
      reason: /differs from the automatic merge/,
      paths: ['evil.txt'],
      listed: ['merge fixture c1', 'merge fixture c2'],
    });
    cleanupWorktree(PRIMARY, LINKED);
  }
  // 3e — a merge with three parents.
  {
    const { PRIMARY, LINKED } = shapeBase('t1024-branch-23e');
    const base = runGit(['rev-parse', 'HEAD'], LINKED);
    commitFile(LINKED, 'a.txt', 'a\n', 'shape 3e c1');
    commitFile(PRIMARY, 'other.txt', 'other\n', 'shape 3e main commit');
    runGit(['checkout', '-q', '-b', 't1024-y-23e', base], LINKED);
    commitFile(LINKED, 'y.txt', 'y\n', 'shape 3e y commit');
    runGit(['checkout', '-q', 't1024-branch-23e'], LINKED);
    runGit(['merge', '--no-ff', '-q', '-m', 'shape 3e octopus', 'main', 't1024-y-23e'], LINKED);
    const merge = runGit(['rev-parse', 'HEAD'], LINKED);
    assert.strictEqual(runGit(['rev-list', '--parents', '-n1', merge], LINKED).split(' ').length - 1, 3, 'Test 23 (3e) FIXTURE: three parents');
    commitFile(LINKED, 'b.txt', 'b\n', 'shape 3e c2');
    const before = runGit(['rev-parse', 'HEAD'], PRIMARY);
    const r = runIntegrate(['--branch', 't1024-branch-23e'], PRIMARY, baseEnv(PRIMARY));
    assertMergeRefused('Test 23 (3e)', r, PRIMARY, before, {
      mergeLine: `${runGit(['rev-parse', '--short', merge], LINKED)} shape 3e octopus`,
      reason: /3 parents/,
      listed: ['shape 3e c1', 'shape 3e c2'],
    });
    tryGit(['branch', '-D', 't1024-y-23e'], PRIMARY);
    cleanupWorktree(PRIMARY, LINKED);
  }
  // The range form is refused the same way.
  {
    const { PRIMARY, LINKED, merge, c2 } = mergeFixture('t1024-branch-23r', true);
    const before = runGit(['rev-parse', 'HEAD'], PRIMARY);
    const base = runGit(['merge-base', 'main', c2], PRIMARY);
    const r = runIntegrate([`${base}..${c2}`], PRIMARY, baseEnv(PRIMARY));
    assertMergeRefused('Test 23 (range)', r, PRIMARY, before, {
      mergeLine: `${runGit(['rev-parse', '--short', merge], LINKED)} merge main with its own content`,
      reason: /differs from the automatic merge/,
      paths: ['evil.txt'],
      listed: ['merge fixture c1', 'merge fixture c2'],
    });
    cleanupWorktree(PRIMARY, LINKED);
  }
  console.log('Test 23 passed: a merge that is not the automatic merge (3a to 3e, range form) is refused before any pick, naming the merge, reason and paths, with no ready-to-run command');
}

// Part 24 (4) — a merge commit named positionally is refused before any pick,
// whether or not it is an automatic merge, with no ready-to-run command.
{
  for (const withContent of [false, true]) {
    const { PRIMARY, LINKED, c1, merge } = mergeFixture(`t1024-branch-24-${withContent ? 'c' : 'e'}`, withContent);
    const before = runGit(['rev-parse', 'HEAD'], PRIMARY);
    const r = runIntegrate([c1, merge], PRIMARY, baseEnv(PRIMARY));
    assert.strictEqual(r.status, 1, `Test 24 FAIL: expected exit 1 (withContent=${withContent}). stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.strictEqual(runGit(['rev-parse', 'HEAD'], PRIMARY), before, 'Test 24 FAIL: HEAD must not move');
    assert.ok(/^REFUSED: /m.test(r.stderr) && r.stderr.includes(runGit(['rev-parse', '--short', merge], LINKED)), `Test 24 FAIL: refusal naming the merge. stderr:\n${r.stderr}`);
    assert.ok(/named positionally/.test(r.stderr), `Test 24 FAIL: the reason must say it was named positionally. stderr:\n${r.stderr}`);
    assert.ok(!/is a merge but no -m/.test(r.stderr), 'Test 24 FAIL: the refusal must come from the script, not from git');
    assert.ok(!READY_COMMAND.test(r.stdout + r.stderr), `Test 24 FAIL: no ready-to-run command. output:\n${r.stdout}${r.stderr}`);
    cleanupWorktree(PRIMARY, LINKED);
  }
  console.log('Test 24 passed: a merge commit named positionally is refused before any pick, with no ready-to-run command');
}

// Part 25 (5) — a branch, a range and positional commits that are all already
// landed exit 0 with the nothing-to-integrate line, directly followed by the
// line saying a later-reverted pick still counts as landed.
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't1024-branch-25');
  const base = runGit(['rev-parse', 'HEAD'], LINKED);
  const a = commitFile(LINKED, 'a.txt', 'a\n', 'landed A');
  const b = commitFile(LINKED, 'b.txt', 'b\n', 'landed B');
  const env = baseEnv(PRIMARY);
  assert.strictEqual(runIntegrate(['--branch', 't1024-branch-25'], PRIMARY, env).status, 0, 'Test 25 FAIL: setup run must land');
  const head = runGit(['rev-parse', 'HEAD'], PRIMARY);
  for (const args of [['--branch', 't1024-branch-25'], [`${base}..${b}`], [a, b]]) {
    const r = runIntegrate(args, PRIMARY, env);
    assert.strictEqual(r.status, 0, `Test 25 FAIL: ${args.join(' ')} must exit 0. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    const lines = r.stdout.split('\n');
    const idx = lines.findIndex((l) => /nothing to integrate/.test(l));
    assert.ok(idx >= 0 && /already landed/.test(lines[idx]), `Test 25 FAIL: nothing-to-integrate line saying all were already landed. stdout:\n${r.stdout}`);
    assert.strictEqual(lines[idx + 1], 'A pick that was later reverted still counts as landed; reverting the revert re-lands it.', `Test 25 FAIL: the revert line must follow directly. stdout:\n${r.stdout}`);
    assert.strictEqual(lines[idx + 2], 'A commit with the same subject and author time as the commit, plus a record naming it, counts as its pick.', `Test 25 FAIL (T-1047 item 9): the same-subject-and-time line must follow the revert line. stdout:\n${r.stdout}`);
    assert.strictEqual(lines.filter((l) => /^already landed: /.test(l)).length, 2, `Test 25 FAIL: one line per dropped commit (${args.join(' ')}). stdout:\n${r.stdout}`);
    const landedLine = lines.find((l) => /^already landed: /.test(l));
    assert.ok(/\(carried by [0-9a-f]+ landed A\)/.test(landedLine), `Test 25 FAIL: the line names the carrier by short hash and subject. line: ${landedLine}`);
    assert.strictEqual(runGit(['rev-parse', 'HEAD'], PRIMARY), head, 'Test 25 FAIL: HEAD must not move');
  }
  console.log('Test 25 passed: branch, range and positional forms with everything landed exit 0 with the nothing-to-integrate line and the revert line directly after it');
  cleanupWorktree(PRIMARY, LINKED);
}

// Part 26 (security) — only a whole-line origin record naming the FULL hash
// counts: a record inside a longer line, a shortened hash or a prose mention
// leaves the commit in the plan; a whole line with the same subject and author
// time counts. Every decoy has the target's subject and author time, so only
// the shape of the record differs.
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't1024-branch-26');
  const t = {};
  for (const [name, file] of [['loose', 'loose.txt'], ['short', 'short.txt'], ['prefixed', 'prefixed.txt'], ['exact', 'exact.txt']]) {
    t[name] = commitAt(LINKED, file, `${name}\n`, `${name} target subject`, DATE_1);
  }
  const decoys = [
    ['loose', `see (cherry picked from commit ${t.loose}) for background`],
    ['short', `(cherry picked from commit ${t.short.slice(0, 12)})`],
    ['prefixed', `note: (cherry picked from commit ${t.prefixed})`],
    ['exact', `(cherry picked from commit ${t.exact})`],
  ];
  for (const [name, record] of decoys) {
    commitAt(PRIMARY, `decoy-${name}.txt`, 'd\n', `${name} target subject\n\n${record}`, DATE_1);
  }
  const r = runIntegrate(['--branch', 't1024-branch-26'], PRIMARY, baseEnv(PRIMARY));
  assert.strictEqual(r.status, 0, `Test 26 FAIL: expected exit 0. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  const landedLines = r.stdout.split('\n').filter((l) => /^already landed: /.test(l));
  assert.strictEqual(landedLines.length, 1, `Test 26 FAIL: only the whole-line full-hash record counts. stdout:\n${r.stdout}`);
  assert.ok(landedLines[0].includes('exact target subject'), `Test 26 FAIL: the exact-line commit is the landed one. line: ${landedLines[0]}`);
  assert.strictEqual(extractIntegratedHashes(r.stdout).length, 3, `Test 26 FAIL: the three look-alikes must still be picked. stdout:\n${r.stdout}`);
  assert.strictEqual(r.stdout.split('\n').filter((l) => /^record ignored: /.test(l)).length, 0, 'Test 26 FAIL: a non-record line is not an ignored record');
  console.log('Test 26 passed: a record inside a longer line, a shortened hash or a prose mention does not count; a whole-line full-hash record with the same subject and author time does');
  cleanupWorktree(PRIMARY, LINKED);
}

// Part 27 (10a) — a whole-line record on a commit with a different subject and
// author time is ignored: the commit is picked, with one line saying so.
{
  const PRIMARY = initPrimary();
  const LINKED_B = addLinkedWorktree(PRIMARY, 't1024-branch-27b');
  const LINKED_A = addLinkedWorktree(PRIMARY, 't1024-branch-27a');
  const b1 = commitAt(LINKED_B, 'b.txt', 'b\n', 'b1 subject adds b.txt', DATE_1);
  commitAt(LINKED_A, 'a.txt', 'a\n', `a1 subject unrelated\n\nsome body text\n\n(cherry picked from commit ${b1})`, DATE_2);
  const env = baseEnv(PRIMARY);
  const first = runIntegrate(['--branch', 't1024-branch-27a'], PRIMARY, env);
  assert.strictEqual(first.status, 0, `Test 27 FAIL: integrating A must succeed. stderr:\n${first.stderr}`);
  const r = runIntegrate(['--branch', 't1024-branch-27b'], PRIMARY, env);
  assert.strictEqual(r.status, 0, `Test 27 FAIL: expected exit 0. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.ok(fs.existsSync(path.join(PRIMARY, 'b.txt')), `Test 27 FAIL: b1 must be picked so b.txt is on the target. stdout:\n${r.stdout}`);
  assert.strictEqual(extractIntegratedHashes(r.stdout).length, 1, `Test 27 FAIL: one integrated line. stdout:\n${r.stdout}`);
  assert.strictEqual(r.stdout.split('\n').filter((l) => /^already landed: /.test(l)).length, 0, 'Test 27 FAIL: nothing is landed');
  const ignored = r.stdout.split('\n').filter((l) => /^record ignored: /.test(l));
  assert.strictEqual(ignored.length, 1, `Test 27 FAIL: one record-ignored line. stdout:\n${r.stdout}`);
  assert.ok(/a1 subject unrelated/.test(ignored[0]) && /subject or author time differ/.test(ignored[0]), `Test 27 FAIL: the line names the carrier and the cause. line: ${ignored[0]}`);
  console.log('Test 27 passed: a record on a commit with another subject and author time is ignored; the commit is picked, with one line saying so');
  cleanupExtra(PRIMARY, LINKED_A);
  cleanupWorktree(PRIMARY, LINKED_B);
}

// Part 28 (10b) — through the exported landed test: same subject with another
// author time is not landed; another subject with the same author time is not
// landed; both together are.
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't1024-branch-28');
  const x = commitAt(LINKED, 'x.txt', 'x\n', 'predicate subject', DATE_1);
  const git = runnerFor(PRIMARY);
  const status = () => integrateModule.landedStatuses([x], git).get(x);
  assert.strictEqual(status().landed, null, 'Test 28 FAIL: nothing names x yet');
  const sameSubjectOtherTime = commitAt(PRIMARY, 'c1.txt', 'c\n', `predicate subject\n\n(cherry picked from commit ${x})`, DATE_2);
  assert.strictEqual(status().landed, null, 'Test 28 FAIL: same subject, different author time must not be landed');
  assert.deepStrictEqual(status().ignored.map((c) => c.carrier), [sameSubjectOtherTime], 'Test 28 FAIL: that carrier is reported as ignored');
  commitAt(PRIMARY, 'c2.txt', 'c\n', `another subject\n\n(cherry picked from commit ${x})`, DATE_1);
  assert.strictEqual(status().landed, null, 'Test 28 FAIL: different subject, same author time must not be landed');
  assert.strictEqual(status().ignored.length, 2, 'Test 28 FAIL: both carriers are reported as ignored');
  const both = commitAt(PRIMARY, 'c3.txt', 'c\n', `predicate subject\n\n(cherry picked from commit ${x})`, DATE_1);
  assert.strictEqual(status().landed && status().landed.carrier, both, 'Test 28 FAIL: same subject and same author time is landed');
  console.log('Test 28 passed: the landed test needs the whole-line record, the same author time and the same subject');
  cleanupWorktree(PRIMARY, LINKED);
}

// Part 29 (11) — the left-endpoint refusal keeps its message and place, and its
// recorded-as-a-pick-origin condition is the landed test: a mention inside a
// sentence, or a whole-line record on a commit with another subject, does not
// excuse it; a left endpoint this command landed still does.
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't1024-branch-29');
  const c1 = commitAt(LINKED, 'a.txt', 'a\n', 'endpoint c1', DATE_1);
  const c2 = commitAt(LINKED, 'b.txt', 'b\n', 'endpoint c2', DATE_2);
  commitAt(PRIMARY, 'mention.txt', 'm\n', `mention only\n\nsee (cherry picked from commit ${c1}) in passing`, DATE_1);
  const env = baseEnv(PRIMARY);
  const before = runGit(['rev-parse', 'HEAD'], PRIMARY);
  const refused = runIntegrate([`${c1}..${c2}`], PRIMARY, env);
  assert.strictEqual(refused.status, 1, `Test 29 FAIL: expected exit 1. stdout:\n${refused.stdout}\nstderr:\n${refused.stderr}`);
  assert.ok(/^REFUSED: range ".*" excludes its left endpoint, which is neither an ancestor of HEAD nor recorded as a pick origin in HEAD's history\./m.test(refused.stderr), `Test 29 FAIL: the existing REFUSED line expected. stderr:\n${refused.stderr}`);
  assert.strictEqual(runGit(['rev-parse', 'HEAD'], PRIMARY), before, 'Test 29 FAIL: HEAD must not move');
  commitAt(PRIMARY, 'other-subject.txt', 'o\n', `some other subject\n\n(cherry picked from commit ${c1})`, DATE_1);
  const refusedAgain = runIntegrate([`${c1}..${c2}`], PRIMARY, env);
  assert.strictEqual(refusedAgain.status, 1, `Test 29 FAIL: a record on a commit with another subject must not excuse the endpoint. stderr:\n${refusedAgain.stderr}`);
  const landedFirst = runIntegrate([c1], PRIMARY, env);
  assert.strictEqual(landedFirst.status, 0, `Test 29 FAIL: landing c1 positionally. stderr:\n${landedFirst.stderr}`);
  const accepted = runIntegrate([`${c1}..${c2}`], PRIMARY, env);
  assert.strictEqual(accepted.status, 0, `Test 29 FAIL: a left endpoint this command landed is accepted as before. stdout:\n${accepted.stdout}\nstderr:\n${accepted.stderr}`);
  assert.strictEqual(extractIntegratedHashes(accepted.stdout).length, 1, `Test 29 FAIL: c2 lands. stdout:\n${accepted.stdout}`);
  console.log('Test 29 passed: the left-endpoint refusal keeps its message and uses the landed test; a left endpoint this command landed is accepted');
  cleanupWorktree(PRIMARY, LINKED);
}

// Part 30 (12) — with --branch the source-worktree check runs before every exit
// that picks nothing.
{
  const PRIMARY = initPrimary();
  const env = baseEnv(PRIMARY);
  // 12a — everything landed, then an untracked file appears in the source worktree.
  const LINKED = addLinkedWorktree(PRIMARY, 't1024-branch-30a');
  commitFile(LINKED, 'a.txt', 'a\n', 'dirty source c1');
  assert.strictEqual(runIntegrate(['--branch', 't1024-branch-30a'], PRIMARY, env).status, 0, 'Test 30 FIXTURE: first run lands');
  const head = runGit(['rev-parse', 'HEAD'], PRIMARY);
  const clean = runIntegrate(['--branch', 't1024-branch-30a'], PRIMARY, env);
  assert.strictEqual(clean.status, 0, `Test 30 (12c) FAIL: a clean worktree exits 0 as before. stderr:\n${clean.stderr}`);
  assert.ok(/nothing to integrate/.test(clean.stdout), `Test 30 (12c) FAIL: nothing-to-integrate line. stdout:\n${clean.stdout}`);
  writeUtf8(path.join(LINKED, 'untracked-notes.txt'), 'not committed\n');
  const a = runIntegrate(['--branch', 't1024-branch-30a'], PRIMARY, env);
  assert.strictEqual(a.status, 1, `Test 30 (12a) FAIL: expected exit 1. stdout:\n${a.stdout}\nstderr:\n${a.stderr}`);
  assert.ok(/^REFUSED: /m.test(a.stderr) && a.stderr.includes(path.basename(LINKED)) && a.stderr.includes('untracked-notes.txt'), `Test 30 (12a) FAIL: REFUSED naming the worktree and the file. stderr:\n${a.stderr}`);
  assert.ok(/nothing is left to pick/i.test(a.stderr) && /not on the target/.test(a.stderr), `Test 30 (12a) FAIL: must say nothing is left to pick but the file is not on the target. stderr:\n${a.stderr}`);
  assert.strictEqual(runGit(['rev-parse', 'HEAD'], PRIMARY), head, 'Test 30 (12a) FAIL: HEAD must not move');
  // 12b — a branch zero commits ahead whose worktree holds an untracked file.
  const EMPTY = addLinkedWorktree(PRIMARY, 't1024-branch-30b');
  const cleanEmpty = runIntegrate(['--branch', 't1024-branch-30b'], PRIMARY, env);
  assert.strictEqual(cleanEmpty.status, 0, `Test 30 (12c) FAIL: a clean zero-ahead worktree exits 0 as before. stderr:\n${cleanEmpty.stderr}`);
  assert.ok(/nothing to integrate/.test(cleanEmpty.stdout), `Test 30 (12c) FAIL: nothing-to-integrate wording. stdout:\n${cleanEmpty.stdout}`);
  writeUtf8(path.join(EMPTY, 'scratch-notes.txt'), 'not committed\n');
  const b = runIntegrate(['--branch', 't1024-branch-30b'], PRIMARY, env);
  assert.strictEqual(b.status, 1, `Test 30 (12b) FAIL: expected exit 1. stdout:\n${b.stdout}\nstderr:\n${b.stderr}`);
  assert.ok(/^REFUSED: /m.test(b.stderr) && b.stderr.includes(path.basename(EMPTY)) && b.stderr.includes('scratch-notes.txt') && /nothing is left to pick/i.test(b.stderr), `Test 30 (12b) FAIL: same refusal. stderr:\n${b.stderr}`);
  console.log('Test 30 passed: with --branch a dirty source worktree is refused even when nothing is left to pick (all landed, zero ahead); a clean one exits 0 as before');
  cleanupExtra(PRIMARY, EMPTY);
  cleanupWorktree(PRIMARY, LINKED);
}

// Part 31 (13) — control characters in a printed subject become visible
// escapes, on the plan line, the already-landed line, the not-picked line and
// a refusal line; no raw carriage return, bell or escape-sequence byte survives.
{
  const EVIL = 'evil\rintegrated: 1234567\x1b]0;PWNED\x07 tail';
  const assertSafe = (label, out) => {
    assert.ok(!out.includes('\r'), `${label} FAIL: no raw carriage return. output:\n${JSON.stringify(out)}`);
    assert.ok(!out.includes('\x07'), `${label} FAIL: no raw bell byte`);
    assert.ok(!out.includes('\x1b]'), `${label} FAIL: no raw escape-sequence introducer from the subject`);
    assert.ok(out.includes('\\x0d') && out.includes('\\x1b') && out.includes('\\x07'), `${label} FAIL: visible escapes expected. output:\n${out}`);
    assert.strictEqual(out.split('\n').filter((l) => /^integrated: 1234567/.test(l)).length, 0, `${label} FAIL: no forged integrated line`);
  };
  {
    const PRIMARY = initPrimary();
    const LINKED = addLinkedWorktree(PRIMARY, 't1024-branch-31');
    commitAt(LINKED, 'e.txt', 'e\n', EVIL, DATE_1);
    const env = baseEnv(PRIMARY);
    const r = runIntegrate(['--branch', 't1024-branch-31'], PRIMARY, env);
    assert.strictEqual(r.status, 0, `Test 31 FAIL: plan run. stderr:\n${r.stderr}`);
    assertSafe('Test 31 (plan line)', r.stdout);
    const again = runIntegrate(['--branch', 't1024-branch-31'], PRIMARY, env);
    assert.strictEqual(again.status, 0, 'Test 31 FAIL: re-run');
    assert.ok(/^already landed: /m.test(again.stdout), 'Test 31 FIXTURE: an already-landed line is printed');
    assertSafe('Test 31 (already-landed line)', again.stdout);
    cleanupWorktree(PRIMARY, LINKED);
  }
  {
    const { PRIMARY, LINKED } = mergeFixture('t1024-branch-31m', false, EVIL);
    const r = runIntegrate(['--branch', 't1024-branch-31m'], PRIMARY, baseEnv(PRIMARY));
    assert.strictEqual(r.status, 0, `Test 31 FAIL: automatic merge run. stderr:\n${r.stderr}`);
    assert.ok(/^not picked: /m.test(r.stdout), 'Test 31 FIXTURE: a not-picked line is printed');
    assertSafe('Test 31 (not-picked line)', r.stdout);
    cleanupWorktree(PRIMARY, LINKED);
  }
  {
    const { PRIMARY, LINKED } = mergeFixture('t1024-branch-31r', true, EVIL);
    const r = runIntegrate(['--branch', 't1024-branch-31r'], PRIMARY, baseEnv(PRIMARY));
    assert.strictEqual(r.status, 1, 'Test 31 FAIL: refusal run');
    assertSafe('Test 31 (refusal line)', r.stderr);
    cleanupWorktree(PRIMARY, LINKED);
  }
  assert.strictEqual(integrateModule.safeText('a\u0000b\u007fc\u0085d\u009fe'), 'a\\x00b\\x7fc\\x85d\\x9fe', 'Test 31 FAIL: safeText covers U+0000, U+007F, U+0085 and U+009F');
  assert.strictEqual(integrateModule.safeText('plain subject é'), 'plain subject é', 'Test 31 FAIL: safeText leaves printable text alone');
  console.log('Test 31 passed: control characters in printed subjects become visible escapes on the plan, already-landed, not-picked and refusal lines');
}

// Part 31b (T-1047 item 8) — the escape also covers U+2028, U+2029, U+200E,
// U+200F, U+202A to U+202E and U+2066 to U+2069, shown by a fixture subject
// carrying every one of them, on the plan line and the already-landed line.
{
  const MARKS = ['\u2028', '\u2029', '\u200e', '\u200f', '\u202a', '\u202b', '\u202c', '\u202d', '\u202e', '\u2066', '\u2067', '\u2068', '\u2069'];
  const SUBJECT = `bidi ${MARKS.join('|')} end`;
  const assertEscaped = (label, out) => {
    for (const m of MARKS) {
      assert.ok(!out.includes(m), `${label} FAIL: raw U+${m.charCodeAt(0).toString(16)} must not reach the output`);
      const esc = `\\u${m.charCodeAt(0).toString(16).padStart(4, '0')}`;
      assert.ok(out.includes(esc), `${label} FAIL: visible escape ${esc} expected. output:\n${JSON.stringify(out)}`);
    }
  };
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 't1047-branch-31b');
  commitAt(LINKED, 'bidi.txt', 'x\n', SUBJECT, DATE_1);
  const env = baseEnv(PRIMARY);
  const r = runIntegrate(['--branch', 't1047-branch-31b'], PRIMARY, env);
  assert.strictEqual(r.status, 0, `Test 31b FAIL: plan run. stderr:\n${r.stderr}`);
  assertEscaped('Test 31b (plan line)', r.stdout);
  const again = runIntegrate(['--branch', 't1047-branch-31b'], PRIMARY, env);
  assert.ok(/^already landed: /m.test(again.stdout), 'Test 31b FIXTURE: an already-landed line is printed');
  assertEscaped('Test 31b (already-landed line)', again.stdout);
  assert.strictEqual(integrateModule.safeText('a\u202eb\u2028c'), 'a\\u202eb\\u2028c', 'Test 31b FAIL: safeText form for characters above U+00FF');
  assert.strictEqual(integrateModule.safeText('caf\u00e9 \u2013 dash and accent stay'), 'caf\u00e9 \u2013 dash and accent stay', 'Test 31b FAIL: characters outside the set are left alone');
  // T-1028 (criterion 14): invisible characters are shown as visible escapes, astral ones as \u{...}.
  assert.strictEqual(integrateModule.safeText('a\u200bb\u200cc\u200dd\u2060e\u2064f\ufeffg\ufe0fh'), 'a\\u200bb\\u200cc\\u200dd\\u2060e\\u2064f\\ufeffg\\ufe0fh', 'Test 31c FAIL: zero-width, word-joiner, BOM and variation-selector characters are escaped');
  assert.strictEqual(integrateModule.safeText('t' + String.fromCodePoint(0xe0041) + String.fromCodePoint(0xe007f) + 'x'), 't\\u{e0041}\\u{e007f}x', 'Test 31c FAIL: Unicode tag characters are escaped in the braced form');
  assert.strictEqual(integrateModule.safeText('\u2063x'), '\\u2063x', 'Test 31c FAIL: U+2063 is inside the U+2060 to U+2064 range');
  console.log('Test 31b passed: line and paragraph separators and bidirectional marks in a printed subject become visible escapes');
  cleanupWorktree(PRIMARY, LINKED);
}

// Part 31c (T-1047 criterion 4) — scripts/mavp-operator-integrate.js holds no
// second copy of the landed test: it imports the library's function, and its
// source carries neither a definition of it nor the record pattern.
{
  const lib = require('./mavp-operator-lib.js');
  assert.strictEqual(integrateModule.landedStatuses, lib.landedStatuses, 'Test 31c FAIL: the integrate module must expose the library function itself');
  const src = readUtf8(INTEGRATE_PATH);
  assert.ok(!/function\s+landedStatuses\s*\(/.test(src), 'Test 31c FAIL: no definition of landedStatuses in the integrate script');
  assert.ok(!/\^\\\(cherry picked from commit/.test(src), 'Test 31c FAIL: no whole-line record pattern in the integrate script');
  assert.ok(!/%at%n%s/.test(src), 'Test 31c FAIL: no author-time-and-subject format string in the integrate script');
  console.log('Test 31c passed: the integrate script imports the one landed test from the library');
}

// Part 32 (3f) — when git cannot produce the automatic merge, the merge
// predicate returns cannot-check and the plan is refused naming that reason.
// Through the predicate with an injected runner, and end to end with a git shim
// on PATH whose merge-tree call fails.
{
  const { PRIMARY, LINKED, c1, merge, c2 } = mergeFixture('t1024-branch-32', false);
  const real = runnerFor(PRIMARY);
  const failing = (args) => {
    if (args[0] === 'merge-tree') throw new Error('merge-tree is unavailable');
    return real(args);
  };
  assert.strictEqual(integrateModule.mergeVerdict(merge, real).kind, 'automatic', 'Test 32 FIXTURE: the real runner sees an automatic merge');
  const verdict = integrateModule.mergeVerdict(merge, failing);
  assert.strictEqual(verdict.kind, 'cannot-check', `Test 32 FAIL: a failing merge-tree must give cannot-check, got ${JSON.stringify(verdict)}`);
  assert.ok(/cannot check/.test(verdict.reason) && /2\.38/.test(verdict.reason), `Test 32 FAIL: the reason names the cause and git 2.38. reason: ${verdict.reason}`);
  const plan = integrateModule.classifyPlan([c1, merge, c2], new Set(), failing);
  assert.strictEqual(plan.mergesNotPicked.length, 0, 'Test 32 FAIL: an unchecked merge is never "not picked"');
  assert.strictEqual(plan.mergeRefusals.length, 1, 'Test 32 FAIL: the plan refuses the unchecked merge');
  assert.ok(integrateModule.mergeRefusalLines(plan, failing).join('\n').includes('cannot check'), 'Test 32 FAIL: the refusal names the reason');

  const SHIM = fs.mkdtempSync(path.join(os.tmpdir(), 't1024-shim-'));
  const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  writeUtf8(path.join(SHIM, 'git'), `#!/bin/sh\nif [ "$1" = "merge-tree" ]; then echo "shim: merge-tree unavailable" >&2; exit 129; fi\nexec "${realGit}" "$@"\n`);
  fs.chmodSync(path.join(SHIM, 'git'), 0o755);
  const before = runGit(['rev-parse', 'HEAD'], PRIMARY);
  const env = { ...baseEnv(PRIMARY), PATH: `${SHIM}${path.delimiter}${process.env.PATH}` };
  const r = runIntegrate(['--branch', 't1024-branch-32'], PRIMARY, env);
  assert.strictEqual(r.status, 1, `Test 32 FAIL: end to end must exit 1. stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.ok(/cannot check it/.test(r.stderr) && /2\.38/.test(r.stderr), `Test 32 FAIL: the refusal names the reason. stderr:\n${r.stderr}`);
  assert.strictEqual(runGit(['rev-parse', 'HEAD'], PRIMARY), before, 'Test 32 FAIL: HEAD must not move');
  console.log('Test 32 passed: a failing merge-tree gives a cannot-check verdict and the plan is refused naming that reason (predicate and end to end)');
  fs.rmSync(SHIM, { recursive: true, force: true });
  cleanupWorktree(PRIMARY, LINKED);
}

// Part 33 (8) — the script header, the usage text and the command doc state the
// landed test, the automatic-merge test with its git floor, that the merge
// refusal offers no ready command, the source-worktree check on a run that
// picks nothing, and the four limits; the combined-diff wording is gone.
{
  const REPO = path.resolve(SCRIPTS_DIR, '..');
  const doc = readUtf8(path.join(REPO, 'docs', 'core', 'OPERATOR_COMMANDS.md'));
  const start = doc.indexOf('### --integrate');
  const section = doc.slice(start, doc.indexOf('\n### ', start + 5));
  const header = readUtf8(INTEGRATE_PATH).split('*/')[0];
  const usage = spawnSync(NODE_BIN, [INTEGRATE_PATH, '--help'], { encoding: 'utf8' }).stdout;
  const flat = (t) => t.replace(/\n\s*\*?\s*/g, ' ').replace(/\s+/g, ' ');
  for (const [label, raw] of [['doc section', section], ['script header', header], ['usage text', usage]]) {
    const text = flat(raw);
    for (const [name, re] of [
      ['landed test: record', /whole-line/i],
      ['landed test: author timestamp', /author timestamp/i],
      ['landed test: subject', /same subject/i],
      ['automatic-merge test', /merge-tree --write-tree/],
      ['git floor', /2\.38/],
      ['no ready command', /no ready-to-run command/i],
      ['source worktree when nothing is left', /even when nothing is left to pick/i],
      ['limit: reverted', /later reverted still counts as landed/i],
      ['limit: borrowed subject and time', /another commit's subject and author time/i],
      ['limit: edited subject', /subject was edited/i],
      ['limit: non-default merge', /non-default options/i],
      ['re-run route', /cherry-pick --continue/],
    ]) {
      assert.ok(re.test(text), `Test 33 FAIL: the ${label} must state ${name} (${re})`);
    }
    assert.ok(!/combined diff/i.test(text), `Test 33 FAIL: the ${label} must no longer mention the combined diff`);
  }
  console.log('Test 33 passed: the doc section, the script header and the usage text state the landed test, the automatic-merge test, the no-command refusal, the worktree check and the four limits');
}

// Part 34 (T-1097) — an empty commit (one parent, the parent's tree) is left out of the plan in the --branch and
// range forms and when named alone; a range excluding it as the left endpoint is refused as before; a mode-only
// commit, and a hold-subject commit that changes a file, are picked like any other commit.
{
  const HOLD = 'mavp-hold: T-5';
  const holdFixture = (tag) => {
    const PRIMARY = initPrimary();
    const LINKED = addLinkedWorktree(PRIMARY, `t1097-${tag}`);
    runGit(['commit', '-q', '--allow-empty', '-m', HOLD], LINKED);
    const hold = runGit(['rev-parse', 'HEAD'], LINKED);
    const work = commitFile(LINKED, 'work.txt', 'work\n', 'add the work file');
    return { PRIMARY, LINKED, hold, work, holdShort: runGit(['rev-parse', '--short', hold], PRIMARY) };
  };
  const noPickInProgress = (dir) => tryGit(['rev-parse', '--verify', '--quiet', 'CHERRY_PICK_HEAD'], dir).status !== 0;
  const holdSubjectsOnMain = (dir) => runGit(['log', '--format=%s', 'main'], dir).split('\n').filter((l) => l === HOLD).length;

  for (const form of ['branch', 'range']) {
    const fx = holdFixture(form);
    const argv = form === 'branch' ? ['--branch', `t1097-${form}`] : [`${fx.hold}^..${fx.work}`];
    const r = runIntegrate(argv, fx.PRIMARY, baseEnv(fx.PRIMARY));
    console.log(`Part 34 (${form}) exit=${r.status}\n${r.stdout}`);
    assert.strictEqual(r.status, 0, `Part 34 FAIL (${form}): exit. stderr:\n${r.stderr}`);
    const omitted = r.stdout.split('\n').filter((l) => l.includes('is an empty commit'));
    assert.strictEqual(omitted.length, 1, `Part 34 FAIL (${form}): one printed line for the empty commit`);
    assert.ok(omitted[0].startsWith(`not picked: ${fx.holdShort} `), `Part 34 FAIL (${form}): the line names the short hash, got ${omitted[0]}`);
    assert.strictEqual(extractIntegratedHashes(r.stdout).length, 1, `Part 34 FAIL (${form}): one commit lands`);
    assert.ok(fs.existsSync(path.join(fx.PRIMARY, 'work.txt')), `Part 34 FAIL (${form}): the file commit landed`);
    assert.ok(
      runGit(['log', '-1', '--format=%B'], fx.PRIMARY).split('\n').includes(`(cherry picked from commit ${fx.work})`),
      `Part 34 FAIL (${form}): the landed commit carries its origin record`
    );
    assert.ok(noPickInProgress(fx.PRIMARY), `Part 34 FAIL (${form}): no pick left in progress`);
    assert.strictEqual(holdSubjectsOnMain(fx.PRIMARY), 0, `Part 34 FAIL (${form}): no hold-subject commit on the target`);
    cleanupWorktree(fx.PRIMARY, fx.LINKED);
  }

  {
    const fx = holdFixture('alone');
    const before = runGit(['rev-parse', 'HEAD'], fx.PRIMARY);
    const r = runIntegrate([fx.hold], fx.PRIMARY, baseEnv(fx.PRIMARY));
    console.log(`Part 34 (alone) exit=${r.status}\n${r.stdout}`);
    assert.strictEqual(r.status, 0, `Part 34 FAIL (alone): exit. stderr:\n${r.stderr}`);
    assert.ok(/1 commit\(s\) are empty — nothing to integrate\./.test(r.stdout), 'Part 34 FAIL (alone): the nothing-to-integrate line');
    assert.ok(noPickInProgress(fx.PRIMARY), 'Part 34 FAIL (alone): no pick in progress');
    assert.strictEqual(runGit(['rev-parse', 'HEAD'], fx.PRIMARY), before, 'Part 34 FAIL (alone): HEAD does not move');

    const left = runIntegrate([`${fx.hold}..${fx.work}`], fx.PRIMARY, baseEnv(fx.PRIMARY));
    console.log(`Part 34 (left endpoint) exit=${left.status}\n${left.stderr}`);
    assert.strictEqual(left.status, 1, 'Part 34 FAIL (left endpoint): refused');
    assert.ok(
      left.stderr.split('\n').includes(`REFUSED: range "${fx.hold}..${fx.work}" excludes its left endpoint, which is neither an ancestor of HEAD nor recorded as a pick origin in HEAD's history.`),
      `Part 34 FAIL (left endpoint): the refusal is unchanged, got ${left.stderr}`
    );
    assert.strictEqual(runGit(['rev-parse', 'HEAD'], fx.PRIMARY), before, 'Part 34 FAIL (left endpoint): HEAD does not move');
    cleanupWorktree(fx.PRIMARY, fx.LINKED);
  }

  {
    const PRIMARY = initPrimary();
    const LINKED = addLinkedWorktree(PRIMARY, 't1097-mode');
    runGit(['config', 'core.fileMode', 'true'], PRIMARY);
    fs.chmodSync(path.join(LINKED, 'seed.txt'), 0o755);
    runGit(['commit', '-q', '-a', '-m', 'mode only'], LINKED);
    writeUtf8(path.join(LINKED, 'held.txt'), 'held\n');
    runGit(['add', 'held.txt'], LINKED);
    runGit(['commit', '-q', '-m', HOLD], LINKED);
    const r = runIntegrate(['--branch', 't1097-mode'], PRIMARY, baseEnv(PRIMARY));
    console.log(`Part 34 (mode and hold subject) exit=${r.status}\n${r.stdout}`);
    assert.strictEqual(r.status, 0, `Part 34 FAIL (mode): exit. stderr:\n${r.stderr}`);
    assert.ok(!r.stdout.includes('is an empty commit'), 'Part 34 FAIL (mode): neither commit is empty');
    assert.strictEqual(extractIntegratedHashes(r.stdout).length, 2, 'Part 34 FAIL (mode): both commits are picked');
    assert.ok(runGit(['ls-files', '-s', 'seed.txt'], PRIMARY).startsWith('100755'), 'Part 34 FAIL (mode): the mode change landed');
    assert.ok(fs.existsSync(path.join(PRIMARY, 'held.txt')), 'Part 34 FAIL (mode): the hold-subject file change landed');
    cleanupWorktree(PRIMARY, LINKED);
  }
  console.log('Part 34 passed: an empty commit is left out with one line; mode-only and file-changing hold-subject commits are picked');
}

// Part 35 (T-1097) — the one emptiness definition: one parent and the parent's tree. A merge keeping its first
// parent's tree, a root commit, a mode-only change and a submodule change are not empty.
{
  const { isEmptyCommit } = require('./mavp-operator-lib.js');
  const PRIMARY = initPrimary();
  const git = runnerFor(PRIMARY);
  const head = () => runGit(['rev-parse', 'HEAD'], PRIMARY);
  const root = head();

  runGit(['commit', '-q', '--allow-empty', '-m', 'any subject'], PRIMARY);
  assert.strictEqual(isEmptyCommit(head(), git), true, 'Part 35 FAIL: an empty commit with any subject is empty');
  assert.strictEqual(isEmptyCommit(root, git), false, 'Part 35 FAIL: a root commit is not empty');
  const emptyRoot = runGit(['commit-tree', '-m', 'mavp-hold: T-5', runGit(['hash-object', '-t', 'tree', '/dev/null'], PRIMARY)], PRIMARY);
  assert.strictEqual(isEmptyCommit(emptyRoot, git), false, 'Part 35 FAIL: a root commit with an empty tree is not empty');

  const merge = runGit(['commit-tree', '-m', 'mavp-hold: T-5', '-p', head(), '-p', root, `${head()}^{tree}`], PRIMARY);
  assert.strictEqual(isEmptyCommit(merge, git), false, 'Part 35 FAIL: a merge is never empty');

  runGit(['update-index', '--chmod=+x', 'seed.txt'], PRIMARY);
  runGit(['commit', '-q', '-m', 'mavp-hold: T-5'], PRIMARY);
  assert.strictEqual(isEmptyCommit(head(), git), false, 'Part 35 FAIL: a mode-only change is not empty');

  runGit(['update-index', '--add', '--cacheinfo', `160000,${root},sub`], PRIMARY);
  runGit(['commit', '-q', '-m', 'mavp-hold: T-5'], PRIMARY);
  assert.strictEqual(isEmptyCommit(head(), git), false, 'Part 35 FAIL: a submodule change is not empty');
  console.log('Part 35 passed: only one parent with the parent\'s tree is empty');
  fs.rmSync(PRIMARY, { recursive: true, force: true });
}

// Part 36 (T-1111) — --branch reads the local branch only. A tag, a ref refs/<name> or a file <name> in the git
// directory that points elsewhere is never picked in place of the branch.
{
  // `feature` holds one commit ahead of HEAD; `stray` is a commit on another line with a file of its own.
  const strayFixture = () => {
    const PRIMARY = initPrimary();
    runGit(['checkout', '-q', '-b', 'feature'], PRIMARY);
    const wanted = commitFile(PRIMARY, 'branch-file.txt', 'branch\n', 'add the branch file');
    runGit(['checkout', '-q', '-b', 'elsewhere', 'main'], PRIMARY);
    const stray = commitFile(PRIMARY, 'stray-file.txt', 'stray\n', 'add the stray file');
    runGit(['checkout', '-q', 'main'], PRIMARY);
    return { PRIMARY, wanted, stray };
  };
  const strayRefs = {
    'a tag named like the branch': (fx) => runGit(['tag', 'feature', fx.stray], fx.PRIMARY),
    'the ref refs/<name>': (fx) => runGit(['update-ref', 'refs/feature', fx.stray], fx.PRIMARY),
    'a file <name> in the git directory': (fx) => {
      if (tryGit(['update-ref', 'feature', fx.stray], fx.PRIMARY).status !== 0) {
        writeUtf8(path.join(fx.PRIMARY, '.git', 'feature'), `${fx.stray}\n`);
      }
    },
  };
  const failures = [];
  for (const [label, addStray] of Object.entries(strayRefs)) {
    const fx = strayFixture();
    addStray(fx);
    const before = runGit(['log', '--format=%s', 'main'], fx.PRIMARY);
    const r = runIntegrate(['--branch', 'feature'], fx.PRIMARY, baseEnv(fx.PRIMARY));
    const after = runGit(['log', '--format=%s', 'main'], fx.PRIMARY);
    console.log(`Part 36 (${label}) exit=${r.status}\n${r.stdout}main before: ${JSON.stringify(before)}\nmain after:  ${JSON.stringify(after)}`);
    try {
      assert.strictEqual(r.status, 0, `exit. stderr:\n${r.stderr}`);
      assert.ok(fs.existsSync(path.join(fx.PRIMARY, 'branch-file.txt')), "the branch's commit landed");
      assert.ok(!fs.existsSync(path.join(fx.PRIMARY, 'stray-file.txt')), "the stray commit's file is absent");
      assert.ok(
        runGit(['log', '-1', '--format=%B'], fx.PRIMARY).split('\n').includes(`(cherry picked from commit ${fx.wanted})`),
        "the landed commit carries the origin record of the branch's commit"
      );
    } catch (err) {
      failures.push(`${label}: ${err.message}`);
    }
    fs.rmSync(fx.PRIMARY, { recursive: true, force: true });
  }
  assert.deepStrictEqual(failures, [], `Part 36 FAIL:\n${failures.join('\n')}`);
  console.log('Part 36 passed: --branch lands the branch\'s commit past a same-named tag, refs/<name> and git-directory file');
}

// Part 37 (T-1111) — --branch accepts a value only when it is exactly a local branch. NAME~1 and NAME^ resolve as
// revisions but are no branch, and the dirty check of the source worktree would find no worktree for them.
{
  const PRIMARY = initPrimary();
  const LINKED = addLinkedWorktree(PRIMARY, 'feature');
  commitFile(LINKED, 'first.txt', 'first\n', 'add the first file');
  commitFile(LINKED, 'second.txt', 'second\n', 'add the second file');
  writeUtf8(path.join(LINKED, 'uncommitted.txt'), 'uncommitted\n');
  const before = runGit(['rev-parse', 'HEAD'], PRIMARY);
  const failures = [];
  // The case variant resolves on a case-insensitive filesystem only; it is refused on every platform.
  for (const value of ['feature~1', 'feature^', 'Feature']) {
    const r = runIntegrate(['--branch', value], PRIMARY, baseEnv(PRIMARY));
    const head = runGit(['rev-parse', 'HEAD'], PRIMARY);
    console.log(`Part 37 (${value}) exit=${r.status} HEAD moved: ${head !== before}\n${r.stdout}${r.stderr}`);
    try {
      assert.strictEqual(r.status, 1, 'exit 1');
      assert.ok(r.stderr.includes(`Error: "${value}" is not a local branch in `), `the not-a-local-branch line, got ${r.stderr}`);
      assert.ok(!r.stdout.includes('Integrating '), 'no pick started');
      assert.strictEqual(head, before, 'HEAD does not move');
    } catch (err) {
      failures.push(`${value}: ${err.message}`);
    }
    runGit(['reset', '-q', '--hard', before], PRIMARY);
  }
  assert.deepStrictEqual(failures, [], `Part 37 FAIL:\n${failures.join('\n')}`);
  console.log('Part 37 passed: --branch refuses a revision expression with the not-a-local-branch line');
  cleanupWorktree(PRIMARY, LINKED);
}
