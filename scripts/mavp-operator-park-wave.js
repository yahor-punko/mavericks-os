#!/usr/bin/env node

/**
 * mavp-operator-park-wave.js
 *
 * T-440: --park-wave / --unpark-wave — symmetrically MOVE a wave's task
 * blocks out of (and back into) the Active sections of BOTH BACKLOG.md and
 * TASK_STATUS.md, so a parked wave stops bloating session-start, artifact
 * size budgets, and next-action routing.
 *
 * Today `parked_waves` in PROCESS_STATE.json is an annotation only — parking
 * a wave does not relocate anything, so its task blocks stay fully visible
 * to the validator, --agent, and the artifact-size budget checks even though
 * the wave is meant to be dormant. This command makes parking a real move:
 *
 *   BACKLOG.md:      "## Active Wave" task blocks  -> "## Wave <N> — Parked"
 *   TASK_STATUS.md:  "## Active tasks" task blocks  -> "## Parked tasks (Wave <N>)"
 *   PROCESS_STATE.json: parked_waves gets "Wave <N> — <reason>" appended
 *
 * --unpark-wave <N> is the exact inverse: it restores every block back to
 * its original Active section, byte-for-byte (see
 * moveActiveBlocksToParkedSection() / moveParkedBlocksToActiveSection() in
 * mavp-operator-lib.js for the reversibility guarantee), and removes the
 * matching parked_waves entry.
 *
 * Usage:
 *   ./scripts/mavp-operator --park-wave [N] --reason "text" [--until YYYY-MM-DD]
 *   ./scripts/mavp-operator --unpark-wave <N>
 *
 * T-769: --until YYYY-MM-DD additionally arms a wave-level recheck in
 * PROCESS_STATE.json rechecks[] ({ id, wave, title: "Wave N — <reason>",
 * due, armed_at, note }, no `task` key) inside the SAME single write that
 * appends parked_waves, so the parked wave resurfaces as a due recheck on
 * that date. The date is validated (format, not before today) before any
 * file is written. --unpark-wave N removes every rechecks[] entry whose
 * `wave` equals N, printing one "acked RC-N (parked-wave reminder)" line per
 * removal. Without --until, --park-wave behaves exactly as before.
 *
 * N defaults to the current wave (PROCESS_STATE.json's `wave` field) when
 * omitted from --park-wave. --unpark-wave always requires an explicit N.
 *
 * The validator runs exactly once, at the end of each command. Exit code
 * after the write (T-976, exitCodeAfterWrite() in mavp-operator-lib.js): 0
 * when it reports healthy or drifting (the drifting report is still printed),
 * 2 when it reports repair required; exit 1 is only a refusal or usage error,
 * with nothing written.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const {
  ROOT,
  moveActiveBlocksToParkedSection,
  moveParkedBlocksToActiveSection,
  parkedBacklogHeading,
  parkedTaskStatusHeading,
  printRepoIdentityHeader,
  guardMutatingRoot,
  appendRecheckEntry,
  todayIso,
  validateUntil,
  handleHelpFlag,
  exitCodeAfterWrite,
} = require('./mavp-operator-lib.js');

const BACKLOG_MD = path.join(ROOT, 'BACKLOG.md');
const TASK_STATUS_MD = path.join(ROOT, 'TASK_STATUS.md');
const PROCESS_STATE_JSON = path.join(ROOT, 'PROCESS_STATE.json');
const VALIDATOR = path.join(__dirname, 'mavp-validator.js');

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';

function readUtf8(p) { return fs.readFileSync(p, 'utf8'); }
function writeUtf8(p, content) { fs.writeFileSync(p, content, 'utf8'); }
function today() { return todayIso(); }

function readProcessState() {
  if (!fs.existsSync(PROCESS_STATE_JSON)) {
    throw new Error(`PROCESS_STATE.json not found at ${PROCESS_STATE_JSON}`);
  }
  return JSON.parse(readUtf8(PROCESS_STATE_JSON));
}

function writeProcessState(state) {
  writeUtf8(PROCESS_STATE_JSON, JSON.stringify(state, null, 2) + '\n');
}

function runValidatorOnce() {
  console.log('');
  let validatorExitCode = 0;
  try {
    const output = execSync(`node "${VALIDATOR}" "${ROOT}"`, { encoding: 'utf8', stdio: 'pipe' });
    if (output && output.trim()) console.log(output.trim());
    console.log(`${GREEN}Validator: healthy (exit 0)${RESET}`);
  } catch (err) {
    validatorExitCode = err.status || 2;
    const stdout = (err.stdout || '').trim();
    const stderr = (err.stderr || '').trim();
    const combined = [stdout, stderr].filter(Boolean).join('\n');
    if (combined) console.log(combined);
    if (validatorExitCode === 1) {
      console.log(`${YELLOW}Validator: drifting (exit 1) — review warnings above${RESET}`);
    } else {
      console.error(`${RED}Validator: repair required (exit ${validatorExitCode}) — fix artifacts before proceeding${RESET}`);
    }
  }
  return validatorExitCode;
}

function printUsage() {
  console.error('Usage:');
  console.error('  mavp-operator --park-wave [N] --reason "text" [--until YYYY-MM-DD]');
  console.error('  mavp-operator --unpark-wave <N>');
  console.error('');
  console.error('  N          Wave number (defaults to the current wave for --park-wave; required for --unpark-wave)');
  console.error('  --reason   Required for --park-wave — one-line reason recorded in parked_waves');
  console.error('  --until    Optional for --park-wave — date (YYYY-MM-DD, today or later) on which the parked');
  console.error('             wave resurfaces as a due recheck; --unpark-wave auto-acks it');
}

// T-769: --until validation lives in validateUntil() in mavp-operator-lib.js
// (lifted there by T-771 so --ack-recheck --rearm --due can share the same
// rules) — imported above. Checked before ANY file write (compute-then-write
// contract).

/**
 * --park-wave: move every BACKLOG.md Active Wave block and every
 * TASK_STATUS.md Active tasks block for `waveNumber` into their respective
 * parked sections, then append the wave + reason to parked_waves.
 *
 * Both file transforms are computed in-memory before either file is
 * written, so a failure on either side leaves both files untouched.
 */
function parkWave(waveNumber, reason, until) {
  if (!fs.existsSync(BACKLOG_MD)) {
    throw new Error(`BACKLOG.md not found at ${BACKLOG_MD}`);
  }

  const backlogContent = readUtf8(BACKLOG_MD);
  const backlogResult = moveActiveBlocksToParkedSection(
    backlogContent,
    /^##\s+Active Wave/i,
    parkedBacklogHeading(waveNumber)
  );
  if (!backlogResult.ok) {
    throw new Error(`BACKLOG.md: ${backlogResult.error}`);
  }

  let taskStatusResult = null;
  if (fs.existsSync(TASK_STATUS_MD)) {
    const taskStatusContent = readUtf8(TASK_STATUS_MD);
    taskStatusResult = moveActiveBlocksToParkedSection(
      taskStatusContent,
      /^##\s+Active tasks\s*$/m,
      parkedTaskStatusHeading(waveNumber)
    );
    if (!taskStatusResult.ok) {
      throw new Error(`TASK_STATUS.md: ${taskStatusResult.error}`);
    }
  }

  // Both transforms succeeded — now write.
  writeUtf8(BACKLOG_MD, backlogResult.updated);
  if (taskStatusResult) writeUtf8(TASK_STATUS_MD, taskStatusResult.updated);

  const state = readProcessState();
  if (!Array.isArray(state.parked_waves)) state.parked_waves = [];
  state.parked_waves.push(`Wave ${waveNumber} — ${reason}`);
  let recheck = null;
  if (until) {
    // T-769: folded into this same single PROCESS_STATE.json write.
    recheck = appendRecheckEntry(state, {
      wave: waveNumber,
      title: `Wave ${waveNumber} — ${reason}`,
      due: until,
      note: `parked wave — resume with --unpark-wave ${waveNumber}`,
      today: today(),
    });
  }
  state.last_updated = today();
  writeProcessState(state);

  return {
    backlogTaskIds: backlogResult.taskIds,
    taskStatusTaskIds: taskStatusResult ? taskStatusResult.taskIds : [],
    recheck,
  };
}

/**
 * --unpark-wave: restore every block parked under BACKLOG.md's
 * "## Wave <N> — Parked" and TASK_STATUS.md's "## Parked tasks (Wave <N>)"
 * back into their Active sections byte-for-byte, then remove the matching
 * parked_waves entry.
 */
function unparkWave(waveNumber) {
  if (!fs.existsSync(BACKLOG_MD)) {
    throw new Error(`BACKLOG.md not found at ${BACKLOG_MD}`);
  }

  const backlogContent = readUtf8(BACKLOG_MD);
  const backlogParkedHeading = parkedBacklogHeading(waveNumber);
  if (!backlogContent.split(/\r?\n/).some((l) => l.trim() === backlogParkedHeading)) {
    throw new Error(`BACKLOG.md: no "${backlogParkedHeading}" section found — is Wave ${waveNumber} actually parked?`);
  }
  const backlogResult = moveParkedBlocksToActiveSection(backlogContent, /^##\s+Active Wave/i, backlogParkedHeading);
  if (!backlogResult.ok) {
    throw new Error(`BACKLOG.md: ${backlogResult.error}`);
  }

  let taskStatusResult = null;
  if (fs.existsSync(TASK_STATUS_MD)) {
    const taskStatusContent = readUtf8(TASK_STATUS_MD);
    const taskStatusParkedHeading = parkedTaskStatusHeading(waveNumber);
    if (taskStatusContent.split(/\r?\n/).some((l) => l.trim() === taskStatusParkedHeading)) {
      taskStatusResult = moveParkedBlocksToActiveSection(taskStatusContent, /^##\s+Active tasks\s*$/m, taskStatusParkedHeading);
      if (!taskStatusResult.ok) {
        throw new Error(`TASK_STATUS.md: ${taskStatusResult.error}`);
      }
    }
  }

  writeUtf8(BACKLOG_MD, backlogResult.updated);
  if (taskStatusResult) writeUtf8(TASK_STATUS_MD, taskStatusResult.updated);

  const state = readProcessState();
  if (Array.isArray(state.parked_waves)) {
    const re = new RegExp(`^Wave\\s+${waveNumber}\\b`);
    state.parked_waves = state.parked_waves.filter((entry) => !re.test(String(entry)));
  }
  // T-769: auto-ack every wave-level recheck armed for this wave by
  // --park-wave --until, in this same single write.
  const ackedRecheckIds = [];
  if (Array.isArray(state.rechecks)) {
    state.rechecks = state.rechecks.filter((entry) => {
      const matches = entry && typeof entry === 'object'
        && entry.wave !== undefined && entry.wave !== null
        && String(entry.wave) === String(waveNumber);
      if (matches) ackedRecheckIds.push(entry.id || '(no id)');
      return !matches;
    });
  }
  state.last_updated = today();
  writeProcessState(state);

  return {
    backlogTaskIds: backlogResult.taskIds,
    taskStatusTaskIds: taskStatusResult ? taskStatusResult.taskIds : [],
    ackedRecheckIds,
  };
}

const PARK_WAVE_USAGE = [
  'Usage: ./scripts/mavp-operator --park-wave [N] --reason "text" [--until YYYY-MM-DD]',
  '       ./scripts/mavp-operator --unpark-wave <N>',
  '',
  '--park-wave moves ALL of wave N\'s (default: the current wave) task blocks out of BACKLOG.md\'s Active Wave',
  'and TASK_STATUS.md\'s Active tasks into parked sections and records the wave and reason in parked_waves;',
  '--until arms a wave recheck. --unpark-wave restores the blocks byte-for-byte and removes the entry.',
  '--help prints this text and exits 0 before reading or writing anything.',
];

function main() {
  // T-917: help first, before the identity header's read of PROCESS_STATE.json.
  if (handleHelpFlag(PARK_WAVE_USAGE)) return;

  printRepoIdentityHeader(ROOT, { mutating: true });

  const mode = process.argv[2];
  const rest = process.argv.slice(3);

  const rootGuard = guardMutatingRoot(ROOT, mode === '--unpark-wave' ? '--unpark-wave' : '--park-wave');
  if (rootGuard.blocked) {
    process.exitCode = 1;
    return;
  }

  if (mode === '--park-wave') {
    let waveNumber = null;
    let reason = null;
    let until = null;
    let i = 0;
    if (rest[0] && !rest[0].startsWith('--')) {
      waveNumber = rest[0];
      i = 1;
    }
    for (; i < rest.length; i++) {
      if (rest[i] === '--reason' && rest[i + 1] !== undefined) {
        reason = rest[++i];
      } else if (rest[i].startsWith('--reason=')) {
        reason = rest[i].slice('--reason='.length);
      } else if (rest[i] === '--until' && rest[i + 1] !== undefined) {
        until = rest[++i];
      } else if (rest[i].startsWith('--until=')) {
        until = rest[i].slice('--until='.length);
      } else {
        console.error(`Error: Unknown argument "${rest[i]}".`);
        console.error('');
        printUsage();
        process.exitCode = 1;
        return;
      }
    }

    if (!reason) {
      console.error('Error: --reason "text" is required for --park-wave.');
      console.error('');
      printUsage();
      process.exitCode = 1;
      return;
    }

    if (until !== null) {
      const untilError = validateUntil(until, today());
      if (untilError) {
        console.error(`Error: ${untilError}`);
        process.exitCode = 1;
        return;
      }
    }

    let resolvedWave;
    if (waveNumber !== null) {
      if (!/^\d+$/.test(waveNumber)) {
        console.error(`Error: Invalid wave number "${waveNumber}". Expected an integer.`);
        process.exitCode = 1;
        return;
      }
      resolvedWave = waveNumber;
    } else {
      let state;
      try {
        state = readProcessState();
      } catch (err) {
        console.error(`Error: ${err.message}`);
        process.exitCode = 1;
        return;
      }
      resolvedWave = state.wave;
    }

    // T-769: a wave recheck needs an integer wave number — refuse before
    // any write rather than failing mid-way after BACKLOG.md is rewritten.
    if (until !== null && !/^\d+$/.test(String(resolvedWave))) {
      console.error(`Error: cannot arm a --until reminder: wave number "${resolvedWave}" is not an integer.`);
      process.exitCode = 1;
      return;
    }

    let result;
    try {
      result = parkWave(resolvedWave, reason, until);
    } catch (err) {
      console.error(`${RED}Error: ${err.message}${RESET}`);
      process.exitCode = 2;
      return;
    }

    console.log(`${GREEN}✓ BACKLOG.md — parked ${result.backlogTaskIds.length} task(s) into "${parkedBacklogHeading(resolvedWave)}": ${result.backlogTaskIds.join(', ') || '(none)'}${RESET}`);
    console.log(`${GREEN}✓ TASK_STATUS.md — parked ${result.taskStatusTaskIds.length} task(s) into "${parkedTaskStatusHeading(resolvedWave)}": ${result.taskStatusTaskIds.join(', ') || '(none)'}${RESET}`);
    console.log(`${DIM}parked_waves: "Wave ${resolvedWave} — ${reason}"${RESET}`);
    if (result.recheck) {
      console.log(`${DIM}rechecks: armed ${result.recheck.id} for Wave ${resolvedWave} (due ${result.recheck.entry.due}) — --unpark-wave ${resolvedWave} auto-acks it${RESET}`);
    }

    process.exitCode = exitCodeAfterWrite(runValidatorOnce());
    return;
  }

  if (mode === '--unpark-wave') {
    const waveNumber = rest[0];
    if (!waveNumber || waveNumber.startsWith('--') || !/^\d+$/.test(waveNumber)) {
      console.error('Error: --unpark-wave requires a wave number, e.g. --unpark-wave 5');
      console.error('');
      printUsage();
      process.exitCode = 1;
      return;
    }

    let result;
    try {
      result = unparkWave(waveNumber);
    } catch (err) {
      console.error(`${RED}Error: ${err.message}${RESET}`);
      process.exitCode = 2;
      return;
    }

    console.log(`${GREEN}✓ BACKLOG.md — restored ${result.backlogTaskIds.length} task(s) to Active Wave: ${result.backlogTaskIds.join(', ') || '(none)'}${RESET}`);
    console.log(`${GREEN}✓ TASK_STATUS.md — restored ${result.taskStatusTaskIds.length} task(s) to Active tasks: ${result.taskStatusTaskIds.join(', ') || '(none)'}${RESET}`);
    console.log(`${DIM}removed parked_waves entry for Wave ${waveNumber}${RESET}`);
    for (const rcId of result.ackedRecheckIds) {
      console.log(`acked ${rcId} (parked-wave reminder)`);
    }

    process.exitCode = exitCodeAfterWrite(runValidatorOnce());
    return;
  }

  printUsage();
  process.exitCode = 1;
}

main();
