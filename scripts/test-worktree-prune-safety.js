'use strict';
// Regression test: T-1109, the review rounds - what a removal must not take with it, and what the lists still show.
//
//   containment     a worktree that holds the root or another worktree is not removed
//   untracked       untracked files count whatever status.showUntrackedFiles says
//   branch deletion the branch goes only at the classified commit and when no other worktree has it
//   list parsing    a line break in a directory name does not forge a record
//   branch main     refs/heads/main stays whatever --main-ref names
//   symbolic main   the branch a symbolic main leads to, or a refusal
//   hold heading    a task heading the lookup cannot read withholds
//   recent work     the close/handoff list covers every linked worktree
//   letter case     the root guard sees through another spelling of a directory
//   paused rebase   an autostash in the worktree's git directory counts as uncommitted work
//   git operation   an unfinished one keeps the worktree, in both ref formats, and is counted
//   no commit       a record with no commit is never removable
//   environment     GIT_DIR and its like do not redirect the two commands
//
// Fixture repositories only. An argument selects inputs whose label starts with it.

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  ZERO, PRUNE, REPORT, addAgent, addHeld, addIntegrated, addRecentWork, addWorktree, agentDirOf, assertAll, assertSelection, dryRun,
  entryOf, fileCommit, git, gitShim, hasRef, makeBareProject, makeProject, realRun, removalLines, removeWorktree, report, run,
  runCases, tipOf, writeStateArtifacts,
} = require('./test-worktree-prune-scope.js');
const lib = require('./mavp-operator-lib.js');

const CLOSE_SESSION = path.join(__dirname, 'mavp-operator-close-session.js');
const HANDOFF = path.join(__dirname, 'mavp-operator-handoff.js');
const HOUR_MS = 60 * 60 * 1000;

const cases = {};

/** The message of the refusal, or null when removeWorktree() removed the worktree. */
function refusalOf(root, entry, mainBranch = 'refs/heads/main') {
  try {
    removeWorktree(root, entry, mainBranch);
    return null;
  } catch (err) {
    return (err.stderr || err.message).toString();
  }
}

const classify = (root, options) => lib.classifyWorktrees(root, { mtimeThresholdMs: 0, ...options });

/** The detail line --worktree-report prints under a worktree's line. */
function detailLine(stdout, branch) {
  const lines = stdout.split('\n');
  return lines[lines.findIndex((l) => l.includes(`[${branch}]`)) + 1].trim();
}

/** Ignore .claude/worktrees in every worktree of the repository, the way an installed project does. */
function ignoreAgentDir(root) {
  const common = path.resolve(root, git(['rev-parse', '--git-common-dir'], root));
  fs.mkdirSync(path.join(common, 'info'), { recursive: true });
  fs.appendFileSync(path.join(common, 'info', 'exclude'), '.claude/worktrees\n*.ignored\n');
}

// --- containment ------------------------------------------------------------

const INNER = {
  'with an uncommitted file': {
    add: (root, dir) => git(['worktree', 'add', '-q', '-b', 'inner', dir, 'refs/heads/main'], root),
    work: (dir) => fs.writeFileSync(path.join(dir, 'work.txt'), 'uncommitted\n'),
  },
  'on the main branch': {
    add: (root, dir) => {
      git(['checkout', '-q', '-b', 'develop'], root);
      git(['worktree', 'add', '-q', dir, 'main'], root);
    },
    work: (dir) => fs.writeFileSync(path.join(dir, 'work.txt'), 'uncommitted\n'),
  },
  'detached on an unlanded commit': {
    add: (root, dir) => git(['worktree', 'add', '-q', '--detach', dir, 'refs/heads/main'], root),
    work: (dir) => fileCommit(dir, 'work.txt', 'not landed'),
  },
};
for (const [what, { add, work }] of Object.entries(INNER)) {
  cases[`containment: a nested worktree ${what}`] = (label) => {
    const { root } = makeProject();
    ignoreAgentDir(root);
    const outer = addIntegrated(root, 'outer');
    const done = addIntegrated(root, 'done');
    const inner = path.join(agentDirOf(outer.dir), 'inner');
    add(root, inner);
    work(inner);
    const innerHead = git(['rev-parse', 'HEAD'], inner);

    const entry = classify(root).find((e) => e.branch === outer.branch);
    const rep = report(root);
    const dry = dryRun(root);
    const refusal = refusalOf(root, entryOf(root, outer.dir));
    const real = realRun(root);
    const after = dryRun(root);
    console.log(`  ${label}: ${detailLine(rep.stdout, outer.branch)}\n  direct call: ${refusal}\n  real run: ${JSON.stringify(removalLines(real.stdout))}`);
    assertAll([
      [entry.classification === 'clean-and-integrated' && entry.prunable === false && entry.nestedWorktree === inner, JSON.stringify(entry)],
      [detailLine(rep.stdout, outer.branch).endsWith('prunable=false nested-worktree=.claude/worktrees/outer/.claude/worktrees/inner'), 'the report names the reason'],
      [rep.stdout.includes('1 more clean-and-integrated with another worktree inside') && !rep.stdout.includes('mtime safety window'), 'so does the suggestion'],
      [dry.stdout.includes(`[${done.branch}]`) && !dry.stdout.includes(`[${outer.branch}]`), 'the dry run offers only the ordinary worktree'],
      [refusal !== null && /holds another worktree/.test(refusal), `removeWorktree() refuses, got ${refusal}`],
      [real.status === 0 && !fs.existsSync(done.dir) && !hasRef(root, `refs/heads/${done.branch}`), 'the ordinary worktree goes'],
      [fs.existsSync(path.join(outer.dir, 'base.txt')) && hasRef(root, `refs/heads/${outer.branch}`), 'the outer worktree remains'],
      [fs.existsSync(path.join(inner, 'work.txt')) && git(['rev-parse', 'HEAD'], inner) === innerHead, 'the inner worktree remains'],
      [after.stdout.includes('1 worktree(s) kept because another worktree lies inside'), 'a dry run that lists nothing says why'],
    ]);
  };
}

cases['containment: a bare project worktree inside the target of a symlinked .claude/worktrees'] = (label) => {
  const { tmp, bare, root: onMain } = makeBareProject();
  ignoreAgentDir(onMain);
  const root = path.join(tmp, 'proj');
  addWorktree(bare, root, 'develop');
  fs.mkdirSync(path.join(root, '.claude'));
  fs.symlinkSync(tmp, agentDirOf(root));
  const roots = [root];
  // The same directory under another letter case, where the file system ignores case.
  if (fs.existsSync(path.join(tmp, 'PROJ'))) roots.push(path.join(tmp, 'PROJ'));
  else console.log(`${'[' + 'SKIP]'} ${label}: root in another letter case, this file system does not ignore it`);
  for (const asRoot of roots) {
    const refusal = refusalOf(asRoot, entryOf(bare, root));
    const real = realRun(asRoot);
    console.log(`  ${label}, root ${path.basename(asRoot)}: exit ${real.status}, removal lines ${JSON.stringify(removalLines(real.stdout))}`);
    assertAll([
      [classify(asRoot).length === 0, `neither it nor the bare record is listed: ${JSON.stringify(classify(asRoot).map((e) => e.path))}`],
      [!report(asRoot).stdout.includes('[develop]'), 'not in the report'],
      [refusal !== null, 'a direct call is refused'],
      [real.status === 0, `exit ${real.status} ${real.stderr}`],
      [fs.existsSync(path.join(root, 'base.txt')) && hasRef(bare, 'refs/heads/develop'), 'the project worktree remains'],
    ]);
  }
};

cases['containment: the root inside an accepted worktree'] = () => {
  const { tmp, root: outer } = makeProject();
  const records = [{ path: tmp }, { path: outer }];
  const other = path.join(tmp, 'project-other');
  fs.mkdirSync(other);
  assert.strictEqual(lib.findNestedWorktree(records[0], outer, [records[0]]), outer, 'root lies inside the record');
  assert.strictEqual(lib.findNestedWorktree(records[1], tmp, [records[1], { path: other }]), null, 'a sibling that starts with the same name is not inside');
};

// --- untracked files --------------------------------------------------------

cases['untracked: a new file with status.showUntrackedFiles at no'] = (label) => {
  const { root } = makeProject();
  ignoreAgentDir(root);
  const wt = addAgent(root, 'draft');
  const other = addIntegrated(root, 'logged');
  const before = entryOf(root, wt.dir);
  fs.writeFileSync(path.join(wt.dir, 'new.txt'), 'never added\n');
  fs.writeFileSync(path.join(other.dir, 'run.ignored'), 'log\n');
  git(['config', 'status.showUntrackedFiles', 'no'], root);
  assert.strictEqual(git(['status', '--porcelain'], wt.dir), '', 'fixture error: a plain status hides the file');
  const entry = classify(root).find((e) => e.branch === wt.branch);
  const refusal = refusalOf(root, before);
  const real = realRun(root);
  console.log(`  ${label}: ${entry.classification}; direct call: ${JSON.stringify(refusal && refusal.trim())}`);
  assertAll([
    [entry.classification === 'dirty' && entry.prunable === false, `classified ${entry.classification}`],
    [refusal !== null && /untracked/.test(refusal), `the removal itself refuses, got ${refusal}`],
    [real.status === 0 && fs.existsSync(path.join(wt.dir, 'new.txt')), 'the file remains after --yes'],
    [real.stdout.includes('ignored: 1 entry deleted with the worktree: run.ignored'), 'the ignored entries of a removed worktree are still named'],
  ]);
};

cases['paused rebase: uncommitted edits in an autostash'] = (label) => {
  const { root } = makeProject();
  const wt = addAgent(root, 'rebasing');
  git(['commit', '-q', '--allow-empty', '-m', 'to replay'], wt.dir);
  fileCommit(root, 'progress.txt', 'main moves');
  fs.writeFileSync(path.join(wt.dir, 'base.txt'), 'uncommitted edit\n');
  const rebase = spawnSync('git', ['rebase', '-q', '--autostash', '--keep-empty', '--exec', 'false', 'refs/heads/main'], { cwd: wt.dir, encoding: 'utf8' });
  assert.notStrictEqual(rebase.status, 0, 'fixture error: the rebase stops');
  assert.strictEqual(git(['status', '--porcelain'], wt.dir), '', 'fixture error: the tree looks clean');
  const own = git(['rev-parse', '--absolute-git-dir'], wt.dir);
  assert.ok(fs.existsSync(path.join(own, 'rebase-merge', 'autostash')), 'fixture error: the edits are in the autostash');
  const [entry] = classify(root);
  const real = realRun(root);
  console.log(`  ${label}: ${entry.classification} prunable=${entry.prunable}; removal lines ${JSON.stringify(removalLines(real.stdout))}`);
  assertAll([
    [entry.classification === 'dirty' && entry.prunable === false, `classified ${entry.classification}`],
    [real.status === 0 && fs.existsSync(path.join(own, 'rebase-merge', 'autostash')), 'the worktree and its autostash remain'],
  ]);

  // The other two places git keeps such a state.
  const plain = addAgent(root, 'plain');
  const plainDir = git(['rev-parse', '--absolute-git-dir'], plain.dir);
  assert.strictEqual(lib.isWorktreeDirty(plain.dir), false, 'control: a clean worktree');
  for (const name of ['rebase-apply', 'MERGE_AUTOSTASH']) {
    fs.mkdirSync(path.join(plainDir, name));
    assert.strictEqual(lib.isWorktreeDirty(plain.dir), true, name);
    fs.rmdirSync(path.join(plainDir, name));
  }
};

// --- branch deletion --------------------------------------------------------

cases['branch deletion: a commit made between the fresh list and the removal'] = (label) => {
  const { tmp, root } = makeProject();
  const wt = addAgent(root, 'late');
  const env = gitShim(tmp, [
    'case "$*" in *"worktree remove "*)',
    '  for target; do :; done',
    '  (cd "$target" && echo late > late.txt && "$REAL_GIT" add late.txt && "$REAL_GIT" commit -q -m late);;',
    'esac',
  ].join('\n'));
  const real = realRun(root, { env });
  const kept = hasRef(root, `refs/heads/${wt.branch}`) ? git(['log', '-1', '--format=%s', `refs/heads/${wt.branch}`], root) : null;
  console.log(`  ${label}: ${JSON.stringify(removalLines(real.stdout))}; branch tip: ${kept}`);
  assertAll([
    [!fs.existsSync(wt.dir), 'fixture error: git removed the clean directory'],
    [kept === 'late', 'the branch keeps the late commit'],
    [removalLines(real.stdout).some((l) => l.startsWith('⚠') && l.includes(wt.branch)), 'the output says the branch was kept'],
  ]);
};

cases['branch deletion: another worktree has the branch checked out'] = (label) => {
  const { tmp, root } = makeProject();
  const wt = addAgent(root, 'shared');
  const other = path.join(tmp, 'other-checkout');
  git(['worktree', 'add', '-q', '--force', other, wt.branch], root);
  const tip = tipOf(root, wt.branch);
  const real = realRun(root);
  console.log(`  ${label}: ${JSON.stringify(removalLines(real.stdout))}`);
  assertAll([
    [hasRef(root, `refs/heads/${wt.branch}`) && tipOf(root, wt.branch) === tip, 'the branch remains'],
    [git(['rev-parse', 'HEAD'], other) === tip, 'the other worktree still has its commit'],
    [removalLines(real.stdout).some((l) => l.includes('could not be deleted: checked out in')), 'the output says why'],
  ]);
};

cases['branch deletion: another worktree has the branch under another letter case'] = (label) => {
  const { tmp, root } = makeProject();
  const wt = addAgent(root, 'cased');
  const other = path.join(tmp, 'other-checkout');
  git(['worktree', 'add', '-q', '--detach', other, 'refs/heads/main'], root);
  git(['symbolic-ref', 'HEAD', 'refs/heads/WORKTREE-agent-cased'], other);
  const real = realRun(root);
  console.log(`  ${label}: ${JSON.stringify(removalLines(real.stdout))}`);
  assertAll([
    [hasRef(root, `refs/heads/${wt.branch}`), 'the branch remains'],
    [removalLines(real.stdout).some((l) => l.includes('could not be deleted: checked out in')), 'the output says why'],
  ]);
};

// --- list parsing -----------------------------------------------------------

function makeForgedName() {
  const { tmp, root } = makeProject();
  ignoreAgentDir(root);
  const victim = addAgent(root, 'victim');
  fileCommit(victim.dir, 'victim.txt', 'not landed');
  git(['checkout', '-q', '--detach'], victim.dir);
  git(['branch', '-q', '-D', victim.branch], root);
  const forged = `${path.join(agentDirOf(root), 'a')}\nworktree ${victim.dir}`;
  addWorktree(root, forged, 'worktree-agent-forged');
  return { tmp, root, victim, forged };
}

cases['list parsing: a directory name whose second line names another worktree'] = (label) => {
  const { root, victim, forged } = makeForgedName();
  const paths = lib.listGitWorktrees(root).map((r) => r.path);
  const recent = lib.formatRecentWorktreeWork(lib.listRecentWorktreeWork(root), root);
  const real = realRun(root);
  console.log(`  ${label}: ${JSON.stringify(removalLines(real.stdout).map((l) => l.replace(root, '<root>')))}`);
  assertAll([
    [paths.includes(forged) && paths.filter((p) => p === victim.dir).length === 1, `paths ${JSON.stringify(paths)}`],
    [recent.entryLines.length === 2 && !recent.entryLines.join('').includes('\n'), 'the recent-work list prints such a path on one line'],
    [fs.existsSync(path.join(victim.dir, 'victim.txt')), 'the other worktree survives'],
  ]);
};

cases['list parsing: spaces at the end of a name are kept, and a git without -z is still read'] = () => {
  const { tmp, root } = makeProject();
  const spaced = addWorktree(root, `${path.join(agentDirOf(root), 'spaced')} `, 'spaced');
  const records = lib.listGitWorktrees(root);
  assert.ok(records.some((r) => r.path === spaced.dir), JSON.stringify(records));
  const before = process.env.PATH;
  process.env.PATH = gitShim(tmp, 'case "$*" in "worktree list --porcelain -z") exit 129;; esac').PATH;
  try {
    assert.deepStrictEqual(lib.listGitWorktrees(root), records, 'the same records read by lines');
  } finally {
    process.env.PATH = before;
  }
};

// --- the branch main and --main-ref -----------------------------------------

cases['branch main: --main-ref names another branch that contains main'] = (label) => {
  const { root } = makeProject();
  git(['checkout', '-q', '-b', 'develop'], root);
  const main = addWorktree(root, path.join(agentDirOf(root), 'main-checkout'), 'main');
  const tip = tipOf(root, 'main');
  const argv = [...ZERO, '--main-ref', 'develop'];
  const dry = run(PRUNE, root, argv);
  const refusal = refusalOf(root, entryOf(root, main.dir), 'refs/heads/develop');
  const real = run(PRUNE, root, ['--yes', ...argv]);
  console.log(`  ${label}: exit ${real.status}, removal lines ${JSON.stringify(removalLines(real.stdout))}; direct call: ${refusal}`);
  assertAll([
    [dry.status === 0 && !dry.stdout.includes('[main]'), 'the dry run does not offer it'],
    [refusal !== null, 'a direct call is refused'],
    [real.status === 0 && fs.existsSync(path.join(main.dir, 'base.txt')), 'the worktree remains'],
    [hasRef(root, 'refs/heads/main') && tipOf(root, 'main') === tip, 'main remains'],
  ]);
};

cases['main ref: an empty or missing value is refused'] = (label) => {
  const { root } = makeProject();
  const wt = addIntegrated(root, 'done');
  for (const [what, script, argv] of [
    ['report, empty', REPORT, ['--main-ref', '']],
    ['report, missing', REPORT, ['--main-ref']],
    ['dry run, missing', PRUNE, [...ZERO, '--main-ref']],
    ['--yes, empty', PRUNE, ['--yes', ...ZERO, '--main-ref', '']],
    ['--yes, missing', PRUNE, ['--yes', ...ZERO, '--main-ref']],
  ]) {
    const res = run(script, root, argv);
    if (what === '--yes, missing') console.log(`  ${label}: exit ${res.status}, ${JSON.stringify(res.stderr.split('\n')[0])}`);
    assertAll([
      [res.status === 1 && res.stdout === '', `${what}: exit ${res.status}, stdout ${JSON.stringify(res.stdout)}`],
      [res.stderr.includes('is not a local branch') && res.stderr.includes('--main-ref'), `${what}: ${res.stderr}`],
      [fs.existsSync(wt.dir), `${what}: removes nothing`],
    ]);
  }
};

cases['main ref: a printed name passes through safeText'] = () => {
  const { root } = makeProject();
  const name = 'trunk\u202e';
  git(['branch', name], root);
  for (const script of [REPORT, PRUNE]) {
    const res = run(script, root, ['--main-ref', name]);
    assert.strictEqual(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes('recorded pick vs trunk\\u202e)') && !res.stdout.includes('\u202e'), res.stdout);
  }
};

// --- a symbolic main --------------------------------------------------------

cases['symbolic main: --main-ref names another branch'] = (label) => {
  const { tmp, root } = makeProject();
  git(['branch', 'trunk'], root);
  git(['checkout', '-q', '-b', 'develop'], root);
  git(['symbolic-ref', 'refs/heads/main', 'refs/heads/trunk'], root);
  const trunk = addWorktree(root, path.join(agentDirOf(root), 'trunk-checkout'), 'trunk');
  const ordinary = addWorktree(root, path.join(agentDirOf(root), 'ordinary'), 'ordinary');
  const refusal = refusalOf(root, entryOf(root, trunk.dir), 'refs/heads/develop');
  const argv = ['--yes', ...ZERO, '--main-ref', 'develop'];
  // With no answer about main, nothing on a branch is removed.
  const silent = run(PRUNE, root, argv, { env: gitShim(tmp, 'case "$*" in "for-each-ref "*" refs/heads/main") exit 128;; esac') });
  const silentKept = fs.existsSync(ordinary.dir);
  const real = run(PRUNE, root, argv);
  console.log(`  ${label}: exit ${real.status}, removal lines ${JSON.stringify(removalLines(real.stdout))}; direct call: ${refusal}`);
  assertAll([
    [refusal !== null, 'a direct call is refused'],
    [real.status === 0 && fs.existsSync(path.join(trunk.dir, 'base.txt')), 'the worktree on trunk remains'],
    [hasRef(root, 'refs/heads/trunk') && hasRef(root, 'refs/heads/main'), 'trunk and main remain'],
    [!fs.existsSync(ordinary.dir), 'control: the ordinary worktree goes'],
    [silent.status === 0 && silentKept, 'a failed lookup of main withholds'],
  ]);
};

cases['symbolic main: it leads to a remote-tracking ref'] = (label) => {
  const { root } = makeProject();
  git(['checkout', '-q', '-b', 'develop'], root);
  const wt = addAgent(root, 'plain');
  git(['update-ref', 'refs/remotes/origin/main', 'HEAD'], root);
  git(['symbolic-ref', 'refs/heads/main', 'refs/remotes/origin/main'], root);
  for (const [what, res] of [['report', report(root)], ['dry run', dryRun(root)], ['--yes', realRun(root)]]) {
    console.log(`  ${label}, ${what}: exit ${res.status}, ${JSON.stringify(res.stderr.split('\n')[0])}`);
    assertAll([
      [res.status === 1 && res.stdout === '', `${what}: exit ${res.status}`],
      [res.stderr.includes("mainRef 'main' is not a local branch"), `${what}: ${res.stderr}`],
      [fs.existsSync(wt.dir) && hasRef(root, `refs/heads/${wt.branch}`), `${what}: removes nothing`],
    ]);
  }
};

// Measured, git 2.54.0: for-each-ref prints the end of a chain, as `git worktree list` does, so main's last branch is
// the protected one. This input fails on a git that prints one step.
cases['symbolic main: a chain of two leads to the last branch'] = (label) => {
  const { root } = makeProject();
  git(['branch', 'trunk'], root);
  git(['checkout', '-q', '-b', 'develop'], root);
  git(['symbolic-ref', 'refs/heads/mid', 'refs/heads/trunk'], root);
  git(['symbolic-ref', 'refs/heads/main', 'refs/heads/mid'], root);
  console.log(`  symref field: ${git(['for-each-ref', '--format=%(symref)', 'refs/heads/main'], root)}`);
  assert.strictEqual(lib.resolveMainBranch(root, 'main'), 'refs/heads/trunk');
  const trunk = addWorktree(root, path.join(agentDirOf(root), 'trunk-checkout'), 'trunk');
  assertSelection(label, root, { kept: [trunk] });
};

// --- a hold behind a heading the lookup cannot read ---------------------------

/** BACKLOG.md with one task heading, built at runtime (reserved shape). */
function writeHeading(root, id, dash, status) {
  const heading = `${'#'.repeat(3)} ${id} ${dash} Sample`;
  fs.writeFileSync(path.join(root, 'BACKLOG.md'), ['# Backlog', '', '## Active Wave', '', heading, `- **Status:** ${status}`, ''].join('\n'));
}

cases['hold heading: a heading locateTaskBlock() does not read withholds'] = (label) => {
  const { root } = makeProject();
  const wt = addHeld(root, 'held');
  const unread = { taskId: 'T-5', status: 'heading not recognised', reason: 'heading-not-recognised' };
  for (const [what, args, heldFor] of [
    ['hyphen, in_progress', ['T-5', '-', 'in_progress'], unread],
    ['hyphen, merged', ['T-5', '-', 'merged'], unread],
    ['only T-50 with a hyphen', ['T-50', '-', 'in_progress'], null],
    ['em dash, in_progress', ['T-5', '—', 'in_progress'], { taskId: 'T-5', status: 'in_progress', reason: null }],
    ['em dash, merged', ['T-5', '—', 'merged'], null],
  ]) {
    writeHeading(root, ...args);
    const [entry] = classify(root);
    const line = detailLine(report(root).stdout, wt.branch);
    console.log(`  ${label}, ${what}: heldFor=${JSON.stringify(entry.heldFor)} prunable=${entry.prunable}`);
    assert.deepStrictEqual(entry.heldFor, heldFor, what);
    assert.strictEqual(entry.prunable, heldFor === null, what);
    assert.strictEqual(line.includes('held-for=T-5'), heldFor !== null, `${what}: ${line}`);
  }
  writeHeading(root, 'T-5', '-', 'in_progress');
  const real = realRun(root);
  assertAll([
    [real.status === 0 && fs.existsSync(wt.dir), 'a real run leaves the directory'],
    [hasRef(root, `refs/heads/${wt.branch}`), 'and the branch'],
  ]);
};

cases['hold heading: a second heading for the task that locateTaskBlock() does not read'] = (label) => {
  const { root } = makeProject();
  const wt = addHeld(root, 'held');
  writeHeading(root, 'T-5', '—', 'merged');
  assert.strictEqual(classify(root)[0].heldFor, null, 'control: the readable heading alone releases');
  const readable = fs.readFileSync(path.join(root, 'BACKLOG.md'), 'utf8');
  writeHeading(root, 'T-5', '-', 'in_progress');
  fs.appendFileSync(path.join(root, 'BACKLOG.md'), `\n${readable}`);
  const [entry] = classify(root);
  const real = realRun(root);
  console.log(`  ${label}: heldFor=${JSON.stringify(entry.heldFor)} prunable=${entry.prunable}`);
  assertAll([
    [entry.heldFor !== null && entry.heldFor.status === 'heading not recognised' && entry.prunable === false, JSON.stringify(entry.heldFor)],
    [real.status === 0 && fs.existsSync(wt.dir) && hasRef(root, `refs/heads/${wt.branch}`), 'a real run leaves it'],
  ]);
};

// --- the recent-work list ---------------------------------------------------

const later = () => Date.now() + 3 * HOUR_MS;
const recentOf = (root, options) => lib.listRecentWorktreeWork(root, options);

/** A project with its state artifacts and a linked worktree outside root on its own branch. */
function makeOutside() {
  const { tmp, root } = makeProject();
  writeStateArtifacts(root);
  lib.generateProcessStateMd(path.join(root, 'PROCESS_STATE.json'), path.join(root, 'PROCESS_STATE.md'));
  return { tmp, root, wt: addWorktree(root, path.join(tmp, 'side'), 'feature-side') };
}

cases['recent work 1: a worktree outside root with a commit made now'] = (label) => {
  const { root, wt } = makeOutside();
  fileCommit(wt.dir, 'side.txt', 'work not on main');
  const listed = recentOf(root);
  const rep = report(root);
  const env = { env: { MAVERICKS_SCRIPTS: __dirname } };
  const handoff = run(HANDOFF, root, [], env);
  const section = fs.readFileSync(path.join(root, 'HANDOFF.md'), 'utf8').split('## Work not on main at handoff')[1] || '';
  const close = run(CLOSE_SESSION, root, ['--non-interactive'], env);
  const closeLine = close.stdout.split('\n').find((l) => l.includes('feature-side — '));
  console.log(`  ${label}: ${JSON.stringify(listed.map((e) => [e.branch, e.classification]))}\n  close-session: ${closeLine}`);
  assertAll([
    [listed.length === 1 && listed[0].branch === 'feature-side' && listed[0].classification === 'unintegrated', JSON.stringify(listed)],
    [close.status === 0 && Boolean(closeLine) && closeLine.includes('feature-side — commits not on main — '), `close-session: ${closeLine}`],
    [handoff.status === 0 && section.includes('feature-side — commits not on main — '), `handoff section: ${section}`],
    [classify(root).length === 0, 'classifyWorktrees() has no entry for it'],
    [rep.stdout.includes('1 other worktree(s) not listed'), 'the report counts it as not listed'],
  ]);
};

cases['recent work 2: the same worktree with an uncommitted change'] = () => {
  const { root, wt } = makeOutside();
  fs.writeFileSync(path.join(wt.dir, 'draft.txt'), 'draft\n');
  const { entryLines } = lib.formatRecentWorktreeWork(recentOf(root), root);
  assert.strictEqual(entryLines.length, 1);
  assert.ok(entryLines[0].startsWith('feature-side — uncommitted changes — '), entryLines[0]);
};

cases['recent work 3: a worktree outside root held for a task, past the window'] = () => {
  const { root, wt } = makeOutside();
  git(['commit', '-q', '--allow-empty', '-m', 'mavp-hold: T-5'], wt.dir);
  writeHeading(root, 'T-5', '—', 'in_progress');
  const listed = recentOf(root, { now: later() });
  assert.strictEqual(listed.length, 1);
  assert.deepStrictEqual(listed[0].heldFor, { taskId: 'T-5', status: 'in_progress', reason: null });
  assert.ok(lib.formatRecentWorktreeWork(listed, root).entryLines[0].startsWith('feature-side — held for T-5 (in_progress) — '));
};

cases['recent work 4: a tag named main at its tip'] = () => {
  const { root, wt } = makeOutside();
  git(['tag', 'main', fileCommit(wt.dir, 'side.txt', 'work not on main')], root);
  assert.deepStrictEqual(recentOf(root).map((e) => [e.branch, e.classification]), [['feature-side', 'unintegrated']]);
};

cases['recent work 5: a clean worktree of the main branch, past the window'] = () => {
  const { tmp, root } = makeProject();
  git(['checkout', '-q', '-b', 'develop'], root);
  addWorktree(root, path.join(tmp, 'main-checkout'), 'main');
  assert.strictEqual(recentOf(root).length, 1, 'control: inside the window the new directory is listed');
  assert.deepStrictEqual(recentOf(root, { now: later() }), []);
};

cases['recent work 6: root is a linked worktree'] = () => {
  const { tmp, root: primary } = makeProject();
  const linked = addWorktree(primary, path.join(tmp, 'linked'), 'feature');
  const wt = addRecentWork(primary, 'main');
  for (const dir of [primary, linked.dir, wt.dir]) fs.writeFileSync(path.join(dir, 'draft.txt'), 'draft\n');
  assert.deepStrictEqual(recentOf(linked.dir).map((e) => e.branch), [wt.branch], 'neither root nor the primary checkout');
};

cases['recent work 7: an old tag with the name of the branch'] = (label) => {
  const { tmp, root } = makeProject();
  const old = new Date(Date.now() - 48 * HOUR_MS);
  const env = { ...process.env, GIT_AUTHOR_DATE: old.toISOString(), GIT_COMMITTER_DATE: old.toISOString() };
  assert.strictEqual(spawnSync('git', ['commit', '-q', '--amend', '--no-edit', '--date', old.toISOString()], { cwd: root, env }).status, 0);
  const wt = addWorktree(root, path.join(tmp, 'side'), 'feature-side');
  fileCommit(wt.dir, 'side.txt', 'fresh work');
  git(['tag', 'feature-side', 'refs/heads/main'], root);
  fs.utimesSync(wt.dir, old, old);
  const listed = recentOf(root).map((e) => [e.branch, e.classification]);
  console.log(`  ${label}: ${JSON.stringify(listed)}`);
  assert.deepStrictEqual(listed, [['feature-side', 'unintegrated']]);
};

// --- letter case --------------------------------------------------------------

/** `dir` with the path part `part` in upper case; null, with a stand-down line, when the file system tells them apart. */
function otherCase(label, dir, part) {
  const cased = dir.replace(`${path.sep}${part}`, `${path.sep}${part.toUpperCase()}`);
  if (fs.existsSync(cased)) return cased;
  console.log(`${'[' + 'SKIP]'} ${label}: this file system does not ignore letter case`);
  return null;
}

cases['letter case: a linked worktree as root, a held worktree nested in it'] = (label) => {
  const { root } = makeProject();
  ignoreAgentDir(root);
  const outer = addAgent(root, 'outer');
  const held = addWorktree(outer.dir, path.join(agentDirOf(outer.dir), 'held'), 'worktree-agent-held');
  git(['commit', '-q', '--allow-empty', '-m', 'mavp-hold: T-5'], held.dir);
  writeHeading(root, 'T-5', '—', 'in_progress');
  const asRoot = otherCase(label, outer.dir, 'project');
  if (asRoot === null) return;
  const real = realRun(asRoot);
  console.log(`  ${label}: exit ${real.status}, ${JSON.stringify(real.stderr.split('\n')[0])}, removal lines ${JSON.stringify(removalLines(real.stdout))}`);
  assertAll([
    [real.status === 1 && real.stderr.includes('REFUSED: --prune-worktrees'), `exit ${real.status}`],
    [fs.existsSync(held.dir) && hasRef(root, `refs/heads/${held.branch}`), 'the held worktree remains'],
  ]);
};

cases['letter case: the primary checkout as root, from inside a linked worktree'] = (label) => {
  const { root } = makeProject();
  const from = addAgent(root, 'from');
  const other = addAgent(root, 'other');
  const asRoot = otherCase(label, root, 'project');
  if (asRoot === null) return;
  const real = realRun(asRoot, { cwd: from.dir });
  console.log(`  ${label}: exit ${real.status}, ${JSON.stringify(real.stderr.split('\n')[0])}, removal lines ${JSON.stringify(removalLines(real.stdout))}`);
  assertAll([
    [real.status === 1 && real.stderr.includes('REFUSED: --prune-worktrees'), `exit ${real.status}`],
    [fs.existsSync(from.dir) && fs.existsSync(other.dir), 'nothing is removed'],
  ]);
};

// --- T-1112: the reason of a hold ---------------------------------------------

const heading = (id, dash = '—') => `${'#'.repeat(3)} ${id} ${dash} Sample`;
const block = (id, status, dash) => [heading(id, dash), ...(status === null ? [] : [`- **Status:** ${status}`]), ''];
const writeBlocks = (root, ...blocks) =>
  fs.writeFileSync(path.join(root, 'BACKLOG.md'), ['# Backlog', '', '## Active Wave', '', ...blocks.flat()].join('\n'));

const FOR_TASK = 'held for an unfinished task (held-for in --worktree-report).';
const ON_BLOCK = "held because the task's block in BACKLOG.md could not be read (hold-reason in --worktree-report).";
const heldLines = (stdout) => stdout.split('\n').filter((l) => / worktree\(s\) held /.test(l));

cases['hold reason: the report line, for each reason read from BACKLOG.md'] = (label) => {
  const { root } = makeProject();
  const wt = addHeld(root, 'held');
  for (const [what, write, token, heldFor] of [
    ['in_progress', () => writeBlocks(root, block('T-5', 'in_progress')), 'held-for=T-5', { taskId: 'T-5', status: 'in_progress', reason: null }],
    ['duplicated heading', () => writeBlocks(root, block('T-5', 'merged'), block('T-5', 'merged')), 'held-for=T-5 hold-reason=duplicate-heading', { taskId: 'T-5', status: 'duplicate heading', reason: 'duplicate-heading' }],
    ['no Status', () => writeBlocks(root, block('T-5', null)), 'held-for=T-5 hold-reason=no-status', { taskId: 'T-5', status: 'no status', reason: 'no-status' }],
    ['hyphen heading', () => writeBlocks(root, block('T-5', 'in_progress', '-')), 'held-for=T-5 hold-reason=heading-not-recognised', { taskId: 'T-5', status: 'heading not recognised', reason: 'heading-not-recognised' }],
    ['BACKLOG.md cannot be read', () => { fs.rmSync(path.join(root, 'BACKLOG.md')); fs.mkdirSync(path.join(root, 'BACKLOG.md')); }, 'held-for=unreadable hold-reason=backlog', { taskId: null, status: 'hold could not be read', reason: 'backlog' }],
  ]) {
    write();
    const line = detailLine(report(root).stdout, wt.branch);
    const [entry] = classify(root);
    console.log(`  ${label}, ${what}: ${line}`);
    assert.ok(line.endsWith(` prunable=false ${token}`), `${what}: ${line}`);
    assert.deepStrictEqual(entry.heldFor, heldFor, what);
  }
};

cases['hold reason: a log call that fails or does not parse reads git'] = () => {
  const failing = () => {
    throw new Error('no git');
  };
  for (const [what, runner] of [['failed call', failing], ['record does not parse', () => 'not a record\0']]) {
    assert.deepStrictEqual(lib.findWorktreeHold(runner, 'refs/heads/main', 'refs/heads/x', 'text'),
      { taskId: null, status: 'hold could not be read', reason: 'git' }, what);
  }
  assert.deepStrictEqual(Object.values(lib.HOLD_REASONS), ['duplicate-heading', 'no-status', 'heading-not-recognised', 'git', 'backlog']);
};

cases['hold reason: the prune lines and the suggestion beside one removable worktree'] = (label) => {
  const { root } = makeProject();
  addHeld(root, 'held');
  const doubled = addAgent(root, 'doubled');
  git(['commit', '-q', '--allow-empty', '-m', 'mavp-hold: T-6'], doubled.dir);
  addIntegrated(root, 'done');
  writeBlocks(root, block('T-5', 'in_progress'), block('T-6', 'in_progress'), block('T-6', 'in_progress'));
  const dry = dryRun(root);
  const suggestion = report(root).stdout.split('\n').find((l) => l.startsWith('Suggested:'));
  console.log(`  ${label}: ${JSON.stringify(heldLines(dry.stdout))}\n  ${suggestion}`);
  assertAll([
    [dry.stdout.includes('DRY RUN — would remove 1 worktree(s):'), dry.stdout],
    [JSON.stringify(heldLines(dry.stdout)) === JSON.stringify([`1 worktree(s) ${FOR_TASK}`, `1 worktree(s) ${ON_BLOCK}`]), JSON.stringify(heldLines(dry.stdout))],
    [suggestion.includes("preview 1 removable worktree(s) (1 more clean-and-integrated held for an unfinished task; 1 more clean-and-integrated held because the task's block in BACKLOG.md could not be read)"), suggestion],
  ]);
};

cases['hold reason: an unread hold is counted by its cause and named by the close/handoff list'] = (label) => {
  const { root } = makeProject();
  addHeld(root, 'held');
  fs.mkdirSync(path.join(root, 'BACKLOG.md'));
  const dry = dryRun(root);
  const unread = lib.formatRecentWorktreeWork(recentOf(root, { now: later() }), root).entryLines[0];
  const onGit = gitShim(path.dirname(root), 'case "$*" in "log -z --no-show-signature "*) exit 128;; esac');
  const dryOnGit = run(PRUNE, root, ZERO, { env: onGit });
  console.log(`  ${label}: ${JSON.stringify(heldLines(dry.stdout))} ${JSON.stringify(heldLines(dryOnGit.stdout))}\n  ${unread}`);
  assertAll([
    [heldLines(dry.stdout)[0] === '1 worktree(s) held because the hold could not be read. Failed on git: 0, on BACKLOG.md: 1.', dry.stdout],
    [heldLines(dryOnGit.stdout)[0] === '1 worktree(s) held because the hold could not be read. Failed on git: 1, on BACKLOG.md: 0.', dryOnGit.stdout],
    [unread.includes('— held: hold could not be read (BACKLOG.md) —'), unread],
  ]);
};

cases['hold reason: without a reason the suggestion is byte-identical'] = () => {
  const held = (heldFor) => ({ classification: 'clean-and-integrated', prunable: false, heldFor });
  const free = { classification: 'clean-and-integrated', prunable: true, heldFor: null };
  assert.strictEqual(
    lib.formatWorktreePruneSuggestion([held({ taskId: 'T-5', status: 'in_progress', reason: null }), free]),
    "Suggested: run './scripts/mavp-operator --prune-worktrees' (dry-run) to preview 1 removable worktree(s) " +
      '(1 more clean-and-integrated held for an unfinished task); re-run with --yes only once zero sub-agents are live.'
  );
};

// --- T-1112: a branch with no commit ------------------------------------------

/** An agent worktree moved to a branch with no commit: `checkout --orphan`, then every file removed. */
function addNoCommit(root, name) {
  const wt = addAgent(root, name);
  const branch = `${wt.branch}-orphan`;
  git(['checkout', '-q', '--orphan', branch], wt.dir);
  git(['rm', '-rfq', '.'], wt.dir);
  return { dir: wt.dir, branch };
}

const recordOf = (root, dir) =>
  git(['worktree', 'list', '--porcelain'], root).split('\n\n').find((r) => r.startsWith(`worktree ${fs.realpathSync(dir)}\n`));

cases['no commit: a worktree on a branch with no commit is not held'] = (label) => {
  const { root } = makeProject();
  writeBlocks(root, block('T-5', 'in_progress'));
  const wt = addNoCommit(root, 'empty');
  const held = addHeld(root, 'held');
  console.log(`  ${label}, record: ${JSON.stringify(recordOf(root, wt.dir))}`);
  const of = (branch, options) => classify(root, options).find((e) => e.branch === branch);
  const entry = of(wt.branch);
  const { classification, integratedVia, patchStatus, prunable, heldFor } = entry;
  console.log(`  ${label}: ${JSON.stringify({ classification, integratedVia, patchStatus, prunable, heldFor })}`);
  const old = recentOf(root, { now: later() }).map((e) => e.branch);
  const line = detailLine(report(root).stdout, wt.branch);
  const real = realRun(root);
  console.log(`  ${label}: past the window ${JSON.stringify(old)}; ${line}`);
  assertAll([
    [heldFor === null, `heldFor ${JSON.stringify(heldFor)}`],
    [prunable === false, `prunable ${prunable}`],
    [!old.includes(wt.branch), 'not listed past the window'],
    [!line.includes('held-for'), line],
    [real.status === 0 && fs.existsSync(wt.dir), 'a real run leaves its directory'],
    [of(held.branch).heldFor.taskId === 'T-5' && old.includes(held.branch), 'a real hold commit holds as before'],
  ]);
  fs.writeFileSync(path.join(wt.dir, 'draft.txt'), 'draft\n');
  const listed = recentOf(root).find((e) => e.branch === wt.branch);
  assert.strictEqual(listed && listed.classification, 'dirty', 'with an untracked file it is listed as uncommitted work');
};

// --- T-1112: JSON output ------------------------------------------------------

cases['json: a direction-changing character of a status is written as an escape'] = (label) => {
  const { root } = makeProject();
  addHeld(root, 'held');
  const status = `in_${String.fromCodePoint(0x202e)}progress`;
  writeBlocks(root, block('T-5', status));
  const { stdout } = run(REPORT, root, ['--json']);
  console.log(`  ${label}: raw character present: ${stdout.includes(String.fromCodePoint(0x202e))}`);
  assert.ok(!stdout.includes(String.fromCodePoint(0x202e)), 'no such character in stdout');
  assert.ok(stdout.includes('in_\\u202eprogress'), 'written as a JSON escape');
  assert.strictEqual(JSON.parse(stdout).entries[0].heldFor.status, status, 'a parser reads the same value');
};

cases['json: every character safeText replaces, in every string'] = () => {
  const codes = [0, 8, 9, 10, 12, 13, 27, 31, 127, 0x85, 0x9f, 0x2028, 0x2029, 0x200b, 0x202e, 0x2060, 0x2066, 0xfeff, 0xfe0f, 0xe0041];
  const all = codes.map((c) => String.fromCodePoint(c)).join('');
  const doc = { [`key${all}`]: [all, 'a\\nb "c" \\u202e', 'é — 😀', 1, null, true, {}] };
  const out = lib.toSafeJson(doc);
  assert.deepStrictEqual(out.split('\n').filter((l) => lib.safeText(l) !== l), [], 'no line holds such a character');
  assert.deepStrictEqual(JSON.parse(out), JSON.parse(JSON.stringify(doc, null, 2)));
  for (const escape of ['\\u0000', '\\u0008', '\\u0009', '\\u000a', '\\u000c', '\\u000d', '\\u007f', '\\udb40\\udc41']) {
    assert.ok(out.includes(escape), escape);
  }
  assert.ok(out.includes('é — 😀') && out.includes('a\\\\nb \\"c\\" \\\\u202e'), 'other text is as JSON.stringify writes it');
};

// --- T-1112: a git operation in progress --------------------------------------

/** A finished agent worktree plus a branch `side` whose second commit conflicts with it. */
function makeOperation() {
  const { root } = makeProject();
  const wt = addIntegrated(root, 'done');
  git(['checkout', '-q', '-b', 'side'], root);
  fileCommit(root, 'base.txt', 'side one');
  fileCommit(root, 'base.txt', 'side two');
  git(['checkout', '-q', 'main'], root);
  return { root, wt };
}

const stops = (args, cwd, env) => {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  return res.status;
};

/** `operation` is named on the line and in --json, and neither the dry run nor --yes takes the worktree. */
function assertKept(label, root, wt, operation) {
  const [entry] = classify(root);
  const line = detailLine(report(root).stdout, wt.branch || path.basename(wt.dir));
  const json = JSON.parse(run(REPORT, root, ['--json', ...ZERO]).stdout).entries[0];
  const real = realRun(root);
  console.log(`  ${label}: exit ${real.status}, kept=${fs.existsSync(wt.dir)}; ${line}`);
  assertAll([
    [fs.existsSync(wt.dir), 'a real run leaves the directory'],
    [entry.prunable === false, `prunable ${entry.prunable}`],
    [entry.gitOperation === operation && json.gitOperation === operation, `gitOperation ${entry.gitOperation}`],
    [line.endsWith(` git-operation=${operation}`), line],
  ]);
}

/** The detail line of the only worktree, whatever its HEAD is on. */
const onlyLine = (root) => report(root).stdout.split('\n').find((l) => l.trim().startsWith('dirty=')).trim();

cases['git operation 1: a bisect with a clean tree'] = (label) => {
  const { root, wt } = makeOperation();
  git(['bisect', 'start'], wt.dir);
  assert.strictEqual(git(['status', '--porcelain'], wt.dir), '', 'fixture error: the tree is clean');
  assertKept(label, root, wt, 'bisect');
};

cases['git operation 2: a rebase paused with --autostash and a clean tree'] = (label) => {
  const { root, wt } = makeOperation();
  fs.writeFileSync(path.join(wt.dir, 'base.txt'), 'uncommitted edit\n');
  assert.strictEqual(stops(['rebase', '-q', '-i', '--autostash', 'refs/heads/main'], wt.dir, { GIT_SEQUENCE_EDITOR: "printf 'break\\n' >" }), 0);
  assert.strictEqual(git(['status', '--porcelain'], wt.dir), '', 'fixture error: the tree is clean');
  const real = realRun(root);
  const [entry] = classify(root);
  const line = onlyLine(root);
  console.log(`  ${label}: exit ${real.status}, kept=${fs.existsSync(wt.dir)}; ${line}`);
  assertAll([
    [fs.existsSync(wt.dir), 'a real run leaves the directory'],
    [entry.classification === 'dirty' && entry.prunable === false, `the dirty verdict stays: ${entry.classification}`],
    [entry.gitOperation === 'rebase' && line.endsWith(' git-operation=rebase'), line],
  ]);
};

cases['git operation 3: a cherry-pick resolved to no change, then ended'] = (label) => {
  const { root, wt } = makeOperation();
  assert.notStrictEqual(stops(['cherry-pick', 'side'], wt.dir), 0, 'fixture error: the pick conflicts');
  git(['checkout', '-q', 'HEAD', '--', 'base.txt'], wt.dir);
  assert.strictEqual(git(['status', '--porcelain'], wt.dir), '', 'fixture error: the tree is clean');
  assertKept(label, root, wt, 'cherry-pick');
  git(['cherry-pick', '--abort'], wt.dir);
  const [entry] = classify(root);
  const line = onlyLine(root);
  const real = realRun(root);
  console.log(`  ${label}, ended: ${line}; ${JSON.stringify(removalLines(real.stdout))}`);
  assertAll([
    [entry.gitOperation === null && !line.includes('git-operation'), line],
    [real.status === 0 && !fs.existsSync(wt.dir), 'removed once the operation was ended'],
  ]);
};

cases['git operation 4: the other state files'] = () => {
  const lineOf = (root) => [classify(root)[0].gitOperation, classify(root)[0].prunable];
  const merge = makeOperation();
  git(['merge', '-q', '--no-commit', '-s', 'ours', 'side'], merge.wt.dir);
  assert.deepStrictEqual(lineOf(merge.root), ['merge', false]);

  const revert = makeOperation();
  fileCommit(revert.root, 'progress.txt', 'another');
  assert.notStrictEqual(stops(['revert', '--no-edit', 'side'], revert.wt.dir), 0, 'fixture error: the revert conflicts');
  git(['checkout', '-q', 'HEAD', '--', 'base.txt'], revert.wt.dir);
  assert.deepStrictEqual(lineOf(revert.root), ['revert', false]);

  const am = makeOperation();
  const patch = path.join(path.dirname(am.root), 'side.patch');
  fs.writeFileSync(patch, `${git(['format-patch', '-1', 'side', '--stdout'], am.root)}\n`);
  assert.notStrictEqual(stops(['am', '-q', patch], am.wt.dir), 0, 'fixture error: the patch does not apply');
  assert.deepStrictEqual(lineOf(am.root), ['am', false]);

  // Two picks: the first is committed by hand, the second is still to do; only the sequencer says so.
  for (const [command, operation] of [['cherry-pick', 'cherry-pick'], ['revert', 'revert']]) {
    const seq = makeOperation();
    assert.notStrictEqual(stops([command, 'side', 'side~1'], seq.wt.dir), 0, 'fixture error: the first one conflicts');
    git(['checkout', '-q', 'HEAD', '--', 'base.txt'], seq.wt.dir);
    git(['commit', '-q', '--allow-empty', '--no-edit'], seq.wt.dir);
    assert.deepStrictEqual(lineOf(seq.root), [operation, false], `sequencer, ${command}`);
  }
};

cases['git operation 5: the suggestion, the prune line and the function that deletes'] = (label) => {
  const { root, wt } = makeOperation();
  addIntegrated(root, 'free');
  git(['bisect', 'start'], wt.dir);
  const suggestion = report(root).stdout.split('\n').find((l) => l.startsWith('Suggested:'));
  const refusal = refusalOf(root, entryOf(root, wt.dir));
  realRun(root);
  const after = dryRun(root);
  console.log(`  ${label}: ${suggestion}\n  direct call: ${refusal}`);
  assertAll([
    [suggestion.includes('preview 1 removable worktree(s) (1 more clean-and-integrated with a git operation in progress)'), suggestion],
    [refusal !== null && /has a git operation in progress \(bisect\)/.test(refusal) && fs.existsSync(wt.dir), `direct call: ${refusal}`],
    [after.stdout.includes('1 worktree(s) kept because a git operation is in progress (git-operation in --worktree-report).'), after.stdout],
  ]);
};

const pauseRebase = (dir) =>
  assert.strictEqual(stops(['rebase', '-q', '-i', 'refs/heads/main'], dir, { GIT_SEQUENCE_EDITOR: "printf 'break\\n' >" }), 0);
const KEPT_LINE = /^(\d+) worktree\(s\) kept because (.*)\.$/;
const keptLines = (stdout) => stdout.split('\n').filter((l) => KEPT_LINE.test(l));
const OPERATION_LINE = 'worktree(s) kept because a git operation is in progress (git-operation in --worktree-report).';

cases['git operation 6: the prune line counts every entry with one, a dirty one too'] = (label) => {
  const { root } = makeProject();
  const all = ['a', 'b', 'c', 'd'].map((name) => addIntegrated(root, name));
  for (const wt of all.slice(0, 2)) git(['bisect', 'start'], wt.dir);
  for (const wt of all.slice(2)) pauseRebase(wt.dir);
  const tokens = report(root).stdout.match(/ git-operation=\w+/g);
  const lines = keptLines(dryRun(root).stdout);
  console.log(`  ${label}: ${JSON.stringify(tokens)} ${JSON.stringify(lines)}`);
  assertAll([
    [classify(root).filter((e) => e.classification === 'dirty').length === 2, 'fixture error: the paused rebases read dirty'],
    [tokens.length === 4, `${tokens.length} tokens`],
    [JSON.stringify(lines) === JSON.stringify([`4 ${OPERATION_LINE}`]), JSON.stringify(lines)],
  ]);
};

cases['git operation 7: both kept lines beside a removable worktree'] = (label) => {
  const { root } = makeProject();
  ignoreAgentDir(root);
  addIntegrated(root, 'free');
  git(['bisect', 'start'], addIntegrated(root, 'busy').dir);
  const outer = addIntegrated(root, 'outer');
  const inner = addWorktree(outer.dir, path.join(agentDirOf(outer.dir), 'inner'), 'worktree-agent-inner');
  fs.writeFileSync(path.join(inner.dir, 'draft.txt'), 'draft\n');
  const dry = dryRun(root);
  console.log(`  ${label}: ${JSON.stringify(keptLines(dry.stdout))}`);
  assertAll([
    [dry.stdout.includes('DRY RUN — would remove 1 worktree(s):'), dry.stdout],
    [JSON.stringify(keptLines(dry.stdout)) === JSON.stringify([
      '1 worktree(s) kept because another worktree lies inside (nested-worktree in --worktree-report).',
      `1 ${OPERATION_LINE}`,
    ]), dry.stdout],
  ]);
};

cases['no commit: the recent-work list says so'] = (label) => {
  const { root } = makeProject();
  const wt = addNoCommit(root, 'empty');
  const lineOf = () => lib.formatRecentWorktreeWork(recentOf(root), root).entryLines[0];
  const clean = lineOf();
  fs.writeFileSync(path.join(wt.dir, 'draft.txt'), 'draft\n');
  const dirty = lineOf();
  console.log(`  ${label}: ${clean}\n  ${dirty}`);
  assertAll([
    [clean.startsWith(`${wt.branch} — branch has no commit — `), clean],
    [dirty.startsWith(`${wt.branch} — uncommitted changes, branch has no commit — `), dirty],
  ]);
};

cases['no commit: a lost branch ref and a tag named like it'] = (label) => {
  const { root } = makeProject();
  writeBlocks(root, block('T-5', 'in_progress'));
  const wt = addHeld(root, 'held');
  const ref = `refs/heads/${wt.branch}`;
  const hold = tipOf(root, wt.branch);
  git(['update-ref', `refs/tags/${ref}`, hold], root);
  git(['update-ref', '-d', ref], root);
  git(['rm', '-rfq', '.'], wt.dir);
  assert.strictEqual(git(['status', '--porcelain'], wt.dir), '', 'fixture error: the tree is clean');
  assert.strictEqual(git(['rev-parse', ref], root), hold, 'fixture error: the name of the lost ref leads to the tag');
  const [entry] = classify(root);
  const real = realRun(root);
  const { classification, patchStatus, prunable, head } = entry;
  console.log(`  ${label}: ${JSON.stringify({ classification, patchStatus, prunable, head })}; exit ${real.status}, kept=${fs.existsSync(wt.dir)}`);
  assertAll([
    [patchStatus === 'integrated', `fixture error: the comparison says integrated, got ${patchStatus}`],
    [prunable === false && classification === 'unintegrated', `${classification}, prunable ${prunable}`],
    [real.status === 0 && fs.existsSync(wt.dir), 'a real run leaves the directory'],
  ]);
};

/** makeOperation() in a repository with the ref format `format`; null, with a stand-down line, when git has no such format. */
function makeOperationIn(label, format) {
  process.env.GIT_DEFAULT_REF_FORMAT = format;
  let made;
  try {
    made = makeOperation();
  } finally {
    delete process.env.GIT_DEFAULT_REF_FORMAT;
  }
  if (format === 'files' || fs.existsSync(path.join(made.root, '.git', 'reftable'))) return made;
  console.log(`${'[' + 'SKIP]'} ${label}: this git has no ${format} ref format`);
  return null;
}

for (const format of ['files', 'reftable']) {
  cases[`git operation 8, ${format}: a cherry-pick that stops as empty, then ended`] = (label) => {
    const made = makeOperationIn(label, format);
    if (made === null) return;
    const { root, wt } = made;
    assert.notStrictEqual(stops(['cherry-pick', wt.branch], wt.dir), 0, 'fixture error: the pick stops');
    assert.strictEqual(git(['status', '--porcelain'], wt.dir), '', 'fixture error: the tree is clean');
    assertKept(label, root, wt, 'cherry-pick');
    git(['cherry-pick', '--abort'], wt.dir);
    const real = realRun(root);
    console.log(`  ${label}, ended: ${JSON.stringify(removalLines(real.stdout))}`);
    assert.ok(real.status === 0 && !fs.existsSync(wt.dir), 'removed once the operation was ended');
  };

  cases[`git operation 9, ${format}: a stopped revert`] = (label) => {
    const made = makeOperationIn(label, format);
    if (made === null) return;
    const { root, wt } = made;
    assert.notStrictEqual(stops(['revert', '--no-edit', 'side'], wt.dir), 0, 'fixture error: the revert conflicts');
    git(['checkout', '-q', 'HEAD', '--', 'base.txt'], wt.dir);
    assert.strictEqual(git(['status', '--porcelain'], wt.dir), '', 'fixture error: the tree is clean');
    assertKept(label, root, wt, 'revert');
  };
}

for (const format of ['files', 'reftable']) {
  cases[`git operation 11, ${format}: the autostash of a squash merge and a clean tree`] = (label) => {
    const made = makeOperationIn(label, format);
    if (made === null) return;
    const { root, wt } = made;
    fs.writeFileSync(path.join(wt.dir, 'base.txt'), 'uncommitted edit\n');
    git(['merge', '-q', '--squash', '--autostash', 'side'], wt.dir);
    git(['read-tree', '-u', '--reset', 'HEAD'], wt.dir);
    assert.strictEqual(git(['status', '--porcelain'], wt.dir), '', 'fixture error: the tree is clean');
    assert.strictEqual(git(['show', 'MERGE_AUTOSTASH:base.txt'], wt.dir), 'uncommitted edit', 'fixture error: the edit is only in the autostash');
    const [{ dirty, classification }] = classify(root);
    assertKept(label, root, wt, 'merge');
    assert.deepStrictEqual([dirty, classification], [true, 'dirty'], 'the autostash is uncommitted work');
    git(['reset', '-q', '--hard'], wt.dir); // moves the autostash to the stash list
    const real = realRun(root);
    console.log(`  ${label}, ended: ${JSON.stringify(removalLines(real.stdout))}`);
    assert.ok(real.status === 0 && !fs.existsSync(wt.dir), 'removed once the operation was ended');
  };
}

cases['git operation 10: git fails on the name, and a file git does not read as a ref'] = (label) => {
  const { root, wt } = makeOperation();
  const failing = gitShim(path.dirname(root), 'case "$*" in "rev-parse --verify --quiet REVERT_HEAD") exit 128;; esac');
  const line = detailLine(report(root, { env: failing }).stdout, wt.branch);
  const unread = realRun(root, { env: failing });
  console.log(`  ${label}: ${line}`);
  assertAll([
    [line.endsWith(' prunable=false git-operation=unreadable'), line],
    [unread.status === 0 && fs.existsSync(wt.dir), 'a real run leaves the directory'],
  ]);
  fs.writeFileSync(path.join(git(['rev-parse', '--absolute-git-dir'], wt.dir), 'CHERRY_PICK_HEAD'), '');
  assertKept(label, root, wt, 'cherry-pick');
};

// --- T-1112: the environment of the two commands --------------------------------

cases['environment: GIT_DIR at the primary repository and a bisecting worktree'] = (label) => {
  const { root } = makeProject();
  const wt = addAgent(root, 'busy');
  git(['bisect', 'start'], wt.dir);
  const gitDir = path.join(root, '.git');
  for (const env of [{ GIT_DIR: gitDir }, { GIT_DIR: gitDir, GIT_COMMON_DIR: gitDir, GIT_INDEX_FILE: path.join(gitDir, 'index') }]) {
    const line = detailLine(report(root, { env }).stdout, wt.branch);
    const real = realRun(root, { env });
    console.log(`  ${label}, ${Object.keys(env)}: exit ${real.status}, kept=${fs.existsSync(wt.dir)}; ${line}`);
    assertAll([
      [line.endsWith(' git-operation=bisect'), line],
      [real.status === 0 && fs.existsSync(wt.dir), 'a real run leaves the directory'],
      [keptLines(real.stdout)[0] === `1 ${OPERATION_LINE}`, real.stdout],
    ]);
  }
};

cases['environment: a prune run from a git hook of the same repository'] = (label) => {
  const { tmp, root } = makeProject();
  const busy = addIntegrated(root, 'busy');
  git(['bisect', 'start'], busy.dir);
  const free = addIntegrated(root, 'free');
  const hooks = path.join(tmp, 'hooks');
  const out = path.join(tmp, 'hook.out');
  fs.mkdirSync(hooks);
  fs.writeFileSync(path.join(hooks, 'pre-commit'), [
    '#!/bin/sh',
    `env | grep -E '^GIT_(DIR|INDEX_FILE)=' > '${out}'`,
    `MAVERICKS_PROJECT_ROOT='${root}' '${process.execPath}' '${PRUNE}' --yes ${ZERO.join(' ')} >> '${out}' 2>&1`,
    '',
  ].join('\n'), { mode: 0o755 });
  git(['-c', `core.hooksPath=${hooks}`, 'commit', '-q', '--allow-empty', '-m', 'runs the hook'], root);
  const text = fs.readFileSync(out, 'utf8');
  console.log(`  ${label}: ${JSON.stringify(text.split('\n').filter((l) => /^GIT_|removed/.test(l)))}`);
  assertAll([
    [/^GIT_INDEX_FILE=/m.test(text), 'fixture error: git gives the hook GIT_INDEX_FILE'],
    [!fs.existsSync(free.dir) && !hasRef(root, `refs/heads/${free.branch}`), text],
    [fs.existsSync(busy.dir), 'the bisecting worktree remains'],
  ]);
};

// --- T-1112: the session brief and letter case --------------------------------

cases['letter case: the session brief list, a linked worktree as root in another letter case'] = (label) => {
  const { tmp, root: primary } = makeProject();
  const linked = addWorktree(primary, path.join(tmp, 'linked'), 'feature');
  const side = addWorktree(primary, path.join(tmp, 'side'), 'feature-side');
  for (const dir of [primary, linked.dir, side.dir]) fs.writeFileSync(path.join(dir, 'draft.txt'), 'draft\n');
  const expected = [{ branch: side.branch, path: path.join('..', 'side'), changed_paths: 1 }];
  assert.deepStrictEqual(lib.listUncommittedWorktrees(linked.dir), expected, 'control: the root given as it is spelled');
  const asRoot = otherCase(label, linked.dir, 'linked');
  if (asRoot === null) return;
  const listed = lib.listUncommittedWorktrees(asRoot);
  console.log(`  ${label}: ${JSON.stringify(listed)}`);
  assert.deepStrictEqual(listed, expected, `the root itself is not listed, the other linked worktree is: ${JSON.stringify(listed)}`);
};

// --- the fixtures themselves ------------------------------------------------

cases['environment: a decoy repository in GIT_DIR stays unchanged'] = () => {
  const { root: decoy } = makeProject();
  const gitDir = path.join(decoy, '.git');
  const state = () => [
    git(['for-each-ref'], decoy),
    git(['worktree', 'list', '--porcelain'], decoy),
    git(['count-objects'], decoy),
    fs.readFileSync(path.join(gitDir, 'config'), 'utf8'),
    fs.readFileSync(path.join(gitDir, 'index')).toString('hex'),
  ];
  const before = state();
  const env = { ...process.env, GIT_DIR: gitDir, GIT_WORK_TREE: decoy, GIT_INDEX_FILE: path.join(gitDir, 'index'), GIT_COMMON_DIR: gitDir };
  for (const [file, label] of [['test-worktree-prune-scope.js', 'selection 1:'], ['test-worktree-prune-safety.js', 'branch main']]) {
    const res = spawnSync(process.execPath, [path.join(__dirname, file), label], { env, encoding: 'utf8' });
    assert.strictEqual(res.status, 0, `${file}: ${res.stdout}${res.stderr}`);
    assert.deepStrictEqual(state(), before, `${file} changed the decoy`);
  }
};

cases['environment: the test runner drops the four variables'] = () => {
  const { tmp, root: decoy } = makeProject();
  const dir = path.join(tmp, 'runner');
  fs.mkdirSync(dir);
  fs.copyFileSync(path.join(__dirname, 'run-tests.js'), path.join(dir, 'run-tests.js'));
  fs.writeFileSync(path.join(dir, 'test-sample.js'), [
    "const seen = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'KEPT'].filter((n) => n in process.env);",
    "require('node:assert').deepStrictEqual(seen, ['KEPT']);",
  ].join('\n'));
  const gitDir = path.join(decoy, '.git');
  const env = { ...process.env, KEPT: '1', GIT_DIR: gitDir, GIT_WORK_TREE: decoy, GIT_INDEX_FILE: path.join(gitDir, 'index'), GIT_COMMON_DIR: gitDir };
  const res = spawnSync(process.execPath, ['run-tests.js'], { cwd: dir, env, encoding: 'utf8' });
  assert.ok(res.status === 0 && res.stdout.includes('Summary: 1 passed, 0 failed'), res.stdout);
};

runCases(cases);
