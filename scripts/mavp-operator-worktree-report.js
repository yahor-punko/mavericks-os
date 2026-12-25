#!/usr/bin/env node

/**
 * mavp-operator-worktree-report.js
 *
 * T-559: read-only operator report classifying every sub-agent git worktree of
 * the project into exactly one of three classes:
 *   - dirty                 — uncommitted changes present
 *   - unintegrated           — clean, but carries commits with no
 *                              patch-equivalent commit reachable from main
 *   - clean-and-integrated   — clean, and every commit ahead of main (if any)
 *                              is integrated on one of two bases (T-899):
 *                              patch-equivalent to a commit already in main
 *                              (`git cherry`), or named by a whole-line
 *                              `(cherry picked from commit <full-hash>)` record
 *                              on a commit reachable from main (the origin line
 *                              `--integrate` writes with `cherry-pick -x`), the
 *                              basis for a pick whose diff changed on the way in
 *
 * Classification uses PATCH-EQUIVALENCE (`git cherry`) plus the recorded pick
 * origin, never raw reachability (`merge-base --is-ancestor` / `branch
 * --merged`) — this project integrates by cherry-pick, so a worktree tip is
 * unreachable from main by construction even after its work is fully
 * integrated. Each entry prints a `via=` token naming its basis
 * (`patch-equivalence`, `recorded-pick`, or `none`). See
 * classifyWorktrees()'s doc comment in mavp-operator-lib.js for the full
 * rationale; that single implementation is also what feeds the
 * `--close-session` worktree-hygiene advisory, so both surfaces can never
 * drift apart.
 *
 * T-1097: an empty commit (one parent, that parent's tree) is not work, and a
 * worktree holding an empty `mavp-hold: T-NNN` commit for a task that BACKLOG.md
 * in the project root shows as unfinished is held: its line carries a
 * `held-for=T-NNN` token, its --json entry the `heldFor` field, and it is never
 * prunable. A hold that cannot be read prints `held-for=unreadable` and
 * withholds too. A subject alone never makes a worktree integrated.
 *
 * T-1108: a worktree that would otherwise be clean-and-integrated, but has a
 * merge commit ahead of main (an automatic merge included), is unintegrated: its
 * line ends with `merge-ahead=<hash>` (`merge-ahead=unreadable` when git could
 * not answer) and its --json entry carries the `mergeAhead` field.
 *
 * T-1109: only worktrees inside .claude/worktrees of the project root that are
 * not on the main branch are listed (isAgentWorktree() in mavp-operator-lib.js);
 * when `git worktree list` holds others, one line after the hygiene line counts
 * them. --main-ref takes a local branch name; a tag, a remote-tracking name or a
 * commit is refused, and git gets the full ref refs/heads/<name> on every
 * comparison. This report also runs from a linked worktree, where
 * --prune-worktrees is refused.
 *
 * T-1112: a hold that does not rest on a Status value adds `hold-reason=` after
 * `held-for`: duplicate-heading, no-status or heading-not-recognised (the task's
 * block could not be read), git or backlog (the hold could not be read); --json
 * carries it as `heldFor.reason`. A branch with no commit is not held. A worktree
 * with an unfinished rebase, am, merge, cherry-pick, revert or bisect is never
 * prunable: its line ends with `git-operation=` and --json carries
 * `gitOperation` (readGitOperation()). --json writes every character safeText()
 * replaces as a JSON escape (toSafeJson()), so a parser reads the same values.
 * GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE and GIT_COMMON_DIR are dropped before any
 * git call.
 *
 * A worktree whose directory holds the project root or another worktree is never
 * prunable (findNestedWorktree()): its line ends with `nested-worktree=<path>` and
 * its --json entry carries the `nestedWorktree` field.
 *
 * Read-only: this script never mutates a worktree, branch, or artifact file
 * — see .claude/rules/scripts.md's reporting-surface rule. Use
 * `--prune-worktrees` to actually remove anything.
 *
 * Usage:
 *   ./scripts/mavp-operator --worktree-report [--main-ref <ref>] [--mtime-threshold <ms>] [--json]
 */

'use strict';

const path = require('node:path');
const {
  classifyWorktrees,
  dropGitLocationEnv,
  formatUnlistedWorktrees,
  formatWorktreeHygieneAdvisory,
  formatWorktreePruneSuggestion,
  printRepoIdentityHeader,
  relativeTime,
  resolveMainBranch,
  UnresolvableMainRefError,
  handleHelpFlag,
  safeText,
  toSafeJson,
} = require('./mavp-operator-lib.js');

const ROOT = process.env.MAVERICKS_PROJECT_ROOT || path.resolve(__dirname, '..');

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';
const CYAN = '\x1b[36m';

const CLASS_COLOR = {
  dirty: RED,
  unintegrated: YELLOW,
  'clean-and-integrated': GREEN,
};

function parseArgs(argv) {
  const out = { mainRef: 'main', mtimeThresholdMs: undefined, json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--main-ref') out.mainRef = argv[++i] || ''; // empty or missing: refused, never the default
    else if (arg === '--mtime-threshold') out.mtimeThresholdMs = Number(argv[++i]);
    else if (arg === '--json') out.json = true;
  }
  return out;
}

const WORKTREE_REPORT_USAGE = [
  'Usage: ./scripts/mavp-operator --worktree-report [--main-ref <ref>] [--mtime-threshold <ms>] [--json]',
  '',
  'Classifies every agent git worktree (dirty / unintegrated / clean-and-integrated). Read-only.',
  'Only worktrees inside .claude/worktrees of the project root that are not on the main branch are listed or',
  'removed. --main-ref takes a local branch name (default main), never a tag, a remote-tracking name or a commit.',
  '--prune-worktrees is refused from a linked worktree; this report is not.',
  'An empty commit is not work. A worktree with an empty `mavp-hold: T-NNN` commit for a task that BACKLOG.md in',
  'the project root shows as unfinished prints held-for=T-NNN (JSON: heldFor) and is never prunable; a hold that',
  'cannot be read prints held-for=unreadable and withholds too. A subject alone never makes a worktree integrated.',
  'A hold not read from a Status value adds hold-reason=duplicate-heading|no-status|heading-not-recognised|git|backlog',
  '(JSON: heldFor.reason). A worktree on a branch with no commit is not held.',
  'An unfinished git operation makes a worktree never prunable:',
  'git-operation=rebase|am|merge|cherry-pick|revert|bisect|unreadable (JSON: gitOperation).',
  '--json writes control, direction-changing and invisible characters as JSON escapes; a parser reads the same values.',
  'A merge commit ahead of main makes a worktree unintegrated: merge-ahead=<hash|unreadable> (JSON: mergeAhead).',
  'A worktree with another worktree inside its directory is never prunable: nested-worktree=<path> (JSON:',
  'nestedWorktree).',
  '--help prints this text and exits 0 before reading or writing anything.',
];

function main() {
  // T-917: help first, before argument parsing and any git call.
  if (handleHelpFlag(WORKTREE_REPORT_USAGE)) return;
  dropGitLocationEnv();

  const args = parseArgs(process.argv.slice(2));
  const options = { mainRef: args.mainRef };
  if (Number.isFinite(args.mtimeThresholdMs)) options.mtimeThresholdMs = args.mtimeThresholdMs;

  let entries;
  try {
    entries = classifyWorktrees(ROOT, options);
  } catch (err) {
    if (err instanceof UnresolvableMainRefError) {
      console.error(`${RED}Worktree report aborted: ${err.message}.${RESET}`);
      console.error(
        `${DIM}Pass --main-ref <name> with the name of a local branch (e.g. --main-ref master); a tag, a remote-tracking name or a commit is not accepted.${RESET}`
      );
      process.exitCode = 1;
      return;
    }
    throw err;
  }

  if (args.json) {
    console.log(toSafeJson({ root: ROOT, mainRef: args.mainRef, entries }));
    return;
  }

  printRepoIdentityHeader(ROOT);
  console.log(`\n${BOLD}Worktree report${RESET} ${DIM}(patch-equivalence or recorded pick vs ${safeText(args.mainRef)})${RESET}\n`);

  const unlisted = formatUnlistedWorktrees(ROOT, resolveMainBranch(ROOT, args.mainRef));

  if (entries.length === 0) {
    console.log(`${DIM}No linked agent worktrees found.${RESET}`);
    if (unlisted) console.log(`${DIM}${unlisted}${RESET}`);
    return;
  }

  for (const e of entries) {
    const color = CLASS_COLOR[e.classification] || RESET;
    const rel = safeText(path.relative(ROOT, e.path) || e.path);
    const age = e.ageMs != null ? relativeTime(new Date(Date.now() - e.ageMs).toISOString()) : 'unknown';
    console.log(`  ${color}${e.classification.padEnd(20)}${RESET} ${rel}  ${DIM}[${safeText(e.branch || e.head || '(detached)')}]${RESET}`);
    const held = e.heldFor ? ` held-for=${e.heldFor.taskId ? safeText(e.heldFor.taskId) : 'unreadable'}` : '';
    const reason = e.heldFor && e.heldFor.reason ? ` hold-reason=${e.heldFor.reason}` : '';
    const mergeCommit = e.mergeAhead && e.mergeAhead.commit;
    const merge = e.mergeAhead ? ` merge-ahead=${mergeCommit ? mergeCommit.slice(0, 12) : 'unreadable'}` : '';
    const nested = e.nestedWorktree ? ` nested-worktree=${safeText(path.relative(ROOT, e.nestedWorktree) || e.nestedWorktree)}` : '';
    const operation = e.gitOperation ? ` git-operation=${e.gitOperation}` : '';
    console.log(
      `      ${DIM}dirty=${e.dirty} patch=${e.patchStatus} via=${e.integratedVia || 'none'} mtime-age=${age} prunable=${e.prunable}${held}${reason}${merge}${nested}${operation}${RESET}`
    );
  }

  console.log('');
  console.log(`${CYAN}${formatWorktreeHygieneAdvisory(entries)}${RESET}`);
  if (unlisted) console.log(`${DIM}${unlisted}${RESET}`);

  // T-710: propose-only, dry-run-only prune suggestion — appended AFTER the
  // unchanged counts line, never instead of it. `--prune-worktrees` itself
  // never calls this function.
  const suggestion = formatWorktreePruneSuggestion(entries);
  if (suggestion) {
    console.log(`${DIM}${suggestion}${RESET}`);
  }
}

main();
