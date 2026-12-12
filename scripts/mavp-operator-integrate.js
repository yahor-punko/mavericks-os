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
 * Before the first pick the command prints the number of commits and one line
 * per commit (short hash and subject). The `integrated: <short-hash>` lines
 * are unchanged.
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
function runGit(args, cwd) {
  return cp.execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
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
  'Refuses before any pick (no pick is started): a spec or --branch value beginning with a dash; --branch with',
  'a positional spec; a branch more than one commit ahead given positionally (use --branch); a range whose left',
  'endpoint is neither an ancestor of HEAD nor a recorded pick origin (use first^..tip); an index that differs',
  'from HEAD (REFUSED line naming the staged paths; git reset -q when the index alone is stale); with --branch,',
  'a source worktree holding uncommitted or untracked files. Also refuses on a never-a-project root, a linked',
  'worktree or an in-progress pick; writes no state artifacts.',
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

/** True when refs/heads/<name> exists. */
function isLocalBranch(name) {
  try {
    runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${name}^{commit}`], ROOT);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when the range left endpoint is an ancestor of HEAD, or HEAD's history
 * carries a whole-line pick-origin record naming it.
 */
function leftEndpointAccepted(left) {
  const full = runGit(['rev-parse', '--verify', `${left}^{commit}`], ROOT).trim();
  try {
    runGit(['merge-base', '--is-ancestor', full, 'HEAD'], ROOT);
    return true;
  } catch { /* not an ancestor — fall through to the origin record */ }
  const hit = runGit(
    ['log', '-n1', '--format=%H', '--fixed-strings', `--grep=(cherry picked from commit ${full})`, 'HEAD'],
    ROOT
  ).trim();
  return hit !== '';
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
  const specs = branch !== null ? [`HEAD..${branch}`] : positional;
  const commits = [];
  let currentSpec = specs[0];
  try {
    if (branch !== null && !isLocalBranch(branch)) {
      console.error(`${RED}Error: "${branch}" is not a local branch in ${ROOT}.${RESET}`);
      process.exitCode = 1;
      return;
    }
    for (const spec of specs) {
      currentSpec = spec;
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
        commits.push(runGit(['rev-parse', '--verify', `${spec}^{commit}`], ROOT).trim());
      }
    }
  } catch (err) {
    console.error(`${RED}Error: could not resolve "${currentSpec}" in ${ROOT}.${RESET}`);
    const stderr = (err.stderr || '').toString().trim();
    if (stderr) console.error(DIM + stderr + RESET);
    process.exitCode = 1;
    return;
  }

  if (commits.length === 0) {
    console.log(`${YELLOW}No commits in range "${specs.join(' ')}" — nothing to integrate.${RESET}`);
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
      `the index differs from HEAD at ${ROOT} for ${staged.length} path(s): ${listPaths(staged)} — no pick was started.`,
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

  // --branch only: a source branch checked out in a linked worktree that holds
  // uncommitted or untracked files is refused, since those files are not in the
  // commits about to be picked. The positional form never inspects it.
  if (branch !== null) {
    const wt = sourceWorktreeFor(branch);
    if (wt) {
      let dirty = [];
      try {
        dirty = splitNul(runGit(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'], wt)).map((e) => e.slice(3));
      } catch { /* an unreadable worktree is not inspected further */ }
      if (dirty.length > 0) {
        refuse([
          `branch "${branch}" is checked out in the linked worktree ${wt}, which has uncommitted or untracked files: ${listPaths(dirty)}.`,
          'They are not in the commits to be picked — commit or remove them first; no pick was started.',
        ]);
        return;
      }
    }
  }

  console.log(`Integrating ${commits.length} commit(s) into ${ROOT}:`);
  for (const commit of commits) {
    console.log(`  ${runGit(['show', '-s', '--format=%h %s', commit], ROOT).trim()}`);
  }

  const landed = [];
  for (const commit of commits) {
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

main();
