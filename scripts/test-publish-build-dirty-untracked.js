'use strict';
// Regression test: T-1063 — the dirty-tree refusal of scripts/mavp-publish-build.js
// names untracked files and gives the stash form that includes them. Its
// porcelain check counts untracked files, which a plain stash leaves behind, so
// the old "commit or stash them" wording sent the operator to a command that
// does not clear the tree.
//
// The fixture is a local clone of this repository's HEAD in a temp dir, with
// this working tree's copy of the script committed over the clone's own (the
// script resolves its repo root from its own location, so it sees only the
// clone). One untracked file is planted. The refusal comes before every other
// step, so the mirror and clone-dir arguments are never touched.
//
// Pinned: exit status 1 (unchanged), the ABORT line names untracked files and
// --include-untracked and still names committing, the plain "stash them first"
// wording is gone; and the refusal condition is unchanged: a modified tracked
// file alone refuses with the same exit, a clean clone does not take this path.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const BUILD_SCRIPT = path.join(__dirname, 'mavp-publish-build.js');

const tempDirs = [];
process.on('exit', () => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function git(cwd, args) {
  return execFileSync(
    'git',
    ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
}

function makeSourceFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-build-dirty-untracked-'));
  tempDirs.push(dir);
  execFileSync('git', ['clone', '--quiet', REPO_ROOT, dir]);
  fs.copyFileSync(BUILD_SCRIPT, path.join(dir, 'scripts', 'mavp-publish-build.js'));
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '--allow-empty', '-m', 'fixture: the script under test']);
  return dir;
}

function runBuild(dir) {
  const result = spawnSync(
    process.execPath,
    [
      path.join(dir, 'scripts', 'mavp-publish-build.js'),
      path.join(dir, 'no-such-mirror'),
      path.join(dir, 'no-such-clone'),
      '--private-names',
      'fixturenameone',
      '--dry-run',
    ],
    { cwd: dir, encoding: 'utf8' }
  );
  return { status: result.status, stderr: result.stderr || '' };
}

// --- Untracked file only -----------------------------------------------------
{
  const dir = makeSourceFixture();
  fs.writeFileSync(path.join(dir, 'stray-untracked.txt'), 'x\n');
  const run = runBuild(dir);
  console.log(`untracked: exit ${run.status}`);
  assert.strictEqual(run.status, 1, `FAIL: the refusal exit status must stay 1, got ${run.status}: ${run.stderr}`);
  const abortLine = run.stderr.split('\n').find((line) => line.startsWith('ABORT:') && line.includes('has uncommitted'));
  assert.ok(abortLine, `FAIL: expected the dirty-tree ABORT line, got: ${run.stderr}`);
  assert.ok(abortLine.includes('untracked'), `FAIL: the refusal must name untracked files: ${abortLine}`);
  assert.ok(abortLine.includes('git stash push --include-untracked'), `FAIL: the refusal must give the stash form that includes untracked files: ${abortLine}`);
  assert.ok(/commit them/.test(abortLine), `FAIL: the refusal must still name committing: ${abortLine}`);
  assert.ok(!abortLine.includes('git clean'), `FAIL: the refusal must not suggest deleting files: ${abortLine}`);
  assert.ok(!abortLine.includes('commit or stash them first'), `FAIL: the old wording must be gone: ${abortLine}`);
  assert.ok(run.stderr.includes('stray-untracked.txt'), `FAIL: the porcelain listing must still print the file: ${run.stderr}`);
}

// --- Modified tracked file only: same condition, same exit -------------------
{
  const dir = makeSourceFixture();
  fs.appendFileSync(path.join(dir, 'README.md'), '\nedit\n');
  const run = runBuild(dir);
  console.log(`tracked edit: exit ${run.status}`);
  assert.strictEqual(run.status, 1, `FAIL: a tracked edit must still be refused with exit 1, got ${run.status}`);
  assert.ok(run.stderr.includes('has uncommitted or untracked changes'), `FAIL: expected the dirty-tree refusal: ${run.stderr}`);
}

console.log('test-publish-build-dirty-untracked: all cases passed');
