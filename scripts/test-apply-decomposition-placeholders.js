'use strict';
// T-1101 — `--apply-decomposition` maps `ref: T-new-<digits>` placeholders to
// the registered ids, in the block and in the source file.
//
// Covers the acceptance criteria: known inputs A, B and C, every refusal (in
// the plain path and under --onto, with the whole fixture root byte-identical),
// whole-token matching, the placeholder fed to each depends_on case, stdin, and
// the control run with no ref and no placeholder.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');

const lib = require('./mavp-operator-lib.js');
const apply = require('./mavp-operator-apply-decomposition.js');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't1101-placeholders-'));
const CLI = path.join(__dirname, 'mavp-operator-apply-decomposition.js');
const VALIDATOR = path.join(__dirname, 'mavp-validator.js');

const read = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');
const block = (doc, id) => lib.locateTaskBlock(doc, id).rawBlock;
const field = (root, id, name) => lib.extractBlockField(block(read(root, 'BACKLOG.md'), id), name);
const validatorStatus = (root) => spawnSync(process.execPath, [VALIDATOR, root], { encoding: 'utf8' }).status;
const ANY_PLACEHOLDER = /T-new-\d/;

// A fixture root whose tasks T-004..T-<last> exist, so the next free id is T-<last+1>.
function makeRoot(name, last = 4) {
  const root = path.join(TMP_DIR, name);
  fs.mkdirSync(root, { recursive: true });
  const ids = [];
  for (let n = 4; n <= last; n++) ids.push(`T-00${n}`);
  const backlog = ids.map((id) => `### ${id} — Existing ${id}\n- **Status:** planned\n- **Owner role:** developer\n- **Repo:** fixture-repo\n- **Verification type:** artifact\n- **Origin:** manual\n\n**Problem:** Existing.\n`);
  const status = ids.map((id) => `### ${id} — Existing ${id}\n- **Status:** planned\n- **Owner role:** developer\n- **Verification type:** artifact\n- **Last verified by:** —\n- **Evidence:** —\n`);
  fs.writeFileSync(path.join(root, 'BACKLOG.md'), `# Backlog\n\n## Active Wave\n\n${backlog.join('\n')}`, 'utf8');
  fs.writeFileSync(path.join(root, 'TASK_STATUS.md'), `# Task Status\n\n## Active tasks\n\n${status.join('\n')}`, 'utf8');
  fs.writeFileSync(path.join(root, 'PROCESS_STATE.json'), JSON.stringify({
    initiative: 'fixture', stage: 'execution', wave: 1, wave_status: 'execution', active_slices: [],
    next_action: 'noop', blocker: null, stage_owner: 'main_agent', last_task_id: last, last_updated: '2026-01-01',
  }, null, 2) + '\n', 'utf8');
  return root;
}

const wrap = (...tasks) => `<!-- mavp-decomposition-start -->\n${tasks.join('\n---\n')}\n<!-- mavp-decomposition-end -->`;
const task = (title, extra = {}) => [
  `title: ${title}`, 'owner_role: developer', 'verification_type: artifact',
  ...Object.entries(extra).map(([k, v]) => `${k}: ${v}`),
].join('\n');

function exec(root, args, input) {
  return spawnSync(process.execPath, [CLI, ...args, '--repo', 'fixture-repo'], {
    cwd: root,
    input: input === undefined ? '' : input,
    encoding: 'utf8',
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: root, MAVERICKS_SCRIPTS: __dirname },
  });
}

const gateFile = (root) => path.join(root, 'gate.md');
function run(root, content, args = []) {
  fs.writeFileSync(gateFile(root), content);
  return exec(root, [gateFile(root), ...args]);
}
const ok = (res, label) => assert.strictEqual(res.status, 0, `${label} FAIL: exit ${res.status}\n${res.stdout}\n${res.stderr}`);
// Lines the command itself prefixes; the identity header and ANSI lines are not among them.
const ownLines = (stdout) => stdout.split('\n').filter((l) => l.startsWith('apply-decomposition:') || l.includes('rewritten'));
const mappingLines = (stdout) => stdout.split('\n').filter((l) => /^apply-decomposition: T-new-\d+ -> /.test(l));

/** Every file under a root with its bytes, so "nothing changed" covers bundles and the input too. */
function snapshot(root) {
  const out = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else out[path.relative(root, p)] = fs.readFileSync(p).toString('base64');
    }
  };
  walk(root);
  return out;
}

// The gate document of known inputs A and B: prose, a dependency graph and a
// block. It holds CRLF, non-ASCII text, two bytes that are not UTF-8 and no
// final newline, so a rewrite that re-encodes anything is caught.
function gateDocument(a, b, c) {
  return Buffer.concat([
    Buffer.from(`# Gate\n\nProse: ${a} lands first, then ${b}; notes in docs/gates/${c}_notes.md.\r\nКириллица — ${a}.\n\n\`\`\`\n${a} -> ${b} -> ${c}\n\`\`\`\n\nRaw bytes: `),
    Buffer.from([0xff, 0xfe]),
    Buffer.from(`\n\n${wrap(
      task('First step', { ref: a }),
      task('Second step', { ref: b }),
      task('Third step', { ref: c, depends_on: a, problem: `Needs ${b} before it.` }),
    )}\n\nCorrection: ${c} replaces the draft of ${a}.`),
  ]);
}

function assertKnownInput(label, root, res, ids) {
  ok(res, label);
  const [a, b, c] = ids;
  const backlog = read(root, 'BACKLOG.md');
  const status = read(root, 'TASK_STATUS.md');
  assert.ok(block(backlog, c).includes(`**Problem:** Needs ${b} before it.`), `${label} FAIL: the Problem of ${c} must name ${b}:\n${block(backlog, c)}`);
  assert.strictEqual(field(root, c, 'Depends on'), a, `${label} FAIL: Depends on`);
  [['First step', a], ['Second step', b], ['Third step', c]].forEach(([title, id]) => {
    assert.ok(block(backlog, id).startsWith(`### ${id} — ${title}\n`), `${label} FAIL: ${id} must be "${title}"`);
    assert.ok(block(status, id).startsWith(`### ${id} — ${title}\n`), `${label} FAIL: TASK_STATUS ${id}`);
  });
  assert.ok(!ANY_PLACEHOLDER.test(backlog) && !ANY_PLACEHOLDER.test(status), `${label} FAIL: a placeholder reached a state file`);
  assert.deepStrictEqual(mappingLines(res.stdout), [
    `apply-decomposition: T-new-1 -> ${a} "First step"`,
    `apply-decomposition: T-new-2 -> ${b} "Second step"`,
    `apply-decomposition: T-new-3 -> ${c} "Third step"`,
  ], `${label} FAIL: one mapping line per ref:\n${res.stdout}`);
  assert.ok(fs.readFileSync(gateFile(root)).equals(gateDocument(a, b, c)), `${label} FAIL: the file must differ in the placeholders only:\n${read(root, 'gate.md')}`);
  assert.ok(!res.stdout.includes('read from stdin'), `${label} FAIL: no stdin line for a FILE run`);
  assert.strictEqual(validatorStatus(root), 0, `${label} FAIL: validator`);
}

// (1) known input A, plain path, next free id T-005.
{
  const root = makeRoot('a');
  const res = run(root, gateDocument('T-new-1', 'T-new-2', 'T-new-3'));
  assertKnownInput('(A)', root, res, ['T-005', 'T-006', 'T-007']);
  assert.strictEqual(JSON.parse(read(root, 'PROCESS_STATE.json')).last_task_id, 7);
  assert.ok(!ANY_PLACEHOLDER.test(read(root, path.join('.mavp', 'context', 'T-007.md'))), '(A) FAIL: placeholder in the context bundle');
  console.log('Known input A passed: T-005..T-007, fields and file mapped, every other byte kept');
}

// (2) known input B: the same file after another task took T-005.
{
  const root = makeRoot('b', 5);
  const res = run(root, gateDocument('T-new-1', 'T-new-2', 'T-new-3'));
  assertKnownInput('(B)', root, res, ['T-006', 'T-007', 'T-008']);
  console.log('Known input B passed: T-005 taken, T-006..T-008 registered and written into the file');
}

// (3) known input C: --onto with an existing id and new.
{
  const root = makeRoot('c');
  const doc = (old, fresh) => `Graph: ${fresh} -> ${old}\n\n${wrap(
    task('Rescoped task', { ref: old, depends_on: fresh }),
    task('Fresh task', { ref: fresh, problem: `Feeds ${old}.` }),
  )}\n`;
  const res = run(root, doc('T-new-2', 'T-new-1'), ['--onto', 'T-004,new']);
  ok(res, '(C)');
  assert.strictEqual(field(root, 'T-004', 'Depends on'), 'T-005', '(C) FAIL: re-scoped Depends on holds the new id');
  assert.ok(block(read(root, 'BACKLOG.md'), 'T-005').includes('**Problem:** Feeds T-004.'), '(C) FAIL: a ref on a re-scoped task binds its existing id');
  assert.strictEqual(read(root, 'gate.md'), doc('T-004', 'T-005'), '(C) FAIL: file rewritten');
  assert.deepStrictEqual(mappingLines(res.stdout), [
    'apply-decomposition: T-new-2 -> T-004 "Rescoped task"',
    'apply-decomposition: T-new-1 -> T-005 "Fresh task"',
  ], `(C) FAIL:\n${res.stdout}`);
  assert.ok(!ANY_PLACEHOLDER.test(read(root, 'BACKLOG.md') + read(root, 'TASK_STATUS.md')), '(C) FAIL: placeholder in a state file');
  assert.strictEqual(validatorStatus(root), 0, '(C) FAIL: validator');
  console.log('Known input C passed: --onto T-004,new, Depends on T-005, file rewritten');
}

// (4) refusals: exit 1, one stderr line naming the token, nothing changed.
{
  const refuse = (name, tasks, { token, expected, prose = '', modes = ['plain', 'onto'], prepare }) => {
    for (const mode of modes) {
      const label = `(4) ${name}/${mode}`;
      const root = makeRoot(`r-${name}-${mode}`);
      fs.mkdirSync(path.join(root, '.mavp', 'context'), { recursive: true });
      fs.writeFileSync(path.join(root, '.mavp', 'context', 'T-004.md'), 'old bundle\n');
      fs.writeFileSync(gateFile(root), `${prose}\n${wrap(...tasks)}\n`);
      if (prepare) prepare(gateFile(root));
      const before = snapshot(root);
      const onto = mode === 'onto' ? ['--onto', tasks.map((_, i) => (i === 0 ? 'T-004' : 'new')).join(',')] : [];
      const res = exec(root, [gateFile(root), ...onto]);
      assert.strictEqual(res.status, 1, `${label} FAIL: expected exit 1, got ${res.status}\n${res.stdout}\n${res.stderr}`);
      const lines = res.stderr.split('\n').filter((l) => l.includes(token));
      assert.strictEqual(lines.length, 1, `${label} FAIL: exactly one stderr line names "${token}":\n${res.stderr}`);
      for (const part of expected) assert.ok(lines[0].includes(part), `${label} FAIL: "${part}" missing:\n${lines[0]}`);
      assert.ok(res.stderr.includes('nothing written'), `${label} FAIL: closing line:\n${res.stderr}`);
      assert.deepStrictEqual(snapshot(root), before, `${label} FAIL: state files, bundles and input must be byte-identical`);
    }
  };

  refuse('unbound-prose', [task('Alpha', { ref: 'T-new-1' }), task('Beta')], {
    prose: 'After T-new-9 lands.', token: 'T-new-9', expected: ['placeholder "T-new-9" is bound by no task'],
  });
  refuse('unbound-field', [task('Alpha', { problem: 'Waits for T-new-9, again T-new-9.' })], {
    token: 'T-new-9', expected: ['placeholder "T-new-9" is bound by no task'],
  });
  const FOUR_FORMS = ['a task id (T-NNN)', 'the exact title of another task in this block', 'a placeholder bound by a task of this block', 'em-dash'];
  refuse('unbound-depends-on', [task('Alpha'), task('Beta', { depends_on: 'Alpha, T-new-9' })], {
    token: 'T-new-9', expected: ['task "Beta"', 'depends_on "T-new-9"', ...FOUR_FORMS],
  });
  refuse('title-does-not-bind', [task('T-new-9'), task('Beta', { depends_on: 'T-new-9' })], {
    token: 'T-new-9', expected: ['task "Beta"', 'depends_on "T-new-9"', ...FOUR_FORMS],
  });
  refuse('same-ref-twice', [task('Alpha', { ref: 'T-new-1' }), task('Beta', { ref: 'T-new-1' })], {
    token: 'T-new-1', expected: ['ref "T-new-1" is carried by 2 tasks', '"Alpha", "Beta"'],
  });
  refuse('bad-ref', [task('Alpha', { ref: 'first' })], {
    token: '"first"', expected: ['task "Alpha"', 'neither a placeholder', 'nor a task id'],
  });
  refuse('bad-ref-holding-a-placeholder', [task('Alpha', { ref: 'T-new-1, T-new-1' })], {
    token: 'T-new-1', expected: ['neither a placeholder'],
  });
  refuse('ref-on-skipped-task', [task('Alpha'), 'title: No owner\nverification_type: artifact\nref: T-new-4'], {
    token: 'T-new-4', expected: ['bound by no task', 'skipped'], modes: ['plain'],
  });
  if (process.getuid && process.getuid() === 0) {
    console.log('[' + 'SKIP] unwritable input file: running as root, file modes do not refuse a write');
  } else {
    refuse('unwritable', [task('Alpha', { ref: 'T-new-1' }), task('Beta', { depends_on: 'T-new-1' })], {
      token: 'T-new-1', expected: ['gate.md', 'cannot be written'], prepare: (file) => fs.chmodSync(file, 0o444),
    });
    // A read-only file with no placeholder is never rewritten, so it applies.
    const root = makeRoot('r-read-only-no-placeholder');
    fs.writeFileSync(gateFile(root), wrap(task('Alpha')));
    fs.chmodSync(gateFile(root), 0o444);
    ok(exec(root, [gateFile(root)]), '(4) read-only without a placeholder');
  }
  console.log('Refusal tests passed: unbound, duplicate, bad value and unwritable file, nothing changed');

  // A ref holding a task id no file holds is ignored, even shared by two tasks
  // (an id that is registered refuses, T-1110 below).
  const root = makeRoot('id-ref');
  const doc = `${wrap(task('Alpha', { ref: 'T-900' }), task('Beta', { ref: 'T-900' }))}\n`;
  const res = run(root, doc);
  ok(res, '(4) id ref');
  assert.strictEqual(mappingLines(res.stdout).length, 0, '(4) id ref FAIL: no mapping line');
  assert.strictEqual(read(root, 'gate.md'), doc, '(4) id ref FAIL: file untouched');
  assert.strictEqual(lib.locateTaskBlock(read(root, 'BACKLOG.md'), 'T-006').count, 1, '(4) id ref FAIL: both registered');
  console.log('Id ref passed: ignored, file untouched');
}

// (5) a placeholder is a whole token.
{
  const map = new Map([['T-new-1', 'T-100']]);
  assert.strictEqual(apply.replacePlaceholders('T-new-1 T-new-12 T-new-1a XT-new-1 (T-new-1).', map),
    'T-100 T-new-12 T-new-1a XT-new-1 (T-100).', '(5) FAIL: whole-token replacement');
  assert.deepStrictEqual(apply.findPlaceholders('T-new-12, T-new-1, T-new-12, T-new-x'), ['T-new-12', 'T-new-1']);

  const root = makeRoot('token');
  const doc = (one, twelve) => `${one}, ${twelve}.\n\n${wrap(
    task('One', { ref: one }),
    task('Twelve', { ref: twelve, depends_on: one }),
    task('Both', { depends_on: `${twelve}, ${one}`, problem: `${twelve} then ${one}.` }),
  )}\n`;
  ok(run(root, doc('T-new-1', 'T-new-12')), '(5)');
  assert.strictEqual(field(root, 'T-007', 'Depends on'), 'T-006, T-005', '(5) FAIL: task 12 is not task 1 plus a digit');
  assert.ok(block(read(root, 'BACKLOG.md'), 'T-007').includes('**Problem:** T-006 then T-005.'), '(5) FAIL: Problem');
  assert.strictEqual(read(root, 'gate.md'), doc('T-005', 'T-006'), '(5) FAIL: file');

  const root2 = makeRoot('token-unbound');
  const res = run(root2, `${wrap(task('One', { ref: 'T-new-1', problem: 'Then T-new-12.' }))}\n`);
  assert.strictEqual(res.status, 1, '(5) FAIL: binding task 1 does not bind task 12');
  assert.ok(res.stderr.includes('placeholder "T-new-12" is bound by no task'), res.stderr);
  console.log('Whole-token test passed: the token for task 1 is not matched inside the token for task 12');
}

// (6) the placeholder in depends_on, beside each form read before.
{
  const root = makeRoot('depends');
  ok(run(root, `${wrap(
    task('Base', { ref: 'T-new-1' }),
    task('Core rules, mask application'),
    task('Alone', { depends_on: 'T-new-1' }),
    task('Mixed', { depends_on: 'T-004, Core rules, mask application, T-new-1' }),
    task('None', { depends_on: '—' }),
    task('Follows T-new-1', {}),
    task('By substituted title', { depends_on: 'Follows T-new-1' }),
  )}\n`), '(6)');
  assert.strictEqual(field(root, 'T-007', 'Depends on'), 'T-005', '(6) FAIL: bound placeholder');
  assert.strictEqual(field(root, 'T-008', 'Depends on'), 'T-004, T-006, T-005', '(6) FAIL: mixed list');
  assert.strictEqual(field(root, 'T-009', 'Depends on'), null, '(6) FAIL: em-dash writes no line');
  assert.ok(block(read(root, 'BACKLOG.md'), 'T-010').startsWith('### T-010 — Follows T-005\n'), '(6) FAIL: title substituted');
  assert.strictEqual(field(root, 'T-011', 'Depends on'), 'T-010', '(6) FAIL: a title holding a placeholder still resolves');
  console.log('depends_on test passed: bound placeholder written as the id (unbound and title-only cases refused above)');
}

// (7) stdin: mapping lines plus one line saying nothing was rewritten.
{
  const root = makeRoot('piped');
  const res = exec(root, [], `T-new-1 first.\n${wrap(task('Alpha', { ref: 'T-new-1' }))}\n`);
  ok(res, '(7)');
  assert.deepStrictEqual(mappingLines(res.stdout), ['apply-decomposition: T-new-1 -> T-005 "Alpha"'], `(7) FAIL:\n${res.stdout}`);
  assert.deepStrictEqual(ownLines(res.stdout), [
    'apply-decomposition: T-new-1 -> T-005 "Alpha"',
    'apply-decomposition: the text was read from stdin and not rewritten.',
  ], `(7) FAIL:\n${res.stdout}`);
  console.log('stdin test passed: mapping lines and the not-rewritten line');
}

// (8) control: no ref key and no placeholder prints nothing new and leaves the file alone.
{
  const doc = `Prose.\n${wrap(task('Alpha'), task('Beta', { depends_on: 'Alpha' }))}\n`;
  const root = makeRoot('control');
  const res = run(root, doc);
  ok(res, '(8)');
  assert.deepStrictEqual(ownLines(res.stdout), [], `(8) FAIL: no new output line:\n${res.stdout}`);
  assert.strictEqual(read(root, 'gate.md'), doc, '(8) FAIL: file untouched');
  const root2 = makeRoot('control-piped');
  const res2 = exec(root2, [], doc);
  ok(res2, '(8) stdin');
  assert.deepStrictEqual(ownLines(res2.stdout), [], `(8) FAIL: no new output line from stdin:\n${res2.stdout}`);
  console.log('Control test passed: no ref, no placeholder, no new output');
}

// ---------------------------------------------------------------------------
// T-1110: a task already registered, a task that depends on itself, CRLF.
// Every check runs and reports on its own; the file fails at the end.
// ---------------------------------------------------------------------------
const failures = [];
function check(name, fn) {
  try {
    fn();
    console.log(`T-1110 ${name}: passed`);
  } catch (err) {
    failures.push(name);
    console.error(`T-1110 ${name}: FAILED: ${err.message}`);
  }
}

const headings = (root) => read(root, 'BACKLOG.md').split('\n').filter((l) => /^### T-\d+/.test(l));
const refusalLines = (stderr) => stderr.split('\n').filter((l) => l.startsWith('apply-decomposition:'));
const toCrlf = (buf) => Buffer.from(buf.toString('latin1').replace(/\r?\n/g, '\r\n'), 'latin1');
const FORMS = 'a task id (T-NNN), the exact title of another task in this block, a placeholder bound by a task of this block (T-new-<digits>), or an em-dash (—)';
const REF_ADVICE = 'apply-decomposition: --onto changes a registered task; a task that is meant as new needs its ref line removed or written as a placeholder (T-new-<digits>)';
const refLine = (title, id, registered) => `apply-decomposition: task "${title}" — ref ${id} is already registered as "${registered}"`;
const PLAIN_CLOSE = 'apply-decomposition: batch refused — nothing written.';

/** Exit 1, exactly these stderr lines, every file of the root byte-identical. */
function refused(root, args, expected, input) {
  const before = snapshot(root);
  const res = exec(root, args, input);
  assert.strictEqual(res.status, 1, `expected exit 1, got ${res.status}; BACKLOG.md holds ${headings(root).length} tasks:\n${headings(root).join('\n')}\n${res.stderr}`);
  assert.deepStrictEqual(refusalLines(res.stderr), expected, `stderr lines:\n${res.stderr}`);
  assert.deepStrictEqual(snapshot(root), before, 'state files, bundles and input must be byte-identical');
  return res;
}

check('second application of a placeholder file is refused', () => {
  const root = makeRoot('t1110-twice');
  ok(run(root, gateDocument('T-new-1', 'T-new-2', 'T-new-3')), 'first application');
  refused(root, [gateFile(root)], [
    refLine('First step', 'T-005', 'First step'),
    refLine('Second step', 'T-006', 'Second step'),
    refLine('Third step', 'T-007', 'Third step'),
    REF_ADVICE,
    PLAIN_CLOSE,
  ]);
});

check('a task that depends on its own placeholder is refused', () => {
  const root = makeRoot('t1110-self');
  fs.writeFileSync(gateFile(root), `${wrap(task('Solo', { ref: 'T-new-1', depends_on: 'T-new-1' }))}\n`);
  refused(root, [gateFile(root)], [
    `apply-decomposition: task "Solo" — depends_on "T-new-1" names the task itself; use ${FORMS}`,
    PLAIN_CLOSE,
  ]);
});

check('a CRLF block is split into its tasks', () => {
  const lf = makeRoot('t1110-lf');
  ok(run(lf, gateDocument('T-new-1', 'T-new-2', 'T-new-3')), 'LF application');
  const root = makeRoot('t1110-crlf');
  const res = run(root, toCrlf(gateDocument('T-new-1', 'T-new-2', 'T-new-3')));
  ok(res, 'CRLF application');
  assert.ok(res.stdout.includes('Found 3 task(s) in block.'), `three tasks must be found:\n${res.stdout}`);
  assert.deepStrictEqual(mappingLines(res.stdout), [
    'apply-decomposition: T-new-1 -> T-005 "First step"',
    'apply-decomposition: T-new-2 -> T-006 "Second step"',
    'apply-decomposition: T-new-3 -> T-007 "Third step"',
  ], res.stdout);
  for (const name of ['BACKLOG.md', 'TASK_STATUS.md']) {
    assert.strictEqual(read(root, name), read(lf, name), `${name} must equal what the LF file gives`);
    assert.ok(!read(root, name).includes('\r'), `${name} holds a carriage return`);
  }
  assert.strictEqual(field(root, 'T-007', 'Depends on'), 'T-005');
  assert.ok(fs.readFileSync(gateFile(root)).equals(toCrlf(gateDocument('T-005', 'T-006', 'T-007'))), 'the file must differ in the placeholders only');
});

const RENAME = path.join(__dirname, 'mavp-operator-rename-task.js');
const titleLine = (title, id, status, registered) => `apply-decomposition: task "${title}" — the title is that of open task ${id} (${status}) "${registered}"; --onto changes that task, and a task that is meant as new needs a title of its own`;
const selfLine = (title, id) => `apply-decomposition: task "${title}" — depends_on "${id}" names the task itself; use ${FORMS}`;
const threeTasks = () => gateDocument('T-new-1', 'T-new-2', 'T-new-3');

/** Set the status of tasks in both state files. */
function setStatus(root, ids, status) {
  for (const name of ['BACKLOG.md', 'TASK_STATUS.md']) {
    let doc = read(root, name);
    for (const id of ids) {
      const loc = lib.locateTaskBlock(doc, id);
      let next = lib.setBlockField(loc.rawBlock, 'Status', status);
      // A completed task needs evidence, or the fixture validator demands repair.
      if (name === 'TASK_STATUS.md' && ['merged', 'runtime_verified'].includes(status)) next = lib.setBlockField(next, 'Evidence', 'qa_passed; commit: abc1234');
      doc = doc.slice(0, loc.startIndex) + next + doc.slice(loc.endIndex);
    }
    fs.writeFileSync(path.join(root, name), doc, 'utf8');
  }
}

/** Run a piped block that must register, and return the headings it added. */
function registers(root, doc) {
  const before = headings(root);
  const res = exec(root, [], doc);
  ok(res, 'registration');
  return headings(root).filter((l) => !before.includes(l));
}

check('a renamed task is still refused by its ref', () => {
  const root = makeRoot('t1110-renamed');
  ok(run(root, threeTasks()), 'first application');
  const renamed = spawnSync(process.execPath, [RENAME, 'T-006', 'Renamed step'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, MAVERICKS_PROJECT_ROOT: root },
  });
  ok(renamed, 'rename');
  refused(root, [gateFile(root)], [
    refLine('First step', 'T-005', 'First step'),
    refLine('Second step', 'T-006', 'Renamed step'),
    refLine('Third step', 'T-007', 'Third step'),
    REF_ADVICE,
    PLAIN_CLOSE,
  ]);
});

check('a ref id either file holds is refused, in any digit width', () => {
  for (const name of ['BACKLOG.md', 'TASK_STATUS.md']) {
    const root = makeRoot(`t1110-only-${name}`);
    const other = name === 'BACKLOG.md' ? 'TASK_STATUS.md' : 'BACKLOG.md';
    fs.writeFileSync(path.join(root, other), read(root, other).replace(/^### T-004 [\s\S]*/m, ''), 'utf8');
    fs.writeFileSync(gateFile(root), wrap(task('Alpha', { ref: 't-4' })));
    refused(root, [gateFile(root)], [refLine('Alpha', 'T-004', 'Existing T-004'), REF_ADVICE, PLAIN_CLOSE]);
  }
});

check('--onto with an existing id and new, applied twice, is refused for the new entry', () => {
  const root = makeRoot('t1110-onto-twice');
  const doc = wrap(task('Rescoped task', { ref: 'T-new-2' }), task('Fresh task', { ref: 'T-new-1' }));
  ok(run(root, doc, ['--onto', 'T-004,new']), 'first application');
  refused(root, [gateFile(root), '--onto', 'T-004,new'], [
    refLine('Fresh task', 'T-005', 'Fresh task'),
    REF_ADVICE,
    'apply-decomposition: --onto refused — nothing written.',
  ]);
});

check('printed titles pass through safeText', () => {
  const root = makeRoot('t1110-safe');
  const doc = wrap(task('Bell\u0007task'));
  ok(exec(root, [], doc), 'first application');
  refused(root, [], [titleLine('Bell\\x07task', 'T-005', 'planned', 'Bell\\x07task'), PLAIN_CLOSE], doc);
});

check('a piped block applied twice is refused by its titles', () => {
  const root = makeRoot('t1110-stdin');
  const doc = wrap(task('Alpha'), task('Beta'));
  ok(exec(root, [], doc), 'first application');
  refused(root, [], [
    titleLine('Alpha', 'T-005', 'planned', 'Alpha'),
    titleLine('Beta', 'T-006', 'planned', 'Beta'),
    PLAIN_CLOSE,
  ], doc);
  setStatus(root, ['T-005', 'T-006'], 'merged');
  assert.deepStrictEqual(registers(root, doc), ['### T-007 — Alpha', '### T-008 — Beta'], 'merged tasks do not block');
});

// A title that holds a placeholder gets a new id on every run, so it is compared
// with the registered titles with the placeholder standing for any task id.
const eachOther = () => wrap(
  task('Migrate readers to T-new-2', { ref: 'T-new-1' }),
  task('Retire T-new-1 writers', { ref: 'T-new-2' }),
);
const eachOtherRefused = [
  titleLine('Migrate readers to T-new-2', 'T-005', 'planned', 'Migrate readers to T-006'),
  titleLine('Retire T-new-1 writers', 'T-006', 'planned', 'Retire T-005 writers'),
  PLAIN_CLOSE,
];

check('titles that name each other by placeholder, piped twice, are refused', () => {
  const root = makeRoot('t1110-each-stdin');
  ok(exec(root, [], eachOther()), 'first application');
  refused(root, [], eachOtherRefused, eachOther());
});

check('titles that name each other by placeholder, from an unrewritten copy, are refused', () => {
  const root = makeRoot('t1110-each-copy');
  const copy = path.join(root, 'copy.md');
  fs.writeFileSync(copy, eachOther());
  ok(run(root, eachOther()), 'first application');
  refused(root, [copy], eachOtherRefused);
});

check('a placeholder title and a plain title, applied twice, are both named', () => {
  const root = makeRoot('t1110-each-mixed');
  const doc = wrap(task('Retire T-new-2 writers', { ref: 'T-new-1' }), task('Plain step', { ref: 'T-new-2' }));
  ok(exec(root, [], doc), 'first application');
  refused(root, [], [
    titleLine('Retire T-new-2 writers', 'T-005', 'planned', 'Retire T-006 writers'),
    titleLine('Plain step', 'T-006', 'planned', 'Plain step'),
    PLAIN_CLOSE,
  ], doc);
});

check('a placeholder title of a new entry is refused under --onto', () => {
  const root = makeRoot('t1110-each-onto');
  const doc = wrap(task('Rescoped task', { ref: 'T-new-2' }), task('Feeds T-new-1', { ref: 'T-new-1' }));
  ok(run(root, doc, ['--onto', 'T-004,new']), 'first application');
  fs.writeFileSync(gateFile(root), doc);
  refused(root, [gateFile(root), '--onto', 'T-004,new'], [
    titleLine('Feeds T-new-1', 'T-005', 'planned', 'Feeds T-005'),
    'apply-decomposition: --onto refused — nothing written.',
  ]);
});

check('a literal task id and every other character of a title stay literal', () => {
  const root = makeRoot('t1110-literal');
  assert.deepStrictEqual(registers(root, wrap(task('Retire T-004 writers'))), ['### T-005 — Retire T-004 writers']);
  assert.deepStrictEqual(registers(root, wrap(task('Retire T-005 writers'))), ['### T-006 — Retire T-005 writers']);
  const marked = wrap(task('Drop (v1.0) [a+b] of T-new-1?', { ref: 'T-new-1' }));
  assert.deepStrictEqual(registers(root, marked), ['### T-007 — Drop (v1.0) [a+b] of T-007?']);
  refused(root, [], [titleLine('Drop (v1.0) [a+b] of T-new-1?', 'T-007', 'planned', 'Drop (v1.0) [a+b] of T-007?'), PLAIN_CLOSE], marked);
  // The "." of the written title matches a "." only.
  assert.deepStrictEqual(registers(root, wrap(task('Drop (v100) [a+b] of T-new-1?', { ref: 'T-new-1' }))), ['### T-008 — Drop (v100) [a+b] of T-008?']);
});

check('one open title among two tasks refuses the block; every open status counts', () => {
  for (const status of ['planned', 'in_progress', 'qa_passed']) {
    const root = makeRoot(`t1110-one-${status}`);
    setStatus(root, ['T-004'], status);
    const doc = wrap(task('Brand new'), task('  existing   t-004 '));
    refused(root, [], [titleLine('existing   t-004', 'T-004', status, 'Existing T-004'), PLAIN_CLOSE], doc);
  }
});

check('a title of an archived section or of a closed task is registered', () => {
  const root = makeRoot('t1110-archived', 6);
  setStatus(root, ['T-004'], 'deprecated');
  setStatus(root, ['T-005'], 'deferred');
  setStatus(root, ['T-006'], 'runtime_verified');
  fs.appendFileSync(path.join(root, 'BACKLOG.md'), '\n## Wave 0 — Archived\n\n### T-002 — Old work\n- **Status:** planned\n');
  const added = registers(root, wrap(task('Old work'), task('Existing T-004'), task('Existing T-005'), task('Existing T-006')));
  assert.deepStrictEqual(added, ['### T-007 — Old work', '### T-008 — Existing T-004', '### T-009 — Existing T-005', '### T-010 — Existing T-006']);
});

check('the task itself inside a list, or written as its literal id, is refused', () => {
  for (const [name, extra] of [['list', { ref: 'T-new-1', depends_on: 'Other, T-new-1' }], ['literal', { depends_on: 'T-005' }], ['short', { depends_on: 'T-004, T-5' }]]) {
    const root = makeRoot(`t1110-self-${name}`);
    fs.writeFileSync(gateFile(root), wrap(task('Solo', extra), task('Other')));
    const written = { list: 'T-new-1', literal: 'T-005', short: 'T-5' }[name];
    refused(root, [gateFile(root)], [selfLine('Solo', written), PLAIN_CLOSE]);
  }
});

check('a depends_on refusal quotes the entry as the file holds it', () => {
  const unmatched = (title, entry) => `apply-decomposition: task "${title}" — depends_on "${entry}" matches no task id and no title in this block; use ${FORMS}`;
  const cases = [
    ['and', [task('One', { ref: 'T-new-1' }), task('Two', { ref: 'T-new-2' }), task('Three', { depends_on: 'T-new-1 and T-new-2' })],
      unmatched('Three', 'T-new-1 and T-new-2')],
    ['name-and-list', [task('One', { ref: 'T-new-1' }), task('After T-new-1', { depends_on: 'T-004, Nothing like T-new-1' })],
      unmatched('After T-new-1', 'Nothing like T-new-1')],
    ['two-readings', [task('A', { ref: 'T-new-1' }), task('B'), task('A, B'), task('Dep', { depends_on: 'A, B', ref: 'T-new-2' })],
      `apply-decomposition: task "Dep" — depends_on "A, B" can be read as different sets of tasks (a title that holds a comma overlaps other titles); use ${FORMS}`],
  ];
  for (const [name, tasks, line] of cases) {
    const root = makeRoot(`t1110-written-${name}`);
    fs.writeFileSync(gateFile(root), wrap(...tasks));
    refused(root, [gateFile(root)], [line, PLAIN_CLOSE]);
  }
});

check('a shared title is named by places in the block, not by unregistered ids', () => {
  const shared = (who) => `apply-decomposition: task "Dep" — depends_on "Twin" is ambiguous (title shared by ${who} of this block); use ${FORMS}`;
  const cases = [
    ['two', [task('Twin'), task('Other'), task('twin'), task('Dep', { depends_on: 'Twin' })], 'tasks 1 and 3'],
    // A skipped task keeps its place in the block.
    ['after-skipped', ['title: No owner\nverification_type: artifact', task('Twin'), task('Twin'), task('Twin'), task('Dep', { depends_on: 'Twin' })], 'tasks 2, 3 and 4'],
  ];
  for (const [name, tasks, who] of cases) {
    const root = makeRoot(`t1110-shared-${name}`);
    fs.writeFileSync(gateFile(root), wrap(...tasks));
    refused(root, [gateFile(root)], [shared(who), PLAIN_CLOSE]);
  }
});

check('a dependency on a later task or on a registered task is written', () => {
  const root = makeRoot('t1110-others');
  ok(run(root, wrap(task('First', { depends_on: 'T-new-2' }), task('Second', { ref: 'T-new-2', depends_on: 'T-004' }))), 'apply');
  assert.strictEqual(field(root, 'T-005', 'Depends on'), 'T-006');
  assert.strictEqual(field(root, 'T-006', 'Depends on'), 'T-004');
});

check('mixed line endings, and a CRLF file under --onto, give what the LF file gives', () => {
  const lf = makeRoot('t1110-mixed-lf');
  ok(run(lf, threeTasks()), 'LF application');
  const crlfSeparators = (first, second) => {
    let n = 0;
    return Buffer.from(threeTasks().toString('latin1').replace(/\n---\n/g, () => [first, second][n++]), 'latin1');
  };
  let line = 0;
  const everyOther = Buffer.from(threeTasks().toString('latin1').replace(/\r?\n/g, () => (line++ % 2 ? '\r\n' : '\n')), 'latin1');
  for (const [name, content] of [['separators', crlfSeparators('\r\n---\n', '\n---\r\n')], ['every-other-line', everyOther]]) {
    const root = makeRoot(`t1110-mixed-${name}`);
    const res = run(root, content);
    ok(res, name);
    assert.ok(res.stdout.includes('Found 3 task(s) in block.'), `${name}:\n${res.stdout}`);
    for (const file of ['BACKLOG.md', 'TASK_STATUS.md']) assert.strictEqual(read(root, file), read(lf, file), `${name}: ${file}`);
  }
  const ontoLf = makeRoot('t1110-onto-lf');
  const ontoCrlf = makeRoot('t1110-onto-crlf');
  ok(run(ontoLf, threeTasks(), ['--onto', 'T-004,new,new']), 'LF --onto');
  ok(run(ontoCrlf, toCrlf(threeTasks()), ['--onto', 'T-004,new,new']), 'CRLF --onto');
  for (const file of ['BACKLOG.md', 'TASK_STATUS.md']) {
    assert.strictEqual(read(ontoCrlf, file), read(ontoLf, file), `--onto: ${file}`);
    assert.ok(!read(ontoCrlf, file).includes('\r'), `--onto: ${file} holds a carriage return`);
  }
  assert.strictEqual(field(ontoCrlf, 'T-006', 'Depends on'), 'T-004');
  assert.ok(fs.readFileSync(gateFile(ontoCrlf)).equals(toCrlf(gateDocument('T-004', 'T-005', 'T-006'))), 'the CRLF file must differ in the placeholders only');
});

assert.deepStrictEqual(failures, [], `T-1110 failures: ${failures.join('; ')}`);

console.log('apply-decomposition placeholders: all tests passed');
