'use strict';
// mavp-corpus-guard: always-run
// Corpus-wide guard: run-tests.js appends this to every --filter run (.claude/rules/scripts.md).
// mavp-declared-in: .claude/rules/docs.md :: Agent spec invariants
// Regression test: T-470 — mechanical guard for agent-frontmatter vs
// docs/AGENT_SPEC.md drift.
//
// No script under scripts/ previously read agent frontmatter, so agreement
// between each .claude/agents/*.md `model:`/`maxTurns:` and AGENT_SPEC.md's
// per-role policy tables was manually maintained (T-459 showed this drift
// class occurs and lagged undetected). This test:
//   1. Parses every .claude/agents/*.md frontmatter `model:` and `maxTurns:`.
//   2. Parses AGENT_SPEC.md's worker/architect model defaults and its
//      per-role maxTurns table.
//   3. Asserts each spec's values match the corresponding AGENT_SPEC.md
//      entry, failing loudly (naming role, field, spec value vs table
//      value) on any mismatch or missing counterpart in either direction.
//
// T-822 / T-841: the architect, analyst and exa-researcher are Fable-only
// roles. This test also:
//   7. Parses AGENT_SPEC.md's "Fable-only roles (...) declare `model: ...`"
//      roster sentence (same shape as the worker sentence) and pins the
//      derived Fable-only roster with deepStrictEqual.
//   8. Runs the "Model self-report" section + literal-parity check for every
//      Fable-only roster role (not just one role).
//   9. Asserts every spec's frontmatter `model:` is a bare family alias, and
//      that no versioned family token appears in any agent spec or in
//      AGENT_SPEC.md (family names only, never a version).
//
// T-728: a report-only role (its deny-tools list denies BOTH Edit and
// Write — the report is its sole deliverable) needs a spec-embedded
// "## Budget awareness" section so a self-counting agent has a real number
// to converge against, instead of a brief-only "Turn budget:" line that no
// hook or script can force to be present. This test additionally:
//   4. Derives the report-only roster mechanically from each spec's
//      frontmatter `deny-tools:` line (both "Edit" and "Write" present).
//   5. Asserts every roster member's body text has a "## Budget awareness"
//      section.
//   6. Asserts that section states the role's turn budget in the chosen
//      machine-readable form — a backticked `maxTurns: N` literal — and
//      that N equals the spec's own frontmatter maxTurns.
//
// T-1008: every spec with a numeric maxTurns also carries a
// "## Turn-budget notice" section containing the notice prefix, and that prefix
// equals the exported constant of scripts/mavp-turn-notice-hook.js.
//
// T-1014: the section BODY is pinned too. The trimmed body of every such spec's
// section must equal the one fenced block of AGENT_SPEC.md's "### Turn-budget
// notice" section ("Canonical section body"), so the security-relevant wording
// cannot drift in one of the copies unnoticed. A failure names the spec file.
//
// T-1031: two more invariants, each failing with the spec file named. (a) Notice
// section uniqueness: a spec holds exactly one "## Turn-budget notice" heading and
// the notice prefix occurs nowhere outside that section (the body pin reads only
// the first section, so a second one with another body would pass it). (b) A spec
// whose frontmatter `tools:` line names Bash in any form (a `Bash(pattern)` entry
// counts) carries the section pointer "Stopping processes - by PID only"; a spec
// with no Bash in its tools line (deny-tools is not read) carries no such duty.
// Text that contradicts the notice in other words stays an accepted boundary.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');

const REPO_ROOT = path.join(__dirname, '..');
const AGENTS_DIR = path.join(REPO_ROOT, '.claude', 'agents');
const AGENT_SPEC_PATH = path.join(REPO_ROOT, 'docs', 'AGENT_SPEC.md');
// T-889: the brief template moved out of CLAUDE.md into the spawn-brief skill,
// so the parity check reads the skill file. CLAUDE.md keeps only a stub.
const SPAWN_BRIEF_SKILL_PATH = path.join(REPO_ROOT, '.claude', 'skills', 'spawn-brief', 'SKILL.md');
const SPAWN_BRIEF_LABEL = '.claude/skills/spawn-brief/SKILL.md';

const TEMPLATE_HEADING = '## Sub-agent brief template';
const COMPLETION_TOKEN_MARKER = 'MAVP_REPORT';

// ---------------------------------------------------------------------------
// Parse the "Sub-agent brief template" fenced block from a given doc, extract
// its field-name set (line-initial "Name:" prefixes), and check its
// "Before exiting" line references the completion-token marker.
//
// T-889: the "primary" copy is now .claude/skills/spawn-brief/SKILL.md (the
// template left CLAUDE.md); the variable names below keep "claude" as a
// historical prefix for that primary copy.
//
// T-623: docs/AGENT_SPEC.md's copy of the brief template had silently
// drifted from the primary copy's — missing five fields (Adjacent docs read, Read
// current main, Model, Effort, Turn budget) and a degraded "Before exiting"
// line with no completion-token wording. Nothing previously asserted the two
// templates stay in field-name parity; this guards that going forward.
// Wording differences between the two copies are expected and NOT a
// failure — only the field-name set and the completion-token marker are
// checked.
// ---------------------------------------------------------------------------

function extractTemplateFence(fullText, fileLabel) {
  const headingIdx = fullText.indexOf(TEMPLATE_HEADING);
  assert.ok(
    headingIdx !== -1,
    `${fileLabel}: no "${TEMPLATE_HEADING}" heading found`
  );
  const afterHeading = fullText.slice(headingIdx);
  const fenceMatch = afterHeading.match(/```\r?\n([\s\S]*?)\r?\n```/);
  assert.ok(
    fenceMatch,
    `${fileLabel}: no fenced code block found after "${TEMPLATE_HEADING}" heading`
  );
  return fenceMatch[1];
}

function extractTemplateFieldNames(fenceBlock) {
  const fieldNames = [];
  const lines = fenceBlock.split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^([A-Za-z][A-Za-z0-9_ ]*?):\s/);
    if (m) {
      fieldNames.push(m[1].trim());
    }
  }
  return fieldNames;
}

function findBeforeExitingLine(fenceBlock) {
  const lines = fenceBlock.split(/\r?\n/);
  return lines.find((line) => /^Before exiting:\s/.test(line));
}

function checkTemplateParity(claudeMdText, agentSpecText) {
  const failures = [];

  const claudeFence = extractTemplateFence(claudeMdText, SPAWN_BRIEF_LABEL);
  const specFence = extractTemplateFence(agentSpecText, 'docs/AGENT_SPEC.md');

  const claudeFields = new Set(extractTemplateFieldNames(claudeFence));
  const specFields = new Set(extractTemplateFieldNames(specFence));

  assert.ok(
    claudeFields.size > 0,
    `${SPAWN_BRIEF_LABEL}: parsed zero field names from the brief template fence`
  );
  assert.ok(
    specFields.size > 0,
    'docs/AGENT_SPEC.md: parsed zero field names from the brief template fence'
  );

  const missingFromSpec = [...claudeFields].filter((f) => !specFields.has(f));
  const missingFromClaude = [...specFields].filter((f) => !claudeFields.has(f));

  for (const field of missingFromSpec) {
    failures.push(
      `[template-parity] field "${field}" is present in ${SPAWN_BRIEF_LABEL}'s brief ` +
        `template but missing from docs/AGENT_SPEC.md's`
    );
  }
  for (const field of missingFromClaude) {
    failures.push(
      `[template-parity] field "${field}" is present in docs/AGENT_SPEC.md's ` +
        `brief template but missing from ${SPAWN_BRIEF_LABEL}'s`
    );
  }

  const claudeBeforeExiting = findBeforeExitingLine(claudeFence);
  const specBeforeExiting = findBeforeExitingLine(specFence);

  assert.ok(
    claudeBeforeExiting,
    `${SPAWN_BRIEF_LABEL}: brief template has no "Before exiting:" line`
  );
  assert.ok(
    specBeforeExiting,
    'docs/AGENT_SPEC.md: brief template has no "Before exiting:" line'
  );

  if (!claudeBeforeExiting.includes(COMPLETION_TOKEN_MARKER)) {
    failures.push(
      `[template-parity] ${SPAWN_BRIEF_LABEL}'s "Before exiting" line does not reference ` +
        `the completion-token marker ("${COMPLETION_TOKEN_MARKER}")`
    );
  }
  if (!specBeforeExiting.includes(COMPLETION_TOKEN_MARKER)) {
    failures.push(
      `[template-parity] docs/AGENT_SPEC.md's "Before exiting" line does not ` +
        `reference the completion-token marker ("${COMPLETION_TOKEN_MARKER}")`
    );
  }

  return failures;
}

// ---------------------------------------------------------------------------
// Parse .claude/agents/*.md frontmatter
// ---------------------------------------------------------------------------

const FRONTMATTER_BLOCK_RE = /^---\r?\n([\s\S]*?)\r?\n---/;

// Shared frontmatter-block extraction — the SAME regex parseFrontmatter()
// uses below, factored out so the no-hooks-key tripwire (T-753) parses
// frontmatter identically rather than re-implementing the extraction.
// Returns the raw block text, or null when no frontmatter fence is found.
function extractFrontmatterBlock(fileText) {
  const match = fileText.match(FRONTMATTER_BLOCK_RE);
  return match ? match[1] : null;
}

// ---------------------------------------------------------------------------
// T-753: no-frontmatter-hooks tripwire
//
// Two dated measurements and one documented rule (corrected by T-919):
//   - 2026-09-21: a detector .claude/agents spec whose ONLY hook
//     unconditionally blocked every Bash call — pure shell, no node, no
//     regex — registered successfully and did NOT fire, with the workspace
//     trust dialog unaccepted for this project (hasTrustDialogAccepted false).
//   - 2026-11-17 (RC-7 re-measure): the same shape of probe DID fire — both
//     Bash calls were blocked and the sentinel log held two lines — with the
//     trust dialog accepted (hasTrustDialogAccepted true), on the running
//     harness 2.1.326 (the CLAUDE_CODE_EXECPATH binary; the 2.1.197 figure
//     recorded on 2026-09-21 was the separate PATH CLI, not the running
//     harness).
//   - Documented rule: project-level subagent frontmatter hooks run only
//     after the workspace trust dialog is accepted for the folder that
//     contains the agent file; until then the subagent still runs but its
//     frontmatter hooks are skipped, with only a debug-log error. A -p
//     (headless) session does not count as trusted.
// A `hooks:` block is therefore trust-conditional: it gives no protection in
// an untrusted workspace and nothing in the session says so. A false sense of
// protection is the defect (T-752 removed exactly this from developer.md
// after discovering its destructive-git guard had never once executed), and
// an ill-formed `hooks:` value additionally unregisters the role silently.
// Adding a block needs an architect-gated decision that replaces THIS
// assertion.
//
// This is a SHAPE-ABSENCE check, not a shape-correctness check: it asserts
// no top-level `hooks:` key exists at all. Do NOT extend this into a
// shape-validity assertion for a `hooks:` block's contents — that would
// have certified T-752's inert block as "correctly formed," which is
// exactly the defect this tripwire exists to prevent.
const TOP_LEVEL_HOOKS_KEY_RE = /^hooks:/m;

function checkNoTopLevelHooksKey(fileText, fileLabel) {
  const block = extractFrontmatterBlock(fileText);
  if (block === null) {
    return `[no-hooks-tripwire] ${fileLabel}: no YAML frontmatter block found (cannot check for a "hooks:" key)`;
  }
  if (TOP_LEVEL_HOOKS_KEY_RE.test(block)) {
    return (
      `[no-hooks-tripwire] ${fileLabel}: frontmatter carries a top-level "hooks:" key. ` +
      'Frontmatter hooks are trust-conditional: a probe did NOT fire on 2026-09-21 with the ' +
      'workspace trust dialog unaccepted, and DID fire on 2026-11-17 with it accepted (running ' +
      'harness 2.1.326). Project-level subagent frontmatter hooks are skipped silently until ' +
      'trust is accepted for the folder containing the agent file, so a "hooks:" block gives no ' +
      'protection in an untrusted workspace; an ill-formed "hooks:" value also silently ' +
      'unregisters the role. Adding a "hooks:" block needs an architect-gated decision that ' +
      'replaces THIS assertion (see BACKLOG.md T-752/T-753/T-919).'
    );
  }
  return null;
}

function parseFrontmatter(fileText, fileName) {
  const block = extractFrontmatterBlock(fileText);
  assert.ok(block, `${fileName}: no YAML frontmatter block found`);

  const nameMatch = block.match(/^name:\s*(\S+)\s*$/m);
  const modelMatch = block.match(/^model:\s*(\S+)\s*$/m);
  const maxTurnsMatch = block.match(/^maxTurns:\s*(\d+)\s*$/m);
  const denyToolsMatch = block.match(/^deny-tools:\s*(.+)\s*$/m);

  assert.ok(nameMatch, `${fileName}: frontmatter missing "name:" field`);
  assert.ok(modelMatch, `${fileName}: frontmatter missing "model:" field`);
  assert.ok(maxTurnsMatch, `${fileName}: frontmatter missing "maxTurns:" field`);

  const denyTools = denyToolsMatch
    ? denyToolsMatch[1].trim().split(/\s+/)
    : [];

  return {
    name: nameMatch[1].trim(),
    model: modelMatch[1].trim(),
    maxTurns: Number(maxTurnsMatch[1]),
    denyTools,
  };
}

function loadAgentSpecs() {
  const files = fs
    .readdirSync(AGENTS_DIR)
    .filter((f) => f.endsWith('.md'))
    .sort();
  return files.map((file) => {
    const fullPath = path.join(AGENTS_DIR, file);
    const text = fs.readFileSync(fullPath, 'utf8');
    const parsed = parseFrontmatter(text, file);
    return { file, text, ...parsed };
  });
}

// ---------------------------------------------------------------------------
// T-728: report-only roster + "## Budget awareness" section checks
// ---------------------------------------------------------------------------

const BUDGET_HEADING = '## Budget awareness';
const TURN_NOTICE_HEADING = '## Turn-budget notice';

// T-1014: the canonical notice body. AGENT_SPEC.md's "### Turn-budget notice"
// section holds exactly one fenced block, without a language tag; the body of every
// role spec's "## Turn-budget notice" section must equal it once both are trimmed
// (line endings normalised). Returns { body } or { error }.
function extractCanonicalNoticeBody(specSectionText) {
  const blocks = [];
  const re = /^```([^\n]*)\n([\s\S]*?)\n```[ \t]*$/gm;
  let m;
  while ((m = re.exec(specSectionText)) !== null) blocks.push({ tag: m[1].trim(), text: m[2] });
  if (blocks.length !== 1) {
    return { error: `expected exactly one fenced block in the "### Turn-budget notice" section, found ${blocks.length}` };
  }
  if (blocks[0].tag !== '') {
    return { error: `the fenced block in the "### Turn-budget notice" section carries a language tag ("${blocks[0].tag}"); it must be a plain fence` };
  }
  const body = blocks[0].text.replace(/\r\n/g, '\n').trim();
  if (body === '') return { error: 'the fenced block in the "### Turn-budget notice" section is empty' };
  return { body };
}

// The trimmed body of a role spec's "## Turn-budget notice" section, or null.
function extractRoleNoticeBody(fileText) {
  const section = extractSectionByHeading(fileText, '\n' + TURN_NOTICE_HEADING + '\n', /\n## /);
  return section === null ? null : section.replace(/\r\n/g, '\n').trim();
}

// Describe where two bodies first differ, naming a short window of each.
function describeFirstDifference(actual, canonical) {
  let i = 0;
  while (i < actual.length && i < canonical.length && actual[i] === canonical[i]) i++;
  const window = (t) => JSON.stringify(t.slice(Math.max(0, i - 20), i + 40));
  return `first difference at character ${i}: spec has ${window(actual)}, canonical block has ${window(canonical)}`;
}

// Returns a failure message naming the file when the section body differs, else null.
function checkNoticeBodyAgainstCanonical(file, fileText, canonicalBody) {
  const body = extractRoleNoticeBody(fileText);
  if (body === null) return null; // the missing-section failure is reported separately
  if (body === canonicalBody) return null;
  return `${file}: the trimmed body of "${TURN_NOTICE_HEADING}" differs from the canonical block in docs/AGENT_SPEC.md ` +
    `("### Turn-budget notice", "Canonical section body"); ${describeFirstDifference(body, canonicalBody)}`;
}

// T-1031: the notice section must be unique and the prefix must live only in it.
// Returns a failure message naming the file, or null. A text with no section at
// all is reported separately by the missing-section check, so it returns null here.
function checkNoticeSectionUnique(file, fileText, prefix) {
  const text = fileText.replace(/\r\n/g, '\n');
  const headingCount = (text.match(/^## Turn-budget notice[ \t]*$/gm) || []).length;
  if (headingCount > 1) {
    return `${file}: holds ${headingCount} "${TURN_NOTICE_HEADING}" headings; a role spec carries exactly one`;
  }
  const headingIdx = text.indexOf('\n' + TURN_NOTICE_HEADING + '\n');
  if (headingIdx === -1) return null;
  const afterHeading = text.slice(headingIdx + 1 + TURN_NOTICE_HEADING.length);
  const boundary = afterHeading.match(/\n## /);
  const sectionEnd = boundary ? headingIdx + 1 + TURN_NOTICE_HEADING.length + boundary.index : text.length;
  const outside = text.slice(0, headingIdx) + '\n' + text.slice(sectionEnd);
  if (outside.includes(prefix)) {
    return `${file}: the notice prefix "${prefix}" occurs outside its "${TURN_NOTICE_HEADING}" section; ` +
      'only a harness-delivered notice carries it, so a spec may quote it nowhere else';
  }
  return null;
}

// T-1031: the stop-by-PID sentence is owed by every spec whose frontmatter tools
// line names Bash in any form (the tools line only; deny-tools is not read).
const STOP_BY_PID_POINTER = 'Stopping processes - by PID only';
function specToolsNameBash(fileText) {
  const block = extractFrontmatterBlock(fileText);
  if (!block) return false;
  // The tools value: the inline text after "tools:" plus any indented or dash-led
  // continuation lines (a YAML list). A line of another key, deny-tools included,
  // ends it, because "tools:" must open the line.
  const lines = block.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((line) => /^tools:/.test(line));
  if (start === -1) return false;
  const parts = [lines[start].replace(/^tools:/, '')];
  for (let i = start + 1; i < lines.length && /^(?:[ \t]+\S|-[ \t])/.test(lines[i]); i++) parts.push(lines[i]);
  // Pattern text in brackets is declared intent, not a tool name: drop it, then look
  // for the whole word Bash between separators (space, comma, list dash, bracket, quote).
  const value = parts.join('\n').replace(/\([^)]*\)/g, '()');
  return /(?:^|[\s,\[\-"'])Bash(?=$|[\s,\](\)"'])/.test(value);
}
function checkStopByPidSentence(file, fileText) {
  if (!specToolsNameBash(fileText)) return null;
  if (fileText.includes(STOP_BY_PID_POINTER)) return null;
  return `${file}: the frontmatter tools line names Bash but the spec lacks the section pointer ` +
    `"${STOP_BY_PID_POINTER}" (the stop-by-PID sentence of its Rules section)`;
}

// A report-only role is one whose deny-tools list denies BOTH Edit and
// Write — its report is its sole deliverable (e.g. ui-designer keeps Write
// allowed and is correctly excluded; developer/product-docs/technical-writer
// /frontend-design keep Edit+Write allowed and are correctly excluded).
function isReportOnlyRole(spec) {
  return spec.denyTools.includes('Edit') && spec.denyTools.includes('Write');
}

// Extract the "## Budget awareness" section body (everything up to the next
// "## " heading or end of file), or null when the heading is absent.
function extractBudgetAwarenessSection(fileText) {
  const headingIdx = fileText.indexOf(BUDGET_HEADING);
  if (headingIdx === -1) return null;
  const afterHeading = fileText.slice(headingIdx + BUDGET_HEADING.length);
  const nextHeadingMatch = afterHeading.match(/\n## /);
  return nextHeadingMatch
    ? afterHeading.slice(0, nextHeadingMatch.index)
    : afterHeading;
}

// Parse the chosen machine-readable number form: a backticked `maxTurns: N`
// literal inside the section body.
function parseBudgetSectionMaxTurns(sectionBody) {
  const m = sectionBody.match(/`maxTurns:\s*(\d+)`/);
  return m ? Number(m[1]) : null;
}

// ---------------------------------------------------------------------------
// T-733: architect "Model self-report" section extraction
// ---------------------------------------------------------------------------

const MODEL_SELF_REPORT_HEADING_ARCHITECT = '## Model self-report';
const MODEL_SELF_REPORT_HEADING_SPEC = '### Model self-report';
const MODEL_SELF_REPORT_PHRASE_RE = /`(Model self-report:[^`]+)`/;

// T-822: frontmatter `model:` must be a bare family alias, and no versioned
// family token may appear in any agent spec or in AGENT_SPEC.md. Both
// matchers are assembled at runtime from the family list so this file never
// carries a contiguous versioned-name literal of its own (reserved-shape
// rule, .claude/rules/scripts.md).
const MODEL_FAMILY_ALIASES = ['sonnet', 'opus', 'haiku', 'fable'];
const MODEL_FAMILY_ALT = MODEL_FAMILY_ALIASES.join('|');
const VERSIONED_FAMILY_TOKEN_RE = new RegExp(
  '(?:\\b(?:' + MODEL_FAMILY_ALT + ')[ -][0-9])|(?:claude-(?:' + MODEL_FAMILY_ALT + ')?-?[0-9])',
  'i'
);
const EXPECTED_FABLE_ONLY_ROSTER = ['analyst', 'architect', 'exa-researcher'];

// Extract the body of a named heading's section (everything up to the next
// heading matching boundaryRe, or end of file), or null when the heading is
// absent. Generalizes extractBudgetAwarenessSection() to an arbitrary
// heading string and boundary pattern, since AGENT_SPEC.md nests its
// "Model self-report" copy one level deeper (### under ## Model selection)
// than the architect spec's own (## top-level).
function extractSectionByHeading(fileText, heading, boundaryRe) {
  const headingIdx = fileText.indexOf(heading);
  if (headingIdx === -1) return null;
  const afterHeading = fileText.slice(headingIdx + heading.length);
  const boundaryMatch = afterHeading.match(boundaryRe);
  return boundaryMatch ? afterHeading.slice(0, boundaryMatch.index) : afterHeading;
}

// ---------------------------------------------------------------------------
// Parse docs/AGENT_SPEC.md per-role model + maxTurns policy
// ---------------------------------------------------------------------------

function parseSpecModelByRole(specText) {
  const modelByRole = {};

  // "All worker roles (developer, qa, ux, ...) declare `model: sonnet` ..."
  const workerMatch = specText.match(
    /All worker roles \(([^)]+)\) declare `model:\s*([^`]+)`/
  );
  assert.ok(
    workerMatch,
    'AGENT_SPEC.md: could not find the "All worker roles (...) declare `model: ...`" sentence'
  );
  const workerRoles = workerMatch[1].split(',').map((r) => r.trim());
  const workerModel = workerMatch[2].trim();
  for (const role of workerRoles) {
    modelByRole[role] = workerModel;
  }

  // "Fable-only roles (architect, analyst, exa-researcher) declare `model: fable` ..."
  const fableMatch = specText.match(
    /Fable-only roles \(([^)]+)\) declare `model:\s*([^`]+)`/
  );
  assert.ok(
    fableMatch,
    'AGENT_SPEC.md: could not find the "Fable-only roles (...) declare `model: ...`" sentence'
  );
  const fableOnlyRoles = fableMatch[1].split(',').map((r) => r.trim());
  const fableModel = fableMatch[2].trim();
  for (const role of fableOnlyRoles) {
    assert.ok(
      !(role in modelByRole),
      `AGENT_SPEC.md: role "${role}" is declared by both the worker sentence and the Fable-only roster sentence`
    );
    modelByRole[role] = fableModel;
  }

  return { modelByRole, fableOnlyRoles };
}

function parseSpecMaxTurnsByRole(specText) {
  const tableHeadingMatch = specText.match(
    /#### Per-role maxTurns table\s*\n([\s\S]*?)(\n####|\n###|\n## |$)/
  );
  assert.ok(
    tableHeadingMatch,
    'AGENT_SPEC.md: could not find the "Per-role maxTurns table" section'
  );
  const tableBlock = tableHeadingMatch[1];

  const maxTurnsByRole = {};
  const rowRe = /^\|\s*([A-Za-z0-9_-]+)\s*\|\s*(\d+)\s*\|/gm;
  let rowMatch;
  while ((rowMatch = rowRe.exec(tableBlock)) !== null) {
    const role = rowMatch[1].trim();
    const maxTurns = Number(rowMatch[2]);
    maxTurnsByRole[role] = maxTurns;
  }
  assert.ok(
    Object.keys(maxTurnsByRole).length > 0,
    'AGENT_SPEC.md: parsed zero rows from the "Per-role maxTurns table"'
  );

  return maxTurnsByRole;
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

function main() {
  const specText = fs.readFileSync(AGENT_SPEC_PATH, 'utf8');
  const { modelByRole: specModelByRole, fableOnlyRoles } = parseSpecModelByRole(specText);
  const specMaxTurnsByRole = parseSpecMaxTurnsByRole(specText);

  const agentSpecs = loadAgentSpecs();
  assert.ok(agentSpecs.length > 0, 'No .claude/agents/*.md files found');

  const failures = [];

  const spawnBriefText = fs.readFileSync(SPAWN_BRIEF_SKILL_PATH, 'utf8');
  failures.push(...checkTemplateParity(spawnBriefText, specText));

  // T-753: no-frontmatter-hooks tripwire — runs across every agent spec.
  for (const spec of agentSpecs) {
    const hooksKeyFailure = checkNoTopLevelHooksKey(spec.text, spec.file);
    if (hooksKeyFailure) failures.push(hooksKeyFailure);
  }

  for (const spec of agentSpecs) {
    const role = spec.name;

    // model check
    if (!(role in specModelByRole)) {
      failures.push(
        `[${role}] model: frontmatter declares "${spec.model}" but AGENT_SPEC.md ` +
          `has no matching role entry in its worker/architect model policy`
      );
    } else if (specModelByRole[role] !== spec.model) {
      failures.push(
        `[${role}] model: frontmatter (${spec.file}) declares "${spec.model}" ` +
          `but AGENT_SPEC.md's model policy declares "${specModelByRole[role]}"`
      );
    }

    // T-822: frontmatter model must be a bare family alias
    if (!MODEL_FAMILY_ALIASES.includes(spec.model)) {
      failures.push(
        `[${role}] model: frontmatter (${spec.file}) declares "${spec.model}" which is not a ` +
          `bare family alias (one of ${MODEL_FAMILY_ALIASES.join('/')})`
      );
    }

    // T-822: no versioned family token anywhere in the spec file
    const versionedInSpec = spec.text.match(VERSIONED_FAMILY_TOKEN_RE);
    if (versionedInSpec) {
      failures.push(
        `[${role}] versioned-model-name: ${spec.file} contains the versioned family token ` +
          `"${versionedInSpec[0]}" (family names only, never a version)`
      );
    }

    // maxTurns check
    if (!(role in specMaxTurnsByRole)) {
      failures.push(
        `[${role}] maxTurns: frontmatter declares ${spec.maxTurns} but AGENT_SPEC.md's ` +
          `"Per-role maxTurns table" has no matching row`
      );
    } else if (specMaxTurnsByRole[role] !== spec.maxTurns) {
      failures.push(
        `[${role}] maxTurns: frontmatter (${spec.file}) declares ${spec.maxTurns} ` +
          `but AGENT_SPEC.md's "Per-role maxTurns table" declares ${specMaxTurnsByRole[role]}`
      );
    }
  }

  // Reverse direction: every AGENT_SPEC.md role must have a matching spec file.
  const specRoleNames = new Set(agentSpecs.map((s) => s.name));
  for (const role of Object.keys(specMaxTurnsByRole)) {
    if (!specRoleNames.has(role)) {
      failures.push(
        `[${role}] AGENT_SPEC.md's "Per-role maxTurns table" lists this role but ` +
          `no .claude/agents/${role}.md frontmatter was found`
      );
    }
  }
  for (const role of Object.keys(specModelByRole)) {
    if (!specRoleNames.has(role)) {
      failures.push(
        `[${role}] AGENT_SPEC.md's model policy lists this role but no ` +
          `.claude/agents/${role}.md frontmatter was found`
      );
    }
  }

  // ---------------------------------------------------------------------
  // T-728: report-only roster Budget-awareness checks
  // ---------------------------------------------------------------------

  const reportOnlyRoster = agentSpecs.filter(isReportOnlyRole).map((s) => s.name).sort();
  const EXPECTED_REPORT_ONLY_ROSTER = [
    'analyst',
    'architect',
    'exa-researcher',
    'marketer',
    'qa',
    'security-reviewer',
    'ux',
  ].sort();
  assert.deepStrictEqual(
    reportOnlyRoster,
    EXPECTED_REPORT_ONLY_ROSTER,
    `[roster] deny-Edit+Write roster derived from frontmatter (${reportOnlyRoster.join(', ')}) ` +
      `does not match the expected report-only roster (${EXPECTED_REPORT_ONLY_ROSTER.join(', ')})`
  );

  for (const spec of agentSpecs) {
    if (!isReportOnlyRole(spec)) continue;

    const sectionBody = extractBudgetAwarenessSection(spec.text);
    if (sectionBody === null) {
      failures.push(
        `[${spec.name}] budget-awareness: ${spec.file} has no "${BUDGET_HEADING}" section ` +
          `(required — deny-tools denies both Edit and Write, so this role's report is its sole deliverable)`
      );
      continue;
    }

    const bodyMaxTurns = parseBudgetSectionMaxTurns(sectionBody);
    if (bodyMaxTurns === null) {
      failures.push(
        `[${spec.name}] budget-awareness: ${spec.file}'s "${BUDGET_HEADING}" section has no ` +
          'backticked `maxTurns: N` literal'
      );
    } else if (bodyMaxTurns !== spec.maxTurns) {
      failures.push(
        `[${spec.name}] budget-awareness: ${spec.file}'s "${BUDGET_HEADING}" section states ` +
          `maxTurns: ${bodyMaxTurns} but frontmatter maxTurns is ${spec.maxTurns}`
      );
    }
  }

  // ---------------------------------------------------------------------
  // T-733 / T-822: "Model self-report" section + phrase-parity check for
  // every Fable-only roster role
  // ---------------------------------------------------------------------

  const fableOnlySorted = [...fableOnlyRoles].sort();
  assert.deepStrictEqual(
    fableOnlySorted,
    EXPECTED_FABLE_ONLY_ROSTER,
    `[roster] Fable-only roster parsed from AGENT_SPEC.md (${fableOnlySorted.join(', ')}) ` +
      `does not match the expected Fable-only roster (${EXPECTED_FABLE_ONLY_ROSTER.join(', ')})`
  );

  // AGENT_SPEC.md-side versioned-token check
  const versionedInSpecDoc = specText.match(VERSIONED_FAMILY_TOKEN_RE);
  if (versionedInSpecDoc) {
    failures.push(
      `[AGENT_SPEC.md] versioned-model-name: docs/AGENT_SPEC.md contains the versioned family ` +
        `token "${versionedInSpecDoc[0]}" (family names only, never a version)`
    );
  }

  const specModelSelfReportSection = extractSectionByHeading(
    specText,
    MODEL_SELF_REPORT_HEADING_SPEC,
    /\n### |\n## /
  );
  assert.ok(
    specModelSelfReportSection !== null,
    `AGENT_SPEC.md: no "${MODEL_SELF_REPORT_HEADING_SPEC}" section found`
  );
  const specPhraseMatch = specModelSelfReportSection.match(MODEL_SELF_REPORT_PHRASE_RE);
  if (!specPhraseMatch) {
    failures.push(
      'AGENT_SPEC.md: model-self-report: ' +
        `"${MODEL_SELF_REPORT_HEADING_SPEC}" section has no backticked ` +
        '`Model self-report: <model-name>` literal'
    );
  }

  for (const role of fableOnlyRoles) {
    const roleSpec = agentSpecs.find((s) => s.name === role);
    assert.ok(
      roleSpec,
      `No .claude/agents/${role}.md frontmatter found (name: ${role}) but AGENT_SPEC.md's ` +
        'Fable-only roster lists it'
    );

    const roleSelfReportSection = extractSectionByHeading(
      roleSpec.text,
      MODEL_SELF_REPORT_HEADING_ARCHITECT,
      /\n## /
    );

    if (roleSelfReportSection === null) {
      failures.push(
        `[${role}] model-self-report: ${roleSpec.file} has no ` +
          `"${MODEL_SELF_REPORT_HEADING_ARCHITECT}" section (required — see ` +
          'docs/AGENT_SPEC.md "Model self-report")'
      );
      continue;
    }

    const rolePhraseMatch = roleSelfReportSection.match(MODEL_SELF_REPORT_PHRASE_RE);
    if (!rolePhraseMatch) {
      failures.push(
        `[${role}] model-self-report: ${roleSpec.file}'s ` +
          `"${MODEL_SELF_REPORT_HEADING_ARCHITECT}" section has no backticked ` +
          '`Model self-report: <model-name>` literal'
      );
    } else if (specPhraseMatch && rolePhraseMatch[1].trim() !== specPhraseMatch[1].trim()) {
      failures.push(
        `[${role}] model-self-report: ${roleSpec.file} states ` +
          `"${rolePhraseMatch[1].trim()}" but AGENT_SPEC.md's ` +
          `"${MODEL_SELF_REPORT_HEADING_SPEC}" section states ` +
          `"${specPhraseMatch[1].trim()}"`
      );
    }
  }

  // ---------------------------------------------------------------------
  // T-1008: turn-budget notice parity. Every role spec with a numeric maxTurns
  // carries a "## Turn-budget notice" section that contains the notice prefix,
  // and the prefix in the specs, in AGENT_SPEC.md's "### Turn-budget notice"
  // section and in the hook's exported constant is one string. The hook
  // notifies a role only when its own spec contains the prefix, so a spec that
  // lost the section or the prefix silently switches its role off.
  // ---------------------------------------------------------------------

  const hookPrefix = require('./mavp-turn-notice-hook.js').NOTICE_PREFIX;
  assert.strictEqual(hookPrefix, 'Turn budget notice:', '[turn-notice] the hook exports the literal prefix');
  for (const spec of agentSpecs) {
    if (!Number.isInteger(spec.maxTurns)) continue;
    const section = extractSectionByHeading(spec.text, '\n' + TURN_NOTICE_HEADING + '\n', /\n## /);
    if (section === null) {
      failures.push(
        `[${spec.name}] turn-notice: ${spec.file} has numeric maxTurns ${spec.maxTurns} but no ` +
          `"${TURN_NOTICE_HEADING}" section`
      );
    } else if (!section.includes(hookPrefix)) {
      failures.push(
        `[${spec.name}] turn-notice: ${spec.file}'s "${TURN_NOTICE_HEADING}" section does not contain ` +
          `the prefix "${hookPrefix}" (the hook's exported constant)`
      );
    }
  }
  // T-1031 self-check: the Bash recognition must see every written form of the tools
  // line (space, comma, YAML list; each with and without a pattern), must not match a
  // longer tool name, and must not read deny-tools; each form is red without the
  // sentence and green with it.
  {
    const forms = {
      'space': 'tools: Read Bash Edit',
      'space + pattern': 'tools: Read Bash(git log *) Edit',
      'comma': 'tools: Read, Bash, Edit',
      'comma + pattern': 'tools: Read, Bash(git log *), Edit',
      'yaml list': 'tools:\n  - Read\n  - Bash\n  - Edit',
      'yaml list + pattern': 'tools:\n  - Read\n  - Bash(git log *)\n  - Edit',
      'yaml list, dash at column 0': 'tools:\n- Read\n- Bash\ndeny-tools: Agent',
    };
    const wrap = (tools, body) => '---\nname: probe\n' + tools + '\nmodel: sonnet\n---\n' + body + '\n';
    for (const [label, tools] of Object.entries(forms)) {
      assert.ok(checkStopByPidSentence('probe.md', wrap(tools, 'no sentence')),
        `[stop-by-pid] self-check: the ${label} form must be red without the sentence`);
      assert.strictEqual(checkStopByPidSentence('probe.md', wrap(tools, STOP_BY_PID_POINTER)), null,
        `[stop-by-pid] self-check: the ${label} form must be green with the sentence`);
    }
    for (const tools of ['tools: Read BashOutput KillShell', 'tools: Read, BashOutput', 'tools:\n  - BashOutput',
      'tools: Read mcp__x__Bash', 'tools: Read\ndeny-tools: Bash Edit']) {
      assert.strictEqual(checkStopByPidSentence('probe.md', wrap(tools, 'no sentence')), null,
        `[stop-by-pid] self-check: ${JSON.stringify(tools)} names no Bash and must stay green`);
    }
  }
  // T-1031: section uniqueness, prefix confinement, and the stop-by-PID sentence.
  for (const spec of agentSpecs) {
    const unique = checkNoticeSectionUnique(spec.file, spec.text, hookPrefix);
    if (unique) failures.push(`[${spec.name}] turn-notice: ${unique}`);
    const pid = checkStopByPidSentence(spec.file, spec.text);
    if (pid) failures.push(`[${spec.name}] stop-by-pid: ${pid}`);
  }
  const specNoticeSection = extractSectionByHeading(specText, '\n### Turn-budget notice\n', /\n### |\n## /);
  if (specNoticeSection === null) {
    failures.push('AGENT_SPEC.md: turn-notice: no "### Turn-budget notice" section found');
  } else if (!specNoticeSection.includes('`' + hookPrefix + '`')) {
    failures.push(
      `AGENT_SPEC.md: turn-notice: "### Turn-budget notice" section does not name the backticked prefix "${hookPrefix}"`
    );
  }

  // T-1014: pin the section body of every capped role spec to the canonical block.
  if (specNoticeSection !== null) {
    const canonical = extractCanonicalNoticeBody(specNoticeSection);
    if (canonical.error) {
      failures.push(`docs/AGENT_SPEC.md: turn-notice: ${canonical.error}`);
    } else {
      // The pin has to be able to fail: a one-word change in a copy of a real spec
      // must be reported, naming that spec's file (a self-check of the comparison).
      const probe = agentSpecs.find((spec) => Number.isInteger(spec.maxTurns) && extractRoleNoticeBody(spec.text) !== null);
      if (probe) {
        const changed = probe.text.replace('exactly one thing', 'exactly two things');
        const probeMessage = checkNoticeBodyAgainstCanonical(probe.file, changed, canonical.body);
        assert.ok(changed !== probe.text, '[turn-notice] pin self-check: the probe word is present in ' + probe.file);
        assert.ok(probeMessage && probeMessage.startsWith(probe.file + ':'),
          '[turn-notice] pin self-check: a one-word change must be reported naming the file');
      }
      for (const spec of agentSpecs) {
        if (!Number.isInteger(spec.maxTurns)) continue;
        const message = checkNoticeBodyAgainstCanonical(spec.file, spec.text, canonical.body);
        if (message) failures.push(`[${spec.name}] turn-notice: ${message}`);
      }
    }
  }

  if (failures.length > 0) {
    console.error('test-agent-spec-sync FAILED — agent frontmatter drifted from AGENT_SPEC.md:');
    for (const f of failures) {
      console.error(`  - ${f}`);
    }
    process.exitCode = 1;
    throw new assert.AssertionError({
      message: `${failures.length} agent-spec drift mismatch(es) found (see stderr above)`,
    });
  }

  console.log(
    `test-agent-spec-sync passed: ${agentSpecs.length} agent spec(s) match ` +
      `AGENT_SPEC.md's model and maxTurns policy (roles: ${agentSpecs
        .map((s) => s.name)
        .join(', ')})`
  );
}

if (require.main === module) {
  main();
}

// Additive-only export (T-753): lets a one-off historical-reproduction
// script feed arbitrary text (e.g. `git show <hash>:.claude/agents/developer.md`)
// through the EXACT SAME no-hooks-key check this test runs, without
// re-implementing the regex. Guarded by the require.main check above —
// requiring this file never runs main() or touches the filesystem.
module.exports = {
  checkNoTopLevelHooksKey,
  extractCanonicalNoticeBody,
  checkNoticeBodyAgainstCanonical,
  checkNoticeSectionUnique,
  checkStopByPidSentence,
};
