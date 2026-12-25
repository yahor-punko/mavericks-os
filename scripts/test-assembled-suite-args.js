'use strict';
// Regression test: T-1063 — scripts/check-assembled-suite.js refuses an
// argument it does not define, and answers --help, before it checks the tree,
// removes the receipt or starts anything. Before this the script looked only
// for --keep, so --help or a mistyped flag started a run of about half an hour
// and removed the current receipt first.
//
// HOW THIS TEST NEVER STARTS THE REAL RUN OR TOUCHES THE REAL RECEIPT (the
// task's criterion 4), on the unmodified script and after any later
// regression: it never spawns scripts/check-assembled-suite.js from this
// repository. It spawns a COPY of it inside a throwaway fixture git repository
// under the OS temp dir (the script resolves its repo root from its own
// location, so the copy's root is the fixture, and its receipt is the
// fixture's). The fixture holds no assemble script and no test runner, so even
// a copy that wrongly started a run could do nothing but fail on its first
// step, and the only receipt it could remove is the fixture's planted one,
// which the cases then find missing. The in-process cases call the exported
// pure parser only, which reads argv and touches nothing.
//
// Cases:
//   A. --help: exit 0, usage names --keep and --help, no step line, planted
//      receipt byte-identical.
//   B. One unknown flag, --keep plus an unknown flag, a positional word, a
//      dash-led token that is not the ASCII hyphen: exit 1, one ERROR line
//      naming the token, no step line, no receipt-removed line, planted
//      receipt byte-identical.
//   C. --keep alone is not refused by the argument check: the run goes on to
//      the clean-tree check (dirty fixture, so it stops there, with the
//      receipt byte-identical), and the parser reports keep true, no error.
//   D. The parser itself, in process.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const SCRIPTS_DIR = __dirname;
const SCRIPT_UNDER_TEST = path.join(SCRIPTS_DIR, 'check-assembled-suite.js');
// The copy needs the shared command-line helpers it requires.
const SIBLINGS = ['mavp-publish-scan.js'];
const { parseArgs, USAGE, RECEIPT_RELATIVE_PATH } = require('./check-assembled-suite.js');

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

const PLANTED_RECEIPT = '{"planted":"byte-identity probe"}\n';

// A fixture repository with a copy of the script, its helper module, and a
// planted receipt. NO assemble script and NO runner.
function makeFixture({ dirty }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-assembled-args-'));
  tempDirs.push(root);
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.copyFileSync(SCRIPT_UNDER_TEST, path.join(root, 'scripts', 'check-assembled-suite.js'));
  for (const name of SIBLINGS) fs.copyFileSync(path.join(SCRIPTS_DIR, name), path.join(root, 'scripts', name));
  fs.writeFileSync(path.join(root, '.gitignore'), '.mavp/assembled-suite-receipt.json\n');
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'fixture']);
  const receipt = path.join(root, RECEIPT_RELATIVE_PATH);
  fs.mkdirSync(path.dirname(receipt), { recursive: true });
  fs.writeFileSync(receipt, PLANTED_RECEIPT);
  if (dirty) fs.writeFileSync(path.join(root, 'stray-untracked.txt'), 'x\n');
  return { root, receipt };
}

function runCopy(root, args) {
  const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'check-assembled-suite.js'), ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function assertReceiptUntouched(receipt, label) {
  assert.ok(fs.existsSync(receipt), `${label} FAIL: the planted receipt was removed`);
  assert.strictEqual(fs.readFileSync(receipt, 'utf8'), PLANTED_RECEIPT, `${label} FAIL: the planted receipt changed`);
}

function assertNoRunStarted(run, label) {
  const all = `${run.stdout}\n${run.stderr}`;
  assert.ok(!/=== /.test(all), `${label} FAIL: a step or banner line was printed: ${all}`);
  assert.ok(!all.includes('Previous receipt removed'), `${label} FAIL: the output says the receipt was removed: ${all}`);
  assert.ok(!all.includes('Source repo:'), `${label} FAIL: the run started: ${all}`);
}

// --- Case A: --help ----------------------------------------------------------
{
  const { root, receipt } = makeFixture({ dirty: false });
  const run = runCopy(root, ['--help']);
  console.log(`Case A: exit ${run.status}`);
  assert.strictEqual(run.status, 0, `Case A FAIL: --help must exit 0, got ${run.status}: ${run.stderr}`);
  assert.ok(run.stdout.includes('--keep') && run.stdout.includes('--help'), `Case A FAIL: usage must name both flags: ${run.stdout}`);
  assertNoRunStarted(run, 'Case A');
  assertReceiptUntouched(receipt, 'Case A');
}

// --- Case B: refusals --------------------------------------------------------
const REFUSALS = [
  { label: 'unknown flag', args: ['--frobnicate'], token: '"--frobnicate"' },
  { label: 'keep plus unknown flag', args: ['--keep', '--frobnicate'], token: '"--frobnicate"' },
  { label: 'positional word', args: ['wordtoken'], token: '"wordtoken"' },
  { label: 'en-dash-led token', args: ['\u2013frobnicate'], token: '"\u2013frobnicate"' },
];
for (const { label, args, token } of REFUSALS) {
  const { root, receipt } = makeFixture({ dirty: false });
  const run = runCopy(root, args);
  console.log(`Case B (${label}): exit ${run.status}`);
  assert.strictEqual(run.status, 1, `Case B FAIL (${label}): an argument refusal must exit 1, got ${run.status}`);
  const named = `${run.stdout}\n${run.stderr}`.split('\n').filter((line) => line.includes(token));
  assert.strictEqual(named.length, 1, `Case B FAIL (${label}): exactly one line must name ${token}, got ${named.length}`);
  assert.ok(named[0].startsWith('ERROR:'), `Case B FAIL (${label}): the naming line must be the ERROR line: ${named[0]}`);
  assertNoRunStarted(run, `Case B (${label})`);
  assertReceiptUntouched(receipt, `Case B (${label})`);
}

// --- Case C: --keep alone passes the argument check --------------------------
{
  const { root, receipt } = makeFixture({ dirty: true });
  const run = runCopy(root, ['--keep']);
  console.log(`Case C: exit ${run.status}`);
  assert.notStrictEqual(run.status, 0, 'Case C FAIL: the dirty fixture must stop the run');
  assert.ok(run.stderr.includes('Dirty source repo'), `Case C FAIL: --keep alone must reach the clean-tree check: ${run.stderr}`);
  assert.ok(!run.stderr.includes('ERROR: unrecognised'), `Case C FAIL: --keep must not be refused: ${run.stderr}`);
  assertReceiptUntouched(receipt, 'Case C');
}

// --- Case D: the parser, in process ------------------------------------------
{
  assert.deepStrictEqual(parseArgs([]), { keep: false, help: false, argError: null });
  assert.deepStrictEqual(parseArgs(['--keep']), { keep: true, help: false, argError: null });
  assert.deepStrictEqual(parseArgs(['--help']), { keep: false, help: true, argError: null });
  assert.deepStrictEqual(parseArgs(['--keep', '--keep']), { keep: true, help: false, argError: null });
  assert.ok(/"--nope"/.test(parseArgs(['--nope']).argError), 'Case D FAIL: unknown flag must be named');
  assert.ok(/"--nope"/.test(parseArgs(['--keep', '--nope']).argError), 'Case D FAIL: keep plus unknown must name the unknown');
  assert.ok(/"word"/.test(parseArgs(['word']).argError), 'Case D FAIL: a positional word must be named');
  assert.ok(/"--first"/.test(parseArgs(['--first', '--second']).argError), 'Case D FAIL: the first problem is the one reported');
  assert.ok(USAGE.includes('--keep') && USAGE.includes('--help'), 'Case D FAIL: usage must name both flags');
}

console.log('test-assembled-suite-args: all cases passed');
