'use strict';
// Regression test: T-505 — mavp-publish-assemble.js path containment.
//
// Exercises resolveContained() (added by T-505) directly against fixture
// data via the module.exports the script now provides (same pattern
// check-publish-manifest.js already uses for testability):
//
//   1. A well-behaved relative path resolves inside its parent and returns
//      the joined path (no exit, no side effect) — the happy path used by
//      every legitimate ship/reset manifest entry.
//   2. A manifest entry containing ".." segments that would resolve OUTSIDE
//      its parent directory is refused: the process exits non-zero and
//      writes NOTHING outside the intended parent. Verified in a child
//      process (spawnSync) because resolveContained() calls process.exit()
//      on the escape path, which would otherwise kill the test runner.
//   3. Simulates the exact source-then-destination call order the real
//      assemble loop uses (resolveContained(src) -> existence check ->
//      resolveContained(dest) -> copy) with a malicious entry, and proves
//      no file is written anywhere under a sibling "must-stay-clean"
//      directory once the escape is refused.
//
// Why not drive this end-to-end through the real CLI against this repo's
// own manifest? A manifest entry with literal ".." segments can never
// pass the T-331 preflight completeness check in the first place — git
// itself can never track a path whose component is literally ".." (the
// filesystem resolves it away before `git add` ever sees it), so the
// preflight step would always reject such an entry before reaching
// resolveContained(). That is exactly why resolveContained() is
// defense-in-depth against a hand-edited/corrupt manifest rather than
// something reachable via the git-backed happy path — see the T-505 code
// comment on resolveContained() in mavp-publish-assemble.js. Testing the
// exported function directly (verification_type: unit, per BACKLOG T-505)
// is therefore the correct level, not a workaround.
//
// T-1040 adds Tests 4-7 for the output-directory check (checkOutputDir) and
// the two HEAD-tree refusal texts. The script empties its output directory
// recursively, so NOTHING below ever hands it an ancestor of the real
// repository: the predicate is driven in-process against throwaway paths,
// and every end-to-end run executes a COPY of the script from a fixture
// repository under a fresh temp parent (buildFixture), asserting first that
// the output directory it is given cannot contain the real checkout.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const ASSEMBLE_SCRIPT = path.join(__dirname, 'mavp-publish-assemble.js');
const { resolveContained, pathExists, copyFile, checkOutputDir, discoverProtectedRoots } = require('./mavp-publish-assemble.js');

const tempDirs = [];
function mkTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
function cleanupTempDirs() {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
process.on('exit', cleanupTempDirs);

// ---------------------------------------------------------------------------
// Test 1: well-behaved relative path stays contained (happy path).
// ---------------------------------------------------------------------------
{
  const parent = mkTempDir('mavp-containment-parent-');
  const resolved = resolveContained(parent, 'docs/CLAUDE.md', 'ship destination path');
  assert.strictEqual(
    resolved,
    path.join(parent, 'docs', 'CLAUDE.md'),
    'Test 1 FAIL: a normal relative path should resolve to the expected joined path'
  );
  console.log('Test 1 passed: a well-behaved relative path resolves inside its parent unchanged');
}

// ---------------------------------------------------------------------------
// Test 2: a ".." escape attempt is refused — non-zero exit, in a child
// process (resolveContained calls process.exit() on the escape branch).
// ---------------------------------------------------------------------------
{
  const parent = mkTempDir('mavp-containment-parent-');
  const escapeRelPath = '../../../../etc/mavp-t505-escape-fixture.txt';

  const childScript = `
    const { resolveContained } = require(${JSON.stringify(ASSEMBLE_SCRIPT)});
    resolveContained(${JSON.stringify(parent)}, ${JSON.stringify(escapeRelPath)}, 'ship destination path');
    console.log('UNREACHABLE — resolveContained should have exited before this line');
  `;

  const result = spawnSync(process.execPath, ['-e', childScript], { encoding: 'utf8' });

  assert.notStrictEqual(result.status, 0, 'Test 2 FAIL: escape attempt should exit non-zero');
  assert.ok(
    !result.stdout.includes('UNREACHABLE'),
    'Test 2 FAIL: resolveContained should have exited before returning a value'
  );
  assert.ok(
    /path escape refused/.test(result.stderr),
    `Test 2 FAIL: expected "path escape refused" in stderr, got:\n${result.stderr}`
  );
  console.log('Test 2 passed: a ".." escape attempt exits non-zero with "path escape refused" and never returns a path');
}

// ---------------------------------------------------------------------------
// Test 3: nothing is written outside the intended parent when the real
// assemble-loop call order (resolve src -> exists check -> resolve dest ->
// copy) hits a malicious entry — simulated with the exported primitives in
// the SAME order main() uses, proving the escape is caught before any I/O.
// ---------------------------------------------------------------------------
{
  const tempExtractDir = mkTempDir('mavp-containment-src-');
  const outDir = mkTempDir('mavp-containment-out-');
  const sentinelParentDir = mkTempDir('mavp-containment-sentinel-parent-');
  // A directory placed as a SIBLING of outDir — this is what a `../` escape
  // from outDir would land in. It starts empty; the assertion is that it
  // stays empty.
  const outDirParent = path.dirname(outDir);

  // A legitimate ship entry: written first, exactly like main()'s loop
  // would for any well-formed manifest entry — proves the "well-behaved
  // entries still get copied" side of the story, not just the refusal.
  fs.writeFileSync(path.join(tempExtractDir, 'good.txt'), 'legit content\n');
  {
    const srcPath = resolveContained(tempExtractDir, 'good.txt', 'ship source path');
    assert.ok(pathExists(srcPath), 'Test 3 setup FAIL: good.txt should exist in the fake extraction');
    const destPath = resolveContained(outDir, 'good.txt', 'ship destination path');
    copyFile(srcPath, destPath);
  }
  assert.ok(
    fs.existsSync(path.join(outDir, 'good.txt')),
    'Test 3 FAIL: a well-behaved entry should still be copied into outDir'
  );

  // A malicious ship entry attempting to escape outDir via "..". Run the
  // identical resolve-then-copy sequence in a CHILD PROCESS (the escape
  // resolution calls process.exit()), then assert the sentinel directory
  // — a sibling of outDir, the escape's landing zone — remains empty.
  const maliciousRelPath = '../mavp-t505-escape-fixture.txt';
  const childScript = `
    const { resolveContained, pathExists, copyFile } = require(${JSON.stringify(ASSEMBLE_SCRIPT)});
    const fs = require('node:fs');
    const path = require('node:path');
    const tempExtractDir = ${JSON.stringify(tempExtractDir)};
    const outDir = ${JSON.stringify(outDir)};
    const maliciousRelPath = ${JSON.stringify(maliciousRelPath)};
    fs.writeFileSync(path.join(tempExtractDir, 'evil-source.txt'), 'attacker-controlled content\\n');
    // Mirror main()'s real loop body exactly: resolve source (contained to
    // tempExtractDir), existence check, THEN resolve destination (contained
    // to outDir) before ever calling copyFile.
    const srcPath = resolveContained(tempExtractDir, 'evil-source.txt', 'ship source path');
    if (!pathExists(srcPath)) { console.error('setup broken'); process.exit(3); }
    const destPath = resolveContained(outDir, maliciousRelPath, 'ship destination path');
    copyFile(srcPath, destPath);
    console.log('UNREACHABLE — copyFile should never have been called');
  `;
  const result = spawnSync(process.execPath, ['-e', childScript], { encoding: 'utf8' });

  assert.notStrictEqual(result.status, 0, 'Test 3 FAIL: malicious destination entry should exit non-zero');
  assert.ok(
    !result.stdout.includes('UNREACHABLE'),
    'Test 3 FAIL: copyFile must never be reached for a malicious destination entry'
  );

  // The escape target ("../mavp-t505-escape-fixture.txt" relative to outDir)
  // would land directly in outDirParent (outDir's own parent). Prove it was
  // never created there.
  const wouldHaveEscapedTo = path.join(outDirParent, 'mavp-t505-escape-fixture.txt');
  assert.ok(
    !fs.existsSync(wouldHaveEscapedTo),
    `Test 3 FAIL: escape target was written outside outDir at ${wouldHaveEscapedTo}`
  );
  // Also confirm the sentinel directory (a clean control location) never
  // received anything either.
  assert.deepStrictEqual(
    fs.readdirSync(sentinelParentDir),
    [],
    'Test 3 FAIL: sentinel control directory should remain untouched'
  );
  console.log('Test 3 passed: malicious ".." destination entry refused before copyFile — nothing written outside outDir');
}

// ---------------------------------------------------------------------------
// T-1040 helpers.
// ---------------------------------------------------------------------------
const REAL_REPO_ROOT = fs.realpathSync(path.resolve(__dirname, '..'));

// Builds a throwaway git repository under a FRESH temp parent, holding a copy
// of the assembler (and the two scripts it loads) plus a tiny canonical
// manifest, and a sentinel file BESIDE the repository (in the parent). The
// script is only ever executed from this copy, so its REPO_ROOT is the
// fixture and never the real checkout.
// layout 'linked' (T-1040 criterion 10) puts the primary checkout at
// <parent>/a/repo and adds a linked worktree at <parent>/wt; `script` is then
// the worktree's copy. 'linked-separate' additionally keeps the primary's git
// directory apart at <parent>/b/gitdir — a layout in which git names no
// checkout for the primary at all.
function buildFixture(layout) {
  const separate = layout === 'linked-separate';
  const linked = layout === 'linked' || separate;
  const parent = fs.realpathSync(mkTempDir('mavp-t1040-fixture-'));
  const repo = linked ? path.join(parent, 'a', 'repo') : path.join(parent, 'repo');
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'templates'));
  if (separate) fs.mkdirSync(path.join(parent, 'b'));
  for (const name of ['mavp-publish-assemble.js', 'mavp-publish-verify-provenance.js', 'check-publish-manifest.js']) {
    fs.copyFileSync(path.join(__dirname, name), path.join(repo, 'scripts', name));
  }
  fs.writeFileSync(path.join(repo, 'README.md'), 'readme\n');
  fs.writeFileSync(path.join(repo, 'INTERNAL.md'), 'internal\n');
  fs.writeFileSync(path.join(repo, 'templates', 'START.md'), 'starter\n');
  fs.writeFileSync(path.join(repo, 'BACKLOG.md'), 'live state\n');
  const manifest = {
    ship: [
      'README.md',
      'scripts/mavp-publish-assemble.js',
      'scripts/mavp-publish-verify-provenance.js',
      'scripts/check-publish-manifest.js',
      'scripts/publish-manifest.json',
      'templates/START.md',
    ],
    reset: { 'BACKLOG.md': 'templates/START.md' },
    exclude: { 'INTERNAL.md': 'fixture-internal' },
    preserve: {},
  };
  writeFixtureManifest(repo, manifest);
  if (separate) {
    fixtureGit(repo, ['init', '-b', 'main', '--separate-git-dir', path.join(parent, 'b', 'gitdir'), repo]);
  } else {
    fixtureGit(repo, ['init', '-b', 'main']);
  }
  fixtureGit(repo, ['add', '-A']);
  fixtureGit(repo, ['commit', '-m', 'fixture']);
  fs.writeFileSync(path.join(parent, 'sentinel.txt'), 'keep me\n');
  const result = { parent, repo, manifest, script: path.join(repo, 'scripts', 'mavp-publish-assemble.js') };
  if (linked) {
    result.gitdir = separate ? path.join(parent, 'b', 'gitdir') : path.join(repo, '.git');
    result.worktree = path.join(parent, 'wt');
    fixtureGit(repo, ['worktree', 'add', '-b', 'linked-branch', result.worktree]);
    result.script = path.join(result.worktree, 'scripts', 'mavp-publish-assemble.js');
  }
  return result;
}
function writeFixtureManifest(repo, manifest) {
  fs.writeFileSync(path.join(repo, 'scripts', 'publish-manifest.json'), JSON.stringify(manifest, null, 2));
}
// A spawn env with every GIT_-prefixed variable removed, so an ambient
// GIT_DIR (hooks set one) can never steer a fixture's git calls elsewhere.
function cleanEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('GIT_')) env[key] = value;
  }
  return env;
}
function fixtureGit(repo, args) {
  return execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.com', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: cleanEnv(),
  });
}
// Independent safety net: whatever string a test hands the script, it must
// not be (or reach through a symlink to) the real checkout, its primary
// checkout, its shared git directory, or any parent of them.
function assertUnrelatedToReal(outDir) {
  const found = typeof discoverProtectedRoots === 'function' ? discoverProtectedRoots(REAL_REPO_ROOT) : { ok: false };
  const extra = found.ok ? found.roots : [];
  const check = checkOutputDir(outDir, REAL_REPO_ROOT, extra);
  // A symlinked last component is refused AFTER the relation checks, so
  // 'symlink' here means the relations were already found clear.
  assert.ok(
    check.ok || check.relation === 'symlink',
    `SAFETY: refusing to hand ${outDir} to the script — it is not unrelated to the real checkout (${check.relation})`
  );
}
// The only way the script is run from this file. Refuses (throws) before
// spawning unless the script is a fixture copy and the output directory is
// provably not the real checkout, an ancestor of it, or inside it.
function runFixtureScript(fixture, outDir, options = {}) {
  const scriptDir = path.dirname(fixture.script);
  assert.notStrictEqual(
    fs.realpathSync(scriptDir),
    fs.realpathSync(__dirname),
    'SAFETY: refusing to run the real script — only a fixture copy may be executed'
  );
  assertUnrelatedToReal(fixture.repo);
  assertUnrelatedToReal(outDir);
  const cwd = fixture.worktree || fixture.repo;
  console.log(`  [run] script=${fixture.script} out=${outDir} (real checkout: ${REAL_REPO_ROOT})`);
  return spawnSync(process.execPath, [fixture.script, outDir], {
    cwd,
    encoding: 'utf8',
    env: options.env || cleanEnv(),
  });
}

// ---------------------------------------------------------------------------
// Test 4 (T-1040): checkOutputDir refuses an output path that equals, lies
// inside or CONTAINS the repository root — symlinks resolved — and accepts
// an unrelated one. Pure function of two paths: nothing is deleted here.
// ---------------------------------------------------------------------------
{
  const parent = mkTempDir('mavp-t1040-pred-');
  const root = path.join(parent, 'repo');
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
  const sibling = path.join(parent, 'sibling');
  fs.mkdirSync(sibling);
  const linkDir = mkTempDir('mavp-t1040-links-');
  const linkToParent = path.join(linkDir, 'to-parent');
  const linkInside = path.join(linkDir, 'to-inside');
  const linkToRoot = path.join(linkDir, 'to-root');
  const linkDangling = path.join(linkDir, 'dangling');
  fs.symlinkSync(parent, linkToParent);
  fs.symlinkSync(path.join(root, 'sub'), linkInside);
  fs.symlinkSync(root, linkToRoot);
  fs.symlinkSync(path.join(linkDir, 'nowhere'), linkDangling);
  const fsRoot = path.parse(parent).root;

  const rows = [
    ['the parent of the root', parent, false, 'contains'],
    ['the filesystem root', fsRoot, false, 'contains'],
    ['the root itself', root, false, 'equals'],
    ['an existing path inside the root', path.join(root, 'sub'), false, 'inside'],
    ['a not-yet-existing path inside the root', path.join(root, 'sub', 'a', 'b'), false, 'inside'],
    ['a symlink resolving to the parent', linkToParent, false, 'contains'],
    ['a symlink resolving inside the root', linkInside, false, 'inside'],
    ['a symlink resolving to the root', linkToRoot, false, 'equals'],
    ['a not-yet-existing path under a symlink to the root', path.join(linkToRoot, 'new'), false, 'inside'],
    ['a not-yet-existing path under a symlink to the parent', path.join(linkToParent, 'new'), true, undefined],
    ['parent-step after a symlink (lands on the root)', `${linkInside}${path.sep}..` /* path.join would fold the parent-step away lexically */, false, 'equals'],
    ['a dangling symlink', linkDangling, false, 'unresolvable'],
    ['a sibling temp directory', sibling, true, undefined],
    ['a path that does not exist yet', path.join(parent, 'not-yet', 'deeper'), true, undefined],
  ];
  console.log('Test 4 predicate table (output path -> verdict):');
  for (const [label, outPath, expectOk, expectRelation] of rows) {
    const result = checkOutputDir(outPath, root);
    console.log(`  ${label.padEnd(56)} ${result.ok ? 'ACCEPT' : `REFUSE (${result.relation})`}`);
    assert.strictEqual(result.ok, expectOk, `Test 4 FAIL: "${label}" (${outPath}) expected ${expectOk ? 'accept' : 'refuse'}`);
    if (!expectOk) {
      assert.strictEqual(result.relation, expectRelation, `Test 4 FAIL: "${label}" expected relation ${expectRelation}, got ${result.relation}`);
    }
  }
  // A relative spelling is resolved against the working directory.
  const rel = path.relative(process.cwd(), parent);
  assert.strictEqual(checkOutputDir(rel, root).relation, 'contains', 'Test 4 FAIL: a relative spelling of the parent must be refused as containing');
  console.log('Test 4 passed: equal / inside / contains refused (symlinks included), unrelated and not-yet-existing paths accepted');
}

// ---------------------------------------------------------------------------
// Test 5 (T-1040): end to end, from a FIXTURE copy of the repository only —
// the fixture's own parent as the output directory exits 1 naming that the
// path contains the source repository, and neither the fixture repository
// nor the sentinel beside it is touched.
// ---------------------------------------------------------------------------
{
  const fixture = buildFixture();
  console.log(`Test 5 fixture parent (the output directory handed to the script): ${fixture.parent}`);
  console.log(`Test 5 fixture repository: ${fixture.repo}   real checkout: ${REAL_REPO_ROOT}`);
  const result = runFixtureScript(fixture, fixture.parent);
  console.log(`Test 5 exit=${result.status} stderr: ${result.stderr.trim()}`);
  assert.strictEqual(result.status, 1, `Test 5 FAIL: expected exit 1, got ${result.status}\n${result.stdout}\n${result.stderr}`);
  assert.ok(
    /contains the source repository/.test(result.stderr),
    `Test 5 FAIL: stderr must name that the path contains the source repository, got:\n${result.stderr}`
  );
  assert.ok(fs.existsSync(path.join(fixture.repo, '.git')), 'Test 5 FAIL: the fixture repository was deleted');
  assert.ok(fs.existsSync(path.join(fixture.repo, 'README.md')), 'Test 5 FAIL: the fixture repository content was deleted');
  assert.strictEqual(fs.readFileSync(path.join(fixture.parent, 'sentinel.txt'), 'utf8'), 'keep me\n', 'Test 5 FAIL: the sentinel beside the repository was deleted or changed');
  console.log('Test 5 passed: the fixture parent is refused as containing the source repository; fixture repo and sentinel survive');
}

// ---------------------------------------------------------------------------
// Test 6 (T-1040): CONTROL — a non-empty directory unrelated to the
// repository is still emptied and filled as before.
// ---------------------------------------------------------------------------
{
  const fixture = buildFixture();
  const outDir = mkTempDir('mavp-t1040-control-out-');
  fs.writeFileSync(path.join(outDir, 'stale.txt'), 'stale\n');
  fs.mkdirSync(path.join(outDir, 'old', 'nested'), { recursive: true });
  fs.writeFileSync(path.join(outDir, 'old', 'nested', 'stale2.txt'), 'stale\n');
  const result = runFixtureScript(fixture, outDir);
  assert.strictEqual(result.status, 0, `Test 6 FAIL: control run should exit 0, got ${result.status}\n${result.stdout}\n${result.stderr}`);
  assert.ok(!fs.existsSync(path.join(outDir, 'stale.txt')) && !fs.existsSync(path.join(outDir, 'old')), 'Test 6 FAIL: stale output was not emptied');
  assert.strictEqual(fs.readFileSync(path.join(outDir, 'README.md'), 'utf8'), 'readme\n', 'Test 6 FAIL: a ship file was not assembled');
  assert.strictEqual(fs.readFileSync(path.join(outDir, 'BACKLOG.md'), 'utf8'), 'starter\n', 'Test 6 FAIL: the reset destination must equal its starter');
  assert.ok(!fs.existsSync(path.join(outDir, 'INTERNAL.md')), 'Test 6 FAIL: an exclude path was copied');
  console.log('Test 6 passed: an unrelated non-empty output directory is emptied and filled as before');
}

// ---------------------------------------------------------------------------
// Test 7 (T-1040): a file registered in the manifest and staged but not
// committed is refused with the true cause — not in the committed HEAD tree,
// committed content only, commit it or remove the entry — and the old
// "manifest/index mismatch" wording is gone. Same for a reset starter.
// ---------------------------------------------------------------------------
{
  const fixture = buildFixture();
  fs.writeFileSync(path.join(fixture.repo, 'NEWFILE.md'), 'new\n');
  fixture.manifest.ship.push('NEWFILE.md');
  writeFixtureManifest(fixture.repo, fixture.manifest);
  fixtureGit(fixture.repo, ['add', 'NEWFILE.md']);
  const outDir = path.join(mkTempDir('mavp-t1040-staged-out-'), 'out');
  const result = runFixtureScript(fixture, outDir);
  console.log(`Test 7 ship exit=${result.status} stderr: ${result.stderr.trim()}`);
  assert.strictEqual(result.status, 1, 'Test 7 FAIL: a staged-only ship path must exit 1');
  assert.ok(/ERROR: ship path "NEWFILE\.md" is registered in the manifest but is not in the committed HEAD tree/.test(result.stderr), `Test 7 FAIL: cause not named:\n${result.stderr}`);
  assert.ok(/committed content only/.test(result.stderr), 'Test 7 FAIL: must say the assembler reads committed content only');
  assert.ok(/Commit the file together with its manifest entry, or remove the entry/.test(result.stderr), 'Test 7 FAIL: must say how to get out');
  assert.ok(!/manifest\/index mismatch/.test(result.stderr), 'Test 7 FAIL: the old wording must be gone');

  // Reset-starter twin: the starter is staged only.
  const fixture2 = buildFixture();
  fs.writeFileSync(path.join(fixture2.repo, 'templates', 'NEW_START.md'), 'new starter\n');
  fixture2.manifest.reset = { 'BACKLOG.md': 'templates/NEW_START.md' };
  // Classified exclude so the preflight (which reads the index) passes and the
  // HEAD-archive refusal is the one that fires.
  fixture2.manifest.exclude['templates/NEW_START.md'] = 'fixture-staged-starter';
  writeFixtureManifest(fixture2.repo, fixture2.manifest);
  fixtureGit(fixture2.repo, ['add', 'templates/NEW_START.md']);
  const result2 = runFixtureScript(fixture2, path.join(mkTempDir('mavp-t1040-staged-out-'), 'out'));
  console.log(`Test 7 reset exit=${result2.status} stderr: ${result2.stderr.trim()}`);
  assert.strictEqual(result2.status, 1, 'Test 7 FAIL: a staged-only reset starter must exit 1');
  assert.ok(/reset starter "templates\/NEW_START\.md" \(for destination "BACKLOG\.md"\) is not in the committed HEAD tree/.test(result2.stderr), `Test 7 FAIL: reset cause not named:\n${result2.stderr}`);
  assert.ok(/committed content only/.test(result2.stderr) && /Commit the starter together with its manifest entry, or remove the entry/.test(result2.stderr), 'Test 7 FAIL: reset way out not named');
  console.log('Test 7 passed: both HEAD-tree refusals name the cause and the way out; "manifest/index mismatch" is gone');
}

// ---------------------------------------------------------------------------
// Test 8 (T-1040 criterion 8): an output argument whose LAST component is a
// symlink — trailing separators and "." included — is refused before anything
// is read or removed, and neither the link nor its target changes. A symlink
// higher up the path keeps working (os.tmpdir() itself goes through one on
// macOS).
// ---------------------------------------------------------------------------
{
  const root = mkTempDir('mavp-t1040-sym-root-');
  const target = mkTempDir('mavp-t1040-sym-target-');
  fs.writeFileSync(path.join(target, 'precious.txt'), 'precious\n');
  const linkDir = mkTempDir('mavp-t1040-sym-links-');
  const link = path.join(linkDir, 'out-link');
  fs.symlinkSync(target, link);
  const realOutHolder = mkTempDir('mavp-t1040-sym-holder-');
  fs.mkdirSync(path.join(realOutHolder, 'out'));
  const higherLink = path.join(linkDir, 'holder-link');
  fs.symlinkSync(realOutHolder, higherLink);

  console.log('Test 8 predicate rows:');
  for (const [label, outPath, expectOk] of [
    ['symlink as last component', link, false],
    ['symlink, one trailing separator', `${link}${path.sep}`, false],
    ['symlink, two trailing separators', `${link}${path.sep}${path.sep}`, false],
    ['symlink, trailing "/."', `${link}${path.sep}.`, false],
    ['symlink, missing segment popped after it', `${link}${path.sep}gone${path.sep}..`, false],
    ['real dir below a symlink higher up', path.join(higherLink, 'out'), true],
    ['not-yet-existing dir below a symlink higher up', path.join(higherLink, 'fresh'), true],
    ['plain mkdtemp directory', target, true],
  ]) {
    const result = checkOutputDir(outPath, root);
    console.log(`  ${label.padEnd(48)} ${result.ok ? 'ACCEPT' : `REFUSE (${result.relation})`}`);
    assert.strictEqual(result.ok, expectOk, `Test 8 FAIL: "${label}" expected ${expectOk ? 'accept' : 'refuse'}`);
    if (!expectOk) assert.strictEqual(result.relation, 'symlink', `Test 8 FAIL: "${label}" should be refused as a symlink`);
  }

  // End to end, fixture copy only: the link and its target survive.
  const fixture = buildFixture();
  for (const spelling of [link, `${link}${path.sep}`]) {
    const result = runFixtureScript(fixture, spelling);
    console.log(`Test 8 exit=${result.status} stderr: ${result.stderr.trim()}`);
    assert.strictEqual(result.status, 1, `Test 8 FAIL: a symlink output must exit 1 (got ${result.status})\n${result.stdout}`);
    assert.ok(/symbolic link/.test(result.stderr), `Test 8 FAIL: stderr must name the symbolic link:\n${result.stderr}`);
    assert.ok(fs.lstatSync(link).isSymbolicLink(), 'Test 8 FAIL: the link itself was replaced');
    assert.strictEqual(fs.readlinkSync(link), target, 'Test 8 FAIL: the link now points elsewhere');
    assert.strictEqual(fs.readFileSync(path.join(target, 'precious.txt'), 'utf8'), 'precious\n', 'Test 8 FAIL: the link target was emptied or changed');
    assert.deepStrictEqual(fs.readdirSync(target), ['precious.txt'], 'Test 8 FAIL: the link target gained or lost entries');
  }
  // A symlink higher up still works end to end.
  const okResult = runFixtureScript(fixture, path.join(higherLink, 'out'));
  assert.strictEqual(okResult.status, 0, `Test 8 FAIL: a symlink higher up the path must keep working\n${okResult.stderr}`);
  assert.ok(fs.existsSync(path.join(realOutHolder, 'out', 'README.md')), 'Test 8 FAIL: nothing was assembled below the higher-up symlink');
  console.log('Test 8 passed: a symlink as the last component is refused and untouched; a symlink higher up still works');
}

// ---------------------------------------------------------------------------
// Test 9 (T-1040 criterion 9): "D/missing/../link/repo", where D/link points
// to the parent of the fixture repository. The old walk appended everything
// after the first missing segment lexically, so the symlink was never
// resolved. The predicate must refuse, and the fixture .git must survive an
// end-to-end run.
// ---------------------------------------------------------------------------
{
  const fixture = buildFixture();
  const D = fs.realpathSync(mkTempDir('mavp-t1040-bypass-'));
  fs.symlinkSync(fixture.parent, path.join(D, 'link'));
  const viaRepo = [D, 'missing', '..', 'link', 'repo'].join(path.sep);
  const viaParent = [D, 'missing', '..', 'link'].join(path.sep);
  const viaSibling = [D, 'missing', '..', 'link', 'elsewhere'].join(path.sep);
  console.log(`Test 9 D=${D}  D/link -> ${fixture.parent}`);
  const predRoot = fixture.repo;
  assert.strictEqual(checkOutputDir(viaRepo, predRoot).relation, 'equals', 'Test 9 FAIL: D/missing/../link/repo must resolve to the repository itself');
  assert.strictEqual(checkOutputDir(viaParent, predRoot).relation, 'contains', 'Test 9 FAIL: D/missing/../link must resolve to the parent that contains the repository');
  assert.strictEqual(checkOutputDir(viaSibling, predRoot).ok, true, 'Test 9 FAIL: a sibling reached the same way must still be accepted');
  for (const out of [viaRepo, viaParent]) {
    const result = runFixtureScript(fixture, out);
    console.log(`Test 9 exit=${result.status} stderr: ${result.stderr.trim()}`);
    assert.strictEqual(result.status, 1, `Test 9 FAIL: expected exit 1 for ${out}, got ${result.status}\n${result.stdout}`);
    assert.ok(fs.existsSync(path.join(fixture.repo, '.git')), `Test 9 FAIL: the fixture .git was deleted via ${out}`);
    assert.ok(fs.existsSync(path.join(fixture.repo, 'README.md')), 'Test 9 FAIL: the fixture repository content was deleted');
    assert.ok(fs.existsSync(path.join(fixture.parent, 'sentinel.txt')), 'Test 9 FAIL: the sentinel beside the fixture was deleted');
  }
  console.log('Test 9 passed: the missing-segment/parent-step/symlink spelling is resolved, refused, and the fixture survives');
}

// ---------------------------------------------------------------------------
// Test 10 (T-1040 criterion 10): run from a LINKED worktree, the primary
// checkout and the shared git directory are protected roots too, with the
// same equals / inside / contains relations. The fixture keeps the primary at
// <parent>/a/repo and the linked worktree at <parent>/wt — both inside the
// fixture's own temp parent, never created from this repository.
// ---------------------------------------------------------------------------
{
  const fixture = buildFixture('linked');
  console.log(`Test 10 primary=${fixture.repo} gitdir=${fixture.gitdir} worktree=${fixture.worktree}`);
  const cases = [
    ['the primary checkout', fixture.repo, /into the primary checkout of the source repository: /],
    ['a path inside the primary checkout', path.join(fixture.repo, 'templates'), /inside the primary checkout of the source repository/],
    ['a path containing the primary checkout', path.dirname(fixture.repo), /contains the primary checkout of the source repository/],
    ['the shared git directory', fixture.gitdir, /into the shared git directory of the source repository: /],
    ['a path inside the shared git directory', path.join(fixture.gitdir, 'objects'), /inside the (primary checkout|shared git directory) of the source repository/],
  ];
  for (const [label, out, expected] of cases) {
    const result = runFixtureScript(fixture, out);
    console.log(`Test 10 ${label}: exit=${result.status} stderr: ${result.stderr.trim()}`);
    assert.strictEqual(result.status, 1, `Test 10 FAIL: ${label} must exit 1 (got ${result.status})\n${result.stdout}`);
    assert.ok(expected.test(result.stderr), `Test 10 FAIL: ${label} must name the protected root:\n${result.stderr}`);
    for (const survivor of [
      path.join(fixture.repo, '.git'),
      path.join(fixture.repo, 'README.md'),
      path.join(fixture.gitdir, 'HEAD'),
      path.join(fixture.gitdir, 'objects'),
      path.join(fixture.worktree, 'README.md'),
      path.join(fixture.parent, 'sentinel.txt'),
    ]) {
      assert.ok(fs.existsSync(survivor), `Test 10 FAIL: ${survivor} was destroyed by ${label}`);
    }
  }
  // Control: an unrelated directory still works from the linked worktree.
  const okOut = mkTempDir('mavp-t1040-linked-ok-');
  const okResult = runFixtureScript(fixture, okOut);
  assert.strictEqual(okResult.status, 0, `Test 10 FAIL: an unrelated output from a linked worktree must still work\n${okResult.stderr}`);
  assert.ok(fs.existsSync(path.join(okOut, 'README.md')), 'Test 10 FAIL: the control run assembled nothing');

  // When git cannot name them the script refuses: PATH holds an empty directory.
  const noGitBin = mkTempDir('mavp-t1040-nogit-');
  const guardedOut = mkTempDir('mavp-t1040-nogit-out-');
  fs.writeFileSync(path.join(guardedOut, 'keep.txt'), 'keep\n');
  const noGit = runFixtureScript(fixture, guardedOut, { env: { ...cleanEnv(), PATH: noGitBin } });
  console.log(`Test 10 git unavailable: exit=${noGit.status} stderr: ${noGit.stderr.trim()}`);
  assert.strictEqual(noGit.status, 1, 'Test 10 FAIL: with git unavailable the script must refuse');
  assert.ok(/could not name the primary checkout and the shared git directory/.test(noGit.stderr), `Test 10 FAIL: refusal text:\n${noGit.stderr}`);
  assert.strictEqual(fs.readFileSync(path.join(guardedOut, 'keep.txt'), 'utf8'), 'keep\n', 'Test 10 FAIL: the output directory was emptied although git could not name the roots');

  // Primary with a SEPARATE git directory: git lists the git directory where
  // the checkout should be, so it names no primary checkout — refuse too.
  const sep = buildFixture('linked-separate');
  const sepOut = mkTempDir('mavp-t1040-sep-out-');
  fs.writeFileSync(path.join(sepOut, 'keep.txt'), 'keep\n');
  const sepResult = runFixtureScript(sep, sepOut);
  console.log(`Test 10 separate git directory: exit=${sepResult.status} stderr: ${sepResult.stderr.trim()}`);
  assert.strictEqual(sepResult.status, 1, 'Test 10 FAIL: a primary git cannot name must be refused');
  assert.ok(/could not name the primary checkout/.test(sepResult.stderr), `Test 10 FAIL: refusal text:\n${sepResult.stderr}`);
  assert.ok(fs.existsSync(path.join(sepOut, 'keep.txt')) && fs.existsSync(path.join(sep.repo, 'README.md')), 'Test 10 FAIL: something was destroyed');
  console.log('Test 10 passed: primary checkout and shared git directory are refused (equals, inside, contains) and intact; no git or an unnameable primary means refuse');
}

// ---------------------------------------------------------------------------
// Test 11 (T-1040): both callers hand the script a directory under
// os.tmpdir(); the predicate must accept those shapes (shown on the predicate,
// the callers are not run).
// ---------------------------------------------------------------------------
{
  const protectedRoots = discoverProtectedRoots(REAL_REPO_ROOT);
  assert.ok(protectedRoots.ok, 'Test 11 FAIL: git must name the protected roots of the real checkout');
  const made = mkTempDir('mavp-publish-');
  for (const [label, out] of [
    ['mkdtemp under os.tmpdir()', made],
    ['a fresh name under os.tmpdir()', path.join(os.tmpdir(), `mavp-t1040-not-yet-${process.pid}`)],
    ['a fresh subdirectory of an mkdtemp directory', path.join(made, 'assembled')],
  ]) {
    const result = checkOutputDir(out, REAL_REPO_ROOT, protectedRoots.roots);
    console.log(`Test 11 ${label}: ${result.ok ? 'ACCEPT' : `REFUSE (${result.relation})`} ${out}`);
    assert.strictEqual(result.ok, true, `Test 11 FAIL: ${label} must be accepted`);
  }
  console.log('Test 11 passed: os.tmpdir()-based output directories are accepted');
}

// ---------------------------------------------------------------------------
// Test 12 (T-1040 follow-up 1): the protected-root lookup (and the script's
// other git calls) must not inherit a GIT_ steering variable. Run from a
// linked worktree in a fixture, with each of three environments pointing git
// at an UNRELATED fixture repository, the primary checkout and its .git are
// still refused and intact.
// ---------------------------------------------------------------------------
{
  const fixture = buildFixture('linked');
  const other = buildFixture();
  const otherGit = path.join(other.repo, '.git');
  const envs = [
    ['GIT_DIR', { GIT_DIR: otherGit }],
    ['GIT_DIR + GIT_WORK_TREE', { GIT_DIR: otherGit, GIT_WORK_TREE: other.repo }],
    ['GIT_COMMON_DIR', { GIT_COMMON_DIR: otherGit }],
  ];
  console.log(`Test 12 primary=${fixture.repo} worktree=${fixture.worktree} unrelated=${other.repo}`);
  for (const [label, extra] of envs) {
    for (const out of [fixture.repo, path.join(fixture.repo, '.git')]) {
      const result = runFixtureScript(fixture, out, { env: { ...cleanEnv(), ...extra } });
      console.log(`Test 12 ${label} out=${path.relative(fixture.parent, out)}: exit=${result.status} stderr: ${result.stderr.trim().slice(0, 160)}`);
      assert.strictEqual(result.status, 1, `Test 12 FAIL: with ${label} set, ${out} must be refused (exit ${result.status})\n${result.stdout}`);
      assert.ok(/primary checkout|shared git directory/.test(result.stderr), `Test 12 FAIL: ${label}: refusal must name a protected root:\n${result.stderr}`);
      for (const survivor of [path.join(fixture.repo, '.git', 'HEAD'), path.join(fixture.repo, 'README.md'), path.join(fixture.worktree, 'README.md')]) {
        assert.ok(fs.existsSync(survivor), `Test 12 FAIL: ${survivor} was destroyed with ${label} set`);
      }
    }
  }
  console.log('Test 12 passed: GIT_DIR, GIT_DIR + GIT_WORK_TREE and GIT_COMMON_DIR no longer steer the protected-root lookup');
}

// ---------------------------------------------------------------------------
// Test 13 (T-1040 follow-up 2): the check is repeated on the final path
// directly before the recursive removal. In the fixture copy the preflight
// script is replaced by one that, while the assembler is running, swaps an
// ANCESTOR of the output directory for a symlink to a victim directory. The
// assembler must exit 1 and the victim's file must survive.
// ---------------------------------------------------------------------------
{
  const fixture = buildFixture();
  const holder = fs.realpathSync(mkTempDir('mavp-t1040-swap-holder-'));
  const ancestor = path.join(holder, 'anc');
  fs.mkdirSync(ancestor);
  const victim = fs.realpathSync(mkTempDir('mavp-t1040-swap-victim-'));
  fs.mkdirSync(path.join(victim, 'out'));
  fs.writeFileSync(path.join(victim, 'out', 'precious.txt'), 'precious\n');
  const swapper = [
    "'use strict';",
    "const fs = require('node:fs');",
    `const ancestor = ${JSON.stringify(ancestor)};`,
    `const victim = ${JSON.stringify(victim)};`,
    "fs.renameSync(ancestor, ancestor + '.moved');",
    'fs.symlinkSync(victim, ancestor);',
    "console.log('OK: manifest classifies every tracked path exactly once (swapper).');",
    '',
  ].join('\n');
  fs.writeFileSync(path.join(fixture.repo, 'scripts', 'check-publish-manifest.js'), swapper);
  const out = path.join(ancestor, 'out');
  const result = runFixtureScript(fixture, out);
  console.log(`Test 13 exit=${result.status} stderr: ${result.stderr.trim()}`);
  assert.ok(fs.lstatSync(ancestor).isSymbolicLink(), 'Test 13 setup FAIL: the preflight swapper did not run');
  assert.strictEqual(result.status, 1, `Test 13 FAIL: a swapped ancestor must end in exit 1 (got ${result.status})\n${result.stdout}`);
  assert.ok(/changed while the run was in progress/.test(result.stderr), `Test 13 FAIL: refusal text:\n${result.stderr}`);
  assert.strictEqual(
    fs.readFileSync(path.join(victim, 'out', 'precious.txt'), 'utf8'),
    'precious\n',
    'Test 13 FAIL: the victim directory was emptied through the swapped ancestor'
  );
  console.log('Test 13 passed: the repeated check refuses a path that changed during the run; the victim file survives');
}

console.log('\nAll T-505 / T-1040 assemble-containment assertions passed.');
