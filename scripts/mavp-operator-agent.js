#!/usr/bin/env node

/**
 * mavp-operator-agent.js
 *
 * Compact JSON summary for the Main Agent to read at session start.
 * Outputs a single JSON object with current stage, active slice, status, and blockers.
 * Computes next_action dynamically from active tasks + dependency graph.
 * Runs the MavP validator silently and appends WARNING if artifacts are drifting.
 *
 * Usage: ./scripts/mavp-operator --agent
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

/**
 * Resolve the mavericks installation's scripts/ directory, so project-copied
 * scripts (this file) can require the shared lib without a local copy.
 * Resolution order:
 *   (a) MAVERICKS_SCRIPTS env var, if set and it contains mavp-operator-lib.js
 *       (normal bootstrapped-project path — the bash wrapper exports this)
 *   (b) __dirname, if it contains mavp-operator-lib.js
 *       (the mavericks repo itself, and legacy projects with a local lib copy)
 *   (c) ~/Documents/mavericks/scripts (legacy install location; the validator does
 *       not use this list, it comes from the directory the lib was loaded from)
 */
function resolveMavericksScriptsDir() {
  const candidates = [];
  if (process.env.MAVERICKS_SCRIPTS) candidates.push(process.env.MAVERICKS_SCRIPTS);
  candidates.push(__dirname);
  candidates.push(path.join(os.homedir(), 'Documents', 'mavericks', 'scripts'));
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'mavp-operator-lib.js'))) return dir;
  }
  throw new Error(
    `Cannot locate mavp-operator-lib.js (checked: ${candidates.join(', ')}). ` +
      `Set MAVERICKS_HOME to your mavericks installation's root directory.`
  );
}

const MAVERICKS_SCRIPTS_DIR = resolveMavericksScriptsDir();
const { handleHelpFlag, buildDeployQueue, renderSessionBrief, classifyNextAction, countIntakeUntriaged, countUnackedFeedbackAnswers, countUnreviewedSkillProposals, resolveIntakeDir, semverCompare, computeDueRechecks, computeMustRead, detectPermissionModeConflict, partitionInstallerManaged, splitMustReadOversized, generateProcessStateMd, guardReportingWrite, listUncommittedWorktrees, getDeployPendingForRepo, IN_FLIGHT_STATUSES, normalizeDeployField, parseBlockedBy, parseHold, parseModuleRegistry, parseTasksWithRepo, resolvePermissionMode, resolveContextBundlePath, todayIso, getUnpushedCommits, runValidatorCommand } = require(path.join(MAVERICKS_SCRIPTS_DIR, 'mavp-operator-lib'));

const ROOT = process.env.MAVERICKS_PROJECT_ROOT || path.resolve(__dirname, '..');
const PROCESS_STATE_JSON = path.join(ROOT, 'PROCESS_STATE.json');
const PROCESS_STATE_MD = path.join(ROOT, 'PROCESS_STATE.md');
const TASK_STATUS_MD = path.join(ROOT, 'TASK_STATUS.md');
const BACKLOG_MD = path.join(ROOT, 'BACKLOG.md');
const VALIDATOR = path.join(MAVERICKS_SCRIPTS_DIR, 'mavp-validator.js');
const MAVERICKS_VERSION_FILE = path.join(MAVERICKS_SCRIPTS_DIR, 'mavp-version.js');

function readUtf8(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function normalizeWhitespace(value) {
  return value ? value.replace(/\s+/g, ' ').trim() : '';
}

function readProcessStateJson() {
  try {
    if (!fs.existsSync(PROCESS_STATE_JSON)) return null;
    return JSON.parse(readUtf8(PROCESS_STATE_JSON));
  } catch {
    return null;
  }
}

function parseProcessStateMd(markdown) {
  const lines = markdown.split(/\r?\n/);

  function getSection(heading) {
    const start = lines.findIndex((l) => l.trim() === heading.trim());
    if (start === -1) return '';
    let end = lines.length;
    const level = (heading.match(/^#+/) || [''])[0].length;
    for (let i = start + 1; i < lines.length; i += 1) {
      const m = lines[i].match(/^(#+)\s+/);
      if (m && m[1].length <= level) { end = i; break; }
    }
    return lines.slice(start + 1, end).join('\n').trim();
  }

  function listItems(section) {
    return section.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[-*]/.test(l)).map((l) => normalizeWhitespace(l.replace(/^[-*]\s+/, '')));
  }

  return {
    initiative: normalizeWhitespace(getSection('## Current initiative')),
    stage: normalizeWhitespace(getSection('## Current loop stage')),
    blockers: listItems(getSection('## Current blockers')),
    nextHandoff: listItems(getSection('## Next expected handoff')),
    lastUpdate: normalizeWhitespace(getSection('## Last update')),
  };
}

function parseActiveTaskStatus(markdown) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+Active tasks/.test(l));
  if (start === -1) return [];

  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) { end = i; break; }
  }

  const section = lines.slice(start + 1, end).join('\n');
  const blocks = section.split(/\n(?=###\s+T-)/).map((b) => b.trim()).filter(Boolean);
  return blocks.map((block) => {
    const headingMatch = block.match(/^###\s+(T-\d+)\s+—\s+(.+)$/m);
    const statusMatch = block.match(/^- \*\*Status:\*\*\s+(.+)$/m);
    const ownerMatch = block.match(/^- \*\*Owner[^:]*:\*\*\s+(.+)$/m);
    const moduleMatch = block.match(/^- \*\*Module:\*\*\s+(.+)$/m);
    const repoMatch = block.match(/^- \*\*Repos?:\*\*\s+(.+)$/m);
    return {
      id: headingMatch ? headingMatch[1] : 'unknown',
      title: headingMatch ? normalizeWhitespace(headingMatch[2]) : 'unknown',
      status: statusMatch ? normalizeWhitespace(statusMatch[1]) : 'unknown',
      owner: ownerMatch ? normalizeWhitespace(ownerMatch[1]) : 'unknown',
      module: moduleMatch ? normalizeWhitespace(moduleMatch[1]) : null,
      repo: repoMatch ? normalizeWhitespace(repoMatch[1]) : null,
    };
  });
}

/**
 * Parse all task statuses from BACKLOG.md (entire file, not just Active Wave).
 * Returns a map of taskId → status string.
 * Used to detect stale next_action references.
 */
function parseBacklogTaskStatuses(backlogMarkdown) {
  const statusMap = {};
  const blocks = backlogMarkdown.split(/\n(?=###\s+T-)/).filter(Boolean);
  for (const block of blocks) {
    const idMatch = block.match(/^###\s+(T-\d+)/m);
    const statusMatch = block.match(/^- \*\*Status:\*\*\s+(.+)$/m);
    if (idMatch && statusMatch) {
      statusMap[idMatch[1]] = normalizeWhitespace(statusMatch[1]);
    }
  }
  return statusMap;
}

/**
 * Parse planned tasks from the ## Active Wave section of BACKLOG.md.
 * Returns tasks with status 'planned' — used to populate planned_tasks in agent output.
 * Scoped to Active Wave only so the session-start skill never shows stale/archived tasks.
 */
function parsePlannedTasksFromActiveWave(backlogMarkdown) {
  const lines = backlogMarkdown.split(/\r?\n/);
  const startIdx = lines.findIndex((l) => /^##\s+Active Wave\s*$/.test(l.trim()));
  if (startIdx === -1) return [];
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) { endIdx = i; break; }
  }
  const section = lines.slice(startIdx + 1, endIdx).join('\n');
  const blocks = section.split(/\n(?=###\s+T-)/).filter(Boolean);
  const result = [];
  for (const block of blocks) {
    const headingMatch = block.match(/^###\s+(T-\d+)\s+—\s+(.+)$/m);
    const statusMatch = block.match(/^- \*\*Status:\*\*\s+(.+)$/m);
    if (!headingMatch || !statusMatch) continue;
    const status = normalizeWhitespace(statusMatch[1]);
    if (status !== 'planned') continue;
    const ownerMatch = block.match(/^- \*\*Owner[^:]*:\*\*\s+(.+)$/m);
    result.push({
      id: headingMatch[1],
      title: normalizeWhitespace(headingMatch[2]),
      status,
      owner: ownerMatch ? normalizeWhitespace(ownerMatch[1]) : 'unknown',
    });
  }
  return result;
}

/**
 * Parse module, repo, prod_prerequisites, and blocked_by metadata from
 * BACKLOG.md for active task IDs.
 * Returns a map of taskId → { module, repo, prodPrerequisites, blockedByRaw, holdRaw, deploy }
 * (deploy is 'none' for a BACKLOG-only `Deploy: none` opt-out, else null — T-815)
 * from the backlog blocks.
 */
function parseBacklogTaskMeta(backlogMarkdown) {
  const blocks = backlogMarkdown.split(/\n(?=###\s+T-)/).filter(Boolean);
  const meta = {};
  for (const block of blocks) {
    const idMatch = block.match(/^###\s+(T-\d+)/m);
    if (!idMatch) continue;
    const id = idMatch[1];
    const moduleMatch = block.match(/^- \*\*Module:\*\*\s+(.+)$/m);
    const repoMatch = block.match(/^- \*\*Repos?:\*\*\s+(.+)$/m);
    const prodPrereqMatch = block.match(/^- \*\*Prod prerequisites:\*\*\s+(.+)$/m);
    const blockedByMatch = block.match(/^- \*\*Blocked by:\*\*\s+(.+)$/m);
    const holdMatch = block.match(/^- \*\*Hold:\*\*\s+(.+)$/m);
    const deployMatch = block.match(/^- \*\*Deploy:\*\*\s+(.+)$/m);
    const prodPrerequisites = prodPrereqMatch
      ? prodPrereqMatch[1].split(',').map(s => s.trim()).filter(Boolean)
      : [];
    meta[id] = {
      module: moduleMatch ? normalizeWhitespace(moduleMatch[1]) : null,
      repo: repoMatch ? normalizeWhitespace(repoMatch[1]) : null,
      prodPrerequisites,
      blockedByRaw: blockedByMatch ? normalizeWhitespace(blockedByMatch[1]) : null,
      holdRaw: holdMatch ? normalizeWhitespace(holdMatch[1]) : null,
      deploy: deployMatch ? normalizeDeployField(deployMatch[1]) : null,
    };
  }
  return meta;
}

// Status priority: lower number = higher priority. Module-scope (not
// function-local) and exported (T-528) so scripts/test-status-priority-
// agreement.js can assert it stays in agreement with IN_FLIGHT_STATUSES
// (mavp-operator-lib.js) without spawning a subprocess. Every member of
// IN_FLIGHT_STATUSES plus 'planned' MUST have an explicit entry here —
// see the exported test for the enforced invariant.
const STATUS_PRIORITY = {
  ready_for_qa: 1,
  qa_in_progress: 1,
  dev_done: 2,
  security_review: 2,
  security_passed: 2,
  ux_review: 2,
  ux_passed: 2,
  in_progress: 3,
  needs_fix: 3,
  security_needs_fix: 3,
  ux_needs_fix: 3,
  planned: 4,
};

// T-528: fail-safe default for the in-flight candidate call site's
// STATUS_PRIORITY lookup. A candidate reaching that lookup has, by
// construction, already passed the IN_FLIGHT_STATUSES filter (see
// inFlightCandidates below) — so an unrecognised status there is still
// active work, not absent work. The correct fail-safe rank is therefore
// the active-development tier (3), not the historical 99 (which ranked
// BELOW planned at 4 and silently misrouted next_action to fresh work
// while an in-flight task sat unaddressed). The other two STATUS_PRIORITY
// lookups (plannedCandidates / plannedFromActive below) are pre-filtered
// to PLANNED_STATUSES = {'planned'}, which always has an explicit entry
// (4) — their `?? 99` fallback is unreachable in practice and is left
// unchanged.
const IN_FLIGHT_FALLBACK_PRIORITY = 3;

// T-977: status-to-actor rule for the middle segment of a computed next action. The
// task's owner field names who authored the task, not who acts next: a dev_done task is
// promoted by the Main Agent, a ready_for_qa task is picked up by qa. Statuses absent
// here (planned, in_progress, needs_fix, ux_needs_fix, security_needs_fix, and any
// unrecognised in-flight status) render the owner, byte-identical to the pre-T-977
// string. `promote` marks the statuses whose last segment becomes a promote phrase.
// Exported so scripts/test-status-priority-agreement.js can pin that every member of
// IN_FLIGHT_STATUSES resolves through this rule or the owner fallback.
const NEXT_ACTOR_BY_STATUS = {
  dev_done: { actor: 'main_agent', promote: true },
  ux_passed: { actor: 'main_agent', promote: true },
  security_passed: { actor: 'main_agent', promote: true },
  ready_for_qa: { actor: 'qa' },
  qa_in_progress: { actor: 'qa' },
  ux_review: { actor: 'ux' },
  security_review: { actor: 'security-reviewer' },
};

/**
 * Render a candidate task as `T-NNN → <actor> → <action>` (T-977). The actor follows
 * NEXT_ACTOR_BY_STATUS, falling back to the task's owner; the action is the task title,
 * or `promote from <status>: <title>` for the promote statuses.
 */
function renderComputedAction(task) {
  const rule = NEXT_ACTOR_BY_STATUS[task.status];
  const actor = rule ? rule.actor : task.owner;
  const action = rule && rule.promote ? `promote from ${task.status}: ${task.title}` : task.title;
  return `${task.id} → ${actor} → ${action}`;
}

/**
 * Compute next_action dynamically from active tasks + dependency graph in BACKLOG.
 *
 * Priority order (high to low):
 *   1. ready_for_qa, qa_in_progress — needs QA immediately
 *   2. dev_done, security_review, security_passed, ux_review, ux_passed — awaiting next review stage
 *   3. in_progress, needs_fix, security_needs_fix, ux_needs_fix — active development
 *      (including tasks actively being re-worked after a failed review)
 *   4. planned — not started
 *
 * In-flight tasks (priority 1–3) always take precedence over planned tasks,
 * regardless of which repo they belong to.
 *
 * Stored-directive preference (T-807): when `staticFallback` (the stored
 * PROCESS_STATE.json next_action) begins with a T-NNN that is itself an eligible
 * candidate in the list built below (in-flight per IN_FLIGHT_STATUSES, or planned
 * with every `Depends on:` merged), the stored directive is returned verbatim
 * instead of the top-ranked computed candidate. Otherwise the top computed
 * candidate wins, and the stored string is only returned when there are no
 * candidates at all. The T-350 terminal-status staleness rule lives in the
 * caller (it passes null for a stale stored directive) and is unchanged.
 * T-977: a computed candidate renders as `T-NNN → <actor> → <action>` via renderComputedAction()
 * (actor from NEXT_ACTOR_BY_STATUS, else the owner), and a stored directive displaced by unmet
 * dependencies that are themselves candidates is resolved among those dependencies first.
 * resolveNextAction() additionally reports which of those three paths fired
 * ("stored" | "computed" | "fallback") for the --agent `next_action_source` field.
 *
 * @param {Array} activeTasks - In-flight tasks from TASK_STATUS.md active section
 * @param {Array} plannedTasks - Planned tasks from BACKLOG.md Active Wave section
 * @param {string|null} staticFallback - Stored directive from PROCESS_STATE.json
 * @returns {string|null}
 */
function computeNextAction(activeTasks, plannedTasks, staticFallback) {
  return resolveNextAction(activeTasks, plannedTasks, staticFallback).value;
}

/**
 * Normalise a stored next_action string: empty / whitespace-only or the literal
 * `none` (case-insensitive, trimmed) — the placeholder the generated
 * PROCESS_STATE.md renders for an empty "## Next expected handoff" — becomes null.
 * @param {*} value
 * @returns {string|null}
 */
function normalizeStaticNextAction(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'none') return null;
  return value;
}

/**
 * T-924: when the stored directive's leading task id is NOT an eligible candidate and a
 * computed candidate wins instead, the result also carries `displaced`
 * ({stored, task, reason}); the key is absent in every other case.
 * @returns {{value: string|null, source: 'stored'|'computed'|'fallback'|null, displaced?: {stored: string, task: string, reason: string}}}
 */
function resolveNextAction(activeTasks, plannedTasks, staticFallback) {
  staticFallback = normalizeStaticNextAction(staticFallback);
  const mergedIds = new Set(
    activeTasks.filter(t => t.status === 'merged').map(t => t.id)
  );

  // T-850: a dependency archived out of TASK_STATUS.md's Active tasks (by --close-session)
  // is still satisfied when its BACKLOG.md block — in ANY section — is terminal-completed.
  const BACKLOG_DONE_STATUSES = new Set(['merged', 'runtime_verified', 'deployed_dev', 'deployed_prod']);
  const backlogDoneIds = new Set();
  // T-924: every BACKLOG block's own status, so a displaced stored directive can name why.
  const backlogStatusById = {};
  let backlogDeps = {};
  try {
    const backlog = readUtf8(BACKLOG_MD);
    const blocks = backlog.split(/\n(?=###\s+T-)/).filter(Boolean);
    for (const block of blocks) {
      const idMatch = block.match(/^###\s+(T-\d+)/m);
      const depMatch = block.match(/^- \*\*Depends on:\*\*\s+(.+)$/m);
      const statusMatch = block.match(/^- \*\*Status:\*\*\s+(\S+)/m);
      if (idMatch && statusMatch) backlogStatusById[idMatch[1]] = statusMatch[1].toLowerCase();
      if (idMatch && statusMatch && BACKLOG_DONE_STATUSES.has(statusMatch[1].toLowerCase())) {
        backlogDoneIds.add(idMatch[1]);
      }
      if (idMatch && depMatch) {
        const raw = depMatch[1].trim();
        const deps = raw === '—' ? [] : raw.split(/[,\s]+/).filter(d => /^T-\d+$/.test(d));
        backlogDeps[idMatch[1]] = deps;
      }
    }
  } catch { /* backlog optional */ }

  // Build a combined candidate list: in-flight tasks from TASK_STATUS + planned from BACKLOG.
  // In-flight tasks don't need dependency checks (they are already started or awaiting action).
  // IN_FLIGHT_STATUSES is imported from mavp-operator-lib.js — the single shared source of
  // truth for "what counts as active work" (see parseActiveTask() in that file, used by
  // --snapshot's Active task panel).
  const PLANNED_STATUSES = new Set(['planned']);

  // Collect in-flight candidates (no dependency gate — they are already in motion).
  // Fallback is IN_FLIGHT_FALLBACK_PRIORITY (3, active-development tier), not 99 —
  // a candidate here has already passed the IN_FLIGHT_STATUSES filter, so an
  // unrecognised status is still active work and must not rank below planned (T-528).
  const inFlightCandidates = activeTasks
    .filter(t => IN_FLIGHT_STATUSES.has(t.status))
    .map(t => ({ task: t, priority: STATUS_PRIORITY[t.status] ?? IN_FLIGHT_FALLBACK_PRIORITY }));

  // Collect planned candidates with dependency gate
  const plannedCandidates = (plannedTasks || [])
    .filter(t => PLANNED_STATUSES.has(t.status))
    .filter(t => {
      const deps = backlogDeps[t.id] || [];
      return deps.every(dep => mergedIds.has(dep) || backlogDoneIds.has(dep));
    })
    .map(t => ({ task: t, priority: STATUS_PRIORITY[t.status] ?? 99 }));

  // Also check activeTasks for any planned entries (legacy path — some projects may store
  // planned tasks in TASK_STATUS active section)
  const plannedFromActive = activeTasks
    .filter(t => PLANNED_STATUSES.has(t.status))
    .filter(t => {
      const deps = backlogDeps[t.id] || [];
      return deps.every(dep => mergedIds.has(dep) || backlogDoneIds.has(dep));
    })
    .map(t => ({ task: t, priority: STATUS_PRIORITY[t.status] ?? 99 }));

  // Merge and deduplicate by task id, then sort by priority (ascending = higher priority first)
  const seen = new Set();
  const allCandidates = [...inFlightCandidates, ...plannedCandidates, ...plannedFromActive]
    .filter(c => {
      if (seen.has(c.task.id)) return false;
      seen.add(c.task.id);
      return true;
    })
    .sort((a, b) => a.priority - b.priority);

  if (allCandidates.length > 0) {
    const storedIdMatch = staticFallback ? staticFallback.match(/^(T-\d+)/) : null;
    if (storedIdMatch && allCandidates.some(c => c.task.id === storedIdMatch[1])) {
      return { value: staticFallback, source: 'stored' };
    }
    // T-977: a stored directive displaced by unmet dependencies that are themselves
    // candidates is unblocked by those dependencies, so the winner is chosen among them
    // first (allCandidates is already priority-sorted, ties keep list order); otherwise
    // the top-ranked candidate wins as before.
    const unmetDepIds = storedIdMatch && backlogStatusById[storedIdMatch[1]] === 'planned'
      ? (backlogDeps[storedIdMatch[1]] || []).filter(dep => !mergedIds.has(dep) && !backlogDoneIds.has(dep))
      : [];
    const depWinner = unmetDepIds.length > 0
      ? allCandidates.find(c => unmetDepIds.includes(c.task.id))
      : null;
    const { task } = depWinner || allCandidates[0];
    const result = { value: renderComputedAction(task), source: 'computed' };
    // T-924: a stored directive with a leading task id lost to the computed candidate
    // because that task is not eligible — say so (additive; never changes which action wins).
    if (storedIdMatch) {
      const storedId = storedIdMatch[1];
      const stateOf = id => backlogStatusById[id]
        || (activeTasks.concat(plannedTasks || []).find(t => t.id === id) || {}).status
        || null;
      const unmet = (backlogDeps[storedId] || []).filter(dep => !mergedIds.has(dep) && !backlogDoneIds.has(dep));
      let reason;
      if (backlogStatusById[storedId] === undefined) {
        reason = 'not found in BACKLOG.md';
      } else if (backlogStatusById[storedId] === 'planned' && unmet.length > 0) {
        reason = 'depends on ' + unmet.map(dep => `${dep} (${stateOf(dep) || 'not found'})`).join(', ');
      } else {
        reason = `status is ${backlogStatusById[storedId]}, not an eligible candidate`;
      }
      result.displaced = { stored: staticFallback, task: storedId, reason };
    }
    return result;
  }

  return staticFallback ? { value: staticFallback, source: 'fallback' } : { value: null, source: null };
}

const PARLIAMENTARY_STAGES = new Set([
  'signal_intake', 'research', 'head_interpretation', 'packet_ready',
  'main_agent_decision', 'slice_conversion', 'qa_review',
  'merged_complete', 'deferred', 'rejected', 'abandoned',
]);

function detectGovernance(stage) {
  if (PARLIAMENTARY_STAGES.has(stage)) return true;
  const govDir = path.join(ROOT, 'docs', 'governance');
  try {
    if (!fs.existsSync(govDir)) return false;
    const files = fs.readdirSync(govDir);
    return files.some(f => f.startsWith('PARLIAMENTARY_DECISION_PACKET') && !f.endsWith('TEMPLATE.md'));
  } catch { return false; }
}

/**
 * Compare stored mavericks_version in PROCESS_STATE.json against current framework version.
 * Returns update notice string or null if up to date.
 */
function checkFrameworkVersion(json) {
  try {
    const { MAVERICKS_VERSION } = require(MAVERICKS_VERSION_FILE);
    const stored = json?.mavericks_version;
    if (!stored) return null;
    const cmp = semverCompare(stored, MAVERICKS_VERSION);
    if (cmp === 0) return null;
    if (cmp < 0) {
      return `Framework updated: project uses v${stored}, current is v${MAVERICKS_VERSION}. Run: ./scripts/mavp-operator --install --update .`;
    }
    // stored > MAVERICKS_VERSION: project is ahead
    return `Version divergence: project uses v${stored}, framework is v${MAVERICKS_VERSION}. This project may have local framework customizations.`;
  } catch {
    return null;
  }
}

/**
 * Read the validator's JSON findings for the current root (T-1025). The JSON
 * run exits with the same code as the plain run (1 for warnings, 2 for
 * failures); the shared runner captures stdout whatever the exit code.
 * Returns the parsed report, or null when it cannot be read or parsed.
 */
function readValidatorReport() {
  // T-1046: through the shared runner in JSON mode; a run that gave no parseable
  // report is not_run and reads as null.
  const run = runValidatorCommand({ root: ROOT, validatorPath: VALIDATOR, json: true });
  if (run.verdict === 'not_run') return null;
  try {
    const parsed = JSON.parse(run.stdout);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Count findings of one severity per check name. Returns a plain object
 * ordered by count (descending), then check name, so the text is stable.
 */
function countByCheck(findings, severity) {
  const tally = {};
  for (const f of findings) {
    if (f.severity !== severity) continue;
    const name = f.checkName || 'unnamed_check';
    tally[name] = (tally[name] || 0) + 1;
  }
  const ordered = {};
  Object.keys(tally)
    .sort((x, y) => tally[y] - tally[x] || (x < y ? -1 : x > y ? 1 : 0))
    .forEach(k => { ordered[k] = tally[k]; });
  return ordered;
}

function describeCounts(byCheck) {
  return Object.keys(byCheck).map(k => `${byCheck[k]} ${k}`).join(', ');
}

/**
 * Run validator silently. Returns { warning, warningDetail } where:
 *   warning — string or null
 *   warningDetail — structured object or null (only on exit 1)
 *
 * On exit 0: both are null.
 * On exit 1 (drifting): warning counts the warning findings and names the
 *   count per check, then names --validate (T-1025); warningDetail is parsed
 *   from the --json run and carries by_check, the per-check count map.
 * On exit 2 (repair required): warning counts the failure findings and names
 *   the count per check, then names --validate; warningDetail is null.
 * When the validator gave no verdict (T-1046: it threw, could not be started,
 *   was killed, or printed no report header): the warning says the validator did
 *   not run and nothing was checked, names the cause and --validate — never
 *   reported as drifting. Never crashes.
 *
 * Neither line names --close-session: closing the session clears no finding,
 * and on exit 2 it withholds its state write and its commit.
 */
function runValidatorCheck() {
  // T-1046: the verdict comes from the shared runner (exit status AND report
  // header). A validator that gave no verdict is reported as not run, never as
  // drifting. A lib that predates the runner is reported the same way.
  if (typeof runValidatorCommand !== 'function') {
    return {
      warning: `Validator did not run (the lib loaded from ${MAVERICKS_SCRIPTS_DIR} has no runValidatorCommand()) — nothing was checked. Run --validate for the full report.`,
      warningDetail: null,
      notRun: true,
    };
  }
  const run = runValidatorCommand({ root: ROOT, validatorPath: VALIDATOR });
  if (run.verdict === 'healthy') {
    return { warning: null, warningDetail: null };
  }
  if (run.verdict === 'not_run') {
    return {
      warning: `Validator did not run (${run.reason}) — nothing was checked. Run --validate for the full report.`,
      warningDetail: null,
      notRun: true,
    };
  }
  // Here the verdict is drifting (exit 1) or repair required (exit 2).
  const code = run.code;
  if (code === 1 || code === 2) {
    const state = code === 1 ? 'DRIFTING' : 'REPAIR REQUIRED';
    const severity = code === 1 ? 'warning' : 'failure';
    const noun = code === 1 ? 'warning' : 'failure';
    const fallback = `${state} — validator exit ${code}, findings could not be read. Run --validate for the full report.`;
    const report = readValidatorReport();
    const comparison = report && report.comparison;
    if (!comparison || !Array.isArray(comparison.findings)) {
      return { warning: fallback, warningDetail: null };
    }
    const findings = comparison.findings;
    const byCheck = countByCheck(findings, severity);
    const total = Object.keys(byCheck).reduce((n, k) => n + byCheck[k], 0);
    if (total === 0) {
      return { warning: fallback, warningDetail: null };
    }
    const warning = `${state} — ${total} validator ${noun}${total === 1 ? '' : 's'}: ${describeCounts(byCheck)}. Run --validate for the full report.`;
    if (code === 2) return { warning, warningDetail: null };

    const counts = comparison.counts || {};
    const bySeverity = counts.bySeverity || {};
    const divergences = findings
      .filter(f => f.severity === 'failure' || f.severity === 'warning')
      .map(f => ({
        task: f.taskId || null,
        check: f.checkName || null,
        fix: f.suggestedAction || null,
      }));
    const warningDetail = {
      state: 'DRIFTING',
      failures: bySeverity.failure || 0,
      warnings: bySeverity.warning || 0,
      divergences,
      by_check: byCheck,
      next_action: 'Run ./scripts/mavp-operator --validate for the full report.',
    };
    return { warning, warningDetail };
  }
  // Unreachable while the runner only returns the four verdicts; fail closed if it ever does.
  return { warning: 'Validator did not run (unknown verdict) — nothing was checked. Run --validate for the full report.', warningDetail: null };
}

/**
 * Attempt to read a SessionStart hook stdin JSON payload, without ever
 * blocking.
 *
 * When Claude Code invokes this script as a SessionStart hook, it pipes a
 * JSON payload on stdin. That payload MAY include the live `permission_mode`
 * (which can differ from the settings-file default, e.g. after
 * `claude --permission-mode plan`) and a `session_id` — but a hook-context
 * payload that omits `permission_mode` is still a real, valid payload, and
 * is distinguished below (T-663) from "no payload at all" (e.g. the
 * session-start skill's `!` command path, where stdin is either an
 * interactive TTY or an already-closed/empty pipe). This function must
 * never block waiting on stdin in either case.
 *
 * @returns {object|null} The parsed JSON payload object, or null when no
 *   usable payload is present (TTY, empty stdin, or malformed JSON).
 */
function readStdinHookPayload() {
  // An interactive TTY has no piped payload — reading from it would block
  // waiting on keyboard input, so skip the read entirely in that case.
  if (process.stdin.isTTY) return null;
  try {
    // With no piped input, fd 0 is an already-closed/empty pipe and this
    // returns immediately with an empty string — it does not block.
    const raw = fs.readFileSync(0, 'utf8');
    if (!raw || !raw.trim()) return null;
    const payload = JSON.parse(raw);
    return payload && typeof payload === 'object' ? payload : null;
  } catch {
    // No payload, empty stdin, or malformed JSON — fall back silently.
    return null;
  }
}

/**
 * Extract a usable `permission_mode` string from a parsed hook payload.
 *
 * @param {object|null} payload - Result of readStdinHookPayload().
 * @returns {string|null}
 */
function extractHookPayloadPermissionMode(payload) {
  const mode = payload && payload.permission_mode;
  return typeof mode === 'string' && mode.length > 0 ? mode : null;
}

/**
 * Extract a usable `session_id` string from a parsed hook payload, when
 * present — purely diagnostic, stored alongside the persisted mode.
 *
 * @param {object|null} payload - Result of readStdinHookPayload().
 * @returns {string|null}
 */
function extractHookPayloadSessionId(payload) {
  const sessionId = payload && payload.session_id;
  return typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : null;
}

/**
 * Persist a runtime permission_mode override (from a SessionStart hook
 * stdin payload observed THIS session) to a gitignored state file so other
 * tools invoked later in the session (e.g. --close-session) can honor a
 * live override even when the settings files on disk say otherwise.
 *
 * Shape (T-663): session-scoped JSON `{mode, session_id?, written_at}` —
 * not a bare string. A `session_id` is included only when the hook payload
 * carried one.
 *
 * Best-effort and silent: any failure (unwritable filesystem, missing
 * permissions, etc.) is swallowed so this never breaks the --agent path.
 *
 * @param {string} root - Absolute path to the project root.
 * @param {{mode: string, sessionId?: string|null}} args
 */
function persistRuntimePermissionMode(root, { mode, sessionId } = {}) {
  try {
    const dir = path.join(root, '.mavp');
    fs.mkdirSync(dir, { recursive: true });
    const record = { mode, written_at: new Date().toISOString() };
    if (sessionId) record.session_id = sessionId;
    fs.writeFileSync(path.join(dir, 'permission-mode'), `${JSON.stringify(record)}\n`, 'utf8');
  } catch {
    // Best-effort only — never break the --agent path on a write failure.
  }
}

/**
 * Delete a stale persisted runtime permission_mode. Called when THIS
 * session's SessionStart hook payload is present (valid JSON, hook context)
 * but omits `permission_mode` — an earlier session's persisted value can no
 * longer be trusted as "this session's" state, so it is removed rather than
 * left to serve a stale value. A manual (no-payload) invocation must NEVER
 * call this — see the call site in main() for the payload-presence gate.
 *
 * Best-effort and silent: any failure (already absent, unwritable
 * filesystem, etc.) is swallowed so this never breaks the --agent path.
 *
 * @param {string} root - Absolute path to the project root.
 */
function deletePersistedPermissionMode(root) {
  try {
    fs.rmSync(path.join(root, '.mavp', 'permission-mode'), { force: true });
  } catch {
    // Best-effort only — never break the --agent path on a delete failure.
  }
}

const USAGE_TEXT = [
  'Usage: ./scripts/mavp-operator --agent [--brief]',
  '',
  'Prints a compact JSON session brief for the Main Agent (stage, active slices,',
  'next_action, blockers, must-read set). --brief runs the same collection and',
  'side effects but prints the operator-facing session brief text instead of JSON.',
  '--help/-h prints this text and exits before reading or writing any project state.',
  '',
].join('\n');

// T-972: passed pushes the execution log does not quote. Read-only — it opens
// .mavp/push-journal.jsonl and EXECUTION_LOG.md and writes nothing. Never throws.
//
// A passed branch-ref entry is "quoted" when EXECUTION_LOG.md contains an
// `old..new` (or `old...new`) pair of hex tokens, at least seven characters
// each, where the first is a prefix of the entry's full old hash and the second
// a prefix of its full new hash. An all-zero old hash (a branch's first push)
// has no range to quote and is never listed; neither is an all-zero new hash (a
// deletion). Refused and skipped entries, and non-branch refs, are never listed.
function computeUnloggedPushes(root) {
  try {
    let journalText;
    try {
      journalText = readUtf8(path.join(root, '.mavp', 'push-journal.jsonl'));
    } catch {
      return [];
    }
    let logText = '';
    try {
      logText = readUtf8(path.join(root, 'EXECUTION_LOG.md'));
    } catch { /* no log: nothing is quoted */ }
    const pairs = [];
    const pairPattern = /\b([0-9a-f]{7,40})\.\.\.?([0-9a-f]{7,40})\b/gi;
    let m;
    while ((m = pairPattern.exec(logText)) !== null) pairs.push([m[1].toLowerCase(), m[2].toLowerCase()]);
    const zero = /^0+$/;
    const unlogged = [];
    for (const line of journalText.split('\n')) {
      if (!line.trim()) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (!e || typeof e !== 'object' || e.outcome !== 'passed') continue;
      if (typeof e.ref !== 'string' || !e.ref.startsWith('refs/heads/')) continue;
      if (typeof e.old !== 'string' || typeof e.new !== 'string') continue;
      const oldSha = e.old.toLowerCase();
      const newSha = e.new.toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(oldSha) || !/^[0-9a-f]{40}$/.test(newSha)) continue;
      if (zero.test(oldSha) || zero.test(newSha)) continue;
      if (pairs.some(([a, b]) => oldSha.startsWith(a) && newSha.startsWith(b))) continue;
      unlogged.push({ time: e.time, ref: e.ref, old: e.old, new: e.new, gate_line: e.gate_line });
    }
    return unlogged;
  } catch {
    return [];
  }
}

// Text form of the same list, appended to the --brief rendering (the shared
// renderer in mavp-operator-lib.js is outside this change's perimeter).
function renderUnloggedPushes(unlogged) {
  const out = [`> [!NOTE] Unlogged pushes: ${unlogged.length} journalled passed push(es) EXECUTION_LOG.md does not quote — log each range with its gate line`];
  for (const p of unlogged) {
    out.push(`> - ${p.ref} ${p.old.slice(0, 8)}..${p.new.slice(0, 8)} (${p.time || 'time not recorded'})`);
    out.push(`>   ${p.gate_line}`);
  }
  return `${out.join('\n')}\n`;
}

function main() {
  // T-847: a never-a-project root (placeholder tree, the machine-shared
  // framework-source clone, a linked worktree, a caller inside one) is still
  // reported on, but this surface's incidental writes are skipped there.
  const writeGuard = guardReportingWrite(ROOT, '--agent');
  if (writeGuard.skip) {
    process.stderr.write(`${writeGuard.note}\n`);
  } else {
    generateProcessStateMd(PROCESS_STATE_JSON, PROCESS_STATE_MD);
  }

  const json = readProcessStateJson();
  let processStateMdText = '';
  try {
    processStateMdText = readUtf8(PROCESS_STATE_MD);
  } catch (error) {
    // Only a skipped regeneration may tolerate a missing file; otherwise keep the original throw.
    if (!writeGuard.skip) throw error;
  }
  const md = parseProcessStateMd(processStateMdText);
  const activeTasks = parseActiveTaskStatus(readUtf8(TASK_STATUS_MD));
  // IN_FLIGHT_STATUSES is imported from mavp-operator-lib.js — the single shared source
  // of truth for "what counts as active work" (see the note on that Set's definition
  // for the deliberate exclusion of qa_passed). Do not redefine a local copy here — a
  // stale local copy missing needs_fix/security_needs_fix/ux_needs_fix is exactly the
  // bug this alias replaces (T-525): it silently dropped review-failed in-flight tasks
  // from active_slices.
  const deployedStatuses = new Set(['deployed_dev', 'deployed_prod']);

  // Load module registry and backlog metadata for enriching active_slices output.
  // Registry is read from project-level docs/MODULES.md (respects MAVERICKS_PROJECT_ROOT).
  // T-791: the single lib parser; the root is passed explicitly (env var, else cwd)
  // to keep the registry-path resolution the removed local copy had (the validator's
  // resolveModulesPath()), which differs from lib's ROOT default in self-mode.
  const moduleRegistry = parseModuleRegistry(process.env.MAVERICKS_PROJECT_ROOT || process.cwd());
  let backlogMeta = {};
  let plannedTasks = [];
  let backlogTaskStatuses = {};
  try {
    const backlogContent = readUtf8(BACKLOG_MD);
    backlogMeta = parseBacklogTaskMeta(backlogContent);
    plannedTasks = parsePlannedTasksFromActiveWave(backlogContent);
    backlogTaskStatuses = parseBacklogTaskStatuses(backlogContent);
  } catch { /* backlog optional */ }

  const stage = json?.stage || md.stage || 'unknown';
  const initiative = json?.initiative || md.initiative || 'unknown';

  // Run the validator once, up-front, so its live result (not a stale string
  // baked into PROCESS_STATE.json) can drive blocker resolution below.
  const { warning: validatorWarning, warningDetail: validatorWarningDetail, notRun: validatorNotRun } = runValidatorCheck();

  // Resolve blocker from PROCESS_STATE.json (preferred) or PROCESS_STATE.md blockers list.
  // Rule: surface PROCESS_STATE_WARNING iff the validator we just ran above returned the
  // exit-2 REPAIR REQUIRED condition — the live validator result is the authoritative
  // source, not a substring match over PROCESS_STATE.json's narrative fields (wave_goal,
  // wave_summary, strategy notes can legitimately quote the phrase "REPAIR REQUIRED"
  // while describing the problem, which previously false-positived this latch — T-512).
  // This check takes priority — even if json.blocker itself contains "REPAIR REQUIRED",
  // normalise to the canonical sentinel value.
  let blocker;
  const isValidatorRepairRequired = typeof validatorWarning === 'string' && validatorWarning.includes('REPAIR REQUIRED');
  // T-1066: a validator that gave no verdict is treated like repair required (T-1046) —
  // the same sentinel is reused: its only readers print it and stop, none branches on the value.
  if (isValidatorRepairRequired || validatorNotRun === true) {
    blocker = 'PROCESS_STATE_WARNING';
  } else {
    blocker = (json && json.blocker) || null;
  }
  // Fall back to PROCESS_STATE.md blockers list when JSON has no blocker.
  if (!blocker && md.blockers.length > 0) blocker = md.blockers[0];
  // Normalise legacy "none" string to null so downstream checks treat it as absent.
  if (blocker === 'none' || blocker === '') blocker = null;

  // T-807: normalise the empty / "none" placeholder (JSON or generated PROCESS_STATE.md) to null.
  const staticNextAction = normalizeStaticNextAction(json?.next_action)
    || (md.nextHandoff.length > 0 ? normalizeStaticNextAction(md.nextHandoff[0]) : null);
  const lastUpdated = json?.last_updated || md.lastUpdate || 'unknown';
  const stageOwner = json?.stage_owner || 'main_agent';

  // Detect stale next_action: if the task ID referenced in the static next_action
  // (from PROCESS_STATE.json) has a terminal status (merged, deprecated, deferred) in
  // BACKLOG.md, recompute without the static fallback so we get a fresh answer from
  // active/planned tasks — same behaviour as when next_action is empty.
  const STALE_STATUSES = new Set(['merged', 'deprecated', 'deferred']);
  let next_action_stale = false;
  const staticTaskIdMatch = staticNextAction ? staticNextAction.match(/^(T-\d+)/) : null;
  if (staticTaskIdMatch) {
    const staticTaskId = staticTaskIdMatch[1];
    const staticTaskStatus = backlogTaskStatuses[staticTaskId];
    if (staticTaskStatus && STALE_STATUSES.has(staticTaskStatus)) {
      next_action_stale = true;
    }
  }

  const resolvedNextAction = resolveNextAction(activeTasks, plannedTasks, next_action_stale ? null : staticNextAction);
  let next_action = resolvedNextAction.value;
  let next_action_source = resolvedNextAction.source;

  // Additive-only: classify the static next_action's SHAPE (directive vs. freeform
  // prose) so a copied volatile fact (framework version, unpushed-commit count) with
  // no invalidation trigger is surfaced even though it can't be caught by the
  // leading-T-NNN staleness check above (staticTaskIdMatch is null for prose).
  // Never overrides next_action_stale or computeNextAction — see T-350.
  const nextActionClassification = classifyNextAction(staticNextAction);
  const next_action_unverified = Boolean(staticNextAction) && !staticTaskIdMatch;
  const next_action_volatile_facts = nextActionClassification.volatile_facts;

  const updateNotice = checkFrameworkVersion(json);
  const wave = json?.wave || null;
  const wave_session = json?.wave_session != null ? json.wave_session : null;
  const wave_goal = json?.wave_goal != null ? json.wave_goal : null;
  const governance = detectGovernance(stage);

  // deploy_contours controls deploy pipeline visibility:
  //   0 — no separate deploy step; merged = fully deployed; deploy_queue is always empty
  //   1 — single contour, auto-deploy-on-merge; merged = already deployed; no pending state
  //   2 — dev + prod contours (default when field is absent); merged tasks are deploy_pending
  const deployContours = json?.deploy_contours != null ? json.deploy_contours : 2;

  // Tasks that are merged but not yet deployed to any environment.
  // When deploy_contours <= 1, skip deploy queue entirely:
  //   0 — no deploy pipeline; merged is the final state.
  //   1 — single contour with auto-deploy-on-merge; merged = already deployed; no pending state.
  const deployQueue = buildDeployQueue(activeTasks, backlogMeta, deployContours);

  // When any tasks are in the deploy queue, surface the count directly in next_action
  // so operators see it at session start rather than needing to scan the full JSON.
  // Suppressed when deploy_contours <= 1 (no separate deploy step or auto-deploy-on-merge).
  if (deployQueue.length > 0) {
    const prereqCount = deployQueue.filter(t => t.prod_prerequisites && t.prod_prerequisites.length > 0).length;
    const prereqSuffix = prereqCount > 0 ? ` (${prereqCount} with prod prerequisites)` : '';
    const deployPrefix = `⚠ ${deployQueue.length} task(s) awaiting prod deploy${prereqSuffix} — promote before new work`;
    if (next_action) {
      next_action = `${deployPrefix}, or: ${next_action}`;
    } else {
      next_action = deployPrefix;
      next_action_source = 'computed';
    }
  }

  // Compute due/overdue rechecks from PROCESS_STATE.json rechecks[] registry.
  // T-767: today is read from the real clock (todayIso()), never from
  // last_updated — a recheck due today must surface at session start even
  // when no state artifact was written since it came due. The `lastUpdated`
  // display above (line 668) is unrelated and stays sourced from json.last_updated.
  // Entries with due <= today are surfaced.
  const recheckToday = todayIso();
  const rechecks = json?.rechecks || [];
  const { due: rechecksDue, overdue: rechecksOverdue } = computeDueRechecks(rechecks, recheckToday);
  // Combine: overdue entries first (more urgent), then due-today entries.
  // Each emitted entry carries: id, task, title, due, and an overdue boolean flag.
  const dueRechecks = [
    ...rechecksOverdue.map(e => ({ ...e, overdue: true })),
    ...rechecksDue.map(e => ({ ...e, overdue: false })),
  ];

  // Warn when a significant number of tasks are awaiting prod promotion.
  const DEPLOY_WARNING_THRESHOLD = 5;
  const deployedDevCount = deployQueue.filter(t => t.status === 'deployed_dev').length;
  const deployWarning = deployedDevCount >= DEPLOY_WARNING_THRESHOLD
    ? `${deployedDevCount} tasks awaiting prod promotion`
    : null;

  // Enrich active_slices with module, context_docs, repo from backlog + module registry
  const activeSlices = activeTasks
    .filter(t => IN_FLIGHT_STATUSES.has(t.status))
    .map(t => {
      // Prefer module/repo from TASK_STATUS, fall back to BACKLOG
      const bm = backlogMeta[t.id] || {};
      const moduleId = t.module || bm.module || null;
      const repo = t.repo || bm.repo || null;
      const contextDocs = moduleId && moduleRegistry[moduleId]
        ? moduleRegistry[moduleId].context_docs
        : [];
      // Additive-only: surface the task's context prefetch bundle (T-394) when
      // it exists on disk. Absent files are silently omitted — never created here.
      const contextBundlePath = resolveContextBundlePath(t.id, ROOT);
      const contextBundleExists = fs.existsSync(contextBundlePath);
      // Additive-only: surface the parsed cross-repo Blocked by: refs (T-393)
      // when the task declares them. Absent field is silently omitted.
      const blockedBy = bm.blockedByRaw ? parseBlockedBy(bm.blockedByRaw) : [];
      // Additive-only: surface the parsed Hold: field (T-496, DR-005) when the
      // task declares one, so a deliberately-held task is distinguishable from
      // a stalled one at session start. Absent field is silently omitted.
      const hold = bm.holdRaw ? parseHold(bm.holdRaw) : null;
      return {
        ...t,
        ...(moduleId ? { module: moduleId } : {}),
        ...(contextDocs.length > 0 ? { context_docs: contextDocs } : {}),
        ...(repo ? { repo } : {}),
        ...(contextBundleExists ? { context_bundle: path.relative(ROOT, contextBundlePath) } : {}),
        ...(blockedBy.length > 0 ? { blocked_by: blockedBy } : {}),
        ...(hold ? { hold } : {}),
      };
    });

  // Additive-only: T-391 must-read set — files changed since the previous
  // --close-session commit (via git) unioned with the context_docs already
  // resolved onto activeSlices above. Degrades silently (empty array) when
  // git is unavailable or ROOT isn't a git repo; field is omitted entirely
  // below when the combined set is empty.
  // T-781: ledgers are excluded inside computeMustRead; files over
  // artifact_budgets.must_read_max_chars move to the additive must_read_oversized.
  const mustReadBudgets = (readProcessStateJson() || {}).artifact_budgets;
  // T-799: in an adopter tree (never in a framework source tree, where the
  // partition is a no-op) files `mavp-install.js --update` rewrites move out of
  // must_read/must_read_oversized into the additive must_read_framework. An
  // in-flight task's own context_docs are protected and always stay in must_read.
  const declaredContextDocs = [];
  for (const s of activeSlices) {
    if (Array.isArray(s.context_docs)) declaredContextDocs.push(...s.context_docs);
  }
  const { kept: mustReadCandidates, framework: mustReadFramework } = partitionInstallerManaged(
    ROOT,
    computeMustRead(ROOT, activeSlices),
    { protect: declaredContextDocs }
  );
  const { mustRead, oversized: mustReadOversized, notText: mustReadNotText } = splitMustReadOversized(
    ROOT,
    mustReadCandidates,
    mustReadBudgets && typeof mustReadBudgets === 'object' ? mustReadBudgets.must_read_max_chars : undefined
  );

  // T-663: split effective-vs-declared permission-mode reporting.
  //
  // hookPayload is the raw parsed stdin JSON (or null when no payload was
  // piped at all — TTY, empty stdin, or malformed JSON). Its PRESENCE (not
  // just its permission_mode field) is what distinguishes a hook-context
  // invocation from a manual one:
  //   - hook payload present, permission_mode set  -> persist it (fresh, this session).
  //   - hook payload present, permission_mode ABSENT -> hook-context invocation
  //     whose payload lacks the field; any earlier-session persisted value is
  //     now stale for THIS session and is deleted, never left to serve a
  //     confidently-wrong value.
  //   - hook payload absent (manual/no-payload invocation) -> leave any
  //     persisted file untouched; it may still be valid from an earlier
  //     session's hook context.
  const hookPayload = readStdinHookPayload();
  const hookPayloadMode = extractHookPayloadPermissionMode(hookPayload);
  // T-847: neither the persist nor the delete runs when the write guard skipped
  // this surface's writes (a never-a-project root must not gain or lose a .mavp file).
  if (writeGuard.skip) {
    // no .mavp/permission-mode write or delete
  } else if (hookPayloadMode) {
    persistRuntimePermissionMode(ROOT, { mode: hookPayloadMode, sessionId: extractHookPayloadSessionId(hookPayload) });
  } else if (hookPayload !== null) {
    deletePersistedPermissionMode(ROOT);
  }

  // Shared fallback order (payload > persisted > settings) — the SAME order
  // --close-session now uses (see mavp-operator-close-session.js), closing
  // the prior asymmetry where --agent skipped the persisted file entirely.
  const { mode: permissionMode, source: permissionModeSource } = resolvePermissionMode(ROOT, { hookPayloadMode });
  // verified is true ONLY when the value came from a harness payload observed
  // THIS session — reading more files (persisted, settings) can never make
  // this true, because a mode resolved once at session start can be stale
  // even when every settings file agrees.
  const permissionModeVerified = permissionModeSource === 'hook_payload';
  // Fact report only, never a resolution — see detectPermissionModeConflict()
  // in mavp-operator-lib.js for why no winner is picked here.
  const permissionModeConflict = detectPermissionModeConflict(ROOT);

  // T-829: additive intake counters, read-only. The framework root (it carries
  // scripts/mavp-operator-lib.js) reports its untriaged queue; an adopter root reports
  // answers to its own alias that it has not yet acknowledged. Never breaks --agent.
  let intakeUntriaged = 0;
  let feedbackAnswersUnacked = 0;
  try {
    if (fs.existsSync(path.join(ROOT, 'scripts', 'mavp-operator-lib.js'))) {
      intakeUntriaged = countIntakeUntriaged(resolveIntakeDir());
    } else if (typeof json?.feedback_alias === 'string' && json.feedback_alias) {
      feedbackAnswersUnacked = countUnackedFeedbackAnswers(resolveIntakeDir(), json.feedback_alias);
    }
  } catch { /* intake counters are advisory */ }

  // T-865: additive, read-only count of SKILL_PROPOSALS/*.md with no Decision ticked.
  // Reported in framework and adopter roots alike; writes nothing; never breaks --agent.
  let skillProposalsUnreviewed = 0;
  try {
    skillProposalsUnreviewed = countUnreviewedSkillProposals(path.join(ROOT, 'SKILL_PROPOSALS'));
  } catch { /* skill-proposal counter is advisory */ }

  // T-972: additive, read-only; omitted when every passed push is quoted.
  const unloggedPushes = computeUnloggedPushes(ROOT);

  // T-1028: additive, read-only; commits on the current branch not yet on its upstream, counted from
  // local refs (no fetch, so the figure is as of the last fetch). Omitted at zero, with no upstream,
  // on a detached HEAD and outside a repository. Writes nothing.
  const unpushed = getUnpushedCommits(ROOT, { limit: 0 });

  // T-996: additive, read-only (every status call runs with GIT_OPTIONAL_LOCKS=0);
  // always an array, empty when no linked worktree holds uncommitted changes, when
  // ROOT is not a repository, and in a never-a-project root. Never throws.
  let worktreesUncommitted = [];
  try {
    worktreesUncommitted = writeGuard.skip ? [] : listUncommittedWorktrees(ROOT);
  } catch { /* advisory */ }

  const output = {
    initiative,
    stage,
    stage_owner: stageOwner,
    permission_mode: permissionMode,
    permission_mode_source: permissionModeSource,
    permission_mode_verified: permissionModeVerified,
    ...(permissionModeConflict ? { permission_mode_conflict: permissionModeConflict } : {}),
    ...(wave ? { wave } : {}),
    ...(wave_session != null ? { wave_session } : {}),
    ...(wave_goal != null ? { wave_goal } : {}),
    ...(governance ? { governance: true } : {}),
    active_slices: activeSlices,
    ...(plannedTasks.length > 0 ? { planned_tasks: plannedTasks } : {}),
    ...(deployContours === 0 ? { deploy_queue: [] } : deployQueue.length > 0 ? { deploy_queue: deployQueue } : {}),
    ...(deployWarning ? { deploy_warning: deployWarning } : {}),
    blocker,
    next_action,
    ...(next_action != null ? { next_action_source } : {}),
    ...(resolvedNextAction.displaced ? { next_action_displaced: resolvedNextAction.displaced } : {}),
    ...(next_action_stale ? { next_action_stale: true } : {}),
    ...(next_action_unverified ? { next_action_unverified: true } : {}),
    ...(next_action_volatile_facts.length > 0 ? { next_action_volatile_facts } : {}),
    last_updated: lastUpdated,
    ...(validatorWarning ? { WARNING: validatorWarning } : {}),
    ...(validatorWarningDetail ? { WARNING_DETAIL: validatorWarningDetail } : {}),
    ...(updateNotice ? { UPDATE_AVAILABLE: updateNotice } : {}),
    ...(dueRechecks.length > 0 ? { due_rechecks: dueRechecks } : {}),
    ...(mustRead.length > 0 ? { must_read: mustRead } : {}),
    ...(mustReadOversized.length > 0 ? { must_read_oversized: mustReadOversized } : {}),
    ...(mustReadFramework.length > 0 ? { must_read_framework: mustReadFramework } : {}),
    // T-1066: additive; changed files whose first 8192 bytes hold a NUL byte (not read as text).
    ...(mustReadNotText.length > 0 ? { must_read_not_text: mustReadNotText } : {}),
    ...(intakeUntriaged > 0 ? { intake_untriaged: intakeUntriaged } : {}),
    ...(feedbackAnswersUnacked > 0 ? { feedback_answers_unacked: feedbackAnswersUnacked } : {}),
    ...(skillProposalsUnreviewed > 0 ? { skill_proposals_unreviewed: skillProposalsUnreviewed } : {}),
    ...(unloggedPushes.length > 0 ? { unlogged_pushes: unloggedPushes } : {}),
    ...(unpushed && unpushed.count > 0 ? { unpushed_commits: { branch: unpushed.branch, upstream: unpushed.upstream, count: unpushed.count } } : {}),
    worktrees_uncommitted: worktreesUncommitted,
    // T-847: additive, present only when this run skipped its state writes in a never-a-project root.
    ...(writeGuard.skip
      ? { reporting_write_skipped: { discriminator: writeGuard.discriminator, resolved_root: writeGuard.resolvedRoot, reason: writeGuard.discriminatorText } }
      : {}),
  };

  if (process.argv.slice(2).includes('--brief')) {
    // T-888: same run, same side effects as above — only the rendering differs.
    // firstRun = the project's onboarding file is still present (the session-start
    // skill deletes it only after this brief has been printed).
    process.stdout.write(renderSessionBrief(output, { firstRun: fs.existsSync(path.join(ROOT, 'ONBOARDING.md')) }));
    if (unloggedPushes.length > 0) process.stdout.write(`\n${renderUnloggedPushes(unloggedPushes)}`);
    return;
  }
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
}

// T-528: guard the CLI entry point so this file can also be `require()`d as a
// module (e.g. by scripts/test-status-priority-agreement.js, to unit-test
// STATUS_PRIORITY/computeNextAction directly without spawning a subprocess).
// `node scripts/mavp-operator-agent.js` (the existing CLI path, and how every
// other test in scripts/test-*.js exercises this file via execFileSync) still
// runs main() exactly as before — require.main === module only when this file
// is the process entry point, never when it is require()d.
if (require.main === module) {
  try {
    // T-847: --help/-h exits before any state read or write (main() regenerates PROCESS_STATE.md).
    // T-917: the same check now goes through the shared helper (-h kept for this surface).
    if (!handleHelpFlag(USAGE_TEXT, { short: true })) {
      main();
    }
  } catch (error) {
    process.stderr.write(`agent summary failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}

// Additive export (T-528) — the CLI JSON output schema (stdout of `node
// mavp-operator-agent.js`) is unchanged; this only adds a module-require
// surface for unit tests.
module.exports = { STATUS_PRIORITY, NEXT_ACTOR_BY_STATUS, renderComputedAction, computeNextAction, resolveNextAction, normalizeStaticNextAction };
