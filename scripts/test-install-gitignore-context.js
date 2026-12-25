'use strict';
// Regression test: T-1060 - the installer ignores .mavp/context/ in the project and
// reports bundle files that git still tracks, and never untracks anything itself.
//
// Asserted, against temp fixture projects only (never this repository):
//   A1  a fresh install into a git project leaves .gitignore holding the line once
//   A2  a second install-time ensure (--update) changes nothing in .gitignore
//   B1  --update on a project whose .gitignore lacks the line adds it exactly once
//   B2  a second --update changes nothing; every other line is byte-identical
//   B3  a .gitignore with no trailing newline keeps its last line intact
//   C1  --update with three tracked files under .mavp/context prints one line holding
//       the count 3 and `git rm -r --cached .mavp/context`
//   C2  `git ls-files .mavp/context` is identical before and after, and the exit code
//       is the same as for the same update without tracked files (0)
//   C3  no tracked file there: no such line, exit 0
//   C4  a project that is not a git work tree: no such line, exit 0, line still ensured
//   C5  --update --no-hooks still ensures the line
//   D1  --check prints the would-add line and the tracked-files line and writes
//       nothing (every file byte-identical before and after, .gitignore included)
//   D2  --check on a project that already ignores the folder prints no would-add line
//
// Plain node, no npm deps. Every installer call passes --stale-source-ok (the
// installer is the means here; the behind-upstream guard does a live fetch) and the
// framework-root variable is pinned on every spawn.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const INSTALL_SCRIPT = path.join(__dirname, 'mavp-install.js');
const FRAMEWORK_ROOT = path.resolve(__dirname, '..');
const ENTRY = '.mavp/context/';
const UNTRACK = 'git rm -r --cached .mavp/context';

const cleanup = [];
function scratch(prefix) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanup.push(d);
  return d;
}

const BASE_ENV = Object.assign({}, process.env);
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'MAVERICKS_HOME', 'MAVERICKS_PROJECT_ROOT']) delete BASE_ENV[key];
const ENV = Object.assign({}, BASE_ENV, { MAVERICKS_HOME: FRAMEWORK_ROOT });

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: BASE_ENV });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

function install(dir, extra) {
  const r = spawnSync(process.execPath, [INSTALL_SCRIPT, '--stale-source-ok', ...extra, dir], { encoding: 'utf8', env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

function strip(text) {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

function gitProject(prefix) {
  const d = scratch(prefix);
  git(d, ['init', '-q', '-b', 'main']);
  return d;
}

function lineCount(text, line) {
  return text.split('\n').filter((l) => l.trim() === line).length;
}

function readGitignore(dir) {
  return fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
}

function trackBundles(dir, n) {
  const ctx = path.join(dir, '.mavp', 'context');
  fs.mkdirSync(ctx, { recursive: true });
  for (let i = 1; i <= n; i++) fs.writeFileSync(path.join(ctx, `T-${i}.md`), `bundle ${i}\n`);
  git(dir, ['add', '-f', '--', '.mavp/context']);
}

// Every file under dir except .git, as relative path -> content.
function snapshot(dir) {
  const out = {};
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = fs.readFileSync(p);
    }
  })(dir);
  return out;
}

function trackedReportLines(out) {
  return strip(out).split('\n').filter((l) => l.includes('still tracked by git'));
}

const failures = [];
function check(name, fn) {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`  FAIL ${name}\n       ${String(e.message).split('\n').join('\n       ')}`);
  }
}

// A: fresh install
const fresh = gitProject('mavp-ctx-fresh-');
const freshRun = install(fresh, ['--yes']);
check('A1 fresh install: .gitignore holds the context line exactly once', () => {
  assert.strictEqual(freshRun.status, 0, freshRun.out);
  assert.strictEqual(lineCount(readGitignore(fresh), ENTRY), 1, readGitignore(fresh));
});
check('A2 --update right after install changes nothing in .gitignore', () => {
  const before = readGitignore(fresh);
  const r = install(fresh, ['--update']);
  assert.strictEqual(r.status, 0, r.out);
  assert.strictEqual(readGitignore(fresh), before);
  assert.strictEqual(lineCount(readGitignore(fresh), ENTRY), 1);
});

// B: --update on a .gitignore that lacks the line
const upd = gitProject('mavp-ctx-update-');
assert.strictEqual(install(upd, ['--yes']).status, 0);
const custom = 'node_modules/\n# my own comment\n*.log\n\n.env\n';
fs.writeFileSync(path.join(upd, '.gitignore'), custom);
check('B1 --update adds the line once; other lines byte-identical', () => {
  const r = install(upd, ['--update']);
  assert.strictEqual(r.status, 0, r.out);
  const after = readGitignore(upd);
  assert.strictEqual(lineCount(after, ENTRY), 1, after);
  // the custom text is an exact prefix and the only other additions are the installer's own older entries
  assert.ok(after.startsWith(custom), `custom lines changed:\n${after}`);
  assert.ok(strip(r.out).includes('context bundles added'), r.out);
});
check('B2 a second --update changes nothing', () => {
  const before = snapshot(upd);
  const r = install(upd, ['--update']);
  assert.strictEqual(r.status, 0, r.out);
  assert.strictEqual(readGitignore(upd), before['.gitignore'].toString('utf8'));
  assert.ok(!strip(r.out).includes('context bundles'), 'no gitignore line expected on the second run');
});
check('B3 a .gitignore without a trailing newline keeps its last line', () => {
  const d = gitProject('mavp-ctx-nonl-');
  assert.strictEqual(install(d, ['--yes']).status, 0);
  fs.writeFileSync(path.join(d, '.gitignore'), 'build/\ndist');
  const r = install(d, ['--update']);
  assert.strictEqual(r.status, 0, r.out);
  const after = readGitignore(d);
  assert.ok(after.startsWith('build/\ndist\n'), JSON.stringify(after));
  assert.strictEqual(lineCount(after, ENTRY), 1);
});

// C: tracked-files report
const tracked = gitProject('mavp-ctx-tracked-');
assert.strictEqual(install(tracked, ['--yes']).status, 0);
trackBundles(tracked, 3);
const lsBefore = git(tracked, ['ls-files', '.mavp/context']);
const trackedRun = install(tracked, ['--update']);
check('C1 three tracked bundles: one line with count 3 and the untrack command', () => {
  assert.strictEqual(trackedRun.status, 0, trackedRun.out);
  const lines = trackedReportLines(trackedRun.out);
  assert.strictEqual(lines.length, 1, lines.join('\n'));
  assert.ok(/\b3 file\(s\) under \.mavp\/context\/ are still tracked/.test(lines[0]), lines[0]);
  assert.ok(lines[0].includes(UNTRACK), lines[0]);
});
check('C2 tracked set unchanged and exit code unchanged', () => {
  assert.strictEqual(git(tracked, ['ls-files', '.mavp/context']), lsBefore);
  assert.strictEqual(lsBefore.trim().split('\n').length, 3);
  const clean = gitProject('mavp-ctx-clean-');
  assert.strictEqual(install(clean, ['--yes']).status, 0);
  assert.strictEqual(install(clean, ['--update']).status, trackedRun.status);
});
check('C3 no tracked bundle: no report line, exit 0', () => {
  const d = gitProject('mavp-ctx-none-');
  assert.strictEqual(install(d, ['--yes']).status, 0);
  fs.mkdirSync(path.join(d, '.mavp', 'context'), { recursive: true });
  fs.writeFileSync(path.join(d, '.mavp', 'context', 'T-1.md'), 'untracked bundle\n');
  const r = install(d, ['--update']);
  assert.strictEqual(r.status, 0, r.out);
  assert.deepStrictEqual(trackedReportLines(r.out), []);
});
check('C4 not a git work tree: no report line, exit 0, line still ensured', () => {
  const d = scratch('mavp-ctx-nogit-');
  const first = install(d, ['--yes']);
  assert.strictEqual(first.status, 0, first.out);
  assert.ok(!fs.existsSync(path.join(d, '.git')));
  fs.writeFileSync(path.join(d, '.gitignore'), 'x/\n');
  const r = install(d, ['--update']);
  assert.strictEqual(r.status, 0, r.out);
  assert.deepStrictEqual(trackedReportLines(r.out), []);
  assert.strictEqual(lineCount(readGitignore(d), ENTRY), 1);
});
check('C5 --update --no-hooks still ensures the line', () => {
  const d = gitProject('mavp-ctx-nohooks-');
  assert.strictEqual(install(d, ['--yes']).status, 0);
  fs.writeFileSync(path.join(d, '.gitignore'), 'x/\n');
  const r = install(d, ['--update', '--no-hooks']);
  assert.strictEqual(r.status, 0, r.out);
  assert.strictEqual(lineCount(readGitignore(d), ENTRY), 1, readGitignore(d));
});

// D: --check preview
check('D1 --check previews the addition and the report and writes nothing', () => {
  const d = gitProject('mavp-ctx-check-');
  assert.strictEqual(install(d, ['--yes']).status, 0);
  trackBundles(d, 3);
  fs.writeFileSync(path.join(d, '.gitignore'), 'x/\n');
  const before = snapshot(d);
  const lsB = git(d, ['ls-files']);
  const r = install(d, ['--check']);
  const text = strip(r.out);
  assert.ok(/would add\s+\.gitignore \(\.mavp\/context\/ context bundles would be added\)/.test(text), text);
  const lines = trackedReportLines(r.out);
  assert.strictEqual(lines.length, 1, lines.join('\n'));
  assert.ok(/\b3 file\(s\)/.test(lines[0]) && lines[0].includes(UNTRACK), lines[0]);
  const after = snapshot(d);
  assert.deepStrictEqual(Object.keys(after).sort(), Object.keys(before).sort());
  for (const k of Object.keys(before)) assert.ok(before[k].equals(after[k]), `${k} changed under --check`);
  assert.strictEqual(git(d, ['ls-files']), lsB);
});
check('D2 --check where the folder is already ignored prints no would-add line', () => {
  const d = gitProject('mavp-ctx-check2-');
  assert.strictEqual(install(d, ['--yes']).status, 0);
  const r = install(d, ['--check']);
  assert.ok(!strip(r.out).includes('context bundles'), strip(r.out));
  assert.deepStrictEqual(trackedReportLines(r.out), []);
});

for (const d of cleanup) {
  try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
}
if (failures.length) {
  console.log(`\n${failures.length} check(s) failed: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('\nall checks passed');
