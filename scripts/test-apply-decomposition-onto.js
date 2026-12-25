'use strict';
// T-912 — `--apply-decomposition [FILE] --onto LIST` re-scopes already-registered
// tasks from a decomposition block in place (or registers `new` ones).
//
// Covers the acceptance criteria:
//   (a) full in-place re-scope of one task with a two-paragraph old Problem
//   (b) absent key leaves the field alone, present key replaces under the
//       registration normalisation, and the command names the replaced fields
//   (c) `T-5,new` re-scopes one task and registers the other, depends_on titles
//       resolving to the right id in both directions
//   (d) every refusal exits 1 with both artifacts byte-identical
//   (e) no --onto -> parseCliArgs keeps its two-key shape
//   plus the lib helpers the command builds on (bounded paragraph / removal).
// T-1083: repo resolution under --onto (end of file).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const lib = require('./mavp-operator-lib.js');
const apply = require('./mavp-operator-apply-decomposition.js');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't912-apply-onto-'));
const CLI = path.join(__dirname, 'mavp-operator-apply-decomposition.js');
const VALIDATOR = path.join(__dirname, 'mavp-validator.js');

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const read = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');
const count = (text, needle) => text.split(needle).length - 1;

function backlogFixture({ t5Status = 'planned', dupHeading = false } = {}) {
  return `# Backlog

## Active Wave

### T-4 — Before task
- **Status:** planned
- **Owner role:** developer
- **Verification type:** artifact
- **Origin:** manual

**Problem:** Before problem.

${dupHeading ? `### T-4 — Before task again
- **Status:** planned

` : ''}### T-5 — Old title
- **Status:** ${t5Status}
- **Owner role:** qa
- **Verification type:** runtime
- **Origin:** manual
- **Depends on:** T-4
- **Touches:** old/file.js

**Problem:** Old problem paragraph one.

Old problem paragraph two, still the Problem.

**Acceptance criteria:** Old acceptance criteria.

**Evidence expected:** Old evidence expected.

### T-6 — After task
- **Status:** planned
- **Owner role:** developer
- **Verification type:** artifact
- **Origin:** manual

**Problem:** After problem.
`;
}

function taskStatusFixture({ t5Status = 'planned' } = {}) {
  return `# Task Status

## Active tasks

### T-4 — Before task
- **Status:** planned
- **Owner role:** developer
- **Verification type:** artifact
- **Last verified by:** —
- **Evidence:** —

### T-5 — Old title
- **Status:** ${t5Status}
- **Owner role:** qa
- **Verification type:** runtime
- **Last verified by:** —
- **Evidence:** hand-written evidence line
- **Notes:** hand-written notes line

### T-6 — After task
- **Status:** planned
- **Owner role:** developer
- **Verification type:** artifact
- **Last verified by:** —
- **Evidence:** —
`;
}

function makeRoot(name, opts = {}) {
  const root = path.join(TMP_DIR, name);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'BACKLOG.md'), backlogFixture(opts), 'utf8');
  fs.writeFileSync(path.join(root, 'TASK_STATUS.md'), opts.taskStatus || taskStatusFixture(opts), 'utf8');
  fs.writeFileSync(path.join(root, 'PROCESS_STATE.json'), JSON.stringify({
    initiative: 'fixture', stage: 'execution', wave: 1, wave_status: 'execution', active_slices: [],
    next_action: 'noop', blocker: null, stage_owner: 'main_agent', last_task_id: 6, last_updated: '2026-01-01',
  }, null, 2) + '\n', 'utf8');
  return root;
}

const wrapRaw = (...tasks) => `<!-- mavp-decomposition-start -->\n${tasks.join('\n---\n')}\n<!-- mavp-decomposition-end -->`;
// A task with no repo refuses the run (T-1083), so every fixture block carries one.
const wrap = (...tasks) => wrapRaw(...tasks.map((t) => `${t}\nrepo: fixture-repo`));
const FULL = [
  'title: New title',
  'owner_role: developer',
  'verification_type: unit',
  'problem: New problem.',
  'acceptance_criteria: New acceptance criteria.',
  'evidence_expected: New evidence expected.',
  'requires_ux: true',
  'touches: scripts/a.js, scripts/b.js',
].join('\n');

function run(root, blockText, args) {
  const file = path.join(root, 'decomposition.md');
  fs.writeFileSync(file, blockText, 'utf8');
  return spawnSync(process.execPath, [CLI, file, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: root, MAVERICKS_SCRIPTS: __dirname },
  });
}

const validatorStatus = (root) => spawnSync(process.execPath, [VALIDATOR, root], { encoding: 'utf8' }).status;
const block = (doc, id) => lib.locateTaskBlock(doc, id).rawBlock;

// ---------------------------------------------------------------------------
// Lib helpers: bounded bold-paragraph replacement and bullet removal.
// ---------------------------------------------------------------------------
{
  const b = '### T-1 — X\n- **Status:** planned\n\n**Problem:** one\n\ntwo\n\n**Acceptance criteria:** AC\n\n';
  const out = lib.setBlockParagraphField(b, 'Problem', 'new');
  assert.strictEqual(out, '### T-1 — X\n- **Status:** planned\n\n**Problem:** new\n\n**Acceptance criteria:** AC\n\n',
    'helper 1 FAIL: a two-paragraph Problem must be replaced as one field, spacing and next field kept');

  const last = '### T-1 — X\n- **Status:** planned\n\n**Problem:** p\n\n**Evidence expected:** one\n\ntwo\n\n';
  assert.strictEqual(lib.setBlockParagraphField(last, 'Evidence expected', 'e'),
    '### T-1 — X\n- **Status:** planned\n\n**Problem:** p\n\n**Evidence expected:** e\n\n',
    'helper 2 FAIL: the last field runs to the end of the block, trailing blank lines kept');

  assert.strictEqual(lib.setBlockParagraphField('### T-1 — X\n- **Status:** planned\n\n', 'Problem', 'added'),
    '### T-1 — X\n- **Status:** planned\n\n**Problem:** added\n\n',
    'helper 3 FAIL: a missing paragraph is appended after the last non-blank line');

  assert.strictEqual(lib.setBlockParagraphField('### T-1 — X\n- **Problem:** old\n- **Status:** planned\n', 'Problem', 'new'),
    '### T-1 — X\n- **Problem:** new\n- **Status:** planned\n',
    'helper 4 FAIL: the single-line bullet form is replaced in place');

  assert.strictEqual(lib.removeBlockField('### T-1 — X\n- **A:** 1\n- **B:** 2\n  - sub\n- **C:** 3\n', 'B'),
    '### T-1 — X\n- **A:** 1\n- **C:** 3\n', 'helper 5 FAIL: removal drops the bullet and its indented continuation only');
  assert.strictEqual(lib.removeBlockField('### T-1 — X\n- **A:** 1\n', 'B'), '### T-1 — X\n- **A:** 1\n',
    'helper 6 FAIL: removing an absent field is a no-op');

  assert.strictEqual(lib.setBlockField('### T-1 — X\n- **A:** 1\n', 'A', 'cost $& and $1'), '### T-1 — X\n- **A:** cost $& and $1\n',
    'helper 7 FAIL: replacement patterns in a value must land verbatim');
  assert.strictEqual(lib.setBlockField('### T-1 — X\n- **A:** 1\n- **B:** 2\n\ntext\n', 'C', '3', { afterBullets: true }),
    '### T-1 — X\n- **A:** 1\n- **B:** 2\n- **C:** 3\n\ntext\n', 'helper 8 FAIL: afterBullets inserts after the bullet run');
  console.log('Helper tests passed: setBlockParagraphField, removeBlockField, setBlockField (verbatim value, afterBullets)');
}

// ---------------------------------------------------------------------------
// (e) parseCliArgs keeps its shape without --onto and parses --onto.
// ---------------------------------------------------------------------------
{
  assert.deepStrictEqual(apply.parseCliArgs(['f.md']), { filePath: 'f.md', repoName: null }, '(e) FAIL: no --onto keeps the two-key shape');
  assert.deepStrictEqual(apply.parseCliArgs(['f.md', '--onto', 'T-5,new']), { filePath: 'f.md', repoName: null, onto: 'T-5,new' });
  assert.deepStrictEqual(apply.parseCliArgs(['--onto=T-5', 'f.md', '--repo', 'r']), { filePath: 'f.md', repoName: 'r', onto: 'T-5' });
  assert.deepStrictEqual(apply.parseCliArgs(['--onto']), { filePath: null, repoName: null, onto: '' });
  console.log('Test (e) passed: parseCliArgs shape unchanged without --onto');
}

// ---------------------------------------------------------------------------
// (a) full in-place re-scope.
// ---------------------------------------------------------------------------
{
  const root = makeRoot('a-rescope');
  const beforeBacklog = read(root, 'BACKLOG.md');
  const beforeStatus = read(root, 'TASK_STATUS.md');
  const res = run(root, wrap(FULL), ['--onto', 'T-5']);
  assert.strictEqual(res.status, 0, `(a) FAIL: exit ${res.status}\n${res.stdout}\n${res.stderr}`);
  const backlog = read(root, 'BACKLOG.md');
  const status = read(root, 'TASK_STATUS.md');

  const b5 = block(backlog, 'T-5');
  assert.ok(b5.startsWith('### T-5 — New title\n'), `(a) FAIL: BACKLOG heading, got ${b5.split('\n')[0]}`);
  assert.ok(block(status, 'T-5').startsWith('### T-5 — New title\n'), '(a) FAIL: TASK_STATUS heading');
  const expectOne = [
    ['- **Owner role:** developer'], ['- **Verification type:** unit'],
    ['**Problem:** New problem.'], ['**Acceptance criteria:** New acceptance criteria.'],
    ['**Evidence expected:** New evidence expected.'], ['- **Requires ux:** true'],
    ['- **Touches:** scripts/a.js, scripts/b.js'],
  ];
  for (const [line] of expectOne) assert.strictEqual(count(b5, line), 1, `(a) FAIL: "${line}" must occur exactly once in the T-5 block:\n${b5}`);
  for (const label of ['**Problem:**', '**Acceptance criteria:**', '**Evidence expected:**', '- **Owner role:**', '- **Verification type:**', '- **Requires ux:**', '- **Touches:**', '- **Origin:**', '- **Status:**']) {
    assert.strictEqual(count(b5, label), 1, `(a) FAIL: label ${label} must occur once, got ${count(b5, label)}`);
  }
  assert.ok(!b5.includes('Old problem') && !b5.includes('Old acceptance') && !b5.includes('Old evidence') && !b5.includes('old/file.js'), '(a) FAIL: old content must be gone, including the second Problem paragraph');
  assert.strictEqual(lib.extractBlockField(b5, 'Status'), 'planned', '(a) FAIL: Status unchanged');
  assert.strictEqual(lib.extractBlockField(b5, 'Origin'), 'architect', '(a) FAIL: Origin reads architect');
  assert.strictEqual(lib.extractBlockField(b5, 'Depends on'), 'T-4', '(a) FAIL: absent depends_on leaves Depends on alone');

  const s5 = block(status, 'T-5');
  assert.strictEqual(lib.extractBlockField(s5, 'Evidence'), 'hand-written evidence line', '(a) FAIL: TASK_STATUS Evidence byte-identical');
  assert.strictEqual(lib.extractBlockField(s5, 'Notes'), 'hand-written notes line', '(a) FAIL: TASK_STATUS Notes byte-identical');
  assert.strictEqual(lib.extractBlockField(s5, 'Owner role'), 'developer');
  assert.strictEqual(lib.extractBlockField(s5, 'Verification type'), 'unit');
  assert.strictEqual(lib.extractBlockField(s5, 'Status'), 'planned');

  for (const id of ['T-4', 'T-6']) {
    assert.strictEqual(block(backlog, id), block(beforeBacklog, id), `(a) FAIL: BACKLOG ${id} block must be byte-identical`);
    assert.strictEqual(block(status, id), block(beforeStatus, id), `(a) FAIL: TASK_STATUS ${id} block must be byte-identical`);
  }
  assert.strictEqual(backlog.slice(0, lib.locateTaskBlock(backlog, 'T-5').startIndex), beforeBacklog.slice(0, lib.locateTaskBlock(beforeBacklog, 'T-5').startIndex), '(a) FAIL: bytes before T-5 (BACKLOG)');
  assert.strictEqual(count(backlog, '\n### T-'), count(beforeBacklog, '\n### T-'), '(a) FAIL: BACKLOG heading count');
  assert.strictEqual(count(status, '\n### T-'), count(beforeStatus, '\n### T-'), '(a) FAIL: TASK_STATUS heading count');
  assert.strictEqual(JSON.parse(read(root, 'PROCESS_STATE.json')).last_task_id, 6, '(a) FAIL: last_task_id unchanged');
  assert.strictEqual(validatorStatus(root), 0, '(a) FAIL: validator must exit 0');
  const bundle = fs.readFileSync(path.join(root, '.mavp', 'context', 'T-5.md'), 'utf8');
  assert.ok(bundle.includes('New title'), '(a) FAIL: context bundle regenerated for the re-scoped task');
  console.log('Test (a) passed: in-place re-scope, two-paragraph Problem replaced, neighbours byte-identical, validator 0');
}

// ---------------------------------------------------------------------------
// (b) absent key untouched; present key replaced under registration's
// normalisation; per-task replaced-field report.
// ---------------------------------------------------------------------------
{
  const root = makeRoot('b-fields');
  const minimal = 'title: Minimal retitle\nowner_role: developer\nverification_type: manual';
  let res = run(root, wrap(minimal), ['--onto', 'T-5']);
  assert.strictEqual(res.status, 0, `(b) FAIL: ${res.stdout}\n${res.stderr}`);
  let b5 = block(read(root, 'BACKLOG.md'), 'T-5');
  assert.ok(b5.includes('**Problem:** Old problem paragraph one.\n\nOld problem paragraph two, still the Problem.'), '(b) FAIL: absent problem key leaves both Problem paragraphs untouched');
  assert.ok(b5.includes('**Acceptance criteria:** Old acceptance criteria.'), '(b) FAIL: absent acceptance_criteria untouched');
  assert.ok(b5.includes('- **Touches:** old/file.js') && b5.includes('- **Depends on:** T-4'), '(b) FAIL: absent touches/depends_on untouched');
  const line = res.stdout.split('\n').find((l) => l.includes('re-scoped "Minimal retitle"'));
  assert.ok(line, `(b) FAIL: per-task report line missing:\n${res.stdout}`);
  assert.ok(line.includes('replaced: Title, Owner role, Verification type, Origin'), `(b) FAIL: report must list exactly the written fields: ${line}`);
  for (const absent of ['Problem', 'Touches', 'Depends on', 'Acceptance criteria', 'Requires ux']) {
    assert.ok(!line.includes(absent), `(b) FAIL: report must not list ${absent}: ${line}`);
  }

  // Present keys: depends_on em-dash clears, touches replaces, requires_ux false writes no line.
  const root2 = makeRoot('b-normalise');
  const withUx = run(root2, wrap(FULL), ['--onto', 'T-5']);
  assert.strictEqual(withUx.status, 0);
  assert.ok(block(read(root2, 'BACKLOG.md'), 'T-5').includes('- **Requires ux:** true'));
  const second = 'title: Second pass\nowner_role: developer\nverification_type: unit\ndepends_on: —\nrequires_ux: false\ntouches: x/y.js\ntype: docs';
  res = run(root2, wrap(second), ['--onto', 'T-5']);
  assert.strictEqual(res.status, 0, `(b) FAIL: ${res.stdout}\n${res.stderr}`);
  b5 = block(read(root2, 'BACKLOG.md'), 'T-5');
  assert.ok(!b5.includes('Depends on'), `(b) FAIL: depends_on "—" removes the Depends on line, as registration writes none:\n${b5}`);
  assert.ok(!b5.includes('Requires ux'), '(b) FAIL: requires_ux false removes the line');
  assert.strictEqual(lib.extractBlockField(b5, 'Touches'), 'x/y.js');
  assert.strictEqual(lib.extractBlockField(b5, 'Type'), 'docs');
  assert.ok(b5.includes('**Problem:** New problem.'), '(b) FAIL: problem from the first pass untouched by the second');
  const l2 = res.stdout.split('\n').find((l) => l.includes('re-scoped "Second pass"'));
  assert.ok(l2.includes('Depends on') && l2.includes('Requires ux') && l2.includes('Touches') && l2.includes('Type'), `(b) FAIL: ${l2}`);
  assert.strictEqual(validatorStatus(root2), 0, '(b) FAIL: validator healthy');
  console.log('Test (b) passed: absent keys untouched, present keys replaced/cleared, replaced fields reported');
}

// ---------------------------------------------------------------------------
// (c) `T-5,new`: re-scope + register; depends_on titles resolve both ways.
// ---------------------------------------------------------------------------
{
  const root = makeRoot('c-mixed');
  const first = 'title: Alpha rescoped\nowner_role: developer\nverification_type: unit\ndepends_on: Beta fresh';
  const secondTask = 'title: Beta fresh\nowner_role: qa\nverification_type: runtime\ndepends_on: Alpha rescoped\nproblem: Beta problem.';
  const res = run(root, wrap(first, secondTask), ['--onto', 'T-5,new']);
  assert.strictEqual(res.status, 0, `(c) FAIL: ${res.stdout}\n${res.stderr}`);
  const backlog = read(root, 'BACKLOG.md');
  const status = read(root, 'TASK_STATUS.md');
  assert.strictEqual(lib.extractBlockField(block(backlog, 'T-5'), 'Depends on'), 'T-007', '(c) FAIL: T-5 depends on the new task title -> T-007');
  assert.strictEqual(lib.locateTaskBlock(backlog, 'T-007').count, 1, '(c) FAIL: second task registered as the next id T-007');
  assert.strictEqual(lib.extractBlockField(block(backlog, 'T-007'), 'Depends on'), 'T-5', '(c) FAIL: new task depends on re-scoped title -> T-5');
  assert.ok(block(backlog, 'T-007').startsWith('### T-007 — Beta fresh\n'));
  assert.strictEqual(lib.extractBlockField(block(backlog, 'T-007'), 'Origin'), 'architect');
  assert.strictEqual(lib.extractBlockField(block(status, 'T-007'), 'Status'), 'planned');
  assert.strictEqual(JSON.parse(read(root, 'PROCESS_STATE.json')).last_task_id, 7, '(c) FAIL: last_task_id advanced to 7');
  assert.ok(fs.existsSync(path.join(root, '.mavp', 'context', 'T-007.md')) && fs.existsSync(path.join(root, '.mavp', 'context', 'T-5.md')), '(c) FAIL: bundles for both');
  assert.strictEqual(validatorStatus(root), 0, '(c) FAIL: validator healthy');

  // `new,T-5` (reverse order) resolves the same way.
  const root2 = makeRoot('c-mixed-reverse');
  const res2 = run(root2, wrap(secondTask, first), ['--onto', 'new,T-5']);
  assert.strictEqual(res2.status, 0, `(c) FAIL reverse: ${res2.stdout}\n${res2.stderr}`);
  const b2 = read(root2, 'BACKLOG.md');
  assert.strictEqual(lib.extractBlockField(block(b2, 'T-007'), 'Depends on'), 'T-5');
  assert.strictEqual(lib.extractBlockField(block(b2, 'T-5'), 'Depends on'), 'T-007');
  console.log('Test (c) passed: T-5,new re-scopes and registers; depends_on titles resolve both ways');
}

// ---------------------------------------------------------------------------
// (d) refusals: exit 1, both files (and PROCESS_STATE.json) byte-identical.
// ---------------------------------------------------------------------------
{
  const refuse = (name, rootOpts, text, args, expected) => {
    const root = makeRoot('d-' + name, rootOpts);
    const files = ['BACKLOG.md', 'TASK_STATUS.md', 'PROCESS_STATE.json'].map((f) => path.join(root, f));
    const before = files.map(sha);
    const res = run(root, text, args);
    assert.strictEqual(res.status, 1, `(d) ${name} FAIL: expected exit 1, got ${res.status}\n${res.stdout}\n${res.stderr}`);
    assert.ok(res.stderr.includes(expected), `(d) ${name} FAIL: expected "${expected}" in stderr:\n${res.stderr}`);
    assert.deepStrictEqual(files.map(sha), before, `(d) ${name} FAIL: artifacts must be byte-identical after the refusal`);
    assert.ok(!fs.existsSync(path.join(root, '.mavp')), `(d) ${name} FAIL: no context bundle may be written`);
  };
  const one = FULL;
  const two = 'title: Other\nowner_role: developer\nverification_type: unit';

  refuse('too-few', {}, wrap(one, two), ['--onto', 'T-5'], '--onto has 1 entry but the block has 2 task(s)');
  refuse('too-many', {}, wrap(one), ['--onto', 'T-5,new'], '--onto has 2 entries but the block has 1 task(s)');
  refuse('empty-list', {}, wrap(one), ['--onto', ''], 'is neither an existing task id (T-NNN) nor "new"');
  refuse('bad-entry', {}, wrap(one), ['--onto', 'later'], 'entry 1 "later" is neither an existing task id');
  refuse('no-heading', {}, wrap(one), ['--onto', 'T-99'], 'T-99 has no heading in BACKLOG.md');
  refuse('dup-heading', { dupHeading: true }, wrap(one), ['--onto', 'T-4'], 'T-4 has a duplicated heading in BACKLOG.md');
  refuse('same-id-twice', {}, wrap(one, two), ['--onto', 'T-5,T-5'], '--onto names T-5 more than once');
  for (const st of ['merged', 'deployed_dev', 'deployed_prod', 'runtime_verified', 'deprecated']) {
    refuse('status-' + st, { t5Status: st }, wrap(one), ['--onto', 'T-5'], `T-5 has status ${st} in BACKLOG.md`);
  }
  refuse('status-in-task-status-only', { taskStatus: taskStatusFixture({ t5Status: 'merged' }) }, wrap(one), ['--onto', 'T-5'], 'T-5 has status merged in TASK_STATUS.md');
  refuse('missing-required', {}, wrap('title: No owner\nverification_type: unit'), ['--onto', 'T-5'], 'missing required field(s): owner_role');
  refuse('missing-required-on-new', {}, wrap(one, 'title: No type\nowner_role: developer'), ['--onto', 'T-5,new'], 'missing required field(s): verification_type');
  refuse('unknown-vt', {}, wrap('title: Bad vt\nowner_role: developer\nverification_type: integration'), ['--onto', 'T-5'], 'unknown verification_type "integration"');
  console.log('Test (d) passed: every refusal exits 1 with BACKLOG.md, TASK_STATUS.md and PROCESS_STATE.json byte-identical');
}

// ---------------------------------------------------------------------------
// Repo handling and bullet-form paragraphs inside the re-scope.
// ---------------------------------------------------------------------------
{
  const r1 = apply.rescopeBacklogBlock('### T-1 — X\n- **Status:** planned\n- **Repo:** a\n\n- **Problem:** old\n', {
    title: 'Y', owner_role: 'developer', verification_type: 'unit', repo: 'a, b', problem: 'cost $& now',
  }, null);
  assert.ok(r1.block.includes('- **Repos:** a, b') && !r1.block.includes('- **Repo:** a\n'), `repo FAIL: two repos must replace the single Repo line:\n${r1.block}`);
  assert.ok(r1.block.includes('- **Problem:** cost $& now'), 'bullet-form Problem replaced in place, value verbatim');
  assert.ok(r1.replaced.includes('Repo') && r1.replaced.includes('Problem'));
  const r2 = apply.rescopeBacklogBlock('### T-1 — X\n- **Status:** planned\n', {
    title: 'Y', owner_role: 'developer', verification_type: 'unit',
  }, 'batch-repo');
  assert.ok(r2.block.includes('- **Repo:** batch-repo'), 'batch --repo default applies to a task without its own repo');
  console.log('Test passed: Repo/Repos switch and bullet-form paragraph handling');
}

// ---------------------------------------------------------------------------
// T-925: `proposed_solution:` key at registration and under --onto.
// ---------------------------------------------------------------------------
{
  const PS_BASE = 'title: PS task\nowner_role: developer\nverification_type: unit\nproblem: P.\nacceptance_criteria: AC.\nevidence_expected: EV.';

  // (1) registration: field present, between Problem and Acceptance criteria; absent key -> no field.
  const rootReg = makeRoot('t925-register');
  let res = run(rootReg, wrap(`${PS_BASE}\nproposed_solution: Use X.`), []);
  assert.strictEqual(res.status, 0, `T-925 (1) FAIL: ${res.stdout}\n${res.stderr}`);
  const regBlock = block(read(rootReg, 'BACKLOG.md'), 'T-007');
  assert.strictEqual(count(regBlock, '**Proposed solution:** Use X.'), 1, `T-925 (1) FAIL: Proposed solution paragraph missing:\n${regBlock}`);
  const iP = regBlock.indexOf('**Problem:**');
  const iS = regBlock.indexOf('**Proposed solution:**');
  const iA = regBlock.indexOf('**Acceptance criteria:**');
  assert.ok(iP !== -1 && iP < iS && iS < iA, `T-925 (1) FAIL: order must be Problem < Proposed solution < Acceptance criteria:\n${regBlock}`);
  assert.strictEqual(validatorStatus(rootReg), 0, 'T-925 (1) FAIL: validator healthy after registration');

  const rootNo = makeRoot('t925-register-absent');
  res = run(rootNo, wrap(PS_BASE), []);
  assert.strictEqual(res.status, 0, `T-925 (1) FAIL: ${res.stdout}\n${res.stderr}`);
  assert.ok(!block(read(rootNo, 'BACKLOG.md'), 'T-007').includes('Proposed solution'), 'T-925 (1) FAIL: a block without the key must produce no Proposed solution field');

  // (2) --onto, three shapes. Fixture T-5 gets its Proposed solution inserted per shape.
  const ontoBlock = wrap(`title: Onto PS\nowner_role: developer\nverification_type: unit\nproposed_solution: Use X.`);
  const withPS = (ps) => {
    const root = makeRoot('t925-onto-' + ps.name);
    const bl = read(root, 'BACKLOG.md').replace('**Problem:** Old problem paragraph one.', ps.insert + '**Problem:** Old problem paragraph one.');
    fs.writeFileSync(path.join(root, 'BACKLOG.md'), bl, 'utf8');
    return root;
  };
  const reportLine = (out) => out.split('\n').find((l) => l.includes('re-scoped "Onto PS"'));

  // bullet form
  let root = withPS({ name: 'bullet', insert: '- **Proposed solution:** TBD\n\n' });
  res = run(root, ontoBlock, ['--onto', 'T-5']);
  assert.strictEqual(res.status, 0, `T-925 (2) bullet FAIL: ${res.stdout}\n${res.stderr}`);
  let b5 = block(read(root, 'BACKLOG.md'), 'T-5');
  assert.ok(b5.includes('- **Proposed solution:** Use X.') && !b5.includes('TBD'), `T-925 (2) bullet FAIL:\n${b5}`);
  assert.strictEqual(count(b5, 'Proposed solution:**'), 1, 'T-925 (2) bullet FAIL: exactly one field');
  assert.ok(reportLine(res.stdout).includes('Proposed solution'), `T-925 (2) bullet FAIL: replaced list: ${reportLine(res.stdout)}`);
  console.log(`T-925 --onto bullet form -> ${reportLine(res.stdout).trim()}`);

  // bold-paragraph form, two paragraphs
  root = withPS({ name: 'paragraph', insert: '**Proposed solution:** Old solution one.\n\nOld solution two.\n\n' });
  res = run(root, ontoBlock, ['--onto', 'T-5']);
  assert.strictEqual(res.status, 0, `T-925 (2) paragraph FAIL: ${res.stdout}\n${res.stderr}`);
  b5 = block(read(root, 'BACKLOG.md'), 'T-5');
  assert.ok(b5.includes('**Proposed solution:** Use X.\n\n**Problem:**') && !b5.includes('Old solution'), `T-925 (2) paragraph FAIL: replaced as one field:\n${b5}`);
  assert.strictEqual(count(b5, 'Proposed solution:**'), 1, 'T-925 (2) paragraph FAIL: exactly one field');
  assert.ok(reportLine(res.stdout).includes('Proposed solution'), `T-925 (2) paragraph FAIL: ${reportLine(res.stdout)}`);
  console.log(`T-925 --onto paragraph form -> ${reportLine(res.stdout).trim()}`);

  // no such field: added
  root = makeRoot('t925-onto-none');
  res = run(root, ontoBlock, ['--onto', 'T-5']);
  assert.strictEqual(res.status, 0, `T-925 (2) none FAIL: ${res.stdout}\n${res.stderr}`);
  b5 = block(read(root, 'BACKLOG.md'), 'T-5');
  assert.strictEqual(count(b5, '**Proposed solution:** Use X.'), 1, `T-925 (2) none FAIL: field must be added:\n${b5}`);
  assert.ok(reportLine(res.stdout).includes('Proposed solution'), `T-925 (2) none FAIL: ${reportLine(res.stdout)}`);
  assert.strictEqual(validatorStatus(root), 0, 'T-925 (2) none FAIL: validator healthy');
  console.log(`T-925 --onto no existing field -> ${reportLine(res.stdout).trim()}`);

  // (3) absent key and empty value leave the field untouched and unlisted.
  for (const [name, extra] of [['absent', ''], ['empty', '\nproposed_solution:']]) {
    root = withPS({ name: 'keep-' + name, insert: '**Proposed solution:** Keep me.\n\n' });
    const before = block(read(root, 'BACKLOG.md'), 'T-5');
    res = run(root, wrap(`title: Onto PS\nowner_role: developer\nverification_type: unit${extra}`), ['--onto', 'T-5']);
    assert.strictEqual(res.status, 0, `T-925 (3) ${name} FAIL: ${res.stdout}\n${res.stderr}`);
    b5 = block(read(root, 'BACKLOG.md'), 'T-5');
    assert.ok(b5.includes('**Proposed solution:** Keep me.\n\n**Problem:** Old problem paragraph one.'), `T-925 (3) ${name} FAIL: field must be untouched:\n${b5}`);
    assert.ok(!reportLine(res.stdout).includes('Proposed solution'), `T-925 (3) ${name} FAIL: must not be listed: ${reportLine(res.stdout)}`);
    assert.strictEqual(before.includes('Keep me.'), true);
  }
  console.log('Test T-925 passed: proposed_solution at registration and under --onto (bullet / paragraph / added / absent / empty)');
}

// ---------------------------------------------------------------------------
// T-957: `output_doc:` key under --onto — present key replaces the BACKLOG.md
// field (and is listed among the replaced fields), an absent key leaves it
// byte-identical, an empty value removes it; TASK_STATUS.md never gains it.
// ---------------------------------------------------------------------------
{
  const withOutputDoc = (name) => {
    const root = makeRoot(name);
    const file = path.join(root, 'BACKLOG.md');
    fs.writeFileSync(file, read(root, 'BACKLOG.md').replace('- **Touches:** old/file.js\n', '- **Touches:** old/file.js\n- **Output doc:** docs/audits/old-findings.md\n'), 'utf8');
    return root;
  };
  const reportLine = (out) => out.split('\n').find((l) => l.includes('re-scoped "Onto OD"'));
  const taskText = (extra) => `title: Onto OD\nowner_role: developer\nverification_type: unit${extra}`;
  const OLD = '- **Output doc:** docs/audits/old-findings.md';

  // (3a) new path replaces the existing field and is listed as replaced.
  let root = withOutputDoc('t957-replace');
  let res = run(root, wrap(taskText('\noutput_doc: docs/audits/sample-findings.md')), ['--onto', 'T-5']);
  assert.strictEqual(res.status, 0, `T-957 (3a) FAIL: ${res.stdout}\n${res.stderr}`);
  let b5 = block(read(root, 'BACKLOG.md'), 'T-5');
  assert.strictEqual(count(b5, 'Output doc'), 1, `T-957 (3a) FAIL: exactly one Output doc field:\n${b5}`);
  assert.strictEqual(count(b5, '- **Output doc:** docs/audits/sample-findings.md'), 1, `T-957 (3a) FAIL: new path must be written:\n${b5}`);
  assert.ok(!b5.includes('old-findings'), 'T-957 (3a) FAIL: old path must be gone');
  assert.ok(reportLine(res.stdout).includes('Output doc'), `T-957 (3a) FAIL: Output doc must be listed as replaced: ${reportLine(res.stdout)}`);
  assert.ok(!read(root, 'TASK_STATUS.md').includes('Output doc'), 'T-957 (3a) FAIL: TASK_STATUS.md must never gain the field');
  console.log(`T-957 --onto new path replaces -> ${reportLine(res.stdout).trim()}`);

  // (3a') a task with no field gains it.
  root = makeRoot('t957-add');
  res = run(root, wrap(taskText('\noutput_doc: docs/audits/sample-findings.md')), ['--onto', 'T-5']);
  assert.strictEqual(res.status, 0, `T-957 (3a') FAIL: ${res.stdout}\n${res.stderr}`);
  b5 = block(read(root, 'BACKLOG.md'), 'T-5');
  assert.strictEqual(count(b5, '- **Output doc:** docs/audits/sample-findings.md'), 1, `T-957 (3a') FAIL: field must be added:\n${b5}`);
  assert.ok(!read(root, 'TASK_STATUS.md').includes('Output doc'), "T-957 (3a') FAIL: TASK_STATUS.md must never gain the field");

  // (3b) absent key leaves the field byte-identical and unlisted.
  root = withOutputDoc('t957-absent');
  const beforeBlock = block(read(root, 'BACKLOG.md'), 'T-5');
  res = run(root, wrap(taskText('')), ['--onto', 'T-5']);
  assert.strictEqual(res.status, 0, `T-957 (3b) FAIL: ${res.stdout}\n${res.stderr}`);
  b5 = block(read(root, 'BACKLOG.md'), 'T-5');
  assert.strictEqual(lib.extractBlockField(b5, 'Output doc'), 'docs/audits/old-findings.md', `T-957 (3b) FAIL: absent key must leave the field alone:\n${b5}`);
  assert.strictEqual(count(b5, OLD + '\n'), 1, 'T-957 (3b) FAIL: the existing line must remain byte-identical');
  assert.ok(beforeBlock.includes(OLD + '\n'), 'T-957 (3b) FAIL: fixture sanity');
  assert.ok(!reportLine(res.stdout).includes('Output doc'), `T-957 (3b) FAIL: must not be listed: ${reportLine(res.stdout)}`);

  // (3c) empty value removes the field and lists it.
  root = withOutputDoc('t957-empty');
  res = run(root, wrap(taskText('\noutput_doc:')), ['--onto', 'T-5']);
  assert.strictEqual(res.status, 0, `T-957 (3c) FAIL: ${res.stdout}\n${res.stderr}`);
  b5 = block(read(root, 'BACKLOG.md'), 'T-5');
  assert.ok(!b5.includes('Output doc'), `T-957 (3c) FAIL: empty value must remove the field:\n${b5}`);
  assert.ok(reportLine(res.stdout).includes('Output doc'), `T-957 (3c) FAIL: removal is listed among replaced fields: ${reportLine(res.stdout)}`);
  assert.ok(!read(root, 'TASK_STATUS.md').includes('Output doc'), 'T-957 (3c) FAIL: TASK_STATUS.md must never gain the field');
  assert.strictEqual(validatorStatus(root), 0, 'T-957 (3c) FAIL: validator healthy');

  // (3d) `new` entry under --onto registers the field too.
  root = makeRoot('t957-new');
  res = run(root, wrap(taskText('\noutput_doc: docs/audits/sample-findings.md')), ['--onto', 'new']);
  assert.strictEqual(res.status, 0, `T-957 (3d) FAIL: ${res.stdout}\n${res.stderr}`);
  assert.strictEqual(count(block(read(root, 'BACKLOG.md'), 'T-007'), '- **Output doc:** docs/audits/sample-findings.md'), 1, 'T-957 (3d) FAIL: new task registers the field');
  console.log('Test T-957 passed: output_doc under --onto (replace / add / absent / empty / new), TASK_STATUS.md never gains it');
}

// ---------------------------------------------------------------------------
// T-1022: depends_on resolves titles that hold commas (longest run of
// comma-separated fragments first) and an entry that resolves to nothing
// refuses the whole run before any write, in the plain path and under --onto.
// ---------------------------------------------------------------------------
{
  const mk = (title, dep) => `title: ${title}\nowner_role: developer\nverification_type: unit${dep === undefined ? '' : `\ndepends_on: ${dep}`}`;
  const dependsOf = (root, id) => lib.extractBlockField(block(read(root, 'BACKLOG.md'), id), 'Depends on');
  const ARTIFACTS = ['BACKLOG.md', 'TASK_STATUS.md', 'PROCESS_STATE.json'];

  // (1) a comma title inside a list resolves to ids, no title text left.
  {
    const root = makeRoot('t1022-1');
    const res = run(root, wrap(
      mk('Core rules, mask application'),
      mk('Plain second'),
      mk('Third', 'Core rules, mask application, Plain second'),
    ), []);
    assert.strictEqual(res.status, 0, `T-1022 (1) FAIL: ${res.stdout}\n${res.stderr}`);
    assert.strictEqual(dependsOf(root, 'T-009'), 'T-007, T-008', 'T-1022 (1) FAIL: Depends on must hold exactly the two assigned ids');
    assert.ok(!res.stderr.includes('written verbatim'), `T-1022 (1) FAIL: no verbatim warning expected:\n${res.stderr}`);
    // Order inside the list does not matter, and a leading plain title resolves as before.
    const root2 = makeRoot('t1022-1b');
    const res2 = run(root2, wrap(
      mk('Core rules, mask application'),
      mk('Plain second'),
      mk('Third', 'Plain second,Core rules,   mask application'),
    ), []);
    assert.strictEqual(res2.status, 0, `T-1022 (1b) FAIL: ${res2.stdout}\n${res2.stderr}`);
    assert.strictEqual(dependsOf(root2, 'T-009'), 'T-008, T-007', 'T-1022 (1b) FAIL: spacing around commas must not matter');
    console.log('Test T-1022 (1) passed: comma title inside a list -> "T-007, T-008"');
  }

  // Mixed ids and titles on one line, as real blocks write them.
  {
    const root = makeRoot('t1022-mixed');
    const res = run(root, wrap(
      mk('Core rules, mask application'),
      mk('Third', 'Core rules, mask application, T-1022, T-1025'),
      mk('Fourth', 'T-1022, Core rules, mask application'),
      mk('Fifth', 'T-4, Third, T-1025'),
    ), []);
    assert.strictEqual(res.status, 0, `T-1022 mixed FAIL: ${res.stdout}\n${res.stderr}`);
    assert.strictEqual(dependsOf(root, 'T-008'), 'T-007, T-1022, T-1025', 'T-1022 mixed FAIL: title then ids');
    assert.strictEqual(dependsOf(root, 'T-009'), 'T-1022, T-007', 'T-1022 mixed FAIL: id then comma title');
    assert.strictEqual(dependsOf(root, 'T-010'), 'T-4, T-008, T-1025', 'T-1022 mixed FAIL: id, title, id');
    console.log('Test T-1022 mixed passed: titles and ids on one line keep working');
  }

  // Longest run first: a title that starts another title, or equals a fragment of one.
  {
    const root = makeRoot('t1022-longest');
    const res = run(root, wrap(
      mk('Core rules'),
      mk('Core rules, mask application'),
      mk('Dependent', 'Core rules, mask application'),
      mk('Both', 'Core rules, mask application, Core rules'),
    ), []);
    assert.strictEqual(res.status, 0, `T-1022 longest FAIL: ${res.stdout}\n${res.stderr}`);
    assert.strictEqual(dependsOf(root, 'T-009'), 'T-008', 'T-1022 longest FAIL: a title that starts another title still resolves to the longer one');
    assert.strictEqual(dependsOf(root, 'T-010'), 'T-008, T-007', 'T-1022 longest FAIL: the longer title then the shorter one');
    const root2 = makeRoot('t1022-fragment');
    const res2 = run(root2, wrap(
      mk('Core rules, mask application'),
      mk('mask application'),
      mk('Fragment title', 'mask application'),
      mk('Full title', 'Core rules, mask application'),
    ), []);
    assert.strictEqual(res2.status, 0, `T-1022 fragment FAIL: ${res2.stdout}\n${res2.stderr}`);
    assert.strictEqual(dependsOf(root2, 'T-009'), 'T-008', 'T-1022 longest FAIL: a title equal to a fragment of another resolves on its own');
    assert.strictEqual(dependsOf(root2, 'T-010'), 'T-007', 'T-1022 longest FAIL: the full title is not split into its fragments');
    console.log('Test T-1022 longest passed: longest run first');
  }

  // (2) under --onto: id, new, id, id, new; the first block renames its task to a comma title.
  {
    const root = makeRoot('t1022-2');
    const res = run(root, wrap(
      mk('Renamed, with comma'),
      mk('Second new'),
      mk('Plain rescope'),
      mk('Fourth rescope', 'Renamed, with comma, Second new, Fifth new'),
      mk('Fifth new'),
    ), ['--onto', 'T-5,new,T-6,T-4,new']);
    assert.strictEqual(res.status, 0, `T-1022 (2) FAIL: ${res.stdout}\n${res.stderr}`);
    assert.strictEqual(dependsOf(root, 'T-4'), 'T-5, T-007, T-008', 'T-1022 (2) FAIL: exactly three ids');
    assert.ok(block(read(root, 'BACKLOG.md'), 'T-5').startsWith('### T-5 — Renamed, with comma\n'), 'T-1022 (2) FAIL: rename applied');
    console.log('Test T-1022 (2) passed: --onto id,new,id,id,new -> "T-5, T-007, T-008"');
  }

  // (3) refusals: no match, ambiguous, self, ambiguous reading; plain and onto; nothing written.
  {
    const cases = [
      ['no-match', [mk('Alpha'), mk('Beta', 'Gamma, Alpha')], 'depends_on "Gamma" matches no task id and no title in this block', 'task "Beta"'],
      ['no-match-sole', [mk('Alpha'), mk('Beta', 'Some other thing')], 'depends_on "Some other thing" matches no task id', 'task "Beta"'],
      ['ambiguous-title', [mk('Twin'), mk('twin'), mk('Beta', 'Twin')], 'depends_on "Twin" is ambiguous', 'task "Beta"'],
      ['self', [mk('Alpha'), mk('Beta, with comma', 'Alpha, Beta, with comma')], 'depends_on "Beta, with comma" names the task itself', 'task "Beta, with comma"'],
      ['ambiguous-reading', [mk('A'), mk('B'), mk('A, B'), mk('Dep', 'A, B')], 'depends_on "A, B" can be read as different sets of tasks', 'task "Dep"'],
    ];
    for (const [name, tasks, expected, taskPart] of cases) {
      for (const mode of ['plain', 'onto']) {
        const root = makeRoot(`t1022-3-${name}-${mode}`);
        const before = ARTIFACTS.map((f) => sha(path.join(root, f)));
        const args = mode === 'plain' ? [] : ['--onto', tasks.map((_, i) => (i === 0 ? 'T-5' : 'new')).join(',')];
        const res = run(root, wrap(...tasks), args);
        const label = `T-1022 (3) ${name}/${mode}`;
        assert.strictEqual(res.status, 1, `${label} FAIL: expected exit 1, got ${res.status}\n${res.stdout}\n${res.stderr}`);
        const lines = res.stderr.split('\n').filter((l) => l.includes('depends_on'));
        assert.strictEqual(lines.length, 1, `${label} FAIL: exactly one offending-entry line, got:\n${res.stderr}`);
        assert.ok(lines[0].includes(taskPart) && lines[0].includes(expected), `${label} FAIL: line must name the task and the text:\n${lines[0]}`);
        assert.ok(lines[0].includes('a task id (T-NNN)') && lines[0].includes('the exact title of another task in this block') && lines[0].includes('a placeholder bound by a task of this block') && lines[0].includes('em-dash'), `${label} FAIL: the four accepted forms must be named:\n${lines[0]}`);
        assert.ok(res.stderr.includes('nothing written'), `${label} FAIL: closing refusal line missing:\n${res.stderr}`);
        assert.deepStrictEqual(ARTIFACTS.map((f) => sha(path.join(root, f))), before, `${label} FAIL: BACKLOG.md, TASK_STATUS.md and PROCESS_STATE.json must be byte-identical`);
        assert.ok(!fs.existsSync(path.join(root, '.mavp')), `${label} FAIL: no context bundle may be written`);
      }
    }
    // One line per offending entry.
    const root = makeRoot('t1022-3-two-lines');
    const res = run(root, wrap(mk('Alpha'), mk('Beta', 'Nope one, Alpha, Nope two')), []);
    assert.strictEqual(res.status, 1);
    assert.strictEqual(res.stderr.split('\n').filter((l) => l.includes('depends_on')).length, 2, `T-1022 (3) FAIL: two offending entries, two lines:\n${res.stderr}`);
    console.log('Test T-1022 (3) passed: no match / ambiguous title / self / ambiguous reading refuse with exit 1, one line per entry, artifacts byte-identical (plain and --onto)');
  }

  // (4) ids, em-dashes and comma-free titles give the same lines as before.
  {
    const tasks = [{ title: 'First task title' }, { title: 'Second', depends_on: 'First task title' }, { title: 'Third', depends_on: 'T-123, first task title' },
      { title: 'Fourth', depends_on: '—' }, { title: 'Fifth', depends_on: '-' }, { title: 'Sixth', depends_on: 'T-9' }, { title: 'Seventh' }];
    const ids = tasks.map((_, i) => `T-90${i + 1}`);
    const out = apply.resolveDependsOnTitles(tasks, ids);
    assert.deepStrictEqual(out.refusals, [], 'T-1022 (4) FAIL: no refusal');
    assert.deepStrictEqual(out.tasks.map((t) => t.depends_on), [undefined, 'T-901', 'T-123, T-901', '—', '-', 'T-9', undefined], 'T-1022 (4) FAIL: Depends on values');
    console.log('Test T-1022 (4) passed: ids, em-dashes and comma-free titles resolve as before');
  }
}

// ---------------------------------------------------------------------------
// T-1083: repo resolution under --onto. A `new` entry follows the plain path; a
// re-scoped task with neither a block value nor --repo keeps a declared repo,
// else takes the only docs/REPO_MAP.md entry, else the run is refused. An empty
// repo value counts as absent.
// ---------------------------------------------------------------------------
{
  const mk = (title, extra) => `title: ${title}\nowner_role: developer\nverification_type: unit${extra || ''}`;
  const ARTIFACTS = ['BACKLOG.md', 'TASK_STATUS.md', 'PROCESS_STATE.json'];
  const TOUCHES = '- **Touches:** old/file.js\n';
  // `repoLines` are added to the fixture's T-5 block; `mapIds` become docs/REPO_MAP.md.
  const repoRoot = (name, repoLines, mapIds) => {
    const root = makeRoot('t1083-' + name);
    fs.writeFileSync(path.join(root, 'BACKLOG.md'), read(root, 'BACKLOG.md').replace(TOUCHES, TOUCHES + repoLines), 'utf8');
    if (mapIds) {
      fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(root, 'docs', 'REPO_MAP.md'), mapIds.map((id) => `## ${id}\n\n- **label:** ${id}\n`).join('\n'), 'utf8');
    }
    return root;
  };
  const reportLine = (out) => out.split('\n').find((l) => l.includes('re-scoped "Repo case"'));
  const repoLinesOf = (root, id) => block(read(root, 'BACKLOG.md'), id).split('\n').filter((l) => /^- \*\*Repos?:\*\*/.test(l));
  // The validator's own predicate: set the touched tasks in_progress and read its findings.
  const missingRepoFindings = (root, ids) => {
    for (const name of ['BACKLOG.md', 'TASK_STATUS.md']) {
      let doc = read(root, name);
      for (const id of ids) {
        const loc = lib.locateTaskBlock(doc, id);
        doc = doc.slice(0, loc.startIndex) + lib.setBlockField(loc.rawBlock, 'Status', 'in_progress') + doc.slice(loc.endIndex);
      }
      fs.writeFileSync(path.join(root, name), doc, 'utf8');
    }
    const res = spawnSync(process.execPath, [VALIDATOR, root, '--json'], { encoding: 'utf8' });
    const { findings } = JSON.parse(res.stdout).comparison;
    return findings.filter((f) => f.checkName === 'missing_repo_field' && ids.includes(f.taskId)).map((f) => f.taskId);
  };
  const applied = (name, root, text, args, ids) => {
    const res = run(root, text, args);
    assert.strictEqual(res.status, 0, `T-1083 ${name} FAIL: exit ${res.status}\n${res.stdout}\n${res.stderr}`);
    const lines = Object.fromEntries(ids.map((id) => [id, repoLinesOf(root, id)]));
    assert.deepStrictEqual(missingRepoFindings(root, ids), [], `T-1083 ${name} FAIL: missing_repo_field:\n${read(root, 'BACKLOG.md')}`);
    return { res, lines };
  };

  // A declared repo is left untouched and unlisted, although the map names another one.
  for (const [name, declared] of [['keep-single', '- **Repo:** kept-repo'], ['keep-plural', '- **Repos:** kept-a, kept-b']]) {
    for (const [variant, extra] of [['absent', ''], ['empty', '\nrepo:']]) {
      const root = repoRoot(`${name}-${variant}`, declared + '\n', ['mapped-repo']);
      const { res, lines } = applied(`${name}/${variant}`, root, wrapRaw(mk('Repo case', extra)), ['--onto', 'T-5'], ['T-5']);
      assert.deepStrictEqual(lines['T-5'], [declared], `T-1083 ${name}/${variant} FAIL: line must be left as it was`);
      assert.ok(!reportLine(res.stdout).split('replaced:')[1].includes('Repo'), `T-1083 ${name}/${variant} FAIL: Repo must not be listed: ${reportLine(res.stdout)}`);
      assert.ok(!res.stdout.includes('mapped-repo'), `T-1083 ${name}/${variant} FAIL: no default line`);
    }
    // No map at all: the declared repo is still enough.
    const root = repoRoot(`${name}-no-map`, declared + '\n');
    const { lines } = applied(`${name}/no-map`, root, wrapRaw(mk('Repo case', '\nrepo:')), ['--onto', 'T-5'], ['T-5']);
    assert.deepStrictEqual(lines['T-5'], [declared], `T-1083 ${name}/no-map FAIL: an empty repo value must not remove the line`);
  }
  console.log('T-1083 --onto passed: a declared Repo/Repos is left untouched and unlisted (absent and empty repo value)');

  // A block value or --repo is written over a declared repo, as before.
  {
    let root = repoRoot('block-value', '- **Repo:** kept-repo\n', ['mapped-repo']);
    let out = applied('block-value', root, wrapRaw(mk('Repo case', '\nrepo: block-repo')), ['--onto', 'T-5'], ['T-5']);
    assert.deepStrictEqual(out.lines['T-5'], ['- **Repo:** block-repo']);
    assert.ok(reportLine(out.res.stdout).endsWith(', Repo'), `T-1083 block-value FAIL: ${reportLine(out.res.stdout)}`);
    for (const [name, extra] of [['batch-value', ''], ['batch-empty-key', '\nrepo:']]) {
      root = repoRoot(name, '- **Repo:** kept-repo\n', ['mapped-repo']);
      out = applied(name, root, wrapRaw(mk('Repo case', extra)), ['--onto', 'T-5', '--repo', 'batch-repo'], ['T-5']);
      assert.deepStrictEqual(out.lines['T-5'], ['- **Repo:** batch-repo'], `T-1083 ${name} FAIL`);
      assert.ok(reportLine(out.res.stdout).endsWith(', Repo'), `T-1083 ${name} FAIL: ${reportLine(out.res.stdout)}`);
    }
    console.log('T-1083 --onto passed: a block value or --repo is written and listed');
  }

  // No declared value (none, empty line, template placeholder): the map default is written and listed.
  const UNDECLARED = [['none', ''], ['empty-line', '- **Repo:**\n'], ['placeholder', '- **Repo:** [repo-name]\n'], ['placeholder-plural', '- **Repos:** [repo-a, repo-b]\n']];
  for (const [name, declared] of UNDECLARED) {
    const root = repoRoot(`default-${name}`, declared, ['mapped-repo']);
    const { res, lines } = applied(`default-${name}`, root, wrapRaw(mk('Repo case'), mk('Fresh case')), ['--onto', 'T-5,new'], ['T-5', 'T-007']);
    assert.deepStrictEqual(lines['T-5'], ['- **Repo:** mapped-repo'], `T-1083 default-${name} FAIL: re-scoped task`);
    assert.deepStrictEqual(lines['T-007'], ['- **Repo:** mapped-repo'], `T-1083 default-${name} FAIL: new task`);
    assert.ok(reportLine(res.stdout).endsWith(', Repo'), `T-1083 default-${name} FAIL: Repo must be listed: ${reportLine(res.stdout)}`);
    assert.ok(res.stdout.split('\n').includes('apply-decomposition: Repo "mapped-repo" taken from docs/REPO_MAP.md (its only entry) for 2 task(s): "Repo case", "Fresh case"'), `T-1083 default-${name} FAIL: default line:\n${res.stdout}`);
  }
  console.log('T-1083 --onto passed: with no declared repo the single map entry is written and listed');

  // No default available: refused, nothing written.
  {
    const cases = [
      ...UNDECLARED.map(([name, declared]) => [`rescope-${name}`, declared, null, [mk('Repo case')], 'T-5', 'Repo case']),
      ['rescope-empty-key', '', null, [mk('Repo case', '\nrepo:')], 'T-5', 'Repo case'],
      ['rescope-two-entry-map', '', ['repo-a', 'repo-b'], [mk('Repo case')], 'T-5', 'Repo case'],
      ['new-entry', '- **Repo:** kept-repo\n', null, [mk('Repo case'), mk('Fresh case')], 'T-5,new', 'Fresh case'],
    ];
    for (const [name, declared, mapIds, tasks, onto, refused] of cases) {
      const root = repoRoot(`refuse-${name}`, declared, mapIds);
      const before = ARTIFACTS.map((f) => sha(path.join(root, f)));
      const res = run(root, wrapRaw(...tasks), ['--onto', onto]);
      assert.strictEqual(res.status, 1, `T-1083 refuse-${name} FAIL: expected exit 1, got ${res.status}\n${res.stdout}\n${res.stderr}`);
      const noRepo = res.stderr.split('\n').filter((l) => l.includes('no repo'));
      assert.deepStrictEqual(noRepo, [`apply-decomposition: task "${refused}" — no repo; give one with a "repo:" key in the block, --repo <name> for the whole batch, or a docs/REPO_MAP.md with exactly one entry`], `T-1083 refuse-${name} FAIL:\n${res.stderr}`);
      assert.ok(res.stderr.includes('apply-decomposition: --onto refused — nothing written.'), `T-1083 refuse-${name} FAIL:\n${res.stderr}`);
      assert.deepStrictEqual(ARTIFACTS.map((f) => sha(path.join(root, f))), before, `T-1083 refuse-${name} FAIL: artifacts must be byte-identical`);
      assert.ok(!fs.existsSync(path.join(root, '.mavp')), `T-1083 refuse-${name} FAIL: no context bundle may be written`);
    }
    console.log('T-1083 --onto passed: no repo anywhere refuses the run with nothing written');
  }

  // A bracket-wrapped placeholder in the block or in --repo counts as absent.
  {
    const ph = '\nrepo: [repo-name]';
    // It does not overwrite a declared repo.
    for (const [name, extra, args] of [['block', ph, []], ['batch', '', ['--repo', '[repo-name]']]]) {
      const root = repoRoot(`ph-keep-${name}`, '- **Repo:** kept-repo\n', ['mapped-repo']);
      const { res, lines } = applied(`ph-keep-${name}`, root, wrapRaw(mk('Repo case', extra)), ['--onto', 'T-5', ...args], ['T-5']);
      assert.deepStrictEqual(lines['T-5'], ['- **Repo:** kept-repo'], `T-1083 ph-keep-${name} FAIL: declared repo must stay`);
      assert.ok(!reportLine(res.stdout).split('replaced:')[1].includes('Repo'), `T-1083 ph-keep-${name} FAIL: ${reportLine(res.stdout)}`);
    }
    // With no declared repo the map default applies, to a re-scoped and a new entry.
    for (const [name, extra, args] of [['block', ph, []], ['batch', '', ['--repo', '[repo-name]']]]) {
      const root = repoRoot(`ph-default-${name}`, '', ['mapped-repo']);
      const { lines } = applied(`ph-default-${name}`, root, wrapRaw(mk('Repo case', extra), mk('Fresh case', extra)), ['--onto', 'T-5,new', ...args], ['T-5', 'T-007']);
      assert.deepStrictEqual(lines['T-5'], ['- **Repo:** mapped-repo'], `T-1083 ph-default-${name} FAIL: re-scoped task`);
      assert.deepStrictEqual(lines['T-007'], ['- **Repo:** mapped-repo'], `T-1083 ph-default-${name} FAIL: new task`);
    }
    // Without a map the run is refused, nothing written.
    for (const [name, extra, args, onto] of [['block-rescope', ph, [], 'T-5'], ['batch-rescope', '', ['--repo', '[repo-name]'], 'T-5'], ['block-new', ph, [], 'new']]) {
      const root = repoRoot(`ph-refuse-${name}`, '');
      const before = ARTIFACTS.map((f) => sha(path.join(root, f)));
      const res = run(root, wrapRaw(mk('Repo case', extra)), ['--onto', onto, ...args]);
      assert.strictEqual(res.status, 1, `T-1083 ph-refuse-${name} FAIL: expected exit 1, got ${res.status}\n${res.stdout}\n${res.stderr}`);
      assert.ok(res.stderr.includes('task "Repo case" — no repo'), `T-1083 ph-refuse-${name} FAIL:\n${res.stderr}`);
      assert.deepStrictEqual(ARTIFACTS.map((f) => sha(path.join(root, f))), before, `T-1083 ph-refuse-${name} FAIL: artifacts must be byte-identical`);
      assert.ok(!fs.existsSync(path.join(root, '.mavp')), `T-1083 ph-refuse-${name} FAIL: no context bundle may be written`);
    }
    console.log('T-1083 --onto passed: a placeholder repo value counts as absent');
  }
}

// ---------------------------------------------------------------------------
// T-1110: under --onto a re-scoped task cannot depend on itself, only a `new`
// entry is a registration, and the re-scoped tasks are left out of the
// title comparison.
// ---------------------------------------------------------------------------
{
  const mk = (title, extra = '') => `title: ${title}\nowner_role: developer\nverification_type: unit${extra}`;
  const ARTIFACTS = ['BACKLOG.md', 'TASK_STATUS.md', 'PROCESS_STATE.json'];
  const own = (stderr) => stderr.split('\n').filter((l) => l.startsWith('apply-decomposition:'));
  const refused = (name, tasks, args, expected) => {
    const root = makeRoot(`t1110-${name}`);
    const before = ARTIFACTS.map((f) => sha(path.join(root, f)));
    const res = run(root, wrap(...tasks), args);
    assert.strictEqual(res.status, 1, `T-1110 ${name} FAIL: expected exit 1, got ${res.status}\n${res.stdout}\n${res.stderr}`);
    assert.deepStrictEqual(own(res.stderr), [...expected, 'apply-decomposition: --onto refused — nothing written.'], `T-1110 ${name} FAIL:\n${res.stderr}`);
    assert.deepStrictEqual(ARTIFACTS.map((f) => sha(path.join(root, f))), before, `T-1110 ${name} FAIL: artifacts must be byte-identical`);
    assert.ok(!fs.existsSync(path.join(root, '.mavp')), `T-1110 ${name} FAIL: no context bundle may be written`);
  };
  const FORMS = 'a task id (T-NNN), the exact title of another task in this block, a placeholder bound by a task of this block (T-new-<digits>), or an em-dash (—)';

  for (const [name, extra, quoted] of [['id', '\ndepends_on: T-5', 'T-5'], ['padded-id', '\ndepends_on: T-4, T-005', 'T-005'], ['placeholder', '\nref: T-new-1\ndepends_on: T-new-1', 'T-new-1']]) {
    refused(`self-${name}`, [mk('Re-scoped', extra)], ['--onto', 'T-5'], [
      `apply-decomposition: task "Re-scoped" — depends_on "${quoted}" names the task itself; use ${FORMS}`,
    ]);
  }
  // A shared title: a re-scoped task is named by its registered id, a new one by
  // its place in the block.
  for (const [name, onto, who] of [['one-registered', 'T-5,new,new', 'T-5 and task 2 of this block'], ['none-registered', 'new,new,T-5', 'tasks 1 and 2 of this block']]) {
    refused(`shared-${name}`, [mk('Twin'), mk('Twin'), mk('Dep', '\ndepends_on: Twin')], ['--onto', onto], [
      `apply-decomposition: task "Dep" — depends_on "Twin" is ambiguous (title shared by ${who}); use ${FORMS}`,
    ]);
  }
  refused('title-new', [mk('Old title'), mk('after TASK')], ['--onto', 'T-5,new'], [
    'apply-decomposition: task "after TASK" — the title is that of open task T-6 (planned) "After task"; --onto changes that task, and a task that is meant as new needs a title of its own',
  ]);

  // A `new` entry may take the title the re-scoped task had, a re-scoped task may
  // take the title of another open task, and its ref id is ignored.
  for (const [name, tasks] of [
    ['left-out', [mk('Renamed away'), mk('Old title')]],
    ['rescoped-title', [mk('After task', '\nref: T-6'), mk('Something fresh')]],
  ]) {
    const root = makeRoot(`t1110-${name}`);
    const res = run(root, wrap(...tasks), ['--onto', 'T-5,new']);
    assert.strictEqual(res.status, 0, `T-1110 ${name} FAIL: exit ${res.status}\n${res.stdout}\n${res.stderr}`);
    assert.strictEqual(lib.locateTaskBlock(read(root, 'BACKLOG.md'), 'T-007').count, 1, `T-1110 ${name} FAIL: new task registered`);
  }
  console.log('T-1110 --onto passed: self-dependency and a new entry with an open title refused; re-scoped tasks left out');
}

console.log('apply-decomposition --onto: all tests passed');
