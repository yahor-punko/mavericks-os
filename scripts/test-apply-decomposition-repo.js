'use strict';
// Regression test: T-437 — apply-decomposition per-task repo field + full
// TASK_STATUS stub via the shared lib builder.
//
// Covers the acceptance criteria verbatim:
//   1. A block where task A has "repo: repo-a" and task B has
//      "repo: repo-a, repo-b" produces "- **Repo:** repo-a" on A and
//      "- **Repos:** repo-a, repo-b" on B in BACKLOG.md.
//   2. A task with no repo: gets no Repo line.
//   3. A --repo <name> CLI flag supplies the batch default for tasks
//      without their own repo: (and per-task repo: overrides it).
//   4. TASK_STATUS stubs come from the shared lib buildTaskStatusEntry and
//      contain Status, Owner role, Verification type, Last verified by, and
//      Evidence lines.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const {
  APPLY_VERIFICATION_TYPES,
  parseTaskBlock,
  buildBacklogEntry,
  buildTaskStatusEntry,
  resolveRepoLine,
  parseCliArgs,
  applyDecompositionFromString,
} = require('./mavp-operator-apply-decomposition.js');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't437-apply-decomposition-repo-'));

const BACKLOG_FIXTURE = `# Backlog

## Active Wave

`;

const TASK_STATUS_FIXTURE = `# Task Status

## Active tasks

`;

const PROCESS_STATE_FIXTURE = {
  initiative: 'fixture',
  stage: 'execution',
  wave: 1,
  wave_status: 'execution',
  active_slices: [],
  next_action: 'noop',
  blocker: null,
  stage_owner: 'main_agent',
  last_task_id: 900,
  last_updated: '2026-01-01',
};

function makeFixtureRoot(name) {
  const root = path.join(TMP_DIR, name);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'BACKLOG.md'), BACKLOG_FIXTURE, 'utf8');
  fs.writeFileSync(path.join(root, 'TASK_STATUS.md'), TASK_STATUS_FIXTURE, 'utf8');
  fs.writeFileSync(path.join(root, 'PROCESS_STATE.json'), JSON.stringify(PROCESS_STATE_FIXTURE, null, 2) + '\n', 'utf8');
  return root;
}

// ---------------------------------------------------------------------------
// Test 1: parseTaskBlock captures the repo: field.
// ---------------------------------------------------------------------------
{
  const raw = 'title: Fixture task\nowner_role: developer\nverification_type: runtime\nrepo: repo-a';
  const parsed = parseTaskBlock(raw);
  assert.strictEqual(parsed.repo, 'repo-a', 'Test 1 FAIL: parseTaskBlock should capture repo: field');
  console.log('Test 1 passed: parseTaskBlock captures the repo: field');
}

// ---------------------------------------------------------------------------
// Test 2 (acceptance criterion 1): task A with "repo: repo-a" renders
// "- **Repo:** repo-a"; task B with "repo: repo-a, repo-b" renders
// "- **Repos:** repo-a, repo-b".
// ---------------------------------------------------------------------------
{
  const taskA = { title: 'Task A', owner_role: 'developer', verification_type: 'runtime', repo: 'repo-a' };
  const taskB = { title: 'Task B', owner_role: 'developer', verification_type: 'runtime', repo: 'repo-a, repo-b' };

  const entryA = buildBacklogEntry('T-901', taskA);
  const entryB = buildBacklogEntry('T-902', taskB);

  assert.ok(entryA.includes('- **Repo:** repo-a'), `Test 2 FAIL: task A should render "- **Repo:** repo-a", got:\n${entryA}`);
  assert.ok(!entryA.includes('**Repos:**'), 'Test 2 FAIL: task A must not render a Repos (plural) line');

  assert.ok(entryB.includes('- **Repos:** repo-a, repo-b'), `Test 2 FAIL: task B should render "- **Repos:** repo-a, repo-b", got:\n${entryB}`);
  assert.ok(!entryB.includes('- **Repo:**'), 'Test 2 FAIL: task B must not render a singular Repo line');
  console.log('Test 2 passed: single repo: -> "- **Repo:**", multi repo: -> "- **Repos:**"');
}

// ---------------------------------------------------------------------------
// Test 3 (acceptance criterion 2): a task with no repo: gets no Repo line.
// ---------------------------------------------------------------------------
{
  const taskC = { title: 'Task C', owner_role: 'developer', verification_type: 'runtime' };
  const entryC = buildBacklogEntry('T-903', taskC);
  assert.ok(!entryC.includes('**Repo'), `Test 3 FAIL: task with no repo: should have no Repo/Repos line, got:\n${entryC}`);
  assert.strictEqual(resolveRepoLine(taskC, undefined), null, 'Test 3 FAIL: resolveRepoLine should return null with no repo and no batch default');
  console.log('Test 3 passed: task with no repo: and no batch default gets no Repo line');
}

// ---------------------------------------------------------------------------
// Test 4 (acceptance criterion 3): --repo <name> CLI flag supplies the batch
// default for tasks without their own repo:; per-task repo: overrides it.
// ---------------------------------------------------------------------------
{
  // parseCliArgs recognises --repo and an optional positional FILE.
  const parsedFlagFirst = parseCliArgs(['--repo', 'batch-repo', 'decomposition.md']);
  assert.deepStrictEqual(parsedFlagFirst, { filePath: 'decomposition.md', repoName: 'batch-repo' }, 'Test 4a FAIL: parseCliArgs should parse --repo before FILE');

  const parsedFileFirst = parseCliArgs(['decomposition.md', '--repo', 'batch-repo']);
  assert.deepStrictEqual(parsedFileFirst, { filePath: 'decomposition.md', repoName: 'batch-repo' }, 'Test 4b FAIL: parseCliArgs should parse --repo after FILE');

  const parsedNoFile = parseCliArgs(['--repo', 'batch-repo']);
  assert.deepStrictEqual(parsedNoFile, { filePath: null, repoName: 'batch-repo' }, 'Test 4c FAIL: parseCliArgs should handle --repo with no FILE (stdin mode)');
  console.log('Test 4 passed: parseCliArgs() extracts --repo <name> regardless of position, and works with stdin (no FILE)');

  // Task with no repo: field gets the batch default from --repo.
  const taskNoRepo = { title: 'Task D', owner_role: 'developer', verification_type: 'runtime' };
  const entryD = buildBacklogEntry('T-904', taskNoRepo, 'batch-repo');
  assert.ok(entryD.includes('- **Repo:** batch-repo'), `Test 4d FAIL: task with no repo: should inherit --repo batch default, got:\n${entryD}`);
  console.log('Test 4d passed: task with no repo: field inherits the --repo batch default');

  // Task with its own repo: field overrides the batch default.
  const taskOwnRepo = { title: 'Task E', owner_role: 'developer', verification_type: 'runtime', repo: 'repo-a' };
  const entryE = buildBacklogEntry('T-905', taskOwnRepo, 'batch-repo');
  assert.ok(entryE.includes('- **Repo:** repo-a'), `Test 4e FAIL: per-task repo: should override the --repo batch default, got:\n${entryE}`);
  assert.ok(!entryE.includes('batch-repo'), 'Test 4e FAIL: batch default must not leak in when task has its own repo:');
  console.log('Test 4e passed: per-task repo: overrides the --repo batch default');
}

// ---------------------------------------------------------------------------
// Test 5 (acceptance criterion 4): TASK_STATUS stubs come from the shared
// lib buildTaskStatusEntry and contain Status, Owner role, Verification
// type, Last verified by, and Evidence lines.
// ---------------------------------------------------------------------------
{
  const entry = buildTaskStatusEntry('T-906', 'Fixture task', 'developer', 'runtime', 'planned');
  assert.ok(entry.includes('### T-906 — Fixture task'), 'Test 5 FAIL: stub should contain the task heading');
  assert.ok(entry.includes('- **Status:** planned'), 'Test 5 FAIL: stub should contain Status line');
  assert.ok(entry.includes('- **Owner role:** developer'), 'Test 5 FAIL: stub should contain Owner role line');
  assert.ok(entry.includes('- **Verification type:** runtime'), 'Test 5 FAIL: stub should contain Verification type line');
  assert.ok(entry.includes('- **Last verified by:** —'), 'Test 5 FAIL: stub should contain Last verified by line (from shared lib, was missing in the drifted local copy)');
  assert.ok(entry.includes('- **Evidence:** —'), 'Test 5 FAIL: stub should contain Evidence line (from shared lib, was missing in the drifted local copy)');
  console.log('Test 5 passed: TASK_STATUS stub contains Status, Owner role, Verification type, Last verified by, and Evidence lines');
}

// ---------------------------------------------------------------------------
// Test 7 (T-837): an unknown verification_type refuses the whole batch with
// exit 1 before any write; a known value (unit) registers normally.
// Runs the real CLI against a fixture root; the artifacts are hashed before
// and after the refused run.
// ---------------------------------------------------------------------------
{
  assert.deepStrictEqual(
    APPLY_VERIFICATION_TYPES,
    ['artifact', 'runtime', 'unit', 'visual', 'manual'],
    'Test 7 FAIL: APPLY_VERIFICATION_TYPES must list exactly the five known values'
  );

  const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const runCli = (root, inputFile) => spawnSync(process.execPath, [
    path.join(__dirname, 'mavp-operator-apply-decomposition.js'), inputFile,
  ], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: root, MAVERICKS_SCRIPTS: __dirname },
  });
  const wrap = body => `<!-- mavp-decomposition-start -->\n${body}\n<!-- mavp-decomposition-end -->`;
  const taskText = (title, vt) =>
    `title: ${title}\nowner_role: developer\ndepends_on: —\nverification_type: ${vt}\nproblem: P.\nacceptance_criteria: C.`;

  const REFUSAL = 'apply-decomposition: task "Bad task" — unknown verification_type "integration" (allowed: artifact, runtime, unit, visual, manual)';

  // 7a: single bad task.
  // 7b: multi-task block, good task first then one bad task — whole batch refused.
  const cases = [
    ['7a-single-bad', taskText('Bad task', 'integration')],
    ['7b-mixed-batch', taskText('Good task', 'unit') + '\n---\n' + taskText('Bad task', 'integration')],
  ];
  for (const [name, body] of cases) {
    const root = makeFixtureRoot('t837-' + name);
    const inputFile = path.join(root, 'decomposition.md');
    fs.writeFileSync(inputFile, wrap(body), 'utf8');
    const files = ['BACKLOG.md', 'TASK_STATUS.md', 'PROCESS_STATE.json'].map(f => path.join(root, f));
    const before = files.map(sha);
    const res = runCli(root, inputFile);
    assert.strictEqual(res.status, 1, `Test ${name} FAIL: expected exit 1, got ${res.status}\nstdout:${res.stdout}\nstderr:${res.stderr}`);
    assert.ok(res.stderr.split('\n').includes(REFUSAL), `Test ${name} FAIL: refusal line missing, stderr:\n${res.stderr}`);
    assert.deepStrictEqual(files.map(sha), before, `Test ${name} FAIL: BACKLOG.md/TASK_STATUS.md/PROCESS_STATE.json must be byte-identical after a refused run`);
    console.log(`Test ${name} passed: unknown verification_type refused with exit 1, artifacts byte-identical (sha256)`);
  }

  // 7c: a known value (unit) registers a task with the Verification type line.
  {
    const root = makeFixtureRoot('t837-7c-unit');
    const inputFile = path.join(root, 'decomposition.md');
    fs.writeFileSync(inputFile, wrap(taskText('Unit task', 'unit')), 'utf8');
    runCli(root, inputFile);
    const backlogOut = fs.readFileSync(path.join(root, 'BACKLOG.md'), 'utf8');
    assert.ok(backlogOut.includes('### T-901 — Unit task'), `Test 7c FAIL: task not registered, BACKLOG.md:\n${backlogOut}`);
    assert.ok(backlogOut.includes('- **Verification type:** unit'), `Test 7c FAIL: BACKLOG entry should contain "- **Verification type:** unit", got:\n${backlogOut}`);
    console.log('Test 7c passed: verification_type: unit registers with "- **Verification type:** unit"');
  }
}

// ---------------------------------------------------------------------------
// Test 8 (T-857): same-block depends_on titles resolve to the assigned T-NNN,
// and `deploy: none` is carried as `- **Deploy:** none`. Runs the real CLI
// against fixture roots (last_task_id 900, so ids are T-901, T-902, ...) and
// captures stderr for the warnings.
// ---------------------------------------------------------------------------
{
  const { parseTasksWithRepo, isDeployOptOut } = require('./mavp-operator-lib.js');
  const runCli = (root, inputFile) => spawnSync(process.execPath, [
    path.join(__dirname, 'mavp-operator-apply-decomposition.js'), inputFile,
  ], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: root, MAVERICKS_SCRIPTS: __dirname },
  });
  const wrap = body => `<!-- mavp-decomposition-start -->\n${body}\n<!-- mavp-decomposition-end -->`;
  const task = (title, extra) =>
    `title: ${title}\nowner_role: developer\nverification_type: unit\nproblem: P.\nacceptance_criteria: C.` + (extra ? '\n' + extra : '');
  const register = (name, tasks) => {
    const root = makeFixtureRoot('t857-' + name);
    const inputFile = path.join(root, 'decomposition.md');
    fs.writeFileSync(inputFile, wrap(tasks.join('\n---\n')), 'utf8');
    const res = runCli(root, inputFile);
    const backlog = fs.readFileSync(path.join(root, 'BACKLOG.md'), 'utf8');
    const taskStatus = fs.readFileSync(path.join(root, 'TASK_STATUS.md'), 'utf8');
    return { res, backlog, taskStatus };
  };
  const blockOf = (backlog, id) => {
    const rest = backlog.split(`### ${id} `)[1];
    assert.ok(rest !== undefined, `block ${id} missing in:\n${backlog}`);
    return rest.split(/\n### T-/)[0];
  };
  const dependsLine = block => (block.match(/^- \*\*Depends on:\*\* .*$/m) || [null])[0];

  // 8a: backward reference by title, trim / whitespace / case-normalized.
  {
    const { backlog } = register('8a', [
      task('First task title'),
      task('Second task', 'depends_on:    FIRST   task  TITLE  '),
    ]);
    assert.strictEqual(dependsLine(blockOf(backlog, 'T-902')), '- **Depends on:** T-901', `Test 8a FAIL:\n${backlog}`);
    console.log('Test 8a passed: depends_on equal to task 1 title (normalized) -> "- **Depends on:** T-901"');
  }

  // 8b: forward reference.
  {
    const { backlog } = register('8b', [
      task('Early task', 'depends_on: Late task'),
      task('Late task'),
    ]);
    assert.strictEqual(dependsLine(blockOf(backlog, 'T-901')), '- **Depends on:** T-902', `Test 8b FAIL:\n${backlog}`);
    console.log('Test 8b passed: forward reference by title -> "- **Depends on:** T-902"');
  }

  // 8c: mixed T-NNN and title.
  {
    const { backlog } = register('8c', [
      task('First task title'),
      task('Mixed task', 'depends_on: T-123, First task title'),
    ]);
    assert.strictEqual(dependsLine(blockOf(backlog, 'T-902')), '- **Depends on:** T-123, T-901', `Test 8c FAIL:\n${backlog}`);
    console.log('Test 8c passed: "T-123, <title>" -> "- **Depends on:** T-123, T-901"');
  }

  // 8d (T-1022): unmatched value is a refusal naming the task, exit 1, nothing written.
  {
    const { res, backlog } = register('8d', [
      task('First task title'),
      task('Lonely task', 'depends_on: Some other thing'),
    ]);
    assert.strictEqual(res.status, 1, `Test 8d FAIL: expected exit 1, got ${res.status}\n${res.stderr}`);
    assert.ok(!backlog.includes('Lonely task'), `Test 8d FAIL: nothing may be written:\n${backlog}`);
    assert.ok(res.stderr.includes('matches no task id and no title in this block'), `Test 8d FAIL: refusal missing, stderr:\n${res.stderr}`);
    assert.ok(res.stderr.includes('task "Lonely task"'), `Test 8d FAIL: refusal must name the task, stderr:\n${res.stderr}`);
    console.log('Test 8d passed: unmatched depends_on refused with exit 1, nothing written, stderr names the task');
  }

  // 8e (T-1022): two tasks share a normalized title -> reference ambiguous -> refusal.
  {
    const { res, backlog } = register('8e', [
      task('Twin title'),
      task('twin   TITLE'),
      task('Dependent task', 'depends_on: Twin title'),
    ]);
    assert.strictEqual(res.status, 1, `Test 8e FAIL: expected exit 1, got ${res.status}\n${res.stderr}`);
    assert.ok(!backlog.includes('Dependent task'), `Test 8e FAIL: nothing may be written:\n${backlog}`);
    assert.ok(res.stderr.includes('task "Dependent task"') && res.stderr.includes('is ambiguous'), `Test 8e FAIL: ambiguity refusal missing, stderr:\n${res.stderr}`);
    console.log('Test 8e passed: ambiguous shared title refused with exit 1, nothing written');
  }

  // 8f: deploy key.
  {
    const { res, backlog, taskStatus } = register('8f', [
      task('Opt out task', 'deploy: none'),
      task('Prod task', 'deploy: prod'),
      task('Plain task'),
    ]);
    assert.ok(/^- \*\*Deploy:\*\* none$/m.test(blockOf(backlog, 'T-901')), `Test 8f FAIL: T-901 needs Deploy line:\n${backlog}`);
    assert.ok(!blockOf(backlog, 'T-902').includes('**Deploy:**'), 'Test 8f FAIL: deploy: prod must not emit a Deploy line');
    assert.ok(!blockOf(backlog, 'T-903').includes('**Deploy:**'), 'Test 8f FAIL: no deploy key must emit no Deploy line');
    assert.ok(res.stderr.includes('task "Prod task"') && res.stderr.includes('deploy "prod"'), `Test 8f FAIL: deploy: prod warning missing, stderr:\n${res.stderr}`);
    assert.ok(!res.stderr.includes('task "Opt out task" — deploy'), 'Test 8f FAIL: deploy: none must not warn');
    const parsed = parseTasksWithRepo(taskStatus, backlog);
    const entry = parsed.find(t => t.id === 'T-901');
    assert.ok(entry, `Test 8f FAIL: T-901 not parsed, got ${JSON.stringify(parsed.map(t => t.id))}`);
    assert.strictEqual(isDeployOptOut(entry), true, 'Test 8f FAIL: isDeployOptOut must be true for the registered Deploy: none task');
    assert.strictEqual(isDeployOptOut(parsed.find(t => t.id === 'T-902')), false, 'Test 8f FAIL: deploy: prod task must not be an opt-out');
    console.log('Test 8f passed: deploy: none -> Deploy line + isDeployOptOut true; deploy: prod -> no line + warning; no key -> no line');
  }
}

// ---------------------------------------------------------------------------
// Test 9 (T-957): the optional `output_doc:` key is written as the BACKLOG.md
// `- **Output doc:**` field at registration. A type-exploration task that
// carries it passes the validator's exploration_missing_output_doc check; the
// control (same block, no key) writes no line and trips that check, which
// proves the fixture discriminates. Runs the real CLI and the real validator.
// ---------------------------------------------------------------------------
{
  assert.strictEqual(parseTaskBlock('title: T\nowner_role: main_agent\nverification_type: artifact\noutput_doc: docs/audits/sample-findings.md').output_doc,
    'docs/audits/sample-findings.md', 'Test 9 FAIL: parseTaskBlock must capture the output_doc: key');

  const runCli = (root, inputFile) => spawnSync(process.execPath, [
    path.join(__dirname, 'mavp-operator-apply-decomposition.js'), inputFile,
  ], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: root, MAVERICKS_SCRIPTS: __dirname },
  });
  const validate = root => spawnSync(process.execPath, [path.join(__dirname, 'mavp-validator.js'), root], { encoding: 'utf8' });
  const wrap = body => `<!-- mavp-decomposition-start -->\n${body}\n<!-- mavp-decomposition-end -->`;
  const BASE = 'title: Exploration task\nowner_role: main_agent\ndepends_on: —\nverification_type: artifact\ntype: exploration\nproblem: P.\nacceptance_criteria: C.';
  const OUT_LINE = '- **Output doc:** docs/audits/sample-findings.md';
  const register = (name, body) => {
    const root = makeFixtureRoot('t957-' + name);
    const inputFile = path.join(root, 'decomposition.md');
    fs.writeFileSync(inputFile, wrap(body), 'utf8');
    const res = runCli(root, inputFile);
    assert.strictEqual(res.status, 0, `Test ${name} FAIL: apply exit ${res.status}\nstdout:${res.stdout}\nstderr:${res.stderr}`);
    const backlog = fs.readFileSync(path.join(root, 'BACKLOG.md'), 'utf8');
    const v = validate(root);
    return { backlog, taskStatus: fs.readFileSync(path.join(root, 'TASK_STATUS.md'), 'utf8'), out: v.stdout + v.stderr };
  };

  // 9a: key present -> exactly one Output doc line, no exploration_missing_output_doc for the task.
  {
    const { backlog, taskStatus, out } = register('9a', BASE + '\noutput_doc: docs/audits/sample-findings.md');
    assert.ok(backlog.includes('### T-901 — Exploration task'), `Test 9a FAIL: task not registered:\n${backlog}`);
    assert.strictEqual(backlog.split('\n').filter(l => l === OUT_LINE).length, 1, `Test 9a FAIL: BACKLOG.md must hold exactly one "${OUT_LINE}" line:\n${backlog}`);
    assert.strictEqual(backlog.split('Output doc').length - 1, 1, 'Test 9a FAIL: "Output doc" must occur exactly once in BACKLOG.md');
    assert.ok(!taskStatus.includes('Output doc'), 'Test 9a FAIL: TASK_STATUS.md must never gain the field');
    assert.ok(!out.includes('exploration_missing_output_doc'), `Test 9a FAIL: validator must not report exploration_missing_output_doc, got:\n${out}`);
    console.log('Test 9a passed: output_doc registers exactly one "- **Output doc:**" line; validator reports no exploration_missing_output_doc');
  }

  // 9b: control — same block without the key -> no line, validator reports the finding for T-901.
  {
    const { backlog, out } = register('9b', BASE);
    assert.ok(!backlog.includes('Output doc'), `Test 9b FAIL: no key must write no Output doc line:\n${backlog}`);
    assert.ok(/\[T-901\][^\n]*exploration_missing_output_doc|exploration_missing_output_doc[^\n]*T-901/.test(out), `Test 9b FAIL: validator must report exploration_missing_output_doc for T-901 (fixture must discriminate), got:\n${out}`);
    console.log('Test 9b passed: control without output_doc writes no line and the validator reports exploration_missing_output_doc for T-901');
  }

  // 9c: an empty value writes no line (same as an absent key).
  {
    const { backlog } = register('9c', BASE + '\noutput_doc:');
    assert.ok(!backlog.includes('Output doc'), `Test 9c FAIL: empty output_doc must write no line:\n${backlog}`);
    console.log('Test 9c passed: empty output_doc writes no line');
  }
}

// ---------------------------------------------------------------------------
// Test 6: end-to-end through applyDecompositionFromString() — confirms the
// full pipeline (parse -> build -> write) produces the same repo-field
// behavior on real BACKLOG.md/TASK_STATUS.md fixture files, and that the
// written TASK_STATUS.md entry matches the shared-lib stub shape.
// ---------------------------------------------------------------------------
{
  const root = makeFixtureRoot('e2e-fixture');
  const prevRoot = process.env.MAVERICKS_PROJECT_ROOT;
  process.env.MAVERICKS_PROJECT_ROOT = root;

  // Force module to re-resolve ROOT-dependent paths by re-requiring in a
  // fresh module cache entry keyed on the env var — mavp-operator-apply-
  // decomposition.js reads MAVERICKS_PROJECT_ROOT at module-load time, so we
  // delete it from require.cache and re-require.
  delete require.cache[require.resolve('./mavp-operator-apply-decomposition.js')];
  const fresh = require('./mavp-operator-apply-decomposition.js');

  const input = `<!-- mavp-decomposition-start -->
title: Task A
owner_role: developer
depends_on: —
verification_type: runtime
problem: Problem A.
acceptance_criteria: Criteria A.
repo: repo-a
---
title: Task B
owner_role: developer
depends_on: —
verification_type: runtime
problem: Problem B.
acceptance_criteria: Criteria B.
repo: repo-a, repo-b
---
title: Task C (no repo)
owner_role: developer
depends_on: —
verification_type: runtime
problem: Problem C.
acceptance_criteria: Criteria C.
<!-- mavp-decomposition-end -->`;

  return fresh.applyDecompositionFromString(input).then(() => {
    const backlogOut = fs.readFileSync(path.join(root, 'BACKLOG.md'), 'utf8');
    const taskStatusOut = fs.readFileSync(path.join(root, 'TASK_STATUS.md'), 'utf8');

    assert.ok(backlogOut.includes('- **Repo:** repo-a') && backlogOut.includes('### T-901 — Task A'), `Test 6 FAIL: BACKLOG.md should have T-901 with Repo: repo-a, got:\n${backlogOut}`);
    assert.ok(backlogOut.includes('- **Repos:** repo-a, repo-b'), `Test 6 FAIL: BACKLOG.md should have Repos: repo-a, repo-b for T-902, got:\n${backlogOut}`);
    assert.ok(backlogOut.includes('### T-903 — Task C (no repo)'), 'Test 6 FAIL: T-903 should be registered');
    // T-903 (no repo:) must not pick up any Repo/Repos line.
    const t903Block = backlogOut.split('### T-903')[1] || '';
    assert.ok(!t903Block.includes('**Repo'), `Test 6 FAIL: T-903 (no repo:) should have no Repo line, got:\n${t903Block}`);

    assert.ok(taskStatusOut.includes('- **Last verified by:** —') && taskStatusOut.includes('- **Evidence:** —'), `Test 6 FAIL: TASK_STATUS.md stubs should include Last verified by and Evidence lines, got:\n${taskStatusOut}`);

    console.log('Test 6 passed: end-to-end applyDecompositionFromString() writes correct Repo/Repos lines and full TASK_STATUS stubs');

    if (prevRoot === undefined) delete process.env.MAVERICKS_PROJECT_ROOT;
    else process.env.MAVERICKS_PROJECT_ROOT = prevRoot;

    fs.rmSync(TMP_DIR, { recursive: true, force: true });
    console.log('\nAll T-437 assertions passed.');
  });
}
