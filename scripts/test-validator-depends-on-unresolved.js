'use strict';
// T-1023 — depends_on_unresolved: the validator warns when an open Active Wave
// task's `Depends on:` value holds text other than task ids (computeNextAction()
// in mavp-operator-agent.js silently drops such text).
//
// Each case builds a fixture BACKLOG.md + TASK_STATUS.md pair, runs the validator
// CLI as a subprocess (`node scripts/mavp-validator.js <fixtureDir>`) and asserts
// on the exit code and the findings printed.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');

const VALIDATOR_PATH = path.join(__dirname, 'mavp-validator.js');
const CHECK = 'depends_on_unresolved';

function backlogTask(id, status, dependsOn) {
  return `### ${id} — Fixture task ${id}
- **Status:** ${status}
- **Owner role:** developer
- **Verification type:** artifact
- **Repo:** fixture-repo
${dependsOn === undefined ? '' : `- **Depends on:** ${dependsOn}\n`}`;
}

function statusTask(id, status) {
  const evidence = ['merged', 'deprecated'].includes(status) ? 'commit: abcdef1' : '—';
  return `### ${id} — Fixture task ${id}
- **Status:** ${status}
- **Owner:** developer
- **Verification type:** artifact
- **Repo:** fixture-repo
- **Last verified by:** —
- **Evidence:** ${evidence}
- **Notes:** —
`;
}

// tasks: [{ id, status, dependsOn }]; deprecated tasks are left out of TASK_STATUS
// (the validator exempts them) and merged ones carry evidence so no other finding fires.
function run(tasks) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't1023-fixture-'));
  const backlog = `# BACKLOG

## Selection rules

- unblockers first

## Active Wave

${tasks.map((t) => backlogTask(t.id, t.status, t.dependsOn)).join('\n')}`;
  const taskStatus = `# TASK_STATUS

## Active tasks

${tasks.filter((t) => t.status !== 'deprecated').map((t) => statusTask(t.id, t.status)).join('\n')}
## Recently completed tasks
`;
  fs.writeFileSync(path.join(root, 'BACKLOG.md'), backlog, 'utf8');
  fs.writeFileSync(path.join(root, 'TASK_STATUS.md'), taskStatus, 'utf8');
  const result = spawnSync('node', [VALIDATOR_PATH, root], { encoding: 'utf8' });
  fs.rmSync(root, { recursive: true, force: true });
  const out = `${result.stdout || ''}${result.stderr || ''}`;
  // A finding prints as a header line naming the check plus indented detail lines;
  // each entry below is the header joined with its three detail lines.
  const all = out.split('\n');
  const lines = [];
  all.forEach((l, i) => {
    if (l.startsWith('- [') && l.endsWith(`] ${CHECK}`)) lines.push(all.slice(i, i + 4).join('\n'));
  });
  return { out, code: result.status, lines };
}

// (1) Text after an id: exactly one warning for the task, quoting the text, exit 1.
{
  const { out, code, lines } = run([
    { id: 'T-001', status: 'planned', dependsOn: '—' },
    { id: 'T-002', status: 'planned', dependsOn: 'T-001, Some title text' },
  ]);
  assert.strictEqual(lines.length, 1, `(1) FAIL: expected exactly one ${CHECK} line, got ${lines.length}:\n${out}`);
  assert.ok(lines[0].includes('T-002'), `(1) FAIL: finding must name T-002:\n${lines[0]}`);
  assert.ok(lines[0].includes('"Some title text"'), `(1) FAIL: finding must quote "Some title text":\n${lines[0]}`);
  assert.ok(/Warnings: 1\b/.test(out), `(1) FAIL: expected exactly one warning in the summary:\n${out}`);
  assert.strictEqual(code, 1, `(1) FAIL: expected exit 1 (drifting), got ${code}:\n${out}`);
}

// (2) Accepted forms: em-dash, plain hyphen, single id, two ids, absent field.
{
  const { out, code, lines } = run([
    { id: 'T-001', status: 'planned', dependsOn: '—' },
    { id: 'T-002', status: 'planned', dependsOn: '-' },
    { id: 'T-003', status: 'planned', dependsOn: 'T-001' },
    { id: 'T-004', status: 'planned', dependsOn: 'T-001, T-002' },
    { id: 'T-005', status: 'planned', dependsOn: undefined },
  ]);
  assert.strictEqual(lines.length, 0, `(2) FAIL: unexpected ${CHECK} finding:\n${out}`);
  assert.strictEqual(code, 0, `(2) FAIL: expected exit 0, got ${code}:\n${out}`);
}

// (3) The same text on a merged or deprecated task is not reported.
for (const status of ['merged', 'deprecated']) {
  const { out, lines } = run([
    { id: 'T-001', status: 'planned', dependsOn: '—' },
    { id: 'T-002', status: status, dependsOn: 'T-001, Some title text' },
  ]);
  assert.strictEqual(lines.length, 0, `(3) FAIL (${status}): unexpected ${CHECK} finding:\n${out}`);
}

// (4) Text alone (no id) and an open status other than planned are reported too.
{
  const { out, lines } = run([
    { id: 'T-001', status: 'in_progress', dependsOn: 'Some title text' },
  ]);
  assert.strictEqual(lines.length, 1, `(4) FAIL: expected one ${CHECK} line for an in_progress task:\n${out}`);
  assert.ok(lines[0].includes('"Some title text"'), `(4) FAIL: must quote the text:\n${lines[0]}`);
}

console.log('All T-1023 depends_on_unresolved assertions passed.');
