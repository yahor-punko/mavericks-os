#!/usr/bin/env node

/**
 * mavp-operator-set-status.js
 *
 * Atomically update the Status field for one or more tasks in both BACKLOG.md
 * and TASK_STATUS.md, then run the MavP validator once.
 *
 * Usage:
 *   ./scripts/mavp-operator --set-status T-NNN <status>
 *   ./scripts/mavp-operator --set-status T-NNN,T-MMM,T-PPP <status>
 *   ./scripts/mavp-operator --set-status T-NNN merged --commit <hash>
 *   ./scripts/mavp-operator --set-status T-NNN merged --commit <hash> --branch <name>
 *
 * Examples:
 *   ./scripts/mavp-operator --set-status T-124 in_progress
 *   ./scripts/mavp-operator --set-status T-098,T-099,T-100 merged
 *   ./scripts/mavp-operator --set-status T-098 merged --commit abc1234
 *   ./scripts/mavp-operator --set-status T-098 merged --commit abc1234 --branch develop
 *
 * Task IDs not found in either artifact produce a warning but do not cause
 * failure.
 *
 * Exit code (T-976, exitCodeAfterWrite() in mavp-operator-lib.js): once the
 * write has happened the command exits 0 when the validator reports healthy or
 * drifting (the drifting report is still printed) and exits 2 when the
 * validator reports repair required. Exit 1 is only a refusal or usage error,
 * with nothing written.
 *
 * --commit <hash>   When present, merges "commit: <hash> branch: <branch>" into
 *                   the Evidence field of each updated task in TASK_STATUS.md —
 *                   other evidence text (e.g. QA notes) is preserved. The FIRST
 *                   hash-shaped commit declaration (T-975: the key followed by
 *                   7-40 hex characters, the validator's own grammar) is
 *                   replaced in place (a later one is left alone); with none
 *                   present the pair is appended, and when the key is followed
 *                   by other text that text is kept and one line says so.
 *                   A replacement to a different commit prints one line naming
 *                   the task, the old and the new hash (and, when the field
 *                   holds several fragments, that only the first was rewritten).
 *                   The command writes the working tree only; it never stages
 *                   or commits. Accepts "HEAD" (resolved to the current repo's
 *                   short hash) or a hex string matching /^[0-9a-f]{7,40}$/;
 *                   anything else is rejected before any git subprocess runs.
 *                   A format-valid hash not reachable from --branch prints a
 *                   non-blocking warning naming the hash and branch — the
 *                   write still proceeds. Degrades silently (no warning, no
 *                   crash) when git is unavailable.
 * Keep rule (T-1056): in the replace path of --commit only, when the target
 *                   status is qa_passed or a terminal status (merged,
 *                   runtime_verified, deployed_dev, deployed_prod), the Evidence
 *                   holds a hash-shaped commit C and the task's own block holds at
 *                   least one verified_at hash (read through the validator's
 *                   getUxEvidenceText(): Evidence text or a ux list item, T-1076),
 *                   C is covered by a verified hash and the new hash N is
 *                   not, the command keeps C, writes no commit pair for that
 *                   task, still writes the status and prints one line naming
 *                   the task, C, N, the verified hash and the two remedies.
 *                   "Covered" is the validator's own containment test
 *                   (isCommitCoveredByVerified() in mavp-operator-lib.js): equal,
 *                   ancestor, or trees differing only in live-state files. Every
 *                   other case writes N as before.
 * --replace-commit  Force the replacement the keep rule would skip. Valid only
 *                   together with --commit; without it the command exits 1 with
 *                   a usage line before any file is read or written.
 * --branch <name>   Branch name to record alongside the commit, and to check
 *                   reachability against. Defaults to "main".
 * --from <status>   When present, acts as a precondition guard: each task is only
 *                   updated if its current Status equals <status>. Tasks that do
 *                   not match are warned and skipped. Enables atomic transitions
 *                   (e.g. dev_done → ready_for_qa) without running the validator
 *                   on any intermediate state.
 * --needs-fix-rounds <N>   When present, N must match /^\d+$/ — an invalid or
 *                   missing value exits 1 with a usage line before any file is
 *                   read or written. Applies to every updated task on ANY target
 *                   status (not only merged): the Evidence field ends up with
 *                   exactly one "needs_fix_rounds: N" token, replacing an
 *                   existing digit-valued token in place (never appending a
 *                   second one) or inserting when absent. This is the sanctioned
 *                   channel for recording a task's TRUE needs_fix_rounds count —
 *                   replacing the auto-stamped 0 in place, rather than hand-
 *                   appending a second needs_fix_rounds: token (which trips the
 *                   validator's conflicting_needs_fix_rounds check). When
 *                   omitted, behavior is byte-identical to before this flag
 *                   existed: needs_fix_rounds: 0 is still auto-stamped only on
 *                   a merged transition, and only when no digit-valued
 *                   needs_fix_rounds: token exists anywhere in the Evidence
 *                   field as the validator reads it (T-923: the inline value
 *                   plus every following line up to the next top-level bold
 *                   field bullet or heading). A token that sits only in a
 *                   top-level Notes field does not suppress the stamp; one
 *                   line then names the Notes value and this flag.
 *
 * Merged-evidence refusal (T-945): a run that moves a task from OUTSIDE the
 * merged class (merged, runtime_verified, deployed_dev, deployed_prod) INTO it
 * is refused when the resulting Evidence would fail the validator's
 * merged-evidence check -- exit 1, one line per offender naming the task, its
 * verification type and the accepted field(s) in the validator's wording, and
 * ZERO writes to BACKLOG.md and TASK_STATUS.md (the validator is not run). The
 * order to follow: commit the work first, then re-run with --commit <hash>.
 * Not refused: the same move with --commit; with no flag when Evidence already
 * holds a commit field, a valid infra field, or (artifact type) an artifact
 * line; a task already inside the merged class (a further move or
 * --needs-fix-rounds -- the validator's exit 2 is reported as before); a task
 * skipped by --from. In a batch every offender is listed and nothing is written.
 *
 * Reopen refusal (T-1111, findStrandedReopenRefusal(), also called by
 * --update-status): a move is refused when the target status is open, the
 * task's current status in BACKLOG.md is closed, and its BACKLOG.md block lies
 * outside the Active Wave section or its TASK_STATUS.md entry lies outside the
 * Active tasks section. A closed status is one in ARCHIVABLE_TERMINAL_STATUSES
 * or TERMINAL_SKIP_STATUSES, an open status any other. The current status is
 * read by the leading word of the field in lower case, and the line names that
 * word. A section whose heading holds the word parked counts as active. Exit 1,
 * one line per task naming the --rescope-task command, ZERO writes, the
 * validator not run. In a batch one such task refuses the whole run; a task
 * skipped by --from is not counted.
 *
 * Reminder (T-923): when a run moves a task into qa_passed, merged,
 * deployed_dev or deployed_prod, the command prints after the status lines
 * every open BACKLOG task (not terminal, deprecated or deferred) whose
 * Acceptance criteria contain the moved id as a whole id — with its id,
 * status, title and each citing sentence — plus the moved task's own Prod
 * prerequisites value when present. Read-only; never changes the exit code.
 *
 * Evidence persistence (T-779): --commit and --needs-fix-rounds persist on a
 * task already at the target status (reported as "Evidence updated, status
 * unchanged"); a task skipped by --from receives no evidence write; the
 * implicit needs_fix_rounds: 0 auto-stamp still requires a real transition.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  resolveCommitHash,
  mergeCommitEvidenceDetailed,
  printRepoIdentityHeader,
  guardMutatingRoot,
  locateTaskBlock,
  extractBlockField,
  setBlockField,
  readTaskField,
  updateTaskField,
  findAnnotatedFieldVariant,
  handleHelpFlag,
  readEvidenceNeedsFixRoundsValues,
  readNotesNeedsFixRoundsValues,
  replaceEvidenceNeedsFixRounds,
  findOpenTasksCitingId,
  findMergedEvidenceOffender,
  formatMergedEvidenceRefusal,
  runValidatorCommand,
  reportValidatorAfterWrite,
  findVerifiedEvidenceCommitToKeep,
  ARCHIVABLE_TERMINAL_STATUSES,
  TERMINAL_SKIP_STATUSES,
  safeText,
} = require('./mavp-operator-lib.js');
const { TERMINAL_TASK_STATUSES, extractVerifiedAtHashes, getUxEvidenceText } = require('./mavp-validator.js');

const ROOT = process.env.MAVERICKS_PROJECT_ROOT || path.resolve(__dirname, '..');
const BACKLOG_MD = path.join(ROOT, 'BACKLOG.md');
const TASK_STATUS_MD = path.join(ROOT, 'TASK_STATUS.md');

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';
const CYAN = '\x1b[36m';

const VALID_STATUSES = [
  'planned',
  'in_progress',
  'dev_done',
  'ux_review',
  'ux_needs_fix',
  'ux_passed',
  'security_review',
  'security_needs_fix',
  'security_passed',
  'ready_for_qa',
  'qa_in_progress',
  'qa_passed',
  'needs_fix',
  'merged',
  'runtime_verified',
  'deployed_dev',
  'deployed_prod',
  'deferred',
  'deprecated',
];

function readUtf8(p) {
  return fs.readFileSync(p, 'utf8');
}

function writeUtf8(p, content) {
  fs.writeFileSync(p, content, 'utf8');
}

/**
 * Check whether a task ID exists as a heading in a markdown file.
 */
function taskExistsInFile(markdown, taskId) {
  const escaped = taskId.replace('-', '\\-');
  return new RegExp(`^###\\s+${escaped}\\s+—`, 'm').test(markdown);
}

/**
 * Read the current Status field value for a SPECIFIC task's own block,
 * bounded by locateTaskBlock() (T-608 — replaces a family of lazy-but-
 * unbounded `[\s\S]*?` matchers that did not stop at the next `### T-` or
 * `## ` heading and so could read a neighboring block's Status when the
 * target block lacked one). Returns null when the task is absent, its
 * heading is duplicated, or the Status field itself is not present in its
 * own block — never a value read from any other block.
 *
 * @param {string} markdown
 * @param {string} taskId
 * @returns {string|null}
 */
function readCurrentStatus(markdown, taskId) {
  const result = readTaskField(markdown, taskId, 'Status');
  return result.ok ? result.value : null;
}

/**
 * Update the Status field for a SPECIFIC task's own block, bounded by
 * locateTaskBlock() via updateTaskField() (T-608). Returns the input
 * markdown unchanged when the task is absent or its heading is duplicated —
 * it never falls through to writing into a later block.
 *
 * @param {string} markdown
 * @param {string} taskId
 * @param {string} newStatus
 * @returns {string}
 */
function updateTaskStatusField(markdown, taskId, newStatus) {
  const result = updateTaskField(markdown, taskId, 'Status', newStatus);
  return result.ok ? result.updated : markdown;
}

/**
 * Read the current Evidence field text for a SPECIFIC task's own block,
 * bounded by locateTaskBlock() (T-608). Returns '' when the task is absent,
 * its heading is duplicated, the field is not present, or the field holds
 * only a placeholder ("—" / "-") — extractBlockField() (via readTaskField())
 * normalizes a placeholder to null on read, which is the deliberate decision
 * for this call site: a placeholder is never real prior evidence text, so
 * treating it as "no prior evidence" for the merge below loses nothing (see
 * mergeCommitEvidence() at the call site, which appends/replaces onto
 * whatever this returns).
 *
 * @param {string} markdown
 * @param {string} taskId
 * @returns {string}
 */
function readCurrentEvidence(markdown, taskId) {
  const result = readTaskField(markdown, taskId, 'Evidence');
  return result.ok && result.value ? result.value : '';
}

/**
 * (T-1076) The text the keep rule reads verified_at tokens from: the validator's
 * getUxEvidenceText() applied to the task's own block, located by
 * locateTaskBlock() (a neighbouring block is never read). Returns '' when the
 * task is absent, its heading is duplicated, or the block holds no such text.
 *
 * @param {string} markdown
 * @param {string} taskId
 * @returns {string}
 */
function readVerifiedTokenText(markdown, taskId) {
  const loc = locateTaskBlock(markdown, taskId);
  if (loc.count !== 1) return '';
  return getUxEvidenceText(loc.rawBlock) || '';
}

/**
 * Update the Evidence field for a SPECIFIC task's own block in
 * TASK_STATUS.md, bounded by locateTaskBlock() via updateTaskField()
 * (T-608). INSERTS the field (right after the heading) when the target
 * block does not yet have an Evidence line, rather than failing or writing
 * into a different block — this is what closes the archived-block
 * falsification defect: a target block with no Evidence line now gets one
 * inserted directly, instead of the write silently landing on the next
 * block downstream that happened to have the field. Returns the input
 * markdown unchanged when the task is absent or its heading is duplicated.
 *
 * @param {string} markdown
 * @param {string} taskId
 * @param {string} evidence
 * @returns {string}
 */
function updateTaskEvidence(markdown, taskId, evidence) {
  const result = updateTaskField(markdown, taskId, 'Evidence', evidence);
  return result.ok ? result.updated : markdown;
}

/**
 * Append "needs_fix_rounds: 0" to the Evidence field for a SPECIFIC task's
 * own block in TASK_STATUS.md, but only if the field's whole extent — the
 * inline value plus every following line up to the next top-level bold field
 * bullet or heading, as the validator reads it (T-923) — holds no digit-valued
 * "needs_fix_rounds:" token (T-608 — bounded by locateTaskBlock(), the same
 * fix as the four functions above). Returns the input markdown unchanged when
 * the task is absent, its heading is duplicated, or such a token is already
 * present anywhere in the extent.
 *
 * @param {string} markdown
 * @param {string} taskId
 * @returns {string}
 */
function appendNeedsFixRoundsIfMissing(markdown, taskId) {
  const loc = locateTaskBlock(markdown, taskId);
  if (loc.count !== 1) return markdown;
  const currentEvidence = extractBlockField(loc.rawBlock, 'Evidence') || '';
  if (readEvidenceNeedsFixRoundsValues(loc.rawBlock).length > 0) return markdown;
  const mergedEvidence = currentEvidence
    ? `${currentEvidence} needs_fix_rounds: 0`
    : 'needs_fix_rounds: 0';
  const updatedBlock = setBlockField(loc.rawBlock, 'Evidence', mergedEvidence);
  return markdown.slice(0, loc.startIndex) + updatedBlock + markdown.slice(loc.endIndex);
}

/**
 * Write an EXPLICIT "needs_fix_rounds: N" value into the Evidence field for
 * a SPECIFIC task's own block in TASK_STATUS.md (T-774), bounded by
 * locateTaskBlock() (same T-608 pattern as the sibling functions above).
 *
 * Unlike appendNeedsFixRoundsIfMissing() (which only ever INSERTS the
 * stamped 0 and never touches an existing value), this REPLACES an existing
 * digit-valued "needs_fix_rounds:" token in place — collapsing the field to
 * exactly one occurrence — or inserts one when the field is absent. This is
 * the sanctioned channel for the Main Agent to record a task's true
 * needs_fix_rounds count without hand-appending a second token (which trips
 * the validator's conflicting_needs_fix_rounds check, T-558).
 *
 * The token is looked for over the whole Evidence extent (T-923: the inline
 * value and every following sub-bullet line, the extent the validator reads),
 * so a count kept in a sub-bullet is replaced there rather than shadowed by a
 * second token appended to the inline line.
 *
 * Only the FIRST "needs_fix_rounds:" occurrence is replaced (non-global
 * regex) — a block that already carries 2+ conflicting occurrences is an
 * existing corruption outside this function's contract; collapsing that is
 * the validator finding's own remediation, not this call's job.
 *
 * @param {string} markdown
 * @param {string} taskId
 * @param {string} value  already-validated /^\d+$/ digit string
 * @returns {{updated: string, changed: boolean}}
 */
function applyNeedsFixRounds(markdown, taskId, value) {
  const loc = locateTaskBlock(markdown, taskId);
  if (loc.count !== 1) return { updated: markdown, changed: false };
  const inPlace = replaceEvidenceNeedsFixRounds(loc.rawBlock, value);
  let updatedBlock;
  if (inPlace.replaced) {
    updatedBlock = inPlace.block;
  } else {
    const currentEvidence = extractBlockField(loc.rawBlock, 'Evidence') || '';
    const mergedEvidence = currentEvidence
      ? `${currentEvidence} needs_fix_rounds: ${value}`
      : `needs_fix_rounds: ${value}`;
    updatedBlock = setBlockField(loc.rawBlock, 'Evidence', mergedEvidence);
  }
  const updated = markdown.slice(0, loc.startIndex) + updatedBlock + markdown.slice(loc.endIndex);
  return { updated, changed: true };
}

// T-1111: the two sections a reopened task is looked for in, with the
// validator's own patterns, and its pattern for a parked section.
const ACTIVE_WAVE_HEADING = /^##\s+Active Wave/i;
const ACTIVE_TASKS_HEADING = /^##\s+Active tasks\s*$/;
const PARKED_HEADING = /parked/i;

function isClosedStatus(status) {
  return ARCHIVABLE_TERMINAL_STATUSES.has(status) || TERMINAL_SKIP_STATUSES.has(status);
}

/**
 * The heading of the "## " section that holds taskId's block, when that section
 * is neither the active one nor a parked one. null otherwise, and when the file
 * does not hold exactly one block for the task.
 *
 * @param {string} markdown
 * @param {string} taskId
 * @param {RegExp} activeHeading
 * @returns {string|null}
 */
function inactiveSectionHeading(markdown, taskId, activeHeading) {
  const loc = locateTaskBlock(markdown, taskId);
  if (loc.count !== 1) return null;
  const headings = markdown.slice(0, loc.startIndex).match(/^##[ \t].*$/gm);
  const heading = headings ? headings[headings.length - 1].trimEnd() : '(no section heading)';
  return activeHeading.test(heading) || PARKED_HEADING.test(heading) ? null : heading;
}

/**
 * T-1111: the one decision whether a status move would reopen a task where
 * nobody sees it. Shared by --set-status and --update-status; pure.
 *
 * @param {string} backlogMarkdown - BACKLOG.md as read
 * @param {string} taskStatusMarkdown - TASK_STATUS.md as read
 * @param {string} taskId
 * @param {string} targetStatus
 * @returns {string|null} the refusal line, or null when the move is not refused
 */
function findStrandedReopenRefusal(backlogMarkdown, taskStatusMarkdown, taskId, targetStatus) {
  if (isClosedStatus(targetStatus)) return null;
  // The leading word in lower case, as --set-criterion reads a status, so
  // "Deferred" and "deferred (until wave 3)" are closed too.
  const currentStatus = String(readCurrentStatus(backlogMarkdown, taskId) || '').split(/\s+/)[0].toLowerCase();
  if (!isClosedStatus(currentStatus)) return null;
  const outside = [
    ['BACKLOG.md', inactiveSectionHeading(backlogMarkdown, taskId, ACTIVE_WAVE_HEADING)],
    ['TASK_STATUS.md', inactiveSectionHeading(taskStatusMarkdown, taskId, ACTIVE_TASKS_HEADING)],
  ].filter(([, heading]) => heading !== null);
  if (outside.length === 0) return null;
  const where = outside.map(([file, heading]) => `"${safeText(heading)}" in ${file}`).join(' and ');
  return `REFUSED: ${taskId} is ${currentStatus} and sits under ${where}, outside the active sections; nothing was written. Reopen it with: ./scripts/mavp-operator --rescope-task ${taskId} --status ${targetStatus}`;
}

// T-923: target statuses whose move prints the open-task criteria reminder.
const REMINDER_STATUSES = new Set(['qa_passed', 'merged', 'deployed_dev', 'deployed_prod']);

/**
 * Print, for each moved task, the moved task's own Prod prerequisites value
 * (when present) and every open BACKLOG task whose Acceptance criteria cite
 * the moved id (id, status, title and each citing sentence). Prints nothing
 * when neither exists. Read-only: writes no file (T-923).
 */
function printCriteriaReminder(backlogMarkdown, movedIds, targetStatus) {
  const lines = [];
  for (const movedId of movedIds) {
    const loc = locateTaskBlock(backlogMarkdown, movedId);
    const prereq = loc.count === 1 ? extractBlockField(loc.rawBlock, 'Prod prerequisites') : null;
    const citing = findOpenTasksCitingId(backlogMarkdown, movedId);
    if (!prereq && citing.length === 0) continue;
    lines.push(`${CYAN}Reminder — ${movedId} moved to ${targetStatus}:${RESET}`);
    if (prereq) lines.push(`  ${movedId} Prod prerequisites: ${prereq}`);
    for (const t of citing) {
      lines.push(`  ${t.taskId} (${t.status}) — ${t.title}`);
      for (const sentence of t.sentences) lines.push(`    ${sentence}`);
    }
  }
  if (lines.length > 0) {
    console.log('');
    for (const line of lines) console.log(line);
  }
}

function printUsage() {
  console.error(
    `${BOLD}Usage:${RESET} ./scripts/mavp-operator --set-status T-NNN[,T-MMM,...] <status> [--commit <hash> [--replace-commit]] [--branch <name>] [--from <status>] [--needs-fix-rounds <N>]`
  );
  console.error(`${DIM}  --replace-commit  Only with --commit: replace a verified Evidence commit instead of keeping it (the keep rule applies on qa_passed and terminal targets)${RESET}`);
  console.error(`${DIM}  --from <status>  Precondition guard: skip tasks not currently at <status>${RESET}`);
  console.error(`${DIM}  --needs-fix-rounds <N>  N must match /^\\d+$/ — replaces an existing needs_fix_rounds: value in place, or inserts it, on any target status${RESET}`);
  console.error(`${DIM}  Entering merged/runtime_verified/deployed_dev/deployed_prod without a commit:, infra: (or artifact: on artifact tasks) Evidence field is refused with zero writes: commit first, then re-run with --commit <hash>${RESET}`);
  console.error(`${DIM}  Reopening a closed task (merged class, deferred, deprecated) that sits outside the active sections is refused with zero writes: use --rescope-task T-NNN --status <status>${RESET}`);
  console.error(`${DIM}Valid statuses: ${VALID_STATUSES.join(', ')}${RESET}`);
}

const SET_STATUS_USAGE = [
  'Usage: ./scripts/mavp-operator --set-status T-NNN[,T-MMM,...] <status> [--commit <hash|HEAD> [--replace-commit]] [--branch <name>] [--from <status>] [--needs-fix-rounds <N>]',
  '',
  'With --commit on a qa_passed or terminal target, an Evidence commit that a verified_at hash covers is kept when the new hash is not covered (one line names both remedies); --replace-commit forces the replacement and needs --commit.',
  'Batch-updates status for one or more tasks in BACKLOG.md and TASK_STATUS.md.',
  'A move into merged, runtime_verified, deployed_dev or deployed_prod whose resulting Evidence lacks the field the validator requires is refused (exit 1, zero writes): commit the work first, then re-run with --commit <hash>.',
  'A move from a closed status (merged class, deferred, deprecated) to any other one is refused (exit 1, zero writes) when the task\'s block is outside the Active Wave section or its entry is outside the Active tasks section (a parked section counts as active): use --rescope-task T-NNN --status <status>.',
  '--help prints this text and exits 0 before reading or writing anything.',
];

function main() {
  // T-917: help first, before the identity header's read of PROCESS_STATE.json.
  if (handleHelpFlag(SET_STATUS_USAGE)) return;

  const argv = process.argv.slice(2);

  // Extract named flags (--commit, --branch, --from, --needs-fix-rounds) before
  // reading positional args. This preserves the existing positional contract:
  // argv[0]=IDs, argv[1]=status.
  let commitHash = null;
  let branchName = 'main';
  let fromStatus = null;
  let needsFixRoundsFlagSeen = false;
  let needsFixRoundsRaw = null;
  let replaceCommit = false;
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--commit' && i + 1 < argv.length) {
      commitHash = argv[++i];
    } else if (argv[i] === '--branch' && i + 1 < argv.length) {
      branchName = argv[++i];
    } else if (argv[i] === '--from' && i + 1 < argv.length) {
      fromStatus = argv[++i];
    } else if (argv[i] === '--replace-commit') {
      replaceCommit = true;
    } else if (argv[i] === '--needs-fix-rounds') {
      needsFixRoundsFlagSeen = true;
      if (i + 1 < argv.length) {
        needsFixRoundsRaw = argv[++i];
      }
    } else {
      positional.push(argv[i]);
    }
  }

  // --replace-commit is meaningful only with --commit (T-1056): refuse before
  // any file is read or written, the identity header's read of PROCESS_STATE.json
  // included.
  if (replaceCommit && !commitHash) {
    console.error(`${RED}Error: --replace-commit requires --commit <hash>.${RESET}`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  printRepoIdentityHeader(ROOT, { mutating: true });

  const rootGuard = guardMutatingRoot(ROOT, '--set-status');
  if (rootGuard.blocked) {
    process.exitCode = 1;
    return;
  }

  // Validate --needs-fix-rounds before any file is read or written: a
  // missing or non-/^\d+$/ value exits 1 with a usage line immediately.
  let needsFixRounds = null;
  if (needsFixRoundsFlagSeen) {
    if (needsFixRoundsRaw === null || !/^\d+$/.test(needsFixRoundsRaw)) {
      console.error(
        `${RED}Error: --needs-fix-rounds requires a non-negative integer value, got ${JSON.stringify(needsFixRoundsRaw)}.${RESET}`
      );
      printUsage();
      process.exitCode = 1;
      return;
    }
    needsFixRounds = needsFixRoundsRaw;
  }

  const args = positional;
  const rawIds = args[0];
  const newStatus = args[1];

  // Validate argument count
  if (!rawIds || !newStatus) {
    console.error(`${RED}Error: both task ID list and status are required.${RESET}`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  // Validate status
  if (!VALID_STATUSES.includes(newStatus)) {
    console.error(`${RED}Error: unknown status "${newStatus}".${RESET}`);
    console.error(`${DIM}Valid statuses: ${VALID_STATUSES.join(', ')}${RESET}`);
    process.exitCode = 1;
    return;
  }

  // Resolve/validate --commit before touching any artifact file. Non-hex,
  // non-"HEAD" input is rejected here without invoking any git subprocess.
  // "HEAD" is resolved to the current repo's short hash. A format-valid hash
  // that is not reachable from --branch produces a non-blocking warning
  // (printed later, once, after task IDs are known) — the write still proceeds.
  let commitWarning = null;
  if (commitHash) {
    const resolved = resolveCommitHash(ROOT, commitHash, branchName);
    if (!resolved.ok) {
      console.error(`${RED}Error: ${resolved.error}${RESET}`);
      process.exitCode = 1;
      return;
    }
    commitHash = resolved.hash;
    commitWarning = resolved.warning;
  }

  // Parse and normalise task IDs (accept t-113 or T-113, comma-separated)
  const rawList = rawIds.split(',').map((s) => s.trim()).filter(Boolean);
  const normalisedIds = [];
  for (const raw of rawList) {
    const upper = raw.toUpperCase();
    if (!/^T-\d+$/.test(upper)) {
      console.error(
        `${RED}Error: invalid task ID format "${raw}" — expected T-NNN (e.g. T-113).${RESET}`
      );
      process.exitCode = 1;
      return;
    }
    normalisedIds.push(upper);
  }

  if (normalisedIds.length === 0) {
    console.error(`${RED}Error: no valid task IDs provided.${RESET}`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  // Verify artifact files exist
  if (!fs.existsSync(BACKLOG_MD)) {
    console.error(`${RED}Error: BACKLOG.md not found at ${BACKLOG_MD}${RESET}`);
    process.exitCode = 1;
    return;
  }
  if (!fs.existsSync(TASK_STATUS_MD)) {
    console.error(`${RED}Error: TASK_STATUS.md not found at ${TASK_STATUS_MD}${RESET}`);
    process.exitCode = 1;
    return;
  }

  let backlog = readUtf8(BACKLOG_MD);
  let taskStatus = readUtf8(TASK_STATUS_MD);

  // The status --from compares: BACKLOG.md's when it has one, else
  // TASK_STATUS.md's, each read from the task's own block (T-608).
  const currentStatusOf = (taskId) => readCurrentStatus(backlog, taskId) || readCurrentStatus(taskStatus, taskId);

  // Reopen refusal (T-1111): refuse the ENTIRE run, with zero writes, when it
  // would reopen any task outside the active sections. A task --from skips keeps
  // its status and is not counted.
  const reopenRefusals = [...new Set(normalisedIds)]
    .filter((taskId) => fromStatus === null || currentStatusOf(taskId) === fromStatus)
    .map((taskId) => findStrandedReopenRefusal(backlog, taskStatus, taskId, newStatus))
    .filter(Boolean);
  if (reopenRefusals.length > 0) {
    for (const line of reopenRefusals) console.error(`${RED}${line}${RESET}`);
    process.exitCode = 1;
    return;
  }

  // Writer refusal (T-745, widened by T-778): refuse the ENTIRE run — write
  // nothing — whenever this run would write Evidence AND any target task's
  // TASK_STATUS.md block carries a top-level, non-indented annotated Evidence
  // key (e.g. "- **Evidence (2026-09-20, QA):**") with NO canonical
  // "- **Evidence:**" field anywhere in the block. Without this refusal, the
  // Evidence writers below would silently INSERT a brand-new canonical
  // Evidence field next to the annotated one (setBlockField()'s insert-if-
  // missing behavior), forking a second field the task now carries forever.
  // Every Evidence-writing path of this command is covered: --commit
  // (updateTaskEvidence), --needs-fix-rounds (applyNeedsFixRounds), and a
  // target status of `merged` with neither flag (appendNeedsFixRoundsIfMissing
  // auto-stamp). This check runs against the file as read (before any
  // mutation in this run), so a batch that fails here has made zero writes.
  const runWritesEvidence =
    Boolean(commitHash) || needsFixRounds !== null || newStatus === 'merged';
  if (runWritesEvidence) {
    for (const taskId of normalisedIds) {
      const loc = locateTaskBlock(taskStatus, taskId);
      if (loc.count !== 1) continue;
      const variant = findAnnotatedFieldVariant(loc.rawBlock, 'Evidence');
      if (variant && !variant.canonicalExists) {
        console.error(
          `${RED}Error: ${taskId} has a top-level \`- **${variant.key}:**\` field but no canonical - **Evidence:** field — refusing to write.${RESET}`
        );
        console.error(
          `${DIM}Create a - **Evidence:** field first (none exists on this task), then demote \`- **${variant.key}:**\` to an indented sub-bullet under it, before re-running --set-status (this run would write Evidence: --commit, --needs-fix-rounds, or a merged target).${RESET}`
        );
        process.exitCode = 1;
        return;
      }
    }
  }

  const backlogAsRead = backlog;
  const taskStatusAsRead = taskStatus;
  const updated = [];
  const evidenceOnly = [];
  const skipped = [];
  const stampedZeroIds = [];
  // T-923: one line per stamped task whose true count sits only in Notes.
  const notesCountNotes = [];
  // T-908: one entry per task whose existing commit fragment was rewritten to a
  // different commit — surfaced in the summary below so the swap is never silent.
  const replacedCommits = [];
  const keptCommitTexts = [];
  // T-1056: tasks whose verified Evidence commit was kept, and tasks that got N.
  const keptVerifiedCommits = [];
  const commitWrittenIds = [];

  for (const taskId of normalisedIds) {
    const inBacklog = taskExistsInFile(backlog, taskId);
    const inTaskStatus = taskExistsInFile(taskStatus, taskId);

    if (!inBacklog && !inTaskStatus) {
      console.warn(
        `${YELLOW}Warning: ${taskId} not found in BACKLOG.md or TASK_STATUS.md — skipped.${RESET}`
      );
      skipped.push(taskId);
      continue;
    }

    // --from precondition guard: check current status before mutating.
    // Read by currentStatusOf(): BACKLOG.md when available, else TASK_STATUS.md.
    // Both reads are bounded to taskId's OWN block via readCurrentStatus()
    // (readTaskField() under the hood) — when the target block has no
    // Status line (or the task/heading itself can't be resolved), the read
    // returns null rather than silently falling through to whatever a later
    // block in the same file happens to contain (T-608). A null read can
    // never equal a real fromStatus string, so it always falls into the
    // warn+skip branch below, whose message renders as an explicit
    // "currently \"unknown\"" — never a neighbor's status masquerading as a
    // match.
    if (fromStatus !== null) {
      const currentStatus = currentStatusOf(taskId);
      if (currentStatus !== fromStatus) {
        console.warn(
          `${YELLOW}Warning: ${taskId} is currently "${currentStatus || 'unknown'}", not "${fromStatus}" — skipped (--from guard).${RESET}`
        );
        skipped.push(taskId);
        continue;
      }
    }

    let backlogChanged = false;
    let taskStatusChanged = false;
    // Snapshot of TASK_STATUS.md before THIS task's mutations: lets the
    // classification below tell "Evidence changed, Status unchanged" apart
    // from "nothing changed" (T-779).
    const taskStatusBeforeTask = taskStatus;

    if (inBacklog) {
      const result = updateTaskStatusField(backlog, taskId, newStatus);
      if (result !== backlog) {
        backlog = result;
        backlogChanged = true;
      }
    }

    if (inTaskStatus) {
      const result = updateTaskStatusField(taskStatus, taskId, newStatus);
      if (result !== taskStatus) {
        taskStatus = result;
        taskStatusChanged = true;
      }
    }

    // True only when this run genuinely moved the task's Status (T-779). The
    // implicit needs_fix_rounds: 0 auto-stamp below is bound to this — a task
    // already at the target status never receives it.
    const statusChanged = backlogChanged || taskStatusChanged;

    if (inTaskStatus) {
      // Write evidence atomically alongside status when --commit is provided.
      // Merges into existing evidence text (e.g. prior QA notes) rather than
      // clobbering it — see mergeCommitEvidence(). Persists on a task already
      // at the target status too (T-779): an explicit evidence flag is its own
      // write, independent of a Status change. (A --from-skipped task never
      // reaches this point — the guard above `continue`s first.)
      if (commitHash && inTaskStatus) {
        const currentEvidence = readCurrentEvidence(taskStatus, taskId);
        // T-1056 keep rule: a verified Evidence commit survives a --commit that
        // names an uncovered later commit, unless --replace-commit forces it.
        // T-1076: the verified_at tokens are read through the validator's own
        // getUxEvidenceText() on this task's own block (locateTaskBlock()), so a
        // token written in a `- **ux:**` list item counts here exactly as it does
        // in the validator's evidence_not_on_final_commit check.
        const keep =
          !replaceCommit && (newStatus === 'qa_passed' || TERMINAL_TASK_STATUSES.has(newStatus))
            ? findVerifiedEvidenceCommitToKeep({
                root: ROOT,
                evidence: currentEvidence,
                newHash: commitHash,
                verifiedTokens: extractVerifiedAtHashes(readVerifiedTokenText(taskStatus, taskId)),
              })
            : null;
        if (keep) {
          keptVerifiedCommits.push({ taskId, ...keep });
        } else {
          const merge = mergeCommitEvidenceDetailed(currentEvidence, commitHash, branchName);
          taskStatus = updateTaskEvidence(taskStatus, taskId, merge.evidence);
          commitWrittenIds.push(taskId);
          if (merge.replaced) {
            replacedCommits.push({ taskId, ...merge.replaced });
          }
          // T-975: the key was followed by text that is not a hash-shaped token,
          // so it was kept verbatim and the new pair appended — say so once.
          if (merge.kept) {
            keptCommitTexts.push(taskId);
          }
        }
      }
      // --needs-fix-rounds (T-774): when supplied, write the EXPLICIT value
      // into every targeted task's Evidence field, on ANY target status — this
      // takes priority over (and entirely replaces) the merged-only
      // auto-stamp-0 fallback below, so a single task never receives both.
      // When omitted, behavior is byte-identical to before this flag existed:
      // needs_fix_rounds: 0 is auto-inserted only on a merged transition
      // (statusChanged, T-779), only when the field is absent.
      if (needsFixRounds !== null && inTaskStatus) {
        const result = applyNeedsFixRounds(taskStatus, taskId, needsFixRounds);
        if (result.changed) {
          taskStatus = result.updated;
        }
      } else if (newStatus === 'merged' && inTaskStatus && statusChanged) {
        const before = taskStatus;
        taskStatus = appendNeedsFixRoundsIfMissing(taskStatus, taskId);
        if (taskStatus !== before) {
          stampedZeroIds.push(taskId);
          // T-923: a count held only in the top-level Notes field is outside the
          // Evidence extent, so the 0 is stamped beside it — name it, once.
          const stampedLoc = locateTaskBlock(taskStatus, taskId);
          const notesValues = stampedLoc.count === 1 ? readNotesNeedsFixRoundsValues(stampedLoc.rawBlock) : [];
          if (notesValues.length > 0) {
            notesCountNotes.push(
              `${taskId}: the Notes field holds needs_fix_rounds: ${notesValues.join(', ')}, but Evidence was stamped needs_fix_rounds: 0 — run --set-status ${taskId} ${newStatus} --needs-fix-rounds <N> to record the true count in Evidence`
            );
          }
        }
      }
    }

    if (statusChanged) {
      updated.push(taskId);
    } else if (taskStatus !== taskStatusBeforeTask) {
      // Status already at target, but an explicit evidence flag changed the
      // Evidence text (T-779).
      evidenceOnly.push(taskId);
    } else {
      // Task exists but Status field was already set to newStatus (or unmatched)
      // and no evidence text changed.
      console.log(
        `${YELLOW}${taskId} — found but Status field not changed (may already be "${newStatus}")${RESET}`
      );
      skipped.push(taskId);
    }
  }

  // Merged-evidence refusal (T-945): refuse the ENTIRE run, with zero writes,
  // when it moves any task from outside the merged class into it and the
  // resulting TASK_STATUS.md Evidence would fail the validator's
  // merged-evidence check. The decision is the validator's own function
  // (findMergedEvidenceOffender -> evidenceSatisfiesMergedCheck), evaluated on
  // the in-memory result, so --commit, an existing commit field, a valid infra
  // field and (artifact type) an artifact line all pass exactly as the
  // validator would pass them. A task skipped by --from keeps its status, so
  // it can never be an offender; a task already inside the merged class is not
  // refused (the validator reports it as before).
  const mergedEvidenceOffenders = [];
  for (const taskId of normalisedIds) {
    const offender = findMergedEvidenceOffender(taskStatusAsRead, taskStatus, taskId);
    if (offender) mergedEvidenceOffenders.push({ taskId, verdict: offender });
  }
  if (mergedEvidenceOffenders.length > 0) {
    for (const { taskId, verdict } of mergedEvidenceOffenders) {
      console.error(`${RED}${formatMergedEvidenceRefusal(taskId, newStatus, verdict, 'set-status')}${RESET}`);
    }
    process.exitCode = 1;
    return;
  }

  // Write files when either artifact differs from its as-read content (T-779 —
  // replaces the `updated.length > 0` guard, which hid evidence-only writes).
  if (backlog !== backlogAsRead || taskStatus !== taskStatusAsRead) {
    writeUtf8(BACKLOG_MD, backlog);
    writeUtf8(TASK_STATUS_MD, taskStatus);
  }

  // Print summary
  console.log('');
  if (updated.length > 0) {
    console.log(
      `${GREEN}Updated (${updated.length}): ${updated.join(', ')} → ${CYAN}${newStatus}${RESET}`
    );
  }
  if (evidenceOnly.length > 0) {
    console.log(
      `${GREEN}Evidence updated, status unchanged (${evidenceOnly.length}): ${evidenceOnly.join(', ')}${RESET}`
    );
  }
  if (updated.length > 0 || evidenceOnly.length > 0) {
    if (commitHash && commitWrittenIds.length > 0) {
      console.log(
        `${GREEN}Evidence written: commit: ${commitHash} branch: ${branchName}${RESET}`
      );
    }
    for (const r of replacedCommits) {
      const multi =
        r.fragmentCount > 1
          ? ` — the Evidence field holds ${r.fragmentCount} commit fragments; only the first was rewritten`
          : '';
      console.log(
        `${YELLOW}Evidence commit replaced: ${r.taskId} ${r.oldHash} replaced by ${commitHash}${multi}${RESET}`
      );
    }
    for (const keptId of keptCommitTexts) {
      console.log(
        `${YELLOW}Evidence commit text kept: ${keptId} the existing commit text is not a commit hash, so it was kept and the new commit/branch pair was appended${RESET}`
      );
    }
    if (commitWarning && commitWrittenIds.length > 0) {
      console.warn(`${YELLOW}Warning: ${commitWarning}${RESET}`);
    }
    if (needsFixRounds !== null) {
      console.log(
        `${GREEN}Evidence written: needs_fix_rounds: ${needsFixRounds}${RESET}`
      );
    } else if (stampedZeroIds.length > 0) {
      console.log(
        `${GREEN}Evidence: needs_fix_rounds: 0 added where absent${RESET}`
      );
    }
    for (const line of notesCountNotes) {
      console.log(`${YELLOW}${line}${RESET}`);
    }
  }
  // T-1056: one line per task whose verified Evidence commit was kept.
  for (const k of keptVerifiedCommits) {
    console.log(
      `${YELLOW}Evidence commit kept: ${k.taskId} keeps ${k.keptHash} (covered by verified_at: ${k.verifiedToken}); ${commitHash} was not written because it is not covered — to record a deploy-commit runner pass, note it by hand as deploy_verified_at (free text the validator does not read), or force the replacement with --replace-commit${RESET}`
    );
  }
  if (skipped.length > 0) {
    console.log(`${YELLOW}Skipped (${skipped.length}): ${skipped.join(', ')}${RESET}`);
  }

  // T-923: pre-step reminder — printed after the status lines, never writes a
  // file and never moves the exit code.
  if (REMINDER_STATUSES.has(newStatus) && updated.length > 0) {
    printCriteriaReminder(backlog, updated, newStatus);
  }

  // Run validator once (T-1046: the verdict comes from the shared runner)
  console.log('');
  process.exitCode = reportValidatorAfterWrite(runValidatorCommand({ root: ROOT }), { green: GREEN, yellow: YELLOW, red: RED, reset: RESET });
}

module.exports = { findStrandedReopenRefusal };

if (require.main === module) {
  main();
}
