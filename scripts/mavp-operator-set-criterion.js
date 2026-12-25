#!/usr/bin/env node

/**
 * mavp-operator-set-criterion.js (T-1102)
 *
 * Replace or append one numbered acceptance criterion of a registered task.
 *
 * Usage:
 *   ./scripts/mavp-operator --set-criterion T-NNN <number> --file <path>
 *   ./scripts/mavp-operator --set-criterion T-NNN --append --file <path>
 *
 * The marker rule and the pure parse, replace and append functions live in
 * mavp-operator-lib.js. This script reads the text file, checks the task,
 * splices the new field into the task's own block of BACKLOG.md (no other
 * artifact is written), regenerates the context bundle and runs the validator
 * once. A refusal exits 1 with nothing written; after the write the exit code
 * is that of the other ritual commands (reportValidatorAfterWrite()).
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = process.env.MAVERICKS_PROJECT_ROOT || path.resolve(__dirname, '..');
const BACKLOG_MD = path.join(ROOT, 'BACKLOG.md');
const TASK_STATUS_MD = path.join(ROOT, 'TASK_STATUS.md');

const {
  printRepoIdentityHeader,
  guardMutatingRoot,
  handleHelpFlag,
  locateTaskBlock,
  extractBlockField,
  readBlockParagraphField,
  findCriteriaPastField,
  parseNumberedCriteria,
  joinCriterionLines,
  replaceNumberedCriterion,
  appendNumberedCriterion,
  writeContextBundle,
  runValidatorCommand,
  reportValidatorAfterWrite,
  safeText,
  readUtf8,
  writeUtf8,
} = require('./mavp-operator-lib.js');
// The one list of statuses past re-scoping; --apply-decomposition --onto owns it.
const { ONTO_REFUSED_STATUSES } = require('./mavp-operator-apply-decomposition.js');

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';

const FIELD_LABEL = 'Acceptance criteria';
const CONTEXT_WORDS = 5;
const FIRST_WORDS = 6;

const SET_CRITERION_USAGE = [
  'Usage: ./scripts/mavp-operator --set-criterion T-NNN <number> --file <path>',
  '       ./scripts/mavp-operator --set-criterion T-NNN --append --file <path>',
  '',
  'Replaces one numbered acceptance criterion, or appends the next one, in the task\'s BACKLOG.md block.',
  'A marker is "(", digits, ")" at the start of the field or after a space, followed by a space or the end.',
  'The field must have markers that start at 0 or 1, rise by one and occur once each.',
  'The file holds the criterion text without its number; its lines are joined into one.',
  '--help prints this text and exits 0 before reading or writing anything.',
];

/** A refusal: the lines go to stderr, exit 1, and the caller writes nothing. */
function refuse(...lines) {
  for (const line of lines) console.error(`${RED}${line}${RESET}`);
  process.exitCode = 1;
}

/** @returns {{taskId: string, number: (number|null), file: string}|{error: string}} */
function parseArgs(argv) {
  const positional = [];
  let file = null;
  let append = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--append') {
      append = true;
    } else if (arg === '--file') {
      if (file !== null) return { error: '--file was given more than once' };
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) return { error: '--file needs a path' };
      file = argv[++i];
    } else if (arg.startsWith('--')) {
      return { error: `unknown option ${safeText(arg)}` };
    } else {
      positional.push(arg);
    }
  }
  const [rawId, rawNumber, ...extra] = positional;
  if (!rawId) return { error: 'a task id is required' };
  const taskId = rawId.toUpperCase();
  if (!/^T-\d+$/.test(taskId)) return { error: `invalid task id "${safeText(rawId)}" (expected T-NNN)` };
  if (extra.length > 0) return { error: `unexpected argument "${safeText(extra[0])}"` };
  if (append && rawNumber !== undefined) return { error: 'give a criterion number or --append, not both' };
  if (!append && rawNumber === undefined) return { error: 'give a criterion number or --append' };
  if (!append && !/^\d+$/.test(rawNumber)) return { error: `"${safeText(rawNumber)}" is not a criterion number` };
  if (file === null) return { error: '--file <path> is required' };
  return { taskId, number: append ? null : Number(rawNumber), file };
}

/** One occurrence of a marker with the words around it. */
function describeOccurrence(field, marker) {
  const words = (text) => text.split(/\s+/).filter(Boolean);
  const before = words(field.slice(0, marker.index)).slice(-CONTEXT_WORDS);
  const after = words(field.slice(marker.index + marker.token.length)).slice(0, CONTEXT_WORDS);
  return safeText([...before, marker.token, ...after].join(' '));
}

/** The lines of the refusal for a field that does not parse. */
function unparsedLines(taskId, field, parsed) {
  if (parsed.kind === 'none') {
    return [`set-criterion: the ${FIELD_LABEL} of ${taskId} hold no numbered criterion; nothing was written.`];
  }
  const [first, second] = parsed.offending;
  let reason;
  if (parsed.kind === 'duplicate') {
    reason = parsed.offending
      .map((n) => `marker (${n}) occurs ${parsed.markers.filter((m) => m.number === n).length} times`)
      .join(', ');
  } else if (parsed.kind === 'start') {
    reason = `the first marker is (${first}), and markers must start at 0 or 1`;
  } else {
    reason = `marker (${second}) follows (${first}), and markers must rise by one`;
  }
  const shown = parsed.markers.filter((m) => parsed.offending.includes(m.number));
  return [
    `set-criterion: the ${FIELD_LABEL} of ${taskId} do not parse: ${reason}.`,
    ...shown.map((m) => `  (${m.number}) in: "... ${describeOccurrence(field, m)} ..."`),
    `Rewrite the whole field with --apply-decomposition --onto ${taskId}. Nothing was written.`,
  ];
}

/** A criterion for the report: line breaks kept and indented, control characters visible. */
function printable(text) {
  return text.split(/\r?\n/).map(safeText).join('\n          ');
}

function main() {
  // Help first, before the identity header's read of PROCESS_STATE.json (T-917).
  if (handleHelpFlag(SET_CRITERION_USAGE)) return;

  printRepoIdentityHeader(ROOT, { mutating: true });

  const rootGuard = guardMutatingRoot(ROOT, '--set-criterion');
  if (rootGuard.blocked) {
    process.exitCode = 1;
    return;
  }

  const args = parseArgs(process.argv.slice(2));
  if (args.error) {
    refuse(`set-criterion: ${args.error}; nothing was written.`, ...SET_CRITERION_USAGE.slice(0, 2));
    return;
  }
  const { taskId, number, file } = args;

  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    refuse(`set-criterion: cannot read the text file ${safeText(file)} (${err.code || safeText(err.message)}); nothing was written.`);
    return;
  }
  if (!joinCriterionLines(text)) {
    refuse(`set-criterion: the text file ${safeText(file)} is empty; nothing was written.`);
    return;
  }

  if (!fs.existsSync(BACKLOG_MD)) {
    refuse(`set-criterion: BACKLOG.md not found at ${safeText(BACKLOG_MD)}; nothing was written.`);
    return;
  }
  const backlog = readUtf8(BACKLOG_MD);
  const taskStatus = fs.existsSync(TASK_STATUS_MD) ? readUtf8(TASK_STATUS_MD) : '';

  // The task: one heading in BACKLOG.md, at most one in TASK_STATUS.md, and in
  // neither file a status the --onto path refuses.
  const location = locateTaskBlock(backlog, taskId);
  const statusLocation = locateTaskBlock(taskStatus, taskId);
  if (location.count === 0) {
    refuse(`set-criterion: ${taskId} has no heading in BACKLOG.md; nothing was written.`);
    return;
  }
  for (const [name, loc] of [['BACKLOG.md', location], ['TASK_STATUS.md', statusLocation]]) {
    if (loc.count > 1) {
      refuse(`set-criterion: ${taskId} has a duplicated heading in ${name}; nothing was written.`);
      return;
    }
    if (loc.count === 0) continue;
    const status = String(extractBlockField(loc.rawBlock, 'Status') || '').split(/\s+/)[0].toLowerCase();
    if (ONTO_REFUSED_STATUSES.includes(status)) {
      refuse(`set-criterion: ${taskId} has status ${status} in ${name}; a task in ${ONTO_REFUSED_STATUSES.join(', ')} cannot be changed. Nothing was written.`);
      return;
    }
  }

  const block = location.rawBlock;
  const field = readBlockParagraphField(block, FIELD_LABEL);
  if (!field) {
    refuse(`set-criterion: ${taskId} has no ${FIELD_LABEL} field in BACKLOG.md; nothing was written.`);
    return;
  }

  const cutLine = findCriteriaPastField(block, field.end);
  if (cutLine !== null) {
    refuse(`set-criterion: the ${FIELD_LABEL} of ${taskId} seem to continue after the line that ended the field: "${safeText(cutLine)}". Edit the BACKLOG.md block by hand so that all numbered criteria sit inside the field, then run the command again. Nothing was written.`);
    return;
  }

  const result = number === null
    ? appendNumberedCriterion(field.value, text)
    : replaceNumberedCriterion(field.value, number, text);
  if (!result.ok) {
    if (result.reason === 'unparsed') {
      refuse(...unparsedLines(taskId, field.value, result.parsed));
    } else if (result.reason === 'marker_in_text') {
      refuse(`set-criterion: the text holds the marker-shaped token ${result.token}; write the reference in words (for example "criterion ${result.token.slice(1, -1)}"). Nothing was written.`);
    } else if (result.reason === 'no_such_number') {
      refuse(`set-criterion: ${taskId} has no criterion (${number}); its markers are ${result.numbers.map((n) => `(${n})`).join(', ')}. Nothing was written.`);
    } else {
      refuse(`set-criterion: the text file ${safeText(file)} is empty; nothing was written.`);
    }
    return;
  }

  const newBlock = block.slice(0, field.start) + result.field + block.slice(field.end);
  // The field must read back as written: a text that lands at the start of a
  // line and reads as a field or a heading would cut the field there.
  const readBack = readBlockParagraphField(newBlock, FIELD_LABEL);
  if (!readBack || readBack.value !== result.field) {
    refuse('set-criterion: the text would start a line that reads as the next field or a heading; reword its beginning. Nothing was written.');
    return;
  }
  writeUtf8(BACKLOG_MD, backlog.slice(0, location.startIndex) + newBlock + backlog.slice(location.endIndex));

  const written = parseNumberedCriteria(result.field).criteria;
  const changed = number === null ? written[written.length - 1].number : number;
  console.log(`${GREEN}${taskId}: criterion (${changed}) ${number === null ? 'appended' : 'replaced'} in BACKLOG.md${RESET}`);
  console.log(`  before: ${result.before === null ? '(none)' : printable(result.before)}`);
  console.log(`  after:  ${printable(result.after)}`);
  console.log('Criteria now:');
  for (const criterion of written) {
    const words = criterion.body.split(/\s+/).filter(Boolean);
    const first = words.slice(0, FIRST_WORDS).join(' ');
    console.log(`  (${criterion.number}) ${safeText(first)}${words.length > FIRST_WORDS ? ' ...' : ''}`);
  }

  // Context prefetch bundle (.mavp/context/T-NNN.md): best effort, never fatal.
  const bundle = writeContextBundle(taskId, { root: ROOT, backlogPath: BACKLOG_MD, taskStatusPath: TASK_STATUS_MD });
  if (bundle.ok) {
    console.log(`${GREEN}Context bundle regenerated: .mavp/context/${taskId}.md${RESET}`);
  } else {
    console.log(`${DIM}(context bundle not regenerated: ${bundle.reason})${RESET}`);
  }

  console.log('');
  process.exitCode = reportValidatorAfterWrite(runValidatorCommand({ root: ROOT }), { green: GREEN, yellow: YELLOW, red: RED, reset: RESET });
}

main();
