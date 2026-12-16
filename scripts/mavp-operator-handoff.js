#!/usr/bin/env node

/**
 * mavp-operator-handoff.js
 *
 * Produces a single-use HANDOFF.md context file at the repo root for
 * cross-session continuity.
 *
 * Usage:
 *   ./scripts/mavp-operator --handoff
 *   ./scripts/mavp-operator --handoff --notes "text to append as Operator notes"
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ROOT, collectOperatorData, printRepoIdentityHeader, guardMutatingRoot, handleHelpFlag, listRecentWorktreeWork, formatRecentWorktreeWork } = require('./mavp-operator-lib');

const HANDOFF_PATH = path.join(ROOT, 'HANDOFF.md');
const EXECUTION_LOG_PATH = path.join(ROOT, 'EXECUTION_LOG.md');

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { notes: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--notes' && argv[i + 1]) {
      args.notes = argv[++i];
    }
  }
  return args;
}

// ---------------------------------------------------------------------------
// Git helpers — fail gracefully
// ---------------------------------------------------------------------------

function runGit(gitArgs) {
  try {
    const result = spawnSync('git', gitArgs, {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 5000,
    });
    if (result.error || result.status !== 0) {
      return null;
    }
    return result.stdout.trimEnd();
  } catch {
    return null;
  }
}

function getGitLog() {
  const output = runGit(['log', '--oneline', '-10']);
  return output !== null ? output || 'none' : 'unavailable';
}

function getGitDiffStat() {
  const output = runGit(['diff', '--stat', 'HEAD']);
  return output !== null ? output || 'none' : 'unavailable';
}

// ---------------------------------------------------------------------------
// EXECUTION_LOG tail
// ---------------------------------------------------------------------------

function getExecutionLogTail(lines = 40) {
  try {
    if (!fs.existsSync(EXECUTION_LOG_PATH)) {
      return 'none';
    }
    const content = fs.readFileSync(EXECUTION_LOG_PATH, 'utf8');
    const allLines = content.split(/\r?\n/);
    const tail = allLines.slice(-lines);
    const result = tail.join('\n').trim();
    return result || 'none';
  } catch {
    return 'unavailable';
  }
}

// ---------------------------------------------------------------------------
// Timestamp
// ---------------------------------------------------------------------------

function formatTimestamp() {
  const now = new Date();
  const isoDate = now.toISOString().slice(0, 10);
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `${isoDate} ${hh}:${mm}`;
}

// ---------------------------------------------------------------------------
// Build HANDOFF.md content
// ---------------------------------------------------------------------------

/**
 * T-995: `recentWork` is the formatRecentWorktreeWork() result (or null/absent
 * when no linked worktree changed recently). Only a non-empty result adds the
 * `Work not on main at handoff` section; with none, the output is byte-identical
 * to what this function produced before that section existed.
 */
function buildHandoff(data, notes, recentWork) {
  const { workflow_state: workflow } = data;

  const timestamp = formatTimestamp();

  const taskLine = workflow.active_task && workflow.active_task !== 'none'
    ? workflow.active_task
    : 'none';

  const blockerValue = workflow.blockers && workflow.blockers.length > 0
    ? workflow.blockers.join(', ')
    : 'none';

  const gitLog = getGitLog();
  const diffStat = getGitDiffStat();
  const executionLogTail = getExecutionLogTail(40);

  const sections = [
    `# MavP Handoff — ${timestamp}`,
    '',
    '## Active task context',
    `- Task: ${taskLine}`,
    `- Status: ${workflow.task_status || 'unknown'}`,
    `- Owner: ${workflow.owner || 'unknown'}`,
    `- Wave: ${workflow.wave != null ? workflow.wave : 'unknown'} (${workflow.wave_status || 'unknown'})`,
    `- Next action: ${workflow.next_action || 'none'}`,
    `- Blockers: ${blockerValue}`,
    '',
    '## Recent git changes',
    gitLog,
    '',
    '## Changed files (since last commit)',
    diffStat,
    '',
    '## EXECUTION_LOG tail (last 40 lines)',
    executionLogTail,
  ];

  if (recentWork) {
    sections.push('');
    sections.push('## Work not on main at handoff');
    sections.push(recentWork.headline);
    for (const line of recentWork.entryLines) sections.push(`- ${line}`);
    for (const line of recentWork.noteLines) sections.push(line);
  }

  if (notes !== null) {
    sections.push('');
    sections.push('## Operator notes');
    sections.push(notes);
  }

  // Ensure file ends with a single newline
  return sections.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Advisory (T-809) — HANDOFF.md is single-use and must never be committed
// ---------------------------------------------------------------------------

/**
 * Returns an advisory string when HANDOFF.md under `root` is tracked or is
 * untracked-but-not-ignored; null when it is ignored, or when `root` is not a
 * repository / the tool is unavailable. Tracked-ness is checked FIRST because
 * `check-ignore` never reports a tracked file as ignored.
 */
function handoffGitAdvisory(root) {
  const run = (gitArgs) => {
    try {
      return spawnSync('git', gitArgs, { cwd: root, encoding: 'utf8', timeout: 5000 });
    } catch {
      return null;
    }
  };

  const inside = run(['rev-parse', '--is-inside-work-tree']);
  if (!inside || inside.error || inside.status !== 0) return null;

  const tracked = run(['ls-files', '--error-unmatch', 'HANDOFF.md']);
  if (!tracked || tracked.error) return null;
  if (tracked.status === 0) {
    return 'Advisory: HANDOFF.md is tracked, but it is single-use and is read from disk at the next '
      + 'session start - it should never be committed. Run `git rm --cached HANDOFF.md` and add HANDOFF.md '
      + 'to .gitignore.';
  }

  const ignored = run(['check-ignore', '-q', 'HANDOFF.md']);
  if (!ignored || ignored.error) return null;
  if (ignored.status !== 0) {
    return 'Advisory: HANDOFF.md is not ignored. Add HANDOFF.md to .gitignore (mavp-install.js --update '
      + 'adds it) and do not commit it - it is single-use.';
  }
  return null;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const HANDOFF_USAGE = [
  'Usage: ./scripts/mavp-operator --handoff [--notes "text"]',
  '',
  'Writes HANDOFF.md at the project root for cross-session continuity; --notes appends the text',
  'as operator notes. --help prints this text and exits 0 before reading or writing anything.',
];

function main() {
  // T-917: help first, before the identity header's read of PROCESS_STATE.json.
  if (handleHelpFlag(HANDOFF_USAGE)) return;

  printRepoIdentityHeader(ROOT, { mutating: true });

  const rootGuard = guardMutatingRoot(ROOT, '--handoff');
  if (rootGuard.blocked) {
    process.exitCode = 1;
    return;
  }

  const args = parseArgs(process.argv.slice(2));

  if (fs.existsSync(HANDOFF_PATH)) {
    console.log('Warning: HANDOFF.md already exists — overwriting.');
  }

  const data = collectOperatorData();
  // T-995: the same helper and formatter --close-session uses. Informational
  // only: no refusal, and an empty list leaves HANDOFF.md and stdout unchanged.
  const recentWork = formatRecentWorktreeWork(listRecentWorktreeWork(ROOT), ROOT);
  const content = buildHandoff(data, args.notes, recentWork);

  fs.writeFileSync(HANDOFF_PATH, content, 'utf8');
  console.log(`HANDOFF.md written to ${HANDOFF_PATH}`);

  if (recentWork) {
    console.log('');
    console.log(recentWork.headline);
    for (const line of recentWork.entryLines) console.log(`  - ${line}`);
    for (const line of recentWork.noteLines) console.log(line);
    console.log('');
  }

  const advisory = handoffGitAdvisory(ROOT);
  if (advisory) console.log(advisory);
}

if (require.main === module) {
  main();
}

module.exports = { handoffGitAdvisory, buildHandoff };
