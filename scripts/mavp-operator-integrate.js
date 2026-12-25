#!/usr/bin/env node

/**
 * mavp-operator-integrate.js
 *
 * T-567: cherry-pick a sub-agent's worktree commit (or commit range) into the
 * canonical PRIMARY checkout, with the actual git operation pinned to the
 * resolved project root regardless of the caller's process.cwd() — removing
 * the cwd-dependent hand-typed cherry-pick class recorded against this task
 * (see docs/core/ORCHESTRATION_RULES.md — "Worktree integration — Main
 * Agent", GAP A: the Main Agent's own evidence hash has previously come from
 * the wrong checkout because a bare `git cherry-pick` inherited whatever
 * directory the Bash tool's cwd happened to be sitting in at the time).
 *
 * IMPORTANT — "pin the root, not the cwd" is not the same claim as "cwd never
 * matters". Root resolution below (`process.env.MAVERICKS_PROJECT_ROOT ||
 * __dirname/..`) can itself still resolve to a linked worktree when invoked
 * via a relative path from inside one (the self-hosted wrapper exports no
 * MAVERICKS_PROJECT_ROOT) — that is exactly what guardMutatingRoot()'s
 * discriminator (c) (T-670) exists to refuse. What THIS file guarantees is
 * narrower and is the actual deliverable: once ROOT is resolved (by whatever
 * means), every git subprocess this script spawns is invoked with an
 * explicit `{ cwd: ROOT }` option — never left to inherit process.cwd() — so
 * the cherry-pick always lands in the resolved root's working tree, not
 * wherever the caller's shell happened to be.
 *
 * Usage:
 *   ./scripts/mavp-operator --integrate <commit> [<commit>...]   # each spec lands, in the
 *                                                                   order given
 *   ./scripts/mavp-operator --integrate <base>..<tip>             # range — one
 *                                                                   line per commit,
 *                                                                   oldest first
 *   ./scripts/mavp-operator --integrate --branch <name>           # every commit in
 *                                                                   HEAD..<name>, oldest
 *                                                                   first
 *   ./scripts/mavp-operator --integrate <commit> --task T-NNN     # also print a
 *                                                                   ready-to-run
 *                                                                   --set-status
 *                                                                   suggestion
 *
 * A range `A..B` EXCLUDES A (git's own meaning); use `first^..tip` to include
 * the first commit. A single positional that names a local branch lands only
 * its tip, so a branch more than one commit ahead of HEAD is refused naming
 * --branch (T-970).
 *
 * --branch names a local branch (T-1111). The value is accepted only when
 * refs/heads/<name> exists as exactly that ref: a value that merely resolves to
 * a commit (<name>~1, <name>^) is refused as not a local branch. The range and
 * every comparison use the full ref, so a tag or another ref of the same name is
 * never read. The positional form resolves its argument as git does.
 *
 * Refusals, all before any pick (T-970): a spec or --branch value beginning
 * with a dash (before any git call); --branch together with a positional spec;
 * a branch more than one commit ahead given positionally; a range whose left
 * endpoint is neither an ancestor of HEAD nor a recorded pick origin in HEAD's
 * history; an index that differs from HEAD (a REFUSED line naming the staged
 * paths, saying no pick was started and, when the working tree equals HEAD for
 * them, that the index alone is stale and `git reset -q` clears it); and, with
 * --branch only, a source branch checked out in a linked worktree that has
 * uncommitted or untracked files.
 *
 * Three omissions from the plan, in all three forms (T-1024, T-1097), each
 * printed as one line before the count:
 *   - a commit already landed. A commit in HEAD's history (the carrier) must
 *     hold the whole-line origin record `cherry-pick -x` writes, naming the
 *     commit's FULL hash, AND have the same author timestamp and the same
 *     subject as the commit. Printed as `already landed: <short> <subject>
 *     (carried by <short> <subject>)`. A record whose carrier differs in
 *     subject or author timestamp is ignored: the commit is picked and a
 *     `record ignored:` line says so. Never matched by patch-id (a resolved
 *     conflict changes the patch) and never as a substring. The same test
 *     decides the left-endpoint refusal's recorded-as-a-pick-origin condition.
 *     Limits: a pick later reverted still counts as landed (reverting the
 *     revert re-lands it); a commit made with another commit's subject and
 *     author time and a record naming it counts as its pick; a pick whose
 *     subject was edited during conflict resolution is not recognised and is
 *     retried.
 *   - a merge commit that is the automatic merge: exactly two parents and a
 *     tree equal to the tree `git merge-tree --write-tree` writes for them
 *     (exit 0; needs git 2.38 or later). Printed as `not picked: <short>
 *     <subject> ...`. A merge is never picked.
 *   - an empty commit: one parent and that parent's tree (isEmptyCommit() in
 *     mavp-operator-lib.js, decided from git objects, never from the message;
 *     a developer's hold commit is one). Printed as `not picked: <short>
 *     <subject> is an empty commit ...`. A commit that changes a file or a file
 *     mode is picked whatever its subject says.
 * Refusals before any pick, with HEAD untouched: any other merge in a branch or
 * range plan (its tree differs from the automatic merge, its parents conflict,
 * it has other than two parents, or git cannot check it), and a merge named
 * positionally. The refusal names the merge (short hash and subject), the
 * reason and the paths, lists the plan's non-merge commits for information and
 * offers no ready-to-run command, because picking them one by one does not
 * reproduce the branch tip. A merge made with non-default options is refused
 * although automatic. With --branch, a source worktree holding uncommitted or
 * untracked files is refused even when nothing is left to pick. When every
 * commit is left out the command exits 0 with a nothing-to-integrate line,
 * followed, when a commit was already landed, by one line on the revert limit
 * above.
 * Re-run route: after a conflict is resolved and `git cherry-pick --continue`
 * has landed the commit, run the same --integrate command again; landed commits
 * are skipped and only the missing ones are picked.
 *
 * Before the first pick the command prints the number of commits to pick and
 * one line per commit (short hash and subject). The `integrated: <short-hash>`
 * lines are unchanged.
 *
 * `--task` is OPTIONAL — integrating a commit unrelated to any tracked task
 * never requires inventing a task id.
 *
 * Every pick is made with `git cherry-pick -x` (T-899), so each landed commit
 * carries one whole-line origin record, `(cherry picked from commit
 * <full-hash>)`, naming the commit it came from. `--worktree-report` and
 * `--prune-worktrees` read that record (classifyWorktrees() in
 * mavp-operator-lib.js) to treat a worktree as integrated even when the pick's
 * diff changed on the way in and patch-equivalence no longer matches it.
 *
 * Writes NO state artifacts (BACKLOG.md / TASK_STATUS.md / PROCESS_STATE.*):
 * printing a suggested `--set-status` line (only when `--task` is given and
 * resolves to exactly one task block) is the entire extent of this command's
 * involvement with task state. Integration and status-booking stay
 * deliberately decoupled — a human or the Main Agent runs the suggested
 * command separately.
 *
 * Guarded by guardMutatingRoot() (T-624/T-670) FIRST, before any git
 * subprocess runs: a resolved root that is a never-installed tree,
 * $HOME/.mavericks, or a linked (non-primary) git worktree refuses and NAMES
 * the primary checkout path — it never auto-retargets the write to the
 * primary on the caller's behalf (T-624's refusal-over-magic philosophy).
 *
 * Refuses (exit 1) when a cherry-pick or merge is already in progress in the
 * resolved root (CHERRY_PICK_HEAD / MERGE_HEAD present) rather than silently
 * stacking a second pick on top of one still awaiting resolution.
 *
 * On conflict (a pick left in progress), exits non-zero and names the two recovery commands
 * (`git cherry-pick --abort` / `git cherry-pick --continue`) against the
 * resolved root — it never auto-aborts, leaving the conflicted state for a
 * human to resolve. It also says the origin record is already in the pending
 * message and survives `--continue`; abort-and-reapply-by-hand loses it. A pick
 * that fails with NO pick left in progress prints git's stderr verbatim and
 * none of that conflict wording (T-970).
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const {
  printRepoIdentityHeader,
  guardMutatingRoot,
  locateTaskBlock,
  handleHelpFlag,
  landedStatuses,
  isEmptyCommit,
  safeText,
} = require('./mavp-operator-lib.js');

const ROOT = process.env.MAVERICKS_PROJECT_ROOT || path.resolve(__dirname, '..');

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';
const CYAN = '\x1b[36m';

function printUsage() {
  console.error(
    `${BOLD}Usage:${RESET} ./scripts/mavp-operator --integrate <commit|base..tip>... | --branch <name> [--task T-NNN]`
  );
  console.error(`${DIM}  <commit>        a commit hash/ref to cherry-pick into the resolved root; several may be given, landed in order${RESET}`);
  console.error(`${DIM}  <base..tip>     a range — one commit per line, oldest first; base itself is excluded (use first^..tip to include it)${RESET}`);
  console.error(`${DIM}  --branch <name> every commit in HEAD..<name>, oldest first; cannot be combined with a positional spec${RESET}`);
  console.error(`${DIM}  --task T-NNN    optional — prints a ready-to-run --set-status suggestion afterwards${RESET}`);
}

/**
 * Run a git command with cwd EXPLICITLY pinned to `cwd` — never left to
 * inherit process.cwd(). This is the load-bearing property under test: every
 * call site below passes ROOT here, not "whatever directory the caller's
 * shell happens to be sitting in."
 */
function runGit(args, cwd, opts = {}) {
  return cp.execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}

/**
 * True when `name` (CHERRY_PICK_HEAD or MERGE_HEAD) exists in `root`'s git
 * directory. Resolved via `git rev-parse --git-path <name>` rather than a
 * hardcoded `.git/<name>` join, so this is correct both for a normal
 * checkout AND for a linked worktree (whose CHERRY_PICK_HEAD/MERGE_HEAD live
 * under the worktree's own private git-dir, not the shared common one).
 */
function gitHeadPathExists(root, name) {
  try {
    const gitPath = runGit(['rev-parse', '--git-path', name], root).trim();
    const resolved = path.isAbsolute(gitPath) ? gitPath : path.join(root, gitPath);
    return fs.existsSync(resolved);
  } catch {
    return false;
  }
}

const INTEGRATE_USAGE = [
  'Usage: ./scripts/mavp-operator --integrate <commit|base..tip>... | --branch <name> [--task T-NNN]',
  '',
  'Cherry-picks commits into the resolved project root, pinned to that root. Several specs land in the order',
  'given; --branch <name> lands every commit in HEAD..<name>, oldest first; base..tip excludes base (use',
  'first^..tip to include the first commit). The plan (count, short hash and subject per commit) prints before',
  'the first pick.',
  '--branch names a local branch: the range and every comparison use its full ref refs/heads/<name>, so a tag or',
  'another ref of the same name is never read. A value that is not exactly a local branch (such as NAME~1 or',
  'NAME^) is refused as not a local branch, exit 1, no pick started.',
  'Refuses before any pick (no pick is started): a spec or --branch value beginning with a dash; --branch with',
  'a positional spec; a branch more than one commit ahead given positionally (use --branch); a range whose left',
  'endpoint is neither an ancestor of HEAD nor a recorded pick origin (use first^..tip); an index that differs',
  'from HEAD (REFUSED line naming the staged paths; git reset -q when the index alone is stale); with --branch,',
  'a source worktree holding uncommitted or untracked files; a merge that is not the automatic merge or is named',
  'positionally. Also refuses on a never-a-project root, a linked worktree or an in-progress pick; writes no',
  'state artifacts.',
  'Left out of the plan, one printed line each: a commit already landed (a commit in HEAD\'s history holds the',
  'whole-line origin record naming its full hash AND has the same author timestamp and the same subject; a pick',
  'later reverted still counts as landed; a commit made with another commit\'s subject and author time and a',
  'record naming it counts as its pick; a pick whose subject was edited during conflict resolution is retried)',
  'and a merge that is the automatic merge (two parents, tree equal to git merge-tree --write-tree, needs git',
  '2.38 or later; a merge made with non-default options is refused although automatic). Any other merge, or a',
  'merge named positionally, is refused with no ready-to-run command. With --branch a source worktree holding',
  'uncommitted or untracked files is refused even when nothing is left to pick. After a resolved conflict and',
  'git cherry-pick --continue, run the same command again.',
  'Also left out, one printed line naming its short hash: an empty commit (one parent and that parent\'s tree,',
  'whatever its subject says), such as a developer\'s hold commit. When nothing else is left the command exits 0',
  'with the nothing-to-integrate line.',
  '--help prints this text and exits 0 before reading or writing anything.',
];

/**
 * Parse argv into { taskId, branch, positional, error }. Pure — no git call. A
 * spec or --branch value beginning with a dash is an error (T-970 (h)): git
 * would read it as an option.
 */
function parseArgs(argv) {
  let taskId = null;
  let branch = null;
  const positional = [];
  let error = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--task' && i + 1 < argv.length) {
      taskId = argv[++i];
    } else if (argv[i] === '--branch') {
      if (i + 1 >= argv.length) {
        error = '--branch requires a branch name.';
        break;
      }
      branch = argv[++i];
      if (branch.startsWith('-')) {
        error = `--branch value "${branch}" begins with a dash — refused before any git call.`;
        break;
      }
    } else {
      if (argv[i].startsWith('-')) {
        error = `argument "${argv[i]}" begins with a dash — refused before any git call (git would read it as an option).`;
        break;
      }
      positional.push(argv[i]);
    }
  }
  return { taskId, branch, positional, error };
}

/** NUL-separated git output to a list of non-empty entries. */
function splitNul(out) {
  return out.split('\0').filter(Boolean);
}

function listPaths(paths, max = 20) {
  const shown = paths.slice(0, max).join(', ');
  return paths.length > max ? `${shown}, and ${paths.length - max} more` : shown;
}

function refuse(lines) {
  // Plain first line: the line must literally begin with REFUSED: (no colour escape).
  console.error(`REFUSED: ${lines[0]}`);
  for (const l of lines.slice(1)) console.error(`${DIM}  ${l}${RESET}`);
  process.exitCode = 1;
}

/**
 * The linked-worktree path that has refs/heads/<name> checked out, other than
 * ROOT itself, or null. Parsed from `git worktree list --porcelain`.
 */
function sourceWorktreeFor(name) {
  let out;
  try {
    out = runGit(['worktree', 'list', '--porcelain'], ROOT);
  } catch {
    return null;
  }
  const rootReal = fs.realpathSync(ROOT);
  for (const block of out.split('\n\n')) {
    let wt = null;
    let br = null;
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) wt = line.slice('worktree '.length);
      else if (line.startsWith('branch ')) br = line.slice('branch '.length);
    }
    if (wt && br === `refs/heads/${name}`) {
      let real = wt;
      try { real = fs.realpathSync(wt); } catch { /* keep as reported */ }
      if (real !== rootReal) return wt;
    }
  }
  return null;
}

/**
 * True only when a local branch is named exactly `name` (T-1111): the --branch
 * test. `rev-parse` would also accept a revision expression on a branch
 * (<name>~1, <name>^), so the ref list is read and compared name for name.
 */
function isExactLocalBranch(name) {
  const ref = `refs/heads/${name}`;
  try {
    return runGit(['for-each-ref', '--format=%(refname)', ref], ROOT).split('\n').includes(ref);
  } catch {
    return false;
  }
}

/** True when refs/heads/<name> resolves to a commit: the positional form's test. */
function isLocalBranch(name) {
  try {
    runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${name}^{commit}`], ROOT);
    return true;
  } catch {
    return false;
  }
}

/** The git runner every helper below takes: pinned to ROOT, with room for a long history. */
function gitRoot(args) {
  return runGit(args, ROOT, { maxBuffer: 1 << 30 });
}

// safeText() (T-1024, T-1047) lives in mavp-operator-lib.js since T-1028, shared with --close-session and --agent.

/** Short hash and subject of `commit`, subject made printable by safeText(). */
function describeCommit(commit, git = gitRoot) {
  return safeText(git(['show', '-s', '--format=%h %s', commit]).replace(/\n+$/, ''));
}

/** Number of parents of `commit`. */
function parentCount(commit, git = gitRoot) {
  return git(['rev-list', '--parents', '-n1', commit]).trim().split(/\s+/).length - 1;
}

/**
 * True when the range left endpoint is an ancestor of HEAD, or it is landed in
 * HEAD's history by the same test the plan uses (T-1024: one function, so a
 * record that does not leave a commit out of the plan does not excuse a left
 * endpoint either).
 */
function leftEndpointAccepted(left) {
  const full = gitRoot(['rev-parse', '--verify', `${left}^{commit}`]).trim();
  try {
    gitRoot(['merge-base', '--is-ancestor', full, 'HEAD']);
    return true;
  } catch { /* not an ancestor — fall through to the landed test */ }
  return landedStatuses([full], gitRoot).get(full).landed !== null;
}

/**
 * T-1024: is merge `commit` an automatic merge? Returns { kind, reason, paths }
 * with kind one of
 *   automatic    exactly two parents and the commit's tree equals the tree
 *                `git merge-tree --write-tree` writes for them (exit 0);
 *   differs      the trees differ; paths = where;
 *   conflict     the parents conflict, so the merge was resolved by hand;
 *                paths = the conflicted paths;
 *   parents      not exactly two parents;
 *   cannot-check git could not produce the automatic merge (needs git 2.38 or
 *                later) — a refusal, never a pass.
 * Equivalence under today's git, not a guarantee: `git merge-tree
 * --write-tree <p1> <p2>` writes the tree a default `git merge` of the same two
 * parents writes. A merge made with non-default options (a strategy, `-X`,
 * `--no-ff` is fine) is refused although it is automatic, because its tree can
 * differ from the default merge. merge-tree writes unreferenced tree and blob
 * objects into the repository's object store and nothing else.
 */
function mergeVerdict(commit, git) {
  try {
    const parents = git(['rev-list', '--parents', '-n1', commit]).trim().split(/\s+/).slice(1);
    if (parents.length !== 2) {
      return { kind: 'parents', reason: `it has ${parents.length} parents, and only a two-parent merge can be compared with an automatic merge`, paths: [] };
    }
    let out;
    try {
      out = git(['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', parents[0], parents[1]]);
    } catch (err) {
      const stdout = String((err && err.stdout) || '');
      if (err && err.status === 1 && /^([0-9a-f]{40}|[0-9a-f]{64})\0/.test(stdout)) {
        return {
          kind: 'conflict',
          reason: 'its parents conflict when merged automatically, so it was resolved by hand and its tree is not an automatic merge',
          paths: stdout.split('\0').slice(1).filter(Boolean),
        };
      }
      const detail = String((err && err.stderr) || (err && err.message) || '').trim().split('\n')[0];
      return { kind: 'cannot-check', reason: `cannot check it: git merge-tree --write-tree failed (it needs git 2.38 or later)${detail ? `: ${detail}` : ''}`, paths: [] };
    }
    const autoTree = out.split('\0')[0].trim();
    const actualTree = git(['rev-parse', '--verify', `${commit}^{tree}`]).trim();
    if (autoTree === actualTree) return { kind: 'automatic', reason: '', paths: [] };
    const paths = git(['diff-tree', '-r', '--name-only', '-z', autoTree, actualTree]).split('\0').filter(Boolean);
    return { kind: 'differs', reason: "its tree differs from the automatic merge of its two parents, so it holds changes of its own or drops some of its parents' changes", paths };
  } catch (err) {
    const detail = String((err && err.stderr) || (err && err.message) || '').trim().split('\n')[0];
    return { kind: 'cannot-check', reason: `cannot check it: ${detail || 'git failed'}`, paths: [] };
  }
}

/**
 * T-1024: split a resolved commit list into what is picked and what is left
 * out. Pure over the git runner. Never places a merge in `toPick`.
 */
function classifyPlan(commits, positionalMerges, git) {
  const plan = { alreadyLanded: [], recordIgnored: [], emptyNotPicked: [], mergesNotPicked: [], mergeRefusals: [], toPick: [] };
  const statuses = landedStatuses(commits.filter((c) => !positionalMerges.has(c)), git);
  for (const commit of commits) {
    if (positionalMerges.has(commit)) {
      plan.mergeRefusals.push({ commit, reason: 'it was named positionally, and a merge commit is never picked', paths: [] });
      continue;
    }
    const st = statuses.get(commit);
    if (st.landed) {
      plan.alreadyLanded.push({ commit, carrier: st.landed.carrier });
      continue;
    }
    // T-1097: git cherry-pick stops on an empty commit (an equivalence under
    // today's git, not a guarantee), so one is never placed in the plan.
    if (isEmptyCommit(commit, git)) {
      plan.emptyNotPicked.push(commit);
      continue;
    }
    if (parentCount(commit, git) > 1) {
      const v = mergeVerdict(commit, git);
      if (v.kind === 'automatic') plan.mergesNotPicked.push(commit);
      else plan.mergeRefusals.push({ commit, reason: v.reason, paths: v.paths });
      continue;
    }
    for (const c of st.ignored) plan.recordIgnored.push({ commit, carrier: c.carrier });
    plan.toPick.push(commit);
  }
  return plan;
}

/**
 * The refusal text for a plan holding merges that cannot be picked. It holds no
 * ready-to-run command: picking the plan's other commits one by one does not
 * reproduce the branch tip, so offering that command would hand the caller the
 * very result this refusal exists to stop.
 */
function mergeRefusalLines(plan, git) {
  const lines = [`the plan holds ${plan.mergeRefusals.length} merge commit(s) that cannot be picked — no pick was started.`];
  for (const m of plan.mergeRefusals) {
    lines.push(`${describeCommit(m.commit, git)}: ${m.reason}.`);
    if (m.paths.length > 0) lines.push(`  paths: ${safeText(listPaths(m.paths))}`);
  }
  if (plan.toPick.length > 0) {
    lines.push('The plan\'s non-merge commits, for information only:');
    for (const c of plan.toPick) lines.push(`  ${describeCommit(c, git)}`);
    lines.push('Picking them one by one does not reproduce the branch tip: the merge\'s own result is not what those picks produce. Bring that result in by hand.');
  } else {
    lines.push('No non-merge commit is left in the plan. Bring the merge\'s result in by hand.');
  }
  return lines;
}

function main() {
  // T-917: help first, before the identity header's read of PROCESS_STATE.json.
  if (handleHelpFlag(INTEGRATE_USAGE)) return;

  // T-970 (h): a spec or --branch value beginning with a dash is refused before
  // any git call, so before the identity header and the root guard as well.
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(`REFUSED: ${parsed.error}`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  printRepoIdentityHeader(ROOT, { mutating: true });

  // T-743 round 2: `--integrate` is the single adjudicated exemption from
  // discriminator (d) (the caller-in-linked-worktree refusal). It satisfies
  // all three conjuncts of the exemption predicate documented on
  // checkNeverAProjectRoot(): (i) every git subprocess below is explicitly
  // cwd-pinned to ROOT, so this command has no exposure to the vector (d)
  // targets; (ii) it writes no state artifacts (see `.claude/rules/scripts.md`,
  // which already records that --integrate "is NOT an artifact writer in the
  // same sense"); (iii) the worktree-integration ritual actively MANDATES
  // worktree-proximate invocation (inspect the worktree, then integrate), so
  // refusing a worktree cwd would break a legitimate invocation rather than
  // catch an escape. The exemption disables (d) ONLY — discriminators (a),
  // (b) and (c) still apply, so a resolved ROOT that IS a linked worktree
  // continues to refuse via (c). A second exemption requires a
  // docs/core/GATE_LEDGER.md amendment, not just another call site.
  const rootGuard = guardMutatingRoot(ROOT, '--integrate', { skipCallerWorktreeCheck: true });
  if (rootGuard.blocked) {
    process.exitCode = 1;
    return;
  }

  const { taskId, branch, positional } = parsed;

  if (branch !== null && positional.length > 0) {
    refuse([
      '--branch cannot be combined with a positional spec.',
      'Use --branch <name> alone, or list the commits positionally — no pick was started.',
    ]);
    return;
  }
  if (branch === null && positional.length === 0) {
    console.error(`${RED}Error: a commit or range is required.${RESET}`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  if (taskId !== null && !/^T-\d+$/i.test(taskId)) {
    console.error(`${RED}Error: invalid task ID format "${taskId}" — expected T-NNN.${RESET}`);
    process.exitCode = 1;
    return;
  }

  // Refuse before touching anything if a pick or merge is already in
  // progress in the resolved root — never stack a second cherry-pick on top
  // of one still awaiting resolution.
  if (gitHeadPathExists(ROOT, 'CHERRY_PICK_HEAD')) {
    console.error(`${RED}REFUSED: a cherry-pick is already in progress at ${ROOT}.${RESET}`);
    console.error(`${DIM}  resolve it first: git -C "${ROOT}" cherry-pick --abort      # discard${RESET}`);
    console.error(`${DIM}                 or git -C "${ROOT}" cherry-pick --continue   # after resolving conflicts${RESET}`);
    process.exitCode = 1;
    return;
  }
  if (gitHeadPathExists(ROOT, 'MERGE_HEAD')) {
    console.error(`${RED}REFUSED: a merge is already in progress at ${ROOT}.${RESET}`);
    console.error(`${DIM}  resolve it first: git -C "${ROOT}" merge --abort${RESET}`);
    process.exitCode = 1;
    return;
  }

  // Resolve the full commit list up front, every refusal included, so nothing
  // is picked until the whole plan is known good. A range (containing "..") is
  // expanded via `git rev-list --reverse`, oldest first; a single ref is
  // resolved to its full hash so a bad ref is caught before any cherry-pick.
  // T-1111: git is handed the branch's full ref, since it resolves a short name
  // to a tag before the branch; `shownSpecs` is what the printed lines say.
  const specs = branch !== null ? [`HEAD..refs/heads/${branch}`] : positional;
  const shownSpecs = branch !== null ? [`HEAD..${branch}`] : positional;
  const commits = [];
  const positionalMerges = new Set();
  let currentSpec = shownSpecs[0];
  try {
    if (branch !== null && !isExactLocalBranch(branch)) {
      console.error(`${RED}Error: "${branch}" is not a local branch in ${ROOT}.${RESET}`);
      process.exitCode = 1;
      return;
    }
    for (const [i, spec] of specs.entries()) {
      currentSpec = shownSpecs[i];
      const range = /^(.*?)\.\.(\.?)(.*)$/.exec(spec);
      if (range) {
        if (range[1] !== '' && range[2] === '' && !leftEndpointAccepted(range[1])) {
          refuse([
            `range "${spec}" excludes its left endpoint, which is neither an ancestor of HEAD nor recorded as a pick origin in HEAD's history.`,
            `If you meant to include it, use the first^..tip form (here ${range[1]}^..${range[3]}) — no pick was started.`,
          ]);
          return;
        }
        const out = runGit(['rev-list', '--reverse', spec], ROOT);
        for (const l of out.split('\n')) if (l.trim()) commits.push(l.trim());
      } else {
        if (isLocalBranch(spec)) {
          const ahead = parseInt(runGit(['rev-list', '--count', `HEAD..refs/heads/${spec}`], ROOT).trim(), 10);
          if (ahead > 1) {
            refuse([
              `"${spec}" is a local branch ${ahead} commits ahead of HEAD; naming it positionally would land only its tip.`,
              `Use --branch ${spec} to land every commit in HEAD..${spec} — no pick was started.`,
            ]);
            return;
          }
        }
        const one = runGit(['rev-parse', '--verify', `${spec}^{commit}`], ROOT).trim();
        if (parentCount(one) > 1) positionalMerges.add(one);
        commits.push(one);
      }
    }
  } catch (err) {
    console.error(`${RED}Error: could not resolve "${currentSpec}" in ${ROOT}.${RESET}`);
    const stderr = (err.stderr || '').toString().trim();
    if (stderr) console.error(DIM + stderr + RESET);
    process.exitCode = 1;
    return;
  }

  // With --branch, a source branch checked out in a linked worktree that holds
  // uncommitted or untracked files is refused, since those files are not in the
  // commits about to be picked. T-1024: the check runs before EVERY exit that
  // picks nothing (zero commits ahead, everything already landed, a merge
  // refusal), because a run that exits 0 there would let the caller believe the
  // branch is integrated while its worktree holds work that is not on the
  // target. The positional form never inspects it.
  const refuseDirtySource = (nothingLeft) => {
    if (branch === null) return false;
    const wt = sourceWorktreeFor(branch);
    if (!wt) return false;
    let dirty = [];
    try {
      dirty = splitNul(runGit(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'], wt)).map((e) => e.slice(3));
    } catch { /* an unreadable worktree is not inspected further */ }
    if (dirty.length === 0) return false;
    refuse([
      `branch "${branch}" is checked out in the linked worktree ${wt}, which has uncommitted or untracked files: ${safeText(listPaths(dirty))}.`,
      nothingLeft
        ? 'Nothing is left to pick, but those files are not on the target — commit or remove them first; no pick was started.'
        : 'They are not in the commits to be picked — commit or remove them first; no pick was started.',
    ]);
    return true;
  };

  if (commits.length === 0) {
    if (refuseDirtySource(true)) return;
    console.log(`${YELLOW}No commits in range "${shownSpecs.join(' ')}" — nothing to integrate.${RESET}`);
    process.exitCode = 0;
    return;
  }

  // T-1024: leave out what cannot or need not be picked, and never place a
  // merge commit in the plan (git cherry-pick stops on one with "is a merge but
  // no -m option"). See landedStatuses() for the already-landed test and
  // mergeVerdict() for the automatic-merge test; the git behaviours each relies
  // on are named there as equivalences under today's git, not as guarantees.
  const plan = classifyPlan(commits, positionalMerges, gitRoot);
  const { alreadyLanded, recordIgnored, emptyNotPicked, mergesNotPicked, mergeRefusals, toPick } = plan;
  if (refuseDirtySource(toPick.length === 0)) return;
  if (mergeRefusals.length > 0) {
    refuse(mergeRefusalLines(plan, gitRoot));
    return;
  }
  const printOmissions = () => {
    for (const a of alreadyLanded) {
      console.log(`already landed: ${describeCommit(a.commit)} (carried by ${describeCommit(a.carrier)})`);
    }
    for (const r of recordIgnored) {
      console.log(
        `record ignored: ${describeCommit(r.commit)} — the record on ${describeCommit(r.carrier)} was ignored because its subject or author time differ; the commit is picked`
      );
    }
    for (const m of mergesNotPicked) {
      console.log(`not picked: ${describeCommit(m)} is a merge equal to the automatic merge of its two parents`);
    }
    for (const c of emptyNotPicked) {
      console.log(`not picked: ${describeCommit(c)} is an empty commit (one parent, same tree)`);
    }
  };
  if (toPick.length === 0) {
    printOmissions();
    let why = mergesNotPicked.length === 0
      ? `All ${alreadyLanded.length} commit(s) were already landed`
      : `${alreadyLanded.length} commit(s) were already landed and ${mergesNotPicked.length} merge(s) are automatic merges`;
    if (emptyNotPicked.length > 0) {
      const parts = [];
      if (alreadyLanded.length > 0) parts.push(`${alreadyLanded.length} commit(s) were already landed`);
      if (mergesNotPicked.length > 0) parts.push(`${mergesNotPicked.length} merge(s) are automatic merges`);
      parts.push(`${emptyNotPicked.length} commit(s) are empty`);
      why = parts.join(' and ');
    }
    console.log(`${YELLOW}${why} — nothing to integrate.${RESET}`);
    if (alreadyLanded.length > 0) {
      console.log('A pick that was later reverted still counts as landed; reverting the revert re-lands it.');
      console.log('A commit with the same subject and author time as the commit, plus a record naming it, counts as its pick.');
    }
    process.exitCode = 0;
    return;
  }

  // An index that differs from HEAD is refused before any pick: git would mix
  // those staged paths into the pick or stop it, and no pick would be
  // in progress to explain either (T-970 (e)).
  let staged = [];
  try {
    staged = splitNul(runGit(['diff', '--cached', '--name-only', '-z'], ROOT));
  } catch { /* unborn HEAD or unreadable index: nothing to compare */ }
  if (staged.length > 0) {
    let treeDiffers = [];
    try {
      treeDiffers = splitNul(runGit(['diff', 'HEAD', '--name-only', '-z'], ROOT));
    } catch { /* treat as differing */ treeDiffers = staged; }
    const stale = !staged.some((p) => treeDiffers.includes(p));
    const lines = [
      `the index differs from HEAD at ${ROOT} for ${staged.length} path(s): ${safeText(listPaths(staged))} — no pick was started.`,
    ];
    if (stale) {
      lines.push('The working tree equals HEAD for those paths, so the index alone is stale.');
      lines.push(`Clear it with \`git reset -q\` run in ${ROOT}, then run --integrate again.`);
    } else {
      lines.push('Commit those changes or set them aside first, then run --integrate again.');
    }
    refuse(lines);
    return;
  }

  printOmissions();
  console.log(`Integrating ${toPick.length} commit(s) into ${ROOT}:`);
  for (const commit of toPick) {
    console.log(`  ${describeCommit(commit)}`);
  }

  const landed = [];
  for (const commit of toPick) {
    try {
      // -x appends the whole-line record `(cherry picked from commit <full-hash>)`
      // to the landed commit's message. classifyWorktrees() reads that record
      // to call a worktree integrated when the pick's diff changed on the way
      // in (a resolved conflict, or drifted context) and `git cherry` can no
      // longer match it by patch id. External invariant this relies on (git's
      // behaviour, not ours): on a conflict git writes the origin line into the
      // PENDING pick message before it stops, so `cherry-pick --continue` (and
      // a plain `git commit --no-edit`) keeps it; `cherry-pick --abort` and
      // re-applying by hand loses it.
      runGit(['cherry-pick', '-x', commit], ROOT);
    } catch (err) {
      const stderr = (err.stderr || '').toString();
      const stdout = (err.stdout || '').toString();
      console.error('');
      if (gitHeadPathExists(ROOT, 'CHERRY_PICK_HEAD')) {
        const stderrT = stderr.trim();
        const stdoutT = stdout.trim();
        console.error(`${RED}CONFLICT: cherry-pick of ${commit.slice(0, 7)} stopped at ${ROOT} — no auto-abort.${RESET}`);
        if (stdoutT) console.error(DIM + stdoutT + RESET);
        if (stderrT) console.error(DIM + stderrT + RESET);
        console.error(`${YELLOW}Resolve the conflict, then run one of:${RESET}`);
        console.error(`  git -C "${ROOT}" cherry-pick --abort      # discard this pick`);
        console.error(`  git -C "${ROOT}" cherry-pick --continue   # after fixing conflicts and staging the result`);
        console.error(
          `${DIM}The origin record is already in the pending message and survives \`cherry-pick --continue\`; abort-and-reapply-by-hand loses it.${RESET}`
        );
        console.error(
          `${DIM}After \`cherry-pick --continue\`, run the same --integrate command again: commits already landed are skipped (printed as "already landed") and only the missing ones are picked.${RESET}`
        );
      } else {
        // No pick is in progress, so there is nothing to resolve: print git's
        // own output verbatim and none of the conflict wording (T-970 (g)).
        console.error(`${RED}FAILED: cherry-pick of ${commit.slice(0, 7)} did not land at ${ROOT}; no pick is in progress.${RESET}`);
        if (stdout) process.stderr.write(stdout);
        if (stderr) process.stderr.write(stderr);
      }
      if (landed.length > 0) {
        console.log('');
        const stopped = gitHeadPathExists(ROOT, 'CHERRY_PICK_HEAD') ? 'conflict' : 'failure';
        console.log(`${GREEN}Landed before the ${stopped}:${RESET}`);
        for (const h of landed) console.log(`integrated: ${h}`);
      }
      process.exitCode = 1;
      return;
    }
    const shortHash = runGit(['rev-parse', '--short', 'HEAD'], ROOT).trim();
    landed.push(shortHash);
    console.log(`integrated: ${shortHash}`);
  }

  if (taskId) {
    const upperTaskId = taskId.toUpperCase();
    const backlogPath = path.join(ROOT, 'BACKLOG.md');
    let found = false;
    if (fs.existsSync(backlogPath)) {
      const backlog = fs.readFileSync(backlogPath, 'utf8');
      const loc = locateTaskBlock(backlog, upperTaskId);
      found = loc.count === 1;
    }
    console.log('');
    if (found) {
      const lastHash = landed[landed.length - 1];
      console.log(`${CYAN}Suggested next step (this command writes no state itself):${RESET}`);
      console.log(`  ./scripts/mavp-operator --set-status ${upperTaskId} merged --commit ${lastHash}`);
    } else {
      console.log(
        `${YELLOW}${upperTaskId} not found (or duplicated) in ${backlogPath} — no --set-status suggestion printed.${RESET}`
      );
    }
  }

  process.exitCode = 0;
}

if (require.main === module) {
  main();
}

module.exports = { landedStatuses, mergeVerdict, classifyPlan, mergeRefusalLines, safeText, describeCommit };
