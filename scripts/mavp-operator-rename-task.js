#!/usr/bin/env node

/**
 * mavp-operator-rename-task.js
 *
 * Atomically rename a task's `### T-NNN — <title>` heading in both
 * BACKLOG.md and TASK_STATUS.md, then run the MavP validator.
 *
 * Usage:
 *   ./scripts/mavp-operator --rename-task T-NNN "New title"
 *
 * Example:
 *   ./scripts/mavp-operator --rename-task T-167 "Add --rename-task operator command for atomic title sync"
 *
 * Exits 1 (nothing written) when T-NNN is not found in either artifact.
 * Exit code after the write (T-976, exitCodeAfterWrite() in
 * mavp-operator-lib.js): 0 when the validator reports healthy or drifting (the
 * drifting report is still printed), 2 when it reports repair required.
 */

'use strict';

const path = require('node:path');

const ROOT = process.env.MAVERICKS_PROJECT_ROOT || path.resolve(__dirname, '..');
const BACKLOG_MD = path.join(ROOT, 'BACKLOG.md');
const TASK_STATUS_MD = path.join(ROOT, 'TASK_STATUS.md');

const { renameTask, printRepoIdentityHeader, guardMutatingRoot, handleHelpFlag, runValidatorCommand, reportValidatorAfterWrite } = require('./mavp-operator-lib.js');

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';
const CYAN = '\x1b[36m';

function printUsage() {
  console.error(`${BOLD}Usage:${RESET} ./scripts/mavp-operator --rename-task T-NNN "New title"`);
  console.error('');
  console.error('Updates the ### T-NNN — <title> heading in both BACKLOG.md and TASK_STATUS.md.');
}

const RENAME_TASK_USAGE = [
  'Usage: ./scripts/mavp-operator --rename-task T-NNN "New title"',
  '',
  'Atomically renames a task title in BACKLOG.md and TASK_STATUS.md.',
  '--help prints this text and exits 0 before reading or writing anything.',
];

function main() {
  // T-917: help first, before the identity header's read of PROCESS_STATE.json.
  if (handleHelpFlag(RENAME_TASK_USAGE)) return;

  printRepoIdentityHeader(ROOT, { mutating: true });

  const rootGuard = guardMutatingRoot(ROOT, '--rename-task');
  if (rootGuard.blocked) {
    process.exitCode = 1;
    return;
  }

  const args = process.argv.slice(2);
  const rawTaskId = args[0];
  const newTitle = args[1];

  if (!rawTaskId || !newTitle) {
    console.error(`${RED}Error: both task ID and new title are required.${RESET}`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  const taskId = rawTaskId.toUpperCase();
  if (!/^T-\d+$/.test(taskId)) {
    console.error(`${RED}Error: invalid task ID format "${rawTaskId}" — expected T-NNN (e.g. T-167).${RESET}`);
    process.exitCode = 1;
    return;
  }

  const result = renameTask(taskId, newTitle, BACKLOG_MD, TASK_STATUS_MD);

  if (!result.ok) {
    console.error(`${RED}Error: ${result.error}${RESET}`);
    process.exitCode = 1;
    return;
  }

  // Report what changed
  const trimmedTitle = newTitle.trim();
  const changedFiles = [];
  if (result.backlogChanged) changedFiles.push('BACKLOG.md');
  if (result.taskStatusChanged) changedFiles.push('TASK_STATUS.md');

  if (changedFiles.length === 0) {
    console.log(`${YELLOW}${taskId} heading already matches "${trimmedTitle}" — no changes made.${RESET}`);
  } else {
    console.log(`${GREEN}${taskId} renamed → ${CYAN}${trimmedTitle}${RESET}`);
    console.log(`${GREEN}Updated: ${changedFiles.join(', ')}${RESET}`);
  }

  // Run validator (T-1046: the verdict comes from the shared runner)
  console.log('');
  process.exitCode = reportValidatorAfterWrite(runValidatorCommand({ root: ROOT }), { green: GREEN, yellow: YELLOW, red: RED, reset: RESET });
}

main();
