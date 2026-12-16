'use strict';
// Regression test: T-995 — --handoff prints the same "recent work not on main"
// block as --close-session and writes a `Work not on main at handoff` section
// into HANDOFF.md carrying the same entries. With an empty list HANDOFF.md is
// byte-identical to what the command produced before the section existed.
//
// The byte-identity pin works two ways: (1) the section headings of an
// empty-list HANDOFF.md are exactly the pre-T-995 list, and (2) a HANDOFF.md
// written with entries, once the new section is cut out, equals the empty-list
// file written from the same inputs (timestamp line normalised).

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const fixtures = require('./test-worktree-recent-work.js');
const { listRecentWorktreeWork, formatRecentWorktreeWork } = require('./mavp-operator-lib.js');
const { buildHandoff } = require('./mavp-operator-handoff.js');

const HANDOFF_SCRIPT = path.join(__dirname, 'mavp-operator-handoff.js');
const HEADLINE = 'Linked worktrees with recent work not on main';
const SECTION = '## Work not on main at handoff';
const PRE_T995_HEADINGS = [
  '## Active task context', '## Recent git changes', '## Changed files (since last commit)',
  '## EXECUTION_LOG tail (last 40 lines)',
];

function runHandoff(dir, extraArgs = []) {
  const r = spawnSync(process.execPath, [HANDOFF_SCRIPT, ...extraArgs], {
    cwd: dir, env: { ...process.env, MAVERICKS_PROJECT_ROOT: dir, MAVERICKS_SCRIPTS: __dirname }, encoding: 'utf8',
  });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', file: fs.readFileSync(path.join(dir, 'HANDOFF.md'), 'utf8') };
}

const headings = (text) => text.split('\n').filter((l) => /^## /.test(l));
const dropTimestamp = (text) => text.replace(/^# MavP Handoff — .*$/m, '# MavP Handoff — <t>');

// Case 1 — entries present: printed block and HANDOFF.md section carry the same entries.
{
  const fx = fixtures.makeRecentFixture();
  fixtures.addDirtyNow(fx);
  fixtures.addUnintegratedNow(fx);
  const r = runHandoff(fx.mainDir, ['--notes', 'operator wrote this']);
  assert.strictEqual(r.status, 0, `Case 1 FAIL: exit ${r.status}\n${r.stderr}`);
  const entries = listRecentWorktreeWork(fx.mainDir);
  const fmt = formatRecentWorktreeWork(entries, fx.mainDir);
  assert.strictEqual(entries.length, 2, 'Case 1 FAIL: fixture has two recent entries');
  assert.ok(r.stdout.includes(HEADLINE), `Case 1 FAIL: block printed:\n${r.stdout}`);
  assert.ok(r.file.includes(SECTION), 'Case 1 FAIL: section written to HANDOFF.md');
  const section = r.file.slice(r.file.indexOf(SECTION)).split('\n## ')[0];
  for (const e of entries) {
    assert.ok(r.stdout.includes(e.branch), `Case 1 FAIL: stdout names ${e.branch}`);
    assert.ok(section.includes(e.branch), `Case 1 FAIL: section names ${e.branch}`);
  }
  for (const line of fmt.entryLines) {
    assert.ok(r.stdout.includes(line.split(' — last change')[0]), 'Case 1 FAIL: stdout entry');
    assert.ok(section.includes(line.split(' — last change')[0]), 'Case 1 FAIL: section entry');
  }
  assert.ok(section.includes('the chat must not be ended') && section.includes('Session close with sub-agents in flight'), 'Case 1 FAIL: rule text in section');
  assert.ok(r.stdout.indexOf(HEADLINE) > r.stdout.indexOf('HANDOFF.md written to'), 'Case 1 FAIL: block follows the written line');
  assert.deepStrictEqual(headings(r.file), [...PRE_T995_HEADINGS, SECTION, '## Operator notes'], 'Case 1 FAIL: section sits before Operator notes');

  // Cutting the section out yields exactly the empty-list output for the same inputs.
  const without = r.file.replace(/\n## Work not on main at handoff\n[\s\S]*?(?=\n## Operator notes)/, '');
  assert.ok(!without.includes(SECTION), 'Case 1 FAIL: section removed for comparison');
  const aged = fixtures.makeRecentFixture();
  fixtures.addDirtyOld(aged);
  fixtures.addUnintegratedOld(aged);
  const empty = runHandoff(aged.mainDir, ['--notes', 'operator wrote this']);
  assert.strictEqual(empty.stdout.includes(HEADLINE), false, 'Case 1 FAIL: empty list prints no block');
  assert.strictEqual(empty.file.includes('Work not on main'), false, 'Case 1 FAIL: empty list writes no section');
  const norm = (t) => dropTimestamp(t).replace(/^- (Task|Status|Owner|Wave|Next action|Blockers): .*$/gm, '').replace(/^[0-9a-f]{7,} .*$/gm, '<git-line>');
  assert.strictEqual(norm(without), norm(empty.file), 'Case 1 FAIL: file minus the section must equal the empty-list file');
  fixtures.cleanup(fx);
  fixtures.cleanup(aged);
  console.log('Case 1 passed: block printed and section written with the same entries; the rest of HANDOFF.md equals an empty-list run.');
}

// Case 2 — empty list: byte-identical pre-T-995 output, pinned in-process.
{
  const data = { workflow_state: { active_task: 'T-007', task_status: 'in_progress', owner: 'developer', wave: 3, wave_status: 'execution', next_action: 'do the thing', blockers: ['b1'] } };
  const base = buildHandoff(data, 'n');
  // The log tail is the surrounding repository's own file content, so the heading checks skip it (up to the new section or the notes).
  const own = (t) => { const l = t.split('\n'); const cut = [SECTION, '## Operator notes'].map((h) => l.lastIndexOf(h)).filter((i) => i >= 0); return l.slice(0, l.indexOf(PRE_T995_HEADINGS[3]) + 1).concat(cut.length ? l.slice(Math.min(...cut)) : []).join('\n'); };
  assert.strictEqual(buildHandoff(data, 'n', null), base, 'Case 2 FAIL: null recent work is byte-identical');
  assert.strictEqual(buildHandoff(data, 'n', formatRecentWorktreeWork([])), base, 'Case 2 FAIL: an empty list formats to null and changes nothing');
  assert.deepStrictEqual(headings(own(base)), [...PRE_T995_HEADINGS, '## Operator notes'], 'Case 2 FAIL: pre-T-995 section list');
  assert.ok(base.endsWith('\nn\n'), 'Case 2 FAIL: still ends in a single newline');
  assert.ok(!own(base).includes(SECTION), 'Case 2 FAIL: no section');
  const noNotes = buildHandoff(data, null);
  assert.deepStrictEqual(headings(own(noNotes)), PRE_T995_HEADINGS, 'Case 2 FAIL: without notes');
  assert.ok(noNotes.endsWith('\n') && !noNotes.endsWith('\n\n'), 'Case 2 FAIL: single trailing newline');
  console.log('Case 2 passed: with an empty list the HANDOFF.md content is byte-identical to the pre-T-995 composition.');
}

// Case 3 — a root that is not a repository, and an unresolvable main ref: no block, no section, completes.
{
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t995-nogit-'));
  const src = fixtures.makeRecentFixture();
  for (const f of ['BACKLOG.md', 'TASK_STATUS.md', 'PROCESS_STATE.json', 'PROCESS_STATE.md']) fs.copyFileSync(path.join(src.mainDir, f), path.join(plain, f));
  const r = runHandoff(plain);
  assert.strictEqual(r.status, 0, `Case 3 FAIL: not-a-repository handoff completes, got ${r.status}\n${r.stderr}`);
  assert.ok(!r.stdout.includes(HEADLINE) && !r.file.includes(SECTION), 'Case 3 FAIL: nothing for a non-repository');

  const master = fixtures.makeRecentFixture('master');
  fixtures.addDirtyNow(master);
  const rm = runHandoff(master.mainDir);
  assert.strictEqual(rm.status, 0, `Case 3 FAIL: unresolvable main ref handoff completes, got ${rm.status}\n${rm.stderr}`);
  assert.ok(!rm.stdout.includes(HEADLINE) && !rm.file.includes(SECTION), 'Case 3 FAIL: nothing for an unresolvable main ref');
  fs.rmSync(plain, { recursive: true, force: true });
  fixtures.cleanup(src);
  fixtures.cleanup(master);
  console.log('Case 3 passed: a non-repository root and an unresolvable main ref give no block, no section, and exit 0.');
}

console.log('All T-995 handoff assertions passed.');
