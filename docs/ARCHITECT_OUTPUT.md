# Architect Output Format

This document specifies the structured output format the architect sub-agent must use when returning a task decomposition block. The `--apply-decomposition` command reads this format to automatically register tasks in `BACKLOG.md` and `TASK_STATUS.md`.

## When to include a decomposition block

Include a decomposition block in every architect response that results in a concrete set of implementation tasks. Omit it only when the output is a pure exploratory analysis with no actionable next steps (e.g., a feasibility study that concludes "do not build").

## Decomposition block format

The block is wrapped in HTML comment delimiters so it remains invisible in rendered markdown but is machine-readable:

```
<!-- mavp-decomposition-start -->
title: Task title here
owner_role: developer
depends_on: —
verification_type: runtime
problem: One-sentence problem description.
acceptance_criteria: What done looks like.
evidence_expected: commit: <hash> branch: <name>
---
title: Another task
owner_role: product-docs
depends_on: —
verification_type: artifact
problem: One-sentence problem description.
acceptance_criteria: What done looks like.
evidence_expected: validator healthy, diff shows new file
<!-- mavp-decomposition-end -->
```

Rules:
- Each field is `key: value` on a single line. No indentation. No markdown bullets.
- Tasks are separated by a line containing only `---`.
- The block may appear anywhere in the markdown response — beginning, middle, or end.
- Do not include `id:` or `status:` fields — `--apply-decomposition` assigns those automatically.
- `repo:` is optional (see the Optional fields table below) — omit it when the task has no known repo yet, or when a batch-level `--repo` default is being supplied via the CLI.
- Use an em-dash (`—`) for `depends_on:` when there are no dependencies.

## Field reference

### Required fields

| Field | Description |
|---|---|
| `title:` | Short imperative title (matches BACKLOG.md task title convention). |
| `owner_role:` | Who implements: `developer`, `product-docs`, `technical-writer`, `qa`, `ux`, `security-reviewer`, `frontend-design`, `ui-designer`, `analyst`, `exa-researcher`, `main_agent` (exploration tasks only; such a task also declares `output_doc:`, see Optional fields). `marketer` is not an owner value: it runs before the gate and produces no commit. No `infra` role exists — do not emit it. |
| `depends_on:` | Em-dash (`—`) if none; otherwise the T-NNN ID of the blocking task, or the exact title of another task in the same block (comma-separated for several, T-NNN and titles may be mixed). `--apply-decomposition` rewrites a title that matches another task of the same block (trim, whitespace-collapse, case-insensitive; forward references included) into that task's assigned T-NNN. A title may hold a comma: the list is matched over runs of consecutive comma-separated fragments, the longest run first, so `Core rules, mask application, T-1025` resolves to the title's id and `T-1025`. An entry that is neither a T-NNN nor the title of exactly one other task of the block (no match, a title shared by two tasks, the task itself, or a list readable two ways) refuses the whole run before any write: exit 1, one stderr line per offending entry, nothing written. Titles are never resolved against tasks outside the block. |
| `verification_type:` | One of: `artifact`, `runtime`, `unit`, `visual`, `manual`. Matches the BACKLOG.md convention. `unit` means the test suite serves as QA (no QA agent pass); `commit: <hash>` is required in the evidence block when merging. |
| `problem:` | One sentence: what pain or gap this task addresses. |
| `acceptance_criteria:` | One sentence: what "done" looks like from the outside. **For `verification_type: runtime` tasks, this MUST include a behavioral assertion** — a known input and the expected observable output that input must produce. "Script runs without error" or "exit code 0" alone is a structural check and is not sufficient. Concrete example: "given known-spam message X, the model output classifies it `spam`; given known-ham message Y, the model output classifies it `ham`" — not "the script executes and returns an output tensor." Anti-pattern this rule prevents: a degenerate ONNX spam-classification model reached production because its acceptance check asserted only correct tensor shape (`[1,128]` in → `[1,2]` out); the model had collapsed to a constant output and never separated spam from ham. Structure-only checks (shape, exit code, "no exception thrown") cannot catch this class of defect. **For a task that wires a check INTO a runner** (a gate in a `make` target, a CI step, a git hook), at least one criterion must additionally execute the *whole runner* and quote the gate's output from that run — a criterion satisfiable by invoking the gate directly proves correctness but never reachability; see `docs/core/ORCHESTRATION_RULES.md` — "Reachability is not correctness". **Every named command, mutant, grep or expected-output claim in a criterion carries its quoted observed output or the literal label `UNEXECUTED — verify before relying`** — see `docs/core/ORCHESTRATION_RULES.md` — "Executed-check rule". **For a task whose deliverable is user-facing prose (a README, public docs, release notes), the criteria must require that each point leads with the consequence a reader recognises and names the mechanism second, with every jargon token explained in the same sentence or replaced; engineer-only legibility fails the task.** |

### Optional fields

| Field | Description |
|---|---|
| `proposed_solution:` | The architect's chosen approach, one sentence or short paragraph. `--apply-decomposition` writes it as a `**Proposed solution:**` paragraph after Problem and before Acceptance criteria in BACKLOG.md; omit the key and no such field is written. Under `--onto` it is a BACKLOG-only field: a key present replaces the existing field (bullet or paragraph form) or adds it, an absent or empty key leaves it untouched. |
| `evidence_expected:` | Hint for QA: what evidence the task should produce (e.g., `commit: <hash> branch: <name>` or `validator healthy`). |
| `requires_ux:` | Set `true` whenever the task's diff reaches a user-visible rendered surface (page, screen, email, plugin view, dashboard panel); `false` on such a task only with the reason stated in `problem:` or `acceptance_criteria:`. Omit or set `false` for a task that reaches no such surface. |
| `requires_security_review:` | `true` if the task needs a security review stage. Omit or set `false` otherwise. |
| `touches:` | Comma-separated list of file paths the task is expected to modify. |
| `type:` | Task category, matching BACKLOG.md's existing `- **Type:**` convention (values in use: `feature`, `debt`, `bug`, `improvement`, `docs`, `initiative`, `exploration`). Defaults to `feature` when omitted. Use `type: debt` for a follow-up task that pays down a workaround — see the architect's Workaround rule in `.claude/agents/architect.md`. |
| `output_doc:` | Path of the document an exploration task writes its findings to (e.g. `output_doc: docs/audits/sample-findings.md`). `--apply-decomposition` writes a non-empty value as `- **Output doc:** <path>` into BACKLOG.md, which is what the validator's `exploration_missing_output_doc` check looks for; omit the key and no such line is written, so an exploration task registered without it starts with that finding. It is optional for every type and is never refused at apply time. Under `--onto` it is a BACKLOG-only field: a key present replaces the existing field (or adds it), an empty value removes it, an absent key leaves it untouched; `TASK_STATUS.md` never carries it. |
| `repo:` | Repo name this task touches — a single name (e.g. `repo: repo-a`) or comma-separated names for a cross-repo task (e.g. `repo: repo-a, repo-b`). `--apply-decomposition` writes a single repo as `- **Repo:** <name>` and multiple repos as `- **Repos:** a, b` into BACKLOG.md, matching the cross-repo evidence convention in `.claude/rules/backlog.md`. Per-task `repo:` overrides the batch `--repo <name>` CLI default when both are present. Omit entirely to leave the task with no Repo field. |
| `deploy:` | `none` marks a task whose deliverable reaches users outside any deploy contour; `--apply-decomposition` writes it as `- **Deploy:** none` into BACKLOG.md (the reporting-only field from `.claude/rules/backlog.md`). Any other value is reserved: it is omitted with a warning. Omit the key for the usual case. |

> **Note:** since T-302, `--apply-decomposition`'s field parser recognises `type:` as part of its allowlist and emits it as `- **Type:** <value>` into the registered BACKLOG.md entry automatically. No manual annotation is required.

## What NOT to include

- `id:` — assigned automatically by `--apply-decomposition` based on `last_task_id` in `PROCESS_STATE.json`.
- `status:` — always `planned` on registration; set by the Main Agent.
- Markdown headers, bullets, or any formatting inside the block — plain `key: value` lines only.

## What `--apply-decomposition` does

The `--apply-decomposition [FILE] [--repo <name>] [--onto LIST]` operator command parses this block and (without `--onto`):
1. Assigns sequential T-NNN IDs continuing from `last_task_id`.
2. Appends entries to `BACKLOG.md` with status `planned`, writing a `- **Repo:**`/`- **Repos:**` line when a task's `repo:` field or the batch `--repo <name>` CLI default resolves to a value (per-task `repo:` wins when both are present), rewriting a `depends_on:` that names another task of the same block by title into that task's assigned T-NNN, writing `- **Deploy:** none` when a task declares `deploy: none`, writing `- **Output doc:** <path>` when a task carries `output_doc:`, and writing a `**Proposed solution:**` paragraph between Problem and Acceptance criteria when a task carries `proposed_solution:`.
3. Appends stub entries to `TASK_STATUS.md`.
4. Increments `last_task_id` in `PROCESS_STATE.json`.
5. Runs the validator to confirm artifact sync.

### Re-scoping registered tasks: `--onto`

When the gate's decomposition belongs to tasks that are already registered, the block does not have to become new tasks. `--apply-decomposition [FILE] --onto LIST` applies it to them in place. LIST has exactly one comma-separated entry per task in the block, in block order; each entry is an existing task id (`T-NNN`, re-scope that task) or the literal `new` (register it under the next id, as above). For example, `--onto T-5,new` re-scopes `T-5` from the first task of the block and registers the second.

A re-scoped task takes the block's title in both files, Owner role and Verification type in both files, and the other fields, `proposed_solution` and `output_doc` among them, in `BACKLOG.md` only; its Origin reads `architect`. Its Status and the `TASK_STATUS.md` Notes and Evidence are untouched. A key the block does not carry leaves that field as it was; a key it does carry replaces the field under the same normalisation registration applies. The command prints which fields it replaced for each task. The same validation as registration applies, but nothing is skipped: the command refuses (exit 1, both files unchanged) on an entry count that differs from the task count, an unknown or duplicated task id, a target at `merged`, `deployed_dev`, `deployed_prod`, `runtime_verified` or `deprecated`, a task missing a required field, or an unknown `verification_type`.
