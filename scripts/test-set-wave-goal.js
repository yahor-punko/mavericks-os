'use strict';
// T-819 — --set-wave-goal operator command.
//
// Covers (expected values come from the T-819 contract, not from observation):
//   1. set: a text argument is written verbatim to PROCESS_STATE.json wave_goal
//      and PROCESS_STATE.md is regenerated to show it.
//   2. clear: an empty-string argument sets wave_goal to null.
//   3. missing argument: exit 1 with a usage line, PROCESS_STATE.json and
//      PROCESS_STATE.md byte-unchanged (refusal happens before any read/write).
//   4. other keys unchanged: after a set, every key other than wave_goal and
//      last_updated is byte-identical (serialised) to the fixture's value.
//   5. wrapper dispatch: the canonical wrapper routes --set-wave-goal and lists
//      it in --help.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');

const SCRIPTS_DIR = __dirname;
const SCRIPT = path.join(SCRIPTS_DIR, 'mavp-operator-set-wave-goal.js');
const WRAPPER = path.join(SCRIPTS_DIR, 'mavp-operator');

const readUtf8 = (p) => fs.readFileSync(p, 'utf8');
const writeUtf8 = (p, c) => fs.writeFileSync(p, c, 'utf8');

function run(args, root) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: root },
    encoding: 'utf8',
  });
  return { status: r.status, output: `${r.stdout || ''}${r.stderr || ''}` };
}

const FIXTURE_STATE = {
  initiative: 'test initiative',
  stage: 'execution',
  wave: 7,
  wave_status: 'execution',
  wave_goal: 'old goal',
  wave_strategy_note: 'keep me',
  parked_waves: ['Wave 2 - parked'],
  active_slices: ['T-001'],
  next_action: 'T-001 -> developer -> do the thing',
  blocker: null,
  stage_owner: 'main_agent',
  last_task_id: 3,
  last_updated: '2026-01-01',
  deploy_contours: 0,
  rechecks: [{ id: 'RC-1', task: 'T-001', title: 'x', due: '2030-01-01', armed_at: '2026-01-01' }],
};

function writeFixture(root) {
  writeUtf8(path.join(root, 'PROCESS_STATE.json'), JSON.stringify(FIXTURE_STATE, null, 2) + '\n');
  writeUtf8(path.join(root, 'PROCESS_STATE.md'), '<!-- auto-generated -->\nstale placeholder\n');
}

const stateOf = (root) => JSON.parse(readUtf8(path.join(root, 'PROCESS_STATE.json')));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 't819-fixture-'));

// Test 1: set
{
  writeFixture(ROOT);
  const { status, output } = run(['Ship the goal-scoped wave'], ROOT);
  // A bare fixture has no BACKLOG.md, so the exit status is not under test here; assert on the artifacts.
  assert.ok(/Wave goal set: Ship the goal-scoped wave/.test(output), `Test 1 FAIL: expected a set confirmation (exit ${status}):\n${output}`);
  assert.strictEqual(stateOf(ROOT).wave_goal, 'Ship the goal-scoped wave', 'Test 1 FAIL: wave_goal not written verbatim');
  const md = readUtf8(path.join(ROOT, 'PROCESS_STATE.md'));
  assert.ok(!/stale placeholder/.test(md), 'Test 1 FAIL: PROCESS_STATE.md was not regenerated');
  // generateProcessStateMd() does not render wave_goal (outside T-819's scope), so
  // regeneration is evidenced by the generator's own header and sections instead.
  assert.ok(md.includes('# PROCESS_STATE') && md.includes('## Wave\n7'), `Test 1 FAIL: PROCESS_STATE.md is not the regenerated form:\n${md}`);
  console.log('Test 1 passed: text argument sets wave_goal and regenerates PROCESS_STATE.md');
}

// Test 2: clear
{
  writeFixture(ROOT);
  const { output } = run([''], ROOT);
  assert.ok(/Wave goal cleared/.test(output), `Test 2 FAIL: expected a cleared confirmation:\n${output}`);
  assert.strictEqual(stateOf(ROOT).wave_goal, null, 'Test 2 FAIL: empty string must set wave_goal to null');
  console.log('Test 2 passed: empty string sets wave_goal to null');
}

// Test 3: missing argument refuses before any read or write
{
  writeFixture(ROOT);
  const jsonBefore = readUtf8(path.join(ROOT, 'PROCESS_STATE.json'));
  const mdBefore = readUtf8(path.join(ROOT, 'PROCESS_STATE.md'));
  const { status, output } = run([], ROOT);
  assert.strictEqual(status, 1, `Test 3 FAIL: expected exit 1 for a missing argument, got ${status}:\n${output}`);
  assert.ok(/Usage: --set-wave-goal/.test(output), `Test 3 FAIL: expected a usage line, got:\n${output}`);
  assert.strictEqual(readUtf8(path.join(ROOT, 'PROCESS_STATE.json')), jsonBefore, 'Test 3 FAIL: PROCESS_STATE.json changed');
  assert.strictEqual(readUtf8(path.join(ROOT, 'PROCESS_STATE.md')), mdBefore, 'Test 3 FAIL: PROCESS_STATE.md changed');
  console.log('Test 3 passed: missing argument exits 1 with usage, artifacts byte-unchanged');
}

// Test 4: no other key changes
{
  writeFixture(ROOT);
  run(['A new goal'], ROOT);
  const after = stateOf(ROOT);
  const skip = new Set(['wave_goal', 'last_updated']);
  for (const key of Object.keys(FIXTURE_STATE)) {
    if (skip.has(key)) continue;
    assert.strictEqual(
      JSON.stringify(after[key]),
      JSON.stringify(FIXTURE_STATE[key]),
      `Test 4 FAIL: key "${key}" changed`
    );
  }
  const extra = Object.keys(after).filter((k) => !(k in FIXTURE_STATE));
  assert.deepStrictEqual(extra, [], `Test 4 FAIL: unexpected new keys: ${extra.join(', ')}`);
  console.log('Test 4 passed: only wave_goal (and last_updated) change');
}

// Test 5: canonical wrapper lists and dispatches the flag
{
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: ROOT };
  const help = spawnSync('bash', [WRAPPER, '--help'], { cwd: ROOT, env, encoding: 'utf8' });
  assert.ok(/--set-wave-goal/.test(help.stdout || ''), 'Test 5 FAIL: --help does not list --set-wave-goal');
  writeFixture(ROOT);
  const r = spawnSync('bash', [WRAPPER, '--set-wave-goal'], { cwd: ROOT, env, encoding: 'utf8' });
  assert.strictEqual(r.status, 1, `Test 5 FAIL: wrapper should dispatch and exit 1 on a missing argument, got ${r.status}`);
  assert.ok(/Usage: --set-wave-goal/.test(`${r.stdout}${r.stderr}`), 'Test 5 FAIL: wrapper did not reach the script usage line');
  console.log('Test 5 passed: canonical wrapper lists and dispatches --set-wave-goal');
}

// Test 6 (T-976): exit code after the write. Contract: 0 when the validator
// reports healthy or drifting (the drifting line still printed), 2 when it
// reports repair required; the missing-argument refusal (Test 3) stays 1.
{
  const mkProject = (name, state) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `t976-${name}-`));
    writeUtf8(path.join(root, 'BACKLOG.md'), '# Backlog\n\n## Active Wave\n\n### T-001 — First task\n- **Status:** planned\n- **Owner role:** developer\n- **Verification type:** artifact\n- **Repo:** fixture\n');
    writeUtf8(path.join(root, 'TASK_STATUS.md'), '# Task Status\n\n## Active tasks\n\n### T-001 — First task\n- **Status:** planned\n- **Owner role:** developer\n- **Verification type:** artifact\n- **Evidence:** none yet\n');
    writeUtf8(path.join(root, 'PROCESS_STATE.json'), JSON.stringify(Object.assign({
      initiative: 'fixture', stage: 'execution', wave: 1, wave_status: 'execution', active_slices: [],
      next_action: 'noop', blocker: null, stage_owner: 'main_agent', last_task_id: 1, last_updated: '2026-01-01',
    }, state), null, 2) + '\n');
    return root;
  };
  const drift = mkProject('goal-drift', { active_slices: ['T-099'] });
  const rDrift = run(['Drifting goal'], drift);
  assert.strictEqual(rDrift.status, 0, `Test 6a FAIL: expected exit 0 on a drifting fixture, got ${rDrift.status}:\n${rDrift.output}`);
  assert.ok(/Validator: drifting \(exit 1\)/.test(rDrift.output), `Test 6a FAIL: the drifting line must still be printed:\n${rDrift.output}`);
  assert.strictEqual(stateOf(drift).wave_goal, 'Drifting goal', 'Test 6a FAIL: the goal must have been written');

  const repair = mkProject('goal-repair', { next_action: 'Push v9.9.9 which is currently live and has 12 commits ahead' });
  const rRepair = run(['Repair goal'], repair);
  assert.strictEqual(rRepair.status, 2, `Test 6b FAIL: expected exit 2 on a repair-required fixture, got ${rRepair.status}:\n${rRepair.output}`);
  console.log('Test 6 passed: drifting fixture exits 0 with the drifting line, repair-required fixture exits 2');
  for (const r of [drift, repair]) fs.rmSync(r, { recursive: true, force: true });
}

fs.rmSync(ROOT, { recursive: true, force: true });
console.log('\nAll T-819 assertions passed.');
