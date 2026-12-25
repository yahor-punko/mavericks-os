'use strict';
// Regression test: T-1046 — a validator that gave no verdict is reported as not
// run, never as drifting or healthy, and close-session withholds its writes.
//
// Part 1 — classifyValidatorResult() (pure): status 1 and no report header is
//          not run, status null is not run, status 0/1/2 plus the header are
//          healthy/drifting/repair required; plus the other no-verdict shapes
//          (signal, spawn error, status 3, a header only inside an error trace).
// Part 2 — runValidatorCommand() against stand-in validators: a 20 MB report is
//          not truncated, a killed process, a missing file and a header-less exit
//          0 are all not run, JSON mode needs parseable output.
// Part 3 — the header invariant through the runner, with the REAL validator, on
//          fixtures whose verdicts are exit 0, 1 and 2.
// Part 4 — a COPY of the framework scripts whose validator throws when run as a
//          command (and only then: the lib also requires it as a module, so the
//          throw is guarded by require.main === module, otherwise a different
//          failure is tested). close-session leaves PROCESS_STATE.json byte-for-
//          byte identical and HEAD where it was, and prints neither a drifting nor
//          a healthy line; apply-decomposition, quick-task, quick-merge, new-task
//          and update-task say the validator did not run and that the writes were
//          made, and exit non-zero; merge-task names the cause in its abort line;
//          the other converted scripts, --agent and --close-wave do the same.
// Part 5 — a copy whose lib predates runValidatorCommand(): close-session stops
//          before any write.
// Part 6 — with the real validator each converted command still prints its
//          drifting line at exit 1 (the exit 0 and 2 lines are pinned by
//          test-validator-from-framework-dir.js).
//
// The spawn env removes MAVERICKS_SCRIPTS and points HOME at an empty directory,
// as test-validator-from-framework-dir.js does. Fixture projects only, in a
// temporary directory; nothing runs against this repository.
//
// Node built-ins only — no npm dependencies (see .claude/rules/scripts.md).

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');

const SCRIPTS_DIR = __dirname;
const lib = require('./mavp-operator-lib.js');
const {
  classifyValidatorResult, runValidatorCommand, VALIDATOR_VERDICT: V, VALIDATOR_REPORT_HEADER: HEADER,
} = lib;

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 't1046-verdict-'));
const EMPTY_HOME = path.join(TMP_ROOT, 'empty-home');
fs.mkdirSync(EMPTY_HOME);
const ANSI = /\x1b\[[0-9;]*m/g;
let seq = 0;

// ---------------------------------------------------------------------------
// Part 1 — the classifier
// ---------------------------------------------------------------------------
{
  const report = `${HEADER}\n\n- Overall result: Healthy\n`;
  const cases = [
    // [label, result, expected verdict, expected code]
    ['status 1, no header', { status: 1, stdout: 'Validator failed: boom\n' }, V.NOT_RUN, null],
    ['status 1, empty stdout', { status: 1, stdout: '' }, V.NOT_RUN, null],
    ['status null with the header', { status: null, stdout: report }, V.NOT_RUN, null],
    ['status undefined', { stdout: report }, V.NOT_RUN, null],
    ['status 0 and the header', { status: 0, stdout: report }, V.HEALTHY, 0],
    ['status 1 and the header', { status: 1, stdout: report }, V.DRIFTING, 1],
    ['status 2 and the header', { status: 2, stdout: report }, V.REPAIR_REQUIRED, 2],
    ['status 0, no header', { status: 0, stdout: 'ok\n' }, V.NOT_RUN, null],
    ['status 2, no header', { status: 2, stdout: 'Validator failed\n' }, V.NOT_RUN, null],
    ['status 3 with the header', { status: 3, stdout: report }, V.NOT_RUN, null],
    ['killed by a signal', { status: null, signal: 'SIGKILL', stdout: report }, V.NOT_RUN, null],
    ['signal and status 1', { status: 1, signal: 'SIGTERM', stdout: report }, V.NOT_RUN, null],
    ['spawn error', { status: 0, error: new Error('spawn ENOENT'), stdout: report }, V.NOT_RUN, null],
    ['header only inside an error trace line', { status: 1, stdout: `Error: saw ${HEADER} in the input\n    at x\n` }, V.NOT_RUN, null],
    ['header not on the first line', { status: 1, stdout: `Validator failed\n${report}` }, V.NOT_RUN, null],
    ['null stdout', { status: 0, stdout: null }, V.NOT_RUN, null],
    ['Buffer stdout', { status: 1, stdout: Buffer.from(report) }, V.DRIFTING, 1],
  ];
  for (const [label, input, verdict, code] of cases) {
    const got = classifyValidatorResult(input);
    assert.strictEqual(got.verdict, verdict, `Part 1 FAIL (${label}): verdict ${got.verdict}, expected ${verdict}`);
    assert.strictEqual(got.code, code, `Part 1 FAIL (${label}): code ${got.code}, expected ${code}`);
    assert.strictEqual(got.reason === null, verdict !== V.NOT_RUN, `Part 1 FAIL (${label}): reason must be set exactly for not run`);
  }
  // JSON mode: parseable output with a comparison object, status in 0..2.
  const json = JSON.stringify({ comparison: { overallCandidateState: 'usable_but_drifting', findings: [] } });
  assert.strictEqual(classifyValidatorResult({ status: 1, stdout: json }, { json: true }).verdict, V.DRIFTING, 'Part 1 FAIL: json drifting');
  assert.strictEqual(classifyValidatorResult({ status: 1, stdout: 'Validator failed: boom\n' }, { json: true }).verdict, V.NOT_RUN, 'Part 1 FAIL: json, unparseable');
  assert.strictEqual(classifyValidatorResult({ status: 1, stdout: '{}' }, { json: true }).verdict, V.NOT_RUN, 'Part 1 FAIL: json without comparison');
  assert.strictEqual(classifyValidatorResult({ status: 1, stdout: report }, { json: true }).verdict, V.NOT_RUN, 'Part 1 FAIL: json mode given the text report');
  console.log(`Part 1 passed: ${cases.length + 4} classifier cases (status 1 without the header and status null are not run; 0/1/2 with the header are healthy/drifting/repair required)`);
}

// ---------------------------------------------------------------------------
// Part 2 — the runner against stand-in validators
// ---------------------------------------------------------------------------
function standIn(name, body) {
  const file = path.join(TMP_ROOT, `standin-${name}.js`);
  fs.writeFileSync(file, body);
  return file;
}
{
  const fixtureRoot = TMP_ROOT; // the stand-ins ignore the root
  const run = (file, opts) => runValidatorCommand({ root: fixtureRoot, validatorPath: file, ...(opts || {}) });

  const big = standIn('big', `process.stdout.write(${JSON.stringify(HEADER)} + '\\n');\nconst line = 'x'.repeat(1023) + '\\n';\nfor (let i = 0; i < 20480; i++) process.stdout.write(line);\nprocess.exitCode = 0;\n`);
  const r1 = run(big);
  assert.strictEqual(r1.verdict, V.HEALTHY, `Part 2 FAIL: a 20 MB report is ${r1.verdict} (${r1.reason})`);
  assert.strictEqual(r1.stdout.length, HEADER.length + 1 + 20480 * 1024, 'Part 2 FAIL: a 20 MB report was truncated');

  const killed = standIn('killed', `process.stdout.write(${JSON.stringify(HEADER)} + '\\n');\nprocess.kill(process.pid, 'SIGKILL');\n`);
  const r2 = run(killed);
  assert.strictEqual(r2.verdict, V.NOT_RUN, `Part 2 FAIL: a killed validator is ${r2.verdict}`);
  assert.ok(/SIGKILL/.test(r2.reason), `Part 2 FAIL: the reason does not name the signal: ${r2.reason}`);
  assert.strictEqual(r2.code, null, 'Part 2 FAIL: a killed validator has a code');

  const r3 = run(path.join(TMP_ROOT, 'does-not-exist.js'));
  assert.strictEqual(r3.verdict, V.NOT_RUN, `Part 2 FAIL: a missing validator file is ${r3.verdict}`);

  const headerless0 = standIn('headerless0', "process.stdout.write('all good\\n');\nprocess.exitCode = 0;\n");
  assert.strictEqual(run(headerless0).verdict, V.NOT_RUN, 'Part 2 FAIL: exit 0 without the header counts as healthy');

  const thrower = standIn('thrower', "throw new Error('boom');\n");
  const r5 = run(thrower);
  assert.strictEqual(r5.status, 1, 'Part 2 FAIL: a thrown error is expected to end with Node\'s exit status 1');
  assert.strictEqual(r5.verdict, V.NOT_RUN, `Part 2 FAIL: a thrown validator is ${r5.verdict}, the drifting code is not a verdict`);
  assert.ok(/boom/.test(r5.stderr), 'Part 2 FAIL: the thrown error text is not kept on stderr');

  const jsonOk = standIn('jsonok', "process.stdout.write(JSON.stringify({ comparison: { findings: [] } }));\nprocess.exitCode = 2;\n");
  assert.strictEqual(run(jsonOk, { json: true }).verdict, V.REPAIR_REQUIRED, 'Part 2 FAIL: json mode repair required');
  assert.strictEqual(run(thrower, { json: true }).verdict, V.NOT_RUN, 'Part 2 FAIL: json mode thrower');

  // stderr is captured, and echoed only on request.
  const noisy = standIn('noisy', `process.stdout.write(${JSON.stringify(HEADER)} + '\\n');\nprocess.stderr.write('warn-line\\n');\nprocess.exitCode = 1;\n`);
  const r7 = run(noisy);
  assert.strictEqual(r7.verdict, V.DRIFTING, 'Part 2 FAIL: stderr noise changed the verdict');
  assert.strictEqual(r7.stderr, 'warn-line\n', 'Part 2 FAIL: stderr not captured');
  console.log('Part 2 passed: 20 MB report kept whole, killed / missing / header-less / thrown validators are not run, json mode, stderr captured');
}

// ---------------------------------------------------------------------------
// Fixture projects
// ---------------------------------------------------------------------------
function envFor(root, scriptsVar) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith('GIT_') || k === 'MAVERICKS_SCRIPTS' || k === 'MAVERICKS_HOME') delete env[k];
  }
  env.HOME = EMPTY_HOME;
  env.USERPROFILE = EMPTY_HOME;
  env.MAVERICKS_PROJECT_ROOT = root;
  if (scriptsVar) env.MAVERICKS_SCRIPTS = scriptsVar;
  return env;
}

function git(dir, ...args) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  const r = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
  return (r.stdout || '').trim();
}

const blockBacklog = (id, st) =>
  `### ${id} — Task ${id}\n- **Status:** ${st}\n- **Owner role:** developer\n- **Repo:** fixture\n- **Verification type:** artifact\n\n**Problem:** p\n\n`;
const blockStatus = (id, st) =>
  `### ${id} — Task ${id}\n- **Status:** ${st}\n- **Owner role:** developer\n- **Verification type:** artifact\n- **Last verified by:** n/a\n- **Evidence:** none\n\n`;

/**
 * kind 'healthy': T-001 planned and T-002 qa_passed in both files — validator exit 0.
 * kind 'drifting': the same, plus active_slices naming T-099, which no task has —
 *   one warning, validator exit 1.
 * kind 'repair': T-001 planned in BACKLOG but in_progress in TASK_STATUS and T-002
 *   in BACKLOG only — validator exit 2.
 */
function makeFixture(kind) {
  const dir = path.join(TMP_ROOT, `fx-${kind}-${++seq}`);
  fs.mkdirSync(dir);
  let backlog = '# Backlog\n\n## Active Wave — Wave 1\n\n';
  let status = '# Task Status\n\n## Active tasks\n\n';
  if (kind === 'repair') {
    backlog += blockBacklog('T-001', 'planned') + blockBacklog('T-002', 'planned');
    status += blockStatus('T-001', 'in_progress');
  } else {
    backlog += blockBacklog('T-001', 'planned') + blockBacklog('T-002', 'qa_passed');
    status += blockStatus('T-001', 'planned') + blockStatus('T-002', 'qa_passed');
  }
  status += '## Recently completed tasks\n\n';
  fs.writeFileSync(path.join(dir, 'note.txt'), 'w\n');
  fs.writeFileSync(path.join(dir, 'BACKLOG.md'), backlog);
  fs.writeFileSync(path.join(dir, 'TASK_STATUS.md'), status);
  fs.writeFileSync(path.join(dir, 'PROCESS_STATE.json'), JSON.stringify({
    initiative: 'fixture', stage: 'execution', wave: 1, wave_status: 'execution',
    wave_goal: 'fixture wave goal', parked_waves: [], active_slices: kind === 'drifting' ? ['T-099'] : [], next_action: null,
    blocker: null, stage_owner: 'main_agent', last_task_id: 2, last_updated: '2020-01-01',
    deploy_contours: 0, wave_summary: null, rechecks: [], wave_session: 3,
  }, null, 2) + '\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'fixture@example.com');
  git(dir, 'config', 'user.name', 'Fixture');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture: initial state');
  fs.writeFileSync(path.join(dir, 'note.txt'), 'x\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture: xs change');
  return dir;
}
const head = dir => git(dir, 'rev-parse', 'HEAD');
const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');

// ---------------------------------------------------------------------------
// Part 3 — the header invariant through the runner, real validator
// ---------------------------------------------------------------------------
{
  const expected = { healthy: [V.HEALTHY, 0], drifting: [V.DRIFTING, 1], repair: [V.REPAIR_REQUIRED, 2] };
  for (const [kind, [verdict, code]] of Object.entries(expected)) {
    const dir = makeFixture(kind);
    const plain = runValidatorCommand({ root: dir });
    assert.strictEqual(plain.verdict, verdict, `Part 3 FAIL (${kind}): verdict ${plain.verdict} (${plain.reason}), expected ${verdict}`);
    assert.strictEqual(plain.code, code, `Part 3 FAIL (${kind}): code ${plain.code}, expected ${code}`);
    assert.strictEqual(plain.stdout.split('\n', 1)[0], HEADER, `Part 3 FAIL (${kind}): the report does not open with the header line`);
    const asJson = runValidatorCommand({ root: dir, json: true });
    assert.strictEqual(asJson.verdict, verdict, `Part 3 FAIL (${kind}, json): verdict ${asJson.verdict} (${asJson.reason})`);
    assert.strictEqual(asJson.code, code, `Part 3 FAIL (${kind}, json): code ${asJson.code}`);
  }
  console.log('Part 3 passed: the real validator prints the header for exit 0, 1 and 2 (plain and --json), and the runner returns healthy / drifting / repair required');
}

// ---------------------------------------------------------------------------
// Part 4 — a copy of the framework scripts whose validator throws as a command
// ---------------------------------------------------------------------------
function copyScripts(name, transform) {
  const dir = path.join(TMP_ROOT, name);
  fs.mkdirSync(dir);
  for (const f of fs.readdirSync(SCRIPTS_DIR)) {
    if (f.endsWith('.js') && !f.startsWith('test-')) fs.copyFileSync(path.join(SCRIPTS_DIR, f), path.join(dir, f));
  }
  if (transform) transform(dir);
  return dir;
}

const THROWING = copyScripts('throwing-scripts', dir => {
  const file = path.join(dir, 'mavp-validator.js');
  const src = fs.readFileSync(file, 'utf8');
  const nl = src.indexOf('\n') + 1; // keep the shebang line first
  assert.ok(src.startsWith('#!'), 'Part 4 FAIL: expected the validator to open with a shebang line');
  // Throws only when run as a command; the lib's own require of the module is untouched.
  fs.writeFileSync(file, `${src.slice(0, nl)}if (require.main === module) { throw new Error('stand-in failure: the validator cannot run'); }\n${src.slice(nl)}`);
});
// Sanity: the copy really fails as a command (status 1, the drifting code) and loads as a module.
{
  const asCommand = spawnSync(process.execPath, [path.join(THROWING, 'mavp-validator.js'), makeFixture('healthy')], { encoding: 'utf8' });
  assert.strictEqual(asCommand.status, 1, `Part 4 FAIL: the throwing copy ends with status ${asCommand.status}, expected Node's 1`);
  assert.ok(/stand-in failure/.test(asCommand.stderr), 'Part 4 FAIL: the throwing copy did not throw the stand-in error');
  const asModule = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(THROWING, 'mavp-validator.js'))})`], { encoding: 'utf8' });
  assert.strictEqual(asModule.status, 0, `Part 4 FAIL: the throwing copy must load as a module: ${asModule.stderr}`);
}

function run(scriptsDir, name, dir, argv, input, scriptsVar) {
  const r = spawnSync(process.execPath, [path.join(scriptsDir, `mavp-operator-${name}.js`), ...(argv || [])], {
    cwd: dir, env: envFor(dir, scriptsVar), input: input || '', encoding: 'utf8', timeout: 90000,
  });
  const out = ((r.stdout || '') + (r.stderr || '')).replace(ANSI, '');
  return { status: r.status, out };
}

function runPrompted(scriptsDir, name, dir, answers, markers) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(scriptsDir, `mavp-operator-${name}.js`)], { cwd: dir, env: envFor(dir) });
    let out = '';
    let sent = 0;
    const answer = () => {
      while (sent < answers.length && out.includes(markers[sent])) child.stdin.write(`${answers[sent++]}\n`);
    };
    child.stdout.on('data', d => { out += d.toString(); answer(); });
    child.stderr.on('data', d => { out += d.toString(); });
    child.on('close', status => resolve({ status, out: out.replace(ANSI, '') }));
  });
}
const MERGE_MARKERS = ['Task ID to merge', "Commit hash (or 'none')", 'Evidence summary'];

const NOT_RUN_LINE = /Validator did not run \(ended with exit status 1 but did not print the validator report header\)/;
const FORBIDDEN_AFTER_NOT_RUN = /Validator: healthy|Validator: drifting|Validator passed|Validator exit \d|Validator: repair required|✓ Validator passed — artifacts in sync|Validator issues/;
const decomposition =
  '<!-- mavp-decomposition-start -->\ntitle: One more task\nowner_role: developer\nverification_type: unit\n' +
  'problem: P.\nacceptance_criteria: C.\nrepo: fixture\n<!-- mavp-decomposition-end -->\n';

(async () => {
  // close-session: nothing written, nothing committed, no drifting or healthy line.
  {
    const dir = makeFixture('healthy');
    const stateBefore = read(dir, 'PROCESS_STATE.json');
    const headBefore = head(dir);
    const r = run(THROWING, 'close-session', dir, ['--non-interactive']);
    assert.ok(NOT_RUN_LINE.test(r.out), `Part 4 FAIL (close-session): no "validator did not run" line:\n${r.out}`);
    assert.ok(/PROCESS_STATE mutation SKIPPED — the validator did not run/.test(r.out), `Part 4 FAIL (close-session): no PROCESS_STATE SKIPPED line naming the cause:\n${r.out}`);
    assert.ok(/session commit SKIPPED — the validator did not run/.test(r.out), `Part 4 FAIL (close-session): no session commit SKIPPED line naming the cause:\n${r.out}`);
    assert.ok(/--validate/.test(r.out.split('PROCESS_STATE mutation SKIPPED')[1].split('\n')[0]), 'Part 4 FAIL (close-session): the PROCESS_STATE line does not name --validate');
    assert.ok(/--validate/.test(r.out.split('session commit SKIPPED')[1].split('\n')[0]), 'Part 4 FAIL (close-session): the commit line does not name --validate');
    assert.ok(!FORBIDDEN_AFTER_NOT_RUN.test(r.out), `Part 4 FAIL (close-session): printed a drifting / healthy / issues line:\n${r.out}`);
    assert.ok(!/PROCESS_STATE\.json updated|Session changes committed/.test(r.out), `Part 4 FAIL (close-session): reports a write:\n${r.out}`);
    assert.strictEqual(read(dir, 'PROCESS_STATE.json'), stateBefore, 'Part 4 FAIL (close-session): PROCESS_STATE.json changed');
    assert.strictEqual(head(dir), headBefore, 'Part 4 FAIL (close-session): HEAD moved');
    console.log('Part 4 passed: close-session with a throwing validator prints the did-not-run line, leaves PROCESS_STATE.json byte-identical and HEAD unmoved, prints no drifting or healthy line');
  }

  // The write-then-validate scripts: did not run, nothing checked, writes made, non-zero exit.
  const WRITE_CASES = {
    'apply-decomposition': () => {
      const dir = makeFixture('healthy');
      const file = path.join(dir, 'decomposition.md');
      fs.writeFileSync(file, decomposition);
      return { dir, r: run(THROWING, 'apply-decomposition', dir, [file]), wrote: d => /One more task/.test(read(d, 'BACKLOG.md')) };
    },
    'quick-task': () => {
      const dir = makeFixture('healthy');
      return { dir, r: run(THROWING, 'quick-task', dir, ['--title', 'Quick one', '--problem', 'P', '--repo', 'fixture']), wrote: d => /Quick one/.test(read(d, 'BACKLOG.md')) };
    },
    'quick-merge': () => {
      const dir = makeFixture('healthy');
      return { dir, r: run(THROWING, 'quick-merge', dir, [], `Small change\n${head(dir)}\n\n`), wrote: d => /Small change/.test(read(d, 'TASK_STATUS.md')) };
    },
    'new-task': () => {
      const dir = makeFixture('healthy');
      return { dir, r: run(THROWING, 'new-task', dir, ['--title', 'Fresh task', '--owner', 'developer', '--repo', 'fixture']), wrote: d => /Fresh task/.test(read(d, 'BACKLOG.md')) };
    },
    'update-task': () => {
      const dir = makeFixture('healthy');
      return { dir, r: run(THROWING, 'update-task', dir, ['T-001', 'ready_for_qa']), wrote: d => /ready_for_qa/.test(read(d, 'BACKLOG.md')) };
    },
    'set-status': () => {
      const dir = makeFixture('healthy');
      return { dir, r: run(THROWING, 'set-status', dir, ['T-001', 'in_progress']), wrote: d => /in_progress/.test(read(d, 'BACKLOG.md')) };
    },
    'update-status': () => {
      const dir = makeFixture('healthy');
      return { dir, r: run(THROWING, 'update-status', dir, ['T-001', 'in_progress']), wrote: d => /in_progress/.test(read(d, 'BACKLOG.md')) };
    },
    'rename-task': () => {
      const dir = makeFixture('healthy');
      return { dir, r: run(THROWING, 'rename-task', dir, ['T-001', 'Renamed task']), wrote: d => /Renamed task/.test(read(d, 'BACKLOG.md')) };
    },
    'set-wave-goal': () => {
      const dir = makeFixture('healthy');
      return { dir, r: run(THROWING, 'set-wave-goal', dir, ['A new goal']), wrote: d => /A new goal/.test(read(d, 'PROCESS_STATE.json')) };
    },
    'park-wave': () => {
      const dir = makeFixture('healthy');
      return { dir, r: run(THROWING, 'park-wave', dir, ['--park-wave', '1', '--reason', 'test']), wrote: d => /parked/i.test(read(d, 'PROCESS_STATE.json')) };
    },
  };
  for (const [label, make] of Object.entries(WRITE_CASES)) {
    const { dir, r, wrote } = make();
    assert.ok(NOT_RUN_LINE.test(r.out), `Part 4 FAIL (${label}): no "validator did not run" line:\n${r.out}`);
    assert.ok(/nothing was checked/.test(r.out), `Part 4 FAIL (${label}): does not say nothing was checked:\n${r.out}`);
    assert.ok(/the writes above were made/.test(r.out), `Part 4 FAIL (${label}): does not say the writes were made:\n${r.out}`);
    assert.ok(!FORBIDDEN_AFTER_NOT_RUN.test(r.out), `Part 4 FAIL (${label}): printed a healthy / drifting / repair line for a validator that did not run:\n${r.out}`);
    assert.strictEqual(r.status, 2, `Part 4 FAIL (${label}): exit status ${r.status}, expected 2:\n${r.out}`);
    assert.ok(wrote(dir), `Part 4 FAIL (${label}): the command's own write is not on disk, so "the writes above were made" would be untrue:\n${r.out}`);
  }
  console.log(`Part 4 passed: ${Object.keys(WRITE_CASES).join(', ')} each say the validator did not run, nothing was checked and the writes were made, and exit 2`);

  // merge-task names the cause in its abort line.
  {
    const dir = makeFixture('healthy');
    const r = await runPrompted(THROWING, 'merge-task', dir, ['T-002', head(dir), 'Merged by the test'], MERGE_MARKERS);
    assert.ok(NOT_RUN_LINE.test(r.out), `Part 4 FAIL (merge-task): the abort line does not name the not-run cause:\n${r.out}`);
    assert.ok(/Merge aborted/.test(r.out), `Part 4 FAIL (merge-task): no abort line:\n${r.out}`);
    assert.ok(!/Validator passed/.test(r.out) && !/Validator exited \d/.test(r.out), `Part 4 FAIL (merge-task): printed a verdict line:\n${r.out}`);
    assert.strictEqual(r.status, 1, `Part 4 FAIL (merge-task): exit status ${r.status}, expected 1`);
    console.log('Part 4 passed: merge-task aborts (exit 1) and the abort line names the not-run cause');
  }

  // archive-merged: needs a merged task in the fixture to have something to move; the
  // validator still runs once at the end either way.
  {
    const dir = makeFixture('healthy');
    // T-002 is booked merged in both files, so there is a block to move.
    fs.writeFileSync(path.join(dir, 'BACKLOG.md'), read(dir, 'BACKLOG.md').replace(/(### T-002[^]*?\*\*Status:\*\* )qa_passed/, '$1merged'));
    fs.writeFileSync(path.join(dir, 'TASK_STATUS.md'), read(dir, 'TASK_STATUS.md')
      .replace(/(### T-002[^]*?\*\*Status:\*\* )qa_passed/, '$1merged')
      .replace(/(### T-002[^]*?\*\*Evidence:\*\* )none/, `$1artifact: fixture`));
    const r = run(THROWING, 'archive-merged', dir, []);
    assert.ok(/archiv/i.test(r.out) && !/nothing to archive/.test(r.out), `Part 4 FAIL (archive-merged): the fixture archived nothing, so no write precedes the validator:\n${r.out}`);
    assert.ok(NOT_RUN_LINE.test(r.out) && /nothing was checked/.test(r.out), `Part 4 FAIL (archive-merged):\n${r.out}`);
    assert.ok(!FORBIDDEN_AFTER_NOT_RUN.test(r.out), `Part 4 FAIL (archive-merged): printed a verdict line:\n${r.out}`);
    assert.strictEqual(r.status, 2, `Part 4 FAIL (archive-merged): exit status ${r.status}, expected 2`);
  }

  // --agent: the session brief's validator line says not run, never DRIFTING.
  {
    const dir = makeFixture('healthy');
    const r = run(THROWING, 'agent', dir, []);
    assert.ok(/Validator did not run \(ended with exit status 1 but did not print the validator report header\) — nothing was checked/.test(r.out), `Part 4 FAIL (agent): no did-not-run warning:\n${r.out}`);
    assert.ok(!/DRIFTING|REPAIR REQUIRED/.test(r.out), `Part 4 FAIL (agent): labelled the validator state drifting or repair required:\n${r.out}`);
    console.log('Part 4 passed: archive-merged and --agent report the validator as not run');
  }

  // --close-wave: refuses before any write. Active tasks must be empty for the
  // validator gate (d) to be the one that answers, so the fixture holds no task.
  {
    const dir = makeFixture('healthy');
    fs.writeFileSync(path.join(dir, 'TASK_STATUS.md'), '# Task Status\n\n## Active tasks\n\n## Recently completed tasks\n\n');
    fs.writeFileSync(path.join(dir, 'BACKLOG.md'), '# Backlog\n\n## Active Wave — Wave 1\n\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'fixture: empty wave');
    const stateBefore = read(dir, 'PROCESS_STATE.json');
    const headBefore = head(dir);
    const r = run(THROWING, 'close-wave', dir, ['--operator-confirmed', 'The wave goal is met, close it.']);
    assert.ok(/--close-wave refused — the validator did not run \(/.test(r.out), `Part 4 FAIL (close-wave): no refusal naming the not-run cause:\n${r.out}`);
    assert.strictEqual(r.status, 1, `Part 4 FAIL (close-wave): exit status ${r.status}, expected 1`);
    assert.strictEqual(read(dir, 'PROCESS_STATE.json'), stateBefore, 'Part 4 FAIL (close-wave): PROCESS_STATE.json changed');
    assert.strictEqual(head(dir), headBefore, 'Part 4 FAIL (close-wave): HEAD moved');
    console.log('Part 4 passed: --close-wave refuses (exit 1, nothing written) when the validator did not run');
  }

  // -------------------------------------------------------------------------
  // Part 5 — a lib that predates runValidatorCommand(): close-session stops
  // before any write and never falls back to a drifting reading.
  // -------------------------------------------------------------------------
  {
    const OLD = copyScripts('old-lib-scripts', dir => {
      const libPath = path.join(dir, 'mavp-operator-lib.js');
      const src = fs.readFileSync(libPath, 'utf8');
      const stripped = src.replace('\n  runValidatorCommand,\n', '\n');
      assert.notStrictEqual(stripped, src, 'Part 5 FAIL: could not remove runValidatorCommand from the lib export');
      fs.writeFileSync(libPath, stripped);
      // A validator that would exit 1 with no report: the open guard of T-1045 if the runner were missing and a fallback used.
      fs.writeFileSync(path.join(dir, 'mavp-validator.js'), "process.stderr.write('Validator failed: stand-in\\n');\nprocess.exitCode = 1;\n");
    });
    const dir = makeFixture('healthy');
    const stateBefore = read(dir, 'PROCESS_STATE.json');
    const backlogBefore = read(dir, 'BACKLOG.md');
    const statusBefore = read(dir, 'TASK_STATUS.md');
    const headBefore = head(dir);
    const r = run(SCRIPTS_DIR, 'close-session', dir, ['--non-interactive'], '', OLD);
    assert.strictEqual(r.status, 2, `Part 5 FAIL: exit status ${r.status}, expected 2:\n${r.out}`);
    assert.ok(/close-session stopped before any write/.test(r.out) && /no runValidatorCommand\(\)/.test(r.out), `Part 5 FAIL: no stop message naming the missing runner:\n${r.out}`);
    assert.ok(!FORBIDDEN_AFTER_NOT_RUN.test(r.out) && !/Running validator/.test(r.out), `Part 5 FAIL: a validator reading was printed:\n${r.out}`);
    assert.strictEqual(read(dir, 'PROCESS_STATE.json'), stateBefore, 'Part 5 FAIL: PROCESS_STATE.json changed');
    assert.strictEqual(read(dir, 'BACKLOG.md'), backlogBefore, 'Part 5 FAIL: BACKLOG.md changed');
    assert.strictEqual(read(dir, 'TASK_STATUS.md'), statusBefore, 'Part 5 FAIL: TASK_STATUS.md changed');
    assert.strictEqual(head(dir), headBefore, 'Part 5 FAIL: HEAD moved');
    // --agent with the same older lib reports not run rather than crashing.
    const a = run(SCRIPTS_DIR, 'agent', dir, [], '', OLD);
    assert.ok(/Validator did not run \(the lib loaded from .* has no runValidatorCommand\(\)\)/.test(a.out), `Part 5 FAIL (agent): no did-not-run warning:\n${a.out}`);
    console.log('Part 5 passed: close-session with an older lib (no runner) stops before any write, exit 2, files and HEAD unchanged; --agent says the validator did not run');
  }

  // -------------------------------------------------------------------------
  // Part 6 — the drifting line of each converted command with a working validator
  // -------------------------------------------------------------------------
  {
    const DRIFT = {
      'apply-decomposition': [dir => { const f = path.join(dir, 'decomposition.md'); fs.writeFileSync(f, decomposition); return [f]; }, /Validator: drifting \(exit 1\)/, 0],
      'quick-task': [() => ['--title', 'Quick one', '--problem', 'P', '--repo', 'fixture'], /Validator: drifting \(exit 1\)/, 0],
      'new-task': [() => ['--title', 'Fresh task', '--owner', 'developer', '--repo', 'fixture'], /Validator exit 1 — check artifacts/, 0],
      'update-task': [() => ['T-001', 'ready_for_qa'], /Validator exit 1 — check artifacts/, 0],
      'set-status': [() => ['T-001', 'in_progress'], /Validator: drifting \(exit 1\) — review warnings above/, 0],
      'update-status': [() => ['T-001', 'in_progress'], /Validator: drifting \(exit 1\) — review warnings above/, 0],
      'rename-task': [() => ['T-001', 'Renamed task'], /Validator: drifting \(exit 1\) — review warnings above/, 0],
      'set-wave-goal': [() => ['A new goal'], /Validator: drifting \(exit 1\) — review warnings above/, 0],
    };
    for (const [name, [argsFor, re, status]] of Object.entries(DRIFT)) {
      const dir = makeFixture('drifting');
      const r = run(SCRIPTS_DIR, name, dir, argsFor(dir));
      assert.ok(re.test(r.out), `Part 6 FAIL (${name}): missing ${re}:\n${r.out}`);
      assert.ok(!/did not run/.test(r.out), `Part 6 FAIL (${name}): a working validator reported as not run:\n${r.out}`);
      assert.strictEqual(r.status, status, `Part 6 FAIL (${name}): exit status ${r.status}, expected ${status}:\n${r.out}`);
    }
    console.log(`Part 6 passed: ${Object.keys(DRIFT).join(', ')} print their drifting line and keep their exit code with a working validator`);
  }

  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  console.log('All T-1046 assertions passed.');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
