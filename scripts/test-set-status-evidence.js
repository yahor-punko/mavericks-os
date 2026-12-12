'use strict';
// Regression test: T-446 — Evidence write ergonomics in set-status/merge-task.
//
// Covers:
//   1. mergeCommitEvidence()/resolveCommitHash() unit behavior (lib-level).
//   2. End-to-end --set-status ... merged --commit <hash> --branch <name>:
//      prior Evidence text (e.g. QA notes) is preserved verbatim, commit+branch
//      appended, no duplication on repeat runs.
//   3. --commit HEAD resolves the current repo's HEAD short hash.
//   4. A format-valid but unreachable/unknown hash prints a non-blocking
//      warning naming the hash and branch; the write still proceeds.
//   5. Non-hex, non-HEAD input to --commit is rejected before any git
//      subprocess runs (no evidence written, non-zero exit).
//   6. Degrades silently (no warning, no crash) when git itself is unavailable.
//   7 (T-774) — --needs-fix-rounds <N> replaces an existing digit-valued
//      needs_fix_rounds: token in place (never appending a second one), or
//      inserts one when absent, on any target status; an invalid/missing
//      value exits 1 before any file is read or written.
//   8 (T-779) — explicit --commit/--needs-fix-rounds persist on a task already
//      at the target status; --from-skipped tasks get no write; the implicit
//      needs_fix_rounds: 0 auto-stamp requires a genuine transition.
//   9 (T-975) — --commit replaces in place ONLY a hash-shaped commit
//      declaration (the validator's grammar, one shared definition); prose,
//      a non-hash word, a backticked hash or a placeholder after the key is
//      kept and the pair appended with one kept line.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');

const {
  resolveCommitHash,
  mergeCommitEvidence,
  isValidHashFormat,
  locateTaskBlock,
  extractBlockField,
} = require('./mavp-operator-lib.js');

const SCRIPTS_DIR = __dirname;
const SET_STATUS_PATH = path.join(SCRIPTS_DIR, 'mavp-operator-set-status.js');
const NODE_BIN = process.execPath;

function readUtf8(p) { return fs.readFileSync(p, 'utf8'); }
function writeUtf8(p, c) { fs.writeFileSync(p, c, 'utf8'); }

function gitQuiet(cwd, args) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

/**
 * Run mavp-operator-set-status.js with the given args, capturing stdout AND
 * stderr combined (the script's warnings go to console.warn / stderr, which
 * execFileSync alone would not capture).
 */
function runSetStatus(args, cwd, env) {
  const result = spawnSync(NODE_BIN, [SET_STATUS_PATH, ...args], {
    cwd,
    env,
    encoding: 'utf8',
  });
  return {
    status: result.status,
    output: `${result.stdout || ''}${result.stderr || ''}`,
  };
}

function writeFixture(root, taskId, status, evidence) {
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
- **Evidence:** ${evidence}
- **Notes:** —

## Recently completed tasks
`);
}

/**
 * Read a single field from a specific task's bounded block in a given
 * artifact file (T-608 regression coverage) — uses locateTaskBlock() /
 * extractBlockField(), the same canonical bounded reader the fixed
 * mavp-operator-set-status.js now consumes, so verification here can never
 * paper over a neighbor-block leak by reusing an equally-unbounded reader.
 * Returns null when the task/heading is absent, duplicated, or the field
 * itself is not present.
 */
function readBlockField(root, file, taskId, fieldName) {
  const md = readUtf8(path.join(root, file));
  const loc = locateTaskBlock(md, taskId);
  if (loc.count !== 1) return null;
  return extractBlockField(loc.rawBlock, fieldName);
}

/**
 * Read the full raw block text for a specific task (T-608 regression
 * coverage) — for byte-for-byte "this neighbor block was never touched"
 * comparisons. Returns null when the task/heading is absent or duplicated.
 */
function readRawBlock(root, file, taskId) {
  const md = readUtf8(path.join(root, file));
  const loc = locateTaskBlock(md, taskId);
  return loc.count === 1 ? loc.rawBlock : null;
}

/**
 * Fixture shaped like the T-608 problem statement: an active task
 * (targetId) with NO Evidence line sitting above an ARCHIVED neighbor
 * (archivedId, in "## Recently completed tasks") that DOES carry real
 * Evidence text. This is the exact shape that let the pre-T-608 unbounded
 * matchers read/write past the target block's boundary into the archived
 * one.
 */
function writeFixtureWithArchivedNeighbor(root, targetId, targetStatus, archivedId, archivedEvidence) {
  writeUtf8(path.join(root, 'BACKLOG.md'), `# BACKLOG

## Active Wave

### ${targetId} — Fixture target task
- **Status:** ${targetStatus}
- **Owner role:** developer
- **Verification type:** runtime
`);
  writeUtf8(path.join(root, 'TASK_STATUS.md'), `# TASK_STATUS

## Active tasks

### ${targetId} — Fixture target task
- **Status:** ${targetStatus}
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** —

## Recently completed tasks

### ${archivedId} — Fixture archived neighbor
- **Status:** merged
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** qa
- **Evidence:** ${archivedEvidence}
`);
}

function taskStatusEvidence(root, taskId) {
  const md = readUtf8(path.join(root, 'TASK_STATUS.md'));
  const escaped = taskId.replace('-', '\\-');
  const m = md.match(new RegExp(`###\\s+${escaped}\\s+—[\\s\\S]*?- \\*\\*Evidence:\\*\\*\\s+([^\\n]+)`, 'm'));
  return m ? m[1] : null;
}

function taskStatusStatus(root, taskId) {
  const md = readUtf8(path.join(root, 'TASK_STATUS.md'));
  const escaped = taskId.replace('-', '\\-');
  const m = md.match(new RegExp(`###\\s+${escaped}\\s+—[\\s\\S]*?- \\*\\*Status:\\*\\*\\s+(\\S+)`, 'm'));
  return m ? m[1] : null;
}

// ---------------------------------------------------------------------------
// Shared git fixture repo (used for reachable/unreachable/HEAD tests).
// ---------------------------------------------------------------------------
const REPO = fs.mkdtempSync(path.join(os.tmpdir(), 't446-repo-'));
gitQuiet(REPO, ['init', '-q', '-b', 'main']);
gitQuiet(REPO, ['config', 'user.email', 'demo@example.invalid']);
gitQuiet(REPO, ['config', 'user.name', 'Test']);
writeUtf8(path.join(REPO, 'seed.txt'), 'hello\n');
gitQuiet(REPO, ['add', 'seed.txt']);
gitQuiet(REPO, ['commit', '-q', '-m', 'seed commit']);
const REAL_COMMIT = execFileSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const REAL_COMMIT_SHORT = execFileSync('git', ['-C', REPO, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();

// ---------------------------------------------------------------------------
// Part 1 — unit: isValidHashFormat / mergeCommitEvidence / resolveCommitHash.
// ---------------------------------------------------------------------------
{
  assert.strictEqual(isValidHashFormat('abc1234'), true, 'Test 1 FAIL: 7-char lowercase hex should be valid');
  assert.strictEqual(isValidHashFormat('ABC1234'), false, 'Test 1 FAIL: uppercase hex must be rejected (regex is lowercase only)');
  assert.strictEqual(isValidHashFormat('abc123'), false, 'Test 1 FAIL: 6-char hex (too short) must be rejected');
  assert.strictEqual(isValidHashFormat('not-a-hash!'), false, 'Test 1 FAIL: non-hex garbage must be rejected');
  assert.strictEqual(isValidHashFormat('HEAD'), false, 'Test 1 FAIL: "HEAD" itself does not match the hex regex (handled separately)');

  const merged1 = mergeCommitEvidence('qa notes: verified manually, all cases pass', 'abc1234', 'main');
  assert.strictEqual(
    merged1,
    'qa notes: verified manually, all cases pass commit: abc1234 branch: main',
    'Test 1 FAIL: mergeCommitEvidence should append, preserving prior text verbatim'
  );

  const merged2 = mergeCommitEvidence(merged1, 'def5678', 'develop');
  assert.strictEqual(
    merged2,
    'qa notes: verified manually, all cases pass commit: def5678 branch: develop',
    'Test 1 FAIL: mergeCommitEvidence should replace an existing commit/branch token in place, not duplicate'
  );
  assert.strictEqual((merged2.match(/commit:/g) || []).length, 1, 'Test 1 FAIL: exactly one "commit:" token expected after re-merge');

  const merged3 = mergeCommitEvidence('—', 'abc1234', 'main');
  assert.strictEqual(merged3, 'commit: abc1234 branch: main', 'Test 1 FAIL: an em-dash placeholder evidence should be treated as empty');

  console.log('Test 1 passed: isValidHashFormat / mergeCommitEvidence behave correctly');
}

// ---------------------------------------------------------------------------
// Part 2 — unit: resolveCommitHash — HEAD resolution, reachable, unreachable,
// invalid format, git-unavailable degrade.
// ---------------------------------------------------------------------------
{
  const headResult = resolveCommitHash(REPO, 'HEAD', 'main');
  assert.strictEqual(headResult.ok, true, 'Test 2a FAIL: HEAD resolution should succeed');
  assert.strictEqual(headResult.hash, REAL_COMMIT_SHORT, 'Test 2a FAIL: HEAD should resolve to the repo short hash');
  assert.strictEqual(headResult.warning, null, 'Test 2a FAIL: HEAD resolution should carry no warning');
  console.log(`Test 2a passed: --commit HEAD resolves to "${headResult.hash}"`);

  const reachableResult = resolveCommitHash(REPO, REAL_COMMIT.slice(0, 7), 'main');
  assert.strictEqual(reachableResult.ok, true, 'Test 2b FAIL: a reachable hash should be ok');
  assert.strictEqual(reachableResult.warning, null, `Test 2b FAIL: a reachable hash should not warn, got: ${reachableResult.warning}`);
  console.log('Test 2b passed: a hash reachable from the branch produces no warning');

  const unreachableResult = resolveCommitHash(REPO, 'deadbee', 'main');
  assert.strictEqual(unreachableResult.ok, true, 'Test 2c FAIL: an unreachable-but-format-valid hash must still be ok:true (non-blocking)');
  assert.ok(unreachableResult.warning, 'Test 2c FAIL: expected a warning for an unreachable/unknown hash');
  assert.ok(unreachableResult.warning.includes('deadbee'), 'Test 2c FAIL: warning should name the hash');
  assert.ok(unreachableResult.warning.includes('main'), 'Test 2c FAIL: warning should name the branch');
  console.log(`Test 2c passed: unreachable hash warns non-blockingly — "${unreachableResult.warning}"`);

  const invalidResult = resolveCommitHash(REPO, 'not-a-hash!', 'main');
  assert.strictEqual(invalidResult.ok, false, 'Test 2d FAIL: non-hex non-HEAD input must be rejected');
  assert.ok(invalidResult.error, 'Test 2d FAIL: expected an error message for invalid input');
  console.log(`Test 2d passed: non-hex input rejected — "${invalidResult.error}"`);

  // Degrade silently when git is unavailable: point resolveCommitHash at a
  // plain (non-git) directory. isInsideGitRepo() returns false there, so the
  // reachability check must produce no warning and not throw.
  const PLAIN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't446-plain-'));
  const degradeResult = resolveCommitHash(PLAIN_DIR, 'abc1234', 'main');
  assert.strictEqual(degradeResult.ok, true, 'Test 2e FAIL: should still be ok:true outside a git repo');
  assert.strictEqual(degradeResult.warning, null, 'Test 2e FAIL: should degrade silently (no warning) outside a git repo');
  console.log('Test 2e passed: resolveCommitHash degrades silently (no warning, no throw) outside a git work tree');
  fs.rmSync(PLAIN_DIR, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Part 3 — end-to-end: --set-status ... merged --commit <hash> --branch <name>
// against a real git fixture repo (REPO doubles as MAVERICKS_PROJECT_ROOT so
// git commands run against real history).
// ---------------------------------------------------------------------------
{
  // Start at ready_for_qa (a real, prior status) so the second call below is
  // a genuine status transition (qa_passed -> merged), not a same-status no-op
  // (the pre-existing "Status field not changed" skip guard is untouched by
  // this task and would suppress the file write on a same-status re-run).
  writeFixture(REPO, 'T-900', 'ready_for_qa', 'qa notes: verified manually, all cases pass');
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: REPO };

  const r1 = runSetStatus(['T-900', 'qa_passed', '--commit', REAL_COMMIT.slice(0, 7), '--branch', 'main'], REPO, env);
  const out1 = r1.output;
  assert.ok(!/Warning:/.test(out1), `Test 3a FAIL: expected no warning for a reachable hash, got:\n${out1}`);
  assert.strictEqual(taskStatusStatus(REPO, 'T-900'), 'qa_passed', 'Test 3a FAIL: expected status qa_passed');
  const ev1 = taskStatusEvidence(REPO, 'T-900');
  assert.ok(ev1.startsWith('qa notes: verified manually, all cases pass'), `Test 3a FAIL: prior QA text must be preserved verbatim, got: ${ev1}`);
  assert.ok(ev1.includes(`commit: ${REAL_COMMIT.slice(0, 7)} branch: main`), `Test 3a FAIL: expected commit+branch appended, got: ${ev1}`);
  console.log(`Test 3a passed: append-not-clobber — Evidence is now: "${ev1}"`);

  // Second, genuine status transition (qa_passed -> merged) with a different
  // (but still reachable) hash — the commit/branch token must be updated in
  // place, not duplicated, and the original QA text must still be intact.
  writeUtf8(path.join(REPO, 'seed2.txt'), 'second\n');
  gitQuiet(REPO, ['add', 'seed2.txt']);
  gitQuiet(REPO, ['commit', '-q', '-m', 'second commit']);
  const secondCommit = execFileSync('git', ['-C', REPO, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();

  const r2 = runSetStatus(['T-900', 'merged', '--commit', secondCommit, '--branch', 'main'], REPO, env);
  const out2 = r2.output;
  assert.ok(!/Warning:/.test(out2), `Test 3b FAIL: expected no warning, got:\n${out2}`);
  const ev2 = taskStatusEvidence(REPO, 'T-900');
  assert.ok(ev2.startsWith('qa notes: verified manually, all cases pass'), `Test 3b FAIL: prior QA text must remain preserved, got: ${ev2}`);
  assert.ok(ev2.includes(`commit: ${secondCommit} branch: main`), `Test 3b FAIL: expected updated commit, got: ${ev2}`);
  assert.strictEqual((ev2.match(/commit:/g) || []).length, 1, `Test 3b FAIL: expected exactly one commit token, got: ${ev2}`);
  console.log(`Test 3b passed: a second genuine status transition updates commit/branch in place, no duplication — Evidence: "${ev2}"`);
}

// ---------------------------------------------------------------------------
// Part 4 — end-to-end: --commit HEAD resolves the repo HEAD hash.
// ---------------------------------------------------------------------------
{
  writeFixture(REPO, 'T-901', 'qa_passed', 'qa notes: HEAD test');
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: REPO };

  const { output: out } = runSetStatus(['T-901', 'merged', '--commit', 'HEAD', '--branch', 'main'], REPO, env);
  const headShort = execFileSync('git', ['-C', REPO, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  const ev = taskStatusEvidence(REPO, 'T-901');
  assert.ok(ev.includes(`commit: ${headShort} branch: main`), `Test 4 FAIL: expected HEAD resolved to "${headShort}", got: ${ev}`);
  assert.ok(!/Warning:/.test(out), `Test 4 FAIL: expected no warning for HEAD (always reachable from itself), got:\n${out}`);
  console.log(`Test 4 passed: --commit HEAD resolved and written as "${headShort}"`);
}

// ---------------------------------------------------------------------------
// Part 5 — end-to-end: an unreachable/unknown but format-valid hash warns,
// write still proceeds (non-blocking).
// ---------------------------------------------------------------------------
{
  writeFixture(REPO, 'T-902', 'qa_passed', 'qa notes: unreachable-hash test');
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: REPO };

  const { output: out } = runSetStatus(['T-902', 'merged', '--commit', 'deadbee', '--branch', 'main'], REPO, env);
  assert.ok(/Warning:.*deadbee.*main/.test(out), `Test 5 FAIL: expected a warning naming the hash and branch, got:\n${out}`);
  const ev = taskStatusEvidence(REPO, 'T-902');
  assert.ok(ev.includes('commit: deadbee branch: main'), `Test 5 FAIL: write should still proceed despite the warning, got: ${ev}`);
  assert.strictEqual(taskStatusStatus(REPO, 'T-902'), 'merged', 'Test 5 FAIL: status should still transition to merged (non-blocking)');
  console.log('Test 5 passed: unreachable-hash warning printed, write still proceeds');
}

// ---------------------------------------------------------------------------
// Part 6 — end-to-end: non-hex, non-HEAD input is rejected before any git
// subprocess runs (evidence untouched, non-zero exit).
// ---------------------------------------------------------------------------
{
  writeFixture(REPO, 'T-903', 'qa_passed', 'qa notes: reject-nonhex test');
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: REPO };

  const { status, output } = runSetStatus(['T-903', 'merged', '--commit', 'not-a-hash!', '--branch', 'main'], REPO, env);
  assert.notStrictEqual(status, 0, 'Test 6 FAIL: expected non-hex --commit input to exit non-zero');
  assert.ok(/Invalid commit hash/.test(output), `Test 6 FAIL: expected an invalid-hash error message, got:\n${output}`);
  assert.strictEqual(taskStatusStatus(REPO, 'T-903'), 'qa_passed', 'Test 6 FAIL: status must remain unchanged when --commit is rejected');
  const ev = taskStatusEvidence(REPO, 'T-903');
  assert.strictEqual(ev, 'qa notes: reject-nonhex test', 'Test 6 FAIL: evidence must remain untouched when --commit is rejected');
  console.log('Test 6 passed: non-hex --commit input rejected before any write, status/evidence untouched');
}

// ---------------------------------------------------------------------------
// Part 7 — end-to-end: degrades silently (no crash, no warning) when git
// itself is unavailable (PATH stripped so any `git ...` call fails ENOENT).
// ---------------------------------------------------------------------------
{
  writeFixture(REPO, 'T-904', 'qa_passed', 'qa notes: git-unavailable test');
  // Restrict PATH to only the directory containing the node binary itself, so
  // the validator subprocess (invoked via `node "<validator>"`) still resolves,
  // but any `git ...` call inside resolveCommitHash() fails with ENOENT.
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: REPO, PATH: path.dirname(NODE_BIN) };

  const { output: out } = runSetStatus(['T-904', 'merged', '--commit', 'abc1234', '--branch', 'main'], REPO, env);
  assert.ok(!/Warning:/.test(out), `Test 7 FAIL: expected no warning when git is unavailable, got:\n${out}`);
  const ev = taskStatusEvidence(REPO, 'T-904');
  assert.ok(ev.includes('commit: abc1234 branch: main'), `Test 7 FAIL: write should still proceed when git is unavailable, got: ${ev}`);
  assert.strictEqual(taskStatusStatus(REPO, 'T-904'), 'merged', 'Test 7 FAIL: status should still transition to merged');
  console.log('Test 7 passed: degrades silently (no warning, no crash) when git is unavailable');
}

// ---------------------------------------------------------------------------
// Part 8 (T-608 regression) — end-to-end: a target block with NO Evidence
// line, sitting above an ARCHIVED neighbor block that carries a real
// Evidence commit. `--set-status <target> merged --commit <hash>` must
// INSERT an Evidence line into the TARGET's own block and leave the
// archived block byte-for-byte identical — the defect this task closes
// wrote the new commit into the archived block's Evidence field instead
// (and appended needs_fix_rounds onto it), because the pre-fix matchers'
// `[\s\S]*?` gap did not stop at the intervening "## Recently completed
// tasks" heading.
// ---------------------------------------------------------------------------
{
  writeFixtureWithArchivedNeighbor(REPO, 'T-950', 'ready_for_qa', 'T-951', 'commit: deadbee1 branch: main');
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: REPO };

  const archivedBefore = readRawBlock(REPO, 'TASK_STATUS.md', 'T-951');
  assert.ok(archivedBefore, 'Test 8 setup FAIL: T-951 fixture block should be present');
  assert.strictEqual(
    readBlockField(REPO, 'TASK_STATUS.md', 'T-950', 'Evidence'),
    null,
    'Test 8 setup FAIL: T-950 fixture must start with no Evidence field'
  );

  writeUtf8(path.join(REPO, 'seed3.txt'), 'third\n');
  gitQuiet(REPO, ['add', 'seed3.txt']);
  gitQuiet(REPO, ['commit', '-q', '-m', 'third commit']);
  const thirdCommit = execFileSync('git', ['-C', REPO, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();

  runSetStatus(['T-950', 'merged', '--commit', thirdCommit, '--branch', 'main'], REPO, env);

  const targetEvidence = readBlockField(REPO, 'TASK_STATUS.md', 'T-950', 'Evidence');
  assert.ok(targetEvidence, 'Test 8 FAIL: expected an Evidence line to be INSERTED into the target block');
  assert.ok(
    targetEvidence.includes(`commit: ${thirdCommit} branch: main`),
    `Test 8 FAIL: expected target Evidence to carry the new commit, got: ${targetEvidence}`
  );
  assert.strictEqual(
    readBlockField(REPO, 'TASK_STATUS.md', 'T-950', 'Status'),
    'merged',
    'Test 8 FAIL: target status should transition to merged'
  );

  const archivedAfter = readRawBlock(REPO, 'TASK_STATUS.md', 'T-951');
  assert.strictEqual(
    archivedAfter,
    archivedBefore,
    'Test 8 FAIL: archived neighbor block must remain byte-for-byte identical — the pre-fix defect wrote the new commit (and needs_fix_rounds) into this block instead'
  );
  assert.strictEqual(
    readBlockField(REPO, 'TASK_STATUS.md', 'T-951', 'Evidence'),
    'commit: deadbee1 branch: main',
    "Test 8 FAIL: archived block must retain its own original commit hash, not the target's"
  );
  console.log(`Test 8 passed: Evidence-less target block gets Evidence inserted directly; archived neighbor untouched — target Evidence: "${targetEvidence}"`);
}

// ---------------------------------------------------------------------------
// Part 9 (T-608 regression) — end-to-end: the --from guard on a target
// block with NO Status line must skip with an explicit "currently unknown"
// warning, never comparing against an archived neighbor's Status. The
// fixture places the neighbor's Status EQUAL to --from's expected value —
// under the pre-fix unbounded matcher this made the guard treat a missing
// target status as a MATCH and proceed to mutate it; the fix must instead
// skip and leave both blocks untouched.
// ---------------------------------------------------------------------------
{
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: REPO };

  // T-952 exists ONLY in TASK_STATUS.md (no BACKLOG.md record at all), so the
  // guard's backlog-side read is forced to fall through to the TASK_STATUS
  // read this test targets — the vulnerable path.
  writeUtf8(path.join(REPO, 'BACKLOG.md'), `# BACKLOG

## Active Wave
`);
  writeUtf8(path.join(REPO, 'TASK_STATUS.md'), `# TASK_STATUS

## Active tasks

### T-952 — Fixture missing-status task
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** —
- **Evidence:** —

## Recently completed tasks

### T-953 — Fixture archived neighbor with matching status
- **Status:** ready_for_qa
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** qa
- **Evidence:** commit: cafebabe branch: main
`);

  const neighborBefore = readRawBlock(REPO, 'TASK_STATUS.md', 'T-953');
  assert.strictEqual(
    readBlockField(REPO, 'TASK_STATUS.md', 'T-952', 'Status'),
    null,
    'Test 9 setup FAIL: T-952 fixture must start with no Status field'
  );

  const { output } = runSetStatus(['T-952', 'merged', '--from', 'ready_for_qa'], REPO, env);

  assert.ok(
    /currently "unknown", not "ready_for_qa" — skipped \(--from guard\)/.test(output),
    `Test 9 FAIL: expected an explicit "currently unknown" --from-guard warning, got:\n${output}`
  );
  assert.strictEqual(
    readBlockField(REPO, 'TASK_STATUS.md', 'T-952', 'Status'),
    null,
    'Test 9 FAIL: target must remain unchanged (still no Status field) after the guard skip'
  );
  const neighborAfter = readRawBlock(REPO, 'TASK_STATUS.md', 'T-953');
  assert.strictEqual(
    neighborAfter,
    neighborBefore,
    "Test 9 FAIL: archived neighbor's block must never be read into or mutated by the --from guard"
  );
  console.log('Test 9 passed: --from guard on a Status-less target skips with an explicit "currently unknown" warning, never matching a neighbor\'s status');
}

// ---------------------------------------------------------------------------
// Part 10 (T-774) — --needs-fix-rounds <N>: replaces an existing digit-valued
// needs_fix_rounds: token in place, inserts one when absent, applies on any
// target status (not only merged), and rejects an invalid/missing value
// before any file is read or written.
// ---------------------------------------------------------------------------
{
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: REPO };

  // (a) existing digit value gets REPLACED in place — exactly one match.
  // Uses a genuine status transition (ready_for_qa -> qa_passed) so the file
  // write actually fires — a same-status no-op is suppressed by the
  // pre-existing "Status field not changed" skip guard (untouched by this
  // task) and would leave the Evidence write unpersisted too.
  writeFixture(REPO, 'T-960', 'ready_for_qa', 'commit: abc1234 branch: main needs_fix_rounds: 0');
  const rA = runSetStatus(['T-960', 'qa_passed', '--needs-fix-rounds', '1'], REPO, env);
  assert.ok(!/Error:/.test(rA.output), `Test 10a FAIL: expected no error, got:\n${rA.output}`);
  const evA = taskStatusEvidence(REPO, 'T-960');
  assert.ok(evA.includes('needs_fix_rounds: 1'), `Test 10a FAIL: expected needs_fix_rounds: 1, got: ${evA}`);
  assert.strictEqual(
    (evA.match(/needs_fix_rounds:/g) || []).length,
    1,
    `Test 10a FAIL: expected exactly one needs_fix_rounds: token, got: ${evA}`
  );
  assert.ok(evA.includes('commit: abc1234 branch: main'), `Test 10a FAIL: prior commit evidence must be preserved, got: ${evA}`);
  console.log(`Test 10a passed: existing needs_fix_rounds: 0 replaced in place — Evidence: "${evA}"`);

  // (b) absent field + --needs-fix-rounds 2 on `merged` yields a single
  // needs_fix_rounds: 2 — no 0 stamped beside it (the auto-stamp branch must
  // not also fire).
  // T-945: the fixture now carries a commit field (a move into merged with no
  // accepted evidence field is refused); the assertions below are unchanged.
  writeFixture(REPO, 'T-961', 'qa_passed', `qa notes: no needs_fix_rounds yet commit: ${REAL_COMMIT_SHORT} branch: main`);
  const rB = runSetStatus(['T-961', 'merged', '--needs-fix-rounds', '2'], REPO, env);
  assert.ok(!/Error:/.test(rB.output), `Test 10b FAIL: expected no error, got:\n${rB.output}`);
  assert.ok(/Evidence written: needs_fix_rounds: 2/.test(rB.output), `Test 10b FAIL: expected the explicit-write summary line, got:\n${rB.output}`);
  assert.ok(!/needs_fix_rounds: 0 added where absent/.test(rB.output), `Test 10b FAIL: the auto-stamp-0 line must not print when the flag is supplied, got:\n${rB.output}`);
  const evB = taskStatusEvidence(REPO, 'T-961');
  assert.ok(evB.includes('needs_fix_rounds: 2'), `Test 10b FAIL: expected needs_fix_rounds: 2, got: ${evB}`);
  assert.strictEqual(
    (evB.match(/needs_fix_rounds:/g) || []).length,
    1,
    `Test 10b FAIL: expected exactly one needs_fix_rounds: token (no stamped 0 beside it), got: ${evB}`
  );
  console.log(`Test 10b passed: absent field + --needs-fix-rounds 2 on merged yields a single token — Evidence: "${evB}"`);

  // (c) absent field, no flag, merged yields needs_fix_rounds: 0 — existing
  // behaviour preserved byte-for-byte.
  // T-945: fixture carries a commit field (see 10b); assertions unchanged.
  writeFixture(REPO, 'T-962', 'qa_passed', `qa notes: no needs_fix_rounds yet either commit: ${REAL_COMMIT_SHORT} branch: main`);
  const rC = runSetStatus(['T-962', 'merged'], REPO, env);
  assert.ok(/Evidence: needs_fix_rounds: 0 added where absent/.test(rC.output), `Test 10c FAIL: expected the legacy stamp-0 summary line, got:\n${rC.output}`);
  const evC = taskStatusEvidence(REPO, 'T-962');
  assert.ok(evC.includes('needs_fix_rounds: 0'), `Test 10c FAIL: expected needs_fix_rounds: 0, got: ${evC}`);
  console.log(`Test 10c passed: omitted flag preserves the existing auto-stamp-0-on-merged behaviour — Evidence: "${evC}"`);

  // (d) --needs-fix-rounds x exits 1 and the fixture file is unchanged (hash
  // compared) — rejected before any file is read or written.
  writeFixture(REPO, 'T-963', 'qa_passed', 'qa notes: reject-non-digit test');
  const taskStatusPath = path.join(REPO, 'TASK_STATUS.md');
  const backlogPath = path.join(REPO, 'BACKLOG.md');
  const hashOf = (p) => crypto.createHash('sha256').update(readUtf8(p)).digest('hex');
  const taskStatusHashBefore = hashOf(taskStatusPath);
  const backlogHashBefore = hashOf(backlogPath);
  const rD = runSetStatus(['T-963', 'merged', '--needs-fix-rounds', 'x'], REPO, env);
  assert.notStrictEqual(rD.status, 0, 'Test 10d FAIL: expected --needs-fix-rounds x to exit non-zero');
  assert.ok(/--needs-fix-rounds requires a non-negative integer value/.test(rD.output), `Test 10d FAIL: expected a usage/error line, got:\n${rD.output}`);
  assert.strictEqual(hashOf(taskStatusPath), taskStatusHashBefore, 'Test 10d FAIL: TASK_STATUS.md must be byte-for-byte unchanged when --needs-fix-rounds is rejected');
  assert.strictEqual(hashOf(backlogPath), backlogHashBefore, 'Test 10d FAIL: BACKLOG.md must be byte-for-byte unchanged when --needs-fix-rounds is rejected');
  assert.strictEqual(taskStatusStatus(REPO, 'T-963'), 'qa_passed', 'Test 10d FAIL: status must remain unchanged when --needs-fix-rounds is rejected');
  console.log('Test 10d passed: non-digit --needs-fix-rounds value rejected before any write, files byte-for-byte unchanged (hash compared)');

  // Also cover a missing value (flag at end of argv with nothing following).
  writeFixture(REPO, 'T-964', 'qa_passed', 'qa notes: missing-value test');
  const rE = runSetStatus(['T-964', 'merged', '--needs-fix-rounds'], REPO, env);
  assert.notStrictEqual(rE.status, 0, 'Test 10e FAIL: expected a missing --needs-fix-rounds value to exit non-zero');
  assert.ok(/--needs-fix-rounds requires a non-negative integer value/.test(rE.output), `Test 10e FAIL: expected a usage/error line, got:\n${rE.output}`);
  assert.strictEqual(taskStatusStatus(REPO, 'T-964'), 'qa_passed', 'Test 10e FAIL: status must remain unchanged when --needs-fix-rounds value is missing');
  console.log('Test 10e passed: missing --needs-fix-rounds value rejected before any write');
}

// ---------------------------------------------------------------------------
// Part 11 (T-779) — explicit evidence flags persist on a task already at the
// target status; a --from-skipped task receives no write of any kind; the
// implicit needs_fix_rounds: 0 auto-stamp fires only on a genuine transition.
// ---------------------------------------------------------------------------
{
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: REPO };
  const taskStatusPath = path.join(REPO, 'TASK_STATUS.md');
  const backlogPath = path.join(REPO, 'BACKLOG.md');
  const hashOf = (p) => crypto.createHash('sha256').update(readUtf8(p)).digest('hex');

  // A second reachable commit (short hash) distinct from REAL_COMMIT_SHORT.
  gitQuiet(REPO, ['commit', '-q', '--allow-empty', '-m', 'second commit']);
  const SECOND_COMMIT_SHORT = execFileSync('git', ['-C', REPO, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  assert.notStrictEqual(SECOND_COMMIT_SHORT, REAL_COMMIT_SHORT, 'Test 11 setup FAIL: need two distinct reachable hashes');

  // (a) already-merged task, --needs-fix-rounds 2 alone: persisted.
  const fixtureA = () =>
    writeFixture(REPO, 'T-970', 'merged', `commit: ${REAL_COMMIT_SHORT} branch: main needs_fix_rounds: 0`);
  fixtureA();
  const rA = runSetStatus(['T-970', 'merged', '--needs-fix-rounds', '2'], REPO, env);
  assert.notStrictEqual(rA.status, 2, `Test 11a FAIL: exit must not be 2, got:\n${rA.output}`);
  const evA = taskStatusEvidence(REPO, 'T-970');
  assert.ok(evA.includes('needs_fix_rounds: 2'), `Test 11a FAIL: expected needs_fix_rounds: 2, got: ${evA}`);
  assert.ok(evA.includes(`commit: ${REAL_COMMIT_SHORT} branch: main`), `Test 11a FAIL: hash+branch must be preserved, got: ${evA}`);
  assert.strictEqual((evA.match(/needs_fix_rounds:/g) || []).length, 1, `Test 11a FAIL: expected exactly one needs_fix_rounds: token, got: ${evA}`);
  assert.strictEqual(taskStatusStatus(REPO, 'T-970'), 'merged', 'Test 11a FAIL: Status must remain merged');
  assert.ok(/Evidence updated, status unchanged \(1\): T-970/.test(rA.output), `Test 11a FAIL: expected the evidence-updated summary line, got:\n${rA.output}`);
  assert.ok(!/Skipped/.test(rA.output), `Test 11a FAIL: task must not be reported Skipped, got:\n${rA.output}`);
  console.log(`Test 11a passed: same-status --needs-fix-rounds persisted — Evidence: "${evA}"`);

  // (b) same shape with --commit <other reachable hash> alone. Existing
  // mergeCommitEvidence() REPLACES an existing commit/branch token in place
  // (and preserves the surrounding text) — asserted as-is; merge semantics
  // are not changed by this task.
  fixtureA();
  const rB = runSetStatus(['T-970', 'merged', '--commit', SECOND_COMMIT_SHORT], REPO, env);
  assert.notStrictEqual(rB.status, 2, `Test 11b FAIL: exit must not be 2, got:\n${rB.output}`);
  const evB = taskStatusEvidence(REPO, 'T-970');
  assert.strictEqual(
    evB,
    `commit: ${SECOND_COMMIT_SHORT} branch: main needs_fix_rounds: 0`,
    `Test 11b FAIL: commit token must be replaced in place with prior text preserved, got: ${evB}`
  );
  assert.ok(!evB.includes(REAL_COMMIT_SHORT), `Test 11b FAIL: old hash must be gone (replaced, not appended), got: ${evB}`);
  assert.ok(/Evidence updated, status unchanged \(1\): T-970/.test(rB.output), `Test 11b FAIL: expected the evidence-updated summary line, got:\n${rB.output}`);
  console.log(`Test 11b passed: same-status --commit persisted (replaced in place) — Evidence: "${evB}"`);

  // (c) --from-skipped task: byte-identical, warning names the --from guard.
  writeFixture(REPO, 'T-971', 'qa_passed', 'qa notes: from-guard test');
  const tsHashC = hashOf(taskStatusPath);
  const blHashC = hashOf(backlogPath);
  const rC = runSetStatus(['T-971', 'merged', '--from', 'ready_for_qa', '--needs-fix-rounds', '3'], REPO, env);
  assert.strictEqual(hashOf(taskStatusPath), tsHashC, 'Test 11c FAIL: TASK_STATUS.md must be byte-identical for a --from-skipped task');
  assert.strictEqual(hashOf(backlogPath), blHashC, 'Test 11c FAIL: BACKLOG.md must be byte-identical for a --from-skipped task');
  assert.ok(/--from guard/.test(rC.output), `Test 11c FAIL: expected the --from guard warning, got:\n${rC.output}`);
  console.log('Test 11c passed: --from-skipped task receives no write (hash compared), --from guard warning printed');

  // (d) already-merged, no needs_fix_rounds:, no flags: no auto-stamp, no write.
  writeFixture(REPO, 'T-972', 'merged', `commit: ${REAL_COMMIT_SHORT} branch: main`);
  const tsHashD = hashOf(taskStatusPath);
  const rD = runSetStatus(['T-972', 'merged'], REPO, env);
  assert.strictEqual(hashOf(taskStatusPath), tsHashD, 'Test 11d FAIL: TASK_STATUS.md must be byte-identical (auto-stamp needs a transition)');
  assert.ok(!/needs_fix_rounds/.test(readUtf8(taskStatusPath)), 'Test 11d FAIL: no needs_fix_rounds token may appear');
  assert.ok(!/needs_fix_rounds: 0 added where absent/.test(rD.output), `Test 11d FAIL: stamp summary line must not print, got:\n${rD.output}`);
  console.log('Test 11d passed: same-status merged with no flags writes nothing and stamps nothing');

  // (e) two-task batch: T-973 transitions, T-974 is same-status with
  // --needs-fix-rounds 1 — both persisted, T-974 under the evidence line.
  writeUtf8(backlogPath, `# BACKLOG

## Active Wave

### T-973 — Fixture transitioning task
- **Status:** qa_passed
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime

### T-974 — Fixture same-status task
- **Status:** merged
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime
`);
  writeUtf8(taskStatusPath, `# TASK_STATUS

## Active tasks

### T-973 — Fixture transitioning task
- **Status:** qa_passed
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** qa
- **Evidence:** qa notes: batch test commit: ${REAL_COMMIT_SHORT} branch: main
- **Notes:** —

### T-974 — Fixture same-status task
- **Status:** merged
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** qa
- **Evidence:** commit: ${REAL_COMMIT_SHORT} branch: main needs_fix_rounds: 0
- **Notes:** —

## Recently completed tasks
`);
  const rE = runSetStatus(['T-973,T-974', 'merged', '--needs-fix-rounds', '1'], REPO, env);
  assert.strictEqual(taskStatusStatus(REPO, 'T-973'), 'merged', 'Test 11e FAIL: T-973 must transition');
  assert.ok(taskStatusEvidence(REPO, 'T-973').includes('needs_fix_rounds: 1'), 'Test 11e FAIL: T-973 evidence must carry needs_fix_rounds: 1');
  const evE = taskStatusEvidence(REPO, 'T-974');
  assert.strictEqual(evE, `commit: ${REAL_COMMIT_SHORT} branch: main needs_fix_rounds: 1`, `Test 11e FAIL: T-974 evidence must be updated, got: ${evE}`);
  assert.ok(/Updated \(1\): T-973/.test(rE.output), `Test 11e FAIL: expected T-973 in the Updated line, got:\n${rE.output}`);
  assert.ok(/Evidence updated, status unchanged \(1\): T-974/.test(rE.output), `Test 11e FAIL: expected T-974 in the evidence-updated line, got:\n${rE.output}`);
  console.log('Test 11e passed: batch persists the transitioning task and the same-status evidence-only task');

  // (f) named mutant: reverting the write condition to `if (updated.length > 0)`
  // makes (a)'s evidence-only write vanish. Toggled in-process on the real
  // source with an unconditional restore.
  {
    const original = readUtf8(SET_STATUS_PATH);
    const liveCondition = 'if (backlog !== backlogAsRead || taskStatus !== taskStatusAsRead) {';
    assert.ok(original.includes(liveCondition), 'Test 11f setup FAIL: live write condition not found in source');
    const mutant = original.replace(liveCondition, 'if (updated.length > 0) {');
    assert.notStrictEqual(mutant, original, 'Test 11f setup FAIL: mutation did not change the source');
    let redBytesIdentical;
    try {
      writeUtf8(SET_STATUS_PATH, mutant);
      fixtureA();
      const before = hashOf(taskStatusPath);
      runSetStatus(['T-970', 'merged', '--needs-fix-rounds', '2'], REPO, env);
      redBytesIdentical = hashOf(taskStatusPath) === before;
    } finally {
      writeUtf8(SET_STATUS_PATH, original);
    }
    assert.strictEqual(readUtf8(SET_STATUS_PATH), original, 'Test 11f FAIL: source must be restored byte-for-byte');
    assert.strictEqual(redBytesIdentical, true, 'Test 11f FAIL (red): under the updated.length > 0 mutant, the same-status write must NOT persist');
    fixtureA();
    const beforeGreen = hashOf(taskStatusPath);
    runSetStatus(['T-970', 'merged', '--needs-fix-rounds', '2'], REPO, env);
    assert.notStrictEqual(hashOf(taskStatusPath), beforeGreen, 'Test 11f FAIL (green): restored source must persist the same-status write');
    console.log('Test 11f passed: mutant (updated.length > 0) leaves file byte-identical [red]; restored source persists it [green]');
  }

  // (g) annotated-only Evidence block already at target status, with
  // --needs-fix-rounds 1: refused by the T-778 gate — exit 1, byte-identical.
  writeFixture(REPO, 'T-975', 'merged', 'commit: abc1234 branch: main');
  writeUtf8(
    taskStatusPath,
    readUtf8(taskStatusPath).replace('- **Evidence:**', '- **Evidence (2026-09-20, QA):**')
  );
  const tsHashG = hashOf(taskStatusPath);
  const blHashG = hashOf(backlogPath);
  const rG = runSetStatus(['T-975', 'merged', '--needs-fix-rounds', '1'], REPO, env);
  assert.strictEqual(rG.status, 1, `Test 11g FAIL: expected exit 1, got ${rG.status}:\n${rG.output}`);
  assert.ok(/refusing to write/.test(rG.output), `Test 11g FAIL: expected the T-778 refusal, got:\n${rG.output}`);
  assert.strictEqual(hashOf(taskStatusPath), tsHashG, 'Test 11g FAIL: TASK_STATUS.md must be byte-identical');
  assert.strictEqual(hashOf(backlogPath), blHashG, 'Test 11g FAIL: BACKLOG.md must be byte-identical');
  console.log('Test 11g passed: annotated-only Evidence at target status refused by the T-778 gate (exit 1, byte-identical)');
}

// ---------------------------------------------------------------------------
// Part 12 (T-908) — --commit reports the evidence commit it replaces.
//   (a) QA text + a commit fragment (OLD, branch main): --commit NEW keeps the
//       QA text, carries NEW, and prints ONE line naming the task, OLD and NEW.
//   (b) same hash, or a longer / shorter form of it: no replacement line.
//   (c) two fragments: first replaced, line also says the count and that only
//       the first was rewritten; the second fragment is untouched.
//   (d) no fragment: pair appended, no replacement line.
//   (f) inputs accepted before are still accepted (never refused).
// Expected values below come from the acceptance contract, not from a run.
// ---------------------------------------------------------------------------
{
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: REPO };

  gitQuiet(REPO, ['commit', '-q', '--allow-empty', '-m', 'third commit']);
  const NEW_SHORT = execFileSync('git', ['-C', REPO, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  assert.notStrictEqual(NEW_SHORT, REAL_COMMIT_SHORT, 'Test 12 setup FAIL: need two distinct hashes');
  const OLD = REAL_COMMIT_SHORT;
  const OTHER_FRAGMENT = 'fedcba9';
  const stripAnsi = (t) => t.replace(/\x1b\[[0-9;]*m/g, '');
  const replacedLines = (out) => stripAnsi(out).split('\n').filter((l) => /^Evidence commit replaced:/.test(l));

  // (a) replaced fragment reported once, QA text intact.
  writeFixture(REPO, 'T-980', 'merged', `QA ok. commit: ${OLD} branch: main`);
  const rA = runSetStatus(['T-980', 'merged', '--commit', NEW_SHORT], REPO, env);
  assert.notStrictEqual(rA.status, 2, `Test 12a FAIL: exit must not be 2, got:\n${rA.output}`);
  assert.strictEqual(taskStatusEvidence(REPO, 'T-980'), `QA ok. commit: ${NEW_SHORT} branch: main`, 'Test 12a FAIL: QA text must stay and the fragment must carry NEW');
  const linesA = replacedLines(rA.output);
  assert.strictEqual(linesA.length, 1, `Test 12a FAIL: expected exactly one replacement line, got:\n${rA.output}`);
  assert.ok(linesA[0].includes('T-980') && linesA[0].includes(OLD) && linesA[0].includes(NEW_SHORT), `Test 12a FAIL: line must name T-980, OLD and NEW, got: ${linesA[0]}`);
  assert.ok(!/only the first/.test(linesA[0]), `Test 12a FAIL: single-fragment line must not carry the multi-fragment note, got: ${linesA[0]}`);
  console.log(`Test 12a passed: replacement reported once — "${linesA[0]}"`);

  // (b) same hash, longer form, shorter form: no line.
  for (const [label, given, already] of [
    ['same', OLD, OLD],
    ['longer', REAL_COMMIT, OLD],
    ['shorter', OLD.slice(0, 7), REAL_COMMIT],
  ]) {
    writeFixture(REPO, 'T-981', 'merged', `QA ok. commit: ${already} branch: main`);
    const r = runSetStatus(['T-981', 'merged', '--commit', given], REPO, env);
    assert.notStrictEqual(r.status, 2, `Test 12b (${label}) FAIL: exit must not be 2, got:\n${r.output}`);
    assert.strictEqual(replacedLines(r.output).length, 0, `Test 12b (${label}) FAIL: no replacement line expected, got:\n${r.output}`);
  }
  console.log('Test 12b passed: same / longer / shorter form of the same hash prints no replacement line');

  // (c) two fragments: first replaced, second untouched, count + first-only said.
  writeFixture(REPO, 'T-982', 'merged', `QA ok. commit: ${OLD} branch: main then commit: ${OTHER_FRAGMENT} branch: main`);
  const rC = runSetStatus(['T-982', 'merged', '--commit', NEW_SHORT], REPO, env);
  assert.strictEqual(
    taskStatusEvidence(REPO, 'T-982'),
    `QA ok. commit: ${NEW_SHORT} branch: main then commit: ${OTHER_FRAGMENT} branch: main`,
    'Test 12c FAIL: only the first fragment may be rewritten'
  );
  const linesC = replacedLines(rC.output);
  assert.strictEqual(linesC.length, 1, `Test 12c FAIL: expected exactly one replacement line, got:\n${rC.output}`);
  assert.ok(linesC[0].includes('T-982') && linesC[0].includes(OLD) && linesC[0].includes(NEW_SHORT), `Test 12c FAIL: line must name T-982, OLD and NEW, got: ${linesC[0]}`);
  assert.ok(/2 commit fragments/.test(linesC[0]), `Test 12c FAIL: line must state the fragment count (2), got: ${linesC[0]}`);
  assert.ok(/only the first was rewritten/.test(linesC[0]), `Test 12c FAIL: line must say only the first was rewritten, got: ${linesC[0]}`);
  console.log(`Test 12c passed: two fragments — first replaced, line states count and first-only — "${linesC[0]}"`);

  // (d) no fragment: appended, no line.
  writeFixture(REPO, 'T-983', 'merged', 'QA ok.');
  const rD = runSetStatus(['T-983', 'merged', '--commit', NEW_SHORT], REPO, env);
  assert.strictEqual(taskStatusEvidence(REPO, 'T-983'), `QA ok. commit: ${NEW_SHORT} branch: main`, 'Test 12d FAIL: pair must be appended');
  assert.strictEqual(replacedLines(rD.output).length, 0, `Test 12d FAIL: no replacement line expected on append, got:\n${rD.output}`);
  console.log('Test 12d passed: no fragment — pair appended, no replacement line');

  // (f) previously accepted inputs are still accepted: none ends in a refusal.
  for (const args of [
    ['--commit', REAL_COMMIT, '--branch', 'develop'],
    ['--commit', 'HEAD'],
    ['--commit', OLD, '--branch', 'main'],
  ]) {
    writeFixture(REPO, 'T-984', 'merged', `QA ok. commit: abc1234 branch: main`);
    const r = runSetStatus(['T-984', 'merged', ...args], REPO, env);
    assert.ok(!/Error:/.test(r.output), `Test 12f FAIL: ${args.join(' ')} must not be refused, got status ${r.status}:\n${r.output}`);
    assert.ok(/Evidence (written|updated)|Updated|Evidence commit replaced/.test(stripAnsi(r.output)), `Test 12f FAIL: ${args.join(' ')} must write, got:\n${r.output}`);
  }
  console.log('Test 12f passed: previously accepted --commit/--branch inputs are not refused');

  // Named mutants on the real set-status source, toggled in-process with an
  // unconditional restore (same technique as Test 11f).
  const original = readUtf8(SET_STATUS_PATH);
  const runMutant = (needle, replacement, taskId, evidence) => {
    assert.ok(original.includes(needle), `Test 12 mutant setup FAIL: ${needle} not found in source`);
    try {
      writeUtf8(SET_STATUS_PATH, original.replace(needle, replacement));
      writeFixture(REPO, taskId, 'merged', evidence);
      return runSetStatus([taskId, 'merged', '--commit', NEW_SHORT], REPO, env).output;
    } finally {
      writeUtf8(SET_STATUS_PATH, original);
    }
  };
  // Red 1: dropping the report -> no line at all (the pre-change shape).
  const redOut1 = runMutant('if (merge.replaced) {', 'if (false) {', 'T-985', `QA ok. commit: ${OLD} branch: main`);
  assert.strictEqual(replacedLines(redOut1).length, 0, 'Test 12 red-1 FAIL: with the report disabled no replacement line may print');
  // Red 2: dropping the multi-fragment clause -> (c)'s count assertions would fail.
  const redOut2 = runMutant('r.fragmentCount > 1', 'r.fragmentCount > 99', 'T-986', `QA ok. commit: ${OLD} branch: main then commit: ${OTHER_FRAGMENT} branch: main`);
  assert.ok(!/only the first was rewritten/.test(redOut2), 'Test 12 red-2 FAIL: with the clause disabled the note must be absent');
  assert.strictEqual(replacedLines(redOut2).length, 1, 'Test 12 red-2 FAIL: the base line must still print under the clause mutant');
  assert.strictEqual(readUtf8(SET_STATUS_PATH), original, 'Test 12 FAIL: source must be restored byte-for-byte');
  writeFixture(REPO, 'T-985', 'merged', `QA ok. commit: ${OLD} branch: main`);
  const greenOut = runSetStatus(['T-985', 'merged', '--commit', NEW_SHORT], REPO, env).output;
  assert.strictEqual(replacedLines(greenOut).length, 1, 'Test 12 green FAIL: restored source must print the replacement line');
  console.log('Test 12g passed: report-disabled and clause-disabled mutants lose the line / note [red]; restored source prints it [green]');
}

// ---------------------------------------------------------------------------
// Part 13 (T-923) — the merged auto-stamp reads the whole Evidence field, and
// a status move into qa_passed/merged/deployed_* prints a criteria reminder.
//   (a) Evidence line `commit: abc1234` + an indented sub-bullet carrying
//       `needs_fix_rounds: 1`: merged from qa_passed stamps NO 0, leaves one
//       token (value 1) and the validator reader finds no conflict.
//   (b) --needs-fix-rounds 2 on that block: exactly one token, value 2.
//   (c) no token anywhere: 0 stamped on merged only; a token only in a
//       top-level Notes field: 0 stamped and one line names the Notes value
//       and the --needs-fix-rounds flag.
//   (d) one fixture table fed to BOTH the stamp's presence predicate and
//       checkConflictingNeedsFixRounds, so the two readers cannot drift.
//   (e) reminder: open tasks whose criteria cite the moved id as a whole id.
//   (f) named mutants: red runs, then green on the restored sources.
// Expected values come from the acceptance contract, not from a run.
// ---------------------------------------------------------------------------
{
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: REPO };
  const stripAnsi = (t) => t.replace(/\x1b\[[0-9;]*m/g, '');
  const {
    readEvidenceNeedsFixRoundsValues,
    findOpenTasksCitingId,
  } = require('./mavp-operator-lib.js');
  const { checkConflictingNeedsFixRounds, getFieldMultiline } = require('./mavp-validator.js');
  const TOKEN_RE = /needs_fix_rounds:\s*\d+/gi;

  const tsBlock = (taskId, status, evidenceLines, notes) => `### ${taskId} — Fixture task
- **Status:** ${status}
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** qa
- **Evidence:** ${evidenceLines.join('\n')}
- **Notes:** ${notes}
`;
  const writeStamp = (taskId, status, evidenceLines, notes = '—') => {
    writeUtf8(path.join(REPO, 'BACKLOG.md'), `# BACKLOG

## Active Wave

### ${taskId} — Fixture task
- **Status:** ${status}
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime
`);
    writeUtf8(path.join(REPO, 'TASK_STATUS.md'), `# TASK_STATUS

## Active tasks

${tsBlock(taskId, status, evidenceLines, notes)}
## Recently completed tasks
`);
  };
  const SUB = '  - 2026-11-20: Hold until release. needs_fix_rounds: 1';
  const evidenceField = (taskId) => getFieldMultiline(readRawBlock(REPO, 'TASK_STATUS.md', taskId), 'Evidence') || '';
  const conflictFindings = (taskId) =>
    checkConflictingNeedsFixRounds([{ taskId, rawBlock: readRawBlock(REPO, 'TASK_STATUS.md', taskId) }]);

  // (a)
  writeStamp('T-930', 'qa_passed', ['commit: abc1234', SUB]);
  const ra = runSetStatus(['T-930', 'merged', '--from', 'qa_passed'], REPO, env);
  const evA = evidenceField('T-930');
  assert.ok(!/needs_fix_rounds:\s*0/.test(evA), `Test 13a FAIL: no 0 may be stamped beside the sub-bullet count, got:\n${evA}`);
  assert.deepStrictEqual(evA.match(TOKEN_RE), ['needs_fix_rounds: 1'], 'Test 13a FAIL: exactly the one sub-bullet token must remain');
  assert.strictEqual(conflictFindings('T-930').length, 0, 'Test 13a FAIL: no conflicting_needs_fix_rounds finding expected');
  assert.ok(!/needs_fix_rounds: 0 added/.test(stripAnsi(ra.output)), 'Test 13a FAIL: the stamp summary line must not print');
  assert.strictEqual(taskStatusStatus(REPO, 'T-930'), 'merged', 'Test 13a FAIL: status must still move');
  console.log('Test 13a passed: a sub-bullet needs_fix_rounds token suppresses the stamped 0');

  // (b)
  writeStamp('T-931', 'qa_passed', ['commit: abc1234', SUB]);
  runSetStatus(['T-931', 'merged', '--needs-fix-rounds', '2'], REPO, env);
  const evB = evidenceField('T-931');
  assert.deepStrictEqual(evB.match(TOKEN_RE), ['needs_fix_rounds: 2'], `Test 13b FAIL: exactly one token, value 2, got:\n${evB}`);
  assert.strictEqual(conflictFindings('T-931').length, 0, 'Test 13b FAIL: no conflict finding expected');
  assert.ok(/Hold until release\./.test(evB), 'Test 13b FAIL: the sub-bullet prose must survive');
  console.log('Test 13b passed: --needs-fix-rounds replaces the sub-bullet token in place');

  // (c) no token anywhere / Notes-only token
  writeStamp('T-932', 'qa_passed', ['commit: abc1234', '  - QA passed, nothing else']);
  runSetStatus(['T-932', 'in_progress'], REPO, env);
  assert.strictEqual(evidenceField('T-932').match(TOKEN_RE), null, 'Test 13c FAIL: a non-merged transition must not stamp');
  writeStamp('T-932', 'qa_passed', ['commit: abc1234', '  - QA passed, nothing else']);
  runSetStatus(['T-932', 'merged'], REPO, env);
  assert.deepStrictEqual(evidenceField('T-932').match(TOKEN_RE), ['needs_fix_rounds: 0'], 'Test 13c FAIL: no token anywhere -> 0 stamped on merged');
  writeStamp('T-933', 'qa_passed', ['commit: abc1234'], 'needs_fix_rounds: 3 recorded by hand');
  const rn = runSetStatus(['T-933', 'merged'], REPO, env);
  assert.deepStrictEqual(evidenceField('T-933').match(TOKEN_RE), ['needs_fix_rounds: 0'], 'Test 13c FAIL: a Notes-only token still gets the 0 stamped in Evidence');
  const noteLines = stripAnsi(rn.output).split('\n').filter((l) => /Notes/.test(l) && /--needs-fix-rounds/.test(l) && /needs_fix_rounds: 3/.test(l));
  assert.strictEqual(noteLines.length, 1, `Test 13c FAIL: exactly one line naming the Notes value and the flag, got:\n${rn.output}`);
  console.log('Test 13c passed: no token -> 0 on merged only; Notes-only token -> 0 plus one naming line');

  // (d) single fixture table -> predicate and validator reader
  const table = [
    ['inline only', ['needs_fix_rounds: 1'], '—', ['1']],
    ['sub-bullet only', ['commit: abc1234', SUB], '—', ['1']],
    ['inline 0 + sub-bullet 1', ['commit: abc1234 needs_fix_rounds: 0', SUB], '—', ['0', '1']],
    ['two equal values', ['needs_fix_rounds: 0', '  - again needs_fix_rounds: 0'], '—', ['0', '0']],
    ['Notes only', ['commit: abc1234'], 'needs_fix_rounds: 2', []],
    ['digitless prose', ['commit: abc1234 needs_fix_rounds: N'], '—', []],
    ['none', ['commit: abc1234'], '—', []],
  ];
  for (const [name, evLines, notes, expected] of table) {
    const block = tsBlock('T-934', 'merged', evLines, notes);
    const values = readEvidenceNeedsFixRoundsValues(block);
    assert.deepStrictEqual(values, expected, `Test 13d FAIL (${name}): predicate values`);
    const findings = checkConflictingNeedsFixRounds([{ taskId: 'T-934', rawBlock: block }]);
    const conflict = new Set(values).size > 1;
    assert.strictEqual(findings.length > 0, conflict, `Test 13d FAIL (${name}): validator finding must agree with the predicate's values`);
    if (conflict) {
      assert.ok(findings[0].message.includes(`(document order: ${values.join(', ')})`), `Test 13d FAIL (${name}): finding order must equal predicate order, got ${findings[0].message}`);
    }
  }
  console.log('Test 13d passed: stamp predicate and checkConflictingNeedsFixRounds agree on every fixture');

  // (e) reminder
  const writeReminder = (t1Extra) => {
    writeUtf8(path.join(REPO, 'BACKLOG.md'), `# BACKLOG

## Active Wave

### T-1 — Moved task
- **Status:** dev_done
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime
${t1Extra}
**Acceptance criteria:** (1) Nothing here.

### T-2 — Cites the moved task
- **Status:** planned
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime

**Acceptance criteria:** (1) Before the prod deploy of T-1 the baseline is recorded. (2) Other.

### T-3 — Cites only a longer id
- **Status:** planned
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime

**Acceptance criteria:** (1) Wait for T-10 to land. (2) Other.

### T-4 — Deferred citer
- **Status:** deferred
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime

**Acceptance criteria:** (1) After T-1 merges.

### T-5 — Merged citer
- **Status:** merged
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime

**Acceptance criteria:** (1) After T-1 merges.

### T-10 — Longer id task
- **Status:** dev_done
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime

**Acceptance criteria:** (1) Nothing here.
`);
    writeUtf8(path.join(REPO, 'TASK_STATUS.md'), `# TASK_STATUS

## Active tasks

${tsBlock('T-1', 'dev_done', ['commit: abc1234'], '—')}
${tsBlock('T-10', 'dev_done', ['commit: abc1234'], '—')}
## Recently completed tasks
`);
  };
  // The validator report that follows the status/reminder lines names task ids
  // too, so reminder assertions read only the text before it.
  const preValidator = (t) => stripAnsi(t).split('# MavP Validator')[0];
  const runOut = (args) => preValidator(runSetStatus(args, REPO, env).output);

  writeReminder('');
  const backlogBefore = readUtf8(path.join(REPO, 'BACKLOG.md'));
  const r1 = runSetStatus(['T-1', 'qa_passed'], REPO, env);
  const out1 = preValidator(r1.output);
  assert.ok(/T-2 \(planned\) — Cites the moved task/.test(out1), `Test 13e FAIL: T-2 id/status/title expected, got:\n${out1}`);
  assert.ok(out1.includes('(1) Before the prod deploy of T-1 the baseline is recorded.'), 'Test 13e FAIL: T-2 sentence (1) expected');
  assert.ok(!out1.includes('(2) Other.'), 'Test 13e FAIL: a sentence without the id must not print');
  for (const absent of ['T-3 (', 'T-4 (', 'T-5 (']) {
    assert.ok(!out1.includes(absent), `Test 13e FAIL: ${absent} must not print, got:\n${out1}`);
  }
  assert.ok(out1.indexOf('Updated (1)') < out1.indexOf('Reminder'), 'Test 13e FAIL: reminder must follow the status lines');
  // read-only + exit code: only the Status line of T-1 changed; exit code is the validator's.
  const afterLines = readUtf8(path.join(REPO, 'BACKLOG.md')).split('\n');
  const diffLines = backlogBefore.split('\n').filter((l, i) => l !== afterLines[i]);
  assert.deepStrictEqual(diffLines, ['- **Status:** dev_done'], 'Test 13e FAIL: only T-1 Status may change in BACKLOG.md');
  const vres = spawnSync(NODE_BIN, [path.join(SCRIPTS_DIR, 'mavp-validator.js'), REPO], { encoding: 'utf8' });
  assert.strictEqual(r1.status, vres.status, 'Test 13e FAIL: exit code must be the validator exit code');

  // moving T-10 never prints T-2; it prints its own citer T-3
  writeReminder('');
  const r10 = runOut(['T-10', 'qa_passed']);
  assert.ok(!r10.includes('T-2 ('), 'Test 13e FAIL: moving T-10 must never print T-2');
  assert.ok(/T-3 \(planned\)/.test(r10) && r10.includes('(1) Wait for T-10 to land.'), 'Test 13e FAIL: moving T-10 prints its own citer T-3');

  // non-reminder status prints nothing; no matching task prints nothing
  writeReminder('');
  assert.ok(!runOut(['T-1', 'in_progress']).includes('Reminder'), 'Test 13e FAIL: in_progress must print no reminder');
  writeReminder('');
  assert.deepStrictEqual(findOpenTasksCitingId(readUtf8(path.join(REPO, 'BACKLOG.md')), 'T-99'), [], 'Test 13e FAIL: no match -> empty');
  const rQuiet = runOut(['T-3', 'qa_passed']);
  assert.ok(!rQuiet.includes('Reminder'), `Test 13e FAIL: nothing printed when no task matches, got:\n${rQuiet}`);

  // moved task's own Prod prerequisites value
  writeReminder('- **Prod prerequisites:** T-77, db-migration');
  const rp = runOut(['T-1', 'merged']);
  assert.ok(/T-1 Prod prerequisites: T-77, db-migration/.test(rp), `Test 13e FAIL: own Prod prerequisites expected, got:\n${rp}`);
  console.log('Test 13e passed: criteria reminder lists whole-id citers only, read-only, validator exit code');

  // (f) Named mutants (unconditional restore), red then green.
  const origSS = readUtf8(SET_STATUS_PATH);
  const LIB_PATH = path.join(SCRIPTS_DIR, 'mavp-operator-lib.js');
  const origLib = readUtf8(LIB_PATH);
  const mutate = (file, orig, needle, replacement, fn) => {
    assert.ok(orig.includes(needle), `Test 13 mutant setup FAIL: ${needle} not found`);
    try {
      writeUtf8(file, orig.replace(needle, replacement));
      return fn();
    } finally {
      writeUtf8(file, orig);
    }
  };
  // Red 1: inline-only presence test (the pre-T-923 predicate) -> stamp beside sub-bullet.
  const red1 = mutate(SET_STATUS_PATH, origSS,
    'if (readEvidenceNeedsFixRoundsValues(loc.rawBlock).length > 0) return markdown;',
    "if (currentEvidence.includes('needs_fix_rounds:')) return markdown;",
    () => { writeStamp('T-940', 'qa_passed', ['commit: abc1234', SUB]); runSetStatus(['T-940', 'merged'], REPO, env); return evidenceField('T-940'); });
  assert.ok(/needs_fix_rounds:\s*0/.test(red1), 'Test 13 red-1 FAIL: the inline-only predicate must stamp 0 beside the sub-bullet');
  // Red 2: in-place replacement disabled -> a second token is appended.
  const red2 = mutate(SET_STATUS_PATH, origSS, 'if (inPlace.replaced) {', 'if (false) {',
    () => { writeStamp('T-941', 'qa_passed', ['commit: abc1234', SUB]); runSetStatus(['T-941', 'merged', '--needs-fix-rounds', '2'], REPO, env); return evidenceField('T-941'); });
  assert.strictEqual((red2.match(TOKEN_RE) || []).length, 2, 'Test 13 red-2 FAIL: disabled in-place replace must leave two tokens');
  // Red 3: Notes line disabled.
  const red3 = mutate(SET_STATUS_PATH, origSS, 'if (notesValues.length > 0) {', 'if (false) {',
    () => { writeStamp('T-942', 'qa_passed', ['commit: abc1234'], 'needs_fix_rounds: 3'); return stripAnsi(runSetStatus(['T-942', 'merged'], REPO, env).output); });
  assert.strictEqual(red3.split('\n').filter((l) => /Notes/.test(l) && /--needs-fix-rounds/.test(l)).length, 0, 'Test 13 red-3 FAIL: the Notes line must be gone');
  // Red 4: whole-id boundary dropped -> T-1 matches inside T-10.
  const red4 = mutate(LIB_PATH, origLib, '(?![A-Za-z0-9])`);', '`);',
    () => { writeReminder(''); return runOut(['T-1', 'qa_passed']); });
  assert.ok(red4.includes('T-3 ('), 'Test 13 red-4 FAIL: without the boundary T-3 (cites T-10) must wrongly print for T-1');
  assert.strictEqual(readUtf8(SET_STATUS_PATH), origSS, 'Test 13 FAIL: set-status source must be restored');
  assert.strictEqual(readUtf8(LIB_PATH), origLib, 'Test 13 FAIL: lib source must be restored');
  // Green: restored sources pass the same probes.
  writeStamp('T-943', 'qa_passed', ['commit: abc1234', SUB]);
  runSetStatus(['T-943', 'merged'], REPO, env);
  assert.ok(!/needs_fix_rounds:\s*0/.test(evidenceField('T-943')), 'Test 13 green FAIL');
  writeReminder('');
  assert.ok(!runOut(['T-1', 'qa_passed']).includes('T-3 ('), 'Test 13 green FAIL: restored boundary');
  console.log('Test 13f passed: four mutants fail their assertions [red]; restored sources pass [green]');
}

// ---------------------------------------------------------------------------
// Part 14 (T-975) — --commit replaces ONLY a hash-shaped commit declaration.
//   Expected values come from the acceptance contract (the validator's
//   grammar: the key, then 7-40 hex characters at a word boundary), not from
//   a run of the code.
//   (a) unit: prose / one non-hash word / backticked hash / placeholder with
//       its own branch: text kept byte-identical as a prefix, pair appended,
//       `kept` reported, never `replaced`.
//   (b) unit: a real hash is replaced in place and punctuation after the old
//       hash or old branch survives.
//   (c) end-to-end: the four kept cases through --set-status ... merged:
//       one kept line naming the task, no replaced line, needs_fix_rounds
//       stamp after the pair; a second identical run is byte-identical and
//       prints neither line.
//   (d) end-to-end: a real hash is still replaced (replaced line printed,
//       `; QA ok` survives).
//   (e) the validator exits 0 on a kept-prose result in a git fixture where H
//       is reachable and reports no commit_unreachable for a hash that sits
//       inside the kept prose.
//   (f) the grammar is shared: the validator's reader and the writer are built
//       from the lib's one definition.
// ---------------------------------------------------------------------------
{
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: REPO };
  const stripAnsi = (t) => t.replace(/\x1b\[[0-9;]*m/g, '');
  const linesMatching = (out, re) => stripAnsi(out).split('\n').filter((l) => re.test(l));
  const replacedLines = (out) => linesMatching(out, /^Evidence commit replaced:/);
  const keptLines = (out) => linesMatching(out, /^Evidence commit text kept:/);

  gitQuiet(REPO, ['commit', '-q', '--allow-empty', '-m', 'fourth commit']);
  const H = execFileSync('git', ['-C', REPO, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  const OLD_H = REAL_COMMIT_SHORT;
  assert.notStrictEqual(H, OLD_H, 'Test 14 setup FAIL: need two distinct hashes');
  const { mergeCommitEvidenceDetailed } = require('./mavp-operator-lib.js');

  const PROSE = 'commit: merge of worktree-agent-x (aaaaaaa, bbbbbbb, ccccccc) into main; QA: 12/12 pass';
  const WORD = 'commit: see-merge-log';
  const TICKED = 'commit: `deadbee` verified by hand';
  const PENDING = 'QA pass; commit: pending branch: feature-x; notes kept';

  // (a) unit — kept cases.
  // Every case is checked before any assertion fires, so a regression names
  // all the cases it breaks at once, not only the first.
  const keptFailures = [];
  for (const [label, text] of [['prose', PROSE], ['word', WORD], ['backticked', TICKED], ['pending', PENDING]]) {
    const m = mergeCommitEvidenceDetailed(text, 'fc733d0', 'main');
    if (m.evidence !== `${text} commit: fc733d0 branch: main`) keptFailures.push(`${label}: text not kept byte-identical, got: ${m.evidence}`);
    if (m.replaced !== null) keptFailures.push(`${label}: reported as replaced: ${JSON.stringify(m.replaced)}`);
    if (!(m.kept && typeof m.kept.text === 'string')) keptFailures.push(`${label}: kept not reported`);
  }
  assert.deepStrictEqual(keptFailures, [], `Test 14a FAIL: kept cases broken:\n${keptFailures.join('\n')}`);
  const noKey = mergeCommitEvidenceDetailed('QA ok.', 'fc733d0', 'main');
  assert.strictEqual(noKey.kept, null, 'Test 14a FAIL: no key at all is a silent append, not a kept report');
  assert.strictEqual(noKey.evidence, 'QA ok. commit: fc733d0 branch: main', 'Test 14a FAIL: pair appended after text without a key');
  console.log('Test 14a passed: prose, one word, backticked hash and placeholder after the key are kept; pair appended');

  // (b) unit — real hash replaced, punctuation survives.
  const rB1 = mergeCommitEvidenceDetailed('commit: abc1234 branch: feature-x; QA ok', 'fc733d0', 'main');
  assert.strictEqual(rB1.evidence, 'commit: fc733d0 branch: main; QA ok', `Test 14b FAIL: punctuation after old branch must survive, got: ${rB1.evidence}`);
  assert.deepStrictEqual(rB1.replaced, { oldHash: 'abc1234', fragmentCount: 1 }, 'Test 14b FAIL: replacement must be reported');
  const rB2 = mergeCommitEvidenceDetailed('QA ok. commit: abc1234; more', 'fc733d0', 'main');
  assert.strictEqual(rB2.evidence, 'QA ok. commit: fc733d0 branch: main; more', `Test 14b FAIL: punctuation after old hash must survive, got: ${rB2.evidence}`);
  const rB3 = mergeCommitEvidenceDetailed(`${WORD}. then commit: abc1234 branch: main.`, 'fc733d0', 'main');
  assert.strictEqual(rB3.evidence, `${WORD}. then commit: fc733d0 branch: main.`, `Test 14b FAIL: a later real declaration is replaced, the earlier non-hash text kept; got: ${rB3.evidence}`);
  console.log('Test 14b passed: a real hash is replaced in place, punctuation after old hash/branch survives');

  // (c) end-to-end kept cases.
  const keptCases = [
    ['T-990', PROSE],
    ['T-991', WORD],
    ['T-992', TICKED],
    ['T-993', PENDING],
  ];
  for (const [taskId, text] of keptCases) {
    writeFixture(REPO, taskId, 'qa_passed', text);
    const r1 = runSetStatus([taskId, 'merged', '--commit', H, '--branch', 'main'], REPO, env);
    const ev1 = taskStatusEvidence(REPO, taskId);
    assert.strictEqual(ev1, `${text} commit: ${H} branch: main needs_fix_rounds: 0`, `Test 14c (${taskId}) FAIL: expected prefix + pair + stamp, got: ${ev1}`);
    assert.strictEqual(replacedLines(r1.output).length, 0, `Test 14c (${taskId}) FAIL: no replaced line expected, got:\n${r1.output}`);
    const kl = keptLines(r1.output);
    assert.strictEqual(kl.length, 1, `Test 14c (${taskId}) FAIL: exactly one kept line expected, got:\n${r1.output}`);
    assert.ok(kl[0].includes(taskId) && /not a commit hash/.test(kl[0]) && /kept/.test(kl[0]) && /appended/.test(kl[0]), `Test 14c (${taskId}) FAIL: line must name the task and say not-a-hash, kept, appended; got: ${kl[0]}`);
    // second identical run: byte-identical, no replaced line, no kept line.
    const before = readUtf8(path.join(REPO, 'TASK_STATUS.md'));
    const r2 = runSetStatus([taskId, 'merged', '--commit', H, '--branch', 'main'], REPO, env);
    assert.strictEqual(readUtf8(path.join(REPO, 'TASK_STATUS.md')), before, `Test 14c (${taskId}) FAIL: second identical run must leave TASK_STATUS.md byte-identical`);
    assert.strictEqual(replacedLines(r2.output).length, 0, `Test 14c (${taskId}) FAIL: second run printed a replaced line:\n${r2.output}`);
    assert.strictEqual(keptLines(r2.output).length, 0, `Test 14c (${taskId}) FAIL: second run printed a kept line:\n${r2.output}`);
  }
  console.log('Test 14c passed: four kept cases end-to-end — prefix byte-identical, pair + stamp, one kept line, idempotent second run');

  // (d) end-to-end real hash still replaced.
  writeFixture(REPO, 'T-994', 'merged', `commit: ${OLD_H} branch: feature-x; QA ok`);
  const rD = runSetStatus(['T-994', 'merged', '--commit', H, '--branch', 'main'], REPO, env);
  assert.strictEqual(taskStatusEvidence(REPO, 'T-994'), `commit: ${H} branch: main; QA ok`, `Test 14d FAIL: got: ${taskStatusEvidence(REPO, 'T-994')}`);
  const lD = replacedLines(rD.output);
  assert.strictEqual(lD.length, 1, `Test 14d FAIL: one replaced line expected, got:\n${rD.output}`);
  assert.ok(lD[0].includes('T-994') && lD[0].includes(OLD_H) && lD[0].includes(H), `Test 14d FAIL: line must name task, old and new hash, got: ${lD[0]}`);
  assert.strictEqual(keptLines(rD.output).length, 0, `Test 14d FAIL: no kept line expected, got:\n${rD.output}`);
  console.log(`Test 14d passed: a real hash is replaced in place — "${lD[0]}"`);

  // (e) validator on the kept-prose result: exit 0, no commit_unreachable.
  writeFixture(REPO, 'T-995', 'qa_passed', `commit: merge of worktree-agent-x (${OLD_H}, deadbee, ${H}) into main; QA: 12/12 pass`);
  runSetStatus(['T-995', 'merged', '--commit', H, '--branch', 'main'], REPO, env);
  assert.ok(taskStatusEvidence(REPO, 'T-995').startsWith('commit: merge of worktree-agent-x (') , 'Test 14e setup FAIL: prose must be kept');
  const vres = spawnSync(NODE_BIN, [path.join(SCRIPTS_DIR, 'mavp-validator.js'), REPO], { encoding: 'utf8', env });
  const vout = `${vres.stdout || ''}${vres.stderr || ''}`;
  assert.strictEqual(vres.status, 0, `Test 14e FAIL: validator must exit 0, got ${vres.status}:\n${vout}`);
  assert.ok(!/commit_unreachable|not reachable from any local ref/.test(vout), `Test 14e FAIL: no commit_unreachable expected for a hash inside kept prose, got:\n${vout}`);
  console.log('Test 14e passed: validator exit 0, no commit_unreachable for hashes inside the kept prose');

  // (f) the reader and the writer share one grammar definition.
  const libMod = require('./mavp-operator-lib.js');
  assert.strictEqual(typeof libMod.COMMIT_HASH_SOURCE, 'string', 'Test 14f FAIL: lib must export the shared hash source');
  assert.ok(libMod.buildCommitEntryPattern('gi').source.includes(libMod.COMMIT_HASH_SOURCE), 'Test 14f FAIL: the entry pattern must be built from the shared source');
  assert.ok(/buildCommitEntryPattern\(/.test(readUtf8(path.join(SCRIPTS_DIR, 'mavp-validator.js'))), 'Test 14f FAIL: the validator reader must build its pattern from the lib');
  const validatorSrc = readUtf8(path.join(SCRIPTS_DIR, 'mavp-validator.js'));
  assert.ok(!/\[0-9a-f\]\{7,40\}\)\\b\(\?:\\s\*\\\(/.test(validatorSrc), 'Test 14f FAIL: the validator must not hand-write its own entry pattern');
  const { extractCommitEntriesFromEvidence } = require('./mavp-validator.js');
  assert.deepStrictEqual(extractCommitEntriesFromEvidence('commit: merge of x (aaaaaaa) commit: abc1234 (repo-a)').map((e) => e.hash), ['abc1234'], 'Test 14f FAIL: the reader must skip the prose key and read the hash-shaped one');
  console.log('Test 14f passed: reader and writer share the lib definition');
}

// T-976 — exit code after a successful write. Expected values come from the
// contract: exit 0 when the validator reports healthy or drifting (the Updated
// line and the drifting line still printed), 2 when it reports repair required,
// 1 only for a refusal with nothing written.
{
  const mkRoot = (name, t2Evidence, activeSlices) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `t976-${name}-`));
    writeUtf8(path.join(root, 'BACKLOG.md'), `# Backlog

## Active Wave

### T-001 — First task
- **Status:** planned
- **Owner role:** developer
- **Verification type:** artifact
- **Repo:** fixture

### T-002 — Second task
- **Status:** merged
- **Owner role:** developer
- **Verification type:** artifact
- **Repo:** fixture
`);
    writeUtf8(path.join(root, 'TASK_STATUS.md'), `# Task Status

## Active tasks

### T-001 — First task
- **Status:** planned
- **Owner role:** developer
- **Verification type:** artifact
- **Evidence:** none yet

### T-002 — Second task
- **Status:** merged
- **Owner role:** developer
- **Verification type:** artifact
- **Evidence:** ${t2Evidence}
`);
    writeUtf8(path.join(root, 'PROCESS_STATE.json'), JSON.stringify({
      initiative: 'fixture', stage: 'execution', wave: 1, wave_status: 'execution', active_slices: activeSlices,
      next_action: 'noop', blocker: null, stage_owner: 'main_agent', last_task_id: 2, last_updated: '2026-01-01',
    }, null, 2) + '\n');
    return root;
  };
  const envFor = (root) => ({ ...process.env, MAVERICKS_PROJECT_ROOT: root });

  const drift = mkRoot('drift', 'artifact: done', ['T-099']);
  const rDrift = runSetStatus(['T-001', 'in_progress'], drift, envFor(drift));
  assert.strictEqual(rDrift.status, 0, `Test 15a FAIL: --set-status on a drifting fixture must exit 0, got ${rDrift.status}:\n${rDrift.output}`);
  assert.ok(/Updated \(1\): T-001/.test(rDrift.output), `Test 15a FAIL: expected the Updated line, got:\n${rDrift.output}`);
  assert.ok(/Validator: drifting \(exit 1\)/.test(rDrift.output), `Test 15a FAIL: the drifting line must still be printed, got:\n${rDrift.output}`);
  console.log('Test 15a passed: --set-status on a drifting fixture exits 0 with the Updated line and the drifting line');

  const repair = mkRoot('repair', 'none yet', []);
  const rRepair = runSetStatus(['T-001', 'in_progress'], repair, envFor(repair));
  assert.strictEqual(rRepair.status, 2, `Test 15b FAIL: a write that leaves the validator at repair required must exit 2, got ${rRepair.status}:\n${rRepair.output}`);
  console.log('Test 15b passed: repair-required fixture exits 2');

  const refuse = mkRoot('refuse', 'artifact: done', ['T-099']);
  const beforeBacklog = readUtf8(path.join(refuse, 'BACKLOG.md'));
  const beforeTaskStatus = readUtf8(path.join(refuse, 'TASK_STATUS.md'));
  const rRefuse = runSetStatus(['T-001', 'merged'], refuse, envFor(refuse));
  assert.strictEqual(rRefuse.status, 1, `Test 15c FAIL: the merged-evidence refusal must exit 1, got ${rRefuse.status}:\n${rRefuse.output}`);
  assert.strictEqual(readUtf8(path.join(refuse, 'BACKLOG.md')), beforeBacklog, 'Test 15c FAIL: BACKLOG.md changed on a refusal');
  assert.strictEqual(readUtf8(path.join(refuse, 'TASK_STATUS.md')), beforeTaskStatus, 'Test 15c FAIL: TASK_STATUS.md changed on a refusal');
  console.log('Test 15c passed: merged-evidence refusal exits 1 with BACKLOG.md and TASK_STATUS.md byte-identical');

  for (const r of [drift, repair, refuse]) fs.rmSync(r, { recursive: true, force: true });
}

fs.rmSync(REPO, { recursive: true, force: true });

console.log('\nAll T-446 / T-608 / T-774 / T-779 / T-908 / T-923 / T-975 / T-976 assertions passed.');
