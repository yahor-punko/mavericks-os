'use strict';
// Regression test: T-995 — listRecentWorktreeWork(): the helper behind the
// "recent work not on main" block of --close-session and --handoff.
//
// Contract under test (from the acceptance criteria, not from observed output):
//   - one entry per linked worktree whose last change is inside the 60-minute
//     window and that is dirty, unintegrated, or clean with a directory
//     created inside the window;
//   - last change = newest of the tip commit time, the mtime of the paths git
//     status lists, and the directory mtime;
//   - entry = branch, class, age in minutes, id of the task whose TASK_STATUS
//     block names the branch (or null);
//   - not a repository / unresolvable main ref: empty list, no throw.
//
// This file also exports the fixture builder the close-session and handoff
// tests reuse; its assertions run only when the file is executed directly.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  generateProcessStateMd,
  listRecentWorktreeWork,
  formatRecentWorktreeWork,
  RECENT_WORKTREE_WORK_WINDOW_MINUTES,
  RECENT_WORKTREE_WORK_WINDOW_MS,
  WORKTREE_PRUNE_MTIME_THRESHOLD_MS,
} = require('./mavp-operator-lib.js');

const HOUR_MS = 60 * 60 * 1000;
const THREE_HOURS_MS = 3 * HOUR_MS;

function iso(ms) {
  return new Date(ms).toISOString();
}

function git(args, cwd, whenMs) {
  const env = { ...process.env };
  if (whenMs != null) {
    env.GIT_AUTHOR_DATE = iso(whenMs);
    env.GIT_COMMITTER_DATE = iso(whenMs);
  }
  return execFileSync('git', args, { cwd, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
}

function setTime(p, whenMs) {
  const d = new Date(whenMs);
  fs.utimesSync(p, d, d);
}

/**
 * Fixture repository (initial branch pinned: main, or the name passed in). Every commit on main is
 * dated three hours back, so a worktree's tip time only counts as recent when
 * the worktree made a commit of its own. TASK_STATUS.md names two branches.
 * Linked worktrees are created under <main>/.claude/worktrees/ by the
 * add* helpers below.
 */
function makeRecentFixture(mainBranch = 'main') {
  const now = Date.now();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t995-fixture-'));
  const mainDir = path.join(tmp, 'main');
  fs.mkdirSync(mainDir);
  git(['init', '-q', '-b', mainBranch], mainDir);
  git(['config', 'user.email', 'demo@example.invalid'], mainDir);
  git(['config', 'user.name', 'Fixture User'], mainDir);
  fs.writeFileSync(path.join(mainDir, 'base.txt'), 'base\n');
  fs.writeFileSync(path.join(mainDir, 'BACKLOG.md'),
    ['# Backlog', '', '## Active Wave — Wave 1', '',
      '### T-001 — Fixture task one', '', '- **Status:** in_progress', '- **Owner role:** developer',
      '- **Verification type:** artifact', '',
      '### T-002 — Fixture task two', '', '- **Status:** in_progress', '- **Owner role:** developer',
      '- **Verification type:** artifact', ''].join('\n'));
  fs.writeFileSync(path.join(mainDir, 'TASK_STATUS.md'), [
    '# Task Status', '', '## Active tasks', '',
    '### T-001 — Fixture task one', '',
    '- **Status:** in_progress', '- **Owner role:** developer', '- **Verification type:** artifact',
    '- **Notes:** developer works on branch worktree-agent-dirty-now in a worktree.', '',
    '### T-002 — Fixture task two', '',
    '- **Status:** in_progress', '- **Owner role:** developer', '- **Verification type:** artifact',
    '- **Notes:** a sibling branch named worktree-agent-dirty-now-extra, a longer name.', '',
    '## Recently completed tasks', '',
  ].join('\n'));
  fs.writeFileSync(path.join(mainDir, 'PROCESS_STATE.json'), JSON.stringify({
    initiative: 'fixture', stage: 'execution', wave: 1, wave_status: 'execution',
    wave_goal: 'fixture wave goal', parked_waves: [], active_slices: [], next_action: null,
    blocker: null, stage_owner: 'main_agent', last_task_id: 2, last_updated: '2020-01-01',
    deploy_contours: 0, wave_summary: null, rechecks: [],
  }, null, 2) + '\n');
  // --handoff reads PROCESS_STATE.md; generate it from the JSON like the operator does.
  generateProcessStateMd(path.join(mainDir, 'PROCESS_STATE.json'), path.join(mainDir, 'PROCESS_STATE.md'));
  git(['add', '-A'], mainDir);
  git(['commit', '-q', '-m', 'fixture: initial state'], mainDir, now - THREE_HOURS_MS);
  fs.mkdirSync(path.join(mainDir, '.claude', 'worktrees'), { recursive: true });
  return { tmp, mainDir, now };
}

function addWorktree(fx, name, branch) {
  const dir = path.join(fx.mainDir, '.claude', 'worktrees', name);
  git(['worktree', 'add', '-q', '-b', branch || `worktree-${name}`, dir], fx.mainDir);
  return dir;
}

/** A worktree whose file was edited just now (dirty). */
function addDirtyNow(fx) {
  const dir = addWorktree(fx, 'agent-dirty-now', 'worktree-agent-dirty-now');
  fs.appendFileSync(path.join(dir, 'base.txt'), 'edit now\n');
  return dir;
}

/** A worktree with a commit made just now that is not on main. */
function addUnintegratedNow(fx) {
  const dir = addWorktree(fx, 'agent-unintegrated-now');
  fs.writeFileSync(path.join(dir, 'new-work.txt'), 'work\n');
  git(['add', '-A'], dir);
  git(['commit', '-q', '-m', 'work now'], dir, fx.now);
  return dir;
}

/** An unintegrated worktree whose commit, file and directory are all three hours old. */
function addUnintegratedOld(fx) {
  const dir = addWorktree(fx, 'agent-unintegrated-old');
  const file = path.join(dir, 'old-work.txt');
  fs.writeFileSync(file, 'old work\n');
  git(['add', '-A'], dir);
  git(['commit', '-q', '-m', 'work three hours ago'], dir, fx.now - THREE_HOURS_MS);
  setTime(file, fx.now - THREE_HOURS_MS);
  setTime(dir, fx.now - THREE_HOURS_MS);
  return dir;
}

/** A dirty worktree whose changed file and directory are three hours old. */
function addDirtyOld(fx) {
  const dir = addWorktree(fx, 'agent-dirty-old');
  const file = path.join(dir, 'base.txt');
  fs.appendFileSync(file, 'old edit\n');
  setTime(file, fx.now - THREE_HOURS_MS);
  setTime(dir, fx.now - THREE_HOURS_MS);
  return dir;
}

function cleanup(fx) {
  fs.rmSync(fx.tmp, { recursive: true, force: true });
}

module.exports = {
  HOUR_MS, THREE_HOURS_MS, git, setTime, makeRecentFixture, addWorktree,
  addDirtyNow, addUnintegratedNow, addUnintegratedOld, addDirtyOld, cleanup,
};

if (require.main === module) {
  const byBranch = (entries) => new Map(entries.map((e) => [e.branch, e]));

  // Test 1 — the window constant is its own 60-minute constant.
  assert.strictEqual(RECENT_WORKTREE_WORK_WINDOW_MINUTES, 60, 'Test 1 FAIL: window is 60 minutes');
  assert.strictEqual(RECENT_WORKTREE_WORK_WINDOW_MS, 60 * 60 * 1000, 'Test 1 FAIL: window ms');
  console.log('Test 1 passed: the recent-work window is its own 60-minute constant.');
  void WORKTREE_PRUNE_MTIME_THRESHOLD_MS;

  // Test 2 — the four named cases: dirty now and unintegrated now are listed,
  // the two three-hours-back ones are not; the primary checkout is never listed
  // even when it is dirty.
  {
    const fx = makeRecentFixture();
    addDirtyNow(fx);
    addUnintegratedNow(fx);
    addUnintegratedOld(fx);
    addDirtyOld(fx);
    fs.appendFileSync(path.join(fx.mainDir, 'base.txt'), 'primary checkout edit\n');

    const entries = listRecentWorktreeWork(fx.mainDir, { now: Date.now() });
    const map = byBranch(entries);
    assert.deepStrictEqual([...map.keys()].sort(), ['worktree-agent-dirty-now', 'worktree-agent-unintegrated-now'],
      `Test 2 FAIL: expected exactly the two recent worktrees, got ${JSON.stringify([...map.keys()])}`);
    assert.strictEqual(map.get('worktree-agent-dirty-now').classification, 'dirty', 'Test 2 FAIL: dirty class');
    assert.strictEqual(map.get('worktree-agent-unintegrated-now').classification, 'unintegrated', 'Test 2 FAIL: unintegrated class');
    for (const e of entries) {
      assert.ok(Number.isInteger(e.ageMinutes) && e.ageMinutes >= 0 && e.ageMinutes < 2, `Test 2 FAIL: age in minutes, got ${e.ageMinutes}`);
      assert.ok(e.lastChangeMs > Date.now() - 2 * 60 * 1000, 'Test 2 FAIL: last change recent');
    }
    console.log('Test 2 passed: dirty-now and unintegrated-now listed; unintegrated and dirty three hours back not; primary not.');
    cleanup(fx);
  }

  // Test 3 — task id: the block that names the branch as a whole token wins; a
  // longer branch name that merely starts with it does not; no block = null.
  {
    const fx = makeRecentFixture();
    addDirtyNow(fx);
    addUnintegratedNow(fx);
    const map = byBranch(listRecentWorktreeWork(fx.mainDir, { now: Date.now() }));
    assert.strictEqual(map.get('worktree-agent-dirty-now').taskId, 'T-001', 'Test 3 FAIL: T-001 names the branch');
    assert.strictEqual(map.get('worktree-agent-unintegrated-now').taskId, null, 'Test 3 FAIL: no task names this branch');
    const dirtyExtra = addWorktree(fx, 'agent-dirty-now-extra-2', 'worktree-agent-dirty-now-extra');
    fs.appendFileSync(path.join(dirtyExtra, 'base.txt'), 'x\n');
    const map2 = byBranch(listRecentWorktreeWork(fx.mainDir, { now: Date.now() }));
    assert.strictEqual(map2.get('worktree-agent-dirty-now-extra').taskId, 'T-002', 'Test 3 FAIL: T-002 names the longer branch');
    assert.strictEqual(map2.get('worktree-agent-dirty-now').taskId, 'T-001', 'Test 3 FAIL: a longer name must not steal the shorter branch');
    console.log('Test 3 passed: task id is the block naming the branch as a whole token, else null.');
    cleanup(fx);
  }

  // Test 4 — a clean worktree is listed only while its directory is newly
  // created. `now` is moved forward so the directory is older than the window
  // while a directory mtime inside the window keeps its last change recent.
  {
    const fx = makeRecentFixture();
    const dir = addWorktree(fx, 'agent-clean-new');
    const realNow = Date.now();
    const fresh = listRecentWorktreeWork(fx.mainDir, { now: realNow });
    assert.strictEqual(fresh.length, 1, `Test 4 FAIL: a just-created clean worktree is listed, got ${fresh.length}`);
    assert.strictEqual(fresh[0].classification, 'clean-and-integrated', 'Test 4 FAIL: class is clean');
    const later = realNow + 90 * 60 * 1000;
    setTime(dir, later - 30 * 60 * 1000); // last change 30 minutes before `later`, created 90 before
    const stale = listRecentWorktreeWork(fx.mainDir, { now: later });
    assert.strictEqual(stale.length, 0, `Test 4 FAIL: clean and created outside the window must not be listed, got ${stale.length}`);
    console.log('Test 4 passed: a clean worktree is listed only while its directory is newly created.');
    cleanup(fx);
  }

  // Test 5 — last change takes the mtime of the paths git status lists, not
  // only the directory's: an edit inside an untracked directory leaves every
  // directory mtime old, and still counts. Backdating the file too unlists it.
  {
    const fx = makeRecentFixture();
    const dir = addWorktree(fx, 'agent-nested');
    const nested = path.join(dir, 'newdir', 'sub');
    fs.mkdirSync(nested, { recursive: true });
    const file = path.join(nested, 'file.txt');
    fs.writeFileSync(file, 'nested\n');
    const old = fx.now - THREE_HOURS_MS;
    for (const d of [nested, path.join(dir, 'newdir'), dir]) setTime(d, old);
    const listed = listRecentWorktreeWork(fx.mainDir, { now: Date.now() });
    assert.strictEqual(listed.length, 1, `Test 5 FAIL: a file edited now inside an untracked directory must be listed, got ${listed.length}`);
    assert.strictEqual(listed[0].classification, 'dirty', 'Test 5 FAIL: dirty class');
    setTime(file, old);
    for (const d of [nested, path.join(dir, 'newdir'), dir]) setTime(d, old);
    const unlisted = listRecentWorktreeWork(fx.mainDir, { now: Date.now() });
    assert.strictEqual(unlisted.length, 0, `Test 5 FAIL: all three hours old must not be listed, got ${unlisted.length}`);
    console.log('Test 5 passed: an untracked directory is expanded to its files; their mtimes decide the last change.');
    cleanup(fx);
  }

  // Test 6 — no linked worktree: empty list. Not a repository and an
  // unresolvable main ref: empty list, no throw.
  {
    const fx = makeRecentFixture();
    assert.deepStrictEqual(listRecentWorktreeWork(fx.mainDir, { now: Date.now() }), [], 'Test 6 FAIL: no linked worktree');
    addDirtyNow(fx);
    assert.strictEqual(listRecentWorktreeWork(fx.mainDir, { now: Date.now() }).length, 1, 'Test 6 FAIL: control listed');
    assert.deepStrictEqual(listRecentWorktreeWork(fx.mainDir, { now: Date.now(), mainRef: 'no-such-ref' }), [],
      'Test 6 FAIL: unresolvable main ref');
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t995-nogit-'));
    assert.deepStrictEqual(listRecentWorktreeWork(plain), [], 'Test 6 FAIL: not a repository');
    assert.deepStrictEqual(listRecentWorktreeWork(path.join(plain, 'missing')), [], 'Test 6 FAIL: missing directory');
    assert.strictEqual(formatRecentWorktreeWork([]), null, 'Test 6 FAIL: an empty list formats to null');
    fs.rmSync(plain, { recursive: true, force: true });
    console.log('Test 6 passed: no worktree, no repository and an unresolvable main ref all give an empty list.');
    cleanup(fx);
  }

  // Test 7 — the formatted block names each entry and carries the rule text.
  {
    const fx = makeRecentFixture();
    addDirtyNow(fx);
    addUnintegratedNow(fx);
    const entries = listRecentWorktreeWork(fx.mainDir, { now: Date.now() });
    const fmt = formatRecentWorktreeWork(entries, fx.mainDir);
    assert.strictEqual(fmt.entryLines.length, 2, 'Test 7 FAIL: one line per entry');
    for (const e of entries) {
      assert.ok(fmt.entryLines.some((l) => l.includes(e.branch)), `Test 7 FAIL: ${e.branch} named`);
    }
    const text = [fmt.headline, ...fmt.entryLines, ...fmt.noteLines].join('\n');
    assert.ok(text.includes('the chat must not be ended'), 'Test 7 FAIL: must-not-end sentence');
    assert.ok(text.includes('docs/core/ORCHESTRATION_RULES.md'), 'Test 7 FAIL: cites the doc');
    assert.ok(text.includes('Session close with sub-agents in flight'), 'Test 7 FAIL: cites the section');
    assert.ok(text.includes('cannot tell whether a sub-agent is still running'), 'Test 7 FAIL: no liveness claim');
    assert.ok(text.includes('task T-001') && text.includes('task none'), 'Test 7 FAIL: task id or none per entry');
    console.log('Test 7 passed: the formatted block names every entry and cites the rule and section.');
    cleanup(fx);
  }

  // Test 8 — the git `locked` flag is not used, and the helper's comment says
  // why. Code with comments stripped must not mention it; the comment must.
  {
    const src = fs.readFileSync(path.join(__dirname, 'mavp-operator-lib.js'), 'utf8');
    const start = src.indexOf('T-995: recent work not on main, in linked worktrees');
    const end = src.indexOf('function formatRecentWorktreeWork');
    assert.ok(start > 0 && end > start, 'Test 8 FAIL: helper region located');
    const region = src.slice(start, end);
    const code = region.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.ok(!/locked/.test(code), 'Test 8 FAIL: the locked flag must not be used by the helper code');
    assert.ok(/`locked` flag[\s\S]*unverified/.test(region), 'Test 8 FAIL: the comment must say the lock link to a live agent is unverified');
    console.log('Test 8 passed: the locked flag is unused and the comment explains why.');
  }

  console.log('All T-995 helper assertions passed.');
}
