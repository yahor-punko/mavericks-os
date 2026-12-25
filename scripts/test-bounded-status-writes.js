'use strict';
// Regression test: T-609 — migrate --update-status and --merge-task writes
// to the bounded task-block helpers (locateTaskBlock/updateTaskField, T-606).
//
// Covers the acceptance criteria verbatim:
//   1. --update-status on a block lacking Status inserts Status into the
//      TARGET block rather than rewriting the next block's (Group A).
//   2. --update-status refuses (no write) on a duplicate heading rather than
//      silently degrading to a first-match write (Group B).
//   3. --update-status on a no-op status change prints a qualified "no
//      change" message, not an unqualified success line, and does not
//      rewrite the file (Group C).
//   4. --merge-task's qa_passed -> merged promotion: given a target block
//      whose TASK_STATUS.md entry lacks an Evidence line, sitting ABOVE an
//      archived task that already has one, the promotion writes merged
//      status + new evidence into the TARGET block only — the archived
//      block is byte-identical afterward (Group D — the defect this task
//      exists to close).
//   5. --merge-task refuses (no write) when the chosen task's heading is
//      duplicated in BACKLOG.md (Group E).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { spawnSync, spawn } = require('node:child_process');

const SCRIPTS_DIR = __dirname;
const UPDATE_STATUS_PATH = path.join(SCRIPTS_DIR, 'mavp-operator-update-status.js');
const SET_STATUS_PATH = path.join(SCRIPTS_DIR, 'mavp-operator-set-status.js');
const RESCOPE_TASK_PATH = path.join(SCRIPTS_DIR, 'mavp-operator-rescope-task.js');
const MERGE_TASK_PATH = path.join(SCRIPTS_DIR, 'mavp-operator-merge-task.js');
const NODE_BIN = process.execPath;

function readUtf8(p) { return fs.readFileSync(p, 'utf8'); }
function writeUtf8(p, c) { fs.writeFileSync(p, c, 'utf8'); }

function runUpdateStatus(args, cwd) {
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: cwd };
  const result = spawnSync(NODE_BIN, [UPDATE_STATUS_PATH, ...args], { cwd, env, encoding: 'utf8' });
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

function runScript(script, args, cwd) {
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: cwd };
  const result = spawnSync(NODE_BIN, [script, ...args], { cwd, env, encoding: 'utf8' });
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

/**
 * Drive the interactive --merge-task CLI for real: a plain piped `input:`
 * string to spawnSync is unreliable here because Node's readline `.question()`
 * only captures the NEXT 'line' event after being (re-)armed — if multiple
 * answer lines land in the stream before the following question is asked,
 * the extra lines are silently dropped and the prompt stalls forever
 * (verified locally). Instead, use `spawn()` and write each answer only
 * once its corresponding prompt text has actually appeared in stdout so
 * far, mirroring a real interactive session.
 */
function runMergeTask(cwd, answers) {
  return new Promise((resolve) => {
    const env = { ...process.env, MAVERICKS_PROJECT_ROOT: cwd, MAVERICKS_SCRIPTS: SCRIPTS_DIR };
    const child = spawn(NODE_BIN, [MERGE_TASK_PATH], { cwd, env });
    const markers = ['Task ID to merge', "Commit hash (or 'none')", 'Evidence summary'];
    let output = '';
    let sent = 0;
    function maybeAnswer() {
      while (sent < answers.length && sent < markers.length && output.includes(markers[sent])) {
        child.stdin.write(`${answers[sent]}\n`);
        sent++;
      }
    }
    child.stdout.on('data', (d) => { output += d.toString(); maybeAnswer(); });
    child.stderr.on('data', (d) => { output += d.toString(); });
    child.on('close', (code) => resolve({ status: code, output }));
    child.on('error', (err) => resolve({ status: -1, output: `${output}\nSPAWN ERROR: ${err.message}` }));
  });
}

// ---------------------------------------------------------------------------
// Group A — --update-status inserts a missing Status field into the TARGET
// block only; a neighboring block that already has Status is untouched.
// ---------------------------------------------------------------------------
{
  const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't609-a-'));
  writeUtf8(path.join(DIR, 'BACKLOG.md'), `# BACKLOG

## Active Wave

### T-950 — Fixture target (no Status field)
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime

### T-951 — Fixture neighbor (has Status field)
- **Status:** in_progress
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime
`);
  writeUtf8(path.join(DIR, 'TASK_STATUS.md'), `# TASK_STATUS

## Active tasks

### T-950 — Fixture target (no Status field)
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** —

### T-951 — Fixture neighbor (has Status field)
- **Status:** in_progress
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** —
`);

  const before951Backlog = readUtf8(path.join(DIR, 'BACKLOG.md')).match(/### T-951[\s\S]*/)[0];
  const before951TaskStatus = readUtf8(path.join(DIR, 'TASK_STATUS.md')).match(/### T-951[\s\S]*/)[0];

  const { output } = runUpdateStatus(['T-950', 'dev_done'], DIR);

  const backlogAfter = readUtf8(path.join(DIR, 'BACKLOG.md'));
  const taskStatusAfter = readUtf8(path.join(DIR, 'TASK_STATUS.md'));

  assert.ok(
    /### T-950 — Fixture target \(no Status field\)\n- \*\*Status:\*\* dev_done/.test(backlogAfter),
    `Group A FAIL: expected Status inserted right after T-950's heading in BACKLOG.md, got:\n${backlogAfter}`
  );
  assert.ok(
    /### T-950 — Fixture target \(no Status field\)\n- \*\*Status:\*\* dev_done/.test(taskStatusAfter),
    `Group A FAIL: expected Status inserted right after T-950's heading in TASK_STATUS.md, got:\n${taskStatusAfter}`
  );

  const after951Backlog = backlogAfter.match(/### T-951[\s\S]*/)[0];
  const after951TaskStatus = taskStatusAfter.match(/### T-951[\s\S]*/)[0];
  assert.strictEqual(after951Backlog, before951Backlog, `Group A FAIL: T-951's BACKLOG.md block must be byte-identical after T-950's update, output:\n${output}`);
  assert.strictEqual(after951TaskStatus, before951TaskStatus, `Group A FAIL: T-951's TASK_STATUS.md block must be byte-identical after T-950's update, output:\n${output}`);
  assert.ok(!/T-951.*Status set to/.test(output), `Group A FAIL: output must not claim T-951 was touched:\n${output}`);

  console.log('Group A passed: --update-status inserts a missing Status field into the target block only; neighbor block byte-identical');
  fs.rmSync(DIR, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Group B — --update-status refuses (no write) on a duplicate heading.
// ---------------------------------------------------------------------------
{
  const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't609-b-'));
  const backlogContent = `# BACKLOG

## Active Wave

### T-960 — Fixture duplicate A
- **Status:** in_progress
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime

### T-960 — Fixture duplicate B
- **Status:** in_progress
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime
`;
  writeUtf8(path.join(DIR, 'BACKLOG.md'), backlogContent);
  writeUtf8(path.join(DIR, 'TASK_STATUS.md'), `# TASK_STATUS

## Active tasks

### T-960 — Fixture duplicate A
- **Status:** in_progress
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** —
`);

  const { status, output } = runUpdateStatus(['T-960', 'dev_done'], DIR);

  assert.notStrictEqual(status, 0, `Group B FAIL: expected non-zero exit on duplicate heading, got 0. Output:\n${output}`);
  assert.ok(/duplicate/i.test(output), `Group B FAIL: expected a duplicate-heading error message, got:\n${output}`);
  assert.strictEqual(readUtf8(path.join(DIR, 'BACKLOG.md')), backlogContent, 'Group B FAIL: BACKLOG.md must be byte-identical (no write) when the heading is duplicated');

  console.log('Group B passed: --update-status refuses to write on a duplicate heading (no silent first-match write)');
  fs.rmSync(DIR, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Group C — a no-op status change (already at the target value) does not
// print an unqualified success line, and does not rewrite the file.
// ---------------------------------------------------------------------------
{
  const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't609-c-'));
  writeUtf8(path.join(DIR, 'BACKLOG.md'), `# BACKLOG

## Active Wave

### T-965 — Fixture already-at-target
- **Status:** in_progress
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime
`);
  writeUtf8(path.join(DIR, 'TASK_STATUS.md'), `# TASK_STATUS

## Active tasks

### T-965 — Fixture already-at-target
- **Status:** in_progress
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** —
`);

  const backlogBefore = readUtf8(path.join(DIR, 'BACKLOG.md'));
  const taskStatusBefore = readUtf8(path.join(DIR, 'TASK_STATUS.md'));

  const { output } = runUpdateStatus(['T-965', 'in_progress'], DIR);

  assert.ok(!/Status set to/.test(output), `Group C FAIL: expected no unqualified "Status set to" success line for a no-op change, got:\n${output}`);
  assert.ok(/no change/i.test(output), `Group C FAIL: expected a qualified "no change" message, got:\n${output}`);
  assert.strictEqual(readUtf8(path.join(DIR, 'BACKLOG.md')), backlogBefore, 'Group C FAIL: BACKLOG.md must not be rewritten on a no-op status change');
  assert.strictEqual(readUtf8(path.join(DIR, 'TASK_STATUS.md')), taskStatusBefore, 'Group C FAIL: TASK_STATUS.md must not be rewritten on a no-op status change');

  console.log('Group C passed: a no-op status change prints a qualified message and does not rewrite either file');
  fs.rmSync(DIR, { recursive: true, force: true });
}

async function runGroupsDE() {
// ---------------------------------------------------------------------------
// Group D — --merge-task's qa_passed -> merged promotion: the target's
// TASK_STATUS.md entry lacks an Evidence line and sits ABOVE an archived
// task that already has one. The promotion must write merged status + new
// evidence into the TARGET block only; the archived block stays
// byte-identical (T-609's headline defect).
// ---------------------------------------------------------------------------
{
  const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't609-d-'));
  writeUtf8(path.join(DIR, 'BACKLOG.md'), `# BACKLOG

## Active Wave

### T-970 — Fixture qa_passed target
- **Status:** qa_passed
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime
`);
  const archivedBlock = `### T-800 — Fixture archived task
- **Status:** merged
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** qa
- **Evidence:** archived evidence text, nothing to do with this run
`;
  writeUtf8(path.join(DIR, 'TASK_STATUS.md'), `# TASK_STATUS

## Active tasks

### T-970 — Fixture qa_passed target
- **Status:** qa_passed
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** qa

## Recently completed tasks

${archivedBlock}`);

  // T-945: answering 'none' with a summary that holds no accepted field is now
  // refused, so the run supplies a commit hash; the evidence assertion below
  // keeps checking the new text and now also the commit field in front of it.
  const { output } = await runMergeTask(DIR, ['T-970', 'abc1234', 'verified new evidence text for T-970']);

  const backlogAfter = readUtf8(path.join(DIR, 'BACKLOG.md'));
  const taskStatusAfter = readUtf8(path.join(DIR, 'TASK_STATUS.md'));

  assert.ok(/### T-970[\s\S]*?- \*\*Status:\*\* merged/.test(backlogAfter), `Group D FAIL: expected T-970's BACKLOG.md Status -> merged, got:\n${backlogAfter}`);
  assert.ok(
    /### T-970[\s\S]*?- \*\*Evidence:\*\* commit: abc1234 — verified new evidence text for T-970/.test(taskStatusAfter),
    `Group D FAIL: expected T-970's TASK_STATUS.md entry to gain the new Evidence line, got:\n${taskStatusAfter}`
  );
  assert.ok(
    taskStatusAfter.includes(archivedBlock),
    `Group D FAIL: T-800's archived block must be byte-identical (still containing its original evidence) — the defect this task closes. Output:\n${output}\nFile:\n${taskStatusAfter}`
  );

  console.log('Group D passed: qa_passed -> merged promotion writes into the target block only; archived block byte-identical');
  fs.rmSync(DIR, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Group E — --merge-task refuses (no write) when the chosen task's heading
// is duplicated in BACKLOG.md.
// ---------------------------------------------------------------------------
{
  const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't609-e-'));
  const backlogContent = `# BACKLOG

## Active Wave

### T-975 — Fixture duplicate qa_passed A
- **Status:** qa_passed
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime

### T-975 — Fixture duplicate qa_passed B
- **Status:** qa_passed
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** runtime
`;
  writeUtf8(path.join(DIR, 'BACKLOG.md'), backlogContent);
  const taskStatusContent = `# TASK_STATUS

## Active tasks

### T-975 — Fixture duplicate qa_passed A
- **Status:** qa_passed
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** qa
`;
  writeUtf8(path.join(DIR, 'TASK_STATUS.md'), taskStatusContent);

  const { status, output } = await runMergeTask(DIR, ['T-975', 'none', 'evidence text that must never be written']);

  assert.notStrictEqual(status, 0, `Group E FAIL: expected non-zero exit on duplicate heading, got 0. Output:\n${output}`);
  assert.ok(/duplicate/i.test(output), `Group E FAIL: expected a duplicate-heading error message, got:\n${output}`);
  assert.strictEqual(readUtf8(path.join(DIR, 'BACKLOG.md')), backlogContent, 'Group E FAIL: BACKLOG.md must be byte-identical (no write) when the heading is duplicated');
  assert.strictEqual(readUtf8(path.join(DIR, 'TASK_STATUS.md')), taskStatusContent, 'Group E FAIL: TASK_STATUS.md must be byte-identical (no write) when the heading is duplicated');

  console.log('Group E passed: --merge-task refuses to write on a duplicate BACKLOG.md heading (no silent first-match write)');
  fs.rmSync(DIR, { recursive: true, force: true });
}
}

// ---------------------------------------------------------------------------
// T-1111 — a move from a closed status to an open one is refused for a task that
// sits outside the active sections: it would stay where nobody sees it.
// ---------------------------------------------------------------------------
function block(id, status, title) {
  return `### ${id} — ${title || 'Fixture task'}
- **Status:** ${status}
- **Owner role:** developer
- **Repo:** mavericks
- **Verification type:** artifact
- **Evidence:** artifact: fixture.md
`;
}

/** A fixture from [heading, blocks] pairs, one list per artifact. */
function sectionFixture(backlogSections, statusSections) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1111-'));
  const render = (title, sections) => `# ${title}\n\n` + sections.map(([heading, blocks]) => `${heading}\n\n${blocks.join('\n')}`).join('\n');
  writeUtf8(path.join(dir, 'BACKLOG.md'), render('BACKLOG', backlogSections));
  writeUtf8(path.join(dir, 'TASK_STATUS.md'), render('TASK_STATUS', statusSections));
  return dir;
}

function readBoth(dir) {
  return [readUtf8(path.join(dir, 'BACKLOG.md')), readUtf8(path.join(dir, 'TASK_STATUS.md'))];
}

/** A task deferred with the documented command, from the active sections. */
function rescopeDeferredFixture() {
  const dir = sectionFixture(
    [['## Active Wave', [block('T-100', 'planned')]]],
    [['## Active tasks', [block('T-100', 'planned')]]]
  );
  const r = runScript(RESCOPE_TASK_PATH, ['T-100', '--status', 'deferred'], dir);
  assert.notStrictEqual(r.status, 1, `T-1111 setup FAIL: --rescope-task refused:\n${r.output}`);
  return dir;
}

/** The same state built by hand: an archived wave heading and Deferred tasks. */
function handArchivedFixture(status = 'deferred') {
  return sectionFixture(
    [['## Active Wave', []], ['## Wave 3 — Archived', [block('T-100', status)]]],
    [['## Active tasks', []], ['## Deferred tasks', [block('T-100', status)]]]
  );
}

function runStrandedGroups() {
  const failures = [];
  const commands = { '--set-status': SET_STATUS_PATH, '--update-status': UPDATE_STATUS_PATH };
  const fixtures = { 'deferred with --rescope-task': rescopeDeferredFixture, 'archived by hand': handArchivedFixture };
  for (const [command, script] of Object.entries(commands)) {
    for (const [label, build] of Object.entries(fixtures)) {
      const dir = build();
      const before = readBoth(dir);
      const r = runScript(script, ['T-100', 'planned'], dir);
      const after = readBoth(dir);
      const headingAbove = (md) => md.slice(0, md.indexOf('### T-100')).match(/^## .*$/gm).pop();
      console.log(`T-1111 ${command} planned (${label}) exit=${r.status}; BACKLOG under "${headingAbove(after[0])}", TASK_STATUS under "${headingAbove(after[1])}"\n${r.output}`);
      try {
        assert.strictEqual(r.status, 1, 'exit 1');
        assert.deepStrictEqual(after, before, 'both files byte-identical');
        const [heading, file] = label === 'archived by hand' ? ['## Wave 3 — Archived', 'BACKLOG.md'] : ['## Deferred Tasks', 'BACKLOG.md'];
        const line = `REFUSED: T-100 is deferred and sits under "${heading}" in ${file} and "## Deferred tasks" in TASK_STATUS.md, outside the active sections; nothing was written. Reopen it with: ./scripts/mavp-operator --rescope-task T-100 --status planned`;
        assert.strictEqual(refusedLines(r.output).join('\n'), line, 'the refusal line');
        assert.ok(!/Validator/.test(r.output), 'the validator is not run');
      } catch (err) {
        failures.push(`${command} (${label}): ${err.message.split('\n')[0]}`);
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  assert.deepStrictEqual(failures, [], `T-1111 FAIL:\n${failures.join('\n')}`);
  console.log('Group F passed: --set-status and --update-status refuse to reopen a task outside the active sections');
}

function refusedLines(output) {
  return output.replace(/\x1b\[\d+m/g, '').split('\n').filter((l) => l.startsWith('REFUSED:'));
}

function expectRefused(label, dir, script, args, expected) {
  const before = readBoth(dir);
  const r = runScript(script, args, dir);
  console.log(`T-1111 refused (${label}) exit=${r.status}\n${refusedLines(r.output).join('\n')}`);
  assert.strictEqual(r.status, 1, `T-1111 FAIL (${label}): exit 1, got ${r.status}:\n${r.output}`);
  assert.deepStrictEqual(readBoth(dir), before, `T-1111 FAIL (${label}): both files byte-identical`);
  assert.deepStrictEqual(refusedLines(r.output), expected, `T-1111 FAIL (${label}): the refusal lines`);
  assert.ok(!/Validator/.test(r.output), `T-1111 FAIL (${label}): the validator is not run`);
  fs.rmSync(dir, { recursive: true, force: true });
}

function expectMoved(label, dir, script, args, exit = 0) {
  const r = runScript(script, args, dir);
  const [id, target] = args;
  console.log(`T-1111 not refused (${label}) exit=${r.status}`);
  assert.strictEqual(r.status, exit, `T-1111 FAIL (${label}): exit ${exit}, got ${r.status}:\n${r.output}`);
  assert.deepStrictEqual(refusedLines(r.output), [], `T-1111 FAIL (${label}): no refusal line`);
  const backlog = readUtf8(path.join(dir, 'BACKLOG.md'));
  assert.ok(backlog.includes(block(id, target)), `T-1111 FAIL (${label}): ${id} is ${target} in BACKLOG.md:\n${backlog}`);
  fs.rmSync(dir, { recursive: true, force: true });
}

function refusalLine(id, status, where, target) {
  return `REFUSED: ${id} is ${status} and sits under ${where}, outside the active sections; nothing was written. Reopen it with: ./scripts/mavp-operator --rescope-task ${id} --status ${target}`;
}

/** A batch: T-100 and T-101 stranded in different ways, T-200 planned and active. */
function batchFixture() {
  return sectionFixture(
    [
      ['## Active Wave', [block('T-200', 'planned'), block('T-101', 'deprecated')]],
      ['## Wave 3 — Archived \u202e', [block('T-100', 'merged')]],
    ],
    [
      ['## Active tasks', [block('T-200', 'planned'), block('T-100', 'merged')]],
      ['## Recently completed tasks', [block('T-101', 'deprecated')]],
    ]
  );
}

function runReopenInputs() {
  const archived = '"## Wave 3 — Archived \\u202e" in BACKLOG.md';
  const completed = '"## Recently completed tasks" in TASK_STATUS.md';

  expectRefused('a batch with one stranded task and one planned task', batchFixture(), SET_STATUS_PATH,
    ['T-100,T-200', 'in_progress'], [refusalLine('T-100', 'merged', archived, 'in_progress')]);
  // Only the entry is outside for T-101; only the block is outside for T-100.
  expectRefused('every stranded task of a batch is listed once', batchFixture(), SET_STATUS_PATH,
    ['T-100,T-101,T-100,T-200', 'qa_passed'],
    [refusalLine('T-100', 'merged', archived, 'qa_passed'), refusalLine('T-101', 'deprecated', completed, 'qa_passed')]);
  expectRefused('--from that matches', batchFixture(), SET_STATUS_PATH,
    ['T-101', 'planned', '--from', 'deprecated'], [refusalLine('T-101', 'deprecated', completed, 'planned')]);
  // A task --from skips is not counted: the other one moves.
  expectMoved('--from skips the stranded task', batchFixture(), SET_STATUS_PATH, ['T-200', 'in_progress', '--from', 'planned']);
  {
    const dir = batchFixture();
    const r = runScript(SET_STATUS_PATH, ['T-200,T-100', 'in_progress', '--from', 'planned'], dir);
    assert.strictEqual(r.status, 0, `T-1111 FAIL (--from in a batch): exit 0:\n${r.output}`);
    assert.deepStrictEqual(refusedLines(r.output), []);
    assert.ok(readUtf8(path.join(dir, 'BACKLOG.md')).includes(block('T-200', 'in_progress')));
    assert.ok(readUtf8(path.join(dir, 'BACKLOG.md')).includes(block('T-100', 'merged')));
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const commands = { '--set-status': SET_STATUS_PATH, '--update-status': UPDATE_STATUS_PATH };
  // One block for T-100 under the two given headings; the active sections always exist.
  const active = (backlogHeading, statusHeading, status) => sectionFixture(
    [...(backlogHeading.startsWith('## Active Wave') ? [] : [['## Active Wave', []]]), [backlogHeading, [block('T-100', status)]]],
    [...(statusHeading === '## Active tasks' ? [] : [['## Active tasks', []]]), [statusHeading, [block('T-100', status)]]]
  );
  const inActive = (status) => active('## Active Wave — Wave 4', '## Active tasks', status);
  for (const [command, script] of Object.entries(commands)) {
    expectMoved(`${command}: deferred, still in the active sections`, inActive('deferred'), script, ['T-100', 'planned']);
    expectMoved(`${command}: merged under an archived wave, to deployed_dev`, active('## Wave 3 — Archived', '## Recently completed tasks', 'merged'), script, ['T-100', 'deployed_dev']);
    expectMoved(`${command}: in_progress under parked headings`, active('## Wave 3 — Parked', '## Parked tasks (Wave 3)', 'in_progress'), script, ['T-100', 'planned']);
    // A parked section counts as active even for a closed task.
    expectMoved(`${command}: deferred under parked headings`, active('## Wave 3 — Parked', '## Parked tasks (Wave 3)', 'deferred'), script, ['T-100', 'planned']);
    // An open status outside the active sections is not a reopen.
    expectMoved(`${command}: in_progress under an archived wave`, active('## Wave 3 — Archived', '## Recently completed tasks', 'in_progress'), script, ['T-100', 'planned']);
    expectMoved(`${command}: planned, in the Active Wave`, inActive('planned'), script, ['T-100', 'in_progress']);
    // The validator reports the missing entry as repair required after the write.
    expectMoved(`${command}: no TASK_STATUS.md entry`, sectionFixture([['## Active Wave', [block('T-100', 'deferred')]]], [['## Active tasks', []]]), script, ['T-100', 'planned'], command === '--set-status' ? 2 : 1);
  }
  // --set-status alone accepts deferred and deprecated.
  expectMoved('deferred under Deferred Tasks, to deprecated', handArchivedFixture(), SET_STATUS_PATH, ['T-100', 'deprecated']);
  console.log('Group G passed: the refusal counts each task once, honours --from and leaves the other moves as they were');
}

/**
 * A closed status with a capital letter or trailing text is read by its leading
 * word in lower case, so it is refused like the plain spelling.
 */
function runSpelledStatusInputs() {
  const where = '"## Wave 3 — Archived" in BACKLOG.md and "## Deferred tasks" in TASK_STATUS.md';
  const closed = [['deferred (until wave 3)', 'deferred'], ['Deferred', 'deferred'], ['merged \u2713', 'merged']];
  const open = ['in_progress (was deferred)', 'Planned (deferred until wave 3)'];
  const failures = [];
  const commands = { '--set-status': SET_STATUS_PATH, '--update-status': UPDATE_STATUS_PATH };
  for (const [command, script] of Object.entries(commands)) {
    for (const [spelled, word] of closed) {
      try {
        expectRefused(`${command}: status written "${spelled}"`, handArchivedFixture(spelled), script,
          ['T-100', 'planned'], [refusalLine('T-100', word, where, 'planned')]);
      } catch (err) {
        failures.push(`${command} "${spelled}": ${err.message.split('\n')[0]}`);
      }
    }
    for (const spelled of open) {
      try {
        expectMoved(`${command}: open status written "${spelled}"`, handArchivedFixture(spelled), script, ['T-100', 'in_progress']);
      } catch (err) {
        failures.push(`${command} "${spelled}": ${err.message.split('\n')[0]}`);
      }
    }
  }
  assert.deepStrictEqual(failures, [], `T-1111 FAIL:\n${failures.join('\n')}`);
  console.log('Group H passed: the refusal reads a closed status by its leading word in lower case');
}

runGroupsDE().then(() => {
  runStrandedGroups();
  runReopenInputs();
  runSpelledStatusInputs();
}).then(() => {
  console.log('\nAll T-609 assertions passed.');
}).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
