'use strict';
// T-1056 -- --set-status --commit keeps a task's own evidence commit when a
// verified_at hash covers it and the new hash does not, unless --replace-commit
// is given (adopter-reported).
//
// Fixture: one temp git repository (initial branch pinned) with the history
//   base -> A -> C -> V -> N       (main)
//   V -> S                         (side branch, S changes only EXECUTION_LOG.md)
// C is an ancestor of V; A is an ancestor of C; N is a later commit changing a
// non-state file; S differs from V only in a live-state file. The artifacts are
// written to the working tree before every case, with task T-001 at qa_passed
// and Evidence `commit: C branch: main; verified_at: V`.
//
// Expected values come from the criteria of T-1056 (a)-(i), not from observed
// output:
//   a. merged --commit N keeps C and V byte-identical, prints exactly one kept
//      line (task, C, N, V, both remedies), no replaced line, and a validator
//      run on the result has no evidence_not_on_final_commit for T-001
//   b. the same with --replace-commit writes N and prints the replaced line
//   c. unchanged behaviour: no verified_at token; N equal to V; N an ancestor of
//      V; N differing from V only in live-state files; target dev_done; an
//      unresolvable verified_at hash; an unresolvable commit hash (C and N);
//      git unavailable
//   d. batch: only T-001 meets the keep condition; T-002 receives N
//   e. --replace-commit without --commit exits 1 with a usage line, no file read
//   f. N given as C, or a longer or shorter form of C, prints neither line
//   g. the containment test is defined once (lib) and called by both users
//   i. --merge-task is not touched by this task
// T-1076 adds, from the criteria of that task (not from observed output):
//   j. a verified_at token written only in a `- **ux:**` list item of the same
//      block is read by the keep rule (the validator's getUxEvidenceText()), so
//      merged --commit N keeps C and prints the kept line
//   k. a ux list item of a neighbouring block (before or after) is never read
//   l. the keep rule reads the token through getUxEvidenceText() and holds no
//      second copy of the list-item pattern

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');

const SCRIPTS_DIR = __dirname;
const SET_STATUS = path.join(SCRIPTS_DIR, 'mavp-operator-set-status.js');
const VALIDATOR = path.join(SCRIPTS_DIR, 'mavp-validator.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 't1056-keep-'));
const EMPTY_CONFIG = path.join(TMP, 'empty-gitconfig');
fs.writeFileSync(EMPTY_CONFIG, '', 'utf8');
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: EMPTY_CONFIG, GIT_CONFIG_NOSYSTEM: '1' };
const CHECK = 'evidence_not_on_final_commit';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function commitAll(cwd, file, text) {
  fs.writeFileSync(path.join(cwd, file), text, 'utf8');
  git(cwd, ['add', '-A']);
  git(cwd, ['commit', '-q', '--no-verify', '-m', `content ${file}`]);
  return git(cwd, ['rev-parse', 'HEAD']);
}

const ROOT = path.join(TMP, 'repo');
fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
git(ROOT, ['init', '-q', '-b', 'main']);
git(ROOT, ['config', 'user.email', 'fixture@example.invalid']);
git(ROOT, ['config', 'user.name', 'Test Fixture']);
fs.writeFileSync(
  path.join(ROOT, 'docs', 'REPO_MAP.md'),
  `# Repo Map\n\n## this-repo\n\n- **label:** This Repo\n- **path:** ${ROOT}\n`,
  'utf8'
);
const A = commitAll(ROOT, 'a.txt', 'a\n');
const C = commitAll(ROOT, 'c.txt', 'c\n');
const V = commitAll(ROOT, 'v.txt', 'v\n');
const N = commitAll(ROOT, 'n.txt', 'n\n');
git(ROOT, ['checkout', '-q', '-b', 'side', V]);
const S = commitAll(ROOT, 'EXECUTION_LOG.md', 'state only\n');
git(ROOT, ['checkout', '-q', 'main']);
assert.deepStrictEqual(
  git(ROOT, ['diff', '--name-only', V, S]).split('\n'),
  ['EXECUTION_LOG.md'],
  'FIXTURE: S must differ from V only in a live-state file'
);

function writeArtifacts(tasks) {
  // tasks: [{ id, status, evidence }]
  const backlog =
    '# BACKLOG\n\n## Active Wave\n\n' +
    tasks
      .map((t) => `### ${t.id} — Fixture task ${t.id}\n- **Status:** ${t.status}\n- **Repo:** this-repo\n- **Verification type:** runtime\n\n`)
      .join('');
  const taskStatus =
    '# TASK_STATUS\n\n## Active tasks\n\n' +
    tasks
      .map(
        (t) =>
          `### ${t.id} — Fixture task ${t.id}\n\n- **Status:** ${t.status}\n- **Repo:** this-repo\n- **Verification type:** runtime\n- **Evidence:** ${t.evidence}\n${t.extra || ''}\n`
      )
      .join('') +
    '## Recently completed tasks\n';
  fs.writeFileSync(path.join(ROOT, 'BACKLOG.md'), backlog, 'utf8');
  fs.writeFileSync(path.join(ROOT, 'TASK_STATUS.md'), taskStatus, 'utf8');
}

const verifiedEvidence = (c, v) => `commit: ${c} branch: main; verified_at: ${v}; needs_fix_rounds: 0`;

function runSetStatus(args, opts = {}) {
  const env = { ...GIT_ENV, MAVERICKS_PROJECT_ROOT: opts.root || ROOT, ...(opts.env || {}) };
  const r = spawnSync(process.execPath, [SET_STATUS, ...args], { cwd: ROOT, env, encoding: 'utf8' });
  return { status: r.status, output: `${r.stdout || ''}${r.stderr || ''}` };
}

function evidenceOf(id) {
  const md = fs.readFileSync(path.join(ROOT, 'TASK_STATUS.md'), 'utf8');
  const block = md.split(new RegExp(`(?=^### )`, 'm')).find((b) => b.startsWith(`### ${id} `));
  const m = /^- \*\*Evidence:\*\* (.*)$/m.exec(block || '');
  return m ? m[1] : null;
}
function statusIn(file, id) {
  const md = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const block = md.split(new RegExp(`(?=^### )`, 'm')).find((b) => b.startsWith(`### ${id} `));
  const m = /^- \*\*Status:\*\* (\S+)/m.exec(block || '');
  return m ? m[1] : null;
}
function validatorFindings() {
  const r = spawnSync(process.execPath, [VALIDATOR, ROOT, '--json'], { cwd: ROOT, env: GIT_ENV, encoding: 'utf8' });
  let all;
  try {
    all = JSON.parse(r.stdout).comparison.findings;
  } catch (e) {
    assert.fail(`validator output not parseable (exit ${r.status}): ${e.message}\n${r.stdout}\n${r.stderr}`);
  }
  return all.filter((f) => f.checkName === CHECK);
}
const lines = (out, needle) => out.split('\n').filter((l) => l.includes(needle));
const KEPT = 'Evidence commit kept';
const REPLACED = 'Evidence commit replaced';

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n  ${String(error.message).split('\n').join('\n  ')}`);
  }
}

function expectWritten(r, id, expectedCommit, label) {
  assert.strictEqual(r.status, 0, `${label}: exit ${r.status}\n${r.output}`);
  assert.ok(evidenceOf(id).includes(`commit: ${expectedCommit} branch: main`), `${label}: evidence is ${evidenceOf(id)}`);
  assert.strictEqual(lines(r.output, KEPT).length, 0, `${label}: unexpected kept line\n${r.output}`);
}

test('(a) merged --commit N keeps C and V, one kept line, validator clean', () => {
  writeArtifacts([{ id: 'T-001', status: 'qa_passed', evidence: verifiedEvidence(C, V) }]);
  const r = runSetStatus(['T-001', 'merged', '--commit', N]);
  assert.strictEqual(r.status, 0, `exit ${r.status}\n${r.output}`);
  const ev = evidenceOf('T-001');
  assert.ok(ev.includes(`commit: ${C} branch: main`), `C pair not kept: ${ev}`);
  assert.ok(ev.includes(`verified_at: ${V}`), `V not kept: ${ev}`);
  assert.ok(!ev.includes(N), `N must not be written: ${ev}`);
  assert.strictEqual(ev, verifiedEvidence(C, V), `evidence not byte-identical: ${ev}`);
  assert.strictEqual(statusIn('BACKLOG.md', 'T-001'), 'merged');
  assert.strictEqual(statusIn('TASK_STATUS.md', 'T-001'), 'merged');
  const kept = lines(r.output, KEPT);
  assert.strictEqual(kept.length, 1, `expected exactly one kept line:\n${r.output}`);
  for (const needle of ['T-001', C, N, V, 'deploy_verified_at', '--replace-commit']) {
    assert.ok(kept[0].includes(needle), `kept line lacks ${needle}: ${kept[0]}`);
  }
  assert.strictEqual(lines(r.output, REPLACED).length, 0, `replaced line must not print:\n${r.output}`);
  assert.strictEqual(lines(r.output, 'Evidence written: commit:').length, 0, `no commit pair was written:\n${r.output}`);
  assert.deepStrictEqual(validatorFindings(), [], 'validator must report no evidence_not_on_final_commit');
});

test('(b) --replace-commit writes N and prints the replaced line', () => {
  writeArtifacts([{ id: 'T-001', status: 'qa_passed', evidence: verifiedEvidence(C, V) }]);
  const r = runSetStatus(['T-001', 'merged', '--commit', N, '--replace-commit']);
  expectWritten(r, 'T-001', N, '(b)');
  const rep = lines(r.output, REPLACED);
  assert.strictEqual(rep.length, 1, `expected one replaced line:\n${r.output}`);
  assert.ok(rep[0].includes(C) && rep[0].includes(N) && rep[0].includes('T-001'), rep[0]);
});

test('(c1) no verified_at token: N replaces C as before', () => {
  writeArtifacts([{ id: 'T-001', status: 'qa_passed', evidence: `commit: ${C} branch: main; needs_fix_rounds: 0` }]);
  const r = runSetStatus(['T-001', 'merged', '--commit', N]);
  expectWritten(r, 'T-001', N, '(c1)');
  assert.strictEqual(lines(r.output, REPLACED).length, 1, r.output);
});

test('(c2) N equal to V: replaced as before', () => {
  writeArtifacts([{ id: 'T-001', status: 'qa_passed', evidence: verifiedEvidence(C, V) }]);
  const r = runSetStatus(['T-001', 'merged', '--commit', V]);
  expectWritten(r, 'T-001', V, '(c2)');
  assert.strictEqual(lines(r.output, REPLACED).length, 1, r.output);
});

test('(c3) N an ancestor of V: replaced as before', () => {
  writeArtifacts([{ id: 'T-001', status: 'qa_passed', evidence: verifiedEvidence(C, V) }]);
  const r = runSetStatus(['T-001', 'merged', '--commit', A]);
  expectWritten(r, 'T-001', A, '(c3)');
  assert.strictEqual(lines(r.output, REPLACED).length, 1, r.output);
});

test('(c4) N differing from V only in live-state files: replaced as before', () => {
  writeArtifacts([{ id: 'T-001', status: 'qa_passed', evidence: verifiedEvidence(C, V) }]);
  const r = runSetStatus(['T-001', 'merged', '--commit', S]);
  expectWritten(r, 'T-001', S, '(c4)');
  assert.strictEqual(lines(r.output, REPLACED).length, 1, r.output);
});

test('(c5) target status dev_done: replaced as before', () => {
  writeArtifacts([{ id: 'T-001', status: 'in_progress', evidence: verifiedEvidence(C, V) }]);
  const r = runSetStatus(['T-001', 'dev_done', '--commit', N]);
  expectWritten(r, 'T-001', N, '(c5)');
  assert.strictEqual(lines(r.output, REPLACED).length, 1, r.output);
});

test('(c6) an unresolvable verified_at hash: replaced as before', () => {
  writeArtifacts([{ id: 'T-001', status: 'qa_passed', evidence: verifiedEvidence(C, 'deadbee') }]);
  const r = runSetStatus(['T-001', 'merged', '--commit', N]);
  expectWritten(r, 'T-001', N, '(c6)');
  assert.strictEqual(lines(r.output, REPLACED).length, 1, r.output);
});

test('(c7) an unresolvable evidence commit: replaced as before', () => {
  writeArtifacts([{ id: 'T-001', status: 'qa_passed', evidence: verifiedEvidence('deadbee', V) }]);
  const r = runSetStatus(['T-001', 'merged', '--commit', N]);
  expectWritten(r, 'T-001', N, '(c7)');
  assert.strictEqual(lines(r.output, REPLACED).length, 1, r.output);
});

test('(c8) an unresolvable new commit: written as before', () => {
  writeArtifacts([{ id: 'T-001', status: 'qa_passed', evidence: verifiedEvidence(C, V) }]);
  const r = runSetStatus(['T-001', 'merged', '--commit', 'deadbee']);
  expectWritten(r, 'T-001', 'deadbee', '(c8)');
});

test('(c9) git unavailable: replaced as before', () => {
  writeArtifacts([{ id: 'T-001', status: 'qa_passed', evidence: verifiedEvidence(C, V) }]);
  const r = runSetStatus(['T-001', 'merged', '--commit', N], { env: { PATH: path.dirname(process.execPath) } });
  expectWritten(r, 'T-001', N, '(c9)');
});

test('(d) batch: T-001 keeps C, T-002 gets N, both reach merged', () => {
  writeArtifacts([
    { id: 'T-001', status: 'qa_passed', evidence: verifiedEvidence(C, V) },
    { id: 'T-002', status: 'qa_passed', evidence: `commit: ${A} branch: main; needs_fix_rounds: 0` },
  ]);
  const r = runSetStatus(['T-001,T-002', 'merged', '--commit', N]);
  assert.strictEqual(r.status, 0, r.output);
  assert.strictEqual(evidenceOf('T-001'), verifiedEvidence(C, V));
  assert.ok(evidenceOf('T-002').includes(`commit: ${N} branch: main`), evidenceOf('T-002'));
  for (const id of ['T-001', 'T-002']) {
    assert.strictEqual(statusIn('BACKLOG.md', id), 'merged');
    assert.strictEqual(statusIn('TASK_STATUS.md', id), 'merged');
  }
  assert.strictEqual(lines(r.output, KEPT).length, 1, r.output);
  assert.ok(lines(r.output, KEPT)[0].includes('T-001'));
  const rep = lines(r.output, REPLACED);
  assert.strictEqual(rep.length, 1, r.output);
  assert.ok(rep[0].includes('T-002'));
});

test('(e) --replace-commit without --commit exits 1 with a usage line before any file is read', () => {
  const missing = path.join(TMP, 'does-not-exist');
  const r = runSetStatus(['T-001', 'merged', '--replace-commit'], { root: missing });
  assert.strictEqual(r.status, 1, `exit ${r.status}\n${r.output}`);
  assert.ok(r.output.includes('--replace-commit requires --commit'), r.output);
  assert.ok(r.output.includes('Usage:'), r.output);
  assert.ok(!/not found|ENOENT|PROCESS_STATE/.test(r.output), `a file was read:\n${r.output}`);
  writeArtifacts([{ id: 'T-001', status: 'qa_passed', evidence: verifiedEvidence(C, V) }]);
  const before = fs.readFileSync(path.join(ROOT, 'TASK_STATUS.md'), 'utf8');
  const r2 = runSetStatus(['T-001', 'merged', '--replace-commit']);
  assert.strictEqual(r2.status, 1, r2.output);
  assert.strictEqual(fs.readFileSync(path.join(ROOT, 'TASK_STATUS.md'), 'utf8'), before);
  assert.strictEqual(statusIn('TASK_STATUS.md', 'T-001'), 'qa_passed');
});

test('(f) N given as C, or a longer or shorter form of C, prints neither line', () => {
  for (const [label, evC, n] of [
    ['same', C, C],
    ['shorter N', C, C.slice(0, 9)],
    ['longer N', C.slice(0, 9), C],
  ]) {
    writeArtifacts([{ id: 'T-001', status: 'qa_passed', evidence: verifiedEvidence(evC, V) }]);
    const r = runSetStatus(['T-001', 'merged', '--commit', n]);
    assert.strictEqual(r.status, 0, `${label}: ${r.output}`);
    assert.strictEqual(lines(r.output, KEPT).length, 0, `${label}: kept line\n${r.output}`);
    assert.strictEqual(lines(r.output, REPLACED).length, 0, `${label}: replaced line\n${r.output}`);
  }
});

test('(g) the containment test is defined once and called by the validator and the command', () => {
  const read = (f) => fs.readFileSync(path.join(SCRIPTS_DIR, f), 'utf8');
  const lib = read('mavp-operator-lib.js');
  const validator = read('mavp-validator.js');
  assert.strictEqual((lib.match(/^function isCommitCoveredByVerified\(/gm) || []).length, 1, 'one definition in the lib');
  assert.strictEqual((lib.match(/'--is-ancestor'/g) || []).length, 1, 'one ancestry call in the lib');
  assert.ok(/isCommitCoveredByVerified\(root, fullCommit, full\)/.test(validator), 'validator calls the shared test');
  assert.ok(!validator.includes("'merge-base'"), 'validator must not re-implement the ancestry test');
  assert.ok(/findVerifiedEvidenceCommitToKeep\(\{/.test(read('mavp-operator-set-status.js')), 'command calls the shared keep decision');
  assert.ok(/isCommitCoveredByVerified\(root, fullKept, full\)/.test(lib) && /isCommitCoveredByVerified\(root, fullNew, full\)/.test(lib), 'keep decision uses the shared test for C and N');
  assert.ok(!read('mavp-operator-set-status.js').includes("'merge-base'"), 'command must not re-implement the ancestry test');
});

test('(i) --merge-task does not know --replace-commit', () => {
  assert.ok(!fs.readFileSync(path.join(SCRIPTS_DIR, 'mavp-operator-merge-task.js'), 'utf8').includes('replace-commit'));
});

const uxItem = (v) => `- **ux:** reviewed; verified_at: ${v}\n`;

test('(j) a verified_at token only in a ux list item of the same block keeps C', () => {
  writeArtifacts([
    {
      id: 'T-001',
      status: 'qa_passed',
      evidence: `commit: ${C} branch: main; needs_fix_rounds: 0`,
      extra: uxItem(V),
    },
  ]);
  const before = evidenceOf('T-001');
  const r = runSetStatus(['T-001', 'merged', '--commit', N]);
  assert.strictEqual(r.status, 0, `exit ${r.status}\n${r.output}`);
  assert.strictEqual(evidenceOf('T-001'), before, `evidence must be byte-identical: ${evidenceOf('T-001')}`);
  assert.ok(!fs.readFileSync(path.join(ROOT, 'TASK_STATUS.md'), 'utf8').includes(N), 'N must not be written anywhere');
  const kept = lines(r.output, KEPT);
  assert.strictEqual(kept.length, 1, `expected exactly one kept line:\n${r.output}`);
  for (const needle of ['T-001', C, N, V, '--replace-commit']) {
    assert.ok(kept[0].includes(needle), `kept line lacks ${needle}: ${kept[0]}`);
  }
  assert.strictEqual(lines(r.output, REPLACED).length, 0, r.output);
  assert.strictEqual(statusIn('TASK_STATUS.md', 'T-001'), 'merged');
  assert.deepStrictEqual(validatorFindings(), [], 'validator must report no evidence_not_on_final_commit');
});

test('(j2) the same task with --replace-commit still writes N', () => {
  writeArtifacts([
    { id: 'T-001', status: 'qa_passed', evidence: `commit: ${C} branch: main; needs_fix_rounds: 0`, extra: uxItem(V) },
  ]);
  const r = runSetStatus(['T-001', 'merged', '--commit', N, '--replace-commit']);
  expectWritten(r, 'T-001', N, '(j2)');
  assert.strictEqual(lines(r.output, REPLACED).length, 1, r.output);
});

test('(k) a ux list item of a neighbouring block is never read', () => {
  // T-002 sits right after T-001 and T-000 right before it; each carries a ux
  // item with a token that covers the other task's commit.
  writeArtifacts([
    { id: 'T-000', status: 'qa_passed', evidence: `commit: ${A} branch: main; needs_fix_rounds: 0`, extra: uxItem(V) },
    { id: 'T-001', status: 'qa_passed', evidence: `commit: ${C} branch: main; needs_fix_rounds: 0` },
    { id: 'T-002', status: 'qa_passed', evidence: `commit: ${A} branch: main; needs_fix_rounds: 0`, extra: uxItem(V) },
  ]);
  const r = runSetStatus(['T-001', 'merged', '--commit', N]);
  assert.strictEqual(r.status, 0, r.output);
  assert.ok(evidenceOf('T-001').includes(`commit: ${N} branch: main`), `T-001 must receive N: ${evidenceOf('T-001')}`);
  assert.strictEqual(lines(r.output, KEPT).length, 0, `neighbour token was read:\n${r.output}`);
  assert.strictEqual(lines(r.output, REPLACED).length, 1, r.output);
});

test('(l) the keep rule reads tokens through getUxEvidenceText(), with no second list-item pattern', () => {
  const src = fs.readFileSync(SET_STATUS, 'utf8');
  assert.ok(/getUxEvidenceText\(/.test(src), 'command calls getUxEvidenceText()');
  assert.ok(/require\('\.\/mavp-validator\.js'\)/.test(src), 'imported from the validator');
  assert.ok(!/\\\*\\\*ux:/i.test(src), 'command holds no copy of the ux list-item pattern');
});

fs.rmSync(TMP, { recursive: true, force: true });
if (failed > 0) {
  console.log(`\n${failed} T-1056 test(s) failed.`);
  process.exit(1);
}
console.log('\nAll T-1056 assertions passed.');
