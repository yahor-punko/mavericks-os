'use strict';
// T-807: --agent prefers the stored PROCESS_STATE.json next_action while its task is
// an eligible candidate, normalises the "none"/empty placeholder to null, and emits
// the additive next_action_source field.
//
// Part 1 exercises resolveNextAction()/computeNextAction() against a scratch BACKLOG.md
// (dependency gating reads BACKLOG.md from ROOT, fixed at module load).
// Part 2 runs the real `--agent` script as a subprocess against scratch projects.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');

const BASE = path.join(process.env.CLAUDE_SCRATCHPAD || os.tmpdir(), `test-next-action-stored-${process.pid}-${Date.now()}`);
fs.mkdirSync(BASE, { recursive: true });
process.on('exit', () => fs.rmSync(BASE, { recursive: true, force: true }));

function backlog(blocks) {
  return '# BACKLOG\n\n## Active Wave\n\n' + blocks.map(b =>
    `### ${b.id} — ${b.title}\n- **Status:** ${b.status}\n- **Owner role:** ${b.owner || 'developer'}\n` +
    (b.dep ? `- **Depends on:** ${b.dep}\n` : '') + '\n').join('');
}
function taskStatus(blocks) {
  return '# TASK_STATUS\n\n## Active tasks\n\n' + blocks.map(b =>
    `### ${b.id} — ${b.title}\n- **Status:** ${b.status}\n- **Owner:** ${b.owner || 'developer'}\n- **Evidence:** none\n\n`).join('');
}
function makeProject(name, blocks, state) {
  const dir = path.join(BASE, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'BACKLOG.md'), backlog(blocks), 'utf8');
  fs.writeFileSync(path.join(dir, 'TASK_STATUS.md'), taskStatus(blocks), 'utf8');
  fs.writeFileSync(path.join(dir, 'PROCESS_STATE.json'), JSON.stringify(state, null, 2) + '\n', 'utf8');
  return dir;
}
function runAgent(dir) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'mavp-operator-agent.js')], {
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: dir }, encoding: 'utf8',
  });
  const out = r.stdout || '';
  const start = out.indexOf('{');
  assert.ok(start >= 0, `agent produced no JSON: ${out} ${r.stderr}`);
  return JSON.parse(out.slice(start));
}

// ---- Part 1: resolveNextAction on a scratch BACKLOG ----------------------
const DEP_ROOT = makeProject('unit', [
  { id: 'T-1', title: 'task A', status: 'planned' },
  { id: 'T-2', title: 'task B', status: 'planned' },
  { id: 'T-3', title: 'task D', status: 'planned', dep: 'T-9' }, // T-9 never merged
  { id: 'T-4', title: 'task E', status: 'planned', dep: 'T-1' }, // T-1 planned, not merged
], { wave: 1 });
process.env.MAVERICKS_PROJECT_ROOT = DEP_ROOT;
const { resolveNextAction, computeNextAction, normalizeStaticNextAction } = require('./mavp-operator-agent.js');

const planned = [
  { id: 'T-1', title: 'task A', status: 'planned', owner: 'developer' },
  { id: 'T-2', title: 'task B', status: 'planned', owner: 'developer' },
  { id: 'T-3', title: 'task D', status: 'planned', owner: 'developer' },
  { id: 'T-4', title: 'task E', status: 'planned', owner: 'developer' },
];
const merged = [{ id: 'T-7', title: 'done', status: 'merged', owner: 'developer' }];

{ // Test 1: stored B (eligible, second in order) is emitted verbatim
  const stored = 'T-2 → developer → do B second-step';
  const r = resolveNextAction(merged, planned, stored);
  assert.strictEqual(r.value, stored, 'Test 1 FAIL: eligible stored directive must be emitted verbatim');
  assert.strictEqual(r.source, 'stored');
  assert.strictEqual(computeNextAction(merged, planned, stored), stored);
  console.log('Test 1 passed: eligible stored directive emitted verbatim, source=stored');
}
{ // Test 2: stored C where C is merged -> computed A
  const r = resolveNextAction(merged, planned, 'T-7 → developer → stale step');
  assert.strictEqual(r.value, 'T-1 → developer → task A', 'Test 2 FAIL');
  assert.strictEqual(r.source, 'computed');
  console.log('Test 2 passed: ineligible stored directive replaced by computed candidate');
}
{ // Test 3: stored task depends on an unmerged task -> A's directive
  for (const id of ['T-3', 'T-4']) {
    const r = resolveNextAction(merged, planned, `${id} → developer → blocked step`);
    assert.strictEqual(r.value, 'T-1 → developer → task A', `Test 3 FAIL for ${id}`);
    assert.strictEqual(r.source, 'computed');
  }
  console.log('Test 3 passed: stored directive with unmerged dependency is not preferred');
}
{ // Test 4: in-flight stored task is eligible even when a higher-priority task exists
  const active = [
    { id: 'T-5', title: 'in dev', status: 'in_progress', owner: 'developer' },
    { id: 'T-6', title: 'needs qa', status: 'ready_for_qa', owner: 'qa' },
  ];
  const stored = 'T-5 → developer → keep going';
  assert.strictEqual(resolveNextAction(active, [], stored).value, stored, 'Test 4 FAIL');
  assert.strictEqual(resolveNextAction(active, [], null).value, 'T-6 → qa → needs qa');
  console.log('Test 4 passed: in-flight stored directive preferred over higher-ranked in-flight task');
}
{ // Test 5: no candidates -> fallback; none/empty normalised
  assert.deepStrictEqual(resolveNextAction([], [], 'Open next wave'), { value: 'Open next wave', source: 'fallback' });
  for (const v of ['none', 'None', '  NONE  ', '', '   ', null, undefined]) {
    assert.strictEqual(normalizeStaticNextAction(v), null, `Test 5 FAIL: ${JSON.stringify(v)}`);
    assert.deepStrictEqual(resolveNextAction([], [], v), { value: null, source: null });
  }
  assert.strictEqual(normalizeStaticNextAction('T-1 → x'), 'T-1 → x');
  console.log('Test 5 passed: fallback source, and none/empty placeholders normalise to null');
}

{ // Test 8 (T-850): dependency present only under an archived heading counts when terminal-completed
  const archived = (id, status) =>
    `\n## Wave 1 — Archived (mid-wave)\n\n### ${id} — archived dep\n- **Status:** ${status}\n- **Owner role:** developer\n\n`;
  const blockFor = (id, dep) =>
    `### ${id} — gated ${id}\n- **Status:** planned\n- **Owner role:** developer\n- **Depends on:** ${dep}\n\n`;
  const origBacklog = fs.readFileSync(path.join(DEP_ROOT, 'BACKLOG.md'), 'utf8');
  const plannedGated = id => [{ id, title: `gated ${id}`, status: 'planned', owner: 'developer' }];
  try {
    for (const [status, expected] of [['merged', true], ['runtime_verified', true], ['deployed_dev', true],
      ['deployed_prod', true], ['deprecated', false], ['deferred', false], ['planned', false]]) {
      fs.writeFileSync(path.join(DEP_ROOT, 'BACKLOG.md'),
        '# BACKLOG\n\n## Active Wave\n\n' + blockFor('T-20', 'T-21') + archived('T-21', status), 'utf8');
      const r = resolveNextAction([], plannedGated('T-20'), null);
      assert.strictEqual(r.value, expected ? 'T-20 → developer → gated T-20' : null,
        `Test 8 FAIL: archived dep status ${status} expected satisfied=${expected}, got ${JSON.stringify(r)}`);
    }
  } finally {
    fs.writeFileSync(path.join(DEP_ROOT, 'BACKLOG.md'), origBacklog, 'utf8');
  }
  console.log('Test 8 passed: archived-section dependency satisfied only for merged/runtime_verified/deployed_*');
}

// ---- Part 2: real --agent subprocess ------------------------------------
{ // Test 6: JSON next_action null + generated PROCESS_STATE.md "- none"
  const dir = makeProject('agent-none', [], { wave: 1, stage: 'execution', next_action: null });
  fs.writeFileSync(path.join(dir, 'PROCESS_STATE.md'),
    '# PROCESS_STATE\n\n## Next expected handoff\n- none\n', 'utf8');
  const out = runAgent(dir);
  assert.ok(!('next_action_unverified' in out), 'Test 6 FAIL: next_action_unverified must be absent');
  assert.ok(out.next_action == null || !/^none$/i.test(out.next_action), 'Test 6 FAIL: next_action must never be "none"');
  assert.ok(!('next_action_source' in out), 'Test 6 FAIL: no source when next_action is null');
  console.log('Test 6 passed: --agent emits no next_action_unverified / "none" for the generated placeholder');
}
{ // Test 7: adopter case — stored T-993 (second planned) beats first planned T-990
  const dir = makeProject('agent-stored', [
    { id: 'T-990', title: 'first planned', status: 'planned' },
    { id: 'T-993', title: 'later planned', status: 'planned' },
  ], { wave: 1, stage: 'execution', next_action: 'T-993 → developer → do the second-step' });
  const out = runAgent(dir);
  assert.strictEqual(out.next_action, 'T-993 → developer → do the second-step', 'Test 7 FAIL');
  assert.strictEqual(out.next_action_source, 'stored');
  assert.ok(!('next_action_unverified' in out));
  const dir2 = makeProject('agent-computed', [
    { id: 'T-990', title: 'first planned', status: 'planned' },
    { id: 'T-993', title: 'later planned', status: 'planned', dep: 'T-995' },
  ], { wave: 1, stage: 'execution', next_action: 'T-993 → developer → blocked' });
  const out2 = runAgent(dir2);
  assert.strictEqual(out2.next_action, 'T-990 → developer → first planned', 'Test 7b FAIL');
  assert.strictEqual(out2.next_action_source, 'computed');
  console.log('Test 7 passed: --agent emits stored directive (source=stored) / computed when ineligible');
}

{ // Test 9 (T-850): --agent keeps the stored directive when its dependency was archived as merged
  const makeArchivedProject = (name, archivedStatus, state) => {
    const dir = path.join(BASE, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'BACKLOG.md'),
      '# BACKLOG\n\n## Active Wave\n\n' +
      '### T-1 — first task\n- **Status:** planned\n- **Owner role:** developer\n- **Depends on:** T-9\n\n' +
      '### T-2 — second task\n- **Status:** planned\n- **Owner role:** developer\n\n' +
      '## Wave 1 — Archived (mid-wave)\n\n' +
      `### T-9 — archived dep\n- **Status:** ${archivedStatus}\n- **Owner role:** developer\n\n`, 'utf8');
    fs.writeFileSync(path.join(dir, 'TASK_STATUS.md'),
      '# TASK_STATUS\n\n## Active tasks\n\n' +
      '### T-1 — first task\n- **Status:** planned\n- **Owner:** developer\n- **Evidence:** none\n\n' +
      '### T-2 — second task\n- **Status:** planned\n- **Owner:** developer\n- **Evidence:** none\n\n' +
      '## Recently completed tasks\n\n' +
      `### T-9 — archived dep\n- **Status:** ${archivedStatus}\n- **Owner:** developer\n- **Evidence:** commit: abc1234\n\n`, 'utf8');
    fs.writeFileSync(path.join(dir, 'PROCESS_STATE.json'),
      JSON.stringify({ wave: 1, stage: 'execution', ...state }, null, 2) + '\n', 'utf8');
    return dir;
  };
  const stored = 'T-1 → developer → do it first';
  const a = runAgent(makeArchivedProject('arch-merged', 'merged', { next_action: stored }));
  assert.strictEqual(a.next_action, stored, 'Test 9 FAIL: stored directive must survive archived-merged dependency');
  assert.strictEqual(a.next_action_source, 'stored');
  const b = runAgent(makeArchivedProject('arch-deferred', 'deferred', { next_action: stored }));
  assert.strictEqual(b.next_action, 'T-2 → developer → second task', 'Test 9b FAIL');
  assert.strictEqual(b.next_action_source, 'computed');
  const c = runAgent(makeArchivedProject('arch-nostored', 'merged', { next_action: null }));
  assert.strictEqual(c.next_action, 'T-1 → developer → first task', 'Test 9c FAIL');
  assert.strictEqual(c.next_action_source, 'computed');
  console.log('Test 9 passed: --agent stored directive survives archived-merged dependency; deferred does not');
}

// ---- T-924: next_action_displaced ----------------------------------------
{ // Test 10: stored T-5 depends on T-4 (qa_passed); T-6 is eligible -> computed T-6 + displaced
  const stored = 'T-5 → developer → do X';
  const blocks = [
    { id: 'T-4', title: 'dep', status: 'qa_passed' },
    { id: 'T-5', title: 'gated', status: 'planned', dep: 'T-4' },
    { id: 'T-6', title: 'eligible', status: 'planned' },
  ];
  const out = runAgent(makeProject('displaced-dep', blocks, { wave: 1, stage: 'execution', next_action: stored }));
  assert.strictEqual(out.next_action, 'T-6 → developer → eligible', 'Test 10 FAIL: computed candidate must still win');
  assert.strictEqual(out.next_action_source, 'computed');
  assert.deepStrictEqual(out.next_action_displaced, { stored, task: 'T-5', reason: 'depends on T-4 (qa_passed)' }, 'Test 10 FAIL: displaced shape');
  // with T-4 merged the directive is emitted stored and the field is absent
  const out2 = runAgent(makeProject('displaced-dep-merged', [{ ...blocks[0], status: 'merged' }, blocks[1], blocks[2]],
    { wave: 1, stage: 'execution', deploy_contours: 0, next_action: stored }));
  assert.strictEqual(out2.next_action, stored, 'Test 10b FAIL');
  assert.strictEqual(out2.next_action_source, 'stored');
  assert.ok(!('next_action_displaced' in out2), 'Test 10b FAIL: displaced must be absent when stored wins');
  console.log('Test 10 passed: displaced reports each unmet dependency with its status; absent once the dependency merged');
}
{ // Test 11: absent when no stored directive, no leading task id, or stale; reasons for other statuses
  const eligible = { id: 'T-6', title: 'eligible', status: 'planned' };
  const gone = (name, next_action, extra) => runAgent(makeProject(name, [eligible, ...(extra || [])], { wave: 1, stage: 'execution', deploy_contours: 0, next_action }));
  for (const [name, na] of [['no-stored', null], ['no-id', 'finish the release notes'], ['stale', 'T-9 → developer → old']]) {
    const o = gone(`displaced-${name}`, na, name === 'stale' ? [{ id: 'T-9', title: 'old', status: 'merged' }] : []);
    assert.strictEqual(o.next_action, 'T-6 → developer → eligible', `Test 11 FAIL: ${name}`);
    assert.ok(!('next_action_displaced' in o), `Test 11 FAIL: displaced must be absent for ${name}`);
    if (name === 'stale') assert.strictEqual(o.next_action_stale, true);
  }
  const blocked = gone('displaced-blocked', 'T-8 → developer → x', [{ id: 'T-8', title: 'parked', status: 'blocked' }]);
  assert.strictEqual(blocked.next_action_displaced.reason, 'status is blocked, not an eligible candidate', 'Test 11 FAIL: status reason');
  const missing = gone('displaced-missing', 'T-77 → developer → x');
  assert.strictEqual(missing.next_action_displaced.reason, 'not found in BACKLOG.md', 'Test 11 FAIL: not-found reason');
  const multi = gone('displaced-multi', 'T-5 → developer → x', [
    { id: 'T-3', title: 'a', status: 'planned' }, { id: 'T-4', title: 'b', status: 'qa_passed' },
    { id: 'T-5', title: 'gated', status: 'planned', dep: 'T-3, T-4' }]);
  assert.strictEqual(multi.next_action_displaced.reason, 'depends on T-3 (planned), T-4 (qa_passed)', 'Test 11 FAIL: each unmet dependency named');
  // unit level: displaced key never present on the fallback / null results (also covered by Test 5 deepStrictEqual)
  assert.ok(!('displaced' in resolveNextAction(merged, planned, 'T-2 → developer → do B')), 'Test 11 FAIL: no displaced when stored wins');
  console.log('Test 11 passed: displaced absent for no/leading-id-less/stale directive; status and not-found reasons');
}

// ---- T-977: next lifecycle actor in the computed action; dependency-first choice ----
{ // Test 12: actor rule per status (unit) — unlisted statuses stay byte-identical to the owner form
  const expectedActor = {
    dev_done: ['main_agent', 'promote from dev_done: Parser'],
    ux_passed: ['main_agent', 'promote from ux_passed: Parser'],
    security_passed: ['main_agent', 'promote from security_passed: Parser'],
    ready_for_qa: ['qa', 'Parser'],
    qa_in_progress: ['qa', 'Parser'],
    ux_review: ['ux', 'Parser'],
    security_review: ['security-reviewer', 'Parser'],
  };
  for (const [status, [actor, action]] of Object.entries(expectedActor)) {
    const r = resolveNextAction([{ id: 'T-40', title: 'Parser', status, owner: 'developer' }], [], null);
    assert.strictEqual(r.value, `T-40 → ${actor} → ${action}`, `Test 12 FAIL: ${status}`);
    assert.strictEqual(r.source, 'computed');
  }
  for (const status of ['in_progress', 'needs_fix', 'ux_needs_fix', 'security_needs_fix']) {
    const r = resolveNextAction([{ id: 'T-40', title: 'Parser', status, owner: 'developer' }], [], null);
    assert.strictEqual(r.value, 'T-40 → developer → Parser', `Test 12 FAIL: ${status} must stay owner form`);
  }
  assert.strictEqual(resolveNextAction([], [{ id: 'T-1', title: 'task A', status: 'planned', owner: 'architect' }], null).value,
    'T-1 → architect → task A', 'Test 12 FAIL: planned must stay owner form');
  console.log('Test 12 passed: actor rule per status; planned/in_progress/needs_fix/ux_needs_fix/security_needs_fix keep the owner');
}
{ // Test 13: stored eligible task still wins verbatim; no stored directive keeps the same winner
  const active = [
    { id: 'T-1', title: 'Design', status: 'dev_done', owner: 'architect' },
    { id: 'T-2', title: 'Build', status: 'in_progress', owner: 'developer' },
  ];
  const stored = 'T-2 → operator → some stored wording';
  assert.deepStrictEqual(resolveNextAction(active, [], stored), { value: stored, source: 'stored' }, 'Test 13 FAIL: stored wins verbatim');
  assert.strictEqual(resolveNextAction(active, [], null).value, 'T-1 → main_agent → promote from dev_done: Design', 'Test 13 FAIL: same winner, actor rendered');
  console.log('Test 13 passed: eligible stored directive verbatim; unchanged winner without one');
}
{ // Test 14 (--agent, the architect-executed fixture): displaced stored directive prefers its unmet dependencies
  const stored = 'T-012 → operator → confirm the importer cutover window';
  const blocks = [
    { id: 'T-001', title: 'Design brief for the importer', status: 'dev_done', owner: 'architect' },
    { id: 'T-035', title: 'Parser', status: 'dev_done' },
    { id: 'T-037', title: 'Writer', status: 'dev_done' },
    { id: 'T-012', title: 'Cutover window', status: 'planned', dep: 'T-035, T-037' },
  ];
  const out = runAgent(makeProject('dep-first', blocks, { wave: 1, stage: 'execution', next_action: stored }));
  assert.strictEqual(out.next_action, 'T-035 → main_agent → promote from dev_done: Parser', 'Test 14 FAIL: next_action');
  assert.strictEqual(out.next_action_source, 'computed');
  assert.deepStrictEqual(out.next_action_displaced,
    { stored, task: 'T-012', reason: 'depends on T-035 (dev_done), T-037 (dev_done)' }, 'Test 14 FAIL: displaced unchanged');
  assert.strictEqual(out.next_action_unverified, undefined, 'Test 14 FAIL: still a directive');
  // without the stored directive the pre-change winner (first by rank and order) is unchanged
  const out2 = runAgent(makeProject('dep-first-nostored', blocks, { wave: 1, stage: 'execution', next_action: null }));
  assert.strictEqual(out2.next_action, 'T-001 → main_agent → promote from dev_done: Design brief for the importer', 'Test 14 FAIL: no-stored winner');
  // a dependency that is not a candidate (qa_passed) leaves the top-ranked candidate in charge
  const out3 = runAgent(makeProject('dep-first-noncandidate', [blocks[0],
    { id: 'T-035', title: 'Parser', status: 'qa_passed' }, { ...blocks[3], dep: 'T-035' }],
    { wave: 1, stage: 'execution', next_action: stored }));
  assert.strictEqual(out3.next_action, 'T-001 → main_agent → promote from dev_done: Design brief for the importer', 'Test 14 FAIL: non-candidate dependency');
  console.log('Test 14 passed: displaced stored directive chooses among its unmet candidate dependencies first');
}

console.log('All T-807 tests passed');
