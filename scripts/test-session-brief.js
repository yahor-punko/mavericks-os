'use strict';
// T-888: renderSessionBrief() (scripts/mavp-operator-lib.js) renders the
// operator-facing session brief the session-start skill used to describe in
// prose. Every assertion below states the contract (the old skill's rendering
// rules and the T-888 acceptance criteria), not whatever the function returned
// when first run.
//
// Covers:
//   1. Wave 7 / session 2 / declared permission mode / no wave goal / one
//      planned task: the required lines appear, and none of the lines that
//      belong to absent fields.
//   2. The permission-mode provenance suffix (declared and verified forms).
//   3. A due, overdue recheck renders with the overdue marker.
//   4. Empty task lists offer "Close wave N" and not "Continue current wave";
//      non-empty lists offer the reverse.
//   5. Conflict, tip, update notice, blocker and the three must-read lists.
//   6. First-run prompt only when firstRun and next_action is null.
//   7. `--agent --brief` end to end on a fixture project, and plain `--agent`
//      still prints parseable JSON.
//   8. The stored directive the computed next action did not use (T-924).
//   9. The validator line (T-1025): built from the validator's findings, with
//      the count per check name and the --validate route; never the old fixed
//      out-of-sync sentence and never a --close-session instruction.
//  10. Unpushed commits (T-1028): the additive unpushed_commits key and one
//      brief line, counted from local refs; the validator line repeats no counts.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');

const { renderSessionBrief } = require('./mavp-operator-lib.js');

function lines(text) {
  return text.split('\n');
}

const base = {
  wave: 7,
  wave_session: 2,
  permission_mode: 'bypassPermissions',
  permission_mode_source: 'settings_file',
  permission_mode_verified: false,
  initiative: 'X',
  wave_goal: null,
  active_slices: [],
  planned_tasks: [{ id: 'T-001', title: 'A', status: 'planned' }],
  next_action: 'T-001 → developer → do',
};

// 1. Required lines present, absent-field lines absent.
{
  const out = renderSessionBrief(base, { firstRun: false });
  const l = lines(out);
  for (const want of [
    '## Wave 7 — Session 2',
    'Permission mode: bypassPermissions (declared — source: settings_file, not verified this session)',
    'Initiative: X',
    'Wave goal: not set — agree one with the operator and record it with --set-wave-goal',
    '- T-001 (planned) — A',
    'Next action: T-001 → developer → do',
  ]) {
    assert.ok(l.includes(want), `Test 1 FAIL: missing line ${JSON.stringify(want)} in:\n${out}`);
  }
  for (const banned of ['Rechecks due', 'Must read:', 'Framework version']) {
    assert.ok(!out.includes(banned), `Test 1 FAIL: unexpected ${JSON.stringify(banned)} in:\n${out}`);
  }
  assert.ok(!out.includes('Restore prompt-free operation'), 'Test 1 FAIL: bypassPermissions must not get the tip');
  console.log('Test 1 passed: required lines present, absent-field lines absent');
}

// 2. Provenance suffix, both forms; session suffix omitted when absent/0.
{
  const verified = renderSessionBrief({ ...base, permission_mode_source: 'hook_payload', permission_mode_verified: true });
  assert.ok(lines(verified).includes('Permission mode: bypassPermissions (verified this session)'), `Test 2 FAIL (verified form):\n${verified}`);
  for (const ws of [null, 0, undefined]) {
    const out = renderSessionBrief({ ...base, wave_session: ws });
    assert.ok(lines(out).includes('## Wave 7'), `Test 2 FAIL: wave_session ${ws} must omit the session suffix:\n${out}`);
  }
  console.log('Test 2 passed: verified form and session-suffix omission');
}

// 3. Overdue recheck.
{
  const out = renderSessionBrief({ ...base, due_rechecks: [{ id: 'RC-1', task: 'T-9', title: 't', due: '2026-01-01', overdue: true }] });
  assert.ok(out.includes('- T-9 — t (due: 2026-01-01) ⚠ OVERDUE'), `Test 3 FAIL:\n${out}`);
  assert.ok(out.includes('Rechecks due'), 'Test 3 FAIL: callout heading missing');
  const notOverdue = renderSessionBrief({ ...base, due_rechecks: [{ id: 'RC-2', task: 'T-9', title: 't', due: '2026-01-01', overdue: false }] });
  assert.ok(notOverdue.includes('- T-9 — t (due: 2026-01-01)') && !notOverdue.includes('OVERDUE'), `Test 3 FAIL (not overdue):\n${notOverdue}`);
  const waveKeyed = renderSessionBrief({ ...base, due_rechecks: [{ id: 'RC-3', wave: 9, title: 'Wave 9 — external review', due: '2026-10-01', overdue: false }] });
  assert.ok(waveKeyed.includes('- Wave 9 — external review (due: 2026-10-01)'), `Test 3 FAIL (wave-keyed):\n${waveKeyed}`);
  console.log('Test 3 passed: recheck lines');
}

// 4. Options block for empty and non-empty lists.
{
  const empty = renderSessionBrief({ ...base, planned_tasks: [], active_slices: [] });
  assert.ok(empty.includes('Close wave 7'), `Test 4 FAIL: empty case lacks "Close wave 7":\n${empty}`);
  assert.ok(!empty.includes('Continue current wave'), 'Test 4 FAIL: empty case must not offer "Continue current wave"');
  assert.ok(!empty.includes('What would you like to do?'), 'Test 4 FAIL: empty case must not ask the three-option question');
  const nonEmpty = renderSessionBrief(base);
  assert.ok(nonEmpty.includes('Continue current wave') && !nonEmpty.includes('Close wave'), `Test 4 FAIL: non-empty case:\n${nonEmpty}`);
  const activeOnly = renderSessionBrief({ ...base, planned_tasks: undefined, active_slices: [{ id: 'T-2', title: 'B', status: 'in_progress' }] });
  assert.ok(activeOnly.includes('- T-2 (in_progress) — B') && activeOnly.includes('Continue current wave'), `Test 4 FAIL: active-only case:\n${activeOnly}`);
  console.log('Test 4 passed: options blocks');
}

// 5. Conflict, tip, update notice, blocker, must-read lists, counters.
{
  const out = renderSessionBrief({
    ...base,
    permission_mode: 'default',
    permission_mode_conflict: { project: 'default', user_global: 'bypassPermissions' },
    UPDATE_AVAILABLE: 'A newer framework is available.',
    blocker: 'PROCESS_STATE_WARNING',
    wave_goal: 'ship it',
    wave_summary: 'prior',
    wave_strategy_note: 'note',
    must_read: ['a.md'],
    must_read_oversized: [{ path: 'big.md', chars: 50000 }],
    must_read_framework: ['.claude/rules/x.md'],
    intake_untriaged: 3,
    skill_proposals_unreviewed: 2,
    feedback_answers_unacked: 1,
    reporting_write_skipped: { discriminator: 'linked_worktree', resolved_root: '/r', reason: 'x' },
  });
  for (const want of [
    '⚠ Permission mode conflict: project declares "default", user-global (~/.claude/settings.json) declares "bypassPermissions" — precedence between these is harness-owned; verify manually which one governed this session.',
    '> [!TIP] Restore prompt-free operation',
    '> [!NOTE] Framework version',
    '> A newer framework is available.',
    '⚠ Blocker: PROCESS_STATE_WARNING — stop and resolve it before other work',
    'Wave goal: ship it',
    'Previous wave: prior',
    'Strategy note: note',
    'Must read:',
    '- a.md',
    'Oversized (search, do not read whole):',
    '- big.md (50000 chars)',
    'Framework-managed (changed by the last update, not yours to review):',
    '- .claude/rules/x.md',
    '> [!NOTE] Intake: 3 untriaged adopter item(s) — run ./scripts/mavp-operator --intake',
    '> [!NOTE] Skill proposals: 2 awaiting a Decision in SKILL_PROPOSALS/ — review per docs/SKILL_OPTIMIZATION.md section 9',
    'Feedback answers: 1 — run ./scripts/mavp-operator --feedback --status',
    '> [!NOTE] Reporting writes skipped: /r is a never-a-project root (linked_worktree) — PROCESS_STATE.md was not regenerated. Set MAVERICKS_ALLOW_NEVER_PROJECT_ROOT=1 only if that write is intended.',
  ]) {
    assert.ok(lines(out).includes(want), `Test 5 FAIL: missing line ${JSON.stringify(want)} in:\n${out}`);
  }
  assert.ok(!out.includes('Wave goal: not set'), 'Test 5 FAIL: a set goal must not render the not-set line');
  // Order contract: mustRead -> oversized -> framework, each after the permission-mode block.
  const idx = (s) => out.indexOf(s);
  assert.ok(idx('Permission mode:') < idx('Initiative:') && idx('Must read:') < idx('Oversized') && idx('Oversized') < idx('Framework-managed'), `Test 5 FAIL: order:\n${out}`);
  console.log('Test 5 passed: conflict, tip, notices, blocker, must-read lists, counters');
}

// 6. First-run prompt.
{
  const first = renderSessionBrief({ ...base, planned_tasks: [], next_action: null }, { firstRun: true });
  assert.ok(first.includes('What are you building?'), `Test 6 FAIL: first-run prompt missing:\n${first}`);
  assert.ok(!first.includes('Next action: null') && !first.includes('Options:') && !first.includes('Close wave'), `Test 6 FAIL: first-run extras:\n${first}`);
  const firstWithAction = renderSessionBrief(base, { firstRun: true });
  assert.ok(!firstWithAction.includes('What are you building?') && firstWithAction.includes('Next action: T-001 → developer → do'), 'Test 6 FAIL: non-null next_action on first run follows the normal branches');
  const notFirst = renderSessionBrief({ ...base, planned_tasks: [], next_action: null }, { firstRun: false });
  assert.ok(!notFirst.includes('What are you building?') && !notFirst.includes('Next action: null'), `Test 6 FAIL: non-first-run:\n${notFirst}`);
  console.log('Test 6 passed: first-run prompt');
}

// 7. End to end through the real entry point, in a fixture project outside any git tree.
{
  const scratch = fs.mkdtempSync(path.join(process.env.CLAUDE_SCRATCHPAD || os.tmpdir(), 'test-session-brief-'));
  process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
  fs.writeFileSync(path.join(scratch, 'BACKLOG.md'), '# BACKLOG\n\n## Active Wave\n\n', 'utf8');
  fs.writeFileSync(path.join(scratch, 'TASK_STATUS.md'), '# TASK_STATUS\n\n## Active tasks\n\n', 'utf8');
  fs.writeFileSync(path.join(scratch, 'PROCESS_STATE.json'), JSON.stringify({
    initiative: 'Fixture initiative',
    stage: 'execution',
    wave: 7,
    wave_session: 2,
    wave_goal: null,
    active_slices: [],
    next_action: 'Open next wave',
    blocker: null,
    stage_owner: 'main_agent',
    last_task_id: 1,
    last_updated: '2026-01-01',
    deploy_contours: 0,
    rechecks: [],
  }, null, 2) + '\n', 'utf8');
  const env = {
    ...process.env,
    MAVERICKS_PROJECT_ROOT: scratch,
    MAVERICKS_USER_GLOBAL_SETTINGS_PATH: path.join(scratch, 'no-such-user-settings.json'),
  };
  const agent = path.join(__dirname, 'mavp-operator-agent.js');
  const brief = execFileSync('node', [agent, '--brief'], { cwd: scratch, env, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] });
  assert.ok(lines(brief).includes('## Wave 7 — Session 2'), `Test 7 FAIL: brief header missing:\n${brief}`);
  assert.ok(brief.includes('Initiative: Fixture initiative') && brief.includes('Next action: Open next wave') && brief.includes('Close wave 7'), `Test 7 FAIL: brief body:\n${brief}`);
  assert.throws(() => JSON.parse(brief), 'Test 7 FAIL: --brief output must not be JSON');
  const json = JSON.parse(execFileSync('node', [agent], { cwd: scratch, env, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] }));
  assert.strictEqual(json.wave, 7, 'Test 7 FAIL: plain --agent must still print the JSON object');
  console.log('Test 7 passed: --agent --brief prints the brief; plain --agent still prints JSON');
}

// 8 (T-924). The stored directive --agent did not use prints directly after the Next action line.
{
  const displaced = { stored: 'T-5 → developer → do X', task: 'T-5', reason: 'depends on T-4 (qa_passed)' };
  const l = lines(renderSessionBrief({ ...base, next_action_displaced: displaced }, { firstRun: false }));
  const i = l.indexOf('Next action: T-001 → developer → do');
  assert.ok(i >= 0, 'Test 8 FAIL: Next action line missing');
  assert.strictEqual(l[i + 1], 'Stored next action not used: T-5 → developer → do X — depends on T-4 (qa_passed)', `Test 8 FAIL: line after Next action:\n${l.join('\n')}`);
  const without = renderSessionBrief(base, { firstRun: false });
  assert.ok(!without.includes('Stored next action not used'), 'Test 8 FAIL: line must be absent without the field');
  console.log('Test 8 passed: displaced stored directive prints right after the Next action line');
}

// 9 (T-1025). The validator line is derived from the findings, not a constant.
// Expected values below come from the T-1025 acceptance criteria.
{
  const scratchRoot = fs.mkdtempSync(path.join(process.env.CLAUDE_SCRATCHPAD || os.tmpdir(), 'test-session-brief-validator-'));
  process.on('exit', () => fs.rmSync(scratchRoot, { recursive: true, force: true }));
  const agent = path.join(__dirname, 'mavp-operator-agent.js');

  // tasks: [id, status, verification type, extra BACKLOG bullets, TASK_STATUS evidence]
  function makeFixture(name, tasks) {
    const dir = path.join(scratchRoot, name);
    fs.mkdirSync(dir, { recursive: true });
    const backlog = tasks.map(([id, status, vt, extra]) =>
      `### ${id} — Fixture ${id}\n- **Status:** ${status}\n- **Owner role:** developer\n- **Verification type:** ${vt}\n- **Repo:** fixture\n${extra || ''}\n`).join('\n');
    const taskStatus = tasks.map(([id, status, vt, , evidence]) =>
      `### ${id} — Fixture ${id}\n- **Status:** ${status}\n- **Owner role:** developer\n- **Verification type:** ${vt}\n- **Evidence:** ${evidence || '—'}\n`).join('\n');
    fs.writeFileSync(path.join(dir, 'BACKLOG.md'), '# BACKLOG\n\n## Active Wave\n\n' + backlog, 'utf8');
    fs.writeFileSync(path.join(dir, 'TASK_STATUS.md'), '# TASK_STATUS\n\n## Active tasks\n\n' + taskStatus, 'utf8');
    fs.writeFileSync(path.join(dir, 'PROCESS_STATE.json'), JSON.stringify({
      initiative: 'Fixture initiative', stage: 'execution', wave: 1, wave_session: 1, wave_goal: null,
      active_slices: [], next_action: 'Open next wave', blocker: null, stage_owner: 'main_agent',
      last_task_id: 900 + tasks.length, last_updated: '2026-01-01', deploy_contours: 0, rechecks: [],
    }, null, 2) + '\n', 'utf8');
    return dir;
  }
  function runAgent(dir, extraArgs) {
    const env = {
      ...process.env,
      MAVERICKS_PROJECT_ROOT: dir,
      MAVERICKS_USER_GLOBAL_SETTINGS_PATH: path.join(scratchRoot, 'no-such-user-settings.json'),
    };
    return execFileSync('node', [agent, ...extraArgs], { cwd: dir, env, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] });
  }

  // (a) exit 1: two dev_done_without_qa warnings and one verified_at_missing warning, nothing else.
  const warnDir = makeFixture('warn', [
    ['T-901', 'dev_done', 'runtime'],
    ['T-902', 'dev_done', 'runtime'],
    ['T-903', 'qa_passed', 'visual', '- **Requires UX review:** true', 'ux: pass frames: a viewed: 1 img/0 txt/0 unopened'],
  ]);
  const warnJson = JSON.parse(runAgent(warnDir, []));
  const w = warnJson.WARNING;
  assert.strictEqual(typeof w, 'string', `Test 9a FAIL: WARNING missing: ${JSON.stringify(warnJson.WARNING)}`);
  for (const want of ['3', '2 dev_done_without_qa', '1 verified_at_missing', '--validate']) {
    assert.ok(w.includes(want), `Test 9a FAIL: WARNING lacks ${JSON.stringify(want)}: ${w}`);
  }
  for (const banned of ['out of sync', '--close-session']) {
    assert.ok(!w.includes(banned), `Test 9a FAIL: WARNING must not contain ${JSON.stringify(banned)}: ${w}`);
  }
  const d = warnJson.WARNING_DETAIL;
  for (const key of ['state', 'failures', 'warnings', 'divergences', 'next_action']) {
    assert.ok(key in d, `Test 9a FAIL: WARNING_DETAIL lost key ${key}: ${JSON.stringify(d)}`);
  }
  assert.deepStrictEqual(d.by_check, { dev_done_without_qa: 2, verified_at_missing: 1 }, `Test 9a FAIL: by_check: ${JSON.stringify(d.by_check)}`);
  assert.strictEqual(d.warnings, 3, 'Test 9a FAIL: warnings count');
  assert.strictEqual(d.divergences.length, 3, 'Test 9a FAIL: divergences length');
  assert.ok(d.next_action.includes('--validate') && !d.next_action.includes('--close-session') && !d.next_action.includes('out of sync'), `Test 9a FAIL: next_action: ${d.next_action}`);
  const warnBrief = runAgent(warnDir, ['--brief']);
  assert.ok(warnBrief.includes(w), `Test 9a FAIL: brief does not carry the WARNING text:\n${warnBrief}`);
  assert.ok(!warnBrief.includes('out of sync') && !warnBrief.includes('--close-session'), `Test 9a FAIL: brief names the old text:\n${warnBrief}`);

  // (b) exit 2: one failure-severity finding (a merged task with no commit evidence).
  const failDir = makeFixture('fail', [['T-901', 'merged', 'runtime']]);
  const failJson = JSON.parse(runAgent(failDir, []));
  const f = failJson.WARNING;
  assert.strictEqual(typeof f, 'string', 'Test 9b FAIL: WARNING missing');
  for (const want of ['REPAIR REQUIRED', '1', 'merged_missing_commit_field', '--validate']) {
    assert.ok(f.includes(want), `Test 9b FAIL: WARNING lacks ${JSON.stringify(want)}: ${f}`);
  }
  assert.ok(!f.includes('--close-session') && !f.includes('out of sync'), `Test 9b FAIL: WARNING names the old text: ${f}`);
  assert.strictEqual(failJson.blocker, 'PROCESS_STATE_WARNING', 'Test 9b FAIL: exit 2 must still latch the blocker');

  // (c) healthy: no warning.
  const okDir = makeFixture('ok', []);
  const okJson = JSON.parse(runAgent(okDir, []));
  assert.ok(!('WARNING' in okJson) && !('WARNING_DETAIL' in okJson), `Test 9c FAIL: healthy fixture carries a warning: ${JSON.stringify(okJson.WARNING)}`);
  console.log('Test 9 passed: validator line carries the total, the count per check and --validate; no out-of-sync or --close-session text; healthy stays silent');
}

// 10 (T-1028). Unpushed commits: the additive unpushed_commits key and one brief line, counted from local refs.
// Expected values come from the T-1028 acceptance criteria (6) and the T-1025 follow-up note on the validator suffix.
{
  // (a) the validator line no longer repeats the counts the WARNING text already carries; the pointer stays.
  const text = '2 issue(s) found: 2 dev_done_without_qa (run ./scripts/mavp-operator --validate)';
  const warned = renderSessionBrief({ ...base, WARNING: text, WARNING_DETAIL: { failures: 0, warnings: 2 } }, { firstRun: false });
  assert.ok(lines(warned).includes(`⚠ ${text} (per-task detail in ./scripts/mavp-operator --agent)`), `Test 10a FAIL: the WARNING line must be the text plus the pointer only:\n${warned}`);
  assert.ok(!/failure\(s\)|warning\(s\)/.test(warned), `Test 10a FAIL: the counts must not be repeated in a suffix:\n${warned}`);

  // (b) the line from the JSON key; absent at zero and when the key is absent.
  const some = renderSessionBrief({ ...base, unpushed_commits: { branch: 'main', upstream: 'origin/main', count: 3 } }, { firstRun: false });
  const line = lines(some).find((l) => l.includes('Unpushed commits'));
  assert.ok(line && line.includes('3 on main') && line.includes('upstream origin/main') && line.includes('as of the last fetch'), `Test 10b FAIL: unpushed line: ${line}`);
  for (const absent of [undefined, { branch: 'main', upstream: 'origin/main', count: 0 }]) {
    assert.ok(!renderSessionBrief({ ...base, unpushed_commits: absent }, { firstRun: false }).includes('Unpushed'), `Test 10b FAIL: no line for ${JSON.stringify(absent)}`);
  }
  const hostile = renderSessionBrief({ ...base, unpushed_commits: { branch: 'a\u001b[2Jb\rc', upstream: 'o/x', count: 1 } }, { firstRun: false });
  assert.ok(!/[\u0000-\u0009\u000b-\u001f]/.test(hostile), 'Test 10b FAIL: a control character reached the brief');

  // (c) end to end on a fixture repository with a bare remote in a temp directory.
  const root = fs.mkdtempSync(path.join(process.env.CLAUDE_SCRATCHPAD || os.tmpdir(), 'test-session-brief-unpushed-'));
  process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'work');
  const bare = path.join(root, 'remote.git');
  fs.mkdirSync(dir);
  fs.mkdirSync(bare);
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'fixture@example.invalid');
  git(dir, 'config', 'user.name', 'Fixture');
  fs.writeFileSync(path.join(dir, 'BACKLOG.md'), '# BACKLOG\n\n## Active Wave\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'TASK_STATUS.md'), '# TASK_STATUS\n\n## Active tasks\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'PROCESS_STATE.json'), JSON.stringify({
    initiative: 'Fixture initiative', stage: 'execution', wave: 1, wave_session: 1, wave_goal: null,
    active_slices: [], next_action: 'Open next wave', blocker: null, stage_owner: 'main_agent',
    last_task_id: 1, last_updated: '2026-01-01', deploy_contours: 0, rechecks: [],
  }, null, 2) + '\n', 'utf8');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture: base');
  git(dir, 'remote', 'add', 'origin', bare);
  git(dir, 'push', '-q', '-u', 'origin', 'main');
  const agent = path.join(__dirname, 'mavp-operator-agent.js');
  const env = {
    ...process.env,
    MAVERICKS_PROJECT_ROOT: dir,
    MAVERICKS_USER_GLOBAL_SETTINGS_PATH: path.join(root, 'no-such-user-settings.json'),
  };
  const run = (...extra) => execFileSync('node', [agent, ...extra], { cwd: dir, env, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] });
  const snapshot = () => {
    const out = {};
    for (const f of fs.readdirSync(dir)) {
      if (f === '.git') continue;
      const full = path.join(dir, f);
      out[f] = fs.statSync(full).isFile() ? fs.readFileSync(full, 'utf8') : 'dir';
    }
    return JSON.stringify({ files: out, refs: git(dir, 'for-each-ref'), head: git(dir, 'rev-parse', 'HEAD') });
  };

  const zero = JSON.parse(run());
  assert.ok(!('unpushed_commits' in zero), `Test 10c FAIL: the key must be absent at zero: ${JSON.stringify(zero.unpushed_commits)}`);
  assert.ok(!run('--brief').includes('Unpushed'), 'Test 10c FAIL: no brief line at zero');

  for (const n of ['first', 'second', 'third']) git(dir, 'commit', '-q', '--allow-empty', '-m', `T-9100: ${n} local commit`);
  const settled = snapshot(); // the first run above already wrote what the surface writes (PROCESS_STATE.md)
  const three = JSON.parse(run());
  assert.deepStrictEqual(three.unpushed_commits, { branch: 'main', upstream: 'origin/main', count: 3 }, `Test 10c FAIL: unpushed_commits: ${JSON.stringify(three.unpushed_commits)}`);
  const brief = run('--brief');
  const briefLine = lines(brief).find((l) => l.includes('Unpushed commits'));
  assert.ok(briefLine && briefLine.includes('3 on main') && briefLine.includes('upstream origin/main') && briefLine.includes('as of the last fetch'), `Test 10c FAIL: brief line: ${briefLine}`);
  assert.strictEqual(snapshot(), settled, 'Test 10c FAIL: the reporting surface wrote a file, moved a ref or moved HEAD');

  // The figure is local: a commit pushed from elsewhere does not change it until a fetch, and the brief never fetches.
  const other = path.join(root, 'other');
  git(root, 'clone', '-q', bare, other);
  git(other, 'config', 'user.email', 'fixture@example.invalid');
  git(other, 'config', 'user.name', 'Fixture');
  git(other, 'commit', '-q', '--allow-empty', '-m', 'elsewhere');
  git(other, 'push', '-q', 'origin', 'main');
  assert.strictEqual(JSON.parse(run()).unpushed_commits.count, 3, 'Test 10c FAIL: the count must come from local refs, with no fetch');
  assert.strictEqual(git(dir, 'rev-parse', 'refs/remotes/origin/main'), git(dir, 'rev-parse', 'HEAD~3'), 'Test 10c FAIL: the brief must not have fetched');

  git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/side'); // a push of this branch elsewhere leaves origin/main alone
  const noUpstream = JSON.parse((git(dir, 'checkout', '-q', '-b', 'loose'), run()));
  assert.ok(!('unpushed_commits' in noUpstream), 'Test 10c FAIL: no upstream, no key');
  console.log('Test 10 passed: suffix repeats nothing; unpushed_commits {main, origin/main, 3} and its brief line appear at three ahead, absent at zero and without an upstream; nothing written; no fetch');
}

console.log('\nAll T-888 session-brief assertions passed.');
