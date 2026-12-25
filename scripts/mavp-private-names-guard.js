#!/usr/bin/env node
// mavp-declared-in: .claude/rules/scripts.md :: Shipped secret-string discipline
// mavp-private-names-guard.js — commit-time private-name backstop (T-600).
//
// A colliding private identifier merged in wave 72 surfaced two waves later
// as an aborted release build. The root cause was DETECTION LATENCY, not a
// missing rule: the publish gate (scripts/mavp-publish-scan.js) already
// catches this class, but it only runs at release time, and it was not run
// between merge and release. This guard closes the latency gap by running
// the SAME detection categories at COMMIT time, in the canonical repo only.
//
// Scope — STAGED ship-classified files ONLY, not the whole tracked ship set:
//   - an unstaged edit must never block an unrelated commit
//   - the incident class is a colliding identifier BEING COMMITTED
//   - the full-set sweep stays the publish gate's job (mavp-publish-scan.js
//     against an assembled tree) — this script never assembles a tree
//   - this keeps the guard O(staged files), not O(tracked files)
//
// Scans PATHS as well as CONTENTS, reusing scanEntryPath (T-601) from
// mavp-publish-scan.js — a commit-time gate that only scanned contents would
// be born with the exact blind spot T-601 just closed at publish time. Per
// scanEntryPath's own doc comment, this is exactly the shape it was designed
// for: no assembled tree exists at commit time, so the same repo-relative
// staged path string is passed for both its `identityPath` and `relPath`
// arguments.
//
// Names source — a gitignored `.mavp/private-names` file (entries separated
// by commas or line breaks, so one name per line works as well as a single
// comma-separated line; the line breaks include the line separator, the
// paragraph separator, the next-line control, the vertical tab and the form
// feed beside LF, CR LF and a lone CR (T-1078); parsed by parsePrivateNamesList(), the one parser
// every names source goes through, T-1068), with the
// existing MAVP_PRIVATE_NAMES env var as fallback via resolvePrivateNames().
// The real names list can never live in a tracked file (that would defeat
// its own purpose), which is exactly why no shipped CI test can catch this
// class — only a canonical-repo-local mechanism can.
//
// Two independent gates decide whether this guard has anything to scan, and
// they are NOT the same gate:
//
//   1. scripts/publish-manifest.json (the ship-classification list) is the
//      ONLY thing that makes this guard fully inert. Without it there is no
//      way to know which staged files are ship-classified, so there is
//      nothing to scan against — SKIP.
//   2. The gitignored names source (.mavp/private-names, or the
//      MAVP_PRIVATE_NAMES env var fallback) controls ONE category only —
//      the runtime-supplied "Private repo name" category. Its absence never
//      skips the run: buildCategories() with an empty name list still
//      returns every always-on, shape-based category — a token-shape
//      category, a credential-header category, a category describing an
//      absolute user-home-directory filesystem path (never spelled out here
//      as a literal pattern — see .claude/rules/scripts.md "Shipped
//      secret-string discipline"; the pattern itself lives only in
//      mavp-publish-scan.js), and an email-address category — and this
//      guard runs all of them against every staged ship-classified file
//      regardless of whether any private name is known.
//
// This matters precisely because the names file is gitignored and therefore
// absent from every linked worktree: worktrees are where all developer
// content is authored. A guard that stood down entirely for that reason
// would scan nothing at the one place scanning matters most. With a
// manifest present (checked into every clone, worktree included) and no
// names source, this guard is NOT inert — it scans staged ship-classified
// files against every always-on category; only the private-name category is
// unavailable. The OK/BLOCKED lines below name exactly which categories ran
// on a given commit, so that scope is never left implicit.
//
// Failure mode — CONSERVATIVE. This guard runs inside a blocking pre-commit
// hook on THIS repo's own commits, including this task's own commits. A bug
// here that throws must never block every commit in the repo — so main() is
// wrapped in a top-level try/catch that fails OPEN (exits 0, prints a
// warning) on any unexpected internal error. A commit is blocked only by an
// actual, positively-identified finding, or by a names list that cannot be
// parsed (T-1078 fix round: the parse refusal is a known, operator-fixable
// condition, not a crash, and failing open on it would let a commit holding a
// private name through and skip every other category too).
//
// No external dependencies — reuses mavp-publish-scan.js's exported scanning
// primitives (never duplicates their logic) plus Node's `fs`/`path`/
// `child_process`.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  scanTextAgainstCategories,
  scanEntryPath,
  buildCategories,
  resolvePrivateNames,
  PATH_LOCATION_MARKER,
} = require('./mavp-publish-scan.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const NAMES_FILE = path.join(REPO_ROOT, '.mavp', 'private-names');
const MANIFEST_PATH = path.join(REPO_ROOT, 'scripts', 'publish-manifest.json');

// Reads the names-source file's raw content (trimmed), or null when the file
// does not exist. Returning null (not '') on absence matters: it lets
// resolvePrivateNames() fall through to the MAVP_PRIVATE_NAMES env var
// fallback exactly the way its own cliValue-vs-undefined contract expects —
// see mavp-publish-scan.js's resolvePrivateNames() doc comment.
function readNamesFileRaw() {
  try {
    return fs.readFileSync(NAMES_FILE, 'utf8').trim();
  } catch {
    return null;
  }
}

// Loads the manifest's `ship` array, or null when no manifest exists at all
// (adopter repos, worktrees, the public mirror — this guard has nothing to
// classify staged files against there, so callers treat null as "inert").
function loadShipList() {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  } catch {
    return null;
  }
  return Array.isArray(manifest.ship) ? manifest.ship : [];
}

// A staged path is ship-classified when it exactly matches a `ship` entry,
// or sits nested under a `ship` entry that names a directory (the assembler
// copies ship directories recursively — see mavp-publish-assemble.js).
function isShipClassified(relPath, shipList) {
  for (const entry of shipList) {
    if (relPath === entry) return true;
    if (relPath.startsWith(`${entry}/`)) return true;
  }
  return false;
}

// Returns the list of staged (index) paths that are Added/Copied/Modified/
// Renamed — i.e. paths whose STAGED content is about to be committed. Pure
// deletions (D) are deliberately excluded: a deleted path has no staged
// content left to scan, and scanning its path string alone would be a
// no-value false-positive surface (a private name in a path that is being
// REMOVED from the tree is not a new leak).
function getStagedFiles() {
  const out = execFileSync(
    'git',
    ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-M'],
    { cwd: REPO_ROOT, encoding: 'utf8' }
  );
  return out.split('\n').filter(Boolean);
}

// Reads a staged path's STAGED (index) blob content via `git show :<path>` —
// never the working-tree copy, which could differ from what is about to be
// committed. Returns null for anything unreadable as UTF-8 text (binary
// blobs, etc.) — the caller still runs the path-string scan for such files,
// just skips the content scan.
function readStagedContent(relPath) {
  try {
    return execFileSync('git', ['show', `:${relPath}`], { cwd: REPO_ROOT, encoding: 'utf8' });
  } catch {
    return null;
  }
}

function runGuard() {
  // The manifest is the ONLY thing that makes this guard fully inert — see
  // the file header. Checked first so the always-on categories below get a
  // chance to run even when the names source is absent.
  const shipList = loadShipList();
  if (shipList === null) {
    console.log('SKIP: mavp-private-names-guard — no scripts/publish-manifest.json — inert.');
    return 0;
  }

  // Only the names-parse step is wrapped. A names source that cannot be parsed
  // (T-510 punctuation-only entry, T-1078 control or invisible format character
  // inside a name) would otherwise narrow the detection set unnoticed, so it
  // fails CLOSED: the commit is blocked, with the position-only message the
  // parser built (the entry itself is never in it). Every OTHER throw still
  // reaches main()'s fail-open catch below.
  let privateNames;
  try {
    privateNames = resolvePrivateNames(readNamesFileRaw());
  } catch (err) {
    console.error(
      `BLOCKED: mavp-private-names-guard — the private-names list cannot be parsed, so this commit is ` +
        `refused rather than scanned against a silently narrowed list (no other category was scanned).\n` +
        `${err && err.message}\n` +
        'Remedy: fix the names file (.mavp/private-names, or the MAVP_PRIVATE_NAMES variable) at the ' +
        'position(s) named above, then commit again.'
    );
    return 1;
  }
  const categories = buildCategories(privateNames);
  const categoryNames = categories.map((c) => c.name).join(', ');

  const staged = getStagedFiles();
  const shipStaged = staged.filter((relPath) => isShipClassified(relPath, shipList));

  const findings = [];
  for (const relPath of shipStaged) {
    // Path scan first (T-601 dependency) — runs regardless of whether the
    // content scan below succeeds, so a leak in the NAME alone is caught
    // even for binary/unreadable files.
    scanEntryPath(relPath, relPath, findings, categories);

    const content = readStagedContent(relPath);
    if (content === null) continue;
    const lines = content.split(/\r\n|\r|\n/);
    for (let i = 0; i < lines.length; i++) {
      scanTextAgainstCategories(relPath, i + 1, lines[i], findings, categories);
    }
  }

  if (findings.length === 0) {
    console.log(
      `OK: mavp-private-names-guard — scanned ${shipStaged.length} staged ship-classified ` +
        `file(s) against [${categoryNames}] — zero findings.`
    );
    return 0;
  }

  console.error(
    `FOUND ${findings.length} finding(s) in staged file(s) (categories scanned: ${categoryNames}):\n`
  );
  for (const f of findings) {
    const loc = f.line === PATH_LOCATION_MARKER ? `${f.file} (${PATH_LOCATION_MARKER})` : `${f.file}:${f.line}`;
    console.error(`  [${f.category}] ${loc}  ${f.match}`);
  }
  console.error('\nBLOCKED: secret/private-reference finding in staged ship-classified file(s) — see above.');
  return 1;
}

function main() {
  let exitCode;
  try {
    exitCode = runGuard();
  } catch (err) {
    // Conservative failure mode (see file header): an internal bug in this
    // guard must never block every commit in the repo. Fail OPEN, loudly.
    console.error(
      `WARNING: mavp-private-names-guard crashed unexpectedly (${err && err.message}) — ` +
        'failing open (not blocking this commit).'
    );
    process.exit(0);
  }
  process.exit(exitCode);
}

module.exports = {
  readNamesFileRaw,
  loadShipList,
  isShipClassified,
  getStagedFiles,
  readStagedContent,
  runGuard,
};

if (require.main === module) {
  main();
}
