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
repo: repo-a
---
title: Another task
owner_role: product-docs
depends_on: —
verification_type: artifact
problem: One-sentence problem description.
acceptance_criteria: What done looks like.
evidence_expected: validator healthy, diff shows new file
repo: repo-a
<!-- mavp-decomposition-end -->
```

Rules:
- Each field is `key: value` on a single line. No indentation. No markdown bullets.
- Tasks are separated by a line containing only `---`.
- The block may appear anywhere in the markdown response — beginning, middle, or end.
- Do not include `id:` or `status:` fields — `--apply-decomposition` assigns those automatically.
- Every task needs a repo (see `repo:` in the Optional fields table below). Leave the key out only when the repo comes from elsewhere: the batch `--repo <name>` value, the only entry of `docs/REPO_MAP.md`, or, under `--onto`, the repo the re-scoped task already declares. A task that resolves to no repo refuses the whole run.
- Use an em-dash (`—`) for `depends_on:` when there are no dependencies.

## Field reference

### Required fields

| Field | Description |
|---|---|
| `title:` | Short imperative title (matches BACKLOG.md task title convention). |
| `owner_role:` | Who implements: `developer`, `product-docs`, `technical-writer`, `qa`, `ux`, `security-reviewer`, `frontend-design`, `ui-designer`, `analyst`, `exa-researcher`, `main_agent` (exploration tasks only; such a task also declares `output_doc:`, see Optional fields). `marketer` is not an owner value: it runs before the gate and produces no commit. No `infra` role exists — do not emit it. |
| `depends_on:` | Em-dash (`—`) if none; otherwise the T-NNN ID of the blocking task, the exact title of another task in the same block, or a placeholder bound by the `ref:` of a task in the same block (comma-separated for several, the forms may be mixed). `--apply-decomposition` rewrites a title that matches another task of the same block (trim, whitespace-collapse, case-insensitive; forward references included) into that task's assigned T-NNN. A title may hold a comma: the list is matched over runs of consecutive comma-separated fragments, the longest run first, so `Core rules, mask application, T-1025` resolves to the title's id and `T-1025`. An entry that is neither another task's T-NNN, a bound placeholder nor the title of exactly one other task of the block (no match, a placeholder no task binds, a title shared by two tasks, the task itself — named by its title, by its own placeholder or by the id it receives, under `--onto` its existing id —, or a list readable two ways) refuses the whole run before any write: exit 1, one stderr line per offending entry, nothing written. Titles are never resolved against tasks outside the block. |
| `verification_type:` | One of: `artifact`, `runtime`, `unit`, `visual`, `manual`. Matches the BACKLOG.md convention. `unit` means the test suite serves as QA (no QA agent pass); `commit: <hash>` is required in the evidence block when merging. |
| `problem:` | One sentence: what pain or gap this task addresses. |
| `acceptance_criteria:` | One sentence: what "done" looks like from the outside. **For `verification_type: runtime` tasks, this MUST include a behavioral assertion** — a known input and the expected observable output that input must produce. "Script runs without error" or "exit code 0" alone is a structural check and is not sufficient. Concrete example: "given known-spam message X, the model output classifies it `spam`; given known-ham message Y, the model output classifies it `ham`" — not "the script executes and returns an output tensor." Anti-pattern this rule prevents: a degenerate ONNX spam-classification model reached production because its acceptance check asserted only correct tensor shape (`[1,128]` in → `[1,2]` out); the model had collapsed to a constant output and never separated spam from ham. Structure-only checks (shape, exit code, "no exception thrown") cannot catch this class of defect. **For a task that wires a check INTO a runner** (a gate in a `make` target, a CI step, a git hook), at least one criterion must additionally execute the *whole runner* and quote the gate's output from that run — a criterion satisfiable by invoking the gate directly proves correctness but never reachability; see `docs/core/ORCHESTRATION_RULES.md` — "Reachability is not correctness". **Every named command, mutant, grep or expected-output claim in a criterion carries its quoted observed output or the literal label `UNEXECUTED — verify before relying`** — see `docs/core/ORCHESTRATION_RULES.md` — "Executed-check rule". **For a task whose deliverable is user-facing prose (a README, public docs, release notes), the criteria must require that each point leads with the consequence a reader recognises and names the mechanism second, with every jargon token explained in the same sentence or replaced; engineer-only legibility fails the task.** |

### Optional fields

| Field | Description |
|---|---|
| `proposed_solution:` | The architect's chosen approach, one sentence or short paragraph. `--apply-decomposition` writes it as a `**Proposed solution:**` paragraph after Problem and before Acceptance criteria in BACKLOG.md; omit the key and no such field is written. Under `--onto` it is a BACKLOG-only field: a key present replaces the existing field (bullet or paragraph form) or adds it, an absent or empty key leaves it untouched. |
| `ref:` | A placeholder for this task's not-yet-assigned id, of the form `T-new-<digits>` (e.g. `ref: T-new-1`), so that prose, a dependency graph and other tasks' fields can name it without guessing a number. `--apply-decomposition` replaces every occurrence, in every field value and in the whole source FILE, with the assigned id (see below). Write the placeholder shape only for a task of the block, and describe it in words everywhere else, because any placeholder that no task binds refuses the whole run. A value that is already a task id is ignored on a task that `--onto` maps to an existing id and when no file has a heading for the id; otherwise it refuses the run, because the task is registered already (see below). |
| `evidence_expected:` | Hint for QA: what evidence the task should produce (e.g., `commit: <hash> branch: <name>` or `validator healthy`). |
| `requires_ux:` | Set `true` whenever the task's diff reaches a user-visible rendered surface (page, screen, email, plugin view, dashboard panel); `false` on such a task only with the reason stated in `problem:` or `acceptance_criteria:`. Omit or set `false` for a task that reaches no such surface. |
| `requires_security_review:` | `true` if the task needs a security review stage. Omit or set `false` otherwise. |
| `touches:` | Comma-separated list of file paths the task is expected to modify. |
| `type:` | Task category, matching BACKLOG.md's existing `- **Type:**` convention (values in use: `feature`, `debt`, `bug`, `improvement`, `docs`, `initiative`, `exploration`). Defaults to `feature` when omitted. Use `type: debt` for a follow-up task that pays down a workaround — see the architect's Workaround rule in `.claude/agents/architect.md`. |
| `output_doc:` | Path of the document an exploration task writes its findings to (e.g. `output_doc: docs/audits/sample-findings.md`). `--apply-decomposition` writes a non-empty value as `- **Output doc:** <path>` into BACKLOG.md, which is what the validator's `exploration_missing_output_doc` check looks for; omit the key and no such line is written, so an exploration task registered without it starts with that finding. It is optional for every type and is never refused at apply time. Under `--onto` it is a BACKLOG-only field: a key present replaces the existing field (or adds it), an empty value removes it, an absent key leaves it untouched; `TASK_STATUS.md` never carries it. |
| `repo:` | Repo name this task touches — a single name (e.g. `repo: repo-a`) or comma-separated names for a cross-repo task (e.g. `repo: repo-a, repo-b`). `--apply-decomposition` writes a single repo as `- **Repo:** <name>` and multiple repos as `- **Repos:** a, b` into BACKLOG.md, matching the cross-repo evidence convention in `.claude/rules/backlog.md`. Resolution order: a non-empty per-task `repo:`, else the batch `--repo <name>` value, else the only entry of `docs/REPO_MAP.md` when it names exactly one (printed on stdout). An empty value or a bracket-wrapped placeholder such as `[repo-name]` counts as absent. A task that resolves to none refuses the whole run before any write: exit 1, nothing written. |
| `deploy:` | `none` marks a task whose deliverable reaches users outside any deploy contour; `--apply-decomposition` writes it as `- **Deploy:** none` into BACKLOG.md (the reporting-only field from `.claude/rules/backlog.md`). Any other value is reserved: it is omitted with a warning. Omit the key for the usual case. |

> **Note:** since T-302, `--apply-decomposition`'s field parser recognises `type:` as part of its allowlist and emits it as `- **Type:** <value>` into the registered BACKLOG.md entry automatically. No manual annotation is required.

## Gate checks

Three checks the architect owes while writing criteria. The rule bullets in `.claude/agents/architect.md` point here for the full statements.

A reference to another criterion inside running text is written in words, such as criterion 3, never in marker shape, because `--set-criterion` refuses a field in which a marker occurs twice. To change one criterion of a registered task, use that command: see `docs/core/OPERATOR_COMMANDS.md` — `### --set-criterion`.

### A resource with a hard size or count limit

When a step adds to a resource that has a hard size or count limit, the step states three figures: the limit, the measured current size and the size after the change. Each figure carries its source, which is either a measurement the brief carries or a dated project record. When a figure is not in hand, the step is written as not measured, and the measurement, with a stop when the result is over the limit, becomes the first acceptance criterion of the owner who can run it.

### A new value for an existing reader

A contract can add a value (an answer word, a query value, a status or error code) to a page, route or other reader that already exists. The same statement that the admissible-input rule asks for between two tasks is then owed inside that one task: the architect lists the values the reader accepts today, read from its code, states that no new value collides with them, and writes one criterion that feeds each new value to each existing reader with the expected result.

### A message that can be refused after it is counted

This applies to any verification type. When a task sends a message out of the system through a party that can refuse it after the sender has counted it (outgoing mail is the reported case), one criterion names a real destination mailbox and who confirms the arrival there. Who confirms is resolved under the architect spec's rule "Evidence must be assignable to its owner". A sent or accepted counter alone is a structural check.

### Reported instances

All three were reported by an adopter and have not been reproduced locally.

- **Size limit.** A runbook step added a statement to an inline access policy. The live policy was 9,927 characters, the planned one 10,285, and the limit 10,240. It was noticed when the plan was measured, before the apply.
- **Shared values.** A contract gave a new form the answer words `invalid` and `error`, which another form of the same page already read, so a failed action would have been drawn as the other form's failure.
- **Outgoing mail.** A notice mail passed all tests and was counted as sent, but the destination mailbox refused its content (a 554 reply to a short text with a link).

## What NOT to include

- `id:` — assigned automatically by `--apply-decomposition` based on `last_task_id` in `PROCESS_STATE.json`.
- `status:` — always `planned` on registration; set by the Main Agent.
- Markdown headers, bullets, or any formatting inside the block — plain `key: value` lines only.

## What `--apply-decomposition` does

The `--apply-decomposition [FILE] [--repo <name>] [--onto LIST]` operator command parses this block and (without `--onto`):
1. Assigns sequential T-NNN IDs continuing from `last_task_id`, then replaces each placeholder with the id of the task whose `ref:` binds it, in every field value, before `depends_on:` is resolved.
2. Appends entries to `BACKLOG.md` with status `planned`, writing each task's `- **Repo:**`/`- **Repos:**` line from its `repo:` field, else the batch `--repo <name>` value, else the only entry of `docs/REPO_MAP.md` (a task with none of the three refuses the whole run before step 1), rewriting a `depends_on:` that names another task of the same block by title into that task's assigned T-NNN, writing `- **Deploy:** none` when a task declares `deploy: none`, writing `- **Output doc:** <path>` when a task carries `output_doc:`, and writing a `**Proposed solution:**` paragraph between Problem and Acceptance criteria when a task carries `proposed_solution:`.
3. Appends stub entries to `TASK_STATUS.md`.
4. Increments `last_task_id` in `PROCESS_STATE.json`.
5. Runs the validator to confirm artifact sync.

When the block holds placeholders, apply also prints one mapping line per `ref:` with the id and the title and, after the state files are written, rewrites the source FILE in place with the same replacements, every other byte unchanged (text from stdin is not rewritten, and a line says so). This holds under `--onto` too. Apply refuses the whole run before any write (exit 1, one stderr line naming the token, state files, context bundles and input file unchanged) on: a placeholder anywhere in the input that no task of the block binds; two tasks with the same `ref:`; a `ref:` value that is neither a placeholder nor a task id; an input file that holds placeholders and cannot be written.

Apply also refuses the whole run before any write (exit 1, state files, context bundles and input file unchanged) when a task it would register as new (every task without `--onto`, each `new` entry with it) is registered already: its `ref:` is a task id that has a heading in `BACKLOG.md` or `TASK_STATUS.md`, or its title is that of an open task in the Active Wave section of `BACKLOG.md` (not `merged`, `deployed_dev`, `deployed_prod`, `runtime_verified`, `deferred` or `deprecated`; tasks the same run re-scopes are left out; a placeholder in a title stands for any task id in that comparison). `--onto` changes a registered task; a task meant as new needs its `ref:` line removed or written as a placeholder, or a title of its own. A `depends_on:` that names its own task refuses too (see the field reference). The block is read with LF or CRLF line endings.

### Re-scoping registered tasks: `--onto`

When the gate's decomposition belongs to tasks that are already registered, the block does not have to become new tasks. `--apply-decomposition [FILE] --onto LIST` applies it to them in place. LIST has exactly one comma-separated entry per task in the block, in block order; each entry is an existing task id (`T-NNN`, re-scope that task) or the literal `new` (register it under the next id, as above). For example, `--onto T-5,new` re-scopes `T-5` from the first task of the block and registers the second.

A re-scoped task takes the block's title in both files, Owner role and Verification type in both files, and the other fields, `proposed_solution` and `output_doc` among them, in `BACKLOG.md` only; its Origin reads `architect`. Its Status and the `TASK_STATUS.md` Notes and Evidence are untouched. A key the block does not carry leaves that field as it was; a key it does carry replaces the field under the same normalisation registration applies. The repo differs: a block value, else `--repo`, is written; with neither (an empty `repo:` counts as neither) a declared `Repo`/`Repos` value that is not a bracket-wrapped placeholder stays, and a task without one takes the only `docs/REPO_MAP.md` entry. The command prints which fields it replaced for each task. The same validation as registration applies, but nothing is skipped: the command refuses (exit 1, both files unchanged) on an entry count that differs from the task count, an unknown or duplicated task id, a target at `merged`, `deployed_dev`, `deployed_prod`, `runtime_verified` or `deprecated`, a task missing a required field, an unknown `verification_type`, or a task that resolves to no repo.
