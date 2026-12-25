'use strict';
// Regression test: T-1069 - --prune-worktrees names the ignored entries a
// removal deletes. Git's own worktree removal does not count ignored files, so
// whatever an agent left in ignored paths (review frames, local settings,
// build output) used to vanish with no line saying so, in the dry run and in
// the real run alike.
//
// Covers (fixture repositories only, never the real repository):
//   1. dry run: a clean, integrated, aged worktree holding one ignored file
//      and one ignored directory prints the count and both names as git
//      reports them (the directory with its trailing slash); nothing removed.
//   2. --yes: prints the same line BEFORE the removal line, then removes.
//   3. a worktree with no ignored entry prints no such line (and is still
//      listed and removed, so classification is unchanged).
//   4. a worktree with more ignored entries than the stated cap lists the cap
//      and counts the rest.
//   5. a name holding a control character is printed escaped, on one line.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const PRUNE_SCRIPT = path.join(__dirname, 'mavp-operator-prune-worktrees.js');

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

// A main repo with an ignore rule, and three linked worktrees that are each
// clean and integrated by cherry-pick (tip unreachable from main, patch-equivalent
// to a main commit), exactly the shape the prune classifier calls prunable.
function makeFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t1069-fixture-'));
  const mainDir = path.join(tmp, 'main');
  fs.mkdirSync(mainDir);
  git(['init', '-q', '-b', 'main'], mainDir);
  git(['config', 'user.email', 'demo@example.invalid'], mainDir);
  git(['config', 'user.name', 'Fixture User'], mainDir);
  fs.writeFileSync(path.join(mainDir, '.gitignore'), '*.log\nbuild/\nscratch-*\n');
  fs.writeFileSync(path.join(mainDir, 'base.txt'), 'base\n');
  git(['add', '-A'], mainDir);
  git(['commit', '-q', '-m', 'initial'], mainDir);

  const names = ['agent-some', 'agent-none', 'agent-many'];
  const dirs = {};
  const hashes = {};
  for (const name of names) {
    const dir = path.join(mainDir, '.claude', 'worktrees', name);
    git(['worktree', 'add', '-q', '-b', `worktree-${name}`, dir], mainDir);
    fs.writeFileSync(path.join(dir, `${name}.txt`), `${name} work\n`);
    git(['add', `${name}.txt`], dir);
    git(['commit', '-q', '-m', `work of ${name}`], dir);
    hashes[name] = git(['rev-parse', 'HEAD'], dir).trim();
    dirs[name] = dir;
  }
  // Main advances so each cherry-pick makes a genuinely new commit.
  fs.writeFileSync(path.join(mainDir, 'progress.txt'), 'main progress\n');
  git(['add', 'progress.txt'], mainDir);
  git(['commit', '-q', '-m', 'main progress'], mainDir);
  for (const name of names) git(['cherry-pick', hashes[name]], mainDir);

  // Ignored content: one file and one directory in agent-some; seven files in
  // agent-many; nothing in agent-none.
  fs.writeFileSync(path.join(dirs['agent-some'], 'local.log'), 'log\n');
  fs.mkdirSync(path.join(dirs['agent-some'], 'build'));
  fs.writeFileSync(path.join(dirs['agent-some'], 'build', 'out.bin'), 'bin\n');
  for (let i = 1; i <= 7; i++) fs.writeFileSync(path.join(dirs['agent-many'], `scratch-${i}.txt`), 'x\n');

  return { tmp, mainDir, dirs };
}

function runPrune(mainDir, argv) {
  return spawnSync(process.execPath, [PRUNE_SCRIPT, ...argv], {
    cwd: mainDir,
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: mainDir },
    encoding: 'utf8',
  });
}

const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const ignoredLines = (out) => strip(out).split('\n').filter((l) => /^\s+ignored: /.test(l));

// ---- Test 1: dry run names the ignored entries --------------------------------
{
  const fx = makeFixture();
  const r = runPrune(fx.mainDir, ['--mtime-threshold', '0']);
  assert.strictEqual(r.status, 0, `Test 1 FAIL: dry run must exit 0 (stdout: ${r.stdout}\nstderr: ${r.stderr})`);
  const out = strip(r.stdout);
  assert.ok(/DRY RUN/.test(out), `Test 1 FAIL: expected the DRY RUN banner:\n${out}`);
  const lines = out.split('\n');
  const someIdx = lines.findIndex((l) => l.includes('agent-some') && l.includes('tip '));
  assert.ok(someIdx >= 0, `Test 1 FAIL: agent-some must be listed as prunable:\n${out}`);
  assert.strictEqual(
    lines[someIdx + 1],
    '    ignored: 2 entries deleted with the worktree: build/, local.log',
    `Test 1 FAIL: the line under agent-some must carry the count and both names as git reports them:\n${out}`
  );
  assert.ok(fs.existsSync(path.join(fx.dirs['agent-some'], 'local.log')), 'Test 1 FAIL: a dry run must remove nothing');

  // Test 3 (same run): no ignored entry, no such line, still listed.
  const noneIdx = lines.findIndex((l) => l.includes('agent-none') && l.includes('tip '));
  assert.ok(noneIdx >= 0, `Test 3 FAIL: agent-none must still be listed as prunable:\n${out}`);
  assert.ok(!/ignored: /.test(lines[noneIdx + 1] || ''), `Test 3 FAIL: a worktree with no ignored entry must print no ignored line:\n${out}`);

  // Test 4 (same run): cap of five names, the rest counted.
  const manyIdx = lines.findIndex((l) => l.includes('agent-many') && l.includes('tip '));
  assert.strictEqual(
    lines[manyIdx + 1],
    '    ignored: 7 entries deleted with the worktree: scratch-1.txt, scratch-2.txt, scratch-3.txt, scratch-4.txt, scratch-5.txt, and 2 more',
    `Test 4 FAIL: seven ignored entries must list five names and count two more:\n${out}`
  );
  assert.strictEqual(ignoredLines(r.stdout).length, 2, `Test 3 FAIL: exactly two worktrees hold ignored entries:\n${out}`);
  console.log('Test 1/3/4 passed: dry run prints the ignored line for agent-some (2 names) and agent-many (5 names + "and 2 more"), none for agent-none');
  fs.rmSync(fx.tmp, { recursive: true, force: true });
}

// ---- Test 2: --yes prints the line before it removes ---------------------------
{
  const fx = makeFixture();
  const r = runPrune(fx.mainDir, ['--yes', '--mtime-threshold', '0']);
  assert.strictEqual(r.status, 0, `Test 2 FAIL: --yes must exit 0 (stdout: ${r.stdout}\nstderr: ${r.stderr})`);
  const lines = strip(r.stdout).split('\n');
  const ignoredIdx = lines.indexOf('    ignored: 2 entries deleted with the worktree: build/, local.log');
  assert.ok(ignoredIdx >= 0, `Test 2 FAIL: the real run must print the same ignored line:\n${r.stdout}`);
  assert.ok(/removed .*agent-some/.test(lines[ignoredIdx + 1]), `Test 2 FAIL: the removal line must follow the ignored line:\n${r.stdout}`);
  assert.ok(!fs.existsSync(fx.dirs['agent-some']), 'Test 2 FAIL: agent-some must be removed');
  assert.ok(!fs.existsSync(fx.dirs['agent-none']), 'Test 2 FAIL: agent-none must be removed');
  assert.strictEqual(ignoredLines(r.stdout).length, 2, `Test 2 FAIL: agent-none must print no ignored line:\n${r.stdout}`);
  console.log('Test 2 passed: --yes prints the ignored line, then the removal line, then the worktree is gone');
  fs.rmSync(fx.tmp, { recursive: true, force: true });
}

// ---- Test 5: a control character in a name is escaped, the line stays one ------
{
  const fx = makeFixture();
  const odd = path.join(fx.dirs['agent-none'], 'scratch-' + String.fromCharCode(27) + '[2Jx');
  fs.writeFileSync(odd, 'x\n');
  const r = runPrune(fx.mainDir, ['--mtime-threshold', '0']);
  assert.strictEqual(r.status, 0, `Test 5 FAIL: dry run must exit 0 (stderr: ${r.stderr})`);
  assert.ok(!r.stdout.includes('scratch-' + String.fromCharCode(27)), 'Test 5 FAIL: no raw escape character may follow the name');
  assert.ok(strip(r.stdout).includes('scratch-\\x1b[2Jx'), `Test 5 FAIL: the escape character must print as a visible escape:\n${r.stdout}`);
  console.log('Test 5 passed: an escape character in an ignored name prints as \\x1b');
  fs.rmSync(fx.tmp, { recursive: true, force: true });
}

console.log('\nAll T-1069 prune ignored-entries assertions passed.');
