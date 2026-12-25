'use strict';
// Regression test: T-1069 - the mutating-root guard prints its paths safely.
// The refusal names the resolved path and, for the worktree discriminators,
// the primary checkout path. A directory name is author-controlled text, so a
// line break in it used to add a line to the refusal and an escape character
// could rewrite one. Each path now passes through safeText().
//
// Note: `git worktree list --porcelain` C-quotes a path holding an ASCII control
// character (escape, line break), so such a primary path is not matched by the
// linked-worktree discriminators at all; Test 2 therefore uses a bidirectional
// override and a zero-width space, which git prints raw and which reach the
// refusal. The root-path line (Test 1) takes the full escape and line break.
//
// Covers:
//   1. placeholder discriminator: a root named with an escape character and a
//      line break gives a refusal with the same line count as a plain name,
//      holding no raw control character other than the line separators, on
//      stdout and stderr; the escapes show as visible text.
//   2. linked_worktree discriminator: the same for the primary checkout path
//      (it appears on the remedy line and the discriminator line).
//   3. a plain path gives a refusal byte-identical to the contract text.
//   4. the decision is unchanged: the returned object carries the raw path.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  guardMutatingRoot,
  NEVER_PROJECT_ROOT_OVERRIDE_ENV,
  NEVER_PROJECT_VERSION_PLACEHOLDER,
} = require('./mavp-operator-lib.js');

function runGit(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}

function capture(fn) {
  const origOut = process.stdout.write;
  const origErr = process.stderr.write;
  let out = '';
  let err = '';
  process.stdout.write = (c) => { out += c; return true; };
  process.stderr.write = (c) => { err += c; return true; };
  try { fn(); } finally { process.stdout.write = origOut; process.stderr.write = origErr; }
  return { out, err };
}

const ESC = String.fromCharCode(27);
const ODD = `odd${ESC}[31m\nname`;
const OVERRIDE_LINE = `  override (not the fix for a wrong directory): ${NEVER_PROJECT_ROOT_OVERRIDE_ENV}=1 exists only for deliberately operating on such a tree by hand.`;
const BIDI = String.fromCharCode(0x202e);
const ZWSP = String.fromCharCode(0x200b);
const hasRawControl = (text) => /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e]/.test(text);

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t1069-guard-')));
const FAKE_HOME = path.join(base, 'home');
fs.mkdirSync(FAKE_HOME);

function placeholderRoot(name) {
  const dir = path.join(base, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'PROCESS_STATE.json'), JSON.stringify({ mavericks_version: NEVER_PROJECT_VERSION_PLACEHOLDER, wave: 1 }));
  return fs.realpathSync(dir);
}

function guard(root) {
  let result;
  const got = capture(() => { result = guardMutatingRoot(root, '--set-status', { homeDir: FAKE_HOME, cwd: FAKE_HOME, env: {} }); });
  return { result, ...got };
}

// ---- Tests 1, 3, 4: placeholder discriminator ----------------------------------
{
  const plainRoot = placeholderRoot('plain-name');
  const oddRoot = placeholderRoot(ODD);

  const plain = guard(plainRoot);
  const expectedPlain = [
    'REFUSED: --set-status refuses to run against a never-a-project repo root.',
    "  remedy: run --set-status from the project's own checkout, not from this tree.",
    `  resolved path: ${plainRoot}`,
    `  matched discriminator: PROCESS_STATE.json's mavericks_version is the shipped placeholder "${NEVER_PROJECT_VERSION_PLACEHOLDER}" (never installed/adopted)`,
    OVERRIDE_LINE,
  ].join('\n') + '\n';
  assert.strictEqual(plain.out, expectedPlain, 'Test 3 FAIL: the plain-path refusal must equal the contract text byte for byte on stdout');
  assert.strictEqual(plain.err, expectedPlain, 'Test 3 FAIL: the plain-path refusal must equal the contract text byte for byte on stderr');

  const odd = guard(oddRoot);
  assert.strictEqual(odd.result.blocked, true, 'Test 4 FAIL: the odd-named root must still be refused');
  assert.strictEqual(odd.result.discriminator, 'placeholder', 'Test 4 FAIL: discriminator unchanged');
  assert.strictEqual(odd.result.resolvedRoot, oddRoot, 'Test 4 FAIL: the returned resolvedRoot stays the raw path');
  for (const [stream, text, plainText] of [['stdout', odd.out, plain.out], ['stderr', odd.err, plain.err]]) {
    assert.strictEqual(text.split('\n').length, plainText.split('\n').length, `Test 1 FAIL (${stream}): same number of lines as a plain name:\n${JSON.stringify(text)}`);
    assert.ok(!hasRawControl(text), `Test 1 FAIL (${stream}): no raw control character other than the line separator:\n${JSON.stringify(text)}`);
    assert.ok(text.includes('odd\\x1b[31m\\x0aname'), `Test 1 FAIL (${stream}): the escapes must be visible text:\n${text}`);
  }
  console.log('Test 1/3/4 passed: placeholder refusal - odd name keeps the line count and prints escapes, a plain path is byte-identical, the returned object is raw');
}

// ---- Test 2: linked_worktree discriminator, odd primary checkout path ------------
{
  const sandbox = (name) => {
    const primary = path.join(base, name);
    fs.mkdirSync(primary);
    runGit(['init', '-q', '-b', 'main'], primary);
    runGit(['config', 'user.email', 'demo@example.invalid'], primary);
    runGit(['config', 'user.name', 'Fixture User'], primary);
    fs.writeFileSync(path.join(primary, 'seed.txt'), 'seed\n');
    runGit(['add', 'seed.txt'], primary);
    runGit(['commit', '-q', '-m', 'init'], primary);
    const linked = path.join(base, `${name}-linked`);
    runGit(['worktree', 'add', '-q', linked, '-b', `branch-${name.replace(/\W/g, '')}`], primary);
    fs.writeFileSync(path.join(linked, 'PROCESS_STATE.json'), JSON.stringify({ mavericks_version: '0.48.0', wave: 1 }));
    return { primary: fs.realpathSync(primary), linked: fs.realpathSync(linked) };
  };
  const plainBox = sandbox('plain-primary');
  const oddBox = sandbox(`odd-primary${BIDI}tx${ZWSP}t`);

  const plain = guard(plainBox.linked);
  assert.strictEqual(plain.result.discriminator, 'linked_worktree', 'Test 2 setup FAIL: the plain linked worktree must trigger linked_worktree');
  const plainLines = plain.out.split('\n');
  assert.ok(plainLines[1].includes(`from the primary checkout at ${plainBox.primary};`), `Test 3 FAIL: remedy holds the raw plain primary path:\n${plain.out}`);
  assert.strictEqual(plainLines[3], `  matched discriminator: root is a linked (non-primary) git worktree; the primary checkout is at ${plainBox.primary}`, 'Test 3 FAIL: the discriminator line holds the plain primary path unchanged');

  const odd = guard(oddBox.linked);
  assert.strictEqual(odd.result.discriminator, 'linked_worktree', 'Test 2 FAIL: still refused as linked_worktree');
  for (const [stream, text, plainText] of [['stdout', odd.out, plain.out], ['stderr', odd.err, plain.err]]) {
    assert.strictEqual(text.split('\n').length, plainText.split('\n').length, `Test 2 FAIL (${stream}): same number of lines as a plain name:\n${JSON.stringify(text)}`);
    assert.ok(!hasRawControl(text), `Test 2 FAIL (${stream}): no raw control character:\n${JSON.stringify(text)}`);
    assert.strictEqual((text.match(/odd-primary\\u202etx\\u200bt/g) || []).length, 3, `Test 2 FAIL (${stream}): the escaped path appears on the remedy, resolved-path and discriminator lines:\n${text}`);
  }
  console.log('Test 2 passed: linked_worktree refusal - odd primary path keeps the line count, prints escapes on all three lines that carry it');
  for (const b of [plainBox, oddBox]) runGit(['worktree', 'remove', '--force', b.linked], b.primary);
}

fs.rmSync(base, { recursive: true, force: true });
console.log('\nAll T-1069 root-guard safe-path assertions passed.');
