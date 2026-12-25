'use strict';
// Regression test: T-559 — operator worktree hygiene: classification report
// (`--worktree-report`) + guarded prune (`--prune-worktrees`).
//
// Core claim under test: classification MUST use PATCH-EQUIVALENCE (`git
// cherry`), not raw reachability (`merge-base --is-ancestor` /
// `branch --merged`) — this project integrates by cherry-pick, so a
// worktree tip is unreachable from main by construction even after its work
// is fully, correctly integrated. Test 1 below both classifies the fixture
// AND proves, independently, that the "clean-and-integrated" worktree's tip
// really is unreachable from main by raw ancestry — the only way
// classifyWorktrees() could still call it clean-and-integrated is via
// patch-equivalence.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const {
  classifyWorktrees,
  findMergeAhead,
  formatWorktreeHygieneAdvisory,
  formatWorktreePruneSuggestion,
  formatRecentWorktreeWork,
  getPatchEquivalenceStatus,
  listRecentWorktreeWork,
  UnresolvableMainRefError,
  WORKTREE_PRUNE_MTIME_THRESHOLD_MS,
} = require('./mavp-operator-lib.js');
const { buildWorktreeHygieneAdvisory, buildRecentWorktreeWorkBlock } = require('./mavp-operator-close-session.js');

const PRUNE_SCRIPT = path.join(__dirname, 'mavp-operator-prune-worktrees.js');
const CLOSE_SESSION_SCRIPT = path.join(__dirname, 'mavp-operator-close-session.js');
const WORKTREE_REPORT_SCRIPT = path.join(__dirname, 'mavp-operator-worktree-report.js');

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

/**
 * Build a repo at <tmp>/main with three linked worktrees under
 * <tmp>/main/.claude/worktrees/ — one of each class the classifier defines:
 *   agent-dirty        — uncommitted changes present
 *   agent-unintegrated — a committed commit that was NEVER integrated
 *   agent-integrated    — clean, and its commit IS patch-equivalent to a
 *                         commit already cherry-picked onto main (so its
 *                         tip stays unreachable from main by construction,
 *                         exactly like a real integrated agent worktree)
 * Also seeds minimal BACKLOG.md/TASK_STATUS.md/PROCESS_STATE.json so the
 * same fixture can drive a real `--close-session` CLI run.
 */
function makeWorktreeFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t559-fixture-'));
  const mainDir = path.join(tmp, 'main');
  fs.mkdirSync(mainDir);
  git(['init', '-q', '-b', 'main'], mainDir);
  git(['config', 'user.email', 'demo@example.invalid'], mainDir);
  git(['config', 'user.name', 'Fixture User'], mainDir);
  fs.writeFileSync(path.join(mainDir, 'base.txt'), 'base\n');
  git(['add', '-A'], mainDir);
  git(['commit', '-q', '-m', 'initial'], mainDir);

  fs.writeFileSync(
    path.join(mainDir, 'BACKLOG.md'),
    ['# Backlog', '', '## Active Wave — Wave 1', '', 'Nothing scheduled.', ''].join('\n')
  );
  fs.writeFileSync(
    path.join(mainDir, 'TASK_STATUS.md'),
    ['# Task Status', '', '## Active tasks', '', '## Recently completed tasks', ''].join('\n')
  );
  fs.writeFileSync(
    path.join(mainDir, 'PROCESS_STATE.json'),
    JSON.stringify(
      {
        initiative: 'fixture',
        stage: 'execution',
        wave: 1,
        wave_status: 'execution',
        wave_goal: 'fixture wave goal',
        parked_waves: [],
        active_slices: [],
        next_action: null,
        blocker: null,
        stage_owner: 'main_agent',
        last_task_id: 1,
        last_updated: '2020-01-01',
        deploy_contours: 0,
        wave_summary: null,
        rechecks: [],
      },
      null,
      2
    ) + '\n'
  );
  git(['add', '-A'], mainDir);
  git(['commit', '-q', '-m', 'fixture: state artifacts'], mainDir);

  const worktreesDir = path.join(mainDir, '.claude', 'worktrees');
  fs.mkdirSync(worktreesDir, { recursive: true });

  const dirtyDir = path.join(worktreesDir, 'agent-dirty');
  git(['worktree', 'add', '-q', '-b', 'worktree-agent-dirty', dirtyDir], mainDir);
  fs.appendFileSync(path.join(dirtyDir, 'base.txt'), 'dirty change\n');

  const unintegratedDir = path.join(worktreesDir, 'agent-unintegrated');
  git(['worktree', 'add', '-q', '-b', 'worktree-agent-unintegrated', unintegratedDir], mainDir);
  fs.writeFileSync(path.join(unintegratedDir, 'never-integrated.txt'), 'unintegrated work\n');
  git(['add', '-A'], unintegratedDir);
  git(['commit', '-q', '-m', 'unintegrated work'], unintegratedDir);

  const integratedDir = path.join(worktreesDir, 'agent-integrated');
  git(['worktree', 'add', '-q', '-b', 'worktree-agent-integrated', integratedDir], mainDir);
  fs.writeFileSync(path.join(integratedDir, 'integrated-work.txt'), 'work to cherry-pick\n');
  git(['add', '-A'], integratedDir);
  git(['commit', '-q', '-m', 'work to be cherry-picked'], integratedDir);
  const integratedHash = git(['rev-parse', 'HEAD'], integratedDir).trim();

  // Advance main with unrelated work BEFORE cherry-picking, so the
  // cherry-pick cannot silently fast-forward (git's cherry-pick reuses the
  // exact same commit object — same hash — when HEAD already equals the
  // cherry-picked commit's parent, which would defeat this fixture's whole
  // point). This mirrors the real pattern: other work lands on main between
  // when an agent's worktree branches and when its work is integrated.
  fs.writeFileSync(path.join(mainDir, 'main-progress.txt'), 'unrelated main-only progress\n');
  // NOT `git add -A` here — the worktree directories already exist under
  // .claude/worktrees/ at this point, and -A would sweep them in as
  // (harmless but noisy) embedded-repository gitlinks. Add only the file
  // this step actually intends to commit.
  git(['add', 'main-progress.txt'], mainDir);
  git(['commit', '-q', '-m', 'unrelated main progress'], mainDir);

  // Integration in this project happens by cherry-pick, deliberately never a
  // merge/rebase — so the worktree tip stays unreachable from main even
  // though the content is fully integrated. Because main advanced above,
  // this cherry-pick creates a genuinely NEW commit (different hash from
  // integratedHash) — exactly the scenario raw reachability gets wrong and
  // patch-equivalence gets right.
  git(['cherry-pick', integratedHash], mainDir);

  return { tmp, mainDir, dirtyDir, unintegratedDir, integratedDir };
}

function cleanup(...dirs) {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * Age a worktree directory's mtime past WORKTREE_PRUNE_MTIME_THRESHOLD_MS so
 * a clean-and-integrated entry classifies as genuinely `prunable` under the
 * REAL (default, unoverridden) mtime safety window — as opposed to Test 2's
 * approach of overriding `mtimeThresholdMs` down to 0. T-710's live
 * close-session assertions specifically want the real threshold exercised
 * via `fs.utimesSync`, following the existing fixture-aging approach used
 * elsewhere in this file.
 */
function ageWorktreeDirectory(dirPath) {
  const past = new Date(Date.now() - (WORKTREE_PRUNE_MTIME_THRESHOLD_MS + 60 * 1000));
  fs.utimesSync(dirPath, past, past);
}

function runPruneCli(mainDir, argv) {
  return spawnSync(process.execPath, [PRUNE_SCRIPT, ...argv], {
    cwd: mainDir,
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: mainDir },
    encoding: 'utf8',
  });
}

function runCloseSessionCli(mainDir, argv) {
  return spawnSync(process.execPath, [CLOSE_SESSION_SCRIPT, ...argv], {
    cwd: mainDir,
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: mainDir, MAVERICKS_SCRIPTS: __dirname },
    input: '',
    encoding: 'utf8',
  });
}

function runWorktreeReportCli(mainDir, argv) {
  return spawnSync(process.execPath, [WORKTREE_REPORT_SCRIPT, ...argv], {
    cwd: mainDir,
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: mainDir },
    encoding: 'utf8',
  });
}

/**
 * T-633: a fixture whose OWN `git init` is deliberately pinned to `master`
 * (never left to the host default — this is a pin, same as the `main` pin
 * everywhere else in this file, just the other branch name), specifically to
 * exercise `classifyWorktrees()`'s default `mainRef: 'main'` against a repo
 * where `'main'` genuinely does not resolve. One clean, genuinely
 * cherry-pick-integrated worktree — enough to prove `--main-ref master`
 * classifies it correctly once the right ref is named, while the default
 * invocation must refuse before classifying anything.
 */
function makeMasterDefaultWorktreeFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t633-master-fixture-'));
  const mainDir = path.join(tmp, 'main');
  fs.mkdirSync(mainDir);
  git(['init', '-q', '-b', 'master'], mainDir);
  git(['config', 'user.email', 'demo@example.invalid'], mainDir);
  git(['config', 'user.name', 'Fixture User'], mainDir);
  fs.writeFileSync(path.join(mainDir, 'base.txt'), 'base\n');
  git(['add', '-A'], mainDir);
  git(['commit', '-q', '-m', 'initial'], mainDir);

  fs.writeFileSync(
    path.join(mainDir, 'BACKLOG.md'),
    ['# Backlog', '', '## Active Wave — Wave 1', '', 'Nothing scheduled.', ''].join('\n')
  );
  fs.writeFileSync(
    path.join(mainDir, 'TASK_STATUS.md'),
    ['# Task Status', '', '## Active tasks', '', '## Recently completed tasks', ''].join('\n')
  );
  fs.writeFileSync(
    path.join(mainDir, 'PROCESS_STATE.json'),
    JSON.stringify(
      {
        initiative: 'fixture',
        stage: 'execution',
        wave: 1,
        wave_status: 'execution',
        wave_goal: 'fixture wave goal',
        parked_waves: [],
        active_slices: [],
        next_action: null,
        blocker: null,
        stage_owner: 'main_agent',
        last_task_id: 1,
        last_updated: '2020-01-01',
        deploy_contours: 0,
        wave_summary: null,
        rechecks: [],
      },
      null,
      2
    ) + '\n'
  );
  git(['add', '-A'], mainDir);
  git(['commit', '-q', '-m', 'fixture: state artifacts'], mainDir);

  const worktreesDir = path.join(mainDir, '.claude', 'worktrees');
  fs.mkdirSync(worktreesDir, { recursive: true });

  const integratedDir = path.join(worktreesDir, 'agent-integrated');
  git(['worktree', 'add', '-q', '-b', 'worktree-agent-integrated', integratedDir], mainDir);
  fs.writeFileSync(path.join(integratedDir, 'integrated-work.txt'), 'work to cherry-pick\n');
  git(['add', '-A'], integratedDir);
  git(['commit', '-q', '-m', 'work to be cherry-picked'], integratedDir);
  const integratedHash = git(['rev-parse', 'HEAD'], integratedDir).trim();

  fs.writeFileSync(path.join(mainDir, 'main-progress.txt'), 'unrelated main-only progress\n');
  git(['add', 'main-progress.txt'], mainDir);
  git(['commit', '-q', '-m', 'unrelated main progress'], mainDir);

  git(['cherry-pick', integratedHash], mainDir);

  return { tmp, mainDir, integratedDir };
}

// ---------------------------------------------------------------------------
// Test 1 — classifyWorktrees() classifies each of the three worktrees into
// exactly the right class, via patch-equivalence, not raw reachability.
// ---------------------------------------------------------------------------
{
  const fx = makeWorktreeFixture();
  const entries = classifyWorktrees(fx.mainDir, { mainRef: 'main' });
  const byBranch = Object.fromEntries(entries.map((e) => [e.branch, e]));

  assert.strictEqual(entries.length, 3, `Test 1 FAIL: expected 3 linked worktrees, got ${entries.length}`);
  assert.strictEqual(
    byBranch['worktree-agent-dirty'].classification,
    'dirty',
    'Test 1 FAIL: dirty worktree misclassified'
  );
  assert.strictEqual(
    byBranch['worktree-agent-unintegrated'].classification,
    'unintegrated',
    'Test 1 FAIL: unintegrated worktree misclassified'
  );
  assert.strictEqual(
    byBranch['worktree-agent-integrated'].classification,
    'clean-and-integrated',
    'Test 1 FAIL: clean-and-integrated worktree misclassified — this is the exact case raw ' +
      'reachability gets WRONG (a cherry-picked commit is unreachable from main by construction)'
  );

  // Prove the fixture invariant: the integrated worktree's tip is NOT a raw
  // ancestor of main. If it WERE an ancestor, a naive reachability check
  // would happen to get this case right too, and the test would prove
  // nothing about patch-equivalence specifically.
  const isAncestor = spawnSync(
    'git',
    ['merge-base', '--is-ancestor', 'worktree-agent-integrated', 'main'],
    { cwd: fx.mainDir }
  );
  assert.notStrictEqual(
    isAncestor.status,
    0,
    'Test 1 FAIL: fixture invariant broken — the integrated worktree tip must NOT be a raw ' +
      'ancestor of main (that is the whole point of this fixture)'
  );

  console.log(
    'Test 1 passed: classifyWorktrees() correctly classifies dirty/unintegrated/clean-and-integrated ' +
      'via patch-equivalence, in a fixture where raw reachability would misclassify the integrated worktree.'
  );
  cleanup(fx.tmp);
}

// ---------------------------------------------------------------------------
// Test 2 — mtime safety condition: a freshly-created clean-and-integrated
// worktree is NOT prunable (protects a just-spawned live agent's still-clean
// worktree); it becomes prunable once the mtime threshold is overridden down
// to 0 (simulating an aged worktree).
// ---------------------------------------------------------------------------
{
  const fx = makeWorktreeFixture();

  const freshEntries = classifyWorktrees(fx.mainDir, { mainRef: 'main' });
  const freshIntegrated = freshEntries.find((e) => e.branch === 'worktree-agent-integrated');
  assert.strictEqual(
    freshIntegrated.classification,
    'clean-and-integrated',
    'Test 2 FAIL: expected clean-and-integrated classification'
  );
  assert.strictEqual(
    freshIntegrated.prunable,
    false,
    'Test 2 FAIL: a freshly-created worktree must NOT be prunable by default (mtime safety window)'
  );

  const agedEntries = classifyWorktrees(fx.mainDir, { mainRef: 'main', mtimeThresholdMs: 0 });
  const agedIntegrated = agedEntries.find((e) => e.branch === 'worktree-agent-integrated');
  assert.strictEqual(
    agedIntegrated.prunable,
    true,
    'Test 2 FAIL: with mtimeThresholdMs overridden to 0, the clean-and-integrated worktree should become prunable'
  );
  const agedDirty = agedEntries.find((e) => e.branch === 'worktree-agent-dirty');
  const agedUnintegrated = agedEntries.find((e) => e.branch === 'worktree-agent-unintegrated');
  assert.strictEqual(agedDirty.prunable, false, 'Test 2 FAIL: dirty worktree must never be prunable regardless of mtime');
  assert.strictEqual(
    agedUnintegrated.prunable,
    false,
    'Test 2 FAIL: unintegrated worktree must never be prunable regardless of mtime'
  );

  console.log(
    'Test 2 passed: mtime safety condition withholds pruning for a fresh worktree, and only the ' +
      'clean-and-integrated class becomes prunable once the safety window is overridden.'
  );
  cleanup(fx.tmp);
}

// ---------------------------------------------------------------------------
// Test 3 (mutant-killer) — a real `--prune-worktrees --yes` run removes ONLY
// the clean-and-integrated worktree; the dirty and unintegrated worktrees
// both survive.
// ---------------------------------------------------------------------------
{
  const fx = makeWorktreeFixture();

  const dryRun = runPruneCli(fx.mainDir, ['--mtime-threshold', '0']);
  assert.strictEqual(dryRun.status, 0, `Test 3 FAIL: dry-run should exit 0 (stdout: ${dryRun.stdout}\nstderr: ${dryRun.stderr})`);
  assert.ok(/DRY RUN/.test(dryRun.stdout), `Test 3 FAIL: expected a DRY RUN banner (stdout: ${dryRun.stdout})`);
  assert.ok(fs.existsSync(fx.integratedDir), 'Test 3 FAIL: dry-run must not remove anything');

  const realRun = runPruneCli(fx.mainDir, ['--yes', '--mtime-threshold', '0']);
  assert.strictEqual(
    realRun.status,
    0,
    `Test 3 FAIL: real prune run should exit 0 (stdout: ${realRun.stdout}\nstderr: ${realRun.stderr})`
  );

  // The clean-and-integrated worktree is gone (directory AND branch).
  assert.ok(!fs.existsSync(fx.integratedDir), 'Test 3 FAIL: clean-and-integrated worktree directory should be removed');
  const branchList = git(['branch', '--list', 'worktree-agent-integrated'], fx.mainDir).trim();
  assert.strictEqual(branchList, '', 'Test 3 FAIL: clean-and-integrated worktree branch should be deleted');

  // Mutant-killer assertion: the dirty and unintegrated worktrees BOTH
  // survive the prune run untouched.
  assert.ok(fs.existsSync(fx.dirtyDir), 'Test 3 FAIL (mutant-killer): dirty worktree must survive the prune run');
  assert.ok(
    fs.existsSync(fx.unintegratedDir),
    'Test 3 FAIL (mutant-killer): unintegrated worktree must survive the prune run'
  );
  const dirtyBranchList = git(['branch', '--list', 'worktree-agent-dirty'], fx.mainDir).trim();
  const unintegratedBranchList = git(['branch', '--list', 'worktree-agent-unintegrated'], fx.mainDir).trim();
  assert.ok(dirtyBranchList.includes('worktree-agent-dirty'), 'Test 3 FAIL (mutant-killer): dirty branch must survive');
  assert.ok(
    unintegratedBranchList.includes('worktree-agent-unintegrated'),
    'Test 3 FAIL (mutant-killer): unintegrated branch must survive'
  );

  const worktreeListAfter = git(['worktree', 'list'], fx.mainDir);
  assert.ok(worktreeListAfter.includes('agent-dirty'), 'Test 3 FAIL: git worktree list must still show agent-dirty');
  assert.ok(
    worktreeListAfter.includes('agent-unintegrated'),
    'Test 3 FAIL: git worktree list must still show agent-unintegrated'
  );
  assert.ok(
    !worktreeListAfter.includes('agent-integrated'),
    'Test 3 FAIL: git worktree list must no longer show agent-integrated'
  );

  console.log(
    'Test 3 passed (mutant-killer): --prune-worktrees --yes removed ONLY the clean-and-integrated ' +
      'worktree; the dirty and unintegrated worktrees both survived the run.'
  );
  cleanup(fx.tmp);
}

// ---------------------------------------------------------------------------
// Test 4 — buildWorktreeHygieneAdvisory() returns null when
// `.claude/worktrees` is absent/empty, and the correct one-line summary
// (shared formatWorktreeHygieneAdvisory() implementation) when populated.
// ---------------------------------------------------------------------------
{
  const emptyRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t559-empty-'));
  git(['init', '-q', '-b', 'main'], emptyRepo);
  const noWorktreesAdvisory = buildWorktreeHygieneAdvisory(emptyRepo);
  assert.strictEqual(
    noWorktreesAdvisory,
    null,
    'Test 4 FAIL: advisory must be null when .claude/worktrees does not exist'
  );
  cleanup(emptyRepo);

  const fx = makeWorktreeFixture();
  const advisory = buildWorktreeHygieneAdvisory(fx.mainDir);
  assert.ok(advisory, 'Test 4 FAIL: advisory should be non-null when .claude/worktrees is populated');
  assert.ok(/^Worktree hygiene: 3 agent worktree\(s\)/.test(advisory), `Test 4 FAIL: unexpected advisory text: ${advisory}`);
  assert.ok(/1 dirty/.test(advisory), `Test 4 FAIL: expected "1 dirty" in advisory: ${advisory}`);
  assert.ok(/1 unintegrated/.test(advisory), `Test 4 FAIL: expected "1 unintegrated" in advisory: ${advisory}`);
  assert.ok(
    /1 clean-and-integrated/.test(advisory),
    `Test 4 FAIL: expected "1 clean-and-integrated" in advisory: ${advisory}`
  );
  assert.strictEqual(
    advisory,
    formatWorktreeHygieneAdvisory(classifyWorktrees(fx.mainDir)),
    'Test 4 FAIL: buildWorktreeHygieneAdvisory() must delegate to the shared formatWorktreeHygieneAdvisory() implementation'
  );

  // T-710: on this all-fresh fixture, none of the three worktrees is
  // prunable (the clean-and-integrated one is too recently created), so the
  // composed advisory must still equal ONLY the shared counts line — no
  // suggestion line appended. Confirms the no-suggestion case is untouched
  // by the composition added in this task.
  assert.strictEqual(
    advisory.split('\n').length,
    1,
    `Test 4 FAIL: an all-fresh fixture must produce a single-line advisory (no suggestion line): ${advisory}`
  );

  cleanup(fx.tmp);

  // T-710: extend the delegation invariant to the COMPOSED case — age the
  // clean-and-integrated worktree past the real mtime safety window so it
  // becomes genuinely prunable, then assert line 1 equals the shared counts
  // formatter and line 2 equals formatWorktreePruneSuggestion(entries).
  const fx2 = makeWorktreeFixture();
  ageWorktreeDirectory(fx2.integratedDir);
  const entries2 = classifyWorktrees(fx2.mainDir);
  const advisory2 = buildWorktreeHygieneAdvisory(fx2.mainDir);
  const lines2 = advisory2.split('\n');
  assert.strictEqual(
    lines2.length,
    2,
    `Test 4 FAIL: an aged-prunable fixture must produce a two-line composed advisory: ${advisory2}`
  );
  assert.strictEqual(
    lines2[0],
    formatWorktreeHygieneAdvisory(entries2),
    'Test 4 FAIL: composed advisory line 1 must equal the shared counts formatter, byte-for-byte'
  );
  assert.strictEqual(
    lines2[1],
    formatWorktreePruneSuggestion(entries2),
    'Test 4 FAIL: composed advisory line 2 must equal formatWorktreePruneSuggestion(entries), byte-for-byte'
  );

  console.log(
    'Test 4 passed: buildWorktreeHygieneAdvisory() degrades to null when absent/empty, matches the shared ' +
      'formatter (single line) when no worktree is prunable, and composes counts+suggestion (two lines, each ' +
      "matching the shared formatters byte-for-byte) once a worktree is genuinely prunable."
  );
  cleanup(fx2.tmp);
}

// ---------------------------------------------------------------------------
// Test 5 — a real `--close-session --non-interactive` run prints the
// worktree-hygiene advisory line and NEVER prunes anything.
// ---------------------------------------------------------------------------
{
  const fx = makeWorktreeFixture();

  const result = runCloseSessionCli(fx.mainDir, ['--non-interactive']);
  assert.ok(
    /Worktree hygiene: 3 agent worktree\(s\) — 1 dirty, 1 unintegrated, 1 clean-and-integrated/.test(result.stdout),
    `Test 5 FAIL: expected the worktree-hygiene advisory line in close-session output (stdout: ${result.stdout}\nstderr: ${result.stderr})`
  );

  // close-session must NEVER prune — all three worktrees still exist.
  assert.ok(fs.existsSync(fx.dirtyDir), 'Test 5 FAIL: close-session must never remove the dirty worktree');
  assert.ok(fs.existsSync(fx.unintegratedDir), 'Test 5 FAIL: close-session must never remove the unintegrated worktree');
  assert.ok(
    fs.existsSync(fx.integratedDir),
    'Test 5 FAIL: close-session must never remove the clean-and-integrated worktree either — it is advisory-only'
  );

  console.log(
    'Test 5 passed: --close-session --non-interactive prints the worktree-hygiene advisory line and prunes nothing.'
  );
  cleanup(fx.tmp);
}

// ---------------------------------------------------------------------------
// Test 6 (T-633) — an unresolvable mainRef throws UnresolvableMainRefError
// BEFORE any per-worktree work, on a repo that otherwise classifies fine.
// ---------------------------------------------------------------------------
{
  const fx = makeWorktreeFixture();

  assert.throws(
    () => classifyWorktrees(fx.mainDir, { mainRef: 'totally-bogus-ref-does-not-exist' }),
    UnresolvableMainRefError,
    'Test 6 FAIL: classifyWorktrees() must throw UnresolvableMainRefError for an unresolvable mainRef'
  );
  try {
    classifyWorktrees(fx.mainDir, { mainRef: 'totally-bogus-ref-does-not-exist' });
    assert.fail('Test 6 FAIL: expected classifyWorktrees() to throw');
  } catch (err) {
    assert.ok(err instanceof UnresolvableMainRefError, 'Test 6 FAIL: wrong error type');
    assert.strictEqual(err.code, 'UNRESOLVABLE_MAIN_REF', 'Test 6 FAIL: wrong error code');
    assert.strictEqual(
      err.mainRef,
      'totally-bogus-ref-does-not-exist',
      'Test 6 FAIL: error must carry the offending ref'
    );
  }

  // The same repo classifies correctly with a resolvable mainRef — the throw
  // above is specific to the bad ref, not a fixture problem.
  const entries = classifyWorktrees(fx.mainDir, { mainRef: 'main' });
  assert.strictEqual(entries.length, 3, 'Test 6 FAIL: fixture should still classify normally with a valid mainRef');

  console.log(
    'Test 6 passed: classifyWorktrees() throws UnresolvableMainRefError for an unresolvable mainRef, ' +
      'naming the offending ref, while a valid mainRef on the same repo still classifies normally.'
  );
  cleanup(fx.tmp);
}

// ---------------------------------------------------------------------------
// Test 7 (T-633, mutant-killer for the caller-vs-per-entry distinction) — the
// per-worktree getPatchEquivalenceStatus() 'unknown' fallback for an
// individually broken worktree (missing commit object) is preserved
// byte-for-byte: classifyWorktrees() does NOT throw, and the broken entry's
// patchStatus is 'unknown' with classification 'unintegrated' — the same
// conservative fallback as before this task, on a mainRef that resolves fine.
// ---------------------------------------------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t633-broken-object-'));
  const mainDir = path.join(tmp, 'main');
  fs.mkdirSync(mainDir);
  git(['init', '-q', '-b', 'main'], mainDir);
  git(['config', 'user.email', 'demo@example.invalid'], mainDir);
  git(['config', 'user.name', 'Fixture User'], mainDir);
  fs.writeFileSync(path.join(mainDir, 'base.txt'), 'base\n');
  git(['add', '-A'], mainDir);
  git(['commit', '-q', '-m', 'initial'], mainDir);

  const worktreesDir = path.join(mainDir, '.claude', 'worktrees');
  fs.mkdirSync(worktreesDir, { recursive: true });

  const brokenDir = path.join(worktreesDir, 'agent-broken');
  git(['worktree', 'add', '-q', '-b', 'worktree-agent-broken', brokenDir], mainDir);
  fs.writeFileSync(path.join(brokenDir, 'broken-work.txt'), 'broken work\n');
  git(['add', '-A'], brokenDir);
  git(['commit', '-q', '-m', 'broken worktree commit'], brokenDir);
  const brokenHash = git(['rev-parse', 'HEAD'], brokenDir).trim();

  // Directly confirm getPatchEquivalenceStatus()'s own documented fallback
  // for a git failure (here: a ref lookup against a deliberately bogus ref)
  // still returns 'unknown', unchanged by this task.
  assert.strictEqual(
    getPatchEquivalenceStatus(mainDir, 'main', 'this-ref-does-not-exist'),
    'unknown',
    'Test 7 FAIL: getPatchEquivalenceStatus() must still return \'unknown\' on a git failure'
  );

  // Now break the worktree for real: delete the loose object backing its own
  // HEAD commit, simulating exactly the "broken worktree, missing object"
  // case this task's brief calls out as the fallback that must be preserved.
  const objPath = path.join(mainDir, '.git', 'objects', brokenHash.slice(0, 2), brokenHash.slice(2));
  assert.ok(fs.existsSync(objPath), 'Test 7 FAIL: fixture invariant — the loose object must exist before deletion');
  fs.unlinkSync(objPath);

  let entries;
  assert.doesNotThrow(
    () => {
      entries = classifyWorktrees(mainDir, { mainRef: 'main' });
    },
    'Test 7 FAIL: classifyWorktrees() must NOT throw for a single broken worktree when mainRef itself resolves fine'
  );
  assert.strictEqual(entries.length, 1, 'Test 7 FAIL: expected exactly one linked worktree');
  assert.strictEqual(
    entries[0].patchStatus,
    'unknown',
    'Test 7 FAIL: the broken worktree\'s patchStatus must fall back to \'unknown\''
  );
  assert.strictEqual(
    entries[0].classification,
    'unintegrated',
    'Test 7 FAIL: the broken worktree must conservatively classify as \'unintegrated\', never \'clean-and-integrated\''
  );

  console.log(
    'Test 7 passed: the per-entry unknown-to-unintegrated conservative fallback for an individually ' +
      'broken worktree (missing commit object) is preserved — classifyWorktrees() does not throw, and ' +
      'only that entry degrades, while a resolvable mainRef never triggers the caller-level refusal.'
  );
  cleanup(tmp);
}

// ---------------------------------------------------------------------------
// Test 8 (T-633) — on a fixture whose OWN git init is pinned to `master`
// (never the host default), the default `--worktree-report` invocation
// (implicit mainRef 'main', which does not exist here) exits non-zero,
// names 'main', and points at --main-ref — BEFORE printing any per-worktree
// classification.
// ---------------------------------------------------------------------------
{
  const fx = makeMasterDefaultWorktreeFixture();

  const result = runWorktreeReportCli(fx.mainDir, []);
  assert.notStrictEqual(
    result.status,
    0,
    `Test 8 FAIL: default-ref --worktree-report must exit non-zero on a master-default repo (stdout: ${result.stdout}\nstderr: ${result.stderr})`
  );
  assert.ok(
    /mainRef 'main'/.test(result.stderr),
    `Test 8 FAIL: expected the refusal to name 'main' (stderr: ${result.stderr})`
  );
  assert.ok(
    /--main-ref/.test(result.stderr),
    `Test 8 FAIL: expected the refusal to point at --main-ref (stderr: ${result.stderr})`
  );
  assert.strictEqual(
    result.stdout,
    '',
    `Test 8 FAIL: no per-worktree classification may print before the refusal (stdout: ${result.stdout})`
  );

  console.log(
    'Test 8 passed: default-ref --worktree-report on a master-default repo exits non-zero, names \'main\', ' +
      'points at --main-ref, and prints no per-worktree classification.'
  );
  cleanup(fx.tmp);
}

// ---------------------------------------------------------------------------
// Test 9 (T-633) — the SAME master-default fixture, invoked with
// `--main-ref master`, classifies the genuinely cherry-pick-integrated
// worktree as clean-and-integrated (the correct half the architect already
// executed and quoted in the brief; this is its first codified assertion).
// ---------------------------------------------------------------------------
{
  const fx = makeMasterDefaultWorktreeFixture();

  const result = runWorktreeReportCli(fx.mainDir, ['--main-ref', 'master']);
  assert.strictEqual(
    result.status,
    0,
    `Test 9 FAIL: --main-ref master should exit 0 on this fixture (stdout: ${result.stdout}\nstderr: ${result.stderr})`
  );
  assert.ok(
    /clean-and-integrated/.test(result.stdout),
    `Test 9 FAIL: expected clean-and-integrated classification (stdout: ${result.stdout})`
  );

  // Cross-check via the library function directly, not just CLI text.
  const entries = classifyWorktrees(fx.mainDir, { mainRef: 'master' });
  assert.strictEqual(entries.length, 1, 'Test 9 FAIL: expected exactly one linked worktree');
  assert.strictEqual(
    entries[0].classification,
    'clean-and-integrated',
    'Test 9 FAIL: the integrated worktree must classify as clean-and-integrated once the correct ref is named'
  );

  console.log(
    'Test 9 passed: on the same master-default fixture, --main-ref master correctly classifies the ' +
      'integrated worktree as clean-and-integrated.'
  );
  cleanup(fx.tmp);
}

// ---------------------------------------------------------------------------
// Test 10 (T-633) — on the master-default fixture, --close-session
// --non-interactive still completes (exit 0) and degrades the worktree-
// hygiene advisory to a single line naming the unresolved ref, rather than
// throwing or silently printing nothing.
// ---------------------------------------------------------------------------
{
  const fx = makeMasterDefaultWorktreeFixture();

  const result = runCloseSessionCli(fx.mainDir, ['--non-interactive']);
  assert.strictEqual(
    result.status,
    0,
    `Test 10 FAIL: close-session must still complete on an unresolvable mainRef (stdout: ${result.stdout}\nstderr: ${result.stderr})`
  );
  assert.ok(
    /Worktree hygiene: unable to classify — mainRef 'main' is not a local branch/.test(result.stdout),
    `Test 10 FAIL: expected the degraded single-line advisory naming 'main' (stdout: ${result.stdout})`
  );
  assert.ok(
    /--worktree-report --main-ref/.test(result.stdout),
    `Test 10 FAIL: expected the degraded advisory to point at --worktree-report --main-ref (stdout: ${result.stdout})`
  );

  // T-710 (stand-down): the degraded UnresolvableMainRefError line must
  // carry NO prune-suggestion text — a suggestion derived from a
  // classification that never ran would be an unsound proposal.
  assert.ok(
    !/--prune-worktrees/.test(result.stdout),
    `Test 10 FAIL (T-710): the UnresolvableMainRefError stand-down line must not mention --prune-worktrees ` +
      `(stdout: ${result.stdout})`
  );
  assert.ok(
    !/Suggested:/.test(result.stdout),
    `Test 10 FAIL (T-710): the UnresolvableMainRefError stand-down line must carry no suggestion text at all ` +
      `(stdout: ${result.stdout})`
  );

  console.log(
    'Test 10 passed: --close-session --non-interactive completes on a master-default repo and degrades ' +
      'the worktree-hygiene advisory to a single line naming the unresolved ref, with no prune-suggestion text.'
  );
  cleanup(fx.tmp);
}

// ---------------------------------------------------------------------------
// Test 11 (T-633) — the Definition of Done also names --prune-worktrees
// explicitly: on the same master-default fixture, the default invocation
// must exit non-zero, naming 'main' and pointing at --main-ref, BEFORE
// printing any per-worktree classification (and no dry-run banner either).
// ---------------------------------------------------------------------------
{
  const fx = makeMasterDefaultWorktreeFixture();

  const result = runPruneCli(fx.mainDir, []);
  assert.notStrictEqual(
    result.status,
    0,
    `Test 11 FAIL: default-ref --prune-worktrees must exit non-zero on a master-default repo (stdout: ${result.stdout}\nstderr: ${result.stderr})`
  );
  assert.ok(
    /mainRef 'main'/.test(result.stderr),
    `Test 11 FAIL: expected the refusal to name 'main' (stderr: ${result.stderr})`
  );
  assert.ok(
    /--main-ref/.test(result.stderr),
    `Test 11 FAIL: expected the refusal to point at --main-ref (stderr: ${result.stderr})`
  );
  assert.strictEqual(
    result.stdout,
    '',
    `Test 11 FAIL: no per-worktree classification (nor a DRY RUN banner) may print before the refusal (stdout: ${result.stdout})`
  );
  assert.ok(fs.existsSync(fx.integratedDir), 'Test 11 FAIL: the refusal path must not touch the worktree');

  console.log(
    'Test 11 passed: default-ref --prune-worktrees on a master-default repo exits non-zero, names \'main\', ' +
      'points at --main-ref, and prints nothing (no classification, no dry-run banner) before refusing.'
  );
  cleanup(fx.tmp);
}

// ---------------------------------------------------------------------------
// Test 12 (T-710) — unit: formatWorktreePruneSuggestion() returns null at
// prunable == 0 (both the all-fresh case and the clean-but-mtime-held
// case), returns a non-null string at prunable > 0, and appends the
// held-back clause exactly when clean-and-integrated count exceeds
// prunable count.
// ---------------------------------------------------------------------------
{
  // All-fresh: no clean-and-integrated entries at all.
  assert.strictEqual(
    formatWorktreePruneSuggestion([
      { classification: 'dirty', prunable: false },
      { classification: 'unintegrated', prunable: false },
    ]),
    null,
    'Test 12 FAIL: suggestion must be null when no entry is clean-and-integrated'
  );

  // Clean-but-mtime-held: clean-and-integrated entries exist, but none is
  // prunable (all held back by the mtime window).
  assert.strictEqual(
    formatWorktreePruneSuggestion([
      { classification: 'clean-and-integrated', prunable: false },
      { classification: 'clean-and-integrated', prunable: false },
    ]),
    null,
    'Test 12 FAIL: suggestion must be null when clean-and-integrated entries exist but none is prunable'
  );

  // prunable > 0, clean === prunable: no held-back clause.
  const noClauseSuggestion = formatWorktreePruneSuggestion([
    { classification: 'clean-and-integrated', prunable: true },
    { classification: 'clean-and-integrated', prunable: true },
  ]);
  assert.ok(noClauseSuggestion, 'Test 12 FAIL: suggestion must be non-null when prunable > 0');
  assert.ok(
    !/held back/.test(noClauseSuggestion),
    `Test 12 FAIL: no held-back clause expected when clean-and-integrated === prunable: ${noClauseSuggestion}`
  );
  assert.ok(
    /preview 2 removable worktree\(s\)/.test(noClauseSuggestion),
    `Test 12 FAIL: expected the prunable count in the suggestion text: ${noClauseSuggestion}`
  );

  // prunable > 0, clean > prunable: held-back clause present, naming the gap.
  const withClauseSuggestion = formatWorktreePruneSuggestion([
    { classification: 'clean-and-integrated', prunable: true },
    { classification: 'clean-and-integrated', prunable: false },
    { classification: 'unintegrated', prunable: false },
  ]);
  assert.ok(withClauseSuggestion, 'Test 12 FAIL: suggestion must be non-null when prunable > 0');
  assert.ok(
    /1 more clean-and-integrated held back by the mtime safety window/.test(withClauseSuggestion),
    `Test 12 FAIL: expected the held-back clause naming the gap (1): ${withClauseSuggestion}`
  );

  console.log(
    'Test 12 passed: formatWorktreePruneSuggestion() is null at prunable == 0 (both all-fresh and ' +
      'clean-but-mtime-held), non-null at prunable > 0, and appends the held-back clause exactly when ' +
      'clean-and-integrated count exceeds prunable count.'
  );
}

// ---------------------------------------------------------------------------
// Test 13 (T-710, mutant-killer) — the RUNNABLE COMMAND quoted inside the
// suggestion line is exactly the dry-run form and NEVER contains --yes.
// (The surrounding prose is allowed to reference "--yes" as the manual
// follow-up step — see the brief's "attach the zero-live-sub-agents
// constraint to the --yes step in the line's wording" — so this asserts
// against the QUOTED command substring specifically, not the whole line;
// checking the whole line would false-fail on that legitimate wording.)
// Verified to actually fail against a mutant that appends --yes inside the
// quotes (see task evidence — mutated mavp-operator-lib.js, re-ran this
// file, reverted).
// ---------------------------------------------------------------------------
{
  const suggestion = formatWorktreePruneSuggestion([
    { classification: 'clean-and-integrated', prunable: true },
  ]);
  assert.ok(suggestion, 'Test 13 FAIL: expected a non-null suggestion');

  const match = /run '([^']+)'/.exec(suggestion);
  assert.ok(match, `Test 13 FAIL: expected a single-quoted runnable command in the suggestion: ${suggestion}`);
  assert.strictEqual(
    match[1],
    './scripts/mavp-operator --prune-worktrees',
    `Test 13 FAIL (mutant-killer): the quoted runnable command must be exactly the dry-run form, no --yes: ${suggestion}`
  );

  console.log(
    'Test 13 passed (mutant-killer): the quoted runnable command is exactly the dry-run form and never contains --yes.'
  );
}

// ---------------------------------------------------------------------------
// Test 14 (T-710) — a real `--close-session --non-interactive` run, on a
// fixture with one clean-and-integrated worktree aged past the REAL mtime
// safety window (via fs.utimesSync, not an overridden threshold), prints
// BOTH the counts line and the suggestion line, and removes no worktree.
// ---------------------------------------------------------------------------
{
  const fx = makeWorktreeFixture();
  ageWorktreeDirectory(fx.integratedDir);

  const result = runCloseSessionCli(fx.mainDir, ['--non-interactive']);
  assert.ok(
    /Worktree hygiene: 3 agent worktree\(s\) — 1 dirty, 1 unintegrated, 1 clean-and-integrated \(1 prunable\)/.test(
      result.stdout
    ),
    `Test 14 FAIL: expected the counts line with 1 prunable (stdout: ${result.stdout}\nstderr: ${result.stderr})`
  );
  assert.ok(
    /Suggested: run '\.\/scripts\/mavp-operator --prune-worktrees' \(dry-run\)/.test(result.stdout),
    `Test 14 FAIL: expected the suggestion line in close-session output (stdout: ${result.stdout})`
  );
  // The quoted RUNNABLE command must never contain --yes (prose elsewhere in
  // the line is allowed to mention "--yes" as the manual follow-up step).
  const quotedCommandMatch = /run '([^']+)'/.exec(result.stdout);
  assert.ok(quotedCommandMatch, `Test 14 FAIL: expected a quoted runnable command (stdout: ${result.stdout})`);
  assert.strictEqual(
    quotedCommandMatch[1],
    './scripts/mavp-operator --prune-worktrees',
    `Test 14 FAIL: the quoted runnable command must be exactly the dry-run form, no --yes (stdout: ${result.stdout})`
  );

  // close-session must remove NO worktree, even though one is now prunable.
  assert.ok(fs.existsSync(fx.dirtyDir), 'Test 14 FAIL: close-session must never remove the dirty worktree');
  assert.ok(
    fs.existsSync(fx.unintegratedDir),
    'Test 14 FAIL: close-session must never remove the unintegrated worktree'
  );
  assert.ok(
    fs.existsSync(fx.integratedDir),
    'Test 14 FAIL: close-session must never remove the clean-and-integrated worktree either, even though ' +
      'it is now prunable — the advisory is propose-only'
  );

  console.log(
    'Test 14 passed: --close-session --non-interactive prints both the counts line and the suggestion line ' +
      'on a genuinely-aged-prunable fixture, and removes no worktree.'
  );
  cleanup(fx.tmp);
}

// ---------------------------------------------------------------------------
// Test 15 (T-710, absence) — on the all-fresh fixture (no worktree aged),
// --close-session --non-interactive prints the counts line but NO
// suggestion line.
// ---------------------------------------------------------------------------
{
  const fx = makeWorktreeFixture();

  const result = runCloseSessionCli(fx.mainDir, ['--non-interactive']);
  assert.ok(
    /Worktree hygiene: 3 agent worktree\(s\) — 1 dirty, 1 unintegrated, 1 clean-and-integrated \(0 prunable\)/.test(
      result.stdout
    ),
    `Test 15 FAIL: expected the counts line with 0 prunable (stdout: ${result.stdout}\nstderr: ${result.stderr})`
  );
  assert.ok(
    !/Suggested:/.test(result.stdout),
    `Test 15 FAIL: an all-fresh fixture (0 prunable) must print no suggestion line (stdout: ${result.stdout})`
  );
  assert.ok(
    !/--prune-worktrees --yes/.test(result.stdout),
    `Test 15 FAIL: no destructive command text may appear (stdout: ${result.stdout})`
  );

  console.log(
    'Test 15 passed: on the all-fresh fixture (0 prunable), --close-session --non-interactive prints the ' +
      'counts line only, with no suggestion line.'
  );
  cleanup(fx.tmp);
}

// ---------------------------------------------------------------------------
// Test 16 (T-710) — --worktree-report also appends the suggestion line
// after its existing summary line, once a worktree is genuinely prunable
// (same aged fixture as Test 14), and prints nothing extra when none is.
// ---------------------------------------------------------------------------
{
  const fx = makeWorktreeFixture();
  ageWorktreeDirectory(fx.integratedDir);

  const result = runWorktreeReportCli(fx.mainDir, []);
  assert.strictEqual(
    result.status,
    0,
    `Test 16 FAIL: --worktree-report should exit 0 (stdout: ${result.stdout}\nstderr: ${result.stderr})`
  );
  assert.ok(
    /\(1 prunable\)/.test(result.stdout),
    `Test 16 FAIL: expected "(1 prunable)" in --worktree-report output (stdout: ${result.stdout})`
  );
  assert.ok(
    /Suggested: run '\.\/scripts\/mavp-operator --prune-worktrees' \(dry-run\)/.test(result.stdout),
    `Test 16 FAIL: expected the suggestion line appended after the summary line (stdout: ${result.stdout})`
  );

  console.log('Test 16 passed: --worktree-report appends the suggestion line once a worktree is genuinely prunable.');
  cleanup(fx.tmp);
}

// ===========================================================================
// T-899 — recorded-pick classification. `--integrate` lands each commit with
// `cherry-pick -x`, so the landed commit carries a whole-line origin record;
// classifyWorktrees() treats a clean worktree as integrated when EVERY commit
// ahead of main that has no patch equivalent is named by such a record on a
// commit reachable from main. Fixtures below never contain a literal hash:
// every hash is produced at runtime. Fixture emails use a reserved domain and
// every git init pins the branch.
// ===========================================================================

const INTEGRATE_SCRIPT = path.join(__dirname, 'mavp-operator-integrate.js');
const ORIGIN_PREFIX = '(cherry picked from commit ';

function runIntegrateCli(mainDir, argv) {
  return spawnSync(process.execPath, [INTEGRATE_SCRIPT, ...argv], {
    cwd: mainDir,
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: mainDir },
    encoding: 'utf8',
  });
}

/** A primary repo whose shared.txt has ten numbered lines; addPickWorktree() puts worktrees inside its agent directory. */
function makePickFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t899-fixture-'));
  const mainDir = path.join(tmp, 'main');
  fs.mkdirSync(mainDir);
  git(['init', '-q', '-b', 'main'], mainDir);
  git(['config', 'user.email', 'demo@example.invalid'], mainDir);
  git(['config', 'user.name', 'Fixture User'], mainDir);
  const lines = [];
  for (let i = 1; i <= 10; i++) lines.push(`line ${i}`);
  fs.writeFileSync(path.join(mainDir, 'shared.txt'), lines.join('\n') + '\n');
  git(['add', 'shared.txt'], mainDir);
  git(['commit', '-q', '-m', 'initial'], mainDir);
  return { tmp, mainDir };
}

function addPickWorktree(fx, name) {
  const dir = path.join(fx.mainDir, '.claude', 'worktrees', name);
  git(['worktree', 'add', '-q', '-b', `branch-${name}`, dir], fx.mainDir);
  return { dir, branch: `branch-${name}` };
}

function editSharedLine(dir, lineNumber, text) {
  const file = path.join(dir, 'shared.txt');
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines[lineNumber - 1] = text;
  fs.writeFileSync(file, lines.join('\n'));
}

function commitShared(dir, ...messages) {
  const args = ['commit', '-q', '-a'];
  for (const m of messages) args.push('-m', m);
  git(args, dir);
  return git(['rev-parse', 'HEAD'], dir).trim();
}

/** Commit with an explicit author and committer date (T-1047: fixtures never rely on the wall clock for the landed test). */
function commitDated(dir, isoDate, args) {
  execFileSync('git', ['commit', '-q', ...args], {
    cwd: dir,
    env: { ...process.env, GIT_AUTHOR_DATE: isoDate, GIT_COMMITTER_DATE: isoDate },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return git(['rev-parse', 'HEAD'], dir).trim();
}

function entryFor(fx, branch, options) {
  const entry = classifyWorktrees(fx.mainDir, { mainRef: 'main', ...options }).find((e) => e.branch === branch);
  assert.ok(entry, `fixture error: no classified entry for ${branch}`);
  return entry;
}

/** Worktree commit that conflicts with main, run through the real --integrate CLI, then resolved and concluded. */
function buildConflictRecordedFixture() {
  const fx = makePickFixture();
  const wt = addPickWorktree(fx, 'conflict');
  editSharedLine(wt.dir, 5, 'worktree five');
  const wtHash = commitShared(wt.dir, 'work that will conflict');
  editSharedLine(fx.mainDir, 5, 'main five');
  commitShared(fx.mainDir, 'main edits the same line');

  const pick = runIntegrateCli(fx.mainDir, [wtHash]);
  assert.notStrictEqual(pick.status, 0, `fixture error: --integrate must exit non-zero on a conflict (stdout: ${pick.stdout})`);
  editSharedLine(fx.mainDir, 5, 'main five and worktree five');
  git(['add', 'shared.txt'], fx.mainDir);
  execFileSync('git', ['cherry-pick', '--continue'], {
    cwd: fx.mainDir,
    env: { ...process.env, GIT_EDITOR: 'true' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { fx, wt, wtHash };
}

/** Worktree commit with a Co-Authored-By footer, picked cleanly after main edited a line two lines away. */
function buildDriftedContextFixture(name) {
  const fx = makePickFixture();
  const wt = addPickWorktree(fx, name);
  editSharedLine(wt.dir, 5, 'worktree five');
  const wtHash = commitShared(wt.dir, 'work with a footer', 'Co-Authored-By: Fixture User <demo@example.invalid>');
  editSharedLine(fx.mainDir, 3, 'main three');
  commitShared(fx.mainDir, 'main edits a line two lines away');

  const pick = runIntegrateCli(fx.mainDir, [wtHash]);
  assert.strictEqual(pick.status, 0, `fixture error: --integrate must exit 0 (stdout: ${pick.stdout}\nstderr: ${pick.stderr})`);
  return { fx, wt, wtHash };
}

/** The fixture invariant: git cherry cannot match the pick, yet the worktree reads recorded-pick. */
function assertRecordedPickOnly(fx, wt, label) {
  assert.strictEqual(
    getPatchEquivalenceStatus(fx.mainDir, 'main', wt.branch),
    'unintegrated',
    `${label} FAIL: fixture invariant — patch-equivalence must NOT match this pick`
  );
  const entry = entryFor(fx, wt.branch);
  assert.strictEqual(entry.classification, 'clean-and-integrated', `${label} FAIL: expected clean-and-integrated, got ${entry.classification}`);
  assert.strictEqual(entry.integratedVia, 'recorded-pick', `${label} FAIL: expected integratedVia recorded-pick, got ${entry.integratedVia}`);
  assert.strictEqual(entry.patchStatus, 'unintegrated', `${label} FAIL: patchStatus keeps its meaning (unintegrated)`);
  return entry;
}

// Test 17 (T-899, criterion 5A) — conflict through --integrate, resolved and concluded.
{
  const { fx, wt } = buildConflictRecordedFixture();
  const entry = assertRecordedPickOnly(fx, wt, 'Test 17');
  assert.strictEqual(entry.prunable, false, 'Test 17 FAIL: a fresh directory is not prunable under the default window');
  assert.strictEqual(
    entryFor(fx, wt.branch, { mtimeThresholdMs: 0 }).prunable,
    true,
    'Test 17 FAIL: prunable with --mtime-threshold 0'
  );

  const report = runWorktreeReportCli(fx.mainDir, ['--mtime-threshold', '0']);
  assert.strictEqual(report.status, 0, `Test 17 FAIL: --worktree-report exit (stderr: ${report.stderr})`);
  assert.ok(/via=recorded-pick/.test(report.stdout), `Test 17 FAIL: expected a via=recorded-pick token (stdout: ${report.stdout})`);
  assert.ok(
    /patch-equivalence or recorded pick vs main/.test(report.stdout),
    `Test 17 FAIL: report header must name both bases (stdout: ${report.stdout})`
  );
  const dry = runPruneCli(fx.mainDir, ['--mtime-threshold', '0']);
  assert.ok(/patch-equivalence or recorded pick vs main/.test(dry.stdout), `Test 17 FAIL: prune header must name both bases (stdout: ${dry.stdout})`);
  assert.ok(/DRY RUN — would remove 1 worktree/.test(dry.stdout), `Test 17 FAIL: dry run must list the recorded worktree (stdout: ${dry.stdout})`);
  assert.strictEqual(
    formatWorktreeHygieneAdvisory(classifyWorktrees(fx.mainDir, { mainRef: 'main' })),
    'Worktree hygiene: 1 agent worktree(s) — 0 dirty, 0 unintegrated, 1 clean-and-integrated (0 prunable)',
    'Test 17 FAIL: the advisory line keeps its exact format'
  );

  console.log('Test 17 passed: a conflict resolved via --integrate + cherry-pick --continue is clean-and-integrated via recorded-pick while patch-equivalence says unintegrated.');
  cleanup(fx.tmp);
}

// Test 18 (T-899, criterion 5B) — Co-Authored-By footer, drifted context, clean pick.
{
  const { fx, wt } = buildDriftedContextFixture('footer');
  const landed = git(['log', '-1', '--format=%B', 'main'], fx.mainDir).split('\n');
  const footerIndex = landed.findIndex((l) => l.startsWith('Co-Authored-By: '));
  assert.ok(footerIndex >= 0, 'Test 18 FAIL: fixture error — landed message must keep the footer');
  assert.ok(landed.slice(footerIndex + 1).some((l) => l.startsWith(ORIGIN_PREFIX)), 'Test 18 FAIL: origin line must sit below the footer');
  assertRecordedPickOnly(fx, wt, 'Test 18');

  console.log('Test 18 passed: a footered commit picked cleanly onto drifted context is clean-and-integrated via recorded-pick.');
  cleanup(fx.tmp);
}

// Test 19 (T-899, criterion 5C) — one more commit makes the worktree unintegrated; a real prune leaves it.
{
  const { fx, wt } = buildConflictRecordedFixture();
  assertRecordedPickOnly(fx, wt, 'Test 19');

  fs.writeFileSync(path.join(wt.dir, 'extra.txt'), 'later work\n');
  git(['add', 'extra.txt'], wt.dir);
  git(['commit', '-q', '-m', 'later work, never integrated'], wt.dir);

  const entry = entryFor(fx, wt.branch, { mtimeThresholdMs: 0 });
  assert.strictEqual(entry.classification, 'unintegrated', `Test 19 FAIL: expected unintegrated, got ${entry.classification}`);
  assert.strictEqual(entry.integratedVia, null, 'Test 19 FAIL: integratedVia must be null for unintegrated');
  assert.strictEqual(entry.prunable, false, 'Test 19 FAIL: must not be prunable');

  const prune = runPruneCli(fx.mainDir, ['--yes', '--mtime-threshold', '0']);
  assert.strictEqual(prune.status, 0, `Test 19 FAIL: prune exit (stdout: ${prune.stdout}\nstderr: ${prune.stderr})`);
  assert.ok(fs.existsSync(wt.dir), 'Test 19 FAIL: a real prune must leave the worktree directory in place');
  assert.ok(
    git(['branch', '--list', wt.branch], fx.mainDir).trim().length > 0,
    'Test 19 FAIL: a real prune must leave the branch in place'
  );

  console.log('Test 19 passed: a further unrecorded commit makes the worktree unintegrated, and --prune-worktrees --yes leaves its directory and branch.');
  cleanup(fx.tmp);
}

// Test 20 (T-899, criterion 5D) — dirty keeps precedence over the recorded check.
{
  const { fx, wt } = buildDriftedContextFixture('dirty');
  assertRecordedPickOnly(fx, wt, 'Test 20');

  fs.appendFileSync(path.join(wt.dir, 'shared.txt'), 'uncommitted tracked change\n');
  let entry = entryFor(fx, wt.branch, { mtimeThresholdMs: 0 });
  assert.strictEqual(entry.classification, 'dirty', `Test 20 FAIL: modified tracked file must be dirty, got ${entry.classification}`);
  assert.strictEqual(entry.integratedVia, null, 'Test 20 FAIL: dirty has no integratedVia');
  assert.strictEqual(entry.prunable, false, 'Test 20 FAIL: dirty is never prunable');

  git(['checkout', '--', 'shared.txt'], wt.dir);
  assertRecordedPickOnly(fx, wt, 'Test 20 (restored)');

  fs.writeFileSync(path.join(wt.dir, 'untracked.txt'), 'untracked\n');
  entry = entryFor(fx, wt.branch, { mtimeThresholdMs: 0 });
  assert.strictEqual(entry.classification, 'dirty', `Test 20 FAIL: untracked file must be dirty, got ${entry.classification}`);
  assert.strictEqual(entry.integratedVia, null, 'Test 20 FAIL: dirty has no integratedVia');
  assert.strictEqual(entry.prunable, false, 'Test 20 FAIL: dirty is never prunable');

  console.log('Test 20 passed: an all-recorded worktree with a modified tracked file, or an untracked file, is dirty and never prunable.');
  cleanup(fx.tmp);
}

// Test 21 (T-899, criterion 5E) — an origin line only on a branch unreachable from mainRef does not count.
{
  const fx = makePickFixture();
  const wt = addPickWorktree(fx, 'offmain');
  editSharedLine(wt.dir, 5, 'worktree five');
  const wtHash = commitShared(wt.dir, 'never picked onto main');

  const sideTip = git(
    ['commit-tree', 'main^{tree}', '-p', 'main', '-m', 'side branch note', '-m', `${ORIGIN_PREFIX}${wtHash})`],
    fx.mainDir
  ).trim();
  git(['branch', 'side-branch', sideTip], fx.mainDir);

  let entry = entryFor(fx, wt.branch);
  assert.strictEqual(entry.classification, 'unintegrated', `Test 21 FAIL: an origin line off mainRef must not count, got ${entry.classification}`);
  assert.strictEqual(entry.integratedVia, null, 'Test 21 FAIL: integratedVia must be null');

  // Control: the same whole line on a commit reachable from main does count.
  // T-1047: the carrier must also hold the commit's subject and author time.
  const wtDate = git(['show', '-s', '--format=%aI', wtHash], fx.mainDir).trim();
  commitDated(fx.mainDir, wtDate, ['--allow-empty', '-m', 'never picked onto main', '-m', `${ORIGIN_PREFIX}${wtHash})`]);
  entry = entryFor(fx, wt.branch);
  assert.strictEqual(entry.integratedVia, 'recorded-pick', 'Test 21 FAIL: control — the same line on a carrier with the same subject and author time on mainRef must count');

  console.log('Test 21 passed: an origin line that exists only on a branch not reachable from mainRef leaves the worktree unintegrated.');
  cleanup(fx.tmp);
}

// Test 22 (T-899, criterion 5F) — the phrase mid-line in prose, or an abbreviated hash, is not a record.
{
  const fx = makePickFixture();
  const prose = addPickWorktree(fx, 'prose');
  editSharedLine(prose.dir, 5, 'prose five');
  const proseHash = commitShared(prose.dir, 'work named in prose');
  const abbrev = addPickWorktree(fx, 'abbrev');
  fs.writeFileSync(path.join(abbrev.dir, 'abbrev.txt'), 'abbrev work\n');
  git(['add', 'abbrev.txt'], abbrev.dir);
  git(['commit', '-q', '-m', 'work named by an abbreviation'], abbrev.dir);
  const abbrevHash = git(['rev-parse', 'HEAD'], abbrev.dir).trim();

  git(['commit', '-q', '--allow-empty', '-m', 'notes', '-m', `reviewed ${ORIGIN_PREFIX}${proseHash}) earlier today`], fx.mainDir);
  git(['commit', '-q', '--allow-empty', '-m', 'notes two', '-m', `${ORIGIN_PREFIX}${abbrevHash.slice(0, 12)})`], fx.mainDir);

  for (const [wt, label] of [[prose, 'mid-line prose'], [abbrev, 'abbreviated hash']]) {
    const entry = entryFor(fx, wt.branch);
    assert.strictEqual(entry.classification, 'unintegrated', `Test 22 FAIL: ${label} must not count, got ${entry.classification}`);
    assert.strictEqual(entry.integratedVia, null, `Test 22 FAIL: ${label} must leave integratedVia null`);
  }

  console.log('Test 22 passed: a mid-line phrase and an abbreviated hash leave the worktree unintegrated.');
  cleanup(fx.tmp);
}

// Test 23 (T-899, criterion 4) — integratedVia on the patch-equivalence fixtures: patch-equivalence for the
// integrated worktree and for a worktree with no commits ahead, null for dirty and unintegrated.
{
  const fx = makeWorktreeFixture();
  const empty = path.join(fx.mainDir, '.claude', 'worktrees', 'agent-no-commits');
  git(['worktree', 'add', '-q', '-b', 'worktree-agent-no-commits', empty], fx.mainDir);
  const byBranch = new Map(classifyWorktrees(fx.mainDir, { mainRef: 'main' }).map((e) => [e.branch, e]));
  assert.strictEqual(byBranch.get('worktree-agent-integrated').integratedVia, 'patch-equivalence', 'Test 23 FAIL: patch-equivalent pick');
  assert.strictEqual(byBranch.get('worktree-agent-no-commits').integratedVia, 'patch-equivalence', 'Test 23 FAIL: no commits ahead counts as patch-equivalence');
  assert.strictEqual(byBranch.get('worktree-agent-dirty').integratedVia, null, 'Test 23 FAIL: dirty is null');
  assert.strictEqual(byBranch.get('worktree-agent-unintegrated').integratedVia, null, 'Test 23 FAIL: unintegrated is null');

  console.log('Test 23 passed: integratedVia is patch-equivalence for patch-equivalent and no-commit worktrees, null for dirty and unintegrated.');
  cleanup(fx.tmp);
}

// Test 24 (T-1047, criteria 1-3) — a whole-line record on an UNRELATED commit (another subject, another author
// date) does not make worktree B integrated; a worktree landed through --integrate after a conflict still is.
{
  const fx = makePickFixture();
  const B = addPickWorktree(fx, 'forged-b');
  fs.writeFileSync(path.join(B.dir, 'b.txt'), 'b work\n');
  git(['add', 'b.txt'], B.dir);
  const b1 = commitDated(B.dir, '2026-02-01T10:00:00Z', ['-m', 'agent B work']);
  commitDated(fx.mainDir, '2026-03-05T10:00:00Z', ['--allow-empty', '-m', 'unrelated main commit', '-m', `${ORIGIN_PREFIX}${b1})`]);
  assert.notStrictEqual(
    git(['show', '-s', '--format=%at', b1], fx.mainDir),
    git(['log', '-1', '--format=%at', 'main'], fx.mainDir),
    'Test 24 FAIL: fixture error — the author dates must differ'
  );

  // C: a real conflict, resolved after --integrate, in the same repository.
  const C = addPickWorktree(fx, 'conflict-c');
  editSharedLine(C.dir, 5, 'worktree five');
  const c1 = commitDated(C.dir, '2026-02-02T10:00:00Z', ['-a', '-m', 'agent C work that will conflict']);
  editSharedLine(fx.mainDir, 5, 'main five');
  commitDated(fx.mainDir, '2026-03-06T10:00:00Z', ['-a', '-m', 'main edits the same line']);
  const pick = runIntegrateCli(fx.mainDir, [c1]);
  assert.notStrictEqual(pick.status, 0, `Test 24 FAIL: fixture error — --integrate must stop on the conflict (stdout: ${pick.stdout})`);
  editSharedLine(fx.mainDir, 5, 'main five and worktree five');
  git(['add', 'shared.txt'], fx.mainDir);
  execFileSync('git', ['cherry-pick', '--continue'], {
    cwd: fx.mainDir,
    env: { ...process.env, GIT_EDITOR: 'true' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const entryB = entryFor(fx, B.branch, { mtimeThresholdMs: 0 });
  assert.strictEqual(entryB.classification, 'unintegrated', `Test 24 FAIL: B must be unintegrated, got ${entryB.classification}`);
  assert.strictEqual(entryB.integratedVia, null, 'Test 24 FAIL: B has no integratedVia');
  assert.strictEqual(entryB.prunable, false, 'Test 24 FAIL: B must not be prunable');
  const entryC = entryFor(fx, C.branch, { mtimeThresholdMs: 0 });
  assert.strictEqual(getPatchEquivalenceStatus(fx.mainDir, 'main', C.branch), 'unintegrated', 'Test 24 FAIL: fixture invariant — C is recorded-pick only');
  assert.strictEqual(entryC.integratedVia, 'recorded-pick', `Test 24 FAIL: C (landed through --integrate after a conflict) must stay recorded-pick, got ${entryC.integratedVia}`);

  console.log(`Test 24 ROOT=${fx.mainDir}`);
  const report = runWorktreeReportCli(fx.mainDir, ['--mtime-threshold', '0']);
  assert.strictEqual(report.status, 0, `Test 24 FAIL: --worktree-report exit (stderr: ${report.stderr})`);
  const lines = report.stdout.split('\n');
  const iB = lines.findIndex((l) => l.includes('forged-b'));
  const iC = lines.findIndex((l) => l.includes('conflict-c'));
  assert.ok(iB >= 0 && iC >= 0, `Test 24 FAIL: both worktrees listed (stdout: ${report.stdout})`);
  assert.ok(/unintegrated/.test(lines[iB]) && !/via=recorded-pick/.test(lines[iB + 1]), `Test 24 FAIL: B reported unintegrated (stdout: ${report.stdout})`);
  assert.ok(/clean-and-integrated/.test(lines[iC]) && /via=recorded-pick/.test(lines[iC + 1]), `Test 24 FAIL: C reported integrated via recorded-pick (stdout: ${report.stdout})`);
  const dry = runPruneCli(fx.mainDir, ['--mtime-threshold', '0']);
  assert.strictEqual(dry.status, 0, `Test 24 FAIL: dry-run exit (stderr: ${dry.stderr})`);
  assert.ok(/DRY RUN — would remove 1 worktree/.test(dry.stdout), `Test 24 FAIL: the dry run lists exactly one worktree (stdout: ${dry.stdout})`);
  assert.ok(/conflict-c/.test(dry.stdout) && !/forged-b/.test(dry.stdout), `Test 24 FAIL: the dry run lists C and never B (stdout: ${dry.stdout})`);

  console.log('Test 24 passed: a record on an unrelated commit leaves B unintegrated and out of the prune dry run; the conflict-resolved --integrate pick C stays integrated.');
  cleanup(fx.tmp);
}

// Test 25 (T-1047) — the landed test is exact: a record needs the same subject AND the same author time; one of
// them alone does not count, and every commit with no patch equivalent must pass it.
{
  const fx = makePickFixture();
  const sameSubject = addPickWorktree(fx, 'same-subject');
  fs.writeFileSync(path.join(sameSubject.dir, 's.txt'), 's\n');
  git(['add', 's.txt'], sameSubject.dir);
  const s1 = commitDated(sameSubject.dir, '2026-02-01T10:00:00Z', ['-m', 'shared subject']);
  const sameTime = addPickWorktree(fx, 'same-time');
  fs.writeFileSync(path.join(sameTime.dir, 't.txt'), 't\n');
  git(['add', 't.txt'], sameTime.dir);
  const t1 = commitDated(sameTime.dir, '2026-02-02T10:00:00Z', ['-m', 'time subject']);

  commitDated(fx.mainDir, '2026-03-01T10:00:00Z', ['--allow-empty', '-m', 'shared subject', '-m', `${ORIGIN_PREFIX}${s1})`]);
  commitDated(fx.mainDir, '2026-02-02T10:00:00Z', ['--allow-empty', '-m', 'another subject', '-m', `${ORIGIN_PREFIX}${t1})`]);
  assert.strictEqual(entryFor(fx, sameSubject.branch).classification, 'unintegrated', 'Test 25 FAIL: same subject, other author time must not count');
  assert.strictEqual(entryFor(fx, sameTime.branch).classification, 'unintegrated', 'Test 25 FAIL: same author time, other subject must not count');

  // Both conditions together do count (the stated limit: a forged carrier with the same subject and time is accepted).
  commitDated(fx.mainDir, '2026-02-01T10:00:00Z', ['--allow-empty', '-m', 'shared subject', '-m', `${ORIGIN_PREFIX}${s1})`]);
  assert.strictEqual(entryFor(fx, sameSubject.branch).integratedVia, 'recorded-pick', 'Test 25 FAIL: same subject and author time must count');

  // Two commits ahead, only the first one landed: still unintegrated.
  fs.writeFileSync(path.join(sameSubject.dir, 'more.txt'), 'more\n');
  git(['add', 'more.txt'], sameSubject.dir);
  commitDated(sameSubject.dir, '2026-02-03T10:00:00Z', ['-m', 'second commit never landed']);
  assert.strictEqual(entryFor(fx, sameSubject.branch).classification, 'unintegrated', 'Test 25 FAIL: one landed commit of two is not enough');

  console.log('Test 25 passed: the record needs the same subject and the same author time on a commit reachable from mainRef, for every commit.');
  cleanup(fx.tmp);
}

// Test 26 (T-1047, criterion 4) — the library holds the one landed test; the report and prune scripts and the
// session brief and close-session advisory read the same classifyWorktrees() result.
{
  const lib = require('./mavp-operator-lib.js');
  assert.strictEqual(typeof lib.landedStatuses, 'function', 'Test 26 FAIL: the library exports landedStatuses');
  assert.strictEqual(require('./mavp-operator-integrate.js').landedStatuses, lib.landedStatuses, 'Test 26 FAIL: --integrate uses the library function');
  const libSrc = fs.readFileSync(path.join(__dirname, 'mavp-operator-lib.js'), 'utf8');
  assert.ok(!/harvestRecordedPickOrigins/.test(libSrc), 'Test 26 FAIL: the unconditional record harvest is gone');
  const docs = fs.readFileSync(path.join(__dirname, '..', 'docs', 'core', 'OPERATOR_COMMANDS.md'), 'utf8');
  const sectionOf = (heading) => {
    const start = docs.indexOf(`### ${heading}\n`);
    assert.ok(start >= 0, `Test 26 FAIL: docs section ${heading} exists`);
    const next = docs.indexOf('\n### ', start + 1);
    return docs.slice(start, next < 0 ? undefined : next);
  };
  for (const heading of ['--worktree-report', '--prune-worktrees']) {
    assert.ok(
      /same author timestamp and (the )?(same )?subject/.test(sectionOf(heading)),
      `Test 26 FAIL: the ${heading} section states the landed test`
    );
  }
  console.log('Test 26 passed: one landed test, exported by the library and imported by --integrate, and stated in both worktree doc sections.');
}

// Test 27 (T-1047) — a tag with the branch's short name, sitting at main, must not hide the branch's unlanded
// commit: git resolves a bare name to the tag first, so the classification hands git the full ref.
{
  const fx = makePickFixture();
  const wt = addPickWorktree(fx, 'tagged');
  fs.writeFileSync(path.join(wt.dir, 'tagged.txt'), 'unlanded work\n');
  git(['add', 'tagged.txt'], wt.dir);
  commitDated(wt.dir, '2026-02-01T10:00:00Z', ['-m', 'unlanded work behind a tag']);
  const branchTip = git(['rev-parse', `refs/heads/${wt.branch}`], fx.mainDir).trim();
  git(['tag', wt.branch, 'main'], fx.mainDir);
  assert.strictEqual(
    git(['rev-parse', wt.branch], fx.mainDir).trim(),
    git(['rev-parse', 'main'], fx.mainDir).trim(),
    'Test 27 FAIL: fixture error — the bare name must resolve to the tag at main'
  );

  const entry = entryFor(fx, wt.branch, { mtimeThresholdMs: 0 });
  assert.strictEqual(entry.classification, 'unintegrated', `Test 27 FAIL: the branch must stay unintegrated behind the tag, got ${entry.classification}`);
  assert.strictEqual(entry.prunable, false, 'Test 27 FAIL: the branch must not be prunable');

  console.log(`Test 27 ROOT=${fx.mainDir}`);
  const dry = runPruneCli(fx.mainDir, ['--mtime-threshold', '0']);
  assert.ok(!/DRY RUN/.test(dry.stdout) && !/tagged/.test(dry.stdout.replace(/.*Worktree hygiene.*/g, '')), `Test 27 FAIL: the dry run must not list the worktree (stdout: ${dry.stdout})`);
  const real = runPruneCli(fx.mainDir, ['--yes', '--mtime-threshold', '0']);
  assert.strictEqual(real.status, 0, `Test 27 FAIL: prune exit (stdout: ${real.stdout}\nstderr: ${real.stderr})`);
  assert.ok(fs.existsSync(wt.dir), 'Test 27 FAIL: a real prune must leave the worktree directory');
  assert.strictEqual(
    git(['rev-parse', `refs/heads/${wt.branch}`], fx.mainDir).trim(),
    branchTip,
    'Test 27 FAIL: a real prune must leave the branch at its tip'
  );

  console.log('Test 27 passed: a tag named like the branch at main does not make the worktree integrated, and a real prune keeps the branch.');
  cleanup(fx.tmp);
}

// Test 28 (T-1047) — the dry run and the removal lines carry the tip's short hash, and one line after a real
// removal says how the branch comes back.
{
  const fx = makeWorktreeFixture();
  const branch = 'worktree-agent-integrated';
  const tip = git(['rev-parse', '--short=12', `refs/heads/${branch}`], fx.mainDir).trim();
  const fullTip = git(['rev-parse', `refs/heads/${branch}`], fx.mainDir).trim();
  console.log(`Test 28 ROOT=${fx.mainDir}`);

  const dry = runPruneCli(fx.mainDir, ['--mtime-threshold', '0']);
  assert.strictEqual(dry.status, 0, `Test 28 FAIL: dry run exit (stderr: ${dry.stderr})`);
  const dryLine = dry.stdout.split('\n').find((l) => l.includes(`[${branch}]`));
  assert.ok(dryLine && dryLine.includes(`tip ${tip}`), `Test 28 FAIL: the dry-run line names the tip ${tip} (stdout: ${dry.stdout})`);

  const real = runPruneCli(fx.mainDir, ['--yes', '--mtime-threshold', '0']);
  assert.strictEqual(real.status, 0, `Test 28 FAIL: real prune exit (stdout: ${real.stdout}\nstderr: ${real.stderr})`);
  const lines = real.stdout.split('\n');
  const removedIdx = lines.findIndex((l) => l.includes(`+ branch ${branch}`));
  assert.ok(removedIdx >= 0 && lines[removedIdx].includes(`tip ${tip}`), `Test 28 FAIL: the removal line names the tip ${tip} (stdout: ${real.stdout})`);
  assert.ok(
    lines.slice(removedIdx + 1).some((l) => /git branch <name> <tip>/.test(l)),
    `Test 28 FAIL: one line after the removal says how to bring the branch back (stdout: ${real.stdout})`
  );
  assert.strictEqual(git(['branch', '--list', branch], fx.mainDir).trim(), '', 'Test 28 FIXTURE: the branch is gone');
  git(['branch', branch, tip], fx.mainDir);
  assert.strictEqual(git(['rev-parse', `refs/heads/${branch}`], fx.mainDir).trim(), fullTip, 'Test 28 FAIL: git branch <name> <hash> brings the branch back at its tip');

  console.log('Test 28 passed: dry run and removal lines carry the tip hash, one line says how to restore, and the printed hash restores the branch.');
  cleanup(fx.tmp);
}

// ===========================================================================
// T-1097 — the hold commit. An empty commit (one parent, the parent's tree) is not
// work; an empty `mavp-hold: T-NNN` commit for an unfinished task makes the
// worktree never prunable.
// ===========================================================================

const HOLD_SUBJECT = 'mavp-hold: T-5';

/** BACKLOG.md text with T-5 at `status`; the heading is built at runtime (reserved shape). */
function backlogWith(status, id = 'T-5') {
  return ['# Backlog', '', '## Active Wave', '', `${'#'.repeat(3)} ${id} — Sample`, `- **Status:** ${status}`, ''].join('\n');
}

function setBacklog(fx, text) {
  const file = path.join(fx.mainDir, 'BACKLOG.md');
  if (text === null) fs.rmSync(file, { force: true });
  else fs.writeFileSync(file, text);
}

function emptyCommit(dir, message) {
  git(['commit', '-q', '--allow-empty', '-m', message], dir);
  return git(['rev-parse', 'HEAD'], dir).trim();
}

function fileCommit(dir, name, message) {
  fs.writeFileSync(path.join(dir, name), 'work\n');
  git(['add', name], dir);
  git(['commit', '-q', '-m', message], dir);
}

/** classification, heldFor and prunable through the library, the report line and the dry run, all past the window. */
function observeHold(fx, wt) {
  ageWorktreeDirectory(wt.dir);
  const entry = entryFor(fx, wt.branch, { mtimeThresholdMs: 0 });
  const report = runWorktreeReportCli(fx.mainDir, ['--mtime-threshold', '0']);
  const reportLines = report.stdout.split('\n');
  const at = reportLines.findIndex((l) => l.includes(`[${wt.branch}]`));
  const dry = runPruneCli(fx.mainDir, ['--mtime-threshold', '0']);
  assert.strictEqual(report.status, 0, `report exit (stderr: ${report.stderr})`);
  assert.strictEqual(dry.status, 0, `dry run exit (stderr: ${dry.stderr})`);
  return { entry, reportLine: reportLines[at + 1], dryLine: dry.stdout.split('\n').find((l) => l.includes(`[${wt.branch}]`)) };
}

// Test 29 (T-1097) — a branch holding only the hold commit: held while the task is unfinished, released
// otherwise; the dry run, the real run, the counts and the suggestion agree.
{
  const fx = makePickFixture();
  const wt = addPickWorktree(fx, 'held');
  emptyCommit(wt.dir, HOLD_SUBJECT);

  setBacklog(fx, backlogWith('in_progress'));
  const held = observeHold(fx, wt);
  console.log(`Test 29 in_progress: ${held.entry.classification} heldFor=${JSON.stringify(held.entry.heldFor)} prunable=${held.entry.prunable}\n  report: ${held.reportLine}\n  dry-run line: ${held.dryLine}`);
  assert.strictEqual(held.entry.classification, 'clean-and-integrated', 'Test 29 FAIL: an empty commit is not work');
  assert.strictEqual(held.entry.integratedVia, 'patch-equivalence', 'Test 29 FAIL: via as for a branch with nothing ahead');
  assert.strictEqual(held.entry.patchStatus, 'integrated', 'Test 29 FAIL: patchStatus leaves empty commits out');
  assert.deepStrictEqual(held.entry.heldFor, { taskId: 'T-5', status: 'in_progress', reason: null }, 'Test 29 FAIL: heldFor names the task and status');
  assert.strictEqual(held.entry.prunable, false, 'Test 29 FAIL: an in_progress task holds its worktree even with a zero mtime threshold');
  assert.ok(/prunable=false held-for=T-5(\x1b|$)/.test(held.reportLine), `Test 29 FAIL: the report line token, got ${held.reportLine}`);
  assert.strictEqual(held.dryLine, undefined, 'Test 29 FAIL: the dry run has no line for a held worktree');
  assert.ok(/1 clean-and-integrated \(0 prunable\)/.test(formatWorktreeHygieneAdvisory([held.entry])), 'Test 29 FAIL: counts');
  assert.strictEqual(formatWorktreePruneSuggestion([held.entry]), null, 'Test 29 FAIL: no suggestion when only held');

  // The real run agrees, with a second, released worktree beside it.
  const other = addPickWorktree(fx, 'released');
  emptyCommit(other.dir, 'some other empty commit');
  ageWorktreeDirectory(other.dir);
  const report = runWorktreeReportCli(fx.mainDir, ['--mtime-threshold', '0']);
  assert.ok(/preview 1 removable worktree\(s\) \(1 more clean-and-integrated held for an unfinished task\)/.test(report.stdout), `Test 29 FAIL: the suggestion names one removable (stdout: ${report.stdout})`);
  assert.ok(!/mtime safety window/.test(report.stdout), 'Test 29 FAIL: the held one is not attributed to the mtime window');
  console.log(`Test 29 suggestion: ${report.stdout.split('\n').find((l) => l.includes('Suggested:'))}`);
  const real = runPruneCli(fx.mainDir, ['--yes', '--mtime-threshold', '0']);
  assert.strictEqual(real.status, 0, `Test 29 FAIL: real prune exit (stdout: ${real.stdout}\nstderr: ${real.stderr})`);
  assert.ok(fs.existsSync(wt.dir), 'Test 29 FAIL: a real prune leaves the held worktree');
  assert.ok(!fs.existsSync(other.dir), 'Test 29 FAIL: a real prune removes the released one');

  for (const [label, text] of [
    ['merged', backlogWith('merged')],
    ['deferred', backlogWith('deferred')],
    ['deprecated', backlogWith('deprecated')],
    ['absent from BACKLOG.md', backlogWith('in_progress', 'T-50')],
    ['no BACKLOG.md', null],
  ]) {
    setBacklog(fx, text);
    const seen = observeHold(fx, wt);
    console.log(`Test 29 ${label}: heldFor=${JSON.stringify(seen.entry.heldFor)} prunable=${seen.entry.prunable} listed=${Boolean(seen.dryLine)}`);
    assert.strictEqual(seen.entry.classification, 'clean-and-integrated', `Test 29 FAIL (${label}): classification`);
    assert.strictEqual(seen.entry.heldFor, null, `Test 29 FAIL (${label}): heldFor null`);
    assert.strictEqual(seen.entry.prunable, true, `Test 29 FAIL (${label}): prunable`);
    assert.ok(seen.dryLine, `Test 29 FAIL (${label}): the dry run lists it`);
    assert.ok(!seen.reportLine.includes('held-for'), `Test 29 FAIL (${label}): no token`);
  }
  console.log('Test 29 passed: the hold keeps an unfinished task\'s worktree and releases it otherwise.');
  cleanup(fx.tmp);
}

// Test 30 (T-1097) — the hold commit plus a landed file commit: still held until the task is merged, on both
// bases (a drifted pick reads recorded-pick, a clean pick reads patch-equivalence).
{
  for (const drifted of [true, false]) {
    const label = drifted ? 'drifted pick' : 'clean pick';
    const fx = makePickFixture();
    const wt = addPickWorktree(fx, 'landed');
    emptyCommit(wt.dir, HOLD_SUBJECT);
    if (drifted) {
      editSharedLine(wt.dir, 5, 'worktree five');
      commitShared(wt.dir, 'work after the hold');
      editSharedLine(fx.mainDir, 3, 'main three');
      commitShared(fx.mainDir, 'main edits a line two lines away');
    } else {
      fileCommit(wt.dir, 'new.txt', 'work after the hold');
    }
    const pick = runIntegrateCli(fx.mainDir, ['--branch', wt.branch]);
    assert.strictEqual(pick.status, 0, `Test 30 FAIL (${label}): --integrate (stdout: ${pick.stdout}\nstderr: ${pick.stderr})`);

    setBacklog(fx, backlogWith('dev_done'));
    const held = observeHold(fx, wt);
    console.log(`Test 30 ${label} dev_done: ${held.entry.classification} via=${held.entry.integratedVia} prunable=${held.entry.prunable}\n  report: ${held.reportLine}`);
    assert.strictEqual(held.entry.classification, 'clean-and-integrated', `Test 30 FAIL (${label}): classification`);
    assert.strictEqual(held.entry.integratedVia, drifted ? 'recorded-pick' : 'patch-equivalence', `Test 30 FAIL (${label}): via`);
    assert.strictEqual(held.entry.prunable, false, `Test 30 FAIL (${label}): held at dev_done`);
    assert.strictEqual(held.dryLine, undefined, `Test 30 FAIL (${label}): not listed`);

    setBacklog(fx, backlogWith('merged'));
    const released = observeHold(fx, wt);
    assert.strictEqual(released.entry.prunable, true, `Test 30 FAIL (${label}): prunable once merged`);
    assert.ok(released.dryLine, `Test 30 FAIL (${label}): listed once merged`);
    cleanup(fx.tmp);
  }
  console.log('Test 30 passed: landed work behind a hold commit stays held until the task is merged.');
}

// Test 31 (T-1097) — a subject alone never makes a worktree integrated, work is still work behind a hold
// commit, and the subject is matched whole.
{
  const fx = makePickFixture();
  setBacklog(fx, backlogWith('in_progress'));
  const unlanded = addPickWorktree(fx, 'unlanded');
  emptyCommit(unlanded.dir, HOLD_SUBJECT);
  fileCommit(unlanded.dir, 'unlanded.txt', 'work not landed');
  const forged = addPickWorktree(fx, 'forged');
  fileCommit(forged.dir, 'forged.txt', HOLD_SUBJECT);
  const other = addPickWorktree(fx, 'other');
  emptyCommit(other.dir, 'trigger a build');
  const partial = addPickWorktree(fx, 'partial');
  emptyCommit(partial.dir, `${HOLD_SUBJECT} and T-6`);

  const b = observeHold(fx, forged);
  console.log(`Test 31 hold subject on a file change: ${b.entry.classification} heldFor=${JSON.stringify(b.entry.heldFor)} prunable=${b.entry.prunable}`);
  assert.strictEqual(b.entry.classification, 'unintegrated', 'Test 31 FAIL: a hold-subject commit that changes a file is work');
  assert.strictEqual(b.entry.heldFor, null, 'Test 31 FAIL: it is not a hold commit');
  assert.strictEqual(b.entry.prunable, false, 'Test 31 FAIL: unlanded work is not prunable');
  const a = observeHold(fx, unlanded);
  assert.strictEqual(a.entry.classification, 'unintegrated', 'Test 31 FAIL: hold commit plus unlanded work is unintegrated');
  assert.strictEqual(a.entry.prunable, false, 'Test 31 FAIL: unlanded work is not prunable');
  for (const [label, wt] of [['other subject', other], ['subject with extra text', partial]]) {
    const c = observeHold(fx, wt);
    console.log(`Test 31 ${label}: ${c.entry.classification} heldFor=${JSON.stringify(c.entry.heldFor)} prunable=${c.entry.prunable}`);
    assert.strictEqual(c.entry.classification, 'clean-and-integrated', `Test 31 FAIL (${label}): classification`);
    assert.strictEqual(c.entry.heldFor, null, `Test 31 FAIL (${label}): heldFor null`);
    assert.strictEqual(c.entry.prunable, true, `Test 31 FAIL (${label}): prunable`);
  }
  const json = JSON.parse(runWorktreeReportCli(fx.mainDir, ['--json']).stdout);
  assert.ok(json.entries.every((e) => Object.prototype.hasOwnProperty.call(e, 'heldFor')), 'Test 31 FAIL: --json carries heldFor');
  console.log('Test 31 passed: a subject alone never makes a worktree integrated or held.');
  cleanup(fx.tmp);
}

/** A directory holding a `git` wrapper that runs `body` (POSIX sh) before the real git; returns the env to use it. */
function gitShim(fx, name, body) {
  const dir = path.join(fx.tmp, `shim-${name}`);
  fs.mkdirSync(dir);
  const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(dir, 'git'), `#!/bin/sh\n${body}\nexec "${real}" "$@"\n`);
  fs.chmodSync(path.join(dir, 'git'), 0o755);
  return { ...process.env, MAVERICKS_PROJECT_ROOT: fx.mainDir, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
}

function runCliWith(env, script, argv) {
  return spawnSync(process.execPath, [script, ...argv], { cwd: env.MAVERICKS_PROJECT_ROOT, env, encoding: 'utf8' });
}

/** Commit a file on main so a merge of main into a branch is a real merge. */
function moveMain(fx) {
  fileCommit(fx.mainDir, 'main-moves.txt', 'main moves');
}

/** A merge of main into the worktree branch that carries a change of its own. */
function mergeWithOwnChange(dir) {
  git(['merge', '-q', '--no-ff', '--no-commit', 'main'], dir);
  fileCommit(dir, 'own.txt', 'merge with its own change');
  assert.strictEqual(git(['rev-list', '--min-parents=2', '--count', 'HEAD', '^main'], dir).trim(), '1', 'fixture error: a merge commit');
}

// Test 32 (T-1097 fix round) — git cherry never lists a merge: a merge carrying its own change keeps the
// worktree, also once the task is merged (since T-1108 the merge itself withholds, whatever the empty commits).
{
  const shapes = {
    'hold commit then merge': (fx, wt) => {
      emptyCommit(wt.dir, HOLD_SUBJECT);
      moveMain(fx);
      mergeWithOwnChange(wt.dir);
    },
    'merge then ordinary empty commit': (fx, wt) => {
      moveMain(fx);
      mergeWithOwnChange(wt.dir);
      emptyCommit(wt.dir, 'trigger a build');
    },
    'hold commit, recorded pick, merge': (fx, wt) => {
      emptyCommit(wt.dir, HOLD_SUBJECT);
      editSharedLine(wt.dir, 5, 'worktree five');
      commitShared(wt.dir, 'work after the hold');
      editSharedLine(fx.mainDir, 3, 'main three');
      commitShared(fx.mainDir, 'main edits a line two lines away');
      const pick = runIntegrateCli(fx.mainDir, ['--branch', wt.branch]);
      assert.strictEqual(pick.status, 0, `fixture error: --integrate (stderr: ${pick.stderr})`);
      assert.strictEqual(entryFor(fx, wt.branch).integratedVia, 'recorded-pick', 'fixture error: a recorded pick before the merge');
      mergeWithOwnChange(wt.dir);
    },
  };
  for (const [label, build] of Object.entries(shapes)) {
    const fx = makePickFixture();
    const wt = addPickWorktree(fx, 'merged-in');
    build(fx, wt);
    setBacklog(fx, backlogWith('merged'));
    const tip = git(['rev-parse', `refs/heads/${wt.branch}`], fx.mainDir).trim();
    const seen = observeHold(fx, wt);
    console.log(`Test 32 ${label}: ${seen.entry.classification} prunable=${seen.entry.prunable} heldFor=${JSON.stringify(seen.entry.heldFor)}`);
    assert.strictEqual(seen.entry.classification, 'unintegrated', `Test 32 FAIL (${label}): classification`);
    assert.strictEqual(seen.entry.prunable, false, `Test 32 FAIL (${label}): prunable`);
    assert.strictEqual(seen.dryLine, undefined, `Test 32 FAIL (${label}): not listed`);
    const real = runPruneCli(fx.mainDir, ['--yes', '--mtime-threshold', '0']);
    assert.strictEqual(real.status, 0, `Test 32 FAIL (${label}): real prune exit`);
    assert.ok(fs.existsSync(path.join(wt.dir, 'own.txt')), `Test 32 FAIL (${label}): a real prune keeps the worktree`);
    assert.strictEqual(git(['rev-parse', `refs/heads/${wt.branch}`], fx.mainDir).trim(), tip, `Test 32 FAIL (${label}): and the branch`);
    cleanup(fx.tmp);
  }

  // A worktree with real unlanded work asks git no merge question; one with a discounted empty commit asks once.
  const fx = makePickFixture();
  const busy = addPickWorktree(fx, 'busy');
  fileCommit(busy.dir, 'busy.txt', 'unlanded work');
  const calls = path.join(fx.tmp, 'calls.log');
  const env = gitShim(fx, 'count', `printf '%s\\n' "$*" >> "${calls}"`);
  const mergeQuestions = () => fs.readFileSync(calls, 'utf8').split('\n').filter((l) => l.includes('--min-parents=2')).length;
  assert.strictEqual(runCliWith(env, WORKTREE_REPORT_SCRIPT, []).status, 0, 'Test 32 FAIL: report');
  assert.strictEqual(mergeQuestions(), 0, 'Test 32 FAIL: an ordinary worktree pays nothing');
  const twoEmpties = addPickWorktree(fx, 'two-empties');
  emptyCommit(twoEmpties.dir, 'first');
  emptyCommit(twoEmpties.dir, 'second');
  fs.writeFileSync(calls, '');
  assert.strictEqual(runCliWith(env, WORKTREE_REPORT_SCRIPT, []).status, 0, 'Test 32 FAIL: report');
  assert.strictEqual(mergeQuestions(), 1, 'Test 32 FAIL: asked once for the worktree with empty commits');
  console.log('Test 32 passed: a merge ahead of main keeps the worktree.');
  cleanup(fx.tmp);
}

// Test 33 (T-1097 fix round) — signature text does not lose the hold, and a hold that cannot be read withholds.
{
  const fx = makePickFixture();
  const wt = addPickWorktree(fx, 'signed');
  emptyCommit(wt.dir, HOLD_SUBJECT);
  setBacklog(fx, backlogWith('in_progress'));
  ageWorktreeDirectory(wt.dir);
  const jsonEntry = (env) => JSON.parse(runCliWith(env, WORKTREE_REPORT_SCRIPT, ['--json']).stdout).entries[0];

  // What log.showSignature=true does to a signed commit: text in front of the record unless the flag refuses it.
  const signed = gitShim(fx, 'signed', 'if [ "$1" = log ]; then case " $* " in *" --no-show-signature "*) ;; *) echo "gpg: Signature made";; esac; fi');
  assert.deepStrictEqual(jsonEntry(signed).heldFor, { taskId: 'T-5', status: 'in_progress', reason: null }, 'Test 33 FAIL: the hold is read behind signature text');

  const unreadable = { taskId: null, status: 'hold could not be read', reason: 'git' };
  const lookup = 'case "$*" in "log -z --no-show-signature "*)';
  for (const [label, body] of [
    ['failed lookup', `${lookup} exit 128;; esac`],
    ['record does not parse', `${lookup} printf 'gpg: Signature made\\nnot a record\\0'; exit 0;; esac`],
  ]) {
    const env = gitShim(fx, label.replace(/ /g, '-'), body);
    const entry = jsonEntry(env);
    const report = runCliWith(env, WORKTREE_REPORT_SCRIPT, []).stdout;
    const real = runCliWith(env, PRUNE_SCRIPT, ['--yes', '--mtime-threshold', '0']);
    console.log(`Test 33 ${label}: heldFor=${JSON.stringify(entry.heldFor)} prunable=${entry.prunable}`);
    assert.deepStrictEqual(entry.heldFor, unreadable, `Test 33 FAIL (${label}): heldFor`);
    assert.strictEqual(entry.prunable, false, `Test 33 FAIL (${label}): prunable`);
    assert.ok(/prunable=false held-for=unreadable/.test(report), `Test 33 FAIL (${label}): report token (${report})`);
    assert.ok(/1 worktree\(s\) held because the hold could not be read\./.test(real.stdout), `Test 33 FAIL (${label}): prune says so (${real.stdout})`);
    assert.ok(fs.existsSync(wt.dir), `Test 33 FAIL (${label}): the worktree stays`);
  }

  fs.rmSync(path.join(fx.mainDir, 'BACKLOG.md'));
  fs.mkdirSync(path.join(fx.mainDir, 'BACKLOG.md'));
  const noRead = entryFor(fx, wt.branch, { mtimeThresholdMs: 0 });
  assert.deepStrictEqual(noRead.heldFor, { ...unreadable, reason: 'backlog' }, 'Test 33 FAIL: a BACKLOG.md that exists and cannot be read withholds');
  assert.strictEqual(noRead.prunable, false, 'Test 33 FAIL: and is not prunable');

  const suggestion = formatWorktreePruneSuggestion([noRead, { classification: 'clean-and-integrated', prunable: true, heldFor: null }]);
  console.log(`Test 33 suggestion: ${suggestion}`);
  assert.ok(/preview 1 removable worktree\(s\) \(1 more clean-and-integrated held because the hold could not be read, failed on git: 0, on BACKLOG\.md: 1\)/.test(suggestion), 'Test 33 FAIL: suggestion');
  console.log('Test 33 passed: signature text does not lose the hold, and an unread hold withholds.');
  cleanup(fx.tmp);
}

// Test 34 (T-1097 fix round) — an ambiguous task withholds: a duplicated heading, or a block with no Status.
{
  const fx = makePickFixture();
  const wt = addPickWorktree(fx, 'ambiguous');
  emptyCommit(wt.dir, HOLD_SUBJECT);
  const heading = `${'#'.repeat(3)} T-5 — Sample`;
  for (const [label, text, status, reason] of [
    ['duplicate heading', `${backlogWith('merged')}\n${backlogWith('merged')}`, 'duplicate heading', 'duplicate-heading'],
    ['no Status line', ['# Backlog', '', '## Active Wave', '', heading, '- **Owner role:** developer', ''].join('\n'), 'no status', 'no-status'],
  ]) {
    setBacklog(fx, text);
    const seen = observeHold(fx, wt);
    console.log(`Test 34 ${label}: heldFor=${JSON.stringify(seen.entry.heldFor)} prunable=${seen.entry.prunable}`);
    assert.deepStrictEqual(seen.entry.heldFor, { taskId: 'T-5', status, reason }, `Test 34 FAIL (${label}): heldFor`);
    assert.strictEqual(seen.entry.prunable, false, `Test 34 FAIL (${label}): prunable`);
    assert.strictEqual(seen.dryLine, undefined, `Test 34 FAIL (${label}): not listed`);
    assert.ok(seen.reportLine.includes('held-for=T-5'), `Test 34 FAIL (${label}): token`);
  }
  console.log('Test 34 passed: an ambiguous task keeps the worktree.');
  cleanup(fx.tmp);
}

// Test 35 (T-1097 fix round) — a held worktree stays in the close/handoff list whatever its age, and a dry run
// that lists nothing counts the held ones.
{
  const fx = makePickFixture();
  const wt = addPickWorktree(fx, 'waiting');
  emptyCommit(wt.dir, HOLD_SUBJECT);
  const later = Date.now() + 3 * 60 * 60 * 1000;
  setBacklog(fx, backlogWith('in_progress'));
  ageWorktreeDirectory(wt.dir);

  const listed = listRecentWorktreeWork(fx.mainDir, { now: later });
  const fmt = formatRecentWorktreeWork(listed, fx.mainDir);
  console.log(`Test 35 list: ${fmt && fmt.headline}\n  ${fmt && fmt.entryLines.join('\n  ')}`);
  assert.strictEqual(listed.length, 1, 'Test 35 FAIL: the old held worktree is listed');
  assert.ok(fmt.entryLines[0].startsWith(`${wt.branch} — held for T-5 (in_progress) — last change `), 'Test 35 FAIL: labelled as held');
  assert.ok(fmt.headline.includes('or held for a task (1):'), 'Test 35 FAIL: headline');
  assert.ok(fmt.noteLines[0].startsWith('This lists recent work and held worktrees; it cannot tell'), 'Test 35 FAIL: note');
  const block = buildRecentWorktreeWorkBlock(fx.mainDir, { now: later });
  assert.deepStrictEqual([block.count, block.held], [1, 1], 'Test 35 FAIL: --close-session block');

  fs.writeFileSync(path.join(wt.dir, 'draft.txt'), 'uncommitted\n');
  const dirty = formatRecentWorktreeWork(listRecentWorktreeWork(fx.mainDir, { now: later }), fx.mainDir);
  assert.ok(dirty.entryLines[0].includes('— uncommitted changes, held for T-5 (in_progress) —'), `Test 35 FAIL: dirty label (${dirty.entryLines[0]})`);
  fs.rmSync(path.join(wt.dir, 'draft.txt'));

  const dry = runPruneCli(fx.mainDir, ['--mtime-threshold', '0']);
  assert.ok(/No prunable worktrees/.test(dry.stdout), 'Test 35 FAIL: nothing listed');
  assert.ok(/1 worktree\(s\) held for an unfinished task/.test(dry.stdout), `Test 35 FAIL: the dry run counts the held one (${dry.stdout})`);

  setBacklog(fx, backlogWith('merged'));
  assert.deepStrictEqual(listRecentWorktreeWork(fx.mainDir, { now: later }), [], 'Test 35 FAIL: released and old is not listed');
  console.log('Test 35 passed: a held worktree is named by the close/handoff list and counted by the dry run.');
  cleanup(fx.tmp);
}

// ===========================================================================
// T-1108 — a merge commit ahead of main keeps a worktree out of the prune list.
// ===========================================================================

const headOf = (dir) => git(['rev-parse', 'HEAD'], dir).trim();
const plain = (text) => text.replace(/\x1b\[[0-9;]*m/g, '');

/** Run every named check and fail once, naming all that failed. */
function checkEach(testName, checks) {
  const failed = [];
  for (const [label, check] of Object.entries(checks)) {
    try {
      check();
    } catch (err) {
      failed.push(label);
      console.log(`${testName} ${label}: FAILED — ${err.message.split('\n')[0]}`);
    }
  }
  assert.deepStrictEqual(failed, [], `${testName} FAIL: ${failed.join(', ')}`);
}

/** Entry, report line and dry-run line of one worktree (on a branch or detached), at a zero mtime threshold. */
function observeMerge(fx, wt) {
  const dir = fs.realpathSync(wt.dir);
  const entry = classifyWorktrees(fx.mainDir, { mainRef: 'main', mtimeThresholdMs: 0 })
    .find((e) => fs.realpathSync(e.path) === dir);
  const key = `[${entry.branch || entry.head}]`;
  const report = runWorktreeReportCli(fx.mainDir, ['--mtime-threshold', '0']);
  assert.strictEqual(report.status, 0, `report exit (stderr: ${report.stderr})`);
  const lines = plain(report.stdout).split('\n');
  const dry = runPruneCli(fx.mainDir, ['--mtime-threshold', '0']);
  assert.strictEqual(dry.status, 0, `dry run exit (stderr: ${dry.stderr})`);
  return {
    entry,
    reportLine: lines[lines.findIndex((l) => l.includes(key)) + 1],
    dryLine: plain(dry.stdout).split('\n').find((l) => l.includes(key)),
  };
}

/** The four values of a withheld merge, the report token, no dry-run line, and a real prune that leaves it. */
function assertMergeWithholds(label, fx, wt, mergeHash) {
  const seen = observeMerge(fx, wt);
  const { classification, integratedVia, prunable, mergeAhead } = seen.entry;
  console.log(`Test 37 ${label}: ${classification} via=${integratedVia} prunable=${prunable} mergeAhead=${JSON.stringify(mergeAhead)}\n  merge: ${mergeHash}\n  report: ${seen.reportLine.trim()}\n  dry-run line: ${seen.dryLine}`);
  assert.deepStrictEqual(
    { classification, integratedVia, prunable, mergeAhead },
    { classification: 'unintegrated', integratedVia: null, prunable: false, mergeAhead: { commit: mergeHash } },
    `${label}: the four values`
  );
  const token = / merge-ahead=([0-9a-f]{8,64})$/.exec(seen.reportLine);
  assert.ok(token && mergeHash.startsWith(token[1]), `${label}: the report line ends with the token (${seen.reportLine})`);
  assert.strictEqual(seen.dryLine, undefined, `${label}: the dry run has no line`);
  const real = runPruneCli(fx.mainDir, ['--yes', '--mtime-threshold', '0']);
  assert.strictEqual(real.status, 0, `${label}: real prune exit (${real.stderr})`);
  assert.ok(fs.existsSync(wt.dir), `${label}: the directory survives --yes`);
}

/** Build one input in its own fixture, check it, clean up. */
function mergeInput(label, build) {
  return () => {
    const fx = makePickFixture();
    try {
      const wt = addPickWorktree(fx, 'merge-input');
      const { mergeHash, after } = build(fx, wt);
      assertMergeWithholds(label, fx, wt, mergeHash);
      if (after) after(fx, wt);
    } finally {
      cleanup(fx.tmp);
    }
  };
}

/** The own-change input: main gains a commit, the branch merges it and adds own.txt in the merge commit. */
function buildOwnChange(fx, wt) {
  moveMain(fx);
  mergeWithOwnChange(wt.dir);
  return headOf(wt.dir);
}

function buildAutomaticMerge(fx, wt) {
  moveMain(fx);
  git(['merge', '-q', '--no-ff', '--no-edit', 'main'], wt.dir);
  return headOf(wt.dir);
}

// Test 36 (T-1108) — findMergeAhead() takes only empty output as "no merge": a failed call or any other output is
// unreadable, never null.
{
  const hash40 = 'a1'.repeat(20);
  const hash64 = 'b2'.repeat(32);
  const prints = (out) => findMergeAhead(() => out, 'main', 'refs/heads/sample');
  const asked = [];
  assert.strictEqual(findMergeAhead((args) => { asked.push(args); return ''; }, 'main', 'refs/heads/sample'), null, 'Test 36 FAIL: empty output');
  assert.deepStrictEqual(asked, [['rev-list', '--min-parents=2', '--max-count=1', 'main..refs/heads/sample', '--']], 'Test 36 FAIL: one argv call');
  assert.strictEqual(prints(`${hash40}\n`), hash40, 'Test 36 FAIL: a 40-digit hash');
  assert.strictEqual(prints(`${hash64}\n`), hash64, 'Test 36 FAIL: a 64-digit hash');
  checkEach('Test 36', {
    'runner that throws': () => {
      const result = findMergeAhead(() => { throw new Error('boom'); }, 'main', 'refs/heads/sample');
      assert.strictEqual(result, 'unreadable', `got ${result}`);
    },
    'runner that prints a line that is not a hash': () => {
      const result = prints('gpg: Signature made\n');
      assert.strictEqual(result, 'unreadable', `got ${result}`);
    },
    'two hashes': () => assert.strictEqual(prints(`${hash40}\n${hash40}\n`), 'unreadable'),
    'text before a hash': () => assert.strictEqual(prints(`note ${hash40}\n`), 'unreadable'),
    'short hash': () => assert.strictEqual(prints('a1b2c3d\n'), 'unreadable'),
    'upper-case hash': () => assert.strictEqual(prints(`${hash40.toUpperCase()}\n`), 'unreadable'),
    'blank line': () => assert.strictEqual(prints('\n'), 'unreadable'),
  });
  console.log('Test 36 passed: only empty output means no merge; a failed or unparsable answer is unreadable.');
}

// Test 37 (T-1108) — every shape of an unheld merge ahead of main withholds, an automatic merge included.
{
  checkEach('Test 37', {
    'own-change': mergeInput('own-change', (fx, wt) => ({
      mergeHash: buildOwnChange(fx, wt),
      after: () => {
        assert.strictEqual(git(['rev-parse', `refs/heads/${wt.branch}`], fx.mainDir).trim(), headOf(wt.dir), 'own-change: the branch survives --yes');
        const log = git(['log', '--all', '--oneline', '--', 'own.txt'], fx.mainDir).trim();
        console.log(`Test 37 own-change git log --all --oneline -- own.txt: ${log}`);
        assert.ok(log.includes('merge with its own change'), 'own-change: git log --all still lists the merge');
      },
    })),
    automatic: mergeInput('automatic', (fx, wt) => ({ mergeHash: buildAutomaticMerge(fx, wt) })),
    landed: mergeInput('landed', (fx, wt) => {
      const mergeHash = buildAutomaticMerge(fx, wt);
      fileCommit(wt.dir, 'landed.txt', 'work after the merge');
      const pick = runIntegrateCli(fx.mainDir, ['--branch', wt.branch]);
      assert.strictEqual(pick.status, 0, `fixture error: --integrate (${pick.stdout}\n${pick.stderr})`);
      const out = plain(pick.stdout);
      console.log(`Test 37 landed --integrate:\n  ${out.split('\n').filter((l) => /^(not picked|integrated):/.test(l)).join('\n  ')}`);
      assert.ok(out.includes(`not picked: ${mergeHash.slice(0, 7)}`), 'fixture error: the not picked line for the merge');
      assert.ok(/^integrated: [0-9a-f]+/m.test(out), 'fixture error: an integrated line for the commit');
      return { mergeHash };
    }),
    octopus: mergeInput('octopus', (fx, wt) => {
      for (const side of ['side-one', 'side-two']) {
        git(['checkout', '-q', '-b', side, 'main'], fx.mainDir);
        fileCommit(fx.mainDir, `${side}.txt`, `${side} work`);
        git(['checkout', '-q', 'main'], fx.mainDir);
      }
      moveMain(fx);
      git(['cherry-pick', 'side-one', 'side-two'], fx.mainDir);
      git(['merge', '-q', '--no-ff', '--no-edit', 'side-one', 'side-two'], wt.dir);
      const parents = git(['rev-list', '--parents', '-n1', 'HEAD'], wt.dir).trim().split(' ').length - 1;
      console.log(`Test 37 octopus parents: ${parents}`);
      assert.strictEqual(parents, 3, 'fixture error: an octopus merge');
      assert.strictEqual(getPatchEquivalenceStatus(fx.mainDir, 'main', `refs/heads/${wt.branch}`), 'integrated', 'fixture error: main holds both side patches');
      return { mergeHash: headOf(wt.dir) };
    }),
    detached: mergeInput('detached', (fx, wt) => {
      const mergeHash = buildOwnChange(fx, wt);
      git(['checkout', '-q', '--detach'], wt.dir);
      git(['branch', '-q', '-D', wt.branch], fx.mainDir);
      const entry = classifyWorktrees(fx.mainDir).find((e) => e.head === mergeHash);
      assert.ok(entry && entry.branch === null, 'fixture error: a detached worktree at the merge');
      return { mergeHash };
    }),
    hold: mergeInput('hold', (fx, wt) => {
      emptyCommit(wt.dir, HOLD_SUBJECT);
      const mergeHash = buildOwnChange(fx, wt);
      setBacklog(fx, backlogWith('merged'));
      return { mergeHash };
    }),
  });
  console.log('Test 37 passed: a merge ahead of main withholds on every shape.');
}

// Test 38 (T-1108) — no merge ahead: the values of before, with mergeAhead null.
{
  const fx = makePickFixture();
  const merged = addPickWorktree(fx, 'real-merge');
  buildOwnChange(fx, merged);
  git(['merge', '-q', '--no-ff', '--no-edit', merged.branch], fx.mainDir);
  const bare = addPickWorktree(fx, 'nothing-ahead');
  const picked = addPickWorktree(fx, 'recorded');
  editSharedLine(picked.dir, 5, 'worktree five');
  commitShared(picked.dir, 'work to pick');
  editSharedLine(fx.mainDir, 3, 'main three');
  commitShared(fx.mainDir, 'main edits a line two lines away');
  const pick = runIntegrateCli(fx.mainDir, ['--branch', picked.branch]);
  assert.strictEqual(pick.status, 0, `fixture error: --integrate (${pick.stderr})`);
  const unlanded = addPickWorktree(fx, 'unlanded');
  fileCommit(unlanded.dir, 'unlanded.txt', 'work not landed');
  const dirty = addPickWorktree(fx, 'dirty');
  fs.writeFileSync(path.join(dirty.dir, 'draft.txt'), 'uncommitted\n');

  checkEach('Test 38', Object.fromEntries([
    ['real-merge', merged, 'clean-and-integrated', 'patch-equivalence', true],
    ['no commit ahead', bare, 'clean-and-integrated', 'patch-equivalence', true],
    ['recorded pick', picked, 'clean-and-integrated', 'recorded-pick', true],
    ['unlanded file commit', unlanded, 'unintegrated', null, false],
    ['dirty', dirty, 'dirty', null, false],
  ].map(([label, wt, classification, integratedVia, prunable]) => [label, () => {
    const entry = entryFor(fx, wt.branch, { mtimeThresholdMs: 0 });
    const seen = { classification: entry.classification, integratedVia: entry.integratedVia, prunable: entry.prunable, mergeAhead: entry.mergeAhead };
    console.log(`Test 38 ${label}: ${JSON.stringify(seen)}`);
    assert.deepStrictEqual(seen, { classification, integratedVia, prunable, mergeAhead: null });
  }])));
  console.log('Test 38 passed: without a merge ahead the values are those of before.');
  cleanup(fx.tmp);
}

// Test 39 (T-1108) — the merge question is asked only for a worktree that would otherwise read
// clean-and-integrated, once; an unreadable answer withholds; the surfaces name the merge.
{
  const fx = makePickFixture();
  const bare = addPickWorktree(fx, 'nothing-ahead');
  const unlanded = addPickWorktree(fx, 'unlanded');
  fileCommit(unlanded.dir, 'unlanded.txt', 'work not landed');
  const dirty = addPickWorktree(fx, 'dirty');
  fs.writeFileSync(path.join(dirty.dir, 'draft.txt'), 'uncommitted\n');
  const calls = path.join(fx.tmp, 'calls.log');
  const counting = gitShim(fx, 'count', `printf '%s\\n' "$*" >> "${calls}"`);
  assert.strictEqual(runCliWith(counting, WORKTREE_REPORT_SCRIPT, []).status, 0, 'Test 39 FAIL: report');
  const asked = fs.readFileSync(calls, 'utf8').split('\n').filter((l) => l.includes('--min-parents=2'));
  console.log(`Test 39 merge questions: ${JSON.stringify(asked)}`);
  assert.deepStrictEqual(asked, [`rev-list --min-parents=2 --max-count=1 refs/heads/main..refs/heads/${bare.branch} --`], 'Test 39 FAIL: only the worktree with nothing ahead is asked, once');

  const question = 'case "$*" in "rev-list --min-parents=2 "*)';
  for (const [label, body] of [
    ['failed', `${question} exit 128;; esac`],
    ['not-a-hash', `${question} echo 'gpg: Signature made'; exit 0;; esac`],
  ]) {
    const env = gitShim(fx, label, body);
    const json = JSON.parse(runCliWith(env, WORKTREE_REPORT_SCRIPT, ['--json', '--mtime-threshold', '0']).stdout);
    const entry = json.entries.find((e) => e.branch === bare.branch);
    const lines = plain(runCliWith(env, WORKTREE_REPORT_SCRIPT, ['--mtime-threshold', '0']).stdout).split('\n');
    const line = lines[lines.findIndex((l) => l.includes(`[${bare.branch}]`)) + 1];
    console.log(`Test 39 ${label} answer: ${entry.classification} mergeAhead=${JSON.stringify(entry.mergeAhead)}\n  report: ${line.trim()}`);
    assert.strictEqual(entry.classification, 'unintegrated', `Test 39 FAIL (${label}): classification`);
    assert.strictEqual(entry.integratedVia, null, `Test 39 FAIL (${label}): via`);
    assert.strictEqual(entry.prunable, false, `Test 39 FAIL (${label}): prunable`);
    assert.deepStrictEqual(entry.mergeAhead, { commit: null }, `Test 39 FAIL (${label}): mergeAhead`);
    assert.ok(line.endsWith(' merge-ahead=unreadable'), `Test 39 FAIL (${label}): token (${line})`);
    assert.strictEqual(json.entries.find((e) => e.branch === dirty.branch).classification, 'dirty', `Test 39 FAIL (${label}): dirty keeps precedence`);
    const real = runCliWith(env, PRUNE_SCRIPT, ['--yes', '--mtime-threshold', '0']);
    assert.strictEqual(real.status, 0, `Test 39 FAIL (${label}): prune exit`);
    assert.ok(fs.existsSync(bare.dir), `Test 39 FAIL (${label}): the worktree stays`);
  }

  // held-for and merge-ahead together, and the suggestion beside one prunable worktree.
  const both = addPickWorktree(fx, 'both');
  emptyCommit(both.dir, HOLD_SUBJECT);
  const mergeHash = buildOwnChange(fx, both);
  setBacklog(fx, backlogWith('in_progress'));
  const seen = observeMerge(fx, both);
  console.log(`Test 39 held and merged: ${seen.reportLine.trim()}`);
  assert.ok(seen.reportLine.endsWith(` prunable=false held-for=T-5 merge-ahead=${mergeHash.slice(0, 12)}`), `Test 39 FAIL: token order (${seen.reportLine})`);
  setBacklog(fx, backlogWith('merged'));
  const pair = classifyWorktrees(fx.mainDir, { mtimeThresholdMs: 0 }).filter((e) => [bare.branch, both.branch].includes(e.branch));
  assert.deepStrictEqual(pair.map((e) => e.prunable).sort(), [false, true], 'fixture error: one withheld, one prunable');
  const suggestion = formatWorktreePruneSuggestion(pair);
  console.log(`Test 39 suggestion: ${suggestion}`);
  assert.ok(suggestion.includes('to preview 1 removable worktree(s); re-run'), `Test 39 FAIL: one removable and no held-back clause (${suggestion})`);

  const reportHelp = runWorktreeReportCli(fx.mainDir, ['--help']).stdout;
  assert.ok(reportHelp.includes('merge-ahead=<hash|unreadable>') && !reportHelp.includes('counts as work'), `Test 39 FAIL: report usage (${reportHelp})`);
  assert.ok(runPruneCli(fx.mainDir, ['--help']).stdout.includes('merge commit ahead of main is never removed'), 'Test 39 FAIL: prune usage');
  console.log('Test 39 passed: one merge question only where it matters, an unreadable answer withholds, and the surfaces name the merge.');
  cleanup(fx.tmp);
}

console.log('All T-559/T-633/T-710/T-899/T-1047 assertions passed.');
