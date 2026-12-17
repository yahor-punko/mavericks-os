'use strict';
// Unit test: T-1037 — the installer seeds worktree.baseRef = "head" into the shared
// .claude/settings.json when the key is absent, and never touches a value that is there.
//
// Two layers: the exported step function is driven directly against scratch settings
// files (every shape, byte comparisons, the one printed line per outcome), and the real
// installer is run against throwaway projects in a temp directory (fresh install,
// --update twice, --check). Plain node, no npm deps. Expected values come from the
// task's acceptance criteria, not from observed output.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const INSTALL_SCRIPT = path.join(__dirname, 'mavp-install.js');
const { runWorktreeBaseRefStep, WORKTREE_BASE_REF_VALUE } = require('./mavp-install.js');

// eslint-disable-next-line no-control-regex
const stripAnsi = s => s.replace(/\u001b\[[0-9;]*m/g, '');

const scratchDirs = [];
function scratch(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  scratchDirs.push(d);
  return d;
}
process.on('exit', () => {
  for (const d of scratchDirs) fs.rmSync(d, { recursive: true, force: true });
});

function settingsPathOf(dir) { return path.join(dir, '.claude', 'settings.json'); }

/** A project dir whose shared settings file holds exactly `text`. */
function projectWith(text) {
  const dir = scratch('mavp-wtbase-');
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(settingsPathOf(dir), text, 'utf8');
  return dir;
}

/** Run the step and return { lines (ANSI stripped), changed }. */
function step(dir, opts) {
  const lines = [];
  const changed = runWorktreeBaseRefStep(dir, Object.assign({}, opts, { log: l => lines.push(stripAnsi(l)) }));
  return { lines, changed };
}

function bytes(dir) { return fs.readFileSync(settingsPathOf(dir), 'utf8'); }

/** Run the installer; --check exits non-zero on a project that is not fully bootstrapped, so the status is not asserted here. */
function runInstaller(args) {
  const r = spawnSync('node', [INSTALL_SCRIPT, ...args, '--stale-source-ok'], { input: 'y\n', encoding: 'utf8' });
  if (r.error) throw r.error;
  if (!args.includes('--check')) assert.strictEqual(r.status, 0, `installer exited ${r.status}: ${r.stderr}`);
  return stripAnsi(r.stdout);
}

/** Every file under dir mapped to its bytes: the before/after snapshot for "writes nothing". */
function snapshotTree(dir) {
  const out = {};
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { out[p + '/'] = ''; walk(p); } else out[p] = fs.readFileSync(p, 'utf8');
    }
  })(dir);
  return out;
}

let passed = 0;
function ok(name) { passed++; console.log(`Test passed: ${name}`); }

// --- 1: the value is "head" ---
assert.strictEqual(WORKTREE_BASE_REF_VALUE, 'head', 'the seeded value must be head');
ok('seeded value is head');

// --- 2: absent key is added, other keys keep value and position, one line printed ---
{
  const original = { permissions: { defaultMode: 'plan', deny: ['Bash(x)'] }, model: 'opus' };
  const dir = projectWith(JSON.stringify(original, null, 2) + '\n');
  const r = step(dir);
  assert.strictEqual(r.changed, 1, 'a write counts as one changed file');
  assert.strictEqual(r.lines.length, 1, `exactly one line expected, got ${JSON.stringify(r.lines)}`);
  assert.match(r.lines[0], /worktree\.baseRef: added "head"/);
  const after = JSON.parse(bytes(dir));
  assert.deepStrictEqual(after, Object.assign({}, original, { worktree: { baseRef: 'head' } }));
  assert.deepStrictEqual(Object.keys(after), ['permissions', 'model', 'worktree'], 'new key goes last');
  // second run: no byte changes, one line saying so
  const before2 = bytes(dir);
  const r2 = step(dir);
  assert.strictEqual(bytes(dir), before2, 'a second run changes no byte');
  assert.strictEqual(r2.changed, 0);
  assert.strictEqual(r2.lines.length, 0, 'a real run that finds the key already there is quiet');
  ok('absent key added once, other keys kept, second run changes no byte');
}

// --- 2b: a write reformats the file once and nothing else changes in value (what the guide and the header promise) ---
{
  const dir = projectWith('{\r\n\t"a": 1,\r\n\t"a": 2,\r\n\t"keep": [1, 2]\r\n}\r\n');
  step(dir);
  assert.strictEqual(bytes(dir), '{\n  "a": 2,\n  "keep": [\n    1,\n    2\n  ],\n  "worktree": {\n    "baseRef": "head"\n  }\n}\n', 'the file is rewritten once in the standard format, a duplicate key collapses to its last value');
  ok('a write reformats the file once in the standard format');
}

// --- 3: worktree object without baseRef gains only baseRef ---
for (const [label, wt] of [['empty object', {}], ['object with other keys', { other: 1, nested: { a: [1, 2] } }]]) {
  const dir = projectWith(JSON.stringify({ worktree: wt, keep: true }, null, 2) + '\n');
  const r = step(dir);
  assert.strictEqual(r.lines.length, 1);
  assert.deepStrictEqual(JSON.parse(bytes(dir)), { worktree: Object.assign({}, wt, { baseRef: 'head' }), keep: true });
  ok(`worktree ${label} gains only baseRef`);
}

// --- 4: a present value of any kind is left byte-identical, one line printed ---
for (const value of ['fresh', 'head', 'main', '', null, 0, false, 7, [], {}, { x: 1 }]) {
  const text = JSON.stringify({ worktree: { baseRef: value, z: 1 } }, null, 2) + '\n';
  const dir = projectWith(text);
  for (const dryRun of [false, true]) {
    const r = step(dir, { dryRun });
    assert.strictEqual(bytes(dir), text, `baseRef ${JSON.stringify(value)} must be byte-identical (dryRun=${dryRun})`);
    assert.strictEqual(r.changed, 0);
    if (dryRun) {
      assert.strictEqual(r.lines.length, 1, `--check says the present value ${JSON.stringify(value)} is kept`);
      assert.match(r.lines[0], /already set — value kept/);
    } else {
      assert.strictEqual(r.lines.length, 0, `a real run is quiet for a present value ${JSON.stringify(value)}`);
    }
  }
}
// also a hand-formatted file (compact, no trailing newline) is not reformatted
{
  const text = '{"worktree":{"baseRef":"fresh"}}';
  const dir = projectWith(text);
  step(dir);
  assert.strictEqual(bytes(dir), text);
}
ok('present values (fresh included) are byte-identical; --check says kept, a real run is quiet');

// --- 5: worktree of the wrong type is left alone and reported in one line ---
for (const wt of [null, 'head', '', 5, true, [], ['baseRef']]) {
  const text = JSON.stringify({ worktree: wt, a: 1 }, null, 2) + '\n';
  const dir = projectWith(text);
  const r = step(dir);
  assert.strictEqual(bytes(dir), text, `worktree ${JSON.stringify(wt)} must be left byte-identical`);
  assert.strictEqual(r.changed, 0);
  assert.strictEqual(r.lines.length, 1);
  assert.match(r.lines[0], /worktree is not a JSON object: worktree\.baseRef was not added, value left unchanged/);
}
ok('worktree of a wrong type: file byte-identical, one line');

// --- 6: invalid JSON or a non-object top level is left alone and reported in one line ---
for (const text of ['{ not json', '', '[]', 'null', '"s"', '5', '[{"worktree":{}}]']) {
  const dir = projectWith(text);
  const r = step(dir);
  assert.strictEqual(bytes(dir), text, `file ${JSON.stringify(text)} must be left byte-identical`);
  assert.strictEqual(r.changed, 0);
  assert.strictEqual(r.lines.length, 1);
  assert.match(r.lines[0], /not a valid JSON object: worktree\.baseRef was not added, file left unchanged/);
}
ok('invalid JSON / non-object file: byte-identical, one line');

// --- 7: a failed write prints one line and changes nothing ---
{
  const text = JSON.stringify({ a: 1 }, null, 2) + '\n';
  const dir = projectWith(text);
  fs.chmodSync(settingsPathOf(dir), 0o444);
  let writable = true;
  try { fs.accessSync(settingsPathOf(dir), fs.constants.W_OK); } catch { writable = false; }
  if (writable) {
    console.log('Test not applicable: this process can write a read-only file (running as root), the failed-write case is not exercisable here');
  } else {
    const r = step(dir);
    assert.strictEqual(bytes(dir), text);
    assert.strictEqual(r.changed, 0);
    assert.strictEqual(r.lines.length, 1);
    assert.match(r.lines[0], /could not be written: worktree\.baseRef was not added/);
    ok('failed write: one line, file unchanged');
  }
  fs.chmodSync(settingsPathOf(dir), 0o644);
}

// --- 8: dryRun writes nothing and previews the change ---
{
  const text = JSON.stringify({ a: 1 }, null, 2) + '\n';
  const dir = projectWith(text);
  const r = step(dir, { dryRun: true });
  assert.strictEqual(bytes(dir), text);
  assert.strictEqual(r.changed, 0);
  assert.strictEqual(r.lines.length, 1);
  assert.match(r.lines[0], /would add .*worktree\.baseRef/);
  // an absent file is previewed too and not created
  const bare = scratch('mavp-wtbase-bare-');
  const r2 = step(bare, { dryRun: true });
  assert.strictEqual(fs.existsSync(path.join(bare, '.claude')), false, 'dryRun must not create .claude');
  assert.match(r2.lines[0], /would add/);
  ok('dryRun previews and writes nothing');
}

// --- 9: real installer — fresh install writes the key, --update twice changes no byte ---
{
  const proj = scratch('mavp-wtbase-fresh-');
  const out = runInstaller([proj]);
  assert.match(out, /\.claude\/settings\.json .*worktree\.baseRef = head/, 'fresh install prints the key');
  const settings = JSON.parse(bytes(proj));
  assert.deepStrictEqual(settings.worktree, { baseRef: 'head' });
  assert.strictEqual(settings.permissions.defaultMode, 'bypassPermissions', 'the existing seed is unchanged');
  const first = bytes(proj);
  const upd = runInstaller(['--update', proj]);
  assert.strictEqual(bytes(proj), first, '--update after a fresh install changes no byte');
  assert.ok(!/worktree\.baseRef/.test(upd), 'a second run prints nothing about the key');
  ok('fresh install seeds the key; --update after it changes no byte');
}

// --- 10: real installer — --update adds the key to a settings file without it, then is idempotent ---
{
  const proj = scratch('mavp-wtbase-upd-');
  fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
  fs.writeFileSync(settingsPathOf(proj), JSON.stringify({ permissions: { defaultMode: 'plan' } }, null, 2) + '\n', 'utf8');
  const out = runInstaller(['--update', proj]);
  const lines = out.split('\n').filter(l => /worktree\.baseRef/.test(l));
  assert.strictEqual(lines.length, 1, `one worktree.baseRef line on --update, got ${JSON.stringify(lines)}`);
  assert.match(lines[0], /updated\s+\.claude\/settings\.json \(worktree\.baseRef: added "head"/);
  assert.match(lines[0], /the file is meant to be committed/);
  const settings = JSON.parse(bytes(proj));
  assert.strictEqual(settings.worktree.baseRef, 'head');
  assert.strictEqual(settings.permissions.defaultMode, 'plan', 'a deliberate defaultMode stays');
  const first = bytes(proj);
  runInstaller(['--update', proj]);
  assert.strictEqual(bytes(proj), first, 'a second --update changes no byte');
  ok('--update adds the key once and a second --update changes no byte');
}

// --- 11: real installer — --update keeps "fresh" and a wrong-typed worktree, one line each ---
{
  const projA = scratch('mavp-wtbase-keep-');
  fs.mkdirSync(path.join(projA, '.claude'), { recursive: true });
  const textA = JSON.stringify({ permissions: { defaultMode: 'plan', deny: ['Bash(pkill)', 'Bash(pkill *)', 'Bash(killall)', 'Bash(killall *)'] }, worktree: { baseRef: 'fresh' } }, null, 2) + '\n';
  fs.writeFileSync(settingsPathOf(projA), textA, 'utf8');
  const outA = runInstaller(['--update', projA]);
  assert.strictEqual(bytes(projA), textA, '--update keeps baseRef fresh byte-identical');
  assert.strictEqual(outA.split('\n').filter(l => /worktree\.baseRef/.test(l)).length, 0, 'a kept value prints nothing on --update');

  const projB = scratch('mavp-wtbase-bad-');
  fs.mkdirSync(path.join(projB, '.claude'), { recursive: true });
  const textB = JSON.stringify({ permissions: { defaultMode: 'plan', deny: ['Bash(pkill)', 'Bash(pkill *)', 'Bash(killall)', 'Bash(killall *)'] }, worktree: 'head' }, null, 2) + '\n';
  fs.writeFileSync(settingsPathOf(projB), textB, 'utf8');
  const outB = runInstaller(['--update', projB]);
  assert.strictEqual(bytes(projB), textB, '--update leaves a string worktree byte-identical');
  const linesB = outB.split('\n').filter(l => /worktree\.baseRef was not added/.test(l));
  assert.strictEqual(linesB.length, 1, `one not-added line, got ${JSON.stringify(linesB)}`);
  ok('--update keeps fresh quietly; a wrong-typed worktree is kept with one line');
}

// --- 11b: real installer — a wrong-typed permissions and no worktree key: the key is added, permissions stays as written, both lines print ---
for (const odd of ['oops', null, ['x']]) {
  const proj = scratch('mavp-wtbase-permodd-');
  fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
  fs.writeFileSync(settingsPathOf(proj), JSON.stringify({ permissions: odd, keep: 'me' }, null, 2) + '\n', 'utf8');
  const out = runInstaller(['--update', proj]);
  const after = JSON.parse(bytes(proj));
  assert.deepStrictEqual(after, { permissions: odd, keep: 'me', worktree: { baseRef: 'head' } }, `permissions ${JSON.stringify(odd)} must be kept as written and worktree.baseRef added`);
  const permLines = out.split('\n').filter(l => /permissions is not a JSON object: permissions\.defaultMode backfill skipped/.test(l));
  const wtLines = out.split('\n').filter(l => /worktree\.baseRef: added "head"/.test(l));
  assert.strictEqual(permLines.length, 1, `the permissions line must print once\n${out}`);
  assert.strictEqual(wtLines.length, 1, `the worktree line must print once\n${out}`);
}
ok('wrong-typed permissions and no worktree key: key added, permissions kept as written, both lines printed');

// --- 12: real installer — a fresh install into a project whose settings file exists seeds the key ---
{
  const proj = scratch('mavp-wtbase-existing-');
  fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
  fs.writeFileSync(settingsPathOf(proj), JSON.stringify({ model: 'opus' }, null, 2) + '\n', 'utf8');
  runInstaller([proj]);
  const settings = JSON.parse(bytes(proj));
  assert.strictEqual(settings.model, 'opus');
  assert.strictEqual(settings.worktree.baseRef, 'head');
  ok('fresh install on an existing settings file adds the key');
}

// --- 13: real installer — --check previews and writes nothing at all ---
{
  const proj = scratch('mavp-wtbase-check-');
  runInstaller([proj]);
  // drop the key by hand so the preview has something to say
  const s = JSON.parse(bytes(proj));
  delete s.worktree;
  fs.writeFileSync(settingsPathOf(proj), JSON.stringify(s, null, 2) + '\n', 'utf8');
  const before = snapshotTree(proj);
  const out = runInstaller(['--check', proj]);
  assert.deepStrictEqual(snapshotTree(proj), before, '--check must not change any file');
  const lines = out.split('\n').filter(l => /worktree\.baseRef/.test(l));
  assert.strictEqual(lines.length, 1, `one preview line, got ${JSON.stringify(lines)}`);
  assert.match(lines[0], /would add\s+\.claude\/settings\.json worktree\.baseRef/);

  // a present value: --check says it is kept and writes nothing
  const kept = scratch('mavp-wtbase-checkkept-');
  runInstaller([kept]);
  const k = JSON.parse(bytes(kept));
  k.worktree.baseRef = 'fresh';
  fs.writeFileSync(settingsPathOf(kept), JSON.stringify(k, null, 2) + '\n', 'utf8');
  const beforeKept = snapshotTree(kept);
  const outKept = runInstaller(['--check', kept]);
  assert.deepStrictEqual(snapshotTree(kept), beforeKept, '--check must not change any file');
  const keptLines = outKept.split('\n').filter(l => /worktree\.baseRef/.test(l));
  assert.strictEqual(keptLines.length, 1);
  assert.match(keptLines[0], /exists\s+\.claude\/settings\.json worktree\.baseRef .*value kept/);

  // a bare directory: --check creates nothing
  const bare = scratch('mavp-wtbase-checkbare-');
  const beforeBare = snapshotTree(bare);
  const outBare = runInstaller(['--check', bare]);
  assert.deepStrictEqual(snapshotTree(bare), beforeBare, '--check on a bare directory creates nothing');
  assert.match(outBare, /would add\s+\.claude\/settings\.json worktree\.baseRef/);
  ok('--check previews the change and writes nothing');
}

console.log(`\n${passed} checks passed`);
