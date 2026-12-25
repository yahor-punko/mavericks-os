#!/usr/bin/env node

/**
 * mavp-operator-prune-worktrees.js
 *
 * T-559: remove ONLY the worktrees classifyWorktrees() puts in the
 * 'clean-and-integrated' class AND that pass the mtime safety condition
 * (WORKTREE_PRUNE_MTIME_THRESHOLD_MS in mavp-operator-lib.js) — never a
 * 'dirty' or 'unintegrated' worktree, and never a worktree whose directory
 * was touched more recently than the threshold, so a just-spawned live
 * agent's still-clean worktree is never removed. Classification is by
 * PATCH-EQUIVALENCE (`git cherry`) or a recorded pick origin (T-899: a
 * whole-line `(cherry picked from commit <full-hash>)` record, written by
 * `--integrate`, on a main commit with the same author time and subject, for
 * every commit that has no patch equivalent; T-1047), not raw reachability — see classifyWorktrees()'s doc
 * comment in mavp-operator-lib.js for why: this project integrates by
 * cherry-pick, so a worktree tip is unreachable from main by construction even
 * after its work is fully, correctly integrated. Integrated does not mean the
 * task is finished: run the real (--yes) prune only with zero live sub-agents
 * and no task awaiting a fix round.
 *
 * T-1097: a worktree held for an unfinished task (an empty `mavp-hold: T-NNN`
 * commit, task status read from BACKLOG.md in the project root) is never
 * 'prunable', so neither the dry run nor --yes touches it, and
 * --mtime-threshold cannot override that. The decision is classifyWorktrees()'s;
 * this script only reads `prunable`. A hold that cannot be read withholds too,
 * and the dry run, or a run that lists nothing, counts the held worktrees. A
 * subject alone never makes a worktree integrated.
 *
 * T-1112: the count has three lines: held for an unfinished task, held because
 * the task's block could not be read, and held because the hold could not be
 * read (how many failed on git, how many on BACKLOG.md). A branch with no commit
 * is not held. A worktree with an unfinished rebase, am, merge, cherry-pick,
 * revert or bisect (readGitOperation()) is never 'prunable'; the dry run, or a
 * run that lists nothing, counts every such worktree, a dirty one too. GIT_DIR,
 * GIT_WORK_TREE, GIT_INDEX_FILE and GIT_COMMON_DIR are dropped before any git call.
 *
 * T-1108: a worktree whose branch has a merge commit ahead of main is classified
 * 'unintegrated' by classifyWorktrees() (also when git cannot say whether there
 * is one), so it is never removed here; --worktree-report names the merge.
 *
 * T-1109: only worktrees inside .claude/worktrees of the project root that are
 * not on the main branch are listed or removed (isAgentWorktree() in
 * mavp-operator-lib.js). --main-ref takes a local branch name, and git gets the
 * full ref refs/heads/<name> on every comparison. The command is refused from a
 * linked worktree, in the dry run too (guardMutatingRoot()): the task holds are
 * read from BACKLOG.md in the root, and a linked worktree's copy is stale or
 * absent. removeWorktree() checks each worktree again before it deletes. A
 * worktree whose directory holds the root or another worktree is never removed.
 *
 * DEFAULTS TO DRY-RUN — chosen deliberately, mirroring --strip's two-stage
 * confirm for the same reason: pruning removes a worktree's directory AND
 * its `worktree-agent-*` branch ref, an irreversible operation on a shared,
 * repository-global resource (every linked worktree of the same repo shares
 * one `.git` object/ref database, and — per the T-559 brief's OPERATOR
 * CONSTRAINT — a real prune should only ever run with zero live sub-agents).
 * A destructive operator command should never fire on its first invocation;
 * pass --yes to actually delete, otherwise this only PRINTS what would be
 * removed and touches nothing.
 *
 * T-1069: a removal deletes whatever the worktree holds in ignored paths, and
 * git's own removal does not count those; the dry run and the real run both
 * print, under a worktree's line, the number of ignored entries and their
 * names (up to IGNORED_NAMES_LISTED_MAX, then a count of the rest). Report
 * only: no refusal, and a worktree with no ignored entry prints no such line.
 *
 * Usage:
 *   ./scripts/mavp-operator --prune-worktrees [--yes] [--main-ref <ref>] [--mtime-threshold <ms>]
 */

'use strict';

const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  classifyWorktrees,
  dropGitLocationEnv,
  findNestedWorktree,
  formatUnlistedWorktrees,
  formatWorktreeHygieneAdvisory,
  guardMutatingRoot,
  isAgentWorktree,
  listGitWorktrees,
  printRepoIdentityHeader,
  readGitOperation,
  resolveMainBranch,
  UnresolvableMainRefError,
  handleHelpFlag,
  safeText,
  summarizeWorktreeHolds,
} = require('./mavp-operator-lib.js');

const ROOT = process.env.MAVERICKS_PROJECT_ROOT || path.resolve(__dirname, '..');

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';

function parseArgs(argv) {
  const out = { yes: false, mainRef: 'main', mtimeThresholdMs: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--yes') out.yes = true;
    else if (arg === '--main-ref') out.mainRef = argv[++i] || ''; // empty or missing: refused, never the default
    else if (arg === '--mtime-threshold') out.mtimeThresholdMs = Number(argv[++i]);
  }
  return out;
}

/** Abbreviated tip hash for a removal line, so `git branch <name> <hash>` can bring a branch back (T-1047). */
function tipHash(root, entry) {
  if (!entry.head) return null;
  try {
    return execFileSync('git', ['rev-parse', '--short=12', entry.head], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return entry.head.slice(0, 12);
  }
}

/** How many ignored names a worktree's line spells out; the rest are counted (T-1069). */
const IGNORED_NAMES_LISTED_MAX = 5;

/**
 * T-1069: the ignored entries git reports in a worktree (`git status --ignored`,
 * traditional mode, so an ignored directory is one entry named with a trailing
 * slash). Git's worktree removal does not count ignored files, so whatever an
 * agent left there (review frames, local settings, build output) goes with the
 * worktree; this is the list a line can name before that happens. Report only:
 * a git failure yields an empty list and never blocks the prune.
 */
function listIgnoredEntries(entry) {
  try {
    const out = execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignored=traditional'], {
      cwd: entry.path,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split('\0').filter((rec) => rec.startsWith('!! ')).map((rec) => rec.slice(3));
  } catch {
    return [];
  }
}

/** The ignored-entries line for one worktree, or null when it holds none. Names pass through safeText. */
function ignoredEntriesLine(entry) {
  const names = listIgnoredEntries(entry);
  if (names.length === 0) return null;
  const shown = names.slice(0, IGNORED_NAMES_LISTED_MAX).map(safeText).join(', ');
  const rest = names.length - IGNORED_NAMES_LISTED_MAX;
  const label = names.length === 1 ? 'entry' : 'entries';
  return `    ignored: ${names.length} ${label} deleted with the worktree: ${shown}${rest > 0 ? `, and ${rest} more` : ''}`;
}

/**
 * T-1109: the only function that deletes. It does not trust `entry`: it reads
 * `git worktree list` again and removes nothing unless a record for the entry's
 * path exists, isAgentWorktree() accepts that record, the record's branch and HEAD
 * equal the entry's, its directory holds neither the root nor another worktree
 * (findNestedWorktree()) and no git operation is unfinished in it
 * (readGitOperation(), T-1112: git's own removal does not ask). A refusal throws, with every name passed through safeText.
 *
 * What it removes is the record's path and then the record's branch, the branch
 * only when no other worktree has it checked out and it still points at the
 * record's HEAD. `git update-ref -d` with the old value makes that last check and
 * the deletion one step, which `git branch -D` does not; it does not look at other
 * worktrees, so the list is read again for that.
 *
 * The HEAD comparison narrows the time between classification and removal and
 * does not close it: a commit can still land between this read and git's
 * removal. On a branch it survives there; on a detached HEAD, or as an ignored
 * file, new work does not. So the rule to run --yes only with zero live
 * sub-agents stays.
 *
 * @param {string} root - the project root.
 * @param {{path:string, branch:string|null, head:string|null}} entry - a classifyWorktrees() entry.
 * @param {string} mainBranch - full ref, from resolveMainBranch().
 */
function removeWorktree(root, entry, mainBranch) {
  const refuse = (reason) => {
    throw new Error(`not removed, ${safeText(entry.path)} ${reason}`);
  };
  const records = listGitWorktrees(root);
  const record = records.find((r) => r.path === entry.path);
  if (!record) refuse('is no longer in git worktree list');
  if (!isAgentWorktree(record, root, mainBranch)) {
    refuse('is outside .claude/worktrees of this root or on the main branch');
  }
  if (record.branch !== entry.branch) {
    refuse(`is on branch ${safeText(record.branch || '(detached)')}, not on ${safeText(entry.branch || '(detached)')} as classified`);
  }
  if (record.head !== entry.head) refuse('has another HEAD than when it was classified');

  const nested = findNestedWorktree(record, root, records);
  if (nested !== null) refuse(`holds another worktree, ${safeText(nested)}`);
  const operation = readGitOperation(record.path);
  if (operation !== null) refuse(`has a git operation in progress (${operation})`);

  // Git refuses a worktree with untracked files only when its status shows them.
  execFileSync('git', ['-c', 'status.showUntrackedFiles=normal', 'worktree', 'remove', record.path], { cwd: root, stdio: 'pipe' });
  if (!record.branch) return { removedWorktree: true, removedBranch: false };
  // Without letter case, as in isAgentWorktree(): `Fix` and `fix` can be one ref.
  const user = listGitWorktrees(root).find((r) => r.branch && r.branch.toLowerCase() === record.branch.toLowerCase());
  if (user) return { removedWorktree: true, removedBranch: false, branchError: `checked out in ${user.path}` };
  try {
    execFileSync('git', ['update-ref', '-d', `refs/heads/${record.branch}`, record.head], { cwd: root, stdio: 'pipe' });
    return { removedWorktree: true, removedBranch: true };
  } catch (err) {
    const branchError = (err.stderr || err.message || '').toString().trim();
    return { removedWorktree: true, removedBranch: false, branchError };
  }
}

/**
 * T-1097, T-1112: how many worktrees are kept and why: a line for each thing a hold can rest on, one for a nested
 * worktree and one for a git operation. The last counts every entry that has one, whatever else keeps it, so its
 * number is the number of git-operation tokens in --worktree-report.
 */
function printKeptCounts(entries) {
  const { forTask, onBlock, unread, onGit, onBacklog } = summarizeWorktreeHolds(entries);
  if (forTask > 0) console.log(`${DIM}${forTask} worktree(s) held for an unfinished task (held-for in --worktree-report).${RESET}`);
  if (onBlock > 0) {
    console.log(
      `${DIM}${onBlock} worktree(s) held because the task's block in BACKLOG.md could not be read (hold-reason in --worktree-report).${RESET}`
    );
  }
  if (unread > 0) {
    console.log(
      `${DIM}${unread} worktree(s) held because the hold could not be read. Failed on git: ${onGit}, on BACKLOG.md: ${onBacklog}.${RESET}`
    );
  }
  const nesting = entries.filter((e) => e.classification === 'clean-and-integrated' && !e.heldFor && e.nestedWorktree).length;
  if (nesting > 0) console.log(`${DIM}${nesting} worktree(s) kept because another worktree lies inside (nested-worktree in --worktree-report).${RESET}`);
  const operating = entries.filter((e) => e.gitOperation).length;
  if (operating > 0) console.log(`${DIM}${operating} worktree(s) kept because a git operation is in progress (git-operation in --worktree-report).${RESET}`);
}

const PRUNE_WORKTREES_USAGE = [
  'Usage: ./scripts/mavp-operator --prune-worktrees [--yes] [--main-ref <ref>] [--mtime-threshold <ms>]',
  '',
  'Removes ONLY clean-and-integrated worktrees past the mtime safety window; without --yes it is a dry run.',
  'Only worktrees inside .claude/worktrees of the project root that are not on the main branch are listed or',
  'removed. --main-ref takes a local branch name (default main), never a tag, a remote-tracking name or a commit.',
  '--prune-worktrees is refused from a linked worktree, in the dry run too: run it from the primary checkout.',
  'Never removes a worktree held for an unfinished task: an empty `mavp-hold: T-NNN` commit whose task BACKLOG.md',
  'in the project root shows outside the merged, deployed, verified, deferred and deprecated statuses, whatever',
  '--mtime-threshold says. A hold that cannot be read withholds too. A subject alone never makes a worktree',
  'integrated. The dry run, and a run that lists nothing, counts them on three lines: held for an unfinished task,',
  "held because the task's block could not be read, and held because the hold could not be read (on git, on",
  'BACKLOG.md). A branch with no commit is not held.',
  'Never removes a worktree with an unfinished rebase, am, merge, cherry-pick, revert or bisect.',
  'A worktree whose branch has a merge commit ahead of main is never removed, nor one with another worktree inside',
  'its directory.',
  '--help prints this text and exits 0 before reading or writing anything.',
];

function main() {
  // T-917: help first, before argument parsing and any git call (a bare --yes would remove worktrees).
  if (handleHelpFlag(PRUNE_WORKTREES_USAGE)) return;
  dropGitLocationEnv();

  // T-1109: before any git call of its own, in the dry run too: the holds are read from BACKLOG.md in ROOT.
  if (guardMutatingRoot(ROOT, '--prune-worktrees').blocked) {
    process.exitCode = 1;
    return;
  }

  const args = parseArgs(process.argv.slice(2));
  const options = { mainRef: args.mainRef };
  if (Number.isFinite(args.mtimeThresholdMs)) options.mtimeThresholdMs = args.mtimeThresholdMs;

  let entries;
  let mainBranch;
  try {
    mainBranch = resolveMainBranch(ROOT, args.mainRef);
    entries = classifyWorktrees(ROOT, options);
  } catch (err) {
    if (err instanceof UnresolvableMainRefError) {
      console.error(`${RED}Worktree prune aborted: ${err.message}.${RESET}`);
      console.error(
        `${DIM}Pass --main-ref <name> with the name of a local branch (e.g. --main-ref master); a tag, a remote-tracking name or a commit is not accepted.${RESET}`
      );
      process.exitCode = 1;
      return;
    }
    throw err;
  }
  const prunable = entries.filter((e) => e.prunable);

  printRepoIdentityHeader(ROOT);
  console.log(`\n${BOLD}Worktree prune${RESET} ${DIM}(patch-equivalence or recorded pick vs ${safeText(args.mainRef)})${RESET}\n`);
  console.log(`${DIM}${formatWorktreeHygieneAdvisory(entries)}${RESET}`);
  const unlisted = formatUnlistedWorktrees(ROOT, mainBranch);
  if (unlisted) console.log(`${DIM}${unlisted}${RESET}`);
  console.log('');

  if (prunable.length === 0) {
    console.log(`${DIM}No prunable worktrees (clean-and-integrated + past the mtime safety window).${RESET}`);
    printKeptCounts(entries);
    return;
  }

  if (!args.yes) {
    console.log(`${YELLOW}DRY RUN — would remove ${prunable.length} worktree(s):${RESET}`);
    for (const e of prunable) {
      console.log(`  ${DIM}${safeText(path.relative(ROOT, e.path) || e.path)}  [${safeText(e.branch || e.head)}]  tip ${tipHash(ROOT, e)}${RESET}`);
      const ignoredLine = ignoredEntriesLine(e);
      if (ignoredLine) console.log(`${DIM}${ignoredLine}${RESET}`);
    }
    printKeptCounts(entries);
    console.log(
      `\n${DIM}Re-run with --yes to actually remove. Run the real (--yes) prune only with zero live sub-agents.${RESET}`
    );
    return;
  }

  console.log(`${BOLD}Removing ${prunable.length} worktree(s):${RESET}`);
  let failures = 0;
  let removedAnyBranch = false;
  for (const e of prunable) {
    const rel = safeText(path.relative(ROOT, e.path) || e.path);
    const branch = safeText(e.branch);
    const tip = tipHash(ROOT, e);
    const ignoredLine = ignoredEntriesLine(e);
    if (ignoredLine) console.log(`${DIM}${ignoredLine}${RESET}`);
    try {
      const result = removeWorktree(ROOT, e, mainBranch);
      if (result.removedBranch) {
        removedAnyBranch = true;
        console.log(`  ${GREEN}✓ removed ${rel} + branch ${branch}  tip ${tip}${RESET}`);
      } else if (e.branch) {
        console.log(
          `  ${YELLOW}⚠ removed ${rel}, but branch ${branch} could not be deleted: ${safeText(result.branchError)}  tip ${tip}${RESET}`
        );
      } else {
        console.log(`  ${GREEN}✓ removed ${rel}  tip ${tip}${RESET}`);
      }
    } catch (err) {
      failures += 1;
      const msg = safeText((err.stderr || err.message || '').toString().trim());
      console.log(`  ${RED}✗ failed to remove ${rel}: ${msg}${RESET}`);
    }
  }

  if (removedAnyBranch) {
    console.log(`${DIM}A removed branch comes back with: git branch <name> <tip>${RESET}`);
  }
  process.exitCode = failures > 0 ? 1 : 0;
}

module.exports = { removeWorktree };

if (require.main === module) main();
