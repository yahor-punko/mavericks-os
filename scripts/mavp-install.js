#!/usr/bin/env node

/**
 * mavp-install.js
 *
 * Bootstraps Mavericks framework into a new project.
 *
 * Writes one file into target/scripts/:
 *   - mavp-operator          (bash wrapper that delegates to mavericks)
 *
 * Every operator script — including --agent and --close-session — runs from the
 * local mavericks installation via the bash wrapper; none is copied into the
 * project. A project-local .js file is loaded under the project's own
 * package.json, so a copy there fails in a "type": "module" project (T-956).
 * Older installs left two project-local copies (scripts/mavp-operator-agent.js
 * and scripts/mavp-operator-close-session.js); --update removes them (see
 * removeLegacyProjectScripts()).
 *
 * Usage:
 *   node /path/to/mavericks/scripts/mavp-install.js <target-dir>
 *   node /path/to/mavericks/scripts/mavp-install.js <target-dir> --yes
 *   node /path/to/mavericks/scripts/mavp-install.js <target-dir> --transcript-archive
 *   node /path/to/mavericks/scripts/mavp-install.js --check <target-dir>
 *   node /path/to/mavericks/scripts/mavp-install.js --update <target-dir> [--transcript-archive]
 *   node /path/to/mavericks/scripts/mavp-install.js --hooks-only <target-dir> [--transcript-archive]
 *   node /path/to/mavericks/scripts/mavp-install.js --update <target-dir> --no-shared-checkout-guard
 *   node /path/to/mavericks/scripts/mavp-install.js --update <target-dir> --shared-checkout-guard
 *   node /path/to/mavericks/scripts/mavp-install.js <target-dir> --turn-notice
 *   node /path/to/mavericks/scripts/mavp-install.js --strip <target-dir> [--keep-artifacts]
 *   node /path/to/mavericks/scripts/mavp-install.js <target-dir> --stale-source-ok
 *
 * Modes:
 *   (default)    — write the wrapper if missing, show status (names any legacy project-local
 *                  script copy that --update would remove)
 *   --check      — report what would be done, exit 1 if not bootstrapped. Writes nothing in every
 *                  flag combination: --check wins over --update, --hooks-only and --strip, which
 *                  are then not performed (one notice line names them), as --help wins over all.
 *   --update     — re-sync the framework from mavericks: .claude/ (overwrites existing), the
 *                  wrapper, and remove the two legacy project-local copies (symbolic-link
 *                  scripts/ entry: copies left alone; a failed unlink is reported, not fatal)
 *                  does NOT touch artifacts (BACKLOG.md, TASK_STATUS.md, PROCESS_STATE.*)
 *   --hooks-only — sync ONLY the managed hooks (PostToolUse validator hook, SessionStart,
 *                  PostCompact) into .claude/settings.local.json, plus the .mavp-hook-ts
 *                  and HANDOFF.md gitignore entries. Touches no other file — no wrapper, no agents/skills/rules,
 *                  no legacy-script removal. This is the safe, narrow command to run
 *                  when only hooks need to be activated/refreshed in a directory — including
 *                  the canonical self-activation case described below.
 *   --strip      — remove mavericks files from the project (pre-publish cleanup).
 *                WARNING: destructive. Run before pushing to a public repo or publishing a package.
 *                Prints a deletion manifest labeling each path's git-recoverability BEFORE any
 *                prompt (tracked / tracked-with-uncommitted-changes / NOT TRACKED — IRRECOVERABLE).
 *                Two-stage confirm: plumbing (regenerable via reinstall) is [y/N]; state artifacts
 *                (BACKLOG.md, TASK_STATUS.md, PROCESS_STATE.*, EXECUTION_LOG.md, SKILL_PROPOSALS/)
 *                require typing the word "delete" if any state path is git-irrecoverable, else [y/N].
 *                Pass --keep-artifacts to skip the state-artifacts group entirely. Requires an
 *                interactive TTY — non-interactive runs print the manifest, delete nothing, exit 1.
 *                Does not affect npm/Docker ignores — those are the safer alternative.
 *
 * --yes / -y — accepts the default answer to the fresh-install file-creation prompt without
 *              asking (works at a real TTY too). Ignored (no effect, prints a notice) in
 *              --strip mode — it never bypasses the strip refuse/confirm gates. Accepted and
 *              ignored by --update / --check, which have no prompts.
 *
 * --stale-source-ok (T-477) — deterministic escape hatch for the behind-upstream
 *              guard. The resolved framework source (path.join(FRAMEWORK_DIR,'..') —
 *              i.e. wherever this script itself lives, MAVERICKS_HOME > ~/.mavericks >
 *              legacy) may be a git clone of the public mirror that is behind its own
 *              upstream (e.g. an adopter's ~/.mavericks that was never `git pull`ed
 *              after a release shipped) — installing from a behind-upstream source
 *              silently syncs stale framework files and stamps a stale
 *              mavericks_version. Fresh install / --update / --hooks-only refuse
 *              (exit 1, no file written) when confirmed behind, printing the exact
 *              remediation (`git -C <sourceRoot> pull`); pass --stale-source-ok to
 *              proceed anyway. --check prints the same warning but always continues
 *              (read-only). --strip skips the guard entirely. Identical behavior in
 *              TTY and non-TTY sessions — this is not an interactive confirm, so it
 *              does not conflict with the non-TTY auto-proceed contract described
 *              below. See detectBehindUpstreamGuard() for the full no-op-condition
 *              contract (not a git work tree, no upstream/detached HEAD, fetch
 *              failure, etc. all degrade silently with no warning and no exit-code
 *              change). Orthogonal to the T-444 stale-source guard above (that one
 *              compares semver against a sibling install on self-install only; this
 *              one checks the source's relationship to its own git remote,
 *              regardless of self-install).
 *
 * --transcript-archive (T-422) — opt-in, default OFF. When set, merges a sentinel-identified
 *              managed SessionStart hook that sweeps this project's Claude Code session
 *              transcripts (~/.claude/projects/<cwd-slug>/*.jsonl) into
 *              <project>/.mavp/transcripts/<session-id>.jsonl on every session start — see
 *              scripts/mavp-transcript-archive.js and docs/core/BOOTSTRAP_GUIDE.md —
 *              "Transcript archive". Also adds `.mavp/transcripts/` to the target project's
 *              .gitignore (transcripts are privacy-sensitive full session content — never
 *              git-tracked). Fresh install wires the hook in at seed time; --update and
 *              --hooks-only merge it into an already-bootstrapped project via the same
 *              mergeManagedHooks() machinery used for the validator/lifecycle hooks.
 *              Installing WITHOUT this flag adds no such entry. Once added, a later --update
 *              run (with or without the flag) preserves and refreshes the existing entry —
 *              only a fresh, never-flagged install/update skips adding it in the first place.
 *              To disable: remove the managed SessionStart entry from
 *              .claude/settings.local.json by hand (identifiable by the
 *              `: mavp-transcript-archive-hook;` sentinel prefix or the
 *              `mavp-transcript-archive.js` filename in its command) — a subsequent --update
 *              without --transcript-archive will not re-add it.
 *
 * --turn-notice (T-1008) — opt-in, default OFF. When set, merges two sentinel-identified
 *              managed entries, SubagentStart and PostToolBatch, that run
 *              scripts/mavp-turn-notice-hook.js: it counts a capped sub-agent's turns and, from
 *              its first notice turn on, injects the turn-budget notice (docs/AGENT_SPEC.md —
 *              "Turn-budget notice") into the agent's context. Added by fresh install (when the
 *              settings file is created), --update and --hooks-only; --no-hooks skips them with
 *              the rest of the hooks merge on --update; --check previews them and writes nothing.
 *              Once present, a later --update with or without the flag refreshes them in place.
 *              Recognised only by the `: mavp-turn-notice-hook;` sentinel prefix, so an
 *              operator-authored entry is never touched. Also adds `.mavp/turn-notices.log` to
 *              .gitignore. To disable: delete both sentinel-prefixed entries from
 *              .claude/settings.local.json by hand. See docs/core/BOOTSTRAP_GUIDE.md —
 *              "Turn-budget notice hook".
 *
 * Shared-checkout guard (T-1058) — on by default, no flag. One sentinel-identified managed
 *              PreToolUse entry (matcher Bash) runs scripts/mavp-shared-checkout-guard-hook.js,
 *              which refuses a sub-agent's HEAD-moving git command in the project's primary
 *              checkout. Added by fresh install (when the settings file is created), --update
 *              and --hooks-only; --no-hooks skips it with the rest of the hooks merge;
 *              --check previews it. Recognised only by the `: mavp-shared-checkout-guard-hook;`
 *              sentinel prefix. Being on by default, a deleted entry is added back by the
 *              next --update or --hooks-only unless the project declined it (T-1073):
 *              --no-shared-checkout-guard removes the managed entry and records the id
 *              shared-checkout-guard under installer_optouts in PROCESS_STATE.json, and every
 *              installer mode (--hooks-only included) then leaves the project without it and
 *              prints that the guard is off; --shared-checkout-guard clears the record and adds
 *              the entry back. The two flags together are refused (exit 1) before any write.
 *              See docs/core/BOOTSTRAP_GUIDE.md — "Shared-checkout guard".
 *
 * Non-TTY contract — asymmetric by design:
 *   default install — when stdin is not a TTY, the file-creation prompt is skipped and the
 *                      install proceeds as if answered Y (agent Bash sessions can bootstrap
 *                      a project without hanging or silently creating nothing).
 *   --strip          — when stdin is not a TTY, prints the manifest, deletes nothing, exits 1.
 *                       This refusal is NOT bypassable by --yes (destructive action requires
 *                       a real interactive confirmation).
 *
 * After bootstrap, the generated wrapper and hooks resolve the mavericks install location as:
 * explicit MAVERICKS_HOME env var > ~/.mavericks (canonical) > ~/Documents/mavericks (legacy).
 * Set MAVERICKS_HOME if mavericks lives somewhere else entirely.
 *
 * Self-install detection — if the resolved target directory (compared via fs.realpathSync on
 * both sides, so a symlinked home like ~/.mavericks -> ~/Documents/mavericks is still caught) IS
 * the mavericks framework's own root, --update (and a fresh install's wrapper write) skip:
 * overwriting scripts/mavp-operator, the legacy-script removal, and the .claude/
 * {agents,skills,rules} copy — those files ARE the source here, copying them onto themselves
 * would be a no-op at best and a downgrade at worst. Only the hooks/config-related steps still
 * run (mergeManagedHooks, settings backfills, the .mavp-hook-ts gitignore entry, the pre-commit
 * hook copy). `--hooks-only <dir>` is the explicit, minimal command for this case.
 *
 * Content-sniff refusal guard — separately, `--update` also refuses to overwrite an EXISTING
 * wrapper that is already in canonical self-referential form (dispatches via
 * "$SCRIPT_DIR/mavp-operator-dashboard.js" and does not export MAVERICKS_PROJECT_ROOT), even when
 * the target is NOT detected as self-install — e.g. running the installer from one mavericks
 * checkout against a different mavericks checkout's directory. A warning is printed and the
 * wrapper is left untouched instead of being downgraded to the adopter form.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { execSync, execFileSync } = require('node:child_process');
const { MAVERICKS_VERSION } = require('./mavp-version.js');
// T-799: the installer's write set (hooks, .claude dirs, synced scripts, wrapper
// name) lives once in the lib, which also derives isInstallerManagedPath() from it.
const {
  HOOK_NAMES, CLAUDE_DIRS, LEGACY_PROJECT_SCRIPTS, BASH_FILE, isFrameworkSourceTree,
  computeRetirableWorkarounds, listIntakeItems, resolveIntakeDir,
  findClaudeMdOnDemandDuplicates,
  PROJECT_AGENT_TOOLS_REL, readProjectAgentToolGrants, formatGrantProblemLine, quoteForReport,
  composeAgentSpecContent, removedToolEntries,
} = require('./mavp-operator-lib.js');

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';
const CYAN = '\x1b[36m';

const FRAMEWORK_DIR = path.resolve(__dirname);

// Mavericks files to exclude from npm/Docker artifacts and --strip.
// IMPORTANT: Keep this list in sync with templates/deploy-ci-paths-ignore.fragment.yml.
// Both must cover the same set of framework-owned paths.
const MAVERICKS_IGNORE_PATTERNS = [
  '# Mavericks operating model — not for distribution',
  'BACKLOG.md',
  'TASK_STATUS.md',
  'PROCESS_STATE.md',
  'PROCESS_STATE.json',
  'EXECUTION_LOG.md',
  '.claude/',
  '.mavp/',
  'SKILL_PROPOSALS/',
  'scripts/mavp-operator',
  'scripts/mavp-operator-agent.js',
  'scripts/mavp-operator-close-session.js',
];

// The wrapper name (BASH_FILE) and the legacy project-local script names
// (LEGACY_PROJECT_SCRIPTS) come from the lib (T-799, T-956). Every operator
// script stays in mavericks only.

function readUtf8(p) {
  try { return fs.readFileSync(p, 'utf8'); }
  catch { return null; }
}

// Project-owned root artifacts seeded from templates/ — single module-scope
// definition shared by the fresh-install path and the --update branch (T-785).
// A target is only ever created when missing; an existing file is never read,
// rewritten or touched.
const ARTIFACT_TEMPLATES = [
  { template: 'BACKLOG_TEMPLATE.md', target: 'BACKLOG.md' },
  { template: 'TASK_STATUS_TEMPLATE.md', target: 'TASK_STATUS.md' },
  { template: 'PROCESS_STATE_TEMPLATE.md', target: 'PROCESS_STATE.md' },
  // MODULES.md goes in docs/ — project declares its own module types
  { template: 'MODULES.md', target: path.join('docs', 'MODULES.md') },
  // REPO_MAP.md goes in docs/ — project declares its own repo entries
  { template: 'REPO_MAP_TEMPLATE.md', target: path.join('docs', 'REPO_MAP.md') },
  // ARCHITECTURE.md goes in docs/ — project fills in its own architecture details
  { template: 'ARCHITECTURE.md', target: path.join('docs', 'ARCHITECTURE.md') },
];

/**
 * T-946: write one shipped agent spec into the target, composing the adopter's
 * declared tool grants (.claude/project-agent-tools.json, read-only here) onto
 * its tools line via the lib's shared composeAgentSpecContent(). With no
 * grant to apply the file is a byte-exact copy. `grantInfo` comes from
 * readProjectAgentToolGrants() and was validated before any write; `role` is
 * only ever used as a Map key, never joined into a path (srcPath/dstPath are
 * built from the enumerated directory entry by the caller). Returns
 * { applied, removed }: `applied` are the entries appended, `removed` the
 * undeclared entries an overwrite of an existing target dropped.
 */
function writeAgentSpec(srcPath, dstPath, role, grantInfo, overwrite) {
  const declared = grantInfo.grants.get(role) || [];
  let removed = [];
  if (overwrite && fs.existsSync(dstPath)) {
    removed = removedToolEntries(readUtf8(dstPath) || '', fs.readFileSync(srcPath, 'utf8'), declared);
  }
  let applied = [];
  if (declared.length > 0) {
    const composed = composeAgentSpecContent(fs.readFileSync(srcPath, 'utf8'), declared);
    applied = composed.applied;
    if (applied.length > 0) {
      fs.writeFileSync(dstPath, composed.content, 'utf8');
      return { applied, removed };
    }
  }
  fs.copyFileSync(srcPath, dstPath);
  return { applied, removed };
}

function printGrantApplied(role, applied) {
  for (const entry of applied) {
    // `role` is an enumerated shipped role name. Each `entry` has passed validateToolEntry,
    // so under today's validator the report escaper changes nothing but the quotes; it is
    // here so a later loosening of the validator cannot put an unescaped entry on a line.
    console.log(`  ${GREEN}grant${RESET}    ${role}: ${quoteForReport(entry, true)} ${DIM}(applied from ${PROJECT_AGENT_TOOLS_REL} to .claude/agents/${role}.md)${RESET}`);
  }
}

function printGrantRemoved(relFile, removed) {
  for (const entry of removed) {
    console.log(`  ${YELLOW}removed${RESET}  ${relFile}: tool grant ${quoteForReport(entry, true)} is not declared in ${PROJECT_AGENT_TOOLS_REL} ${DIM}(add it there to keep it across --update)${RESET}`);
  }
}

/**
 * Seed every missing ARTIFACT_TEMPLATES target in targetDir from templates/.
 * Existing targets are skipped without being read. A missing template source
 * is skipped silently. Returns the list of target paths (relative to targetDir)
 * that were created, in ARTIFACT_TEMPLATES order. Callers own the printing.
 * The --update caller skips this entirely on self-install (the canon must
 * never receive these templates).
 */
function seedMissingArtifacts(targetDir) {
  const templatesDir = path.join(FRAMEWORK_DIR, '..', 'templates');
  const created = [];
  for (const { template, target } of ARTIFACT_TEMPLATES) {
    const targetPath = path.join(targetDir, target);
    if (fs.existsSync(targetPath)) continue;
    const src = readUtf8(path.join(templatesDir, template));
    if (!src) continue;
    // Ensure parent directory exists (e.g. docs/)
    const parentDir = path.dirname(targetPath);
    if (!fs.existsSync(parentDir)) fs.mkdirSync(parentDir, { recursive: true });
    fs.writeFileSync(targetPath, src, 'utf8');
    created.push(target);
  }
  return created;
}

/**
 * Write an executable file atomically: temp file → chmod → rename.
 *
 * Why: when this script is invoked THROUGH the bash wrapper it is about to
 * regenerate (e.g. `./scripts/mavp-operator --install --update .`), an
 * in-place truncate-rewrite (fs.writeFileSync directly on the destination)
 * mutates the very inode the running bash process has open and is reading
 * from. Bash's read offset into that file is invalidated mid-execution,
 * producing a spurious "syntax error" and non-zero exit even though the
 * update itself succeeded. Writing to a temp file and renaming over the
 * destination is atomic on POSIX filesystems — the running bash process
 * keeps its original inode/fd untouched; only the directory entry flips.
 *
 * The mode is set on the temp file BEFORE the rename so there is no window
 * where the destination is non-executable, and so the result is umask-proof.
 */
function writeExecutableAtomicSync(dst, content) {
  const tmp = dst + '.tmp-' + process.pid;
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, dst);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { /* best-effort cleanup */ }
    throw e;
  }
}

/**
 * Number of the target's feedback items (alias from its PROCESS_STATE.json
 * feedback_alias) whose workaround is retirable at the version being installed.
 * Read-only; 0 when the alias, the inbox or any item is absent or unreadable (T-831).
 */
function countRetirableWorkarounds(targetDir) {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(targetDir, 'PROCESS_STATE.json'), 'utf8'));
    const alias = state && typeof state.feedback_alias === 'string' ? state.feedback_alias.trim() : '';
    if (!alias) return 0;
    const items = listIntakeItems(resolveIntakeDir()).filter((e) => e.alias === alias);
    return computeRetirableWorkarounds(items, MAVERICKS_VERSION).filter((c) => c.status === 'retire').length;
  } catch {
    return 0;
  }
}

/**
 * The single CLAUDE.md measurement of an --update (T-895, T-902): runs
 * findClaudeMdOnDemandDuplicates() against the installer's own source root and
 * returns its result, or null when there is nothing to report on (no CLAUDE.md, a
 * framework source tree, a missing framework root, or any unexpected error). Both
 * closing lines of the --update branch are formatted from this one result, so an
 * update measures once. Read-only; CLAUDE.md is never edited.
 */
function measureClaudeMd(targetDir) {
  try {
    const dup = findClaudeMdOnDemandDuplicates(targetDir, { frameworkRoot: path.join(FRAMEWORK_DIR, '..') });
    if (!dup || dup.skipped) return null;
    return dup;
  } catch {
    return null;
  }
}

/**
 * The one-line CLAUDE.md duplicate pointer (T-895), formatted from a measureClaudeMd()
 * result: the line to print, or null when nothing is removable now. Returns a
 * measurement-based line only — no CLAUDE.md text.
 */
function claudeMdDuplicatePointer(dup) {
  if (!dup || !(dup.removable_now_chars > 0)) return null;
  return `CLAUDE.md duplicates: ${dup.removable_now_chars} chars of CLAUDE.md already load on demand from the framework — run ./scripts/mavp-operator --check-sync`;
}

/**
 * The one-line always-loaded context size (T-902), formatted from a measureClaudeMd()
 * result: the target's always-loaded character count N (CLAUDE.md, recursive @ imports
 * and unscoped rules) against the project's resolved validator budget B, read through
 * the validator's own resolveArtifactBudgets() on the target's PROCESS_STATE.json. The
 * line discloses a budget above the framework default (read from the validator's
 * DEFAULT_ARTIFACT_BUDGETS, never restated here) and marks N above B. Numbers and fixed
 * words only — no project text, no project file name. Null when there is no measurement.
 */
function layer0SizeLine(dup, targetDir) {
  try {
    if (!dup) return null;
    // Lazy require: the validator is only needed for this one advisory line.
    const { resolveArtifactBudgets, DEFAULT_ARTIFACT_BUDGETS } = require('./mavp-validator.js');
    const frameworkDefault = DEFAULT_ARTIFACT_BUDGETS.always_loaded_max_chars;
    const n = dup.always_loaded_chars;
    let b = Number(resolveArtifactBudgets(path.join(targetDir, 'PROCESS_STATE.json')).always_loaded_max_chars);
    if (!Number.isFinite(b)) b = frameworkDefault;
    let line = `always-loaded context: ${n} chars against a budget of ${b}`;
    if (b > frameworkDefault) line += ` (budget raised above the framework default of ${frameworkDefault})`;
    if (n > b) line += ' — over budget, run ./scripts/mavp-operator --validate';
    return line;
  } catch {
    return null;
  }
}

/**
 * Content-sniff identity check for the "refusal guard" (T-406): is `content` a
 * canonical, self-referential mavericks wrapper — one that dispatches core
 * commands via `$SCRIPT_DIR/mavp-operator-dashboard.js` directly and does NOT
 * export MAVERICKS_PROJECT_ROOT? That shape only occurs in mavericks' own
 * checked-in scripts/mavp-operator (this is exactly the canonical wrapper
 * mavericks ships for itself — see scripts/mavp-operator in this repo). The
 * adopter wrapper produced by buildBashWrapper() always exports
 * MAVERICKS_PROJECT_ROOT, so the two forms are mutually exclusive by
 * construction. Used to refuse downgrading a canonical wrapper found at a
 * non-self-install target (e.g. installer run from one mavericks checkout
 * against a different mavericks checkout's directory).
 */
function isCanonicalSelfReferentialWrapperContent(content) {
  if (typeof content !== 'string') return false;
  return content.includes('$SCRIPT_DIR/mavp-operator-dashboard.js') && !content.includes('MAVERICKS_PROJECT_ROOT');
}

/**
 * T-961: the one place that decides whether the target's scripts entry is itself a
 * symbolic link (an lstat of <target>/scripts; false when it does not exist or cannot
 * be inspected). Both the legacy-copy listing's callers and the removal consult it,
 * so a linked scripts directory never has its contents removed by --update.
 */
function isScriptsEntrySymlink(targetDir) {
  try { return fs.lstatSync(path.join(targetDir, 'scripts')).isSymbolicLink(); } catch { return false; }
}

/**
 * T-956: classify the legacy project-local operator scripts older installs left in
 * <target>/scripts. Read-only: each of the two names is lstat-ed, so a symbolic link
 * AT a legacy name is reported as a link, never followed. The path is the target's
 * scripts directory joined with one of the two fixed names in LEGACY_PROJECT_SCRIPTS;
 * nothing else reaches it. If the scripts entry itself is a link, the lstat resolves
 * through it, which is why removal consults isScriptsEntrySymlink() first (T-961).
 * Returns one entry per existing entry:
 * { file, kind: 'file' | 'symlink' | 'directory' | 'other' }.
 */
function listLegacyProjectScripts(targetDir) {
  const found = [];
  for (const file of LEGACY_PROJECT_SCRIPTS) {
    let st;
    try { st = fs.lstatSync(path.join(targetDir, 'scripts', file)); } catch { continue; }
    const kind = st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'other';
    found.push({ file, kind });
  }
  return found;
}

/**
 * T-956: remove the legacy project-local operator scripts (--update only; the caller
 * applies the self-install and framework-source-tree guards before calling). A regular
 * file or a symlink at a legacy name is unlinked with fs.unlinkSync, never a recursive
 * removal, and such a symlink's target is never touched. A directory (or anything that
 * is not a file or symlink) at the path is left alone. T-961: when the target's scripts
 * entry is itself a symbolic link nothing is removed (isScriptsEntrySymlink()), and an
 * unlink that throws is recorded and the loop carries on. Returns
 * { removed: [file names], failed: [{ file, code }], linkedScripts: boolean }.
 */
function removeLegacyProjectScripts(targetDir) {
  const result = { removed: [], failed: [], linkedScripts: false };
  if (isScriptsEntrySymlink(targetDir)) {
    result.linkedScripts = true;
    return result;
  }
  for (const { file, kind } of listLegacyProjectScripts(targetDir)) {
    if (kind !== 'file' && kind !== 'symlink') continue;
    try {
      fs.unlinkSync(path.join(targetDir, 'scripts', file));
    } catch (err) {
      result.failed.push({ file, code: (err && err.code) || 'UNKNOWN' });
      continue;
    }
    result.removed.push(file);
  }
  return result;
}

function buildBashWrapper(mavericksDirHint) {
  return `#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
PROJECT_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"

# Framework-root resolution order (T-736):
#   1. MAVERICKS_HOME env — unconditional override.
#   2. The install-time hint baked in below (the framework directory this
#      wrapper was actually generated from), used only when it still probes
#      framework-shaped (a scripts/mavp-validator.js under it) — matching the
#      hook command templates' project-local probe idiom.
#   3. $HOME/.mavericks, if it exists.
#   4. $HOME/Documents/mavericks, if it exists.
# A single terminal check on the resolved root covers all four branches
# (including the env override) and refuses loudly, naming every candidate
# tried, instead of letting "set -euo pipefail" surface a raw node
# module-loader stack trace for a path the operator may never have had.
MAVERICKS_HINT="${mavericksDirHint}"
if [ -n "\${MAVERICKS_HOME:-}" ]; then
  MAVERICKS_ROOT="$MAVERICKS_HOME"
elif [ -f "$MAVERICKS_HINT/scripts/mavp-validator.js" ]; then
  MAVERICKS_ROOT="$MAVERICKS_HINT"
elif [ -d "$HOME/.mavericks" ]; then
  MAVERICKS_ROOT="$HOME/.mavericks"
elif [ -d "$HOME/Documents/mavericks" ]; then
  MAVERICKS_ROOT="$HOME/Documents/mavericks"
else
  MAVERICKS_ROOT=""
fi

if [ -z "$MAVERICKS_ROOT" ] || [ ! -d "$MAVERICKS_ROOT" ]; then
  echo "mavp-operator: could not resolve the mavericks framework directory. Tried:" >&2
  echo "  MAVERICKS_HOME env:        \${MAVERICKS_HOME:-<unset>}" >&2
  echo "  install-time hint:        $MAVERICKS_HINT" >&2
  echo "  \$HOME/.mavericks:          $HOME/.mavericks" >&2
  echo "  \$HOME/Documents/mavericks: $HOME/Documents/mavericks" >&2
  echo "Set MAVERICKS_HOME to the mavericks framework directory and retry." >&2
  exit 1
fi

MAVERICKS="$MAVERICKS_ROOT/scripts"

export MAVERICKS_PROJECT_ROOT="$PROJECT_ROOT"
export MAVERICKS_SCRIPTS="$MAVERICKS"

# --help in ANY argument position prints this help and dispatches nothing (T-909),
# except when the first argument is --agent or --snapshot: those two keep
# their own --help usage and are dispatched as usual. --install is NOT exempt:
# the installer has no --help handler and would bootstrap the current directory. Several
# dispatched flags take free-form values, so a trailing --help used to be
# forwarded as a value (or dropped) and ran the flag's real action.
WANT_HELP=0
case "\${1-}" in
  --agent|--snapshot) ;;
  *)
    for MAVP_ARG in "$@"; do
      if [[ "$MAVP_ARG" == "--help" ]]; then
        WANT_HELP=1
      fi
    done
    ;;
esac

if [[ "\${1-}" == "--help" || "$WANT_HELP" == "1" ]]; then
  echo "Usage: ./scripts/mavp-operator [flag]"
  echo ""
  echo "Flags:"
  echo "  --agent          Print session context summary for the Main Agent"
  echo "                       Usage: --agent [--brief] (--brief prints the operator-facing session brief text instead of JSON)"
  echo "  --watch          Dashboard watch mode (r = refresh, s = snapshot, q = quit)"
  echo "  --snapshot       Print a text snapshot of current project state"
  echo "  --emit-bundle    Print a task's context prefetch bundle to stdout (read-only)"
  echo "                   Usage: --emit-bundle T-NNN"
  echo "  --handoff        Write HANDOFF.md context file for cross-session continuity"
  echo "  --close-session  Run end-of-session ritual (sweep merged tasks, commit; never advances the wave)"
  echo "  --close-wave     Advance the wave (the ONLY wave-advance path): terminal = type the wave number; agent = --operator-confirmed \\"<operator's statement>\\""
  echo "                       Usage: --close-wave [--interactive] [--operator-confirmed \\"statement\\"] [--carry-over [\\"statement\\"]] [--next-goal \\"text\\"]"
  echo "                       Run --close-session first: it sweeps merged tasks out of Active tasks; --close-wave refuses while any remain"
  echo "                       --carry-over (opt-in) moves unfinished entries (planned, qa_passed, in-flight) into the next wave intact; agent path: --carry-over \\"<operator's statement>\\" required"
  echo "  --set-strategy-note  Set wave strategy context note (persists until --close-session)"
  echo "  --set-wave-goal  Set the wave goal (PROCESS_STATE.json wave_goal) non-interactively"
  echo "                       Usage: --set-wave-goal \\"text\\" (empty string clears; missing argument exits 1)"
  echo "  --set-next-action    Sanctioned write path for PROCESS_STATE.json's next_action field, gated by"
  echo "                       classifyNextAction(): refuses (exit 1, no write) when the value contains a"
  echo "                       volatile fact; a value not beginning with T-NNN is written with a non-blocking"
  echo "                       advisory; regenerates PROCESS_STATE.md after a successful write"
  echo "                       Usage: --set-next-action \"text\" (empty string clears)"
  echo "  --feedback       Submit structured feedback to the framework intake inbox (local channel)"
  echo "                       Usage: --feedback --file <path> [--adopter <alias>] | --set-alias <alias> | --status | --ack <id> | --pull"
  echo "                              | --github (--file <path> | --item <id>) [--repo <owner/repo>] --operator-confirmed \\"statement\\""
  echo "                              | --draft \\"title\\" [--summary \\"one line\\"] [--area <text>] [--kind bug|proposal|question] | --drafts | --discard <draft path>"
  echo "  --migrate        Read-only: find mavp-workaround tags in this repo and harness memory and report which are retirable"
  echo "                       Usage: --migrate [--legacy]"
  echo "  --intake         Framework repo only: list, brief, triage and publish answers for the adopter feedback inbox"
  echo "                       Usage: --intake [--brief [ids] | --triage <id> --disposition \\"<value>\\" [--note \\"text\\"] | --publish-answers [--operator-confirmed \\"statement\\"] | --pull [--repo <owner/repo>]]"
  echo "  --new-task       Interactively create and register a new task"
  echo "  --quick-task     Quickly register a task skeleton (title + problem only)"
  echo "  --apply-decomposition [FILE] [--repo <name>] [--onto LIST]  Parse architect decomposition block and register tasks"
  echo "                   A task with no repo is refused; give it with a repo: key, --repo <name> or a one-entry docs/REPO_MAP.md (--onto also keeps a declared repo)"
  echo "                   --onto LIST re-scopes already-registered tasks from the block instead of registering them:"
  echo "                   one comma-separated entry per block task, each an existing task id or new (register as usual)"
  echo "  --quick-merge    Fast-track an XS change directly to merged (title + commit hash)"
  echo "  --update-task    Interactively update an existing task"
  echo "  --merge-task     Promote a qa_passed task to merged with evidence"
  echo "  --update-status  Atomically set task status in BACKLOG.md + TASK_STATUS.md"
  echo "  --set-status     Batch-update status for one or more tasks (comma-separated IDs)"
  echo "                   [--commit <hash|HEAD> [--replace-commit]] [--branch <name>] [--from <status>]"
  echo "                   --replace-commit forces the replacement of a verified Evidence commit that the keep rule"
  echo "                   would skip, and needs --commit"
  echo "                   [--needs-fix-rounds <N>] (N must be a non-negative integer) replaces an"
  echo "                   existing needs_fix_rounds: value in place, or inserts it, on any target status"
  echo "  --rename-task    Atomically rename a task title in BACKLOG.md and TASK_STATUS.md"
  echo "  --rescope-task   Atomically re-scope or un-defer a task"
  echo "  --set-criterion  Replace or append one numbered acceptance criterion of a registered task"
  echo "                   Usage: --set-criterion T-NNN <number>|--append --file <path>"
  echo "  --sync-status    Sync TASK_STATUS.md Status lines from BACKLOG.md Active Wave"
  echo "  --archive-merged Mid-wave: move merged task blocks out of BACKLOG.md's Active Wave /"
  echo "                   TASK_STATUS.md's Active tasks without closing the wave"
  echo "  --park-wave [N] --reason \"text\" [--until YYYY-MM-DD]"
  echo "                   Move a wave's task blocks into parked sections; --until also arms a"
  echo "                   wave recheck so the parked wave resurfaces as due on that date"
  echo "  --unpark-wave <N>  Inverse of --park-wave: restore a wave's blocks byte-for-byte"
  echo "                   and auto-ack any --until recheck armed for that wave"
  echo "  --integrate      Cherry-pick a commit or range into the resolved project root,"
  echo "                   pinned to that root regardless of the caller's cwd; writes no state"
  echo "                   Usage: --integrate <commit|base..tip>... | --branch <name> [--task T-NNN]"
  echo "                   Several specs land in order; --branch lands every commit in HEAD..<name>;"
  echo "                   base..tip excludes base (use first^..tip); refuses before any pick on a"
  echo "                   leading dash, a branch >1 ahead given positionally, a foreign range left"
  echo "                   endpoint, a differing index, or (with --branch) a dirty source worktree"
  echo "  --arm-recheck    Register a time-based recheck entry in PROCESS_STATE.json"
  echo "  --ack-recheck    Acknowledge (or --rearm, optionally --due YYYY-MM-DD) a recheck entry"
  echo "  --worktree-report  Classify agent git worktrees (dirty/unintegrated/clean-and-integrated);"
  echo "                   read-only"
  echo "  --prune-worktrees  Remove clean-and-integrated worktrees past the mtime safety window;"
  echo "                   defaults to dry-run"
  echo "  --reflect-skill <role>   Run skill reflection loop for a role (SkillOpt)"
  echo "  --check-archive  Nothing-lost check for layer-0/1 docs (removed lines must reappear in a"
  echo "                   perimeter doc or a same-commit docs/archive/ file; an added perimeter line"
  echo "                   keeping >=80% of a removed line's words, or a uniquely keyed same-file rewrite, counts as"
  echo "                   amended, not removed);"
  echo "                   read-only"
  echo "                   Usage: --check-archive (--range A..B | --staged)"
  echo "  --validate       Run the MavP validator (artifact sync check)"
  echo "  --check-sync     Compare agent/skill files in known projects against mavericks source"
  echo "  --install        Bootstrap Mavericks into a target project directory"
  echo "  --strip          Remove all Mavericks files from a project (pre-publish)"
  echo "  --demo           Run a narrated walkthrough of the operator loop against a throwaway fixture"
  echo "                   Usage: --demo [--phase dashboard|lifecycle|drift|all] [--step] [--keep] [--no-color] [--reveal <ms>]"
  echo "  --version        Print the installed Mavericks framework version"
  echo "  --help           Show this help message and exit (accepted in any argument position; dispatches nothing,"
  echo "                   except --agent and --snapshot, which keep their own --help usage)"
  echo ""
  echo "(no flag)          Open the operator dashboard"
  exit 0
elif [[ "\${1-}" == "--snapshot" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-snapshot.js" "$@"
elif [[ "\${1-}" == "--emit-bundle" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-emit-bundle.js" "$@"
elif [[ "\${1-}" == "--handoff" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-handoff.js" "$@"
elif [[ "\${1-}" == "--agent" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-agent.js" "$@"
elif [[ "\${1-}" == "--close-session" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-close-session.js" "$@"
elif [[ "\${1-}" == "--close-wave" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-close-wave.js" "$@"
elif [[ "\${1-}" == "--set-strategy-note" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-set-strategy-note.js" "$@"
elif [[ "\${1-}" == "--set-wave-goal" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-set-wave-goal.js" "$@"
elif [[ "\${1-}" == "--set-next-action" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-set-next-action.js" "$@"
elif [[ "\${1-}" == "--feedback" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-feedback.js" "$@"
elif [[ "\${1-}" == "--migrate" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-migrate.js" "$@"
elif [[ "\${1-}" == "--intake" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-intake.js" "$@"
elif [[ "\${1-}" == "--new-task" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-new-task.js" "$@"
elif [[ "\${1-}" == "--quick-task" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-quick-task.js" "$@"
elif [[ "\${1-}" == "--apply-decomposition" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-apply-decomposition.js" "$@"
elif [[ "\${1-}" == "--quick-merge" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-quick-merge.js" "$@"
elif [[ "\${1-}" == "--update-task" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-update-task.js" "$@"
elif [[ "\${1-}" == "--merge-task" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-merge-task.js" "$@"
elif [[ "\${1-}" == "--update-status" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-update-status.js" "$@"
elif [[ "\${1-}" == "--set-status" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-set-status.js" "$@"
elif [[ "\${1-}" == "--rename-task" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-rename-task.js" "$@"
elif [[ "\${1-}" == "--rescope-task" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-rescope-task.js" "$@"
elif [[ "\${1-}" == "--set-criterion" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-set-criterion.js" "$@"
elif [[ "\${1-}" == "--sync-status" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-sync-status.js" "$@"
elif [[ "\${1-}" == "--archive-merged" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-archive-merged.js" "$@"
elif [[ "\${1-}" == "--park-wave" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-park-wave.js" --park-wave "$@"
elif [[ "\${1-}" == "--unpark-wave" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-park-wave.js" --unpark-wave "$@"
elif [[ "\${1-}" == "--integrate" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-integrate.js" "$@"
elif [[ "\${1-}" == "--reflect-skill" ]]; then
  if [[ -z "\${2-}" ]]; then
    echo "Usage: mavp-operator --reflect-skill <role>" >&2
    exit 1
  fi
  ROLE="\$2"
  shift 2
  node "$MAVERICKS/mavp-skill-reflect.js" "\$ROLE"
elif [[ "\${1-}" == "--arm-recheck" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-arm-recheck.js" "$@"
elif [[ "\${1-}" == "--ack-recheck" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-ack-recheck.js" "$@"
elif [[ "\${1-}" == "--worktree-report" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-worktree-report.js" "$@"
elif [[ "\${1-}" == "--prune-worktrees" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-prune-worktrees.js" "$@"
elif [[ "\${1-}" == "--check-archive" ]]; then
  shift
  node "$MAVERICKS/mavp-doc-archive-check.js" --root "$PROJECT_ROOT" "$@"
elif [[ "\${1-}" == "--validate" ]]; then
  shift
  node "$MAVERICKS/mavp-validator.js" "$PROJECT_ROOT" "$@"
elif [[ "\${1-}" == "--check-sync" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-check-sync.js" "$@"
elif [[ "\${1-}" == "--install" ]]; then
  shift
  node "$MAVERICKS/mavp-install.js" "$@"
elif [[ "\${1-}" == "--strip" ]]; then
  shift
  node "$MAVERICKS/mavp-install.js" --strip "$PROJECT_ROOT" "$@"
elif [[ "\${1-}" == "--version" ]]; then
  node -e "const {MAVERICKS_VERSION}=require('$MAVERICKS/mavp-version.js');console.log('mavericks v'+MAVERICKS_VERSION);"
elif [[ "\${1-}" == "--demo" ]]; then
  shift
  node "$MAVERICKS/mavp-operator-demo.js" "$@"
elif [[ -z "\${1-}" || "\${1-}" == "--watch" ]]; then
  node "$MAVERICKS/mavp-operator-dashboard.js" "$@"
else
  echo "Unrecognized argument: \${1-}" >&2
  echo "Run './scripts/mavp-operator --help' for the list of supported flags." >&2
  exit 1
fi
`;
}

/**
 * Build the hardened PostToolUse validator hook command for a freshly bootstrapped
 * project's .claude/settings.local.json.
 *
 * Ported from mavericks' own .claude/settings.local.json hook. Three protections
 * over the naive "validate on every Edit/Write" hook:
 *   1. File-path filter — only fires on BACKLOG.md / TASK_STATUS.md /
 *      PROCESS_STATE.json edits (T-628: PROCESS_STATE.json added so the
 *      print-on-exit-2 path surfaces a block at write time, not only at
 *      commit time). File-path extraction reads the hook payload from stdin
 *      with `node -e` (NOT python3 — downstream environments may lack it;
 *      node is already a hard dependency of this framework).
 *   2. Debounce — a gitignored timestamp file (.mavp-hook-ts) ensures that only
 *      the last edit in a rapid burst (e.g. two mirror edits in one turn) runs
 *      the validator; earlier invocations exit 0 silently once superseded.
 *   3. Auto-sync — BACKLOG.md edits run mavp-operator-sync-status.js BEFORE
 *      validating, so mirrored status edits do not trip a transient mismatch.
 * The hook always exits 0 — validator output never blocks the tool call.
 * Full validator output is printed to stderr ONLY when the validator itself
 * exits 2 (repair required). Exit 1 (drifting) stays silent at edit time —
 * that advisory is already surfaced by --agent, --snapshot, --close-session,
 * and the pre-commit hook, so it does not need per-edit stderr noise.
 *
 * T-1072: the project path is the only interpolated value and enters the command
 * as one single-quoted shell word (shellSingleQuote), as in every managed hook
 * command, so a space, a quote, `$`, or a backtick in the path is literal text.
 *
 * MAVERICKS_PROJECT_ROOT is exported before invoking framework scripts:
 * mavp-operator-sync-status.js resolves its target root from that env var
 * (falling back to `__dirname/..`, i.e. the mavericks framework checkout
 * itself, NOT process.cwd()). Without this export the sync step would
 * silently operate on the mavericks framework's own BACKLOG.md instead of
 * the bootstrapped project's — since here the scripts are referenced
 * out-of-tree (direct-reference model), unlike mavericks-on-itself where
 * framework and target happen to be the same repo.
 *
 * Self-preference (T-430): before falling back to the MAVERICKS_HOME >
 * ~/.mavericks > ~/Documents/mavericks chain, the hook first checks whether
 * MAVROOT itself (the target project) has a local scripts/mavp-validator.js —
 * i.e. the target project IS a full mavericks checkout (self-hosting), not a
 * thin direct-reference adopter. When it does, MAVROOT/scripts is used
 * directly, so a repo like mavericks-on-itself always runs its OWN current
 * code instead of a possibly-stale ~/.mavericks public-mirror checkout.
 * Adopter/direct-reference projects have no local mavp-validator.js, so this
 * check is false there and resolution falls through to the existing chain
 * unchanged.
 */
function buildPostToolUseHookCommand(targetDir) {
  return `INPUT=$(cat); FP=$(node -e "try{const d=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write((d.tool_input&&d.tool_input.file_path)||'')}catch(e){}" <<< "$INPUT"); case "$FP" in *BACKLOG.md|*TASK_STATUS.md|*PROCESS_STATE.json) ;; *) exit 0 ;; esac; MAVROOT=${shellSingleQuote(targetDir)}; if [ -f "$MAVROOT/scripts/mavp-validator.js" ]; then MAVERICKS="$MAVROOT/scripts"; else MAVERICKS="\${MAVERICKS_HOME:-$( [ -d "$HOME/.mavericks" ] && printf %s "$HOME/.mavericks" || printf %s "$HOME/Documents/mavericks" )}/scripts"; fi; export MAVERICKS_PROJECT_ROOT="$MAVROOT"; TS=$(node -e "process.stdout.write(String(Date.now()))"); echo "$TS" > "$MAVROOT/.mavp-hook-ts"; sleep 1.5; CURRENT_TS=$(cat "$MAVROOT/.mavp-hook-ts" 2>/dev/null); if [ "$CURRENT_TS" != "$TS" ]; then exit 0; fi; rm -f "$MAVROOT/.mavp-hook-ts"; cd "$MAVROOT"; case "$FP" in *BACKLOG.md) node "$MAVERICKS/mavp-operator-sync-status.js" 1>&2 ;; esac; VOUT=$(node "$MAVERICKS/mavp-validator.js" 2>&1); VCODE=$?; [ $VCODE -ge 2 ] && printf '%s\\n' "$VOUT" >&2 || true; exit 0`;
}

// Sentinel-prefixed identity token for the opt-in transcript-archive SessionStart
// hook (T-422) — same pattern as MANAGED_HOOK_SENTINEL below: `:` is bash's
// true no-op builtin, so this is inert at runtime but lets isManagedTranscriptArchiveCommand()
// always recognise "this is the mavericks-managed transcript-archive hook" even if the
// composed command body changes shape. Also matched on the sweep script's own filename
// so a hand-written or pre-sentinel entry is still recognised.
const TRANSCRIPT_ARCHIVE_HOOK_SENTINEL = ': mavp-transcript-archive-hook;';
const TRANSCRIPT_ARCHIVE_IDENTITY_TOKEN = 'mavp-transcript-archive.js';

/**
 * Build the managed SessionStart command that sweeps this project's Claude
 * Code transcripts into .mavp/transcripts/ (T-422). Resolves the mavericks
 * scripts dir the same way every other managed/lifecycle hook command does
 * (self-preference for a local scripts/mavp-validator.js first — T-430 — then
 * MAVERICKS_HOME env var > ~/.mavericks > ~/Documents/mavericks), `cd`s into
 * the target project (mavp-transcript-archive.js derives both the source
 * transcript dir and the destination archive dir from its own cwd), and
 * always exits 0 — the sweep script itself never exits non-zero, but the
 * trailing `; exit 0` also guards against a `cd` failure (e.g. the project
 * directory having been moved/deleted since bootstrap).
 */
function buildTranscriptArchiveHookCommand(targetDir) {
  return `${TRANSCRIPT_ARCHIVE_HOOK_SENTINEL} MAVROOT=${shellSingleQuote(targetDir)}; if [ -f "$MAVROOT/scripts/mavp-validator.js" ]; then MAVERICKS="$MAVROOT/scripts"; else MAVERICKS="\${MAVERICKS_HOME:-$( [ -d "$HOME/.mavericks" ] && printf %s "$HOME/.mavericks" || printf %s "$HOME/Documents/mavericks" )}/scripts"; fi; cd "$MAVROOT" && node "$MAVERICKS/mavp-transcript-archive.js"; exit 0`;
}

/**
 * Identity check: "is this SessionStart hook entry the mavericks-managed
 * transcript-archive sweep hook?" Matches on either the sweep script's
 * filename or the explicit sentinel prefix — mirrors isManagedPostToolUseCommand().
 */
function isManagedTranscriptArchiveCommand(command) {
  if (typeof command !== 'string') return false;
  return command.includes(TRANSCRIPT_ARCHIVE_IDENTITY_TOKEN) || command.startsWith(TRANSCRIPT_ARCHIVE_HOOK_SENTINEL);
}

// Opt-in turn-budget notice hook (T-1008). One script, two managed entries
// (SubagentStart and PostToolBatch). The entries are recognised ONLY by the
// sentinel prefix: `:` is bash's no-op builtin, so it is inert at runtime, and an
// operator-authored entry that merely mentions the script is never touched.
const TURN_NOTICE_HOOK_SENTINEL = ': mavp-turn-notice-hook;';
const TURN_NOTICE_EVENTS = ['SubagentStart', 'PostToolBatch'];
const TURN_NOTICE_LOG_ENTRY = '.mavp/turn-notices.log';
// Seconds the harness may spend on one run of the hook (T-1014). `timeout` is a
// documented hook field; its effect on these two events is not measured, so the
// deadline inside the script (mavp-turn-notice-hook.js) is the protection.
const TURN_NOTICE_TIMEOUT_SECONDS = 10;

/**
 * Build the managed command for both turn-notice entries. Resolves the framework
 * scripts dir like every other managed hook (local scripts/mavp-validator.js
 * first, then MAVERICKS_HOME > ~/.mavericks > ~/Documents/mavericks) and passes
 * the project root (the directory holding the settings file) as argv[2], so the
 * hook reads the role specs and writes the log of that checkout whatever cwd the
 * agent runs in. Always exits 0.
 */
function buildTurnNoticeHookCommand(targetDir) {
  return `${TURN_NOTICE_HOOK_SENTINEL} MAVROOT=${shellSingleQuote(targetDir)}; if [ -f "$MAVROOT/scripts/mavp-validator.js" ]; then MAVERICKS="$MAVROOT/scripts"; else MAVERICKS="\${MAVERICKS_HOME:-$( [ -d "$HOME/.mavericks" ] && printf %s "$HOME/.mavericks" || printf %s "$HOME/Documents/mavericks" )}/scripts"; fi; node "$MAVERICKS/mavp-turn-notice-hook.js" "$MAVROOT"; exit 0`;
}

/** Identity check: "is this hook entry a mavericks-managed turn-notice entry?" Sentinel only. */
function isManagedTurnNoticeCommand(command) {
  return typeof command === 'string' && command.startsWith(TURN_NOTICE_HOOK_SENTINEL);
}

/**
 * Merge the two turn-notice entries into an already-parsed settings object.
 * Refreshes entries that are present (regardless of the flag); appends a missing
 * one only when optIn is true. Returns { changes, present, lines } where present
 * says whether either entry exists afterwards. dryRun mutates nothing.
 */
function mergeTurnNoticeEntries(settingsLocal, targetDir, optIn, dryRun) {
  const command = buildTurnNoticeHookCommand(targetDir);
  const lines = [];
  let changes = 0;
  let present = false;
  let skipped = 0;
  // T-1014: an unexpected shape is left alone, never replaced. A missing `hooks`
  // key is the usual case for a project without hooks and is created as before.
  let hooks = settingsLocal.hooks;
  if (hooks === undefined) {
    hooks = {};
    if (!dryRun) settingsLocal.hooks = hooks;
  } else if (!isPlainObject(hooks)) {
    if (optIn) {
      skipped++;
      lines.push(turnNoticeNotAddedLine('hooks', 'is not a JSON object'));
    }
    return { changes, present, lines, skipped };
  }
  // A value under either event that exists and is not an array blocks adding BOTH
  // entries (never a half-installed pair); it is named once and left untouched.
  let blockAdd = false;
  for (const eventName of TURN_NOTICE_EVENTS) {
    if (hooks[eventName] !== undefined && !Array.isArray(hooks[eventName]) && optIn) {
      blockAdd = true;
      skipped++;
      lines.push(turnNoticeNotAddedLine(`hooks.${eventName}`, 'is not an array'));
    }
  }
  for (const eventName of TURN_NOTICE_EVENTS) {
    const existing = hooks[eventName];
    if (existing !== undefined && !Array.isArray(existing)) continue;
    const list = Array.isArray(existing) ? existing : [];
    let found = false;
    for (const entry of list) {
      if (!entry || !Array.isArray(entry.hooks)) continue;
      for (const h of entry.hooks) {
        if (!h || !isManagedTurnNoticeCommand(h.command)) continue;
        found = true;
        present = true;
        const stale = [];
        if (h.command !== command) stale.push('command');
        if (h.timeout !== TURN_NOTICE_TIMEOUT_SECONDS) stale.push('timeout');
        if (stale.length > 0) {
          if (!dryRun) {
            h.command = command;
            h.timeout = TURN_NOTICE_TIMEOUT_SECONDS;
          }
          changes++;
          lines.push(`  ${YELLOW}${dryRun ? 'would refresh' : 'updated'}${RESET}  .claude/settings.local.json ${DIM}(hooks.${eventName} turn-notice hook ${stale.join(' and ')} ${dryRun ? 'differs' : 'refreshed'})${RESET}`);
        }
      }
    }
    if (!found && optIn && !blockAdd) {
      present = true;
      if (!dryRun) {
        if (!Array.isArray(hooks[eventName])) hooks[eventName] = [];
        hooks[eventName].push({ hooks: [{ type: 'command', command, timeout: TURN_NOTICE_TIMEOUT_SECONDS }] });
      }
      changes++;
      lines.push(`  ${GREEN}${dryRun ? 'would add' : 'new'}${RESET}     .claude/settings.local.json ${DIM}(hooks.${eventName} turn-notice hook ${dryRun ? 'would be ' : ''}appended — --turn-notice)${RESET}`);
    }
  }
  return { changes, present, lines, skipped };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Settings-file write failures (T-1070). Every step that writes .claude/settings.json or
 * .claude/settings.local.json reports a failed read-or-write through
 * reportSettingsWriteFailure(), which prints one line naming the file and counts it; the
 * closing line of the mode states the count and the exit status goes non-zero. A parse
 * failure or an unexpected shape is NOT counted here: those files are left as written and
 * reported by their own lines. main() resets the counter at the start of a run.
 */
let settingsWriteFailures = 0;

/** True for a Node file-system error (a string errno code), false for a parse or shape error. */
function isFsError(err) {
  return !!err && typeof err.code === 'string';
}

/** Short reason text for a failed settings read or write: errno code and syscall. */
function fsErrorReason(err) {
  return [err && err.code, err && err.syscall].filter(Boolean).join(' ') || String((err && err.message) || err);
}

/** Print the one "not written" line for a settings file and count the failure. */
function reportSettingsWriteFailure(file, what, err) {
  settingsWriteFailures++;
  console.log(`  ${RED}${BOLD}not written${RESET}  ${file} ${DIM}(${what}: ${fsErrorReason(err)})${RESET}`);
}

/** The closing-line suffix for a mode that ended with failed settings writes ('' when none). */
function settingsWriteFailureSummary() {
  return settingsWriteFailures > 0
    ? `${settingsWriteFailures} settings file write(s) failed — see the "not written" lines above`
    : '';
}

/** The one line printed when a turn-notice entry is not added because of the settings shape. */
function turnNoticeNotAddedLine(key, reason, outcome) {
  return `  ${YELLOW}skipped${RESET}  .claude/settings.local.json ${DIM}(${key} ${reason}: turn-notice entries were not added, ${outcome || 'value left unchanged'})${RESET}`;
}

/**
 * Leave-and-report policy for an unexpected settings shape (T-1033), shared by every
 * installer merge that reads a value out of a parsed settings file. Returns the
 * container at parent[key] when it can be merged into: an absent key is created
 * (kind 'array' or 'object'), a value of the right type is returned as it is. A value
 * of any other type is NEVER replaced: null is returned and the caller skips the merge
 * that needed it and reports once with settingsShapeSkippedLine().
 */
function containerOrNull(parent, key, kind) {
  const value = parent[key];
  if (value === undefined) {
    parent[key] = kind === 'array' ? [] : {};
    return parent[key];
  }
  return (kind === 'array' ? Array.isArray(value) : isPlainObject(value)) ? value : null;
}

/** The one line printed when a merge is skipped because a settings value has an unexpected type. */
function settingsShapeSkippedLine(file, key, expected, skipped) {
  return `  ${YELLOW}skipped${RESET}  ${file} ${DIM}(${key} is not ${expected}: ${skipped}, value left unchanged)${RESET}`;
}

/**
 * --check preview of the turn-notice entries: reads settings.local.json, writes
 * nothing, prints what --update / --hooks-only would do.
 */
function previewTurnNoticeHooks(targetDir, optIn) {
  const settingsLocalPath = path.join(targetDir, '.claude', 'settings.local.json');
  let settingsLocal = {};
  try {
    if (fs.existsSync(settingsLocalPath)) settingsLocal = JSON.parse(fs.readFileSync(settingsLocalPath, 'utf8'));
  } catch {
    console.log(`  ${DIM}turn-notice hook: .claude/settings.local.json is not valid JSON — nothing to preview${RESET}`);
    return;
  }
  if (!settingsLocal || typeof settingsLocal !== 'object' || Array.isArray(settingsLocal)) return;
  const result = mergeTurnNoticeEntries(settingsLocal, targetDir, optIn, true);
  for (const line of result.lines) console.log(line);
  if (result.changes === 0 && result.skipped === 0) {
    console.log(`  ${DIM}turn-notice hook: ${result.present ? 'entries present and current' : 'not installed (opt in with --turn-notice)'}${RESET}`);
  }
}

// Shared-checkout guard (T-1058): one managed PreToolUse entry, on by default,
// matcher Bash, running scripts/mavp-shared-checkout-guard-hook.js. Recognised ONLY
// by the sentinel prefix, so an operator-authored entry that merely names the
// script is never touched.
const SHARED_CHECKOUT_GUARD_SENTINEL = ': mavp-shared-checkout-guard-hook;';
const SHARED_CHECKOUT_GUARD_SCRIPT = 'mavp-shared-checkout-guard-hook.js';
const SHARED_CHECKOUT_GUARD_MATCHER = 'Bash';
// Seconds the harness may spend on one run; the script's own stdin deadline and
// git budget are the protection that does not depend on the harness honouring it.
const SHARED_CHECKOUT_GUARD_TIMEOUT_SECONDS = 10;

/**
 * Quote a value as one POSIX shell word: wrapped in single quotes, each `'`
 * written as `'\''`. Nothing inside single quotes is expanded or substituted,
 * so any path (quotes, `$`, backticks, newlines) comes through as literal text.
 */
function shellSingleQuote(value) {
  return `'${String(value).split("'").join("'\\''")}'`;
}

/**
 * Build the managed guard command. Resolves the framework scripts dir like every
 * other managed hook and passes the project root as argv[2]. The project root is
 * the only interpolated value and is single-quoted (shellSingleQuote), so no path
 * can break the parse or run text from the path. The body runs in a subshell that
 * turns the script's deliberate exit 2 into 3 and everything else into 0; the
 * outer shell passes on exit 2 only for that 3. A missing script, a missing node,
 * a signal, or a fatal shell error inside the body (dash exits 2 on those) all
 * give 0, so only the script's own refusal can block and the guard fails open.
 */
function buildSharedCheckoutGuardHookCommand(targetDir) {
  return `${SHARED_CHECKOUT_GUARD_SENTINEL} ( MAVROOT=${shellSingleQuote(targetDir)}; if [ -f "$MAVROOT/scripts/mavp-validator.js" ]; then MAVERICKS="$MAVROOT/scripts"; else MAVERICKS="\${MAVERICKS_HOME:-$( [ -d "$HOME/.mavericks" ] && printf %s "$HOME/.mavericks" || printf %s "$HOME/Documents/mavericks" )}/scripts"; fi; [ -f "$MAVERICKS/${SHARED_CHECKOUT_GUARD_SCRIPT}" ] || exit 0; node "$MAVERICKS/${SHARED_CHECKOUT_GUARD_SCRIPT}" "$MAVROOT"; [ $? -eq 2 ] && exit 3; exit 0 ); [ $? -eq 3 ] && exit 2; exit 0`;
}

/** Identity check: "is this hook the mavericks-managed shared-checkout guard?" Sentinel only. */
function isManagedSharedCheckoutGuardCommand(command) {
  return typeof command === 'string' && command.startsWith(SHARED_CHECKOUT_GUARD_SENTINEL);
}

/**
 * Merge the guard into a PreToolUse list (an array). Works on a copy and returns
 * { list, changes, lines }: the managed hook is refreshed in place (command, type,
 * timeout) when it sits in an entry with matcher Bash; a managed hook under another
 * matcher is taken out of that entry (the operator's own hooks there stay as they
 * are) and a fresh entry is appended; every managed hook after the first is
 * removed, so exactly one survives; an entry left empty is dropped; a missing
 * guard is appended. dryRun changes only the wording of the lines.
 */
function mergeSharedCheckoutGuardEntries(preToolUse, targetDir, dryRun) {
  const command = buildSharedCheckoutGuardHookCommand(targetDir);
  const lines = [];
  let changes = 0;
  let kept = false;
  const say = (verb, now, text) => lines.push(`  ${verb === 'new' ? GREEN : YELLOW}${dryRun ? `would ${now}` : verb}${RESET}${verb === 'new' ? '     ' : '  '}.claude/settings.local.json ${DIM}(hooks.PreToolUse shared-checkout guard ${text})${RESET}`);
  const list = [];
  for (const original of JSON.parse(JSON.stringify(preToolUse))) {
    const entry = original;
    if (!entry || !Array.isArray(entry.hooks) || !entry.hooks.some((h) => h && isManagedSharedCheckoutGuardCommand(h.command))) {
      list.push(entry);
      continue;
    }
    const remaining = [];
    for (const h of entry.hooks) {
      if (!(h && isManagedSharedCheckoutGuardCommand(h.command))) { remaining.push(h); continue; }
      if (kept) {
        changes++;
        say('removed', 'remove', 'duplicate collapsed into the single managed entry');
        continue;
      }
      if (entry.matcher !== SHARED_CHECKOUT_GUARD_MATCHER) {
        changes++;
        say('removed', 'remove', `taken out of an entry with matcher ${JSON.stringify(entry.matcher === undefined ? null : entry.matcher)}`);
        continue;
      }
      kept = true;
      const stale = [];
      if (h.type !== 'command') stale.push('type');
      if (h.command !== command) stale.push('command');
      if (h.timeout !== SHARED_CHECKOUT_GUARD_TIMEOUT_SECONDS) stale.push('timeout');
      if (stale.length > 0) {
        h.type = 'command';
        h.command = command;
        h.timeout = SHARED_CHECKOUT_GUARD_TIMEOUT_SECONDS;
        changes++;
        say('updated', 'refresh', `${stale.join(' and ')} ${dryRun ? 'differs' : 'refreshed'}`);
      }
      remaining.push(h);
    }
    if (remaining.length > 0) {
      entry.hooks = remaining;
      list.push(entry);
    }
  }
  if (!kept) {
    list.push({
      matcher: SHARED_CHECKOUT_GUARD_MATCHER,
      hooks: [{ type: 'command', command, timeout: SHARED_CHECKOUT_GUARD_TIMEOUT_SECONDS }],
    });
    changes++;
    say('new', 'add', dryRun ? 'would be appended' : 'appended');
  }
  return { list, changes, lines };
}

/**
 * --check preview of the guard: reads settings.local.json, writes nothing, prints
 * what --update / --hooks-only would do. An unexpected shape is named in one line.
 */
function previewSharedCheckoutGuardHook(targetDir, guardDecision) {
  const mode = (guardDecision && guardDecision.mode) || 'merge';
  if (mode === 'leave') return;
  const file = '.claude/settings.local.json';
  const settingsLocalPath = path.join(targetDir, '.claude', 'settings.local.json');
  let settingsLocal = {};
  try {
    if (fs.existsSync(settingsLocalPath)) settingsLocal = JSON.parse(fs.readFileSync(settingsLocalPath, 'utf8'));
  } catch {
    console.log(`  ${DIM}shared-checkout guard: ${file} is not valid JSON — nothing to preview${RESET}`);
    return;
  }
  if (!isPlainObject(settingsLocal)) return;
  const hooks = settingsLocal.hooks;
  const notAdded = mode === 'remove' ? 'shared-checkout guard would not be removed' : 'shared-checkout guard would not be added';
  if (hooks !== undefined && !isPlainObject(hooks)) {
    console.log(settingsShapeSkippedLine(file, 'hooks', 'a JSON object', notAdded));
    return;
  }
  const preToolUse = hooks === undefined ? undefined : hooks.PreToolUse;
  if (preToolUse !== undefined && !Array.isArray(preToolUse)) {
    console.log(settingsShapeSkippedLine(file, 'hooks.PreToolUse', 'an array', notAdded));
    return;
  }
  if (mode === 'remove') {
    const removal = removeSharedCheckoutGuardEntries(preToolUse || [], true);
    for (const line of removal.lines) console.log(line);
    if (removal.changes === 0 && guardDecision.offLine) console.log(guardDecision.offLine);
    return;
  }
  const result = mergeSharedCheckoutGuardEntries(preToolUse || [], targetDir, true);
  for (const line of result.lines) console.log(line);
  if (result.changes === 0) console.log(`  ${DIM}shared-checkout guard: entry present and current${RESET}`);
}

// Legacy pre-T-329 validator filename — still checked as a hook-identity signal
// so already-bootstrapped projects on the old name get upgraded by --update.
const OLD_VALIDATOR = 'parliamentary-validator-parser-v1.js';
const NEW_VALIDATOR = 'mavp-validator.js';
// Debounce timestamp filename used by the hardened PostToolUse hook (also a
// hook-identity signal — see isManagedPostToolUseCommand()).
const HOOK_DEBOUNCE_TOKEN = '.mavp-hook-ts';
// Leading no-op prefix embedded in every command composePostToolUseHookCommand()
// produces. `:` is bash's true no-op builtin — it ignores its argument and always
// exits 0 — so this is inert at runtime, but its literal text lets future --update
// runs recognise "this is the mavericks-managed hook" even if the composed body
// changes shape entirely (new fragments, reordered steps, etc.).
const MANAGED_HOOK_SENTINEL = ': mavp-managed-hook;';
// Pre-T-304 seeded PostToolUse hook (commit ca43986, superseded by 53adbb5):
// installers of that era wrote a bare
//   cd <targetDir> && ./scripts/mavp-operator --validate 2>&1
// as the entire PostToolUse command — no file-path filter (fires on every
// Edit/Write of ANY file, not just BACKLOG.md/TASK_STATUS.md), no debounce, and
// no exit-code normalization (the validator's own exit code becomes the hook's
// exit code, and `2>&1` folds stderr into stdout). In a repo latched at
// validator exit 2, that combination reports a failed hook with "No stderr
// output" on literally every single edit — see T-488.
//
// Recognised by an EXACT, fully-anchored regex match of the WHOLE command
// string, wildcarding only the `cd <path>` segment (the one part that varies
// per-project). Every other byte — the ` && `, `./scripts/mavp-operator`,
// ` --validate`, ` 2>&1`, and the absence of anything before or after — must
// match exactly.
//
// SECURITY (T-488 review round 2): the wildcarded `<path>` segment MUST NOT
// be a bare `.+`. `targetDir` is always installer-generated with `path.resolve()`
// in this file, so a genuine seeded instance is a plain filesystem path —
// letters, digits, `/ . _ - ~ + , : @ %` and (rarely) spaces — never a `&`,
// `|`, `;`, backtick, `$`, `(`, `)`, `<`, `>`, quote, or any control or
// separator byte that could plausibly end one shell statement/token and
// start another (ASCII newline/CR, the Unicode line/paragraph separators
// U+2028/U+2029, or NBSP U+00A0). A bare `.+`
// is greedy but not possessive, so JS regex backtracking will happily let
// that segment "absorb" an operator's own chained pre-step — e.g.
// `cd X && npm test && ./scripts/mavp-operator --validate 2>&1` — because the
// engine can retry with a shorter match for `.+` until the fixed suffix
// literal lines up somewhere later in the string. That satisfies the ^...$
// anchors and the exact-suffix requirement while silently swallowing a
// human-added command in the middle, which is exactly the "someone hand-fixed
// the old hook, don't destroy their change" case this fingerprint exists to
// protect. The fix is to make the wildcard path-shaped (a character class
// that EXCLUDES every shell metacharacter that could start a new
// statement/substitution — `&`, `|`, `;`, backtick, `$`, `(`, `)`, `<`, `>`,
// quotes — AND every control or separator byte, ASCII or Unicode, that could
// plausibly terminate the path token or start a new one: `\n`, `\r`,
// U+2028 LINE SEPARATOR, U+2029 PARAGRAPH SEPARATOR, and U+00A0 NBSP
// (T-495 — none of these five are exploitable in bash today, since none is
// a metacharacter or default-IFS whitespace there, but excluding them keeps
// the class matching what it claims to guarantee rather than relying on
// today's shell semantics as an unstated assumption) — rather than
// open-ended: once `&` etc. are excluded
// from the class, the engine has no legal character to consume across a real
// `&&`/`;`/`$(...)`/backtick-subshell chained in between `cd <path>` and the
// fixed tail, so backtracking cannot find an alignment and the match
// correctly fails. This is deliberately narrower than a substring/keyword
// test: an operator-authored hook that also happens to invoke `--validate`
// but adds a flag, a different redirect, extra piping, an extra chained
// command, or a different prefix will fail this regex and is therefore NOT
// touched — see isLegacySeededValidateHookCommand() and the
// isManagedPostToolUseCommand() docstring below for the collision argument.
const LEGACY_SEEDED_VALIDATE_HOOK_RE = /^cd [^&|;`$()<>\n\r\u2028\u2029\u00A0'"]+ && \.\/scripts\/mavp-operator --validate 2>&1$/;

/**
 * Identity check: "is this PostToolUse hook entry the exact pre-T-304 seeded
 * `--validate` hook (ca43986)?" See LEGACY_SEEDED_VALIDATE_HOOK_RE above for
 * the narrowness argument. Kept as its own named predicate (rather than
 * inlining the regex test at every call site) so the fingerprint has exactly
 * one definition to audit.
 */
function isLegacySeededValidateHookCommand(command) {
  if (typeof command !== 'string') return false;
  return LEGACY_SEEDED_VALIDATE_HOOK_RE.test(command);
}
// Identity substring for the SessionStart/PostCompact lifecycle hooks — present
// in both commands the installer writes for those two hook events.
const LIFECYCLE_HOOK_IDENTITY_TOKEN = 'mavp-operator --agent';

// T-1072: the two session (lifecycle) hook events and the fixed text that follows
// the `cd <project>` word in each command the installer writes for them.
const SESSION_HOOK_EVENTS = ['SessionStart', 'PostCompact'];
const SESSION_HOOK_TAILS = {
  SessionStart: ' && ./scripts/mavp-operator --agent',
  PostCompact: " && echo '=== STATE RESTORED AFTER COMPACTION ===' && ./scripts/mavp-operator --agent",
};
// One word exactly as shellSingleQuote() writes it: `'...'`, each embedded quote as `'\''`.
const SHELL_SINGLE_QUOTED_WORD_RE = /^'[^']*(?:'\\''[^']*)*'$/;
// The path word of the unquoted session command older installers wrote (`cd <path> && ...`).
// An absolute path drawn from the same path-shaped class as LEGACY_SEEDED_VALIDATE_HOOK_RE:
// no character that can end the `cd` statement or start a substitution, so an
// operator's own chained step (`cd X && npm test && ./scripts/mavp-operator --agent`)
// can never be read as a path and rewritten.
const LEGACY_SESSION_PATH_RE = /^\/[^&|;`$()<>\n\r\u2028\u2029\u00A0'"]*$/;

/**
 * Build the managed SessionStart or PostCompact command (T-1072). Both the fresh
 * install and mergeManagedHooks() use it. The project path is one single-quoted
 * shell word (shellSingleQuote), so it reaches `cd` as literal text whatever it holds.
 */
function buildSessionHookCommand(hookName, targetDir) {
  const tail = SESSION_HOOK_TAILS[hookName];
  if (tail === undefined) throw new Error(`no session hook command for ${hookName}`);
  return `cd ${shellSingleQuote(targetDir)}${tail}`;
}

/**
 * Identity check (T-1072): "is this SessionStart / PostCompact command exactly the
 * installer's own generated form?" — the current form (`cd` + one shellSingleQuote()
 * word + the fixed tail, for any path, verified by rebuilding it) or the unquoted form
 * older installers wrote (`cd` + the path + the same tail; the path either equals
 * targetDir or is an absolute path from LEGACY_SESSION_PATH_RE). The path need not be
 * the current project's: an entry that still names a previous folder of a moved
 * project is the installer's form too. Any other command, including one that holds
 * the identity token LIFECYCLE_HOOK_IDENTITY_TOKEN in another shape, is not.
 */
function isInstallerSessionHookCommand(hookName, command, targetDir) {
  const tail = SESSION_HOOK_TAILS[hookName];
  if (tail === undefined || typeof command !== 'string') return false;
  if (!command.startsWith('cd ') || !command.endsWith(tail) || command.length <= 3 + tail.length) return false;
  const word = command.slice(3, command.length - tail.length);
  if (SHELL_SINGLE_QUOTED_WORD_RE.test(word)) {
    const unquoted = word.slice(1, -1).split("'\\''").join("'");
    return buildSessionHookCommand(hookName, unquoted) === command;
  }
  if (targetDir !== undefined && word === String(targetDir)) return true;
  return LEGACY_SESSION_PATH_RE.test(word);
}

/**
 * Merge one session hook (SessionStart or PostCompact) into a copy of its event
 * list (T-1072). Returns { list, changes, lines }: the first hook whose command is
 * the installer's form (isInstallerSessionHookCommand) is rewritten to the current
 * command, every later one is removed (an entry left empty is dropped), so exactly
 * one managed hook survives; with none, a fresh entry is appended unless another
 * hook already holds the identity token (an operator-shaped entry, kept as written).
 * Every other entry is left as it is. dryRun changes only the wording of the lines.
 */
function mergeSessionHookEntries(list, hookName, targetDir, dryRun) {
  const command = buildSessionHookCommand(hookName, targetDir);
  const lines = [];
  let changes = 0;
  let kept = false;
  let tokenElsewhere = false;
  const say = (verb, now, text) => lines.push(`  ${verb === 'new' ? GREEN : YELLOW}${dryRun ? `would ${now}` : verb}${RESET}${verb === 'new' ? '     ' : '  '}.claude/settings.local.json ${DIM}(${text})${RESET}`);
  const isOurs = (h) => !!h && isInstallerSessionHookCommand(hookName, h.command, targetDir);
  const holdsToken = (h) => !!h && typeof h.command === 'string' && h.command.includes(LIFECYCLE_HOOK_IDENTITY_TOKEN);
  const out = [];
  for (const entry of JSON.parse(JSON.stringify(list))) {
    if (!entry || !Array.isArray(entry.hooks)) { out.push(entry); continue; }
    if (!entry.hooks.some(isOurs)) {
      if (entry.hooks.some(holdsToken)) tokenElsewhere = true;
      out.push(entry);
      continue;
    }
    const remaining = [];
    for (const h of entry.hooks) {
      if (!isOurs(h)) {
        if (holdsToken(h)) tokenElsewhere = true;
        remaining.push(h);
        continue;
      }
      if (kept) {
        changes++;
        say('removed', 'remove', `duplicate managed ${hookName} hook collapsed into the single managed entry`);
        continue;
      }
      kept = true;
      if (h.command !== command) {
        h.command = command;
        changes++;
        say('updated', 'refresh', `hooks.${hookName} lifecycle hook command ${dryRun ? 'differs' : 'refreshed'}`);
      }
      remaining.push(h);
    }
    if (remaining.length > 0) {
      entry.hooks = remaining;
      out.push(entry);
    }
  }
  if (!kept && !tokenElsewhere) {
    out.push({ hooks: [{ type: 'command', command }] });
    changes++;
    say('new', 'add', dryRun ? `hooks.${hookName} would be added` : `hooks.${hookName} added`);
  }
  return { list: out, changes, lines };
}

/**
 * Read the `fragment` string out of a shipped hook fragment template
 * (templates/doc-sync-hook.fragment.json, templates/manifest-guard-hook.fragment.json).
 * These fragment files are the single source of truth for the add-on command
 * text — this is the only place that reads them; the strings are never
 * duplicated inline elsewhere. Returns '' if the template is missing (public
 * mirror / adopter repo without it) or malformed — callers compose safely
 * with an empty string in that case (no-op, not a crash).
 */
function readHookFragment(fragmentFileName) {
  const fragmentPath = path.join(FRAMEWORK_DIR, '..', 'templates', fragmentFileName);
  const raw = readUtf8(fragmentPath);
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed.fragment === 'string' ? parsed.fragment : '';
  } catch {
    return '';
  }
}

/**
 * Compose the full managed PostToolUse command for a target project: the
 * hardened validator base (buildPostToolUseHookCommand) with the doc-sync and
 * manifest-guard fragments (read live from templates/ at install/update time —
 * see readHookFragment) inserted before the trailing `exit 0`, and the whole
 * thing prefixed with MANAGED_HOOK_SENTINEL so a future --update can always
 * recognise and replace this exact managed entry (see isManagedPostToolUseCommand).
 */
function composePostToolUseHookCommand(targetDir) {
  const base = buildPostToolUseHookCommand(targetDir);
  const TRAILING = '; exit 0';
  const baseBody = base.endsWith(TRAILING) ? base.slice(0, -TRAILING.length) : base;
  const docSyncFragment = readHookFragment('doc-sync-hook.fragment.json');
  const manifestGuardFragment = readHookFragment('manifest-guard-hook.fragment.json');
  return `${MANAGED_HOOK_SENTINEL} ${baseBody}${docSyncFragment}${manifestGuardFragment}${TRAILING}`;
}

/**
 * Identity check: "is this PostToolUse hook entry the mavericks-managed
 * validator hook?" Matches on ANY of: the current validator filename, the
 * legacy pre-T-329 filename (upgrade path), the debounce token, the explicit
 * sentinel emitted by composePostToolUseHookCommand, or the exact pre-T-304
 * seeded `--validate` fingerprint (T-488, isLegacySeededValidateHookCommand —
 * see LEGACY_SEEDED_VALIDATE_HOOK_RE for why this last check cannot collide
 * with an operator-authored hook). A single match is sufficient — the command
 * only needs to be recognisable as "the mavp hook", not contain every token.
 */
function isManagedPostToolUseCommand(command) {
  if (typeof command !== 'string') return false;
  return (
    command.includes(NEW_VALIDATOR) ||
    command.includes(OLD_VALIDATOR) ||
    command.includes(HOOK_DEBOUNCE_TOKEN) ||
    command.startsWith(MANAGED_HOOK_SENTINEL) ||
    isLegacySeededValidateHookCommand(command)
  );
}

/**
 * Merge the managed PostToolUse validator hook into a copy of the PostToolUse list.
 * Returns { list, changes, lines }: the first hook matching isManagedPostToolUseCommand
 * gets the freshly composed command; every later match is removed (T-488), an entry
 * left empty is dropped; with no match, a fresh Edit|Write entry is appended. Every
 * other entry is left as it is. dryRun changes only the wording of the lines (T-1072:
 * the same code serves --update, --hooks-only and the --check preview).
 */
function mergePostToolUseEntries(list, targetDir, dryRun) {
  const newCommand = composePostToolUseHookCommand(targetDir);
  const lines = [];
  let changes = 0;
  let foundManaged = false;
  const out = [];
  for (const entry of JSON.parse(JSON.stringify(list))) {
    if (!entry || !Array.isArray(entry.hooks)) {
      out.push(entry);
      continue;
    }
    const nextHooks = [];
    for (const h of entry.hooks) {
      if (h && isManagedPostToolUseCommand(h.command)) {
        if (!foundManaged) {
          foundManaged = true;
          if (h.command !== newCommand) {
            h.command = newCommand;
            changes++;
            lines.push(`  ${YELLOW}${dryRun ? 'would refresh' : 'updated'}${RESET}  .claude/settings.local.json ${DIM}(hooks.PostToolUse managed validator hook command ${dryRun ? 'differs' : 'refreshed'})${RESET}`);
          }
          nextHooks.push(h);
        } else {
          // A second (or later) managed-identity match — collapse it into the
          // one already kept above instead of leaving a duplicate entry that
          // would fire the validator twice per edit.
          changes++;
          lines.push(`  ${YELLOW}${dryRun ? 'would remove' : 'removed'}${RESET}  .claude/settings.local.json ${DIM}(duplicate managed PostToolUse hook collapsed into the single managed entry)${RESET}`);
        }
      } else {
        nextHooks.push(h);
      }
    }
    if (nextHooks.length > 0) {
      entry.hooks = nextHooks;
      out.push(entry);
    }
    // else: every hook in this entry was a duplicate managed match that got
    // collapsed away above — drop the now-empty entry entirely.
  }
  if (!foundManaged) {
    out.push({ matcher: 'Edit|Write', hooks: [{ type: 'command', command: newCommand }] });
    changes++;
    lines.push(`  ${GREEN}${dryRun ? 'would add' : 'new'}${RESET}     .claude/settings.local.json ${DIM}(hooks.PostToolUse managed validator hook ${dryRun ? 'would be ' : ''}appended)${RESET}`);
  }
  return { list: out, changes, lines };
}

/**
 * Merge the opt-in transcript-archive SessionStart hook (T-422) into a copy of the
 * SessionStart list. Returns { list, changes, lines, found }: every hook matching
 * isManagedTranscriptArchiveCommand gets the current command; with none, an entry is
 * appended only when optIn is true. dryRun changes only the wording of the lines.
 */
function mergeTranscriptArchiveEntries(list, targetDir, optIn, dryRun) {
  const command = buildTranscriptArchiveHookCommand(targetDir);
  const lines = [];
  let changes = 0;
  let found = false;
  const out = JSON.parse(JSON.stringify(list));
  for (const entry of out) {
    if (!entry || !Array.isArray(entry.hooks)) continue;
    for (const h of entry.hooks) {
      if (h && isManagedTranscriptArchiveCommand(h.command)) {
        found = true;
        if (h.command !== command) {
          h.command = command;
          changes++;
          lines.push(`  ${YELLOW}${dryRun ? 'would refresh' : 'updated'}${RESET}  .claude/settings.local.json ${DIM}(hooks.SessionStart transcript-archive hook command ${dryRun ? 'differs' : 'refreshed'})${RESET}`);
        }
      }
    }
  }
  if (!found && optIn) {
    out.push({ hooks: [{ type: 'command', command }] });
    changes++;
    lines.push(`  ${GREEN}${dryRun ? 'would add' : 'new'}${RESET}     .claude/settings.local.json ${DIM}(hooks.SessionStart transcript-archive sweep hook ${dryRun ? 'would be ' : ''}appended — --transcript-archive)${RESET}`);
  }
  return { list: out, changes, lines, found };
}

/**
 * --check preview (T-1072) of the PostToolUse validator hook, the SessionStart and
 * PostCompact session hooks and the transcript-archive hook: reads
 * settings.local.json, writes nothing, prints what --update / --hooks-only would
 * change with the same merge code they run. An unexpected shape is named in one line.
 */
function previewManagedHooks(targetDir, opts = {}) {
  const file = '.claude/settings.local.json';
  const settingsLocalPath = path.join(targetDir, '.claude', 'settings.local.json');
  let settingsLocal = {};
  try {
    if (fs.existsSync(settingsLocalPath)) settingsLocal = JSON.parse(fs.readFileSync(settingsLocalPath, 'utf8'));
  } catch {
    console.log(`  ${DIM}managed hooks: ${file} is not valid JSON — nothing to preview${RESET}`);
    return;
  }
  if (!isPlainObject(settingsLocal)) return;
  const hooks = settingsLocal.hooks === undefined ? {} : settingsLocal.hooks;
  // A `hooks` value that is not an object is named once, by the shared-checkout guard
  // preview that --check runs next (T-1033: one line per key), so nothing is printed here.
  if (!isPlainObject(hooks)) return;
  let skippedCount = 0;
  const listOrNull = (eventName, skipped) => {
    const value = hooks[eventName];
    if (value === undefined) return [];
    if (Array.isArray(value)) return value;
    skippedCount++;
    console.log(settingsShapeSkippedLine(file, `hooks.${eventName}`, 'an array', skipped));
    return null;
  };
  let changes = 0;
  const show = (result) => {
    for (const line of result.lines) console.log(line);
    changes += result.changes;
  };
  const postToolUse = listOrNull('PostToolUse', 'managed validator hook merge would be skipped');
  if (postToolUse !== null) show(mergePostToolUseEntries(postToolUse, targetDir, true));
  const sessionLists = {};
  for (const hookName of SESSION_HOOK_EVENTS) {
    const skipped = hookName === 'SessionStart' ? 'lifecycle and transcript-archive hook merges would be skipped' : 'lifecycle hook merge would be skipped';
    sessionLists[hookName] = listOrNull(hookName, skipped);
    if (sessionLists[hookName] !== null) show(mergeSessionHookEntries(sessionLists[hookName], hookName, targetDir, true));
  }
  if (sessionLists.SessionStart !== null) show(mergeTranscriptArchiveEntries(sessionLists.SessionStart, targetDir, !!opts.transcriptArchive, true));
  if (changes === 0 && skippedCount === 0) console.log(`  ${DIM}managed hooks: PostToolUse, SessionStart and PostCompact entries present and current${RESET}`);
}

/**
 * Idempotent hooks merge for `--update` (T-404). Reads (or seeds) the target
 * project's .claude/settings.local.json and:
 *   (a) replaces the command of the managed PostToolUse Edit|Write entry
 *       (identity: isManagedPostToolUseCommand) with the freshly composed one;
 *   (b) appends a managed entry when none is found;
 *   (b2) (T-488) when MORE THAN ONE PostToolUse hook matches the managed
 *       identity check (e.g. the pre-T-304 seeded `--validate` hook coexisting
 *       alongside the current sentinel-managed entry) — the first one
 *       encountered is refreshed in place as in (a), and every subsequent
 *       match (and its containing entry, if it becomes empty as a result) is
 *       REMOVED, so exactly one managed PostToolUse entry always survives;
 *       never leaves two managed entries side by side;
 *   (c) (T-1072) rewrites the SessionStart/PostCompact lifecycle hook whose command
 *       is exactly the installer's form, current or older unquoted, for any path
 *       (identity: isInstallerSessionHookCommand), collapses such hooks to exactly
 *       one per event, and adds one only when no hook holds "mavp-operator --agent"
 *       at all — an entry holding that token in any other shape is left as written;
 *   (d) never touches any entry that doesn't match an identity check —
 *       operator-authored hooks (e.g. a custom Bash-matcher entry) survive
 *       byte-identical, in original order;
 *   (e) ensures `.mavp-hook-ts` is gitignored;
 *   (f) prints one console line per change made, and a visible warning
 *       (never a silent skip) when settings.local.json exists but is
 *       malformed JSON;
 *   (g) opt-in only (T-422): when `opts.transcriptArchive` is true, also
 *       merges the sentinel-identified transcript-archive SessionStart hook
 *       (identity: isManagedTranscriptArchiveCommand) — appended only if
 *       absent AND the flag is set; if the entry is already present from a
 *       prior run, its command is refreshed on every call regardless of the
 *       flag (an already-opted-in project is never silently opted back out),
 *       and `.mavp/transcripts/` is ensured in .gitignore whenever the entry
 *       exists or is being newly added.
 *   (h) opt-in only (T-1008): `opts.turnNotice` adds the two sentinel-identified
 *       turn-notice entries (SubagentStart, PostToolBatch); present entries are
 *       refreshed on every call regardless of the flag, and `.mavp/turn-notices.log`
 *       is ensured in .gitignore whenever an entry exists or is being added.
 *   (i) on by default (T-1058): the one sentinel-identified shared-checkout guard
 *       PreToolUse entry (matcher Bash) is appended when absent, refreshed when
 *       stale, and collapsed to exactly one (mergeSharedCheckoutGuardEntries).
 * Returns the number of individual hook changes made (0 if none, or skipped
 * due to malformed JSON).
 */
function mergeManagedHooks(targetDir, opts = {}) {
  const settingsLocalPath = path.join(targetDir, '.claude', 'settings.local.json');
  let settingsLocal = {};
  if (fs.existsSync(settingsLocalPath)) {
    let raw;
    try {
      raw = fs.readFileSync(settingsLocalPath, 'utf8');
    } catch (e) {
      // T-1070: a path that cannot be read (a directory in its place) is a failed settings write, never a thrown abort.
      reportSettingsWriteFailure('.claude/settings.local.json', 'hooks merge skipped, file could not be read', e);
      ensureHookGitignoreEntries(targetDir);
      return 0;
    }
    try {
      settingsLocal = JSON.parse(raw);
    } catch (e) {
      console.log(`  ${RED}${BOLD}WARNING:${RESET} ${RED}.claude/settings.local.json is malformed JSON — hooks merge skipped (${e.message})${RESET}`);
      ensureHookGitignoreEntries(targetDir);
      return 0;
    }
  }
  if (!settingsLocal || typeof settingsLocal !== 'object' || Array.isArray(settingsLocal)) {
    console.log(`  ${RED}${BOLD}WARNING:${RESET} ${RED}.claude/settings.local.json is not a JSON object — hooks merge skipped${RESET}`);
    ensureHookGitignoreEntries(targetDir);
    return 0;
  }

  let changeCount = 0;
  // T-1014: with --turn-notice, a `hooks` value that exists and is not a plain
  // object is left alone as a whole (the other merges below would replace it with
  // an empty object); one line says so and nothing is written.
  if (opts.turnNotice && settingsLocal.hooks !== undefined && !isPlainObject(settingsLocal.hooks)) {
    console.log(turnNoticeNotAddedLine('hooks', 'is not a JSON object', 'file left unchanged, hooks merge skipped'));
    ensureHookGitignoreEntries(targetDir);
    return 0;
  }
  // T-1033: without --turn-notice the same shape gets the same leave-and-report policy.
  if (containerOrNull(settingsLocal, 'hooks', 'object') === null) {
    console.log(settingsShapeSkippedLine('.claude/settings.local.json', 'hooks', 'a JSON object', 'hooks merge skipped'));
    ensureHookGitignoreEntries(targetDir);
    return 0;
  }
  // T-1033: an event value of the wrong type is left as written and its merges skipped;
  // each key is named once even though SessionStart feeds two merges.
  const reportedShapes = new Set();
  const eventListOrNull = (eventName, skipped) => {
    const list = containerOrNull(settingsLocal.hooks, eventName, 'array');
    if (list === null && !reportedShapes.has(eventName)) {
      reportedShapes.add(eventName);
      console.log(settingsShapeSkippedLine('.claude/settings.local.json', `hooks.${eventName}`, 'an array', skipped));
    }
    return list;
  };

  // --- PostToolUse: replace the managed entry's command, or append if absent.
  // T-488: also COLLAPSE any additional managed-identity matches (e.g. the
  // pre-T-304 seeded `--validate` hook coexisting alongside the current
  // sentinel-managed entry) into the single surviving managed entry, rather
  // than refreshing every match's command in place and leaving duplicates. ---
  if (eventListOrNull('PostToolUse', 'managed validator hook merge skipped') !== null) {
    const postToolUse = mergePostToolUseEntries(settingsLocal.hooks.PostToolUse, targetDir, false);
    for (const line of postToolUse.lines) console.log(line);
    if (postToolUse.changes > 0) {
      settingsLocal.hooks.PostToolUse = postToolUse.list;
      changeCount += postToolUse.changes;
    }
  }

  // --- SessionStart / PostCompact (T-1072): the installer-shaped entry (current or
  // older unquoted form, any path) is rewritten to the current command and collapsed
  // to exactly one; added when absent; an entry holding the identity token in any
  // other shape, and every operator-authored entry, is left as written. ---
  for (const hookName of SESSION_HOOK_EVENTS) {
    const skipped = hookName === 'SessionStart' ? 'lifecycle and transcript-archive hook merges skipped' : 'lifecycle hook merge skipped';
    if (eventListOrNull(hookName, skipped) === null) continue;
    const session = mergeSessionHookEntries(settingsLocal.hooks[hookName], hookName, targetDir, false);
    for (const line of session.lines) console.log(line);
    if (session.changes > 0) {
      settingsLocal.hooks[hookName] = session.list;
      changeCount += session.changes;
    }
  }

  // --- SessionStart: opt-in transcript-archive sweep hook (T-422) ---
  // Unlike the lifecycle hooks above (always added if absent), this entry is
  // ONLY appended when opts.transcriptArchive is true — installing without
  // --transcript-archive must add no such entry. Once present, though, its
  // command is refreshed on every call regardless of the flag (an
  // already-opted-in project is never silently opted back out by a plain
  // `--update`).
  // T-1033: a SessionStart value of the wrong type was already reported (once) by the lifecycle merge above.
  const sessionStartList = eventListOrNull('SessionStart', 'lifecycle and transcript-archive hook merges skipped');
  if (sessionStartList !== null) {
    const archive = mergeTranscriptArchiveEntries(sessionStartList, targetDir, !!opts.transcriptArchive, false);
    for (const line of archive.lines) console.log(line);
    if (archive.changes > 0) {
      settingsLocal.hooks.SessionStart = archive.list;
      changeCount += archive.changes;
    }
    if (archive.found || opts.transcriptArchive) {
      const transcriptGitignoreResult = ensureGitignoreEntry(targetDir, '.mavp/transcripts/');
      if (transcriptGitignoreResult !== 'exists') {
        console.log(`  ${GREEN}✓${RESET} .gitignore ${DIM}(.mavp/transcripts/ archive dir ${transcriptGitignoreResult})${RESET}`);
      }
    }
  }

  // --- SubagentStart + PostToolBatch: opt-in turn-notice hook (T-1008) ---
  const turnNotice = mergeTurnNoticeEntries(settingsLocal, targetDir, !!opts.turnNotice, false);
  for (const line of turnNotice.lines) console.log(line);
  changeCount += turnNotice.changes;
  if (turnNotice.present) {
    const turnNoticeGitignoreResult = ensureGitignoreEntry(targetDir, TURN_NOTICE_LOG_ENTRY);
    if (turnNoticeGitignoreResult !== 'exists') {
      console.log(`  ${GREEN}✓${RESET} .gitignore ${DIM}(${TURN_NOTICE_LOG_ENTRY} turn-notice log ${turnNoticeGitignoreResult})${RESET}`);
    }
  }

  // --- PreToolUse: shared-checkout guard, on by default (T-1058). T-1073: opts.guard
  // carries the project's decision (resolveGuardOptOut()): 'merge' is the default, 'remove'
  // takes the managed entry out and adds none, 'leave' leaves the PreToolUse list alone. ---
  const guardMode = (opts.guard && opts.guard.mode) || 'merge';
  if (guardMode === 'merge') {
    if (eventListOrNull('PreToolUse', 'shared-checkout guard merge skipped') !== null) {
      const guard = mergeSharedCheckoutGuardEntries(settingsLocal.hooks.PreToolUse, targetDir, false);
      for (const line of guard.lines) console.log(line);
      if (guard.changes > 0) {
        settingsLocal.hooks.PreToolUse = guard.list;
        changeCount += guard.changes;
      }
    }
  } else if (guardMode === 'remove') {
    let removal = { changes: 0, lines: [] };
    // An absent list has nothing to remove and is not created.
    if (settingsLocal.hooks.PreToolUse !== undefined && eventListOrNull('PreToolUse', 'shared-checkout guard removal skipped') !== null) {
      removal = removeSharedCheckoutGuardEntries(settingsLocal.hooks.PreToolUse, false);
      if (removal.changes > 0) {
        settingsLocal.hooks.PreToolUse = removal.list;
        changeCount += removal.changes;
      }
    }
    for (const line of removal.lines) console.log(line);
    if (removal.changes === 0 && opts.guard.offLine) console.log(opts.guard.offLine);
  }

  if (changeCount > 0) {
    try {
      const claudeDirForHooks = path.dirname(settingsLocalPath);
      if (!fs.existsSync(claudeDirForHooks)) fs.mkdirSync(claudeDirForHooks, { recursive: true });
      fs.writeFileSync(settingsLocalPath, JSON.stringify(settingsLocal, null, 2) + '\n', 'utf8');
    } catch (e) {
      // T-1070: the hook lines printed above were not saved; report, count, and make no change claim.
      reportSettingsWriteFailure('.claude/settings.local.json', 'the hook changes listed above were not saved', e);
      changeCount = 0;
    }
  }

  ensureHookGitignoreEntries(targetDir);

  return changeCount;
}

/**
 * The two gitignore lines every mergeManagedHooks() run ensures (--update, --hooks-only):
 * the .mavp-hook-ts debounce file and, T-809, the single-use HANDOFF.md. Neither depends
 * on the contents of settings.local.json, so every return path of mergeManagedHooks()
 * runs this, the early returns for an unusable settings file included (T-1033).
 */
function ensureHookGitignoreEntries(targetDir) {
  const gitignoreResult = ensureHookDebounceGitignoreEntry(targetDir);
  if (gitignoreResult !== 'exists') {
    console.log(`  ${GREEN}✓${RESET} .gitignore ${DIM}(.mavp-hook-ts debounce file ${gitignoreResult})${RESET}`);
  }
  const handoffGitignoreResult = ensureGitignoreEntry(targetDir, 'HANDOFF.md');
  if (handoffGitignoreResult !== 'exists') {
    console.log(`  ${GREEN}✓${RESET} .gitignore ${DIM}(HANDOFF.md single-use handoff file ${handoffGitignoreResult})${RESET}`);
  }
}

// --- VS Code worktree-exclusion settings (T-577) ---
//
// Field report 2026-08-02: the harness creates a `.claude/worktrees/agent-*`
// directory per background sub-agent and never removes it. Left unexcluded,
// VS Code's file explorer, search index, and file watcher all surface these
// accumulated checkouts, and its Git extension has repeatedly been observed
// treating the pile as part of (or alongside) the real repository state —
// down to an operator asking why ~10K lines of changes were queued.
//
// Pattern used for the two "hide from listing" surfaces (files.exclude,
// search.exclude) is the bare directory glob; files.watcherExclude uses the
// same pattern with a trailing /** — this mirrors VS Code's own shipped
// defaults (e.g. "**/.git": true for files.exclude/search.exclude vs.
// "**/.git/objects/**": true for files.watcherExclude), where the watcher
// key needs the deep-glob suffix to stop recursive watching of the
// directory's contents.
const VSCODE_WORKTREES_EXCLUDE_PATTERN = '**/.claude/worktrees';
const VSCODE_WORKTREES_WATCHER_EXCLUDE_PATTERN = '**/.claude/worktrees/**';

// key -> the exact glob pattern seeded under that key. Order matters only for
// the printed console lines (deterministic, easier to read in evidence).
const VSCODE_EXCLUDE_KEY_PATTERNS = [
  { key: 'files.exclude', pattern: VSCODE_WORKTREES_EXCLUDE_PATTERN },
  { key: 'search.exclude', pattern: VSCODE_WORKTREES_EXCLUDE_PATTERN },
  { key: 'files.watcherExclude', pattern: VSCODE_WORKTREES_WATCHER_EXCLUDE_PATTERN },
];

/**
 * Idempotent, additive merge of the three VS Code settings that hide
 * `.claude/worktrees/` from VS Code's file explorer, search, and file
 * watcher. Mirrors the mergeManagedHooks() precedent above:
 *   (a) reads (or seeds) the target project's .vscode/settings.json;
 *   (b) for each of the three managed keys, creates the key as an object if
 *       absent, then adds ONLY the single managed glob->true sub-entry —
 *       every other existing key (managed or not) and every other sub-entry
 *       already present under a managed key survives byte-identical;
 *   (c) never overwrites a pre-existing value for the managed glob sub-entry
 *       — if it's already present with any value other than `true`, that is
 *       treated as a deliberate user override and left untouched, with a
 *       printed notice rather than a silent overwrite or a silent skip;
 *   (d) if already present with value `true` (i.e. a prior run of this same
 *       merge), it's a no-op for that key — this is what makes a second run
 *       produce zero file changes;
 *   (e) prints one console line per change made, and a visible warning
 *       (never a silent skip) when .vscode/settings.json exists but is
 *       malformed JSON, or when a managed key itself holds a non-object
 *       value (e.g. a boolean) that can't be merged into.
 *
 * Deliberately does NOT seed `git.openRepositoryInParentFolders` — see
 * docs/core/BOOTSTRAP_GUIDE.md, "VS Code worktree exclusion" for why: it is
 * repo-global (affects every parent-folder repo the workspace might sit
 * inside, not just this one) with legitimate-use collateral, AND it is the
 * wrong lever for this specific problem — it governs discovery of repos in
 * PARENT folders, not the SUBFOLDER nested-repo case `.claude/worktrees/`
 * actually is.
 *
 * A file-system error while reading or writing .vscode/settings.json (a regular file
 * where .vscode belongs, a directory where settings.json belongs) is reported through
 * reportSettingsWriteFailure() — one "not written" line, counted in the closing line,
 * exit status 1 — and the function returns 0, so the installer finishes its remaining
 * steps (T-1074). A malformed or non-object file keeps its warning and is not counted.
 *
 * Returns the number of individual glob-key additions made (0 if none — all
 * three already present as `true`, malformed JSON caused an early return, or the
 * file could not be read or written).
 */
function mergeVscodeWorktreeExclusions(targetDir) {
  const vscodeDir = path.join(targetDir, '.vscode');
  const settingsPath = path.join(vscodeDir, 'settings.json');
  let settings = {};
  if (fs.existsSync(settingsPath)) {
    let raw;
    try {
      raw = fs.readFileSync(settingsPath, 'utf8');
    } catch (e) {
      // A read that fails with a file-system error is reported, not thrown (T-1074), so the
      // installer goes on with its remaining steps.
      if (!isFsError(e)) throw e;
      reportSettingsWriteFailure('.vscode/settings.json', 'VS Code worktree-exclusion merge skipped, file could not be read', e);
      return 0;
    }
    try {
      settings = JSON.parse(raw);
    } catch (e) {
      console.log(`  ${RED}${BOLD}WARNING:${RESET} ${RED}.vscode/settings.json is malformed JSON — VS Code worktree-exclusion merge skipped (${e.message})${RESET}`);
      return 0;
    }
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    console.log(`  ${RED}${BOLD}WARNING:${RESET} ${RED}.vscode/settings.json is not a JSON object — VS Code worktree-exclusion merge skipped${RESET}`);
    return 0;
  }

  let changeCount = 0;
  for (const { key, pattern } of VSCODE_EXCLUDE_KEY_PATTERNS) {
    if (!(key in settings)) {
      settings[key] = {};
    }
    if (settings[key] === null || typeof settings[key] !== 'object' || Array.isArray(settings[key])) {
      console.log(`  ${YELLOW}notice${RESET}   .vscode/settings.json ${DIM}(${key} has a non-object value — left untouched, ${pattern} not added)${RESET}`);
      continue;
    }
    if (pattern in settings[key]) {
      if (settings[key][pattern] !== true) {
        console.log(`  ${YELLOW}notice${RESET}   .vscode/settings.json ${DIM}(${key}["${pattern}"] already set to ${JSON.stringify(settings[key][pattern])} — left untouched, not overwritten)${RESET}`);
      }
      continue; // already present (true, i.e. our own prior run, or a conflicting value) — never touched
    }
    settings[key][pattern] = true;
    changeCount++;
    console.log(`  ${GREEN}new${RESET}     .vscode/settings.json ${DIM}(${key}["${pattern}"] added)${RESET}`);
  }

  if (changeCount > 0) {
    try {
      if (!fs.existsSync(vscodeDir)) fs.mkdirSync(vscodeDir, { recursive: true });
      fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf8');
    } catch (e) {
      if (!isFsError(e)) throw e;
      reportSettingsWriteFailure('.vscode/settings.json', 'the additions listed above were not saved', e);
      return 0;
    }
  }

  return changeCount;
}

/**
 * Ensure a single entry is present in the target project's .gitignore. Idempotent.
 * Returns 'created' | 'added' | 'exists'.
 */
function ensureGitignoreEntry(targetDir, entry) {
  const gitignorePath = path.join(targetDir, '.gitignore');
  const existing = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : null;
  if (existing !== null && existing.split('\n').map(l => l.trim()).includes(entry)) {
    return 'exists';
  }
  const base = existing || '';
  const sep = base.length && !base.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(gitignorePath, base + sep + entry + '\n', 'utf8');
  return existing === null ? 'created' : 'added';
}

/**
 * The context-bundle folder (T-1060). --emit-bundle output is written there and the
 * rules call the folder gitignored, so install and --update ensure the line in the
 * project's .gitignore and report, in one line, any bundle files git already tracks.
 * The installer never untracks anything: the line only names the command.
 */
const CONTEXT_DIR_GITIGNORE_ENTRY = '.mavp/context/';
const CONTEXT_DIR_UNTRACK_COMMAND = 'git rm -r --cached .mavp/context';

/** Number of files under .mavp/context that git tracks in targetDir; 0 when not a work tree or on any git error. */
function countTrackedContextFiles(targetDir) {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--', '.mavp/context'], { cwd: targetDir, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
    return out.split('\0').filter(Boolean).length;
  } catch {
    return 0;
  }
}

/**
 * The T-1060 step as one unit: ensure the .gitignore line (or, with dryRun, only say
 * whether it would be added, writing nothing) and print the one tracked-files line
 * when bundle files are still tracked. Never changes what git tracks.
 */
function runContextGitignoreStep(targetDir, opts = {}) {
  const dryRun = !!(opts && opts.dryRun);
  const gitignorePath = path.join(targetDir, '.gitignore');
  if (dryRun) {
    const existing = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : null;
    const present = existing !== null && existing.split('\n').map(l => l.trim()).includes(CONTEXT_DIR_GITIGNORE_ENTRY);
    if (!present) {
      console.log(`  ${GREEN}would add${RESET}  .gitignore ${DIM}(${CONTEXT_DIR_GITIGNORE_ENTRY} context bundles ${existing === null ? 'would be created' : 'would be added'})${RESET}`);
    }
  } else {
    const result = ensureGitignoreEntry(targetDir, CONTEXT_DIR_GITIGNORE_ENTRY);
    if (result !== 'exists') {
      console.log(`  ${GREEN}✓${RESET} .gitignore ${DIM}(${CONTEXT_DIR_GITIGNORE_ENTRY} context bundles ${result})${RESET}`);
    }
  }
  const tracked = countTrackedContextFiles(targetDir);
  if (tracked > 0) {
    console.log(`  ${YELLOW}notice${RESET}   ${tracked} file(s) under ${CONTEXT_DIR_GITIGNORE_ENTRY} are still tracked by git ${DIM}(left tracked — to stop tracking them, run: ${CONTEXT_DIR_UNTRACK_COMMAND})${RESET}`);
  }
}

/**
 * Ensure the debounce timestamp file used by the hardened PostToolUse hook
 * (.mavp-hook-ts) is gitignored in the target project. Idempotent.
 * Returns 'created' | 'added' | 'exists'.
 */
function ensureHookDebounceGitignoreEntry(targetDir) {
  return ensureGitignoreEntry(targetDir, '.mavp-hook-ts');
}

/**
 * Ensure the seeded ONBOARDING.md (consumed and deleted by session-start on
 * first use) is gitignored in the target project — keeps consume-and-delete
 * from dirtying the tree and prevents the seeded copy from ever being
 * committed. Idempotent.
 * Returns 'created' | 'added' | 'exists'.
 */
function ensureOnboardingGitignoreEntry(targetDir) {
  return ensureGitignoreEntry(targetDir, 'ONBOARDING.md');
}

async function prompt(rl, question) {
  return new Promise(resolve => rl.question(question, resolve));
}

/**
 * Append mavericks ignore patterns to an ignore file (npmignore / dockerignore).
 * Adds a clearly marked block; skips if block already present.
 */
function appendIgnorePatterns(filePath, label) {
  const marker = '# Mavericks operating model — not for distribution';
  const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  if (existing.includes(marker)) return 'exists';
  const block = '\n' + MAVERICKS_IGNORE_PATTERNS.join('\n') + '\n';
  fs.writeFileSync(filePath, existing + block, 'utf8');
  return 'added';
}

/**
 * Emit the deploy-ci paths-ignore fragment into templates/ of the target project.
 * Idempotent — skips if the file already exists.
 * Returns 'added', 'exists', or 'skipped' (if source template not found in framework).
 */
function emitDeployCiFragment(targetDir) {
  const FRAGMENT_NAME = 'deploy-ci-paths-ignore.fragment.yml';
  const srcPath = path.join(FRAMEWORK_DIR, '..', 'templates', FRAGMENT_NAME);
  if (!fs.existsSync(srcPath)) return 'skipped';

  const templatesDir = path.join(targetDir, 'templates');
  const dstPath = path.join(templatesDir, FRAGMENT_NAME);

  // Idempotent: do not clobber an existing file
  if (fs.existsSync(dstPath)) return 'exists';

  if (!fs.existsSync(templatesDir)) fs.mkdirSync(templatesDir, { recursive: true });
  fs.copyFileSync(srcPath, dstPath);
  return 'added';
}

// Git hooks copied into .claude/hooks/ and wired via core.hooksPath.
// pre-commit validates artifact sync on every commit; pre-push (T-753)
// refuses a push issued from a linked git worktree — see the hook's own
// header comment for the discriminator and the MAVP_ALLOW_WORKTREE_PUSH
// escape hatch (for a bare-primary layout where every checkout is linked).
// HOOK_NAMES is required from the lib above (T-799).

// T-971: hooks whose destination is never overwritten when it holds a file that is
// not the framework's. A framework hook is recognised by this marker line, which the
// shipped file carries on its second line.
const FOREIGN_SAFE_HOOKS = Object.freeze(['prepare-commit-msg']);
const MANAGED_HOOK_MARKER_PREFIX = '# mavp-managed-hook: ';

/**
 * True when hookDst exists and is not a framework-managed hook file: a symlink,
 * a non-regular file, a regular file without its managed-hook marker line, or a
 * regular file that cannot be read. An absent destination is not foreign.
 */
function isForeignHookFile(hookDst) {
  let st;
  try {
    st = fs.lstatSync(hookDst);
  } catch {
    return false;
  }
  if (!st.isFile()) return true;
  const marker = MANAGED_HOOK_MARKER_PREFIX + path.basename(hookDst);
  // T-986: a file this process cannot read cannot be shown to carry the marker, so it is foreign.
  try {
    return !fs.readFileSync(hookDst, 'utf8').split('\n', 10).some((l) => l.trim() === marker);
  } catch {
    return true;
  }
}

/** The one-line notice printed when install or --update leaves a foreign hook file alone. */
function foreignHookNotice(hookName) {
  return `.claude/hooks/${hookName} exists and is not the framework's — left untouched; put your check in .claude/hooks/${hookName}.local, which the framework hook runs`;
}

/**
 * Copy each of HOOK_NAMES into .claude/hooks/ and configure git
 * core.hooksPath once. Returns a map of hookName -> 'installed' | 'updated'
 * | 'foreign' (T-971, a non-framework file of that name left untouched) | 'skipped' (skipped when that hook's source is not found in this
 * framework checkout — degrades per-hook, not all-or-nothing, so an older
 * framework source missing pre-push still installs pre-commit).
 *
 * Adopter-owned extension points (T-788): this function writes ONLY the files
 * named in HOOK_NAMES. It never writes or deletes .claude/hooks/pre-commit.local
 * (the adopter's optional project check, invoked by a stanza inside the shipped
 * pre-commit hook) and never deletes any other file in .claude/hooks/. The same
 * holds for install and --update as a whole for .claude/rules/project-*.md.
 * --strip is the accepted exception: it removes .claude/ wholesale and lists
 * these files in its manifest before any prompt.
 */
function installHook(targetDir) {
  const hooksDir = path.join(targetDir, '.claude', 'hooks');
  const results = {};
  let copiedAny = false;

  for (const hookName of HOOK_NAMES) {
    const hookSource = path.join(FRAMEWORK_DIR, '..', '.claude', 'hooks', hookName);
    if (!fs.existsSync(hookSource)) {
      results[hookName] = 'skipped';
      continue;
    }

    if (!fs.existsSync(hooksDir)) fs.mkdirSync(hooksDir, { recursive: true });

    const hookDst = path.join(hooksDir, hookName);
    // T-971: a hook the framework added later (prepare-commit-msg) may meet an
    // adopter's own file of that name; leave any file that is not the framework's
    // byte-identical. pre-commit and pre-push keep their overwrite behaviour.
    if (FOREIGN_SAFE_HOOKS.includes(hookName) && isForeignHookFile(hookDst)) {
      results[hookName] = 'foreign';
      continue;
    }
    const existed = fs.existsSync(hookDst);
    fs.copyFileSync(hookSource, hookDst);
    fs.chmodSync(hookDst, 0o755);
    results[hookName] = existed ? 'updated' : 'installed';
    copiedAny = true;
  }

  if (copiedAny) {
    try {
      execSync('git config core.hooksPath .claude/hooks/', { cwd: targetDir, stdio: 'ignore' });
    } catch {
      // not a git repo or git not available — hooks are still copied, user can configure manually
    }
  }

  return results;
}

/**
 * Determine whether targetDir is inside a git working tree.
 * Degrades safely: any failure (not a repo, git not installed) returns false.
 */
function isGitWorkTree(targetDir) {
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: targetDir, stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Classify a path's git-recoverability for the --strip deletion manifest.
 * Returns { label, irrecoverable }.
 *
 * irrecoverable=true means: deleting this path loses data that git cannot restore
 * (untracked/ignored content, or a directory containing untracked files, or a path
 * we could not verify — fail toward the louder warning, never crash).
 *
 * irrecoverable=false (but still may warn) means: the path is fully tracked; even
 * with local uncommitted changes, `git checkout`/history can restore committed content.
 */
function classifyPath(targetDir, rel, gitAvailable) {
  if (!gitAvailable) {
    return { label: 'NOT TRACKED — IRRECOVERABLE', irrecoverable: true };
  }
  try {
    const lsOut = execFileSync('git', ['ls-files', '--', rel], { cwd: targetDir, encoding: 'utf8' }).trim();
    const trackedFiles = lsOut ? lsOut.split('\n').filter(Boolean) : [];
    if (trackedFiles.length === 0) {
      return { label: 'NOT TRACKED — IRRECOVERABLE', irrecoverable: true };
    }
    // --ignored is needed so ignored files nested inside an otherwise-tracked
    // directory (e.g. .claude/settings.local.json under a global gitignore rule)
    // are still surfaced as untracked-equivalent — fail toward the louder warning.
    const statusOut = execFileSync('git', ['status', '--porcelain', '--ignored', '--', rel], { cwd: targetDir, encoding: 'utf8' });
    const statusLines = statusOut.split('\n').filter(Boolean);
    const untrackedLines = statusLines.filter(l => l.startsWith('??') || l.startsWith('!!'));
    const modifiedLines = statusLines.filter(l => !l.startsWith('??') && !l.startsWith('!!'));

    let label = 'tracked';
    let irrecoverable = false;
    if (modifiedLines.length > 0) {
      label = 'tracked, uncommitted changes (will be lost)';
    }
    if (untrackedLines.length > 0) {
      label += ', contains untracked files';
      irrecoverable = true;
    }
    return { label, irrecoverable };
  } catch {
    return { label: 'cannot verify — irrecoverable', irrecoverable: true };
  }
}

/**
 * Remove a single path, symlink-safe: uses lstatSync so a symlinked path is
 * unlinked as a link, never recursed into via its target.
 */
function removeStripPath(targetDir, rel) {
  const fullPath = path.join(targetDir, rel);
  const stat = fs.lstatSync(fullPath);
  if (stat.isSymbolicLink()) {
    fs.unlinkSync(fullPath);
  } else if (stat.isDirectory()) {
    fs.rmSync(fullPath, { recursive: true, force: true });
  } else {
    fs.unlinkSync(fullPath);
  }
}

/**
 * Compare two dotted numeric version strings (e.g. "0.34.0" vs "0.35.0").
 * Returns -1 / 0 / 1 (a<b / a==b / a>b), or null if either string doesn't
 * parse as a dotted-numeric version — callers must treat null as "cannot
 * compare, skip".
 */
function compareSemver(a, b) {
  const parse = (v) => {
    if (typeof v !== 'string') return null;
    const parts = v.trim().split('.').map((p) => Number(p));
    if (parts.length === 0 || parts.some((n) => !Number.isFinite(n))) return null;
    return parts;
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return null;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na < nb) return -1;
    if (na > nb) return 1;
  }
  return 0;
}

/**
 * Stale-source guard (T-444): on self-install, resolve a sibling Mavericks
 * source (MAVERICKS_HOME > ~/.mavericks > ~/Documents/mavericks — first
 * existing dir containing scripts/mavp-version.js) and, if it exists and is
 * NOT the same directory as the local framework root, read its version by
 * regex (never require() — must not execute arbitrary sibling code) and
 * compare it against the local MAVERICKS_VERSION.
 *
 * Returns { siblingDir, siblingVersion } when the local source is strictly
 * older than the sibling (the case to warn about), or null in every other
 * case: no sibling resolves, sibling IS the local framework root (true
 * canonical self-install / symlinked home), either version fails to parse,
 * or local >= sibling.
 *
 * Never throws — any IO/parse failure degrades silently to null (no guard).
 */
function detectStaleSourceGuard(frameworkOwnRoot) {
  try {
    const candidates = [
      process.env.MAVERICKS_HOME,
      path.join(os.homedir(), '.mavericks'),
      path.join(os.homedir(), 'Documents', 'mavericks'),
    ].filter(Boolean);

    let siblingDir = null;
    for (const candidate of candidates) {
      const versionFile = path.join(candidate, 'scripts', 'mavp-version.js');
      if (fs.existsSync(versionFile)) {
        siblingDir = candidate;
        break;
      }
    }
    if (!siblingDir) return null;

    const siblingReal = fs.realpathSync(siblingDir);
    const ownReal = fs.realpathSync(frameworkOwnRoot);
    if (siblingReal === ownReal) return null;

    // mavp-version.js is `module.exports = { MAVERICKS_VERSION: '0.35.0' };` — the key
    // is followed by ':' (object literal), not '=' (which only appears before the
    // enclosing `{ ... }`); match either separator so this stays robust to both forms.
    const versionFileContent = fs.readFileSync(path.join(siblingDir, 'scripts', 'mavp-version.js'), 'utf8');
    const match = versionFileContent.match(/MAVERICKS_VERSION\s*[:=]\s*'([^']+)'/);
    if (!match) return null;
    const siblingVersion = match[1];

    const cmp = compareSemver(MAVERICKS_VERSION, siblingVersion);
    if (cmp === null || cmp >= 0) return null;

    return { siblingDir, siblingVersion };
  } catch {
    return null;
  }
}

/**
 * Behind-upstream guard (T-477): orthogonal to detectStaleSourceGuard() above
 * (which compares semver against a sibling install and only fires on
 * self-install). This guard instead asks a different question of the resolved
 * framework SOURCE root (path.join(FRAMEWORK_DIR,'..')) — regardless of
 * self-install: is this source itself a git clone that is behind its OWN
 * upstream? That is the incident this guards against: an adopter's resolved
 * source (MAVERICKS_HOME / ~/.mavericks / legacy) is a clone of the public
 * mirror that nobody ever `git pull`ed after a release shipped, so the
 * installer silently syncs stale framework files and stamps a stale
 * mavericks_version — detectStaleSourceGuard() cannot catch this because there
 * is no "newer sibling" involved, only a stale relationship to a remote.
 *
 * Steps, each wrapped so ANY failure degrades to a no-op (never throws):
 *   1. `git -C <sourceRoot> rev-parse --is-inside-work-tree` — if this is not
 *      a git work tree at all (e.g. an npm-installed or tarball-extracted
 *      copy), there is no upstream concept — no-op.
 *   2. `git -C <sourceRoot> rev-parse --abbrev-ref @{upstream}` — resolves the
 *      configured upstream for the current branch. Fails (throws) when there
 *      is no upstream configured or HEAD is detached — no-op in both cases.
 *   3. Best-effort `git -C <sourceRoot> fetch --quiet` with a hard ~4s timeout
 *      (execFileSync `timeout` option — sends SIGTERM and throws on expiry).
 *      ANY failure here (offline, timeout, no network) is swallowed — fetch
 *      failing must never hang the installer or throw. Deliberately NOT
 *      skipped when it fails: a purely-local compare without ever attempting
 *      a fetch would be a false-clean in exactly the incident scenario (the
 *      clone's local tracking ref equals HEAD until the next fetch runs), so
 *      the fetch attempt is mandatory even though its result is discarded.
 *   4. `git -C <sourceRoot> rev-list --count HEAD..@{upstream}` — the number
 *      of commits reachable from upstream that HEAD does not have, i.e. how
 *      far behind. Computed regardless of whether step 3's fetch succeeded —
 *      so a previously-fetched tracking ref that already shows behind>0
 *      still gates even when this run's fetch itself failed (offline).
 *
 * Returns the behind count (a positive integer) when confirmed behind, or
 * null in every no-op case (not a work tree, no upstream/detached HEAD, git
 * binary absent, rev-list failure, or count is 0/unparseable).
 */
function detectBehindUpstreamGuard(sourceRoot) {
  try {
    execFileSync('git', ['-C', sourceRoot, 'rev-parse', '--is-inside-work-tree'], { stdio: 'pipe' });
  } catch {
    return null;
  }

  try {
    const upstream = execFileSync(
      'git', ['-C', sourceRoot, 'rev-parse', '--abbrev-ref', '@{upstream}'],
      { stdio: 'pipe', encoding: 'utf8' }
    ).trim();
    if (!upstream) return null;
  } catch {
    return null;
  }

  // Best-effort fetch — mandatory attempt, discarded result (see step 3 above).
  try {
    execFileSync('git', ['-C', sourceRoot, 'fetch', '--quiet'], { stdio: 'pipe', timeout: 4000 });
  } catch {
    // offline / timeout / no network — swallow and fall through to the
    // rev-list below, which still gates on a previously-fetched tracking ref.
  }

  try {
    const countOut = execFileSync(
      'git', ['-C', sourceRoot, 'rev-list', '--count', 'HEAD..@{upstream}'],
      { stdio: 'pipe', encoding: 'utf8' }
    ).trim();
    const count = parseInt(countOut, 10);
    if (!Number.isFinite(count) || count <= 0) return null;
    return count;
  } catch {
    return null;
  }
}

/**
 * Default permission deny rules seeded into the shared .claude/settings.json (T-998).
 *
 * Pattern-kill programs match by name, and a stray trailing option can be read as a
 * second pattern, so a coordinator that types one can stop unrelated processes. The
 * harness does the shell parsing, so a deny entry per program is the refusal.
 *
 * Syntax: Bash(<command>) is an exact match on the whole command, Bash(<command> *)
 * matches the command followed by arguments (the space before the star keeps the
 * match on a word boundary). The repo's own docs list both shapes as separate
 * entries for one program (docs/AGENT_SPEC_REVIEW.md names a bare git-log entry and a
 * with-arguments git-log entry side by side), so each program gets a bare entry and
 * a with-arguments entry rather than relying on the starred form to cover the bare
 * command. Order is fixed: it is the order new entries are appended in.
 *
 * This list is one guard under one opt-out id (DENY_OPTOUT_ID): a project that
 * switches the guard off switches off every entry here. An entry that guards
 * something else does not belong in this list; it ships as its own set with its own
 * id (T-1011).
 */
const DENY_RULE_ENTRIES = Object.freeze([
  'Bash(pkill)',
  'Bash(pkill *)',
  'Bash(killall)',
  'Bash(killall *)',
]);

/**
 * Merge DENY_RULE_ENTRIES into permissions.deny of the shared settings file (T-998).
 *
 * Additive only: every existing key and entry keeps its value and position, absent
 * entries are appended at the end of the deny list, and nothing is written when
 * nothing is missing (a second run changes no byte). A file that is not valid JSON,
 * or whose permissions/deny shape is not the expected object/array, is left exactly
 * as it is (same posture as the defaultMode backfill: never overwritten).
 *
 * opts.dryRun: compute the result without writing (the --check preview).
 * opts.entries: the entry list to merge (default DENY_RULE_ENTRIES; injected by tests).
 * Returns { state, added } with state one of:
 *   'added'    — entries were (or, with dryRun, would be) appended; added lists them
 *   'present'  — every entry already there, nothing to do
 *   'invalid'  — not valid JSON / not a JSON object: left alone
 *   'shape'    — permissions or permissions.deny has an unexpected type: left alone;
 *                key names which one
 *   'unwritable' — the write failed: nothing was changed
 */
function mergeSharedDenyRules(targetDir, opts) {
  const dryRun = !!(opts && opts.dryRun);
  const entries = (opts && opts.entries) || DENY_RULE_ENTRIES;
  const settingsPath = path.join(targetDir, '.claude', 'settings.json');
  let settings = {};
  try {
    if (fs.existsSync(settingsPath)) {
      settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    }
  } catch (e) {
    // T-1070: a path that cannot be read (a directory in its place) is not "invalid JSON".
    return { state: isFsError(e) ? 'unwritable' : 'invalid', added: [], error: isFsError(e) ? e : undefined };
  }
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
    return { state: 'invalid', added: [] };
  }
  if (!('permissions' in settings)) {
    settings.permissions = {};
  } else if (settings.permissions === null || typeof settings.permissions !== 'object' || Array.isArray(settings.permissions)) {
    return { state: 'shape', key: 'permissions', added: [] };
  }
  if (!('deny' in settings.permissions)) {
    settings.permissions.deny = [];
  } else if (!Array.isArray(settings.permissions.deny)) {
    return { state: 'shape', key: 'permissions.deny', added: [] };
  }
  const deny = settings.permissions.deny;
  const added = entries.filter(entry => !deny.includes(entry));
  if (added.length === 0) return { state: 'present', added: [] };
  if (!dryRun) {
    for (const entry of added) deny.push(entry);
    try {
      const claudeDirShared = path.dirname(settingsPath);
      if (!fs.existsSync(claudeDirShared)) fs.mkdirSync(claudeDirShared, { recursive: true });
      fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf8');
    } catch (e) {
      return { state: 'unwritable', added: [], error: e };
    }
  }
  return { state: 'added', added };
}

/**
 * Remembered opt-out for the deny entries (T-1011).
 *
 * The choice is an explicit record, not an inference from the settings file: the
 * installer cannot tell a deliberate deletion from a file that never had the entries
 * or lost them, and the settings file can be machine-local while the memory must be
 * shared. The record is the id DENY_OPTOUT_ID in the array INSTALLER_OPTOUTS_KEY of
 * the project's PROCESS_STATE.json, the file the installer already stamps its version
 * into. --no-deny-rules records it, --deny-rules clears it, and the installer stays
 * add-only: it never deletes an entry from the settings file.
 */
const DENY_OPTOUT_ID = 'pkill-killall-deny';
// T-1073: the second declined default-on step, the shared-checkout guard. Same record,
// same reader and writer; the id names the step, never the flag.
const GUARD_OPTOUT_ID = 'shared-checkout-guard';
const KNOWN_OPTOUT_IDS = Object.freeze([DENY_OPTOUT_ID, GUARD_OPTOUT_ID]);
const INSTALLER_OPTOUTS_KEY = 'installer_optouts';

/**
 * Read the record. Returns { state, ids }:
 *   'ok'      — PROCESS_STATE.json parsed and installer_optouts is absent or a list
 *   'missing' — no PROCESS_STATE.json
 *   'invalid' — PROCESS_STATE.json is not a valid JSON object
 *   'notlist' — installer_optouts is present and not an array
 */
function readInstallerOptouts(targetDir) {
  const psPath = path.join(targetDir, 'PROCESS_STATE.json');
  if (!fs.existsSync(psPath)) return { state: 'missing', ids: [] };
  let ps;
  try {
    ps = JSON.parse(fs.readFileSync(psPath, 'utf8'));
  } catch {
    return { state: 'invalid', ids: [] };
  }
  if (ps === null || typeof ps !== 'object' || Array.isArray(ps)) return { state: 'invalid', ids: [] };
  if (!(INSTALLER_OPTOUTS_KEY in ps)) return { state: 'ok', ids: [] };
  if (!Array.isArray(ps[INSTALLER_OPTOUTS_KEY])) return { state: 'notlist', ids: [] };
  return { state: 'ok', ids: ps[INSTALLER_OPTOUTS_KEY].slice() };
}

/**
 * Add (add=true) or remove (add=false) one id in installer_optouts, written the way
 * the version stamp writes the file (two-space JSON, trailing newline), so every
 * other key keeps its value and position and a new key goes at the end. Other ids in
 * the list keep their order; removing the last id deletes the key. Returns true when
 * the file was written. One writer for every recorded step (T-1073: the id is an
 * argument, the deny and guard steps share it).
 */
function writeInstallerOptout(targetDir, id, add) {
  const psPath = path.join(targetDir, 'PROCESS_STATE.json');
  try {
    const ps = JSON.parse(fs.readFileSync(psPath, 'utf8'));
    const list = Array.isArray(ps[INSTALLER_OPTOUTS_KEY]) ? ps[INSTALLER_OPTOUTS_KEY] : [];
    if (add) {
      if (list.includes(id)) return false;
      ps[INSTALLER_OPTOUTS_KEY] = [...list, id];
    } else {
      if (!list.includes(id)) return false;
      const rest = list.filter(entry => entry !== id);
      if (rest.length > 0) ps[INSTALLER_OPTOUTS_KEY] = rest;
      else delete ps[INSTALLER_OPTOUTS_KEY];
    }
    fs.writeFileSync(psPath, JSON.stringify(ps, null, 2) + '\n', 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * Apply --no-deny-rules / --deny-rules to the record and report the project's state.
 * opts: { noDenyRules, denyRules, dryRun }. dryRun (--check) writes nothing.
 * Returns { optedOut, skipEntries, lines, wrote }:
 *   optedOut    — the record carries DENY_OPTOUT_ID after this call (the off line applies)
 *   skipEntries — no entry is to be added in this run (opted out, or the flag could
 *                 not be recorded and applies to this run only)
 *   lines       — report lines, printed by the caller
 *   wrote       — PROCESS_STATE.json was written
 */
function resolveDenyOptOut(targetDir, opts) {
  const noFlag = !!(opts && opts.noDenyRules);
  const yesFlag = !!(opts && opts.denyRules);
  const dryRun = !!(opts && opts.dryRun);
  const lines = [];
  let wrote = false;
  const rec = readInstallerOptouts(targetDir);
  let optedOut = rec.state === 'ok' && rec.ids.includes(DENY_OPTOUT_ID);
  let skipEntries = optedOut;

  if (rec.state === 'ok') {
    const unknown = rec.ids.filter(id => !KNOWN_OPTOUT_IDS.includes(id));
    if (unknown.length > 0) {
      lines.push(`  ${YELLOW}unknown${RESET}  PROCESS_STATE.json ${INSTALLER_OPTOUTS_KEY} id ${unknown.map(id => JSON.stringify(id)).join(', ')} ${DIM}(not recognised by this installer; kept as it is)${RESET}`);
    }
  }

  if (noFlag) {
    skipEntries = true;
    if (rec.state !== 'ok') {
      const why = rec.state === 'missing' ? 'PROCESS_STATE.json is missing'
        : rec.state === 'invalid' ? 'PROCESS_STATE.json is not valid JSON'
          : `${INSTALLER_OPTOUTS_KEY} in PROCESS_STATE.json is not a list`;
      lines.push(`  ${YELLOW}not recorded${RESET}  --no-deny-rules: ${why}, so the choice could not be recorded and applies to this run only`);
    } else if (!optedOut) {
      if (dryRun) {
        lines.push(`  ${DIM}would record${RESET}  an --update with --no-deny-rules would record ${DENY_OPTOUT_ID} under ${INSTALLER_OPTOUTS_KEY} in PROCESS_STATE.json and add no entry`);
      } else if (writeInstallerOptout(targetDir, DENY_OPTOUT_ID, true)) {
        wrote = true;
        optedOut = true;
        lines.push(`  ${GREEN}updated${RESET}  PROCESS_STATE.json ${DIM}(${INSTALLER_OPTOUTS_KEY}: recorded ${DENY_OPTOUT_ID})${RESET}`);
      } else {
        lines.push(`  ${YELLOW}not recorded${RESET}  --no-deny-rules: PROCESS_STATE.json could not be written, so the choice applies to this run only`);
      }
    }
  } else if (rec.state === 'notlist') {
    lines.push(`  ${YELLOW}ignored${RESET}  ${INSTALLER_OPTOUTS_KEY} in PROCESS_STATE.json is not a list ${DIM}(treated as no opt-out recorded)${RESET}`);
  } else if (yesFlag && optedOut) {
    if (dryRun) {
      lines.push(`  ${DIM}would clear${RESET}  an --update with --deny-rules would clear ${DENY_OPTOUT_ID} from ${INSTALLER_OPTOUTS_KEY} and add the missing entries`);
      optedOut = false;
      skipEntries = false;
    } else if (writeInstallerOptout(targetDir, DENY_OPTOUT_ID, false)) {
      wrote = true;
      optedOut = false;
      skipEntries = false;
      lines.push(`  ${GREEN}updated${RESET}  PROCESS_STATE.json ${DIM}(${INSTALLER_OPTOUTS_KEY}: cleared ${DENY_OPTOUT_ID})${RESET}`);
    }
  }
  return { optedOut, skipEntries, lines, wrote };
}

/**
 * The off line, printed on every update and check of an opted-out project. Not dim,
 * and not counted as an update. n is how many of the m entries are in the file now.
 */
function denyOffLine(targetDir, entries) {
  const list = entries || DENY_RULE_ENTRIES;
  let present = 0;
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(targetDir, '.claude', 'settings.json'), 'utf8'));
    const deny = settings && settings.permissions && settings.permissions.deny;
    if (Array.isArray(deny)) present = list.filter(entry => deny.includes(entry)).length;
  } catch {
    present = 0;
  }
  return `  ${YELLOW}opted out${RESET}  .claude/settings.json permissions.deny (pkill/killall guard is OFF for this project: recorded in PROCESS_STATE.json ${INSTALLER_OPTOUTS_KEY}; ${present} of ${list.length} entries present and left as they are; --update --deny-rules switches it back on)`;
}

const DENY_REMEMBER_HINT = 'one run with --no-deny-rules keeps them off and is remembered';

/**
 * The deny step of --update and --check as one unit (T-1011), so a test can drive it
 * with an injected entry list. opts: { noDenyRules, denyRules, dryRun, entries, log }.
 * Returns the number of files changed (for the update counter).
 */
function runDenyRulesStep(targetDir, opts) {
  const log = (opts && opts.log) || console.log;
  const dryRun = !!(opts && opts.dryRun);
  const entries = (opts && opts.entries) || DENY_RULE_ENTRIES;
  let changed = 0;
  const decision = resolveDenyOptOut(targetDir, opts);
  for (const line of decision.lines) log(line);
  if (decision.wrote) changed++;
  if (decision.optedOut) {
    log(denyOffLine(targetDir, entries));
    return changed;
  }
  if (decision.skipEntries) return changed;
  const result = mergeSharedDenyRules(targetDir, { dryRun, entries });
  if (dryRun) {
    if (result.state === 'added') {
      log(`  ${YELLOW}would add${RESET}  .claude/settings.json permissions.deny ${DIM}(${result.added.join(', ')}; ${DENY_REMEMBER_HINT})${RESET}`);
    } else if (result.state === 'present') {
      log(`  ${DIM}exists${RESET}  .claude/settings.json permissions.deny ${DIM}(pkill/killall entries present)${RESET}`);
    } else {
      log(`  ${DIM}skipped${RESET}  .claude/settings.json permissions.deny ${DIM}(file is not a usable settings object — left alone)${RESET}`);
    }
  } else if (result.state === 'added') {
    log(`  ${GREEN}updated${RESET}  .claude/settings.json ${DIM}(permissions.deny: added ${result.added.join(', ')}; ${DENY_REMEMBER_HINT})${RESET}`);
    changed++;
  } else if (result.state === 'shape') {
    // T-1033: the project is left without the pkill/killall guard; say so on the real run too.
    log(`  ${YELLOW}skipped${RESET}  .claude/settings.json ${DIM}(${result.key} is not ${result.key === 'permissions' ? 'a JSON object' : 'an array'}: permissions.deny entries were not added, value left unchanged)${RESET}`);
  } else if (result.state === 'invalid') {
    log(`  ${YELLOW}skipped${RESET}  .claude/settings.json ${DIM}(file is not a valid JSON object: permissions.deny entries were not added, file left unchanged)${RESET}`);
  } else if (result.state === 'unwritable') {
    // T-1070: this state printed nothing before; the project is left without the pkill/killall guard.
    settingsWriteFailures++;
    log(`  ${RED}${BOLD}not written${RESET}  .claude/settings.json ${DIM}(permissions.deny entries were not added: ${fsErrorReason(result.error)})${RESET}`);
  }
  return changed;
}

/**
 * Remembered opt-out for the shared-checkout guard (T-1073).
 *
 * Same record as the deny entries (GUARD_OPTOUT_ID in installer_optouts of
 * PROCESS_STATE.json, read by readInstallerOptouts(), written by
 * writeInstallerOptout()), a different step: the guard is a managed hook entry in
 * settings.local.json, so a declined guard is honoured where the hooks are merged
 * (--update, --hooks-only), previewed by --check and left out of a fresh seed. An
 * opted-out project has the managed entry removed (recognised by its sentinel; no
 * other PreToolUse entry is touched) and none added.
 *
 * Unlike the deny step, --hooks-only reads and writes the record: the guard is a
 * hook, and --hooks-only is the command that merges hooks.
 *
 * opts: { noFlag, yesFlag, dryRun, announceUnreadable }. dryRun (--check) writes
 * nothing. announceUnreadable prints the "is not a list" line for a caller whose
 * mode does not already run the deny step (which prints it) - --hooks-only.
 * Returns { mode, lines, wrote, offLine }:
 *   mode    'merge'  - the guard is on: the managed entry is added or refreshed
 *           'remove' - the project declined it: the managed entry is removed, none added
 *           'leave'  - --no-shared-checkout-guard could not be recorded: the settings
 *                      file is left exactly as it was (no add, no refresh, no removal)
 *   lines   report lines, printed by the caller
 *   wrote   PROCESS_STATE.json was written
 *   offLine the steady-state line for a project that declined the guard in an earlier
 *           run (null when this run printed a line about the record, or the guard is on)
 */
function resolveGuardOptOut(targetDir, opts) {
  const noFlag = !!(opts && opts.noFlag);
  const yesFlag = !!(opts && opts.yesFlag);
  const dryRun = !!(opts && opts.dryRun);
  const announceUnreadable = !!(opts && opts.announceUnreadable);
  const lines = [];
  let wrote = false;
  const rec = readInstallerOptouts(targetDir);
  let recorded = rec.state === 'ok' && rec.ids.includes(GUARD_OPTOUT_ID);
  const recordedBefore = recorded;
  let mode = 'merge';

  if (noFlag) {
    if (rec.state !== 'ok') {
      const why = rec.state === 'missing' ? 'PROCESS_STATE.json is missing'
        : rec.state === 'invalid' ? 'PROCESS_STATE.json is not valid JSON'
          : `${INSTALLER_OPTOUTS_KEY} in PROCESS_STATE.json is not a list`;
      lines.push(`  ${YELLOW}not recorded${RESET}  --no-shared-checkout-guard: ${why}, so the choice could not be recorded and the settings file is left as it was`);
      mode = 'leave';
    } else if (recorded) {
      mode = 'remove';
    } else if (dryRun) {
      lines.push(`  ${DIM}would record${RESET}  an --update with --no-shared-checkout-guard would record ${GUARD_OPTOUT_ID} under ${INSTALLER_OPTOUTS_KEY} in PROCESS_STATE.json and remove the managed entry`);
      mode = 'remove';
    } else if (writeInstallerOptout(targetDir, GUARD_OPTOUT_ID, true)) {
      wrote = true;
      recorded = true;
      mode = 'remove';
      lines.push(`  ${GREEN}updated${RESET}  PROCESS_STATE.json ${DIM}(${INSTALLER_OPTOUTS_KEY}: recorded ${GUARD_OPTOUT_ID})${RESET}`);
    } else {
      lines.push(`  ${YELLOW}not recorded${RESET}  --no-shared-checkout-guard: PROCESS_STATE.json could not be written, so the choice could not be recorded and the settings file is left as it was`);
      mode = 'leave';
    }
  } else if (rec.state === 'notlist') {
    if (announceUnreadable) {
      lines.push(`  ${YELLOW}ignored${RESET}  ${INSTALLER_OPTOUTS_KEY} in PROCESS_STATE.json is not a list ${DIM}(treated as no opt-out recorded)${RESET}`);
    }
  } else if (yesFlag && recorded) {
    if (dryRun) {
      lines.push(`  ${DIM}would clear${RESET}  an --update with --shared-checkout-guard would clear ${GUARD_OPTOUT_ID} from ${INSTALLER_OPTOUTS_KEY} and add the managed entry`);
      recorded = false;
    } else if (writeInstallerOptout(targetDir, GUARD_OPTOUT_ID, false)) {
      wrote = true;
      recorded = false;
      lines.push(`  ${GREEN}updated${RESET}  PROCESS_STATE.json ${DIM}(${INSTALLER_OPTOUTS_KEY}: cleared ${GUARD_OPTOUT_ID})${RESET}`);
    } else {
      lines.push(`  ${YELLOW}not cleared${RESET}  --shared-checkout-guard: PROCESS_STATE.json could not be written, so the guard stays declined`);
    }
  }
  if (!noFlag && recorded) mode = 'remove';
  const offLine = mode === 'remove' && recordedBefore && lines.length === 0 ? guardOffLine() : null;
  return { mode, lines, wrote, offLine };
}

/** The steady-state line of a project that declined the guard: not dim, not counted as an update. */
function guardOffLine() {
  return `  ${YELLOW}declined${RESET}  .claude/settings.local.json hooks.PreToolUse (shared-checkout guard is OFF for this project by the project's choice: recorded in PROCESS_STATE.json ${INSTALLER_OPTOUTS_KEY}; --update --shared-checkout-guard switches it back on)`;
}

/**
 * Take the managed guard out of a PreToolUse list (T-1073). Recognised by the
 * sentinel only; every other hook and entry keeps its value and position, and an
 * entry left with no hooks because of the removal is dropped. Works on a copy and
 * returns { list, changes, lines }; changes is the number of managed hooks removed.
 * dryRun changes only the wording of the line.
 */
function removeSharedCheckoutGuardEntries(preToolUse, dryRun) {
  const list = [];
  let removed = 0;
  for (const entry of JSON.parse(JSON.stringify(preToolUse))) {
    if (!entry || !Array.isArray(entry.hooks) || !entry.hooks.some((h) => h && isManagedSharedCheckoutGuardCommand(h.command))) {
      list.push(entry);
      continue;
    }
    const remaining = entry.hooks.filter((h) => !(h && isManagedSharedCheckoutGuardCommand(h.command)));
    removed += entry.hooks.length - remaining.length;
    if (remaining.length > 0) {
      entry.hooks = remaining;
      list.push(entry);
    }
  }
  const lines = [];
  if (removed > 0) {
    const what = removed === 1 ? 'the managed entry' : `${removed} managed entries`;
    lines.push(`  ${YELLOW}${dryRun ? 'would remove' : 'removed'}${RESET}  .claude/settings.local.json ${DIM}(hooks.PreToolUse shared-checkout guard: ${what} ${dryRun ? 'would be removed' : 'removed'}, the project declined the guard)${RESET}`);
  }
  return { list, changes: removed, lines };
}

/**
 * Worktree base setting seeded into the shared .claude/settings.json (T-1037).
 *
 * The harness starts a sub-agent worktree from the remote default branch unless
 * worktree.baseRef says otherwise; the value "head" starts it from the local HEAD,
 * so a developer spawned in a session with unpushed commits sees them. Only an
 * ABSENT key is seeded. A present value of any kind ("fresh" included, which is how
 * a project keeps the harness default) is the project's and is never changed, so
 * there is no opt-out flag.
 */
const WORKTREE_BASE_REF_VALUE = 'head';

/**
 * Add worktree.baseRef = "head" to the shared settings file when the key is absent.
 *
 * Same leave-and-report posture as mergeSharedDenyRules(): the other settings keep
 * their values and their order, the new key goes at the end of its container, nothing
 * is written when the key is present (a second run changes no byte), and a file or
 * value of an unexpected shape is left exactly as it is. A worktree value that is
 * an object without baseRef (the empty object included) gains only baseRef.
 *
 * What a write does NOT preserve is the file's text: when the key is added the whole
 * file is parsed and written again once in the standard format (two-space indent,
 * trailing newline), so tabs, compact JSON and CRLF line endings are reformatted, a
 * duplicate key collapses to its last value, and a number beyond JavaScript's range
 * loses digits. A file with duplicate keys or such numbers should be checked after
 * the update. A present value means no write at all, so none of this applies then.
 *
 * opts.dryRun: compute the result without writing (the --check preview).
 * Returns { state } with state one of:
 *   'added'      — the key was (or, with dryRun, would be) written
 *   'present'    — worktree.baseRef already there, value untouched
 *   'invalid'    — file is not valid JSON / not a JSON object: left alone
 *   'shape'      — worktree is not a JSON object: left alone
 *   'unwritable' — the write failed: nothing was changed
 */
function seedWorktreeBaseRef(targetDir, opts) {
  const dryRun = !!(opts && opts.dryRun);
  const settingsPath = path.join(targetDir, '.claude', 'settings.json');
  let settings = {};
  try {
    if (fs.existsSync(settingsPath)) settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  } catch (e) {
    // T-1070: a path that cannot be read (a directory in its place) is not "invalid JSON".
    return isFsError(e) ? { state: 'unwritable', error: e } : { state: 'invalid' };
  }
  if (!isPlainObject(settings)) return { state: 'invalid' };
  const worktree = containerOrNull(settings, 'worktree', 'object');
  if (worktree === null) return { state: 'shape' };
  if (Object.prototype.hasOwnProperty.call(worktree, 'baseRef')) return { state: 'present' };
  if (dryRun) return { state: 'added' };
  worktree.baseRef = WORKTREE_BASE_REF_VALUE;
  try {
    const dir = path.dirname(settingsPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf8');
  } catch (e) {
    return { state: 'unwritable', error: e };
  }
  return { state: 'added' };
}

const WORKTREE_BASE_REF_HINT = 'sub-agent worktrees start from the local HEAD; set "fresh" to keep the harness default';

/**
 * The worktree-base step of --update and --check as one unit (T-1037): runs
 * seedWorktreeBaseRef() and prints one line for every outcome except a real run that
 * finds the key already there (nothing is wrong and nothing changes, so it stays quiet
 * like the deny step; the --check preview says the value is kept). The added case, a
 * wrong-typed worktree, an unusable file and a failed write each print one line.
 * Returns the number of files changed (for the update counter). opts: { dryRun, log }.
 */
function runWorktreeBaseRefStep(targetDir, opts) {
  const log = (opts && opts.log) || console.log;
  const dryRun = !!(opts && opts.dryRun);
  const result = seedWorktreeBaseRef(targetDir, { dryRun });
  switch (result.state) {
    case 'added':
      if (dryRun) {
        log(`  ${YELLOW}would add${RESET}  .claude/settings.json worktree.baseRef ${DIM}("${WORKTREE_BASE_REF_VALUE}": ${WORKTREE_BASE_REF_HINT})${RESET}`);
        return 0;
      }
      log(`  ${GREEN}updated${RESET}  .claude/settings.json ${DIM}(worktree.baseRef: added "${WORKTREE_BASE_REF_VALUE}": ${WORKTREE_BASE_REF_HINT}; the file is meant to be committed)${RESET}`);
      return 1;
    case 'present':
      // Nothing is wrong and nothing changes: a real run stays quiet, as the deny step does
      // for entries already there (test-install-deny-rules pins a silent second --update);
      // the --check preview says the value is kept.
      if (dryRun) log(`  ${DIM}exists${RESET}  .claude/settings.json worktree.baseRef ${DIM}(already set — value kept)${RESET}`);
      return 0;
    case 'shape':
      log(settingsShapeSkippedLine('.claude/settings.json', 'worktree', 'a JSON object', 'worktree.baseRef was not added'));
      return 0;
    case 'unwritable':
      // T-1070: the line was already printed; the failure is now counted for the closing line and the exit status.
      if (!dryRun) settingsWriteFailures++;
      log(`  ${YELLOW}skipped${RESET}  .claude/settings.json ${DIM}(file could not be written: worktree.baseRef was not added, file left unchanged)${RESET}`);
      return 0;
    default:
      log(`  ${YELLOW}skipped${RESET}  .claude/settings.json ${DIM}(file is not a valid JSON object: worktree.baseRef was not added, file left unchanged)${RESET}`);
      return 0;
  }
}

/**
 * Usage text printed for --help / -h (T-918). Plain text, no banner, no ANSI.
 * Names the target argument and every flag main() parses.
 */
function buildInstallerUsage() {
  return [
    'Usage: node scripts/mavp-install.js [mode] [target-dir] [options]',
    '',
    'Bootstraps (or re-syncs) the Mavericks framework into a project.',
    '',
    'Arguments:',
    '  target-dir             Project directory to install into (default: the current directory)',
    '',
    'Modes (at most one; with none, a fresh install creates the missing files):',
    '  --check                Report what would be done; exit 1 if not bootstrapped. Writes nothing in every',
    '                         combination: a mode flag given with it is not performed (a notice names it).',
    '  --update               Re-sync agents, skills, rules and hooks from the framework, refresh the wrapper and',
    '                         remove the two legacy project-local operator script copies.',
    '                         Never touches BACKLOG.md, TASK_STATUS.md or PROCESS_STATE.*.',
    '  --hooks-only           Sync only the managed hooks into .claude/settings.local.json.',
    '  --strip                Destructive pre-publish cleanup; needs an interactive terminal and confirmation.',
    '',
    'Options:',
    '  --yes, -y              Accept the default answer to the fresh-install prompt (ignored by --strip).',
    '  --no-hooks             With --update, skip the hooks merge for that run.',
    '  --no-deny-rules        Switch the pkill/killall deny entries in .claude/settings.json off for this project:',
    '                         adds no entry and records pkill-killall-deny under installer_optouts in',
    '                         PROCESS_STATE.json, so later runs leave them out and print that the guard is off.',
    '                         Never deletes an entry. With --check it only reports. Works on a fresh install,',
    '                         --update and --check; --hooks-only never reads or writes the record. Not with --deny-rules.',
    '  --deny-rules           Switch the guard back on: clears the record and adds the missing entries.',
    '  --no-shared-checkout-guard',
    '                         Switch the shared-checkout guard (the managed PreToolUse entry) off for this project:',
    '                         removes the managed entry and records shared-checkout-guard under installer_optouts in',
    '                         PROCESS_STATE.json, so every later run leaves it out and prints that it is off. Works on',
    '                         a fresh install, --update, --hooks-only and --check (which only reports). Not with',
    '                         --shared-checkout-guard.',
    '  --shared-checkout-guard',
    '                         Switch the guard back on: clears the record and adds the managed entry.',
    '  --transcript-archive   Also activate the transcript-archive hook (fresh install, --update, --hooks-only).',
    '  --turn-notice          Also activate the turn-budget notice hook: SubagentStart and PostToolBatch entries',
    '                         (fresh install, --update, --hooks-only). Needs a harness that raises PostToolBatch.',
    '  --stale-source-ok      Proceed even when the framework source is behind its upstream.',
    '  --keep-artifacts       With --strip, leave the state artifacts on disk untouched.',
    '  --help, -h             Print this usage and exit 0. Writes nothing, in every mode.',
    ''
  ].join('\n');
}

async function main() {
  settingsWriteFailures = 0;
  const args = process.argv.slice(2);
  // T-918: help is the first statement of main() — before the banner and before
  // any guard (so no git fetch is started) — and it wins in every mode. Without
  // it, the first non-dash argument is the target and the fallback is
  // process.cwd(), so `--help` used to run a real bootstrap in the cwd.
  if (args.includes('--help') || args.includes('-h')) {
    console.log(buildInstallerUsage());
    process.exitCode = 0;
    return;
  }
  // T-961: --check wins over every other mode, as --help wins over all of them. This is
  // the single place the three mode flags are read from argv; with --check present they
  // are all false, so --check writes nothing in any flag combination. The modes that
  // were asked for and are not performed are named in ignoredModes for the notice below.
  const checkOnly = args.includes('--check');
  const ignoredModes = checkOnly ? ['--update', '--hooks-only', '--strip'].filter(m => args.includes(m)) : [];
  const updateOnly = !checkOnly && args.includes('--update');
  const stripMode = !checkOnly && args.includes('--strip');
  const hooksOnlyMode = !checkOnly && args.includes('--hooks-only');
  const yesFlag = args.includes('--yes') || args.includes('-y');
  const noHooksFlag = args.includes('--no-hooks');
  const noDenyRulesFlag = args.includes('--no-deny-rules');
  const denyRulesFlag = args.includes('--deny-rules');
  // T-1011: the two flags contradict each other; refuse before the banner and before
  // any write, naming both on one line.
  if (noDenyRulesFlag && denyRulesFlag) {
    console.error('--no-deny-rules and --deny-rules cannot be used together: the first switches the pkill/killall guard off, the second switches it back on; nothing was changed.');
    process.exitCode = 1;
    return;
  }
  // T-1073: the same pair for the shared-checkout guard; same refusal, same moment.
  const noSharedCheckoutGuardFlag = args.includes('--no-shared-checkout-guard');
  const sharedCheckoutGuardFlag = args.includes('--shared-checkout-guard');
  if (noSharedCheckoutGuardFlag && sharedCheckoutGuardFlag) {
    console.error('--no-shared-checkout-guard and --shared-checkout-guard cannot be used together: the first switches the shared-checkout guard off, the second switches it back on; nothing was changed.');
    process.exitCode = 1;
    return;
  }
  const transcriptArchiveFlag = args.includes('--transcript-archive');
  const turnNoticeFlag = args.includes('--turn-notice');
  const staleSourceOkFlag = args.includes('--stale-source-ok');
  const targetArg = args.find(a => !a.startsWith('-'));
  const targetDir = targetArg ? path.resolve(targetArg) : process.cwd();
  const targetScripts = path.join(targetDir, 'scripts');

  console.log(`\n${BOLD}Mavericks Bootstrap${RESET} ${DIM}v${MAVERICKS_VERSION}${RESET}`);
  console.log(`${DIM}Framework: ${FRAMEWORK_DIR}${RESET}`);
  console.log(`${DIM}Target:    ${targetScripts}${RESET}\n`);
  console.log(`${DIM}Core framework scripts (dashboard, lib, snapshot, validator) are used directly`);
  console.log(`from mavericks — not copied. Resolved as ~/.mavericks (canonical), falling back to`);
  console.log(`~/Documents/mavericks (legacy) — set MAVERICKS_HOME to override.${RESET}\n`);

  if (ignoredModes.length > 0) {
    console.log(`${YELLOW}--check writes nothing: ${ignoredModes.join(', ')} not performed; reporting status only.${RESET}\n`);
  }

  if (!fs.existsSync(targetDir)) {
    console.error(`${RED}Target directory not found: ${targetDir}${RESET}`);
    process.exitCode = 1;
    return;
  }

  // Self-install detection (T-406): is targetDir actually the mavericks framework's
  // own root (FRAMEWORK_DIR's parent)? Compared via fs.realpathSync on BOTH sides so
  // a symlinked home (e.g. ~/.mavericks -> ~/Documents/mavericks) is still caught.
  // Degrades to false (never throws) on any realpath failure.
  let selfInstall = false;
  try {
    selfInstall = fs.realpathSync(targetDir) === fs.realpathSync(path.join(FRAMEWORK_DIR, '..'));
  } catch {
    selfInstall = false;
  }
  if (selfInstall) {
    console.log(`${CYAN}self-install detected: framework files are the source here; syncing config/hooks only${RESET}\n`);
  }

  // Stale-source guard (T-444): on self-install, warn loudly if the LOCAL framework
  // source (FRAMEWORK_DIR) is older than an available sibling install resolved via
  // MAVERICKS_HOME / ~/.mavericks / ~/Documents/mavericks — the adopter-project incident
  // (re-stamped an older version while ~/.mavericks was newer). See detectStaleSourceGuard()
  // above for the full skip-condition contract. Never throws, never changes exit code.
  const staleSourceGuard = selfInstall ? detectStaleSourceGuard(path.join(FRAMEWORK_DIR, '..')) : null;
  if (staleSourceGuard) {
    console.log(`${RED}${BOLD}WARNING: stale local framework source${RESET}`);
    console.log(`${RED}  Local source:   ${FRAMEWORK_DIR} ${BOLD}v${MAVERICKS_VERSION}${RESET}`);
    console.log(`${RED}  Newer sibling:  ${staleSourceGuard.siblingDir} ${BOLD}v${staleSourceGuard.siblingVersion}${RESET}`);
    console.log(`${RED}  Re-run the installer from the newer source instead:${RESET}`);
    console.log(`${RED}    cd ${staleSourceGuard.siblingDir} && node scripts/mavp-install.js ${targetDir} --update${RESET}\n`);
  }

  // Behind-upstream guard (T-477): the resolved framework SOURCE (not the
  // target — path.join(FRAMEWORK_DIR,'..')) may itself be a git clone that is
  // behind its own upstream (e.g. an adopter's ~/.mavericks that nobody ever
  // `git pull`ed after a release). Applies regardless of self-install — this
  // is orthogonal to detectStaleSourceGuard() above. See
  // detectBehindUpstreamGuard() for the full no-op-condition contract; it
  // never throws and never hangs (hard ~4s fetch timeout).
  //
  // --strip skips this entirely (handled further below, before any guard
  // gating happens — --strip removes files, it never syncs FROM the source).
  // --check prints the warning but continues (read-only reporting mode).
  // Fresh install / --update / --hooks-only: gate — print the warning and the
  // exact remediation command, then exit 1 BEFORE any file write, unless
  // --stale-source-ok is passed (a deterministic escape hatch — identical in
  // TTY and non-TTY, never an interactive confirm).
  if (!stripMode) {
    const sourceRootForGate = path.join(FRAMEWORK_DIR, '..');
    const behindCount = detectBehindUpstreamGuard(sourceRootForGate);
    if (behindCount !== null && behindCount > 0) {
      console.log(`${RED}${BOLD}WARNING: local framework source is ${behindCount} commit(s) behind its upstream${RESET}`);
      console.log(`${RED}  Source:      ${sourceRootForGate}${RESET}`);
      console.log(`${RED}  Remediation: git -C ${sourceRootForGate} pull${RESET}\n`);
      if (checkOnly) {
        console.log(`${YELLOW}--check: continuing in read-only reporting mode despite behind-upstream source.${RESET}\n`);
      } else if (!staleSourceOkFlag) {
        console.error(`${RED}Refusing to proceed with a behind-upstream framework source.${RESET}`);
        console.error(`${RED}Pull the source first (see remediation above), or pass --stale-source-ok to override.${RESET}\n`);
        process.exitCode = 1;
        return;
      } else {
        console.log(`${YELLOW}--stale-source-ok — proceeding despite behind-upstream source.${RESET}\n`);
      }
    }
  }

  // --hooks-only (T-406): sync ONLY the managed hooks (+ their .mavp-hook-ts and
  // HANDOFF.md gitignore steps) into .claude/settings.local.json. Touches no other file — the safe, narrow
  // command for activating/refreshing hooks, and the canonical command for the
  // self-install case above.
  if (hooksOnlyMode) {
    console.log(`${BOLD}Hooks-only mode${RESET} — syncing managed hooks only\n`);
    // T-1073: --hooks-only reads the guard record (and takes both flags): it is the command that merges hooks.
    const guardHooksOnly = resolveGuardOptOut(targetDir, { noFlag: noSharedCheckoutGuardFlag, yesFlag: sharedCheckoutGuardFlag, announceUnreadable: true });
    for (const line of guardHooksOnly.lines) console.log(line);
    const hookChanges = mergeManagedHooks(targetDir, { transcriptArchive: transcriptArchiveFlag, turnNotice: turnNoticeFlag, guard: guardHooksOnly });
    if (settingsWriteFailures > 0) {
      // T-1070: never an unqualified success; the exit status follows the count.
      console.log(`\n${RED}${BOLD}✗ Hooks-only sync finished with ${settingsWriteFailureSummary()}.${RESET} ${hookChanges} change(s) made to .claude/settings.local.json.\n`);
      process.exitCode = 1;
    } else {
      console.log(`\n${GREEN}✓ Hooks-only sync complete.${RESET} ${hookChanges} change(s) made to .claude/settings.local.json.\n`);
    }
    return;
  }

  // T-946: adopter-declared tool grants. Read and validated BEFORE any write, so an
  // invalid .claude/project-agent-tools.json refuses install, --update and --check
  // with exit 1 and a byte-identical target tree. The file is only ever read here.
  // Self-install reads no grant file (the framework source IS the spec set); --strip
  // never writes specs and ignores it.
  let grantInfo = { present: false, grants: new Map(), problems: [] };
  if (!selfInstall && !stripMode) {
    grantInfo = readProjectAgentToolGrants(targetDir, path.join(FRAMEWORK_DIR, '..'));
    if (grantInfo.problems.length > 0) {
      for (const problem of grantInfo.problems) {
        console.error(`${RED}refused${RESET}  ${formatGrantProblemLine(problem)}`);
      }
      console.error(`${RED}Refusing to proceed: ${grantInfo.problems.length} problem(s) in ${PROJECT_AGENT_TOOLS_REL}. Nothing was written.${RESET}\n`);
      process.exitCode = 1;
      return;
    }
  }

  // Legacy project-local operator scripts (T-956): never installed any more; an older
  // install may have left them. Report-only here, only --update removes them.
  const legacyScripts = listLegacyProjectScripts(targetDir);

  const bashDst = readUtf8(path.join(targetScripts, BASH_FILE));
  const bashExists = bashDst !== null;

  // Print status
  const bashLabel = bashExists ? `${DIM}exists${RESET}` : `${GREEN}NEW${RESET}`;
  console.log(`  ${bashLabel}  ${BASH_FILE} ${DIM}(bash wrapper)${RESET}`);
  const linkedScripts = isScriptsEntrySymlink(targetDir);
  for (const l of legacyScripts) {
    const note = l.kind === 'directory' || l.kind === 'other'
      ? 'not a file — left alone by --update'
      : linkedScripts
        ? 'scripts/ is a symbolic link — left alone by --update'
        : 'legacy project-local copy — removed by --update';
    console.log(`  ${YELLOW}legacy${RESET}  scripts/${l.file} ${DIM}(${note})${RESET}`);
  }
  // T-998: --check previews the shared-settings deny entries; read-only (dryRun).
  // T-1011: an opted-out project prints the off line instead, and the flags are only
  // reported on, never recorded.
  if (checkOnly) {
    runDenyRulesStep(targetDir, { noDenyRules: noDenyRulesFlag, denyRules: denyRulesFlag, dryRun: true });
    // T-1037: preview the worktree base setting; read-only (dryRun).
    runWorktreeBaseRefStep(targetDir, { dryRun: true });
    // T-1072: preview the PostToolUse, SessionStart, PostCompact and transcript-archive
    // entries with the merge code --update / --hooks-only run; read-only.
    previewManagedHooks(targetDir, { transcriptArchive: transcriptArchiveFlag });
    // T-1008: preview the turn-notice entries; read-only.
    previewTurnNoticeHooks(targetDir, turnNoticeFlag);
    // T-1058: preview the shared-checkout guard entry; read-only.
    // T-1073: an opted-out project previews the removal / the off line; the flags are only reported on.
    const guardCheck = resolveGuardOptOut(targetDir, { noFlag: noSharedCheckoutGuardFlag, yesFlag: sharedCheckoutGuardFlag, dryRun: true });
    for (const line of guardCheck.lines) console.log(line);
    previewSharedCheckoutGuardHook(targetDir, guardCheck);
    // T-1060: preview the context-bundle gitignore line and the tracked-files report; read-only.
    runContextGitignoreStep(targetDir, { dryRun: true });
  }
  console.log('');

  const needsBash = !bashExists;
  const nothingToDo = !needsBash;

  if (updateOnly) {
    // --update: re-sync entire framework from mavericks, overwriting existing files
    console.log(`${BOLD}Update mode${RESET} — re-syncing framework (scripts + .claude/) from mavericks\n`);
    const CLAUDE_SOURCE = path.join(FRAMEWORK_DIR, '..', '.claude');
    const CLAUDE_TARGET = path.join(targetDir, '.claude');
    let updatedCount = 0;

    // Self-install (T-406): .claude/{agents,skills,rules} ARE the source here —
    // copying them onto themselves is a misleading no-op at best. Skip entirely.
    if (selfInstall) {
      console.log(`  ${DIM}skipped${RESET}  .claude/{${CLAUDE_DIRS.join(',')}} ${DIM}(self-install — framework files are the source)${RESET}`);
    } else {
      // Adopter-owned boundary (T-788): this loop only COPIES framework files
      // over their counterparts and never deletes anything in the destination.
      // So .claude/rules/project-*.md (adopter rules) and .claude/agents/project-*.md
      // (adopter agents, T-927) survive --update, provided the framework ships no
      // file under either prefix (agents side pinned by
      // test-install-update-preserves-project-files.js), and install/--update
      // never write or delete .claude/hooks/pre-commit.local
      // either (hooks are handled by installHook() below, not this loop).
      // --strip removes .claude/ wholesale — accepted boundary, shown in its manifest.
      for (const dir of CLAUDE_DIRS) {
        const srcDir = path.join(CLAUDE_SOURCE, dir);
        if (!fs.existsSync(srcDir)) continue;
        const dstDir = path.join(CLAUDE_TARGET, dir);

        function updateDirRecursive(src, dst, relBase) {
          if (!fs.existsSync(dst)) fs.mkdirSync(dst, { recursive: true });
          for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
            if (entry.name === '.DS_Store') continue;
            const srcPath = path.join(src, entry.name);
            const dstPath = path.join(dst, entry.name);
            const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
            const isDir = entry.isDirectory() || (entry.isSymbolicLink() && fs.statSync(srcPath).isDirectory());
            if (isDir) {
              updateDirRecursive(srcPath, dstPath, relPath);
            } else {
              const existed = fs.existsSync(dstPath);
              // T-946: a top-level shipped agent spec goes through the grant composer.
              const isAgentSpec = dir === 'agents' && !relBase && entry.name.endsWith('.md');
              const role = isAgentSpec ? entry.name.slice(0, -3) : null;
              let written = { applied: [], removed: [] };
              if (isAgentSpec) {
                written = writeAgentSpec(srcPath, dstPath, role, grantInfo, true);
                printGrantRemoved(`.claude/${dir}/${relPath}`, written.removed);
              } else {
                fs.copyFileSync(srcPath, dstPath);
              }
              const label = existed ? `${YELLOW}updated${RESET}` : `${GREEN}new${RESET}   `;
              console.log(`  ${label}  .claude/${dir}/${relPath}`);
              if (isAgentSpec) printGrantApplied(role, written.applied);
              updatedCount++;
            }
          }
        }

        updateDirRecursive(srcDir, dstDir, '');
      }
    }

    // Re-sync .claude/hooks/ (pre-commit + pre-push, T-753; prepare-commit-msg, T-971)
    const hookResults = installHook(targetDir);
    for (const hookName of HOOK_NAMES) {
      const status = hookResults[hookName];
      if (status === 'updated') {
        console.log(`  ${YELLOW}updated${RESET}  .claude/hooks/${hookName}`);
        updatedCount++;
      } else if (status === 'installed') {
        console.log(`  ${GREEN}new${RESET}     .claude/hooks/${hookName}`);
        updatedCount++;
      } else if (status === 'foreign') {
        console.log(`  ${YELLOW}kept${RESET}    ${foreignHookNotice(hookName)}`);
      }
    }

    // Re-sync the generated bash wrapper (scripts/mavp-operator) from the current
    // (flag-parity) buildBashWrapper() output — overwrites the existing wrapper,
    // same "overwrites existing" contract used for agent.js/close-session.js above.
    // This is what brings restored flags + correct validator routing (mavp-validator.js
    // with "$PROJECT_ROOT") to already-bootstrapped projects, which fresh-install-only
    // wiring never reached.
    //
    // Self-install (T-406): scripts/mavp-operator IS the canonical wrapper here — skip
    // the rewrite entirely (it would downgrade the canonical form to the adopter form).
    //
    // Content-sniff refusal guard (T-406, non-self targets): if an EXISTING wrapper is
    // already in canonical self-referential form (dispatches via
    // "$SCRIPT_DIR/mavp-operator-dashboard.js", no MAVERICKS_PROJECT_ROOT export), refuse
    // to overwrite it — this catches the installer being run from one mavericks checkout
    // against a *different* mavericks checkout's directory (not self-install by realpath,
    // but still a canonical wrapper that must not be downgraded).
    let wrapperKeptCanonical = false;
    if (selfInstall) {
      console.log(`  ${DIM}skipped${RESET}  scripts/${BASH_FILE} ${DIM}(self-install — this IS the canonical wrapper)${RESET}`);
    } else {
      const wrapperDst = path.join(targetDir, 'scripts', BASH_FILE);
      if (fs.existsSync(path.dirname(wrapperDst))) {
        const existedWrapper = fs.existsSync(wrapperDst);
        const existingWrapperContent = existedWrapper ? readUtf8(wrapperDst) : null;
        if (existedWrapper && isCanonicalSelfReferentialWrapperContent(existingWrapperContent)) {
          wrapperKeptCanonical = true;
          console.log(`  ${RED}${BOLD}WARNING:${RESET} ${RED}scripts/${BASH_FILE} is in canonical self-referential form (dispatches via $SCRIPT_DIR, no MAVERICKS_PROJECT_ROOT export) — refusing to downgrade it to the adopter form. If this directory is really meant to be an adopter project, remove the existing wrapper first.${RESET}`);
        } else {
          writeExecutableAtomicSync(wrapperDst, buildBashWrapper(path.join(FRAMEWORK_DIR, '..')));
          const label = existedWrapper ? `${YELLOW}updated${RESET}` : `${GREEN}new${RESET}   `;
          console.log(`  ${label}  scripts/${BASH_FILE} ${DIM}(bash wrapper)${RESET}`);
          updatedCount++;
        }
      }
    }

    // Remove the legacy project-local operator scripts (T-956): the wrapper above now
    // dispatches --agent and --close-session from the framework installation, and a
    // project-local .js copy dies in a type-module project. Only --update reaches this.
    // Guards, in order: self-install (the framework's own scripts ARE the source), a
    // target holding scripts/mavp-operator-lib.js (a framework source tree, never an
    // adopter), and a wrapper left in canonical form (it still dispatches them from
    // $SCRIPT_DIR). Each guard names itself in the output.
    const legacyBefore = listLegacyProjectScripts(targetDir);
    if (selfInstall) {
      console.log(`  ${DIM}skipped${RESET}  scripts/{${LEGACY_PROJECT_SCRIPTS.join(',')}} ${DIM}(self-install — framework files are the source)${RESET}`);
    } else if (isFrameworkSourceTree(targetDir)) {
      console.log(`  ${DIM}skipped${RESET}  scripts/{${LEGACY_PROJECT_SCRIPTS.join(',')}} ${DIM}(target holds scripts/mavp-operator-lib.js — a framework source tree)${RESET}`);
    } else if (wrapperKeptCanonical) {
      console.log(`  ${DIM}skipped${RESET}  scripts/{${LEGACY_PROJECT_SCRIPTS.join(',')}} ${DIM}(wrapper kept in canonical form — it still dispatches them from $SCRIPT_DIR)${RESET}`);
    } else {
      const removal = removeLegacyProjectScripts(targetDir);
      if (removal.linkedScripts) {
        // T-961: only reported when copies exist, so a clean linked scripts/ stays quiet.
        if (legacyBefore.length > 0) {
          console.log(`  ${DIM}skipped${RESET}  scripts/{${LEGACY_PROJECT_SCRIPTS.join(',')}} ${DIM}(scripts/ is a symbolic link — legacy copies left alone)${RESET}`);
        }
      } else {
        for (const file of removal.removed) {
          console.log(`  ${RED}removed${RESET}  scripts/${file} ${DIM}(legacy project-local copy — now dispatched from the framework installation)${RESET}`);
          updatedCount++;
        }
        // T-961: a failed unlink is reported, never fatal — the rest of --update runs.
        for (const f of removal.failed) {
          console.log(`  ${YELLOW}could not remove${RESET}  scripts/${f.file} ${DIM}(${f.code} — left in place)${RESET}`);
        }
        for (const l of legacyBefore) {
          if (l.kind === 'directory' || l.kind === 'other') {
            console.log(`  ${DIM}left${RESET}     scripts/${l.file} ${DIM}(not a file — left alone)${RESET}`);
          }
        }
      }
    }

    // Update mavericks_version in target project's PROCESS_STATE.json if it exists.
    // Stale-source guard (T-444): when a newer sibling source was detected above,
    // this re-stamp would silently downgrade PROCESS_STATE.json's mavericks_version
    // to the older local source's value — skip it and print a red notice instead.
    const psJsonPath = path.join(targetDir, 'PROCESS_STATE.json');
    if (fs.existsSync(psJsonPath)) {
      if (staleSourceGuard) {
        console.log(`  ${RED}skipped${RESET}  PROCESS_STATE.json version stamp (local source v${MAVERICKS_VERSION} is older than ${staleSourceGuard.siblingDir} v${staleSourceGuard.siblingVersion})`);
      } else {
        try {
          const psRaw = fs.readFileSync(psJsonPath, 'utf8');
          const ps = JSON.parse(psRaw);
          ps.mavericks_version = MAVERICKS_VERSION;
          fs.writeFileSync(psJsonPath, JSON.stringify(ps, null, 2) + '\n', 'utf8');
          console.log(`  ${GREEN}updated${RESET}  PROCESS_STATE.json ${DIM}(mavericks_version → ${MAVERICKS_VERSION})${RESET}`);
        } catch {
          // malformed JSON — skip silently
        }
      }
    }

    // Backfill reasoning settings in .claude/settings.local.json (idempotent — add only if absent)
    const settingsLocalPath = path.join(targetDir, '.claude', 'settings.local.json');
    // T-1070: with --no-hooks nothing else reads this file, so a file holding invalid JSON would be
    // skipped by both backfills without a word; say so once, with the wording of the hooks merge.
    // A project with no .claude directory yet has nothing to back-fill into: the write fails with a
    // missing-directory error, which has always been skipped here (the hooks merge below creates the
    // directory and the file), so only a failure with the directory present is a failed write.
    const claudeDirExistsForBackfill = () => fs.existsSync(path.dirname(settingsLocalPath));
    let malformedLocalReported = false;
    const reportMalformedLocalUnderNoHooks = (e) => {
      if (malformedLocalReported) return;
      malformedLocalReported = true;
      console.log(`  ${RED}${BOLD}WARNING:${RESET} ${RED}.claude/settings.local.json is malformed JSON — reasoning defaults and fallbackModel backfills skipped (${e.message})${RESET}`);
    };
    try {
      const REASONING_DEFAULTS = { effortLevel: 'high', alwaysThinkingEnabled: true };
      let settingsLocal = {};
      if (fs.existsSync(settingsLocalPath)) {
        settingsLocal = JSON.parse(fs.readFileSync(settingsLocalPath, 'utf8'));
      }
      // T-1033: a file whose top level is not an object is left byte-identical (the hooks merge reports it).
      if (!isPlainObject(settingsLocal)) throw new Error('not a settings object');
      let settingsChanged = false;
      for (const [key, value] of Object.entries(REASONING_DEFAULTS)) {
        if (!(key in settingsLocal)) {
          settingsLocal[key] = value;
          settingsChanged = true;
        }
      }
      if (settingsChanged) {
        fs.writeFileSync(settingsLocalPath, JSON.stringify(settingsLocal, null, 2) + '\n', 'utf8');
        console.log(`  ${GREEN}updated${RESET}  .claude/settings.local.json ${DIM}(reasoning defaults backfilled)${RESET}`);
        updatedCount++;
      }
    } catch (e) {
      // Malformed JSON stays as it was (the hooks merge below reports it; T-1070 also reports it
      // under --no-hooks). A failed read or write is reported and counted (T-1070).
      if (isFsError(e) && claudeDirExistsForBackfill()) reportSettingsWriteFailure('.claude/settings.local.json', 'reasoning defaults not backfilled', e);
      else if (e instanceof SyntaxError && noHooksFlag) reportMalformedLocalUnderNoHooks(e);
    }

    // Backfill fallbackModel opus safety chain in .claude/settings.local.json
    // (idempotent — add only if absent, never overwrite an existing chain)
    //
    // Migration (T-484): if the chain is present but deep-equals the exact
    // old framework-seeded default ['claude-opus-4-8'] — the installer's own
    // historical fingerprint — rewrite it to the new alias form ['opus'].
    // Any other value (different id, longer/reordered chain, already ['opus'])
    // is operator-owned and preserved byte-identical.
    const OLD_SEEDED_FALLBACK_MODEL = ['claude-opus-4-8'];
    try {
      let settingsLocal = {};
      if (fs.existsSync(settingsLocalPath)) {
        settingsLocal = JSON.parse(fs.readFileSync(settingsLocalPath, 'utf8'));
      }
      if (!isPlainObject(settingsLocal)) throw new Error('not a settings object');
      if (!('fallbackModel' in settingsLocal)) {
        settingsLocal.fallbackModel = ['opus'];
        fs.writeFileSync(settingsLocalPath, JSON.stringify(settingsLocal, null, 2) + '\n', 'utf8');
        console.log(`  ${GREEN}updated${RESET}  .claude/settings.local.json ${DIM}(fallbackModel opus safety chain backfilled)${RESET}`);
        updatedCount++;
      } else if (
        Array.isArray(settingsLocal.fallbackModel) &&
        settingsLocal.fallbackModel.length === OLD_SEEDED_FALLBACK_MODEL.length &&
        settingsLocal.fallbackModel.every((v, i) => v === OLD_SEEDED_FALLBACK_MODEL[i])
      ) {
        settingsLocal.fallbackModel = ['opus'];
        fs.writeFileSync(settingsLocalPath, JSON.stringify(settingsLocal, null, 2) + '\n', 'utf8');
        console.log(`  ${GREEN}updated${RESET}  .claude/settings.local.json ${DIM}(fallbackModel migrated: old seeded default claude-opus-4-8 → opus)${RESET}`);
        updatedCount++;
      }
    } catch (e) {
      if (isFsError(e) && claudeDirExistsForBackfill()) reportSettingsWriteFailure('.claude/settings.local.json', 'fallbackModel not backfilled', e);
      else if (e instanceof SyntaxError && noHooksFlag) reportMalformedLocalUnderNoHooks(e);
    }

    // Merge managed hooks into settings.local.json (T-404) — idempotent: replaces
    // the managed PostToolUse validator hook command (composed fresh from
    // buildPostToolUseHookCommand + the doc-sync/manifest-guard fragments, so this
    // single step also upgrades pre-T-329 validator-name references and picks up
    // fragment additions), appends it if absent, refreshes or adds the installer-shaped
    // SessionStart/PostCompact entries (T-1072), and never touches any other hook entry
    // (operator-authored hooks survive byte-identical). Skipped entirely with --no-hooks.
    // T-1073: the guard decision is resolved (and recorded) on every --update, --no-hooks included:
    // the record is the project's choice, not a hook change. Under --no-hooks the merge below is
    // skipped, so the managed entry is taken out by the next --update without it.
    const guardUpdate = resolveGuardOptOut(targetDir, { noFlag: noSharedCheckoutGuardFlag, yesFlag: sharedCheckoutGuardFlag });
    for (const line of guardUpdate.lines) console.log(line);
    if (guardUpdate.wrote) updatedCount++;
    if (noHooksFlag) {
      console.log(`  ${DIM}--no-hooks — skipping hooks merge into .claude/settings.local.json${RESET}`);
    } else {
      const hookChanges = mergeManagedHooks(targetDir, { transcriptArchive: transcriptArchiveFlag, turnNotice: turnNoticeFlag, guard: guardUpdate });
      updatedCount += hookChanges;
    }

    // T-1060: independent of --no-hooks (a gitignore line, not a hook).
    runContextGitignoreStep(targetDir);

    // Merge VS Code worktree-exclusion settings (T-577) — idempotent, additive:
    // see mergeVscodeWorktreeExclusions() above for the full contract. Independent
    // of --no-hooks (that flag scopes Claude Code hooks specifically, not editor
    // settings), so it always runs on --update.
    const vscodeChanges = mergeVscodeWorktreeExclusions(targetDir);
    updatedCount += vscodeChanges;

    // Backfill/migrate permissions.defaultMode into shared .claude/settings.json.
    // Three-way logic (T-319):
    //   (a) key absent               → seed 'bypassPermissions'
    //   (b) key === 'acceptEdits'    → migrate to 'bypassPermissions' (that was the
    //                                  T-315 framework-seeded default, not a deliberate
    //                                  user choice) and print a console migration line
    //   (c) key === anything else    → leave untouched (deliberate per-project opt-out)
    const sharedSettingsPathUpdate = path.join(targetDir, '.claude', 'settings.json');
    try {
      let sharedSettings = {};
      if (fs.existsSync(sharedSettingsPathUpdate)) {
        sharedSettings = JSON.parse(fs.readFileSync(sharedSettingsPathUpdate, 'utf8'));
      }
      // T-1033: a permissions value that is not an object is left as written and the
      // backfill skipped with one line, never replaced by an empty object. A file whose
      // top level is not an object is not rewritten either; this step stays silent for
      // it and the deny-rules step below reports it, on --update and on --check.
      if (!isPlainObject(sharedSettings)) throw new Error('not a settings object');
      if (containerOrNull(sharedSettings, 'permissions', 'object') === null) {
        console.log(settingsShapeSkippedLine('.claude/settings.json', 'permissions', 'a JSON object', 'permissions.defaultMode backfill skipped'));
      } else if (!('defaultMode' in sharedSettings.permissions)) {
        sharedSettings.permissions.defaultMode = 'bypassPermissions';
        const claudeDirShared = path.join(targetDir, '.claude');
        if (!fs.existsSync(claudeDirShared)) fs.mkdirSync(claudeDirShared, { recursive: true });
        fs.writeFileSync(sharedSettingsPathUpdate, JSON.stringify(sharedSettings, null, 2) + '\n', 'utf8');
        console.log(`  ${GREEN}updated${RESET}  .claude/settings.json ${DIM}(permissions.defaultMode backfilled → bypassPermissions)${RESET}`);
        updatedCount++;
      } else if (sharedSettings.permissions.defaultMode === 'acceptEdits') {
        sharedSettings.permissions.defaultMode = 'bypassPermissions';
        const claudeDirShared = path.join(targetDir, '.claude');
        if (!fs.existsSync(claudeDirShared)) fs.mkdirSync(claudeDirShared, { recursive: true });
        fs.writeFileSync(sharedSettingsPathUpdate, JSON.stringify(sharedSettings, null, 2) + '\n', 'utf8');
        console.log(`  ${GREEN}updated${RESET}  .claude/settings.json ${DIM}(permissions.defaultMode migrated: acceptEdits → bypassPermissions)${RESET}`);
        updatedCount++;
      }
      // else: defaultMode is some other deliberate value (e.g. 'plan', 'default',
      // 'dontAsk', already 'bypassPermissions') — leave untouched, this is the opt-out.
    } catch (e) {
      // Malformed JSON: left as it was, reported by the deny-rules and worktree steps below.
      // A failed read or write is reported and counted (T-1070).
      if (isFsError(e)) reportSettingsWriteFailure('.claude/settings.json', 'permissions.defaultMode not backfilled', e);
    }

    // Merge the pkill/killall permission deny entries into shared .claude/settings.json
    // (T-998). Additive and idempotent: see mergeSharedDenyRules(). An entry the
    // project removed by hand is added back by the next --update unless the project
    // recorded an opt-out (T-1011): --no-deny-rules records pkill-killall-deny in
    // PROCESS_STATE.json installer_optouts and --deny-rules clears it; see
    // runDenyRulesStep(). Runs after the defaultMode backfill, which is unchanged.
    updatedCount += runDenyRulesStep(targetDir, { noDenyRules: noDenyRulesFlag, denyRules: denyRulesFlag });

    // Seed worktree.baseRef = "head" into shared .claude/settings.json when the key is
    // absent (T-1037). A present value of any kind is kept; see seedWorktreeBaseRef().
    updatedCount += runWorktreeBaseRefStep(targetDir);

    // Emit deploy-ci fragment (idempotent — skip if already present)
    const fragResultUpdate = emitDeployCiFragment(targetDir);
    if (fragResultUpdate === 'added') {
      console.log(`  ${GREEN}new${RESET}     templates/deploy-ci-paths-ignore.fragment.yml ${DIM}(deploy CI skip fragment)${RESET}`);
      updatedCount++;
    }

    // Seed project-owned artifacts that are missing (T-785) — if-missing only, never
    // overwriting, and never on self-install (the canon has no docs/ARCHITECTURE.md
    // and must not receive the template).
    let seededCount = 0;
    if (!selfInstall) {
      for (const target of seedMissingArtifacts(targetDir)) {
        console.log(`  ${GREEN}new${RESET}  ${target} ${DIM}(from template)${RESET}`);
        seededCount++;
      }
    }

    if (settingsWriteFailures > 0) {
      // T-1070: never an unqualified success; the exit status follows the count.
      console.log(`\n${RED}${BOLD}✗ Update finished with ${settingsWriteFailureSummary()}.${RESET} ${updatedCount} file(s) synced from mavericks.`);
      process.exitCode = 1;
    } else {
      console.log(`\n${GREEN}✓ Update complete.${RESET} ${updatedCount} file(s) synced from mavericks.`);
    }
    if (seededCount > 0) {
      console.log(`${DIM}seeded ${seededCount} missing project artifact(s) from templates${RESET}\n`);
    } else {
      console.log(`${DIM}Artifacts (BACKLOG.md, TASK_STATUS.md, PROCESS_STATE.*) were not touched.${RESET}\n`);
    }
    // Workaround-retirement advisory (T-831): read-only, silent unless the target's
    // feedback alias has at least one item whose fix is released at or below the
    // version this update just installed.
    const retirableCount = countRetirableWorkarounds(targetDir);
    if (retirableCount > 0) {
      console.log(`workaround retirement: ${retirableCount} tagged workaround(s) now fixed in the installed version — run ./scripts/mavp-operator --migrate`);
    }
    // CLAUDE.md duplicate pointer (T-895): never on self-install; silent unless the
    // count of chars removable now is above 0. Read-only — CLAUDE.md is never edited.
    const claudeMeasurement = selfInstall ? null : measureClaudeMd(targetDir);
    const claudeDupLine = claudeMdDuplicatePointer(claudeMeasurement);
    if (claudeDupLine) {
      console.log(claudeDupLine);
    }
    // Always-loaded context size (T-902): one line on every update of a project with a
    // CLAUDE.md, formatted from the same single measurement; silent on self-install, a
    // framework source tree and a project without CLAUDE.md. Read-only.
    const layer0Line = layer0SizeLine(claudeMeasurement, targetDir);
    if (layer0Line) {
      console.log(layer0Line);
    }
    return;
  }

  if (stripMode) {
    // --strip: manifest-first, git-recoverability-aware, two-stage confirm removal
    const keepArtifacts = args.includes('--keep-artifacts');
    console.log(`${BOLD}${RED}Strip mode${RESET} — removing mavericks files from ${targetDir}\n`);
    console.log(`${YELLOW}WARNING: This is destructive. Ensure changes are committed before stripping.${RESET}\n`);
    if (yesFlag) {
      console.log(`${DIM}note: --yes has no effect in strip mode${RESET}\n`);
    }

    // Plumbing: regenerable by re-running the installer.
    const PLUMBING_PATHS = [
      path.join('scripts', 'mavp-operator'),
      path.join('scripts', 'mavp-operator-agent.js'),
      path.join('scripts', 'mavp-operator-close-session.js'),
      '.claude',
      '.mavp',
      '.mavp-hook-ts',
      'ONBOARDING.md',
    ];
    // State artifacts: irreplaceable project state.
    const STATE_PATHS = [
      'BACKLOG.md', 'TASK_STATUS.md', 'PROCESS_STATE.md',
      'PROCESS_STATE.json', 'EXECUTION_LOG.md', 'SKILL_PROPOSALS',
    ];

    const plumbingExisting = PLUMBING_PATHS.filter(rel => fs.existsSync(path.join(targetDir, rel)));
    const stateExisting = STATE_PATHS.filter(rel => fs.existsSync(path.join(targetDir, rel)));

    if (plumbingExisting.length === 0 && stateExisting.length === 0) {
      console.log(`${DIM}Nothing to remove.${RESET}\n`);
      return;
    }

    const gitAvailable = isGitWorkTree(targetDir);
    if (!gitAvailable) {
      console.log(`${RED}${BOLD}WARNING: ${targetDir} is NOT a git repository.${RESET}`);
      console.log(`${RED}${BOLD}ALL deletions listed below are irrecoverable.${RESET}\n`);
    }

    function printManifestGroup(heading, list) {
      console.log(`${BOLD}${heading}${RESET}`);
      const info = {};
      for (const rel of list) {
        const c = classifyPath(targetDir, rel, gitAvailable);
        info[rel] = c;
        const tagColor = c.irrecoverable ? RED : (c.label === 'tracked' ? GREEN : YELLOW);
        console.log(`  ${rel}  ${DIM}—${RESET} ${tagColor}${c.label}${RESET}`);
      }
      console.log('');
      return info;
    }

    const plumbingInfo = plumbingExisting.length
      ? printManifestGroup('Plumbing (regenerable via reinstall):', plumbingExisting)
      : {};

    const showStateGroup = !keepArtifacts && stateExisting.length > 0;
    const stateInfo = showStateGroup
      ? printManifestGroup('State artifacts (irreplaceable project data):', stateExisting)
      : {};

    // Non-interactive: print manifest, delete nothing, exit 1. No --force bypass in v1.
    if (!process.stdin.isTTY) {
      console.log(`${YELLOW}Non-interactive session detected (stdin is not a TTY).${RESET}`);
      console.log(`${YELLOW}Nothing has been deleted. Re-run this command interactively to confirm removal.${RESET}\n`);
      process.exitCode = 1;
      return;
    }

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

    let plumbingConfirmed = false;
    if (plumbingExisting.length > 0) {
      const answer = await prompt(rl, `Remove plumbing files/dirs listed above? [y/N]: `);
      plumbingConfirmed = answer.trim().toLowerCase() === 'y';
    }

    let stateConfirmed = false;
    if (showStateGroup) {
      const anyIrrecoverable = stateExisting.some(rel => stateInfo[rel].irrecoverable);
      if (anyIrrecoverable) {
        const answer = await prompt(
          rl,
          `${RED}Some state artifacts are NOT TRACKED — IRRECOVERABLE.${RESET} Type "delete" to confirm removing state artifacts listed above: `
        );
        stateConfirmed = answer.trim().toLowerCase() === 'delete';
      } else {
        const answer = await prompt(rl, `Remove state artifacts listed above? [y/N]: `);
        stateConfirmed = answer.trim().toLowerCase() === 'y';
      }
    }

    rl.close();

    let removedCount = 0;

    if (plumbingConfirmed) {
      for (const rel of plumbingExisting) {
        removeStripPath(targetDir, rel);
        console.log(`  ${RED}removed${RESET}  ${rel}`);
        removedCount++;
      }
    } else if (plumbingExisting.length > 0) {
      console.log(`${DIM}Plumbing group: cancelled, nothing removed.${RESET}`);
    }

    if (stateConfirmed) {
      for (const rel of stateExisting) {
        removeStripPath(targetDir, rel);
        console.log(`  ${RED}removed${RESET}  ${rel}`);
        removedCount++;
      }
    } else if (showStateGroup) {
      console.log(`${DIM}State artifacts group: cancelled, nothing removed. Files left on disk.${RESET}`);
    } else if (keepArtifacts && stateExisting.length > 0) {
      console.log(`${DIM}--keep-artifacts: state artifacts left on disk untouched.${RESET}`);
    }

    console.log(`\n${GREEN}✓ Strip complete.${RESET} ${removedCount} item(s) removed.`);
    if (!stateConfirmed && stateExisting.length > 0) {
      console.log(`${DIM}State artifacts preserved on disk: ${stateExisting.join(', ')}${RESET}`);
    }
    console.log(`${DIM}Re-run installer to restore mavericks if needed.${RESET}\n`);
    return;
  }

  if (nothingToDo) {
    console.log(`${GREEN}✓ Project already bootstrapped.${RESET}`);
    console.log(`${DIM}Operator scripts run from the mavericks installation via scripts/${BASH_FILE}; there is nothing project-local to edit.${RESET}`);
    console.log(`${DIM}To sync updated agents/skills/rules: run with --update${RESET}\n`);
    return;
  }

  if (checkOnly) {
    console.log(`${YELLOW}Project not fully bootstrapped. Run without --check to initialize.${RESET}\n`);
    process.exitCode = 1;
    return;
  }

  const filesToCreate = needsBash ? [BASH_FILE] : [];

  if (!process.stdin.isTTY) {
    console.log(`${DIM}Non-interactive session — creating ${filesToCreate.length} file(s) in ${targetScripts} (install is additive; only missing files are created).${RESET}`);
  } else if (yesFlag) {
    console.log(`${DIM}--yes — creating ${filesToCreate.length} file(s) in ${targetScripts} (install is additive; only missing files are created).${RESET}`);
  } else {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await prompt(rl, `Create ${filesToCreate.length} file(s) in ${targetScripts}? [Y/n]: `);
    rl.close();

    const normalizedAnswer = answer.trim().toLowerCase();
    if (normalizedAnswer === 'n' || normalizedAnswer === 'no') {
      console.log(`${DIM}Cancelled.${RESET}\n`);
      return;
    }
  }

  if (!fs.existsSync(targetScripts)) {
    fs.mkdirSync(targetScripts, { recursive: true });
  }

  // Write bash wrapper (skipped on self-install — T-406: the canonical wrapper here
  // IS the framework source, not a copy target; needsBash should normally be false
  // for the framework's own checkout anyway, but guard defensively).
  if (needsBash && selfInstall) {
    console.log(`  ${DIM}skipped${RESET}  ${BASH_FILE} ${DIM}(self-install — this IS the canonical wrapper)${RESET}`);
  } else if (needsBash) {
    const destPath = path.join(targetScripts, BASH_FILE);
    writeExecutableAtomicSync(destPath, buildBashWrapper(path.join(FRAMEWORK_DIR, '..')));
    console.log(`  ${GREEN}✓${RESET} ${BASH_FILE}`);
  }

  // Bootstrap project root artifacts from templates (only if missing)
  const TEMPLATES_DIR = path.join(FRAMEWORK_DIR, '..', 'templates');

  // ARTIFACT_TEMPLATES / seedMissingArtifacts are module-scope (T-785).
  let artifactsCreated = 0;
  for (const target of seedMissingArtifacts(targetDir)) {
    console.log(`  ${GREEN}✓${RESET} ${target} ${DIM}(from template)${RESET}`);
    artifactsCreated++;
  }

  // Seed ONBOARDING.md (one-time orientation, consumed and deleted by
  // session-start on first use) — only on fresh bootstrap, only if missing.
  // Gitignored so consume-and-delete never dirties the tree and the seeded
  // copy is never committed.
  const onboardingTargetPath = path.join(targetDir, 'ONBOARDING.md');
  if (!fs.existsSync(onboardingTargetPath)) {
    const onboardingSrcPath = path.join(TEMPLATES_DIR, 'ONBOARDING_TEMPLATE.md');
    const onboardingSrc = readUtf8(onboardingSrcPath);
    if (onboardingSrc) {
      fs.writeFileSync(onboardingTargetPath, onboardingSrc, 'utf8');
      console.log(`  ${GREEN}✓${RESET} ONBOARDING.md ${DIM}(from template)${RESET}`);
      artifactsCreated++;
      const onboardingGitignoreResult = ensureOnboardingGitignoreEntry(targetDir);
      if (onboardingGitignoreResult !== 'exists') {
        console.log(`  ${GREEN}✓${RESET} .gitignore ${DIM}(ONBOARDING.md ${onboardingGitignoreResult})${RESET}`);
      }
    }
  }

  // Bootstrap PROCESS_STATE.json if missing
  const jsonPath = path.join(targetDir, 'PROCESS_STATE.json');
  if (!fs.existsSync(jsonPath)) {
    const today = new Date().toISOString().slice(0, 10);
    const psTemplatePath = path.join(TEMPLATES_DIR, 'PROCESS_STATE_TEMPLATE.json');
    const psTemplateRaw = readUtf8(psTemplatePath);
    let psContent;
    if (psTemplateRaw) {
      const ps = JSON.parse(psTemplateRaw);
      ps.mavericks_version = MAVERICKS_VERSION;
      ps.last_updated = today;
      psContent = JSON.stringify(ps, null, 2) + '\n';
    } else {
      // Fallback if template file is missing
      psContent = JSON.stringify({
        initiative: 'New project',
        stage: 'execution',
        stage_owner: 'main_agent',
        wave: 1,
        wave_session: 1,
        wave_status: 'planning',
        wave_goal: null,
        wave_summary: null,
        parked_waves: [],
        active_slices: [],
        blocker: null,
        next_action: null,
        last_task_id: 0,
        last_updated: today,
        mavericks_version: MAVERICKS_VERSION,
      }, null, 2) + '\n';
    }
    fs.writeFileSync(jsonPath, psContent, 'utf8');
    console.log(`  ${GREEN}✓${RESET} PROCESS_STATE.json ${DIM}(from template)${RESET}`);
    artifactsCreated++;
  }

  // T-1011: resolve the deny-entries opt-out once PROCESS_STATE.json exists. A fresh
  // install with --no-deny-rules records pkill-killall-deny there; a project that
  // already carries the record gets no entries in a settings file created now.
  const freshDeny = resolveDenyOptOut(targetDir, { noDenyRules: noDenyRulesFlag, denyRules: denyRulesFlag });
  for (const line of freshDeny.lines) console.log(line);
  // T-1073: and the guard opt-out. A fresh seed gets no guard entry when the project declined it,
  // or when --no-shared-checkout-guard was given and could not be recorded (it applies to this seed).
  const freshGuard = resolveGuardOptOut(targetDir, { noFlag: noSharedCheckoutGuardFlag, yesFlag: sharedCheckoutGuardFlag });
  for (const line of freshGuard.lines) console.log(line);
  if (freshGuard.wrote) artifactsCreated++;

  // Bootstrap .claude/settings.json (shared, committed) if missing.
  // Machine-independent policy (e.g. permissions.defaultMode) belongs here, NOT in
  // settings.local.json — that file is personal/gitignored and holds machine-specific
  // hooks with absolute paths. A user's settings.local.json still wins as a personal
  // override per Claude Code's settings precedence, so this is a safe framework default.
  const sharedSettingsPath = path.join(targetDir, '.claude', 'settings.json');
  if (!fs.existsSync(sharedSettingsPath)) {
    const sharedSettings = { permissions: { defaultMode: 'bypassPermissions' } };
    // T-998: seed the pkill/killall deny entries too, unless the project opted out (T-1011).
    if (!freshDeny.skipEntries) sharedSettings.permissions.deny = [...DENY_RULE_ENTRIES];
    // T-1037: and the worktree base setting, so sub-agent worktrees start from the local HEAD.
    sharedSettings.worktree = { baseRef: WORKTREE_BASE_REF_VALUE };
    // T-1070: a failed write is reported and counted, and the install carries on to its closing line.
    let sharedWritten = true;
    try {
      const claudeDirShared = path.join(targetDir, '.claude');
      if (!fs.existsSync(claudeDirShared)) fs.mkdirSync(claudeDirShared, { recursive: true });
      fs.writeFileSync(sharedSettingsPath, JSON.stringify(sharedSettings, null, 2) + '\n', 'utf8');
    } catch (e) {
      sharedWritten = false;
      reportSettingsWriteFailure('.claude/settings.json', 'shared default permissions and worktree base not seeded', e);
    }
    if (sharedWritten) {
      console.log(`  ${GREEN}✓${RESET} .claude/settings.json ${DIM}(shared default: permissions.defaultMode = bypassPermissions${freshDeny.skipEntries ? '' : '; permissions.deny = pkill/killall'}; worktree.baseRef = ${WORKTREE_BASE_REF_VALUE})${RESET}`);
      artifactsCreated++;
    }
  } else {
    // T-1037: a settings file that predates this install still gets the key when absent.
    artifactsCreated += runWorktreeBaseRefStep(targetDir);
  }
  if (freshDeny.optedOut) console.log(denyOffLine(targetDir));
  if (freshGuard.offLine) console.log(freshGuard.offLine);

  // Bootstrap .claude/settings.local.json if missing
  const settingsPath = path.join(targetDir, '.claude', 'settings.local.json');
  if (!fs.existsSync(settingsPath)) {
    const claudeDir = path.join(targetDir, '.claude');
    const settings = {
      effortLevel: 'high',
      alwaysThinkingEnabled: true,
      fallbackModel: ['opus'],
      hooks: {
        SessionStart: [{
          hooks: [{
            type: 'command',
            command: buildSessionHookCommand('SessionStart', targetDir),
          }],
        }],
        PostCompact: [{
          hooks: [{
            type: 'command',
            command: buildSessionHookCommand('PostCompact', targetDir),
          }],
        }],
        PostToolUse: [{
          matcher: 'Edit|Write',
          hooks: [{
            type: 'command',
            command: composePostToolUseHookCommand(targetDir),
          }],
        }],
      },
    };
    // --transcript-archive (T-422, opt-in, default off): wire the transcript-archive
    // sweep hook in at seed time. Fresh install has no existing hooks to merge, so
    // this is added directly rather than via mergeManagedHooks().
    if (transcriptArchiveFlag) {
      settings.hooks.SessionStart.push({
        hooks: [{ type: 'command', command: buildTranscriptArchiveHookCommand(targetDir) }],
      });
    }
    // --turn-notice (T-1008, opt-in, default off): the two turn-notice entries at seed time.
    if (turnNoticeFlag) mergeTurnNoticeEntries(settings, targetDir, true, false);
    // T-1058: the shared-checkout guard, on by default.
    if (freshGuard.mode === 'merge') settings.hooks.PreToolUse = mergeSharedCheckoutGuardEntries([], targetDir, false).list;
    // T-1070: a failed write is reported and counted, and the install carries on to its closing line.
    let localWritten = true;
    try {
      if (!fs.existsSync(claudeDir)) fs.mkdirSync(claudeDir, { recursive: true });
      fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf8');
    } catch (e) {
      localWritten = false;
      reportSettingsWriteFailure('.claude/settings.local.json', 'hooks and reasoning defaults not seeded', e);
    }
    if (localWritten) {
      console.log(`  ${GREEN}✓${RESET} .claude/settings.local.json ${DIM}(hooks: SessionStart, PostCompact, PostToolUse [hardened: file-filter + debounce + auto-sync]${freshGuard.mode === 'merge' ? ', PreToolUse [shared-checkout guard]' : ''}; fallbackModel: opus)${RESET}`);
      artifactsCreated++;
    }

    const gitignoreResult = ensureHookDebounceGitignoreEntry(targetDir);
    if (gitignoreResult !== 'exists') {
      console.log(`  ${GREEN}✓${RESET} .gitignore ${DIM}(.mavp-hook-ts debounce file ${gitignoreResult})${RESET}`);
    }

    if (turnNoticeFlag) {
      if (localWritten) console.log(`  ${GREEN}✓${RESET} .claude/settings.local.json ${DIM}(hooks.SubagentStart + hooks.PostToolBatch: turn-notice hook — --turn-notice)${RESET}`);
      const turnNoticeGitignoreFresh = ensureGitignoreEntry(targetDir, TURN_NOTICE_LOG_ENTRY);
      if (turnNoticeGitignoreFresh !== 'exists') {
        console.log(`  ${GREEN}✓${RESET} .gitignore ${DIM}(${TURN_NOTICE_LOG_ENTRY} turn-notice log ${turnNoticeGitignoreFresh})${RESET}`);
      }
    }

    if (transcriptArchiveFlag) {
      if (localWritten) console.log(`  ${GREEN}✓${RESET} .claude/settings.local.json ${DIM}(hooks.SessionStart: transcript-archive sweep hook — --transcript-archive)${RESET}`);
      const transcriptGitignoreResult = ensureGitignoreEntry(targetDir, '.mavp/transcripts/');
      if (transcriptGitignoreResult !== 'exists') {
        console.log(`  ${GREEN}✓${RESET} .gitignore ${DIM}(.mavp/transcripts/ archive dir ${transcriptGitignoreResult})${RESET}`);
      }
    }
  } else if (!fs.statSync(settingsPath).isFile()) {
    // T-1070: an existing path that is not a file (a directory in its place) is never opened by
    // this install, so the settings it should hold were not written; say so instead of staying silent.
    reportSettingsWriteFailure('.claude/settings.local.json', 'hooks and reasoning defaults not seeded', new Error('the path exists and is not a file'));
  }

  // T-809: HANDOFF.md gitignore entry on fresh install — outside the settings-missing
  // block above so it is ensured even when settings.local.json already existed.
  {
    const handoffGitignoreFresh = ensureGitignoreEntry(targetDir, 'HANDOFF.md');
    if (handoffGitignoreFresh !== 'exists') {
      console.log(`  ${GREEN}✓${RESET} .gitignore ${DIM}(HANDOFF.md single-use handoff file ${handoffGitignoreFresh})${RESET}`);
    }
  }

  // T-1060: the context-bundle folder is gitignored; tracked bundle files are reported, never untracked.
  runContextGitignoreStep(targetDir);

  // Merge VS Code worktree-exclusion settings (T-577) — unconditional on fresh
  // install (unlike the settings.local.json block above, not gated behind "only
  // if missing"): additive/idempotent, so it's safe to run whether or not
  // .vscode/settings.json already exists. See mergeVscodeWorktreeExclusions().
  const vscodeChangesFresh = mergeVscodeWorktreeExclusions(targetDir);
  if (vscodeChangesFresh > 0) artifactsCreated += vscodeChangesFresh;

  // Append mavericks patterns to .npmignore and .dockerignore
  for (const ignoreFile of ['.npmignore', '.dockerignore']) {
    const ignorePath = path.join(targetDir, ignoreFile);
    const result = appendIgnorePatterns(ignorePath, ignoreFile);
    if (result === 'added') {
      console.log(`  ${GREEN}✓${RESET} ${ignoreFile} ${DIM}(mavericks patterns appended)${RESET}`);
      artifactsCreated++;
    }
  }

  // Emit deploy-ci fragment (idempotent — skip if already present)
  const fragResult = emitDeployCiFragment(targetDir);
  if (fragResult === 'added') {
    console.log(`  ${GREEN}✓${RESET} templates/deploy-ci-paths-ignore.fragment.yml ${DIM}(deploy CI skip fragment)${RESET}`);
    artifactsCreated++;
  }

  // Bootstrap .claude/ agents, skills, and rules (only if missing)
  const CLAUDE_SOURCE = path.join(FRAMEWORK_DIR, '..', '.claude');
  const CLAUDE_TARGET = path.join(targetDir, '.claude');

  for (const dir of CLAUDE_DIRS) {
    const srcDir = path.join(CLAUDE_SOURCE, dir);
    if (!fs.existsSync(srcDir)) continue;

    const dstDir = path.join(CLAUDE_TARGET, dir);

    function copyDirRecursive(src, dst, relBase) {
      if (!fs.existsSync(dst)) fs.mkdirSync(dst, { recursive: true });
      for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        if (entry.name === '.DS_Store') continue;
        const srcPath = path.join(src, entry.name);
        const dstPath = path.join(dst, entry.name);
        const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
        const isDir = entry.isDirectory() || (entry.isSymbolicLink() && fs.statSync(srcPath).isDirectory());
        if (isDir) {
          copyDirRecursive(srcPath, dstPath, relPath);
        } else {
          if (!fs.existsSync(dstPath)) {
            // T-946: a top-level shipped agent spec goes through the grant composer.
            const isAgentSpec = dir === 'agents' && !relBase && entry.name.endsWith('.md');
            const role = isAgentSpec ? entry.name.slice(0, -3) : null;
            let applied = [];
            if (isAgentSpec) {
              applied = writeAgentSpec(srcPath, dstPath, role, grantInfo, false).applied;
            } else {
              fs.copyFileSync(srcPath, dstPath);
            }
            console.log(`  ${GREEN}✓${RESET} .claude/${dir}/${relPath} ${DIM}(from mavericks)${RESET}`);
            if (isAgentSpec) printGrantApplied(role, applied);
          }
        }
      }
    }

    copyDirRecursive(srcDir, dstDir, '');
  }

  // Install the hooks in HOOK_NAMES into .claude/hooks/ and configure git (T-753, T-971)
  const hookResults = installHook(targetDir);
  let anyHookInstalled = false;
  for (const hookName of HOOK_NAMES) {
    if (hookResults[hookName] === 'installed') {
      const label = hookName === 'pre-push' ? 'pre-push hook — refuses pushes from a linked worktree'
        : hookName === 'prepare-commit-msg' ? 'prepare-commit-msg hook — refuses a raw pick of linked-worktree work'
        : 'pre-commit hook';
      console.log(`  ${GREEN}✓${RESET} .claude/hooks/${hookName} ${DIM}(${label})${RESET}`);
      anyHookInstalled = true;
    } else if (hookResults[hookName] === 'foreign') {
      console.log(`  ${YELLOW}kept${RESET}    ${foreignHookNotice(hookName)}`);
    }
  }
  if (anyHookInstalled) {
    console.log(`  ${GREEN}✓${RESET} git config core.hooksPath .claude/hooks/`);
  }

  if (settingsWriteFailures > 0) {
    // T-1070: never an unqualified success; the exit status follows the count and the next steps wait for the fix.
    console.log(`\n${RED}${BOLD}✗ Mavericks install finished with ${settingsWriteFailureSummary()}.${RESET}`);
    console.log(`${DIM}Fix the path named above, then re-run with --update to write the missing settings.${RESET}\n`);
    process.exitCode = 1;
    return;
  }
  console.log(`\n${GREEN}✓ Mavericks is installed in this project.${RESET}\n`);
  console.log(`${BOLD}Next steps:${RESET}`);
  console.log(`1. Restart your editor (Claude Code or VS Code) so it picks up the new setup.`);
  console.log(`2. Type ${BOLD}/session-start${RESET} to begin. Your agent takes it from there.\n`);
}

if (require.main === module) {
  main().catch(err => {
    console.error(`${RED}install failed: ${err.message}${RESET}`);
    process.exitCode = 1;
  });
}

// Additive-only exports (T-441): let other scripts (e.g.
// mavp-operator-check-sync.js) reuse the pure hook-identity/composition
// helpers without spawning a subprocess. Guarded by the require.main check
// above — requiring this file never runs main() or touches the filesystem.
module.exports = {
  composePostToolUseHookCommand,
  isManagedPostToolUseCommand,
  isLegacySeededValidateHookCommand,
  mergeVscodeWorktreeExclusions,
  VSCODE_WORKTREES_EXCLUDE_PATTERN,
  VSCODE_WORKTREES_WATCHER_EXCLUDE_PATTERN,
  buildBashWrapper,
  DENY_RULE_ENTRIES,
  DENY_OPTOUT_ID,
  mergeSharedDenyRules,
  readInstallerOptouts,
  resolveDenyOptOut,
  runDenyRulesStep,
  GUARD_OPTOUT_ID,
  writeInstallerOptout,
  resolveGuardOptOut,
  removeSharedCheckoutGuardEntries,
  seedWorktreeBaseRef,
  runWorktreeBaseRefStep,
  WORKTREE_BASE_REF_VALUE,
  SHARED_CHECKOUT_GUARD_SENTINEL,
  buildSharedCheckoutGuardHookCommand,
  isManagedSharedCheckoutGuardCommand,
  mergeSharedCheckoutGuardEntries,
  // T-1072: the remaining managed hook builders and the session-hook identity/merge helpers.
  shellSingleQuote,
  buildTranscriptArchiveHookCommand,
  isManagedTranscriptArchiveCommand,
  buildTurnNoticeHookCommand,
  isManagedTurnNoticeCommand,
  buildSessionHookCommand,
  isInstallerSessionHookCommand,
  mergeSessionHookEntries,
};
