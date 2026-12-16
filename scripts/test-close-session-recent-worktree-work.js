'use strict';
// Regression test: T-995 — --close-session prints the "recent work not on main"
// block in BOTH modes, before the advisory recap, and records one recap line.
//
// The block is advisory only. The invariant pinned here: the exit code, the
// session commit (its file list and every file's content) and every file the
// run writes are the same whether the list is empty or not. The comparison runs
// the same fixture twice — once with worktrees changed just now, once with the
// same worktrees dated three hours back (an empty list) — and diffs the effects.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync, execFileSync } = require('node:child_process');

const fixtures = require('./test-worktree-recent-work.js');

const CLOSE_SESSION_SCRIPT = path.join(__dirname, 'mavp-operator-close-session.js');
const HEADLINE = 'Linked worktrees with recent work not on main';
const OVERRIDE_ENV = 'MAVERICKS_TEST_ALLOW_PIPED_TERMINAL';

const stripAnsi = (t) => t.replace(/\u001b\[[0-9;]*m/g, '');

function baseEnv(dir) {
  return { ...process.env, MAVERICKS_PROJECT_ROOT: dir, MAVERICKS_SCRIPTS: __dirname, [OVERRIDE_ENV]: '1' };
}

function runNonInteractive(dir) {
  const r = spawnSync(process.execPath, [CLOSE_SESSION_SCRIPT, '--non-interactive'], {
    cwd: dir, env: baseEnv(dir), input: '', encoding: 'utf8',
  });
  return { status: r.status, stdout: stripAnsi(r.stdout || ''), stderr: r.stderr || '' };
}

/** Answer every prompt with an empty line, as a piped interactive caller would. */
function runInteractive(dir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLOSE_SESSION_SCRIPT, '--interactive'], { cwd: dir, env: baseEnv(dir) });
    let stdout = '';
    let stderr = '';
    const answered = { skip: 0, next: 0, goal: 0 };
    const timer = setTimeout(() => { child.kill(); reject(new Error(`interactive run timed out; stdout so far:\n${stdout}`)); }, 20000);
    const advance = () => {
      const count = (needle) => stdout.split(needle).length - 1;
      for (const [key, needle] of [['skip', '[enter] skip: '], ['next', 'Next action ['], ['goal', 'Enter wave goal']]) {
        while (answered[key] < count(needle)) { answered[key] += 1; child.stdin.write('\n'); }
      }
    };
    child.stdin.on('error', () => {});
    child.stdout.on('data', (d) => { stdout += d.toString(); advance(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('exit', (status) => { clearTimeout(timer); resolve({ status, stdout: stripAnsi(stdout), stderr }); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

function effects(dir) {
  const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  const files = git(['show', '--name-only', '--format=', 'HEAD']).split('\n').filter(Boolean).sort();
  const contents = {};
  for (const f of files) contents[f] = git(['show', `HEAD:${f}`]);
  return {
    commitCount: git(['rev-list', '--count', 'HEAD']).trim(),
    files,
    contents,
    // Working-tree state of the tracked state artifacts after the run.
    working: ['BACKLOG.md', 'TASK_STATUS.md', 'PROCESS_STATE.json'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8')),
    status: git(['status', '--porcelain', '--', '.', ':!.claude']),
  };
}

function recentFixture() {
  const fx = fixtures.makeRecentFixture();
  fixtures.addDirtyNow(fx);
  fixtures.addUnintegratedNow(fx);
  return fx;
}

function emptyFixture() {
  const fx = fixtures.makeRecentFixture();
  fixtures.addDirtyOld(fx);
  fixtures.addUnintegratedOld(fx);
  return fx;
}

async function main() {
  for (const mode of ['non-interactive', 'interactive']) {
    const run = mode === 'interactive' ? runInteractive : async (d) => runNonInteractive(d);
    const a = recentFixture();
    const b = emptyFixture();
    const ra = await run(a.mainDir);
    const rb = await run(b.mainDir);

    // The block: printed, names each entry, carries the rule text, before the recap.
    assert.strictEqual(ra.status, 0, `${mode} FAIL: exit code with a non-empty list, got ${ra.status}\n${ra.stdout}\n${ra.stderr}`);
    const out = ra.stdout;
    const headIdx = out.indexOf(HEADLINE);
    const recapIdx = out.indexOf('Advisories this close');
    assert.ok(headIdx >= 0, `${mode} FAIL: block missing:\n${out}`);
    assert.ok(recapIdx > headIdx, `${mode} FAIL: block must come before the recap`);
    assert.ok(out.indexOf('Session closed.') > recapIdx, `${mode} FAIL: recap before Session closed.`);
    for (const branch of ['worktree-agent-dirty-now', 'worktree-agent-unintegrated-now']) {
      assert.ok(out.slice(headIdx, recapIdx).includes(branch), `${mode} FAIL: block must name ${branch}`);
    }
    const blockText = out.slice(headIdx, recapIdx);
    assert.ok(blockText.includes('the chat must not be ended'), `${mode} FAIL: must-not-end sentence`);
    assert.ok(blockText.includes('docs/core/ORCHESTRATION_RULES.md') && blockText.includes('Session close with sub-agents in flight'), `${mode} FAIL: citation`);
    const recapLines = out.slice(recapIdx).split('\n').filter((l) => l.includes('(T-995)'));
    assert.strictEqual(recapLines.length, 1, `${mode} FAIL: exactly one recap line for the block, got ${recapLines.length}`);

    // The empty-list run prints no block and no recap line for it.
    assert.strictEqual(rb.status, 0, `${mode} FAIL: exit code with an empty list, got ${rb.status}`);
    assert.ok(!rb.stdout.includes(HEADLINE) && !rb.stdout.includes('(T-995)'), `${mode} FAIL: empty list must print nothing`);

    // Same exit code, same session commit, same file writes.
    assert.strictEqual(ra.status, rb.status, `${mode} FAIL: exit codes differ`);
    const ea = effects(a.mainDir);
    const eb = effects(b.mainDir);
    assert.ok(ea.files.length > 0, `${mode} FAIL: the run must have made a session commit`);
    assert.deepStrictEqual(ea, eb, `${mode} FAIL: session commit or file writes differ between a non-empty and an empty list`);
    console.log(`Test (${mode}) passed: block before the recap with one recap line; exit code, session commit and file writes equal an empty-list run.`);
    fixtures.cleanup(a);
    fixtures.cleanup(b);
  }

  // An unresolvable main ref (repo whose branch is master) and a root that is
  // not a repository: no block, no throw, the command still completes.
  {
    const fx = fixtures.makeRecentFixture('master');
    fixtures.addDirtyNow(fx);
    const r = runNonInteractive(fx.mainDir);
    assert.strictEqual(r.status, 0, `master FAIL: close-session must complete, got ${r.status}\n${r.stdout}\n${r.stderr}`);
    assert.ok(!r.stdout.includes(HEADLINE), 'master FAIL: no block on an unresolvable main ref');
    assert.ok(r.stdout.includes('Session closed.'), 'master FAIL: the run completes');
    fixtures.cleanup(fx);

    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t995-nogit-'));
    const src = fixtures.makeRecentFixture();
    for (const f of ['BACKLOG.md', 'TASK_STATUS.md', 'PROCESS_STATE.json']) {
      fs.copyFileSync(path.join(src.mainDir, f), path.join(plain, f));
    }
    const rp = runNonInteractive(plain);
    assert.ok(!rp.stdout.includes(HEADLINE), 'no-repo FAIL: no block when the root is not a repository');
    assert.ok(!/TypeError|ReferenceError|at .*mavp-operator-lib\.js/.test(rp.stderr), `no-repo FAIL: no throw from the helper:\n${rp.stderr}`);
    assert.ok(rp.stdout.includes('Session closed.'), `no-repo FAIL: the command completes\n${rp.stdout}\n${rp.stderr}`);
    fs.rmSync(plain, { recursive: true, force: true });
    fixtures.cleanup(src);
    console.log('Test (degrade) passed: unresolvable main ref and a non-repository root print no block and complete.');
  }

  console.log('All T-995 close-session assertions passed.');
}

main().catch((err) => { console.error(err); process.exit(1); });
