'use strict';
// Regression test: T-600 — commit-time private-name backstop
// (scripts/mavp-private-names-guard.js).
//
// Builds fresh git-repo fixtures under os.tmpdir() for every scenario —
// NEVER touches the real repo. Each fixture gets a fresh COPY of the real
// guard script AND its dependency (scripts/mavp-publish-scan.js), so the
// guard's hardcoded `REPO_ROOT = path.resolve(__dirname, '..')` convention
// resolves against the fixture root, not this repo (same pattern already
// used by scripts/test-manifest-guard.js for mavp-manifest-guard.js).
//
// Each fixture wires a minimal pre-commit hook (mirroring the single
// stanza this task adds to .claude/hooks/pre-commit — see that file) via
// `git config core.hooksPath`, so every assertion below exercises the real
// `git commit` code path, not just a direct script invocation.
//
// Covers the four acceptance-criteria assertions verbatim from BACKLOG.md:
//   1. names file + a staged ship-classified file with a matching
//      identifier in CONTENTS -> git commit is blocked, output names the
//      finding (file, line, category).
//   2. names source absent -> the identical commit proceeds (inert).
//   3. a staged ship file whose NAME embeds the fake prefix (clean
//      content) -> git commit is blocked — kills the contents-only mutant,
//      proves the T-601 scanEntryPath dependency is actually exercised.
//   4. (this file itself) every detectable string is constructed at
//      runtime, never a literal substring in this file's text.
//
// Plus two scope-boundary regression checks:
//   5. an UNSTAGED matching file must never block the commit — scope is
//      STAGED files only.
//   6. a matching identifier in a NON-ship-classified staged file must
//      never block the commit — scope is ship-classified staged files only.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');

const REAL_ROOT = path.resolve(__dirname, '..');
const GUARD_SCRIPT_SRC = path.join(REAL_ROOT, 'scripts', 'mavp-private-names-guard.js');
const SCAN_SCRIPT_SRC = path.join(REAL_ROOT, 'scripts', 'mavp-publish-scan.js');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't600-private-names-guard-'));

// Constructed at RUNTIME (concatenation) — never a literal substring in
// this file's own text, per the shipped-test-fixture secret-string rule
// (.claude/rules/scripts.md) and the adversarial-fixture rule it cites. A
// trailing "-" makes it a prefix match per buildPrivateNameRegexes'
// documented prefix-form rule (see mavp-publish-scan.js).
const FAKE_PREFIX = ['zzzfake', 'corp', '-'].join('');
const FAKE_SEGMENT = ['internal', '-widget'].join('');
const FAKE_IDENTIFIER = `${FAKE_PREFIX}${FAKE_SEGMENT}`;

function initGitRepo(root) {
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  fs.copyFileSync(GUARD_SCRIPT_SRC, path.join(root, 'scripts', 'mavp-private-names-guard.js'));
  fs.copyFileSync(SCAN_SCRIPT_SRC, path.join(root, 'scripts', 'mavp-publish-scan.js'));
}

function writeManifest(root, ship) {
  fs.writeFileSync(
    path.join(root, 'scripts', 'publish-manifest.json'),
    JSON.stringify({ ship, exclude: {} }, null, 2),
    'utf8'
  );
}

// Minimal pre-commit hook mirroring the single stanza this task adds to
// .claude/hooks/pre-commit — deliberately NOT the full real hook (which
// also runs the validator/manifest/changelog backstops, none relevant
// here and each dependent on files this fixture does not carry).
function wireHook(root) {
  const hooksDir = path.join(root, '.githooks');
  fs.mkdirSync(hooksDir, { recursive: true });
  const hookPath = path.join(hooksDir, 'pre-commit');
  fs.writeFileSync(
    hookPath,
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'if [[ -f "scripts/mavp-private-names-guard.js" ]]; then',
      '  GUARD_EXIT=0',
      '  node scripts/mavp-private-names-guard.js || GUARD_EXIT=$?',
      '  if [[ $GUARD_EXIT -ne 0 ]]; then',
      '    exit 1',
      '  fi',
      'fi',
      'exit 0',
      '',
    ].join('\n'),
    'utf8'
  );
  fs.chmodSync(hookPath, 0o755);
  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: root });
}

function gitAdd(root, files) {
  execFileSync('git', ['add', ...files], { cwd: root });
}

function initialCommit(root) {
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: root });
}

function commit(root, message) {
  return spawnSync('git', ['commit', '-q', '-m', message], { cwd: root, encoding: 'utf8' });
}

function writeNamesFile(root, raw) {
  fs.mkdirSync(path.join(root, '.mavp'), { recursive: true });
  fs.writeFileSync(path.join(root, '.mavp', 'private-names'), raw, 'utf8');
}

// ---------------------------------------------------------------------------
// Fixture builder shared by tests 1, 2, 3, 5, 6 — a canonical-shaped repo
// with README.md and a docs/ directory both ship-classified, hook wired,
// and an initial clean commit already made.
// ---------------------------------------------------------------------------
function makeFixture(name) {
  const root = path.join(TMP_DIR, name);
  initGitRepo(root);
  writeManifest(root, ['README.md', 'docs']);
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'README.md'), 'hello world\n', 'utf8');
  fs.writeFileSync(path.join(root, 'docs', '.keep'), '', 'utf8');
  wireHook(root);
  gitAdd(root, [
    'scripts/mavp-private-names-guard.js',
    'scripts/mavp-publish-scan.js',
    'scripts/publish-manifest.json',
    'README.md',
    'docs/.keep',
  ]);
  initialCommit(root);
  return root;
}

// ---------------------------------------------------------------------------
// Test 1: names file present + a staged ship-classified file (README.md)
// with the fake identifier in its CONTENTS -> git commit is blocked, output
// names the finding (file, line, category).
// ---------------------------------------------------------------------------
{
  const root = makeFixture('test1-content-block');
  writeNamesFile(root, `${FAKE_PREFIX}\n`);
  fs.writeFileSync(path.join(root, 'README.md'), `hello world\nsee ${FAKE_IDENTIFIER} for details\n`, 'utf8');
  gitAdd(root, ['README.md']);

  const result = commit(root, 'test 1 content leak');

  assert.notStrictEqual(result.status, 0, `Test 1 FAIL: expected commit to be BLOCKED, got exit ${result.status}`);
  const out = `${result.stdout}${result.stderr}`;
  assert.ok(out.includes('README.md:2'), `Test 1 FAIL: expected finding to name "README.md:2", got:\n${out}`);
  assert.ok(out.includes('[Private repo name]'), `Test 1 FAIL: expected "[Private repo name]" category, got:\n${out}`);
  console.log('Test 1 passed: staged ship file with a private-name match in CONTENTS blocks the commit and names file/line/category');
}

// ---------------------------------------------------------------------------
// Test 2: identical commit, but with the names source ABSENT -> proceeds
// (inert) — no names file, no MAVP_PRIVATE_NAMES env var.
// ---------------------------------------------------------------------------
{
  const root = makeFixture('test2-inert-without-names');
  // Deliberately no writeNamesFile() call — .mavp/private-names never created.
  fs.writeFileSync(path.join(root, 'README.md'), `hello world\nsee ${FAKE_IDENTIFIER} for details\n`, 'utf8');
  gitAdd(root, ['README.md']);

  const result = commit(root, 'test 2 identical commit, no names source');

  assert.strictEqual(
    result.status,
    0,
    `Test 2 FAIL: expected commit to PROCEED (inert, no names source), got exit ${result.status}:\n${result.stdout}${result.stderr}`
  );
  console.log('Test 2 passed: with names source absent, the identical commit proceeds (guard is inert)');
}

// ---------------------------------------------------------------------------
// Test 3: names file present + a staged ship file whose NAME embeds the
// fake prefix (CLEAN content) -> git commit is blocked via the path scan.
// Kills the contents-only mutant; proves scanEntryPath (T-601) is wired in.
// ---------------------------------------------------------------------------
{
  const root = makeFixture('test3-path-block');
  writeNamesFile(root, `${FAKE_PREFIX}\n`);
  const leakyName = `${FAKE_IDENTIFIER}-report.txt`;
  fs.writeFileSync(path.join(root, 'docs', leakyName), 'nothing sensitive in here\n', 'utf8');
  gitAdd(root, [`docs/${leakyName}`]);

  const result = commit(root, 'test 3 path leak, clean content');

  assert.notStrictEqual(
    result.status,
    0,
    `Test 3 FAIL: expected commit to be BLOCKED (path-only leak), got exit ${result.status}`
  );
  const out = `${result.stdout}${result.stderr}`;
  assert.ok(
    out.includes(`docs/${leakyName}`) && out.includes('(file path)'),
    `Test 3 FAIL: expected the finding to name "docs/${leakyName}" with the "(file path)" marker, got:\n${out}`
  );
  assert.ok(out.includes('[Private repo name]'), `Test 3 FAIL: expected "[Private repo name]" category, got:\n${out}`);
  console.log(
    'Test 3 passed: a staged ship file whose NAME embeds the fake prefix (clean content) blocks the commit via path scanning'
  );
}

// ---------------------------------------------------------------------------
// Test 4: MAVP_PRIVATE_NAMES env-var fallback also blocks, when no
// .mavp/private-names file exists — proves resolvePrivateNames()'s
// documented fallback path is actually wired through.
// ---------------------------------------------------------------------------
{
  const root = makeFixture('test4-env-fallback');
  fs.writeFileSync(path.join(root, 'README.md'), `hello world\nsee ${FAKE_IDENTIFIER} for details\n`, 'utf8');
  gitAdd(root, ['README.md']);

  const result = spawnSync('git', ['commit', '-q', '-m', 'test 4 env fallback'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, MAVP_PRIVATE_NAMES: FAKE_PREFIX },
  });

  assert.notStrictEqual(
    result.status,
    0,
    `Test 4 FAIL: expected commit to be BLOCKED via MAVP_PRIVATE_NAMES env fallback, got exit ${result.status}`
  );
  console.log('Test 4 passed: MAVP_PRIVATE_NAMES env-var fallback blocks the commit when no names file exists');
}

// ---------------------------------------------------------------------------
// Test 5: an UNSTAGED file containing the fake identifier must never block
// the commit — scope is STAGED files only.
// ---------------------------------------------------------------------------
{
  const root = makeFixture('test5-unstaged-not-scanned');
  writeNamesFile(root, `${FAKE_PREFIX}\n`);
  // Modify README.md's working-tree copy WITHOUT staging it.
  fs.writeFileSync(path.join(root, 'README.md'), `hello world\nsee ${FAKE_IDENTIFIER} for details\n`, 'utf8');
  // Stage and commit an UNRELATED change instead.
  fs.writeFileSync(path.join(root, 'docs', '.keep'), 'unrelated change\n', 'utf8');
  gitAdd(root, ['docs/.keep']);

  const result = commit(root, 'test 5 unrelated staged change, unstaged leak elsewhere');

  assert.strictEqual(
    result.status,
    0,
    `Test 5 FAIL: expected commit to PROCEED (leak is unstaged), got exit ${result.status}:\n${result.stdout}${result.stderr}`
  );
  console.log('Test 5 passed: an unstaged file with a matching identifier never blocks an unrelated commit');
}

// ---------------------------------------------------------------------------
// Test 6: a matching identifier in a staged file that is NOT ship-
// classified (not in the manifest's `ship` list) must never block the
// commit.
// ---------------------------------------------------------------------------
{
  const root = makeFixture('test6-non-ship-not-scanned');
  writeNamesFile(root, `${FAKE_PREFIX}\n`);
  fs.writeFileSync(path.join(root, 'internal-notes.txt'), `see ${FAKE_IDENTIFIER} for details\n`, 'utf8');
  gitAdd(root, ['internal-notes.txt']);

  const result = commit(root, 'test 6 non-ship staged file with matching identifier');

  assert.strictEqual(
    result.status,
    0,
    `Test 6 FAIL: expected commit to PROCEED (file is not ship-classified), got exit ${result.status}:\n${result.stdout}${result.stderr}`
  );
  console.log('Test 6 passed: a matching identifier in a non-ship-classified staged file never blocks the commit');
}

// ---------------------------------------------------------------------------
// Constructed at RUNTIME (concatenation), same discipline as FAKE_IDENTIFIER
// above — the source text of this file must never carry a contiguous
// "/Users/<segment>" substring, or this ship-classified test file would trip
// the very guard it exercises. Each array element is a separate string
// literal; the slash-joined path only exists once Array.prototype.join runs.
// ---------------------------------------------------------------------------
const FAKE_ABS_PATH = ['/Users', 'octocat', 'private-notes.txt'].join('/');

// ---------------------------------------------------------------------------
// Test 7 (T-762 AC 3): names source ABSENT, a staged ship-classified file
// containing a runtime-constructed absolute path in its CONTENTS -> commit
// is BLOCKED via the always-on "Absolute /Users/ path" category, and the
// output names the category, file and line. Proves the always-on categories
// now run even with no private-names source, which is the T-762 fix.
// ---------------------------------------------------------------------------
{
  const root = makeFixture('test7-always-on-blocks-no-names');
  // Deliberately no writeNamesFile() call — .mavp/private-names never created.
  fs.writeFileSync(path.join(root, 'README.md'), `hello world\nsee ${FAKE_ABS_PATH} for details\n`, 'utf8');
  gitAdd(root, ['README.md']);

  const result = commit(root, 'test 7 always-on category, no names source');

  assert.notStrictEqual(
    result.status,
    0,
    `Test 7 FAIL: expected commit to be BLOCKED by the always-on absolute-path category ` +
      `even with no names source, got exit ${result.status}`
  );
  const out = `${result.stdout}${result.stderr}`;
  assert.ok(out.includes('README.md:2'), `Test 7 FAIL: expected finding to name "README.md:2", got:\n${out}`);
  assert.ok(
    out.includes('[Absolute /Users/ path]'),
    `Test 7 FAIL: expected "[Absolute /Users/ path]" category, got:\n${out}`
  );
  console.log(
    'Test 7 passed: with no names source, a staged ship file with a runtime-constructed ' +
      'absolute path in CONTENTS still blocks the commit via the always-on category'
  );
}

// ---------------------------------------------------------------------------
// Test 8 (T-762 AC 4, control case): the identical constructed absolute path
// staged in a NON-ship-classified file -> commit PROCEEDS (exit 0). Without
// this control, the fix could be indistinguishable from "block everything".
// ---------------------------------------------------------------------------
{
  const root = makeFixture('test8-always-on-control-non-ship');
  // Deliberately no writeNamesFile() call, same as Test 7.
  fs.writeFileSync(path.join(root, 'internal-notes.txt'), `see ${FAKE_ABS_PATH} for details\n`, 'utf8');
  gitAdd(root, ['internal-notes.txt']);

  const result = commit(root, 'test 8 control: absolute path in non-ship file');

  assert.strictEqual(
    result.status,
    0,
    `Test 8 FAIL: expected commit to PROCEED (file is not ship-classified), got exit ${result.status}:\n${result.stdout}${result.stderr}`
  );
  console.log(
    'Test 8 passed: the identical absolute-path leak in a non-ship-classified file never blocks the commit'
  );
}

// ---------------------------------------------------------------------------
// Tests 9 to 11 (T-1068): the names file may hold one name per line. Before
// this task the parser split on commas only, so a two-line file became ONE
// entry holding a line break, which no scanned line can match: the guard ran,
// found nothing and let the commit through. Every name below is built at
// runtime, so no contiguous name sits in this file's text.
// ---------------------------------------------------------------------------
const NAME_ONE = ['zzzfake', 'alpha', 'corp'].join('');
const NAME_TWO = ['zzzfake', 'beta', 'corp'].join('');

// Test 9: LF, CRLF and a trailing comma on each line, with the leaking name
// being the SECOND one of the file (the name a comma-only parser never reaches).
for (const [label, raw] of [
  ['LF', `${NAME_ONE}\n${NAME_TWO}\n`],
  ['CRLF', `${NAME_ONE}\r\n${NAME_TWO}\r\n`],
  ['trailing comma on each line, LF', `${NAME_ONE},\n${NAME_TWO},\n`],
  ['trailing comma on each line, CRLF', `${NAME_ONE},\r\n${NAME_TWO},\r\n`],
  ['no final line break', `${NAME_ONE}\n${NAME_TWO}`],
  ['blank lines between names', `${NAME_ONE}\n\n\n${NAME_TWO}\n`],
]) {
  const root = makeFixture(`test9-per-line-${label.replace(/[^a-z]+/gi, '-')}`);
  writeNamesFile(root, raw);
  fs.writeFileSync(path.join(root, 'README.md'), `hello world\nsee ${NAME_TWO} for details\n`, 'utf8');
  gitAdd(root, ['README.md']);

  const result = commit(root, `test 9 one name per line (${label})`);
  const out = `${result.stdout}${result.stderr}`;
  assert.notStrictEqual(result.status, 0, `Test 9 FAIL (${label}): expected the commit to be BLOCKED, got exit ${result.status}:\n${out}`);
  assert.ok(out.includes('README.md:2'), `Test 9 FAIL (${label}): expected a finding at README.md:2, got:\n${out}`);
  assert.ok(out.includes('[Private repo name]'), `Test 9 FAIL (${label}): expected the private-name category, got:\n${out}`);
}
console.log('Test 9 passed: a names file with one name per line (LF, CRLF, trailing commas, blank lines) blocks a commit that holds its second name');

// Test 10: control — the first name of the same file also blocks, and a clean
// file does not (the fix is not "block everything").
{
  const root = makeFixture('test10-per-line-control');
  writeNamesFile(root, `${NAME_ONE}\n${NAME_TWO}\n`);
  fs.writeFileSync(path.join(root, 'README.md'), 'hello world\nnothing private here\n', 'utf8');
  gitAdd(root, ['README.md']);
  const clean = commit(root, 'test 10 clean content');
  assert.strictEqual(clean.status, 0, `Test 10 FAIL: a clean commit must proceed, got exit ${clean.status}:\n${clean.stdout}${clean.stderr}`);

  fs.writeFileSync(path.join(root, 'README.md'), `hello world\nsee ${NAME_ONE} for details\n`, 'utf8');
  gitAdd(root, ['README.md']);
  const first = commit(root, 'test 10 first name');
  assert.notStrictEqual(first.status, 0, `Test 10 FAIL: the first name of the file must block too, got exit ${first.status}`);
  console.log('Test 10 passed: the first name of a one-per-line file blocks, a clean commit proceeds');
}

// Test 11: an unusable entry on the SECOND line of a one-per-line file. Since the
// T-1078 fix round this FAILS CLOSED (it used to fail open under T-605): the
// guard exits non-zero with a BLOCKED line that names the position over the
// pieces the parser produced and never prints the entry.
{
  const root = makeFixture('test11-per-line-unusable-entry');
  const unusable = String.fromCharCode(0x44f, 0x434, 0x440, 0x43e);
  writeNamesFile(root, `${NAME_ONE}\n${unusable}\n`);
  fs.writeFileSync(path.join(root, 'README.md'), 'hello world\n', 'utf8');
  gitAdd(root, ['README.md']);
  const guard = spawnSync(process.execPath, [path.join(root, 'scripts', 'mavp-private-names-guard.js')], {
    cwd: root,
    encoding: 'utf8',
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'MAVP_PRIVATE_NAMES')),
  });
  assert.notStrictEqual(guard.status, 0, `Test 11 FAIL: the guard must fail closed, got exit ${guard.status}:\n${guard.stderr}`);
  assert.ok(/BLOCKED/.test(guard.stderr) && !/failing open/.test(guard.stderr), `Test 11 FAIL: the BLOCKED line must print and not the fail-open warning, got: ${guard.stderr}`);
  assert.ok(/at position 2 /.test(guard.stderr), `Test 11 FAIL: the entry on line 2 is piece 2, got: ${guard.stderr}`);
  assert.ok(!guard.stderr.includes(unusable) && !guard.stderr.includes(NAME_ONE), `Test 11 FAIL: no entry may be printed, got: ${guard.stderr}`);
  console.log('Test 11 passed: an unusable entry on line 2 is reported as position 2, fails closed, and no entry is printed');
}

// ---------------------------------------------------------------------------
// Tests 12 and 13 (T-1078): the line separator, the paragraph separator, the
// next-line control, the vertical tab and the form feed also separate names,
// and an entry holding a control character is refused by position. All
// special characters are built from code points at runtime.
// ---------------------------------------------------------------------------
// Test 12: each added separator, the leaking name being the SECOND of the list.
for (const [label, code] of [
  ['line separator', 0x2028],
  ['paragraph separator', 0x2029],
  ['next-line control', 0x85],
  ['vertical tab', 0x0b],
  ['form feed', 0x0c],
]) {
  const root = makeFixture(`test12-separator-${label.replace(/[^a-z]+/gi, '-')}`);
  writeNamesFile(root, `${NAME_ONE}${String.fromCodePoint(code)}${NAME_TWO}`);
  fs.writeFileSync(path.join(root, 'README.md'), `hello world\nsee ${NAME_TWO} for details\n`, 'utf8');
  gitAdd(root, ['README.md']);
  const result = commit(root, `test 12 separator (${label})`);
  const out = `${result.stdout}${result.stderr}`;
  assert.notStrictEqual(result.status, 0, `Test 12 FAIL (${label}): expected the commit to be BLOCKED, got exit ${result.status}:\n${out}`);
  assert.ok(out.includes('README.md:2'), `Test 12 FAIL (${label}): expected a finding at README.md:2, got:\n${out}`);
  assert.ok(out.includes('[Private repo name]'), `Test 12 FAIL (${label}): expected the private-name category, got:\n${out}`);
}
console.log('Test 12 passed: names separated by U+2028, U+2029, U+0085, a vertical tab or a form feed block a commit that holds the second name');

// Test 13: a tab INSIDE an entry on line 2 is refused by position (guard fails
// closed, T-1078 fix round) and the message does not contain the entry.
{
  const root = makeFixture('test13-control-in-entry');
  const broken = `${NAME_TWO.slice(0, 6)}${String.fromCodePoint(9)}${NAME_TWO.slice(6)}`;
  writeNamesFile(root, `${NAME_ONE}\n${broken}\n`);
  fs.writeFileSync(path.join(root, 'README.md'), 'hello world\n', 'utf8');
  gitAdd(root, ['README.md']);
  const guard = spawnSync(process.execPath, [path.join(root, 'scripts', 'mavp-private-names-guard.js')], {
    cwd: root,
    encoding: 'utf8',
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'MAVP_PRIVATE_NAMES')),
  });
  assert.notStrictEqual(guard.status, 0, `Test 13 FAIL: the guard must fail closed, got exit ${guard.status}:\n${guard.stderr}`);
  assert.ok(/BLOCKED/.test(guard.stderr) && !/failing open/.test(guard.stderr), `Test 13 FAIL: the BLOCKED line must print and not the fail-open warning, got: ${guard.stderr}`);
  assert.ok(/at position 2 /.test(guard.stderr), `Test 13 FAIL: the entry on line 2 is piece 2, got: ${guard.stderr}`);
  assert.ok(!guard.stderr.includes(NAME_TWO.slice(0, 6)) && !guard.stderr.includes(NAME_TWO.slice(6)) && !guard.stderr.includes(NAME_ONE), `Test 13 FAIL: no entry may be printed, got: ${guard.stderr}`);
  console.log('Test 13 passed: a control character inside an entry is reported as its position, fails closed like a punctuation-only entry, and the entry is not printed');
}

// ---------------------------------------------------------------------------
// Tests 14 to 16 (T-1078 fix round, security review): a names list that cannot
// be parsed must FAIL CLOSED. Before this round the guard's top-level catch
// turned the parser's refusal into "failing open", so a tab pasted into a name
// let a commit holding another, valid name through and skipped every other
// category too. Names and special characters are built at runtime.
// ---------------------------------------------------------------------------
const GUARD_PATH_IN = (root) => path.join(root, 'scripts', 'mavp-private-names-guard.js');
const envWithoutNames = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'MAVP_PRIVATE_NAMES'));

// Test 14: names `<valid>,<name with a tab inside>` and a staged ship file that
// holds the VALID name -> the real git commit is BLOCKED, the message names the
// position only, and prints neither the entries nor the tab.
{
  const root = makeFixture('test14-tab-blocks-commit');
  const validName = NAME_ONE;
  const tabbed = `${NAME_TWO.slice(0, 6)}${String.fromCodePoint(9)}${NAME_TWO.slice(6)}`;
  writeNamesFile(root, `${validName},${tabbed}`);
  fs.writeFileSync(path.join(root, 'README.md'), `hello world\nsee ${validName} for details\n`, 'utf8');
  gitAdd(root, ['README.md']);
  const result = commit(root, 'test 14 tab in a name');
  const out = `${result.stdout}${result.stderr}`;
  assert.notStrictEqual(result.status, 0, `Test 14 FAIL: the commit must be BLOCKED, got exit ${result.status}:\n${out}`);
  assert.ok(/BLOCKED: mavp-private-names-guard/.test(out), `Test 14 FAIL: expected the BLOCKED line, got:\n${out}`);
  assert.ok(!/failing open/.test(out), `Test 14 FAIL: the guard must not fail open, got:\n${out}`);
  assert.ok(/at position 2 /.test(out), `Test 14 FAIL: expected position 2, got:\n${out}`);
  assert.ok(/Remedy: fix the names file/.test(out), `Test 14 FAIL: expected the one-line remedy, got:\n${out}`);
  for (const secret of [validName, NAME_TWO.slice(0, 6), NAME_TWO.slice(6), String.fromCodePoint(9)]) {
    assert.ok(!out.includes(secret), `Test 14 FAIL: no entry or control character may be printed, got:\n${out}`);
  }
  console.log('Test 14 passed: a tab inside a name blocks a commit that holds the valid name, position only, entries and tab never printed');
}

// Test 15: an invisible format character gluing two names into one entry is
// refused by position (and so blocks), for the zero-width space, the word
// joiner and the right-to-left override.
for (const [label, code] of [
  ['zero-width space', 0x200b],
  ['word joiner', 0x2060],
  ['right-to-left override', 0x202e],
  ['byte order mark inside a name', 0xfeff],
]) {
  const root = makeFixture(`test15-format-${label.replace(/[^a-z]+/gi, '-')}`);
  const glued = `${NAME_ONE}${String.fromCodePoint(code)}${NAME_TWO}`;
  writeNamesFile(root, `${NAME_ONE},${glued}`);
  fs.writeFileSync(path.join(root, 'README.md'), `hello world\nsee ${NAME_ONE} for details\n`, 'utf8');
  gitAdd(root, ['README.md']);
  const guard = spawnSync(process.execPath, [GUARD_PATH_IN(root)], { cwd: root, encoding: 'utf8', env: envWithoutNames() });
  assert.notStrictEqual(guard.status, 0, `Test 15 FAIL (${label}): the guard must fail closed, got exit ${guard.status}:\n${guard.stderr}`);
  assert.ok(/BLOCKED/.test(guard.stderr) && /at position 2 /.test(guard.stderr), `Test 15 FAIL (${label}): expected BLOCKED at position 2, got: ${guard.stderr}`);
  assert.ok(!guard.stderr.includes(NAME_ONE) && !guard.stderr.includes(NAME_TWO) && !guard.stderr.includes(String.fromCodePoint(code)), `Test 15 FAIL (${label}): no entry may be printed, got: ${guard.stderr}`);
}
console.log('Test 15 passed: names glued by U+200B, U+2060, U+202E or an inner U+FEFF are refused by position (the guard fails closed), nothing printed');

// Test 16: control — a BOM around the file, an ordinary space inside a
// multi-word name and a clean staged file do NOT block (the guard is not
// "block everything"), and the multi-word name is still detected.
{
  const root = makeFixture('test16-bom-and-space-allowed');
  const multiWord = `${NAME_ONE} ${NAME_TWO}`;
  writeNamesFile(root, `${String.fromCodePoint(0xfeff)}${multiWord}${String.fromCodePoint(0xfeff)}`);
  fs.writeFileSync(path.join(root, 'README.md'), 'hello world\nnothing private here\n', 'utf8');
  gitAdd(root, ['README.md']);
  const clean = commit(root, 'test 16 clean');
  assert.strictEqual(clean.status, 0, `Test 16 FAIL: a clean commit must proceed, got exit ${clean.status}:\n${clean.stdout}${clean.stderr}`);
  fs.writeFileSync(path.join(root, 'README.md'), `hello world\nsee ${multiWord} for details\n`, 'utf8');
  gitAdd(root, ['README.md']);
  const leak = commit(root, 'test 16 leak');
  const out = `${leak.stdout}${leak.stderr}`;
  assert.notStrictEqual(leak.status, 0, `Test 16 FAIL: the multi-word name must still block, got exit ${leak.status}:\n${out}`);
  assert.ok(out.includes('README.md:2') && out.includes('[Private repo name]'), `Test 16 FAIL: expected a name finding at README.md:2, got:\n${out}`);
  console.log('Test 16 passed: a BOM around the list and a space inside a multi-word name are accepted, and the multi-word name is detected');
}

console.log('\nAll T-600/T-762/T-1068/T-1078 private-names-guard assertions passed.');
