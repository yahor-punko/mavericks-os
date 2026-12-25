'use strict';
// Regression test: T-1067 — a --close-session run whose writes were withheld (the
// validator reports repair required, or gave no verdict at all) must not report
// a closed session. In both run modes it prints one closing line saying the
// session was NOT closed, which condition withheld the writes and the command to
// run next; it prints no Session closed line; it exits with status 2;
// PROCESS_STATE.json is byte-identical and HEAD is unmoved; the saved report of
// the last real close is neither replaced nor deleted; and a run that follows is
// not answered as already closed.
//
// Part 1 — withheld runs: {validator throws, real validator exit 2} x
//          {--non-interactive, --interactive}.
// Part 2 — the follow-up: a real close saves its report, the tree then goes
//          repair-required; the withheld run leaves that report byte-identical
//          and a second run is again not-closed, never "Already closed".
// Part 3 — a healthy and a drifting fixture still close: the closed line, the
//          report line and the RENAME_SESSION line, in that order, exit 0, a
//          close commit. When T1067_PARENT_SRC names the parent's copy of the
//          script (evidence runs only), the two outputs are also compared.
//
// Part 4 — the operator wrapper (the one process caller of this command) passes
//          the status through: a withheld run through scripts/mavp-operator
//          exits 2, a healthy one 0. --close-wave does not start this command
//          as a process (it imports runValidator() only), so it has no status
//          to read; test-close-wave.js and test-validator-verdict.js pin its own
//          refusals.
//
// Part 5 — T-1077: a run that withheld its writes raises no push question. A
//          fixture with an upstream (a bare remote in a temporary directory, the
//          initial commit pushed to it, never a real remote) and one commit ahead
//          of it; both withholding conditions x both run modes: no line begins
//          with the push-question token, no push block, listing, prompt, push-yourself
//          or push-skipped line, exactly one line saying the question was not
//          raised because the session was not closed, the not-closed line stays
//          last, exit 2. The interactive prompt cannot be produced here (no
//          pseudo-terminal), so decidePushSection(), the function that decides
//          the section in both modes, is also pinned directly. A closing run
//          (healthy, drifting) still raises the question.
//
// T1067_CLOSE_SESSION_SRC (optional, evidence runs only) replaces the script
// under test with another copy of it, which is how the parent's behaviour is
// run for the red run. Fixture projects only, in a temporary directory; nothing
// runs against this repository.
//
// Node built-ins only — no npm dependencies (see .claude/rules/scripts.md).

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');

const SCRIPTS_DIR = __dirname;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 't1067-withheld-'));
const EMPTY_HOME = path.join(TMP_ROOT, 'empty-home');
fs.mkdirSync(EMPTY_HOME);
const ANSI = /\x1b\[[0-9;]*m/g;
const REPORT_REL = path.join('.mavp', 'close-session-report.txt');
let seq = 0;

function envFor(root) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith('GIT_') || k === 'MAVERICKS_SCRIPTS' || k === 'MAVERICKS_HOME') delete env[k];
  }
  env.HOME = EMPTY_HOME;
  env.USERPROFILE = EMPTY_HOME;
  env.MAVERICKS_PROJECT_ROOT = root;
  return env;
}

function git(dir, ...args) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  const r = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
  return (r.stdout || '').trim();
}
const head = dir => git(dir, 'rev-parse', 'HEAD');
const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');
const readIfExists = (dir, f) => (fs.existsSync(path.join(dir, f)) ? read(dir, f) : null);

const blockBacklog = (id, st) =>
  `### ${id} — Task ${id}\n- **Status:** ${st}\n- **Owner role:** developer\n- **Repo:** fixture\n- **Verification type:** artifact\n\n**Problem:** p\n\n`;
const blockStatus = (id, st) =>
  `### ${id} — Task ${id}\n- **Status:** ${st}\n- **Owner role:** developer\n- **Verification type:** artifact\n- **Last verified by:** n/a\n- **Evidence:** none\n\n`;

function artifactsFor(kind) {
  let backlog = '# Backlog\n\n## Active Wave — Wave 1\n\n';
  let status = '# Task Status\n\n## Active tasks\n\n';
  if (kind === 'repair') {
    backlog += blockBacklog('T-001', 'planned') + blockBacklog('T-002', 'planned');
    status += blockStatus('T-001', 'in_progress');
  } else {
    backlog += blockBacklog('T-001', 'planned') + blockBacklog('T-002', 'qa_passed');
    status += blockStatus('T-001', 'planned') + blockStatus('T-002', 'qa_passed');
  }
  status += '## Recently completed tasks\n\n';
  return { backlog, status };
}

/**
 * kind 'healthy': validator exit 0. 'drifting': active_slices names T-099, which
 * no task has: validator exit 1. 'repair': T-001 planned in BACKLOG but
 * in_progress in TASK_STATUS and T-002 in BACKLOG only: validator exit 2.
 */
function makeFixture(kind) {
  const dir = path.join(TMP_ROOT, `fx-${kind}-${++seq}`);
  fs.mkdirSync(dir);
  const { backlog, status } = artifactsFor(kind);
  fs.writeFileSync(path.join(dir, 'note.txt'), 'w\n');
  fs.writeFileSync(path.join(dir, 'BACKLOG.md'), backlog);
  fs.writeFileSync(path.join(dir, 'TASK_STATUS.md'), status);
  fs.writeFileSync(path.join(dir, 'PROCESS_STATE.json'), JSON.stringify({
    initiative: 'fixture', stage: 'execution', wave: 1, wave_status: 'execution',
    wave_goal: 'fixture wave goal', parked_waves: [], active_slices: kind === 'drifting' ? ['T-099'] : [], next_action: null,
    blocker: null, stage_owner: 'main_agent', last_task_id: 2, last_updated: '2020-01-01',
    deploy_contours: 0, wave_summary: null, rechecks: [], wave_session: 3,
  }, null, 2) + '\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'fixture@example.com');
  git(dir, 'config', 'user.name', 'Fixture');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture: initial state');
  fs.writeFileSync(path.join(dir, 'note.txt'), 'x\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture: xs change');
  return dir;
}

// A copy of the framework scripts; `closeSessionSrc` (optional) replaces the
// close-session script, `transform` edits the copy.
function copyScripts(name, closeSessionSrc, transform) {
  const dir = path.join(TMP_ROOT, name);
  fs.mkdirSync(dir);
  for (const f of fs.readdirSync(SCRIPTS_DIR)) {
    if (f.endsWith('.js') && !f.startsWith('test-')) fs.copyFileSync(path.join(SCRIPTS_DIR, f), path.join(dir, f));
  }
  if (closeSessionSrc) fs.copyFileSync(closeSessionSrc, path.join(dir, 'mavp-operator-close-session.js'));
  if (transform) transform(dir);
  return dir;
}
function makeThrowing(dir) {
  const file = path.join(dir, 'mavp-validator.js');
  const src = fs.readFileSync(file, 'utf8');
  const nl = src.indexOf('\n') + 1; // keep the shebang line first
  assert.ok(src.startsWith('#!'), 'expected the validator to open with a shebang line');
  // Throws only when run as a command; the lib's own require of the module is untouched.
  fs.writeFileSync(file, `${src.slice(0, nl)}if (require.main === module) { throw new Error('stand-in failure: the validator cannot run'); }\n${src.slice(nl)}`);
}

const UNDER_TEST_SRC = process.env.T1067_CLOSE_SESSION_SRC || null;
const REAL = copyScripts('real-scripts', UNDER_TEST_SRC);
const THROWING = copyScripts('throwing-scripts', UNDER_TEST_SRC, makeThrowing);
const PARENT = process.env.T1067_PARENT_SRC ? copyScripts('parent-scripts', process.env.T1067_PARENT_SRC) : null;

/** Run the close-session script of `scriptsDir`; interactive runs answer every prompt with Enter. */
function runClose(scriptsDir, dir, mode, extraEnv) {
  const script = path.join(scriptsDir, 'mavp-operator-close-session.js');
  const env = { ...envFor(dir), ...(extraEnv || {}) };
  if (mode === 'non-interactive') {
    const r = spawnSync(process.execPath, [script, '--non-interactive'], { cwd: dir, env, input: '', encoding: 'utf8', timeout: 90000 });
    return Promise.resolve({ status: r.status, out: (r.stdout || '').replace(ANSI, ''), err: (r.stderr || '').replace(ANSI, '') });
  }
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, '--interactive'], { cwd: dir, env });
    let out = '';
    let answered = 0;
    const PROMPTS = /\[enter\] skip: |Next action \[[^\]]*\]: |Enter wave goal/g;
    const answer = () => {
      const seen = (out.replace(ANSI, '').match(PROMPTS) || []).length;
      while (answered < seen && !child.stdin.destroyed) { child.stdin.write('\n'); answered++; }
    };
    child.stdin.on('error', () => { /* the child may already have exited */ });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`interactive run timed out:\n${out}`)); }, 60000);
    child.stdout.on('data', d => { out += d.toString(); answer(); });
    child.stderr.on('data', d => { out += d.toString(); });
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('close', status => { clearTimeout(timer); resolve({ status, out: out.replace(ANSI, '') }); });
  });
}

const lastLines = (out, n) => out.split('\n').filter(l => l.trim() !== '').slice(-n);
const NOT_CLOSED = /Session NOT closed/;
const CLOSED_LINE = /Session closed/;
const CAUSE = {
  throws: { cause: /the validator did not run \(/, command: /run \.\/scripts\/mavp-operator --validate, then re-run \.\/scripts\/mavp-operator --close-session/ },
  repair: { cause: /the validator reported repair required \(exit 2\)/, command: /repair what it reported, then re-run \.\/scripts\/mavp-operator --close-session/ },
};

function assertWithheld(label, r, kind, before, dir) {
  const lines = r.out.split('\n');
  assert.ok(!CLOSED_LINE.test(r.out), `${label} FAIL: the output holds a Session closed line:\n${r.out}`);
  const notClosed = lines.filter(l => NOT_CLOSED.test(l));
  assert.strictEqual(notClosed.length, 1, `${label} FAIL: expected exactly one not-closed line, got ${notClosed.length}:\n${r.out}`);
  assert.ok(CAUSE[kind].cause.test(notClosed[0]), `${label} FAIL: the not-closed line does not name the withholding condition: ${notClosed[0]}`);
  assert.ok(CAUSE[kind].command.test(notClosed[0]), `${label} FAIL: the not-closed line does not name the command to run next: ${notClosed[0]}`);
  assert.strictEqual(lastLines(r.out, 1)[0], notClosed[0], `${label} FAIL: the not-closed line is not the last line:\n${r.out}`);
  assert.ok(!/RENAME_SESSION|Report saved/.test(r.out), `${label} FAIL: a rename or saved-report line announces a close that did not happen:\n${r.out}`);
  assert.ok(!/PROCESS_STATE\.json updated|Session changes committed/.test(r.out), `${label} FAIL: reports a write:\n${r.out}`);
  assert.strictEqual(r.status, 2, `${label} FAIL: exit status ${r.status}, expected 2`);
  assert.strictEqual(read(dir, 'PROCESS_STATE.json'), before.state, `${label} FAIL: PROCESS_STATE.json changed`);
  assert.strictEqual(head(dir), before.head, `${label} FAIL: HEAD moved`);
  assert.strictEqual(readIfExists(dir, REPORT_REL), before.report, `${label} FAIL: the saved report was written, replaced or removed`);
}

(async () => {
  // Part 1 — both withholding conditions, both run modes.
  for (const kind of ['throws', 'repair']) {
    for (const mode of ['non-interactive', 'interactive']) {
      const label = `Part 1 (${kind}, ${mode})`;
      const dir = makeFixture('repair');
      // A saved report of an earlier close sits in the fixture; a withheld run must leave it alone.
      fs.mkdirSync(path.join(dir, '.mavp'));
      fs.writeFileSync(path.join(dir, REPORT_REL), 'close-commit: 0000000000000000000000000000000000000000\nreport-format: 2\nsentinel report of an earlier close\n');
      const before = { state: read(dir, 'PROCESS_STATE.json'), head: head(dir), report: read(dir, REPORT_REL) };
      const r = await runClose(kind === 'throws' ? THROWING : REAL, dir, mode);
      assertWithheld(label, r, kind, before, dir);
    }
  }
  console.log('Part 1 passed: both withholding conditions, both run modes: one not-closed line (cause and next command named, last line), no Session closed line, exit 2, PROCESS_STATE.json byte-identical, HEAD unmoved, saved report untouched');

  // Part 2 — a real close saves its report; the tree then needs repair.
  for (const kind of ['throws', 'repair']) {
    for (const mode of ['non-interactive', 'interactive']) {
      const label = `Part 2 (${kind}, ${mode})`;
      const dir = makeFixture('healthy');
      const first = await runClose(REAL, dir, mode);
      assert.strictEqual(first.status, 0, `${label} FAIL: the first (healthy) close ended with status ${first.status}:\n${first.out}`);
      assert.ok(/^chore: close session /.test(git(dir, 'log', '-1', '--format=%s')), `${label} FAIL: the first close made no close commit:\n${first.out}`);
      const report = readIfExists(dir, REPORT_REL);
      assert.ok(report && report.startsWith(`close-commit: ${head(dir)}\n`), `${label} FAIL: the first close saved no report bound to its commit`);
      // The tree now differs from the close commit and the validator needs repair.
      const broken = artifactsFor('repair');
      fs.writeFileSync(path.join(dir, 'BACKLOG.md'), broken.backlog);
      fs.writeFileSync(path.join(dir, 'TASK_STATUS.md'), broken.status);
      const before = { state: read(dir, 'PROCESS_STATE.json'), head: head(dir), report };
      const second = await runClose(kind === 'throws' ? THROWING : REAL, dir, mode);
      assertWithheld(`${label}, withheld run`, second, kind, before, dir);
      assert.ok(!/Already closed/.test(second.out), `${label} FAIL: the withheld run was answered as already closed`);
      const third = await runClose(kind === 'throws' ? THROWING : REAL, dir, mode);
      assertWithheld(`${label}, run after the withheld run`, third, kind, before, dir);
      assert.ok(!/Already closed/.test(third.out), `${label} FAIL: the run after the withheld run was answered as already closed`);
    }
  }
  console.log('Part 2 passed: after a real close the withheld run and the run after it leave the saved report byte-identical, are not-closed and are never answered as already closed');

  // Part 3 — healthy and drifting fixtures still close, as before.
  const normalise = (text, dir) => text.split(dir).join('<dir>');
  for (const kind of ['healthy', 'drifting']) {
    for (const mode of ['non-interactive', 'interactive']) {
      const label = `Part 3 (${kind}, ${mode})`;
      const dir = makeFixture(kind);
      const headBefore = head(dir);
      const r = await runClose(REAL, dir, mode);
      assert.strictEqual(r.status, 0, `${label} FAIL: exit status ${r.status}, expected 0:\n${r.out}`);
      assert.ok(!NOT_CLOSED.test(r.out), `${label} FAIL: a closing run prints the not-closed line:\n${r.out}`);
      assert.strictEqual(r.out.split('\n').filter(l => CLOSED_LINE.test(l)).length, 1, `${label} FAIL: expected exactly one Session closed line:\n${r.out}`);
      assert.notStrictEqual(head(dir), headBefore, `${label} FAIL: no close commit was made`);
      const tail = lastLines(r.out, 2);
      assert.ok(/^Report saved: /.test(tail[0]) && /^RENAME_SESSION: /.test(tail[1]), `${label} FAIL: the output does not end with the report line then RENAME_SESSION: ${JSON.stringify(tail)}`);
      const order = ['Session closed', 'Report saved', 'RENAME_SESSION'].map(s => r.out.indexOf(s));
      assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], `${label} FAIL: closed / report / rename lines are out of order`);
      if (PARENT) {
        const dir2 = makeFixture(kind);
        const p = await runClose(PARENT, dir2, mode);
        assert.strictEqual(p.status, r.status, `${label} FAIL: exit status differs from the parent's (${p.status} vs ${r.status})`);
        assert.strictEqual(normalise(p.out, dir2).replace(/fx-\w+-\d+/g, '<fx>'), normalise(r.out, dir).replace(/fx-\w+-\d+/g, '<fx>'), `${label} FAIL: output differs from the parent's`);
      }
    }
  }
  console.log(`Part 3 passed: healthy and drifting fixtures close in both modes (closed line, report line, RENAME_SESSION last, exit 0, close commit)${PARENT ? '; output and exit status equal the parent copy' : ''}`);

  // Part 4 — through the operator wrapper.
  {
    for (const [scriptsDir, kind, expected] of [[THROWING, 'repair', 2], [REAL, 'healthy', 0]]) {
      const wrapper = path.join(scriptsDir, 'mavp-operator');
      fs.copyFileSync(path.join(SCRIPTS_DIR, 'mavp-operator'), wrapper);
      fs.chmodSync(wrapper, 0o755);
      const dir = makeFixture(kind);
      const r = spawnSync('bash', [wrapper, '--close-session', '--non-interactive'], { cwd: dir, env: envFor(dir), input: '', encoding: 'utf8', timeout: 90000 });
      assert.strictEqual(r.status, expected, `Part 4 FAIL (${kind}): the wrapper exits ${r.status}, expected ${expected}:\n${r.stdout}\n${r.stderr}`);
      const out = (r.stdout || '').replace(ANSI, '');
      assert.strictEqual(NOT_CLOSED.test(out), expected === 2, `Part 4 FAIL (${kind}): not-closed line presence`);
      assert.strictEqual(CLOSED_LINE.test(out), expected === 0, `Part 4 FAIL (${kind}): closed line presence`);
    }
    console.log('Part 4 passed: through the operator wrapper a withheld run exits 2 and a healthy close exits 0');
  }

  // Part 5 — T-1077: no push question on a withheld run.
  {
    const closeSession = require(path.join(REAL, 'mavp-operator-close-session.js'));
    const NOT_RAISED = /^Push question not raised: the session was not closed\.$/;
    const PUSH_TEXT = [
      /^\s*PUSH_QUESTION/im, /not pushed on branch/, /Push target:/, /Coordinator: ask the operator/, /Run git push\?/,
      /run `git push`/, /push yourself/i, /Push skipped/, /remember to push/, /--push is ignored/, /Leave local/,
    ];
    const addUpstream = dir => {
      const bare = path.join(TMP_ROOT, `bare-${++seq}`);
      fs.mkdirSync(bare);
      git(bare, 'init', '-q', '--bare', '-b', 'main');
      git(dir, 'remote', 'add', 'origin', bare);
      git(dir, 'push', '-q', '-u', 'origin', 'main'); // the bare remote lives in TMP_ROOT: nothing leaves this machine
      assert.ok(/^file:|^\//.test(git(dir, 'remote', 'get-url', 'origin')), 'Part 5 FAIL: the fixture remote is not a local path');
      fs.writeFileSync(path.join(dir, 'note.txt'), 'ahead\n');
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', 'fixture: one commit ahead');
      assert.strictEqual(git(dir, 'rev-list', '--count', 'origin/main..HEAD'), '1', 'Part 5 FAIL: fixture is not one commit ahead');
    };

    // (a) the function that decides the section, both modes call it.
    for (const withhold of [{ kind: 'repair', reason: null }, { kind: 'not_run', reason: 'x' }]) {
      const d = closeSession.decidePushSection(withhold);
      assert.strictEqual(d.raise, false, `Part 5 FAIL: decidePushSection(${withhold.kind}) must not raise the question`);
      assert.ok(NOT_RAISED.test(d.line), `Part 5 FAIL: decidePushSection(${withhold.kind}) line: ${d.line}`);
    }
    assert.deepStrictEqual(closeSession.decidePushSection(null), { raise: true, line: null }, 'Part 5 FAIL: a run that closed must raise the question');

    // (b) withheld runs, both conditions, both modes.
    for (const kind of ['throws', 'repair']) {
      for (const mode of ['non-interactive', 'interactive']) {
        const label = `Part 5 (${kind}, ${mode})`;
        const dir = makeFixture('repair');
        addUpstream(dir);
        const before = { state: read(dir, 'PROCESS_STATE.json'), head: head(dir), report: readIfExists(dir, REPORT_REL) };
        const r = await runClose(kind === 'throws' ? THROWING : REAL, dir, mode);
        assertWithheld(label, r, kind, before, dir);
        for (const re of PUSH_TEXT) assert.ok(!re.test(r.out), `${label} FAIL: push text ${re} on a withheld run:\n${r.out}`);
        const lines = r.out.split('\n').filter(l => NOT_RAISED.test(l));
        assert.strictEqual(lines.length, 1, `${label} FAIL: expected exactly one not-raised line, got ${lines.length}:\n${r.out}`);
        assert.ok(r.out.indexOf(lines[0]) < r.out.search(NOT_CLOSED), `${label} FAIL: the not-raised line must come before the not-closed line`);
      }
    }

    // (c) a run that closed still raises the question, as before.
    for (const kind of ['healthy', 'drifting']) {
      const label = `Part 5 (${kind}, non-interactive)`;
      const dir = makeFixture(kind);
      addUpstream(dir);
      const r = await runClose(REAL, dir, 'non-interactive');
      assert.strictEqual(r.status, 0, `${label} FAIL: exit ${r.status}:\n${r.out}`);
      assert.ok(/^PUSH_QUESTION: 2 commits not pushed on branch main, upstream origin\/main$/m.test(r.out), `${label} FAIL: a closed run must raise the push question:\n${r.out}`);
    }
    console.log('Part 5 passed: a withheld run (both conditions, both modes) prints one not-raised line and no push text, ends with the not-closed line, exit 2; decidePushSection pins the interactive case; closed runs still raise the question');
  }

  console.log('test-close-session-withheld.js: all parts passed');
})().catch(err => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
