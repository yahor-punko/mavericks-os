'use strict';
// Unit test: T-1070 — the installer reports a settings-file write that failed, counts it in
// the closing line of the mode and exits non-zero; a clean run is unchanged.
//
// Runs the real mavp-install.js against throwaway projects in a temp directory. Two fixtures
// make a settings write fail even when the test runs as root: a DIRECTORY standing where the
// file belongs (the read and the write both fail with a directory error) and a DANGLING
// SYMLINK whose target sits under a missing directory (the file looks absent, so the
// installer builds its content and the write itself fails). Plain node, no npm deps.
// Expected values come from the task's acceptance criteria, not from observed output:
// every failed settings write prints one line naming the file, the closing line states the
// number of those lines, the closing line is not the success line, the exit status is
// non-zero; with writable files the success lines and exit 0 stay.
//
// The framework-root variable is pinned in the spawn env, and every installer call passes
// the stale-source escape flag (the installer is a means here, not the subject).

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const FRAMEWORK_ROOT = path.join(__dirname, '..');
const INSTALL_SCRIPT = path.join(__dirname, 'mavp-install.js');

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

function run(args, input) {
  const env = Object.assign({}, process.env, { MAVERICKS_HOME: FRAMEWORK_ROOT });
  delete env.MAVERICKS_PROJECT_ROOT;
  const r = spawnSync('node', [INSTALL_SCRIPT, ...args, '--stale-source-ok'], { input: input || '', encoding: 'utf8', env });
  if (r.error) throw r.error;
  return { status: r.status, out: stripAnsi(r.stdout), err: stripAnsi(r.stderr) };
}

/** A project that is already bootstrapped (fresh install run once, writable). */
function bootstrapped(prefix) {
  const dir = scratch(prefix);
  const init = spawnSync('git', ['init', '-q', '-b', 'main', dir], { encoding: 'utf8' });
  assert.strictEqual(init.status, 0, `git init failed: ${init.stderr}`);
  const r = run([dir], 'y\n');
  assert.strictEqual(r.status, 0, `bootstrap install exited ${r.status}: ${r.out}${r.err}`);
  return dir;
}

/** Put a blocker where the settings file belongs: kind 'dir' or 'link'. */
function block(dir, file, kind) {
  const p = path.join(dir, '.claude', file);
  fs.rmSync(p, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(p), { recursive: true });
  if (kind === 'dir') fs.mkdirSync(p);
  else fs.symlinkSync(path.join(dir, 'missing-dir', 'target.json'), p);
}

/** Lines of the output that name `file` and say it was not written. */
function failureLines(out, file) {
  return out.split('\n').filter(l => l.includes(`.claude/${file}`) && !/settings file write\(s\) failed/.test(l) && /not written|could not be written/.test(l));
}

/** The closing line of the mode, the one that states a count when settings writes failed. */
function closingLine(out) {
  const hit = out.split('\n').filter(l => /settings file write\(s\) failed/.test(l));
  assert.strictEqual(hit.length, 1, `expected exactly one closing line with the failure count, got ${JSON.stringify(hit)}\n${out}`);
  return hit[0];
}

/** Common assertions for a mode that ran against a blocked settings file. */
function assertReported(label, r, file) {
  const lines = failureLines(r.out, file);
  assert.ok(lines.length >= 1, `${label}: no line names .claude/${file} as not written\n${r.out}`);
  const closing = closingLine(r.out);
  const n = Number(/(\d+) settings file write\(s\) failed/.exec(closing)[1]);
  assert.strictEqual(n, lines.length, `${label}: closing line says ${n} but ${lines.length} failure line(s) were printed\n${r.out}`);
  assert.doesNotMatch(closing, /complete|is installed in this project/, `${label}: closing line reads as a success: ${closing}`);
  assert.doesNotMatch(r.out, /✓ (Update complete|Hooks-only sync complete|Mavericks is installed)/, `${label}: success line printed\n${r.out}`);
  assert.notStrictEqual(r.status, 0, `${label}: exit status must be non-zero`);
  assert.doesNotMatch(r.err, /install failed/, `${label}: the install must reach its closing line, not abort: ${r.err}`);
}

let passed = 0;
function ok(name) { passed++; console.log(`Test passed: ${name}`); }

// --- fresh install: the write of each settings file fails ---
for (const kind of ['dir', 'link']) {
  for (const file of ['settings.json', 'settings.local.json']) {
    const dir = scratch('mavp-swf-fresh-');
    block(dir, file, kind);
    const r = run([dir], 'y\n');
    assertReported(`fresh ${kind} ${file}`, r, file);
    // the file it did not touch still got its own success line
    const other = file === 'settings.json' ? 'settings.local.json' : 'settings.json';
    assert.ok(r.out.includes(`✓ .claude/${other}`), `fresh ${kind} ${file}: the other settings file must still be written\n${r.out}`);
    ok(`fresh install, ${kind} in place of ${file}: reported, counted, exit ${r.status}`);
  }
}

// --- fresh install with the shared-checkout guard seeded (T-1058): an unwritable
// settings.local.json is still reported, and the success line that names the guard is not printed ---
for (const kind of ['dir', 'link']) {
  const dir = scratch('mavp-swf-guard-');
  block(dir, 'settings.local.json', kind);
  const r = run([dir], 'y\n');
  assertReported(`fresh guard ${kind}`, r, 'settings.local.json');
  assert.strictEqual(failureLines(r.out, 'settings.local.json').length, 1, `fresh guard ${kind}: exactly one failed settings.local.json write\n${r.out}`);
  assert.doesNotMatch(r.out, /✓ \.claude\/settings\.local\.json .*PreToolUse \[shared-checkout guard\]/, `fresh guard ${kind}: the guard success line must not be printed for an unwritten file\n${r.out}`);
  ok(`fresh install with the guard seeded, ${kind} in place of settings.local.json: reported, no guard success line, exit ${r.status}`);
}
{
  const dir = scratch('mavp-swf-guard-clean-');
  const r = run([dir], 'y\n');
  assert.strictEqual(r.status, 0);
  assert.match(r.out, /✓ \.claude\/settings\.local\.json .*PreToolUse \[shared-checkout guard\]/, `writable fresh install: the success line must name the guard\n${r.out}`);
  const local = JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8'));
  const guards = (local.hooks.PreToolUse || []).filter(e => (e.hooks || []).some(h => typeof h.command === 'string' && h.command.startsWith(': mavp-shared-checkout-guard-hook;')));
  assert.strictEqual(guards.length, 1, 'writable fresh install: exactly one seeded guard entry');
  ok('writable fresh install: the guard is seeded and its success line printed');
}

// --- --update: every settings write of the mode that hits the blocked file ---
for (const kind of ['dir', 'link']) {
  for (const file of ['settings.json', 'settings.local.json']) {
    const dir = bootstrapped('mavp-swf-upd-');
    block(dir, file, kind);
    const r = run([dir, '--update']);
    assertReported(`update ${kind} ${file}`, r, file);
    if (file === 'settings.json') {
      // each of the three settings.json writers of --update names itself: defaultMode backfill, deny rules, worktree base
      for (const key of ['permissions.defaultMode', 'permissions.deny', 'worktree.baseRef']) {
        assert.ok(failureLines(r.out, file).some(l => l.includes(key)), `update ${kind} ${file}: no failure line for ${key}\n${r.out}`);
      }
      assert.strictEqual(failureLines(r.out, file).length, 3, 'three failed settings.json writes');
    }
    ok(`--update, ${kind} in place of ${file}: reported, counted, exit ${r.status}`);
  }
  // --no-hooks leaves the two backfills as the only writers of settings.local.json
  const dir = bootstrapped('mavp-swf-nohooks-');
  block(dir, 'settings.local.json', kind);
  const r = run([dir, '--update', '--no-hooks']);
  assertReported(`update --no-hooks ${kind}`, r, 'settings.local.json');
  assert.strictEqual(closingLine(r.out).match(/(\d+) settings file/)[1], '2', 'the reasoning and fallbackModel backfills are two failed writes');
  ok(`--update --no-hooks, ${kind} in place of settings.local.json: both backfills reported, count 2`);
}

// --- --hooks-only ---
for (const kind of ['dir', 'link']) {
  const dir = bootstrapped('mavp-swf-hooks-');
  block(dir, 'settings.local.json', kind);
  const r = run([dir, '--hooks-only']);
  assertReported(`hooks-only ${kind}`, r, 'settings.local.json');
  assert.match(r.out, /0 change\(s\) made to \.claude\/settings\.local\.json/, 'a failed write makes no change');
  ok(`--hooks-only, ${kind} in place of settings.local.json: reported, counted, exit ${r.status}`);
}

// --- writable files: the success lines and exit 0 are unchanged ---
{
  const dir = scratch('mavp-swf-clean-');
  const fresh = run([dir], 'y\n');
  assert.strictEqual(fresh.status, 0);
  assert.match(fresh.out, /✓ Mavericks is installed in this project\./);
  assert.doesNotMatch(fresh.out, /not written|settings file write\(s\) failed/);
  const upd = run([dir, '--update']);
  assert.strictEqual(upd.status, 0);
  assert.match(upd.out, /✓ Update complete\. \d+ file\(s\) synced from mavericks\./);
  assert.doesNotMatch(upd.out, /not written|settings file write\(s\) failed/);
  const hooks = run([dir, '--hooks-only']);
  assert.strictEqual(hooks.status, 0);
  assert.match(hooks.out, /✓ Hooks-only sync complete\. 0 change\(s\) made to \.claude\/settings\.local\.json\./);
  ok('writable files: success lines and exit 0 unchanged in fresh, --update and --hooks-only');
}

// --- invalid JSON: left byte-identical, exit 0, reported (never overwritten) ---
{
  const garbage = '{bad json\n';
  const dir = bootstrapped('mavp-swf-bad-local-');
  fs.writeFileSync(path.join(dir, '.claude', 'settings.local.json'), garbage);
  const r = run([dir, '--update']);
  assert.strictEqual(r.status, 0, 'invalid JSON keeps its exit status');
  assert.match(r.out, /settings\.local\.json is malformed JSON/);
  assert.strictEqual(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8'), garbage);

  const dir2 = bootstrapped('mavp-swf-bad-local-nh-');
  fs.writeFileSync(path.join(dir2, '.claude', 'settings.local.json'), garbage);
  const r2 = run([dir2, '--update', '--no-hooks']);
  assert.strictEqual(r2.status, 0);
  const warn = r2.out.split('\n').filter(l => /settings\.local\.json is malformed JSON/.test(l));
  assert.strictEqual(warn.length, 1, `--no-hooks must report the invalid file exactly once, got ${JSON.stringify(warn)}`);
  assert.strictEqual(fs.readFileSync(path.join(dir2, '.claude', 'settings.local.json'), 'utf8'), garbage);

  const dir3 = bootstrapped('mavp-swf-bad-shared-');
  fs.writeFileSync(path.join(dir3, '.claude', 'settings.json'), garbage);
  const r3 = run([dir3, '--update']);
  assert.strictEqual(r3.status, 0);
  assert.match(r3.out, /settings\.json \(file is not a valid JSON object/);
  assert.strictEqual(fs.readFileSync(path.join(dir3, '.claude', 'settings.json'), 'utf8'), garbage);
  ok('invalid JSON: reported, exit 0, file byte-identical (settings.local.json default and --no-hooks, settings.json)');
}

// --- --strip writes no settings file: non-interactive it removes nothing and exits 1 as before ---
{
  const dir = bootstrapped('mavp-swf-strip-');
  block(dir, 'settings.local.json', 'dir');
  const r = run([dir, '--strip']);
  assert.strictEqual(r.status, 1);
  assert.doesNotMatch(r.out, /not written|settings file write\(s\) failed/);
  assert.ok(fs.statSync(path.join(dir, '.claude', 'settings.local.json')).isDirectory(), 'strip must remove nothing without a TTY');
  ok('--strip: no settings write, no failure line, nothing removed without a TTY');
}

console.log(`\nAll ${passed} install-settings-write-failure tests passed.`);
