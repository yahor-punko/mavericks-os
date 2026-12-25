'use strict';
// Regression test: T-577 — mavp-install.js seeds/merges VS Code exclusion
// settings for .claude/worktrees.
//
// Field report 2026-08-02: the harness creates a `.claude/worktrees/agent-*`
// directory per background sub-agent and never removes it. Unexcluded, VS
// Code's file explorer, search index, and file watcher all surface the
// accumulated worktrees, and its Git extension has been observed treating the
// pile as (or alongside) real repository state.
//
// mergeVscodeWorktreeExclusions() in mavp-install.js additively/idempotently
// merges three keys into the target project's .vscode/settings.json:
// files.exclude, search.exclude, files.watcherExclude — each carrying the
// managed `.claude/worktrees` glob set to `true` — following the
// mergeManagedHooks() precedent: never touches unrelated keys, never
// overwrites a pre-existing conflicting value for the managed sub-key
// (prints a notice instead), and is a no-op on a second run.
//
// This test asserts:
//   1. fresh-install creation: a fresh `mavp-install.js <scratch>` run creates
//      .vscode/settings.json with all three managed keys, each carrying the
//      expected glob pattern set to `true`.
//   2. merge preserving unrelated user keys: an existing .vscode/settings.json
//      with unrelated top-level keys and unrelated sub-entries under a
//      managed key survives byte-identical alongside the newly-added glob.
//   3. second-run no-op: calling the merge twice leaves the file byte-identical
//      after the second call, and the second call reports 0 changes.
//   4. conflict-preserved-with-notice: a pre-existing conflicting value
//      (not `true`) for the managed glob sub-key is left untouched, and a
//      notice is printed rather than the value being silently overwritten.
//   5. (T-1074) a failed read or write of .vscode/settings.json (a regular file where
//      .vscode belongs, a directory where settings.json belongs) is reported through
//      the installer's settings-write reporting: one "not written" line naming the
//      file with the error code, the closing line counts it, the exit status is 1, and
//      the later steps still run (fresh: pre-commit hook and core.hooksPath; --update:
//      the permissions.deny entries). A malformed file keeps its warning, is not
//      counted and leaves the exit status at 0.
//
// Plain node, no npm deps.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const {
  mergeVscodeWorktreeExclusions,
  VSCODE_WORKTREES_EXCLUDE_PATTERN,
  VSCODE_WORKTREES_WATCHER_EXCLUDE_PATTERN,
} = require('./mavp-install.js');

const INSTALL_SCRIPT = path.join(__dirname, 'mavp-install.js');

function makeScratchDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function readVscodeSettings(scratch) {
  return JSON.parse(fs.readFileSync(path.join(scratch, '.vscode', 'settings.json'), 'utf8'));
}

function withCapturedConsole(fn) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => {
    lines.push(args.join(' '));
  };
  try {
    const result = fn();
    return { result, lines };
  } finally {
    console.log = original;
  }
}

const cleanupDirs = [];
function trackedScratchDir(prefix) {
  const dir = makeScratchDir(prefix);
  cleanupDirs.push(dir);
  return dir;
}

try {
  // ============================================================
  // Assertion 1: fresh-install creation via the full installer entrypoint —
  // proves the wiring into main(), not just the unit-level function.
  // ============================================================
  const freshScratch = trackedScratchDir('mavp-vscode-fresh-');
  execFileSync('node', [INSTALL_SCRIPT, freshScratch, '--stale-source-ok'], { encoding: 'utf8' });

  const freshSettingsPath = path.join(freshScratch, '.vscode', 'settings.json');
  assert.ok(fs.existsSync(freshSettingsPath), 'FAIL: fresh install did not create .vscode/settings.json');
  const freshSettings = readVscodeSettings(freshScratch);
  assert.strictEqual(
    freshSettings['files.exclude'][VSCODE_WORKTREES_EXCLUDE_PATTERN],
    true,
    'FAIL: fresh install did not seed files.exclude with the worktrees pattern'
  );
  assert.strictEqual(
    freshSettings['search.exclude'][VSCODE_WORKTREES_EXCLUDE_PATTERN],
    true,
    'FAIL: fresh install did not seed search.exclude with the worktrees pattern'
  );
  assert.strictEqual(
    freshSettings['files.watcherExclude'][VSCODE_WORKTREES_WATCHER_EXCLUDE_PATTERN],
    true,
    'FAIL: fresh install did not seed files.watcherExclude with the deep-glob worktrees pattern'
  );
  console.log('Assertion 1 passed: fresh install creates .vscode/settings.json with the three managed keys');

  // ============================================================
  // Assertion 2: merge preserving unrelated user keys (unit-level, direct
  // function call — deterministic control over the starting shape).
  // ============================================================
  const mergeScratch = trackedScratchDir('mavp-vscode-merge-');
  fs.mkdirSync(path.join(mergeScratch, '.vscode'), { recursive: true });
  const preExisting = {
    'editor.tabSize': 2,
    'files.exclude': { '**/node_modules': true, '**/.git': true },
    'search.exclude': { '**/dist': true },
  };
  fs.writeFileSync(
    path.join(mergeScratch, '.vscode', 'settings.json'),
    JSON.stringify(preExisting, null, 2) + '\n',
    'utf8'
  );

  const changeCount2 = mergeVscodeWorktreeExclusions(mergeScratch);
  const afterMerge = readVscodeSettings(mergeScratch);

  assert.strictEqual(afterMerge['editor.tabSize'], 2, 'FAIL: unrelated top-level key was not preserved');
  assert.strictEqual(
    afterMerge['files.exclude']['**/node_modules'],
    true,
    'FAIL: unrelated pre-existing files.exclude sub-entry (**/node_modules) was not preserved'
  );
  assert.strictEqual(
    afterMerge['files.exclude']['**/.git'],
    true,
    'FAIL: unrelated pre-existing files.exclude sub-entry (**/.git) was not preserved'
  );
  assert.strictEqual(
    afterMerge['search.exclude']['**/dist'],
    true,
    'FAIL: unrelated pre-existing search.exclude sub-entry (**/dist) was not preserved'
  );
  assert.strictEqual(
    afterMerge['files.exclude'][VSCODE_WORKTREES_EXCLUDE_PATTERN],
    true,
    'FAIL: files.exclude worktrees pattern was not added during merge'
  );
  assert.strictEqual(
    afterMerge['search.exclude'][VSCODE_WORKTREES_EXCLUDE_PATTERN],
    true,
    'FAIL: search.exclude worktrees pattern was not added during merge'
  );
  assert.strictEqual(
    afterMerge['files.watcherExclude'][VSCODE_WORKTREES_WATCHER_EXCLUDE_PATTERN],
    true,
    'FAIL: files.watcherExclude worktrees pattern was not added during merge (key was absent before)'
  );
  assert.strictEqual(changeCount2, 3, 'FAIL: expected exactly 3 key additions (files.exclude, search.exclude, files.watcherExclude)');
  console.log('Assertion 2 passed: merge preserves unrelated top-level keys and unrelated sub-entries under managed keys');

  // ============================================================
  // Assertion 3: second-run no-op (idempotent).
  // ============================================================
  const beforeSecondRun = fs.readFileSync(path.join(mergeScratch, '.vscode', 'settings.json'), 'utf8');
  const changeCountSecond = mergeVscodeWorktreeExclusions(mergeScratch);
  const afterSecondRun = fs.readFileSync(path.join(mergeScratch, '.vscode', 'settings.json'), 'utf8');
  assert.strictEqual(changeCountSecond, 0, 'FAIL: second run reported non-zero changes — not idempotent');
  assert.strictEqual(afterSecondRun, beforeSecondRun, 'FAIL: second run produced a diff in .vscode/settings.json — not idempotent');
  console.log('Assertion 3 passed: second run is a no-op (0 changes, byte-identical file)');

  // ============================================================
  // Assertion 4: conflict-preserved-with-notice.
  // ============================================================
  const conflictScratch = trackedScratchDir('mavp-vscode-conflict-');
  fs.mkdirSync(path.join(conflictScratch, '.vscode'), { recursive: true });
  const conflictSeed = {
    'files.exclude': { [VSCODE_WORKTREES_EXCLUDE_PATTERN]: false },
  };
  fs.writeFileSync(
    path.join(conflictScratch, '.vscode', 'settings.json'),
    JSON.stringify(conflictSeed, null, 2) + '\n',
    'utf8'
  );

  const { result: conflictChangeCount, lines: conflictLines } = withCapturedConsole(() =>
    mergeVscodeWorktreeExclusions(conflictScratch)
  );
  const afterConflict = readVscodeSettings(conflictScratch);
  assert.strictEqual(
    afterConflict['files.exclude'][VSCODE_WORKTREES_EXCLUDE_PATTERN],
    false,
    'FAIL: pre-existing conflicting value (false) was overwritten — must be left untouched'
  );
  // search.exclude and files.watcherExclude were absent from the seed, so they
  // ARE added — only the genuinely conflicting sub-key is skipped.
  assert.strictEqual(conflictChangeCount, 2, 'FAIL: expected exactly 2 additions (search.exclude, files.watcherExclude) alongside the 1 preserved conflict');
  const noticeLine = conflictLines.find(l => l.includes('notice') && l.includes(VSCODE_WORKTREES_EXCLUDE_PATTERN));
  assert.ok(noticeLine, `FAIL: no notice line printed for the conflicting files.exclude value; got lines: ${JSON.stringify(conflictLines)}`);
  console.log('Assertion 4 passed: pre-existing conflicting value left untouched, notice printed:', noticeLine);

  // ============================================================
  // Assertion 5 (bonus — --update wiring): merge also runs on --update against
  // an already-bootstrapped project, same idempotent contract.
  // ============================================================
  const updateScratch = trackedScratchDir('mavp-vscode-update-');
  execFileSync('node', [INSTALL_SCRIPT, updateScratch, '--stale-source-ok'], { encoding: 'utf8' });
  // Remove the freshly-seeded .vscode/settings.json to simulate an older
  // bootstrap that pre-dates this feature, then run --update.
  fs.rmSync(path.join(updateScratch, '.vscode'), { recursive: true, force: true });
  assert.ok(!fs.existsSync(path.join(updateScratch, '.vscode', 'settings.json')), 'sanity: .vscode removed before --update');
  execFileSync('node', [INSTALL_SCRIPT, '--update', updateScratch, '--stale-source-ok'], { encoding: 'utf8' });
  const updateSettings = readVscodeSettings(updateScratch);
  assert.strictEqual(
    updateSettings['files.exclude'][VSCODE_WORKTREES_EXCLUDE_PATTERN],
    true,
    'FAIL: --update did not (re-)seed files.exclude worktrees pattern'
  );
  console.log('Assertion 5 passed: --update merges the same VS Code exclusions into an already-bootstrapped project');

  // ============================================================
  // Assertion 6 (T-1074): a failed read or write of .vscode/settings.json is reported and
  // the installer finishes its run. Expected values come from the acceptance criteria:
  // one "not written" line naming .vscode/settings.json with the error code, the closing
  // line states the count, exit status 1, no "install failed", and the steps after the
  // merge still run.
  // ============================================================
  // eslint-disable-next-line no-control-regex
  const stripAnsi = t => t.replace(/\u001b\[[0-9;]*m/g, '');
  const runInstaller = (args) => {
    const env = Object.assign({}, process.env, { MAVERICKS_HOME: path.join(__dirname, '..') });
    delete env.MAVERICKS_PROJECT_ROOT;
    const r = spawnSync('node', [INSTALL_SCRIPT, ...args, '--stale-source-ok'], { input: 'y\n', encoding: 'utf8', env });
    if (r.error) throw r.error;
    return { status: r.status, out: stripAnsi(r.stdout), err: stripAnsi(r.stderr) };
  };
  const gitRepo = (prefix) => {
    const dir = trackedScratchDir(prefix);
    const init = spawnSync('git', ['init', '-q', '-b', 'main', dir], { encoding: 'utf8' });
    assert.strictEqual(init.status, 0, `git init failed: ${init.stderr}`);
    return dir;
  };
  // kind 'file': .vscode is a regular file; kind 'dir': .vscode/settings.json is a directory.
  const blockVscode = (dir, kind) => {
    if (kind === 'file') {
      fs.writeFileSync(path.join(dir, '.vscode'), 'not a directory\n', 'utf8');
    } else {
      fs.mkdirSync(path.join(dir, '.vscode', 'settings.json'), { recursive: true });
    }
  };
  const assertReportedVscode = (label, r) => {
    const named = r.out.split('\n').filter(l => l.includes('not written') && l.includes('.vscode/settings.json'));
    assert.strictEqual(named.length, 1, `FAIL ${label}: expected exactly one not-written line naming .vscode/settings.json, got ${JSON.stringify(named)}\n${r.out}`);
    assert.match(named[0], /\b(ENOTDIR|EISDIR)\b/, `FAIL ${label}: the line must carry the error code: ${named[0]}`);
    const closing = r.out.split('\n').filter(l => /settings file write\(s\) failed/.test(l));
    assert.strictEqual(closing.length, 1, `FAIL ${label}: expected exactly one closing line with the count, got ${JSON.stringify(closing)}\n${r.out}`);
    assert.match(closing[0], /\b1 settings file write\(s\) failed/, `FAIL ${label}: the closing line must count 1 failure: ${closing[0]}`);
    assert.doesNotMatch(r.err, /install failed/, `FAIL ${label}: the run must reach its closing line, not abort: ${r.err}`);
    assert.strictEqual(r.status, 1, `FAIL ${label}: exit status must be 1, got ${r.status}`);
  };

  for (const kind of ['file', 'dir']) {
    // fresh install: the later steps (hook files, core.hooksPath) must still run
    const freshBlocked = gitRepo('mavp-vscode-blocked-fresh-');
    blockVscode(freshBlocked, kind);
    const rf = runInstaller([freshBlocked]);
    assertReportedVscode(`fresh, ${kind}`, rf);
    assert.ok(fs.existsSync(path.join(freshBlocked, '.claude', 'hooks', 'pre-commit')), `FAIL fresh, ${kind}: .claude/hooks/pre-commit was not installed after the failed VS Code write`);
    const hp = spawnSync('git', ['config', 'core.hooksPath'], { cwd: freshBlocked, encoding: 'utf8' });
    assert.strictEqual(hp.stdout.trim(), '.claude/hooks/', `FAIL fresh, ${kind}: core.hooksPath was not set`);

    // --update: the steps after the merge (permissions backfill and deny rules) must still run
    const updBlocked = gitRepo('mavp-vscode-blocked-update-');
    const boot = runInstaller([updBlocked]);
    assert.strictEqual(boot.status, 0, `bootstrap install exited ${boot.status}: ${boot.out}${boot.err}`);
    fs.rmSync(path.join(updBlocked, '.vscode'), { recursive: true, force: true });
    blockVscode(updBlocked, kind);
    const sharedPath = path.join(updBlocked, '.claude', 'settings.json');
    const shared = JSON.parse(fs.readFileSync(sharedPath, 'utf8'));
    if (shared.permissions) delete shared.permissions.deny;
    fs.writeFileSync(sharedPath, JSON.stringify(shared, null, 2) + '\n', 'utf8');
    const ru = runInstaller(['--update', updBlocked]);
    assertReportedVscode(`--update, ${kind}`, ru);
    const sharedAfter = JSON.parse(fs.readFileSync(sharedPath, 'utf8'));
    assert.ok(sharedAfter.permissions && Array.isArray(sharedAfter.permissions.deny) && sharedAfter.permissions.deny.length > 0,
      `FAIL --update, ${kind}: permissions.deny entries are missing from .claude/settings.json after the failed VS Code write`);
  }
  console.log('Assertion 6 passed: a failed .vscode/settings.json read or write is reported, counted, exits 1, and the run finishes its remaining steps');

  // Malformed and non-object files keep their warning: not counted, exit status unchanged.
  for (const [label, body] of [['malformed JSON', '{ not json'], ['non-object JSON', '[1, 2]']]) {
    const dir = gitRepo('mavp-vscode-malformed-');
    fs.mkdirSync(path.join(dir, '.vscode'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.vscode', 'settings.json'), body, 'utf8');
    const r = runInstaller([dir]);
    assert.strictEqual(r.status, 0, `FAIL ${label}: exit status must stay 0, got ${r.status}\n${r.out}${r.err}`);
    assert.ok(/WARNING:.*\.vscode\/settings\.json is (malformed JSON|not a JSON object)/.test(r.out), `FAIL ${label}: the existing warning is missing\n${r.out}`);
    assert.doesNotMatch(r.out, /not written|settings file write\(s\) failed/, `FAIL ${label}: must not be counted as a failed write\n${r.out}`);
    assert.strictEqual(fs.readFileSync(path.join(dir, '.vscode', 'settings.json'), 'utf8'), body, `FAIL ${label}: the file must be left as written`);
  }
  console.log('Assertion 6b passed: a malformed or non-object .vscode/settings.json keeps its warning, is not counted, exit 0');

  console.log('\nAll T-577 VS Code worktree-exclusion assertions passed.');
} finally {
  for (const dir of cleanupDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
