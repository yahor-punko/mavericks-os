'use strict';
// T-1066 — the session-start brief sizes must-read files without reading them
// whole, and raises a blocker when the validator did not run.
//
// Part 1 (criterion 1): an untracked file within four times the budget that has
//   a NUL byte in its first 8192 bytes is listed in the new additive field
//   `must_read_not_text` and in none of must_read, must_read_oversized and
//   must_read_framework.
// Part 2 (criterion 2): an untracked file larger than four times the budget in
//   bytes is listed in must_read_oversized as {path, size, size_unit: 'bytes'}
//   and is never opened; the file of Part 1 is read for no more than 8192 bytes.
//   Shown in-process with the fs read functions wrapped.
// Part 3 (criterion 3): a text file within the budget, a text file between the
//   budget and four times the budget, and an absent path keep their old
//   classification and the same character count.
// Part 4 (criterion 4): no existing field of the brief changes name or type.
// Part 5 (criterion 5): a copy of the framework scripts whose validator throws
//   gives a non-null blocker and the did-not-run warning; fixtures on which the
//   validator exits 0, 1 and 2 give the blocker the parent commit gave
//   (null, null, PROCESS_STATE_WARNING).
//
// Fixture projects only, in a temporary directory. Node built-ins only.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPTS_DIR = __dirname;
const AGENT = path.join(SCRIPTS_DIR, 'mavp-operator-agent.js');
const lib = require('./mavp-operator-lib.js');

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 't1066-sizing-'));
process.on('exit', () => fs.rmSync(TMP_ROOT, { recursive: true, force: true }));
let seq = 0;

function gitEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return env;
}
function git(dir, ...args) {
  const r = spawnSync('git', args, { cwd: dir, env: gitEnv(), encoding: 'utf8' });
  return (r.stdout || '').trim();
}

const blockBacklog = (id, st) =>
  `### ${id} — Task ${id}\n- **Status:** ${st}\n- **Owner role:** developer\n- **Repo:** fixture\n- **Verification type:** artifact\n\n**Problem:** p\n\n`;
const blockStatus = (id, st) =>
  `### ${id} — Task ${id}\n- **Status:** ${st}\n- **Owner role:** developer\n- **Verification type:** artifact\n- **Last verified by:** n/a\n- **Evidence:** none\n\n`;

/** kind healthy: validator exit 0; drifting: exit 1; repair: exit 2. A close-session commit and a later commit exist. */
function makeFixture(kind, extra) {
  const dir = path.join(TMP_ROOT, `fx-${kind}-${++seq}`);
  fs.mkdirSync(dir);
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
    ...(extra || {}),
  }, null, 2) + '\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'fixture@example.com');
  git(dir, 'config', 'user.name', 'Fixture');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'chore: close session 2020-01-01');
  return dir;
}

function runAgent(dir, scriptsDir) {
  const env = { ...gitEnv(), MAVERICKS_PROJECT_ROOT: dir };
  delete env.MAVERICKS_SCRIPTS;
  if (scriptsDir) env.MAVERICKS_SCRIPTS = scriptsDir;
  const r = spawnSync(process.execPath, [path.join(scriptsDir || SCRIPTS_DIR, 'mavp-operator-agent.js')], {
    cwd: dir, env, encoding: 'utf8', timeout: 90000,
  });
  assert.strictEqual(r.status, 0, `agent exited ${r.status}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

const BUDGET = 40000; // the default budget; four times it, in bytes, is 160000
const WITHIN = BUDGET * 4;

// ---------------------------------------------------------------------------
// Part 1 — the agent brief, criterion 1 and 2 (byte-size listing)
// ---------------------------------------------------------------------------
const dir1 = makeFixture('healthy');
// Untracked, 100000 bytes (within four times the budget), NUL bytes in the first 8192.
fs.writeFileSync(path.join(dir1, 'journal.bin'), Buffer.concat([Buffer.from('SQLite header'), Buffer.alloc(100, 0), Buffer.alloc(99887, 0x61)]));
// Untracked, larger than four times the budget in bytes, text content.
fs.writeFileSync(path.join(dir1, 'huge.txt'), 'a'.repeat(WITHIN + 1));
// Untracked, larger than four times the budget in bytes, with NUL bytes.
fs.writeFileSync(path.join(dir1, 'huge.bin'), Buffer.alloc(WITHIN + 1000, 0));
// Text files for criterion 3.
fs.writeFileSync(path.join(dir1, 'small.txt'), 'x'.repeat(100));
fs.writeFileSync(path.join(dir1, 'mid.txt'), 'y'.repeat(50000));
{
  const out = runAgent(dir1);
  const notText = out.must_read_not_text;
  assert.deepStrictEqual(notText, ['journal.bin'], `Part 1 FAIL: must_read_not_text ${JSON.stringify(notText)}, expected ["journal.bin"]`);
  for (const key of ['must_read', 'must_read_oversized', 'must_read_framework']) {
    const paths = (out[key] || []).map((e) => (typeof e === 'string' ? e : e.path));
    assert.ok(!paths.includes('journal.bin'), `Part 1 FAIL: journal.bin is listed in ${key}: ${JSON.stringify(out[key])}`);
  }
  const huge = (out.must_read_oversized || []).filter((e) => e.path === 'huge.txt' || e.path === 'huge.bin');
  assert.deepStrictEqual(
    huge.sort((a, b) => a.path.localeCompare(b.path)),
    [{ path: 'huge.bin', size: WITHIN + 1000, size_unit: 'bytes' }, { path: 'huge.txt', size: WITHIN + 1, size_unit: 'bytes' }],
    `Part 1 FAIL: huge files not listed with byte sizes: ${JSON.stringify(out.must_read_oversized)}`
  );
  assert.ok(!(out.must_read || []).some((p) => p.startsWith('huge.')), 'Part 1 FAIL: a huge file is in must_read');
  assert.ok(!(out.must_read_not_text || []).some((p) => p.startsWith('huge.')), 'Part 1 FAIL: a huge file is in must_read_not_text');
  // Criterion 3 through the brief.
  assert.ok((out.must_read || []).includes('small.txt'), 'Part 1 FAIL: the small text file is not in must_read');
  assert.deepStrictEqual(
    (out.must_read_oversized || []).filter((e) => e.path === 'mid.txt'),
    [{ path: 'mid.txt', chars: 50000 }],
    'Part 1 FAIL: a text file between the budget and four times the budget is not {path, chars: 50000}'
  );
  console.log('Part 1 passed: --agent lists the NUL-bearing untracked file in must_read_not_text only, and the huge files as {path, size, size_unit: "bytes"}');
}

// ---------------------------------------------------------------------------
// Part 2 — in-process: the fs read functions are wrapped, the huge file is never opened
// ---------------------------------------------------------------------------
{
  const root = path.join(TMP_ROOT, 'inproc');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'huge.txt'), 'a'.repeat(WITHIN + 1));
  fs.writeFileSync(path.join(root, 'nul.bin'), Buffer.concat([Buffer.from('hdr'), Buffer.alloc(120000, 0)]));
  fs.writeFileSync(path.join(root, 'ok.txt'), 'hello');

  const opened = []; // absolute paths passed to any open/read-by-path call
  const fdPaths = new Map();
  const bytesByPath = new Map();
  const real = {
    readFileSync: fs.readFileSync, openSync: fs.openSync, readSync: fs.readSync,
    createReadStream: fs.createReadStream, readFile: fs.readFile, closeSync: fs.closeSync,
  };
  const note = (p) => opened.push(String(p));
  fs.readFileSync = function (p, ...rest) {
    if (typeof p !== 'number') {
      note(p);
      const buf = real.readFileSync.call(fs, p);
      bytesByPath.set(String(p), (bytesByPath.get(String(p)) || 0) + buf.length);
    }
    return real.readFileSync.call(fs, p, ...rest);
  };
  fs.openSync = function (p, ...rest) {
    note(p);
    const fd = real.openSync.call(fs, p, ...rest);
    fdPaths.set(fd, String(p));
    return fd;
  };
  fs.readSync = function (fd, ...rest) {
    const n = real.readSync.call(fs, fd, ...rest);
    const p = fdPaths.get(fd);
    if (p) bytesByPath.set(p, (bytesByPath.get(p) || 0) + n);
    return n;
  };
  fs.createReadStream = function (p, ...rest) { note(p); return real.createReadStream.call(fs, p, ...rest); };
  fs.readFile = function (p, ...rest) { note(p); return real.readFile.call(fs, p, ...rest); };
  let result;
  try {
    result = lib.splitMustReadOversized(root, ['huge.txt', 'nul.bin', 'ok.txt', 'gone.txt']);
  } finally {
    Object.assign(fs, { readFileSync: real.readFileSync, openSync: real.openSync, readSync: real.readSync, createReadStream: real.createReadStream, readFile: real.readFile });
  }
  const hugeAbs = path.join(root, 'huge.txt');
  const nulAbs = path.join(root, 'nul.bin');
  assert.ok(!opened.includes(hugeAbs), `Part 2 FAIL: the huge file was opened for reading (${JSON.stringify(opened)})`);
  assert.ok(!bytesByPath.has(hugeAbs), 'Part 2 FAIL: bytes were read from the huge file');
  assert.ok(opened.includes(nulAbs), 'Part 2 FAIL: the wrapper saw no open of nul.bin, so the byte count below proves nothing');
  assert.ok((bytesByPath.get(nulAbs) || 0) > 0 && bytesByPath.get(nulAbs) <= 8192, `Part 2 FAIL: nul.bin read for ${bytesByPath.get(nulAbs)} bytes, expected 1..8192`);
  assert.deepStrictEqual(result.oversized, [{ path: 'huge.txt', size: WITHIN + 1, size_unit: 'bytes' }], `Part 2 FAIL: oversized ${JSON.stringify(result.oversized)}`);
  assert.deepStrictEqual(result.notText, ['nul.bin'], `Part 2 FAIL: notText ${JSON.stringify(result.notText)}`);
  assert.deepStrictEqual(result.mustRead, ['ok.txt', 'gone.txt'], `Part 2 FAIL: mustRead ${JSON.stringify(result.mustRead)}`);
  console.log(`Part 2 passed: huge file never opened; nul.bin read for ${bytesByPath.get(nulAbs)} bytes (<= 8192)`);
}

// ---------------------------------------------------------------------------
// Part 3 — unit contract of the classification (criterion 3)
// ---------------------------------------------------------------------------
{
  const root = path.join(TMP_ROOT, 'unit');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'a.txt'), 'x'.repeat(10));            // == budget: stays
  fs.writeFileSync(path.join(root, 'b.txt'), 'x'.repeat(11));            // > budget, within 4x bytes: chars
  fs.writeFileSync(path.join(root, 'multi.txt'), 'é'.repeat(20));        // 40 bytes == 4x budget bytes, 20 chars: chars, not size
  fs.writeFileSync(path.join(root, 'c.txt'), 'x'.repeat(41));            // 41 bytes > 4x budget bytes
  fs.writeFileSync(path.join(root, 'late-nul.txt'), Buffer.concat([Buffer.alloc(9000, 0x61), Buffer.alloc(1, 0)])); // NUL past byte 8192, large budget
  fs.mkdirSync(path.join(root, 'adir'));
  const small = lib.splitMustReadOversized(root, ['a.txt', 'gone.txt', 'b.txt', 'multi.txt', 'c.txt', 'adir'], 10);
  assert.deepStrictEqual(small.mustRead, ['a.txt', 'gone.txt', 'adir'], `Part 3 FAIL: mustRead ${JSON.stringify(small.mustRead)}`);
  assert.deepStrictEqual(
    small.oversized,
    [{ path: 'b.txt', chars: 11 }, { path: 'multi.txt', chars: 20 }, { path: 'c.txt', size: 41, size_unit: 'bytes' }],
    `Part 3 FAIL: oversized ${JSON.stringify(small.oversized)}`
  );
  assert.deepStrictEqual(small.notText, [], 'Part 3 FAIL: notText not empty');
  const big = lib.splitMustReadOversized(root, ['late-nul.txt'], 100000);
  assert.deepStrictEqual(big.mustRead, ['late-nul.txt'], 'Part 3 FAIL: a NUL byte after the first 8192 bytes must not make the file not-text');
  console.log('Part 3 passed: budget boundary, character counts, absent path and directory pass-through, byte-size listing above 4x the budget');
}

// ---------------------------------------------------------------------------
// Part 4 — no existing field changes name or type (criterion 4)
// ---------------------------------------------------------------------------
{
  const out = runAgent(dir1);
  const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
  const expectedTypes = {
    initiative: 'string', stage: 'string', stage_owner: 'string', permission_mode: 'string',
    active_slices: 'array', blocker: 'null', next_action: 'string', last_updated: 'string',
    must_read: 'array', must_read_oversized: 'array', worktrees_uncommitted: 'array',
  };
  for (const [k, t] of Object.entries(expectedTypes)) {
    assert.strictEqual(typeOf(out[k]), t, `Part 4 FAIL: field ${k} is ${typeOf(out[k])}, expected ${t}`);
  }
  for (const e of out.must_read_oversized) {
    if (e.path === 'mid.txt') assert.deepStrictEqual(Object.keys(e).sort(), ['chars', 'path'], 'Part 4 FAIL: a character-counted oversized entry changed shape');
  }
  assert.ok(Array.isArray(out.must_read_not_text), 'Part 4 FAIL: the new field is missing');
  console.log('Part 4 passed: existing fields keep their names and types; the only new key is must_read_not_text (plus size and size_unit on byte-sized oversized entries)');
}

// ---------------------------------------------------------------------------
// Part 5 — the blocker when the validator did not run (criterion 5)
// ---------------------------------------------------------------------------
function copyScripts(name, transform) {
  const dir = path.join(TMP_ROOT, name);
  fs.mkdirSync(dir);
  for (const f of fs.readdirSync(SCRIPTS_DIR)) {
    if (f.endsWith('.js') && !f.startsWith('test-')) fs.copyFileSync(path.join(SCRIPTS_DIR, f), path.join(dir, f));
  }
  if (transform) transform(dir);
  return dir;
}
{
  const THROWING = copyScripts('throwing-scripts', (dir) => {
    const file = path.join(dir, 'mavp-validator.js');
    const src = fs.readFileSync(file, 'utf8');
    const nl = src.indexOf('\n') + 1; // keep the shebang line first
    assert.ok(src.startsWith('#!'), 'Part 5 FAIL: expected the validator to open with a shebang line');
    fs.writeFileSync(file, `${src.slice(0, nl)}if (require.main === module) { throw new Error('stand-in failure: the validator cannot run'); }\n${src.slice(nl)}`);
  });
  const notRun = runAgent(makeFixture('healthy'), THROWING);
  assert.ok(typeof notRun.blocker === 'string' && notRun.blocker.length > 0, `Part 5 FAIL: validator did not run but blocker is ${JSON.stringify(notRun.blocker)}`);
  assert.ok(/Validator did not run/.test(notRun.WARNING || ''), `Part 5 FAIL: no did-not-run warning: ${JSON.stringify(notRun.WARNING)}`);

  const expected = { healthy: null, drifting: null, repair: 'PROCESS_STATE_WARNING' };
  for (const [kind, blocker] of Object.entries(expected)) {
    const out = runAgent(makeFixture(kind));
    assert.strictEqual(out.blocker, blocker, `Part 5 FAIL (${kind}): blocker ${JSON.stringify(out.blocker)}, expected ${JSON.stringify(blocker)}`);
    assert.ok(!/Validator did not run/.test(out.WARNING || ''), `Part 5 FAIL (${kind}): reported the validator as not run`);
  }
  console.log(`Part 5 passed: validator not run -> blocker ${JSON.stringify(notRun.blocker)}; exit 0, 1, 2 -> null, null, PROCESS_STATE_WARNING`);
}
