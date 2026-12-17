'use strict';
// T-820 — --close-wave is the ONLY wave-advance path.
//
// Asserts, against throwaway git fixtures (never the real repo's artifacts):
//   3a  agent path without --operator-confirmed (absent, empty, blank) refuses
//       with the exact message; nothing written
//   3b  an entry left in Active tasks refuses on BOTH paths, naming the task as
//       `T-NNN still <status>`; an unfinished entry is sent to --rescope-task
//       --status deferred, not to --close-session
//   3e  (T-978) mixed leftovers: guidance splits ids into the group the session
//       sweep moves and the group it never moves; swept-only leftovers name
//       --close-session; the printed deferral route, executed, leads to a close
//   3c  wave_goal null on a wave that is not parked refuses on BOTH paths,
//       naming --set-wave-goal
//   3d  validator exit 2 refuses on BOTH paths with no mutation (T-438 contract)
//   --  terminal path: a wrong typed answer (and EOF) aborts byte-identical
//   --  both confirmation paths reach the seven PROCESS_STATE fields, rename the
//       Active Wave heading, commit `chore: close wave N` with the right
//       trailers, and print the EXECUTION_LOG line
//   --  a parked_waves entry waives the goal requirement
//   4a  (T-979) --carry-over: unfinished Active entries move into the next wave
//       intact on the operator's statement; its refusals leave everything
//       byte-identical; both statements are one-lined into the trailers
//   5a  (T-987) the terminal path needs a real terminal: decideConfirmationPath()
//       is pinned by direct cases; --interactive with piped stdin and no
//       override refuses (exit 1) with state byte-identical, with and without
//       --carry-over; with the test-only override the close carries a distinct
//       label and no trailer reads "typed at terminal"
//
// Every refusal asserts the three state artifacts AND the git HEAD are
// byte-identical to their pre-run snapshot — "exit 1" alone proves nothing.
//
// Node built-ins only — no npm dependencies (see .claude/rules/scripts.md).

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert');
const { spawnSync, spawn } = require('node:child_process');

const SCRIPTS_DIR = __dirname;
const CLOSE_WAVE_PATH = path.join(SCRIPTS_DIR, 'mavp-operator-close-wave.js');
const { archiveActiveWaveInBacklog } = require('./mavp-operator-lib.js');
const {
  OPERATOR_CONFIRMATION_REQUIRED_MESSAGE,
  CARRY_OVER_STATEMENT_REQUIRED_MESSAGE,
  TERMINAL_CONFIRMATION_LABEL,
  PIPED_TERMINAL_OVERRIDE_ENV,
  PIPED_OVERRIDE_CONFIRMATION_LABEL,
  TERMINAL_REQUIRED_MESSAGE,
  decideConfirmationPath,
} = require('./mavp-operator-close-wave.js');

const TMP_ROOT = path.join(os.tmpdir(), 't820-test-' + Date.now());
fs.mkdirSync(TMP_ROOT, { recursive: true });

// close-session's runValidator() resolves the validator from MAVERICKS_SCRIPTS,
// so pointing it at a directory holding only a stub validator makes the exit
// code deterministic (the same technique test-close-session-mode.js uses).
let scriptsDirOverride = null;
function makeFakeValidatorDir(exitCode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-fake-validator-'));
  // T-1045: the validator is taken from the directory the lib was loaded from,
  // so the fake dir is a COPY of the framework scripts with the fake validator.
  for (const f of fs.readdirSync(__dirname)) {
    if (f.endsWith('.js') && !f.startsWith('test-')) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
  }
  fs.writeFileSync(
    path.join(dir, 'mavp-validator.js'),
    // T-1046: a verdict needs the report header as well as the exit status, so the fake
    // prints the header line the real validator prints first.
    `process.stdout.write('# MavP Validator Report\\n\\nfake validator exit ${exitCode}\\n');\nprocess.exit(${exitCode});\n`
  );
  return dir;
}

// T-987: the piped terminal-path cases below are exactly what the guard refuses
// without the test-only override, so `override` is an explicit per-spawn choice;
// the ambient environment never supplies it.
const SPAWN_ENV = (dir, { override = false } = {}) => {
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: dir, MAVERICKS_SCRIPTS: scriptsDirOverride || SCRIPTS_DIR };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  delete env[PIPED_TERMINAL_OVERRIDE_ENV];
  if (override) env[PIPED_TERMINAL_OVERRIDE_ENV] = '1';
  return env;
};

function git(dir, ...args) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  const r = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
  return (r.stdout || '').trim();
}

const STATE_FILES = ['PROCESS_STATE.json', 'PROCESS_STATE.md', 'BACKLOG.md', 'TASK_STATUS.md'];

function snapshot(dir) {
  const snap = { head: git(dir, 'rev-parse', 'HEAD') };
  for (const f of STATE_FILES) {
    const p = path.join(dir, f);
    snap[f] = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
  }
  return snap;
}

function assertUnchanged(dir, before, label) {
  const after = snapshot(dir);
  for (const k of Object.keys(before)) {
    assert.strictEqual(after[k], before[k], `${label} FAIL: ${k} changed on a refused/aborted run`);
  }
}

/**
 * @param {object} opts
 * @param {string|null} opts.activeStatus - status of a task LEFT in Active tasks (null = none)
 * @param {object} opts.state - PROCESS_STATE.json overrides
 */
function buildFixture(label, { activeStatus = null, activeTasks = null, state = {} } = {}) {
  const dir = path.join(TMP_ROOT, label);
  fs.mkdirSync(dir, { recursive: true });

  // T-978: a fixture may leave several entries in Active tasks; `activeStatus`
  // stays the one-entry shorthand (T-901).
  const open = activeTasks || (activeStatus ? [{ id: 'T-901', status: activeStatus }] : []);

  const openBacklog = open.map((t) => `
### ${t.id} — Open task ${t.id}
- **Status:** ${t.status}
- **Repo:** mavericks
- **Owner role:** developer
- **Verification type:** artifact
`).join('');
  fs.writeFileSync(path.join(dir, 'BACKLOG.md'), `# BACKLOG

## Selection rules

- unblockers first

## Active Wave

### T-900 — Fixture task
- **Status:** merged
- **Repo:** mavericks
- **Owner role:** developer
- **Verification type:** artifact

**Problem:** fixture.
${openBacklog}`, 'utf8');

  const openStatus = open.map((t) => `### ${t.id} — Open task ${t.id}
- **Status:** ${t.status}
- **Owner role:** developer
- **Verification type:** artifact
- **Last verified by:** —
- **Notes:** —

`).join('');
  fs.writeFileSync(path.join(dir, 'TASK_STATUS.md'), `# TASK_STATUS

## Active tasks

${openStatus}## Recently completed tasks

### T-900 — Fixture task
- **Status:** merged
- **Owner role:** developer
- **Verification type:** artifact
- **Last verified by:** —
- **Evidence:** commit: aaaaaaa branch: main
- **Notes:** —
`, 'utf8');

  const ps = {
    initiative: 'T-820 fixture',
    stage: 'execution',
    wave: 5,
    wave_session: 3,
    wave_status: 'architect_reviewed',
    wave_goal: 'ship the fixture',
    wave_strategy_note: 'old note',
    parked_waves: [],
    active_slices: [],
    next_action: 'T-901 → developer → leftover pointer',
    blocker: null,
    stage_owner: 'main_agent',
    last_task_id: 901,
    last_updated: '2026-01-01',
    deploy_contours: 0,
    wave_summary: 'Wave 4: prior wave.',
    rechecks: [],
    ...state,
  };
  fs.writeFileSync(path.join(dir, 'PROCESS_STATE.json'), JSON.stringify(ps, null, 2) + '\n', 'utf8');

  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'fixture@example.com');
  git(dir, 'config', 'user.name', 'Fixture');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture init');
  return dir;
}

function readState(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'PROCESS_STATE.json'), 'utf8'));
}

/** Agent path: piped (non-TTY) stdin, no --interactive. */
function runAgent(dir, argv, input = '') {
  const r = spawnSync('node', [CLOSE_WAVE_PATH, ...argv], { cwd: dir, env: SPAWN_ENV(dir), input, encoding: 'utf8' });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

/**
 * Terminal path: --interactive, answers written only once the matching prompt
 * text has appeared (readline over piped stdin does not deliver a second
 * buffered line to a later question — same constraint documented in
 * test-close-session-terminal-sweep.js).
 */
function runTerminal(dir, steps, extraArgv = []) {
  return new Promise((resolve, reject) => {
    // The child's stdin is a pipe, not a terminal, so the override is required (T-987).
    const child = spawn('node', [CLOSE_WAVE_PATH, '--interactive', ...extraArgv], { cwd: dir, env: SPAWN_ENV(dir, { override: true }) });
    let out = '';
    let i = 0;
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`runTerminal timed out at step ${i} (${steps[i] && steps[i].match}). Output so far:\n${out}`));
    }, 15000);
    function advance() {
      while (i < steps.length && out.includes(steps[i].match)) {
        if (steps[i].answer === null) child.stdin.end();
        else child.stdin.write(steps[i].answer + '\n');
        i++;
      }
    }
    child.stdout.on('data', (d) => { out += d.toString(); advance(); });
    child.stderr.on('data', (d) => { out += d.toString(); });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ status: code, out }); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
  });
}


// ---------------------------------------------------------------- T-979
// Fixture string statements only — S1/S2 stand in for the operator's two statements.
const S1 = 'fixture statement one';
const S2 = 'fixture statement two';

/** Rewrite a fixture's BACKLOG.md / TASK_STATUS.md (fixture text, not a real artifact) and commit. */
function rewriteFixture(dir, backlog, taskStatus) {
  fs.writeFileSync(path.join(dir, 'BACKLOG.md'), backlog, 'utf8');
  fs.writeFileSync(path.join(dir, 'TASK_STATUS.md'), taskStatus, 'utf8');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture: carry-over shape');
}

const CARRY_BLOCKS = {
  'T-001': `### T-001 — Carried planned task
- **Status:** planned
- **Repo:** mavericks
- **Owner role:** developer
- **Verification type:** artifact

**Problem:** planned body, with a trailing space on this line.\x20
`,
  'T-002': `### T-002 — Carried dev_done task
- **Status:** dev_done
- **Repo:** mavericks
- **Owner role:** developer
- **Verification type:** unit

**Problem:** dev_done body.

**Acceptance criteria:**
- (1) first
- (2) second
`,
  'T-003': `### T-003 — Carried qa_passed task
- **Status:** qa_passed
- **Repo:** mavericks
- **Owner role:** developer
- **Verification type:** artifact

**Problem:** qa_passed body, last block of the file.
`,
};

/** Wave 1 fixture: T-001 planned, T-002 dev_done (Evidence + Notes), T-003 qa_passed, T-900 merged already swept. */
function buildCarryFixture(label, { extraBacklog = '', extraActive = '', state = {}, omitBlock = null } = {}) {
  const dir = buildFixture(label, { state: { wave: 1, wave_summary: null, ...state } });
  const sub = `### Notes on scope
A non-task sub-heading inside the Active Wave.

`;
  const merged = `### T-900 — Fixture task
- **Status:** merged
- **Repo:** mavericks
- **Owner role:** developer
- **Verification type:** artifact

**Problem:** fixture.

`;
  const parts = [CARRY_BLOCKS['T-001'] + '\n', sub, CARRY_BLOCKS['T-002'] + '\n', merged, CARRY_BLOCKS['T-003']];
  const backlog = `# BACKLOG

## Selection rules

- unblockers first

## Active Wave

${parts.filter((x, i) => !(omitBlock && x.startsWith(`### ${omitBlock} `))).join('')}${extraBacklog}`;
  const entry = (id, status, extra) => `### ${id} — ${CARRY_BLOCKS[id] ? CARRY_BLOCKS[id].split('\n')[0].replace(/^### T-\d+ — /, '') : 'Open task ' + id}
- **Status:** ${status}
- **Owner role:** developer
- **Verification type:** artifact
- **Last verified by:** —
${extra}
`;
  const taskStatus = `# TASK_STATUS

## Active tasks

${entry('T-001', 'planned', '- **Notes:** planned note — keep this exactly.')}${entry('T-002', 'dev_done', '- **Evidence:** commit: bbbbbbb branch: main; ran the fixture check, it passed.\n- **Notes:** dev_done note line one;\n  continued on a second line.')}${entry('T-003', 'qa_passed', '- **Evidence:** commit: ccccccc branch: main; QA verified.\n- **Notes:** qa_passed note.')}${extraActive}## Recently completed tasks

### T-900 — Fixture task
- **Status:** merged
- **Owner role:** developer
- **Verification type:** artifact
- **Last verified by:** —
- **Evidence:** commit: aaaaaaa branch: main
- **Notes:** —
`;
  rewriteFixture(dir, backlog, taskStatus);
  return dir;
}

const CARRY_ARGV = ['--operator-confirmed', S1, '--carry-over', S2];
const CARRIED_LIST = 'T-001 (planned), T-002 (dev_done), T-003 (qa_passed)';

const FIELDS_AFTER_CLOSE = (state, expectedGoal) => {
  assert.strictEqual(state.wave, 6, `wave expected 6, got ${state.wave}`);
  assert.strictEqual(state.wave_session, 1, `wave_session expected 1, got ${state.wave_session}`);
  assert.strictEqual(state.stage, 'planning', `stage expected planning, got ${state.stage}`);
  assert.strictEqual(state.wave_strategy_note, null, `wave_strategy_note expected null, got ${JSON.stringify(state.wave_strategy_note)}`);
  assert.strictEqual(state.wave_status, 'planning', `wave_status expected planning, got ${state.wave_status}`);
  assert.strictEqual(state.wave_goal, expectedGoal, `wave_goal expected ${JSON.stringify(expectedGoal)}, got ${JSON.stringify(state.wave_goal)}`);
  assert.strictEqual(state.wave_summary, 'Wave 5: 1 task(s) completed — Fixture task.', `wave_summary unexpected: ${state.wave_summary}`);
};

async function main() {
  // ------------------------------------------------------------------ 3a
  {
    const dir = buildFixture('refuse-3a');
    const before = snapshot(dir);
    for (const [label, argv] of [
      ['no flag', []],
      ['empty value', ['--operator-confirmed', '']],
      ['blank value', ['--operator-confirmed', '   ']],
      ['flag then another flag', ['--operator-confirmed', '--next-goal', 'x']],
    ]) {
      const r = runAgent(dir, argv);
      assert.strictEqual(r.status, 1, `3a (${label}) FAIL: expected exit 1, got ${r.status}:\n${r.out}`);
      assert.ok(
        r.out.includes(OPERATOR_CONFIRMATION_REQUIRED_MESSAGE),
        `3a (${label}) FAIL: exact refusal message missing, got:\n${r.out}`
      );
      assertUnchanged(dir, before, `3a (${label})`);
    }
    // The message text is the contract — pin it literally, not just via the export.
    assert.strictEqual(
      OPERATOR_CONFIRMATION_REQUIRED_MESSAGE,
      '--close-wave needs operator confirmation. At a terminal: run ./scripts/mavp-operator --close-wave yourself and type the wave number. From an agent session: pass --operator-confirmed "<the operator\'s exact statement from this session>" — only on an explicit operator statement that the wave\'s goal is met; never inferred from "all tasks merged".'
    );
    console.log('3a passed: agent path without a non-empty --operator-confirmed refuses with the exact message, byte-identical.');
  }

  // ------------------------------------------------------------------ 3b
  {
    const dir = buildFixture('refuse-3b', { activeStatus: 'in_progress' });
    const before = snapshot(dir);
    const agent = runAgent(dir, ['--operator-confirmed', 'fixture statement']);
    assert.strictEqual(agent.status, 1, `3b agent FAIL: expected exit 1, got ${agent.status}:\n${agent.out}`);
    assert.ok(agent.out.includes('T-901 still in_progress'), `3b agent FAIL: expected "T-901 still in_progress", got:\n${agent.out}`);
    assert.ok(agent.out.includes('--rescope-task') && agent.out.includes('--status deferred'), `3b agent FAIL: expected the deferral route for an unfinished entry, got:\n${agent.out}`);
    assert.ok(!agent.out.includes('--close-session'), `3b agent FAIL: --close-session must not be named for an unfinished-only leftover, got:\n${agent.out}`);
    assertUnchanged(dir, before, '3b agent');

    const term = await runTerminal(dir, []);
    assert.strictEqual(term.status, 1, `3b terminal FAIL: expected exit 1, got ${term.status}:\n${term.out}`);
    assert.ok(term.out.includes('T-901 still in_progress') && term.out.includes('--rescope-task') && !term.out.includes('--close-session'), `3b terminal FAIL:\n${term.out}`);
    assert.ok(!term.out.includes('Type the wave number'), `3b terminal FAIL: must refuse BEFORE prompting, got:\n${term.out}`);
    assertUnchanged(dir, before, '3b terminal');
    console.log('3b passed: an Active-tasks entry refuses on both paths, lists "T-901 still in_progress", names the deferral route.');
  }

  // ------------------------------------------------------------------ 3e (T-978)
  {
    const mixed = [
      { id: 'T-901', status: 'planned' },
      { id: 'T-902', status: 'dev_done' },
      { id: 'T-903', status: 'qa_passed' },
      { id: 'T-904', status: 'merged' },
    ];
    const UNFINISHED = ['T-901', 'T-902', 'T-903'];
    const dir = buildFixture('refuse-3e-mixed', { activeTasks: mixed });
    const before = snapshot(dir);

    // (5) both confirmation paths print the same guidance.
    const agent = runAgent(dir, ['--operator-confirmed', 'fixture statement']);
    const term = await runTerminal(dir, []);
    const guidanceOf = (out) => out.split('\n').filter((l) => !l.startsWith('repo: '));
    for (const [label, r] of [['agent', agent], ['terminal', term]]) {
      assert.strictEqual(r.status, 1, `3e ${label} FAIL: expected exit 1, got ${r.status}:\n${r.out}`);
      // every entry is still listed, as before
      for (const m of mixed) assert.ok(r.out.includes(`  ${m.id} still ${m.status}`), `3e ${label} FAIL: missing "${m.id} still ${m.status}":\n${r.out}`);
      const lines = r.out.split('\n');
      const sweepLines = lines.filter((l) => l.includes('--close-session'));
      assert.ok(sweepLines.length >= 1, `3e ${label} FAIL: --close-session never named for the merged entry:\n${r.out}`);
      for (const l of sweepLines) {
        assert.ok(l.includes('T-904'), `3e ${label} FAIL: the --close-session line must name the swept id T-904: ${l}`);
        for (const id of UNFINISHED) assert.ok(!l.includes(id), `3e ${label} FAIL: a --close-session line names unfinished ${id}: ${l}`);
      }
      const deferLines = lines.filter((l) => l.includes('--rescope-task'));
      assert.strictEqual(deferLines.length, 1, `3e ${label} FAIL: expected exactly one deferral line:\n${r.out}`);
      for (const id of UNFINISHED) assert.ok(deferLines[0].includes(id), `3e ${label} FAIL: deferral line missing ${id}: ${deferLines[0]}`);
      assert.ok(!deferLines[0].includes('T-904'), `3e ${label} FAIL: the deferral line must not name the swept id: ${deferLines[0]}`);
      assert.ok(deferLines[0].includes('--status deferred'), `3e ${label} FAIL: deferral line must carry --status deferred: ${deferLines[0]}`);
      assert.ok(/finish/i.test(deferLines[0]), `3e ${label} FAIL: deferral line must say to finish the entry: ${deferLines[0]}`);
      assert.ok(/replaces the task's status/.test(deferLines[0]), `3e ${label} FAIL: the deferral must be said to replace the task's status: ${deferLines[0]}`);
      assert.ok(!r.out.includes('Type the wave number'), `3e ${label} FAIL: must refuse BEFORE prompting:\n${r.out}`);
    }
    assert.deepStrictEqual(guidanceOf(term.out), guidanceOf(agent.out), '3e FAIL: the two confirmation paths printed different guidance');
    assertUnchanged(dir, before, '3e mixed');

    // (2) swept-class leftovers only: --close-session named, no deferral route.
    const sweptOnly = buildFixture('refuse-3e-swept', { activeTasks: [{ id: 'T-901', status: 'merged' }, { id: 'T-902', status: 'deferred' }] });
    const sweptBefore = snapshot(sweptOnly);
    const so = runAgent(sweptOnly, ['--operator-confirmed', 'fixture statement']);
    assert.strictEqual(so.status, 1, `3e swept-only FAIL: expected exit 1:\n${so.out}`);
    assert.ok(so.out.includes('--close-session') && so.out.includes('T-901') && so.out.includes('T-902'), `3e swept-only FAIL: expected --close-session and both ids:\n${so.out}`);
    assert.ok(!so.out.includes('--rescope-task'), `3e swept-only FAIL: no deferral route for swept-class leftovers:\n${so.out}`);
    assertUnchanged(sweptOnly, sweptBefore, '3e swept-only');

    // (4) the printed deferral route, executed, leads to a successful close.
    const routeDir = buildFixture('route-3e', { activeTasks: mixed.slice(0, 3) });
    const routeRefusal = runAgent(routeDir, ['--operator-confirmed', 'fixture statement']);
    assert.strictEqual(routeRefusal.status, 1, `3e route FAIL: expected the refusal first:\n${routeRefusal.out}`);
    const printed = routeRefusal.out.split('\n').find((l) => l.includes('--rescope-task'));
    const cmdMatch = printed && printed.match(/run (\S*mavp-operator) (--rescope-task) <T-NNN> (--status deferred)/);
    assert.ok(cmdMatch, `3e route FAIL: cannot read the printed command from: ${printed}`);
    const printedIds = (printed.match(/\(([^)]*)\)/) || [])[1].split(',').map((x) => x.trim());
    assert.deepStrictEqual(printedIds, UNFINISHED, `3e route FAIL: printed ids ${JSON.stringify(printedIds)}`);
    for (const id of printedIds) {
      const rs = spawnSync('node', [path.join(SCRIPTS_DIR, 'mavp-operator-rescope-task.js'), id, ...cmdMatch[3].split(' ')], { cwd: routeDir, env: SPAWN_ENV(routeDir), encoding: 'utf8', input: '' });
      assert.strictEqual(rs.status, 0, `3e route FAIL: ${cmdMatch[2]} ${id} ${cmdMatch[3]} exited ${rs.status}:\n${rs.stdout}${rs.stderr}`);
    }
    // the deferral replaced each task's status; nothing is left in Active tasks.
    const ts = fs.readFileSync(path.join(routeDir, 'TASK_STATUS.md'), 'utf8');
    for (const id of printedIds) assert.ok(new RegExp(`### ${id} [^\\n]*\\n- \\*\\*Status:\\*\\* deferred`).test(ts), `3e route FAIL: ${id} not deferred in TASK_STATUS.md:\n${ts}`);
    git(routeDir, 'add', '-A');
    git(routeDir, 'commit', '-q', '-m', 'fixture: deferral route executed');
    const closed = runAgent(routeDir, ['--operator-confirmed', 'fixture statement']);
    assert.strictEqual(closed.status, 0, `3e route FAIL: the close after the deferral route should succeed:\n${closed.out}`);
    assert.strictEqual(readState(routeDir).wave, 6, '3e route FAIL: wave should have advanced to 6');
    console.log('3e passed: mixed leftovers split by id, swept-only names --close-session, both paths print the same guidance, the printed deferral route leads to a successful close.');
  }

  // ------------------------------------------------------------------ 3c
  {
    const dir = buildFixture('refuse-3c', { state: { wave_goal: null, parked_waves: ['Wave 4 — a different wave is parked'] } });
    const before = snapshot(dir);
    const agent = runAgent(dir, ['--operator-confirmed', 'fixture statement']);
    assert.strictEqual(agent.status, 1, `3c agent FAIL: expected exit 1, got ${agent.status}:\n${agent.out}`);
    assert.ok(agent.out.includes('--set-wave-goal'), `3c agent FAIL: expected --set-wave-goal named, got:\n${agent.out}`);
    assertUnchanged(dir, before, '3c agent');

    const term = await runTerminal(dir, []);
    assert.strictEqual(term.status, 1, `3c terminal FAIL: expected exit 1, got ${term.status}:\n${term.out}`);
    assert.ok(term.out.includes('--set-wave-goal') && !term.out.includes('Type the wave number'), `3c terminal FAIL:\n${term.out}`);
    assertUnchanged(dir, before, '3c terminal');

    // A blank goal counts as no goal.
    const blank = buildFixture('refuse-3c-blank', { state: { wave_goal: '   ' } });
    const blankBefore = snapshot(blank);
    const blankRun = runAgent(blank, ['--operator-confirmed', 'fixture statement']);
    assert.strictEqual(blankRun.status, 1, `3c blank FAIL: expected exit 1:\n${blankRun.out}`);
    assertUnchanged(blank, blankBefore, '3c blank');
    console.log('3c passed: wave_goal null/blank on a wave that is not parked refuses on both paths, naming --set-wave-goal.');
  }

  // ------------------------------------------------------------------ 3d
  {
    const dir = buildFixture('refuse-3d');
    const before = snapshot(dir);
    scriptsDirOverride = makeFakeValidatorDir(2);
    const agent = runAgent(dir, ['--operator-confirmed', 'fixture statement']);
    assert.strictEqual(agent.status, 1, `3d agent FAIL: expected exit 1, got ${agent.status}:\n${agent.out}`);
    assert.ok(/validator exit 2/.test(agent.out), `3d agent FAIL: expected "validator exit 2", got:\n${agent.out}`);
    assertUnchanged(dir, before, '3d agent');

    const term = await runTerminal(dir, []);
    assert.strictEqual(term.status, 1, `3d terminal FAIL: expected exit 1, got ${term.status}:\n${term.out}`);
    assert.ok(/validator exit 2/.test(term.out) && !term.out.includes('Type the wave number'), `3d terminal FAIL:\n${term.out}`);
    assertUnchanged(dir, before, '3d terminal');
    scriptsDirOverride = null;
    console.log('3d passed: validator exit 2 refuses on both paths with no mutation.');
  }

  // ------------------------------------------- terminal wrong answer / EOF
  {
    const dir = buildFixture('terminal-abort');
    const before = snapshot(dir);
    for (const wrong of ['6', 'yes', '', '5x']) {
      const r = await runTerminal(dir, [{ match: 'Type the wave number', answer: wrong }]);
      assert.strictEqual(r.status, 1, `abort (${JSON.stringify(wrong)}) FAIL: expected exit 1, got ${r.status}:\n${r.out}`);
      assert.ok(r.out.includes('Aborted'), `abort (${JSON.stringify(wrong)}) FAIL: expected an abort line, got:\n${r.out}`);
      assert.ok(!r.out.includes('Goal for wave'), `abort (${JSON.stringify(wrong)}) FAIL: must not reach the next-goal prompt:\n${r.out}`);
      assertUnchanged(dir, before, `abort (${JSON.stringify(wrong)})`);
    }
    // EOF with no answer at all (stdin closed) is an abort too, never a silent exit 0.
    const eof = await runTerminal(dir, [{ match: 'Type the wave number', answer: null }]);
    assert.strictEqual(eof.status, 1, `abort (EOF) FAIL: expected exit 1, got ${eof.status}:\n${eof.out}`);
    assertUnchanged(dir, before, 'abort (EOF)');

    // The terminal path prints goal, summary and the git line before asking.
    const r = await runTerminal(dir, [{ match: 'Type the wave number', answer: 'no' }]);
    assert.ok(r.out.includes('Wave 5 goal: ship the fixture'), `terminal FAIL: expected "Wave 5 goal: ship the fixture", got:\n${r.out}`);
    assert.ok(r.out.includes('Wave 5: 1 task(s) completed — Fixture task.'), `terminal FAIL: expected the auto-summary line, got:\n${r.out}`);
    assert.ok(/git: main/.test(r.out), `terminal FAIL: expected the informational git status line, got:\n${r.out}`);
    console.log('terminal abort passed: wrong answers and EOF abort byte-identical; goal/summary/git lines print before the prompt.');
  }

  // ------------------------------------------------------- agent success
  {
    const dir = buildFixture('success-agent');
    const statement = 'The wave goal is met, close wave 5.';
    const r = runAgent(dir, ['--operator-confirmed', statement, '--next-goal', 'wave six goal']);
    assert.strictEqual(r.status, 0, `agent success FAIL: expected exit 0, got ${r.status}:\n${r.out}`);
    FIELDS_AFTER_CLOSE(readState(dir), 'wave six goal');

    const backlog = fs.readFileSync(path.join(dir, 'BACKLOG.md'), 'utf8');
    assert.ok(backlog.includes('## Wave 5 — Archived'), `agent success FAIL: expected "## Wave 5 — Archived", got:\n${backlog}`);
    assert.ok(/^## Active Wave\s*$/m.test(backlog), 'agent success FAIL: expected a fresh empty "## Active Wave" heading');
    assert.ok(fs.readFileSync(path.join(dir, 'PROCESS_STATE.md'), 'utf8').includes('6'), 'agent success FAIL: PROCESS_STATE.md should be regenerated');

    assert.strictEqual(git(dir, 'log', '-1', '--format=%s'), 'chore: close wave 5');
    const body = git(dir, 'log', '-1', '--format=%B');
    assert.ok(body.includes(`Operator-Confirmed: ${statement}`), `agent success FAIL: Operator-Confirmed trailer missing, got:\n${body}`);
    assert.ok(body.includes('Wave-Goal: ship the fixture'), `agent success FAIL: Wave-Goal trailer missing, got:\n${body}`);
    // Parsed by git itself: proves the block is a real trailer paragraph, not just text.
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Operator-Confirmed,valueonly)'), statement);
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Wave-Goal,valueonly)'), 'ship the fixture');

    const shortHash = git(dir, 'rev-parse', '--short', 'HEAD');
    const logLine = `wave close: W5 → W6 — goal: "ship the fixture" — operator-confirmed: "${statement}" — close commit ${shortHash}`;
    assert.ok(r.out.includes(logLine), `agent success FAIL: EXECUTION_LOG line missing/wrong.\nexpected: ${logLine}\ngot:\n${r.out}`);
    const printed = r.out.split('\n').find((l) => l.startsWith('wave close:'));
    assert.ok(!/commit:/i.test(printed), `agent success FAIL: the printed line must not contain the literal key form: ${printed}`);

    assert.ok(r.out.includes('Wave 5 closed — wave 6 open'), `agent success FAIL: closing line missing, got:\n${r.out}`);
    assert.ok(r.out.includes('git push') && r.out.includes('gh run watch --exit-status'), `agent success FAIL: expected push reminder + CI suffix, got:\n${r.out}`);
    assert.ok(!r.out.includes('Pushed'), 'agent success FAIL: the agent path must never push');
    console.log('agent path passed: seven fields, heading rename, commit subject + trailers, EXECUTION_LOG line, push reminder.');

    // No --next-goal -> wave_goal null.
    const dir2 = buildFixture('success-agent-nogoal');
    const r2 = runAgent(dir2, ['--operator-confirmed', 'ok']);
    assert.strictEqual(r2.status, 0, `agent no-goal FAIL:\n${r2.out}`);
    FIELDS_AFTER_CLOSE(readState(dir2), null);
  }

  // ----------------------------------------------------- terminal success
  {
    const dir = buildFixture('success-terminal');
    const r = await runTerminal(dir, [
      { match: 'Type the wave number', answer: '5' },
      { match: 'Goal for wave 6 (Enter to leave unset):', answer: 'terminal goal six' },
      { match: 'Run git push?', answer: 'n' },
    ]);
    assert.strictEqual(r.status, 0, `terminal success FAIL: expected exit 0, got ${r.status}:\n${r.out}`);
    FIELDS_AFTER_CLOSE(readState(dir), 'terminal goal six');
    assert.ok(fs.readFileSync(path.join(dir, 'BACKLOG.md'), 'utf8').includes('## Wave 5 — Archived'), 'terminal success FAIL: heading rename');
    assert.strictEqual(git(dir, 'log', '-1', '--format=%s'), 'chore: close wave 5');
    const body = git(dir, 'log', '-1', '--format=%B');
    assert.ok(body.includes(`Operator-Confirmed: ${PIPED_OVERRIDE_CONFIRMATION_LABEL}`), `terminal success FAIL: trailer missing, got:\n${body}`);
    assert.ok(!body.includes(TERMINAL_CONFIRMATION_LABEL), `terminal success FAIL: piped input must never be recorded as typed at terminal, got:\n${body}`);
    assert.ok(body.includes('Wave-Goal: ship the fixture'), `terminal success FAIL: Wave-Goal trailer missing, got:\n${body}`);
    const shortHash = git(dir, 'rev-parse', '--short', 'HEAD');
    assert.ok(
      r.out.includes(`wave close: W5 → W6 — goal: "ship the fixture" — operator-confirmed: "${PIPED_OVERRIDE_CONFIRMATION_LABEL}" — close commit ${shortHash}`),
      `terminal success FAIL: EXECUTION_LOG line missing, got:\n${r.out}`
    );
    assert.ok(r.out.includes('Wave 5 closed — wave 6 open'), `terminal success FAIL: closing line missing:\n${r.out}`);
    console.log('terminal path passed: typed number confirms, next-goal prompt, trailers, EXECUTION_LOG line.');

    // Empty next-goal answer leaves wave_goal null.
    const dir2 = buildFixture('success-terminal-nogoal');
    const r2 = await runTerminal(dir2, [
      { match: 'Type the wave number', answer: '5' },
      { match: 'Goal for wave 6 (Enter to leave unset):', answer: '' },
      { match: 'Run git push?', answer: 'n' },
    ]);
    assert.strictEqual(r2.status, 0, `terminal no-goal FAIL:\n${r2.out}`);
    FIELDS_AFTER_CLOSE(readState(dir2), null);
  }


  // ------------------------------------------------------------------ T-987
  {
    // (1) the decision, pinned by direct cases
    const tty = decideConfirmationPath({ interactive: false, nonInteractive: false, isTTY: true, override: undefined });
    assert.deepStrictEqual(tty, { path: 'terminal', label: 'typed at terminal', overrideInEffect: false }, `T-987 tty FAIL: ${JSON.stringify(tty)}`);
    const ttyFlag = decideConfirmationPath({ interactive: true, isTTY: true });
    assert.strictEqual(ttyFlag.path, 'terminal');
    assert.strictEqual(ttyFlag.label, 'typed at terminal');
    // a terminal with the override still records a typed answer: the override only matters without one
    const ttyOverride = decideConfirmationPath({ interactive: true, isTTY: true, override: '1' });
    assert.strictEqual(ttyOverride.label, 'typed at terminal');
    assert.strictEqual(ttyOverride.overrideInEffect, false);

    const refused = decideConfirmationPath({ interactive: true, nonInteractive: false, isTTY: false, override: undefined });
    assert.strictEqual(refused.path, 'refused', `T-987 refusal FAIL: ${JSON.stringify(refused)}`);
    assert.strictEqual(refused.message, TERMINAL_REQUIRED_MESSAGE);
    assert.strictEqual(refused.label, null);
    // undefined isTTY is what a pipe reports — it is not a terminal
    assert.strictEqual(decideConfirmationPath({ interactive: true, isTTY: undefined }).path, 'refused');
    // only the exact value 1 is an override
    for (const v of ['', '0', 'true', 'yes', ' 1']) {
      assert.strictEqual(decideConfirmationPath({ interactive: true, isTTY: false, override: v }).path, 'refused', `T-987 override value ${JSON.stringify(v)} must not count`);
    }

    const piped = decideConfirmationPath({ interactive: true, isTTY: false, override: '1' });
    assert.strictEqual(piped.path, 'terminal');
    assert.strictEqual(piped.overrideInEffect, true);
    assert.strictEqual(piped.label, PIPED_OVERRIDE_CONFIRMATION_LABEL);
    assert.ok(!/typed at terminal/i.test(piped.label), `T-987 override label FAIL: must not contain the words typed at terminal, got ${piped.label}`);
    assert.notStrictEqual(piped.label, TERMINAL_CONFIRMATION_LABEL);

    // not a terminal, no --interactive: the agent path as today, override or not
    for (const override of [undefined, '1']) {
      const agent = decideConfirmationPath({ interactive: false, nonInteractive: false, isTTY: false, override });
      assert.strictEqual(agent.path, 'agent');
      assert.strictEqual(agent.label, null);
    }
    assert.strictEqual(decideConfirmationPath({ nonInteractive: true, isTTY: true }).path, 'agent');
    console.log('T-987 decision passed: terminal / refusal / override label / agent path pinned by direct cases.');
  }

  {
    // (2) piped --interactive without the override refuses, state byte-identical
    const named = (out) => out.includes('run ./scripts/mavp-operator --close-wave yourself at a terminal') && out.includes('--operator-confirmed "<the operator');
    const dir = buildCarryFixture('t987-refuse-carry');
    const before = snapshot(dir);
    const r = runAgent(dir, ['--interactive', '--carry-over'], '1\n\nn\n');
    assert.strictEqual(r.status, 1, `T-987 carry refusal FAIL: expected exit 1, got ${r.status}:\n${r.out}`);
    assert.ok(named(r.out), `T-987 carry refusal FAIL: both routes must be named:\n${r.out}`);
    assert.ok(!r.out.includes('Type the wave number'), `T-987 carry refusal FAIL: no prompt may be shown:\n${r.out}`);
    assertUnchanged(dir, before, 'T-987 piped --interactive --carry-over');
    assert.strictEqual(readState(dir).wave, 1);

    const dir2 = buildFixture('t987-refuse-empty');
    const before2 = snapshot(dir2);
    const r2 = runAgent(dir2, ['--interactive'], '5\n\nn\n');
    assert.strictEqual(r2.status, 1, `T-987 empty-Active refusal FAIL: expected exit 1, got ${r2.status}:\n${r2.out}`);
    assert.ok(named(r2.out), `T-987 empty-Active refusal FAIL: both routes must be named:\n${r2.out}`);
    assertUnchanged(dir2, before2, 'T-987 piped --interactive, empty Active tasks');
    assert.strictEqual(readState(dir2).wave, 5);
    console.log('T-987 refusal passed: piped --interactive (with and without --carry-over) exits 1, names both routes, state and HEAD byte-identical.');
  }

  {
    // (4) with the override: distinct label everywhere, no trailer reads typed at terminal, one notice line
    const dir = buildCarryFixture('t987-override');
    const r = await runTerminal(dir, [
      { match: 'Type the wave number', answer: '1' },
      { match: 'Goal for wave 2', answer: '' },
      { match: 'Run git push?', answer: 'n' },
    ], ['--carry-over']);
    assert.strictEqual(r.status, 0, `T-987 override FAIL: expected exit 0, got ${r.status}:\n${r.out}`);
    const body = git(dir, 'log', '-1', '--format=%B');
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Operator-Confirmed,valueonly)'), PIPED_OVERRIDE_CONFIRMATION_LABEL);
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Carry-Over-Confirmed,valueonly)'), PIPED_OVERRIDE_CONFIRMATION_LABEL);
    assert.ok(!/typed at terminal/i.test(body), `T-987 override FAIL: no trailer may read typed at terminal:\n${body}`);
    const logLine = r.out.split('\n').find((l) => l.startsWith('wave close: '));
    assert.ok(logLine && logLine.includes(`operator-confirmed: "${PIPED_OVERRIDE_CONFIRMATION_LABEL}"`) && logLine.includes(`carry-over-confirmed: "${PIPED_OVERRIDE_CONFIRMATION_LABEL}"`), `T-987 override FAIL: EXECUTION_LOG line:\n${r.out}`);
    assert.ok(!/typed at terminal/i.test(logLine), `T-987 override FAIL: log line must not read typed at terminal:\n${logLine}`);
    const noticeLines = r.out.split('\n').filter((l) => l.includes(`${PIPED_TERMINAL_OVERRIDE_ENV}=1 is in effect`));
    assert.strictEqual(noticeLines.length, 1, `T-987 override FAIL: expected exactly one override notice line, got ${noticeLines.length}:\n${r.out}`);
    // the override does not touch the agent path: a statement is still required there
    const dir2 = buildFixture('t987-override-agent');
    const before2 = snapshot(dir2);
    const spawned = spawnSync('node', [CLOSE_WAVE_PATH], { cwd: dir2, env: SPAWN_ENV(dir2, { override: true }), input: '', encoding: 'utf8' });
    assert.strictEqual(spawned.status, 1);
    assert.ok(((spawned.stdout || '') + (spawned.stderr || '')).includes(OPERATOR_CONFIRMATION_REQUIRED_MESSAGE), 'T-987 override FAIL: agent path must still refuse (a) under the override');
    assertUnchanged(dir2, before2, 'T-987 override leaves the agent path alone');
    console.log('T-987 override passed: distinct label in trailers and log line, none reads typed at terminal, one notice line, agent path untouched.');
  }


  // ------------------------------------------------------------------ T-979
  {
    // (2) success on the agent path
    const dir = buildCarryFixture('carry-success');
    const backlogBefore = fs.readFileSync(path.join(dir, 'BACKLOG.md'), 'utf8');
    const taskStatusBefore = fs.readFileSync(path.join(dir, 'TASK_STATUS.md'), 'utf8');
    const r = runAgent(dir, CARRY_ARGV);
    assert.strictEqual(r.status, 0, `carry success FAIL: expected exit 0, got ${r.status}:\n${r.out}`);
    const st = readState(dir);
    assert.strictEqual(st.wave, 2, `carry success FAIL: wave expected 2, got ${st.wave}`);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'TASK_STATUS.md'), 'utf8'), taskStatusBefore, 'carry success FAIL: TASK_STATUS.md must be byte-identical');

    const after = fs.readFileSync(path.join(dir, 'BACKLOG.md'), 'utf8');
    const freshAt = after.indexOf('## Active Wave\n');
    const archivedAt = after.indexOf('## Wave 1 — Archived');
    assert.ok(freshAt !== -1 && archivedAt > freshAt, `carry success FAIL: fresh Active Wave heading must precede the archived heading:\n${after}`);
    const fresh = after.slice(freshAt, archivedAt);
    const archived = after.slice(archivedAt);
    let cursor = 0;
    for (const id of ['T-001', 'T-002', 'T-003']) {
      const raw = CARRY_BLOCKS[id];
      assert.ok(backlogBefore.includes(raw), `carry success FAIL: fixture drift, ${id} block missing from the original`);
      const at = fresh.indexOf(raw, cursor);
      assert.ok(at !== -1, `carry success FAIL: ${id} block not byte-identical and in order under the fresh Active Wave:\n${fresh}`);
      cursor = at + raw.length;
      assert.ok(!archived.includes(`### ${id} `), `carry success FAIL: ${id} must not stay in the archived section`);
    }
    assert.ok(archived.includes('### T-900 — Fixture task'), 'carry success FAIL: the merged remainder must sit under the archived heading');
    // (8) the non-task sub-heading stays with the archived section
    assert.ok(archived.includes('### Notes on scope\nA non-task sub-heading inside the Active Wave.'), `carry success FAIL: the sub-heading must stay archived:\n${archived}`);
    assert.ok(!fresh.includes('### Notes on scope'), 'carry success FAIL: the sub-heading must not move');
    // the validator is not at repair-required on the result
    const v = spawnSync('node', [path.join(SCRIPTS_DIR, 'mavp-validator.js'), dir], { cwd: dir, env: SPAWN_ENV(dir), encoding: 'utf8' });
    assert.notStrictEqual(v.status, 2, `carry success FAIL: validator exit 2 after the carry-over close:\n${v.stdout}${v.stderr}`);

    // (3) the record
    const summary = `Wave 1: 1 task(s) completed — Fixture task. Carried over to wave 2: 3 task(s) — ${CARRIED_LIST}.`;
    assert.strictEqual(st.wave_summary, summary, `carry success FAIL: wave_summary: ${st.wave_summary}`);
    assert.strictEqual(git(dir, 'log', '-1', '--format=%s'), 'chore: close wave 1');
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Operator-Confirmed,valueonly)'), S1);
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Carry-Over-Confirmed,valueonly)'), S2);
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Carried-Over,valueonly)'), CARRIED_LIST);
    const hash = git(dir, 'rev-parse', '--short', 'HEAD');
    const logLine = `wave close: W1 → W2 — goal: "ship the fixture" — operator-confirmed: "${S1}" — carry-over-confirmed: "${S2}" — carried over: ${CARRIED_LIST} — close commit ${hash}`;
    assert.ok(r.out.includes(logLine), `carry success FAIL: EXECUTION_LOG line.\nexpected: ${logLine}\ngot:\n${r.out}`);
    assert.ok(!/commit:/i.test(r.out.split('\n').find((l) => l.startsWith('wave close:'))), 'carry success FAIL: the printed line must not carry the literal evidence key');

    // (9) the plain refusal on the same fixture shape names --carry-over and its precondition
    const plain = buildCarryFixture('carry-refusal-text');
    const plainBefore = snapshot(plain);
    const pr = runAgent(plain, ['--operator-confirmed', S1]);
    assert.strictEqual(pr.status, 1, `carry refusal text FAIL: expected exit 1:\n${pr.out}`);
    assert.ok(pr.out.includes('--carry-over') && /Precondition: that statement/.test(pr.out), `carry refusal text FAIL: refusal must name --carry-over and its precondition:\n${pr.out}`);
    for (const id of ['T-001', 'T-002', 'T-003']) assert.ok(pr.out.includes(`  ${id} still`), `carry refusal text FAIL: ${id} no longer listed`);
    assertUnchanged(plain, plainBefore, 'carry refusal text');
    console.log('T-979 success passed: three Active entries untouched, three BACKLOG blocks byte-identical and in order under the fresh heading, remainder + sub-heading archived, summary/trailers/log line carry the list.');
  }

  {
    // (4) refusals leave the state artifacts and HEAD byte-identical
    const dir = buildCarryFixture('carry-refusals');
    const before = snapshot(dir);
    for (const [label, argv, expect] of [
      ['value missing', ['--operator-confirmed', S1, '--carry-over'], CARRY_OVER_STATEMENT_REQUIRED_MESSAGE],
      ['value empty', ['--operator-confirmed', S1, '--carry-over', ''], CARRY_OVER_STATEMENT_REQUIRED_MESSAGE],
      ['value blank', ['--operator-confirmed', S1, '--carry-over', '   '], CARRY_OVER_STATEMENT_REQUIRED_MESSAGE],
      ['value is the next flag', ['--operator-confirmed', S1, '--carry-over', '--next-goal', 'x'], CARRY_OVER_STATEMENT_REQUIRED_MESSAGE],
      ['no --operator-confirmed (refusal (a) first)', ['--carry-over', S2], OPERATOR_CONFIRMATION_REQUIRED_MESSAGE],
      ['neither statement', ['--carry-over'], OPERATOR_CONFIRMATION_REQUIRED_MESSAGE],
    ]) {
      const r = runAgent(dir, argv);
      assert.strictEqual(r.status, 1, `T-979 refusal (${label}) FAIL: expected exit 1, got ${r.status}:\n${r.out}`);
      assert.ok(r.out.includes(expect), `T-979 refusal (${label}) FAIL: expected message missing:\n${r.out}`);
      if (expect === OPERATOR_CONFIRMATION_REQUIRED_MESSAGE) assert.ok(!r.out.includes('--carry-over needs'), `T-979 refusal (${label}) FAIL: refusal (a) must come first`);
      assertUnchanged(dir, before, `T-979 refusal (${label})`);
    }
    assert.strictEqual(
      CARRY_OVER_STATEMENT_REQUIRED_MESSAGE.startsWith('--close-wave refused — --carry-over needs the operator'),
      true
    );

    // a finished or unrecognised entry beside unfinished ones refuses, naming the cause
    for (const [label, status, needle] of [
      ['merged', 'merged', '--close-session'],
      ['runtime_verified', 'runtime_verified', '--close-session'],
      ['deployed_dev', 'deployed_dev', '--close-session'],
      ['deferred', 'deferred', '--close-session'],
      ['unrecognised', 'bogus_status', 'unrecognised status'],
    ]) {
      const extra = `### T-950 — Extra entry
- **Status:** ${status}
- **Owner role:** developer
- **Verification type:** artifact
- **Last verified by:** —
- **Notes:** —

`;
      const d = buildCarryFixture(`carry-refuse-${label}`, { extraActive: extra });
      const b = snapshot(d);
      const r = runAgent(d, CARRY_ARGV);
      assert.strictEqual(r.status, 1, `T-979 refusal (${label}) FAIL: expected exit 1, got ${r.status}:\n${r.out}`);
      assert.ok(r.out.includes(`T-950 still ${status}`) && r.out.includes(needle), `T-979 refusal (${label}) FAIL: expected "T-950 still ${status}" and "${needle}":\n${r.out}`);
      assert.ok(!/T-00[123] still/.test(r.out), `T-979 refusal (${label}) FAIL: the carriable entries must not be listed as the cause:\n${r.out}`);
      assertUnchanged(d, b, `T-979 refusal (${label})`);
    }

    // an unrecognised status without --carry-over keeps the plain fail-closed refusal
    const bogus = buildFixture('carry-plain-bogus', { activeStatus: 'bogus_status' });
    const bogusBefore = snapshot(bogus);
    const br = runAgent(bogus, ['--operator-confirmed', S1]);
    assert.strictEqual(br.status, 1, `T-979 plain bogus FAIL:\n${br.out}`);
    assert.ok(br.out.includes('T-901 still bogus_status') && br.out.includes('--rescope-task'), `T-979 plain bogus FAIL:\n${br.out}`);
    assertUnchanged(bogus, bogusBefore, 'T-979 plain bogus');

    // a TASK_STATUS entry whose BACKLOG block is missing cannot be carried; nothing is written.
    // Through the CLI the validator (missing_in_backlog, exit 2) refuses first; the lib's own
    // refusal is the second line of defence and is asserted directly.
    const miss = buildCarryFixture('carry-missing-block', { omitBlock: 'T-002' });
    const missBefore = snapshot(miss);
    const mr = runAgent(miss, CARRY_ARGV);
    assert.strictEqual(mr.status, 1, `T-979 missing block FAIL: expected exit 1, got ${mr.status}:\n${mr.out}`);
    assertUnchanged(miss, missBefore, 'T-979 missing block (CLI)');
    const libRes = archiveActiveWaveInBacklog(path.join(miss, 'BACKLOG.md'), 1, { carryIds: ['T-001', 'T-002', 'T-003'] });
    assert.strictEqual(libRes.ok, false, 'T-979 missing block FAIL: the lib must refuse a carried id with no block');
    assert.ok(/T-002 has no block/.test(libRes.warning), `T-979 missing block FAIL: warning: ${libRes.warning}`);
    assertUnchanged(miss, missBefore, 'T-979 missing block (lib)');
    const noHeading = path.join(TMP_ROOT, 'no-heading-backlog.md');
    fs.writeFileSync(noHeading, '# BACKLOG\n\n## Selection rules\n', 'utf8');
    assert.strictEqual(archiveActiveWaveInBacklog(noHeading, 1, { carryIds: ['T-001'] }).ok, false, 'T-979 FAIL: no Active Wave heading with a carry request must refuse');
    assert.strictEqual(archiveActiveWaveInBacklog(noHeading, 1).ok, true, 'T-979 FAIL: without carryIds the no-heading case stays ok');

    // refusals (c) and (d) unchanged under the flag
    const noGoal = buildCarryFixture('carry-refuse-c', { state: { wave_goal: null } });
    const noGoalBefore = snapshot(noGoal);
    const cr = runAgent(noGoal, CARRY_ARGV);
    assert.strictEqual(cr.status, 1, `T-979 (c) FAIL:\n${cr.out}`);
    assert.ok(cr.out.includes('--set-wave-goal'), `T-979 (c) FAIL:\n${cr.out}`);
    assertUnchanged(noGoal, noGoalBefore, 'T-979 (c)');
    const bad = buildCarryFixture('carry-refuse-d');
    const badBefore = snapshot(bad);
    scriptsDirOverride = makeFakeValidatorDir(2);
    const dr = runAgent(bad, CARRY_ARGV);
    scriptsDirOverride = null;
    assert.strictEqual(dr.status, 1, `T-979 (d) FAIL:\n${dr.out}`);
    assert.ok(/validator exit 2/.test(dr.out), `T-979 (d) FAIL:\n${dr.out}`);
    assertUnchanged(bad, badBefore, 'T-979 (d)');
    console.log('T-979 refusals passed: empty/missing --carry-over value, no --operator-confirmed, merged-class / deferred / unrecognised entries, a missing block, (c) and (d) all leave the state artifacts and HEAD byte-identical.');
  }

  {
    // (5) both statements pass through the one-line normaliser
    const dir = buildCarryFixture('carry-trailer-injection');
    const forgedA = 'first\nOperator-Confirmed: forged one';
    const forgedB = 'second\nOperator-Confirmed: forged two\nCarried-Over: T-999 (merged)';
    const r = runAgent(dir, ['--operator-confirmed', forgedA, '--carry-over', forgedB]);
    assert.strictEqual(r.status, 0, `T-979 injection FAIL: expected exit 0, got ${r.status}:\n${r.out}`);
    const trailers = git(dir, 'log', '-1', '--format=%(trailers)').split('\n').filter(Boolean);
    assert.strictEqual(trailers.filter((l) => l.startsWith('Operator-Confirmed:')).length, 1, `T-979 injection FAIL: exactly one Operator-Confirmed trailer expected, got:\n${trailers.join('\n')}`);
    assert.strictEqual(trailers.filter((l) => l.startsWith('Carried-Over:')).length, 1, `T-979 injection FAIL: exactly one Carried-Over trailer expected, got:\n${trailers.join('\n')}`);
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Operator-Confirmed,valueonly)'), 'first Operator-Confirmed: forged one');
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Carry-Over-Confirmed,valueonly)'), 'second Operator-Confirmed: forged two Carried-Over: T-999 (merged)');
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Carried-Over,valueonly)'), CARRIED_LIST);
    console.log('T-979 injection passed: a line break plus a trailer-shaped text in either statement yields exactly one Operator-Confirmed and one Carried-Over trailer.');
  }

  {
    // (6) terminal path
    const dir = buildCarryFixture('carry-terminal');
    const before = snapshot(dir);
    // without the flag: the plain refusal, before any prompt
    const plain = await runTerminal(dir, []);
    assert.strictEqual(plain.status, 1, `T-979 terminal plain FAIL:\n${plain.out}`);
    assert.ok(plain.out.includes('T-001 still planned') && !plain.out.includes('Type the wave number'), `T-979 terminal plain FAIL:\n${plain.out}`);
    assertUnchanged(dir, before, 'T-979 terminal plain');
    // a wrong answer aborts byte-identical; the list and the count come first
    for (const wrong of ['no', '2', '']) {
      const r = await runTerminal(dir, [{ match: 'Type the wave number', answer: wrong }], ['--carry-over']);
      assert.strictEqual(r.status, 1, `T-979 terminal wrong (${JSON.stringify(wrong)}) FAIL: expected exit 1:\n${r.out}`);
      assert.ok(r.out.includes('Aborted'), `T-979 terminal wrong FAIL:\n${r.out}`);
      const iList = r.out.indexOf('  T-003 qa_passed');
      const iPrompt = r.out.indexOf('Type the wave number');
      assert.ok(r.out.includes('  T-001 planned') && r.out.includes('  T-002 dev_done') && iList !== -1 && iList < iPrompt, `T-979 terminal FAIL: the unfinished tasks must be listed before the prompt:\n${r.out}`);
      assert.ok(r.out.includes('carry over 3 unfinished task(s): '), `T-979 terminal FAIL: the prompt must name the count:\n${r.out}`);
      assertUnchanged(dir, before, `T-979 terminal wrong (${JSON.stringify(wrong)})`);
    }
    // the typed wave number is the single confirmation
    const ok = await runTerminal(dir, [
      { match: 'Type the wave number', answer: '1' },
      { match: 'Goal for wave 2', answer: '' },
      { match: 'Run git push?', answer: 'n' },
    ], ['--carry-over']);
    assert.strictEqual(ok.status, 0, `T-979 terminal success FAIL: expected exit 0, got ${ok.status}:\n${ok.out}`);
    assert.strictEqual(readState(dir).wave, 2);
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Operator-Confirmed,valueonly)'), PIPED_OVERRIDE_CONFIRMATION_LABEL);
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Carry-Over-Confirmed,valueonly)'), PIPED_OVERRIDE_CONFIRMATION_LABEL);
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Carried-Over,valueonly)'), CARRIED_LIST);
    const after = fs.readFileSync(path.join(dir, 'BACKLOG.md'), 'utf8');
    for (const id of ['T-001', 'T-002', 'T-003']) assert.ok(after.slice(0, after.indexOf('## Wave 1 — Archived')).includes(CARRY_BLOCKS[id]), `T-979 terminal success FAIL: ${id} block not carried`);
    console.log('T-979 terminal passed: list and count before the prompt, wrong answers abort byte-identical, the typed wave number carries the tasks, without the flag the plain refusal stands.');
  }

  {
    // (7) the flag with nothing unfinished is a plain close
    const dir = buildFixture('carry-nothing');
    const r = runAgent(dir, ['--operator-confirmed', S1, '--carry-over', S2]);
    assert.strictEqual(r.status, 0, `T-979 nothing-to-carry FAIL: expected exit 0, got ${r.status}:\n${r.out}`);
    FIELDS_AFTER_CLOSE(readState(dir), null);
    assert.strictEqual(
      git(dir, 'log', '-1', '--format=%B'),
      `chore: close wave 5\n\nOperator-Confirmed: ${S1}\nWave-Goal: ship the fixture`,
      'T-979 nothing-to-carry FAIL: the message must equal a plain close (no Carried-Over trailer)'
    );
    assert.ok(!r.out.includes('carried over'), `T-979 nothing-to-carry FAIL: the log line must not mention a carry-over:\n${r.out}`);
    console.log('T-979 nothing-to-carry passed: with the flag and no unfinished entry the close is plain, with no Carried-Over trailer.');
  }

  // --------------------------------------------------------- parked waiver
  {
    const state = { wave_goal: null, parked_waves: ['Wave 5 — waiting on external review'] };
    const dir = buildFixture('parked-agent', { state });
    const r = runAgent(dir, ['--operator-confirmed', 'park-close it']);
    assert.strictEqual(r.status, 0, `parked agent FAIL: expected exit 0, got ${r.status}:\n${r.out}`);
    FIELDS_AFTER_CLOSE(readState(dir), null);
    assert.ok(git(dir, 'log', '-1', '--format=%B').includes('Wave-Goal: parked — waiting on external review'), 'parked agent FAIL: Wave-Goal trailer');
    assert.ok(r.out.includes('goal: "parked — waiting on external review"'), `parked agent FAIL: EXECUTION_LOG line, got:\n${r.out}`);

    const dir2 = buildFixture('parked-terminal', { state });
    const t = await runTerminal(dir2, [
      { match: 'Type the wave number', answer: '5' },
      { match: 'Goal for wave 6', answer: '' },
      { match: 'Run git push?', answer: 'n' },
    ]);
    assert.strictEqual(t.status, 0, `parked terminal FAIL: expected exit 0, got ${t.status}:\n${t.out}`);
    assert.ok(t.out.includes('Wave 5 is parked — waiting on external review'), `parked terminal FAIL: expected the parked line, got:\n${t.out}`);
    assert.ok(!t.out.includes('Wave 5 goal:'), 'parked terminal FAIL: must print the parked line instead of a goal line');
    console.log('parked-wave waiver passed on both paths.');
  }

  // ------------------------------------ T-910: parked wave WITH a goal set
  {
    const goal = 'ship the fixture';
    const reason = 'waiting on external review';
    const state = { wave_goal: goal, parked_waves: [`Wave 5 — ${reason}`] };
    const statement = 'park-close it';

    // (a) agent path: Wave-Goal records the parked reason, Parked-Goal carries G.
    const dir = buildFixture('parked-goal-agent', { state });
    const r = runAgent(dir, ['--operator-confirmed', statement]);
    assert.strictEqual(r.status, 0, `parked+goal agent FAIL: expected exit 0, got ${r.status}:\n${r.out}`);
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Wave-Goal,valueonly)'), `parked — ${reason}`, 'parked+goal agent FAIL: Wave-Goal trailer must be the parked reason');
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Parked-Goal,valueonly)'), goal, 'parked+goal agent FAIL: Parked-Goal trailer must carry the goal');
    assert.strictEqual(git(dir, 'log', '-1', '--format=%(trailers:key=Operator-Confirmed,valueonly)'), statement);
    const shortHash = git(dir, 'rev-parse', '--short', 'HEAD');
    const expectedLine = `wave close: W5 → W6 — goal: "parked — ${reason}" — recorded goal, not confirmed as met: "${goal}" — operator-confirmed: "${statement}" — close commit ${shortHash}`;
    assert.ok(r.out.includes(expectedLine), `parked+goal agent FAIL: EXECUTION_LOG line.\nexpected: ${expectedLine}\ngot:\n${r.out}`);
    assert.ok(!/Wave-Goal: ship the fixture/.test(git(dir, 'log', '-1', '--format=%B')), 'parked+goal agent FAIL: the goal must not sit in the Wave-Goal trailer');

    // (b) parked wave with an empty goal: exact trailers and log line as before, no Parked-Goal.
    const dirB = buildFixture('parked-nogoal-bytes', { state: { wave_goal: null, parked_waves: [`Wave 5 — ${reason}`] } });
    const rb = runAgent(dirB, ['--operator-confirmed', statement]);
    assert.strictEqual(rb.status, 0, `parked no-goal FAIL:\n${rb.out}`);
    const bodyB = git(dirB, 'log', '-1', '--format=%B');
    assert.strictEqual(bodyB, `chore: close wave 5\n\nOperator-Confirmed: ${statement}\nWave-Goal: parked — ${reason}`, `parked no-goal FAIL: message bytes changed:\n${bodyB}`);
    const hashB = git(dirB, 'rev-parse', '--short', 'HEAD');
    assert.ok(rb.out.includes(`wave close: W5 → W6 — goal: "parked — ${reason}" — operator-confirmed: "${statement}" — close commit ${hashB}`), `parked no-goal FAIL: log line changed:\n${rb.out}`);

    // (c) non-parked wave with a goal (another wave is parked): exact bytes as before.
    const dirC = buildFixture('nonparked-goal-bytes', { state: { parked_waves: ['Wave 4 — a different wave'] } });
    const rc = runAgent(dirC, ['--operator-confirmed', statement]);
    assert.strictEqual(rc.status, 0, `non-parked FAIL:\n${rc.out}`);
    const bodyC = git(dirC, 'log', '-1', '--format=%B');
    assert.strictEqual(bodyC, `chore: close wave 5\n\nOperator-Confirmed: ${statement}\nWave-Goal: ${goal}`, `non-parked FAIL: message bytes changed:\n${bodyC}`);
    const hashC = git(dirC, 'rev-parse', '--short', 'HEAD');
    assert.ok(rc.out.includes(`wave close: W5 → W6 — goal: "${goal}" — operator-confirmed: "${statement}" — close commit ${hashC}`), `non-parked FAIL: log line changed:\n${rc.out}`);
    assert.ok(!rc.out.includes('not confirmed'), 'non-parked FAIL: must not carry the recorded-goal marker');

    // (d) terminal path: parked reason first, goal shown as recorded, prompt does not ask about the goal being met.
    const dirD = buildFixture('parked-goal-terminal', { state });
    const t = await runTerminal(dirD, [
      { match: 'Type the wave number', answer: '5' },
      { match: 'Goal for wave 6', answer: '' },
      { match: 'Run git push?', answer: 'n' },
    ]);
    assert.strictEqual(t.status, 0, `parked+goal terminal FAIL: expected exit 0, got ${t.status}:\n${t.out}`);
    const iParked = t.out.indexOf(`Wave 5 is parked — ${reason}`);
    const iRecorded = t.out.indexOf(`Wave 5 recorded goal (not confirmed as met): ${goal}`);
    assert.ok(iParked !== -1 && iRecorded > iParked, `parked+goal terminal FAIL: parked line must come first, then the recorded goal:\n${t.out}`);
    assert.ok(!t.out.includes('Wave 5 goal:'), 'parked+goal terminal FAIL: must not print the goal as "Wave 5 goal:"');
    assert.ok(t.out.includes('Type the wave number (5) to confirm closing this parked wave: '), `parked+goal terminal FAIL: prompt text:\n${t.out}`);
    assert.ok(!t.out.includes('goal is met and close it'), 'parked+goal terminal FAIL: the prompt must not ask to confirm the goal is met');
    assert.strictEqual(git(dirD, 'log', '-1', '--format=%(trailers:key=Wave-Goal,valueonly)'), `parked — ${reason}`);
    assert.strictEqual(git(dirD, 'log', '-1', '--format=%(trailers:key=Parked-Goal,valueonly)'), goal);
    assert.ok(t.out.includes(`goal: "parked — ${reason}" — recorded goal, not confirmed as met: "${goal}" — operator-confirmed: "${PIPED_OVERRIDE_CONFIRMATION_LABEL}"`), `parked+goal terminal FAIL: log line:\n${t.out}`);

    // (e) the refusals still fire on a parked wave with a goal (Active tasks left).
    const dirE = buildFixture('parked-goal-refuse', { activeStatus: 'in_progress', state });
    const beforeE = snapshot(dirE);
    const re = runAgent(dirE, ['--operator-confirmed', statement]);
    assert.strictEqual(re.status, 1, `parked+goal refusal FAIL:\n${re.out}`);
    assert.ok(re.out.includes('T-901 still in_progress'), `parked+goal refusal FAIL:\n${re.out}`);
    assertUnchanged(dirE, beforeE, 'parked+goal refusal');
    console.log('T-910 passed: parked wave with a goal records the reason in Wave-Goal, the goal in Parked-Goal; empty-goal and non-parked bytes unchanged; terminal text honest.');
  }

  // ------------------------------------- double-bump protection (Case 13)
  {
    // A refused (validator exit 2) run must not bump; after repair the re-run
    // bumps exactly once.
    const dir = buildFixture('double-bump');
    const before = readState(dir);
    scriptsDirOverride = makeFakeValidatorDir(2);
    const refused = runAgent(dir, ['--operator-confirmed', 'ok']);
    assert.strictEqual(refused.status, 1, `double-bump FAIL: expected the exit-2 run to refuse:\n${refused.out}`);
    const afterRefused = readState(dir);
    assert.strictEqual(afterRefused.wave, before.wave, 'double-bump FAIL: wave must be unchanged after a validator exit-2 refusal');
    assert.strictEqual(afterRefused.wave_session, before.wave_session, 'double-bump FAIL: wave_session must be unchanged after a refusal');

    // "Repair": the validator now exits 0; re-run.
    scriptsDirOverride = makeFakeValidatorDir(0);
    const repaired = runAgent(dir, ['--operator-confirmed', 'ok']);
    assert.strictEqual(repaired.status, 0, `double-bump FAIL: repaired re-run should succeed:\n${repaired.out}`);
    assert.strictEqual(readState(dir).wave, before.wave + 1, `double-bump FAIL: expected exactly one bump, got ${readState(dir).wave}`);
    console.log('Case 13 protection passed: a validator exit-2 refusal leaves wave/wave_session unchanged; the repaired re-run bumps exactly once.');
  }

  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  console.log('\nAll T-820 --close-wave assertions passed.');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
