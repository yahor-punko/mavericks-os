'use strict';
// Regression test: T-253 — resolveMode() precedence in mavp-operator-close-session.js
// Regression test: T-431 — close-session commit gate: commit on validator exit 0/1,
// skip only on exit 2, with an explicit "session commit SKIPPED" message.
// Regression test: T-454 — deploy column renders actual deploy/push state
// (not mere merge status) per deploy_contours; degrades to a status-only
// label when reachability can't be determined.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync, spawn: spawnChildProcess } = require('node:child_process');

const { resolveMode, getDeployLabel, isCommitReachableFromRemote, resolveRemoteTrackingRef, classifyVersionBumpAdvisory, computeScriptsDriftAgainstMirror, formatVersionBumpPathsLine, VERSION_BUMP_LINE, VERSION_UNRELEASED_LINE, CI_CHECK_COMMAND, CI_CHECK_REMINDER_SUFFIX, decidePushPrompt, PIPED_TERMINAL_OVERRIDE_ENV, PIPED_PUSH_ANSWER_LABEL, PUSH_PROMPT_TERMINAL_REQUIRED_MESSAGE, NON_INTERACTIVE_PUSH_IGNORED_MESSAGE } = require('./mavp-operator-close-session.js');

// 1. --interactive flag always wins → 'interactive'
assert.strictEqual(
  resolveMode({ interactive: true }),
  'interactive',
  'Case 1 FAIL: interactive:true should return "interactive"'
);

// 2. --non-interactive flag (no --interactive) → 'non-interactive'
assert.strictEqual(
  resolveMode({ nonInteractive: true }),
  'non-interactive',
  'Case 2 FAIL: nonInteractive:true should return "non-interactive"'
);

// 3. No flags, TTY detected → 'interactive'
assert.strictEqual(
  resolveMode({ isTTY: true }),
  'interactive',
  'Case 3 FAIL: isTTY:true with no flags should return "interactive"'
);

// 4. No flags, non-TTY → 'non-interactive'
assert.strictEqual(
  resolveMode({ isTTY: false }),
  'non-interactive',
  'Case 4 FAIL: isTTY:false with no flags should return "non-interactive"'
);

// 5. No flags, isTTY undefined (e.g. piped stdin) → 'non-interactive'
assert.strictEqual(
  resolveMode({ isTTY: undefined }),
  'non-interactive',
  'Case 5 FAIL: isTTY:undefined with no flags should return "non-interactive"'
);

// 6. Both --interactive and --non-interactive set → --interactive wins
assert.strictEqual(
  resolveMode({ interactive: true, nonInteractive: true }),
  'interactive',
  'Case 6 FAIL: interactive:true should win over nonInteractive:true'
);

// 7. --non-interactive set, TTY present → explicit flag beats TTY detect
assert.strictEqual(
  resolveMode({ nonInteractive: true, isTTY: true }),
  'non-interactive',
  'Case 7 FAIL: nonInteractive:true should win over isTTY:true'
);

console.log('All T-253 assertions passed.');

// ---------------------------------------------------------------------------
// T-431 — commit gate: exit 0/1 commit, exit 2 skips with an explicit message.
//
// Each case spins up a throwaway git repo fixture (BACKLOG.md/TASK_STATUS.md/
// PROCESS_STATE.json) plus a fake mavp-validator.js whose exit code is fixed,
// then runs the real mavp-operator-close-session.js CLI against it via
// MAVERICKS_PROJECT_ROOT / MAVERICKS_SCRIPTS env overrides — exercising the
// actual commit-gate code path end to end, not just a unit of the logic.
// ---------------------------------------------------------------------------

const CLOSE_SESSION_SCRIPT = path.join(__dirname, 'mavp-operator-close-session.js');

function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-close-session-fixture-'));

  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'demo@example.invalid'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Fixture User'], { cwd: dir });

  fs.writeFileSync(
    path.join(dir, 'BACKLOG.md'),
    ['# Backlog', '', '## Active Wave — Wave 1', '', 'Nothing scheduled.', ''].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, 'TASK_STATUS.md'),
    ['# Task Status', '', '## Active tasks', '', '## Recently completed tasks', ''].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, 'PROCESS_STATE.json'),
    JSON.stringify(
      {
        initiative: 'fixture',
        stage: 'execution',
        wave: 1,
        wave_status: 'execution',
        wave_goal: 'fixture wave goal',
        parked_waves: [],
        active_slices: [],
        next_action: null,
        blocker: null,
        stage_owner: 'main_agent',
        last_task_id: 1,
        last_updated: '2020-01-01',
        deploy_contours: 0,
        wave_summary: null,
        rechecks: [],
      },
      null,
      2
    ) + '\n'
  );

  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'fixture: initial state'], { cwd: dir });

  return dir;
}

function makeFakeValidatorDir(exitCode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-fake-validator-'));
  fs.writeFileSync(
    path.join(dir, 'mavp-validator.js'),
    `process.stdout.write('fake validator exit ${exitCode}\\n');\nprocess.exit(${exitCode});\n`
  );
  return dir;
}

function headCommitCount(dir) {
  return parseInt(
    execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim(),
    10
  );
}

function runCloseSessionCli(repoDir, fakeScriptsDir, argv, input) {
  return spawnSync(process.execPath, [CLOSE_SESSION_SCRIPT, ...argv], {
    cwd: repoDir,
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: repoDir, MAVERICKS_SCRIPTS: fakeScriptsDir },
    input: input !== undefined ? input : '',
    encoding: 'utf8',
  });
}

const CLOSE_WAVE_SCRIPT = path.join(__dirname, 'mavp-operator-close-wave.js');

// T-820: the agent path of --close-wave (piped stdin, so resolveMode() picks it).
function runCloseWaveCli(repoDir, fakeScriptsDir, argv) {
  return spawnSync(process.execPath, [CLOSE_WAVE_SCRIPT, ...argv], {
    cwd: repoDir,
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: repoDir, MAVERICKS_SCRIPTS: fakeScriptsDir },
    input: '',
    encoding: 'utf8',
  });
}

function cleanup(...dirs) {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

// T-763: every stdout line carrying the propose-only receipt advisory.
function suiteReceiptLines(stdout) {
  return stdout.split('\n').filter((line) => line.includes('Suite receipt:'));
}

/**
 * T-648: interactive runs that must resolve MORE THAN ONE `rl.question()`
 * cannot use runCloseSessionCli()'s static spawnSync `input` buffer —
 * readline delivers every already-buffered line to the FIRST question in
 * one synchronous burst (no listener is attached yet for the second), so a
 * second pending question never receives its answer and the process simply
 * exits once the event loop drains (an unresolved Promise does not keep
 * Node alive on its own). Verified directly against a two-question readline
 * harness while building this helper.
 *
 * This spawns the process live and writes each answer only once its
 * matching prompt text has actually appeared in the accumulated output, in
 * order — which is how real interactive input behaves (each line arrives as
 * its own stream event).
 *
 * @param {string} repoDir
 * @param {string} fakeScriptsDir
 * @param {string[]} argv
 * @param {Array<{match: string, answer: string}>} steps
 * @returns {Promise<{status: number|null, stdout: string, stderr: string}>}
 */
function runCloseSessionCliSequential(repoDir, fakeScriptsDir, argv, steps) {
  return new Promise((resolve, reject) => {
    // T-989: these cases answer the push prompt over a pipe, which the guard
    // refuses without the test-only override; the override is set here so they
    // keep exercising what they were written for (the guard itself is pinned by
    // the T-989 block at the end of main()).
    const child = spawnChildProcess(process.execPath, [CLOSE_SESSION_SCRIPT, ...argv], {
      cwd: repoDir,
      env: { ...process.env, MAVERICKS_PROJECT_ROOT: repoDir, MAVERICKS_SCRIPTS: fakeScriptsDir, [PIPED_TERMINAL_OVERRIDE_ENV]: '1' },
    });
    let stdout = '';
    let stderr = '';
    let stepIndex = 0;
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`runCloseSessionCliSequential timed out waiting on step ${stepIndex} (${steps[stepIndex] && steps[stepIndex].match}). stdout so far:\n${stdout}`));
    }, 15000);
    function maybeAdvance() {
      while (stepIndex < steps.length && stdout.includes(steps[stepIndex].match)) {
        child.stdin.write(steps[stepIndex].answer + '\n');
        stepIndex++;
      }
    }
    child.stdout.on('data', (d) => { stdout += d.toString(); maybeAdvance(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('exit', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

// T-989: fixture with every task merged (no Active tasks) and a local bare
// remote, the session's HEAD already pushed. Returns { dir, bareDir }.
function makePushGuardFixture() {
  const dir = makeFixtureRepo();
  const bareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t989-bare-'));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main'], { cwd: bareDir });
  execFileSync('git', ['remote', 'add', 'origin', bareDir], { cwd: dir });
  execFileSync('git', ['push', '-q', '-u', 'origin', 'main'], { cwd: dir });
  return { dir, bareDir };
}

function refOf(gitDir, ref) {
  return execFileSync('git', ['--git-dir', gitDir, 'rev-parse', ref], { encoding: 'utf8' }).trim();
}

function stripAnsi(text) {
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

/**
 * T-989: spawn --close-session --interactive with stdin as a pipe (not a
 * terminal) and write answers with real delays, the way a piped caller does.
 * The first answer goes in once "Next action [" shows; each later one goes in
 * `gapMs` after the previous write, whether or not another prompt has appeared
 * — a push prompt that is never shown must not be what stops the answer from
 * arriving. `extraEnv` carries the override; it is absent for the guard cases.
 */
function runCloseSessionPiped(repoDir, fakeScriptsDir, answers, extraEnv, gapMs = 1200) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, MAVERICKS_PROJECT_ROOT: repoDir, MAVERICKS_SCRIPTS: fakeScriptsDir };
    delete env[PIPED_TERMINAL_OVERRIDE_ENV];
    Object.assign(env, extraEnv || {});
    const child = spawnChildProcess(process.execPath, [CLOSE_SESSION_SCRIPT, '--interactive'], { cwd: repoDir, env });
    let stdout = '';
    let stderr = '';
    let next = 0;
    let started = false;
    const writeNext = () => {
      if (next >= answers.length || child.stdin.destroyed) return;
      child.stdin.write(answers[next++] + '\n');
      if (next < answers.length) setTimeout(writeNext, gapMs);
    };
    child.stdin.on('error', () => { /* the child may already have exited */ });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`runCloseSessionPiped timed out. stdout so far:\n${stdout}`)); }, 20000);
    child.stdout.on('data', (d) => {
      stdout += d.toString();
      if (!started && stdout.includes('Next action [')) { started = true; setTimeout(writeNext, 300); }
    });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('exit', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

// Cases 8+ run inside an async main() — T-648's fix requires the interactive
// Cases (10, 11, 15, 18) to resolve a real SECOND `rl.question()` (the
// wave-goal prompt now firing on every wave-complete close, not just when no
// goal was preset yet), which needs the live-sequential spawn helper above
// (a Promise), so the surrounding cases must run under await.
async function main() {

// Case 8: non-interactive, validator exits 1 (drifting) — commit IS created,
// no SKIPPED message.
{
  const repoDir = makeFixtureRepo();
  const fakeScriptsDir = makeFakeValidatorDir(1);
  const before = headCommitCount(repoDir);
  const result = runCloseSessionCli(repoDir, fakeScriptsDir, ['--non-interactive']);
  const after = headCommitCount(repoDir);

  assert.strictEqual(
    after,
    before + 1,
    `Case 8 FAIL: expected a new commit on validator exit 1 (stdout: ${result.stdout}\nstderr: ${result.stderr})`
  );
  const subject = execFileSync('git', ['log', '-1', '--format=%s'], { cwd: repoDir, encoding: 'utf8' }).trim();
  assert.ok(
    /^chore: close session \d{4}-\d{2}-\d{2}$/.test(subject),
    `Case 8 FAIL: unexpected commit subject "${subject}"`
  );
  const changedFiles = execFileSync('git', ['show', '--name-only', '--format=', 'HEAD'], {
    cwd: repoDir,
    encoding: 'utf8',
  }).trim().split('\n').filter(Boolean);
  // TASK_STATUS.md content is byte-identical (no active tasks to change), so
  // git stages no diff for it — the guaranteed-to-change tracked file every
  // close-session run touches is PROCESS_STATE.json (last_updated/wave_session
  // always refresh).
  assert.ok(changedFiles.includes('PROCESS_STATE.json'), 'Case 8 FAIL: expected PROCESS_STATE.json in the commit');
  assert.ok(
    !/session commit SKIPPED/.test(result.stdout),
    'Case 8 FAIL: should not print "session commit SKIPPED" on exit 1'
  );

  cleanup(repoDir, fakeScriptsDir);
}

// Case 9: non-interactive, validator exits 2 (repair required) — NO commit,
// explicit SKIPPED line naming exit 2.
{
  const repoDir = makeFixtureRepo();
  const fakeScriptsDir = makeFakeValidatorDir(2);
  const before = headCommitCount(repoDir);
  const result = runCloseSessionCli(repoDir, fakeScriptsDir, ['--non-interactive']);
  const after = headCommitCount(repoDir);

  assert.strictEqual(after, before, 'Case 9 FAIL: no commit should be created when validator exits 2');
  assert.ok(
    /session commit SKIPPED/.test(result.stdout),
    `Case 9 FAIL: expected explicit "session commit SKIPPED" line (stdout: ${result.stdout})`
  );
  assert.ok(
    /exit 2/.test(result.stdout),
    `Case 9 FAIL: SKIPPED output should name validator exit 2 (stdout: ${result.stdout})`
  );

  cleanup(repoDir, fakeScriptsDir);
}

// Case 10: interactive path, validator exits 1 — same commit behavior as
// non-interactive. wave_goal is already set in the fixture and there are no
// active tasks: since T-820 the wave-goal prompt only fires when the goal is
// unset (the replacement prompt moved to --close-wave), so this needs the
// "Next action" answer plus the trailing "Run git push?" prompt so the process
// runs to completion.
{
  const repoDir = makeFixtureRepo();
  const fakeScriptsDir = makeFakeValidatorDir(1);
  const before = headCommitCount(repoDir);
  const result = await runCloseSessionCliSequential(repoDir, fakeScriptsDir, ['--interactive'], [
    { match: 'Next action [', answer: '' },
    { match: 'Run git push?', answer: 'n' },
  ]);
  const after = headCommitCount(repoDir);

  assert.strictEqual(
    after,
    before + 1,
    `Case 10 FAIL: expected a new commit on validator exit 1 (interactive) (stdout: ${result.stdout}\nstderr: ${result.stderr})`
  );
  assert.ok(
    !/session commit SKIPPED/.test(result.stdout),
    'Case 10 FAIL: should not print "session commit SKIPPED" on exit 1 (interactive)'
  );
  // T-763: interactive mode prints exactly one receipt line, before the
  // push prompt.
  const receiptLines10 = suiteReceiptLines(result.stdout);
  assert.strictEqual(
    receiptLines10.length,
    1,
    `Case 10 FAIL (T-763): expected exactly one "Suite receipt:" line (interactive), got ${receiptLines10.length}:\n${result.stdout}`
  );
  assert.ok(
    result.stdout.indexOf('Suite receipt:') < result.stdout.indexOf('Run git push?'),
    `Case 10 FAIL (T-763): the receipt line must precede the push prompt, got:\n${result.stdout}`
  );

  cleanup(repoDir, fakeScriptsDir);
}

// Case 11: interactive path, validator exits 2 — NO commit, explicit SKIPPED
// line naming exit 2. Same fixture as Case 10 — same two sequential answers.
{
  const repoDir = makeFixtureRepo();
  const fakeScriptsDir = makeFakeValidatorDir(2);
  const before = headCommitCount(repoDir);
  const result = await runCloseSessionCliSequential(repoDir, fakeScriptsDir, ['--interactive'], [
    { match: 'Next action [', answer: '' },
    { match: 'Run git push?', answer: 'n' },
  ]);
  const after = headCommitCount(repoDir);

  assert.strictEqual(after, before, 'Case 11 FAIL: no commit should be created when validator exits 2 (interactive)');
  assert.ok(
    /session commit SKIPPED/.test(result.stdout),
    `Case 11 FAIL: expected explicit "session commit SKIPPED" line (interactive) (stdout: ${result.stdout})`
  );
  assert.ok(
    /exit 2/.test(result.stdout),
    `Case 11 FAIL: SKIPPED output should name validator exit 2 (interactive) (stdout: ${result.stdout})`
  );

  cleanup(repoDir, fakeScriptsDir);
}

console.log('All T-431 assertions passed.');

// ---------------------------------------------------------------------------
// T-438 — (1) mid-wave symmetric archival: a task merged mid-wave must be
// archived out of BACKLOG.md's Active Wave section (with its Status field
// set to merged) in lockstep with TASK_STATUS.md's move to "Recently
// completed tasks" — otherwise sync-status recreates a skeleton entry and
// the validator can block on missing_in_task_status.
// (2) validator-before-mutation ordering: PROCESS_STATE.json's wave/
// wave_session must stay unchanged when the validator exit 2s, and a
// subsequent repaired re-run must bump them exactly once (no double-bump).
// ---------------------------------------------------------------------------

const SYNC_STATUS_SCRIPT = path.join(__dirname, 'mavp-operator-sync-status.js');

function makeMidWaveFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t438-fixture-'));

  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'demo@example.invalid'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Fixture User'], { cwd: dir });

  fs.writeFileSync(
    path.join(dir, 'BACKLOG.md'),
    [
      '# BACKLOG',
      '',
      '## Active Wave',
      '',
      '### T-100 — Merged task one',
      '- **Status:** qa_passed',
      '- **Owner role:** developer',
      '- **Repo:** mavericks',
      '- **Verification type:** artifact',
      '',
      '### T-101 — In flight task',
      '- **Status:** in_progress',
      '- **Owner role:** developer',
      '- **Repo:** mavericks',
      '- **Verification type:** runtime',
      '',
    ].join('\n')
  );

  fs.writeFileSync(
    path.join(dir, 'TASK_STATUS.md'),
    [
      '# TASK_STATUS',
      '',
      '## Active tasks',
      '',
      '### T-100 — Merged task one',
      '- **Status:** merged',
      '- **Owner role:** developer',
      '- **Verification type:** artifact',
      '- **Last verified by:** qa',
      '- **Evidence:** commit: aaaaaaa branch: main',
      '- **Notes:** —',
      '',
      '### T-101 — In flight task',
      '- **Status:** in_progress',
      '- **Owner role:** developer',
      '- **Verification type:** runtime',
      '- **Last verified by:** —',
      '- **Evidence:** —',
      '- **Notes:** —',
      '',
      '## Recently completed tasks',
      '',
    ].join('\n')
  );

  fs.writeFileSync(
    path.join(dir, 'PROCESS_STATE.json'),
    JSON.stringify(
      {
        initiative: 'T-438 fixture',
        stage: 'execution',
        wave: 1,
        wave_status: 'execution',
        wave_goal: 'fixture wave goal',
        parked_waves: [],
        active_slices: ['T-101'],
        next_action: 'T-101 → developer → do the thing',
        blocker: null,
        stage_owner: 'main_agent',
        last_task_id: 101,
        last_updated: '2020-01-01',
        deploy_contours: 0,
        wave_summary: null,
        rechecks: [],
      },
      null,
      2
    ) + '\n'
  );

  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'fixture: initial state'], { cwd: dir });

  return dir;
}

// Case 12: mid-wave symmetric archival, real scripts + real validator (no
// fake — MAVERICKS_SCRIPTS points at the actual scripts/ dir).
{
  const repoDir = makeMidWaveFixtureRepo();
  const result = runCloseSessionCli(repoDir, __dirname, ['--non-interactive']);

  const backlogAfter = fs.readFileSync(path.join(repoDir, 'BACKLOG.md'), 'utf8');
  const taskStatusAfter = fs.readFileSync(path.join(repoDir, 'TASK_STATUS.md'), 'utf8');

  // (a) BACKLOG.md: T-100's Status field is now merged.
  const midWaveArchiveIdx = backlogAfter.indexOf('## Wave 1 — Archived (mid-wave)');
  assert.ok(midWaveArchiveIdx !== -1, `Case 12 FAIL: expected a mid-wave archive heading in BACKLOG.md, got:\n${backlogAfter}`);
  const archivedSection = backlogAfter.slice(midWaveArchiveIdx);
  assert.ok(
    /### T-100 — Merged task one\n- \*\*Status:\*\* merged/.test(archivedSection),
    `Case 12 FAIL: expected T-100's BACKLOG Status set to merged inside the archive section, got:\n${archivedSection}`
  );

  // (b) BACKLOG.md: T-100's block moved out of Active Wave; T-101 untouched in place.
  const activeWaveSection = backlogAfter.slice(backlogAfter.indexOf('## Active Wave'), midWaveArchiveIdx);
  assert.ok(!activeWaveSection.includes('### T-100'), `Case 12 FAIL: T-100 must not remain under Active Wave, got:\n${activeWaveSection}`);
  assert.ok(
    /### T-101 — In flight task\n- \*\*Status:\*\* in_progress/.test(activeWaveSection),
    `Case 12 FAIL: T-101 must remain untouched (status in_progress) under Active Wave, got:\n${activeWaveSection}`
  );

  // (c) TASK_STATUS.md: T-100 moved to Recently completed tasks; T-101 remains Active.
  const completedIdx = taskStatusAfter.indexOf('## Recently completed tasks');
  assert.ok(taskStatusAfter.indexOf('### T-100') > completedIdx, 'Case 12 FAIL: T-100 must be in TASK_STATUS Recently completed tasks');
  assert.ok(taskStatusAfter.indexOf('### T-101') < completedIdx, 'Case 12 FAIL: T-101 must remain in TASK_STATUS Active tasks');

  // (d) A subsequent sync-status run emits nothing (no skeleton re-created).
  const syncOutput = execFileSync('node', [SYNC_STATUS_SCRIPT], {
    cwd: repoDir,
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: repoDir },
    encoding: 'utf8',
  });
  assert.strictEqual(syncOutput, '', `Case 12 FAIL: sync-status should emit nothing (no skeleton re-created), got:\n${syncOutput}`);

  // (e) The validator (run inside --close-session) exits healthy.
  assert.ok(
    /Validator passed/.test(result.stdout),
    `Case 12 FAIL: expected validator to pass, got:\n${result.stdout}\nstderr: ${result.stderr}`
  );

  console.log('Case 12 passed: mid-wave symmetric archival keeps BACKLOG.md and TASK_STATUS.md in sync — sync-status silent, validator healthy');

  cleanup(repoDir);
}

// Case 13: validator exits 2 — PROCESS_STATE.json wave/wave_session are left
// byte-for-byte unchanged; a subsequent repaired (exit 0) re-run neither
// double-bumps nor (T-820) bumps the wave from --close-session at all.
// The wave increment itself lives in --close-wave, whose double-bump
// protection is re-asserted below: a validator-exit-2 refusal leaves
// wave/wave_session unchanged and the repaired re-run bumps exactly once.
{
  const repoDir = makeFixtureRepo();
  const fakeScriptsDirExit2 = makeFakeValidatorDir(2);

  const before = JSON.parse(fs.readFileSync(path.join(repoDir, 'PROCESS_STATE.json'), 'utf8'));

  const abortedResult = runCloseSessionCli(repoDir, fakeScriptsDirExit2, ['--non-interactive']);
  assert.ok(
    /session commit SKIPPED/.test(abortedResult.stdout),
    `Case 13 FAIL: expected session commit SKIPPED on the aborted run, got:\n${abortedResult.stdout}`
  );

  const afterAbort = JSON.parse(fs.readFileSync(path.join(repoDir, 'PROCESS_STATE.json'), 'utf8'));
  assert.strictEqual(afterAbort.wave, before.wave, 'Case 13 FAIL: wave must be unchanged after a validator exit-2 abort');
  assert.strictEqual(
    afterAbort.wave_session,
    before.wave_session,
    'Case 13 FAIL: wave_session must be unchanged after a validator exit-2 abort'
  );

  // "Repair": point at a validator that now exits 0, then re-run --close-session.
  const fakeScriptsDirExit0 = makeFakeValidatorDir(0);
  runCloseSessionCli(repoDir, fakeScriptsDirExit0, ['--non-interactive']);

  const afterRepair = JSON.parse(fs.readFileSync(path.join(repoDir, 'PROCESS_STATE.json'), 'utf8'));
  assert.strictEqual(
    afterRepair.wave,
    before.wave,
    `Case 13 FAIL: --close-session must never bump the wave (T-820), got before=${before.wave} after=${afterRepair.wave}`
  );

  // --close-wave: the validator-exit-2 refusal leaves wave/wave_session alone...
  const wavePsBefore = JSON.parse(fs.readFileSync(path.join(repoDir, 'PROCESS_STATE.json'), 'utf8'));
  const refusedWave = runCloseWaveCli(repoDir, fakeScriptsDirExit2, ['--operator-confirmed', 'fixture statement']);
  assert.strictEqual(refusedWave.status, 1, `Case 13 FAIL: --close-wave must refuse on validator exit 2, got ${refusedWave.status}:\n${refusedWave.stdout}${refusedWave.stderr}`);
  const afterWaveRefusal = JSON.parse(fs.readFileSync(path.join(repoDir, 'PROCESS_STATE.json'), 'utf8'));
  assert.strictEqual(afterWaveRefusal.wave, wavePsBefore.wave, 'Case 13 FAIL: wave must be unchanged after a --close-wave validator exit-2 refusal');
  assert.strictEqual(afterWaveRefusal.wave_session, wavePsBefore.wave_session, 'Case 13 FAIL: wave_session must be unchanged after a --close-wave validator exit-2 refusal');

  // ...and the repaired re-run bumps exactly once.
  const repairedWave = runCloseWaveCli(repoDir, fakeScriptsDirExit0, ['--operator-confirmed', 'fixture statement']);
  assert.strictEqual(repairedWave.status, 0, `Case 13 FAIL: repaired --close-wave should succeed, got ${repairedWave.status}:\n${repairedWave.stdout}${repairedWave.stderr}`);
  const afterWaveRepair = JSON.parse(fs.readFileSync(path.join(repoDir, 'PROCESS_STATE.json'), 'utf8'));
  assert.strictEqual(
    afterWaveRepair.wave,
    (before.wave || 1) + 1,
    `Case 13 FAIL: expected wave to bump exactly once after the repaired --close-wave re-run, got before=${before.wave} after=${afterWaveRepair.wave}`
  );

  console.log('Case 13 passed: validator exit 2 leaves PROCESS_STATE.json wave/wave_session unchanged; --close-session never bumps; repaired --close-wave re-run bumps exactly once');

  cleanup(repoDir, fakeScriptsDirExit2, fakeScriptsDirExit0);
}

console.log('All T-438 assertions passed.');

// ---------------------------------------------------------------------------
// T-445 — interactive/non-interactive wave-complete parity + announcement:
// (1) an empty Active tasks section completes the wave identically in both
//     modes, printing an explicit "Wave N — all tasks merged; wave stays open
//     ..." line (T-820: --close-session never advances the wave; only
//     --close-wave does);
// (2) a fixture with one task still open keeps the wave open identically in
//     both modes, printing a line naming that task as the reason;
// (3) an already-merged task sitting in the Active tasks section no longer
//     requires re-answering in the interactive loop and does not block wave
//     completion.
// ---------------------------------------------------------------------------

function readProcessState(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'PROCESS_STATE.json'), 'utf8'));
}

function makeOneOpenTaskFixtureRepo(waveNumber) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t445-open-fixture-'));

  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'demo@example.invalid'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Fixture User'], { cwd: dir });

  fs.writeFileSync(
    path.join(dir, 'BACKLOG.md'),
    [
      '# BACKLOG',
      '',
      '## Active Wave',
      '',
      '### T-200 — Task still in flight',
      '- **Status:** planned',
      '- **Owner role:** developer',
      '- **Repo:** mavericks',
      '- **Verification type:** runtime',
      '',
    ].join('\n')
  );

  fs.writeFileSync(
    path.join(dir, 'TASK_STATUS.md'),
    [
      '# TASK_STATUS',
      '',
      '## Active tasks',
      '',
      '### T-200 — Task still in flight',
      '- **Status:** planned',
      '- **Owner role:** developer',
      '- **Verification type:** runtime',
      '- **Last verified by:** —',
      '- **Evidence:** —',
      '- **Notes:** —',
      '',
      '## Recently completed tasks',
      '',
    ].join('\n')
  );

  fs.writeFileSync(
    path.join(dir, 'PROCESS_STATE.json'),
    JSON.stringify(
      {
        initiative: 'T-445 open fixture',
        stage: 'execution',
        wave: waveNumber,
        wave_status: 'execution',
        wave_goal: 'fixture wave goal',
        parked_waves: [],
        active_slices: [],
        next_action: null,
        blocker: null,
        stage_owner: 'main_agent',
        last_task_id: 200,
        last_updated: '2020-01-01',
        deploy_contours: 0,
        wave_summary: null,
        rechecks: [],
      },
      null,
      2
    ) + '\n'
  );

  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'fixture: initial state'], { cwd: dir });

  return dir;
}

function makeAlreadyMergedFixtureRepo(waveNumber) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t445-merged-fixture-'));

  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'demo@example.invalid'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Fixture User'], { cwd: dir });

  fs.writeFileSync(
    path.join(dir, 'BACKLOG.md'),
    [
      '# BACKLOG',
      '',
      '## Active Wave',
      '',
      '### T-300 — Already merged task',
      '- **Status:** qa_passed',
      '- **Owner role:** developer',
      '- **Repo:** mavericks',
      '- **Verification type:** artifact',
      '',
    ].join('\n')
  );

  fs.writeFileSync(
    path.join(dir, 'TASK_STATUS.md'),
    [
      '# TASK_STATUS',
      '',
      '## Active tasks',
      '',
      '### T-300 — Already merged task',
      '- **Status:** merged',
      '- **Owner role:** developer',
      '- **Verification type:** artifact',
      '- **Last verified by:** qa',
      '- **Evidence:** commit: bbbbbbb branch: main',
      '- **Notes:** —',
      '',
      '## Recently completed tasks',
      '',
    ].join('\n')
  );

  fs.writeFileSync(
    path.join(dir, 'PROCESS_STATE.json'),
    JSON.stringify(
      {
        initiative: 'T-445 already-merged fixture',
        stage: 'execution',
        wave: waveNumber,
        wave_status: 'execution',
        wave_goal: 'fixture wave goal',
        parked_waves: [],
        active_slices: [],
        next_action: null,
        blocker: null,
        stage_owner: 'main_agent',
        last_task_id: 300,
        last_updated: '2020-01-01',
        deploy_contours: 0,
        wave_summary: null,
        rechecks: [],
      },
      null,
      2
    ) + '\n'
  );

  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'fixture: initial state'], { cwd: dir });

  return dir;
}

// --- T-749: deployed_dev prod-promotion advisory ---
//
// Fixtures for the two required cases: (A) a deployed_dev block already
// archived into "## Recently completed tasks" with nothing left in Active
// tasks — the advisory must NOT fire (this is exactly the "announced
// forever" bug: a whole-file scan would still find it there); (B) a
// deployed_dev block genuinely sitting in "## Active tasks" — the advisory
// MUST fire, worded with "deployed_dev" and never "deploy_queue".

function makeDeployedDevArchivedFixtureRepo(deployContours) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t749-archived-fixture-'));

  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'demo@example.invalid'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Fixture User'], { cwd: dir });

  fs.writeFileSync(
    path.join(dir, 'BACKLOG.md'),
    ['# Backlog', '', '## Active Wave — Wave 1', '', 'Nothing scheduled.', ''].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, 'TASK_STATUS.md'),
    [
      '# Task Status',
      '',
      '## Active tasks',
      '',
      '## Recently completed tasks',
      '',
      '### T-401 — Already promoted, archived long ago',
      '- **Status:** deployed_dev',
      '- **Owner role:** developer',
      '- **Verification type:** runtime',
      '- **Last verified by:** qa',
      '- **Evidence:** commit: ddddddd branch: main',
      '- **Notes:** —',
      '',
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, 'PROCESS_STATE.json'),
    JSON.stringify(
      {
        initiative: 'T-749 archived-deployed_dev fixture',
        stage: 'execution',
        wave: 1,
        wave_status: 'execution',
        wave_goal: 'fixture wave goal',
        parked_waves: [],
        active_slices: [],
        next_action: null,
        blocker: null,
        stage_owner: 'main_agent',
        last_task_id: 401,
        last_updated: '2020-01-01',
        deploy_contours: deployContours,
        wave_summary: null,
        rechecks: [],
      },
      null,
      2
    ) + '\n'
  );

  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'fixture: initial state'], { cwd: dir });

  return dir;
}

function makeDeployedDevActiveFixtureRepo(deployContours) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t749-active-fixture-'));

  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'demo@example.invalid'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Fixture User'], { cwd: dir });

  fs.writeFileSync(
    path.join(dir, 'BACKLOG.md'),
    [
      '# BACKLOG',
      '',
      '## Active Wave',
      '',
      '### T-402 — Deployed to dev, not yet promoted',
      '- **Status:** deployed_dev',
      '- **Owner role:** developer',
      '- **Repo:** mavericks',
      '- **Verification type:** runtime',
      '',
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, 'TASK_STATUS.md'),
    [
      '# TASK_STATUS',
      '',
      '## Active tasks',
      '',
      '### T-402 — Deployed to dev, not yet promoted',
      '- **Status:** deployed_dev',
      '- **Owner role:** developer',
      '- **Verification type:** runtime',
      '- **Last verified by:** qa',
      '- **Evidence:** commit: eeeeeee branch: main',
      '- **Notes:** —',
      '',
      '## Recently completed tasks',
      '',
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, 'PROCESS_STATE.json'),
    JSON.stringify(
      {
        initiative: 'T-749 active-deployed_dev fixture',
        stage: 'execution',
        wave: 1,
        wave_status: 'execution',
        wave_goal: 'fixture wave goal',
        parked_waves: [],
        active_slices: [],
        next_action: null,
        blocker: null,
        stage_owner: 'main_agent',
        last_task_id: 402,
        last_updated: '2020-01-01',
        deploy_contours: deployContours,
        wave_summary: null,
        rechecks: [],
      },
      null,
      2
    ) + '\n'
  );

  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'fixture: initial state'], { cwd: dir });

  return dir;
}

// Case 14: empty Active tasks section, wave=3 — non-interactive prints the
// explicit announcement and leaves the wave at 3 (T-820); only --close-wave
// then advances it.
{
  const repoDir = makeFixtureRepo();
  // makeFixtureRepo() seeds wave: 1 — bump it to 3 to prove the announcement
  // names whatever wave is actually open, not a hardcoded number.
  const ps = readProcessState(repoDir);
  ps.wave = 3;
  fs.writeFileSync(path.join(repoDir, 'PROCESS_STATE.json'), JSON.stringify(ps, null, 2) + '\n');
  execFileSync('git', ['commit', '-aqm', 'fixture: set wave 3'], { cwd: repoDir });

  const result = runCloseSessionCli(repoDir, __dirname, ['--non-interactive']);

  assert.ok(
    result.stdout.includes('Wave 3 — all tasks merged; wave stays open until the operator confirms the goal is met and --close-wave runs (goal: fixture wave goal)'),
    `Case 14 FAIL: expected the T-820 announcement, got:\n${result.stdout}`
  );
  assert.ok(
    !/archiving \+ incrementing/.test(result.stdout),
    `Case 14 FAIL: the retired wave-complete wording must not print, got:\n${result.stdout}`
  );
  const after = readProcessState(repoDir);
  assert.strictEqual(after.wave, 3, `Case 14 FAIL: --close-session must not advance the wave, got ${after.wave}`);

  const waveRun = runCloseWaveCli(repoDir, __dirname, ['--operator-confirmed', 'fixture statement']);
  assert.strictEqual(waveRun.status, 0, `Case 14 FAIL: --close-wave expected exit 0, got ${waveRun.status}:\n${waveRun.stdout}${waveRun.stderr}`);
  assert.strictEqual(readProcessState(repoDir).wave, 4, 'Case 14 FAIL: expected --close-wave to bump the wave to 4');

  console.log('Case 14 passed: non-interactive announces an empty-Active-tasks wave but leaves it open; --close-wave advances it');

  cleanup(repoDir);
}

// Case 15: identical empty-Active-tasks fixture, interactive mode — same
// decision and same announcement as Case 14. The wave goal is preset, so
// since T-820 there is no wave-goal prompt — sequential answers for "Next
// action" and the trailing push prompt.
{
  const repoDir = makeFixtureRepo();
  const ps = readProcessState(repoDir);
  ps.wave = 3;
  fs.writeFileSync(path.join(repoDir, 'PROCESS_STATE.json'), JSON.stringify(ps, null, 2) + '\n');
  execFileSync('git', ['commit', '-aqm', 'fixture: set wave 3'], { cwd: repoDir });

  const result = await runCloseSessionCliSequential(repoDir, __dirname, ['--interactive'], [
    { match: 'Next action [', answer: '' },
    { match: 'Run git push?', answer: 'n' },
  ]);

  assert.ok(
    result.stdout.includes('Wave 3 — all tasks merged; wave stays open until the operator confirms the goal is met and --close-wave runs (goal: fixture wave goal)'),
    `Case 15 FAIL: expected the T-820 announcement (interactive), got:\n${result.stdout}`
  );
  const after = readProcessState(repoDir);
  assert.strictEqual(after.wave, 3, `Case 15 FAIL: interactive --close-session must not advance the wave, got ${after.wave}`);

  console.log('Case 15 passed: interactive announces an empty-Active-tasks wave and leaves it open — parity with Case 14');

  cleanup(repoDir);
}

// Case 16: one task still planned, wave=5 — non-interactive keeps the wave
// open and names the task as the reason.
{
  const repoDir = makeOneOpenTaskFixtureRepo(5);
  const result = runCloseSessionCli(repoDir, __dirname, ['--non-interactive']);

  assert.ok(
    /Wave 5 stays open — T-200 still planned/.test(result.stdout),
    `Case 16 FAIL: expected explicit "stays open" line naming T-200, got:\n${result.stdout}`
  );
  const after = readProcessState(repoDir);
  assert.strictEqual(after.wave, 5, `Case 16 FAIL: expected wave to remain 5, got ${after.wave}`);

  console.log('Case 16 passed: non-interactive keeps an open wave open and names the blocking task');

  cleanup(repoDir);
}

// Case 17: identical one-open-task fixture, interactive mode — same
// wave-stays-open decision and same announcement naming T-200. Two blank-line
// answers: skip the T-200 merge/needs_fix/keep prompt, then accept the
// default "Next action".
{
  const repoDir = makeOneOpenTaskFixtureRepo(5);
  const result = runCloseSessionCli(repoDir, __dirname, ['--interactive'], '\n\n');

  assert.ok(
    /Wave 5 stays open — T-200 still planned/.test(result.stdout),
    `Case 17 FAIL: expected explicit "stays open" line naming T-200 (interactive), got:\n${result.stdout}`
  );
  const after = readProcessState(repoDir);
  assert.strictEqual(after.wave, 5, `Case 17 FAIL: expected wave to remain 5 (interactive), got ${after.wave}`);

  console.log('Case 17 passed: interactive keeps an open wave open and names the blocking task — parity with Case 16');

  cleanup(repoDir);
}

// Case 18: an already-merged task sitting in TASK_STATUS's Active tasks
// section (not yet archived) — interactive mode must NOT prompt
// [m]/[n]/[k]/[enter] for it, must auto-archive it, and must complete the
// wave without requiring the operator to answer for it. Auto-archiving it
// leaves zero remaining tasks; the wave stays open (T-820) and only
// --close-wave advances it — sequential answers for "Next action" and the
// trailing push prompt.
{
  const repoDir = makeAlreadyMergedFixtureRepo(7);
  const result = await runCloseSessionCliSequential(repoDir, __dirname, ['--interactive'], [
    { match: 'Next action [', answer: '' },
    { match: 'Run git push?', answer: 'n' },
  ]);

  assert.ok(
    /T-300 → moved to completed \(was already merged\)/.test(result.stdout),
    `Case 18 FAIL: expected T-300 to be auto-archived without prompting, got:\n${result.stdout}`
  );
  assert.ok(
    !/T-300.*\[m\]erged \/ \[n\]eeds_fix/.test(result.stdout),
    `Case 18 FAIL: T-300 must not be re-prompted with the merged/needs_fix/keep question, got:\n${result.stdout}`
  );
  assert.ok(
    result.stdout.includes('Wave 7 — all tasks merged; wave stays open until the operator confirms the goal is met and --close-wave runs'),
    `Case 18 FAIL: expected the all-tasks-merged announcement without re-answering T-300, got:\n${result.stdout}`
  );
  const after = readProcessState(repoDir);
  assert.strictEqual(after.wave, 7, `Case 18 FAIL: --close-session must not advance the wave, got ${after.wave}`);

  const waveRun = runCloseWaveCli(repoDir, __dirname, ['--operator-confirmed', 'fixture statement']);
  assert.strictEqual(waveRun.status, 0, `Case 18 FAIL: --close-wave expected exit 0, got ${waveRun.status}:\n${waveRun.stdout}${waveRun.stderr}`);
  assert.strictEqual(readProcessState(repoDir).wave, 8, 'Case 18 FAIL: expected --close-wave to bump the wave to 8');

  console.log('Case 18 passed: already-merged task auto-archives without prompting and does not block --close-wave');

  cleanup(repoDir);
}

// --- T-454: getDeployLabel() / isCommitReachableFromRemote() / resolveRemoteTrackingRef() ---

/**
 * Build a bare-plus-clone git fixture: `dir` has a bare "origin" remote and
 * one commit pushed to origin/main, then a second local-only commit not
 * pushed. Returns { dir, pushedCommit, unpushedCommit }.
 */
function makeRemoteFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t454-remote-fixture-'));
  const bareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t454-bare-'));

  execFileSync('git', ['init', '-q', '--bare', '-b', 'main'], { cwd: bareDir });
  execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'demo@example.invalid'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Fixture User'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'fixture: init'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  execFileSync('git', ['add', 'a.txt'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'fixture: pushed commit'], { cwd: dir });
  execFileSync('git', ['remote', 'add', 'origin', bareDir], { cwd: dir });
  execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: dir });
  const pushedCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

  fs.writeFileSync(path.join(dir, 'b.txt'), 'b');
  execFileSync('git', ['add', 'b.txt'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'fixture: unpushed commit'], { cwd: dir });
  const unpushedCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

  return { dir, bareDir, pushedCommit, unpushedCommit };
}

function makeNoRemoteFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t454-noremote-fixture-'));
  execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'demo@example.invalid'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Fixture User'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'fixture: init'], { cwd: dir });
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  return { dir, commit };
}

// Case 19: deploy_contours=1, merged task, evidence commit reachable from
// origin/<branch> (no @{upstream} configured — must fall back to
// origin/<branch>) → auto-deploy label renders.
{
  const { dir, bareDir, pushedCommit } = makeRemoteFixtureRepo();

  assert.strictEqual(
    resolveRemoteTrackingRef(dir),
    'origin/main',
    'Case 19 FAIL: expected resolveRemoteTrackingRef() to fall back to origin/<branch> when no @{upstream} is configured'
  );
  assert.strictEqual(
    isCommitReachableFromRemote(dir, pushedCommit),
    true,
    'Case 19 FAIL: expected pushed commit to be reachable from origin/main'
  );
  assert.strictEqual(
    getDeployLabel(1, 'merged', pushedCommit, dir),
    '✓ авто-деплой',
    'Case 19 FAIL: expected auto-deploy label for a pushed commit under deploy_contours=1'
  );

  console.log('Case 19 passed: deploy_contours=1 + reachable commit renders auto-deploy label');

  cleanup(dir, bareDir);
}

// Case 20: deploy_contours=1, merged task, evidence commit NOT reachable
// from the remote-tracking ref (held on a local-only commit) → "held / not
// pushed" label, never the auto-deploy label.
{
  const { dir, bareDir, unpushedCommit } = makeRemoteFixtureRepo();

  assert.strictEqual(
    isCommitReachableFromRemote(dir, unpushedCommit),
    false,
    'Case 20 FAIL: expected unpushed commit to be reported unreachable from origin/main'
  );
  const label = getDeployLabel(1, 'merged', unpushedCommit, dir);
  assert.ok(
    /HELD/.test(label) && !/авто-деплой/.test(label),
    `Case 20 FAIL: expected a held/not-pushed label, got "${label}"`
  );

  console.log('Case 20 passed: deploy_contours=1 + unreachable commit renders a held/not-pushed label, not auto-deploy');

  cleanup(dir, bareDir);
}

// Case 21: deploy_contours=0 mirrors the same reachable/unreachable behavior
// as deploy_contours=1 (terminal "деплоен" label instead of "авто-деплой").
{
  const { dir, bareDir, pushedCommit, unpushedCommit } = makeRemoteFixtureRepo();

  assert.strictEqual(
    getDeployLabel(0, 'merged', pushedCommit, dir),
    '✓ задеплоен',
    'Case 21 FAIL: expected terminal deployed label for a pushed commit under deploy_contours=0'
  );
  const heldLabel = getDeployLabel(0, 'merged', unpushedCommit, dir);
  assert.ok(
    /HELD/.test(heldLabel),
    `Case 21 FAIL: expected held label for an unpushed commit under deploy_contours=0, got "${heldLabel}"`
  );

  console.log('Case 21 passed: deploy_contours=0 renders terminal label only when the commit is actually pushed');

  cleanup(dir, bareDir);
}

// Case 22: deploy_contours=2 — deployed_dev/deployed_prod/merged/other each
// get their own label; deployed_dev and deployed_prod must NOT fall through
// to the "not merged" label (the bug this task fixes).
{
  const { dir, commit } = makeNoRemoteFixtureRepo();

  assert.strictEqual(getDeployLabel(2, 'deployed_dev', commit, dir), '✓ в dev', 'Case 22 FAIL: deployed_dev label');
  assert.strictEqual(getDeployLabel(2, 'deployed_prod', commit, dir), '✓ в проде', 'Case 22 FAIL: deployed_prod label');
  assert.strictEqual(getDeployLabel(2, 'merged', commit, dir), '⏳ не задеплоен', 'Case 22 FAIL: merged, not-deployed label');
  assert.strictEqual(getDeployLabel(2, 'in_progress', commit, dir), '⏳ не смёрджен', 'Case 22 FAIL: not-merged fallthrough label for a genuinely unmerged status');

  console.log('Case 22 passed: deploy_contours=2 maps deployed_dev/deployed_prod/merged to distinct labels — no fallthrough bug');

  cleanup(dir);
}

// Case 23: no remote configured degrades to a status-only label without
// throwing (deploy_contours 0 and 1), and resolveRemoteTrackingRef()/
// isCommitReachableFromRemote() both return null rather than false.
{
  const { dir, commit } = makeNoRemoteFixtureRepo();

  assert.strictEqual(resolveRemoteTrackingRef(dir), null, 'Case 23 FAIL: expected null ref with no remote configured');
  assert.strictEqual(isCommitReachableFromRemote(dir, commit), null, 'Case 23 FAIL: expected null reachability with no remote configured');
  assert.strictEqual(getDeployLabel(1, 'merged', commit, dir), 'merged', 'Case 23 FAIL: expected status-only label with no remote (contours=1)');
  assert.strictEqual(getDeployLabel(0, 'merged', commit, dir), 'merged', 'Case 23 FAIL: expected status-only label with no remote (contours=0)');
  assert.doesNotThrow(() => getDeployLabel(1, 'merged', null, dir), 'Case 23 FAIL: getDeployLabel must not throw with a null evidence commit');
  assert.doesNotThrow(() => getDeployLabel(1, 'merged', commit, '/nonexistent-git-root-xyz'), 'Case 23 FAIL: getDeployLabel must not throw on a non-git root');

  console.log('Case 23 passed: no remote configured degrades to a status-only label without throwing');

  cleanup(dir);
}

console.log('All T-445 assertions passed.');

// ---------------------------------------------------------------------------
// T-530 — checkVersionBump() gained release-awareness: before advising a
// version bump it now checks whether the CURRENT version is already tagged
// on the public mirror (resolved via MAVERICKS_HOME, exclusively through
// check-changelog-frozen.js's exported resolveMirrorHome()/isGitRepo()/
// getMirrorTags() — never a re-implemented `git -C <mirror> ...` call).
//
// Covers the three required cases end-to-end via the real CLI
// (mavp-operator-close-session.js --non-interactive), with whole-line
// assertions against the exported VERSION_BUMP_LINE / VERSION_UNRELEASED_LINE
// constants (not a re-typed substring):
//
//   1. current version tagged on the mirror + scripts/ drift -> bump
//      advisory (today's line, unchanged).
//   2. current version untagged on the mirror + scripts/ drift -> the
//      informational "unreleased and accumulating" line, and the bump
//      advisory line is ABSENT.
//   3. mirror unresolvable (MAVERICKS_HOME points nowhere) -> degrades to
//      case 1's bump-advisory behavior, unchanged from before T-530.
//
// Plus the GIT_DIR decoy case (T-517's lesson, reused rather than
// re-learned): GIT_DIR set to the fixture's OWN .git (the realistic
// hook-execution shape — see check-changelog-frozen.js's GIT_DIR HARDENING
// comment) while that same fixture repo ALSO carries a tag for the current
// version — carrying it the way the private canonical repo genuinely can
// (T-517's comment: "the private canonical repo is NOT guaranteed to be
// tag-free"). MAVERICKS_HOME points at a separate mirror fixture that does
// NOT carry that tag. The decision must still follow the MAVERICKS_HOME
// mirror (untagged -> informational line, no bump advisory) — a call path
// that dropped mirrorGitEnv() (i.e. read the mirror's tags via a plain
// `git -C <mirror> tag -l` inheriting the ambient GIT_DIR) would instead
// see the decoy's tag through GIT_DIR-precedence-over--C and wrongly print
// the bump advisory.
// ---------------------------------------------------------------------------

function gitT530(dir, args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function commitAllT530(dir, message) {
  gitT530(dir, ['add', '-A']);
  gitT530(dir, ['commit', '-q', '-m', message]);
}

// Writes the minimal BACKLOG.md/TASK_STATUS.md/PROCESS_STATE.json triple
// close-session.js needs to run its non-interactive path cleanly (empty
// Active Wave — same shape as makeFixtureRepo() above). Does NOT commit —
// caller commits once mavp-version.js is also written, so the FIRST commit
// is the "version bump" commit checkVersionBump() diffs everything else
// against.
function seedStateFilesT530(dir) {
  fs.writeFileSync(
    path.join(dir, 'BACKLOG.md'),
    ['# Backlog', '', '## Active Wave — Wave 1', '', 'Nothing scheduled.', ''].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, 'TASK_STATUS.md'),
    ['# Task Status', '', '## Active tasks', '', '## Recently completed tasks', ''].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, 'PROCESS_STATE.json'),
    JSON.stringify(
      {
        initiative: 'T-530 fixture',
        stage: 'execution',
        wave: 1,
        wave_status: 'execution',
        wave_goal: 'fixture wave goal',
        parked_waves: [],
        active_slices: [],
        next_action: null,
        blocker: null,
        stage_owner: 'main_agent',
        last_task_id: 1,
        last_updated: '2020-01-01',
        deploy_contours: 0,
        wave_summary: null,
        rechecks: [],
      },
      null,
      2
    ) + '\n'
  );
}

// Builds a throwaway "project" git repo whose scripts/mavp-version.js
// declares `version`, then commits a SECOND, later change under scripts/ —
// the drift checkVersionBump() reacts to. Returns the repo dir.
function makeVersionBumpFixtureRepo(version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't530-fixture-'));
  gitT530(dir, ['init', '-q', '-b', 'main']);
  gitT530(dir, ['config', 'user.email', 'demo@example.invalid']);
  gitT530(dir, ['config', 'user.name', 'Fixture User']);

  seedStateFilesT530(dir);
  const scriptsDir = path.join(dir, 'scripts');
  fs.mkdirSync(scriptsDir, { recursive: true });
  fs.writeFileSync(
    path.join(scriptsDir, 'mavp-version.js'),
    `module.exports = { MAVERICKS_VERSION: '${version}' };\n`
  );
  commitAllT530(dir, `fixture: initial state, version ${version}`);

  // Drift: a later commit that touches scripts/ but not mavp-version.js.
  fs.writeFileSync(path.join(scriptsDir, 'dummy.js'), '// fixture drift file\n');
  commitAllT530(dir, 'fixture: scripts drift after version bump');

  return dir;
}

// Builds a throwaway "mirror" git repo, optionally pre-tagged with the
// given version strings (each normalized to `v<x.y.z>` if not already
// prefixed).
function makeMirrorFixtureRepo(taggedVersions) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't530-mirror-'));
  gitT530(dir, ['init', '-q', '-b', 'main']);
  gitT530(dir, ['config', 'user.email', 'demo@example.invalid']);
  gitT530(dir, ['config', 'user.name', 'Mirror Fixture']);
  gitT530(dir, ['commit', '-q', '--allow-empty', '-m', 'fixture: mirror init']);
  for (const v of taggedVersions || []) {
    gitT530(dir, ['tag', v.startsWith('v') ? v : `v${v}`]);
  }
  return dir;
}

function runCloseSessionCliWithEnv(repoDir, extraEnv) {
  return spawnSync(process.execPath, [CLOSE_SESSION_SCRIPT, '--non-interactive'], {
    cwd: repoDir,
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: repoDir, MAVERICKS_SCRIPTS: __dirname, ...extraEnv },
    encoding: 'utf8',
  });
}

// --- Pure unit coverage of classifyVersionBumpAdvisory() — no git/fs involved. ---
{
  assert.strictEqual(
    classifyVersionBumpAdvisory({ changes: null, currentVersion: '1.2.3', tags: new Set(['v1.2.3']) }),
    null,
    'T-530 Unit FAIL: no changes at all must return null regardless of tag state'
  );
  assert.deepStrictEqual(
    classifyVersionBumpAdvisory({ changes: 'abc', currentVersion: '1.2.3', tags: new Set(['v1.2.3']) }),
    { kind: 'bump', changes: 'abc' },
    'T-530 Unit FAIL: tagged current version + changes must classify as bump'
  );
  assert.deepStrictEqual(
    classifyVersionBumpAdvisory({ changes: 'abc', currentVersion: '1.2.3', tags: new Set(['v1.1.0']) }),
    { kind: 'unreleased', changes: 'abc' },
    'T-530 Unit FAIL: untagged current version + changes must classify as unreleased'
  );
  assert.deepStrictEqual(
    classifyVersionBumpAdvisory({ changes: 'abc', currentVersion: '1.2.3', tags: null }),
    { kind: 'bump', changes: 'abc' },
    'T-530 Unit FAIL: unresolvable mirror (tags null) must degrade to bump, unchanged from pre-T-530 behavior'
  );
  assert.deepStrictEqual(
    classifyVersionBumpAdvisory({ changes: 'abc', currentVersion: null, tags: new Set(['v1.2.3']) }),
    { kind: 'bump', changes: 'abc' },
    'T-530 Unit FAIL: unknown current version must degrade to bump'
  );

  console.log('T-530 unit tests passed: classifyVersionBumpAdvisory() covers tagged/untagged/unresolvable/unknown-version');
}

// Case 24: current version TAGGED on the mirror + scripts/ drift -> bump
// advisory (today's line), informational line ABSENT.
{
  const repoDir = makeVersionBumpFixtureRepo('1.0.0');
  const mirrorDir = makeMirrorFixtureRepo(['1.0.0']);

  const result = runCloseSessionCliWithEnv(repoDir, { MAVERICKS_HOME: mirrorDir });
  const lines = (result.stdout || '').split('\n');

  assert.ok(
    lines.includes(VERSION_BUMP_LINE),
    `Case 24 FAIL: expected the exact bump-advisory line in stdout, got:\n${result.stdout}\nstderr: ${result.stderr}`
  );
  assert.ok(
    !lines.includes(VERSION_UNRELEASED_LINE),
    `Case 24 FAIL: informational unreleased line must be ABSENT when the current version is tagged, got:\n${result.stdout}`
  );

  console.log('Case 24 passed: current version tagged on the mirror + scripts drift -> bump advisory (unchanged)');

  cleanup(repoDir, mirrorDir);
}

// Case 25: current version UNTAGGED on the mirror + scripts/ drift ->
// informational unreleased-and-accumulating line, bump advisory ABSENT.
// This is the case a mutation removing release-awareness (always advising)
// must fail — see the mutation check quoted in the developer's evidence.
{
  const repoDir = makeVersionBumpFixtureRepo('2.0.0');
  // Mirror carries A tag, just never 2.0.0 — proves the classification
  // reads tag NAMES, not merely "does the mirror have any tags at all".
  const mirrorDir = makeMirrorFixtureRepo(['1.9.0']);

  const result = runCloseSessionCliWithEnv(repoDir, { MAVERICKS_HOME: mirrorDir });
  const lines = (result.stdout || '').split('\n');

  assert.ok(
    lines.includes(VERSION_UNRELEASED_LINE),
    `Case 25 FAIL: expected the exact informational unreleased line in stdout, got:\n${result.stdout}\nstderr: ${result.stderr}`
  );
  assert.ok(
    !lines.includes(VERSION_BUMP_LINE),
    `Case 25 FAIL: bump advisory must be ABSENT when the current version is untagged (would orphan it), got:\n${result.stdout}`
  );

  console.log('Case 25 passed: current version untagged on the mirror + scripts drift -> informational line only, no bump advisory');

  cleanup(repoDir, mirrorDir);
}

// Case 26: mirror unresolvable (MAVERICKS_HOME points at a path that does
// not exist) -> degrades to Case 24's bump-advisory behavior, unchanged
// from before T-530.
{
  const repoDir = makeVersionBumpFixtureRepo('3.0.0');
  const noSuchMirror = path.join(os.tmpdir(), `t530-no-such-mirror-${process.pid}-${Date.now()}`);

  const result = runCloseSessionCliWithEnv(repoDir, { MAVERICKS_HOME: noSuchMirror });
  const lines = (result.stdout || '').split('\n');

  assert.ok(
    lines.includes(VERSION_BUMP_LINE),
    `Case 26 FAIL: expected the bump-advisory line when the mirror is unresolvable (degrade unchanged), got:\n${result.stdout}\nstderr: ${result.stderr}`
  );
  assert.ok(
    !lines.includes(VERSION_UNRELEASED_LINE),
    `Case 26 FAIL: informational line must be ABSENT when the mirror is unresolvable, got:\n${result.stdout}`
  );

  console.log('Case 26 passed: unresolvable mirror degrades to the unchanged pre-T-530 bump-advisory behavior');

  cleanup(repoDir);
}

// Case 27 (GIT_DIR decoy — the load-bearing T-517-reuse proof): GIT_DIR set
// to the fixture repo's OWN .git (the realistic hook-execution shape) while
// that SAME repo carries a tag for the current version (the decoy). A
// SEPARATE MAVERICKS_HOME mirror fixture does NOT carry that tag. The
// decision must still follow the MAVERICKS_HOME mirror (untagged) ->
// informational line, bump advisory ABSENT — proving the tag read actually
// went through mirrorGitEnv() (via isGitRepo()/getMirrorTags()) rather than
// being shadowed by the ambient GIT_DIR.
{
  const repoDir = makeVersionBumpFixtureRepo('4.0.0');
  // The decoy tag: the fixture repo (== GIT_DIR target == cwd) carries a
  // tag for the CURRENT version — exactly the "private repo carries a
  // version tag ahead of the mirror" shape check-changelog-frozen.js's
  // header comment describes as real and expected.
  gitT530(repoDir, ['tag', 'v4.0.0']);

  // Non-vacuousness check (per the brief): the decoy repo genuinely has the
  // tag, and the mirror genuinely does not.
  const decoyTags = gitT530(repoDir, ['tag', '-l']).trim().split('\n');
  assert.ok(decoyTags.includes('v4.0.0'), 'Case 27 FAIL (fixture bug): decoy repo must carry v4.0.0');

  const mirrorDir = makeMirrorFixtureRepo(['3.9.0']); // never 4.0.0
  const mirrorTags = gitT530(mirrorDir, ['tag', '-l']).trim().split('\n').filter(Boolean);
  assert.ok(!mirrorTags.includes('v4.0.0'), 'Case 27 FAIL (fixture bug): mirror must NOT carry v4.0.0');

  const result = runCloseSessionCliWithEnv(repoDir, {
    MAVERICKS_HOME: mirrorDir,
    GIT_DIR: path.join(repoDir, '.git'),
  });
  const lines = (result.stdout || '').split('\n');

  assert.ok(
    lines.includes(VERSION_UNRELEASED_LINE),
    `Case 27 FAIL: expected the decision to follow the MAVERICKS_HOME mirror (untagged) even with GIT_DIR pointed at a decoy carrying the tag, got:\n${result.stdout}\nstderr: ${result.stderr}`
  );
  assert.ok(
    !lines.includes(VERSION_BUMP_LINE),
    `Case 27 FAIL: bump advisory must be ABSENT — a call path that dropped mirrorGitEnv() would read the decoy's tag via GIT_DIR and wrongly print it, got:\n${result.stdout}`
  );

  console.log('Case 27 passed: GIT_DIR decoy carrying the current version tag does not override the MAVERICKS_HOME mirror\'s (untagged) tag state');

  cleanup(repoDir, mirrorDir);
}

console.log('All T-530 assertions passed.');

// ---------------------------------------------------------------------------
// T-849 — when the current version is tagged on the mirror, the bump advisory
// counts only scripts/ files whose blob differs from the mirror's TAGGED tree,
// not every commit since the last mavp-version.js change.
// ---------------------------------------------------------------------------

// Unit: computeScriptsDriftAgainstMirror() is pure over two {path -> OID} maps.
{
  const E = (obj) => new Map(Object.entries(obj));
  const MANIFEST = 'scripts/publish-manifest.json';

  assert.deepStrictEqual(
    computeScriptsDriftAgainstMirror(E({ 'scripts/a.js': 'o1', 'scripts/b.js': 'o2' }), E({ 'scripts/a.js': 'o1', 'scripts/b.js': 'o2' }), null),
    [],
    'T-849 Unit FAIL: identical entries must yield an empty drift set'
  );
  assert.deepStrictEqual(
    computeScriptsDriftAgainstMirror(E({ 'scripts/a.js': 'o1', 'scripts/b.js': 'o2' }), E({ 'scripts/a.js': 'o1', 'scripts/b.js': 'oX' }), null),
    ['scripts/b.js'],
    'T-849 Unit FAIL: a path with a differing OID must be the drift'
  );
  assert.deepStrictEqual(
    computeScriptsDriftAgainstMirror(E({ 'scripts/a.js': 'o1', 'scripts/new.js': 'o3' }), E({ 'scripts/a.js': 'o1' }), new Set(['scripts/a.js', 'scripts/new.js'])),
    ['scripts/new.js'],
    'T-849 Unit FAIL: a ship path absent on the mirror must be the drift'
  );
  assert.deepStrictEqual(
    computeScriptsDriftAgainstMirror(E({ 'scripts/a.js': 'o1' }), E({ 'scripts/a.js': 'o1', 'scripts/gone.js': 'o4' }), null),
    ['scripts/gone.js'],
    'T-849 Unit FAIL: a mirror path absent locally must be the drift'
  );
  assert.deepStrictEqual(
    computeScriptsDriftAgainstMirror(E({ 'scripts/a.js': 'o1', [MANIFEST]: 'local-side' }), E({ 'scripts/a.js': 'o1' }), null),
    [],
    'T-849 Unit FAIL: scripts/publish-manifest.json present only locally must be ignored'
  );
  assert.deepStrictEqual(
    computeScriptsDriftAgainstMirror(E({ 'scripts/a.js': 'o1' }), E({ 'scripts/a.js': 'o1', [MANIFEST]: 'mirror-side' }), null),
    [],
    'T-849 Unit FAIL: scripts/publish-manifest.json present only on the mirror must be ignored'
  );
  assert.deepStrictEqual(
    computeScriptsDriftAgainstMirror(E({ 'scripts/a.js': 'o1', [MANIFEST]: 'x' }), E({ 'scripts/a.js': 'o1', [MANIFEST]: 'y' }), null),
    [],
    'T-849 Unit FAIL: scripts/publish-manifest.json differing on both sides must be ignored'
  );
  assert.deepStrictEqual(
    computeScriptsDriftAgainstMirror(E({ 'scripts/a.js': 'o1', 'scripts/test-only.js': 'o5' }), E({ 'scripts/a.js': 'o1' }), new Set(['scripts/a.js'])),
    [],
    'T-849 Unit FAIL: a local non-ship path must be ignored'
  );
  assert.strictEqual(
    computeScriptsDriftAgainstMirror(E({ 'scripts/a.js': 'o1' }), null, null),
    null,
    'T-849 Unit FAIL: unreadable mirror entries (null) must return null, the fallback signal'
  );

  console.log('T-849 unit tests passed: computeScriptsDriftAgainstMirror() covers identical/differing OID/absent on mirror/absent locally/manifest exempt/non-ship ignored/null mirror');
}

// Builds a project repo: bump commit (mavp-version.js at `version`) followed
// by a scripts/ commit C1 (scripts/c1.js). Returns the repo dir.
function makeT849Repo(version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't849-fixture-'));
  gitT530(dir, ['init', '-q', '-b', 'main']);
  gitT530(dir, ['config', 'user.email', 'demo@example.invalid']);
  gitT530(dir, ['config', 'user.name', 'Fixture User']);
  seedStateFilesT530(dir);
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scripts', 'mavp-version.js'), `module.exports = { MAVERICKS_VERSION: '${version}' };\n`);
  commitAllT530(dir, `fixture: bump commit, version ${version}`);
  fs.writeFileSync(path.join(dir, 'scripts', 'c1.js'), '// fixture C1\n');
  commitAllT530(dir, 'fixture: C1 scripts commit after the bump');
  return dir;
}

// Mirror fixture whose tag v<version> holds a scripts/ directory carrying
// exactly `files` (a {name: content} map) — byte-identical contents give the
// same blob OIDs as the repo's tracked files.
function makeT849Mirror(version, files) {
  const dir = makeMirrorFixtureRepo([]);
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, 'scripts', name), content);
  commitAllT530(dir, `fixture: released scripts tree for ${version}`);
  gitT530(dir, ['tag', `v${version}`]);
  return dir;
}

function t849ReleasedFiles(version) {
  return {
    'mavp-version.js': `module.exports = { MAVERICKS_VERSION: '${version}' };\n`,
    'c1.js': '// fixture C1\n',
  };
}

// Case A: the tagged release already carries C1 -> NEITHER advisory line.
// Pre-fix code printed VERSION_BUMP_LINE here (11 commits since the bump).
{
  const repoDir = makeT849Repo('1.0.0');
  const mirrorDir = makeT849Mirror('1.0.0', t849ReleasedFiles('1.0.0'));

  const result = runCloseSessionCliWithEnv(repoDir, { MAVERICKS_HOME: mirrorDir });
  const lines = (result.stdout || '').split('\n');
  assert.ok(
    !lines.includes(VERSION_BUMP_LINE),
    `T-849 Case A FAIL: bump line must be ABSENT when the tagged mirror tree already carries every scripts/ file, got:\n${result.stdout}\nstderr: ${result.stderr}`
  );
  assert.ok(
    !lines.includes(VERSION_UNRELEASED_LINE),
    `T-849 Case A FAIL: unreleased line must be ABSENT too, got:\n${result.stdout}`
  );

  console.log('T-849 Case A passed: scripts/ commit already inside the tagged release -> no advisory line');
  cleanup(repoDir, mirrorDir);
}

// Case B: a further scripts/ commit C2 after the tag -> bump line, and the
// following `changed:` line names C2's path only, never C1's.
{
  const repoDir = makeT849Repo('1.0.0');
  const mirrorDir = makeT849Mirror('1.0.0', t849ReleasedFiles('1.0.0'));
  fs.writeFileSync(path.join(repoDir, 'scripts', 'c2.js'), '// fixture C2\n');
  commitAllT530(repoDir, 'fixture: C2 scripts commit after the tag');

  const result = runCloseSessionCliWithEnv(repoDir, { MAVERICKS_HOME: mirrorDir });
  const lines = (result.stdout || '').split('\n');
  const idx = lines.indexOf(VERSION_BUMP_LINE);
  assert.ok(idx >= 0, `T-849 Case B FAIL: expected the bump line for a post-tag scripts/ change, got:\n${result.stdout}\nstderr: ${result.stderr}`);
  assert.strictEqual(
    lines[idx + 1],
    formatVersionBumpPathsLine(['scripts/c2.js']),
    `T-849 Case B FAIL: the line after the bump line must name exactly scripts/c2.js (not c1.js), got: ${lines[idx + 1]}`
  );
  assert.ok(!lines.includes(VERSION_UNRELEASED_LINE), `T-849 Case B FAIL: unreleased line must be ABSENT, got:\n${result.stdout}`);

  console.log('T-849 Case B passed: post-tag scripts/ commit -> bump line + changed: naming only that path');
  cleanup(repoDir, mirrorDir);
}

// Case C (GIT_DIR hardening, modelled on Case 27 but in the dangerous
// direction): ambient GIT_DIR points at the project repo's own .git, and that
// repo carries a same-named v1.0.0 tag at its OWN HEAD — so a mirror tree read
// that leaked GIT_DIR would see the project's own scripts/ tree and report
// zero drift. The mirror is tagged on an OLDER scripts/ tree -> the bump line
// must still print.
{
  const repoDir = makeT849Repo('1.0.0');
  gitT530(repoDir, ['tag', 'v1.0.0']); // decoy: tag at the repo's own HEAD
  const mirrorDir = makeT849Mirror('1.0.0', { 'mavp-version.js': t849ReleasedFiles('1.0.0')['mavp-version.js'] }); // older tree: no c1.js

  // Non-vacuousness: under a leaked GIT_DIR the decoy tag's tree equals the
  // repo's HEAD scripts/ tree, i.e. zero drift.
  const decoyTree = gitT530(repoDir, ['ls-tree', '-r', 'v1.0.0', '--', 'scripts/']);
  const headTree = gitT530(repoDir, ['ls-tree', '-r', 'HEAD', '--', 'scripts/']);
  assert.strictEqual(decoyTree, headTree, 'T-849 Case C FAIL (fixture bug): the decoy tag must hold the same scripts/ tree as HEAD');
  assert.ok(!gitT530(mirrorDir, ['ls-tree', '-r', 'v1.0.0', '--', 'scripts/']).includes('c1.js'), 'T-849 Case C FAIL (fixture bug): mirror tree must lack c1.js');

  const result = runCloseSessionCliWithEnv(repoDir, {
    MAVERICKS_HOME: mirrorDir,
    GIT_DIR: path.join(repoDir, '.git'),
  });
  const lines = (result.stdout || '').split('\n');
  const idx = lines.indexOf(VERSION_BUMP_LINE);
  assert.ok(
    idx >= 0,
    `T-849 Case C FAIL: bump line must still print — a mirror tree read that dropped mirrorGitEnv() would read the decoy tag via GIT_DIR and see zero drift, got:\n${result.stdout}\nstderr: ${result.stderr}`
  );
  assert.strictEqual(lines[idx + 1], formatVersionBumpPathsLine(['scripts/c1.js']), `T-849 Case C FAIL: changed: line must name scripts/c1.js, got: ${lines[idx + 1]}`);

  console.log('T-849 Case C passed: ambient GIT_DIR with a same-named decoy tag does not hide drift against the mirror\'s tagged tree');
  cleanup(repoDir, mirrorDir);
}

console.log('All T-849 assertions passed.');

// ---------------------------------------------------------------------------
// T-649 — checkVersionBump()'s two git calls must exempt exactly
// scripts/publish-manifest.json (a classification-only DR-002 ledger entry,
// not framework behavior) from the version-bump advisory, on BOTH the
// same-commit shortcut call and the drift-range call — while still firing,
// and naming the changed path, for a commit that touches any OTHER scripts/
// file, including scripts/publish-shape-contract.json (never widened to
// `scripts/*.json`).
// ---------------------------------------------------------------------------

// Builds a throwaway "project" git repo whose scripts/mavp-version.js
// declares `version`, then commits ONE drift commit per entry in
// `driftCommits` (each entry an array of scripts/-relative paths written
// with placeholder content) — reuses T-530's seedStateFilesT530()/
// gitT530()/commitAllT530() fixture plumbing above. Returns the repo dir.
function makeScopedVersionBumpFixtureRepo(version, driftCommits) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't649-fixture-'));
  gitT530(dir, ['init', '-q', '-b', 'main']);
  gitT530(dir, ['config', 'user.email', 'demo@example.invalid']);
  gitT530(dir, ['config', 'user.name', 'Fixture User']);

  seedStateFilesT530(dir);
  const scriptsDir = path.join(dir, 'scripts');
  fs.mkdirSync(scriptsDir, { recursive: true });
  fs.writeFileSync(
    path.join(scriptsDir, 'mavp-version.js'),
    `module.exports = { MAVERICKS_VERSION: '${version}' };\n`
  );
  commitAllT530(dir, `fixture: initial state, version ${version}`);

  driftCommits.forEach((relPaths, i) => {
    for (const relPath of relPaths) {
      const abs = path.join(dir, relPath);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, `// fixture drift file: ${relPath} (commit ${i})\n`);
    }
    commitAllT530(dir, `fixture: drift commit ${i} touching ${relPaths.join(', ')}`);
  });

  return dir;
}

// Calls checkVersionBump() DIRECTLY (in a fresh child process, so ROOT —
// resolved once at module load from MAVERICKS_PROJECT_ROOT — picks up the
// fixture repo) and returns its parsed return value. extraEnv lets callers
// pin MAVERICKS_HOME deterministically (same reason T-530's CLI-level tests
// always pass it) instead of falling through to resolveMirrorHome()'s
// ~/.mavericks default, which would make the 'bump' vs 'unreleased' branch
// depend on the machine running the test.
function callCheckVersionBumpDirectly(repoDir, extraEnv) {
  const script = `const { checkVersionBump } = require(${JSON.stringify(CLOSE_SESSION_SCRIPT)}); console.log(JSON.stringify(checkVersionBump()));`;
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: repoDir,
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: repoDir, ...extraEnv },
    encoding: 'utf8',
  });
  assert.strictEqual(result.status, 0, `T-649 fixture FAIL: checkVersionBump() child process errored: ${result.stderr}`);
  const raw = result.stdout.trim();
  return raw ? JSON.parse(raw) : null;
}

// Assertion 1: the ONLY commit touching scripts/ since the last
// scripts/mavp-version.js commit touches ONLY scripts/publish-manifest.json
// -> checkVersionBump() returns null AND VERSION_BUMP_LINE (and the
// informational VERSION_UNRELEASED_LINE) are absent from close-session
// output. Kills: the exclusion missing entirely from checkVersionBump(),
// or a typo'd pathspec that fails to match scripts/publish-manifest.json.
{
  const repoDir = makeScopedVersionBumpFixtureRepo('5.0.0', [
    ['scripts/publish-manifest.json'],
  ]);
  const mirrorDir = makeMirrorFixtureRepo(['5.0.0']); // tagged -> would force 'bump' kind if drift were (wrongly) detected

  const direct = callCheckVersionBumpDirectly(repoDir, { MAVERICKS_HOME: mirrorDir });
  assert.strictEqual(
    direct,
    null,
    `T-649 Assertion 1 FAIL: checkVersionBump() must return null when the only scripts/ drift is publish-manifest.json, got: ${JSON.stringify(direct)}`
  );

  const result = runCloseSessionCliWithEnv(repoDir, { MAVERICKS_HOME: mirrorDir });
  const lines = (result.stdout || '').split('\n');
  assert.ok(
    !lines.includes(VERSION_BUMP_LINE),
    `T-649 Assertion 1 FAIL: bump-advisory line must be ABSENT for a manifest-only drift, got:\n${result.stdout}\nstderr: ${result.stderr}`
  );
  assert.ok(
    !lines.includes(VERSION_UNRELEASED_LINE),
    `T-649 Assertion 1 FAIL: informational unreleased line must also be ABSENT for a manifest-only drift, got:\n${result.stdout}`
  );

  console.log('T-649 Assertion 1 passed: manifest-only scripts/ drift -> checkVersionBump() null, both advisory lines absent');
  cleanup(repoDir, mirrorDir);
}

// Assertion 2: a commit in that same range touches scripts/mavp-operator-lib.js
// (a real framework file, standing in for genuine scripts/ drift) -> the
// advisory still prints AND its text names that path. Kills: an over-broad
// exclusion that suppresses real drift, and a paths line that is missing,
// blank, or fails to include the actual changed file.
{
  const repoDir = makeScopedVersionBumpFixtureRepo('6.0.0', [
    ['scripts/mavp-operator-lib.js'],
  ]);
  const mirrorDir = makeMirrorFixtureRepo(['6.0.0']); // tagged -> deterministic 'bump' kind

  const direct = callCheckVersionBumpDirectly(repoDir, { MAVERICKS_HOME: mirrorDir });
  assert.ok(
    direct && direct.kind === 'bump' && Array.isArray(direct.paths) && direct.paths.includes('scripts/mavp-operator-lib.js'),
    `T-649 Assertion 2 FAIL: checkVersionBump() must classify real scripts/ drift as 'bump' and name the changed path, got: ${JSON.stringify(direct)}`
  );

  const result = runCloseSessionCliWithEnv(repoDir, { MAVERICKS_HOME: mirrorDir });
  const lines = (result.stdout || '').split('\n');
  assert.ok(
    lines.includes(VERSION_BUMP_LINE),
    `T-649 Assertion 2 FAIL: expected the bump-advisory line for real scripts/ drift, got:\n${result.stdout}\nstderr: ${result.stderr}`
  );
  assert.ok(
    lines.some((l) => l.includes('scripts/mavp-operator-lib.js')),
    `T-649 Assertion 2 FAIL: advisory output must name the changed path scripts/mavp-operator-lib.js, got:\n${result.stdout}`
  );

  console.log('T-649 Assertion 2 passed: real scripts/ drift still advises a bump and names the changed path');
  cleanup(repoDir, mirrorDir);
}

// Assertion 3 (own addition, per brief): scripts/publish-shape-contract.json
// must STILL trigger the advisory, unchanged — proves the exclusion is
// scoped to exactly scripts/publish-manifest.json, never widened to
// `scripts/*.json`. Kills: a later change that widens the exclusion to a
// glob covering all scripts/ JSON files (which would wrongly exempt this
// file too, even though its floors change shipped behavior).
{
  const repoDir = makeScopedVersionBumpFixtureRepo('7.0.0', [
    ['scripts/publish-shape-contract.json'],
  ]);
  const mirrorDir = makeMirrorFixtureRepo(['7.0.0']);

  const direct = callCheckVersionBumpDirectly(repoDir, { MAVERICKS_HOME: mirrorDir });
  assert.ok(
    direct && direct.kind === 'bump' && Array.isArray(direct.paths) && direct.paths.includes('scripts/publish-shape-contract.json'),
    `T-649 Assertion 3 FAIL: checkVersionBump() must still classify scripts/publish-shape-contract.json drift as 'bump', got: ${JSON.stringify(direct)}`
  );

  const result = runCloseSessionCliWithEnv(repoDir, { MAVERICKS_HOME: mirrorDir });
  const lines = (result.stdout || '').split('\n');
  assert.ok(
    lines.includes(VERSION_BUMP_LINE),
    `T-649 Assertion 3 FAIL: scripts/publish-shape-contract.json drift must still trigger the bump advisory (never exempted), got:\n${result.stdout}\nstderr: ${result.stderr}`
  );

  console.log('T-649 Assertion 3 passed: scripts/publish-shape-contract.json is NOT exempted — exclusion stays scoped to publish-manifest.json only');
  cleanup(repoDir, mirrorDir);
}

// Assertion 4 (cheap extra coverage, per coordinator note): the classifier's
// 'unreleased' branch (mirror does not carry the current version's tag) —
// the branch the LIVE repo currently takes at 0.44.1-untagged — must also
// exempt a manifest-only drift.
{
  const repoDir = makeScopedVersionBumpFixtureRepo('8.0.0', [
    ['scripts/publish-manifest.json'],
  ]);
  const mirrorDir = makeMirrorFixtureRepo(['7.9.0']); // never 8.0.0 -> untagged/unreleased branch

  const direct = callCheckVersionBumpDirectly(repoDir, { MAVERICKS_HOME: mirrorDir });
  assert.strictEqual(
    direct,
    null,
    `T-649 Assertion 4 FAIL: manifest-only drift must return null even on the classifier's 'unreleased' branch, got: ${JSON.stringify(direct)}`
  );

  const result = runCloseSessionCliWithEnv(repoDir, { MAVERICKS_HOME: mirrorDir });
  const lines = (result.stdout || '').split('\n');
  assert.ok(
    !lines.includes(VERSION_BUMP_LINE) && !lines.includes(VERSION_UNRELEASED_LINE),
    `T-649 Assertion 4 FAIL: no advisory (bump or unreleased) must print for manifest-only drift, got:\n${result.stdout}\nstderr: ${result.stderr}`
  );

  console.log("T-649 Assertion 4 passed: manifest-only drift returns null on the classifier's unreleased branch too");
  cleanup(repoDir, mirrorDir);
}

console.log('All T-649 assertions passed.');

// ---------------------------------------------------------------------------
// T-542 — end-to-end reproduction of the 2026-07-26 close-session incident:
// a task heading that merely MENTIONS another task's ID (e.g. "### T-541 —
// Close the four T-540 security residuals — ...") must never be treated as
// that other task's heading by the status/move helpers. Before the fix,
// running --close-session over this exact layout fabricated `merged` onto
// T-541 (still `planned`, never touched) and stranded T-540's real merged
// block in Active tasks. Mutant demonstration: reverting
// isTaskHeadingFor()/moveTaskToCompleted()'s identity guard back to the
// substring `includes(taskId + ' ')` test reproduces exactly that
// corruption and fails this case.
// ---------------------------------------------------------------------------

// Case A: real scripts + real validator (MAVERICKS_SCRIPTS = __dirname).
// T-540 already sits at Status: merged in TASK_STATUS.md's Active tasks
// (mirrors the incident: Main Agent had already set it merged before this
// close-session run); T-541 is `planned` and was never touched by anyone.
{
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t542-fixture-'));

  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.email', 'demo@example.invalid'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'Fixture User'], { cwd: repoDir });

  fs.writeFileSync(
    path.join(repoDir, 'BACKLOG.md'),
    [
      '# BACKLOG',
      '',
      '## Active Wave',
      '',
      '### T-540 — Fix the four security residuals',
      '- **Status:** merged',
      '- **Owner role:** developer',
      '- **Repo:** mavericks',
      '- **Verification type:** artifact',
      '',
      '### T-541 — Close the four T-540 security residuals — follow-up audit',
      '- **Status:** planned',
      '- **Owner role:** developer',
      '- **Repo:** mavericks',
      '- **Verification type:** artifact',
      '',
    ].join('\n')
  );

  fs.writeFileSync(
    path.join(repoDir, 'TASK_STATUS.md'),
    [
      '# TASK_STATUS',
      '',
      '## Active tasks',
      '',
      '### T-540 — Fix the four security residuals',
      '- **Status:** merged',
      '- **Owner role:** developer',
      '- **Verification type:** artifact',
      '- **Last verified by:** qa',
      '- **Evidence:** commit: aaaaaaa branch: main',
      '- **Notes:** —',
      '',
      '### T-541 — Close the four T-540 security residuals — follow-up audit',
      '- **Status:** planned',
      '- **Owner role:** developer',
      '- **Verification type:** artifact',
      '- **Last verified by:** —',
      '- **Evidence:** —',
      '- **Notes:** —',
      '',
      '## Recently completed tasks',
      '',
    ].join('\n')
  );

  fs.writeFileSync(
    path.join(repoDir, 'PROCESS_STATE.json'),
    JSON.stringify(
      {
        initiative: 'T-542 fixture',
        stage: 'execution',
        wave: 1,
        wave_status: 'execution',
        wave_goal: 'fixture wave goal',
        parked_waves: [],
        active_slices: ['T-541'],
        next_action: 'T-541 → developer → follow-up audit',
        blocker: null,
        stage_owner: 'main_agent',
        last_task_id: 541,
        last_updated: '2020-01-01',
        deploy_contours: 0,
        wave_summary: null,
        rechecks: [],
      },
      null,
      2
    ) + '\n'
  );

  execFileSync('git', ['add', '-A'], { cwd: repoDir });
  execFileSync('git', ['commit', '-q', '-m', 'fixture: initial state'], { cwd: repoDir });

  const result = runCloseSessionCli(repoDir, __dirname, ['--non-interactive']);

  const backlogAfter = fs.readFileSync(path.join(repoDir, 'BACKLOG.md'), 'utf8');
  const taskStatusAfter = fs.readFileSync(path.join(repoDir, 'TASK_STATUS.md'), 'utf8');

  // (a) TASK_STATUS.md: T-540 moved to Recently completed; T-541 stays in
  // Active tasks, still `planned`, NOT archived.
  const completedIdx = taskStatusAfter.indexOf('## Recently completed tasks');
  assert.ok(
    taskStatusAfter.indexOf('### T-540') > completedIdx,
    `Case A FAIL: T-540 must be moved to TASK_STATUS Recently completed, got:\n${taskStatusAfter}`
  );
  const activeSectionTS = taskStatusAfter.slice(taskStatusAfter.indexOf('## Active tasks'), completedIdx);
  assert.ok(
    /### T-541 — Close the four T-540 security residuals — follow-up audit\n- \*\*Status:\*\* planned/.test(activeSectionTS),
    `Case A FAIL: T-541 must remain in TASK_STATUS Active tasks, still planned, got:\n${activeSectionTS}`
  );

  // (b) BACKLOG.md: T-540 archived (mid-wave); T-541 remains under Active
  // Wave, still `planned`, untouched.
  const midWaveArchiveIdx = backlogAfter.indexOf('## Wave 1 — Archived (mid-wave)');
  assert.ok(
    midWaveArchiveIdx !== -1,
    `Case A FAIL: expected a mid-wave archive heading in BACKLOG.md, got:\n${backlogAfter}`
  );
  const activeWaveSection = backlogAfter.slice(backlogAfter.indexOf('## Active Wave'), midWaveArchiveIdx);
  assert.ok(
    !activeWaveSection.includes('### T-540'),
    `Case A FAIL: T-540 must not remain under BACKLOG Active Wave, got:\n${activeWaveSection}`
  );
  assert.ok(
    /### T-541 — Close the four T-540 security residuals — follow-up audit\n- \*\*Status:\*\* planned/.test(activeWaveSection),
    `Case A FAIL: T-541 must remain under BACKLOG Active Wave, still planned (not fabricated to merged), got:\n${activeWaveSection}`
  );

  // (c) The validator (run inside --close-session) genuinely passes — not a
  // false-healthy reading over corrupted state (that was the tell in the
  // real incident: the fabrication passed validation because the mislabeled
  // T-541 block had already been archived out of every checked section).
  assert.ok(
    /Validator passed/.test(result.stdout),
    `Case A FAIL: expected validator to pass, got:\n${result.stdout}\nstderr: ${result.stderr}`
  );

  console.log('Case A passed: close-session over the incident layout keeps T-541 planned in both artifacts/sections and does not archive it; only T-540 moves');

  cleanup(repoDir);
}

console.log('All T-542 assertions passed.');

// Case B (T-689): non-interactive wave-complete close, no --push flag —
// the printed reminder must append a CI-verification suggestion, worded as
// a reminder (push has NOT happened yet), not a post-push confirmation.
{
  const repoDir = makeFixtureRepo();

  const result = runCloseSessionCli(repoDir, __dirname, ['--non-interactive']);

  // ANSI color codes sit between the base reminder text and the appended
  // suffix (RESET closes the colored span before the suffix prints), so
  // assert on the two pieces separately rather than one contiguous string.
  assert.ok(
    result.stdout.includes('All tasks merged — run `git push` to publish this session'),
    `Case B FAIL: expected the base git-push reminder line, got:\n${result.stdout}`
  );
  assert.ok(
    result.stdout.includes(CI_CHECK_REMINDER_SUFFIX),
    `Case B FAIL: expected the CI-check suffix appended to the git-push reminder line, got:\n${result.stdout}`
  );
  assert.ok(
    result.stdout.includes(CI_CHECK_COMMAND),
    `Case B FAIL: expected the suggested command "${CI_CHECK_COMMAND}" to appear in stdout, got:\n${result.stdout}`
  );
  assert.ok(
    !/you just pushed/.test(result.stdout),
    `Case B FAIL: reminder text must not claim a push already happened, got:\n${result.stdout}`
  );
  // T-763: exactly one propose-only receipt line beside the reminder; this
  // fixture has no publish manifest, so it is the non-canonical stand-down.
  const receiptLines29 = suiteReceiptLines(result.stdout);
  assert.strictEqual(
    receiptLines29.length,
    1,
    `Case B FAIL (T-763): expected exactly one "Suite receipt:" line, got ${receiptLines29.length}:\n${result.stdout}`
  );
  assert.ok(
    /Suite receipt: not checked — non-canonical repo/.test(receiptLines29[0]),
    `Case B FAIL (T-763): expected the non-canonical stand-down line, got: ${receiptLines29[0]}`
  );
  const reminderIdx29 = result.stdout.indexOf('All tasks merged — run `git push` to publish this session');
  assert.ok(
    result.stdout.indexOf('Suite receipt:') > reminderIdx29,
    `Case B FAIL (T-763): the receipt line must sit beside (directly after) the push reminder, got:\n${result.stdout}`
  );

  console.log('Case B passed: non-interactive wave-complete close appends a CI-verification reminder, worded as a reminder rather than a post-push confirmation');

  cleanup(repoDir);
}

console.log('All T-689 assertions passed.');

// Case C (T-749): a deployed_dev block already archived into "## Recently
// completed tasks", nothing left in Active tasks, deploy_contours=2 — the
// advisory must not fire. This is the "announced forever" defect: before the
// fix, the whole-file count kept finding this block after every close.
{
  const repoDir = makeDeployedDevArchivedFixtureRepo(2);

  const result = runCloseSessionCli(repoDir, __dirname, ['--non-interactive']);

  assert.ok(
    !/awaiting prod promotion/.test(result.stdout),
    `Case C FAIL: an archived-only deployed_dev block must not print the advisory, got:\n${result.stdout}`
  );

  console.log('Case C passed: a deployed_dev block already in Recently completed tasks does not re-trigger the advisory');

  cleanup(repoDir);
}

// Case 31 (T-749): a deployed_dev block genuinely sitting in "## Active
// tasks", deploy_contours=2 — the advisory must fire, must name
// "deployed_dev", and must never say "deploy_queue" (that name belongs to a
// different set entirely — buildDeployQueue() in mavp-operator-lib.js).
{
  const repoDir = makeDeployedDevActiveFixtureRepo(2);

  const result = runCloseSessionCli(repoDir, __dirname, ['--non-interactive']);

  assert.ok(
    /awaiting prod promotion/.test(result.stdout),
    `Case 31 FAIL: an active deployed_dev block with deploy_contours=2 must print the advisory, got:\n${result.stdout}`
  );
  assert.ok(
    /1 task\(s\) at deployed_dev awaiting prod promotion/.test(result.stdout),
    `Case 31 FAIL: expected the exact "at deployed_dev" wording, got:\n${result.stdout}`
  );
  assert.ok(
    !/deploy_queue/.test(result.stdout),
    `Case 31 FAIL: the advisory must never use the term "deploy_queue", got:\n${result.stdout}`
  );

  console.log('Case 31 passed: an active deployed_dev block with deploy_contours=2 prints the advisory, worded "at deployed_dev" and never "deploy_queue"');

  cleanup(repoDir);
}

// Case 32 (T-749): same active-deployed_dev fixture as Case 31, but
// deploy_contours 0 and 1 — the advisory must be suppressed entirely, since
// neither contour has a prod-promotion step for it to describe.
{
  for (const contours of [0, 1]) {
    const repoDir = makeDeployedDevActiveFixtureRepo(contours);

    const result = runCloseSessionCli(repoDir, __dirname, ['--non-interactive']);

    assert.ok(
      !/awaiting prod promotion/.test(result.stdout),
      `Case 32 FAIL: deploy_contours=${contours} must suppress the advisory entirely, got:\n${result.stdout}`
    );

    cleanup(repoDir);
  }

  console.log('Case 32 passed: deploy_contours 0 and 1 both suppress the deployed_dev advisory entirely');
}

console.log('All T-749 assertions passed.');

// ---------------------------------------------------------------------------
// T-763 — the propose-only suite-receipt line in a CANONICAL fixture: one
// line in both modes, current / missing / stale, and never a write.
// ---------------------------------------------------------------------------

const suiteReceipt = require('./mavp-suite-receipt.js');

// makeFixtureRepo() plus a publish manifest whose every exclude key is
// tracked (canonical per isCanonicalRepo), CI's real workflow file (the
// staleness definition) and a .gitignore covering the receipt.
function makeCanonicalFixtureRepo() {
  const dir = makeFixtureRepo();
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'scripts', 'publish-manifest.json'),
    JSON.stringify({ ship: [], exclude: { 'BACKLOG.md': 'fixture state' } }, null, 2) + '\n'
  );
  fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), path.join(dir, '.github', 'workflows', 'ci.yml'));
  fs.writeFileSync(path.join(dir, '.gitignore'), '.mavp/\n');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'fixture: canonical manifest + ci workflow'], { cwd: dir });
  return dir;
}

function writeFixtureReceiptAtHead(dir) {
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  suiteReceipt.writeSuiteReceipt(dir, {
    commit,
    summaryLine: 'Summary: 1 passed, 0 failed (of 1 total)',
    suite: { total: 1, passed: 1, failed: 0 },
    standDowns: [],
  });
  return { commit, receiptPath: path.join(dir, suiteReceipt.RECEIPT_RELATIVE_PATH) };
}

// Case 33 (T-763): non-interactive, receipt written at the pre-close HEAD.
// The close-session commit touches only state artifacts, so the line must
// report the receipt as CURRENT (the whole point of using CI's paths-ignore
// definition) — and the receipt file must be byte-identical afterwards.
{
  const repoDir = makeCanonicalFixtureRepo();
  const { commit, receiptPath } = writeFixtureReceiptAtHead(repoDir);
  const receiptBefore = fs.readFileSync(receiptPath, 'utf8');

  const result = runCloseSessionCli(repoDir, __dirname, ['--non-interactive']);
  const headAfter = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();

  assert.notStrictEqual(headAfter, commit, `Case 33 FAIL: expected the close-session commit to move HEAD, got:\n${result.stdout}`);
  const lines = suiteReceiptLines(result.stdout);
  assert.strictEqual(lines.length, 1, `Case 33 FAIL: expected exactly one "Suite receipt:" line, got ${lines.length}:\n${result.stdout}`);
  assert.ok(
    lines[0].includes(`Suite receipt: current — recorded at ${commit.slice(0, 7)}; HEAD differs only in CI paths-ignore (state) paths`),
    `Case 33 FAIL: a state-only close commit must leave the receipt current, got: ${lines[0]}`
  );
  assert.strictEqual(fs.readFileSync(receiptPath, 'utf8'), receiptBefore, 'Case 33 FAIL: close-session must never rewrite the receipt');

  console.log('Case 33 passed: non-interactive close over a current receipt prints one "current" line — the state-only close commit does not stale it — and never rewrites the receipt');
  cleanup(repoDir);
}

// Case 34 (T-763): interactive, canonical, no receipt — one "missing" line
// naming the remedy, before the push prompt; nothing written, close completes.
{
  const repoDir = makeCanonicalFixtureRepo();
  const result = await runCloseSessionCliSequential(repoDir, __dirname, ['--interactive'], [
    { match: 'Next action [', answer: '' },
    { match: 'Run git push?', answer: 'n' },
  ]);

  const lines = suiteReceiptLines(result.stdout);
  assert.strictEqual(lines.length, 1, `Case 34 FAIL: expected exactly one "Suite receipt:" line (interactive), got ${lines.length}:\n${result.stdout}`);
  assert.ok(
    lines[0].includes(`Suite receipt: missing — run \`${suiteReceipt.REMEDY_COMMAND}\` (unfiltered) before \`git push\``),
    `Case 34 FAIL: expected the missing line with the remedy, got: ${lines[0]}`
  );
  assert.ok(
    result.stdout.indexOf('Suite receipt:') < result.stdout.indexOf('Run git push?'),
    `Case 34 FAIL: the receipt line must precede the push prompt, got:\n${result.stdout}`
  );
  assert.ok(!fs.existsSync(path.join(repoDir, '.mavp')), 'Case 34 FAIL: close-session must never create the receipt (or its directory)');
  assert.ok(/Session closed\./.test(result.stdout), `Case 34 FAIL: a missing receipt must never block the close, got:\n${result.stdout}`);

  console.log('Case 34 passed: interactive close with no receipt prints one "missing" line with the remedy before the push prompt, writes nothing and still closes');
  cleanup(repoDir);
}

// Case 35 (T-763): non-interactive, receipt followed by a scripts/ commit —
// one "stale" line naming the first offending path.
{
  const repoDir = makeCanonicalFixtureRepo();
  const { commit } = writeFixtureReceiptAtHead(repoDir);
  fs.writeFileSync(path.join(repoDir, 'scripts', 'extra.js'), "'use strict';\n");
  execFileSync('git', ['add', '-A'], { cwd: repoDir });
  execFileSync('git', ['commit', '-q', '-m', 'content: add a script'], { cwd: repoDir });

  const result = runCloseSessionCli(repoDir, __dirname, ['--non-interactive']);
  const lines = suiteReceiptLines(result.stdout);
  assert.strictEqual(lines.length, 1, `Case 35 FAIL: expected exactly one "Suite receipt:" line, got ${lines.length}:\n${result.stdout}`);
  assert.ok(
    lines[0].includes(`Suite receipt: stale (first offending path since ${commit.slice(0, 7)}: scripts/extra.js) — run \`${suiteReceipt.REMEDY_COMMAND}\``),
    `Case 35 FAIL: expected the stale line naming scripts/extra.js, got: ${lines[0]}`
  );

  console.log('Case 35 passed: non-interactive close after a content commit prints one "stale" line naming the first offending path and the remedy');
  cleanup(repoDir);
}

console.log('All T-763 assertions passed.');

// ---------------------------------------------------------------------------
// T-989 — the --close-session push prompt needs a real terminal.
// ---------------------------------------------------------------------------

// (1) The decision is one pure function, pinned by direct cases. The terminal
// case cannot be produced here (the suite has no pseudo-terminal), so it is
// pinned only through this function.
{
  const term = decidePushPrompt({ isTTY: true });
  assert.deepStrictEqual(term, { prompt: true, label: null, overrideInEffect: false, message: null },
    'T-989 case 1a FAIL: a terminal gives the unlabelled prompt');
  const termWithOverride = decidePushPrompt({ isTTY: true, override: '1' });
  assert.strictEqual(termWithOverride.prompt, true, 'T-989 case 1a FAIL: terminal + override still prompts');
  assert.strictEqual(termWithOverride.label, null, 'T-989 case 1a FAIL: a terminal answer is never labelled piped');
  assert.strictEqual(termWithOverride.overrideInEffect, false, 'T-989 case 1a FAIL: override is not "in effect" at a terminal');

  for (const isTTY of [false, undefined]) {
    for (const override of [undefined, '', '0', 'true', 'yes', ' 1']) {
      const d = decidePushPrompt({ isTTY, override });
      assert.strictEqual(d.prompt, false, `T-989 case 1b FAIL: isTTY=${isTTY} override=${JSON.stringify(override)} must not prompt`);
      assert.strictEqual(d.label, null, 'T-989 case 1b FAIL: no label without a prompt');
      assert.strictEqual(d.message, PUSH_PROMPT_TERMINAL_REQUIRED_MESSAGE, 'T-989 case 1b FAIL: the review-then-push-yourself message');
    }
  }
  assert.ok(PUSH_PROMPT_TERMINAL_REQUIRED_MESSAGE.includes('review the results above, then run `git push` yourself.'),
    'T-989 case 1b FAIL: the message must carry the same review-then-push-yourself sentence the non-interactive path prints');
  assert.deepStrictEqual(decidePushPrompt(), { prompt: false, label: null, overrideInEffect: false, message: PUSH_PROMPT_TERMINAL_REQUIRED_MESSAGE },
    'T-989 case 1b FAIL: no argument at all is "not a terminal, no override"');

  const piped = decidePushPrompt({ isTTY: false, override: '1' });
  assert.strictEqual(piped.prompt, true, 'T-989 case 1c FAIL: override gives the prompt');
  assert.strictEqual(piped.label, PIPED_PUSH_ANSWER_LABEL, 'T-989 case 1c FAIL: the answer is labelled');
  assert.strictEqual(piped.overrideInEffect, true, 'T-989 case 1c FAIL: override in effect');
  assert.ok(/piped input under test override/.test(piped.label), 'T-989 case 1c FAIL: label wording');
  console.log('T-989 case 1 passed: decidePushPrompt() — terminal prompts; piped without override does not; piped with override prompts with a labelled outcome');
}

// (2) Guard: piped stdin, no override, a delayed "y" -> no prompt, message,
// remote's main unchanged, session commit still made.
{
  const { dir, bareDir } = makePushGuardFixture();
  const fake = makeFakeValidatorDir(0);
  const remoteBefore = refOf(bareDir, 'main');
  const commitsBefore = headCommitCount(dir);
  const result = await runCloseSessionPiped(dir, fake, ['', 'y', ''], {});
  const remoteAfter = refOf(bareDir, 'main');
  const out = stripAnsi(result.stdout);

  assert.ok(!out.includes('Run git push?'), `T-989 case 2 FAIL: no push prompt may be printed, got:\n${out}`);
  assert.ok(out.includes('review the results above, then run `git push` yourself.'), `T-989 case 2 FAIL: expected the review-then-push-yourself message, got:\n${out}`);
  assert.ok(!/✓ Pushed/.test(out), `T-989 case 2 FAIL: nothing may be pushed, got:\n${out}`);
  assert.strictEqual(remoteAfter, remoteBefore, `T-989 case 2 FAIL: remote main moved ${remoteBefore} -> ${remoteAfter}`);
  assert.strictEqual(headCommitCount(dir), commitsBefore + 1, 'T-989 case 2 FAIL: the session commit must still be made');
  assert.notStrictEqual(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim(), remoteAfter, 'T-989 case 2 FAIL: the session commit must be local only');
  console.log(`T-989 case 2 passed: piped stdin, no override — no prompt, message printed, remote main before=${remoteBefore} after=${remoteAfter}, session commit made`);
  cleanup(dir, bareDir, fake);
}

// (4a) Override + delayed "y": prompt shown, push happens, success line is
// labelled, no plain Pushed line, one override notice.
{
  const { dir, bareDir } = makePushGuardFixture();
  const fake = makeFakeValidatorDir(0);
  const remoteBefore = refOf(bareDir, 'main');
  const result = await runCloseSessionPiped(dir, fake, ['', 'y'], { [PIPED_TERMINAL_OVERRIDE_ENV]: '1' });
  const remoteAfter = refOf(bareDir, 'main');
  const lines = stripAnsi(result.stdout).split('\n');

  assert.ok(lines.some((l) => l.includes('Run git push? [Y/n]:')), `T-989 case 4a FAIL: expected the prompt, got:\n${result.stdout}`);
  assert.notStrictEqual(remoteAfter, remoteBefore, 'T-989 case 4a FAIL: a delayed y must push under the override');
  assert.strictEqual(remoteAfter, execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim(), 'T-989 case 4a FAIL: remote main must equal the session commit');
  const success = lines.filter((l) => l.includes('Pushed'));
  assert.strictEqual(success.length, 1, `T-989 case 4a FAIL: expected exactly one success line, got ${JSON.stringify(success)}`);
  assert.ok(success[0].includes('answer was piped input under test override'), `T-989 case 4a FAIL: success line must say the answer was piped input under the test override, got: ${success[0]}`);
  assert.ok(!lines.some((l) => l.trim() === '✓ Pushed'), 'T-989 case 4a FAIL: a plain Pushed line must not appear');
  const notices = lines.filter((l) => l.includes(PIPED_TERMINAL_OVERRIDE_ENV));
  assert.strictEqual(notices.length, 1, `T-989 case 4a FAIL: exactly one line must say the override is in effect, got ${notices.length}`);
  console.log(`T-989 case 4a passed: override + y — prompt shown, remote main ${remoteBefore} -> ${remoteAfter}, success line "${success[0].trim()}"`);
  cleanup(dir, bareDir, fake);
}

// (4b) Override + delayed "n": prompt shown, nothing pushed.
{
  const { dir, bareDir } = makePushGuardFixture();
  const fake = makeFakeValidatorDir(0);
  const remoteBefore = refOf(bareDir, 'main');
  const result = await runCloseSessionPiped(dir, fake, ['', 'n'], { [PIPED_TERMINAL_OVERRIDE_ENV]: '1' });
  const remoteAfter = refOf(bareDir, 'main');
  const out = stripAnsi(result.stdout);
  assert.ok(out.includes('Run git push? [Y/n]:'), `T-989 case 4b FAIL: expected the prompt, got:\n${out}`);
  assert.strictEqual(remoteAfter, remoteBefore, `T-989 case 4b FAIL: n must not push (${remoteBefore} -> ${remoteAfter})`);
  assert.ok(out.includes('Push skipped'), `T-989 case 4b FAIL: expected the skip line, got:\n${out}`);
  assert.ok(!/✓ Pushed/.test(out), 'T-989 case 4b FAIL: no Pushed line on n');
  console.log(`T-989 case 4b passed: override + n — remote main unchanged (${remoteAfter})`);
  cleanup(dir, bareDir, fake);
}

console.log('All T-989 assertions passed.');

// ---------------------------------------------------------------------------
// T-990 — the non-interactive path never pushes: --push stays accepted, is
// ignored with one message, under every declared permission mode and with none.
// ---------------------------------------------------------------------------

function writeFixtureMode(dir, mode) {
  if (mode === undefined) return;
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: mode } }));
}

// (1) Each declared mode and none: remote main before == after, the message
// prints, the session commit is still made, the exit code equals the same run
// without the flag.
{
  for (const mode of [undefined, 'default', 'acceptEdits', 'dontAsk', 'bypassPermissions']) {
    const label = `T-990 case 1 (${mode === undefined ? 'no mode declared' : mode})`;
    const fake = makeFakeValidatorDir(0);

    const flagged = makePushGuardFixture();
    writeFixtureMode(flagged.dir, mode);
    const before = refOf(flagged.bareDir, 'main');
    const commitsBefore = headCommitCount(flagged.dir);
    const withFlag = runCloseSessionCli(flagged.dir, fake, ['--non-interactive', '--push']);
    const after = refOf(flagged.bareDir, 'main');
    const out = stripAnsi(withFlag.stdout);

    const plain = makePushGuardFixture();
    writeFixtureMode(plain.dir, mode);
    const withoutFlag = runCloseSessionCli(plain.dir, fake, ['--non-interactive']);

    assert.strictEqual(after, before, `${label} FAIL: remote main moved ${before} -> ${after}`);
    assert.ok(out.includes(NON_INTERACTIVE_PUSH_IGNORED_MESSAGE), `${label} FAIL: expected the ignored-flag message, got:\n${out}`);
    assert.ok(out.includes('--push is ignored') && out.includes('run `git push` yourself') && out.includes('results table'),
      `${label} FAIL: the message must say the flag is ignored and that the operator runs git push after reviewing the results table`);
    assert.ok(!/bypassPermissions|acceptEdits|dontAsk|permission mode/i.test(NON_INTERACTIVE_PUSH_IGNORED_MESSAGE), `${label} FAIL: the message must not name a permission mode`);
    assert.ok(!/Pushed/.test(out) && !out.includes('push suppressed under'), `${label} FAIL: no Pushed line and no per-mode suppression line, got:\n${out}`);
    assert.strictEqual(headCommitCount(flagged.dir), commitsBefore + 1, `${label} FAIL: the session commit must still be made`);
    assert.notStrictEqual(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: flagged.dir, encoding: 'utf8' }).trim(), after, `${label} FAIL: the session commit must be local only`);
    assert.strictEqual(withFlag.status, withoutFlag.status, `${label} FAIL: exit ${withFlag.status} with the flag vs ${withoutFlag.status} without`);
    console.log(`${label} passed: remote main before=${before} after=${after}, message printed, session commit made, exit ${withFlag.status} == ${withoutFlag.status} without the flag`);
    cleanup(flagged.dir, flagged.bareDir, plain.dir, plain.bareDir, fake);
  }
}

// (2) Without --push the existing reminder prints, unchanged, and the
// ignored-flag message does not.
{
  const { dir, bareDir } = makePushGuardFixture();
  const fake = makeFakeValidatorDir(0);
  const before = refOf(bareDir, 'main');
  const result = runCloseSessionCli(dir, fake, ['--non-interactive']);
  const out = stripAnsi(result.stdout);
  assert.ok(out.includes('All tasks merged — run `git push` to publish this session'), `T-990 case 2 FAIL: expected the existing reminder, got:\n${out}`);
  assert.ok(!out.includes('--push is ignored'), 'T-990 case 2 FAIL: without the flag there is nothing to ignore');
  assert.ok(!/✓ Pushed/.test(out), 'T-990 case 2 FAIL: no Pushed line');
  assert.strictEqual(refOf(bareDir, 'main'), before, 'T-990 case 2 FAIL: remote main must not move');
  console.log('T-990 case 2 passed: the non-interactive run without --push prints its existing reminder unchanged');
  cleanup(dir, bareDir, fake);
}

// (3) Structural: the non-interactive function can reach neither the push
// call, the Pushed line, nor a permission-mode lookup.
{
  const src = fs.readFileSync(CLOSE_SESSION_SCRIPT, 'utf8');
  const startIdx = src.indexOf('async function runNonInteractive(');
  const endIdx = src.indexOf('async function runInteractive(');
  assert.ok(startIdx !== -1 && endIdx > startIdx, 'T-990 case 3 FAIL: could not locate runNonInteractive()..runInteractive()');
  const body = src.slice(startIdx, endIdx);
  for (const needle of ['tryGitPush', 'Pushed', 'resolvePermissionMode', 'readPermissionMode', 'readPersistedPermissionMode', 'bypassPermissions', "'push'"]) {
    assert.ok(!body.includes(needle), `T-990 case 3 FAIL: the non-interactive path must not contain "${needle}"`);
  }
  assert.ok(!/exec(File)?(Sync)?\([^)]*push/.test(body), 'T-990 case 3 FAIL: no exec call naming push may appear on the non-interactive path');
  assert.ok(body.includes('NON_INTERACTIVE_PUSH_IGNORED_MESSAGE'), 'T-990 case 3 FAIL: the ignored-flag message must be printed from this path');
  console.log('T-990 case 3 passed: runNonInteractive() holds no push call, no Pushed line and no permission-mode lookup');
}

console.log('All T-990 assertions passed.');

}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
