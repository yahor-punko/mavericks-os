'use strict';
// mavp-corpus-guard: always-run
// mavp-declared-in: .claude/rules/scripts.md :: CI paths-ignore is the push gate's bypass list.
// Corpus-wide guard: run-tests.js appends this to every --filter run (.claude/rules/scripts.md).
// T-963 — pins CI's two paths-ignore lists (.github/workflows/ci.yml).
//
// WHY: the push list is the bypass set shared by CI and the pre-push
// suite-receipt gate (scripts/mavp-suite-receipt.js reads the push list only).
// Every entry must be a path that never ships a byte and whose content no test
// verdict depends on. This guard turns "someone widened the list" and "someone
// made a test read a bypassed file" into a red test instead of a silently
// skipped CI run.
//
// ASSERTIONS
//   A1  the push list equals the pinned eight entries, and the pull_request
//       list equals the push list (an entry on pull_request alone changes
//       nothing for the gate, so the two are pinned together).
//   A2  no `ship` path of scripts/publish-manifest.json matches any pattern
//       (a bypassed path that ships would let shipped bytes change unverified).
//   A3  for each literal entry that is an `exclude` key of the manifest, the
//       per-file mention count of its basename stem across every scripts/*.js
//       file and every file under .claude/hooks/ equals the pinned table below
//       (this file is excluded from the scan: it names the stem by design).
//
// WHAT THIS CANNOT SEE: A3 counts textual mentions. It cannot see a generic
// tree walker that opens the entry without naming it, or a git-mediated reader
// (the publish-build test's sentinel `git grep` over HEAD and the `git archive`
// of HEAD in mavp-publish-assemble.js both touch the ledger's bytes today; no
// verdict depends on either). The invariant is therefore an equivalence under
// today's conditions, not a proof; the reopen conditions are listed at the push
// list in ci.yml.
//
// This guard never opens or stats the ledger itself: it reads only ci.yml, the
// manifest, and the text of scripts/*.js and .claude/hooks/*. It must also run
// in the mirror's assembled tree, where the ledger is absent.
//
// Plain node, no npm deps.

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.join(__dirname, '..');
const { parsePathsIgnore, matchesAnyPattern } = require('./mavp-suite-receipt.js');

const PINNED_LIST = [
  'BACKLOG.md',
  'TASK_STATUS.md',
  'PROCESS_STATE.md',
  'PROCESS_STATE.json',
  'EXECUTION_LOG.md',
  'HANDOFF.md',
  'SKILL_PROPOSALS/**',
  'docs/core/GATE_LEDGER.md',
];

// Pinned per-file mention counts of the stem of each literal exclude-classified
// entry (key: the entry's path). Re-derived 2026-12-12 at T-963: every current
// mention is a code comment or a printed string that names the ledger without
// reading it (test-suite-receipt.js writes its own fixture-clone ledger file).
const PINNED_MENTIONS = {
  'docs/core/GATE_LEDGER.md': {
    'scripts/mavp-operator-integrate.js': 1,
    'scripts/mavp-operator-lib.js': 1,
    'scripts/mavp-publish-overlay.js': 2,
    'scripts/mavp-publish-release.js': 1,
    'scripts/test-publish-release.js': 4,
    'scripts/test-suite-receipt.js': 1,
  },
};

const SELF = 'scripts/test-ci-paths-ignore-guard.js';
const failures = [];

function sorted(list) {
  return [...list].sort();
}

function sameSet(a, b) {
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

function indentOf(line) {
  return line.length - line.trimStart().length;
}

/** The pull_request paths-ignore list, parsed with the same parser as push. */
function parsePullRequestList(text) {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => /^ {2}pull_request:\s*(#.*)?$/.test(l));
  if (at === -1) return null;
  const block = [];
  for (let i = at + 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t !== '' && !t.startsWith('#') && indentOf(lines[i]) <= 2) break;
    block.push(lines[i]);
  }
  return parsePathsIgnore(`on:\n  push:\n${block.join('\n')}\n`);
}

const ciText = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
const pushList = parsePathsIgnore(ciText);
const prList = parsePullRequestList(ciText);
const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'publish-manifest.json'), 'utf8'));
const ARCHITECT_GATE = 'Adding or removing an entry is an architect-gate decision; see the "CI paths-ignore is the push gate\'s bypass list." bullet in .claude/rules/scripts.md and the comment at the push list in .github/workflows/ci.yml (reopen conditions).';

// A1 ------------------------------------------------------------------------
if (!pushList) {
  failures.push('A1: ci.yml on.push.paths-ignore could not be parsed (the suite-receipt checker would fall back to exact-HEAD binding).');
} else if (!sameSet(pushList, PINNED_LIST)) {
  failures.push(`A1: ci.yml on.push.paths-ignore differs from the pinned list.\n  pinned: ${JSON.stringify(PINNED_LIST)}\n  actual: ${JSON.stringify(pushList)}\n  ${ARCHITECT_GATE}`);
}
if (!prList) {
  failures.push('A1: ci.yml on.pull_request.paths-ignore could not be parsed.');
} else if (pushList && !sameSet(prList, pushList)) {
  failures.push(`A1: the pull_request paths-ignore list differs from the push list (the suite-receipt checker reads the push list only, so an entry on one list alone changes nothing for the gate).\n  push:         ${JSON.stringify(pushList)}\n  pull_request: ${JSON.stringify(prList)}\n  Keep the two lists identical. ${ARCHITECT_GATE}`);
}

// A2 ------------------------------------------------------------------------
const patterns = pushList || PINNED_LIST;
const shippedAndIgnored = (manifest.ship || []).filter((p) => matchesAnyPattern(p, patterns));
if (shippedAndIgnored.length > 0) {
  failures.push(`A2: ship-classified path(s) in scripts/publish-manifest.json match a paths-ignore pattern (${shippedAndIgnored.length} total): ${shippedAndIgnored.slice(0, 5).join(', ')}${shippedAndIgnored.length > 5 ? ', ...' : ''}.\n  A path that ships a byte must never bypass CI or the pre-push suite-receipt gate. Remove the pattern from BOTH lists in ci.yml, or reclassify the path as exclude. ${ARCHITECT_GATE}`);
}

// A3 ------------------------------------------------------------------------
function readerCandidates() {
  const out = [];
  for (const f of fs.readdirSync(path.join(REPO_ROOT, 'scripts')).sort()) {
    if (f.endsWith('.js')) out.push(`scripts/${f}`);
  }
  const hooksDir = path.join(REPO_ROOT, '.claude', 'hooks');
  if (fs.existsSync(hooksDir)) {
    for (const f of fs.readdirSync(hooksDir).sort()) out.push(`.claude/hooks/${f}`);
  }
  return out.filter((rel) => rel !== SELF && fs.statSync(path.join(REPO_ROOT, rel)).isFile());
}

const excludeKeys = new Set(Object.keys(manifest.exclude || {}));
const literalExcludeEntries = patterns.filter((p) => !p.includes('*') && excludeKeys.has(p));
if (literalExcludeEntries.length > 0) {
  const candidates = readerCandidates();
  for (const entry of literalExcludeEntries) {
    const stem = path.basename(entry, path.extname(entry));
    const actual = {};
    for (const rel of candidates) {
      const n = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').split(stem).length - 1;
      if (n > 0) actual[rel] = n;
    }
    const pinned = PINNED_MENTIONS[entry];
    if (!pinned) {
      failures.push(`A3: ${entry} is an exclude-classified paths-ignore entry with no pinned mention table in this guard. ${ARCHITECT_GATE}`);
      continue;
    }
    const files = sorted(new Set([...Object.keys(actual), ...Object.keys(pinned)]));
    const diffs = files.filter((f) => (actual[f] || 0) !== (pinned[f] || 0));
    if (diffs.length > 0) {
      const lines = diffs.map((f) => `    ${f}: pinned ${pinned[f] || 0}, now ${actual[f] || 0}`);
      failures.push(`A3: mentions of "${stem}" (the bypassed entry ${entry}) changed in scripts/*.js or .claude/hooks/*:\n${lines.join('\n')}\n  If the new or removed mention is only a code comment or a printed string that names the file without reading its content, refresh PINNED_MENTIONS in scripts/test-ci-paths-ignore-guard.js to the counts above.\n  If it is a real reader (the content is opened, parsed or asserted on), do NOT pin it: no script or test may read the content of a bypassed entry, because a ledger-only push runs neither CI nor the full local suite and the reader's verdict would go unchecked. Remove the reader, or reopen the invariant through the architect gate and drop the entry from BOTH lists in ci.yml.`);
    }
  }
}

if (failures.length > 0) {
  for (const f of failures) console.error(`FAIL ${f}`);
  console.error(`test-ci-paths-ignore-guard FAILED: ${failures.length} assertion(s)`);
  process.exit(1);
}
console.log(`test-ci-paths-ignore-guard passed: push == pull_request == pinned ${PINNED_LIST.length} entries, no ship path ignored, bypassed-entry mention table unchanged`);
