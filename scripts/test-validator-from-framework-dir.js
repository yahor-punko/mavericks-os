'use strict';
// Regression test: T-1045 — the ritual scripts start the validator that sits
// beside them (the directory their lib was loaded from), never a path derived
// from the MAVERICKS_SCRIPTS variable or from a legacy folder under the home
// directory.
//
// The subject of this test is the environment most test files pin away, so it
// is built explicitly here: MAVERICKS_SCRIPTS is REMOVED from the spawn env and
// HOME (plus USERPROFILE) points at an empty temporary directory, whatever the
// developer's or the CI's own environment holds. Fixture projects only, in a
// temporary directory; nothing runs against this repository.
//
// Part 1 — close-session on a fixture whose real validator result is exit 2:
//          both writes are SKIPPED, wave_session and HEAD stay put, no
//          module-not-found error.
// Part 2/3 — apply-decomposition, new-task, update-task, quick-task,
//          quick-merge and merge-task each run the validator and report the
//          fixture's real state (healthy fixture and exit 2 fixture).
// Part 4 — with MAVERICKS_SCRIPTS set to the framework scripts directory every
//          result of Parts 2/3 is the same (exit code and normalised output).
//          With it set to a directory holding some OTHER validator, the six
//          scripts that load the lib by a relative require ignore it.
// Part 5 — static: the legacy home-folder segment appears in a framework path
//          only inside the two lib candidate lists.
//
// Node built-ins only — no npm dependencies (see .claude/rules/scripts.md).

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');

const SCRIPTS_DIR = __dirname;
const script = name => path.join(SCRIPTS_DIR, `mavp-operator-${name}.js`);
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 't1045-validator-dir-'));
const EMPTY_HOME = path.join(TMP_ROOT, 'empty-home');
fs.mkdirSync(EMPTY_HOME);

const ANSI = /\x1b\[[0-9;]*m/g;
const MODULE_ERROR = /Cannot find module|MODULE_NOT_FOUND/;
let seq = 0;

/** Spawn env: MAVERICKS_SCRIPTS removed and HOME an empty dir, unless `scriptsVar` is given. */
function envFor(root, scriptsVar) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith('GIT_') || k === 'MAVERICKS_SCRIPTS' || k === 'MAVERICKS_HOME') delete env[k];
  }
  env.HOME = EMPTY_HOME;
  env.USERPROFILE = EMPTY_HOME;
  env.MAVERICKS_PROJECT_ROOT = root;
  if (scriptsVar) env.MAVERICKS_SCRIPTS = scriptsVar;
  return env;
}

function git(dir, ...args) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  const r = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
  return (r.stdout || '').trim();
}

const blockBacklog = (id, st) =>
  `### ${id} — Task ${id}\n- **Status:** ${st}\n- **Owner role:** developer\n- **Repo:** fixture\n- **Verification type:** artifact\n\n**Problem:** p\n\n`;
const blockStatus = (id, st) =>
  `### ${id} — Task ${id}\n- **Status:** ${st}\n- **Owner role:** developer\n- **Verification type:** artifact\n- **Last verified by:** n/a\n- **Evidence:** none\n\n`;

/**
 * kind 'healthy': T-001 planned and T-002 qa_passed in both files.
 * kind 'repair': T-001 planned in BACKLOG but in_progress in TASK_STATUS (a
 * status mismatch) and T-002 present in BACKLOG only — the real validator
 * result is exit 2.
 */
function makeFixture(kind) {
  const dir = path.join(TMP_ROOT, `fx-${kind}-${++seq}`);
  fs.mkdirSync(dir);
  let backlog = '# Backlog\n\n## Active Wave — Wave 1\n\n';
  let status = '# Task Status\n\n## Active tasks\n\n';
  if (kind === 'healthy') {
    backlog += blockBacklog('T-001', 'planned') + blockBacklog('T-002', 'qa_passed');
    status += blockStatus('T-001', 'planned') + blockStatus('T-002', 'qa_passed');
  } else {
    backlog += blockBacklog('T-001', 'planned') + blockBacklog('T-002', 'planned');
    status += blockStatus('T-001', 'in_progress');
  }
  status += '## Recently completed tasks\n\n';
  fs.writeFileSync(path.join(dir, 'note.txt'), 'w\n');
  fs.writeFileSync(path.join(dir, 'BACKLOG.md'), backlog);
  fs.writeFileSync(path.join(dir, 'TASK_STATUS.md'), status);
  fs.writeFileSync(path.join(dir, 'PROCESS_STATE.json'), JSON.stringify({
    initiative: 'fixture', stage: 'execution', wave: 1, wave_status: 'execution',
    wave_goal: 'fixture wave goal', parked_waves: [], active_slices: [], next_action: null,
    blocker: null, stage_owner: 'main_agent', last_task_id: 2, last_updated: '2020-01-01',
    deploy_contours: 0, wave_summary: null, rechecks: [], wave_session: 3,
  }, null, 2) + '\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'fixture@example.com');
  git(dir, 'config', 'user.name', 'Fixture');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture: initial state');
  // A one-file, one-line edit of an existing file, for quick-merge's XS guard.
  fs.writeFileSync(path.join(dir, 'note.txt'), 'x\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture: xs change');
  return dir;
}

function run(name, dir, argv, input, scriptsVar) {
  const r = spawnSync(process.execPath, [script(name), ...argv], {
    cwd: dir, env: envFor(dir, scriptsVar), input: input || '', encoding: 'utf8', timeout: 60000,
  });
  const out = ((r.stdout || '') + (r.stderr || '')).replace(ANSI, '');
  return { status: r.status, out, norm: out.split(dir).join('<ROOT>') };
}

/**
 * merge-task reads its answers through readline, which loses lines piped in all
 * at once, so each answer is written when its prompt appears.
 */
function runPrompted(name, dir, answers, markers, scriptsVar) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [script(name)], { cwd: dir, env: envFor(dir, scriptsVar) });
    let out = '';
    let sent = 0;
    const answer = () => {
      while (sent < answers.length && out.includes(markers[sent])) child.stdin.write(`${answers[sent++]}\n`);
    };
    child.stdout.on('data', d => { out += d.toString(); answer(); });
    child.stderr.on('data', d => { out += d.toString(); });
    child.on('close', status => {
      const clean = out.replace(ANSI, '');
      resolve({ status, out: clean, norm: clean.split(dir).join('<ROOT>') });
    });
  });
}
const MERGE_MARKERS = ['Task ID to merge', "Commit hash (or 'none')", 'Evidence summary'];

const wave = dir => JSON.parse(fs.readFileSync(path.join(dir, 'PROCESS_STATE.json'), 'utf8')).wave_session;
const head = dir => git(dir, 'rev-parse', 'HEAD');
const decomposition =
  '<!-- mavp-decomposition-start -->\ntitle: One more task\nowner_role: developer\nverification_type: unit\n' +
  'problem: P.\nacceptance_criteria: C.\nrepo: fixture\n<!-- mavp-decomposition-end -->\n';

/**
 * Each case builds its own fixture, runs one command and names the lines the
 * output must carry — written from the contract (the validator's own verdict
 * for that fixture: 0 healthy, 2 repair required), not copied from a run.
 */
const CASES = {
  'apply-decomposition / healthy': v => {
    const dir = makeFixture('healthy');
    const file = path.join(dir, 'decomposition.md');
    fs.writeFileSync(file, decomposition);
    return { r: run('apply-decomposition', dir, [file], '', v), expect: [/Validator: healthy/], status: 0 };
  },
  'apply-decomposition / repair': v => {
    const dir = makeFixture('repair');
    const file = path.join(dir, 'decomposition.md');
    fs.writeFileSync(file, decomposition);
    return { r: run('apply-decomposition', dir, [file], '', v), expect: [/Validator: repair required \(exit 2\)/], status: 2 };
  },
  'new-task / healthy': v => {
    const dir = makeFixture('healthy');
    return { r: run('new-task', dir, ['--title', 'Fresh task', '--owner', 'developer', '--repo', 'fixture'], '', v), expect: [/Validator passed/], status: 0 };
  },
  'new-task / repair': v => {
    const dir = makeFixture('repair');
    return { r: run('new-task', dir, ['--title', 'Fresh task', '--owner', 'developer', '--repo', 'fixture'], '', v), expect: [/Validator exit 2 /], status: 0 };
  },
  'update-task / healthy': v => {
    const dir = makeFixture('healthy');
    return { r: run('update-task', dir, ['T-001', 'ready_for_qa'], '', v), expect: [/Validator passed/], status: 0 };
  },
  'update-task / repair': v => {
    const dir = makeFixture('repair');
    return { r: run('update-task', dir, ['T-001', 'ready_for_qa'], '', v), expect: [/Validator exit 2 /], status: 0 };
  },
  'quick-task / healthy': v => {
    const dir = makeFixture('healthy');
    return { r: run('quick-task', dir, ['--title', 'Quick one', '--problem', 'P', '--repo', 'fixture'], '', v), expect: [/Validator: healthy/], status: 0 };
  },
  'quick-task / repair': v => {
    const dir = makeFixture('repair');
    return { r: run('quick-task', dir, ['--title', 'Quick one', '--problem', 'P', '--repo', 'fixture'], '', v), expect: [/Validator: repair required \(exit 2\)/], status: 2 };
  },
  'quick-merge / healthy': v => {
    const dir = makeFixture('healthy');
    return { r: run('quick-merge', dir, [], `Small change\n${head(dir)}\n\n`, v), expect: [/Validator: healthy/], status: 0 };
  },
  'quick-merge / repair': v => {
    const dir = makeFixture('repair');
    return { r: run('quick-merge', dir, [], `Small change\n${head(dir)}\n\n`, v), expect: [/Validator: repair required \(exit 2\)/], status: 2 };
  },
  'merge-task / healthy': async v => {
    const dir = makeFixture('healthy');
    return { r: await runPrompted('merge-task', dir, ['T-002', head(dir), 'Merged by the test'], MERGE_MARKERS, v), expect: [/Validator passed/], status: 0 };
  },
  'merge-task / repair': async v => {
    const dir = makeFixture('repair');
    // The repair fixture holds no qa_passed task; give T-002 that status in
    // BACKLOG (it stays absent from TASK_STATUS, so the result stays exit 2).
    // merge-task refuses a task with no TASK_STATUS entry, so give TASK_STATUS
    // an entry too while T-001 keeps the status mismatch.
    const bl = path.join(dir, 'BACKLOG.md');
    const ts = path.join(dir, 'TASK_STATUS.md');
    fs.writeFileSync(bl, fs.readFileSync(bl, 'utf8').replace(/(### T-002[^]*?\*\*Status:\*\* )planned/, '$1qa_passed'));
    fs.writeFileSync(ts, fs.readFileSync(ts, 'utf8').replace('## Recently completed tasks', blockStatus('T-002', 'qa_passed') + '## Recently completed tasks'));
    return { r: await runPrompted('merge-task', dir, ['T-002', head(dir), 'Merged by the test'], MERGE_MARKERS, v), expect: [/Validator exited 2 — merge aborted/], status: 1 };
  },
};

function check(label, c) {
  const { r, expect, status } = c;
  assert.ok(!MODULE_ERROR.test(r.out), `${label} FAIL: module-not-found error in output:\n${r.out}`);
  for (const re of expect) {
    assert.ok(re.test(r.out), `${label} FAIL: missing ${re} in output:\n${r.out}`);
  }
  assert.strictEqual(r.status, status, `${label} FAIL: exit status ${r.status}, expected ${status}:\n${r.out}`);
}

/** Drop the run-specific parts: fixture directory names, hashes, dates. */
function normalise(text) {
  return text.replace(/fx-[a-z]+-\d+/g, 'fx').replace(/\b[0-9a-f]{7,40}\b/g, '<hash>').replace(/\d{4}-\d{2}-\d{2}/g, '<date>');
}

(async () => {
// ---------------------------------------------------------------------------
// Part 1 — close-session, exit 2 fixture, variable unset, empty home
// ---------------------------------------------------------------------------
{
  const dir = makeFixture('repair');
  const waveBefore = wave(dir);
  const headBefore = head(dir);
  const stateBefore = fs.readFileSync(path.join(dir, 'PROCESS_STATE.json'), 'utf8');
  const r = run('close-session', dir, ['--non-interactive']);
  assert.ok(!MODULE_ERROR.test(r.out), `Part 1 FAIL: module-not-found error in output:\n${r.out}`);
  assert.ok(/PROCESS_STATE mutation SKIPPED — validator exit 2/.test(r.out), `Part 1 FAIL: no PROCESS_STATE mutation SKIPPED line:\n${r.out}`);
  assert.ok(/session commit SKIPPED — validator exit 2/.test(r.out), `Part 1 FAIL: no session commit SKIPPED line:\n${r.out}`);
  assert.strictEqual(wave(dir), waveBefore, 'Part 1 FAIL: wave_session changed');
  assert.strictEqual(head(dir), headBefore, 'Part 1 FAIL: HEAD moved');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'PROCESS_STATE.json'), 'utf8'), stateBefore, 'Part 1 FAIL: PROCESS_STATE.json changed');
  console.log(`Part 1 passed: close-session on the exit 2 fixture skipped both writes (wave_session ${waveBefore}, HEAD unchanged)`);
}

// ---------------------------------------------------------------------------
// Parts 2/3 — every command on a healthy and an exit 2 fixture, variable unset;
// Part 4 — the same results with the variable set to the framework scripts dir.
// ---------------------------------------------------------------------------
{
  const unset = {};
  for (const [label, make] of Object.entries(CASES)) {
    const c = await make(undefined);
    check(`Part 2/3 ${label}`, c);
    unset[label] = c.r;
  }
  console.log(`Part 2/3 passed: ${Object.keys(CASES).length} command/fixture cases ran the validator with the variable unset`);

  for (const [label, make] of Object.entries(CASES)) {
    const c = await make(SCRIPTS_DIR);
    check(`Part 4 ${label}`, c);
    assert.strictEqual(c.r.status, unset[label].status, `Part 4 ${label} FAIL: exit status differs from the unset run`);
    assert.strictEqual(
      normalise(c.r.norm), normalise(unset[label].norm),
      `Part 4 ${label} FAIL: output differs between variable unset and variable set to the framework scripts dir`
    );
  }
  console.log('Part 4 passed: with MAVERICKS_SCRIPTS set to the framework scripts dir every result is the same');

  // close-session: same decision with the variable set to the framework dir.
  const dir = makeFixture('repair');
  const waveBefore = wave(dir);
  const r = run('close-session', dir, ['--non-interactive'], '', SCRIPTS_DIR);
  assert.ok(/PROCESS_STATE mutation SKIPPED/.test(r.out) && /session commit SKIPPED/.test(r.out), `Part 4 close-session FAIL:\n${r.out}`);
  assert.strictEqual(wave(dir), waveBefore, 'Part 4 close-session FAIL: wave_session changed');
}

// Part 4b — with the variable pointing at a directory that holds some OTHER
// validator, a script that loads the lib by a relative require ignores it and
// uses the validator beside it.
{
  const other = path.join(TMP_ROOT, 'other-scripts');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'mavp-validator.js'), "process.stdout.write('other validator\\n');\nprocess.exit(0);\n");
  const dir = makeFixture('repair');
  const r = run('new-task', dir, ['--title', 'Fresh task', '--owner', 'developer', '--repo', 'fixture'], '', other);
  assert.ok(/Validator exit 2 /.test(r.out), `Part 4b FAIL: new-task did not use the validator beside it:\n${r.out}`);
  console.log('Part 4b passed: a MAVERICKS_SCRIPTS directory holding another validator is ignored by new-task');
}

// Part 4c — close-session with MAVERICKS_SCRIPTS pointing at a COPY of the
// framework scripts whose lib predates the VALIDATOR_PATH export. The validator
// path must still come from that directory (never be undefined, which would run
// a nonexistent file, exit 1, and let the exit 2 guard fail open): both writes
// are SKIPPED and wave_session and HEAD stay put.
{
  const old = path.join(TMP_ROOT, 'old-lib-scripts');
  fs.mkdirSync(old);
  for (const f of fs.readdirSync(SCRIPTS_DIR)) {
    if (f.endsWith('.js') && !f.startsWith('test-')) fs.copyFileSync(path.join(SCRIPTS_DIR, f), path.join(old, f));
  }
  const libPath = path.join(old, 'mavp-operator-lib.js');
  const lib = fs.readFileSync(libPath, 'utf8');
  const stripped = lib.replace('\n  VALIDATOR_PATH,\n', '\n');
  assert.notStrictEqual(stripped, lib, 'Part 4c FAIL: could not remove the VALIDATOR_PATH export from the lib copy');
  fs.writeFileSync(libPath, stripped);
  const dir = makeFixture('repair');
  const waveBefore = wave(dir);
  const headBefore = head(dir);
  const stateBefore = fs.readFileSync(path.join(dir, 'PROCESS_STATE.json'), 'utf8');
  const r = run('close-session', dir, ['--non-interactive'], '', old);
  assert.ok(/PROCESS_STATE mutation SKIPPED — validator exit 2/.test(r.out), `Part 4c FAIL: no PROCESS_STATE mutation SKIPPED line:\n${r.out}`);
  assert.ok(/session commit SKIPPED — validator exit 2/.test(r.out), `Part 4c FAIL: no session commit SKIPPED line:\n${r.out}`);
  assert.strictEqual(wave(dir), waveBefore, 'Part 4c FAIL: wave_session changed');
  assert.strictEqual(head(dir), headBefore, 'Part 4c FAIL: HEAD moved');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'PROCESS_STATE.json'), 'utf8'), stateBefore, 'Part 4c FAIL: PROCESS_STATE.json changed');
  console.log('Part 4c passed: close-session with an older lib (no VALIDATOR_PATH export) still skips both writes on exit 2');
}

// ---------------------------------------------------------------------------
// Part 5 — static: where the legacy home-folder segment may appear.
// ---------------------------------------------------------------------------
{
  // The segment is the pair 'Documents', 'mavericks' written as consecutive
  // path.join arguments, or the slash form in code. A bare 'Documents' alone
  // (mavp-operator-check-sync.js scans ~/Documents for projects, a different
  // purpose) is not it.
  const PAIR = /['"]Documents['"]\s*,\s*['"]mavericks['"]/;
  const SLASH = /Documents\/mavericks/;
  const ALLOWED = new Set(['mavp-operator-agent.js', 'mavp-operator-close-session.js']);
  const files = fs.readdirSync(SCRIPTS_DIR).filter(f => /^mavp-operator-.*\.js$/.test(f));
  assert.ok(files.length > 20, 'Part 5 FAIL: scan found suspiciously few operator scripts');
  for (const f of files) {
    const lines = fs.readFileSync(path.join(SCRIPTS_DIR, f), 'utf8').split('\n');
    const hits = [];
    lines.forEach((line, i) => {
      const isComment = /^\s*(\*|\/\/|\/\*)/.test(line);
      if (PAIR.test(line) || (SLASH.test(line) && !isComment)) hits.push(i);
    });
    if (!ALLOWED.has(f)) {
      assert.deepStrictEqual(hits, [], `Part 5 FAIL: ${f} names the legacy home folder in a framework path (line ${hits.map(i => i + 1).join(', ')})`);
      continue;
    }
    // Allowed files: exactly one occurrence, inside resolveMavericksScriptsDir().
    assert.strictEqual(hits.length, 1, `Part 5 FAIL: ${f} should name the legacy folder exactly once, found ${hits.length}`);
    const start = lines.findIndex(l => /^function resolveMavericksScriptsDir\(/.test(l));
    const end = lines.findIndex((l, i) => i > start && l === '}');
    assert.ok(start >= 0 && end > start, `Part 5 FAIL: ${f} has no resolveMavericksScriptsDir()`);
    assert.ok(hits[0] > start && hits[0] < end, `Part 5 FAIL: ${f} names the legacy folder outside the lib candidate list`);
  }
  // The scripts take the validator from the lib's export; none builds the path
  // from the variable (code lines only; comments may name it).
  const codeOf = n => fs.readFileSync(script(n), 'utf8').split('\n').filter(l => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
  for (const n of ['apply-decomposition', 'new-task', 'quick-task', 'merge-task', 'update-task', 'quick-merge']) {
    const code = codeOf(n);
    assert.ok(!/MAVERICKS_SCRIPTS/.test(code), `Part 5 FAIL: ${n} still reads MAVERICKS_SCRIPTS in code`);
    assert.ok(/VALIDATOR_PATH/.test(code), `Part 5 FAIL: ${n} does not use the lib's VALIDATOR_PATH`);
  }
  assert.ok(/const VALIDATOR = path\.join\(MAVERICKS_SCRIPTS_DIR, 'mavp-validator\.js'\);/.test(codeOf('close-session')), 'Part 5 FAIL: close-session VALIDATOR is not built from the directory the lib was loaded from');
  console.log('Part 5 passed: the legacy home-folder segment appears only inside the two lib candidate lists');
}

fs.rmSync(TMP_ROOT, { recursive: true, force: true });
console.log('All T-1045 assertions passed.');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
