'use strict';
// Regression test: T-996 — the --agent JSON field `worktrees_uncommitted` and
// the one brief line built from it.
//
// Contract under test (from the acceptance criteria, not from observed output):
//   - one entry per linked worktree with uncommitted changes: branch, path
//     relative to the root, count of changed paths; always an array;
//   - the brief prints ONE line for it, naming the branch and pointing at the
//     orphaned-work rule (GAP B) and --worktree-report; no line when empty;
//   - a clean linked worktree holding a commit not on main, and a repository
//     with no linked worktree, both give an empty array and no line;
//   - read-only: the linked worktree's index file keeps its bytes and mtime
//     across a run, even when the index is stat-dirty (a plain `git status`
//     rewrites it in that state, which this test shows first);
//   - a root that is not a repository, a missing root and a never-a-project
//     root give an empty array and no throw.
//
// Fixture paths are built at runtime from os.tmpdir().

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const {
  listUncommittedWorktrees,
  renderSessionBrief,
  NEVER_PROJECT_VERSION_PLACEHOLDER,
  NEVER_PROJECT_ROOT_OVERRIDE_ENV,
} = require('./mavp-operator-lib.js');

const AGENT = path.join(__dirname, 'mavp-operator-agent.js');
const tmpRoots = [];
process.on('exit', () => {
  for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** A project repository (branch pinned) with the artifacts --agent reads. */
function makeProject({ version } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t996-')));
  tmpRoots.push(tmp);
  const root = path.join(tmp, 'proj');
  fs.mkdirSync(root);
  git(['init', '-q', '-b', 'main'], root);
  git(['config', 'user.email', 'demo@example.invalid'], root);
  git(['config', 'user.name', 'Fixture User'], root);
  fs.writeFileSync(path.join(root, 'BACKLOG.md'), '# BACKLOG\n\n## Active Wave\n\n');
  fs.writeFileSync(path.join(root, 'TASK_STATUS.md'), '# TASK_STATUS\n\n## Active tasks\n\n');
  const state = {
    initiative: 'Fixture initiative', stage: 'execution', wave: 3, wave_session: 1, wave_goal: null,
    active_slices: [], next_action: 'Open next wave', blocker: null, stage_owner: 'main_agent',
    last_task_id: 1, last_updated: '2026-01-01', deploy_contours: 0, rechecks: [],
  };
  if (version) state.mavericks_version = version;
  fs.writeFileSync(path.join(root, 'PROCESS_STATE.json'), `${JSON.stringify(state, null, 2)}\n`);
  fs.writeFileSync(path.join(root, 'a.txt'), 'alpha\n');
  fs.writeFileSync(path.join(root, 'b.txt'), 'beta\n');
  git(['add', '-A'], root);
  git(['commit', '-q', '-m', 'fixture: initial state'], root);
  return { tmp, root };
}

/** A linked worktree on a new branch, created under <root>/.claude/worktrees/. */
function addWorktree(root, name) {
  const dir = path.join(root, '.claude', 'worktrees', name);
  git(['worktree', 'add', '-q', '-b', `branch-${name}`, dir], root);
  return dir;
}

function runAgent(root, args, extraEnv) {
  const home = path.join(root, '..', 'home');
  fs.mkdirSync(home, { recursive: true });
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    MAVERICKS_PROJECT_ROOT: root,
    MAVERICKS_USER_GLOBAL_SETTINGS_PATH: path.join(home, 'no-such-user-settings.json'),
    ...(extraEnv || {}),
  };
  delete env.MAVERICKS_SCRIPTS;
  if (!extraEnv || !(NEVER_PROJECT_ROOT_OVERRIDE_ENV in extraEnv)) delete env[NEVER_PROJECT_ROOT_OVERRIDE_ENV];
  const r = spawnSync(process.execPath, [AGENT, ...args], {
    cwd: fs.existsSync(root) ? root : os.tmpdir(), env, encoding: 'utf8', timeout: 30000, input: '',
  });
  assert.strictEqual(r.status, 0, `agent exited ${r.status}: ${r.stderr}`);
  return r.stdout;
}

const agentJson = (root, extraEnv) => JSON.parse(runAgent(root, [], extraEnv));
const agentBrief = (root, extraEnv) => runAgent(root, ['--brief'], extraEnv);
const noteLines = (brief) => brief.split('\n').filter((l) => /worktree/i.test(l) && /Uncommitted/.test(l));

let passed = 0;
const failures = [];
function check(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) {
    failures.push(name);
    console.log(`not ok - ${name}\n  ${String((error && error.stack) || error).split('\n').join('\n  ')}`);
  }
}

// ---- (2) one edited linked worktree ---------------------------------------
check('one linked worktree with an edited file: one entry, branch, relative path, count', () => {
  const { root } = makeProject();
  const wt = addWorktree(root, 'edited');
  fs.writeFileSync(path.join(wt, 'b.txt'), 'beta changed\n');
  fs.writeFileSync(path.join(wt, 'new-untracked.txt'), 'x\n');
  const entries = listUncommittedWorktrees(root);
  assert.deepStrictEqual(entries, [
    { branch: 'branch-edited', path: path.join('.claude', 'worktrees', 'edited'), changed_paths: 2 },
  ]);
  const json = agentJson(root);
  assert.deepStrictEqual(json.worktrees_uncommitted, entries);
});

check('the brief prints exactly one line naming the branch, GAP B and --worktree-report', () => {
  const { root } = makeProject();
  const wt = addWorktree(root, 'edited');
  fs.writeFileSync(path.join(wt, 'b.txt'), 'beta changed\n');
  const brief = agentBrief(root);
  const lines = noteLines(brief);
  assert.strictEqual(lines.length, 1, `expected one line, got:\n${brief}`);
  assert.ok(lines[0].includes('branch-edited'), lines[0]);
  assert.ok(lines[0].includes('GAP B'), lines[0]);
  assert.ok(lines[0].includes('--worktree-report'), lines[0]);
  assert.ok(!/abandon|orphan/i.test(lines[0]), `the line must not call the work abandoned: ${lines[0]}`);
  console.log(`  rendered: ${lines[0]}`);
});

check('existing keys are unchanged: the JSON keeps every key it had, plus the new one', () => {
  const { root } = makeProject();
  const json = agentJson(root);
  for (const key of ['initiative', 'stage', 'permission_mode', 'active_slices', 'next_action', 'blocker', 'last_updated']) {
    assert.ok(key in json, `missing existing key ${key}`);
  }
  assert.ok(Array.isArray(json.worktrees_uncommitted));
});

// ---- (2) empty cases ----------------------------------------------------------
check('clean linked worktree with a commit not on main: empty array, no line', () => {
  const { root } = makeProject();
  const wt = addWorktree(root, 'committed');
  fs.writeFileSync(path.join(wt, 'b.txt'), 'beta changed\n');
  git(['commit', '-q', '-a', '-m', 'work in the worktree'], wt);
  assert.deepStrictEqual(listUncommittedWorktrees(root), []);
  assert.deepStrictEqual(agentJson(root).worktrees_uncommitted, []);
  assert.strictEqual(noteLines(agentBrief(root)).length, 0);
});

check('no linked worktree: empty array, no line', () => {
  const { root } = makeProject();
  fs.writeFileSync(path.join(root, 'a.txt'), 'primary checkout is edited, which is not listed\n');
  assert.deepStrictEqual(listUncommittedWorktrees(root), []);
  assert.deepStrictEqual(agentJson(root).worktrees_uncommitted, []);
  assert.strictEqual(noteLines(agentBrief(root)).length, 0);
});

check('many entries stay on one line: three named, the rest counted', () => {
  const out = renderSessionBrief({
    wave: 1, planned_tasks: [], active_slices: [], next_action: 'x',
    worktrees_uncommitted: ['a', 'b', 'c', 'd', 'e'].map((n, i) => ({ branch: `br-${n}`, path: `w/${n}`, changed_paths: i + 1 })),
  });
  const lines = noteLines(out);
  assert.strictEqual(lines.length, 1);
  assert.ok(lines[0].includes('br-a (1)') && lines[0].includes('br-c (3)') && lines[0].includes('+2 more'), lines[0]);
  assert.ok(!lines[0].includes('br-d'), lines[0]);
  const none = renderSessionBrief({ wave: 1, planned_tasks: [], active_slices: [], next_action: 'x', worktrees_uncommitted: [] });
  assert.strictEqual(noteLines(none).length, 0);
});

// ---- (3) read-only: the index file of the linked worktree ---------------------
function indexPathOf(wt) {
  const p = git(['rev-parse', '--git-path', 'index'], wt).trim();
  return path.isAbsolute(p) ? p : path.join(wt, p);
}
function indexFingerprint(p) {
  const st = fs.statSync(p, { bigint: true });
  return { bytes: fs.readFileSync(p).toString('hex'), mtimeNs: st.mtimeNs };
}
// Make the index stat-dirty without changing any content: the tracked file keeps
// its bytes but gets a different mtime than the index recorded for it.
function makeIndexStatDirty(wt, file) {
  const past = new Date(Date.now() - 3600 * 1000 - Math.floor(Math.random() * 1000) * 1000);
  fs.utimesSync(path.join(wt, file), past, past);
}

check('the linked worktree index keeps its bytes and mtime across a run (stat-dirty index)', () => {
  const { root } = makeProject();
  const wt = addWorktree(root, 'readonly');
  fs.writeFileSync(path.join(wt, 'b.txt'), 'beta changed\n'); // the uncommitted change that gets listed
  const idx = indexPathOf(wt);

  // Precondition: in this stat-dirty state a plain `git status` DOES rewrite the index.
  makeIndexStatDirty(wt, 'a.txt');
  const beforePlain = indexFingerprint(idx);
  git(['status', '--porcelain'], wt);
  const afterPlain = indexFingerprint(idx);
  assert.ok(
    afterPlain.bytes !== beforePlain.bytes || afterPlain.mtimeNs !== beforePlain.mtimeNs,
    'precondition failed: a plain git status did not rewrite the stat-dirty index, so this test could not detect a write'
  );

  // Same state again, then the surfaces under test.
  makeIndexStatDirty(wt, 'a.txt');
  const before = indexFingerprint(idx);
  const entries = listUncommittedWorktrees(root);
  assert.strictEqual(entries.length, 1, 'the edited worktree must still be listed');
  const json = agentJson(root);
  assert.strictEqual(json.worktrees_uncommitted.length, 1);
  agentBrief(root);
  const after = indexFingerprint(idx);
  assert.strictEqual(after.bytes, before.bytes, 'index bytes changed during the run');
  assert.strictEqual(after.mtimeNs, before.mtimeNs, 'index mtime changed during the run');
});

// ---- (4) degradation ------------------------------------------------------------
check('a root that is not a repository, and a missing root: empty array, no throw', () => {
  const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t996-plain-')));
  tmpRoots.push(plain);
  assert.deepStrictEqual(listUncommittedWorktrees(plain), []);
  assert.deepStrictEqual(listUncommittedWorktrees(path.join(plain, 'does-not-exist')), []);
  assert.deepStrictEqual(listUncommittedWorktrees(undefined), []);
  fs.writeFileSync(path.join(plain, 'BACKLOG.md'), '# BACKLOG\n\n## Active Wave\n\n');
  fs.writeFileSync(path.join(plain, 'TASK_STATUS.md'), '# TASK_STATUS\n\n## Active tasks\n\n');
  fs.writeFileSync(path.join(plain, 'PROCESS_STATE.json'), `${JSON.stringify({ wave: 1, active_slices: [], next_action: null })}\n`);
  assert.deepStrictEqual(agentJson(plain).worktrees_uncommitted, []);
});

check('a never-a-project root: empty array and no line, although a worktree is dirty', () => {
  const { root } = makeProject({ version: NEVER_PROJECT_VERSION_PLACEHOLDER });
  const wt = addWorktree(root, 'edited');
  fs.writeFileSync(path.join(wt, 'b.txt'), 'beta changed\n');
  assert.deepStrictEqual(agentJson(root).worktrees_uncommitted, []);
  assert.strictEqual(noteLines(agentBrief(root)).length, 0);
  // The same tree with the override env var is reported on, so the guard was the reason.
  const overridden = agentJson(root, { [NEVER_PROJECT_ROOT_OVERRIDE_ENV]: '1' });
  assert.strictEqual(overridden.worktrees_uncommitted.length, 1);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  console.log(`FAILED: ${failures.join(', ')}`);
  process.exit(1);
}
