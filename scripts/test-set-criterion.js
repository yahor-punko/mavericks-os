'use strict';
// Test: T-1102 — --set-criterion replaces or appends one numbered acceptance
// criterion without touching its neighbours.
//
// Contract under test: a marker is "(", digits, ")" at the start of the field
// or after whitespace, followed by whitespace or the end of the field; a field
// parses only when its markers start at 0 or 1, rise by one and occur once
// each. Every expected file below is built from the fixture's own parts, never
// from the command's output.
//
// Every fixture is a temporary directory. Plain node, no npm deps.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const SCRIPTS_DIR = __dirname;
const REPO_ROOT = path.join(SCRIPTS_DIR, '..');
const {
  getNextTaskId,
  parseNumberedCriteria,
  VALIDATOR_REPORT_HEADER,
} = require('./mavp-operator-lib.js');
const { ONTO_REFUSED_STATUSES } = require('./mavp-operator-apply-decomposition.js');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-set-criterion-'));
const HOME_DIR = path.join(TMP, 'home');
fs.mkdirSync(HOME_DIR);

const ID = 'T-901';
const PREAMBLE = 'Every run named here is quoted.';
const C1 = 'Known input one - the plain case exits 0.';
const C2 = 'The guard holds until criterion 3 has passed, then lifts.';
const C3 = 'The third criterion says what is refused.';
const NEW_TEXT = "The rewritten third criterion keeps $& and $' as typed.";

const oneLine = (preamble, bodies, first = 1) => [preamble, ...bodies.map((b, i) => `(${first + i}) ${b}`)].filter(Boolean).join(' ');

function backlogOf(field, { status = 'in_progress', fieldLine } = {}) {
  const line = fieldLine !== undefined ? fieldLine : `**Acceptance criteria:** ${field}\n\n`;
  return `# Backlog

## Active Wave

### ${ID} — Sample task with criteria
- **Status:** ${status}
- **Owner role:** developer
- **Verification type:** runtime
- **Repo:** sample

**Problem:** A sample problem (1) that must stay as it is.

${line}**Evidence expected:** the quoted runs

### T-902 — Sample neighbour
- **Status:** planned
- **Owner role:** developer
- **Verification type:** runtime
- **Repo:** sample

**Acceptance criteria:** (1) ${C1} (2) ${C3}
`;
}

function taskStatusOf(status = 'in_progress') {
  const entry = (id, title, s) => `### ${id} — ${title}
- **Status:** ${s}
- **Owner role:** developer
- **Verification type:** runtime
- **Last verified by:** —
- **Evidence:** —
`;
  return `# Task Status

## Active tasks

${entry(ID, 'Sample task with criteria', status)}
${entry('T-902', 'Sample neighbour', 'planned')}`;
}

let counter = 0;
function fixture(backlog, taskStatus = taskStatusOf()) {
  const root = path.join(TMP, `fixture-${counter++}`);
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'BACKLOG.md'), backlog);
  fs.writeFileSync(path.join(root, 'TASK_STATUS.md'), taskStatus);
  fs.writeFileSync(path.join(root, 'PROCESS_STATE.json'), JSON.stringify({
    initiative: 'sample', stage: 'execution', wave: 1, wave_status: 'execution',
    active_slices: [], next_action: 'noop', blocker: null, stage_owner: 'main_agent',
    last_task_id: 902, last_updated: '2026-01-01',
  }, null, 2) + '\n');
  return root;
}

const read = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');

function textFile(content) {
  const file = path.join(TMP, `text-${counter++}.txt`);
  fs.writeFileSync(file, content);
  return file;
}

const envFor = (root) => ({
  ...process.env,
  MAVERICKS_HOME: REPO_ROOT,
  MAVERICKS_PROJECT_ROOT: root,
  HOME: HOME_DIR,
});

function run(root, args, { scripts = SCRIPTS_DIR, env = {} } = {}) {
  const r = spawnSync(process.execPath, [path.join(scripts, 'mavp-operator-set-criterion.js'), ...args], {
    cwd: root, encoding: 'utf8', env: { ...envFor(root), ...env },
  });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', out: `${r.stdout}\n${r.stderr}` };
}

function tree(root) {
  const out = {};
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out[path.relative(root, full)] = fs.readFileSync(full).toString('base64');
    }
  })(root);
  return out;
}

/** A refusal: exit 1, the whole fixture byte-identical, the reason on stderr. */
function refused(label, root, args, ...expected) {
  const before = tree(root);
  const r = run(root, args);
  assert.strictEqual(r.status, 1, `${label}: exit ${r.status}, expected 1\n${r.out}`);
  assert.deepStrictEqual(tree(root), before, `${label}: a refused run changed a file\n${r.out}`);
  for (const part of expected) {
    assert.ok(r.stderr.includes(part), `${label}: stderr lacks "${part}":\n${r.stderr}`);
  }
  return r;
}

function succeeded(label, r) {
  assert.strictEqual(r.status, 0, `${label}: exit ${r.status}, expected 0\n${r.out}`);
}

try {
  // ---- known input A: replace 3, everything else byte-identical ------------
  {
    const root = fixture(backlogOf(oneLine(PREAMBLE, [C1, C2, C3])));
    const statusBefore = read(root, 'TASK_STATUS.md');
    const r = run(root, [ID, '3', '--file', textFile(`${NEW_TEXT}\n`)]);
    succeeded('A', r);
    assert.strictEqual(read(root, 'BACKLOG.md'), backlogOf(oneLine(PREAMBLE, [C1, C2, NEW_TEXT])), 'A: more than the span of criterion 3 changed');
    assert.strictEqual(read(root, 'TASK_STATUS.md'), statusBefore, 'A: TASK_STATUS.md changed');
    assert.ok(r.stdout.includes(`before: (3) ${C3}`), `A: no "before" line:\n${r.stdout}`);
    assert.ok(r.stdout.includes(`after:  (3) ${NEW_TEXT}`), `A: no "after" line:\n${r.stdout}`);
    for (const line of ['  (1) Known input one - the plain ...', '  (2) The guard holds until criterion 3 ...', '  (3) The rewritten third criterion keeps $& ...']) {
      assert.ok(r.stdout.split('\n').includes(line), `A: marker list lacks "${line}":\n${r.stdout}`);
    }
    assert.ok(r.stdout.includes('Validator: healthy (exit 0)'), `A: no healthy validator line:\n${r.out}`);
    // (7) the bundle holds the new text
    assert.ok(read(root, `.mavp/context/${ID}.md`).includes(`(3) ${NEW_TEXT}`), 'A: context bundle lacks the new text');
    console.log('A passed: replace (3) changes only its span; TASK_STATUS.md unchanged; bundle holds the new text');
  }

  // A, multi-line field: one criterion per line, a blank line between, replace
  // the middle one; line breaks and indentation stay.
  {
    const field = (second) => `${PREAMBLE}\n(1) ${C1}\n  continued here.\n\n(2) ${second}\n(3) ${C3}`;
    const root = fixture(backlogOf(field(C2)));
    succeeded('A multi-line', run(root, [ID, '2', '--file', textFile('Second, rewritten.')]));
    assert.strictEqual(read(root, 'BACKLOG.md'), backlogOf(field('Second, rewritten.')), 'A multi-line: line breaks around the criterion changed');
    console.log('A multi-line passed: the line breaks around a replaced criterion stay');
  }

  // A, the bullet layout that --new-task writes.
  {
    const bullet = (second) => backlogOf('', { fieldLine: `- **Acceptance criteria:** (1) ${C1} (2) ${second}\n\n` });
    const root = fixture(bullet(C2));
    succeeded('A bullet', run(root, [ID, '2', '--file', textFile('Second, rewritten.')]));
    assert.strictEqual(read(root, 'BACKLOG.md'), bullet('Second, rewritten.'), 'A bullet: wrong result');
    console.log('A bullet passed: the single-line bullet form is read and written');
  }

  // ---- known input B: the reference written in marker shape ----------------
  {
    const root = fixture(backlogOf(oneLine(PREAMBLE, [C1, 'The guard holds until criterion (3) has passed, then lifts.', C3])));
    refused('B', root, [ID, '3', '--file', textFile(NEW_TEXT)],
      'marker (3) occurs 2 times',
      'holds until criterion (3) has passed, then lifts.',
      '(3) The third criterion says what',
      `--apply-decomposition --onto ${ID}`);
    console.log('B passed: a marker that occurs twice is refused, both occurrences shown, --onto named');
  }

  // Markers must start at 0 or 1 and rise by one.
  {
    refused('start at 2', fixture(backlogOf(`(2) ${C1} (3) ${C3}`)), [ID, '3', '--file', textFile(NEW_TEXT)],
      'the first marker is (2)', '--apply-decomposition --onto');
    refused('gap', fixture(backlogOf(`(1) ${C1} (3) ${C3}`)), [ID, '1', '--file', textFile(NEW_TEXT)],
      'marker (3) follows (1)', '--apply-decomposition --onto');
    refused('out of order', fixture(backlogOf(`(1) ${C1} (3) ${C2} (2) ${C3}`)), [ID, '--append', '--file', textFile(NEW_TEXT)],
      'marker (3) follows (1)');
    console.log('Sequence passed: a start other than 0 or 1, a gap and a wrong order are refused');
  }

  // ---- known input C: marker-shaped token in the replacement ---------------
  {
    const root = fixture(backlogOf(oneLine(PREAMBLE, [C1, C2, C3])));
    refused('C mid', root, [ID, '3', '--file', textFile('Holds until (2) has passed.')], 'marker-shaped token (2)', 'write the reference in words');
    refused('C start', root, [ID, '3', '--file', textFile('(3) With its own number.')], 'marker-shaped token (3)', 'in words');
    refused('C end', root, [ID, '1', '--file', textFile('As in (7)')], 'marker-shaped token (7)', 'in words');
    refused('C append', root, [ID, '--append', '--file', textFile('As (1) says.')], 'marker-shaped token (1)', 'in words');
    console.log('C passed: marker-shaped text is refused with nothing written');
  }

  // Tokens that are not markers under the rule are ordinary text.
  {
    const root = fixture(backlogOf(oneLine(PREAMBLE, [C1, C2, C3])));
    const text = 'Calls f(3), see (2). Also ((1) and (x) are text.';
    succeeded('not a marker', run(root, [ID, '3', '--file', textFile(text)]));
    assert.strictEqual(read(root, 'BACKLOG.md'), backlogOf(oneLine(PREAMBLE, [C1, C2, text])), 'not a marker: wrong result');
    console.log('Non-markers passed: a token with no space on one side is ordinary text');
  }

  // ---- known input D: append ------------------------------------------------
  for (const first of [1, 0]) {
    const root = fixture(backlogOf(oneLine(PREAMBLE, [C1, C2], first)));
    const r = run(root, [ID, '--append', '--file', textFile(C3)]);
    succeeded(`D from ${first}`, r);
    assert.strictEqual(read(root, 'BACKLOG.md'), backlogOf(oneLine(PREAMBLE, [C1, C2, C3], first)), `D from ${first}: wrong result`);
    assert.ok(r.stdout.includes('before: (none)') && r.stdout.includes(`after:  (${first + 2}) ${C3}`), `D: before/after missing:\n${r.stdout}`);
  }
  {
    const root = fixture(backlogOf(`${PREAMBLE}\n\n(1) ${C1}\n\n(2) ${C2}`));
    succeeded('D multi-line', run(root, [ID, '--append', '--file', textFile(C3)]));
    assert.strictEqual(read(root, 'BACKLOG.md'), backlogOf(`${PREAMBLE}\n\n(1) ${C1}\n\n(2) ${C2}\n\n(3) ${C3}`), 'D multi-line: wrong result');
    console.log('D passed: --append adds the next number at the end of the field, from 1 and from 0');
  }

  // ---- known input E: a two-line file with a task-heading second line -------
  {
    const heading = `${'#'.repeat(3)} T-${950} — planted heading`;
    const headings = (text) => (text.match(/^###\s+T-\d+/gm) || []).length;
    const nextId = (root) => getNextTaskId(path.join(root, 'BACKLOG.md'), path.join(root, 'TASK_STATUS.md'), path.join(root, 'PROCESS_STATE.json'));
    for (const newline of ['\n', '\r\n', '\u2028']) {
      const root = fixture(backlogOf(oneLine(PREAMBLE, [C1, C2, C3])));
      const headingsBefore = headings(read(root, 'BACKLOG.md'));
      const idBefore = nextId(root);
      const r = run(root, [ID, '3', '--file', textFile(`First line.${newline}${heading}${newline}`)]);
      succeeded(`E ${JSON.stringify(newline)}`, r);
      const after = read(root, 'BACKLOG.md');
      assert.strictEqual(after, backlogOf(oneLine(PREAMBLE, [C1, C2, `First line. ${heading}`])), `E ${JSON.stringify(newline)}: not written as one line`);
      assert.strictEqual(headings(after), headingsBefore, 'E: the number of task headings changed');
      assert.strictEqual(nextId(root), idBefore, 'E: the next task id changed');
    }
    console.log('E passed: a two-line text is one line; heading count and next task id unchanged');
  }

  // A text that would land at the start of a line and read as a heading.
  {
    const heading = `${'#'.repeat(3)} T-${950} — planted heading`;
    const root = fixture(backlogOf(`${PREAMBLE}\n(1)\n${C1}`));
    refused('line start', root, [ID, '1', '--file', textFile(heading)], 'would start a line');
    console.log('Line start passed: a text that would read as a heading is refused');
  }

  // ---- (6) further refusals -------------------------------------------------
  {
    const good = () => fixture(backlogOf(oneLine(PREAMBLE, [C1, C2, C3])));
    const file = textFile(NEW_TEXT);

    refused('absent task', good(), ['T-999', '1', '--file', file], 'T-999 has no heading in BACKLOG.md');
    const twice = backlogOf(oneLine(PREAMBLE, [C1, C2, C3])) + `\n### ${ID} — Second copy\n- **Status:** planned\n`;
    refused('duplicated in BACKLOG', fixture(twice), [ID, '1', '--file', file], 'duplicated heading in BACKLOG.md');
    const statusTwice = taskStatusOf() + `\n### ${ID} — Second copy\n- **Status:** planned\n`;
    refused('duplicated in TASK_STATUS', fixture(backlogOf(`(1) ${C1}`), statusTwice), [ID, '1', '--file', file], 'duplicated heading in TASK_STATUS.md');

    assert.ok(ONTO_REFUSED_STATUSES.length >= 5, 'the exported refused list is unexpectedly short');
    for (const status of ONTO_REFUSED_STATUSES) {
      refused(`BACKLOG ${status}`, fixture(backlogOf(`(1) ${C1}`, { status })), [ID, '1', '--file', file],
        `has status ${status} in BACKLOG.md`);
    }
    refused('TASK_STATUS merged', fixture(backlogOf(`(1) ${C1}`), taskStatusOf('merged')), [ID, '1', '--file', file],
      'has status merged in TASK_STATUS.md');

    refused('no field', fixture(backlogOf('', { fieldLine: '' })), [ID, '1', '--file', file], 'has no Acceptance criteria field');
    refused('no numbered criterion', fixture(backlogOf('It works and is quoted.')), [ID, '1', '--file', file], 'no numbered criterion');
    refused('no numbered criterion, append', fixture(backlogOf('TBD')), [ID, '--append', '--file', file], 'no numbered criterion');
    refused('number not among markers', good(), [ID, '7', '--file', file], 'has no criterion (7)', '(1), (2), (3)');

    refused('missing file', good(), [ID, '1', '--file', path.join(TMP, 'no-such-file')], 'cannot read the text file', 'ENOENT');
    refused('unreadable file', good(), [ID, '1', '--file', TMP], 'cannot read the text file', 'EISDIR');
    refused('empty file', good(), [ID, '1', '--file', textFile('')], 'is empty');
    refused('blank file', good(), [ID, '--append', '--file', textFile(' \n\n\t\n')], 'is empty');

    refused('number and --append', good(), [ID, '1', '--append', '--file', file], 'not both');
    refused('neither', good(), [ID, '--file', file], 'give a criterion number or --append');
    refused('no --file', good(), [ID, '1'], '--file <path> is required');
    refused('--file without a path', good(), [ID, '1', '--file'], '--file needs a path');
    refused('not a number', good(), [ID, 'three', '--file', file], 'is not a criterion number');
    refused('unknown option', good(), [ID, '1', '--file', file, '--force'], 'unknown option --force');
    refused('no task id', good(), ['--append', '--file', file], 'a task id is required');
    console.log(`(6) passed: every refusal exits 1 with nothing written (${ONTO_REFUSED_STATUSES.length} refused statuses)`);
  }

  // The pure parser on its own.
  {
    const parsed = parseNumberedCriteria('(0) a (1) b (2)');
    assert.deepStrictEqual(parsed.criteria.map((c) => [c.number, c.body]), [[0, 'a'], [1, 'b'], [2, '']]);
    assert.strictEqual(parseNumberedCriteria('x(1) a (2). b').kind, 'none');
    console.log('Parser passed: a marker may end the field; a token glued to a word is not one');
  }

  // ---- a field that ends early while its criteria continue ------------------
  {
    const file = textFile('appended.');
    const operations = [['append', [ID, '--append', '--file', file]], ['replace 2', [ID, '2', '--file', file]]];
    const refusedCut = (label, backlog, cut) => {
      for (const [operation, args] of operations) {
        const r = refused(`cut ${label}, ${operation}`, fixture(backlog), args,
          `seem to continue after the line that ended the field: "${cut}".`,
          'Edit the BACKLOG.md block by hand so that all numbered criteria sit inside the field, then run the command again.');
        assert.ok(!r.stderr.includes('--onto'), `cut ${label}, ${operation}: the refusal names --onto, which does not clear it:\n${r.stderr}`);
        const reason = r.stderr.trimEnd().split('\n').filter((line) => !line.startsWith('repo: '));
        assert.strictEqual(reason.length, 1, `cut ${label}, ${operation}: expected a one-line refusal:\n${r.stderr}`);
      }
    };
    // A bold label, a top-level heading and a bold bullet each end the field.
    for (const cut of ['**Negative cases:** nothing is written.', '# Negative cases', '- **Negative cases** are listed here.']) {
      refusedCut(cut, backlogOf(`(1) one.\n\n(2) two.\n\n${cut}\n\n(3) three.`), cut);
    }
    // The marker may sit on the cutting line itself.
    const own = '**Negative cases:** (3) three.';
    refusedCut('own line', backlogOf(`(1) one.\n\n(2) two.\n\n${own}`), own);
    // The bullet layout: a line that is not indented ends the field.
    refusedCut('bullet layout', backlogOf('', { fieldLine: '- **Acceptance criteria:** (1) one. (2) two.\n(3) three.\n\n' }), '(3) three.');
    // Every numbered criterion past the cut: the same refusal, not "no numbered criterion".
    refusedCut('all past', backlogOf(`${PREAMBLE}\n\n**Negative cases:** none.\n\n(1) one.\n\n(2) two.`), '**Negative cases:** none.');
    console.log('Cut field passed: criteria that continue past the end of the field are refused, the cutting line quoted');
  }

  // Framework fields that follow hold markers of their own: no refusal.
  {
    const own = '(1) the first run (2) the second run';
    const paragraph = (bodies) => backlogOf(oneLine(PREAMBLE, bodies)).replace('**Evidence expected:** the quoted runs', `**Evidence expected:** ${own}`);
    const bullet = (bodies) => backlogOf('', { fieldLine: `- **Acceptance criteria:** ${oneLine('', bodies)}\n- **Verification type:** runtime\n- **Evidence expected:** ${own}\n\n` });
    for (const [layout, build] of [['paragraph', paragraph], ['bullet', bullet]]) {
      assert.ok(build([C1]).includes(own), `${layout}: the fixture lacks the numbered Evidence expected`);
      const appended = fixture(build([C1, C2]));
      succeeded(`evidence ${layout} append`, run(appended, [ID, '--append', '--file', textFile(C3)]));
      assert.strictEqual(read(appended, 'BACKLOG.md'), build([C1, C2, C3]), `evidence ${layout} append: wrong result`);
      const replaced = fixture(build([C1, C2]));
      succeeded(`evidence ${layout} replace`, run(replaced, [ID, '2', '--file', textFile(C3)]));
      assert.strictEqual(read(replaced, 'BACKLOG.md'), build([C1, C3]), `evidence ${layout} replace: wrong result`);
    }
    console.log('Following field passed: numbered items in Evidence expected refuse nothing');
  }

  // ---- (7) the validator runs once, with the sibling exit codes ------------
  {
    const stubScripts = path.join(TMP, 'stub-scripts');
    fs.mkdirSync(stubScripts);
    for (const f of fs.readdirSync(SCRIPTS_DIR)) {
      if (f.endsWith('.js') && !f.startsWith('test-')) fs.copyFileSync(path.join(SCRIPTS_DIR, f), path.join(stubScripts, f));
    }
    const validator = path.join(stubScripts, 'mavp-validator.js');
    const source = fs.readFileSync(validator, 'utf8');
    const afterShebang = source.indexOf('\n') + 1;
    const stub = [
      'if (require.main === module) {',
      "  require('node:fs').appendFileSync(process.env.STUB_LOG, 'run\\n');",
      "  if (process.env.STUB_EXIT === 'throw') throw new Error('stand-in failure');",
      `  process.stdout.write(${JSON.stringify(`${VALIDATOR_REPORT_HEADER}\n`)});`,
      '  process.exit(Number(process.env.STUB_EXIT));',
      '}',
      '',
    ].join('\n');
    fs.writeFileSync(validator, source.slice(0, afterShebang) + stub + source.slice(afterShebang));

    for (const [stubExit, expected, line] of [
      ['0', 0, 'Validator: healthy (exit 0)'],
      ['1', 0, 'Validator: drifting (exit 1)'],
      ['2', 2, 'Validator: repair required (exit 2)'],
      ['throw', 2, 'Validator did not run ('],
    ]) {
      const root = fixture(backlogOf(oneLine(PREAMBLE, [C1, C2, C3])));
      const log = path.join(TMP, `stub-log-${stubExit}`);
      const r = run(root, [ID, '3', '--file', textFile(NEW_TEXT)], { scripts: stubScripts, env: { STUB_LOG: log, STUB_EXIT: stubExit } });
      assert.strictEqual(r.status, expected, `(7) validator ${stubExit}: exit ${r.status}, expected ${expected}\n${r.out}`);
      assert.ok(r.out.includes(line), `(7) validator ${stubExit}: no "${line}" line\n${r.out}`);
      assert.strictEqual(fs.readFileSync(log, 'utf8'), 'run\n', `(7) validator ${stubExit}: expected exactly one validator run`);
      assert.strictEqual(read(root, 'BACKLOG.md'), backlogOf(oneLine(PREAMBLE, [C1, C2, NEW_TEXT])), `(7) validator ${stubExit}: write missing`);
    }
    console.log('(7) passed: one validator run; healthy/drifting exit 0, repair and did-not-run exit 2');
  }

  // ---- (8) reachability through both wrappers -------------------------------
  {
    const adopter = path.join(TMP, 'adopter');
    fs.mkdirSync(adopter);
    execFileSync(process.execPath, [path.join(SCRIPTS_DIR, 'mavp-install.js'), adopter, '--yes', '--stale-source-ok'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: envFor(adopter),
    });
    const usage = '--set-criterion T-NNN <number>|--append --file <path>';
    const wrappers = [
      ['canonical', path.join(SCRIPTS_DIR, 'mavp-operator'), fixture(backlogOf(`(1) ${C1}`))],
      ['adopter', path.join(adopter, 'scripts', 'mavp-operator'), adopter],
    ];
    fs.writeFileSync(path.join(adopter, 'BACKLOG.md'), backlogOf(`(1) ${C1}`));
    fs.writeFileSync(path.join(adopter, 'TASK_STATUS.md'), taskStatusOf());
    for (const [kind, wrapper, root] of wrappers) {
      const call = (args) => spawnSync(wrapper, args, { cwd: root, encoding: 'utf8', env: envFor(root) });
      const before = tree(root);
      const help = call(['--set-criterion', '--help']);
      assert.strictEqual(help.status, 0, `(8) ${kind}: --help exit ${help.status}\n${help.stderr}`);
      assert.ok(help.stdout.includes(usage), `(8) ${kind}: --help does not print the usage:\n${help.stdout.slice(0, 400)}`);
      assert.deepStrictEqual(tree(root), before, `(8) ${kind}: --help wrote something`);
      const real = call(['--set-criterion', ID, '--append', '--file', textFile(C3)]);
      assert.strictEqual(real.status, 0, `(8) ${kind}: dispatch exit ${real.status}\n${real.stdout}\n${real.stderr}`);
      assert.ok(read(root, 'BACKLOG.md').includes(`(1) ${C1} (2) ${C3}\n`), `(8) ${kind}: the wrapper did not reach the command:\n${real.stdout}\n${real.stderr}`);
    }
    const root = fixture(backlogOf(`(1) ${C1}`));
    const before = tree(root);
    const direct = run(root, ['--help']);
    assert.strictEqual(direct.status, 0, `(8) direct --help exit ${direct.status}`);
    assert.ok(direct.stdout.startsWith('Usage: ./scripts/mavp-operator --set-criterion T-NNN <number> --file <path>'), `(8) direct --help:\n${direct.stdout}`);
    assert.deepStrictEqual(tree(root), before, '(8) direct --help wrote something');
    console.log('(8) passed: both wrappers print usage on --help without writing, and dispatch the command');
  }

  console.log('\nAll --set-criterion tests passed.');
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
