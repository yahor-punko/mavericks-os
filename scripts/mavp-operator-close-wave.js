#!/usr/bin/env node
'use strict';

/**
 * mavp-operator-close-wave.js — T-820
 *
 * The ONLY path that advances the wave counter. --close-session closes a
 * SESSION (sweeps terminal tasks, commits) and never touches wave; a wave
 * advances only when its goal is met AND the operator confirms — never
 * inferred from "all tasks merged".
 *
 * Two confirmation paths, chosen by decideConfirmationPath() (T-987), which
 * starts from the resolveMode() rule --close-session uses but, unlike it,
 * requires a real terminal for the terminal path:
 *
 *   terminal  needs stdin to be a terminal. --interactive without one is
 *             refused (exit 1, nothing written) unless the test-only override
 *             env var is set, and then the recorded label is a distinct one that
 *             never reads "typed at terminal". Prints the wave goal / summary / suite receipt / git ahead-behind,
 *             then requires the operator to TYPE the wave number; any other
 *             answer aborts with nothing written.
 *   agent     requires --operator-confirmed "<the operator's exact statement>"
 *             (non-empty); optional --next-goal "text". No prompts, no push.
 *
 * Refusals (exit 1, PROCESS_STATE.json / BACKLOG.md / TASK_STATUS.md untouched):
 *   (a) agent path without --operator-confirmed (or with an empty value)
 *   (b) any entry remaining in TASK_STATUS.md's Active tasks section; the
 *       guidance splits the entries by id into the ones --close-session's sweep
 *       moves (merged class, deferred, deprecated) and the unfinished ones it
 *       never moves, which are told to be finished or deferred with
 *       --rescope-task (T-978)
 *   (c) wave_goal null while the wave is not listed in parked_waves
 *   (d) validator exit 2 (the T-438 contract), or a validator that did not run (T-1046)
 * Gates (b)-(d) apply to both paths.
 *
 * Opt-in --carry-over (T-979): without it nothing above changes. With it, the
 * unfinished Active entries (planned, qa_passed and the in-flight statuses)
 * move into the next wave intact instead of refusing (b). On the agent path
 * its value is the operator's own verbatim statement that they move (required,
 * non-empty, checked after refusal (a)); at a terminal the entries are listed
 * before the prompt and the typed wave number is the single confirmation.
 * Entries the session sweep moves (merged class, deferred, deprecated) and
 * entries at an unrecognised status still refuse. The BACKLOG.md blocks move
 * byte-for-byte under the fresh Active Wave heading; TASK_STATUS.md is not
 * touched. Both statements pass through the one-line normaliser.
 *
 * There is deliberately no second state-writer here: the mutation is the
 * close-session module's exported updateProcessStateJson() plus the lib's
 * archiveActiveWaveInBacklog()/generateProcessStateMd().
 *
 * Usage:
 *   ./scripts/mavp-operator --close-wave                      (terminal path)
 *   ./scripts/mavp-operator --close-wave --interactive        (terminal path; needs a real terminal)
 *   ./scripts/mavp-operator --close-wave --operator-confirmed "<statement>" [--next-goal "text"]
 *   ./scripts/mavp-operator --close-wave --operator-confirmed "<statement>" --carry-over "<statement>" [--next-goal "text"]
 *   ./scripts/mavp-operator --close-wave --carry-over                (terminal path)
 */

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { execSync, spawnSync } = require('node:child_process');

const {
  updateProcessStateJson,
  buildAutoSummary,
  runValidator,
  buildSuiteReceiptLine,
  parseActiveTasks,
  ALREADY_TERMINAL_STATUSES,
  resolveMode,
  CI_CHECK_POST_PUSH_LINE,
  CI_CHECK_REMINDER_SUFFIX,
} = require('./mavp-operator-close-session.js');

const {
  archiveActiveWaveInBacklog,
  parseActiveWaveMergedTitles,
  generateProcessStateMd,
  guardMutatingRoot,
  handleHelpFlag,
  printRepoIdentityHeader,
  TERMINAL_SKIP_STATUSES,
  IN_FLIGHT_STATUSES,
} = require('./mavp-operator-lib.js');

const ROOT = process.env.MAVERICKS_PROJECT_ROOT || path.resolve(__dirname, '..');
const TASK_STATUS_MD = path.join(ROOT, 'TASK_STATUS.md');
const PROCESS_STATE_MD = path.join(ROOT, 'PROCESS_STATE.md');
const PROCESS_STATE_JSON = path.join(ROOT, 'PROCESS_STATE.json');
const BACKLOG_MD = path.join(ROOT, 'BACKLOG.md');

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const CYAN = '\x1b[36m';

const TERMINAL_CONFIRMATION_LABEL = 'typed at terminal';

// T-987: the test-only override and the label recorded when it is used. The
// label deliberately avoids the words of TERMINAL_CONFIRMATION_LABEL, so a
// commit trailer or log line can never present piped input as a typed answer.
const PIPED_TERMINAL_OVERRIDE_ENV = 'MAVERICKS_TEST_ALLOW_PIPED_TERMINAL';
const PIPED_OVERRIDE_CONFIRMATION_LABEL = 'piped input under test override';
const PIPED_OVERRIDE_NOTICE =
  `${PIPED_TERMINAL_OVERRIDE_ENV}=1 is in effect: stdin is not a terminal, so the confirmation below is piped input, ` +
  `recorded as "${PIPED_OVERRIDE_CONFIRMATION_LABEL}". This override is for the test suite only.`;
const TERMINAL_REQUIRED_MESSAGE =
  '--close-wave refused — --interactive needs a real terminal, and stdin here is not one, so a piped answer cannot stand in for the operator. ' +
  'Two sanctioned routes: run ./scripts/mavp-operator --close-wave yourself at a terminal and type the wave number, or from an agent session ' +
  'pass --operator-confirmed "<the operator\'s exact statement from this session>" without --interactive. Nothing was changed.';

/**
 * T-987: decide the confirmation path. Pure — no I/O, no process state.
 *
 * Starts from the shared resolveMode() rule, then adds the one thing it does
 * not check: the terminal path needs stdin to be a terminal. Returns
 *   { path: 'terminal', label: 'typed at terminal', overrideInEffect: false }  stdin is a terminal
 *   { path: 'terminal', label: <distinct label>,    overrideInEffect: true }   not a terminal, --interactive, override set
 *   { path: 'refused',  label: null, message }                                 not a terminal, --interactive, no override
 *   { path: 'agent',    label: null }                                          anything else, as before
 *
 * The override is an exact '1' in the named env var; any other value is no
 * override. LIMIT (be honest about it): a terminal check does not prove a
 * person is present — a process can allocate a pseudo-terminal — and an agent
 * can set an environment variable. The check closes the accidental and piped
 * route only. The distinct label keeps an override run visible in the record,
 * and the agent-path statement stays a recorded claim the command cannot verify.
 */
function decideConfirmationPath({ interactive, nonInteractive, isTTY, override } = {}) {
  const mode = resolveMode({ interactive, nonInteractive, isTTY });
  if (mode !== 'interactive') return { path: 'agent', label: null, overrideInEffect: false };
  if (isTTY === true) return { path: 'terminal', label: TERMINAL_CONFIRMATION_LABEL, overrideInEffect: false };
  if (override === '1') return { path: 'terminal', label: PIPED_OVERRIDE_CONFIRMATION_LABEL, overrideInEffect: true };
  return { path: 'refused', label: null, overrideInEffect: false, message: TERMINAL_REQUIRED_MESSAGE };
}

// Refusal (a): the exact wording is part of the contract (acceptance criteria
// of T-820) — it tells an agent precisely when the flag may be used.
const OPERATOR_CONFIRMATION_REQUIRED_MESSAGE =
  '--close-wave needs operator confirmation. At a terminal: run ./scripts/mavp-operator --close-wave yourself and type the wave number. ' +
  'From an agent session: pass --operator-confirmed "<the operator\'s exact statement from this session>" — only on an explicit operator statement ' +
  'that the wave\'s goal is met; never inferred from "all tasks merged".';

// T-979: the agent path needs its own statement for --carry-over — a stated
// reason is the gate, so an absent or empty value never carries anything.
const CARRY_OVER_STATEMENT_REQUIRED_MESSAGE =
  '--close-wave refused — --carry-over needs the operator\'s own statement that the unfinished tasks move to the next wave. ' +
  'Pass --carry-over "<the operator\'s exact statement from this session>" next to --operator-confirmed; never infer it. Nothing was changed.';

// Statuses --carry-over may move: unfinished work only. Everything else is
// either the session sweep's (merged class, deferred, deprecated) or unknown,
// and fails closed.
const CARRIABLE_STATUSES = new Set([...IN_FLIGHT_STATUSES, 'planned', 'qa_passed']);

/** "T-001 (planned), T-002 (dev_done)" — the one list form the summary, trailer and log line share. */
function formatCarriedList(carried) {
  return carried.map((t) => `${t.id} (${t.status})`).join(', ');
}

/**
 * T-979: classify the entries left in Active tasks for a --carry-over run.
 * Returns { carried, swept, unrecognised } with every entry in TASK_STATUS.md order.
 */
function classifyForCarryOver(remaining) {
  const carried = [];
  const swept = [];
  const unrecognised = [];
  for (const t of remaining) {
    if (ALREADY_TERMINAL_STATUSES.has(t.status) || TERMINAL_SKIP_STATUSES.has(t.status)) swept.push(t);
    else if (CARRIABLE_STATUSES.has(t.status)) carried.push(t);
    else unrecognised.push(t);
  }
  return { carried, swept, unrecognised };
}

/**
 * T-978: split the entries left in Active tasks into the ones --close-session's
 * sweep moves out (the merged class and the deferred/deprecated pair — the same
 * two sets the session sweep itself uses) and the unfinished ones it never moves.
 */
function splitActiveEntries(remaining) {
  const swept = [];
  const unfinished = [];
  for (const t of remaining) {
    (ALREADY_TERMINAL_STATUSES.has(t.status) || TERMINAL_SKIP_STATUSES.has(t.status) ? swept : unfinished).push(t.id);
  }
  return { swept, unfinished };
}

/** Guidance lines for refusal (b); the swept and unfinished groups never share a line. */
function buildActiveTasksGuidance(remaining) {
  const { swept, unfinished } = splitActiveEntries(remaining);
  const lines = [];
  if (swept.length > 0) {
    lines.push(`Finished entries (${swept.join(', ')}): sweep them out of Active tasks with --close-session, then re-run --close-wave.`);
  }
  if (unfinished.length > 0) {
    lines.push(
      `Unfinished entries (${unfinished.join(', ')}) are never moved by the session sweep: finish each one, or run ` +
      `./scripts/mavp-operator --rescope-task <T-NNN> --status deferred for it ` +
      `(the deferral replaces the task's status and takes the entry out of Active tasks), then re-run --close-wave.`
    );
    // T-979: the third way out, with its precondition.
    lines.push(
      'Or, only when the operator has stated that these unfinished entries move to the next wave as they are, re-run with --carry-over: ' +
      'on the agent path --carry-over "<the operator\'s exact statement>" next to --operator-confirmed, at a terminal --carry-over alone ' +
      '(the entries are listed before the prompt). Precondition: that statement, and no finished entry left in Active tasks.'
    );
  }
  lines.push('Nothing was changed.');
  return lines;
}

function parseArgs(argv) {
  const args = {
    interactive: false,
    nonInteractive: false,
    operatorConfirmedPresent: false,
    operatorConfirmed: '',
    nextGoal: undefined,
    carryOverPresent: false,
    carryOver: '',
  };
  // A value is the next token unless it is missing or looks like another flag —
  // `--operator-confirmed --next-goal x` must read as an EMPTY statement.
  const valueAfter = (i) => (i + 1 < argv.length && !String(argv[i + 1]).startsWith('--') ? String(argv[i + 1]) : '');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--interactive') {
      args.interactive = true;
    } else if (argv[i] === '--non-interactive') {
      args.nonInteractive = true;
    } else if (argv[i] === '--operator-confirmed') {
      args.operatorConfirmedPresent = true;
      args.operatorConfirmed = valueAfter(i);
      if (args.operatorConfirmed !== '') i++;
    } else if (argv[i] === '--carry-over') {
      args.carryOverPresent = true;
      args.carryOver = valueAfter(i);
      if (args.carryOver !== '') i++;
    } else if (argv[i] === '--next-goal') {
      const v = valueAfter(i);
      if (v !== '') { args.nextGoal = v; i++; }
    }
  }
  return args;
}

function refuse(lines) {
  for (const line of [].concat(lines)) console.error(line);
  process.exitCode = 1;
}

/** One-line, trailer-safe form of a free-text value (no newlines). */
function oneLine(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

/**
 * Find the parked_waves entry (a "Wave N — reason" string) for wave N, or null.
 * Returns { reason } — the text after the first dash separator, or the whole
 * entry when it carries none.
 */
function findParkedEntry(parkedWaves, waveNumber) {
  if (!Array.isArray(parkedWaves)) return null;
  const re = new RegExp(`^\\s*Wave\\s+${waveNumber}\\b`, 'i');
  for (const entry of parkedWaves) {
    const text = typeof entry === 'string' ? entry : '';
    if (re.test(text)) {
      const m = text.match(/^\s*Wave\s+\d+\s*[—–-]+\s*(.*)$/i);
      return { reason: m && m[1].trim() ? m[1].trim() : text.trim() };
    }
  }
  return null;
}

function gitSyncLine() {
  const r = spawnSync('git', ['-C', ROOT, 'status', '-sb'], { encoding: 'utf8' });
  if (r.status !== 0 || !r.stdout) return null;
  const first = r.stdout.split(/\r?\n/)[0];
  return first ? first.replace(/^##\s*/, '') : null;
}

function tryGitPush() {
  try {
    execSync('git push', { cwd: ROOT, stdio: 'inherit' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Ask one question on a shared readline interface. Resolves null when the
 * input closes first (EOF on a piped stdin) so an unanswered confirmation is a
 * clean abort instead of a silent process exit.
 */
function makeAsker(rl) {
  let closed = false;
  rl.on('close', () => { closed = true; });
  return (question) => new Promise((resolve) => {
    if (closed) { resolve(null); return; }
    const onClose = () => resolve(null);
    rl.once('close', onClose);
    rl.question(question, (answer) => {
      rl.removeListener('close', onClose);
      resolve(answer);
    });
  });
}

const CLOSE_WAVE_USAGE = [
  'Usage: ./scripts/mavp-operator --close-wave [--interactive] [--operator-confirmed "statement"] [--carry-over ["statement"]] [--next-goal "text"]',
  '',
  'The ONLY wave-advance path. Terminal path: the operator types the wave number.',
  'Agent path: --operator-confirmed "<the operator\'s statement, verbatim>" is required.',
  'Run --close-session first: it sweeps merged tasks out of Active tasks. Unfinished entries it never moves: finish them or run --rescope-task T-NNN --status deferred.',
  '--carry-over: opt in to moving the unfinished entries (planned, qa_passed, in-flight) into the next wave intact. Agent path: --carry-over "<the operator\'s statement that they move>" is required next to --operator-confirmed; terminal path: the entries are listed before the prompt.',
  'The terminal path needs a real terminal: --interactive with piped stdin is refused (run it at a terminal, or use the agent path).',
  '--help prints this text and exits 0 before reading or writing anything.',
];

async function main() {
  // T-917: help first, before the identity header's read of PROCESS_STATE.json.
  if (handleHelpFlag(CLOSE_WAVE_USAGE)) return;

  printRepoIdentityHeader(ROOT, { mutating: true });

  const rootGuard = guardMutatingRoot(ROOT, '--close-wave');
  if (rootGuard.blocked) {
    process.exitCode = 1;
    return;
  }

  const args = parseArgs(process.argv.slice(2));
  // T-987: the terminal path needs a real terminal. This is the guard. Its limit:
  // a terminal check does not prove a person is present, and the agent-path
  // statements (--operator-confirmed, --carry-over) remain recorded claims the
  // command cannot verify. It stops the piped route, not a determined caller.
  const decision = decideConfirmationPath({
    interactive: args.interactive,
    nonInteractive: args.nonInteractive,
    isTTY: process.stdin.isTTY,
    override: process.env[PIPED_TERMINAL_OVERRIDE_ENV],
  });
  if (decision.path === 'refused') {
    refuse(decision.message);
    return;
  }
  const terminalPath = decision.path === 'terminal';
  const statement = oneLine(args.operatorConfirmed);

  // Refusal (a) — agent path needs the operator's statement. Checked before
  // anything is read so nothing can be written on this path.
  if (!terminalPath && statement === '') {
    refuse(OPERATOR_CONFIRMATION_REQUIRED_MESSAGE);
    return;
  }

  // T-979: the agent path needs the operator's statement for the carry-over too.
  const carryOver = args.carryOverPresent;
  const carryStatement = oneLine(args.carryOver);
  if (carryOver && !terminalPath && carryStatement === '') {
    refuse(CARRY_OVER_STATEMENT_REQUIRED_MESSAGE);
    return;
  }

  let ps = {};
  try {
    ps = JSON.parse(fs.readFileSync(PROCESS_STATE_JSON, 'utf8'));
  } catch (e) {
    refuse(`--close-wave refused — cannot read PROCESS_STATE.json (${e.message}); nothing was changed.`);
    return;
  }
  const waveN = Number(ps.wave) || 1;

  // Refusal (b) — Active tasks must be empty; --close-session is the sweep.
  const taskStatusContent = fs.existsSync(TASK_STATUS_MD) ? fs.readFileSync(TASK_STATUS_MD, 'utf8') : '';
  const remaining = parseActiveTasks(taskStatusContent);
  let carried = [];
  if (carryOver && remaining.length > 0) {
    const cls = classifyForCarryOver(remaining);
    if (cls.swept.length > 0 || cls.unrecognised.length > 0) {
      const lines = [
        `--close-wave refused — --carry-over cannot move every entry in TASK_STATUS.md's Active tasks:`,
        ...[...cls.swept, ...cls.unrecognised].map((t) => `  ${t.id} still ${t.status}`),
      ];
      if (cls.swept.length > 0) {
        lines.push(`Finished entries (${cls.swept.map((t) => t.id).join(', ')}): sweep them out of Active tasks with --close-session first, then re-run --close-wave with --carry-over.`);
      }
      if (cls.unrecognised.length > 0) {
        lines.push(`Entries at an unrecognised status (${cls.unrecognised.map((t) => t.id).join(', ')}) are never carried: correct the status, or defer the task, then re-run.`);
      }
      lines.push('Nothing was changed.');
      refuse(lines);
      return;
    }
    carried = cls.carried;
  } else if (remaining.length > 0) {
    refuse([
      `--close-wave refused — wave ${waveN} still has entries in TASK_STATUS.md's Active tasks:`,
      ...remaining.map((t) => `  ${t.id} still ${t.status}`),
      ...buildActiveTasksGuidance(remaining),
    ]);
    return;
  }

  // Refusal (c) — a goal must exist unless the wave is parked (parked waves
  // waive the goal requirement).
  const goalText = typeof ps.wave_goal === 'string' && ps.wave_goal.trim() !== '' ? ps.wave_goal : null;
  const parked = findParkedEntry(ps.parked_waves, waveN);
  if (goalText === null && !parked) {
    refuse([
      `--close-wave refused — wave ${waveN} has no wave_goal and is not listed in parked_waves, so there is nothing to confirm as met.`,
      'Record the goal with --set-wave-goal "<goal>" first, then re-run --close-wave. Nothing was changed.',
    ]);
    return;
  }

  // Refusal (d) — the T-438 contract: validator exit 2 blocks, with no mutation.
  const validatorResult = runValidator();
  if (validatorResult.code === 2) {
    refuse([
      `--close-wave refused — validator exit 2 (repair required); nothing was changed.`,
      String(validatorResult.output || '').trim(),
    ].filter(Boolean));
    return;
  }
  // T-1046: a validator that gave no verdict blocks exactly like exit 2.
  if (validatorResult.notRun) {
    refuse([
      `--close-wave refused — the validator did not run (${validatorResult.reason}), so nothing was checked; nothing was changed.`,
      'Run ./scripts/mavp-operator --validate, then re-run --close-wave.',
      String(validatorResult.output || '').trim(),
    ].filter(Boolean));
    return;
  }

  const backlogBefore = fs.existsSync(BACKLOG_MD) ? fs.readFileSync(BACKLOG_MD, 'utf8') : '';
  const mergedTitles = parseActiveWaveMergedTitles(backlogBefore, waveN);
  // T-979: the carried ids with their statuses are part of the wave record.
  const carryList = carried.length > 0 ? formatCarriedList(carried) : null;
  const autoSummary = buildAutoSummary(waveN, mergedTitles)
    + (carryList !== null ? ` Carried over to wave ${waveN + 1}: ${carried.length} task(s) — ${carryList}.` : '');
  // T-910: a parked wave is recorded as parked in the Wave-Goal trailer and the
  // log line even when a goal is set — the operator's confirmation on a parked
  // wave closes it, it does not claim the goal was met. A non-empty goal rides
  // along in a separate Parked-Goal trailer that makes no such claim.
  const goalForTrailer = parked ? `parked — ${parked.reason}` : goalText;
  const parkedGoal = parked && goalText !== null ? oneLine(goalText) : null;

  let nextGoal = args.nextGoal;
  let confirmationLabel = statement;
  let rl = null;
  let ask = null;

  if (terminalPath) {
    console.log(`\n${BOLD}MavP Close Wave${RESET}\n`);
    if (decision.overrideInEffect) console.log(`${YELLOW}${PIPED_OVERRIDE_NOTICE}${RESET}\n`);
    if (parked) {
      console.log(`Wave ${waveN} is parked — ${parked.reason}`);
      if (parkedGoal !== null) console.log(`Wave ${waveN} recorded goal (not confirmed as met): ${parkedGoal}`);
    } else {
      console.log(`Wave ${waveN} goal: ${goalText}`);
    }
    console.log(autoSummary);
    if (carryList !== null) {
      console.log(`\nCarrying over ${carried.length} unfinished task(s) into wave ${waveN + 1}; their Active tasks entries stay as they are:`);
      for (const t of carried) console.log(`  ${t.id} ${t.status}`);
    }
    const receipt = buildSuiteReceiptLine(ROOT);
    if (receipt) console.log(receipt);
    const sync = gitSyncLine();
    if (sync) console.log(`${DIM}git: ${sync}${RESET}`);
    console.log('');

    rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    ask = makeAsker(rl);
    const carryPrompt = carryList !== null ? ` and carry over ${carried.length} unfinished task(s)` : '';
    const typed = await ask(parked
      ? `Type the wave number (${waveN}) to confirm closing this parked wave${carryPrompt}: `
      : `Type the wave number (${waveN}) to confirm its goal is met and close it${carryPrompt}: `);
    if (typed === null || typed.trim() !== String(waveN)) {
      if (rl) rl.close();
      console.log(`\nAborted — wave number not confirmed; nothing was changed.`);
      process.exitCode = 1;
      return;
    }
    const goalAnswer = await ask(`Goal for wave ${waveN + 1} (Enter to leave unset): `);
    const trimmed = goalAnswer === null ? '' : goalAnswer.trim();
    nextGoal = trimmed ? trimmed : undefined;
    confirmationLabel = decision.label;
  }
  const carryLabel = terminalPath ? decision.label : carryStatement;

  // --- mutation (confirmation obtained; every gate passed) ------------------
  // Archive the Active Wave heading FIRST: the lib helper writes nothing when
  // it refuses (multiple Active Wave headings), so a refusal here still leaves
  // PROCESS_STATE.json untouched.
  const archiveResult = archiveActiveWaveInBacklog(BACKLOG_MD, waveN, carried.length > 0 ? { carryIds: carried.map((t) => t.id) } : undefined);
  if (!archiveResult.ok) {
    if (rl) rl.close();
    refuse([`--close-wave refused — BACKLOG.md wave archive failed; nothing was changed:`, archiveResult.warning]);
    return;
  }
  if (archiveResult.archived) {
    console.log(`${GREEN}✓ BACKLOG.md — Wave ${waveN} heading archived${RESET}`);
    if (carryList !== null) console.log(`${GREEN}✓ BACKLOG.md — ${carried.length} unfinished task block(s) carried into the fresh Active Wave${RESET}`);
  } else if (archiveResult.warning) {
    console.log(`${YELLOW}⚠ ${archiveResult.warning}${RESET}`);
  }

  const { wave: newWave } = updateProcessStateJson(null, true, nextGoal, { waveSummary: autoSummary });
  console.log(`${GREEN}✓ PROCESS_STATE.json updated — wave → ${newWave}${RESET}`);
  generateProcessStateMd(PROCESS_STATE_JSON, PROCESS_STATE_MD);
  console.log(`${GREEN}✓ PROCESS_STATE.md regenerated from JSON${RESET}`);
  console.log(`  ${DIM}wave_summary written: ${autoSummary}${RESET}`);

  // Commit: subject `chore: close wave N`, trailers in the final paragraph.
  let closeHash = null;
  const subject = `chore: close wave ${waveN}`;
  const trailers = `Operator-Confirmed: ${confirmationLabel}\nWave-Goal: ${oneLine(goalForTrailer)}`
    + (parkedGoal !== null ? `\nParked-Goal: ${parkedGoal}` : '')
    + (carryList !== null ? `\nCarry-Over-Confirmed: ${carryLabel}\nCarried-Over: ${carryList}` : '');
  const addRes = spawnSync('git', ['-C', ROOT, 'add', '-u'], { encoding: 'utf8' });
  const commitRes = addRes.status === 0
    ? spawnSync('git', ['-C', ROOT, 'commit', '-m', subject, '-m', trailers], { encoding: 'utf8' })
    : addRes;
  if (commitRes.status === 0) {
    console.log(`${GREEN}✓ Wave close committed${RESET}`);
    const head = spawnSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' });
    if (head.status === 0) closeHash = head.stdout.trim();
  } else {
    const msg = `${commitRes.stdout || ''}${commitRes.stderr || ''}`.trim();
    console.log(`${YELLOW}⚠ git commit failed: ${msg}${RESET}`);
    process.exitCode = 1;
  }

  // The EXECUTION_LOG.md line the Main Agent pastes. Deliberately avoids the
  // literal evidence-key form (the key, a colon and a hash) — a bare hash only.
  if (closeHash) {
    console.log(`\n${BOLD}EXECUTION_LOG line:${RESET}`);
    const recorded = parkedGoal !== null ? ` — recorded goal, not confirmed as met: "${parkedGoal}"` : '';
    const carriedNote = carryList !== null ? ` — carry-over-confirmed: "${carryLabel}" — carried over: ${carryList}` : '';
    console.log(`wave close: W${waveN} → W${newWave} — goal: "${oneLine(goalForTrailer)}"${recorded} — operator-confirmed: "${confirmationLabel}"${carriedNote} — close commit ${closeHash}`);
  }

  if (terminalPath) {
    const suiteReceiptLine = buildSuiteReceiptLine(ROOT);
    if (suiteReceiptLine) console.log(`\n${suiteReceiptLine}`);
    const pushAnswer = await ask('Run git push? [Y/n]: ');
    rl.close();
    if (pushAnswer !== null && pushAnswer.trim().toLowerCase() !== 'n') {
      console.log('');
      if (tryGitPush()) {
        console.log(`${GREEN}✓ Pushed${RESET}`);
        console.log(CI_CHECK_POST_PUSH_LINE);
      } else {
        console.log(`${YELLOW}⚠ Push failed or skipped — push manually if needed${RESET}`);
      }
    } else {
      console.log(`${DIM}Push skipped — remember to push the wave close${RESET}`);
    }
  } else {
    console.log(`\n${CYAN}${BOLD}Run \`git push\` to publish the wave close${RESET}${CI_CHECK_REMINDER_SUFFIX}`);
    const suiteReceiptLine = buildSuiteReceiptLine(ROOT);
    if (suiteReceiptLine) console.log(suiteReceiptLine);
  }

  console.log(`\n${BOLD}Wave ${waveN} closed — wave ${newWave} open${RESET}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`close-wave failed: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { OPERATOR_CONFIRMATION_REQUIRED_MESSAGE, CARRY_OVER_STATEMENT_REQUIRED_MESSAGE, classifyForCarryOver, splitActiveEntries, buildActiveTasksGuidance, parseArgs, findParkedEntry, TERMINAL_CONFIRMATION_LABEL, PIPED_TERMINAL_OVERRIDE_ENV, PIPED_OVERRIDE_CONFIRMATION_LABEL, TERMINAL_REQUIRED_MESSAGE, decideConfirmationPath };
