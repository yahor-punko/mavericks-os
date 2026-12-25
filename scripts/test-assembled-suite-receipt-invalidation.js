'use strict';
// Regression test: T-1041 — check-assembled-suite.js removes the previous
// receipt when a run starts, so a receipt earned by an earlier green run at a
// commit cannot survive a later run at the same commit that did not finish
// green.
//
// Everything runs in throwaway fixture repositories under the OS temp dir. The
// script under test is COPIED into each fixture's scripts/ directory (it
// resolves its repo root from its own location), next to a stub assemble
// script whose behaviour is chosen by an environment variable. No inner suite
// is run: the stub assemble step either fails fast, builds a tiny tree whose
// stub runner prints one fixed summary line, or builds an empty tree. The real
// check takes about 24 minutes and writes the real receipt; it is never
// invoked here.
//
// Cases:
//   A. Clean tree, planted green receipt, assemble step fails fast: the script
//      exits non-zero, readReceipt() reports ok false with the no-readable-
//      receipt reason, and the output says no receipt exists now.
//   B. Dirty tree (an untracked file), planted receipt: the script exits
//      non-zero, the receipt is still readable (removal comes after the
//      clean-tree check), the text names the two undoable remedies (commit,
//      stash with untracked files) and not git clean, and it does not claim
//      the receipt is gone.
//   C. Every other non-green exit after the removal (zero test files, no
//      runner, unreadable summary, anti-vacuity, red summary) leaves no
//      receipt and says so.
//   D. The green path still writes a receipt of schema 1 bound to HEAD,
//      replacing the planted one.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const SCRIPT_UNDER_TEST = path.join(__dirname, 'check-assembled-suite.js');
const {
  readReceipt,
  writeReceiptForHead,
  headCommitOf,
  RECEIPT_RELATIVE_PATH,
  RECEIPT_SCHEMA,
} = require('./check-assembled-suite.js');

const NO_RECEIPT_TEXT = 'No receipt exists now';

const ASSEMBLE_STUB = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const mode = process.env.T1041_STUB_MODE;
const out = process.argv[2];
if (mode === 'fail') {
  console.error('stub assemble: failing fast');
  process.exit(3);
}
fs.mkdirSync(path.join(out, 'scripts'), { recursive: true });
if (mode === 'zero-tests') process.exit(0);
fs.writeFileSync(path.join(out, 'scripts', 'test-a.js'), '// stub\\n');
if (mode === 'antivacuity') fs.writeFileSync(path.join(out, 'scripts', 'test-b.js'), '// stub\\n');
if (mode === 'no-runner') process.exit(0);
const summaries = {
  green: 'Summary: 1 passed, 0 failed (of 1 total)\\n',
  red: 'Summary: 0 passed, 1 failed (of 1 total)\\nFailed: test-a.js\\n',
  antivacuity: 'Summary: 1 passed, 0 failed (of 1 total)\\n',
  unreadable: 'no summary here\\n',
};
const body = 'process.stdout.write(' + JSON.stringify(summaries[mode]) + ');\\n' +
  'process.exit(' + (mode === 'green' || mode === 'antivacuity' ? 0 : 1) + ');\\n';
fs.writeFileSync(path.join(out, 'scripts', 'run-tests.js'), body);
process.exit(0);
`;

const tempDirs = [];
function cleanup() {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
process.on('exit', cleanup);

function git(cwd, args) {
  return execFileSync(
    'git',
    ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
}

// A throwaway repository holding a copy of the script under test, the stub
// assemble script and a .gitignore that ignores the receipt (as the real one
// does), committed once.
function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-receipt-invalidation-'));
  tempDirs.push(root);
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.copyFileSync(SCRIPT_UNDER_TEST, path.join(root, 'scripts', 'check-assembled-suite.js'));
  // T-1063: the script requires the shared command-line helpers from this module.
  fs.copyFileSync(path.join(__dirname, 'mavp-publish-scan.js'), path.join(root, 'scripts', 'mavp-publish-scan.js'));
  fs.writeFileSync(path.join(root, 'scripts', 'mavp-publish-assemble.js'), ASSEMBLE_STUB);
  fs.writeFileSync(path.join(root, '.gitignore'), '.mavp/assembled-suite-receipt.json\n');
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'fixture']);
  return root;
}

function runCheck(root, mode) {
  const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'check-assembled-suite.js')], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, T1041_STUB_MODE: mode },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, all: `${result.stdout}\n${result.stderr}` };
}

function describeRead(read) {
  return read.ok ? 'ok true' : `ok false, reason: ${read.reason}`;
}

// --- Case A: planted receipt, clean tree, fail-fast assemble -----------------
{
  const root = makeFixture();
  writeReceiptForHead(root);
  const before = readReceipt(root);
  assert.strictEqual(before.ok, true, 'Case A setup: the planted receipt must read as ok');
  const run = runCheck(root, 'fail');
  const after = readReceipt(root);
  console.log(`Case A: exit ${run.status}; readReceipt before: ${describeRead(before)}; after: ${describeRead(after)}`);
  assert.notStrictEqual(run.status, 0, 'Case A FAIL: a failed assemble step must exit non-zero');
  assert.strictEqual(
    after.ok,
    false,
    'Case A FAIL: the receipt planted before the run survived a run that did not finish green'
  );
  assert.match(after.reason, /no readable receipt/, 'Case A FAIL: the receipt must be absent, not merely invalid');
  assert.ok(run.all.includes(NO_RECEIPT_TEXT), 'Case A FAIL: the output must state that no receipt exists now');
  assert.ok(!fs.existsSync(path.join(root, RECEIPT_RELATIVE_PATH)), 'Case A FAIL: the receipt file is still on disk');
}

// --- Case B: planted receipt, dirty tree -------------------------------------
{
  const root = makeFixture();
  writeReceiptForHead(root);
  fs.writeFileSync(path.join(root, 'stray-untracked.txt'), 'x\n');
  const run = runCheck(root, 'fail');
  const after = readReceipt(root);
  console.log(`Case B: exit ${run.status}; readReceipt after: ${describeRead(after)}`);
  assert.notStrictEqual(run.status, 0, 'Case B FAIL: a dirty tree must be refused with a non-zero exit');
  assert.ok(run.stderr.includes('Dirty source repo'), 'Case B FAIL: the refusal must be the dirty-tree one');
  assert.strictEqual(
    after.ok,
    true,
    'Case B FAIL: a run refused before the removal point must leave the receipt readable'
  );
  assert.ok(!run.all.includes(NO_RECEIPT_TEXT), 'Case B FAIL: the dirty-tree refusal must not claim the receipt is gone');
  assert.ok(run.stderr.includes('untracked'), 'Case B FAIL: the text must mention untracked files');
  assert.ok(run.stderr.includes('--include-untracked'), 'Case B FAIL: the text must name the stash form that keeps untracked files');
  assert.ok(/commit them/.test(run.stderr), 'Case B FAIL: the text must name committing as a way to clear the tree');
  // Deleting untracked work cannot be undone, so a refusal text must not suggest it.
  assert.ok(!run.stderr.includes('git clean'), 'Case B FAIL: the text must not suggest git clean');
}

// --- Case C: the other non-green exits after the removal ---------------------
for (const mode of ['zero-tests', 'no-runner', 'unreadable', 'antivacuity', 'red']) {
  const root = makeFixture();
  writeReceiptForHead(root);
  const run = runCheck(root, mode);
  const after = readReceipt(root);
  console.log(`Case C (${mode}): exit ${run.status}; readReceipt after: ${describeRead(after)}`);
  assert.notStrictEqual(run.status, 0, `Case C FAIL (${mode}): the run must exit non-zero`);
  assert.strictEqual(after.ok, false, `Case C FAIL (${mode}): the old receipt survived a non-green run`);
  assert.match(after.reason, /no readable receipt/, `Case C FAIL (${mode}): the receipt must be absent`);
  assert.ok(run.stderr.includes(NO_RECEIPT_TEXT), `Case C FAIL (${mode}): the failure text must say no receipt exists now`);
  assert.ok(
    !run.all.includes('Refusing to write a receipt') && !run.all.includes('No receipt was written'),
    `Case C FAIL (${mode}): the old wording must be gone`
  );
}

// --- Case D: the green path is unchanged -------------------------------------
{
  const root = makeFixture();
  writeReceiptForHead(root, { note: 'planted before the green run' });
  const run = runCheck(root, 'green');
  const after = readReceipt(root);
  console.log(`Case D: exit ${run.status}; readReceipt after: ${describeRead(after)}`);
  assert.strictEqual(run.status, 0, `Case D FAIL: the green path must exit 0, got ${run.status}: ${run.all}`);
  assert.strictEqual(after.ok, true, 'Case D FAIL: a green run must leave a readable receipt');
  assert.strictEqual(after.receipt.schema, RECEIPT_SCHEMA, 'Case D FAIL: the receipt keeps schema 1');
  assert.strictEqual(RECEIPT_SCHEMA, 1, 'Case D FAIL: the schema constant must stay 1');
  assert.strictEqual(after.receipt.commit, headCommitOf(root), 'Case D FAIL: the receipt must name HEAD');
  assert.deepStrictEqual(after.receipt.suite, { total: 1, passed: 1, failed: 0 });
  assert.notStrictEqual(after.receipt.note, 'planted before the green run', 'Case D FAIL: the planted receipt was not replaced');
}

console.log('test-assembled-suite-receipt-invalidation: all cases passed');
