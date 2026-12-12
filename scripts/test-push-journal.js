'use strict';
// T-972 — the pre-push gate journals its verdict, and --agent names the
// journalled passed pushes the execution log does not quote.
//
// Part A (hook, fixture repositories only): a canonical fixture appends exactly
// one JSON line per pushed ref to .mavp/push-journal.jsonl with outcome
// passed / refused / skipped and a gate_line equal byte-for-byte to the line
// the push printed; a non-canonical fixture creates no journal; the hook's
// printed output and exit codes are the exact pre-T-972 strings in every case,
// and a journal write that fails (the journal path is a directory) never
// changes the exit code. One case runs a real `git push` so the stdin shape is
// git's own, not a hand-written one.
//
// Part B (--agent): unlogged_pushes is additive, omitted when empty, lists
// passed branch-ref entries whose old..new pair is not quoted in
// EXECUTION_LOG.md (each side a hex prefix of at least seven characters),
// never lists an all-zero old hash, leaves the journal byte-identical, and the
// brief text form names each push with its range and gate line verbatim.
//
// Every expected value below is written from the acceptance criteria, not
// copied from a run. Plain node + git subprocess, no npm deps.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const SCRIPTS_DIR = __dirname;
const REPO_ROOT = path.join(SCRIPTS_DIR, '..');
const HOOK_SRC = path.join(REPO_ROOT, '.claude', 'hooks', 'pre-push');
const AGENT_PATH = path.join(SCRIPTS_DIR, 'mavp-operator-agent.js');
const { writeSuiteReceipt } = require('./mavp-suite-receipt.js');

const JOURNAL_REL = path.join('.mavp', 'push-journal.jsonl');
const ZERO = '0'.repeat(40);
const SKIP_LINE = 'pre-push: suite-receipt gate skipped (MAVP_SKIP_SUITE_RECEIPT is set).';

const tmpDirs = [];
function scratch(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

function cleanEnv(extra) {
  const env = { ...process.env, ...(extra || {}) };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  delete env.MAVP_SKIP_SUITE_RECEIPT;
  delete env.MAVP_ALLOW_WORKTREE_PUSH;
  return { ...env, ...(extra || {}) };
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
}

function write(dir, rel, content) {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, 'utf8');
}

function commitAll(dir, message) {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', message]);
  return git(dir, ['rev-parse', 'HEAD']).trim();
}

/** A fixture repo + bare remote + hooks dir holding a copy of the real hook. */
function makeFixture({ canonical }) {
  const seed = scratch('mavp-pj-seed-');
  git(seed, ['init', '-q', '-b', 'main']);
  git(seed, ['config', 'user.email', 'journal-fixture@example.invalid']);
  git(seed, ['config', 'user.name', 'Journal Fixture']);
  for (const name of ['mavp-suite-receipt.js', 'check-publish-manifest.js', 'mavp-publish-verify-provenance.js']) {
    write(seed, path.join('scripts', name), fs.readFileSync(path.join(SCRIPTS_DIR, name), 'utf8'));
  }
  write(seed, '.github/workflows/ci.yml', fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8'));
  write(seed, '.gitignore', '.mavp/\n');
  write(seed, 'BACKLOG.md', '# Backlog\n');
  write(seed, 'README.md', 'fixture\n');
  if (canonical) {
    write(seed, 'scripts/publish-manifest.json', JSON.stringify({ ship: [], exclude: { 'BACKLOG.md': 'state' } }, null, 2) + '\n');
  }
  commitAll(seed, 'fixture: seed');
  const remoteParent = scratch('mavp-pj-remote-');
  const remote = path.join(remoteParent, 'origin.git');
  git(os.tmpdir(), ['clone', '-q', '--bare', seed, remote]);
  const workParent = scratch('mavp-pj-work-');
  const work = path.join(workParent, 'clone');
  git(os.tmpdir(), ['clone', '-q', remote, work]);
  git(work, ['config', 'user.email', 'journal-fixture@example.invalid']);
  git(work, ['config', 'user.name', 'Journal Fixture']);
  const hooksDir = scratch('mavp-pj-hooks-');
  fs.copyFileSync(HOOK_SRC, path.join(hooksDir, 'pre-push'));
  fs.chmodSync(path.join(hooksDir, 'pre-push'), 0o755);
  git(work, ['config', 'core.hooksPath', hooksDir]);
  return { work, remote, hooksDir, hook: path.join(hooksDir, 'pre-push') };
}

function headOf(work) {
  return git(work, ['rev-parse', 'HEAD']).trim();
}

function giveReceipt(work) {
  writeSuiteReceipt(work, { commit: headOf(work), summaryLine: 'Summary: 2 passed, 0 failed (of 2 total)', suite: { total: 2, passed: 2, failed: 0 }, standDowns: [] });
}

function runHook(fx, stdin, extraEnv) {
  const r = spawnSync(fx.hook, ['origin', fx.remote], { cwd: fx.work, input: stdin, encoding: 'utf8', env: cleanEnv(extraEnv) });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function journalLines(work) {
  const p = path.join(work, JOURNAL_REL);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean);
}

function refLine(ref, oldSha, newSha) {
  return `${ref} ${newSha} ${ref} ${oldSha}\n`;
}

const REFUSAL_TAIL = '\nPUSH REFUSED: no current full-suite receipt for HEAD (see the line above).\nSet MAVP_SKIP_SUITE_RECEIPT=1 to override for this push.\n';

try {
  // =========================================================================
  // Part A — the hook
  // =========================================================================
  {
    const fx = makeFixture({ canonical: true });
    const oldSha = headOf(fx.work);
    write(fx.work, 'README.md', 'fixture 2\n');
    const newSha = commitAll(fx.work, 'content change');
    giveReceipt(fx.work);

    // (a) passed
    const before = Date.now();
    const r = runHook(fx, refLine('refs/heads/main', oldSha, newSha));
    assert.strictEqual(r.status, 0, `a current receipt must pass (exit 0):\n${r.stdout}${r.stderr}`);
    const printed = r.stdout.split('\n').filter((l) => l.startsWith('Suite receipt:'));
    assert.strictEqual(printed.length, 1, `exactly one Suite receipt line expected on stdout:\n${r.stdout}`);
    assert.strictEqual(r.stdout, `${printed[0]}\n`, 'stdout must be the gate line alone (unchanged output)');
    assert.strictEqual(r.stderr, '', 'stderr must stay empty on a passed push (unchanged output)');
    let lines = journalLines(fx.work);
    assert.strictEqual(lines.length, 1, `exactly one journal line expected, got ${lines.length}`);
    let e = JSON.parse(lines[0]);
    assert.strictEqual(e.outcome, 'passed');
    assert.strictEqual(e.ref, 'refs/heads/main');
    assert.strictEqual(e.old, oldSha, 'old = the remote sha git passed on the hook input');
    assert.strictEqual(e.new, newSha, 'new = the local sha git passed on the hook input');
    assert.ok(/^[0-9a-f]{40}$/.test(e.old) && /^[0-9a-f]{40}$/.test(e.new), 'full 40-hex hashes');
    assert.strictEqual(e.gate_line, printed[0], 'gate_line must equal the printed Suite receipt line byte-for-byte');
    assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(e.time), `time must be UTC ISO, got ${e.time}`);
    assert.ok(Math.abs(Date.parse(e.time) - before) < 5 * 60 * 1000, 'time must be current');
    console.log('PASS: (a) a current-receipt push appends one journal line: time, ref, old, new, outcome passed, gate_line byte-equal to the printed line');

    // (a) refused
    fs.rmSync(path.join(fx.work, '.mavp', 'suite-receipt.json'));
    const rr = runHook(fx, refLine('refs/heads/main', oldSha, newSha));
    assert.strictEqual(rr.status, 1, `a missing receipt must refuse (exit 1):\n${rr.stdout}${rr.stderr}`);
    const refusedLine = rr.stderr.split('\n').find((l) => l.startsWith('Suite receipt:'));
    assert.ok(refusedLine, `refusal must print a Suite receipt line on stderr:\n${rr.stderr}`);
    assert.strictEqual(rr.stdout, '', 'stdout empty on refusal (unchanged output)');
    assert.strictEqual(rr.stderr, `${refusedLine}\n${REFUSAL_TAIL}`, 'stderr is the gate line plus the unchanged refusal tail');
    lines = journalLines(fx.work);
    assert.strictEqual(lines.length, 2, 'a refused push appends exactly one more line');
    e = JSON.parse(lines[1]);
    assert.strictEqual(e.outcome, 'refused');
    assert.strictEqual(e.gate_line, refusedLine, 'refused gate_line equals the refusal line byte-for-byte');
    assert.strictEqual(e.old, oldSha);
    assert.strictEqual(e.new, newSha);
    console.log('PASS: (a) a refused push appends outcome refused with its gate line; output and exit 1 unchanged');

    // (a) skipped
    const rs = runHook(fx, refLine('refs/heads/main', oldSha, newSha), { MAVP_SKIP_SUITE_RECEIPT: '1' });
    assert.strictEqual(rs.status, 0, `the skip variable must pass (exit 0):\n${rs.stdout}${rs.stderr}`);
    assert.strictEqual(rs.stdout, '', 'stdout empty on skip (unchanged output)');
    assert.strictEqual(rs.stderr, `${SKIP_LINE}\n`, 'stderr is exactly the skip line (unchanged output)');
    lines = journalLines(fx.work);
    assert.strictEqual(lines.length, 3, 'a skipped push appends exactly one more line');
    e = JSON.parse(lines[2]);
    assert.strictEqual(e.outcome, 'skipped');
    assert.strictEqual(e.gate_line, SKIP_LINE, 'skipped gate_line is the line the push printed');
    console.log('PASS: (a) with MAVP_SKIP_SUITE_RECEIPT set the outcome is skipped; output and exit 0 unchanged');

    // new branch (all-zero old) and two refs in one push -> one line per ref
    giveReceipt(fx.work);
    const two = refLine('refs/heads/feature', ZERO, newSha) + refLine('refs/tags/v1', ZERO, newSha);
    const r2 = runHook(fx, two);
    assert.strictEqual(r2.status, 0);
    lines = journalLines(fx.work);
    assert.strictEqual(lines.length, 5, 'one journal line per pushed ref');
    const [a, b] = lines.slice(3).map((l) => JSON.parse(l));
    assert.strictEqual(a.ref, 'refs/heads/feature');
    assert.strictEqual(a.old, ZERO, 'an all-zero old hash is journalled as git passed it');
    assert.strictEqual(b.ref, 'refs/tags/v1');
    assert.strictEqual(a.gate_line, b.gate_line);
    console.log('PASS: one line per pushed ref; an all-zero old hash is journalled verbatim');

    // empty stdin -> nothing to journal, hook still behaves
    const r3 = runHook(fx, '');
    assert.strictEqual(r3.status, 0);
    assert.strictEqual(journalLines(fx.work).length, 5, 'no ref lines on stdin appends nothing');
    console.log('PASS: no ref lines on stdin appends nothing');
  }

  // a real `git push` hands the hook its own stdin shape
  {
    const fx = makeFixture({ canonical: true });
    const oldSha = headOf(fx.work);
    write(fx.work, 'README.md', 'fixture 3\n');
    const newSha = commitAll(fx.work, 'content change');
    giveReceipt(fx.work);
    const p = spawnSync('git', ['push', 'origin', 'main'], { cwd: fx.work, encoding: 'utf8', env: cleanEnv() });
    assert.strictEqual(p.status, 0, `real push must pass:\n${p.stdout}${p.stderr}`);
    const lines = journalLines(fx.work);
    assert.strictEqual(lines.length, 1, 'a real push journals exactly one line');
    const e = JSON.parse(lines[0]);
    assert.deepStrictEqual([e.ref, e.old, e.new, e.outcome], ['refs/heads/main', oldSha, newSha, 'passed']);
    assert.ok(p.stderr.includes(e.gate_line) || p.stdout.includes(e.gate_line), 'gate_line is in the push output');
    console.log('PASS: a real git push journals the ref and the full old/new hashes git passed');
  }

  // the journal never becomes an addable file, even where the repo's own
  // .gitignore does not name it (the pre-existing receipt test's fixture shape)
  {
    const fx = makeFixture({ canonical: true });
    write(fx.work, '.gitignore', '.mavp/suite-receipt.json\n');
    const oldSha = commitAll(fx.work, 'narrow the ignore list');
    write(fx.work, 'README.md', 'fixture 6\n');
    const newSha = commitAll(fx.work, 'content change');
    giveReceipt(fx.work);
    assert.strictEqual(runHook(fx, refLine('refs/heads/main', oldSha, newSha)).status, 0);
    assert.strictEqual(journalLines(fx.work).length, 1);
    assert.strictEqual(git(fx.work, ['status', '--porcelain']), '', 'the journal must not show in git status');
    assert.ok(!git(fx.work, ['add', '-A', '--dry-run']).includes('push-journal'), 'git add -A must not pick the journal up');
    console.log('PASS: the journal stays untracked-and-unaddable even where the repo .gitignore does not name it');
  }

  // (b) non-canonical
  {
    const fx = makeFixture({ canonical: false });
    const oldSha = headOf(fx.work);
    write(fx.work, 'README.md', 'fixture 4\n');
    const newSha = commitAll(fx.work, 'content change');
    const r = runHook(fx, refLine('refs/heads/main', oldSha, newSha));
    assert.strictEqual(r.status, 0);
    assert.ok(/^SKIP: .*non-canonical repo/m.test(r.stdout), `unchanged SKIP output expected:\n${r.stdout}`);
    assert.strictEqual(r.stderr, '');
    const rs = runHook(fx, refLine('refs/heads/main', oldSha, newSha), { MAVP_SKIP_SUITE_RECEIPT: '1' });
    assert.strictEqual(rs.status, 0);
    assert.strictEqual(rs.stderr, `${SKIP_LINE}\n`);
    assert.ok(!fs.existsSync(path.join(fx.work, JOURNAL_REL)), 'a non-canonical fixture must not get a journal file');
    console.log('PASS: (b) a non-canonical fixture creates no journal file (gate pass and skip variable alike); output unchanged');
  }

  // (c) a failed journal write never changes the exit code or the output
  {
    const fx = makeFixture({ canonical: true });
    const oldSha = headOf(fx.work);
    write(fx.work, 'README.md', 'fixture 5\n');
    const newSha = commitAll(fx.work, 'content change');
    giveReceipt(fx.work);
    fs.mkdirSync(path.join(fx.work, JOURNAL_REL), { recursive: true }); // append => EISDIR
    const stdin = refLine('refs/heads/main', oldSha, newSha);
    const ok = runHook(fx, stdin);
    assert.strictEqual(ok.status, 0, `journal failure must not fail a passing push:\n${ok.stdout}${ok.stderr}`);
    assert.ok(/^Suite receipt: current/.test(ok.stdout) && ok.stdout.split('\n').length === 2 && ok.stderr === '', `output unchanged:\n${ok.stdout}|${ok.stderr}`);
    fs.rmSync(path.join(fx.work, '.mavp', 'suite-receipt.json'));
    const bad = runHook(fx, stdin);
    assert.strictEqual(bad.status, 1, 'journal failure must not turn a refusal into a pass');
    assert.ok(bad.stderr.endsWith(REFUSAL_TAIL), `refusal output unchanged:\n${bad.stderr}`);
    const sk = runHook(fx, stdin, { MAVP_SKIP_SUITE_RECEIPT: '1' });
    assert.strictEqual(sk.status, 0);
    assert.strictEqual(sk.stderr, `${SKIP_LINE}\n`);
    console.log('PASS: (c) a failed journal write leaves exit codes (0 / 1 / 0) and printed output unchanged');
  }

  // =========================================================================
  // Part B — --agent
  // =========================================================================
  const H = (c) => c.repeat(40);
  const OLD1 = 'a1b2c3d' + 'e'.repeat(33);
  const NEW1 = 'b2c3d4e' + 'f'.repeat(33);
  const OLD2 = 'c3d4e5f' + '1'.repeat(33);
  const NEW2 = 'd4e5f60' + '2'.repeat(33);
  const GATE1 = 'Suite receipt: current — the receipt records HEAD ' + NEW1 + ' (Summary: 9 passed, 0 failed (of 9 total)).';

  function makeAgentRoot(execLog) {
    const root = scratch('mavp-pj-agent-');
    write(root, 'BACKLOG.md', '# BACKLOG\n\n## Active Wave\n\n');
    write(root, 'TASK_STATUS.md', '# TASK_STATUS\n\n## Active tasks\n\n');
    write(root, 'PROCESS_STATE.json', JSON.stringify({
      initiative: 'T-972 fixture', stage: 'execution', wave: 1, active_slices: [], next_action: 'Open next wave',
      blocker: null, stage_owner: 'main_agent', last_task_id: 1, last_updated: '2026-01-01', deploy_contours: 0, rechecks: [],
    }, null, 2) + '\n');
    write(root, 'EXECUTION_LOG.md', execLog);
    return root;
  }
  function entry(over) {
    return JSON.stringify({ time: '2026-12-11T10:00:00.000Z', ref: 'refs/heads/main', old: OLD1, new: NEW1, outcome: 'passed', gate_line: GATE1, ...over });
  }
  function agent(root, args) {
    const r = spawnSync(process.execPath, [AGENT_PATH, ...(args || [])], {
      cwd: root, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, MAVERICKS_PROJECT_ROOT: root },
    });
    assert.strictEqual(r.status, 0, `--agent must exit 0:\n${r.stderr}`);
    return r.stdout;
  }

  // (d) omitted when there is no journal / nothing unlogged
  {
    const root = makeAgentRoot('# EXECUTION_LOG\n');
    const out = JSON.parse(agent(root));
    assert.ok(!('unlogged_pushes' in out), 'no journal => unlogged_pushes omitted');
    console.log('PASS: (d) no journal => no unlogged_pushes key');
  }

  // (d) listing, quoting, prefix rule, zero old hash, outcomes, refs
  {
    const root = makeAgentRoot('# EXECUTION_LOG\n\n[2026-12-11] unrelated entry mentioning ' + OLD1.slice(0, 7) + ' alone.\n');
    const journal = [
      entry(),
      entry({ old: OLD2, new: NEW2, gate_line: 'Suite receipt: current — second.' }),
      entry({ old: ZERO, new: NEW2, ref: 'refs/heads/newbranch', gate_line: 'Suite receipt: current — zero.' }),
      entry({ outcome: 'refused', old: H('7'), new: H('8'), gate_line: 'Suite receipt: STALE — refused.' }),
      entry({ outcome: 'skipped', old: H('5'), new: H('6'), gate_line: SKIP_LINE }),
      entry({ ref: 'refs/tags/v9', old: H('3'), new: H('4'), gate_line: 'Suite receipt: current — tag.' }),
    ].join('\n') + '\n';
    write(root, JOURNAL_REL, journal);
    const before = fs.readFileSync(path.join(root, JOURNAL_REL));
    const out = JSON.parse(agent(root));
    assert.ok(Array.isArray(out.unlogged_pushes), 'unlogged_pushes must be an array');
    assert.deepStrictEqual(
      out.unlogged_pushes.map((p) => [p.ref, p.old, p.new, p.gate_line]),
      [['refs/heads/main', OLD1, NEW1, GATE1], ['refs/heads/main', OLD2, NEW2, 'Suite receipt: current — second.']],
      'only passed branch-ref entries with a non-zero old hash, in journal order, with the gate line verbatim'
    );
    assert.ok(before.equals(fs.readFileSync(path.join(root, JOURNAL_REL))), '--agent must leave the journal byte-identical');
    console.log('PASS: (d) unlogged_pushes lists only passed branch-ref entries (refused, skipped, tag and all-zero-old entries stay out); journal untouched');

    // a six-character prefix is not enough; a seven-character pair on one range is
    const six = `[2026-12-12] pushed \`${OLD1.slice(0, 6)}..${NEW1.slice(0, 6)}  main -> main\`\n`;
    fs.appendFileSync(path.join(root, 'EXECUTION_LOG.md'), six);
    let o2 = JSON.parse(agent(root));
    assert.ok(o2.unlogged_pushes.some((p) => p.old === OLD1), 'a six-character prefix must not count as quoted');
    // only one side quoted is not a quote of the pair
    fs.appendFileSync(path.join(root, 'EXECUTION_LOG.md'), `[2026-12-12] pushed ${OLD1.slice(0, 7)}..${H('9').slice(0, 8)}\n`);
    o2 = JSON.parse(agent(root));
    assert.ok(o2.unlogged_pushes.some((p) => p.old === OLD1), 'one matching side is not the pair');
    // quote the first range with seven-character prefixes -> entry gone on the next run
    fs.appendFileSync(path.join(root, 'EXECUTION_LOG.md'), `[2026-12-12] pushed \`${OLD1.slice(0, 7)}..${NEW1.slice(0, 7)}  main -> main\`\n`);
    o2 = JSON.parse(agent(root));
    assert.deepStrictEqual(o2.unlogged_pushes.map((p) => p.old), [OLD2], 'quoting the range removes exactly that entry on the next run');
    // quote the second with longer prefixes -> key omitted
    fs.appendFileSync(path.join(root, 'EXECUTION_LOG.md'), `[2026-12-12] push ${OLD2.slice(0, 12)}...${NEW2}\n`);
    o2 = JSON.parse(agent(root));
    assert.ok(!('unlogged_pushes' in o2), 'once every range is quoted the key is omitted');
    assert.ok(Buffer.from(journal).equals(fs.readFileSync(path.join(root, JOURNAL_REL))), 'journal still byte-identical');
    console.log('PASS: (d) seven-character hex-prefix pair matching; quoting a range drops it on the next run; empty => key omitted');
  }

  // (d) garbage lines in the journal never break --agent
  {
    const root = makeAgentRoot('# EXECUTION_LOG\n');
    write(root, JOURNAL_REL, 'not json\n' + entry() + '\n{"outcome":"passed"}\n\n');
    const out = JSON.parse(agent(root));
    assert.strictEqual(out.unlogged_pushes.length, 1, 'malformed lines are skipped, the good entry is listed');
    console.log('PASS: (d) malformed journal lines are skipped');
  }

  // (e) the brief text form
  {
    const root = makeAgentRoot('# EXECUTION_LOG\n');
    write(root, JOURNAL_REL, entry() + '\n');
    const brief = agent(root, ['--brief']);
    assert.ok(brief.includes(`${OLD1.slice(0, 8)}..${NEW1.slice(0, 8)}`) || brief.includes(`${OLD1}..${NEW1}`), `brief must name the range:\n${brief}`);
    assert.ok(brief.includes(GATE1), `brief must carry the gate line verbatim:\n${brief}`);
    assert.ok(brief.includes('refs/heads/main'), 'brief names the ref');
    write(root, 'EXECUTION_LOG.md', `# EXECUTION_LOG\n${OLD1.slice(0, 7)}..${NEW1.slice(0, 7)}\n`);
    assert.ok(!agent(root, ['--brief']).includes(GATE1), 'a quoted range leaves the brief');
    console.log('PASS: (e) the brief names each listed push with its range and gate line verbatim, and drops it once quoted');
  }

  // (f) the journal path is git-ignored in this repository
  {
    const r = spawnSync('git', ['check-ignore', '-q', JOURNAL_REL.split(path.sep).join('/')], { cwd: REPO_ROOT, env: cleanEnv() });
    assert.strictEqual(r.status, 0, 'git check-ignore must report .mavp/push-journal.jsonl as ignored');
    console.log('PASS: (f) .mavp/push-journal.jsonl is git-ignored');
  }

  console.log('\nAll T-972 push-journal assertions passed.');
} finally {
  for (const d of tmpDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
  }
}
