#!/usr/bin/env node

/**
 * mavp-operator-rescope-task.js
 *
 * Atomically re-scope (or un-defer) an existing task: moves its block between
 * BACKLOG.md sections (## Deferred Tasks <-> ## Active Wave), updates
 * Status/Owner role/title, and keeps TASK_STATUS.md's sectioning symmetric —
 * ensuring a matching "## Active tasks" entry when activating, and moving an
 * existing entry OUT of "## Active tasks" into "## Deferred tasks" when
 * deferring — then runs the MavP validator exactly once.
 *
 * Usage:
 *   ./scripts/mavp-operator --rescope-task T-NNN [--status <s>] [--owner <role>] [--title "..."]
 *
 * Examples:
 *   ./scripts/mavp-operator --rescope-task T-089 --status in_progress --owner developer
 *   ./scripts/mavp-operator --rescope-task T-124 --status deferred
 *   ./scripts/mavp-operator --rescope-task T-124 --title "New title text"
 *
 * Behavior:
 *   - --status deferred moves the task block INTO "## Deferred Tasks" in
 *     BACKLOG.md (creating the section on demand if the project has none),
 *     and — when the task has a TASK_STATUS.md entry inside "## Active
 *     tasks" — relocates that entry byte-for-byte into TASK_STATUS.md's
 *     "## Deferred tasks" section (also created on demand; note the
 *     deliberate lower-case "tasks", matching the section the close-session
 *     terminal-status sweep writes to). Hand-edited Evidence/Notes are
 *     preserved verbatim — nothing is regenerated from a skeleton.
 *   - --status <anything else> moves the task block INTO "## Active Wave" in
 *     BACKLOG.md, and ensures a corresponding entry exists in TASK_STATUS.md
 *     "## Active tasks" (creating one if the task had none — e.g. a
 *     previously-deferred task with no mirrored TASK_STATUS entry;
 *     relocating an existing one back out of whatever section it sits in,
 *     which closes the round trip with the deferral case above).
 *   - When --status is omitted, the task's current section is preserved and
 *     only --owner / --title are applied in place.
 *   - The task ID is never reassigned. Duplicate or missing IDs in
 *     BACKLOG.md are a fail-fast error (non-zero exit) before any file is
 *     written.
 *
 *   - A --status in the merged class (merged, runtime_verified, deployed_dev,
 *     deployed_prod) is refused (exit 1, one line per refusal, no file written)
 *     when the TASK_STATUS.md entry the run would leave behind lacks the
 *     Evidence field the validator requires for the task's verification type,
 *     including an entry this run would create at that status (T-949). Not
 *     refused: Evidence already holding the field, an entry already inside the
 *     merged class, any target outside the class, --owner / --title alone.
 *     Supply the field with --set-status <T> <status> --commit <hash>.
 *
 * The validator runs exactly once, at the end, after both files are written.
 * Exit code (T-976, exitCodeAfterWrite() in mavp-operator-lib.js): after the
 * write the command exits 0 when the validator reports healthy or drifting (the
 * drifting report is still printed) and 2 when it reports repair required;
 * exit 1 is only a refusal or usage error, with nothing written.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const ROOT = process.env.MAVERICKS_PROJECT_ROOT || path.resolve(__dirname, '..');
const BACKLOG_MD = path.join(ROOT, 'BACKLOG.md');
const TASK_STATUS_MD = path.join(ROOT, 'TASK_STATUS.md');
const VALIDATOR = path.join(__dirname, 'mavp-validator.js');

const {
  insertIntoActiveWave,
  insertIntoActiveTasks,
  moveTaskBlockToSection,
  DEFERRED_TASK_STATUS_HEADING,
  writeContextBundle,
  printRepoIdentityHeader,
  guardMutatingRoot,
  locateTaskBlock,
  setBlockField,
  extractBlockField,
  buildTaskStatusEntry,
  handleHelpFlag,
  findMergedEvidenceOffender,
  formatMergedEvidenceRefusal,
  exitCodeAfterWrite,
} = require('./mavp-operator-lib.js');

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

const DEFERRED_SECTION_HEADING = '## Deferred Tasks';
const DEFERRED_SECTION_BLURB =
  'Tasks preserved for future waves. Not in the active validator set. Re-activate by moving to the current Active Wave section.';

// T-576: TASK_STATUS.md destination for a `deprecated` task's mirrored entry
// — matches the T-573 close-session sweep's deprecated destination exactly,
// so a permanently-retired task always lands in the same place regardless of
// which path (sweep or --rescope-task) put it there.
const RECENTLY_COMPLETED_HEADING = '## Recently completed tasks';

function readUtf8(p) {
  return fs.readFileSync(p, 'utf8');
}

function writeUtf8(p, content) {
  fs.writeFileSync(p, content, 'utf8');
}

function printUsage() {
  console.error(
    `${BOLD}Usage:${RESET} ./scripts/mavp-operator --rescope-task T-NNN [--status <s>] [--owner <role>] [--title "..."]`
  );
  console.error('');
  console.error('At least one of --status / --owner / --title must be provided.');
  console.error(`${DIM}Valid statuses: ${VALID_STATUSES.join(', ')}${RESET}`);
}

/** Rewrite the title portion of a `### T-NNN — <title>` heading line. */
function setBlockTitle(block, newTitle) {
  const headingRe = /^(###\s+T-\d+\s+—\s+).*$/m;
  return block.replace(headingRe, (_m, prefix) => `${prefix}${newTitle.trim()}`);
}

/**
 * Insert an entry into the "## Deferred Tasks" section of a markdown
 * document, creating the section on demand (appended at end of file) when
 * the project has none. Mirrors insertIntoActiveWave's placement logic.
 */
function insertIntoDeferredSection(markdown, entry) {
  const headingMatch = markdown.match(new RegExp(`\\n${DEFERRED_SECTION_HEADING}[^\\n]*`));
  if (!headingMatch) {
    const header = `\n${DEFERRED_SECTION_HEADING}\n\n${DEFERRED_SECTION_BLURB}\n`;
    return markdown.trimEnd() + '\n' + header + entry;
  }

  const sectionStart = markdown.indexOf(headingMatch[0]);
  const afterHeaderStart = sectionStart + headingMatch[0].length;
  const restOfFile = markdown.slice(afterHeaderStart);

  const nextSectionMatch = restOfFile.match(/\n(?=## )/);
  if (nextSectionMatch && nextSectionMatch.index !== undefined) {
    const insertAt = afterHeaderStart + nextSectionMatch.index;
    return markdown.slice(0, insertAt) + '\n' + entry + markdown.slice(insertAt);
  }

  return markdown.trimEnd() + '\n' + entry;
}

/**
 * Compute the character-offset bounds of a named "## <heading>" section in a
 * TASK_STATUS.md-shaped document (T-544, generalized for T-576). Mirrors
 * insertIntoActiveTasks()'s own section-boundary logic in
 * mavp-operator-lib.js (terminated by the next "## " heading, or end of
 * file) so presence-inside-the-section can be checked against the exact
 * same boundary insertIntoActiveTasks() itself would insert into — keeping
 * "is this entry already where it belongs" and "where would a new entry go"
 * in agreement. If either drifts, update the other.
 *
 * Returns null when the document has no heading matching `headingText`.
 *
 * @param {string} markdown - Content of TASK_STATUS.md
 * @param {string} headingText - exact heading line, e.g. "## Active tasks"
 * @returns {{headerEnd: number, end: number}|null}
 */
function namedSectionRange(markdown, headingText) {
  const escaped = headingText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headingMatch = markdown.match(new RegExp(`\\n${escaped}[^\\n]*`));
  if (!headingMatch) return null;

  const sectionStart = markdown.indexOf(headingMatch[0]);
  const headerEnd = sectionStart + headingMatch[0].length;
  const restOfFile = markdown.slice(headerEnd);
  const nextSectionMatch = restOfFile.match(/\n(?=## )/);
  const end = nextSectionMatch && nextSectionMatch.index !== undefined
    ? headerEnd + nextSectionMatch.index
    : markdown.length;

  return { headerEnd, end };
}

/** Convenience wrapper for the "## Active tasks" section (kept for readability at call sites). */
function activeTasksSectionRange(markdown) {
  return namedSectionRange(markdown, '## Active tasks');
}

function runValidatorOnce() {
  console.log('');
  let validatorExitCode = 0;
  try {
    const output = execSync(`node "${VALIDATOR}" "${ROOT}"`, {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    if (output && output.trim()) {
      console.log(output.trim());
    }
    console.log(`${GREEN}Validator: healthy (exit 0)${RESET}`);
  } catch (err) {
    validatorExitCode = err.status || 2;
    const stdout = (err.stdout || '').trim();
    const stderr = (err.stderr || '').trim();
    const combined = [stdout, stderr].filter(Boolean).join('\n');
    if (combined) {
      console.log(combined);
    }
    if (validatorExitCode === 1) {
      console.log(`${YELLOW}Validator: drifting (exit 1) — review warnings above${RESET}`);
    } else {
      console.error(
        `${RED}Validator: repair required (exit ${validatorExitCode}) — fix artifacts before proceeding${RESET}`
      );
    }
  }
  return validatorExitCode;
}

const RESCOPE_TASK_USAGE = [
  'Usage: ./scripts/mavp-operator --rescope-task T-NNN [--status <s>] [--owner <role>] [--title "..."]',
  '',
  'Atomically re-scopes or un-defers a task (moves it between Deferred Tasks and Active Wave).',
  'At least one of --status / --owner / --title is required.',
  'A --status in the merged class (merged, runtime_verified, deployed_dev, deployed_prod) is refused,',
  'with no file written, when the resulting TASK_STATUS.md Evidence lacks the field the validator requires;',
  'supply it with --set-status T-NNN <status> --commit <hash>.',
  '--help prints this text and exits 0 before reading or writing anything.',
];

function main() {
  // T-917: help first, before the identity header's read of PROCESS_STATE.json.
  if (handleHelpFlag(RESCOPE_TASK_USAGE)) return;

  printRepoIdentityHeader(ROOT, { mutating: true });

  const rootGuard = guardMutatingRoot(ROOT, '--rescope-task');
  if (rootGuard.blocked) {
    process.exitCode = 1;
    return;
  }

  const argv = process.argv.slice(2);

  let taskId = null;
  let newStatus = null;
  let newOwner = null;
  let newTitle = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--status' && i + 1 < argv.length) {
      newStatus = argv[++i];
    } else if (arg === '--owner' && i + 1 < argv.length) {
      newOwner = argv[++i];
    } else if (arg === '--title' && i + 1 < argv.length) {
      newTitle = argv[++i];
    } else if (!taskId && !arg.startsWith('--')) {
      taskId = arg;
    }
  }

  if (!taskId) {
    console.error(`${RED}Error: task ID is required.${RESET}`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  taskId = taskId.toUpperCase();
  if (!/^T-\d+$/.test(taskId)) {
    console.error(`${RED}Error: invalid task ID format "${taskId}" — expected T-NNN (e.g. T-124).${RESET}`);
    process.exitCode = 1;
    return;
  }

  if (!newStatus && !newOwner && !newTitle) {
    console.error(`${RED}Error: at least one of --status / --owner / --title must be provided.${RESET}`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  if (newStatus && !VALID_STATUSES.includes(newStatus)) {
    console.error(`${RED}Error: unknown status "${newStatus}".${RESET}`);
    console.error(`${DIM}Valid statuses: ${VALID_STATUSES.join(', ')}${RESET}`);
    process.exitCode = 1;
    return;
  }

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

  // --- Locate + fail fast on duplicate/missing ID in BACKLOG.md ---
  const backlogLoc = locateTaskBlock(backlog, taskId);
  if (backlogLoc.count === 0) {
    console.error(`${RED}Error: ${taskId} not found in BACKLOG.md.${RESET}`);
    process.exitCode = 1;
    return;
  }
  if (backlogLoc.count > 1) {
    console.error(
      `${RED}Error: ${taskId} has ${backlogLoc.count} duplicate headings in BACKLOG.md — refusing to rescope an ambiguous task.${RESET}`
    );
    process.exitCode = 1;
    return;
  }

  // --- Same duplicate check for TASK_STATUS.md (presence is optional) ---
  const taskStatusLoc = locateTaskBlock(taskStatus, taskId);
  if (taskStatusLoc.count > 1) {
    console.error(
      `${RED}Error: ${taskId} has ${taskStatusLoc.count} duplicate headings in TASK_STATUS.md — refusing to rescope an ambiguous task.${RESET}`
    );
    process.exitCode = 1;
    return;
  }

  // BACKLOG.md section placement. 'deferred' moves into Deferred Tasks;
  // 'deprecated' is a permanent rejection, not a return to the active wave
  // (T-576, second defect) — its block stays wherever it already sits, so it
  // gets the same "null" no-section-move treatment as an omitted --status;
  // every other status still defaults to 'active'.
  const targetSection = newStatus
    ? newStatus === 'deferred'
      ? 'deferred'
      : newStatus === 'deprecated'
        ? null
        : 'active'
    : null;

  // --- Build the updated BACKLOG.md block ---
  let updatedBlock = backlogLoc.rawBlock;
  if (newStatus) updatedBlock = setBlockField(updatedBlock, 'Status', newStatus);
  if (newOwner) updatedBlock = setBlockField(updatedBlock, 'Owner role', newOwner);
  if (newTitle) updatedBlock = setBlockTitle(updatedBlock, newTitle);

  if (targetSection === null) {
    // No status change requested, OR --status deprecated (T-576) — either
    // way, edit fields in place with no BACKLOG.md section move.
    backlog =
      backlog.slice(0, backlogLoc.startIndex) + updatedBlock + backlog.slice(backlogLoc.endIndex);
  } else {
    const trimmedBlock = updatedBlock.trim();
    const withoutBlock =
      backlog.slice(0, backlogLoc.startIndex) + backlog.slice(backlogLoc.endIndex);
    const entry = `\n${trimmedBlock}\n`;
    backlog =
      targetSection === 'deferred'
        ? insertIntoDeferredSection(withoutBlock, entry)
        : insertIntoActiveWave(withoutBlock, entry);
  }

  // --- Mirror the change into TASK_STATUS.md ---
  let taskStatusChanged = false;
  let taskStatusRelocatedTo = null;
  if (taskStatusLoc.count === 1) {
    let updatedStatusBlock = taskStatusLoc.rawBlock;
    if (newStatus) updatedStatusBlock = setBlockField(updatedStatusBlock, 'Status', newStatus);
    if (newOwner) updatedStatusBlock = setBlockField(updatedStatusBlock, 'Owner role', newOwner);
    if (newTitle) updatedStatusBlock = setBlockTitle(updatedStatusBlock, newTitle);

    // T-544: when activating (targetSection === 'active'), an existing
    // TASK_STATUS.md entry found OUTSIDE "## Active tasks" (e.g. stranded
    // under "## Recently completed tasks" by a close-session mis-archive —
    // see 274cd91) must be RELOCATED into "## Active tasks", not merely
    // edited in place. Presence is checked against the exact same section
    // boundary insertIntoActiveTasks() itself inserts into, so the two
    // never disagree. The block moves byte-for-byte (only Status/Owner
    // role/title fields touched above) — no skeleton regeneration, so any
    // hand-edited Evidence/Notes survive verbatim. When the entry is
    // already inside Active tasks, or the task isn't being activated, the
    // existing in-place edit behavior is unchanged.
    const activeRange = activeTasksSectionRange(taskStatus);
    const isInActiveTasks =
      !!activeRange &&
      taskStatusLoc.startIndex >= activeRange.headerEnd &&
      taskStatusLoc.startIndex < activeRange.end;

    // T-576: the deferral guard is now FULL SYMMETRY with the activation
    // guard above — "not already inside the destination section" — instead
    // of the narrower T-574 guard (isInActiveTasks), which only normalized an
    // entry stranded outside Active tasks if that entry deferred FROM Active
    // tasks specifically. An entry already stranded in a third section (e.g.
    // "## Recently completed tasks") now also gets relocated into "## Deferred
    // tasks" on deferral, and an entry already inside "## Deferred tasks" is
    // left alone by the final else branch below (idempotent — no duplicate).
    const deferredRange = namedSectionRange(taskStatus, DEFERRED_TASK_STATUS_HEADING);
    const isInDeferredSection =
      !!deferredRange &&
      taskStatusLoc.startIndex >= deferredRange.headerEnd &&
      taskStatusLoc.startIndex < deferredRange.end;

    if (targetSection === 'active' && !isInActiveTasks) {
      const withoutStatusBlock =
        taskStatus.slice(0, taskStatusLoc.startIndex) + taskStatus.slice(taskStatusLoc.endIndex);
      const trimmedStatusBlock = updatedStatusBlock.trim();
      const relocatedEntry = `\n${trimmedStatusBlock}\n`;
      taskStatus = insertIntoActiveTasks(withoutStatusBlock, relocatedEntry);
    } else if (targetSection === 'deferred' && !isInDeferredSection) {
      // T-574/T-576: the mirror image of the T-544 activation path above.
      // Deferring a task whose TASK_STATUS.md entry sits ANYWHERE other than
      // "## Deferred tasks" (Active tasks, Recently completed tasks, or any
      // other section) used to edit the Status field in place and leave the
      // block where it was — for entries stranded outside Active tasks, that
      // left a terminal-status disagreement magnet behind (T-576). The
      // convention the comment at the bottom of this block already stated
      // (deferred tasks are not mirrored into Active tasks) is now honored
      // from any starting section, not just when the entry happened to be
      // absent or sitting in Active tasks.
      //
      // The field edits are applied in place FIRST, then the resulting
      // document is handed to the shared lib mover, which relocates the block
      // BYTE-FOR-BYTE into the same "## Deferred tasks" section
      // (DEFERRED_TASK_STATUS_HEADING) the close-session sweep uses — created
      // on demand, immediately before "## Recently completed tasks". Nothing
      // is regenerated from a skeleton, so hand-edited Evidence/Notes survive
      // verbatim, and exactly one heading for the task remains in the file.
      const editedTaskStatus =
        taskStatus.slice(0, taskStatusLoc.startIndex) +
        updatedStatusBlock +
        taskStatus.slice(taskStatusLoc.endIndex);
      const moved = moveTaskBlockToSection(editedTaskStatus, taskId, DEFERRED_TASK_STATUS_HEADING);
      if (!moved.ok) {
        console.error(
          `${RED}Error: could not relocate ${taskId} into "${DEFERRED_TASK_STATUS_HEADING}" in TASK_STATUS.md — ${moved.error}${RESET}`
        );
        console.error(`${DIM}No files were written.${RESET}`);
        process.exitCode = 1;
        return;
      }
      taskStatus = moved.updated;
      taskStatusRelocatedTo = DEFERRED_TASK_STATUS_HEADING;
    } else if (newStatus === 'deprecated' && (isInActiveTasks || isInDeferredSection)) {
      // T-576 (second defect): --status deprecated is a permanent rejection.
      // Its BACKLOG.md block never moves (targetSection is null — see above),
      // but a TASK_STATUS.md entry still sitting in "## Active tasks" or
      // "## Deferred tasks" is relocated into "## Recently completed tasks",
      // matching the destination the T-573 close-session sweep already uses
      // for a deprecated entry it finds in Active tasks. An entry that is
      // anywhere else already (e.g. already inside Recently completed tasks)
      // is left in place by the final else branch below.
      const editedTaskStatus =
        taskStatus.slice(0, taskStatusLoc.startIndex) +
        updatedStatusBlock +
        taskStatus.slice(taskStatusLoc.endIndex);
      const moved = moveTaskBlockToSection(editedTaskStatus, taskId, RECENTLY_COMPLETED_HEADING);
      if (!moved.ok) {
        console.error(
          `${RED}Error: could not relocate ${taskId} into "${RECENTLY_COMPLETED_HEADING}" in TASK_STATUS.md — ${moved.error}${RESET}`
        );
        console.error(`${DIM}No files were written.${RESET}`);
        process.exitCode = 1;
        return;
      }
      taskStatus = moved.updated;
      taskStatusRelocatedTo = RECENTLY_COMPLETED_HEADING;
    } else {
      taskStatus =
        taskStatus.slice(0, taskStatusLoc.startIndex) +
        updatedStatusBlock +
        taskStatus.slice(taskStatusLoc.endIndex);
    }
    taskStatusChanged = true;
  } else if (targetSection === 'active') {
    // Un-deferring (or otherwise activating) a task with no existing
    // TASK_STATUS.md entry — create one from the updated BACKLOG.md fields,
    // via the shared buildTaskStatusEntry() builder (T-606) so the created
    // entry always carries a "- **Last verified by:**" and
    // "- **Evidence:**" line, matching every other entry-creation path
    // (--new-task, sync-status auto-create). The prior hand-rolled version
    // omitted both — the missing Evidence line is precisely what made the
    // archived-evidence falsification (see BACKLOG.md problem statement)
    // reachable via this code path.
    const status = extractBlockField(updatedBlock, 'Status') || newStatus || 'planned';
    const owner = extractBlockField(updatedBlock, 'Owner role') || newOwner || 'developer';
    const verificationType = extractBlockField(updatedBlock, 'Verification type') || 'TBD';
    const titleMatch = updatedBlock.match(/^###\s+T-\d+\s+—\s+(.+)$/m);
    const title = titleMatch ? titleMatch[1].trim() : taskId;

    const entry = buildTaskStatusEntry(taskId, title, owner, verificationType, status);

    taskStatus = insertIntoActiveTasks(taskStatus, entry);
    taskStatusChanged = true;
  }
  // targetSection === 'deferred' (or null — which now also covers --status
  // deprecated, T-576) with no existing TASK_STATUS entry: leave it absent —
  // matches the project convention of not mirroring deferred/deprecated
  // tasks into TASK_STATUS.md's Active tasks section. When an entry DOES
  // exist, the T-574/T-576 branches above enforce the same convention by
  // relocating it out of Active tasks (or Deferred tasks) rather than
  // leaving it behind.

  // Merged-evidence refusal (T-949, the T-945 refusal for this command): a
  // --status in the merged class (merged, runtime_verified, deployed_dev,
  // deployed_prod) is refused, with zero writes, when the TASK_STATUS.md entry
  // this run would leave behind lacks the Evidence field the validator
  // requires. The move would otherwise leave the task in "## Active tasks" at
  // a merged-class status with no accepted field, which the validator reports
  // as merged_missing_commit_field (exit 2) and the pre-commit hook then
  // blocks the very commit that would supply the hash. The decision is the
  // validator's own function (findMergedEvidenceOffender ->
  // evidenceSatisfiesMergedCheck), evaluated on the in-memory result before
  // the first write. An entry this run CREATES directly at a merged-class
  // status counts as a move from outside the class (absentBeforeIsOutside --
  // the four T-945 commands never create an entry and do not take this
  // option); an entry already inside the class is not refused (the validator's
  // cross-section finding prints that repair route), and neither is any target
  // outside the class or an --owner/--title-only run.
  if (newStatus) {
    const offender = findMergedEvidenceOffender(readUtf8(TASK_STATUS_MD), taskStatus, taskId, {
      absentBeforeIsOutside: true,
    });
    if (offender) {
      const route = taskStatusLoc.count === 0 ? 'rescope-task-created' : 'rescope-task';
      console.error(`${RED}${formatMergedEvidenceRefusal(taskId, newStatus, offender, route)}${RESET}`);
      process.exitCode = 1;
      return;
    }
  }

  writeUtf8(BACKLOG_MD, backlog);
  if (taskStatusChanged) {
    writeUtf8(TASK_STATUS_MD, taskStatus);
  }

  // Regenerate context prefetch bundle (.mavp/context/T-NNN.md) — best effort, never fatal
  const bundleResult = writeContextBundle(taskId, { root: ROOT, backlogPath: BACKLOG_MD, taskStatusPath: TASK_STATUS_MD });
  if (bundleResult.ok) {
    console.log(`${GREEN}Context bundle regenerated: .mavp/context/${taskId}.md${RESET}`);
  } else {
    console.log(`${DIM}(context bundle not regenerated: ${bundleResult.reason})${RESET}`);
  }

  // --- Report ---
  const changes = [];
  if (newStatus) changes.push(`status → ${CYAN}${newStatus}${RESET}`);
  if (newOwner) changes.push(`owner → ${CYAN}${newOwner}${RESET}`);
  if (newTitle) changes.push(`title → ${CYAN}"${newTitle.trim()}"${RESET}`);

  console.log(`${GREEN}${taskId} rescoped: ${changes.join(', ')}${RESET}`);
  if (targetSection) {
    console.log(
      `${GREEN}BACKLOG.md section: → ${targetSection === 'deferred' ? DEFERRED_SECTION_HEADING : '## Active Wave'}${RESET}`
    );
  }
  if (taskStatusRelocatedTo) {
    console.log(`${GREEN}TASK_STATUS.md section: → ${taskStatusRelocatedTo}${RESET}`);
  }
  console.log(
    `${GREEN}Updated: BACKLOG.md${taskStatusChanged ? ', TASK_STATUS.md' : ''}${RESET}`
  );

  const validatorExitCode = runValidatorOnce();
  process.exitCode = exitCodeAfterWrite(validatorExitCode);
}

main();
