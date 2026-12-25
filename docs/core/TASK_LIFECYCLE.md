# Task lifecycle

## States

- `planned`
- `in_progress`
- `dev_done`
- `ux_review` _(optional — only if `requires_ux: true`)_
- `ux_needs_fix` _(optional)_
- `ux_passed` _(optional)_
- `security_review` _(optional — only if `requires_security_review: true`)_
- `security_needs_fix` _(optional)_
- `security_passed` _(optional)_
- `ready_for_qa`
- `qa_in_progress`
- `qa_passed`
- `needs_fix`
- `merged`
- `deployed_dev` _(optional — code is running in the dev/staging environment)_
- `deployed_prod` _(optional — code is running in production)_
- `deferred` _(optional — task parked indefinitely; see below)_
- `deprecated` _(optional — task rejected permanently; see below)_

## Standard flow

```
planned → in_progress → dev_done → ready_for_qa → qa_in_progress → qa_passed → merged
                                                                  ↘ needs_fix ↗
```

## Flow with deploy contours (optional)

Projects that track actual deployment state can extend the standard flow with two optional terminal statuses after `merged`:

```
... → merged → deployed_dev → deployed_prod
```

These statuses are optional. Projects without explicit deploy contours stay on `merged` as their final state.

**Verification on the deploy commit.** A deploy that applies a commit other than the one a task's pass ran on ships a combination no pass executed: each task passed on its own commit, and the tree the deploy applies holds that task together with every later commit, which no runner has seen. So before a production deploy, every runner named by the acceptance criteria of each task first reaching production in that deploy runs on the exact commit being deployed — by the deploy pipeline, or by the Main Agent just before the apply.

- One run on the release commit covers every task in the release: the runners are run once, not once per task.
- UX and QA are not repeated. The deploy-commit pass re-runs the runners only; the UX frame review and the QA pass already booked stand.
- A red runner stops the deploy and returns the responsible task to `needs_fix`.
- The rule applies at the merge where merging is the deployment: a project with no deploy contours, whose `merged` is the moment the change reaches users, runs the runners on the merge commit before it lands.
- The optional evidence key `deploy_verified_at: <hash>` records the commit this run covered (see "Evidence format").
- No mechanical check enforces this rule. No ledger field names the deployed commit, so the validator cannot compare the commit a deploy applied with the commit a pass ran on. The rule rests on the deploy pipeline and on the Main Agent's routing.

**Rollout steps are project code.** The steps that roll a task out to production belong to the project's own pipeline, and they are kept in the project repository, not in a session scratch folder:

- They live as tracked scripts in the project repository, written by a developer task through the architect gate and the normal lifecycle, like any other code.
- A rollout script takes the task, or the result that task expects, as its input and never holds one task's values as constants; a script that compares against another task's expected result is wrong for every task but that one.
- What one task's rollout expects is declared in that task's acceptance criteria, not in the script.
- A scratch helper that is needed a second time is registered as a task before the session closes, because the session scratch folder can be cleared at any time and takes the helper with it.
- The framework ships no rollout command, because the steps belong to each project's pipeline; the framework owns no deploy pipeline.

A task whose deliverable reaches users outside any deploy contour (for example an adopter's catalog-distributed plugin) can declare the BACKLOG-only field `- **Deploy:** none`; it is then excluded from every deploy-pending surface (`deploy_queue`, the pending-deploy lists in `--snapshot`, the dashboard and the new-task warnings, and the close-session deploy label reads `— без деплоя`) at any `deploy_contours` value. The field is reporting-only: it never gates a transition, and `Hold:` (time-bounded) and `Prod prerequisites:` (what a deploy needs) remain distinct.

## Flow with UX review (requires_ux: true)

```
planned → in_progress → dev_done → ux_review → ux_passed → ready_for_qa → qa_in_progress → qa_passed → merged
                                             ↘ ux_needs_fix ↗                            ↘ needs_fix ↗
                                   ↑                                                          │
                                   └──── ux_review (again, when a fix changed the surface) ←─┘
                                                                              (needs_fix → ux_review)
          ux_passed → [operator screen pass, if needed] → [final verification pass] → ready_for_qa
```

On a `requires_ux` task, every fix round that changes the visible surface — after `ux_needs_fix`, after `needs_fix`, or after an operator finding — re-enters `ux_review` on a regenerated frame set before `ready_for_qa`. No mechanical check enforces this: status history is not recorded in the artifacts, so the validator cannot tell that a `needs_fix` round happened between `ux_passed` and `ready_for_qa`. The rule rests on the Main Agent's routing.

**Verification timing on a requires_ux task.** UX rounds are reviewed on frames. The full verification runs once, at the end.

- A round is: edit, checkpoint commit, regenerated frame set, `ux_review`. During rounds there is no full runner, no red run or mutant, no plugin or end-to-end runner, no Main Agent baseline or control run and no QA spawn. Static checks are the one exception, below.
- The per-round floor: every round runs the check that lets the surface render. The frame set with its layout-check result is the round's executed check.
- A round whose diff changes behaviour no frame executes additionally gets one targeted run of the tests covering that logic, with no red run. Examples: input validation, persistence, permissions, data transformation, anything on the frame set's declared not-shown list. State the reason: frames over never-executed logic can be frames of the wrong state, and a late logic fix that changes the surface costs a further UX round.
- Static checks are outside the deferral. Linters, static analysers, and format or size limits on shipped files — checks that execute no product logic and need no built surface — may run in a surface round. They are run on the round's commit at the latest before the operator's screen pass. They carry no red-run duty, and they still run in the final pass as part of every runner the criteria name. State the reason: a static finding fixed after the operator's pass can change a surface the operator already confirmed, and the fix then costs a further UX round and a second screen pass.
- The final verification pass happens once, after `ux_passed` and after the operator's screen pass where the task needs one, on the final commit. Order: the developer's complete evidence (full targeted scope, one red run per new or modified test with its green run taken in the same pass, every runner the criteria name), then integration, then QA per verification type.
- The task stays `ux_passed` during the developer's part of the final pass. It moves to `ready_for_qa` only when that evidence exists on the final commit.
- Finality: the Main Agent records `verified_at: <hash>` when booking `qa_passed`. Any later commit to the task's non-state files voids the pass. The pass is then repeated in full on the new final commit. A commit that changes the visible surface re-enters `ux_review` first.
- The brief marker: a surface-round developer brief carries the literal `Test scope: deferred (surface round)`. The final-pass brief carries an ordinary Test scope seed and names the final verification pass in Goal. Without the marker nothing is deferred.
- Scope: `requires_ux` tasks only. Every other task follows the lifecycle unchanged.
- No mechanical check enforces the round rules. They rest on the Main Agent's routing and on the brief marker.

### A new visible surface: variants first

This applies to a task that creates a visible surface that did not exist before and whose composition is a judgment call: a landing page, an onboarding screen, a new email. It does not apply to a field added to an existing screen, or to a layout an existing design canon dictates. State the reason: a composition built to content criteria that were fixed first can run through several developer and ux rounds and still be rejected by the owner on first sight of the whole page, and a rejection that late costs every round already spent.

- Before content criteria are fixed, two or three rendered variants of the first screen are produced at a phone width and a desktop width, as a frame set (see "Frame set" in `docs/AGENT_SPEC.md`).
- One ux comparison pass over that set names the variant that best serves the `Reviewing as:` viewer.
- The operator picks one variant. The pick is asked as a business question with the frames shown, and is recorded in the task's TASK_STATUS Notes with the chosen variant and the frame-set path.
- Content criteria are written against the chosen variant. Criteria written before the pick are marked as hypothesis until the variant choice, and are finalised by a second architect gate applied in place with `--apply-decomposition --onto` (see `docs/core/OPERATOR_COMMANDS.md`).
- Mechanics that do not depend on composition (data, forms, integrations, tracking) may proceed in parallel as separate tasks.
- Text that needs the operator's approval is shown as rendered frames, never as a list of strings: a string reads differently once it sits in its place on the page.
- The step can be waived. The reason is stated in the task's `problem:` or `acceptance_criteria:`, for example when the owner has already supplied a reference composition.
- No new status exists: the variant frames are an ordinary `requires_ux` task, and the content task follows the flow above. Nothing enforces the step mechanically; it rests on the architect's decomposition and the Main Agent's routing. See DR-023 in `docs/core/DECISIONS.md`.

## Flow with security review (requires_security_review: true)

```
planned → in_progress → dev_done → security_review → security_passed → ready_for_qa → qa_in_progress → qa_passed → merged
                                                   ↘ security_needs_fix ↗                           ↘ needs_fix ↗
```

## Meaning

### planned
Task exists but work has not started.

### in_progress
Active implementation is underway.

### dev_done
Developer slice is complete and awaiting orchestrator review.

### ux_review
Orchestrator routed the slice to UX sub-agent for review. Only applies to tasks marked `requires_ux: true`.

### ux_needs_fix
UX sub-agent found issues. Task returns to developer with a concrete list of changes required.

### ux_passed
UX sub-agent reviewed the slice and found no issues. Transitions to `ready_for_qa` — UX does not accept its own work into `merged`.

### security_review
Orchestrator routed the slice to security-reviewer sub-agent for review. Only applies to tasks marked `requires_security_review: true`.

### security_needs_fix
Security-reviewer sub-agent found issues. Task returns to developer with a concrete list of changes required.

### security_passed
Security-reviewer sub-agent reviewed the slice and found no issues. Transitions to `ready_for_qa` — security-reviewer does not accept its own work into `merged`.

### ready_for_qa
Orchestrator (and UX if applicable) reviewed the slice and considers it coherent enough for QA. On a `requires_ux` task this status is entered only after the final verification pass: the developer's complete evidence exists on the final commit (see "Flow with UX review").

> **QA is a stage on the implementation task, not a separate backlog task.**
> Anti-pattern: creating a standalone QA task (e.g. "T-155 — QA for T-153 and T-154") that validates sibling implementation tasks. This leaves the implementation tasks stuck at `dev_done` indefinitely, creating false "unresolved QA" signal in the backlog.
> Correct model: QA transitions (`dev_done → ready_for_qa → qa_passed`) happen on the implementation task itself.
> Escape hatch: if a multi-task integration QA pass is genuinely needed, implementation tasks must declare `- **Depends on:** T-NNN` (the integration QA task) and the Main Agent promotes them together after QA passes. The QA result does not auto-propagate — each task must receive its own status update.

### qa_in_progress
QA is actively reviewing the slice.

### qa_passed
QA accepted the slice.

**Held/waiting state (DR-005)** — a task can sit at `qa_passed` for a long time when it declares `- **Blocked by:** <repo>/T-NNN` and that blocker is not yet `merged`. This is not stalled work and not a validator violation: the task owner finished their side and is correctly waiting on someone else's. The validator's `blocked_by_open` check reflects this directly in its severity tier: `qa_passed` (and `ready_for_qa`) with an unmerged blocker is WARNING (exit 1 at worst, never blocks a commit); only `merged` with an unmerged blocker is FAILURE (exit 2) — that is the actual violation, shipping ahead of an unmet dependency. Do not read a `qa_passed` task with an open `Blocked by:` relation as broken; read it as deliberately held. An optional `Hold:` field, `- **Hold:** <what> — <why> (<since>)` (DR-005), marks a task as deliberately held, not stalled; its absence is never a finding. `--agent` surfaces a parsed `hold: {what, why, since}` per active slice, and `--snapshot` lists held tasks separately from waits and blockers. A `Hold:` may downgrade ONLY the `blocked_by_open` advisory (a whitelist in the validator, `HOLD_DOWNGRADABLE_CHECKS`) and never a FAILURE-severity finding — the `merged` with an unmerged blocker tier stays exit 2 even with a `Hold:` present. See `docs/core/DECISIONS.md` DR-005 and the `Hold:` field bullet of `.claude/rules/backlog.md`. A held task's pass ages: every day it waits, the commit it was verified on drifts further from the commit a later deploy applies, so the pass must be re-run on the deploy commit — see the production-deploy rule in "Flow with deploy contours".

### needs_fix
QA or orchestrator found issues that require rework.

### merged
Task is accepted and integrated. Code or artifact is complete and verified. For projects without explicit deploy contours, this is the final state.

### deployed_dev
_(Optional)_ Code is deployed and running in the development or staging environment. Use this when your project tracks deploy state separately from merge state.

### deployed_prod
_(Optional)_ Code is deployed and running in the production environment. This is the final terminal state for projects with explicit deploy contours.

### `runtime_verified` (optional)

Applies to tasks with `verification_type: runtime`. Signals that the runtime behavior was confirmed in a live environment after merge — the script executed without errors and output matched expectations.

This status is optional. Tasks may remain at `merged`. Use `runtime_verified` when you want explicit evidence that the runtime check was performed post-deployment.

Distinguished from `deployed_dev`/`deployed_prod`: those track deployment state. `runtime_verified` tracks behavioral confirmation.

### deferred
_(Optional)_ Task is parked indefinitely — it is not active but may re-enter the backlog. When a task is set to `deferred` in BACKLOG.md, its entry moves to the `## Deferred Tasks` section. Use `--rescope-task --status deferred` to relocate the TASK_STATUS.md entry to the `## Deferred tasks` section mechanically — hand-moving it is how duplicate entries get created. The validator does not raise `missing_in_backlog` for tasks with `deferred` status in TASK_STATUS.md — they are skipped even if absent from the active backlog set.

### deprecated
_(Optional)_ Task is rejected permanently — as opposed to `deferred`, which may return, a `deprecated` task will never be done. Tasks with `deprecated` status skip `missing_in_backlog` and `missing_in_task_status` validator checks, require no evidence, and do not appear in active counts.

**Before deprecating a defect task on "cannot reproduce":** do not trust the present-tense artifact alone. The Main Agent first reads the artifact at the task's in-flight commits (`git show <hash>:<file>`, or `git log -p` over the region) and asks what the consumer of that artifact actually reads, because a defect gated behind a status the consumer filters on is invisible in the present tense while still live. T-558 is the case: a defect measured absent in the current artifact was live, since the accretion had been hand-collapsed in the same commit that set the task to `merged`, and the consumer filtered on that status. The measurement goes to the architect, not straight to a deprecation; deprecating a defect task on the strength of "not in the current artifact" is the failure this paragraph exists to prevent.

**Wave-end requirement:** a `git push` (or equivalent publish step) is owed at the end of every session in which tasks reached `merged`, and it must be complete — with CI green on the pushed commit — before the next task is registered. This is a per-session contract, not a per-wave one: advancing the wave is a separate step (see "Session close vs wave close" below). Use `--close-session` — whenever it leaves commits unpushed on a branch with an upstream it ends with the push question: at a real terminal a prompt whose default is No (only `y` or `yes` pushes); on a non-interactive run a printed push block, from which the coordinator asks the operator ONE question with the harness question tool, with exactly two answers, Push and Leave local, and pushes once, only on Push. Without a real terminal `--close-session` never pushes (the test suite's piped-terminal override aside, see `--close-session` in `OPERATOR_COMMANDS.md`), and `--push` is accepted but ignored there under every permission mode. The answer covers that one push and is never standing permission; any other reply, or none, means Leave local. No tracked file is written after the push, and the next session brief lists the unpushed commits and the unlogged pushes.

**Wave-close sweep:** `--close-session` sweeps two distinct sets out of TASK_STATUS.md's `## Active tasks` section before reporting whether any work remains in the wave:
- **Terminal-completed** — `merged`, `deployed_dev`, `deployed_prod`, `runtime_verified` → moved to `## Recently completed tasks`.
- **Terminal-skip** — `deferred` → moved to `## Deferred tasks` (created on demand); `deprecated` → moved to `## Recently completed tasks`. Neither counts as completed work, but neither blocks the wave either.

**Fail-closed rule:** an unrecognized status holds the wave open — this is deliberate. A wave that will not close is a visible problem; a wave that closes over unfinished work is invisible. `--close-wave` enforces the same thing from the other side: it refuses while anything remains in `## Active tasks`. Mechanically, only the two sets above are ever swept, so `planned`, `qa_passed`, any in-flight status (`in_progress`, `needs_fix`, `ready_for_qa`, etc.), and any status the sweep doesn't recognize all remain in `## Active tasks` and keep the wave open. The one recorded exception is `--close-wave --carry-over`: on the operator's own statement, made in the current session, that the unfinished tasks move to the next wave, they move into it intact instead of holding the wave open. The default still refuses, with nothing written, and the refusal now names `--carry-over` as a third way out. The exception is not silent: the carried tasks are listed in the close commit's `Carried-Over:` trailer (with the statement in `Carry-Over-Confirmed:`) and in the wave summary. An entry at a merged-class status, `deferred` or `deprecated`, or at an unrecognized status, is still refused; sweep or resolve it first. The full contract is the `### --close-wave` section of `docs/core/OPERATOR_COMMANDS.md`.

**Version bump requirement:** before any `git push` that carries ship-classified changes, check whether `scripts/mavp-version.js` needs a bump:
- **patch** (`0.3.x → 0.3.y`) — any push that carries changes to scripts, the validator, or the installer
- **minor** (`0.3.x → 0.4.0`) — any push that carries a new framework capability (new command, new agent type, new operator surface)
- **no bump** — pushes that only change process docs, templates, or project artifacts (BACKLOG, TASK_STATUS, PROCESS_STATE)

If unsure: check `git diff main --name-only` for files under `scripts/` — any match means at minimum a patch bump. The trigger is the push, never the wave: advancing the wave with `--close-wave` does not require, perform or imply a bump, and a bump never waits for a wave to close.

## Session close vs wave close

`--close-session` runs every session and never advances the wave; the wave advances only through `--close-wave`, when the operator confirms the wave's goal is met. In plain terms: finishing every task does not close a wave — a person decides that the goal was reached. Confusing "a session closed" or "every task is merged" with "the wave rolled over" leads to wrong assumptions about `wave`/`wave_session` and about what still lives in `## Active Wave`.

**Wave-increment trigger:** the `wave` counter in `PROCESS_STATE.json` only increments when `--close-wave` succeeds — never in `--close-session`, and never merely because TASK_STATUS.md's `## Active tasks` section is empty. As of T-445 the announcement check (`buildWaveCompletionAnnouncement()` in `scripts/mavp-operator-close-session.js`) is identical in interactive and non-interactive mode, so the same underlying state always produces the same message regardless of which mode ran the close; as of T-820 that message only describes the task list and changes nothing.

**`--close-wave` (T-820):** the only path that advances the wave. Two confirmation paths, chosen by the same mode rule `--close-session` uses (a TTY or `--interactive` → terminal path; otherwise agent path), with one addition for the terminal path: it needs a real terminal (T-987):
- **Terminal path** — needs a real terminal (stdin must be one). Prints the wave goal, the wave summary, the suite receipt and the git ahead/behind line, then requires the operator to TYPE the wave number. Any other answer aborts with nothing written. It then asks for the next wave's goal (Enter leaves it unset) and for a `git push` [Y/n].
- **Agent path** — requires `--operator-confirmed "<the operator's exact statement>"` with a non-empty value; `--next-goal "text"` is optional. No prompts and no push — it prints a `git push` reminder. The agent-side rule for when the flag may be used lives in CLAUDE.md ("Wave advance confirmation") and `docs/core/ORCHESTRATION_RULES.md` ("Wave advance confirmation — agent-side rule").

Four refusals, each exit 1 with `PROCESS_STATE.json`, `BACKLOG.md` and `TASK_STATUS.md` untouched; the first applies to the agent path only, the other three to both paths:
- (a) the agent path without `--operator-confirmed`, or with an empty value: `--close-wave needs operator confirmation. At a terminal: run ./scripts/mavp-operator --close-wave yourself and type the wave number. From an agent session: pass --operator-confirmed "<the operator's exact statement from this session>" — only on an explicit operator statement that the wave's goal is met; never inferred from "all tasks merged".`
- (b) any entry still in TASK_STATUS.md's `## Active tasks`: `--close-wave refused — wave N still has entries in TASK_STATUS.md's Active tasks:`, one `T-NNN still <status>` line each, and "Sweep finished work out of Active tasks with --close-session, then re-run --close-wave."
- (c) `wave_goal` is null while the wave is not listed in `parked_waves`: `--close-wave refused — wave N has no wave_goal and is not listed in parked_waves, so there is nothing to confirm as met.` Record a goal with `--set-wave-goal "<goal>"` and re-run; a parked wave waives the goal requirement.
- (d) validator exit 2: `--close-wave refused — validator exit 2 (repair required); nothing was changed.` followed by the validator report.

On success it archives the Active Wave heading (renamed `## Wave N — Archived`), increments `wave`, resets `wave_session` to 1, clears `wave_goal` and the wave strategy note, resets `wave_status` to `planning`, and writes `wave_summary`. It commits tracked changes (`git add -u`) as `chore: close wave N`, with the trailers `Operator-Confirmed:` (the operator's statement, or `typed at terminal`) and `Wave-Goal:` (the goal, or `parked — <reason>`; a wave listed in `parked_waves` always records `parked — <reason>`, with any non-empty goal kept in a separate `Parked-Goal:` trailer that does not claim it was met, and the printed log line marks that goal as recorded and not confirmed). It then prints the line for the Main Agent to paste into `EXECUTION_LOG.md`: `wave close: W<N> → W<N+1> — goal: "..." — operator-confirmed: "..." — close commit <hash>`. The hash is deliberately bare — never the evidence-key form, which the validator would read as a task's own commit. `--close-wave` never pushes by itself: the terminal path asks, the agent path prints `` Run `git push` to publish the wave close ``.

**Real terminal required (T-987):** the terminal path of `--close-wave` needs a real terminal. `--interactive` while stdin is not a terminal (piped or redirected input) is refused: exit 1, a message naming the two sanctioned routes (run `--close-wave` yourself at a terminal, or use the agent path with `--operator-confirmed`), and nothing written. The one override, the environment variable `MAVERICKS_TEST_ALLOW_PIPED_TERMINAL=1`, is for the test suite only, never for operator use; it is recorded as such: the command prints a line saying it is in effect, and the close commit's `Operator-Confirmed:` (and `Carry-Over-Confirmed:`) trailer reads `piped input under test override` instead of `typed at terminal`. A terminal check does not prove a person is present; it closes the piped route and keeps an override run visible in the record.

**Agent-path statements are recorded claims:** the `--operator-confirmed` statement and the `--carry-over` statement are recorded claims. The command cannot verify that the operator made either one, only that each is non-empty and where it was written. The check is the human pre-push review: before `git push`, the person reads the close commit's `Operator-Confirmed:`, `Carry-Over-Confirmed:` and `Carried-Over:` trailers and confirms the statements are the operator's own.

**`--set-wave-goal` (T-819):** `./scripts/mavp-operator --set-wave-goal "text"` is the non-interactive way to record `wave_goal` (an empty string clears it; a missing argument exits 1 before anything is read or written). It exists because a non-interactive `--close-session` never prompts for a goal, so the goal was routinely left null — and `--close-wave` refuses while it is null.

**`wave_session` counter:** the number of the session that is open now — the ordinal of the current session inside the wave, not a count of closes already run. `--close-wave` sets it to 1, so the first session of the new wave starts at 1; `--close-session` on session N writes N+1 (`updateProcessStateJson()` writes `waveComplete ? 1 : prev + 1`, and both `--close-session` call sites pass `waveComplete=false`), so the next session start renders N+1. It feeds the `RENAME_SESSION: W{wave}[S{wave_session}] — T-xxx, ...` label so multiple sessions inside one wave get distinct, ordered names; the label uses the value read before that write, which is the closing session's own number. The value falls one behind the real session count in two shipped ways: a `--close-session` whose validator exited 2 skips the PROCESS_STATE mutation (printing `PROCESS_STATE mutation SKIPPED`) and was not re-run after repair, and a session ended with `--handoff` only, or without any close. Nothing resyncs it afterwards — hand-edit the `wave_session` field in `PROCESS_STATE.json` once to correct it.

**Merged-task residency:** a task reaching `merged` (or `deployed_dev`/`deployed_prod`) moves out of TASK_STATUS.md's `## Active tasks` into `## Recently completed tasks` on the very close-session run that observes the terminal status — not only once the wave completes. The matching BACKLOG.md block moves out of `## Active Wave` into that wave's `## Wave N — Archived (mid-wave)` section on the same run, via the same archival function (`archiveMergedTasksFromActiveWave()` in `scripts/mavp-operator-lib.js`) that `--archive-merged` calls directly. So a merged task's residency in `## Active Wave` ends at the next `--archive-merged` run or the next `--close-session` run, whichever comes first — it does not wait for the wave itself to close. Only the `## Active Wave` *heading* (renamed to `## Wave N — Archived`) and the `wave`/`wave_session` counters wait for `--close-wave`.

**`--archive-merged` mid-wave role:** runs that same archival step on demand, without the rest of the close-session ritual (no validator-gated commit, no wave-increment logic, no session-completed table). Use it to keep BACKLOG.md's Active Wave section lean mid-session when several tasks have merged but the wave itself is far from done. `--close-session` still surfaces titles archived this way in its results table, and `--close-wave` in `wave_summary`, once the wave eventually closes (`parseMidWaveArchivedTasks()`).

**Wave-completion announcements (T-445):** every close-session run prints one of two lines from a shared core, built by the same function in both modes so identical state always produces identical messaging (non-interactive mode also prints an additional advisory — see below). Neither line changes any state; both are quoted here exactly as `buildWaveCompletionAnnouncement()` prints them:
- `Wave N — all tasks merged; wave stays open until the operator confirms the goal is met and --close-wave runs (goal: <goal>)` — the Active tasks section emptied; `<goal>` is the recorded `wave_goal`, or `not set`. It is a statement about the task list, not a decision: the wave counter does not move and the Active Wave heading is not archived. When this line prints and commits are left unpushed, the push question follows (see "Wave-end requirement" above) — non-interactive: the printed push block; interactive: `All tasks merged. The wave stays open until --close-wave.` and the `git push` prompt, whose default is No.
- `Wave N stays open — T-NNN still <status>, ...` — names each task still remaining in Active tasks, so a non-all-merged close is never a silent, unexplained no-op.

**Shipped-but-unbooked advisory (T-637):** in non-interactive mode only, close-session additionally prints one advisory line per task that sits at `qa_passed` whose Evidence `commit:` hash is already reachable from HEAD — shipped, but not yet booked into the ritual. The status guard is checked before any reachability check, so `dev_done` and `ready_for_qa` never qualify even when their hash is reachable — firing on them would route around QA. The advisory is propose-only: it prints and never writes `TASK_STATUS.md`, `BACKLOG.md`, or `PROCESS_STATE.*`; the operator books the task by hand via `./scripts/mavp-operator --set-status <id> merged`. Two stand-downs: a shallow clone prints a named stand-down line that deliberately carries no `--set-status` text (so it can never be misread as a proposal), and when git is unavailable the check is silent — no line at all. It complements, never replaces, the announcement line above, which still prints unchanged directly above it. The propose-only and stand-down-is-not-a-proposal properties are test-enforced by `scripts/test-close-session-shipped-unbooked.js`.

## Task types

By default every task is an implementation task — a developer sub-agent produces code or config, the orchestrator routes through QA, and the task reaches `merged`. Two specialised types exist for cases that do not fit this pattern.

### `exploration` — research-first tasks

Use `- **Type:** exploration` when the correct implementation approach is unknown before investigation.

**Required fields:**

```
- **Type:** exploration
- **Output doc:** docs/path/to/findings.md
- **Owner role:** main_agent
- **Verification type:** artifact
```

The validator warns when an `exploration` task is missing the `Output doc:` field.

**Research-first convention**

When a task's solution is unknown upfront — for example, a bug whose root cause must be diagnosed before picking a fix — the correct pattern is:

1. Create an `exploration` task with the fields above. The main_agent reads code, runs analysis, and writes the findings document.
2. Once the findings document captures the root cause and a recommended approach, create a follow-up implementation task that references the findings doc.
3. The implementation task proceeds through the normal lifecycle (`planned → in_progress → dev_done → … → merged`).

**Why not mark the task `owner: architect` as a workaround?** Architect is the pre-task decomposition role — it scopes work before tasks are registered. Using it as an investigator on an active backlog task is a semantic mismatch and leaves the task without a clear owner for the implementation follow-up.

**Example (from example-project T-180 / spam-in-digest-buffer incident):**

A bug appeared where spam messages entered the digest buffer. The fix was non-obvious. Correct procedure:
- Register `T-N — Investigate spam messages in digest buffer` as `Type: exploration`, `Output doc: docs/spam-digest-analysis.md`.
- Main agent investigates, writes findings.
- Register `T-N+1 — Fix: exclude spam from digest buffer` as a normal implementation task citing the analysis doc.

This keeps both the investigation and the implementation visible as distinct backlog items with proper evidence trails.

**Verification:** `exploration` tasks use `verification_type: artifact`. QA is satisfied when the output doc exists and the validator is healthy. No code change or QA sub-agent pass is required.

## Verification types

Each task in BACKLOG.md must declare a `verification_type`:

| Type | Meaning | QA gate |
|---|---|---|
| `artifact` | validator or diff check confirms correctness | automated — validator output is sufficient |
| `runtime` | script or build must execute AND produce a stated, observable output for a known input (a behavioral assertion) | automated — run the command, capture output, and check the observable result against the known input/expected-output pair, not just exit status |
| `visual` | UI or rendered output must be reviewed by a human | **manual only** — `qa_passed` requires explicit user confirmation; build passing is not sufficient |
| `manual` | human review of non-visual output (e.g. copy, UX flow) | manual — orchestrator reviews and confirms |

**Visual QA rule:** a task with `verification_type: visual` must not receive `qa_passed` based on build success alone. The user must explicitly confirm: "I reviewed T-XXX — looks correct." Record this confirmation as evidence in TASK_STATUS.md before setting `qa_passed`.

**Visual QA order:** on a `requires_ux` task, operator confirmation comes after `ux_passed` on the final frames and before the final verification pass, never before `ux_passed`. It stands only while no later commit changes the visible surface; a surface-changing commit after it returns the task to `ux_review` and to the operator. On a `visual` task that confirmation remains what permits `qa_passed`, which is booked only after the final verification pass. An operator finding about a screen is handed to the ux role, which classifies it and sweeps the screen for the same class of defect; the orchestrator never authors the fix pack itself.

**Runtime QA rule — behavioral assertion required:** acceptance criteria for a `verification_type: runtime` task MUST state a behavioral assertion: a known input and the expected observable output that input must produce. "Script executes without error" or "exit code 0" alone is a structural check and is not sufficient.

- **Concrete example:** for a spam-classifier inference script, the criterion must read "given known-spam message X, the model classifies it `spam`; given known-ham message Y, the model classifies it `ham`" — not "the script runs and returns an output tensor."
- **Anti-pattern this rule closes:** a degenerate ONNX spam-classification model reached production because its acceptance check asserted only that inference produced a tensor of the correct shape (`[1,128]` in → `[1,2]` out). The shapes were correct on every input, but the model had collapsed to a constant output and never actually separated spam from ham. Structure-only checks (tensor shape, exit code, "no exception thrown") cannot catch this class of defect — only a behavioral assertion tied to a known input/expected-output pair can.

## Transition rules

- A task should not silently jump from development to merge if it entered QA. The QA path should remain visible in project artifacts.
- UX review is skipped unless the task explicitly has `requires_ux: true` in the backlog.
- UX sub-agent does not accept its own work — `ux_passed` transitions to `ready_for_qa`, not `merged`.
- On a `requires_ux: true` task, a fix round that changes the visible surface (after `ux_needs_fix`, `needs_fix` or an operator finding) returns to `ux_review` on a regenerated frame set before `ready_for_qa`, and `ready_for_qa` is entered only after the final verification pass on the final commit (see "Flow with UX review"). Not mechanically enforced — status history is not recorded in the artifacts.
- Security review is skipped unless the task explicitly has `requires_security_review: true` in the backlog.
- Security-reviewer sub-agent does not accept its own work — `security_passed` transitions to `ready_for_qa`, not `merged`.
- Sub-agents do not self-approve QA — `qa_passed` is set by the Main Agent after reviewing evidence.
- **A blocking finding keeps the passed status unbooked.** A finding the reviewing role classifies as blocking — a QA `needs_fix` item, a UX must-fix, a security critical or high — means the passed status of that stage (`qa_passed`, `ux_passed`, `security_passed`) is not booked. A report that words a finding as must-fix while returning a pass verdict goes back to the same role for one verdict. A blocking finding is closed only by a fix round re-verified by that role, or by the reviewer withdrawing it with a reason — never by moving it to Notes, to a follow-up task or to a deployment prerequisite. The single exception is the operator's explicit decision to ship with it open: the decision is recorded verbatim in Evidence, and the finding is registered as a follow-up task through the architect gate before `merged`. Before booking `merged`, the Main Agent re-reads the last report of each review stage (UX, security, QA) for open blocking findings.

## Evidence format

All evidence fields use the format `key: value` (lowercase key, colon-space separator).

Required when `merged`:
- `commit: <git-hash>` — the commit hash that delivers this task: the task's own commit, never the commit a deploy applied (a deploy commit is recorded as `deploy_verified_at`, below). `--set-status --commit` keeps that commit when a `verified_at` hash covers it and the new hash does not, unless `--replace-commit` is given (see `### --set-status` in `docs/core/OPERATOR_COMMANDS.md`).

Optional fields:
- `branch: <branch-name>` — branch merged (e.g. `main`, `develop`)
- `manual_changes: <description>` — any operations performed outside version control
- `ux: <pass|needs_fix> [frames: <id>] [viewed: <n img>/<m txt>/<k unopened>]` — the ux review verdict, the frame set it was taken from, and how many frames the reviewer opened as image, read as text only, or left unopened. The validator's `ux_evidence_missing` warning fires when a requires-ux task at `ux_passed` or later has no `ux:` line; it judges the BACKLOG.md Active Wave only (archived waves are never judged) and never blocks. Its sibling, `verified_at_missing`, is described under the `verified_at` key below.
- `verified_at: <hash>` — the shared checkout's HEAD at which the final verification pass's last acceptance check ran (QA's run, or the Main Agent's own check on a task with no QA stage). Written by the Main Agent when booking `qa_passed`. Optional on any task, owed on a `requires_ux` task. Never written behind the `commit` key. The validator warns with `evidence_not_on_final_commit` when a `qa_passed` or terminal task's own commit is not contained in the verified hash (and differs from it in more than the live-state files), for Active tasks records only, and never blocks: the warning leaves the exit code at 1 at worst, and an unresolvable hash is info only. The validator also warns with `verified_at_missing` when a task in the BACKLOG.md Active Wave with `Requires ux` true (the `Requires UX review` spelling also counts) is at `qa_passed` or a terminal status (`merged`, `runtime_verified`, `deployed_dev`, `deployed_prod`) and its Evidence holds no `verified_at:` token — a `deploy_verified_at:` token does not satisfy it. Severity is warning, never exit 2; `deprecated`, `deferred` and superseded tasks are skipped, as is a task with no TASK_STATUS record; it fires once per task. The message reads `T-NNN has Requires ux: true and status <status> but evidence has no verified_at: token`; the repair, in TASK_STATUS.md, is to record the hash of the commit the final verification pass ran on. An adopter's requires-ux task in that state moves the validator from exit 0 to exit 1.
- `deploy_verified_at: <hash>` — the commit on which the runners named by the acceptance criteria ran just before a production deploy, under the rule in "Flow with deploy contours". Optional on any task. Written by the Main Agent, or copied from the deploy pipeline's run, for each task first reaching production in that deploy; one run on the release commit covers every task in it. It is a different fact from `verified_at` (the commit the final verification pass ran on, before merge) and never replaces it. Nothing reads it: the validator neither requires it nor compares it with another hash.

For cross-repo tasks (declared with `- **Repos:** repo-a, repo-b`):
- One evidence line per repo: `commit: <hash-a> (repo-a)` and `commit: <hash-b> (repo-b)` (the first token inside the parentheses is the repo name; further tokens such as a branch may follow, e.g. `(repo-b main)`)

Common mistake: writing `Commit abc1234` (capitalized, no colon) instead of `commit: abc1234` — the validator will reject the capitalized form and emit `merged_missing_commit_field`.

## BACKLOG.md and TASK_STATUS.md duplication contract

`BACKLOG.md` and `TASK_STATUS.md` are complementary artifacts. They share a minimal set of fields (the mirror contract) and each owns fields the other does not.

### What MUST mirror (kept in sync by validator + operator commands)

| Field | BACKLOG.md | TASK_STATUS.md |
|---|---|---|
| Task heading | `### T-NNN — <title>` | `### T-NNN — <title>` |
| Status | `- **Status:** <value>` | `- **Status:** <value>` |
| Owner role | `- **Owner role:** <value>` | `- **Owner role:** <value>` |
| Verification type | `- **Verification type:** <value>` | `- **Verification type:** <value>` |

Status, owner role, and verification type must be identical in both files at all times. The validator enforces this — status mismatches block commits (exit code 2).

### What belongs only in BACKLOG.md

- Problem statement, acceptance criteria, proposed solution
- `Depends on`, `Requires ux`, `Requires security review`, `Repo`, `Touches`, `Priority`
- Wave assignment (the task lives under `## Active Wave — Wave N`)

### What belongs only in TASK_STATUS.md

- `Last verified by` — who last ran QA or verification
- `Evidence` — commit hash, branch, test output, any verification artifact
- `Notes` — context notes, fix history, reviewer observations

### Avoiding the mirror-edit race

The PostToolUse hook runs `scripts/mavp-operator-sync-status.js` after every `BACKLOG.md` edit, and that script rewrites `TASK_STATUS.md` on disk (status field, heading title, and skeleton-entry creation — see the **Mirror rule** convention in the root `CLAUDE.md` for the exact scope). If an agent already holds an in-memory read of `TASK_STATUS.md` from before that rewrite, its next edit to that file can fail with a "modified since read" error, because the file changed underneath it.

Workflow to avoid this:

1. **Edit `BACKLOG.md` first.** Let the PostToolUse hook's auto-sync run and settle before touching `TASK_STATUS.md`.
2. **Re-read `TASK_STATUS.md`** immediately before editing any of its non-status fields (`Notes`, `Evidence`, `Last verified by`) — never reuse a read taken before the BACKLOG edit.
3. **Prefer the atomic ritual commands** — `--set-status`, `--update-status`, `--rename-task` — over hand-editing both files. These commands read-modify-write both artifacts in a single pass and are immune to the race by construction.

### Option (a) — append-only evidence journal — is out of scope

Collapsing TASK_STATUS.md into a pure evidence journal (moving all source-of-truth to BACKLOG.md) would require changing the mirror-rule invariant, the validator, and all operator surfaces. This is a separate architectural decision and is explicitly excluded from the current design.

### Tool support

`--new-task` and `--quick-task` automatically write matching stubs to both files when a task is created. You do not need to edit TASK_STATUS.md by hand for new tasks. The minimal stub format is:

```
### T-NNN — <title>
- **Status:** planned
- **Owner role:** <owner_role>
- **Verification type:** <verification_type>
- **Last verified by:** —
- **Evidence:** —
```
