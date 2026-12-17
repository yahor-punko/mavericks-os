#!/usr/bin/env node
// mavp-publish-assemble.js — assembles the public copy-forward publish tree (T-332).
//
// Reads scripts/publish-manifest.json (T-331) and builds an output directory
// containing:
//   - every `ship` path, byte-for-byte as tracked at HEAD
//   - every `reset` destination, populated from its mapped templates/ starter's
//     HEAD content (so the live-state artifact in the output equals the starter)
//   - nothing else (no `exclude` paths, no untracked/on-disk-only files)
//
// CRITICAL: all file content is sourced from the git index at HEAD via
// `git archive HEAD`, never read from the working-directory disk. This makes
// untracked files (e.g. .claude/settings.local.json, .claude/mcp.json)
// structurally unreachable, regardless of what secrets they may contain on disk.
//
// Before assembling, this script runs the same completeness check as
// check-publish-manifest.js (invoked as a child process) and fails closed
// (exits non-zero, assembles nothing) if any tracked path is unclassified,
// stale, or double-classified.
//
// After assembling, it runs a built-in completeness check on the OUTPUT tree
// in both directions: every manifest ship path + every reset destination must
// be present, and nothing else may be present. Exits non-zero on any mismatch.
//
// Usage: node scripts/mavp-publish-assemble.js <out-dir>
//
// T-550: this script used to default `ship` to [] and `reset` to {} when
// either bucket was absent or mistyped (`Array.isArray(manifest.ship) ?
// manifest.ship : []` / the object-typeof equivalent for `reset`) — the
// same vacuous-GREEN class T-534 round 2 closed for the provenance
// verifier, just reached from a different entry point: instead of
// certifying zero paths, this script would ASSEMBLE zero (or a silently
// narrowed) ship set and report success. loadManifest() below now refuses
// via validateManifestShape() (reused, never re-implemented, from
// mavp-publish-verify-provenance.js — the established shared home for this
// contract) before main() ever reads `manifest.ship`/`manifest.reset`.
// TRUTH ANCHOR for this consumer specifically: the disk manifest compared
// against the HEAD tree extraction below (extractHeadTreeToTemp) — never
// the git index (that is check-publish-manifest.js's job) and never the
// verifier's own HEAD-anchored manifest read (this script's whole point is
// assembling from whatever is CURRENTLY on disk, uncommitted edits
// included, so it must read the disk manifest, not HEAD's).
//
// No external dependencies — uses only Node's `child_process`, `fs`, `path`, `os`.

'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'scripts', 'publish-manifest.json');
const CHECK_SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'check-publish-manifest.js');
const VERIFY_PROVENANCE_SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'mavp-publish-verify-provenance.js');

// T-550 — reused (never re-implemented) from the established shared home;
// see this file's header for why this is the right truth anchor for THIS
// consumer even though the rule itself is shared.
const { validateManifestShape } = require(VERIFY_PROVENANCE_SCRIPT_PATH);

// T-1040 — every git invocation of this script is about REPO_ROOT and nothing
// else. An inherited GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR (or any other
// GIT_-prefixed variable, e.g. an index file or an object directory) steers
// git to a different repository, so the protected roots, the preflight's
// tracked-file list and the HEAD archive would all describe someone else's
// repository while the output directory is checked against the wrong roots.
// Each git call therefore runs with every GIT_-prefixed variable removed and
// with cwd at REPO_ROOT.
function cleanGitEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('GIT_')) env[key] = value;
  }
  return env;
}

function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

function loadManifest() {
  let raw;
  try {
    raw = fs.readFileSync(MANIFEST_PATH, 'utf8');
  } catch (err) {
    fail(`could not read manifest at ${MANIFEST_PATH}: ${err.message}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch (err) {
    fail(`could not parse manifest at ${MANIFEST_PATH}: ${err.message}`);
  }
  const shapeCheck = validateManifestShape(manifest);
  if (!shapeCheck.ok) {
    fail(`manifest at ${MANIFEST_PATH} failed shape validation: ${shapeCheck.reason}`);
  }
  return manifest;
}

// Runs the T-331 completeness check as a child process. Fails closed (exits
// non-zero, assembles nothing) if the manifest does not classify every
// git-tracked path exactly once.
function runPreflightCompletenessCheck() {
  // T-570: pass --if-canonical (T-401) so this preflight stands down (loud
  // SKIP line, exit 0) outside the canonical private repo — a mirror or
  // adopter checkout never tracks the manifest's exclude-keyed paths, so
  // the unflagged completeness claim (every git-tracked path classified
  // exactly once against THIS repo's tracked set) is canonical-only and
  // previously failed closed everywhere else. In the canonical repo this
  // flag is behaviour-neutral: flagged and unflagged output and exit code
  // are identical (verified — see scripts/test-publish-manifest-strict-
  // shape.js's PINNED CONTROL).
  const result = require('node:child_process').spawnSync(
    process.execPath,
    [CHECK_SCRIPT_PATH, '--if-canonical'],
    { cwd: REPO_ROOT, encoding: 'utf8', env: cleanGitEnv() }
  );

  if (result.error) {
    fail(`failed to run completeness check (${CHECK_SCRIPT_PATH}): ${result.error.message}`);
  }

  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);

  if (result.status !== 0) {
    console.error(
      '\nFAIL: preflight manifest completeness check failed (see paths above). ' +
        'Assembling nothing (fail closed).'
    );
    process.exit(result.status === 0 ? 1 : result.status);
  }
}

// Extracts the full HEAD tree (git-index content only, never the working
// directory) into a fresh temp directory via `git archive` + `tar`, and
// returns the temp directory path. Caller is responsible for cleanup.
function extractHeadTreeToTemp() {
  const tempExtractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-publish-head-'));
  const tarPath = path.join(tempExtractDir, '.head-archive.tar');

  execFileSync('git', ['archive', '--format=tar', 'HEAD', '-o', tarPath], {
    cwd: REPO_ROOT,
    env: cleanGitEnv(),
  });
  execFileSync('tar', ['-xf', tarPath, '-C', tempExtractDir]);
  fs.unlinkSync(tarPath);

  return tempExtractDir;
}

// Copies a tracked entry (regular file OR symlink) from the git-archive
// extraction into the output tree, preserving symlinks as symlinks (git
// itself may track symlinks, e.g. `.claude/skills/*` shortcuts). Using
// fs.copyFileSync on a symlink can fail on macOS (ENOTSUP), so symlinks are
// detected via lstat and recreated explicitly instead of dereferenced.
// fs.existsSync() follows symlinks (uses stat), so a dangling or
// relative-outside-tree symlink (e.g. `.claude/skills/*` shortcuts) would
// incorrectly report as absent even though the tracked entry itself exists
// in the extraction. Use lstat so symlink entries themselves count as present.
function pathExists(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

// Resolves `relPath` under `parentDir` and asserts the result stays inside
// `parentDir`, via path.relative: the resolved path only escapes when
// relPath contains ".." segments that walk past parentDir's root, in which
// case the relative result either starts with ".." or is itself absolute
// (path.relative can return an absolute path on some platforms when the two
// paths share no common root). Fails closed (non-zero, no write attempted)
// rather than silently clamping or stripping the offending segments, because
// a manifest entry that tries to escape its parent is a hostile/corrupt
// input, not something to "fix and continue". Applied to BOTH the
// extraction-side source resolution (tempExtractDir) and the output-side
// destination resolution (outDir) for every ship/reset entry — the same
// manifest string is untrusted in both directions.
function resolveContained(parentDir, relPath, label) {
  const resolved = path.join(parentDir, relPath);
  const rel = path.relative(parentDir, resolved);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    fail(
      `${label} "${relPath}" resolves outside of "${parentDir}" (path escape refused). ` +
        'Manifest entries must never contain ".." segments.'
    );
  }
  return resolved;
}

function copyFile(srcPath, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const stat = fs.lstatSync(srcPath);
  if (stat.isSymbolicLink()) {
    const linkTarget = fs.readlinkSync(srcPath);
    fs.rmSync(destPath, { force: true });
    fs.symlinkSync(linkTarget, destPath);
  } else {
    fs.copyFileSync(srcPath, destPath);
  }
}

// Recursively lists all file paths (including symlinks-to-files, matched by
// git's own bookkeeping — git tracks symlinks as blobs) under `dir`, relative
// to `dir`, using '/' as the separator (matching git's path convention).
// Uses lstat semantics (via withFileTypes, which does not follow symlinks)
// so a symlink is listed as its own leaf entry rather than dereferenced.
function listFilesRecursive(dir) {
  const results = [];
  const walk = (current, relPrefix) => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const abs = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        results.push(rel);
      } else if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile()) {
        results.push(rel);
      }
    }
  };
  if (fs.existsSync(dir)) walk(dir, '');
  return results;
}

// T-1040 — resolve a path through its nearest existing ancestor, symlinks
// included. Walks the raw segments left to right: an existing segment is
// replaced by its realpath (so a symlinked spelling is seen as what it is,
// and a ".." after a symlink steps up from the link's TARGET, as the kernel
// does, not from the link's own parent). A segment that does not exist is
// held PENDING: later segments pile up behind it, and a ".." pops the newest
// pending one — so "D/missing/../link/repo" is back on the existing directory
// D after the parent step and "link" is resolved like any other segment,
// instead of being appended lexically behind the first missing name (the
// bypass the second security review found). Whatever is still pending at the
// end does not exist yet and so cannot be a symlink. A dangling symlink or
// any error other than "does not exist" cannot be resolved, so it throws and
// the caller refuses (fail closed).
//
// `endsViaSymlink` names the symlink when the path, after trailing separators
// and "." segments are dropped, ends on a symlink — the spelling whose target
// the recursive removal would empty while leaving the link in place. A path
// that merely passes through a symlink higher up (os.tmpdir() goes through
// /var on macOS) does not set it.
function resolveDetailed(p) {
  const raw = path.isAbsolute(p) ? p : `${process.cwd()}${path.sep}${p}`;
  const segments = raw.split(path.sep).filter((seg) => seg !== '' && seg !== '.');
  let current = path.parse(raw).root;
  const pending = [];
  let endsViaSymlink = null;
  for (const seg of segments) {
    if (seg === '..') {
      if (pending.length > 0) {
        endsViaSymlink = pending.pop().flagBefore;
      } else {
        current = path.dirname(current);
        endsViaSymlink = null;
      }
      continue;
    }
    if (pending.length > 0) {
      pending.push({ seg, flagBefore: endsViaSymlink });
      endsViaSymlink = null;
      continue;
    }
    const next = path.join(current, seg);
    let st = null;
    try {
      st = fs.lstatSync(next);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (st === null) {
      pending.push({ seg, flagBefore: endsViaSymlink });
      endsViaSymlink = null;
      continue;
    }
    // Existing entry: realpath throws ENOENT for a dangling symlink, which
    // propagates — it must not be treated as "does not exist yet".
    const real = fs.realpathSync.native(next);
    endsViaSymlink = st.isSymbolicLink() ? next : null;
    current = real;
  }
  const resolved = pending.length > 0 ? path.join(current, ...pending.map((e) => e.seg)) : current;
  return { resolved, endsViaSymlink };
}

function resolveThroughNearestAncestor(p) {
  return resolveDetailed(p).resolved;
}

function isSameOrInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

const SOURCE_REPO_LABEL = 'the source repository';

// T-1040 — the roots that must survive the recursive removal besides
// REPO_ROOT itself. Run from a LINKED worktree, REPO_ROOT is only that
// worktree: the primary checkout and the shared git directory (which holds
// every worktree's history) live elsewhere and are just as destroyable.
// Asked of git, never guessed from paths; when git cannot name them the
// caller refuses. In an ordinary checkout both answers land on REPO_ROOT or
// inside it, so they add no new refusal there.
function discoverProtectedRoots(repoRoot) {
  const run = (args) =>
    execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanGitEnv() });
  try {
    const common = path.resolve(repoRoot, run(['rev-parse', '--git-common-dir']).trim());
    const ownGitDir = path.resolve(repoRoot, run(['rev-parse', '--git-dir']).trim());
    // The first entry of the porcelain listing is the primary worktree.
    const firstEntry = run(['worktree', 'list', '--porcelain']).split('\n\n')[0].split('\n');
    const named = firstEntry.find((line) => line.startsWith('worktree '));
    if (!common || !named || named.length <= 'worktree '.length) {
      return { ok: false, reason: 'git could not name the primary checkout and the shared git directory (empty answer)' };
    }
    const primary = named.slice('worktree '.length);
    const isBare = firstEntry.includes('bare');
    const linked = fs.realpathSync.native(ownGitDir) !== fs.realpathSync.native(common);
    // A repository whose git directory lives apart from its checkout is
    // listed under the git directory's own path: git names no checkout at
    // all, so from a linked worktree the primary cannot be protected.
    if (linked && !isBare && fs.realpathSync.native(primary) === fs.realpathSync.native(common)) {
      return {
        ok: false,
        reason:
          'git could not name the primary checkout and the shared git directory ' +
          `(it lists the git directory ${primary} where the primary checkout should be)`,
      };
    }
    return {
      ok: true,
      roots: [
        { label: 'the primary checkout of the source repository', path: primary },
        { label: 'the shared git directory of the source repository', path: common },
      ],
    };
  } catch (err) {
    return { ok: false, reason: `git could not name the primary checkout and the shared git directory: ${err.message}` };
  }
}

// T-1040 — THE output-directory check. main() empties the output directory
// recursively, so the output path must never be a protected root (the source
// repository, plus whatever extraRoots names), lie inside one, or CONTAIN one
// (an ancestor passes a startsWith check and would be emptied with the
// repository in it). All paths are resolved through their nearest existing
// ancestor with realpath first, so a symlinked spelling of any of those
// relations is recognised too. An output path whose LAST component is itself
// a symlink is refused outright: the removal would empty the link's target
// and leave the link, which no relation above describes. Returns
// { ok: true, ... } or { ok: false, relation, ... } where relation is
// 'equals' | 'inside' | 'contains' | 'symlink' | 'unresolvable'; never exits,
// so the test can drive it against throwaway paths.
function checkOutputDir(outPath, repoRoot, extraRoots = []) {
  const roots = [{ label: SOURCE_REPO_LABEL, path: repoRoot }, ...extraRoots];
  let out;
  let resolvedRoots;
  try {
    resolvedRoots = roots.map((r) => ({ label: r.label, resolved: resolveThroughNearestAncestor(r.path) }));
    out = resolveDetailed(outPath);
  } catch (err) {
    return { ok: false, relation: 'unresolvable', detail: err.message };
  }
  const resolvedOut = out.resolved;
  // Every root is tested; when several refuse, the most specific relation is
  // reported (equals, then inside, then contains), earlier roots first.
  const rank = { equals: 0, inside: 1, contains: 2 };
  let refusal = null;
  for (const root of resolvedRoots) {
    const base = { resolvedOut, resolvedRoot: root.resolved, label: root.label };
    let relation = null;
    if (resolvedOut === root.resolved) relation = 'equals';
    else if (isSameOrInside(resolvedOut, root.resolved)) relation = 'inside';
    else if (isSameOrInside(root.resolved, resolvedOut)) relation = 'contains';
    if (relation && (refusal === null || rank[relation] < rank[refusal.relation])) {
      refusal = { ok: false, relation, ...base };
    }
  }
  if (refusal) return refusal;
  if (out.endsViaSymlink) {
    return { ok: false, relation: 'symlink', resolvedOut, link: out.endsViaSymlink };
  }
  return { ok: true, resolvedOut, resolvedRoot: resolvedRoots[0].resolved };
}

function outputDirRefusalMessage(outPath, check) {
  const shown = check.resolvedOut && check.resolvedOut !== outPath ? `${outPath} (resolves to ${check.resolvedOut})` : outPath;
  switch (check.relation) {
    case 'equals':
      return `refusing to assemble into ${check.label}: ${shown}`;
    case 'inside':
      return `refusing to assemble into a path inside ${check.label}: ${shown}`;
    case 'contains':
      return (
        `refusing to assemble into a path that contains ${check.label}: ${shown}. ` +
        'The output directory is emptied recursively before assembling, so it would be deleted with it.'
      );
    case 'symlink':
      return (
        `refusing to assemble into a symbolic link: ${check.link} (resolves to ${check.resolvedOut}). ` +
        'The output directory is emptied recursively, which would empty the link target and leave the link. ' +
        'Pass the real directory instead.'
      );
    default:
      return `refusing to assemble: could not resolve the output path ${outPath} (${check.detail}).`;
  }
}

function main() {
  const outDirArg = process.argv[2];
  if (!outDirArg) {
    console.error('Usage: node scripts/mavp-publish-assemble.js <out-dir>');
    process.exit(1);
  }
  const outArgResolved = path.resolve(outDirArg);

  // Guardrail (T-1040): never assemble into the repo itself, a path inside it,
  // or a path that contains it — realpath-resolved, symlinks included — nor
  // into the primary checkout or shared git directory when run from a linked
  // worktree, nor into a symlink. Runs before anything is read, run or deleted.
  const protectedRoots = discoverProtectedRoots(REPO_ROOT);
  if (!protectedRoots.ok) {
    fail(`refusing to assemble: ${protectedRoots.reason}. Without them the output directory cannot be proven safe to empty.`);
  }
  const outCheck = checkOutputDir(outDirArg, REPO_ROOT, protectedRoots.roots);
  if (!outCheck.ok) {
    fail(outputDirRefusalMessage(outArgResolved, outCheck));
  }
  // Everything below empties, creates and fills THIS path — the realpath the
  // check just validated, never the lexical spelling (a ".." after a symlink
  // means a different directory lexically than it does on disk).
  const outDir = outCheck.resolvedOut;

  // T-550 — loadManifest() already refused above (via validateManifestShape)
  // on any malformed shape, so `manifest.ship`/`manifest.reset` are read
  // directly here rather than through the old defaulting idiom.
  const manifest = loadManifest();
  const ship = manifest.ship;
  const reset = manifest.reset;
  // exclude is read for completeness but intentionally never copied.

  console.log('Running preflight manifest completeness check...');
  runPreflightCompletenessCheck();
  console.log('OK: manifest classifies every tracked path exactly once.\n');

  console.log('Extracting HEAD tree from the git index (not the working directory disk)...');
  const tempExtractDir = extractHeadTreeToTemp();

  try {
    // Fresh output directory — remove any stale prior contents so the
    // post-assembly completeness check reflects only this run's output.
    // T-1040: the check repeated on the final path, directly before the
    // recursive removal — nothing between the first check and here may have
    // changed what this path is.
    const finalCheck = checkOutputDir(outDir, REPO_ROOT, protectedRoots.roots);
    if (!finalCheck.ok) {
      fail(outputDirRefusalMessage(outDir, finalCheck));
    }
    if (finalCheck.resolvedOut !== outDir) {
      fail(
        `refusing to assemble: the output path ${outDir} changed while the run was in progress ` +
          `and now resolves to ${finalCheck.resolvedOut}. Nothing was removed.`
      );
    }
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });

    console.log(`Assembling ${ship.length} ship path(s)...`);
    for (const shipPath of ship) {
      const srcPath = resolveContained(tempExtractDir, shipPath, 'ship source path');
      if (!pathExists(srcPath)) {
        fail(
          `ship path "${shipPath}" is registered in the manifest but is not in the committed HEAD tree. ` +
            'The assembler reads committed content only (git archive HEAD), so a file that is only staged or only on disk is invisible to it. ' +
            'Commit the file together with its manifest entry, or remove the entry from the manifest.'
        );
      }
      const destPath = resolveContained(outDir, shipPath, 'ship destination path');
      copyFile(srcPath, destPath);
    }

    const resetDestPaths = Object.keys(reset);
    console.log(`Assembling ${resetDestPaths.length} reset destination(s) from their templates/ starters...`);
    for (const destPath of resetDestPaths) {
      const starterPath = reset[destPath];
      const srcPath = resolveContained(tempExtractDir, starterPath, 'reset starter path');
      if (!pathExists(srcPath)) {
        fail(
          `reset starter "${starterPath}" (for destination "${destPath}") is not in the committed HEAD tree. ` +
            'The assembler reads committed content only (git archive HEAD), so a starter that is only staged or only on disk is invisible to it. ' +
            'Commit the starter together with its manifest entry, or remove the entry from the manifest.'
        );
      }
      const resolvedDestPath = resolveContained(outDir, destPath, 'reset destination path');
      copyFile(srcPath, resolvedDestPath);
    }

    // exclude paths are omitted entirely — no action needed.

    console.log('\nRunning post-assembly completeness check on the output tree...');
    const expected = new Set([...ship, ...resetDestPaths]);
    const actual = new Set(listFilesRecursive(outDir));

    const missingFromOutput = [...expected].filter((p) => !actual.has(p));
    const unexpectedInOutput = [...actual].filter((p) => !expected.has(p));

    let ok = true;
    if (missingFromOutput.length > 0) {
      ok = false;
      console.error(`\nMISSING from assembled output (${missingFromOutput.length}):`);
      for (const p of missingFromOutput.sort()) console.error(`  - ${p}`);
    }
    if (unexpectedInOutput.length > 0) {
      ok = false;
      console.error(`\nUNEXPECTED in assembled output (${unexpectedInOutput.length}):`);
      for (const p of unexpectedInOutput.sort()) console.error(`  - ${p}`);
    }

    if (!ok) {
      console.error('\nFAIL: assembled output does not match manifest ship-set + reset destinations.');
      process.exit(1);
    }

    console.log(
      `OK: assembled output contains exactly the expected ${expected.size} file(s) ` +
        `(ship: ${ship.length}, reset: ${resetDestPaths.length}).`
    );
    console.log(`\nDone. Output written to: ${outDir}`);
    process.exit(0);
  } finally {
    fs.rmSync(tempExtractDir, { recursive: true, force: true });
  }
}

// Exported for the T-505 regression test (test-publish-assemble-containment.js)
// to exercise resolveContained()/pathExists()/copyFile() directly against
// fixture data — mirrors the module.exports pattern already used by
// check-publish-manifest.js. CLI behavior (`node scripts/mavp-publish-assemble.js
// <out-dir>`) is unchanged: main() still runs unconditionally when this file
// is executed directly.
module.exports = { resolveContained, pathExists, copyFile, listFilesRecursive, checkOutputDir, resolveThroughNearestAncestor, discoverProtectedRoots };

if (require.main === module) {
  main();
}
