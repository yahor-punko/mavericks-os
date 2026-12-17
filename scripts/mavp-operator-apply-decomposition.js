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
 *
 * Usage:
 *   ./scripts/mavp-operator --apply-decomposition [FILE] [--repo <name>]
 *   echo "<block>" | ./scripts/mavp-operator --apply-decomposition
 *   ./scripts/mavp-operator --apply-decomposition [FILE] --onto T-5,new
 *
 * depends_on (T-857, T-1022): an entry resolves to a task id, or to the title of
 * exactly one other task of the block (a title may hold commas; the longest run
 * of comma-separated fragments wins). Any other entry refuses the whole run,
 * exit 1, before any write, in both paths.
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
  // Read from stdin synchronously
  try {
    return fs.readFileSync('/dev/stdin', 'utf8');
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
      'requires_ux', 'requires_security_review', 'touches', 'type', 'repo', 'deploy', 'output_doc',
    ].includes(key)) {
      task[key] = value;
    }
  }
  return task;
}

/**
 * Split block content into individual task raw strings (by --- separator).
 */
function splitTasks(blockContent) {
  return blockContent
    .split(/\n---\n/)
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

/**
 * Resolve the effective repo value for a task and render its BACKLOG.md
 * line: a single repo renders as `- **Repo:** <name>`; two or more
 * comma-separated repos render as `- **Repos:** a, b` (matches the
 * cross-repo convention in CLAUDE.md). A per-task `repo:` field overrides
 * the batch `--repo` default; a task with neither gets no line at all.
 *
 * @param {object} task - Parsed task fields (may include `repo`)
 * @param {string} [repoName] - Optional batch-level default repo name
 * @returns {string|null} Rendered `- **Repo:**`/`- **Repos:**` line, or null when neither is set
 */
function resolveRepoLine(task, repoName) {
  const effective = (task.repo && task.repo.trim()) || repoName;
  if (!effective) return null;
  const parts = effective.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length > 1) {
    return `- **Repos:** ${parts.join(', ')}`;
  }
  return `- **Repo:** ${parts[0]}`;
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

/** The three forms a depends_on entry may take, quoted in every refusal line. */
const DEPENDS_ON_ACCEPTED_FORMS = 'a task id (T-NNN), the exact title of another task in this block, or an em-dash (—)';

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
 * @param {(key: string) => {kind: string, id?: string, hits?: string[]}} lookup - Title lookup by normalized key
 * @returns {{ok: boolean, entries?: string[], problems?: Array<{text: string, why: string}>}}
 */
function resolveDependsOnList(raw, lookup) {
  const frags = raw.split(',').map(s => s.trim()).filter(Boolean);
  const n = frags.length;
  const runResult = (i, j) => {
    if (j === i + 1 && /^T-\d+$/i.test(frags[i])) return { kind: 'id', id: frags[i] };
    return lookup(normalizeTitleKey(frags.slice(i, j).join(',')));
  };
  const runText = (i, j) => frags.slice(i, j).join(', ');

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
    return { ok: false, problems: [{ text: raw.trim(), why: 'can be read as different sets of tasks (a title that holds a comma overlaps other titles)' }] };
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
      problems.push({ text: frags[i], why: 'matches no task id and no title in this block' });
      i += 1;
      continue;
    }
    const { j, r } = hit;
    if (r.kind === 'ambiguous') problems.push({ text: runText(i, j), why: `is ambiguous (title shared by ${r.hits.join(', ')})` });
    else if (r.kind === 'self') problems.push({ text: runText(i, j), why: 'names the task itself' });
    i = j;
  }
  if (problems.length === 0) problems.push({ text: raw.trim(), why: 'matches no task id and no title in this block' });
  return { ok: false, problems };
}

/**
 * Rewrite each task's `depends_on` so a reference to another task of the same
 * block by title becomes that task's assigned T-NNN (T-857, T-1022). Matching
 * is same-block only, normalized (trim, whitespace-collapse, case-insensitive),
 * and runs over consecutive comma-separated fragments so a title that holds a
 * comma resolves (see resolveDependsOnList). Forward references resolve too,
 * since ids for the whole batch are known up front. Entries that are task ids
 * pass through. Any entry that is neither an id nor a title naming exactly one
 * other task of the block (no match, ambiguous, or the task itself) is a
 * refusal: the caller prints `refusals` and writes nothing.
 *
 * @param {object[]} tasks - Parsed tasks, in registration order
 * @param {string[]} ids - Assigned ids, parallel to `tasks`
 * @returns {{tasks: object[], warnings: string[], refusals: string[]}} New task objects (inputs untouched), warning lines (none today), one refusal line per offending entry
 */
function resolveDependsOnTitles(tasks, ids) {
  const byTitle = new Map();
  tasks.forEach((t, i) => {
    const key = normalizeTitleKey(t.title);
    if (!byTitle.has(key)) byTitle.set(key, []);
    byTitle.get(key).push(ids[i]);
  });
  const warnings = [];
  const refusals = [];
  const resolved = tasks.map((task, i) => {
    const raw = task.depends_on;
    if (!raw || !raw.trim() || ['—', '-'].includes(raw.trim())) return task;
    const lookup = (key) => {
      const hits = byTitle.get(key);
      if (!hits) return { kind: 'none' };
      if (hits.length > 1) return { kind: 'ambiguous', hits };
      if (hits[0] === ids[i]) return { kind: 'self' };
      return { kind: 'ok', id: hits[0] };
    };
    const res = resolveDependsOnList(raw, lookup);
    if (!res.ok) {
      for (const p of res.problems) {
        refusals.push(`apply-decomposition: task "${task.title}" — depends_on "${p.text}" ${p.why}; use ${DEPENDS_ON_ACCEPTED_FORMS}`);
      }
      return task;
    }
    const frags = raw.split(',').map(s => s.trim()).filter(Boolean);
    if (frags.length === 1 && /^T-\d+$/i.test(frags[0])) return task;
    return { ...task, depends_on: res.entries.join(', ') };
  });
  return { tasks: resolved, warnings, refusals };
}

/**
 * Build a BACKLOG.md entry for a task.
 * @param {string} id - Task ID (e.g. "T-222")
 * @param {object} task - Parsed task fields
 * @param {string} [repoName] - Optional batch-level default repo name. A per-task `repo:` field overrides this. When neither is set, the Repo field is excluded.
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
  if (hasKey(task, 'repo') || repoName) {
    // Single repo -> `Repo`, several -> `Repos` (same rendering as registration);
    // the other spelling is removed so exactly one of the two remains.
    const line = resolveRepoLine(task, repoName);
    if (line) {
      const name = line.startsWith('- **Repos:**') ? 'Repos' : 'Repo';
      b = removeBlockField(b, name === 'Repos' ? 'Repo' : 'Repos');
      b = setBlockField(b, name, line.slice(`- **${name}:** `.length), AFTER_BULLETS);
    } else {
      b = removeBlockField(removeBlockField(b, 'Repo'), 'Repos');
    }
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
 */
function applyOnto(rawTasks, ontoRaw, repoName) {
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

  // Title references in depends_on resolve in both directions across the block.
  const dep = resolveDependsOnTitles(tasks, ids);
  if (dep.refusals.length > 0) {
    for (const line of [...new Set(dep.refusals)]) console.error(line);
    console.error('apply-decomposition: --onto refused — nothing written.');
    process.exitCode = 1;
    return;
  }
  for (const w of dep.warnings) console.warn(w);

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
  'Usage: ./scripts/mavp-operator --apply-decomposition [FILE] [--onto LIST]',
  '',
  'Parses the architect decomposition block (from FILE, otherwise from stdin) and registers its',
  'tasks. --onto LIST re-scopes already-registered tasks instead: one comma-separated entry per',
  'block task, each an existing task id or new.',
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
  await applyDecompositionFromString(input, repoName, onto === undefined ? undefined : { onto });
}

/**
 * Apply a decomposition block string through the full pipeline:
 * parse → validate → insert into BACKLOG.md + TASK_STATUS.md → run validator.
 *
 * @param {string} input - Raw string containing <!-- mavp-decomposition-start --> block.
 * @param {string} [repoName] - Optional repo name written to each task's Repo field. Omit to leave the field blank.
 * @param {{onto?: string}} [options] - `onto`: the raw `--onto` LIST (T-912). Omit for plain registration.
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

  // --onto re-scopes registered tasks in place (T-912); its own pipeline.
  if (options && options.onto !== undefined) {
    applyOnto(rawTasks, options.onto, repoName);
    return;
  }

  // Validate all tasks before touching files (atomicity)
  const parsedTasks = [];
  const refusals = [];
  for (let i = 0; i < rawTasks.length; i++) {
    const task = parseTaskBlock(rawTasks[i]);
    const missing = validateTask(task);
    if (missing.length > 0) {
      console.warn(`${YELLOW}⚠ Task ${i + 1}: missing required field(s): ${missing.join(', ')} — skipping.${RESET}`);
      continue;
    }
    const refusal = validateVerificationType(task);
    if (refusal) {
      refusals.push(refusal);
      continue;
    }
    parsedTasks.push(task);
  }

  // An unknown verification_type refuses the WHOLE batch, before any write (T-837).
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

  // Resolve same-block title references in depends_on to assigned ids (T-857).
  const assignedIds = parsedTasks.map((_, idx) => formatTaskId(firstIdNum + idx));
  const dep = resolveDependsOnTitles(parsedTasks, assignedIds);
  if (dep.refusals.length > 0) {
    for (const line of [...new Set(dep.refusals)]) console.error(line);
    console.error('apply-decomposition: batch refused — nothing written.');
    process.exitCode = 1;
    return;
  }
  for (const w of dep.warnings) console.warn(w);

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
  resolveDependsOnTitles,
  parseCliArgs,
  applyDecompositionFromString,
  ONTO_REFUSED_STATUSES,
  parseOntoList,
  rescopeBacklogBlock,
  rescopeTaskStatusBlock,
  applyOnto,
};
