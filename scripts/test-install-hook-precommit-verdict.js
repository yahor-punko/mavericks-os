'use strict';
// Regression test: T-1049 — the canonical pre-commit hook blocks the commit when
// the validator ran without giving a verdict, and every real verdict behaves as
// it did before.
//
// A verdict is counted only when the validator's exit status is 0, 1 or 2 AND the
// first line of its stdout equals the report header exactly — the rule that
// classifyValidatorResult() in mavp-operator-lib.js applies (T-1046).
//
// Part 1 — stand-in validators that DO give a verdict (exit 0, 1, 2), with stdout
//          variants (no final newline, two final newlines, a CRLF first line, a
//          report of at least 1 MB) and one stderr line: stdout and stderr come
//          through byte for byte, with the existing WARNING / COMMIT BLOCKED
//          lines after them, and nothing says "did not run". A framework root
//          with no validator file still warns and exits 0 (unchanged).
// Part 2 — stand-ins that give NO verdict (throw at top level, "Validator failed"
//          on stderr with empty stdout, exit 0 with empty stdout, the header with
//          exit 3, the header on line 2, extra text after the header, a lone
//          asterisk, a self-kill by signal) and a PATH with no node: exit 1, the
//          did-not-run line (reason taken from classifyValidatorResult()),
//          validator output passed through, no drift / repair line, and an
//          executable pre-commit.local never runs.
// Part 3 — the REAL validator of this checkout: a project whose task-status file
//          is a directory and one with no backlog file give no verdict (the
//          validator throws; its Validator failed line stays on stderr); projects
//          on which it exits 0, 1 and 2 give exit 0, 0 and 1. The hook's text
//          must hold VALIDATOR_REPORT_HEADER: the cross-version contract between
//          hooks copied into projects and later validators.
// Part 4 — a real `git commit` in a temporary repository whose core.hooksPath
//          holds a copy of the hook: a throwing validator refuses the commit and
//          no commit is created; a header-printing validator lets it through.
//
// Every hook run uses the framework-root variable pinned to a stand-in (or to
// this checkout), no scripts override variable and an empty HOME, so the home
// directory fallback chain is never consulted. The hook is started by absolute
// bash path under each bash binary available (the one on PATH and /bin/bash when
// that is a different binary); the version line of each is printed. Git runs the
// hook of Part 4 through its own `#!/usr/bin/env bash` line, i.e. the bash on PATH.
//
// Plain node, no npm deps. Fixture projects only, in a temporary directory.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const HOOK = path.join(REPO_ROOT, '.claude', 'hooks', 'pre-commit');
const lib = require('./mavp-operator-lib.js');
const { classifyValidatorResult, VALIDATOR_REPORT_HEADER: HEADER } = lib;

const DRIFT_LINE = 'WARNING: artifact drift detected (exit 1). Commit proceeding — fix drift soon.';
const REPAIR_LINE = 'COMMIT BLOCKED: artifact repair required. Run: ./scripts/mavp-operator --validate';
const notRunLine = (reason) =>
  `COMMIT BLOCKED: the validator did not run (${reason}) — nothing was checked. Run: ./scripts/mavp-operator --validate`;
const MARKER = 'LOCAL-HOOK-MARKER';
const STDERR_LINE = 'stand-in stderr line\n';

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 't1049-verdict-'));
const EMPTY_HOME = path.join(TMP_ROOT, 'empty-home');
fs.mkdirSync(EMPTY_HOME);
const NO_NODE_DIR = path.join(TMP_ROOT, 'no-node-on-path');
fs.mkdirSync(NO_NODE_DIR);
let seq = 0;
const nextDir = (prefix) => {
  const d = path.join(TMP_ROOT, `${prefix}-${++seq}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};

const failures = [];
let checks = 0;
function check(label, fn) {
  checks++;
  try { fn(); } catch (e) { failures.push(`${label}: ${e.message.split('\n').slice(0, 6).join('\n    ')}`); }
}

// ---------------------------------------------------------------------------
// The bash binaries the hook is run under
// ---------------------------------------------------------------------------
function bashOnPath() {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const f = path.join(dir, 'bash');
    try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch { /* next */ }
  }
  return null;
}
const BASHES = [];
{
  const onPath = bashOnPath();
  if (onPath) BASHES.push(onPath);
  try {
    fs.accessSync('/bin/bash', fs.constants.X_OK);
    if (!onPath || fs.realpathSync('/bin/bash') !== fs.realpathSync(onPath)) BASHES.push('/bin/bash');
  } catch { /* none */ }
  assert.ok(BASHES.length > 0, 'no bash binary found to run the hook under');
  for (const b of BASHES) {
    const v = spawnSync(b, ['--version'], { encoding: 'utf8' });
    console.log(`bash under test: ${b} -> ${(v.stdout || '').split('\n', 1)[0]}`);
  }
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------
function baseEnv(frameworkRoot, pathValue) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith('GIT_') || k === 'MAVERICKS_SCRIPTS' || k === 'MAVERICKS_HOME') delete env[k];
  }
  env.MAVERICKS_HOME = frameworkRoot;
  env.HOME = EMPTY_HOME;
  env.USERPROFILE = EMPTY_HOME;
  if (pathValue !== undefined) env.PATH = pathValue;
  return env;
}

/** A framework root whose scripts/mavp-validator.js is `body`. */
function standInRoot(body) {
  const root = nextDir('framework');
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.writeFileSync(path.join(root, 'scripts', 'mavp-validator.js'), body);
  return root;
}

/** A project directory with no scripts/ of its own, so the hook uses the framework root variable. */
function projectDir(withLocal) {
  const dir = nextDir('project');
  if (withLocal) {
    fs.mkdirSync(path.join(dir, '.claude', 'hooks'), { recursive: true });
    const f = path.join(dir, '.claude', 'hooks', 'pre-commit.local');
    fs.writeFileSync(f, `#!/usr/bin/env bash\necho ${MARKER}\nexit 0\n`);
    fs.chmodSync(f, 0o755);
  }
  return dir;
}

function runHook(bash, cwd, frameworkRoot, pathValue) {
  const r = spawnSync(bash, [HOOK], { cwd, env: baseEnv(frameworkRoot, pathValue), maxBuffer: 256 * 1024 * 1024 });
  return { status: r.status, signal: r.signal, stdout: r.stdout || Buffer.alloc(0), stderr: r.stderr || Buffer.alloc(0) };
}

/** What the stand-in (or real validator) writes when run directly, as the hook runs it. */
function runDirect(validatorFile, cwd) {
  const r = spawnSync('node', [validatorFile, cwd], { cwd, env: baseEnv(path.dirname(path.dirname(validatorFile))), maxBuffer: 256 * 1024 * 1024 });
  return { status: r.status, signal: r.signal, stdout: r.stdout || Buffer.alloc(0), stderr: r.stderr || Buffer.alloc(0) };
}

function sameBytes(label, actual, expected) {
  assert.ok(Buffer.isBuffer(actual) && Buffer.compare(actual, Buffer.from(expected)) === 0,
    `${label} differs: got ${JSON.stringify(actual.toString('utf8').slice(0, 300))} (${actual.length} bytes), expected ${JSON.stringify(Buffer.from(expected).toString('utf8').slice(0, 300))} (${Buffer.from(expected).length} bytes)`);
}

// ---------------------------------------------------------------------------
// Part 1 — stand-ins that give a verdict
// ---------------------------------------------------------------------------
const REPORT = `${HEADER}\n\n- Overall result: X\n- another line\n`;
const BIG = `${HEADER}\n` + `${'0123456789'.repeat(10)}\n`.repeat(11000); // > 1 MB
const VARIANTS = [
  ['report', REPORT],
  ['no final newline', REPORT.replace(/\n$/, '')],
  ['two final newlines', `${REPORT}\n`],
  ['CRLF first line', `${HEADER}\r\n\r\n- Overall result: X\r\n`],
  ['at least 1 MB', BIG],
];
assert.ok(BIG.length >= 1024 * 1024, 'the large variant must be at least 1 MB');

const verdictStandIn = (stdout, code) =>
  `process.stdout.write(${JSON.stringify(stdout)});\nprocess.stderr.write(${JSON.stringify(STDERR_LINE)});\nprocess.exitCode = ${code};\n`;

for (const bash of BASHES) {
  for (const [vname, stdout] of VARIANTS) {
    for (const [code, expectStatus, suffix] of [[0, 0, ''], [1, 0, `\n${DRIFT_LINE}\n`], [2, 1, `\n${REPAIR_LINE}\n`]]) {
      check(`Part 1 [${bash}] ${vname}, validator exit ${code}`, () => {
        const r = runHook(bash, projectDir(false), standInRoot(verdictStandIn(stdout, code)));
        assert.strictEqual(r.status, expectStatus, `hook exit ${r.status}, expected ${expectStatus}`);
        sameBytes('stdout', r.stdout, stdout + suffix);
        sameBytes('stderr', r.stderr, STDERR_LINE);
        assert.ok(!r.stdout.toString('utf8').includes('did not run') && !r.stderr.toString('utf8').includes('did not run'), 'a real verdict must never print "did not run"');
      });
    }
  }
  check(`Part 1 [${bash}] a framework root with no validator file still warns and proceeds`, () => {
    const root = nextDir('framework-empty');
    const r = runHook(bash, projectDir(false), root);
    assert.strictEqual(r.status, 0, `hook exit ${r.status}`);
    sameBytes('stdout', r.stdout,
      `WARNING: Mavericks validator not found at ${path.join(root, 'scripts')}/mavp-validator.js — skipping pre-commit check.\n`
      + 'Set MAVERICKS_HOME if mavericks is not at ~/.mavericks or the legacy ~/Documents/mavericks.\n');
    assert.strictEqual(r.stderr.length, 0, 'no stderr expected');
  });
}

// ---------------------------------------------------------------------------
// Part 2 — stand-ins that give no verdict
// ---------------------------------------------------------------------------
// [label, validator source, status the hook must name]; the reason clause comes
// from classifyValidatorResult(), the contract the hook follows.
const NO_VERDICT = [
  ['throws at top level', 'throw new Error("stand-in boom");\n', 1],
  ['Validator failed on stderr, empty stdout, exit 1',
    'process.stderr.write("Validator failed: stand-in\\n");\nprocess.exitCode = 1;\n', 1],
  ['exit 0, empty stdout', 'process.exitCode = 0;\n', 0],
  ['header and exit 3', `process.stdout.write(${JSON.stringify(REPORT)});\nprocess.exitCode = 3;\n`, 3],
  ['another first line, header on line 2, exit 1',
    `process.stdout.write(${JSON.stringify(`Validator failed\n${REPORT}`)});\nprocess.exitCode = 1;\n`, 1],
  ['header with extra text on the same line, exit 0',
    `process.stdout.write(${JSON.stringify(`${HEADER} (draft)\n- Overall result: Healthy\n`)});\nprocess.exitCode = 0;\n`, 0],
  ['a lone asterisk as first line, exit 0', 'process.stdout.write("*\\n- Overall result: Healthy\\n");\nprocess.exitCode = 0;\n', 0],
  ['header only on a CR-terminated unbroken line, exit 0',
    `process.stdout.write(${JSON.stringify(`${HEADER}\r`)});\nprocess.exitCode = 0;\n`, 0],
  ['killed by a signal',
    'require("node:fs").writeSync(1, "partial stdout\\n");\nrequire("node:fs").writeSync(2, "partial stderr\\n");\nprocess.kill(process.pid, "SIGKILL");\n', null],
];
const FORBIDDEN_FOR_NO_VERDICT = ['artifact drift detected', 'Commit proceeding', 'artifact repair required', MARKER];
const forbidden = (text, ...extra) => {
  for (const f of [...FORBIDDEN_FOR_NO_VERDICT, ...extra]) assert.ok(!text.includes(f), `output must not contain "${f}": ${JSON.stringify(text.slice(0, 400))}`);
};

for (const bash of BASHES) {
  for (const [label, src, named] of NO_VERDICT) {
    check(`Part 2 [${bash}] ${label}`, () => {
      const root = standInRoot(src);
      const cwd = projectDir(true);
      const direct = runDirect(path.join(root, 'scripts', 'mavp-validator.js'), cwd);
      const seen = direct.signal ? 128 + os.constants.signals[direct.signal] : direct.status;
      if (named !== null) assert.strictEqual(seen, named, `the stand-in itself exited ${seen}, expected ${named}`);
      const r = runHook(bash, cwd, root);
      assert.strictEqual(r.status, 1, `hook exit ${r.status}, expected 1 (a run with no verdict blocks the commit)`);
      const reason = classifyValidatorResult({ status: seen, stdout: direct.stdout.toString('utf8') }).reason;
      assert.ok(reason, 'the classifier must call this a run with no verdict');
      sameBytes('stdout', r.stdout, `${direct.stdout.toString('utf8')}\n${notRunLine(reason)}\n`);
      assert.ok(r.stdout.toString('utf8').includes(`exit status ${seen}`), `the line must name the exit status ${seen}`);
      assert.ok(r.stdout.toString('utf8').includes('./scripts/mavp-operator --validate'), 'the line must name the --validate command');
      forbidden(r.stdout.toString('utf8'), 'WARNING');
      forbidden(r.stderr.toString('utf8'));
      // The stand-in's stderr passes through; a signal death may add the shell's own job message after it.
      const expectErr = direct.stderr.toString('utf8');
      if (direct.signal) assert.ok(r.stderr.toString('utf8').startsWith(expectErr), `stderr must start with the stand-in's own stderr: ${JSON.stringify(r.stderr.toString('utf8'))}`);
      else sameBytes('stderr', r.stderr, expectErr);
    });
  }
  check(`Part 2 [${bash}] PATH with no node`, () => {
    const root = standInRoot(verdictStandIn(REPORT, 0)); // would be healthy if node could run it
    const r = runHook(bash, projectDir(true), root, NO_NODE_DIR);
    assert.strictEqual(r.status, 1, `hook exit ${r.status}, expected 1`);
    const reason = classifyValidatorResult({ status: 127, stdout: '' }).reason;
    sameBytes('stdout', r.stdout, `\n${notRunLine(reason)}\n`);
    assert.ok(r.stdout.toString('utf8').includes('exit status 127'), 'the line must name exit status 127');
    forbidden(r.stdout.toString('utf8'), 'WARNING');
    assert.ok(/node/.test(r.stderr.toString('utf8')), `the shell's own "node" complaint must stay on stderr: ${JSON.stringify(r.stderr.toString('utf8'))}`);
  });
}

// ---------------------------------------------------------------------------
// Part 3 — the real validator of this checkout
// ---------------------------------------------------------------------------
const blockBacklog = (id, st) =>
  `### ${id} — Task ${id}\n- **Status:** ${st}\n- **Owner role:** developer\n- **Repo:** fixture\n- **Verification type:** artifact\n\n**Problem:** p\n\n`;
const blockStatus = (id, st) =>
  `### ${id} — Task ${id}\n- **Status:** ${st}\n- **Owner role:** developer\n- **Verification type:** artifact\n- **Last verified by:** n/a\n- **Evidence:** none\n\n`;

/** kind: healthy (validator exit 0), drifting (exit 1), repair (exit 2). */
function realFixture(kind) {
  const dir = nextDir(`real-${kind}`);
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
  fs.writeFileSync(path.join(dir, 'BACKLOG.md'), backlog);
  fs.writeFileSync(path.join(dir, 'TASK_STATUS.md'), status);
  fs.writeFileSync(path.join(dir, 'PROCESS_STATE.json'), JSON.stringify({
    initiative: 'fixture', stage: 'execution', wave: 1, wave_status: 'execution',
    wave_goal: 'fixture wave goal', parked_waves: [], active_slices: kind === 'drifting' ? ['T-099'] : [], next_action: null,
    blocker: null, stage_owner: 'main_agent', last_task_id: 2, last_updated: '2020-01-01',
    deploy_contours: 0, wave_summary: null, rechecks: [], wave_session: 3,
  }, null, 2) + '\n');
  return dir;
}

const REAL_VALIDATOR = path.join(REPO_ROOT, 'scripts', 'mavp-validator.js');
check('Part 3 the hook text holds the report header (cross-version contract)', () => {
  const text = fs.readFileSync(HOOK, 'utf8');
  assert.ok(text.includes(HEADER),
    `the hook does not contain VALIDATOR_REPORT_HEADER (${JSON.stringify(HEADER)}): the report header is a cross-version contract between hooks copied into projects and later validators — the hook, mavp-operator-lib.js and renderValidatorReport() in mavp-validator.js must name the same line`);
});

for (const bash of BASHES) {
  for (const [label, build] of [
    ['TASK_STATUS.md is a directory', () => { const d = realFixture('healthy'); fs.rmSync(path.join(d, 'TASK_STATUS.md')); fs.mkdirSync(path.join(d, 'TASK_STATUS.md')); return d; }],
    ['no BACKLOG.md', () => { const d = realFixture('healthy'); fs.rmSync(path.join(d, 'BACKLOG.md')); return d; }],
  ]) {
    check(`Part 3 [${bash}] real validator, ${label}`, () => {
      const dir = build();
      const r = runHook(bash, dir, REPO_ROOT);
      assert.strictEqual(r.status, 1, `hook exit ${r.status}, expected 1`);
      const out = r.stdout.toString('utf8');
      assert.ok(out.includes('COMMIT BLOCKED: the validator did not run ('), `no did-not-run line in: ${JSON.stringify(out.slice(0, 400))}`);
      assert.ok(out.includes('./scripts/mavp-operator --validate'), 'the line must name the --validate command');
      forbidden(out, 'WARNING');
      assert.ok(r.stderr.toString('utf8').includes('Validator failed'), `stderr must keep the validator's Validator failed line: ${JSON.stringify(r.stderr.toString('utf8').slice(0, 400))}`);
    });
  }
  for (const [kind, expectStatus] of [['healthy', 0], ['drifting', 0], ['repair', 1]]) {
    check(`Part 3 [${bash}] real validator, ${kind}`, () => {
      const dir = realFixture(kind);
      const direct = runDirect(REAL_VALIDATOR, dir);
      const r = runHook(bash, dir, REPO_ROOT);
      assert.strictEqual(r.status, expectStatus, `hook exit ${r.status}, expected ${expectStatus}`);
      const out = r.stdout.toString('utf8');
      assert.ok(out.startsWith(`${HEADER}\n`), `stdout must open with the report header: ${JSON.stringify(out.slice(0, 100))}`);
      assert.ok(out.startsWith(direct.stdout.toString('utf8')), 'the validator report must be printed back unchanged');
      assert.ok(!out.includes('did not run') && !r.stderr.toString('utf8').includes('did not run'), 'a real verdict must never print "did not run"');
      assert.strictEqual(direct.status, kind === 'healthy' ? 0 : (kind === 'drifting' ? 1 : 2), `the real validator's own exit status for ${kind}`);
    });
  }
}

// ---------------------------------------------------------------------------
// Part 4 — a real git commit
// ---------------------------------------------------------------------------
function gitIn(dir, env, ...args) {
  const r = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}
for (const [label, src, expectCommit] of [
  ['a throwing validator refuses the commit', 'throw new Error("stand-in boom");\n', false],
  ['a header-printing validator that exits 0 lets the commit through', verdictStandIn(REPORT, 0), true],
]) {
  check(`Part 4 git commit: ${label}`, () => {
    const root = standInRoot(src);
    const repo = nextDir('repo');
    const hooksDir = nextDir('hooks');
    fs.copyFileSync(HOOK, path.join(hooksDir, 'pre-commit'));
    fs.chmodSync(path.join(hooksDir, 'pre-commit'), 0o755);
    const env = baseEnv(root);
    env.GIT_CONFIG_NOSYSTEM = '1';
    assert.strictEqual(gitIn(repo, env, 'init', '-q', '-b', 'main').status, 0, 'git init failed');
    gitIn(repo, env, 'config', 'user.email', 'fixture@example.com');
    gitIn(repo, env, 'config', 'user.name', 'Fixture');
    gitIn(repo, env, 'config', 'commit.gpgsign', 'false');
    gitIn(repo, env, 'config', 'core.hooksPath', hooksDir);
    fs.writeFileSync(path.join(repo, 'note.txt'), 'x\n');
    gitIn(repo, env, 'add', '-A');
    const c = gitIn(repo, env, 'commit', '-q', '-m', 'fixture commit');
    const head = gitIn(repo, env, 'rev-parse', '--verify', 'HEAD');
    if (expectCommit) {
      assert.strictEqual(c.status, 0, `git commit failed: ${c.out}`);
      assert.strictEqual(head.status, 0, 'no commit was created although git commit succeeded');
    } else {
      assert.notStrictEqual(c.status, 0, `git commit must fail, it exited ${c.status}: ${c.out}`);
      assert.notStrictEqual(head.status, 0, `a commit was created although the hook should have refused it: ${head.out}`);
      assert.ok(c.out.includes('COMMIT BLOCKED: the validator did not run'), `git output must carry the did-not-run line: ${c.out}`);
    }
  });
}

// ---------------------------------------------------------------------------
fs.rmSync(TMP_ROOT, { recursive: true, force: true });
if (failures.length > 0) {
  console.error(`\n${failures.length} of ${checks} T-1049 pre-commit verdict checks FAILED:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`\nAll ${checks} T-1049 pre-commit verdict checks passed under ${BASHES.length} bash binar${BASHES.length === 1 ? 'y' : 'ies'}.`);
