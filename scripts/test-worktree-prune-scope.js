'use strict';
// Regression test: T-1109 - what --worktree-report and --prune-worktrees may see and remove.
//
// The rule under test: only a sub-agent worktree is listed or removed, that is a linked worktree whose real path
// lies inside .claude/worktrees of the project root and whose branch is not the main branch. The main side of every
// comparison is the full ref refs/heads/NAME, --prune-worktrees refuses from a linked worktree, and the function
// that deletes checks the rule again on a fresh `git worktree list`.
//
// Fixture repositories only, never the real one. Every input runs and is reported; the file fails at the end and
// names each input that failed. An argument selects inputs whose label starts with it. The helpers are exported for
// test-worktree-prune-safety.js, which holds the inputs of the first review round.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

// A git hook or a caller can hand these down; with them set every fixture command would act on that repository.
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete process.env[name];

const lib = require('./mavp-operator-lib.js');

const PRUNE = path.join(__dirname, 'mavp-operator-prune-worktrees.js');
const REPORT = path.join(__dirname, 'mavp-operator-worktree-report.js');
const CLOSE_SESSION = path.join(__dirname, 'mavp-operator-close-session.js');
const OVERRIDE = 'MAVERICKS_ALLOW_NEVER_PROJECT_ROOT';
const NOT_LISTED = /^(\d+) other worktree\(s\) not listed: outside \.claude\/worktrees of this root, or on the main branch; never removed by this command\.$/;

// --- fixtures ---------------------------------------------------------------

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const plain = (text) => text.replace(/\x1b\[[0-9;]*m/g, '');
const tipOf = (repo, branch) => git(['rev-parse', `refs/heads/${branch}`], repo);
const hasRef = (repo, ref) => spawnSync('git', ['show-ref', '--verify', '--quiet', ref], { cwd: repo }).status === 0;
const tmpDirs = [];

/** An ordinary repository at <tmp>/project with one commit on `branch`. */
function makeProject(branch = 'main') {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t1109-')));
  tmpDirs.push(tmp);
  const root = path.join(tmp, 'project');
  fs.mkdirSync(root);
  git(['init', '-q', '-b', branch], root);
  git(['config', 'user.email', 'demo@example.invalid'], root);
  git(['config', 'user.name', 'Fixture User'], root);
  fileCommit(root, 'base.txt', 'initial');
  return { tmp, root };
}

/** A bare repository at <tmp>/project.git whose worktree on main at <tmp>/work is the project root. */
function makeBareProject() {
  const { tmp, root: seed } = makeProject();
  const bare = path.join(tmp, 'project.git');
  git(['clone', '-q', '--bare', seed, bare], tmp);
  git(['config', 'user.email', 'demo@example.invalid'], bare);
  git(['config', 'user.name', 'Fixture User'], bare);
  const root = path.join(tmp, 'work');
  git(['worktree', 'add', '-q', root, 'main'], bare);
  return { tmp, bare, root };
}

function fileCommit(dir, name, message) {
  fs.writeFileSync(path.join(dir, name), `${message}\n`);
  git(['add', name], dir);
  git(['commit', '-q', '-m', message], dir);
  return git(['rev-parse', 'HEAD'], dir);
}

/** Add a linked worktree at `dir`; `branch` is created from main unless it exists. */
function addWorktree(repo, dir, branch) {
  const how = hasRef(repo, `refs/heads/${branch}`) ? [dir, branch] : ['-b', branch, dir, 'refs/heads/main'];
  git(['worktree', 'add', '-q', ...how], repo);
  return { dir, branch };
}

const agentDirOf = (root) => path.join(root, '.claude', 'worktrees');
const addAgent = (root, name) => addWorktree(root, path.join(agentDirOf(root), name), `worktree-agent-${name}`);

/** An agent worktree whose one commit is picked onto main in `mainDir` after main moved on. */
function addIntegrated(root, name, mainDir = root) {
  const wt = addAgent(root, name);
  const hash = fileCommit(wt.dir, `${name}.txt`, `work of ${name}`);
  fileCommit(mainDir, `progress-${name}.txt`, `main moves past ${name}`);
  git(['cherry-pick', hash], mainDir);
  return wt;
}

function addHeld(root, name) {
  const wt = addAgent(root, name);
  git(['commit', '-q', '--allow-empty', '-m', 'mavp-hold: T-5'], wt.dir);
  return wt;
}

/** BACKLOG.md with T-5 in progress; the heading is built at runtime (reserved shape). */
function writeBacklog(root) {
  const heading = `${'#'.repeat(3)} T-5 — Sample`;
  fs.writeFileSync(path.join(root, 'BACKLOG.md'), ['# Backlog', '', '## Active Wave', '', heading, '- **Status:** in_progress', ''].join('\n'));
}

// --- running the commands ---------------------------------------------------

function run(script, root, argv, { cwd = root, env = {} } = {}) {
  const base = { ...process.env };
  delete base[OVERRIDE];
  const res = spawnSync(process.execPath, [script, ...argv], {
    cwd,
    env: { ...base, MAVERICKS_PROJECT_ROOT: root, ...env },
    input: '',
    encoding: 'utf8',
  });
  return { status: res.status, stdout: plain(res.stdout), stderr: plain(res.stderr) };
}

const ZERO = ['--mtime-threshold', '0'];
const dryRun = (root, opts) => run(PRUNE, root, ZERO, opts);
const realRun = (root, opts) => run(PRUNE, root, ['--yes', ...ZERO], opts);
const report = (root, opts) => run(REPORT, root, ZERO, opts);
const removalLines = (stdout) => stdout.split('\n').map((l) => l.trim()).filter((l) => /^[✓⚠✗] /.test(l));
const notListedLines = (stdout) => stdout.split('\n').filter((l) => NOT_LISTED.test(l));

function assertAll(checks) {
  const failed = checks.filter(([ok]) => !ok).map(([, what]) => what);
  assert.deepStrictEqual(failed, [], failed.join('; '));
}

/**
 * Take the four surfaces over `root` and check that no worktree of `kept` is listed, counted or removed by any of
 * them, that its directory and branch tip remain, and that `removed` goes with its branch in the real run.
 * `kept` items: {dir, branch}.
 */
function assertSelection(label, root, { kept, removed = [], opts }) {
  const tips = kept.map((wt) => (wt.branch ? tipOf(root, wt.branch) : null));
  const realDirs = kept.map((wt) => fs.realpathSync(wt.dir));
  const entries = lib.classifyWorktrees(root, { mtimeThresholdMs: 0 });
  const rep = report(root, opts);
  const dry = dryRun(root, opts);
  const real = realRun(root, opts);
  console.log(`  ${label}: classified ${JSON.stringify(entries.map((e) => e.branch))}; real run exit ${real.status}, removal lines ${JSON.stringify(removalLines(real.stdout))}`);
  const checks = [
    [rep.status === 0, `report exit ${rep.status} ${rep.stderr}`],
    [dry.status === 0, `dry run exit ${dry.status} ${dry.stderr}`],
    [real.status === 0, `real run exit ${real.status}`],
    [entries.length === removed.length, `classified ${entries.length} worktree(s), expected ${removed.length}`],
    [rep.stdout.includes(`${removed.length} agent worktree(s)`) || removed.length === 0, 'the report counts only agent worktrees'],
  ];
  kept.forEach((wt, i) => {
    const name = wt.branch || wt.dir;
    checks.push(
      [!entries.some((e) => e.path === realDirs[i]), `${name} classified`],
      [!rep.stdout.includes(`[${wt.branch}]`), `${name} in the report`],
      [!dry.stdout.includes(`[${wt.branch}]`), `${name} in the dry run`],
      [!removalLines(real.stdout).some((l) => l.includes(`branch ${wt.branch}`)), `a removal line names ${name}`],
      [fs.existsSync(path.join(wt.dir, 'base.txt')), `directory of ${name} gone`],
      [!wt.branch || (hasRef(root, `refs/heads/${wt.branch}`) && tipOf(root, wt.branch) === tips[i]), `branch ${name} gone or moved`]
    );
  });
  for (const wt of removed) {
    checks.push(
      [dry.stdout.includes(`[${wt.branch}]`), `${wt.branch} not in the dry run`],
      [!fs.existsSync(wt.dir), `${wt.branch} directory still there`],
      [!hasRef(root, `refs/heads/${wt.branch}`), `${wt.branch} still there`]
    );
  }
  assertAll(checks);
  return { rep, dry, real };
}

const cases = {};

// --- what may be listed and removed -----------------------------------------

cases['selection 1: main in a linked worktree inside the agent directory'] = (label) => {
  const { root } = makeProject();
  git(['checkout', '-q', '-b', 'develop'], root);
  const main = addWorktree(root, path.join(agentDirOf(root), 'main-checkout'), 'main');
  const only = fileCommit(main.dir, 'only-on-main.txt', 'exists only on main');
  assertSelection(label, root, { kept: [main] });
  assert.strictEqual(tipOf(root, 'main'), only, 'the commit that exists only on main is still its tip');
};

cases['selection 2: main in a linked worktree outside root'] = (label) => {
  const { tmp, root } = makeProject();
  git(['checkout', '-q', '-b', 'develop'], root);
  const main = addWorktree(root, path.join(tmp, 'main-checkout'), 'main');
  const only = fileCommit(main.dir, 'only-on-main.txt', 'exists only on main');
  assertSelection(label, root, { kept: [main] });
  assert.strictEqual(tipOf(root, 'main'), only, 'the commit that exists only on main is still its tip');
};

cases['selection 3: a develop worktree outside root, and the not-listed line'] = (label) => {
  const { tmp, root } = makeProject();
  const develop = addWorktree(root, path.join(tmp, 'develop-checkout'), 'develop');
  const { rep, dry, real } = assertSelection(label, root, { kept: [develop] });
  for (const [name, out] of [['report', rep], ['dry run', dry], ['real run', real]]) {
    const lines = notListedLines(out.stdout);
    console.log(`  ${name}: ${JSON.stringify(lines)}`);
    assert.deepStrictEqual(lines.map((l) => NOT_LISTED.exec(l)[1]), ['1'], `${name}: one not-listed line with the count 1 (${out.stdout})`);
  }
  // Beside an agent worktree the line stands directly after the hygiene line.
  addAgent(root, 'beside');
  for (const [name, out] of [['report', report(root)], ['dry run', dryRun(root)]]) {
    const lines = out.stdout.split('\n');
    const at = lines.findIndex((l) => l.startsWith('Worktree hygiene: 1 agent worktree(s)'));
    assert.ok(at >= 0 && NOT_LISTED.test(lines[at + 1]), `${name}: the line follows the hygiene line (${out.stdout})`);
  }
  const json = JSON.parse(run(REPORT, root, ['--json']).stdout);
  assert.deepStrictEqual(Object.keys(json), ['root', 'mainRef', 'entries'], '--json gains no key');
  assert.deepStrictEqual(json.entries.map((e) => e.branch), ['worktree-agent-beside'], '--json loses the rejected entry');
};

cases['selection 4: a directory named worktrees-other beside the agent directory'] = (label) => {
  const { root } = makeProject();
  const other = addWorktree(root, path.join(root, '.claude', 'worktrees-other', 'x'), 'sibling');
  assertSelection(label, root, { kept: [other] });
};

cases['selection 5: root is a linked worktree, the primary checkout on another branch'] = (label) => {
  const { tmp, root: primary } = makeProject();
  git(['checkout', '-q', '-b', 'other'], primary);
  const linked = addWorktree(primary, path.join(tmp, 'linked'), 'feature');
  assertSelection(label, linked.dir, { kept: [{ dir: primary, branch: 'other' }], opts: { env: { [OVERRIDE]: '1' } } });
};

cases['selection 6: a bare repository with its project worktree on main'] = (label) => {
  const { root } = makeBareProject();
  const done = addIntegrated(root, 'done');
  const { rep } = assertSelection(label, root, { kept: [{ dir: root, branch: 'main' }], removed: [done] });
  assert.deepStrictEqual(notListedLines(rep.stdout), [], 'neither the bare record nor root is counted');
};

cases['selection 7: a primary checkout on a detached HEAD'] = (label) => {
  const { root } = makeProject();
  const done = addIntegrated(root, 'done');
  const mainTip = tipOf(root, 'main');
  git(['checkout', '-q', '--detach'], root);
  assertSelection(label, root, { kept: [{ dir: root, branch: null }], removed: [done] });
  assert.strictEqual(tipOf(root, 'main'), mainTip, 'refs/heads/main remains');
};

cases['selection 8: of a dirty, an unintegrated and an integrated worktree only the last goes'] = () => {
  const { root } = makeProject();
  const dirty = addAgent(root, 'dirty');
  fs.appendFileSync(path.join(dirty.dir, 'base.txt'), 'edit\n');
  const unintegrated = addAgent(root, 'unintegrated');
  fileCommit(unintegrated.dir, 'new.txt', 'never landed');
  const done = addIntegrated(root, 'done');
  const dry = dryRun(root);
  const real = realRun(root);
  assertAll([
    [real.status === 0, `exit ${real.status}`],
    [notListedLines(dry.stdout).length === 0 && notListedLines(report(root).stdout).length === 0, 'no not-listed line at a zero count'],
    [fs.existsSync(dirty.dir) && hasRef(root, `refs/heads/${dirty.branch}`), 'the dirty worktree remains'],
    [fs.existsSync(unintegrated.dir) && hasRef(root, `refs/heads/${unintegrated.branch}`), 'the unintegrated worktree remains'],
    [!fs.existsSync(done.dir) && !hasRef(root, `refs/heads/${done.branch}`), 'the integrated worktree is removed with its branch'],
  ]);
};

// The same branch under another name: on a file system that ignores case HEAD can hold refs/heads/Main while the ref
// is refs/heads/main, and a removal would delete main.
cases['selection 9: main checked out under another letter case'] = (label) => {
  const { root } = makeProject();
  git(['checkout', '-q', '-b', 'develop'], root);
  const wt = addAgent(root, 'cased');
  git(['symbolic-ref', 'HEAD', 'refs/heads/Main'], wt.dir);
  const mainTip = tipOf(root, 'main');
  assert.ok(lib.listGitWorktrees(root).some((r) => r.branch === 'Main'), 'fixture error: a worktree on Main');
  const entries = lib.classifyWorktrees(root, { mtimeThresholdMs: 0 });
  const real = realRun(root);
  console.log(`  ${label}: classified ${entries.length}, removal lines ${JSON.stringify(removalLines(real.stdout))}`);
  assertAll([
    [entries.length === 0, 'classified'],
    [real.status === 0, `exit ${real.status}`],
    [fs.existsSync(wt.dir), 'the directory remains'],
    [hasRef(root, 'refs/heads/main') && tipOf(root, 'main') === mainTip, 'refs/heads/main remains'],
  ]);
};

cases['selection 10: main is a symbolic ref to the branch the worktree is on'] = (label) => {
  const { root } = makeProject();
  git(['branch', 'trunk'], root);
  git(['checkout', '-q', '-b', 'develop'], root);
  git(['symbolic-ref', 'refs/heads/main', 'refs/heads/trunk'], root);
  const trunk = addWorktree(root, path.join(agentDirOf(root), 'trunk-checkout'), 'trunk');
  assertSelection(label, root, { kept: [trunk] });
  assert.ok(hasRef(root, 'refs/heads/main'), 'refs/heads/main still resolves');
};

cases['isAgentWorktree: real paths, separator boundary, main branch'] = () => {
  const { tmp, root } = makeProject();
  const agentDir = agentDirOf(root);
  const outside = path.join(tmp, 'outside');
  fs.mkdirSync(path.join(agentDir, 'inside'), { recursive: true });
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(agentDir, 'link-out'));
  fs.symlinkSync(root, path.join(tmp, 'root-link'));
  const rule = (p, branch = 'b', r = root, main = 'refs/heads/main') => lib.isAgentWorktree({ path: p, branch }, r, main);
  assertAll([
    [rule(path.join(agentDir, 'inside')) === true, 'a directory inside is accepted'],
    [rule(path.join(agentDir, 'inside'), null) === true, 'a detached worktree inside is accepted'],
    [rule(path.join(agentDir, 'inside'), 'b', path.join(tmp, 'root-link')) === true, 'root given through a symlink'],
    [rule(path.join(agentDir, 'link-out')) === false, 'a symlink inside that leads outside is rejected'],
    [rule(agentDir) === false, 'the agent directory itself is rejected'],
    [rule(`${agentDir}-other/x`) === false, 'a name that only starts like the agent directory is rejected'],
    [rule(path.join(agentDir, '..', 'x')) === false, 'a path that climbs out is rejected'],
    [rule(root) === false, 'root is rejected'],
    [rule(path.join(agentDir, 'inside'), 'main') === false, 'the main branch is rejected'],
    [rule(path.join(agentDir, 'inside'), 'topic/main') === true, 'a branch that only ends in main is accepted'],
    [rule(path.join(agentDir, 'inside'), 'main', root, 'main') === false, 'a main branch given by its short name accepts nothing'],
    [rule(path.join(agentDir, 'inside'), 'b', root, null) === false, 'no main branch accepts nothing'],
  ]);

  // The agent directory may itself be a symlink; its real path counts.
  const other = makeProject();
  const store = path.join(other.tmp, 'store');
  fs.mkdirSync(path.join(store, 'x'), { recursive: true });
  fs.mkdirSync(path.join(other.root, '.claude'));
  fs.symlinkSync(store, agentDirOf(other.root));
  assert.strictEqual(rule(path.join(store, 'x'), 'b', other.root), true, 'an agent directory that is a symlink');
};

// --- the main side of every comparison --------------------------------------

const STRAY_REFS = {
  'a tag named main': (root, tip) => git(['tag', 'main', tip], root),
  'the ref refs/main': (root, tip) => git(['update-ref', 'refs/main', tip], root),
  'a file named main in the git directory': (root, tip) => {
    if (spawnSync('git', ['update-ref', 'main', tip], { cwd: root }).status !== 0) {
      fs.writeFileSync(path.join(root, '.git', 'main'), `${tip}\n`);
    }
    assert.ok(fs.existsSync(path.join(root, '.git', 'main')), 'fixture error: the file exists');
  },
};
for (const [what, plant] of Object.entries(STRAY_REFS)) {
  cases[`stray ref: ${what}`] = (label) => {
    const { root } = makeProject();
    const wt = addAgent(root, 'unlanded');
    const tip = fileCommit(wt.dir, 'unlanded.txt', 'work not landed');
    plant(root, tip);
    assert.strictEqual(git(['rev-parse', 'main'], root), tip, 'fixture error: the short name resolves to the stray ref');
    const [entry] = lib.classifyWorktrees(root, { mtimeThresholdMs: 0 });
    const dry = dryRun(root);
    const real = realRun(root);
    console.log(`  ${label}: ${entry.classification} prunable=${entry.prunable}; removal lines ${JSON.stringify(removalLines(real.stdout))}`);
    assertAll([
      [entry.classification === 'unintegrated' && entry.prunable === false, `classified ${entry.classification}, prunable ${entry.prunable}`],
      [dry.status === 0 && /No prunable worktrees/.test(dry.stdout), 'the dry run lists nothing'],
      [real.status === 0, `real run exit ${real.status}`],
      [fs.existsSync(path.join(wt.dir, 'unlanded.txt')), 'the directory remains'],
      [hasRef(root, `refs/heads/${wt.branch}`) && tipOf(root, wt.branch) === tip, 'the branch remains at its tip'],
    ]);
  };
}

cases['main side: every git call names it in full'] = () => {
  const { tmp, root } = makeProject();
  writeBacklog(root);
  addIntegrated(root, 'done');
  addHeld(root, 'held');
  // A commit that lands with another patch reaches the landed-test walk.
  const drifted = addAgent(root, 'unlanded');
  fileCommit(drifted.dir, 'unlanded.txt', 'work not landed');
  const calls = path.join(tmp, 'calls.log');
  const res = run(REPORT, root, ZERO, { env: gitShim(tmp, `printf '%s\\n' "$*" >> "${calls}"`) });
  assert.strictEqual(res.status, 0, res.stderr);
  const seen = fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean);
  const shortName = seen.filter((l) => / main(\.\.|\s|$)/.test(` ${l}`.replace(/refs\/heads\/main/g, 'FULL')));
  const kinds = ['cherry refs/heads/main ', '(cherry picked from commit  refs/heads/main --', '--max-count=1 refs/heads/main..', '%s refs/heads/main..'];
  console.log(`  calls: ${seen.length}, main by its short name: ${JSON.stringify(shortName)}`);
  assert.deepStrictEqual(shortName, [], 'no call names main by its short name');
  for (const kind of kinds) assert.ok(seen.some((l) => l.includes(kind)), `a call holds ${kind}\n${seen.join('\n')}`);
};

/** Env fragment that puts a `git` wrapper running `body` (POSIX sh, $REAL_GIT set) in front of the real git. */
function gitShim(tmp, body) {
  const dir = fs.mkdtempSync(path.join(tmp, 'shim-'));
  const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(dir, 'git'), `#!/bin/sh\nREAL_GIT="${real}"\n${body}\nexec "$REAL_GIT" "$@"\n`);
  fs.chmodSync(path.join(dir, 'git'), 0o755);
  return { PATH: `${dir}${path.delimiter}${process.env.PATH}` };
}

// --- refused --main-ref values ----------------------------------------------

function writeStateArtifacts(root) {
  fs.writeFileSync(path.join(root, 'BACKLOG.md'), '# Backlog\n\n## Active Wave\n\nNothing scheduled.\n');
  fs.writeFileSync(path.join(root, 'TASK_STATUS.md'), '# Task Status\n\n## Active tasks\n\n## Recently completed tasks\n');
  fs.writeFileSync(path.join(root, 'PROCESS_STATE.json'), `${JSON.stringify({
    initiative: 'fixture', stage: 'execution', wave: 1, wave_status: 'execution', wave_goal: 'fixture wave goal',
    parked_waves: [], active_slices: [], next_action: null, blocker: null, stage_owner: 'main_agent', last_task_id: 1,
    last_updated: '2020-01-01', deploy_contours: 0, wave_summary: null, rechecks: [],
  }, null, 2)}\n`);
  git(['add', '-A'], root);
  git(['commit', '-q', '-m', 'fixture: state artifacts'], root);
}

/** An agent worktree with recent work; `base` is the branch it starts from. */
function addRecentWork(root, base) {
  const dir = path.join(agentDirOf(root), 'recent');
  git(['worktree', 'add', '-q', '-b', 'worktree-agent-recent', dir, `refs/heads/${base}`], root);
  return { dir, branch: 'worktree-agent-recent' };
}

function assertRefused(label, root, wt, value, name) {
  const argv = value === undefined ? [] : ['--main-ref', value];
  assert.throws(
    () => lib.classifyWorktrees(root, value === undefined ? {} : { mainRef: value }),
    (err) => err instanceof lib.UnresolvableMainRefError && err.mainRef === name,
    'classifyWorktrees() throws and carries the value'
  );
  const runs = [
    ['--worktree-report', REPORT, argv],
    ['--worktree-report --json', REPORT, ['--json', ...argv]],
    ['--prune-worktrees', PRUNE, [...ZERO, ...argv]],
    ['--prune-worktrees --yes', PRUNE, ['--yes', ...ZERO, ...argv]],
  ];
  for (const [what, script, args] of runs) {
    const res = run(script, root, args);
    if (what === '--prune-worktrees --yes') console.log(`  ${label}: exit ${res.status}, stderr ${JSON.stringify(res.stderr.trim())}`);
    assertAll([
      [res.status === 1, `${what}: exit ${res.status}`],
      [res.stdout === '', `${what}: stdout ${JSON.stringify(res.stdout)}`],
      [res.stderr.includes(`'${name}'`), `${what}: names the value`],
      [res.stderr.includes(`refs/heads/${name} `), `${what}: names the ref looked for`],
      [res.stderr.includes('local branch'), `${what}: says local branch`],
      [res.stderr.includes('--main-ref'), `${what}: names --main-ref`],
      [fs.existsSync(wt.dir) && hasRef(root, `refs/heads/${wt.branch}`), `${what}: removes nothing`],
    ]);
  }
  assert.deepStrictEqual(lib.listRecentWorktreeWork(root, value === undefined ? {} : { mainRef: value }), [], 'the recent-work list is empty');
}

cases['refused main ref: master with a tag named main, no --main-ref'] = (label) => {
  const { root } = makeProject('master');
  writeStateArtifacts(root);
  git(['tag', 'main'], root);
  const wt = addRecentWork(root, 'master');
  assertRefused(label, root, wt, undefined, 'main');
  assert.strictEqual(lib.listRecentWorktreeWork(root, { mainRef: 'master' }).length, 1, 'control: the right branch lists the worktree');

  const close = run(CLOSE_SESSION, root, ['--non-interactive'], { env: { MAVERICKS_SCRIPTS: __dirname } });
  const hygiene = close.stdout.split('\n').filter((l) => l.includes('Worktree hygiene:'));
  console.log(`  close-session: exit ${close.status}, ${JSON.stringify(hygiene.map((l) => l.trim()))}`);
  assertAll([
    [close.status === 0, `close-session exit ${close.status} ${close.stderr}`],
    [hygiene.length > 0 && hygiene.every((l) => l.includes("unable to classify — mainRef 'main'")), 'the degraded hygiene line'],
    [!/Suggested:/.test(close.stdout), 'no suggestion line'],
  ]);
};

for (const [what, valueOf] of Object.entries({
  'a remote-tracking name': (root) => {
    git(['update-ref', 'refs/remotes/origin/main', 'HEAD'], root);
    return 'origin/main';
  },
  HEAD: () => 'HEAD',
  'the full hash of the main tip': (root) => tipOf(root, 'main'),
  'a full ref': () => 'refs/heads/main',
  'another letter case': () => 'MAIN',
  'a pattern': () => 'mai*',
  'a revision expression': () => 'main^{commit}',
})) {
  cases[`refused main ref: ${what}`] = (label) => {
    const { root } = makeProject();
    const wt = addRecentWork(root, 'main');
    const value = valueOf(root);
    assertRefused(label, root, wt, value, value);
  };
}

cases['resolveMainBranch: the full ref of a local branch'] = () => {
  const { root } = makeProject();
  git(['branch', 'release/1.0'], root);
  assert.strictEqual(lib.resolveMainBranch(root, 'main'), 'refs/heads/main');
  assert.strictEqual(lib.resolveMainBranch(root, 'release/1.0'), 'refs/heads/release/1.0');
  assert.throws(() => lib.resolveMainBranch(root, 'release'), lib.UnresolvableMainRefError, 'a prefix of a branch name');
};

// --- the root guard ---------------------------------------------------------

function assertGuardRefuses(label, primary, held, res) {
  console.log(`  ${label}: exit ${res.status}, ${JSON.stringify(res.stderr.split('\n')[0])}`);
  assertAll([
    [res.status !== 0 && res.status !== null, `${label}: exit ${res.status}`],
    [res.stderr.includes('REFUSED: --prune-worktrees '), `${label}: the REFUSED line`],
    [res.stderr.includes(`the primary checkout at ${primary}`), `${label}: names the primary checkout`],
    [removalLines(res.stdout).length === 0, `${label}: no removal line`],
    [fs.existsSync(held.dir) && hasRef(primary, `refs/heads/${held.branch}`), `${label}: the held worktree remains`],
  ]);
}

function assertHeld(root, held) {
  const entry = lib.classifyWorktrees(root, { mtimeThresholdMs: 0 }).find((e) => e.branch === held.branch);
  assert.deepStrictEqual(entry.heldFor, { taskId: 'T-5', status: 'in_progress', reason: null }, 'fixture error: the worktree is held');
}

/** A primary checkout with T-5 in progress, a worktree held for it and a second one with no BACKLOG.md. */
function makeHeldProject() {
  const { root: primary } = makeProject();
  const held = addHeld(primary, 'held');
  const other = addAgent(primary, 'other');
  writeBacklog(primary);
  assert.ok(!fs.existsSync(path.join(other.dir, 'BACKLOG.md')), 'fixture error: no BACKLOG.md in the second worktree');
  assertHeld(primary, held);
  return { primary, held, other };
}

cases['root guard: a linked worktree as root, dry run'] = (label) => {
  const { primary, held, other } = makeHeldProject();
  assertGuardRefuses(label, primary, held, dryRun(other.dir));
};

cases['root guard: a linked worktree as root, --yes'] = (label) => {
  const { primary, held, other } = makeHeldProject();
  assertGuardRefuses(label, primary, held, realRun(other.dir));
};

cases['root guard: the primary checkout as root from inside a worktree, --yes'] = (label) => {
  const { primary, held, other } = makeHeldProject();
  assertGuardRefuses(label, primary, held, realRun(primary, { cwd: other.dir }));
};

cases['root guard: a linked worktree as root with the override'] = (label) => {
  const { primary, held, other } = makeHeldProject();
  const res = realRun(other.dir, { env: { [OVERRIDE]: '1' } });
  console.log(`  ${label}: exit ${res.status}, removal lines ${JSON.stringify(removalLines(res.stdout))}`);
  assertAll([
    [res.status === 0, `exit ${res.status} ${res.stderr}`],
    [removalLines(res.stdout).length === 0, 'no removal line'],
    [fs.existsSync(held.dir) && hasRef(primary, `refs/heads/${held.branch}`), 'the held worktree remains'],
  ]);
};

cases['root guard: --help in a linked worktree'] = () => {
  const { other } = makeHeldProject();
  const res = run(PRUNE, other.dir, ['--help']);
  assert.strictEqual(res.status, 0, res.stderr);
  assert.ok(res.stdout.startsWith('Usage: ./scripts/mavp-operator --prune-worktrees'), res.stdout);
};

cases['root guard: a bare repository is exempt'] = (label) => {
  const { root: work } = makeBareProject();
  writeBacklog(work);
  const held = addHeld(work, 'held');
  const other = addAgent(work, 'other');
  assertHeld(work, held);
  const mainTip = tipOf(work, 'main');
  for (const [what, root] of [['root is a second worktree', other.dir], ['root is the project worktree', work]]) {
    const res = realRun(root);
    console.log(`  ${label}, ${what}: exit ${res.status}, removal lines ${JSON.stringify(removalLines(res.stdout))}`);
    assertAll([
      [res.status === 0 && !/REFUSED/.test(res.stderr), `${what}: exit ${res.status} ${res.stderr}`],
      [fs.existsSync(held.dir) && hasRef(work, `refs/heads/${held.branch}`), `${what}: the held worktree remains`],
      [fs.existsSync(path.join(work, 'base.txt')) && tipOf(work, 'main') === mainTip, `${what}: the project worktree and main remain`],
    ]);
  }
};

// --- the function that deletes ----------------------------------------------

const removeWorktree = (...args) => require(PRUNE).removeWorktree(...args);

function entryOf(root, dir, over = {}) {
  const record = lib.listGitWorktrees(root).find((r) => r.path === fs.realpathSync(dir));
  return { path: record.path, branch: record.branch, head: record.head, classification: 'clean-and-integrated', prunable: true, ...over };
}

function assertRemovalRefused(root, wt, entry, reason) {
  const tip = tipOf(root, wt.branch);
  let message = null;
  try {
    removeWorktree(root, entry, lib.resolveMainBranch(root, 'main'));
  } catch (err) {
    message = err.message;
  }
  console.log(`  refusal: ${message}`);
  assertAll([
    [message !== null && reason.test(message), `refused with ${reason}, got ${message}`],
    [fs.existsSync(path.join(wt.dir, 'base.txt')), 'the directory remains'],
    [hasRef(root, `refs/heads/${wt.branch}`) && tipOf(root, wt.branch) === tip, 'the branch remains'],
  ]);
}

cases['removeWorktree 1: the main-branch worktree inside the agent directory'] = () => {
  const { root } = makeProject();
  git(['checkout', '-q', '-b', 'develop'], root);
  const main = addWorktree(root, path.join(agentDirOf(root), 'main-checkout'), 'main');
  assertRemovalRefused(root, main, entryOf(root, main.dir), /main branch/);
};

cases['removeWorktree 2: a develop worktree outside root'] = () => {
  const { tmp, root } = makeProject();
  const develop = addWorktree(root, path.join(tmp, 'develop-checkout'), 'develop');
  assertRemovalRefused(root, develop, entryOf(root, develop.dir), /outside/);
};

cases['removeWorktree 3: HEAD moved since the classification'] = () => {
  const { root } = makeProject();
  const done = addIntegrated(root, 'done');
  assertRemovalRefused(root, done, entryOf(root, done.dir, { head: git(['rev-parse', 'HEAD~1'], done.dir) }), /HEAD/);
};

cases['removeWorktree 4: the entry names another existing branch'] = () => {
  const { root } = makeProject();
  const done = addIntegrated(root, 'done');
  git(['branch', 'bystander'], root);
  assertRemovalRefused(root, done, entryOf(root, done.dir, { branch: 'bystander' }), /branch/);
  assert.ok(hasRef(root, 'refs/heads/bystander'), 'the other branch remains');
};

cases['removeWorktree 5: no record for the path, and its name is printed escaped'] = () => {
  const { root } = makeProject();
  const done = addIntegrated(root, 'done');
  const entry = entryOf(root, done.dir, { path: path.join(agentDirOf(root), 'gone\x1b[2K') });
  assertRemovalRefused(root, done, entry, /gone\\x1b\[2K.*no longer/);
};

cases['removeWorktree 6: the true entry goes with its branch'] = () => {
  const { root } = makeProject();
  const done = addIntegrated(root, 'done');
  const result = removeWorktree(root, entryOf(root, done.dir), lib.resolveMainBranch(root, 'main'));
  assertAll([
    [result.removedWorktree === true && result.removedBranch === true, JSON.stringify(result)],
    [!fs.existsSync(done.dir), 'the directory is gone'],
    [!hasRef(root, `refs/heads/${done.branch}`), 'the branch is gone'],
    [hasRef(root, 'refs/heads/main'), 'main remains'],
  ]);
};

cases['removeWorktree 7: a refusal in the command fails the run and the next worktree is still removed'] = (label) => {
  const { tmp, root } = makeProject();
  const moves = addIntegrated(root, 'a-moves');
  const done = addIntegrated(root, 'b-done');
  // The command asks each worktree for its ignored entries right before the removal; a commit lands at that moment.
  const env = gitShim(tmp, [
    'case "$*" in "status --porcelain=v1 "*)',
    '  case "$PWD" in */a-moves) "$REAL_GIT" commit -q --allow-empty -m late;; esac;;',
    'esac',
  ].join('\n'));
  const res = realRun(root, { env });
  console.log(`  ${label}: exit ${res.status}, ${JSON.stringify(removalLines(res.stdout))}`);
  assertAll([
    [res.status === 1, `exit ${res.status}`],
    [removalLines(res.stdout).some((l) => l.includes('failed to remove .claude/worktrees/a-moves') && /HEAD/.test(l)), 'the refusal line names the path and the reason'],
    [fs.existsSync(moves.dir) && hasRef(root, `refs/heads/${moves.branch}`), 'the worktree that moved remains'],
    [!fs.existsSync(done.dir) && !hasRef(root, `refs/heads/${done.branch}`), 'the other one is removed'],
  ]);
};

// --- usage ------------------------------------------------------------------

cases['usage: both commands state the rule'] = () => {
  const { root } = makeProject();
  for (const [script, first] of [
    [REPORT, 'Usage: ./scripts/mavp-operator --worktree-report [--main-ref <ref>] [--mtime-threshold <ms>] [--json]'],
    [PRUNE, 'Usage: ./scripts/mavp-operator --prune-worktrees [--yes] [--main-ref <ref>] [--mtime-threshold <ms>]'],
  ]) {
    const { stdout } = run(script, root, ['--help']);
    const text = stdout.replace(/\s+/g, ' ');
    assert.strictEqual(stdout.split('\n')[0], first, 'the first line is unchanged');
    for (const phrase of [
      'inside .claude/worktrees of the project root',
      'not on the main branch',
      '--main-ref takes a local branch name',
      '--prune-worktrees is refused from a linked worktree',
    ]) assert.ok(text.includes(phrase), `${path.basename(script)} usage says: ${phrase}`);
  }
};

// --- run --------------------------------------------------------------------

/** Run the inputs whose label starts with the first argument (all without one); throw at the end when any failed. */
function runCases(all) {
  const wanted = process.argv[2];
  const failed = [];
  let ran = 0;
  try {
    for (const [label, check] of Object.entries(all)) {
      if (wanted && !label.startsWith(wanted)) continue;
      ran += 1;
      try {
        check(label);
        console.log(`ok - ${label}`);
      } catch (err) {
        failed.push(label);
        console.log(`FAILED - ${label}\n    ${err.message.split('\n')[0]}`);
      }
    }
  } finally {
    for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(ran > 0, 'no input selected');
  assert.deepStrictEqual(failed, [], `T-1109 FAIL: ${failed.length} of ${ran} input(s) failed`);
  console.log(`All ${ran} T-1109 inputs passed.`);
}

module.exports = {
  ZERO, PRUNE, REPORT, addAgent, addHeld, addIntegrated, addRecentWork, addWorktree, agentDirOf, assertAll, assertSelection, dryRun,
  entryOf, fileCommit, git, gitShim, hasRef, makeBareProject, makeProject, realRun, removalLines, removeWorktree, report, run,
  runCases, tipOf, writeStateArtifacts,
};

if (require.main === module) runCases(cases);
