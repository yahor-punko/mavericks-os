#!/usr/bin/env node

/**
 * mavp-operator-apply-decomposition.js
 *
 * Reads a structured decomposition block (from FILE or stdin) and inserts
 * all tasks into BACKLOG.md and TASK_STATUS.md atomically.
 *
 * Block format (see docs/ARCHITECT_OUTPUT.md):
 *   <!-- mavp-decomposition-start -->
 *   title: Task title here
 *   owner_role: developer
 *   depends_on: —
 *   verification_type: runtime
 *   problem: One-sentence problem description.
 *   proposed_solution: Optional; the architect's chosen approach.
 *   acceptance_criteria: What done looks like.
 *   evidence_expected: commit: <hash> branch: <name>
 *   ---
 *   title: Another task
 *   ...
 *   <!-- mavp-decomposition-end -->
 * The block is read with LF or CRLF line endings, or both.
 *
 * Usage:
 *   ./scripts/mavp-operator --apply-decomposition [FILE] [--repo <name>]
 *   echo "<block>" | ./scripts/mavp-operator --apply-decomposition
 *   ./scripts/mavp-operator --apply-decomposition [FILE] --onto T-5,new
 *
 * Repo (T-1083): every task the run registers or re-scopes gets one - a
 * non-empty per-task `repo:` value, else the batch --repo value, else the only
 * entry of docs/REPO_MAP.md. A re-scoped task that already declares a repo
 * keeps it when the first two are absent. A bracket-wrapped template
 * placeholder counts as absent in every source (see isRepoPlaceholder). A task
 * left with no repo refuses the whole run, exit 1, before any write, in both
 * paths.
 *
 * depends_on (T-857, T-1022): an entry resolves to a task id, or to the title of
 * exactly one other task of the block (a title may hold commas; the longest run
 * of comma-separated fragments wins). Any other entry refuses the whole run,
 * exit 1, before any write, in both paths. An entry that is the id its own task
 * receives (its placeholder, the same id written out, or under --onto the id of
 * the task itself) names the task itself and refuses the same way (T-1110).
 *
 * Already registered (T-1110): a task the run would register as new (every task
 * without --onto, each `new` entry with it) refuses the whole run, exit 1,
 * before any write, when its `ref:` is a task id that has a heading in
 * BACKLOG.md or TASK_STATUS.md, or else when its title is that of an open task
 * of the Active Wave of BACKLOG.md (tasks the run re-scopes are left out). A
 * placeholder in a title stands for any task id in that comparison.
 *
 * Placeholders (T-1101): a task may carry `ref:` with a `T-new-<digits>` value.
 * Once ids are assigned, and before depends_on is resolved, every placeholder in
 * every field value becomes the id of the task that binds it (bound by the `ref:`
 * key, never by position), and a FILE that holds placeholders is rewritten in
 * place after the state files are written. A `ref:` that is already a task id
 * binds nothing: it is ignored for a re-scoped task and for an id no file holds,
 * and refuses a new registration otherwise (see above). A placeholder no task binds, two tasks with one ref, any other ref
 * value and a FILE that holds placeholders and cannot be written refuse the
 * whole run, exit 1, before any write, in both paths.
 *
 * --onto LIST (T-912) re-scopes already-registered tasks from the block in
 * place instead of registering them: LIST has exactly one comma-separated
 * entry per task of the block, each an existing task id (re-scope that task)
 * or the literal `new` (register under the next id, as without --onto).
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  readUtf8,
  writeUtf8,
  getNextTaskId,
  insertIntoActiveWave,
  insertIntoActiveTasks,
  updateLastTaskId,
  writeContextBundle,
  buildTaskStatusEntry,
  printRepoIdentityHeader,
  guardMutatingRoot,
  normalizeDeployField,
  locateTaskBlock,
  extractBlockField,
  setBlockField,
  removeBlockField,
  setBlockParagraphField,
  handleHelpFlag,
  parseRepoMap,
  parseAllTaskBlocks,
  safeText,
  ARCHIVABLE_TERMINAL_STATUSES,
  TERMINAL_SKIP_STATUSES,
  VALIDATOR_PATH,
  runValidatorCommand,
  VALIDATOR_VERDICT,
  VALIDATOR_NOT_RUN_EXIT_CODE,
  formatValidatorNotRunAfterWrite,
} = require('./mavp-operator-lib.js');

const ROOT = process.env.MAVERICKS_PROJECT_ROOT || path.resolve(__dirname, '..');
const BACKLOG_MD = path.join(ROOT, 'BACKLOG.md');
const TASK_STATUS_MD = path.join(ROOT, 'TASK_STATUS.md');
const PROCESS_STATE_JSON = path.join(ROOT, 'PROCESS_STATE.json');

// T-1045: the validator beside the lib this script loaded.
const VALIDATOR = VALIDATOR_PATH;

// The five verification types a decomposition task may declare. Deliberately
// local: the lib's and quick-merge's own (narrower) sets are untouched (T-837).
const APPLY_VERIFICATION_TYPES = ['artifact', 'runtime', 'unit', 'visual', 'manual'];

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';
const CYAN = '\x1b[36m';

/**
 * Read input from a file path or from stdin (piped/redirected).
 */
function readInput(filePath) {
  if (filePath) {
    if (!fs.existsSync(filePath)) {
      console.error(`${RED}File not found: ${filePath}${RESET}`);
      process.exit(1);
    }
    return readUtf8(filePath);
  }
  // Read stdin by fd 0: a Node parent passes a socket, which Linux cannot open by path
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

/**
 * Extract the content between <!-- mavp-decomposition-start --> and <!-- mavp-decomposition-end -->.
 * Returns null if the delimiters are not found.
 */
function extractBlock(input) {
  const startMarker = '<!-- mavp-decomposition-start -->';
  const endMarker = '<!-- mavp-decomposition-end -->';
  const startIdx = input.indexOf(startMarker);
  const endIdx = input.indexOf(endMarker);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    return null;
  }
  return input.slice(startIdx + startMarker.length, endIdx);
}

/**
 * Parse a single task block (key: value lines).
 * Returns an object with all recognised fields.
 */
function parseTaskBlock(raw) {
  const task = {};
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx === -1) continue;
    const key = trimmed.slice(0, colonIdx).trim().toLowerCase();
    const value = trimmed.slice(colonIdx + 1).trim();
    // Only capture known fields
    if ([
      'title', 'owner_role', 'depends_on', 'verification_type',
      'problem', 'proposed_solution', 'acceptance_criteria', 'evidence_expected',
      'requires_ux', 'requires_security_review', 'touches', 'type', 'repo', 'deploy', 'output_doc', 'ref',
    ].includes(key)) {
      task[key] = value;
    }
  }
  return task;
}

/**
 * Split block content into individual task raw strings (by --- separator).
 * The separator line may end in LF or CRLF, and so may the line before it.
 */
function splitTasks(blockContent) {
  return blockContent
    .split(/\r?\n---\r?\n/)
    .map(t => t.trim())
    .filter(Boolean);
}

/**
 * Validate a parsed task. Returns array of missing required field names.
 */
function validateTask(task) {
  const required = ['title', 'owner_role', 'verification_type'];
  return required.filter(f => !task[f]);
}

/**
 * Check a parsed task's verification_type against APPLY_VERIFICATION_TYPES
 * (exact comparison of the trimmed value). Returns the refusal message for an
 * unknown value, or null when the value is allowed or absent (absence is
 * validateTask()'s concern).
 */
function validateVerificationType(task) {
  if (!task || !task.verification_type) return null;
  const value = String(task.verification_type).trim();
  if (APPLY_VERIFICATION_TYPES.includes(value)) return null;
  return `apply-decomposition: task "${task.title}" — unknown verification_type "${value}" (allowed: ${APPLY_VERIFICATION_TYPES.join(', ')})`;
}

function formatTaskId(n) {
  return `T-${String(n).padStart(3, '0')}`;
}

/** The number of a task id, so `T-5` and `T-005` compare as one task. */
function taskNumber(id) {
  return parseInt(String(id).slice(2), 10);
}

/**
 * The validator's test for a template placeholder (T-412): the whole value is
 * bracket-wrapped. A comma list is one string here, as it is there, so
 * `[a], [b]` is a placeholder and `[a], name` is not.
 */
function isRepoPlaceholder(value) {
  return /^\[.*\]$/.test(value);
}

/**
 * Split a repo value on commas; an absent, empty or placeholder value gives no
 * parts. The placeholder test reads the joined parts, the text that would be
 * written, so `[a],` counts as absent too.
 */
function splitRepoValue(value) {
  const parts = String(value || '').split(',').map(s => s.trim()).filter(Boolean);
  return isRepoPlaceholder(parts.join(', ')) ? [] : parts;
}

/**
 * Resolve the effective repo value for a task and render its BACKLOG.md
 * line: a single repo renders as `- **Repo:** <name>`; two or more
 * comma-separated repos render as `- **Repos:** a, b` (matches the
 * cross-repo convention in CLAUDE.md). A per-task `repo:` field overrides
 * the batch `--repo` default; an empty or placeholder value counts as absent.
 * A task with neither gets no line - the apply paths never pass such a task here, since
 * resolveTaskRepos() fills the repo-map default or refuses the run first.
 *
 * @param {object} task - Parsed task fields (may include `repo`)
 * @param {string} [repoName] - Optional batch-level default repo name
 * @returns {string|null} Rendered `- **Repo:**`/`- **Repos:**` line, or null when neither is set
 */
function resolveRepoLine(task, repoName) {
  const own = splitRepoValue(task.repo);
  const parts = own.length > 0 ? own : splitRepoValue(repoName);
  if (parts.length === 0) return null;
  if (parts.length > 1) {
    return `- **Repos:** ${parts.join(', ')}`;
  }
  return `- **Repo:** ${parts[0]}`;
}

/** The id of the only entry of <root>/docs/REPO_MAP.md, or null (no file, none, several, or a placeholder id). */
function readSingleRepoMapId(root) {
  const ids = Object.keys(parseRepoMap(root));
  return ids.length === 1 && !isRepoPlaceholder(ids[0]) ? ids[0] : null;
}

/**
 * True when a BACKLOG.md task block declares a repo the validator counts as
 * present: a non-empty `Repo` (else `Repos`) value that is not a
 * bracket-wrapped template placeholder. An empty inline value is absent.
 */
function blockDeclaresRepo(block) {
  const value = (name) => {
    const m = block.match(new RegExp(`^- \\*\\*${name}:\\*\\*[ \\t]*(.*)$`, 'm'));
    return m ? m[1].trim() : '';
  };
  const declared = value('Repo') || value('Repos');
  return declared !== '' && !isRepoPlaceholder(declared);
}

/** The three ways to give a repo, quoted in every refusal line. */
const REPO_ACCEPTED_SOURCES = 'a "repo:" key in the block, --repo <name> for the whole batch, or a docs/REPO_MAP.md with exactly one entry';

/**
 * Resolve a repo for every task before any write (T-1083): the per-task value,
 * else the batch --repo value, else (for a re-scoped task) the repo its block
 * already declares, else the only entry of docs/REPO_MAP.md. A task the map
 * default applies to is returned as a copy carrying it in `repo`.
 *
 * @param {object[]} tasks - Parsed tasks
 * @param {string|null} [repoName] - Batch --repo value
 * @param {(index: number) => boolean} [keepsDeclaredRepo] - True for a task whose existing block already declares a repo
 * @returns {{tasks: object[], refusals: string[], defaultLine: string|null}} `refusals` non-empty: the caller prints them and writes nothing
 */
function resolveTaskRepos(tasks, repoName, keepsDeclaredRepo) {
  const refusals = [];
  const defaulted = [];
  const hasBatchRepo = splitRepoValue(repoName).length > 0;
  const mapRepo = readSingleRepoMapId(ROOT);
  const resolved = tasks.map((task, i) => {
    if (splitRepoValue(task.repo).length > 0 || hasBatchRepo) return task;
    if (keepsDeclaredRepo && keepsDeclaredRepo(i)) return task;
    if (!mapRepo) {
      refusals.push(`apply-decomposition: task "${task.title}" — no repo; give one with ${REPO_ACCEPTED_SOURCES}`);
      return task;
    }
    defaulted.push(task.title);
    return { ...task, repo: mapRepo };
  });
  const defaultLine = defaulted.length === 0 ? null
    : `apply-decomposition: Repo "${mapRepo}" taken from docs/REPO_MAP.md (its only entry) for ${defaulted.length} task(s): ${defaulted.map(t => `"${t}"`).join(', ')}`;
  return { tasks: resolved, refusals, defaultLine };
}

/**
 * Normalize a title for same-block matching: trim, collapse whitespace,
 * drop the whitespace around each comma (a title is matched over a run of
 * comma-separated fragments, so its spacing around commas cannot matter),
 * lowercase.
 */
function normalizeTitleKey(title) {
  return String(title || '').trim().replace(/\s+/g, ' ').replace(/\s*,\s*/g, ',').toLowerCase();
}

/** The four forms a depends_on entry may take, quoted in every refusal line. */
const DEPENDS_ON_ACCEPTED_FORMS = 'a task id (T-NNN), the exact title of another task in this block, a placeholder bound by a task of this block (T-new-<digits>), or an em-dash (—)';

// ---------------------------------------------------------------------------
// Placeholders (T-1101): `ref:` values that stand for not-yet-assigned ids
// ---------------------------------------------------------------------------

// A placeholder is a whole token: no ASCII letter or digit on either side, so
// the token for task 1 is never matched inside the token for task 12.
const PLACEHOLDER_RE = /(?<![A-Za-z0-9])T-new-\d+(?![A-Za-z0-9])/g;

/** Distinct placeholders of a text, in order of first appearance. */
function findPlaceholders(text) {
  return [...new Set(String(text || '').match(PLACEHOLDER_RE) || [])];
}

/** Replace every placeholder the map binds; everything else stays as it is. */
function replacePlaceholders(text, map) {
  return String(text).replace(PLACEHOLDER_RE, (token) => (map.has(token) ? map.get(token) : token));
}

const isPlaceholderRef = (ref) => findPlaceholders(ref)[0] === ref;

/** True for an existing regular file that can be opened for writing; changes nothing. */
function isRewritable(filePath) {
  try {
    if (!fs.statSync(filePath).isFile()) return false;
    fs.closeSync(fs.openSync(filePath, 'r+'));
    return true;
  } catch {
    return false;
  }
}

/**
 * Every refusal the placeholders of one run can cause, all decidable before ids
 * are assigned. Each offending token is named in exactly one line.
 *
 * @param {string} input - The whole input text, prose outside the block included
 * @param {string|null} filePath - The source FILE, or null for stdin
 * @param {object[]} tasks - Every parsed task of the block
 * @param {Set<object>} bindingTasks - The tasks that will get an id (a skipped one binds nothing)
 * @returns {string[]} Refusal lines; non-empty means the caller writes nothing
 */
function checkPlaceholders(input, filePath, tasks, bindingTasks) {
  const refusals = [];
  const carriers = new Map();
  const inBadRef = new Set();
  const named = (list) => list.map((t) => `"${t.title || '(untitled)'}"`).join(', ');

  for (const task of tasks) {
    // An empty `ref:` counts as absent; a task id is ignored.
    if (!task.ref || /^T-\d+$/i.test(task.ref)) continue;
    if (isPlaceholderRef(task.ref)) {
      if (!carriers.has(task.ref)) carriers.set(task.ref, []);
      carriers.get(task.ref).push(task);
      continue;
    }
    refusals.push(`apply-decomposition: task ${named([task])} — ref "${task.ref}" is neither a placeholder (T-new-<digits>) nor a task id (T-NNN)`);
    for (const token of findPlaceholders(task.ref)) inBadRef.add(token);
  }
  for (const [ref, holders] of carriers) {
    if (holders.length > 1) {
      refusals.push(`apply-decomposition: ref "${ref}" is carried by ${holders.length} tasks: ${named(holders)}; each task needs its own`);
    }
  }

  const present = findPlaceholders(input);
  const bound = new Set(tasks.filter((t) => bindingTasks.has(t)).map((t) => t.ref));
  for (const token of present) {
    if (bound.has(token) || inBadRef.has(token)) continue;
    const dependents = tasks.filter((t) => findPlaceholders(t.depends_on).includes(token));
    if (dependents.length > 0) {
      refusals.push(`apply-decomposition: task ${named(dependents)} — depends_on "${token}" is a placeholder no task of this block binds; use ${DEPENDS_ON_ACCEPTED_FORMS}`);
    } else {
      refusals.push(`apply-decomposition: placeholder "${token}" is bound by no task of this block (a skipped task binds nothing); give one task that "ref:" value, or describe the shape in words`);
    }
  }

  if (filePath && present.length > 0 && !isRewritable(filePath)) {
    refusals.push(`apply-decomposition: input file ${filePath} holds placeholder(s) ${present.join(', ')} and cannot be written`);
  }
  return refusals;
}

/**
 * Bind each placeholder ref to its task's id and apply the map to every field
 * value of every task.
 *
 * @param {object[]} tasks - Parsed tasks that get an id
 * @param {string[]} ids - Assigned ids, parallel to `tasks`
 * @returns {{tasks: object[], map: Map<string, string>, lines: string[]}} New task objects, the placeholder map, one mapping line per ref
 */
function bindPlaceholders(tasks, ids) {
  const map = new Map();
  tasks.forEach((task, i) => {
    if (task.ref && isPlaceholderRef(task.ref)) map.set(task.ref, ids[i]);
  });
  const lines = [];
  tasks.forEach((task, i) => {
    if (map.has(task.ref)) lines.push(`apply-decomposition: ${task.ref} -> ${ids[i]} "${replacePlaceholders(task.title, map)}"`);
  });
  const substituted = tasks.map((task) => Object.fromEntries(
    Object.entries(task).map(([key, value]) => [key, replacePlaceholders(value, map)])
  ));
  return { tasks: substituted, map, lines };
}

/**
 * Rewrite the source file with the same replacements. Latin-1 maps bytes to
 * characters one to one, so every byte outside a placeholder is kept.
 */
function rewriteSource(filePath, map) {
  if (map.size === 0) return;
  if (!filePath) {
    console.log('apply-decomposition: the text was read from stdin and not rewritten.');
    return;
  }
  try {
    fs.writeFileSync(filePath, replacePlaceholders(fs.readFileSync(filePath, 'latin1'), map), 'latin1');
    console.log(`${GREEN}✓ ${filePath} — placeholders rewritten in place${RESET}`);
  } catch (err) {
    console.error(`apply-decomposition: the state files were written but ${filePath} was not rewritten (${err.message}); apply the mapping above to it by hand`);
    process.exitCode = 1;
  }
}

/**
 * Resolve one task's depends_on text against the block's titles (T-1022).
 * The text is split on commas into fragments, and a block title is matched
 * over a run of consecutive fragments, so a title holding a comma resolves
 * inside a list. A fragment that is a task id passes through. Every complete
 * reading of the list (each run an id or a title that names exactly one other
 * task) is enumerated: none is a refusal, two readings that give different ids
 * are an ambiguity and a refusal. The longest run is tried first when the
 * entries are reported, so a title that starts another title does not hide it.
 *
 * @param {string} raw - The depends_on value
 * @param {(key: string) => {kind: string, id?: string, hits?: string}} lookup - Title lookup by normalized key
 * @param {string} selfId - The id of the task that carries the value; an id entry equal to it is the task itself
 * @param {string} written - The value as the input holds it, before placeholders became ids; refusals quote it
 * @returns {{ok: boolean, entries?: string[], problems?: Array<{text: string, why: string}>}}
 */
function resolveDependsOnList(raw, lookup, selfId, written) {
  const split = (value) => value.split(',').map(s => s.trim()).filter(Boolean);
  const frags = split(raw);
  // A placeholder and the id it stands for hold no comma, so the fragments of
  // both values pair up one to one.
  const writtenFrags = split(written);
  const n = frags.length;
  const runResult = (i, j) => {
    if (j === i + 1 && /^T-\d+$/i.test(frags[i])) {
      return taskNumber(frags[i]) === taskNumber(selfId) ? { kind: 'self' } : { kind: 'id', id: frags[i] };
    }
    return lookup(normalizeTitleKey(frags.slice(i, j).join(',')));
  };
  const writtenText = (i, j) => writtenFrags.slice(i, j).join(', ');

  // All complete readings, as id lists, de-duplicated; two distinct ones are enough to know.
  const readings = new Map();
  const walk = (i, acc) => {
    if (readings.size > 1) return;
    if (i === n) {
      readings.set(acc.join('\u0000'), acc.slice());
      return;
    }
    for (let j = n; j > i; j--) {
      const r = runResult(i, j);
      if (r.kind !== 'id' && r.kind !== 'ok') continue;
      acc.push(r.id);
      walk(j, acc);
      acc.pop();
    }
  };
  walk(0, []);
  if (readings.size === 1) return { ok: true, entries: [...readings.values()][0] };
  if (readings.size > 1) {
    return { ok: false, problems: [{ text: written.trim(), why: 'can be read as different sets of tasks (a title that holds a comma overlaps other titles)' }] };
  }

  // No complete reading: report the entries of the longest-run-first walk that fail.
  const problems = [];
  let i = 0;
  while (i < n) {
    let hit = null;
    for (let j = n; j > i; j--) {
      const r = runResult(i, j);
      if (r.kind !== 'none') { hit = { j, r }; break; }
    }
    if (!hit) {
      problems.push({ text: writtenFrags[i], why: 'matches no task id and no title in this block' });
      i += 1;
      continue;
    }
    const { j, r } = hit;
    if (r.kind === 'ambiguous') problems.push({ text: writtenText(i, j), why: `is ambiguous (title shared by ${r.hits})` });
    else if (r.kind === 'self') problems.push({ text: writtenText(i, j), why: 'names the task itself' });
    i = j;
  }
  if (problems.length === 0) problems.push({ text: written.trim(), why: 'matches no task id and no title in this block' });
  return { ok: false, problems };
}

/**
 * Name the tasks that share a title: a registered task by its id (a string), one
 * the run has not registered by its place in the block (a number).
 */
function nameTasks(shownAs) {
  const andList = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
  const names = shownAs.filter((s) => typeof s === 'string');
  const places = shownAs.filter((s) => typeof s === 'number');
  if (places.length > 0) names.push(`${places.length === 1 ? 'task' : 'tasks'} ${andList(places)} of this block`);
  return andList(names);
}

/**
 * Rewrite each task's `depends_on` so a reference to another task of the same
 * block by title becomes that task's assigned T-NNN (T-857, T-1022). Matching
 * is same-block only, normalized (trim, whitespace-collapse, case-insensitive),
 * and runs over consecutive comma-separated fragments so a title that holds a
 * comma resolves (see resolveDependsOnList). Forward references resolve too,
 * since ids for the whole batch are known up front. Entries that are task ids
 * pass through, except the task's own. Any entry that is neither another task's
 * id nor a title naming exactly one other task of the block (no match,
 * ambiguous, or the task itself) is a refusal: the caller prints `refusals` and writes nothing.
 *
 * @param {object[]} tasks - Parsed tasks, in registration order
 * @param {string[]} ids - Assigned ids, parallel to `tasks`
 * @param {object[]} [written] - The same tasks before placeholders became ids, parallel to `tasks`; refusal lines quote their title and depends_on
 * @param {Array<string|number>} [shownAs] - How a refusal names each task, parallel to `tasks`: its registered id, else its place in the block (see nameTasks)
 * @returns {{tasks: object[], warnings: string[], refusals: string[]}} New task objects (inputs untouched), warning lines (none today), one refusal line per offending entry
 */
function resolveDependsOnTitles(tasks, ids, written = tasks, shownAs = tasks.map((_, i) => i + 1)) {
  const byTitle = new Map();
  tasks.forEach((t, i) => {
    const key = normalizeTitleKey(t.title);
    if (!byTitle.has(key)) byTitle.set(key, []);
    byTitle.get(key).push(i);
  });
  const warnings = [];
  const refusals = [];
  const resolved = tasks.map((task, i) => {
    const raw = task.depends_on;
    if (!raw || !raw.trim() || ['—', '-'].includes(raw.trim())) return task;
    const lookup = (key) => {
      const hits = byTitle.get(key);
      if (!hits) return { kind: 'none' };
      if (hits.length > 1) return { kind: 'ambiguous', hits: nameTasks(hits.map((h) => shownAs[h])) };
      if (hits[0] === i) return { kind: 'self' };
      return { kind: 'ok', id: ids[hits[0]] };
    };
    const res = resolveDependsOnList(raw, lookup, ids[i], written[i].depends_on);
    if (!res.ok) {
      for (const p of res.problems) {
        refusals.push(`apply-decomposition: task "${written[i].title}" — depends_on "${p.text}" ${p.why}; use ${DEPENDS_ON_ACCEPTED_FORMS}`);
      }
      return task;
    }
    const frags = raw.split(',').map(s => s.trim()).filter(Boolean);
    if (frags.length === 1 && /^T-\d+$/i.test(frags[0])) return task;
    return { ...task, depends_on: res.entries.join(', ') };
  });
  return { tasks: resolved, warnings, refusals };
}

// ---------------------------------------------------------------------------
// Already registered (T-1110): a new registration that exists already
// ---------------------------------------------------------------------------

/** Every `### T-NNN — <title>` heading of a document, in order. */
function listTaskHeadings(markdown) {
  return [...markdown.matchAll(/^###[ \t]+(T-\d+)[ \t]+—(.*)$/gm)]
    .map(([, id, title]) => ({ id, number: taskNumber(id), title: title.trim() }));
}

/**
 * The tasks of the `## Active Wave` section of BACKLOG.md whose status is open:
 * in neither ARCHIVABLE_TERMINAL_STATUSES nor TERMINAL_SKIP_STATUSES.
 */
function listOpenActiveWaveTasks(backlog) {
  const lines = backlog.split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+Active Wave/i.test(line));
  if (start === -1) return [];
  const length = lines.slice(start + 1).findIndex((line) => /^##\s/.test(line));
  const section = lines.slice(start + 1, length === -1 ? lines.length : start + 1 + length).join('\n');
  return parseAllTaskBlocks(section).flatMap((block) => {
    const [heading] = listTaskHeadings(block);
    const status = String(extractBlockField(block, 'Status') || '').split(/\s+/)[0].toLowerCase();
    if (!heading || ARCHIVABLE_TERMINAL_STATUSES.has(status) || TERMINAL_SKIP_STATUSES.has(status)) return [];
    return [{ ...heading, status: status || 'no status' }];
  });
}

/**
 * Matches the normalizeTitleKey() of a registered title against a title as
 * written. A placeholder stands for any task id, because the id it becomes is
 * new on every run; every other character, a literal task id included, matches
 * itself. NUL marks the placeholder places while the title is normalized.
 */
function titlePattern(title) {
  const literals = normalizeTitleKey(String(title).replace(PLACEHOLDER_RE, '\u0000')).split('\u0000');
  return new RegExp(`^${literals.map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('t-\\d+')}$`);
}

/**
 * Refuse a new registration that is registered already: its `ref:` is the id of
 * a task either file holds, or else its title is that of an open task of the
 * Active Wave. One line per such task, the ref rule first.
 *
 * @param {Array<{ref?: string, title: string}>} newTasks - Tasks the run would give a new id, with ref and title as the block holds them
 * @param {string} backlog - BACKLOG.md as read
 * @param {string} taskStatus - TASK_STATUS.md as read
 * @param {string[]} [rescopedIds] - Ids the same run re-scopes, left out of the title comparison
 * @returns {string[]} Refusal lines; non-empty means the caller writes nothing
 */
function checkAlreadyRegistered(newTasks, backlog, taskStatus, rescopedIds = []) {
  const registered = [...listTaskHeadings(backlog), ...listTaskHeadings(taskStatus)];
  const rescoped = new Set(rescopedIds.map(taskNumber));
  const open = listOpenActiveWaveTasks(backlog).filter((t) => !rescoped.has(t.number));
  const lines = [];
  let refRefused = false;
  for (const task of newTasks) {
    const name = `apply-decomposition: task "${safeText(task.title)}"`;
    if (/^T-\d+$/i.test(task.ref || '')) {
      const hit = registered.find((t) => t.number === taskNumber(task.ref));
      if (hit) {
        lines.push(`${name} — ref ${hit.id} is already registered as "${safeText(hit.title)}"`);
        refRefused = true;
        continue;
      }
    }
    const pattern = titlePattern(task.title);
    const same = open.find((t) => pattern.test(normalizeTitleKey(t.title)));
    if (same) {
      lines.push(`${name} — the title is that of open task ${same.id} (${safeText(same.status)}) "${safeText(same.title)}"; --onto changes that task, and a task that is meant as new needs a title of its own`);
    }
  }
  if (refRefused) {
    lines.push('apply-decomposition: --onto changes a registered task; a task that is meant as new needs its ref line removed or written as a placeholder (T-new-<digits>)');
  }
  return lines;
}

/**
 * Build a BACKLOG.md entry for a task.
 * @param {string} id - Task ID (e.g. "T-222")
 * @param {object} task - Parsed task fields
 * @param {string} [repoName] - Optional batch-level default repo name. A per-task `repo:` field overrides this. When neither is set, the builder writes no Repo field (the apply paths resolve one first, see resolveTaskRepos).
 */
function buildBacklogEntry(id, task, repoName) {
  const lines = [];
  lines.push(`\n### ${id} — ${task.title}`);
  lines.push(`- **Status:** planned`);
  lines.push(`- **Owner role:** ${task.owner_role}`);
  const repoLine = resolveRepoLine(task, repoName);
  if (repoLine) {
    lines.push(repoLine);
  }
  lines.push(`- **Verification type:** ${task.verification_type}`);
  // Every task registered through --apply-decomposition passed the
  // mandatory architect decomposition gate by construction — stamp it
  // unconditionally (T-531). No --origin override: this path IS the gate.
  lines.push(`- **Origin:** architect`);

  // Optional fields — only include when meaningful
  if (task.depends_on && task.depends_on !== '—' && task.depends_on !== '-') {
    lines.push(`- **Depends on:** ${task.depends_on}`);
  }
  if (task.requires_ux && task.requires_ux.toLowerCase() === 'true') {
    lines.push(`- **Requires ux:** true`);
  }
  if (task.requires_security_review && task.requires_security_review.toLowerCase() === 'true') {
    lines.push(`- **Requires security review:** true`);
  }
  if (task.touches) {
    lines.push(`- **Touches:** ${task.touches}`);
  }
  if (task.type && task.type.trim()) {
    lines.push(`- **Type:** ${task.type}`);
  }
  if (task.output_doc && task.output_doc.trim()) {
    lines.push(`- **Output doc:** ${task.output_doc.trim()}`);
  }
  // Only `Deploy: none` is meaningful (T-815); other values are reserved and omitted.
  if (normalizeDeployField(task.deploy) === 'none') {
    lines.push(`- **Deploy:** none`);
  }

  lines.push('');

  if (task.problem) {
    lines.push(`**Problem:** ${task.problem}`);
    lines.push('');
  }

  if (task.proposed_solution) {
    lines.push(`**Proposed solution:** ${task.proposed_solution}`);
    lines.push('');
  }

  if (task.acceptance_criteria) {
    lines.push(`**Acceptance criteria:** ${task.acceptance_criteria}`);
    lines.push('');
  }

  if (task.evidence_expected) {
    lines.push(`**Evidence expected:** ${task.evidence_expected}`);
  }

  // Ensure trailing newline
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// --onto (T-912): re-scope registered tasks from a decomposition block
// ---------------------------------------------------------------------------

// A task in one of these states is past re-scoping: its content is history.
const ONTO_REFUSED_STATUSES = ['merged', 'deployed_dev', 'deployed_prod', 'runtime_verified', 'deprecated'];

// A field the block lacks is added after the task's bullet run, not above Status.
const AFTER_BULLETS = { afterBullets: true };

const hasKey = (task, key) => Object.prototype.hasOwnProperty.call(task, key);

/**
 * Parse a raw `--onto` LIST. One entry per comma, each trimmed: an existing
 * task id (`T-NNN`, normalised to upper case) or the literal `new`. An empty
 * entry (trailing comma, empty LIST) or anything else is a refusal.
 *
 * @param {string} raw
 * @returns {{entries: Array<{kind: 'new'}|{kind: 'id', id: string}>, refusals: string[]}}
 */
function parseOntoList(raw) {
  const entries = [];
  const refusals = [];
  String(raw).split(',').forEach((part, i) => {
    const text = part.trim();
    if (/^new$/i.test(text)) {
      entries.push({ kind: 'new' });
    } else if (/^T-\d+$/i.test(text)) {
      entries.push({ kind: 'id', id: text.toUpperCase() });
    } else {
      entries.push({ kind: 'invalid' });
      refusals.push(`apply-decomposition: --onto entry ${i + 1} "${text}" is neither an existing task id (T-NNN) nor "new"`);
    }
  });
  return { entries, refusals };
}

/** Replace the title of the heading line that opens a raw task block. */
function replaceBlockHeadingTitle(block, title) {
  const nl = block.indexOf('\n');
  const head = nl === -1 ? block : block.slice(0, nl);
  const rest = nl === -1 ? '' : block.slice(nl);
  return head.replace(/^(###\s+T-\d+\s+—\s*).*$/, (_m, pre) => pre + title) + rest;
}

/**
 * Re-scope one BACKLOG.md task block from a parsed block task. Status and
 * every field the block does not name are left alone; fields it names are
 * replaced under the normalisation registration applies (a value that
 * registration would not write at all removes the existing field instead).
 * The one exception is the repo: an empty or placeholder value counts as absent
 * (T-1083), so the Repo/Repos line is written only when there is a value to write.
 *
 * @param {string} block - Raw task block (from locateTaskBlock)
 * @param {object} task - Parsed task (depends_on already title-resolved)
 * @param {string|null} repoName - Batch --repo default
 * @returns {{block: string, replaced: string[]}} replaced = display names of written fields
 */
function rescopeBacklogBlock(block, task, repoName) {
  let b = block;
  const replaced = [];
  const set = (name, value) => { b = setBlockField(b, name, value, AFTER_BULLETS); replaced.push(name); };
  const setOrRemove = (name, value) => {
    b = value === null ? removeBlockField(b, name) : setBlockField(b, name, value, AFTER_BULLETS);
    replaced.push(name);
  };

  b = replaceBlockHeadingTitle(b, task.title);
  replaced.push('Title');
  set('Owner role', task.owner_role);
  set('Verification type', task.verification_type);
  // Every task applied through this command passed the architect gate.
  set('Origin', 'architect');

  if (hasKey(task, 'depends_on')) {
    const dep = String(task.depends_on).trim();
    setOrRemove('Depends on', !dep || dep === '—' || dep === '-' ? null : dep);
  }
  if (hasKey(task, 'requires_ux')) {
    setOrRemove('Requires ux', task.requires_ux.toLowerCase() === 'true' ? 'true' : null);
  }
  if (hasKey(task, 'requires_security_review')) {
    setOrRemove('Requires security review', task.requires_security_review.toLowerCase() === 'true' ? 'true' : null);
  }
  if (hasKey(task, 'touches')) setOrRemove('Touches', task.touches || null);
  if (hasKey(task, 'type')) setOrRemove('Type', task.type.trim() || null);
  if (hasKey(task, 'output_doc')) setOrRemove('Output doc', task.output_doc.trim() || null);
  // Single repo -> `Repo`, several -> `Repos` (same rendering as registration);
  // the other spelling is removed so exactly one of the two remains. No value
  // (neither the block nor --repo gives a usable one) leaves the existing line alone.
  const repoLine = resolveRepoLine(task, repoName);
  if (repoLine) {
    const name = repoLine.startsWith('- **Repos:**') ? 'Repos' : 'Repo';
    b = removeBlockField(b, name === 'Repos' ? 'Repo' : 'Repos');
    b = setBlockField(b, name, repoLine.slice(`- **${name}:** `.length), AFTER_BULLETS);
    replaced.push('Repo');
  }
  if (hasKey(task, 'deploy')) {
    const raw = task.deploy.trim();
    if (!raw) setOrRemove('Deploy', null);
    else if (normalizeDeployField(raw) === 'none') set('Deploy', 'none');
    // any other value is reserved: warned about by the caller, field untouched
  }

  // Bold-paragraph fields: an empty value counts as absent (nothing to write).
  const paragraphs = [
    ['problem', 'Problem'],
    ['proposed_solution', 'Proposed solution'],
    ['acceptance_criteria', 'Acceptance criteria'],
    ['evidence_expected', 'Evidence expected'],
  ];
  for (const [key, label] of paragraphs) {
    if (hasKey(task, key) && task[key]) {
      b = setBlockParagraphField(b, label, task[key]);
      replaced.push(label);
    }
  }
  return { block: b, replaced };
}

/** Re-scope one TASK_STATUS.md task block: heading title, Owner role, Verification type only. */
function rescopeTaskStatusBlock(block, task) {
  let b = replaceBlockHeadingTitle(block, task.title);
  b = setBlockField(b, 'Owner role', task.owner_role);
  b = setBlockField(b, 'Verification type', task.verification_type);
  return b;
}

/** Splice a replacement block over the task block `id` in a document (id must locate exactly once). */
function replaceTaskBlock(markdown, id, makeBlock) {
  const loc = locateTaskBlock(markdown, id);
  return markdown.slice(0, loc.startIndex) + makeBlock(loc.rawBlock) + markdown.slice(loc.endIndex);
}

/**
 * The --onto pipeline: validate everything (any refusal exits 1 with nothing
 * written), then re-scope the named tasks in place and register the `new`
 * ones, write both artifacts, regenerate context bundles and run the validator.
 *
 * @param {string[]} rawTasks - Raw task strings of the block
 * @param {string} ontoRaw - Raw --onto LIST
 * @param {string|null} [repoName] - Batch --repo default
 * @param {{input?: string, filePath?: string|null}} [source] - The whole input text and its FILE
 */
function applyOnto(rawTasks, ontoRaw, repoName, source = {}) {
  const refusals = [];
  const { entries, refusals: listRefusals } = parseOntoList(ontoRaw);
  refusals.push(...listRefusals);

  if (entries.length !== rawTasks.length) {
    refusals.push(`apply-decomposition: --onto has ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} but the block has ${rawTasks.length} task(s); one entry per task is required`);
  }

  // The same validation registration applies, except nothing is skipped: any
  // task failing it refuses the whole run.
  const tasks = rawTasks.map((raw) => parseTaskBlock(raw));
  tasks.forEach((task, i) => {
    const missing = validateTask(task);
    if (missing.length > 0) {
      refusals.push(`apply-decomposition: task ${i + 1}${task.title ? ` "${task.title}"` : ''} — missing required field(s): ${missing.join(', ')}`);
      return;
    }
    const refusal = validateVerificationType(task);
    if (refusal) refusals.push(refusal);
  });
  const input = source.input === undefined ? rawTasks.join('\n---\n') : source.input;
  refusals.push(...checkPlaceholders(input, source.filePath || null, tasks, new Set(tasks)));

  const backlog = readUtf8(BACKLOG_MD);
  const taskStatus = readUtf8(TASK_STATUS_MD);

  const seen = new Set();
  entries.forEach((entry, i) => {
    if (entry.kind !== 'id') return;
    const key = parseInt(entry.id.slice(2), 10);
    if (seen.has(key)) {
      refusals.push(`apply-decomposition: --onto names ${entry.id} more than once`);
      return;
    }
    seen.add(key);
    for (const [file, doc] of [['BACKLOG.md', backlog], ['TASK_STATUS.md', taskStatus]]) {
      const loc = locateTaskBlock(doc, entry.id);
      if (loc.count === 0) {
        refusals.push(`apply-decomposition: ${entry.id} has no heading in ${file}`);
      } else if (loc.count > 1) {
        refusals.push(`apply-decomposition: ${entry.id} has a duplicated heading in ${file}`);
      } else {
        const status = String(extractBlockField(loc.rawBlock, 'Status') || '').split(/\s+/)[0].toLowerCase();
        if (ONTO_REFUSED_STATUSES.includes(status)) {
          refusals.push(`apply-decomposition: ${entry.id} has status ${status} in ${file}; a task in ${ONTO_REFUSED_STATUSES.join(', ')} cannot be re-scoped`);
        }
      }
    }
  });

  if (refusals.length > 0) {
    for (const line of [...new Set(refusals)]) console.error(line);
    console.error('apply-decomposition: --onto refused — nothing written.');
    process.exitCode = 1;
    return;
  }

  // Every task needs a repo (T-1083); a re-scoped one may keep the one it has.
  const repos = resolveTaskRepos(tasks, repoName, (i) => entries[i].kind === 'id'
    && blockDeclaresRepo(locateTaskBlock(backlog, entries[i].id).rawBlock));
  if (repos.refusals.length > 0) {
    for (const line of [...new Set(repos.refusals)]) console.error(line);
    console.error('apply-decomposition: --onto refused — nothing written.');
    process.exitCode = 1;
    return;
  }

  // A deploy value other than none is reserved (T-815): ignored, with a warning.
  for (const task of tasks) {
    if (task.deploy && task.deploy.trim() && normalizeDeployField(task.deploy) !== 'none') {
      console.warn(`apply-decomposition: task "${task.title}" — deploy "${task.deploy.trim()}" is not recognised (only "none" is carried); ignored`);
    }
  }

  // Ids: an existing id for a re-scope, the next free id for each `new`.
  let nextNum = null;
  const ids = entries.map((entry) => {
    if (entry.kind === 'id') return entry.id;
    if (nextNum === null) {
      nextNum = parseInt(getNextTaskId(BACKLOG_MD, TASK_STATUS_MD, PROCESS_STATE_JSON).replace('T-', ''), 10);
    }
    return formatTaskId(nextNum++);
  });

  // Placeholders become ids first (T-1101), then title references in depends_on
  // resolve in both directions across the block.
  const refs = bindPlaceholders(repos.tasks, ids);
  const dep = resolveDependsOnTitles(refs.tasks, ids, repos.tasks,
    entries.map((entry, i) => (entry.kind === 'id' ? entry.id : i + 1)));
  // Only a `new` entry is a registration (T-1110).
  const already = checkAlreadyRegistered(
    repos.tasks.filter((_, i) => entries[i].kind === 'new'),
    backlog,
    taskStatus,
    entries.filter((e) => e.kind === 'id').map((e) => e.id),
  );
  if (already.length > 0 || dep.refusals.length > 0) {
    for (const line of [...already, ...new Set(dep.refusals)]) console.error(line);
    console.error('apply-decomposition: --onto refused — nothing written.');
    process.exitCode = 1;
    return;
  }
  for (const w of dep.warnings) console.warn(w);
  if (repos.defaultLine) console.log(replacePlaceholders(repos.defaultLine, refs.map));

  let updatedBacklog = backlog;
  let updatedTaskStatus = taskStatus;
  const results = [];
  dep.tasks.forEach((task, i) => {
    const id = ids[i];
    if (entries[i].kind === 'id') {
      let replaced = [];
      updatedBacklog = replaceTaskBlock(updatedBacklog, id, (block) => {
        const out = rescopeBacklogBlock(block, task, repoName);
        replaced = out.replaced;
        return out.block;
      });
      updatedTaskStatus = replaceTaskBlock(updatedTaskStatus, id, (block) => rescopeTaskStatusBlock(block, task));
      results.push({ id, task, rescoped: true, replaced });
    } else {
      updatedBacklog = insertIntoActiveWave(updatedBacklog, buildBacklogEntry(id, task, repoName));
      updatedTaskStatus = insertIntoActiveTasks(
        updatedTaskStatus,
        buildTaskStatusEntry(id, task.title, task.owner_role, task.verification_type, 'planned')
      );
      results.push({ id, task, rescoped: false, replaced: [] });
    }
  });

  writeUtf8(BACKLOG_MD, updatedBacklog);
  console.log(`${GREEN}✓ BACKLOG.md — ${results.length} task(s) applied${RESET}`);
  writeUtf8(TASK_STATUS_MD, updatedTaskStatus);
  console.log(`${GREEN}✓ TASK_STATUS.md — ${results.length} task(s) applied${RESET}`);

  const registered = results.filter((r) => !r.rescoped);
  if (registered.length > 0) {
    const lastNumericId = parseInt(registered[registered.length - 1].id.replace('T-', ''), 10);
    if (updateLastTaskId(PROCESS_STATE_JSON, lastNumericId)) {
      console.log(`${GREEN}✓ PROCESS_STATE.json — last_task_id updated to ${lastNumericId}${RESET}`);
    }
  }

  for (const line of refs.lines) console.log(line);
  rewriteSource(source.filePath || null, refs.map);

  // Context bundles — best effort, never fatal; regenerated for re-scoped tasks too.
  for (const r of results) {
    const bundleResult = writeContextBundle(r.id, { root: ROOT, backlogPath: BACKLOG_MD, taskStatusPath: TASK_STATUS_MD });
    if (bundleResult.ok) {
      console.log(`${GREEN}✓ Context bundle — .mavp/context/${r.id}.md${RESET}`);
    } else {
      console.log(`${DIM}(context bundle not written for ${r.id}: ${bundleResult.reason})${RESET}`);
    }
  }

  console.log(`\n${BOLD}Applied tasks:${RESET}`);
  for (const r of results) {
    if (r.rescoped) {
      console.log(`  ${CYAN}${r.id}${RESET}: re-scoped "${r.task.title}" — replaced: ${r.replaced.join(', ')}`);
    } else {
      console.log(`  ${CYAN}${r.id}${RESET}: registered "${r.task.title}"`);
    }
  }

  console.log(`\n${DIM}Running validator...${RESET}`);
  const stopCode = reportValidatorVerdict(runValidator());
  if (stopCode !== null) {
    process.exitCode = stopCode;
    return;
  }

  console.log(`\n${BOLD}apply-decomposition complete${RESET} — ${results.length - registered.length} task(s) re-scoped, ${registered.length} registered.\n`);
}

// T-1046: the verdict comes from the shared runner (exit status AND report
// header). The report is shown as before, stdout then stderr, whatever the verdict.
function runValidator() {
  const run = runValidatorCommand({ root: ROOT, validatorPath: VALIDATOR });
  if (run.stdout) process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr);
  return run;
}

/**
 * Print the verdict line for one run and return the process exit code to set, or
 * null when the script goes on to its closing line (healthy or drifting).
 */
function reportValidatorVerdict(run) {
  if (run.verdict === VALIDATOR_VERDICT.HEALTHY) {
    console.log(`${GREEN}✓ Validator: healthy${RESET}`);
    return null;
  }
  if (run.verdict === VALIDATOR_VERDICT.DRIFTING) {
    console.log(`${YELLOW}⚠ Validator: drifting (exit 1)${RESET}`);
    return null;
  }
  if (run.verdict === VALIDATOR_VERDICT.NOT_RUN) {
    console.log(`${RED}✗ ${formatValidatorNotRunAfterWrite(run)}${RESET}`);
    return VALIDATOR_NOT_RUN_EXIT_CODE;
  }
  console.log(`${RED}✗ Validator: repair required (exit ${run.code})${RESET}`);
  return run.code;
}

/**
 * Parse CLI args: an optional positional FILE path, an optional
 * `--repo <name>` flag supplying the batch-level default repo, and an
 * optional `--onto <LIST>` (or `--onto=<LIST>`) flag (T-912). The `onto` key
 * is present in the result ONLY when the flag was given (its value is the raw
 * LIST string, '' when the flag had no value), so the result without --onto
 * keeps exactly the two-key shape it always had.
 *
 * @param {string[]} argv - process.argv.slice(2)
 * @returns {{filePath: string|null, repoName: string|null, onto?: string}}
 */
function parseCliArgs(argv) {
  let filePath = null;
  let repoName = null;
  let onto;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--repo') {
      repoName = argv[i + 1] || null;
      i++;
    } else if (argv[i] === '--onto') {
      onto = argv[i + 1] === undefined ? '' : argv[i + 1];
      i++;
    } else if (argv[i].startsWith('--onto=')) {
      onto = argv[i].slice('--onto='.length);
    } else if (!filePath) {
      filePath = argv[i];
    }
  }
  const parsed = { filePath, repoName };
  if (onto !== undefined) parsed.onto = onto;
  return parsed;
}

const APPLY_DECOMPOSITION_USAGE = [
  'Usage: ./scripts/mavp-operator --apply-decomposition [FILE] [--repo <name>] [--onto LIST]',
  '',
  'Parses the architect decomposition block (from FILE, otherwise from stdin) and registers its',
  'tasks. --onto LIST re-scopes already-registered tasks instead: one comma-separated entry per',
  'block task, each an existing task id or new.',
  '--repo <name> is the batch repo for tasks without a repo: key; without it the only entry of',
  'docs/REPO_MAP.md is used. A task left with no repo refuses the whole run, nothing written.',
  'A task may carry ref: T-new-<digits>; that placeholder becomes its id in every field, and a',
  'FILE holding placeholders is rewritten in place. An unbound placeholder refuses the whole run.',
  'A task to be registered as new refuses the whole run when its ref: is a registered task id or',
  'its title is that of an open Active Wave task; --onto changes a registered task. A depends_on',
  'that names its own task refuses too. LF and CRLF line endings are read.',
  '--help prints this text and exits 0 before reading stdin or writing anything.',
];

async function main() {
  // T-917: help first, before the identity header, any file or stdin read.
  if (handleHelpFlag(APPLY_DECOMPOSITION_USAGE)) return;

  printRepoIdentityHeader(ROOT, { mutating: true });

  const rootGuard = guardMutatingRoot(ROOT, '--apply-decomposition');
  if (rootGuard.blocked) {
    process.exitCode = 1;
    return;
  }

  const today = new Date().toISOString().slice(0, 10);
  const { filePath, repoName, onto } = parseCliArgs(process.argv.slice(2));

  console.log(`\n${BOLD}MavP Apply Decomposition${RESET} ${DIM}${today}${RESET}\n`);

  // Read input
  const input = readInput(filePath);
  await applyDecompositionFromString(input, repoName, { filePath, onto });
}

/**
 * Apply a decomposition block string through the full pipeline:
 * parse → validate → insert into BACKLOG.md + TASK_STATUS.md → run validator.
 *
 * @param {string} input - Raw string containing <!-- mavp-decomposition-start --> block.
 * @param {string} [repoName] - Optional batch repo for tasks without their own `repo:` value. Omit to fall back to the only docs/REPO_MAP.md entry; a task with no repo refuses the run.
 * @param {{onto?: string, filePath?: string|null}} [options] - `onto`: the raw `--onto` LIST (T-912), omit for plain registration. `filePath`: the FILE `input` came from, rewritten when it holds placeholders (T-1101); omit for stdin.
 * @returns {Promise<void>} Resolves on success; sets process.exitCode on failure.
 */
async function applyDecompositionFromString(input, repoName, options) {
  if (!input || !input.trim()) {
    console.error(`${RED}No input provided. Pipe a decomposition block or pass FILE as argument.${RESET}`);
    process.exitCode = 1;
    return;
  }

  if (!fs.existsSync(BACKLOG_MD) || !fs.existsSync(TASK_STATUS_MD)) {
    console.error(`${RED}BACKLOG.md or TASK_STATUS.md not found in ${ROOT}${RESET}`);
    process.exitCode = 1;
    return;
  }

  // Extract decomposition block
  const blockContent = extractBlock(input);
  if (!blockContent) {
    console.error(`${RED}No decomposition block found. Expected <!-- mavp-decomposition-start --> ... <!-- mavp-decomposition-end -->${RESET}`);
    process.exitCode = 1;
    return;
  }

  // Split and parse tasks
  const rawTasks = splitTasks(blockContent);
  if (!rawTasks.length) {
    console.error(`${RED}Decomposition block is empty — no tasks found.${RESET}`);
    process.exitCode = 1;
    return;
  }

  console.log(`${CYAN}Found ${rawTasks.length} task(s) in block.${RESET}\n`);

  const filePath = (options && options.filePath) || null;

  // --onto re-scopes registered tasks in place (T-912); its own pipeline.
  if (options && options.onto !== undefined) {
    applyOnto(rawTasks, options.onto, repoName, { input, filePath });
    return;
  }

  // Validate all tasks before touching files (atomicity)
  const parsedTasks = [];
  const refusals = [];
  const allTasks = [];
  const bindingTasks = new Set();
  for (let i = 0; i < rawTasks.length; i++) {
    const task = parseTaskBlock(rawTasks[i]);
    allTasks.push(task);
    const missing = validateTask(task);
    if (missing.length > 0) {
      console.warn(`${YELLOW}⚠ Task ${i + 1}: missing required field(s): ${missing.join(', ')} — skipping.${RESET}`);
      continue;
    }
    bindingTasks.add(task);
    const refusal = validateVerificationType(task);
    if (refusal) {
      refusals.push(refusal);
      continue;
    }
    parsedTasks.push(task);
  }

  refusals.push(...checkPlaceholders(input, filePath, allTasks, bindingTasks));

  // An unknown verification_type (T-837) or a placeholder refusal (T-1101)
  // refuses the WHOLE batch, before any write.
  if (refusals.length > 0) {
    for (const line of refusals) console.error(line);
    console.error('apply-decomposition: batch refused — nothing written.');
    process.exitCode = 1;
    return;
  }

  if (!parsedTasks.length) {
    console.error(`${RED}No valid tasks after validation. Nothing written.${RESET}`);
    process.exitCode = 1;
    return;
  }

  // Every task needs a repo (T-1083): none resolved refuses the batch, before any write.
  const repos = resolveTaskRepos(parsedTasks, repoName);
  if (repos.refusals.length > 0) {
    for (const line of [...new Set(repos.refusals)]) console.error(line);
    console.error('apply-decomposition: batch refused — nothing written.');
    process.exitCode = 1;
    return;
  }

  // A deploy value other than none is reserved (T-815): omitted, with a warning.
  for (const task of parsedTasks) {
    if (task.deploy && task.deploy.trim() && normalizeDeployField(task.deploy) !== 'none') {
      console.warn(`apply-decomposition: task "${task.title}" — deploy "${task.deploy.trim()}" is not recognised (only "none" is carried); omitted`);
    }
  }

  // Determine starting ID
  const backlog = readUtf8(BACKLOG_MD);
  const taskStatus = readUtf8(TASK_STATUS_MD);
  const firstIdStr = getNextTaskId(BACKLOG_MD, TASK_STATUS_MD, PROCESS_STATE_JSON);
  const firstIdNum = parseInt(firstIdStr.replace('T-', ''), 10);

  // Placeholders become ids first (T-1101), then same-block title references in
  // depends_on resolve to assigned ids (T-857).
  const assignedIds = parsedTasks.map((_, idx) => formatTaskId(firstIdNum + idx));
  const refs = bindPlaceholders(repos.tasks, assignedIds);
  const dep = resolveDependsOnTitles(refs.tasks, assignedIds, repos.tasks,
    parsedTasks.map((task) => allTasks.indexOf(task) + 1));
  // Every task of the plain path is a registration (T-1110).
  const already = checkAlreadyRegistered(
    repos.tasks,
    backlog,
    taskStatus,
  );
  if (already.length > 0 || dep.refusals.length > 0) {
    for (const line of [...already, ...new Set(dep.refusals)]) console.error(line);
    console.error('apply-decomposition: batch refused — nothing written.');
    process.exitCode = 1;
    return;
  }
  for (const w of dep.warnings) console.warn(w);
  if (repos.defaultLine) console.log(replacePlaceholders(repos.defaultLine, refs.map));

  // Build all entries in memory
  const entries = dep.tasks.map((task, idx) => {
    const id = assignedIds[idx];
    return {
      id,
      task,
      backlogEntry: buildBacklogEntry(id, task, repoName),
      taskStatusEntry: buildTaskStatusEntry(id, task.title, task.owner_role, task.verification_type, 'planned'),
    };
  });

  // Apply all insertions
  let updatedBacklog = backlog;
  let updatedTaskStatus = taskStatus;

  for (const entry of entries) {
    updatedBacklog = insertIntoActiveWave(updatedBacklog, entry.backlogEntry);
    updatedTaskStatus = insertIntoActiveTasks(updatedTaskStatus, entry.taskStatusEntry);
  }

  // Write both files atomically
  writeUtf8(BACKLOG_MD, updatedBacklog);
  console.log(`${GREEN}✓ BACKLOG.md — ${entries.length} task(s) added${RESET}`);

  writeUtf8(TASK_STATUS_MD, updatedTaskStatus);
  console.log(`${GREEN}✓ TASK_STATUS.md — ${entries.length} task(s) added${RESET}`);

  // Update last_task_id in PROCESS_STATE.json
  const lastEntry = entries[entries.length - 1];
  const lastNumericId = parseInt(lastEntry.id.replace('T-', ''), 10);
  const updated = updateLastTaskId(PROCESS_STATE_JSON, lastNumericId);
  if (updated) {
    console.log(`${GREEN}✓ PROCESS_STATE.json — last_task_id updated to ${lastNumericId}${RESET}`);
  }

  for (const line of refs.lines) console.log(line);
  rewriteSource(filePath, refs.map);

  // Write context prefetch bundles (.mavp/context/T-NNN.md) — best effort, never fatal
  for (const entry of entries) {
    const bundleResult = writeContextBundle(entry.id, { root: ROOT, backlogPath: BACKLOG_MD, taskStatusPath: TASK_STATUS_MD });
    if (bundleResult.ok) {
      console.log(`${GREEN}✓ Context bundle — .mavp/context/${entry.id}.md${RESET}`);
    } else {
      console.log(`${DIM}(context bundle not written for ${entry.id}: ${bundleResult.reason})${RESET}`);
    }
  }

  // Print registered tasks
  console.log(`\n${BOLD}Registered tasks:${RESET}`);
  for (const entry of entries) {
    console.log(`  ${CYAN}${entry.id}${RESET}: ${entry.task.title}`);
  }

  // Run validator once
  console.log(`\n${DIM}Running validator...${RESET}`);
  const stopCode = reportValidatorVerdict(runValidator());
  if (stopCode !== null) {
    process.exitCode = stopCode;
    return;
  }

  console.log(`\n${BOLD}apply-decomposition complete${RESET} — ${entries.length} task(s) registered.\n`);
}

if (require.main === module) {
  main().catch(err => {
    console.error(`${RED}apply-decomposition failed: ${err.message}${RESET}`);
    process.exitCode = 1;
  });
}

module.exports = {
  APPLY_VERIFICATION_TYPES,
  validateVerificationType,
  extractBlock,
  parseTaskBlock,
  splitTasks,
  validateTask,
  buildBacklogEntry,
  buildTaskStatusEntry,
  resolveRepoLine,
  resolveTaskRepos,
  resolveDependsOnTitles,
  findPlaceholders,
  replacePlaceholders,
  checkPlaceholders,
  bindPlaceholders,
  parseCliArgs,
  applyDecompositionFromString,
  ONTO_REFUSED_STATUSES,
  parseOntoList,
  rescopeBacklogBlock,
  rescopeTaskStatusBlock,
  applyOnto,
};
