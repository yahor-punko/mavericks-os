'use strict';
// Regression test: T-945 -- a move INTO the merged class (merged,
// runtime_verified, deployed_dev, deployed_prod) from outside it is refused,
// with zero writes, when the resulting Evidence would fail the validator's
// merged-evidence check. --set-status and --update-status are the headline
// sites; --update-task and --merge-task are guarded the same way.
//
// Covers:
//   A. refusal: manual task, Evidence "QA ok", --set-status T merged -> exit 1,
//      one line naming the task, its verification type, the accepted field(s) in
//      the validator's wording and the order to follow; both files byte-identical;
//      a validator run afterwards shows no merged_missing_commit_field.
//   B. not refused: --commit; an existing commit field; a valid infra field; an
//      artifact line on an artifact-type task. Artifact type + empty Evidence is
//      refused with the artifact wording; an artifact line on a NON-artifact
//      task is refused (the type-aware half of the shared decision).
//   C. runtime_verified / deployed_dev / deployed_prod targets are refused from
//      outside the class; a task already inside the class is not refused on a
//      further move or on --needs-fix-rounds (the validator's exit 2 is reported).
//   D. batch of three with one offender: whole run refused, zero writes, every
//      offender listed; a task skipped by --from is never an offender.
//   E. the refusal calls the validator's own function; a named mutant (that
//      function accepts an artifact line for every verification type) turns both
//      the refusal and the validator finding. Run against a COPY of the scripts
//      directory, never the live source.
//   F. --update-status / --update-task / --merge-task refuse the same move; the
//      --update-status and --update-task lines name --set-status with --commit.
//
// T-949 extends the refusal to the two remaining writers of a merged-class status:
//   G. --rescope-task --status <merged-class>: refused with zero writes for an
//      existing entry AND for an entry the run would create (the four commands
//      above still do not refuse a task absent from TASK_STATUS.md); not refused
//      for an existing field, an entry already inside the class, any target
//      outside the class, --owner/--title alone; the printed route works.
//   H. --close-session --non-interactive --mark-merged: the whole run is
//      refused before its first write (three artifacts byte-identical, git HEAD
//      unchanged), every offender listed; not refused for an id not in Active
//      tasks, a run without --mark-merged, a task already inside the class.
//   I. --close-session --interactive, answering merged: that one choice is
//      declined (no Notes question, task stays in Active tasks), the run goes on.
//   E (extended): the same named mutant silences --rescope-task and
//      --close-session --mark-merged too.
//
// Override knob for red runs: MAVP_T945_SCRIPTS_DIR points the spawned commands
// at another copy of the scripts directory (e.g. the pre-change one).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');

// MAVP_T949_ONLY=G,H,I runs only the named T-949 sections (isolates a red run);
// unset runs them all.
const wantSection = (k) => !process.env.MAVP_T949_ONLY || process.env.MAVP_T949_ONLY.split(',').includes(k);

const LIVE_SCRIPTS_DIR = __dirname;
const SCRIPTS_DIR = process.env.MAVP_T945_SCRIPTS_DIR || LIVE_SCRIPTS_DIR;
const NODE_BIN = process.execPath;

const readUtf8 = (p) => fs.readFileSync(p, 'utf8');
const writeUtf8 = (p, c) => fs.writeFileSync(p, c, 'utf8');
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 't945-refusal-'));
let fixtureCounter = 0;

/**
 * Build a fixture root. tasks: [{ id, status, type, evidence, title?,
 * backlogOnly? }]. evidence === null omits the Evidence line entirely;
 * backlogOnly leaves the task out of TASK_STATUS.md (no entry at all).
 */
function makeRoot(tasks) {
  const root = path.join(TMP, `f${++fixtureCounter}`);
  fs.mkdirSync(root, { recursive: true });
  const backlog = ['# BACKLOG', '', '## Active Wave', ''];
  const ts = ['# TASK_STATUS', '', '## Active tasks', ''];
  for (const t of tasks) {
    const title = t.title || 'Fixture task';
    backlog.push(
      `### ${t.id} — ${title}`,
      `- **Status:** ${t.status}`,
      '- **Owner role:** developer',
      '- **Repo:** mavericks',
      `- **Verification type:** ${t.type}`,
      ''
    );
    if (t.backlogOnly) continue;
    ts.push(
      `### ${t.id} — ${title}`,
      `- **Status:** ${t.status}`,
      '- **Owner role:** developer',
      `- **Verification type:** ${t.type}`,
      '- **Last verified by:** qa'
    );
    if (t.evidence !== null) ts.push(`- **Evidence:** ${t.evidence}`);
    ts.push('- **Notes:** —', '');
  }
  ts.push('## Recently completed tasks', '');
  writeUtf8(path.join(root, 'BACKLOG.md'), backlog.join('\n'));
  writeUtf8(path.join(root, 'TASK_STATUS.md'), ts.join('\n'));
  return root;
}

const bytes = (root) => ({
  backlog: readUtf8(path.join(root, 'BACKLOG.md')),
  taskStatus: readUtf8(path.join(root, 'TASK_STATUS.md')),
});

function statusOf(root, file, id) {
  const md = readUtf8(path.join(root, file));
  const m = md.match(new RegExp(`### ${id} —[^\\n]*\\n- \\*\\*Status:\\*\\* (\\S+)`));
  return m ? m[1] : null;
}

function run(script, args, root, scriptsDir) {
  const dir = scriptsDir || SCRIPTS_DIR;
  const r = spawnSync(NODE_BIN, [path.join(dir, script), ...args], {
    cwd: root,
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: root, MAVERICKS_SCRIPTS: dir },
    encoding: 'utf8',
  });
  return { status: r.status, output: strip(`${r.stdout || ''}${r.stderr || ''}`) };
}

const setStatus = (args, root, dir) => run('mavp-operator-set-status.js', args, root, dir);
const updateStatus = (args, root, dir) => run('mavp-operator-update-status.js', args, root, dir);
const updateTask = (args, root, dir) => run('mavp-operator-update-task.js', args, root, dir);

function validatorOutput(root, dir) {
  const r = spawnSync(NODE_BIN, [path.join(dir || SCRIPTS_DIR, 'mavp-validator.js'), root], { encoding: 'utf8' });
  return { status: r.status, output: strip(`${r.stdout || ''}${r.stderr || ''}`) };
}

const rescopeTask = (args, root, dir) => run('mavp-operator-rescope-task.js', args, root, dir);
const closeSession = (args, root, dir) => run('mavp-operator-close-session.js', args, root, dir);

const cleanGitEnv = () => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return env;
};
// A fixture root that is also a git repository with a PROCESS_STATE.json
// (--close-session commits). The branch is pinned.
function makeGitRoot(tasks) {
  const root = makeRoot(tasks);
  writeUtf8(path.join(root, 'PROCESS_STATE.json'), JSON.stringify({ wave: 1, wave_session: 1, wave_goal: 'fixture goal', active_slices: [], next_action: null }, null, 2) + '\n');
  const env = cleanGitEnv();
  const git = (...a) => spawnSync('git', a, { cwd: root, env, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'fixture@example.com');
  git('config', 'user.name', 'Fixture');
  git('add', '-A');
  git('commit', '-q', '-m', 'fixture start');
  return root;
}
const gitHead = (root) => spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
const gitPorcelain = (root) => spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).stdout.trim();
// Commit a real work file in the fixture repository; returns the short hash.
function commitWork(root) {
  const env = cleanGitEnv();
  fs.writeFileSync(path.join(root, 'work.txt'), 'work\n');
  spawnSync('git', ['add', '-A'], { cwd: root, env });
  spawnSync('git', ['commit', '-q', '-m', 'the work'], { cwd: root, env });
  return spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, env, encoding: 'utf8' }).stdout.trim();
}
const bytes3 = (root) => ({ ...bytes(root), processState: readUtf8(path.join(root, 'PROCESS_STATE.json')) });

const refusalLines = (out) => out.split('\n').filter((l) => /cannot move to/.test(l));

// ---------------------------------------------------------------------------
// A. the headline refusal
// ---------------------------------------------------------------------------
{
  const root = makeRoot([{ id: 'T-9001', status: 'qa_passed', type: 'manual', evidence: 'QA ok' }]);
  const before = bytes(root);
  const r = setStatus(['T-9001', 'merged'], root);
  assert.strictEqual(r.status, 1, `A FAIL: expected exit 1, got ${r.status}:\n${r.output}`);
  const lines = refusalLines(r.output);
  assert.strictEqual(lines.length, 1, `A FAIL: expected exactly one refusal line, got ${lines.length}:\n${r.output}`);
  const line = lines[0];
  assert.ok(line.includes('T-9001'), `A FAIL: line must name the task: ${line}`);
  assert.ok(line.includes('verification type: manual'), `A FAIL: line must name the verification type: ${line}`);
  // The validator's own wording for the accepted field(s) of a non-artifact type.
  assert.ok(line.includes('commit: (or infra: for infra-only tasks)'), `A FAIL: line must carry the validator wording: ${line}`);
  assert.ok(/Commit the work first, then re-run with --commit <that commit's hash>/.test(line), `A FAIL: line must give the order to follow: ${line}`);
  const after = bytes(root);
  assert.strictEqual(after.backlog, before.backlog, 'A FAIL: BACKLOG.md must be byte-identical');
  assert.strictEqual(after.taskStatus, before.taskStatus, 'A FAIL: TASK_STATUS.md must be byte-identical');
  const v = validatorOutput(root);
  assert.ok(!/merged_missing_commit_field/.test(v.output), `A FAIL: validator must show no merged_missing_commit_field afterwards:\n${v.output}`);
  console.log(`Test A passed: refused (exit 1), one line, files byte-identical, validator clean -- "${line}"`);
}

// ---------------------------------------------------------------------------
// V. the validator's own merged-evidence finding (the function the refusal
//    shares): an artifact line satisfies the check only on an artifact-type task.
// ---------------------------------------------------------------------------
{
  const finding = (type, evidence) => {
    const root = makeRoot([{ id: 'T-9005', status: 'merged', type, evidence }]);
    return /merged_missing_commit_field/.test(validatorOutput(root).output);
  };
  assert.strictEqual(finding('manual', 'artifact: docs/AUDIT.md'), true, 'V FAIL: an artifact line on a manual task must still be a merged_missing_commit_field finding');
  assert.strictEqual(finding('runtime', 'artifact: docs/AUDIT.md'), true, 'V FAIL: an artifact line on a runtime task must still be a finding');
  assert.strictEqual(finding('artifact', 'artifact: docs/AUDIT.md'), false, 'V FAIL: an artifact line on an artifact task must not be a finding');
  assert.strictEqual(finding('manual', 'QA ok commit: abc1234 branch: main'), false, 'V FAIL: a commit field must not be a finding');
  assert.strictEqual(finding('manual', 'QA ok'), true, 'V FAIL: Evidence with no accepted field must be a finding');
  console.log('Test V passed: validator finding is type-aware for artifact lines (shared decision function)');
}

// ---------------------------------------------------------------------------
// B. the same move that is NOT refused
// ---------------------------------------------------------------------------
{
  // B1: --commit
  const r1root = makeRoot([{ id: 'T-9010', status: 'qa_passed', type: 'manual', evidence: 'QA ok' }]);
  const r1 = setStatus(['T-9010', 'merged', '--commit', 'abc1234'], r1root);
  assert.ok(!/cannot move to/.test(r1.output), `B1 FAIL: --commit must not be refused:\n${r1.output}`);
  assert.strictEqual(statusOf(r1root, 'TASK_STATUS.md', 'T-9010'), 'merged', 'B1 FAIL: status must be merged');
  assert.ok(/commit: abc1234/.test(readUtf8(path.join(r1root, 'TASK_STATUS.md'))), 'B1 FAIL: commit evidence must be written');
  assert.notStrictEqual(r1.status, 1, `B1 FAIL: exit must not be the refusal's 1 path, got ${r1.status}`);

  // B2: no flag, Evidence already holds a commit field
  const r2root = makeRoot([{ id: 'T-9011', status: 'qa_passed', type: 'manual', evidence: 'QA ok commit: abc1234 branch: main' }]);
  const r2 = setStatus(['T-9011', 'merged'], r2root);
  assert.ok(!/cannot move to/.test(r2.output), `B2 FAIL: existing commit field must not be refused:\n${r2.output}`);
  assert.strictEqual(statusOf(r2root, 'TASK_STATUS.md', 'T-9011'), 'merged', 'B2 FAIL: status must be merged');

  // B3: valid infra field
  const r3root = makeRoot([{ id: 'T-9012', status: 'qa_passed', type: 'runtime', evidence: 'infra: serial/42' }]);
  const r3 = setStatus(['T-9012', 'merged'], r3root);
  assert.ok(!/cannot move to/.test(r3.output), `B3 FAIL: a valid infra field must not be refused:\n${r3.output}`);
  assert.strictEqual(statusOf(r3root, 'TASK_STATUS.md', 'T-9012'), 'merged', 'B3 FAIL: status must be merged');

  // B4: artifact-type task with an artifact line
  const r4root = makeRoot([{ id: 'T-9013', status: 'qa_passed', type: 'artifact', evidence: 'artifact: docs/AUDIT.md' }]);
  const r4 = setStatus(['T-9013', 'merged'], r4root);
  assert.ok(!/cannot move to/.test(r4.output), `B4 FAIL: an artifact line on an artifact task must not be refused:\n${r4.output}`);
  assert.strictEqual(statusOf(r4root, 'TASK_STATUS.md', 'T-9013'), 'merged', 'B4 FAIL: status must be merged');

  // B5: artifact-type task, empty Evidence -> refused with the artifact wording
  for (const [label, ev] of [['placeholder', '—'], ['absent line', null]]) {
    const root = makeRoot([{ id: 'T-9014', status: 'qa_passed', type: 'artifact', evidence: ev }]);
    const before = bytes(root);
    const r = setStatus(['T-9014', 'merged'], root);
    assert.strictEqual(r.status, 1, `B5 (${label}) FAIL: expected exit 1, got ${r.status}:\n${r.output}`);
    const line = refusalLines(r.output)[0] || '';
    assert.ok(line.includes('verification type: artifact') && line.includes('artifact: or commit:'), `B5 (${label}) FAIL: artifact wording expected: ${line}`);
    assert.deepStrictEqual(bytes(root), before, `B5 (${label}) FAIL: zero writes expected`);
  }

  // B6: an artifact line on a NON-artifact task is not an accepted field (type-aware decision)
  {
    const root = makeRoot([{ id: 'T-9015', status: 'qa_passed', type: 'manual', evidence: 'artifact: docs/AUDIT.md' }]);
    const before = bytes(root);
    const r = setStatus(['T-9015', 'merged'], root);
    assert.strictEqual(r.status, 1, `B6 FAIL: an artifact line on a manual task must be refused, got ${r.status}:\n${r.output}`);
    assert.deepStrictEqual(bytes(root), before, 'B6 FAIL: zero writes expected');
  }
  console.log('Test B passed: --commit / existing commit / valid infra / artifact line on artifact task go through; artifact+empty and artifact line on a manual task are refused');
}

// ---------------------------------------------------------------------------
// C. the other merged-class targets, and tasks already inside the class
// ---------------------------------------------------------------------------
{
  for (const target of ['runtime_verified', 'deployed_dev', 'deployed_prod']) {
    const root = makeRoot([{ id: 'T-9020', status: 'qa_passed', type: 'manual', evidence: 'QA ok' }]);
    const before = bytes(root);
    const r = setStatus(['T-9020', target], root);
    assert.strictEqual(r.status, 1, `C FAIL: ${target} must be refused, got ${r.status}:\n${r.output}`);
    assert.ok(refusalLines(r.output)[0].includes(`cannot move to ${target}`), `C FAIL: line must name ${target}:\n${r.output}`);
    assert.deepStrictEqual(bytes(root), before, `C FAIL: zero writes expected for ${target}`);
  }

  // Already inside the class, lacking the field: a further move is not refused.
  {
    const root = makeRoot([{ id: 'T-9021', status: 'merged', type: 'manual', evidence: 'QA ok' }]);
    const r = setStatus(['T-9021', 'runtime_verified'], root);
    assert.ok(!/cannot move to/.test(r.output), `C FAIL: a further move inside the class must not be refused:\n${r.output}`);
    assert.strictEqual(statusOf(root, 'TASK_STATUS.md', 'T-9021'), 'runtime_verified', 'C FAIL: status must move');
    assert.strictEqual(r.status, 2, `C FAIL: the validator's exit 2 must be reported as today, got ${r.status}:\n${r.output}`);
  }
  // Already inside the class: --needs-fix-rounds is not refused either.
  {
    const root = makeRoot([{ id: 'T-9022', status: 'merged', type: 'manual', evidence: 'QA ok' }]);
    const r = setStatus(['T-9022', 'merged', '--needs-fix-rounds', '2'], root);
    assert.ok(!/cannot move to/.test(r.output), `C FAIL: --needs-fix-rounds on a merged task must not be refused:\n${r.output}`);
    assert.ok(/needs_fix_rounds: 2/.test(readUtf8(path.join(root, 'TASK_STATUS.md'))), 'C FAIL: needs_fix_rounds must be written');
    assert.strictEqual(r.status, 2, `C FAIL: the validator's exit 2 must be reported as today, got ${r.status}`);
  }
  console.log('Test C passed: runtime_verified/deployed_dev/deployed_prod refused from outside the class; inside the class a further move and --needs-fix-rounds are not refused (exit 2 reported)');
}

// ---------------------------------------------------------------------------
// D. batch behaviour
// ---------------------------------------------------------------------------
{
  const tasks = () => [
    { id: 'T-9030', status: 'qa_passed', type: 'manual', evidence: 'QA ok commit: abc1234 branch: main' },
    { id: 'T-9031', status: 'qa_passed', type: 'manual', evidence: 'QA ok' },
    { id: 'T-9032', status: 'qa_passed', type: 'runtime', evidence: 'commit: abc1234 branch: main' },
  ];
  const root = makeRoot(tasks());
  const before = bytes(root);
  const r = setStatus(['T-9030,T-9031,T-9032', 'merged'], root);
  assert.strictEqual(r.status, 1, `D FAIL: batch with one offender must exit 1, got ${r.status}:\n${r.output}`);
  const lines = refusalLines(r.output);
  assert.strictEqual(lines.length, 1, `D FAIL: exactly one offender expected, got:\n${r.output}`);
  assert.ok(lines[0].includes('T-9031'), `D FAIL: offender T-9031 must be listed: ${lines[0]}`);
  assert.deepStrictEqual(bytes(root), before, 'D FAIL: the whole batch must write nothing, including the two good tasks');

  // Two offenders: every offender is listed.
  const root2 = makeRoot([
    { id: 'T-9033', status: 'qa_passed', type: 'manual', evidence: 'QA ok' },
    { id: 'T-9034', status: 'qa_passed', type: 'runtime', evidence: 'commit: abc1234 branch: main' },
    { id: 'T-9035', status: 'qa_passed', type: 'artifact', evidence: '—' },
  ]);
  const before2 = bytes(root2);
  const r2 = setStatus(['T-9033,T-9034,T-9035', 'merged'], root2);
  const lines2 = refusalLines(r2.output);
  assert.strictEqual(r2.status, 1, 'D FAIL: two offenders must exit 1');
  assert.ok(lines2.some((l) => l.includes('T-9033')) && lines2.some((l) => l.includes('T-9035')) && lines2.length === 2, `D FAIL: both offenders listed:\n${r2.output}`);
  assert.deepStrictEqual(bytes(root2), before2, 'D FAIL: zero writes expected with two offenders');

  // A task skipped by --from is never an offender.
  const root3 = makeRoot([
    { id: 'T-9036', status: 'ready_for_qa', type: 'manual', evidence: 'QA ok commit: abc1234 branch: main' },
    { id: 'T-9037', status: 'qa_passed', type: 'manual', evidence: 'QA ok' },
  ]);
  const r3 = setStatus(['T-9036,T-9037', 'merged', '--from', 'ready_for_qa'], root3);
  assert.ok(!/cannot move to/.test(r3.output), `D FAIL: the --from-skipped task must not be an offender:\n${r3.output}`);
  assert.strictEqual(statusOf(root3, 'TASK_STATUS.md', 'T-9036'), 'merged', 'D FAIL: the matching task must move');
  assert.strictEqual(statusOf(root3, 'TASK_STATUS.md', 'T-9037'), 'qa_passed', 'D FAIL: the skipped task must stay put');
  console.log('Test D passed: batch refused whole with zero writes, every offender listed, --from-skipped task never counted');
}

// ---------------------------------------------------------------------------
// F. the other guarded sites
// ---------------------------------------------------------------------------
{
  // --update-status
  const root = makeRoot([{ id: 'T-9040', status: 'qa_passed', type: 'manual', evidence: 'QA ok' }]);
  const before = bytes(root);
  const r = updateStatus(['T-9040', 'merged'], root);
  assert.strictEqual(r.status, 1, `F FAIL: --update-status must exit 1, got ${r.status}:\n${r.output}`);
  const line = refusalLines(r.output)[0] || '';
  assert.ok(line.includes('T-9040') && line.includes('verification type: manual'), `F FAIL: line must name task and type: ${line}`);
  assert.ok(/--set-status T-9040 merged --commit <that commit's hash>/.test(line), `F FAIL: line must name --set-status with --commit as the route: ${line}`);
  assert.deepStrictEqual(bytes(root), before, 'F FAIL: --update-status must write nothing');

  const okRoot = makeRoot([{ id: 'T-9041', status: 'qa_passed', type: 'manual', evidence: 'QA ok commit: abc1234 branch: main' }]);
  const ok = updateStatus(['T-9041', 'merged'], okRoot);
  assert.ok(!/cannot move to/.test(ok.output), `F FAIL: --update-status with a commit field must not be refused:\n${ok.output}`);
  assert.strictEqual(statusOf(okRoot, 'TASK_STATUS.md', 'T-9041'), 'merged', 'F FAIL: --update-status must move a task that has the field');

  const inRoot = makeRoot([{ id: 'T-9042', status: 'merged', type: 'manual', evidence: 'QA ok' }]);
  const inR = updateStatus(['T-9042', 'runtime_verified'], inRoot);
  assert.ok(!/cannot move to/.test(inR.output), `F FAIL: --update-status inside the class must not be refused:\n${inR.output}`);
  console.log(`Test F1 passed: --update-status refuses with the --set-status route, writes nothing, passes the good cases -- "${line}"`);

  // --update-task
  const utRoot = makeRoot([{ id: 'T-9043', status: 'qa_passed', type: 'manual', evidence: 'QA ok' }]);
  const utBefore = bytes(utRoot);
  const ut = updateTask(['T-9043', 'merged'], utRoot);
  assert.strictEqual(ut.status, 1, `F FAIL: --update-task must exit 1, got ${ut.status}:\n${ut.output}`);
  assert.ok(/--set-status T-9043 merged --commit <that commit's hash>/.test(refusalLines(ut.output)[0] || ''), `F FAIL: --update-task line must name the --set-status route:\n${ut.output}`);
  assert.deepStrictEqual(bytes(utRoot), utBefore, 'F FAIL: --update-task must write nothing');
  const utOkRoot = makeRoot([{ id: 'T-9044', status: 'qa_passed', type: 'manual', evidence: 'QA ok commit: abc1234 branch: main' }]);
  const utOk = updateTask(['T-9044', 'merged'], utOkRoot);
  assert.ok(!/cannot move to/.test(utOk.output), `F FAIL: --update-task with a commit field must not be refused:\n${utOk.output}`);
  assert.ok(/Status:\*\* merged/.test(readUtf8(path.join(utOkRoot, 'BACKLOG.md'))), 'F FAIL: --update-task must move a task that has the field');
  console.log('Test F2 passed: --update-task refuses with the --set-status route, writes nothing, passes the good case');
}


// Spawn an interactive --close-session and answer each prompt once its text has
// appeared in the accumulated output (readline over a static piped buffer only
// delivers the first line, so answers are written live -- the protocol the
// existing interactive close-session tests use).
function runCloseSessionInteractive(root, steps, dir) {
  const d = dir || SCRIPTS_DIR;
  return new Promise((resolve, reject) => {
    // T-989: the push prompt is refused over a pipe without the test-only override; this run answers it.
    const env = { ...process.env, MAVERICKS_PROJECT_ROOT: root, MAVERICKS_SCRIPTS: d, MAVERICKS_TEST_ALLOW_PIPED_TERMINAL: '1' };
    const child = spawn(NODE_BIN, [path.join(d, 'mavp-operator-close-session.js'), '--interactive'], { cwd: root, env });
    let output = '';
    let stepIndex = 0;
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`interactive close-session timed out waiting on step ${stepIndex} (${steps[stepIndex] && steps[stepIndex].match}). Output so far:\n${strip(output)}`));
    }, 15000);
    const advance = () => {
      while (stepIndex < steps.length && output.includes(steps[stepIndex].match)) {
        child.stdin.write(`${steps[stepIndex].answer}\n`);
        stepIndex++;
      }
    };
    child.stdout.on('data', (c) => { output += c.toString(); advance(); });
    child.stderr.on('data', (c) => { output += c.toString(); });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ status: code, output: strip(output), stepsAnswered: stepIndex }); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

async function runMergeTask(root, answers, dir) {
  const d = dir || SCRIPTS_DIR;
  return new Promise((resolve) => {
    const env = { ...process.env, MAVERICKS_PROJECT_ROOT: root, MAVERICKS_SCRIPTS: d };
    const child = spawn(NODE_BIN, [path.join(d, 'mavp-operator-merge-task.js')], { cwd: root, env });
    const markers = ['Task ID to merge', "Commit hash (or 'none')", 'Evidence summary'];
    let output = '';
    let sent = 0;
    const maybeAnswer = () => {
      while (sent < answers.length && sent < markers.length && output.includes(markers[sent])) {
        child.stdin.write(`${answers[sent]}\n`);
        sent++;
      }
    };
    child.stdout.on('data', (d2) => { output += d2.toString(); maybeAnswer(); });
    child.stderr.on('data', (d2) => { output += d2.toString(); });
    child.on('close', (code) => resolve({ status: code, output: strip(output) }));
    child.on('error', (err) => resolve({ status: -1, output: `${output}\nSPAWN ERROR: ${err.message}` }));
  });
}

(async () => {
  // F3. --merge-task: 'none' + a summary with no accepted field is refused
  const root = makeRoot([{ id: 'T-9050', status: 'qa_passed', type: 'manual', evidence: null }]);
  const before = bytes(root);
  const r = await runMergeTask(root, ['T-9050', 'none', 'verified by hand']);
  assert.strictEqual(r.status, 1, `F3 FAIL: --merge-task must exit 1, got ${r.status}:\n${r.output}`);
  assert.ok(/give that commit's hash at the commit prompt/.test(refusalLines(r.output)[0] || ''), `F3 FAIL: line must give the merge-task order:\n${r.output}`);
  assert.deepStrictEqual(bytes(root), before, 'F3 FAIL: --merge-task must write nothing');
  // ...and a commit hash at the prompt goes through.
  const okRoot = makeRoot([{ id: 'T-9051', status: 'qa_passed', type: 'manual', evidence: null }]);
  const ok = await runMergeTask(okRoot, ['T-9051', 'abc1234', 'verified by hand']);
  assert.ok(!/cannot move to/.test(ok.output), `F3 FAIL: a commit hash at the prompt must not be refused:\n${ok.output}`);
  assert.strictEqual(statusOf(okRoot, 'BACKLOG.md', 'T-9051'), 'merged', 'F3 FAIL: the task must be merged');
  console.log('Test F3 passed: --merge-task refuses none-without-field with zero writes; a commit hash at the prompt goes through');


  // -------------------------------------------------------------------------
  // G. --rescope-task (T-949)
  // -------------------------------------------------------------------------
  if (wantSection('G')) {
    // G1: the four merged-class targets, existing entry, Evidence "QA ok"
    for (const target of ['merged', 'runtime_verified', 'deployed_dev', 'deployed_prod']) {
      const root = makeRoot([{ id: 'T-9100', status: 'qa_passed', type: 'manual', evidence: 'QA ok' }]);
      const before = bytes(root);
      const r = rescopeTask(['T-9100', '--status', target], root);
      assert.strictEqual(r.status, 1, `G1 FAIL (${target}): expected exit 1, got ${r.status}:\n${r.output}`);
      const lines = refusalLines(r.output);
      assert.strictEqual(lines.length, 1, `G1 FAIL (${target}): expected one refusal line:\n${r.output}`);
      const line = lines[0];
      assert.ok(line.includes('T-9100') && line.includes('verification type: manual') && line.includes(`cannot move to ${target}`), `G1 FAIL (${target}): line must name task, type and target: ${line}`);
      assert.ok(line.includes('commit: (or infra: for infra-only tasks)'), `G1 FAIL (${target}): validator wording expected: ${line}`);
      assert.ok(line.includes(`--set-status T-9100 ${target} --commit <that commit's hash>`), `G1 FAIL (${target}): route expected: ${line}`);
      assert.deepStrictEqual(bytes(root), before, `G1 FAIL (${target}): both files must be byte-identical`);
      assert.ok(!/merged_missing_commit_field/.test(validatorOutput(root).output), `G1 FAIL (${target}): validator must show no merged_missing_commit_field afterwards`);
    }
    console.log('Test G1 passed: --rescope-task refuses merged/runtime_verified/deployed_dev/deployed_prod on an existing entry, one line, files byte-identical, validator clean');

    // G2: no TASK_STATUS entry (the run would create one at the target status)
    for (const type of ['manual', 'artifact']) {
      const root = makeRoot([{ id: 'T-9101', status: 'qa_passed', type, evidence: null, backlogOnly: true }]);
      const before = bytes(root);
      const r = rescopeTask(['T-9101', '--status', 'merged'], root);
      assert.strictEqual(r.status, 1, `G2 FAIL (${type}): a created entry at merged must be refused, got ${r.status}:\n${r.output}`);
      const line = refusalLines(r.output)[0] || '';
      assert.ok(line.includes('T-9101') && line.includes(`verification type: ${type}`) && /would create the TASK_STATUS\.md entry directly at merged/.test(line), `G2 FAIL (${type}): created-entry route expected: ${line}`);
      assert.ok(/--rescope-task T-9101 --status <a status outside the merged class/.test(line) && line.includes('--set-status T-9101 merged --commit <that commit\'s hash>'), `G2 FAIL (${type}): route must name both steps: ${line}`);
      assert.deepStrictEqual(bytes(root), before, `G2 FAIL (${type}): zero writes expected`);
    }
    // ...while the T-945 commands still do not refuse a task absent from TASK_STATUS.md.
    for (const [label, fn] of [['--set-status', (root) => setStatus(['T-9102', 'merged'], root)], ['--update-status', (root) => updateStatus(['T-9102', 'merged'], root)], ['--update-task', (root) => updateTask(['T-9102', 'merged'], root)]]) {
      const root = makeRoot([{ id: 'T-9102', status: 'qa_passed', type: 'manual', evidence: null, backlogOnly: true }]);
      const r = fn(root);
      assert.ok(!/cannot move to/.test(r.output), `G2 FAIL: ${label} must not refuse a task absent from TASK_STATUS.md (T-945 rule unchanged):\n${r.output}`);
    }
    console.log('Test G2 passed: a created entry at merged is refused with the two-step route, zero writes; --set-status/--update-status/--update-task still do not refuse an absent entry');

    // G3: not refused
    {
      const withField = makeRoot([{ id: 'T-9110', status: 'qa_passed', type: 'manual', evidence: 'QA ok commit: abc1234 branch: main' }]);
      const r = rescopeTask(['T-9110', '--status', 'merged'], withField);
      assert.ok(!/cannot move to/.test(r.output), `G3 FAIL: Evidence with a commit field must not be refused:\n${r.output}`);
      assert.strictEqual(statusOf(withField, 'TASK_STATUS.md', 'T-9110'), 'merged', 'G3 FAIL: status must move');

      const inClass = makeRoot([{ id: 'T-9111', status: 'merged', type: 'manual', evidence: 'QA ok' }]);
      const r2 = rescopeTask(['T-9111', '--status', 'merged'], inClass);
      assert.ok(!/cannot move to/.test(r2.output), `G3 FAIL: an entry already inside the merged class must not be refused (repair route):\n${r2.output}`);
      const inClass2 = makeRoot([{ id: 'T-9112', status: 'merged', type: 'manual', evidence: 'QA ok' }]);
      const r3 = rescopeTask(['T-9112', '--status', 'runtime_verified'], inClass2);
      assert.ok(!/cannot move to/.test(r3.output), `G3 FAIL: a further move inside the class must not be refused:\n${r3.output}`);
      assert.strictEqual(statusOf(inClass2, 'TASK_STATUS.md', 'T-9112'), 'runtime_verified', 'G3 FAIL: status must move');

      for (const target of ['in_progress', 'deferred', 'deprecated', 'qa_passed']) {
        const root = makeRoot([{ id: 'T-9113', status: 'qa_passed', type: 'manual', evidence: 'QA ok' }]);
        const r4 = rescopeTask(['T-9113', '--status', target], root);
        assert.ok(!/cannot move to/.test(r4.output), `G3 FAIL: target ${target} is outside the class and must not be refused:\n${r4.output}`);
        assert.ok(/rescoped/.test(r4.output), `G3 FAIL: target ${target} must be applied:\n${r4.output}`);
      }
      // a created entry at a target outside the class is not refused either
      const created = makeRoot([{ id: 'T-9114', status: 'qa_passed', type: 'manual', evidence: null, backlogOnly: true }]);
      const r5 = rescopeTask(['T-9114', '--status', 'qa_passed'], created);
      assert.ok(!/cannot move to/.test(r5.output) && /rescoped/.test(r5.output), `G3 FAIL: a created entry outside the class must not be refused:\n${r5.output}`);

      const ownerRoot = makeRoot([{ id: 'T-9115', status: 'qa_passed', type: 'manual', evidence: 'QA ok' }]);
      const r6 = rescopeTask(['T-9115', '--owner', 'qa'], ownerRoot);
      const r7 = rescopeTask(['T-9115', '--title', 'Renamed'], ownerRoot);
      assert.ok(!/cannot move to/.test(r6.output + r7.output) && /rescoped/.test(r6.output) && /rescoped/.test(r7.output), `G3 FAIL: --owner / --title alone must not be refused:\n${r6.output}\n${r7.output}`);
      const mergedTitle = makeRoot([{ id: 'T-9116', status: 'merged', type: 'manual', evidence: 'QA ok' }]);
      const r8 = rescopeTask(['T-9116', '--title', 'Renamed'], mergedTitle);
      assert.ok(!/cannot move to/.test(r8.output), `G3 FAIL: --title alone on a merged task must not be refused:\n${r8.output}`);
    }
    console.log('Test G3 passed: --rescope-task is not refused for an existing field, an entry already inside the class, a target outside the class, a created entry outside the class, --owner/--title alone');

    // G4: the printed route works on a real fixture repository
    {
      const root = makeGitRoot([{ id: 'T-9120', status: 'qa_passed', type: 'manual', evidence: 'QA ok' }]);
      const refused = rescopeTask(['T-9120', '--status', 'merged'], root);
      assert.strictEqual(refused.status, 1, 'G4 FAIL: refused first');
      const hash = commitWork(root);
      const routed = setStatus(['T-9120', 'merged', '--commit', hash], root);
      assert.ok(!/cannot move to/.test(routed.output), `G4 FAIL: the printed route must not be refused:\n${routed.output}`);
      assert.strictEqual(statusOf(root, 'TASK_STATUS.md', 'T-9120'), 'merged', 'G4 FAIL: the task must end at merged');
      assert.ok(!/merged_missing_commit_field/.test(validatorOutput(root).output), 'G4 FAIL: no merged_missing_commit_field after the route');

      // created-entry route: create outside the class, commit, --set-status --commit
      const root2 = makeGitRoot([{ id: 'T-9121', status: 'qa_passed', type: 'manual', evidence: null, backlogOnly: true }]);
      assert.strictEqual(rescopeTask(['T-9121', '--status', 'merged'], root2).status, 1, 'G4 FAIL: created entry refused first');
      assert.strictEqual(rescopeTask(['T-9121', '--status', 'qa_passed'], root2).status, 0, 'G4 FAIL: creating the entry outside the class must work');
      const hash2 = commitWork(root2);
      const routed2 = setStatus(['T-9121', 'merged', '--commit', hash2], root2);
      assert.ok(!/cannot move to/.test(routed2.output), `G4 FAIL: the created-entry route must not be refused:\n${routed2.output}`);
      assert.strictEqual(statusOf(root2, 'TASK_STATUS.md', 'T-9121'), 'merged', 'G4 FAIL: the task must end at merged');
      assert.ok(!/merged_missing_commit_field/.test(validatorOutput(root2).output), 'G4 FAIL: no merged_missing_commit_field after the created-entry route');
    }
    console.log('Test G4 passed: following the printed route ends at merged with no merged_missing_commit_field (existing entry and created entry)');
  }

  // -------------------------------------------------------------------------
  // H. --close-session --non-interactive --mark-merged (T-949)
  // -------------------------------------------------------------------------
  if (wantSection('H')) {
    const offenderTask = (id) => ({ id, status: 'qa_passed', type: 'manual', evidence: 'QA ok' });
    const goodTask = (id) => ({ id, status: 'qa_passed', type: 'manual', evidence: 'QA ok commit: abc1234 branch: main' });

    // H1: one offender
    const root = makeGitRoot([offenderTask('T-9200')]);
    const before = bytes3(root);
    const head = gitHead(root);
    const r = closeSession(['--non-interactive', '--mark-merged', 'T-9200', '--summary', 'x'], root);
    assert.strictEqual(r.status, 1, `H1 FAIL: expected exit 1, got ${r.status}:\n${r.output}`);
    const lines = refusalLines(r.output);
    assert.strictEqual(lines.length, 1, `H1 FAIL: one line per offender expected:\n${r.output}`);
    assert.ok(lines[0].includes('T-9200') && lines[0].includes('verification type: manual') && lines[0].includes('commit: (or infra: for infra-only tasks)'), `H1 FAIL: line must name task, type, accepted field: ${lines[0]}`);
    assert.ok(lines[0].includes("--set-status T-9200 merged --commit <that commit's hash>") && /re-run --close-session/.test(lines[0]), `H1 FAIL: route expected: ${lines[0]}`);
    assert.deepStrictEqual(bytes3(root), before, 'H1 FAIL: BACKLOG.md, TASK_STATUS.md and PROCESS_STATE.json must be byte-identical');
    assert.strictEqual(gitHead(root), head, 'H1 FAIL: git HEAD must be unchanged (no session commit)');
    assert.strictEqual(gitPorcelain(root), '', 'H1 FAIL: the work tree must be clean');

    // H2: one offender + one task holding a commit field: whole run refused, neither moves
    const root2 = makeGitRoot([offenderTask('T-9201'), goodTask('T-9202')]);
    const before2 = bytes3(root2);
    const r2 = closeSession(['--non-interactive', '--mark-merged', 'T-9201,T-9202', '--summary', 'x'], root2);
    assert.strictEqual(r2.status, 1, `H2 FAIL: expected exit 1:\n${r2.output}`);
    const lines2 = refusalLines(r2.output);
    assert.strictEqual(lines2.length, 1, `H2 FAIL: only the offender is listed:\n${r2.output}`);
    assert.ok(lines2[0].includes('T-9201'), `H2 FAIL: offender named: ${lines2[0]}`);
    assert.deepStrictEqual(bytes3(root2), before2, 'H2 FAIL: neither task may move');
    assert.strictEqual(statusOf(root2, 'TASK_STATUS.md', 'T-9202'), 'qa_passed', 'H2 FAIL: the good task stays put');

    // H3: two offenders, both listed
    const root3 = makeGitRoot([offenderTask('T-9203'), { id: 'T-9204', status: 'qa_passed', type: 'artifact', evidence: '—' }]);
    const before3 = bytes3(root3);
    const r3 = closeSession(['--non-interactive', '--mark-merged', 'T-9203,T-9204', '--summary', 'x'], root3);
    const lines3 = refusalLines(r3.output);
    assert.strictEqual(r3.status, 1, 'H3 FAIL: exit 1');
    assert.ok(lines3.length === 2 && lines3[0].includes('T-9203') && lines3[1].includes('T-9204') && lines3[1].includes('artifact: or commit:'), `H3 FAIL: both offenders listed with their wording:\n${r3.output}`);
    assert.deepStrictEqual(bytes3(root3), before3, 'H3 FAIL: zero writes');
    console.log(`Test H1-H3 passed: --mark-merged refuses the whole run, one line per offender, three artifacts byte-identical, HEAD unchanged -- "${lines[0]}"`);

    // H4: not refused
    const okRoot = makeGitRoot([goodTask('T-9210')]);
    const ok = closeSession(['--non-interactive', '--mark-merged', 'T-9210', '--summary', 'x'], okRoot);
    assert.ok(!/cannot move to/.test(ok.output) && ok.status === 0, `H4 FAIL: Evidence holding the field must not be refused (exit ${ok.status}):\n${ok.output}`);
    assert.ok(/## Recently completed tasks[\s\S]*### T-9210/.test(readUtf8(path.join(okRoot, 'TASK_STATUS.md'))), 'H4 FAIL: the task must be moved to Recently completed tasks');

    const missingRoot = makeGitRoot([offenderTask('T-9211')]);
    const missing = closeSession(['--non-interactive', '--mark-merged', 'T-9999', '--summary', 'x'], missingRoot);
    assert.ok(!/cannot move to/.test(missing.output) && /T-9999 not found in active tasks/.test(missing.output), `H4 FAIL: an id not in Active tasks keeps the skipped line:\n${missing.output}`);

    const noFlagRoot = makeGitRoot([offenderTask('T-9212')]);
    const noFlag = closeSession(['--non-interactive', '--summary', 'x'], noFlagRoot);
    assert.ok(!/cannot move to/.test(noFlag.output) && noFlag.status === 0, `H4 FAIL: a run without --mark-merged must not be refused:\n${noFlag.output}`);
    assert.strictEqual(statusOf(noFlagRoot, 'TASK_STATUS.md', 'T-9212'), 'qa_passed', 'H4 FAIL: the untouched task stays at qa_passed');

    const inClassRoot = makeGitRoot([{ id: 'T-9213', status: 'merged', type: 'manual', evidence: 'QA ok' }]);
    const inClass = closeSession(['--non-interactive', '--mark-merged', 'T-9213', '--summary', 'x'], inClassRoot);
    assert.ok(!/cannot move to/.test(inClass.output), `H4 FAIL: a task already inside the class is swept as before:\n${inClass.output}`);
    assert.ok(/## Recently completed tasks[\s\S]*### T-9213/.test(readUtf8(path.join(inClassRoot, 'TASK_STATUS.md'))), 'H4 FAIL: the already-merged task is swept');
    console.log('Test H4 passed: not refused -- field present, id not in Active tasks (skipped line), no --mark-merged, task already inside the class');
  }

  // -------------------------------------------------------------------------
  // I. --close-session --interactive, answering merged (T-949)
  // -------------------------------------------------------------------------
  if (wantSection('I')) {
    const root = makeGitRoot([
      { id: 'T-9300', status: 'qa_passed', type: 'manual', evidence: 'QA ok', title: 'Fixture offender' },
      { id: 'T-9301', status: 'qa_passed', type: 'manual', evidence: 'QA ok commit: abc1234 branch: main', title: 'Fixture good' },
    ]);
    const r = await runCloseSessionInteractive(root, [
      { match: 'Fixture offender\n  [m]erged', answer: 'merged' },
      { match: 'Fixture good\n  [m]erged', answer: 'merged' },
      { match: 'Notes (optional', answer: '' },
      { match: 'Next action [', answer: '' },
      { match: 'Run git push?', answer: 'n' },
    ]);
    const lines = refusalLines(r.output);
    assert.strictEqual(lines.length, 1, `I FAIL: one refusal line expected:\n${r.output}`);
    assert.ok(lines[0].includes('T-9300') && lines[0].includes('verification type: manual') && lines[0].includes('commit: (or infra: for infra-only tasks)') && lines[0].includes("--set-status T-9300 merged --commit <that commit's hash>"), `I FAIL: line content: ${lines[0]}`);
    assert.strictEqual((r.output.match(/Notes \(optional/g) || []).length, 1, `I FAIL: exactly one Notes question (for the good task, none for the offender):\n${r.output}`);
    const offenderAt = r.output.indexOf('Fixture offender\n  [m]erged');
    const goodAt = r.output.indexOf('Fixture good\n  [m]erged');
    assert.ok(offenderAt !== -1 && goodAt > offenderAt, 'I FAIL: both prompts were asked, offender first');
    assert.ok(!r.output.slice(offenderAt, goodAt).includes('Notes (optional'), 'I FAIL: no Notes question between the offender prompt and the next task prompt');
    const ts = readUtf8(path.join(root, 'TASK_STATUS.md'));
    const activeSection = ts.slice(ts.indexOf('## Active tasks'), ts.indexOf('## Recently completed tasks'));
    assert.ok(/### T-9300[^\n]*\n- \*\*Status:\*\* qa_passed/.test(activeSection), `I FAIL: the offender stays at qa_passed in Active tasks:\n${ts}`);
    const completed = ts.slice(ts.indexOf('## Recently completed tasks'));
    assert.ok(/### T-9301[^\n]*\n- \*\*Status:\*\* merged/.test(completed), `I FAIL: the good task is merged and moved:\n${ts}`);
    console.log(`Test I passed: interactive merged answer for the offender is declined with the line, no Notes question, task stays in Active tasks; the run continues and merges the good task -- "${lines[0].slice(lines[0].indexOf('T-9300'))}"`);
  }

  // -------------------------------------------------------------------------
  // E. one shared decision + the named mutant, on a COPY of the scripts dir
  // -------------------------------------------------------------------------
  const lib = readUtf8(path.join(LIVE_SCRIPTS_DIR, 'mavp-operator-lib.js'));
  assert.ok(/evidenceSatisfiesMergedCheck/.test(lib), 'E FAIL: the refusal helper must call the validator function');
  const validator = readUtf8(path.join(LIVE_SCRIPTS_DIR, 'mavp-validator.js'));
  const calls = validator.match(/evidenceSatisfiesMergedCheck\(/g) || [];
  assert.ok(calls.length >= 2, 'E FAIL: the validator check must call evidenceSatisfiesMergedCheck (definition + call)');

  const copyDir = path.join(TMP, 'scripts-mutant');
  fs.mkdirSync(copyDir, { recursive: true });
  for (const f of fs.readdirSync(LIVE_SCRIPTS_DIR)) {
    if (f.endsWith('.js')) fs.copyFileSync(path.join(LIVE_SCRIPTS_DIR, f), path.join(copyDir, f));
  }
  const mutantTarget = "const isArtifactType = verificationType && verificationType.toLowerCase() === 'artifact';";
  const copiedValidator = readUtf8(path.join(copyDir, 'mavp-validator.js'));
  // The same line also sits in getAcceptedEvidenceGuidance() (wording only), so the
  // mutation is anchored INSIDE evidenceSatisfiesMergedCheck -- the decision itself.
  const fnAt = copiedValidator.indexOf('function evidenceSatisfiesMergedCheck(');
  assert.ok(fnAt !== -1, 'E FAIL: evidenceSatisfiesMergedCheck not found in the validator');
  const lineAt = copiedValidator.indexOf(mutantTarget, fnAt);
  assert.ok(lineAt !== -1, 'E FAIL: the mutation target line was not found inside evidenceSatisfiesMergedCheck');
  writeUtf8(
    path.join(copyDir, 'mavp-validator.js'),
    copiedValidator.slice(0, lineAt) + 'const isArtifactType = true;' + copiedValidator.slice(lineAt + mutantTarget.length)
  );

  // Refusal under the mutant: an artifact line on a manual task is wrongly accepted.
  const mRoot = makeRoot([{ id: 'T-9060', status: 'qa_passed', type: 'manual', evidence: 'artifact: docs/AUDIT.md' }]);
  const live = setStatus(['T-9060', 'merged'], mRoot);
  assert.strictEqual(live.status, 1, 'E FAIL (green): the live code must refuse the artifact line on a manual task');
  const mutant = setStatus(['T-9060', 'merged'], mRoot, copyDir);
  assert.ok(!/cannot move to/.test(mutant.output), `E FAIL (red): under the mutant the refusal must go silent:\n${mutant.output}`);

  // T-949: the same named mutant silences --rescope-task and --close-session
  // --mark-merged (they decide through the same function), and the live source refuses.
  const rsRoot = makeRoot([{ id: 'T-9062', status: 'qa_passed', type: 'manual', evidence: 'artifact: docs/AUDIT.md' }]);
  const rsLive = rescopeTask(['T-9062', '--status', 'merged'], rsRoot);
  assert.strictEqual(rsLive.status, 1, `E FAIL (green, rescope): the live code must refuse the artifact line on a manual task:\n${rsLive.output}`);
  const rsMutant = rescopeTask(['T-9062', '--status', 'merged'], rsRoot, copyDir);
  assert.ok(!/cannot move to/.test(rsMutant.output), `E FAIL (red, rescope): under the mutant the refusal must go silent:\n${rsMutant.output}`);
  const csRoot = makeGitRoot([{ id: 'T-9063', status: 'qa_passed', type: 'manual', evidence: 'artifact: docs/AUDIT.md' }]);
  const csLive = closeSession(['--non-interactive', '--mark-merged', 'T-9063', '--summary', 'x'], csRoot);
  assert.strictEqual(csLive.status, 1, `E FAIL (green, close-session): the live code must refuse the artifact line on a manual task:\n${csLive.output}`);
  const csMutant = closeSession(['--non-interactive', '--mark-merged', 'T-9063', '--summary', 'x'], csRoot, copyDir);
  assert.ok(!/cannot move to/.test(csMutant.output), `E FAIL (red, close-session): under the mutant the refusal must go silent:\n${csMutant.output}`);

  // Validator finding under the mutant: the same shape stops being a finding.
  const vRoot = makeRoot([{ id: 'T-9061', status: 'merged', type: 'manual', evidence: 'artifact: docs/AUDIT.md' }]);
  const vLive = validatorOutput(vRoot);
  assert.ok(/merged_missing_commit_field/.test(vLive.output), `E FAIL (green): live validator must flag the shape:\n${vLive.output}`);
  const vMutant = validatorOutput(vRoot, copyDir);
  assert.ok(!/merged_missing_commit_field/.test(vMutant.output), `E FAIL (red): under the mutant the validator finding must disappear:\n${vMutant.output}`);
  console.log('Test E passed: refusal and validator share one decision; the artifact-for-every-type mutant silences both [red], the live source does not [green]');

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\nAll T-945 assertions passed.');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
