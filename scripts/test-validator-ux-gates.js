'use strict';
// T-860 — validator ux_gate check: `visual_without_ux` and `ux_evidence_missing`.
//
// Builds fixture BACKLOG.md + TASK_STATUS.md pairs and runs the validator CLI
// as a subprocess (`node scripts/mavp-validator.js <fixtureDir>`), asserting
// on the finding names in its output and on its exit code. Cases cover both
// spellings of the Requires ux field, the evidence-token boundary (`linux:`
// prose must not satisfy it), and the Active-Wave-only / skip-status scope.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const os = require('node:os');
const { spawnSync, execFileSync } = require('node:child_process');

const { getFieldMultiline, extractCommitEntriesFromEvidence } = require('./mavp-validator.js');

const VALIDATOR_PATH = path.join(__dirname, 'mavp-validator.js');

function backlogBlock({ id, status, verification, requiresLine, extra = '' }) {
  return `### ${id} — Fixture task ${id}
- **Status:** ${status}
- **Owner role:** developer
- **Verification type:** ${verification}
- **Repo:** fixture-repo
${requiresLine ? `${requiresLine}\n` : ''}${extra}`;
}

// after: raw lines appended right under the Evidence line (T-1065 list-item forms).
function taskStatusBlock({ id, status, evidence, after = '' }) {
  return `### ${id} — Fixture task ${id}
- **Status:** ${status}
- **Owner:** developer
- **Verification type:** visual
- **Repo:** fixture-repo
- **Last verified by:** —
- **Evidence:** ${evidence}
${after ? `${after}\n` : ''}- **Notes:** —
`;
}

// activeBlocks: backlog blocks under Active Wave; archivedBlocks: under an archived wave heading.
function runFixture({ activeBlocks = [], archivedBlocks = [], taskStatusBlocks = [] }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't860-ux-gate-'));
  const backlog = `# BACKLOG

## Selection rules

- unblockers first

## Active Wave

${activeBlocks.join('\n')}
${archivedBlocks.length ? `\n## Wave 1\n\n${archivedBlocks.join('\n')}\n` : ''}`;
  const taskStatus = `# TASK_STATUS

## Active tasks

${taskStatusBlocks.join('\n')}
## Recently completed tasks
`;
  fs.writeFileSync(path.join(tmpDir, 'BACKLOG.md'), backlog, 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'TASK_STATUS.md'), taskStatus, 'utf8');
  const result = spawnSync('node', [VALIDATOR_PATH, tmpDir], { encoding: 'utf8' });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  const out = `${result.stdout || ''}${result.stderr || ''}`;
  return { out, code: result.status };
}

function count(out, name) {
  return (out.match(new RegExp(name, 'g')) || []).length;
}

// 1. Visual Active-Wave task without Requires ux: exactly one visual_without_ux, exit 1.
{
  const { out, code } = runFixture({
    activeBlocks: [backlogBlock({ id: 'T-900', status: 'in_progress', verification: 'visual' })],
    taskStatusBlocks: [taskStatusBlock({ id: 'T-900', status: 'in_progress', evidence: '—' })],
  });
  assert.strictEqual(count(out, 'visual_without_ux'), 1, `case 1: expected exactly one visual_without_ux:\n${out}`);
  assert.strictEqual(code, 1, `case 1: expected exit 1, got ${code}:\n${out}`);
}

// 2. Same task with the template spelling `Requires UX review: true`: no finding.
{
  const { out } = runFixture({
    activeBlocks: [backlogBlock({ id: 'T-900', status: 'in_progress', verification: 'visual', requiresLine: '- **Requires UX review:** true' })],
    taskStatusBlocks: [taskStatusBlock({ id: 'T-900', status: 'in_progress', evidence: '—' })],
  });
  assert.strictEqual(count(out, 'visual_without_ux'), 0, `case 2: unexpected visual_without_ux:\n${out}`);
}

// 2b. Same with the written spelling `Requires ux: true`, and a mixed-case `Visual`.
{
  const { out } = runFixture({
    activeBlocks: [backlogBlock({ id: 'T-900', status: 'in_progress', verification: 'Visual', requiresLine: '- **Requires ux:** true' })],
    taskStatusBlocks: [taskStatusBlock({ id: 'T-900', status: 'in_progress', evidence: '—' })],
  });
  assert.strictEqual(count(out, 'visual_without_ux'), 0, `case 2b: unexpected visual_without_ux:\n${out}`);
}

// 2c. Mixed-case verification type `Visual` without the field still fires.
{
  const { out } = runFixture({
    activeBlocks: [backlogBlock({ id: 'T-900', status: 'in_progress', verification: 'Visual' })],
    taskStatusBlocks: [taskStatusBlock({ id: 'T-900', status: 'in_progress', evidence: '—' })],
  });
  assert.strictEqual(count(out, 'visual_without_ux'), 1, `case 2c: expected one visual_without_ux:\n${out}`);
}

// 3. requires ux task at qa_passed, Evidence without a ux: line: ux_evidence_missing.
const uxTask = (status) => backlogBlock({ id: 'T-901', status, verification: 'visual', requiresLine: '- **Requires ux:** true' });
{
  const { out } = runFixture({
    activeBlocks: [uxTask('qa_passed')],
    taskStatusBlocks: [taskStatusBlock({ id: 'T-901', status: 'qa_passed', evidence: 'commit: abc1234' })],
  });
  assert.strictEqual(count(out, 'ux_evidence_missing'), 1, `case 3: expected one ux_evidence_missing:\n${out}`);
  assert.ok(/ux: <pass\|needs_fix> frames: <id> viewed: <n img>\/<m txt>\/<k unopened>/.test(out),
    `case 3: suggestedAction should name the ux: line form:\n${out}`);
}

// 4. Same with a real ux: line: no finding.
{
  const { out } = runFixture({
    activeBlocks: [uxTask('qa_passed')],
    taskStatusBlocks: [taskStatusBlock({ id: 'T-901', status: 'qa_passed', evidence: 'ux: pass frames: f-2026-11-03 viewed: 12 img/4 txt/0 unopened' })],
  });
  assert.strictEqual(count(out, 'ux_evidence_missing'), 0, `case 4: unexpected ux_evidence_missing:\n${out}`);
}

// 5. Evidence with only `linux: ok` (and `flux:`) still yields ux_evidence_missing.
{
  const { out } = runFixture({
    activeBlocks: [uxTask('qa_passed')],
    taskStatusBlocks: [taskStatusBlock({ id: 'T-901', status: 'qa_passed', evidence: 'linux: ok flux: fine' })],
  });
  assert.strictEqual(count(out, 'ux_evidence_missing'), 1, `case 5: expected one ux_evidence_missing:\n${out}`);
}

// 5b. Statuses before ux_passed (e.g. ux_review) do not fire ux_evidence_missing.
{
  const { out } = runFixture({
    activeBlocks: [uxTask('ux_review')],
    taskStatusBlocks: [taskStatusBlock({ id: 'T-901', status: 'ux_review', evidence: '—' })],
  });
  assert.strictEqual(count(out, 'ux_evidence_missing'), 0, `case 5b: unexpected ux_evidence_missing at ux_review:\n${out}`);
}

// 5c. A terminal (merged) requires-ux task in the Active Wave without ux: evidence fires.
{
  const { out } = runFixture({
    activeBlocks: [uxTask('merged')],
    taskStatusBlocks: [taskStatusBlock({ id: 'T-901', status: 'merged', evidence: 'commit: abc1234' })],
  });
  assert.strictEqual(count(out, 'ux_evidence_missing'), 1, `case 5c: expected one ux_evidence_missing for merged:\n${out}`);
}

// 5d. T-907: a bold `**ux:**` label followed by content satisfies the gate.
{
  const { out } = runFixture({
    activeBlocks: [uxTask('qa_passed')],
    taskStatusBlocks: [taskStatusBlock({ id: 'T-901', status: 'qa_passed', evidence: 'commit: abc1234 **ux:** pass frames: f1 viewed: 2 img/0 txt/0 unopened' })],
  });
  assert.strictEqual(count(out, 'ux_evidence_missing'), 0, `case 5d: bold ux label with content must not fire:\n${out}`);
}

// 5e. T-907: bold label at the very start of the Evidence text also satisfies it.
{
  const { out } = runFixture({
    activeBlocks: [uxTask('qa_passed')],
    taskStatusBlocks: [taskStatusBlock({ id: 'T-901', status: 'qa_passed', evidence: '**ux:** pass frames: f1 viewed: 2 img/0 txt/0 unopened' })],
  });
  assert.strictEqual(count(out, 'ux_evidence_missing'), 0, `case 5e: leading bold ux label must not fire:\n${out}`);
}

// 5f. T-907: an EMPTY bold label (nothing after it) still yields the finding,
// and the warning text names both accepted label forms.
{
  const { out } = runFixture({
    activeBlocks: [uxTask('qa_passed')],
    taskStatusBlocks: [taskStatusBlock({ id: 'T-901', status: 'qa_passed', evidence: 'commit: abc1234 **ux:**' })],
  });
  assert.strictEqual(count(out, 'ux_evidence_missing'), 1, `case 5f: empty bold label must still fire:\n${out}`);
  assert.ok(out.includes('**ux:**') && /ux: <content>/.test(out), `case 5f: message should name both accepted label forms:\n${out}`);
}

// 5g. T-907: `requires_ux: true` prose and `flux:` / `linux:` still yield the finding.
for (const [label, evidence] of [['requires_ux', 'requires_ux: true'], ['flux', 'flux: ok'], ['linux', 'linux: ok'], ['bold-linux', 'a**ux:** pass']]) {
  const { out } = runFixture({
    activeBlocks: [uxTask('qa_passed')],
    taskStatusBlocks: [taskStatusBlock({ id: 'T-901', status: 'qa_passed', evidence })],
  });
  assert.strictEqual(count(out, 'ux_evidence_missing'), 1, `case 5g (${label}): expected one ux_evidence_missing:\n${out}`);
}

// 5h. T-907: a requires-ux task at runtime_verified is judged like merged (needs ux evidence).
{
  const { out } = runFixture({
    activeBlocks: [uxTask('runtime_verified')],
    taskStatusBlocks: [taskStatusBlock({ id: 'T-901', status: 'runtime_verified', evidence: 'commit: abc1234' })],
  });
  assert.strictEqual(count(out, 'ux_evidence_missing'), 1, `case 5h: runtime_verified without ux must fire:\n${out}`);
}

// 6. A visual task under an archived `## Wave N` heading yields no finding.
{
  const { out } = runFixture({
    activeBlocks: [backlogBlock({ id: 'T-902', status: 'in_progress', verification: 'runtime' })],
    archivedBlocks: [backlogBlock({ id: 'T-800', status: 'merged', verification: 'visual' })],
    taskStatusBlocks: [taskStatusBlock({ id: 'T-902', status: 'in_progress', evidence: '—' })],
  });
  assert.strictEqual(count(out, 'visual_without_ux'), 0, `case 6: archived visual task fired visual_without_ux:\n${out}`);
  assert.strictEqual(count(out, 'ux_evidence_missing'), 0, `case 6: unexpected ux_evidence_missing:\n${out}`);
}

// 7. A deprecated visual task yields no finding.
{
  const { out } = runFixture({
    activeBlocks: [backlogBlock({ id: 'T-903', status: 'deprecated', verification: 'visual' })],
  });
  assert.strictEqual(count(out, 'visual_without_ux'), 0, `case 7: deprecated visual task fired:\n${out}`);
}

// 7b. A deferred visual task and a superseded visual task yield no finding.
{
  const { out } = runFixture({
    activeBlocks: [
      backlogBlock({ id: 'T-904', status: 'deferred', verification: 'visual' }),
      backlogBlock({ id: 'T-905', status: 'in_progress', verification: 'visual', extra: '- **Superseded by:** T-906\n' }),
    ],
  });
  assert.strictEqual(count(out, 'visual_without_ux'), 0, `case 7b: deferred/superseded fired:\n${out}`);
}

// ---------------------------------------------------------------------------
// T-1065 - ux evidence written as its own top-level list item under Evidence.
// Expected values come from the acceptance criteria, not from observed output.
// ---------------------------------------------------------------------------
const UX_ITEM = '- **ux:** pass frames: f1 viewed: 2 img/0 txt/0 unopened';
const qaPassedUx = () => [uxTask('qa_passed')];

// Criterion 1: Evidence holds a commit, the next line is the bold-ux list item -> no finding.
{
  const { out } = runFixture({
    activeBlocks: qaPassedUx(),
    taskStatusBlocks: [taskStatusBlock({ id: 'T-901', status: 'qa_passed', evidence: 'commit: abc1234', after: UX_ITEM })],
  });
  assert.strictEqual(count(out, 'ux_evidence_missing'), 0, `T-1065 (1): list-item ux evidence must not fire:\n${out}`);
}

// Criterion 2: the finding stays for each negative shape.
for (const [label, after, other] of [
  ['empty list item', '- **ux:**', null],
  ['empty list item with trailing spaces', '- **ux:**   ', null],
  ['bold linux label', '- **linux:** pass frames: f1', null],
  ['plain Requires ux field', '- **Requires ux:** true', null],
  ['item standing in another task block', '', '- **ux:** pass frames: f1'],
]) {
  const blocks = [taskStatusBlock({ id: 'T-901', status: 'qa_passed', evidence: 'commit: abc1234', after })];
  if (other) blocks.push(taskStatusBlock({ id: 'T-902', status: 'qa_passed', evidence: 'commit: abc1234', after: other }));
  const { out } = runFixture({ activeBlocks: qaPassedUx(), taskStatusBlocks: blocks });
  assert.strictEqual(count(out, 'ux_evidence_missing'), 1, `T-1065 (2) ${label}: expected one ux_evidence_missing:\n${out}`);
}
// The same item placed in the block of the task that is NOT requires-ux does not reach the requires-ux task.
{
  const { out } = runFixture({
    activeBlocks: [uxTask('qa_passed'), backlogBlock({ id: 'T-902', status: 'qa_passed', verification: 'runtime' })],
    taskStatusBlocks: [
      taskStatusBlock({ id: 'T-901', status: 'qa_passed', evidence: 'commit: abc1234' }),
      taskStatusBlock({ id: 'T-902', status: 'qa_passed', evidence: 'commit: abc1234', after: UX_ITEM }),
    ],
  });
  assert.strictEqual(count(out, 'ux_evidence_missing'), 1, `T-1065 (2) neighbour block: expected exactly one ux_evidence_missing (T-901):\n${out}`);
}

// Criterion 3: the three forms accepted today still pass, including an indented sub-bullet.
for (const [label, evidence, after] of [
  ['plain inline', 'commit: abc1234 ux: pass frames: f1', ''],
  ['bold inline', 'commit: abc1234 **ux:** pass frames: f1', ''],
  ['indented sub-bullet', 'commit: abc1234', '  - **ux:** pass frames: f1'],
  ['indented plain sub-bullet', 'commit: abc1234', '  - ux: pass frames: f1'],
]) {
  const { out } = runFixture({
    activeBlocks: qaPassedUx(),
    taskStatusBlocks: [taskStatusBlock({ id: 'T-901', status: 'qa_passed', evidence, after })],
  });
  assert.strictEqual(count(out, 'ux_evidence_missing'), 0, `T-1065 (3) ${label}: must not fire:\n${out}`);
}

// Criterion 4: every other check that reads the ux line gives the same verdict for both forms.
// The validator's ux-line readers (grep of getUxEvidenceText): ux_evidence_missing (above),
// verified_at_missing, and the verified_at read of evidence_not_on_final_commit.
function verdictsFor(evidence, after) {
  const { out } = runFixture({
    activeBlocks: qaPassedUx(),
    taskStatusBlocks: [taskStatusBlock({ id: 'T-901', status: 'qa_passed', evidence, after })],
  });
  return { ux: count(out, 'ux_evidence_missing'), vam: count(out, 'verified_at_missing') };
}
{
  // verified_at_missing: token inside the ux item vs inside the inline ux text.
  const inline = verdictsFor('commit: abc1234 ux: pass frames: f1 verified_at: abc1234', '');
  const item = verdictsFor('commit: abc1234', '- **ux:** pass frames: f1 verified_at: abc1234');
  assert.deepStrictEqual(inline, { ux: 0, vam: 0 }, 'T-1065 (4) verified_at_missing inline form must pass');
  assert.deepStrictEqual(item, inline, 'T-1065 (4) verified_at_missing: list-item form must give the inline verdict');
  // Negative twin: no token anywhere -> the finding stays for both forms.
  const inlineNo = verdictsFor('commit: abc1234 ux: pass frames: f1', '');
  const itemNo = verdictsFor('commit: abc1234', UX_ITEM);
  assert.deepStrictEqual(inlineNo, { ux: 0, vam: 1 }, 'T-1065 (4) verified_at_missing inline without token must fire');
  assert.deepStrictEqual(itemNo, inlineNo, 'T-1065 (4) verified_at_missing: list-item form without token must fire like inline');
  // A deploy_verified_at token in the item does not satisfy it, same as inline.
  const itemDeploy = verdictsFor('commit: abc1234', '- **ux:** pass deploy_verified_at: abc1234');
  assert.deepStrictEqual(itemDeploy, { ux: 0, vam: 1 }, 'T-1065 (4) deploy_verified_at in the item must not satisfy verified_at_missing');
}

// evidence_not_on_final_commit: real git repo; V precedes a later content commit C.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't1065-final-'));
  const cfg = path.join(tmp, 'empty-gitconfig');
  fs.writeFileSync(cfg, '', 'utf8');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'fixture@example.invalid']);
  git(['config', 'user.name', 'Test Fixture']);
  const commit = (text) => {
    fs.writeFileSync(path.join(tmp, 'src.txt'), text, 'utf8');
    git(['add', '-A']);
    git(['commit', '-q', '--no-verify', '-m', text.trim()]);
    return git(['rev-parse', 'HEAD']);
  };
  const v = commit('verified\n');
  const c = commit('changed after the final pass\n');
  const runFinal = (evidence, after) => {
    fs.writeFileSync(path.join(tmp, 'BACKLOG.md'), `# BACKLOG\n\n## Active Wave\n\n${uxTask('qa_passed')}`, 'utf8');
    fs.writeFileSync(path.join(tmp, 'TASK_STATUS.md'), `# TASK_STATUS\n\n## Active tasks\n\n${taskStatusBlock({ id: 'T-901', status: 'qa_passed', evidence, after })}\n## Recently completed tasks\n`, 'utf8');
    const r = spawnSync(process.execPath, [VALIDATOR_PATH, tmp, '--json'], { cwd: tmp, encoding: 'utf8', env });
    const findings = JSON.parse(r.stdout).comparison.findings;
    return findings.filter((f) => f.checkName === 'evidence_not_on_final_commit').length;
  };
  const inline = runFinal(`commit: ${c} ux: pass frames: f1 verified_at: ${v}`, '');
  const item = runFinal(`commit: ${c}`, `- **ux:** pass frames: f1 verified_at: ${v}`);
  assert.strictEqual(inline, 1, 'T-1065 (4) evidence_not_on_final_commit inline form: expected the one finding (commit after V)');
  assert.strictEqual(item, inline, 'T-1065 (4) evidence_not_on_final_commit: list-item form must give the inline verdict');
  // Clean twin: commit == V -> no finding for both forms.
  assert.strictEqual(runFinal(`commit: ${v} ux: pass frames: f1 verified_at: ${v}`, ''), 0, 'T-1065 (4) inline clean twin');
  assert.strictEqual(runFinal(`commit: ${v}`, `- **ux:** pass frames: f1 verified_at: ${v}`), 0, 'T-1065 (4) list-item clean twin');
  fs.rmSync(tmp, { recursive: true, force: true });
}

// Criterion 5: message and suggested action name the list-item form.
{
  const { out } = runFixture({
    activeBlocks: qaPassedUx(),
    taskStatusBlocks: [taskStatusBlock({ id: 'T-901', status: 'qa_passed', evidence: 'commit: abc1234' })],
  });
  assert.ok(count(out, 'ux_evidence_missing') === 1 && out.includes('- **ux:** <content>') && /list item/.test(out),
    `T-1065 (5): the finding must name the list-item form:\n${out}`);
  const sa = out.split('\n').filter((l) => /list item/.test(l));
  assert.ok(sa.length >= 1, 'T-1065 (5): at least one output line names the list item');
}

// Criterion 6: the Evidence text read by non-ux checks is unchanged for a block holding such an item.
{
  const block = taskStatusBlock({ id: 'T-901', status: 'qa_passed', evidence: 'commit: abc1234 docs: docs/FOO.md', after: '- **ux:** pass commit: deadbee1 frames: f1' });
  const evidence = getFieldMultiline(block, 'Evidence');
  assert.strictEqual(evidence, 'commit: abc1234 docs: docs/FOO.md', `T-1065 (6): Evidence text must stop before the ux item, got ${JSON.stringify(evidence)}`);
  assert.deepStrictEqual(extractCommitEntriesFromEvidence(evidence).map((e) => e.hash), ['abc1234'], 'T-1065 (6): commit extraction must not see the ux item');
  assert.ok(!evidence.includes('ux:'), 'T-1065 (6): the item must not leak into the Evidence text');
}

console.log('All T-860 ux_gate assertions passed.');
