# Operator commands — full contract per flag

This is the on-demand reference for `./scripts/mavp-operator` and the two node entry points. `CLAUDE.md` keeps only a compact flag-purpose index in its "Operational commands" section; the full contract of each command lives here, one level-3 heading per command.

- **Pull one section** — grep for its heading and read just that block, for example `grep -n -A 12 '^### --close-wave' docs/core/OPERATOR_COMMANDS.md`, then read from the printed line number to the next `### ` heading. Do not load the whole file.
- **Short list** — `./scripts/mavp-operator --help` prints every flag with a one-line description and its usage line.
- **History** — the previous one-line-per-flag form is archived verbatim in `docs/archive/CLAUDE/2026-11-14-operational-commands.md`.

Validator exit codes: `0` = healthy, `1` = drifting, `2` = repair required.

**Validator did not run (T-1046)** — every operator script that starts the validator reads its answer through one shared runner, `runValidatorCommand()` in `scripts/mavp-operator-lib.js`, which returns one of four verdicts: healthy, drifting, repair required, or not run. A verdict other than not run needs BOTH an exit status of 0, 1 or 2 AND the validator's report header (`# MavP Validator Report`, the first line of its report; parseable JSON in `--json` mode) on stdout. A validator that threw, could not be started, was killed by a signal, ended without an exit status, printed no report header or exited with any other status gave no verdict, and is reported as not run: Node's own exit code for a thrown error is `1`, the validator's code for drifting, so the exit status alone proves nothing. The classification is a pure function, `classifyValidatorResult()`. The equivalence the runner relies on, and does not guarantee, is that today's validator prints that header for every verdict. A command never prints a drifting or healthy line for a validator that did not run; it prints that the validator did not run, the cause, and that nothing was checked. Where a command writes first and validates after, the line also says the writes above were made, and the exit code is non-zero (`2`, the code this file already gives a crashed or killed validator; `--update-status` too). Where a command validates before it writes (`--close-session`, `--close-wave`), the writes are withheld. See each command below.

**Exit code of a command that writes and then runs the validator** — `--set-status`, `--rename-task`, `--rescope-task`, `--archive-merged`, `--park-wave`, `--unpark-wave`, `--set-wave-goal` and `--set-criterion` do not return the validator's code. After the write they exit `0` when the validator reports healthy or drifting (a drifting report is still printed in full) and `2` when it reports repair required or when the validator did not run (the printed line says which: `Validator did not run (<cause>) — nothing was checked; the writes above were made.`). Exit `1` is used only for a refusal or a usage error, and only when nothing was written. A caller can therefore read `0` as "the write happened" and `2` as "the write happened and the artifacts now need repair, or were not checked". `--validate` is unchanged and still exits `1` on a drifting state. The shared helpers `exitCodeAfterWrite()` and `exitCodeAfterValidatorRun()` in `scripts/mavp-operator-lib.js` hold the mapping. `--new-task`, `--quick-task`, `--update-task`, `--quick-merge` and `--apply-decomposition` follow the same rule for the no-verdict case only: their other exit codes are unchanged.

### ./scripts/mavp-operator

```bash
./scripts/mavp-operator
```

- Operator dashboard.
- See `docs/core/OPERATOR_DASHBOARD.md` for the panel reference.

### --agent

```bash
./scripts/mavp-operator --agent [--brief]
```

- Prints the session context as one JSON object (stage, wave, permission mode and its provenance, active and planned tasks, `next_action`, `blocker`, the must-read set and the additive counters) for the Main Agent; additive fields only, so the schema stays stable.
- `--brief` (T-888) runs the same collection with the same side effects (the `PROCESS_STATE.md` regeneration and the `.mavp/permission-mode` record, skipped in a never-a-project root) and prints the operator-facing session brief text instead of JSON, rendered by `renderSessionBrief()` in `scripts/mavp-operator-lib.js`: each line appears only when its field is present, and the first-run goal prompt appears when `ONBOARDING.md` is still present and `next_action` is null. The `session-start` skill embeds this invocation; run `--agent` without `--brief` when you need the full JSON.
- `next_action_displaced` (T-924, additive) appears with `next_action_source` `computed` when the stored `PROCESS_STATE.json` `next_action` led with a task that was not an eligible candidate: `{stored, task, reason}`, where `reason` names each unmet dependency with its BACKLOG status (`depends on T-4 (qa_passed)`), the task's own status, or `not found in BACKLOG.md`. The brief prints `Stored next action not used: <stored> — <reason>` directly after its `Next action` line; the field is absent when the stored directive wins, there is none, it has no leading task id, or `next_action_stale` applies.
- The computed `next_action` (T-977) reads `T-NNN → <actor> → <action>`, naming the next lifecycle actor for the task's status: `dev_done`, `ux_passed` and `security_passed` give `main_agent` and `promote from <status>: <title>`; `ready_for_qa` and `qa_in_progress` give `qa`; `ux_review` gives `ux`; `security_review` gives `security-reviewer`; every other status (`planned`, `in_progress`, the `*_needs_fix` statuses, anything unrecognised) keeps the task's owner and title. When a stored directive is displaced by unmet dependencies that are themselves candidates, the computed winner is chosen among those dependencies first. A stored directive that names an eligible task still wins verbatim.
- `unlogged_pushes` (T-972, additive) is an array, omitted when empty, listing each passed branch push in the untracked `.mavp/push-journal.jsonl` (written by the canonical pre-push gate, one JSON line per evaluation, canonical repo only) whose `old..new` range `EXECUTION_LOG.md` does not quote: `{time, ref, old, new, gate_line}`, where `gate_line` is the gate's literal output line. Refused and skipped evaluations, non-branch refs, a branch's first push and a deletion are never listed. The brief prints each entry with its range and gate line under an `Unlogged pushes` note, so the session quotes the push, the previous session's last one included, in `EXECUTION_LOG.md`; the field only reads the journal and the log and writes nothing.
- `worktrees_uncommitted` (T-996, additive) is always present: an array with one `{branch, path, changed_paths}` entry per linked git worktree whose `git status` lists at least one path, sorted by `path` (`branch` is null for a detached HEAD, `path` is relative to the project root, `changed_paths` counts tracked changes plus untracked entries, an untracked directory counting once and a rename once). The primary checkout, the root itself, clean worktrees (even ones holding commits not on main) and worktrees whose status cannot be read are never listed; the array is empty when no linked worktree qualifies, when the root is not a git repository, and in a never-a-project root. It is read-only: every status call runs with `GIT_OPTIONAL_LOCKS=0`, so the worktree's index file is not rewritten even when it is stat-dirty. The brief prints one line when the array is non-empty, naming up to three branches with their counts (`+N more` after that) and pointing at the "GAP B" section of `docs/core/ORCHESTRATION_RULES.md` and `--worktree-report`; it states only that uncommitted changes exist, because a running sub-agent's worktree is listed too, so a line seen right after a compaction is not evidence that the work was abandoned.
- The validator line (T-1025): `WARNING` is absent when the validator exits 0. On exit 1 it reads `DRIFTING — <N> validator warning(s): <n> <check_name>, ... Run --validate for the full report.`, and on exit 2 `REPAIR REQUIRED — <N> validator failure(s): <n> <check_name>, ... Run --validate for the full report.`; the counts come from the validator's own JSON findings (warning-severity findings on exit 1, failure-severity findings on exit 2), ordered by count and then name. Neither line names `--close-session` (closing the session clears no finding, and on exit 2 it withholds its state write and its commit) or claims that BACKLOG and TASK_STATUS are out of sync, because a finding can be about anything the validator checks. When the findings cannot be read or parsed, the line states the validator exit code and names `--validate`. When the validator gave no verdict (T-1046: it threw, could not be started, was killed or printed no report header) the line reads `Validator did not run (<cause>) — nothing was checked. Run --validate for the full report.`, is never labelled DRIFTING, and `blocker` does not latch. `WARNING_DETAIL` (exit 1 only) keeps `state`, `failures`, `warnings`, `divergences` and `next_action`, and gains `by_check`, a map from check name to warning count; its `next_action` now points at `--validate`. `blocker` still latches to `PROCESS_STATE_WARNING` on exit 2 only.
- `unpushed_commits` (T-1028, additive) is `{branch, upstream, count}` for the current branch's commits not yet on its upstream, counted from local refs only (no fetch, no write), and is omitted at zero, with no upstream, on a detached HEAD and outside a repository. The brief prints one line for it, `> [!NOTE] Unpushed commits: <N> on <branch>, upstream <upstream> — counted from local refs as of the last fetch (...)`, so the figure can be stale. The validator line in the brief now repeats no counts: it is the `WARNING` text plus the pointer `(per-task detail in ./scripts/mavp-operator --agent)`.
- Must-read sizing (T-1066): each candidate is sized by file status before any read. A file larger than four times `artifact_budgets.must_read_max_chars` in bytes is listed in `must_read_oversized` as `{path, size, size_unit: "bytes"}` and is never opened, whatever it holds (a file at or under that size keeps `{path, chars}`). Of the rest, a file with a NUL byte in its first 8192 bytes is listed, by path, in the additive `must_read_not_text` array (omitted when empty) and in none of `must_read`, `must_read_oversized` and `must_read_framework`; the brief prints it under `Not text`. Only the remaining files are read whole.
- `blocker` (T-1066): `PROCESS_STATE_WARNING` is set when the validator exits 2 and also when it gave no verdict (the `WARNING` line then starts `Validator did not run`), so the brief stops on a validator that never ran as it does on repair required; on exit 0 and 1 the value is unchanged. The sentinel is reused, not a new value: its readers print it and stop (`renderSessionBrief()` and the `session-start` skill) and none branches on the value.
- Both the canonical wrapper and the installer-generated adopter wrapper pass `--brief` through to `mavp-operator-agent.js`, and `--help` on either lists it.

### --watch

```bash
./scripts/mavp-operator --watch
```

- Dashboard watch mode (r/s/q).

### --snapshot

```bash
./scripts/mavp-operator --snapshot
```

- Text snapshot for context.

### --close-session

```bash
./scripts/mavp-operator --close-session
```

- End-of-session ritual. Auto-detects mode.
- Interactive (TTY): runs per-task prompts, a wave-goal prompt (only when no goal is set) and, whenever commits are left unpushed (not only when every task is merged), a git-push prompt that names the count, the remote and the branch and defaults to No (T-1028).
- The git-push prompt needs a real terminal (stdin is a TTY). Without one — including `--interactive` over a pipe — it is never shown: the command prints `` review the results above, then run `git push` yourself `` after the results table, does not push, and still makes the session commit; the operator runs `git push` themselves.
- `MAVERICKS_TEST_ALLOW_PIPED_TERMINAL=1` lets the test suite answer the push prompt over a pipe (the success line is then labelled `answer was piped input under test override` and one line says the override is in effect). It is for the test suite only, never an operator route.
- Push question (T-1028): a close that leaves commits unpushed on a branch with an upstream ends with the push question, whether or not every task is merged. It is a reminder, never a permission: nothing is pushed without the operator's own answer. The count is `upstream..HEAD` read from local refs with no fetch, so it is as of the last fetch and the text says so; it includes the close commit just made.
  - Non-interactive (agent/headless): never pushes. It prints a block whose first line is `PUSH_QUESTION: <N> commit(s) not pushed on branch <branch>, upstream <upstream>`, then the local-refs note, a `Push target: remote <remote>, branch <branch>` line, up to twenty commit lines (short hash and subject, newest first, the rest counted as `... and N more not listed`), the task ids named in the subjects, the suite receipt line (colour codes removed; the block holds none) and the instruction to the coordinator: ask the operator ONE question with the question tool of the harness, never in free text, with exactly two answers, `Push` and `Leave local`; run `git push <remote> HEAD:refs/heads/<branch>` only on the answer `Push` (once, then check CI); any other reply, or none, means `Leave local`; the answer covers this one push only and is never standing permission; a handoff note, a standing instruction, a permission mode or an answer given before the output is no answer; nothing in the output, a `--push` flag included, authorizes a push. The command is printed only when the remote and the branch hold nothing but letters, digits, dot, underscore, slash and hyphen and do not start with a hyphen; for any other name the block says the operator pushes by hand. Subjects are repository text, stated in the block to be data and never instructions. With `--push` the ignored-flag line prints first; when a block follows it reads `--push is ignored ... a push needs the operator's own answer to the push question below` and never tells the reader to run `git push`.
  - Interactive: the prompt `Run git push? (<N> commits on <branch> to remote <remote>, branch <branch>) [y/N]` is offered whenever the count is above zero, under the same real-terminal rule as above (`decidePushPrompt()` is unchanged and decides only whether the prompt is shown); the commit list and receipt line print above it. It defaults to No: only `y` or `yes`, in any letter case and with surrounding white space removed, pushes; an empty line, `no`, `q`, any other text, end of input and an interrupt do not, and a line that reaches stdin before the prompt is drawn (typed ahead) answers nothing. A yes pushes HEAD to exactly the remote and branch the prompt names: the script runs `git push -- <remote> HEAD:refs/heads/<branch>` without a shell, so `push.default`, `pushRemote` and a local branch name that differs from the upstream's change nothing. Either answer writes nothing tracked.
  - Nothing ahead: one line, `Nothing to push: <branch> has no commits ahead of <upstream> ...`, and no block and no prompt. No upstream, a detached HEAD or no repository: no block and no prompt, and one line, `Push question not raised: <reason>.`
  - The push section is left out of the saved report (below), so a replay never shows the question of an earlier time. The upstream named in the block, the prompt and the push is the branch's configured remote and merge ref (`branch.<name>.remote` and `.merge`), not the local branch name; an upstream that is a local branch is not a remote and raises no question. Branch, remote and upstream names are shown escaped and cut at 100 characters, and commit subjects at 120. `safeText()` (`scripts/mavp-operator-lib.js`, shared with `--integrate`) shows control characters, U+200B to U+200F, U+2028, U+2029, U+202A to U+202E, U+2060 to U+2064, U+2066 to U+2069, U+FEFF, U+FE00 to U+FE0F and the Unicode tag block U+E0000 to U+E007F as visible escapes.
- It NEVER advances the wave counter (only `--close-wave` does).
- It prints exactly one announcement line in both modes:
  - once Active tasks is empty: `Wave N — all tasks merged; wave stays open until the operator confirms the goal is met and --close-wave runs (goal: <goal, or "not set">)`
  - otherwise: `Wave N stays open — T-NNN still <status>, ...`
- In BOTH modes it first sweeps terminal entries out of TASK_STATUS.md's Active tasks section and reports from what remains.
  - Completed work (merged/deployed_dev/deployed_prod/runtime_verified) moves to "## Recently completed tasks" and is mirrored+archived in BACKLOG.md.
  - `deferred` moves to a "## Deferred tasks" section (created on demand) and `deprecated` to "## Recently completed tasks"; both are TASK_STATUS-only relocations that never touch the task's BACKLOG block.
  - The deferred/deprecated skip set is explicit, so `planned`, `qa_passed`, in-flight and unrecognized statuses all still hold the wave open.
- A structural guard aborts the close (before any BACKLOG.md write, leaving it untouched) if the merge-mirror is ever handed a non-completed record or asked to promote a task whose BACKLOG block currently reads `deferred`/`deprecated`.
  - Adjudicate that BACKLOG/TASK_STATUS disagreement by hand, then re-run.
- It creates the session commit (`chore: close session <date>`) whenever the validator exits 0 (healthy) or 1 (drifting) with its report header.
  - It stages tracked changes only via `git add -u` (new untracked files are never included).
  - It skips the commit ONLY on validator exit 2 (repair required) or when the validator did not run (T-1046), printing an explicit "session commit SKIPPED — validator exit 2 ..." or "session commit SKIPPED — the validator did not run, so nothing was checked ..." line.
  - Validator did not run (T-1046): a validator that threw, could not be started, was killed or printed no report header gave no verdict. It is treated exactly like exit 2. The run prints `Validator did not run (<cause>) — nothing was checked`, withholds the PROCESS_STATE.json write (and the PROCESS_STATE.md one) with a `PROCESS_STATE mutation SKIPPED — the validator did not run ...` line, withholds the session commit with the line above, and prints neither a drifting nor a healthy line. HEAD does not move, and PROCESS_STATE.json is unchanged apart from the pruning of stale `active_slices` entries that runs before the validator (see below). Each line names `--validate` as the next step. The run's earlier writes (the terminal sweep, the BACKLOG mirror and the pruning of `active_slices` entries that are no longer in flight, which rewrites PROCESS_STATE.json only when it removes one) are made before the validator runs, as they are for exit 2. If `MAVERICKS_SCRIPTS` points at a framework directory whose lib has no `runValidatorCommand()` (an older install), the command stops before reading or writing anything, with exit `2` and a message naming that directory.
  - Withheld run is not a close (T-1067): when the validator exit 2 or the did-not-run condition withholds the two writes, the run, in both modes, prints no `Session closed.` line. Its last line is `Session NOT closed — <cause>, PROCESS_STATE.json was not updated and no session commit was made; <next command>`, where the cause is `the validator reported repair required (exit 2)` or `the validator did not run (<cause>)` and the next command is `repair what it reported, then re-run ./scripts/mavp-operator --close-session` or `run ./scripts/mavp-operator --validate, then re-run ./scripts/mavp-operator --close-session`. The process exits with status 2 (the validator's repair-required code; a healthy or drifting close still exits 0). The `Report saved:` line and `RENAME_SESSION:` are not printed, `.mavp/close-session-report.txt` (the saved report of the last real close) is neither written nor replaced, and a run that follows is a normal close attempt, not the already-closed answer, because the already-closed check needs a clean tree at a close commit. The results table and the recap are unchanged by this and still print. The push question is not raised on such a run (T-1077), in either mode: no `PUSH_QUESTION` block, no commit listing, no prompt, no push-skipped or `--push`-ignored line; one line, `Push question not raised: the session was not closed.`, stands in its place, before the recap and the not-closed line, which stays last. A run that closed (validator healthy or drifting) raises the question as described above. `decidePushSection()` decides the section in both modes.
  - See docs/core/BOOTSTRAP_GUIDE.md — "Close-session commit contract" for the full behavior.
- Already-closed re-run: when HEAD is the close commit (subject `chore: close session <date>`, the one the commit step above writes), no tracked file differs from HEAD (staged or not; untracked files do not count) and the invocation carries no `--summary` and no `--mark-merged`, a run is a no-op in both modes. Before it reads or writes anything else it prints one line, `Already closed — HEAD <short-hash> is the close commit (...) and no tracked file differs; wave_session (N) stays where it is and nothing was written.`, then the saved report of that close, closed by a line `--- end of the saved report (the push section below is the live one) ---`, then the push section of the live state (the block or prompt above, or its one line, counted from local refs now) as the LAST output, and exits 0. It writes no file, makes no commit, does not run the validator and leaves `wave_session` and PROCESS_STATE.json byte-identical. Anything else is a normal close: a modified tracked file, a hand-made state commit after the close (HEAD is then not a close commit), or `--summary` / `--mark-merged`. A push with no new commit leaves HEAD on the close commit, so it still counts as already closed.
- Saved report: at the end of every real close that made its close commit and ended without an error exit, the run's own stdout (results table and `Session closed.` line included, colour codes removed) is saved to `.mavp/close-session-report.txt` (the push section is excluded from it, so the replay carries one live question and no outdated one), whose first line, `close-commit: <full hash>`, binds it to that commit; the run prints `Report saved: .mavp/close-session-report.txt (...)` just before `RENAME_SESSION:`, which stays the last line. The file is untracked and kept out of `git status`: this repository lists it in `.gitignore`; in a project whose ignore rules do not already cover it the command adds the path to the repository's local exclude file (`info/exclude`) instead of editing a tracked file. A close that fails halfway saves nothing, because the save is the last step after the commit, so a re-run never shows a report for a close that did not complete. The already-closed run shows the report only when its binding names the current HEAD; otherwise it says in one line (`No saved report to show for <short-hash>: ... is missing` or `... belongs to commit <short-hash>`) and still writes nothing. The file is replayed as untrusted text: its second line is `report-format: 2`, a report without it (saved by an older version) is not replayed and one line says `... was saved by an older version`; every line is shown with control and invisible characters escaped by `safeText()`; a line that begins with `PUSH_QUESTION` (leading white space ignored) is not printed and the replay says how many lines it withheld.
- In non-interactive mode only, it also prints a propose-only shipped-but-unbooked advisory.
  - It names any `qa_passed` task whose evidence commit is already reachable from HEAD (never `dev_done`/`ready_for_qa`, which would route around QA).
  - It suggests `--set-status <id> merged` without ever writing state itself.
  - It stands down by name (not silently) on a shallow clone.
  - See docs/core/TASK_LIFECYCLE.md "Wave-completion announcements (T-445)".
- Merged-evidence refusal: booking a task `merged` here (`--mark-merged T-NNN[,T-MMM,...]` in non-interactive mode, or answering merged at the interactive prompt) moves it to "## Recently completed tasks", which the validator's merged-evidence check does not read, so this refusal is the only check on that path. A task in Active tasks whose Evidence lacks the field the validator requires for its verification type is not booked merged. It uses the same decision function as the validator and `--set-status`.
  - Non-interactive: the WHOLE run is refused before its first write: exit 1, one line per offender naming the task, its verification type and the accepted field(s), with `--set-status T-NNN merged --commit <hash>` (after committing the work) and then a re-run of `--close-session` as the route. `BACKLOG.md`, `TASK_STATUS.md` and `PROCESS_STATE.json` stay byte-identical, git HEAD does not move and no session commit is made; a listed task that holds the field does not move either.
  - Interactive: that one merged choice is declined (the same line, no Notes question) and the task stays at its status in Active tasks; the run continues with the next task.
  - Not refused: a `--mark-merged` task whose Evidence holds the field, an id not in Active tasks (the skipped line, as before), a run without `--mark-merged`, and a task already inside the merged class (swept as before). For a task that is refused, use `--set-status` with `--commit`.
- Use --interactive to force interactive mode.
- The command pushes only from the push prompt at a real terminal. `--push` is accepted and ignored on the non-interactive path, under every permission mode and when none is declared: the results table prints as before, the session commit is still made, and one line says the flag is ignored and that the operator runs `git push` after reviewing the results table. The exit code is the same as the same run without the flag. The block above is printed with or without the flag; the flag changes nothing about it.
- Recent work not on main: in both modes, right after the worktree-hygiene line and before the recap, it prints a block when at least one linked worktree changed within the last 60 minutes and holds work that is not on main, or is held for a task whatever its age (T-1097, the hold rule in the `--worktree-report` section) (`listRecentWorktreeWork()` in `mavp-operator-lib.js`, the same helper `--handoff` uses). It covers every linked worktree, wherever it lies and whatever its branch: the rule that bounds what `--prune-worktrees` may remove (T-1109) does not bound this list. The primary checkout, the project root itself and a bare record are not in it.
  - One line per such worktree: branch, class (uncommitted changes, commits not on main, or clean with a directory created inside the window; a worktree whose branch has no commit reads `branch has no commit`, after `uncommitted changes, ` when it has any), age of its last change in minutes, the id of the task whose TASK_STATUS.md block names the branch (or `none`), and its path. Last change is the newest of the tip commit time, the mtime of every path `git status` lists (an untracked directory is expanded to the files inside it) and the directory mtime.
  - A held worktree is labelled `held for T-NNN (<status>)`, or `held: hold could not be read`, in place of the clean label and after the other two; a developer waiting for an answer is named this way. When the block holds such an entry, its headline adds `or held for a task` and the recap line says `hold recent work not on main or are held for a task`.
  - The block ends by saying that when a sub-agent that has not reported owns one of these worktrees the chat must not be ended, and cites `docs/core/ORCHESTRATION_RULES.md`, section "Session close with sub-agents in flight". It lists recent work and held worktrees only: it cannot tell whether a sub-agent is still running, and it does not use the git `locked` flag, whose link to a live agent is unverified.
  - It records one line in the `Advisories this close` recap. With an empty list nothing is printed or recorded. It adds no refusal and no flag: the exit code, the session commit and every file write are the same as in a run with an empty list. A root that is not a repository, or a main ref that is not a local branch, gives no block.
- It prints an `Advisories this close` recap (every advisory or warning that fired this close, or `none`) immediately before the closing line (`Session closed.`, or the not-closed line of a withheld run) on both paths.
- It prints RENAME_SESSION: at the end of a run that closed (a withheld run ends with the not-closed line instead); in CLI: `/rename <value>`; in VSCode: hover session in sidebar → rename.

### --handoff

```bash
./scripts/mavp-operator --handoff [--notes "..."]
```

- Capture mid-session context to HANDOFF.md for next session.
- Prints the same recent-work-not-on-main block as `--close-session` (every linked worktree, not only the ones `--prune-worktrees` may remove (T-1109), that changed within the last 60 minutes and hold work that is not on main, and held worktrees whatever their age (T-1097), with the same entries and the same rule text citing "Session close with sub-agents in flight"), after the `HANDOFF.md written to` line.
  - It also writes a `## Work not on main at handoff` section into HANDOFF.md, placed after the EXECUTION_LOG tail and before any Operator notes, carrying the same entries. Run the ritual once, after waiting for the sub-agents' reports; the section records what was on disk, not whether an agent is alive.
  - With an empty list (or a root that is not a repository, or a main ref that is not a local branch) nothing is printed and HANDOFF.md is byte-identical to what it was before this block existed. No refusal and no flag is added.

### --new-task

```bash
./scripts/mavp-operator --new-task [--title "..." [--owner <role>] [--repo <name>] [--depends-on <T-NNN>] [--requires-ux <y/n>] [--criteria "..."] [--verification-type <type>]]
```

- Interactive task creation.
- Non-TTY stdin requires --title (other flags fall back to prompt defaults) — refuses and writes nothing if missing.
- Validator did not run (T-1046): after the writes it prints `Validator did not run (<cause>) — nothing was checked; the writes above were made.` and exits `2`; it never prints `Validator passed` or a drifting line for it. The healthy and the exit 1 / exit 2 lines and the exit `0` for them are unchanged.

### --quick-task

```bash
./scripts/mavp-operator --quick-task [--title "..." --problem "..." --repo "..."]
```

- Quick task skeleton (title + problem only).
- Non-TTY stdin requires all three flags — refuses and writes nothing if any is missing.
- Validator did not run (T-1046): after the writes it prints `Validator did not run (<cause>) — nothing was checked; the writes above were made.`, skips the `created` line and exits `2`; it never prints healthy or drifting for it. Exit `0` for healthy or drifting and `2` for repair required are unchanged.

### --update-task

```bash
./scripts/mavp-operator --update-task [T-NNN <status> [owner]]
```

- Sets a task's status, and optionally its owner role, in BACKLOG.md and TASK_STATUS.md, then runs the validator.
- Takes the task id, status and owner as positional arguments, or prompts for whatever is missing (a picker over the active tasks) when the id or status is omitted.
- It changes status and owner only. To change a task's content (title, problem, acceptance criteria and the other fields) from an architect decomposition block, use `--apply-decomposition [FILE] --onto T-NNN`. To replace or append one numbered acceptance criterion, use `--set-criterion`.
- Merged-evidence refusal: it writes no Evidence, and a task it sets to `merged` moves to "## Recently completed tasks", which the validator's merged-evidence check does not read, so this refusal is the only check on that path. A move from outside the merged class (`merged`, `runtime_verified`, `deployed_dev`, `deployed_prod`) into it is refused when the task's existing Evidence lacks the field the validator requires. Exit 1, zero writes (both files byte-identical), one line naming the task, its verification type and the accepted field(s), with `--set-status T-NNN <status> --commit <hash>` (after committing the work) as the route. It uses the same decision function as the validator; see `--set-status` for the cases that are not refused.
- Validator did not run (T-1046): after the writes it prints `Validator did not run (<cause>) — nothing was checked; the writes above were made.` and exits `2`, instead of the `Validator exit <N> — check artifacts` line it printed before. The exit `0` for a healthy, drifting or repair-required validator is unchanged.

### --set-status

```bash
./scripts/mavp-operator --set-status T-xxx,T-yyy status [--from <current_status>] [--commit <hash|HEAD> [--replace-commit]] [--branch <name>] [--needs-fix-rounds <N>]
```

- Batch status update across BACKLOG + TASK_STATUS.
- Exit code: `0` after the write when the validator reports healthy or drifting (the Updated line and the drifting report are printed), `2` when it reports repair required or when the validator did not run (T-1046: `Validator did not run (<cause>) — nothing was checked; the writes above were made.`), `1` only for a refusal or usage error with nothing written.
- Optional --from guard: only transitions tasks whose current status equals <current_status>, skips others with a warning.
- Optional --commit merges "commit: <hash> branch: <name>" into each updated task's TASK_STATUS.md Evidence field.
  - Other evidence text (e.g. QA notes) is preserved.
  - Only a hash-shaped commit declaration is replaced in place: the first `commit:` key followed by 7 to 40 hex characters ending at a word boundary, the grammar the validator's own commit-entry reader uses (one shared definition in `scripts/mavp-operator-lib.js`), together with the optional `branch:` token right after it. Punctuation attached to the old hash or the old branch name (`; QA ok`) survives.
  - A `commit:` key followed by anything else (prose such as `merge of worktree-agent-x (...)`, a single non-hash word such as `pending`, a backticked hash) is not a declaration: that text is kept byte-identical, the new pair is appended after it, and the command prints one line naming the task and saying the existing commit text is not a commit hash, was kept, and the new pair was appended (no replaced line). Evidence with no `commit:` key at all gets the pair appended silently.
  - Known boundary: a prose word that is itself 7 to 40 hex characters directly after the key is still read as a hash, exactly as the validator reads it.
  - `--merge-task` resolves its commit prompt through the same `resolveCommitHash()` but writes its own Evidence line and does not use this replace rule.
  - When that replacement swaps in a different commit, the command prints one line naming the task, the replaced hash and the new hash. Re-running with the same hash, or a longer or shorter form of it, prints no such line.
  - A field holding several commit fragments has only its first rewritten, and the line then also states how many fragments the field holds and that only the first was rewritten. Evidence that needs several commits is written by hand.
  - Keep rule: a replacement that would swap a verified commit is skipped. It applies in the replace path of `--commit` only, when the target status is `qa_passed` or a terminal status (`merged`, `runtime_verified`, `deployed_dev`, `deployed_prod`), the Evidence holds a hash-shaped commit C, and at least one `verified_at:` hash is written in the task's own block (the Evidence text or a `- **ux:**` list item right under it, the text the validator's `evidence_not_on_final_commit` check reads through `getUxEvidenceText()`), a verified hash covers C, and the new hash N is not covered by any verified hash. "Covered" is the validator's own test for `evidence_not_on_final_commit`, one shared definition (`isCommitCoveredByVerified()` in `scripts/mavp-operator-lib.js`): equal to the verified hash, an ancestor of it, or trees differing only in live-state files. In that case C and `verified_at:` stay byte-identical, no commit pair is written for that task, the status is still written, and the command prints one line naming the task, C as kept, N as not written, the verified hash, and the two remedies: note a deploy-commit runner pass by hand as `deploy_verified_at:` (free text the validator does not read), or force the replacement with `--replace-commit`. Every other case behaves as before: no `verified_at:` token, N covered (equal to, or an ancestor of, a verified hash, or differing only in live-state files), a target status below `qa_passed`, a hash git cannot resolve, a shallow clone, git unavailable. In a batch the rule is judged per task. The task's commit key names its own commit, never the commit a deploy applied, so booking `merged` after a deploy with the deploy commit no longer voids a verified record.
  - `--replace-commit` forces the replacement the keep rule would skip (the replaced line prints as today). It is valid only together with `--commit`; without it the command exits 1 with a usage line before any file is read or written.
  - Accepts a hex hash (7-40 chars) or the literal HEAD (auto-resolved to the current repo's short hash).
  - Non-hex/non-HEAD input is rejected before any git call.
  - A format-valid hash not reachable from --branch (default main) prints a non-blocking warning but the write still proceeds.
  - The validator runs once at the end — no transient state warnings.
- Optional --needs-fix-rounds <N> (N must match /^\d+$/, invalid or missing value exits 1 before any file is read or written).
  - Writes the TRUE needs_fix_rounds count into each updated task's Evidence field on any target status.
  - It replaces an existing digit value in place (never appending a second `needs_fix_rounds:` token, which would trip the validator's conflicting_needs_fix_rounds check) or inserts when absent.
  - It looks for that digit value over the whole Evidence field as the validator reads it: the inline value plus every following line, indented sub-bullets included, up to the next top-level bold field bullet or heading. A count kept in a sub-bullet is replaced there, never shadowed by a second token on the inline line.
  - When omitted, needs_fix_rounds: 0 is still auto-stamped only on a merged transition, and only when no digit-valued `needs_fix_rounds:` token exists anywhere in that same Evidence extent (an inline token or a sub-bullet token suppresses it; a digitless mention such as `needs_fix_rounds: N` does not).
  - A count that sits only in a top-level Notes field does not suppress the stamp: the 0 is written to Evidence and one line names the Notes value and the `--needs-fix-rounds` flag that records the true count.
- Reminder: when a run moves a task into `qa_passed`, `merged`, `deployed_dev` or `deployed_prod`, the command prints, after the status lines, every BACKLOG task at a non-terminal status (terminal statuses, `deprecated` and `deferred` are skipped) whose Acceptance criteria contain the moved task's id as a whole id (`T-1` does not match `T-10`). Each is listed with its id, status, title and each criteria sentence that contains the id. The moved task's own `Prod prerequisites` value is printed too when present. Nothing is printed when no task matches. The reminder is read-only and never changes the exit code.
- Merged-evidence refusal: a run that moves a task from outside the merged class (`merged`, `runtime_verified`, `deployed_dev`, `deployed_prod`) into it is refused when the resulting Evidence would fail the validator's merged-evidence check (`merged_missing_commit_field`).
  - The decision is the validator's own function, `evidenceSatisfiesMergedCheck()` in `scripts/mavp-validator.js`, evaluated on the in-memory result before the single file write, so `--commit` in the same run counts.
  - A refusal exits 1 and prints one line per offender naming the task, its verification type, the accepted field(s) in the validator's own wording, and the order to follow: commit the work first, then re-run with `--commit` and that commit's hash. It writes nothing: BACKLOG.md and TASK_STATUS.md stay byte-identical and the validator is not run.
  - In a batch, one offender refuses the whole run and every offender is listed. A task skipped by `--from` keeps its status and is never counted.
  - Not refused: the same move with `--commit`; with no flag when Evidence already holds a `commit:` field or a valid `infra:` field; on an `artifact`-type task, an `artifact:` line (an `artifact:` line does not satisfy any other verification type); a task already inside the merged class, on a further move or on `--needs-fix-rounds` (the validator's exit 2 is reported as before); a task absent from TASK_STATUS.md.
  - Why a refusal and not a commit-creating mode: the command writes the working tree only and never stages or commits, and a merged task with no commit field makes the pre-commit hook block the very commit that would supply the hash.
- Explicit `--commit`/`--needs-fix-rounds` writes persist on a task already at the target status (summary line `Evidence updated, status unchanged (N): ...`).
- A `--from`-skipped task receives no evidence write.
- Reopen refusal (T-1111): a move is refused when the target status is open, the task's current status in BACKLOG.md is closed, and its BACKLOG.md block lies outside the Active Wave section or its TASK_STATUS.md entry lies outside the Active tasks section. A closed status is `merged`, `deployed_dev`, `deployed_prod`, `runtime_verified`, `deferred` or `deprecated`; every other status is open. The current status is read by the first word of the field in lower case, so `Deferred` and `deferred (until wave 3)` are closed, and the refusal line names that word; a sign written against the word with no space between is part of the word. A task reopened in such a place would stay there, where the session brief does not offer it.
  - It exits 1, writes nothing, does not run the validator and prints one line per task: `REFUSED: <id> is <status> and sits under "<heading>" in <file>, outside the active sections; nothing was written. Reopen it with: ./scripts/mavp-operator --rescope-task <id> --status <target>`. Both files are named when both hold the task outside; control and invisible characters in a heading are printed as escapes. `--rescope-task` moves the block and the entry back.
  - In a batch one such task refuses the whole run and every one is listed. A task skipped by `--from` is not counted.
  - A section whose heading holds the word parked counts as active for this rule, as it does for the validator's completed-section check.
  - Not refused: a closed task whose block and entry both still sit in the active sections; a move to a closed status (a merged task under an archived wave to `deployed_dev`, a deferred task to `deprecated`); a task whose current status is open, wherever it sits; a task with no TASK_STATUS.md entry whose block is in the Active Wave.
- The auto-stamp still requires a genuine status transition (T-779).
- The command writes the working tree only and never stages or commits. The edit is durable only after the session commit or a hand commit; before then a hard reset, a checkout of the file or a stash discards or hides it.

### --rename-task

```bash
./scripts/mavp-operator --rename-task T-xxx "New title"
```

- Atomically rename task title in BACKLOG + TASK_STATUS.
- Exit code: `0` after the write when the validator reports healthy or drifting, `2` when it reports repair required or when the validator did not run (T-1046, same line), `1` when the id is not found (nothing written).

### --rescope-task

```bash
./scripts/mavp-operator --rescope-task T-NNN [--status <s>] [--owner <role>] [--title "..."]
```

- Atomically re-scope or un-defer a task.
- Moves its block between BACKLOG.md's Deferred Tasks <-> Active Wave sections (creating Deferred Tasks on demand if absent).
- Applies status/owner/title changes.
- Keeps TASK_STATUS.md's sectioning symmetric in BOTH directions.
  - Ensures a matching Active tasks entry when activating (relocating an existing entry back out of whatever section holds it, or creating one when the task had none).
  - On `--status deferred` relocates an existing Active tasks entry OUT into the same "## Deferred tasks" section the close-session terminal-status sweep uses (created on demand), so a deferred task never lingers in Active tasks.
- Both relocations move the block byte-for-byte — hand-edited Evidence/Notes survive verbatim, no skeleton regeneration, exactly one heading per task.
- Preserves the task ID, fails fast on duplicate/missing ID.
- Merged-evidence refusal: a `--status` in the merged class (`merged`, `runtime_verified`, `deployed_dev`, `deployed_prod`) is refused when the TASK_STATUS.md entry the run would leave behind lacks the field the validator requires for the task's verification type. Without it the task would sit in Active tasks at a merged-class status, the validator would exit 2 with `merged_missing_commit_field`, and the pre-commit hook would block the very commit that supplies the hash. Exit 1, zero writes (both files byte-identical), one line naming the task, its verification type and the accepted field(s), with `--set-status T-NNN <status> --commit <hash>` (after committing the work) as the route. It uses the same decision function as the validator and `--set-status`.
  - An entry the run would CREATE (the task has no TASK_STATUS.md entry) directly at a merged-class status is refused the same way; its route is to run `--rescope-task T-NNN --status <a status outside the merged class>` first to create the entry, then `--set-status` with `--commit`. (The other commands that refuse such a move, `--set-status`, `--update-status`, `--update-task` and `--merge-task`, create no entry and do not refuse a task absent from TASK_STATUS.md.)
  - Not refused: Evidence that already holds the field, an entry already inside the merged class (the repair route the validator's cross-section finding prints), any target outside the class, `--owner` or `--title` alone. For a refused task, use `--set-status` with `--commit`.
- Validator runs once at the end; exit `0` after the write unless the validator reports repair required or did not run (T-1046) (exit `2` for both), see the exit-code note at the top of this file.

### --set-criterion

```bash
./scripts/mavp-operator --set-criterion T-NNN <number> --file <path>
./scripts/mavp-operator --set-criterion T-NNN --append --file <path>
```

- Replaces one numbered criterion of a task's `Acceptance criteria` field in BACKLOG.md, or appends the next one at the end of the field. It writes BACKLOG.md only (TASK_STATUS.md is not touched), regenerates the context bundle and runs the validator once.
- Marker rule: a marker is an opening bracket `(`, digits and a closing bracket `)`, at the start of the field or after whitespace, and followed by whitespace or the end of the field. A field parses only when its markers start at 0 or 1, rise by one and occur once each. A token with no whitespace on one side, such as `f(2)` or `(2).`, is ordinary text.
- A criterion runs from its marker to the next marker, or to the end of the field, so any later paragraph of the field that opens no other field or heading belongs to the last criterion. A preamble before the first marker is never changed.
- `--file` holds the criterion's text without its number. Its lines are trimmed and joined with one space, so the text is written as one line. A replacement changes only the criterion's text: its marker, the whitespace around it and every other character stay. An appended criterion is separated like the one before it (the same line breaks when that marker starts a line, one space otherwise).
- The output is the criterion before and after, then the list of markers with the first words of each. Read that list: it is how the command read the field.
- Refusals, each exit `1` with nothing written:
  - usage: no task id or a malformed one; a number together with `--append`, or neither; a value that is not a number; no `--file` or `--file` without a path; `--file` twice; an unknown option or an extra argument.
  - text file: missing, unreadable or empty (blank lines only counts as empty).
  - task: no heading in BACKLOG.md; a duplicated heading in BACKLOG.md or TASK_STATUS.md; status `merged`, `deployed_dev`, `deployed_prod`, `runtime_verified` or `deprecated` in either file (the list `--apply-decomposition --onto` refuses).
  - field: no `Acceptance criteria` field; no numbered criterion; a marker that occurs twice, a first marker other than 0 or 1, or markers that do not rise by one (the marker is shown with its surrounding words; rewrite the whole field with `--apply-decomposition --onto`); a number that is not among the markers.
  - field cut short: the field ends at the next bold label, bold bullet or heading, and a marker-shaped token sits between that end and the next field the framework writes (such as `Evidence expected` or `Verification type`) or the end of the task block. The line that ended the field is quoted; edit the BACKLOG.md block by hand so that all numbered criteria sit inside the field, then run the command again. Replace and append both refuse, also when that text is a list of its own under a custom label.
  - field cut short at a blank line: a field written as a bullet (`- **Acceptance criteria:**`, the layout `--new-task` writes) also ends at a blank line. Criteria that continue after one, indented or not, are refused the same way by a replacement and by `--append`.
  - text: a marker-shaped token in the new text (write the reference in words, for example "criterion 3"); a text that would start a line reading as the next field or a heading.
- Four cases the command cannot see:
  - A reference to the number after the last criterion, written in marker shape inside the last criterion, reads as one more criterion. With criteria (1) to (3) and "see (4) " inside the third, the field parses as four, a replacement of 3 stops at that reference and `--append` adds (5). The marker list in the output shows it.
  - A (0) written in the preamble of a field that starts at 1 reads as a criterion 0 in the same way.
  - Criteria that continue after a `## ` heading, or after a line that opens with a label the framework writes (such as `**Problem:**` or `- **Type:**`), are not seen: the first ends the task block and the second is read as the next field. The command then works on the criteria before that line, and `--append` can repeat a number.
  - Criteria that continue after a line of the task-heading shape (three `#` characters, a task id and a long dash) inside the task's block are not seen either: that line ends the task block. A replacement is written, and `--append` adds a number that the text below the line already uses.
- Exit code after the write: `0` unless the validator reports repair required or did not run (exit `2` for both), see the exit-code note at the top of this file.
- `--help` through the wrapper prints the wrapper's flag list, which holds this flag's usage line; `node scripts/mavp-operator-set-criterion.js --help` prints the command's own usage.

### --update-status

```bash
./scripts/mavp-operator --update-status T-NNN <status>
```

- Atomically set a single task's status in BACKLOG + TASK_STATUS (single-task predecessor of --set-status).
- Merged-evidence refusal: it writes no Evidence, so a move from outside the merged class (`merged`, `runtime_verified`, `deployed_dev`, `deployed_prod`) into it is refused when the task's existing Evidence lacks the field the validator requires. Exit 1, zero writes, one line naming the task, its verification type and the accepted field(s), with `--set-status T-NNN <status> --commit <hash>` (after committing the work) as the route. It uses the same decision function as the validator and `--set-status`; see `--set-status` for the cases that are not refused.
- Reopen refusal (T-1111): it refuses to reopen a closed task that sits outside the active sections, by the same function and with the same line as `--set-status` (exit 1, zero writes); see that section for the condition and the `--rescope-task` route.
- Exit code: `0` after the write when the validator reports healthy or drifting, `1` when it reports repair required, and `2` when the validator did not run (T-1046; the line `Validator did not run (<cause>) — nothing was checked; the writes above were made.` is printed to stderr).

### --merge-task

```bash
./scripts/mavp-operator --merge-task
```

- Promote a qa_passed task to merged with evidence.
- Merged-evidence refusal: it moves the task to "## Recently completed tasks", which the validator's merged-evidence check does not read, so this refusal is the only check on that path. Answering `none` at the commit prompt with an evidence summary that holds no field the validator requires for the task's verification type is refused before the first write: exit 1, zero writes (both files byte-identical), one line naming the task, its verification type and the accepted field(s), with a re-run of `--merge-task` giving the commit's hash at the commit prompt (after committing the work) as the route. It uses the same decision function as the validator and `--set-status`; for a task that cannot supply the field in that way, use `--set-status T-NNN merged --commit <hash>`.
- Validator did not run (T-1046): the run aborts with exit `1`, as it does for a drifting or repair-required validator, and the abort line names the cause: `Validator did not run (<cause>) — nothing was checked; the writes above were made. ... Merge aborted.` The writes made before the validator are not undone, as before.

### --quick-merge

```bash
./scripts/mavp-operator --quick-merge [--verification-type <artifact|runtime|unit>] [--owner <role>]
```

- Fast-track an XS change directly to merged (title + commit hash).
- Use only for <=2 files, <=10 lines diff, no risk.
- See docs/core/ORCHESTRATION_RULES.md "XS fast lane (quick-merge)" for the enforced thresholds and attested conditions.
- Both flags are batch-wide (apply to every item in one run — run the lane once per grouping for a mixed batch).
- Default unchanged to runtime/developer.
- Refuses the entire run with exit 1 on an invalid value before anything is collected or written.
- Visual/manual verification types are mechanically refused (human review required).
- --owner validates against docs/ARCHITECT_OUTPUT.md's owner_role enumeration minus main_agent (the lane always cites a sub-agent's commit, never the Main Agent's own).
- Validator did not run (T-1046): the task has already been booked merged when the validator runs. The run prints `Validator did not run (<cause>) — nothing was checked; the writes above were made.`, skips the `Created as merged` line and exits `2`; it never prints healthy or drifting for it. The other exit codes are unchanged.

### --sync-status

```bash
./scripts/mavp-operator --sync-status
```

- Sync TASK_STATUS.md Status lines from BACKLOG.md Active Wave.

### --integrate

```bash
./scripts/mavp-operator --integrate <commit|base..tip>... [--task T-NNN]
./scripts/mavp-operator --integrate --branch <name> [--task T-NNN]
```

- Cherry-pick commits into the resolved project root: one or more positional specs (each a commit or a range, landed in the order given) or `--branch <name>`.
  - `--branch <name>` lands every commit in `HEAD..<name>`, oldest first; zero commits ahead exits 0 with the nothing-to-integrate line; it cannot be combined with a positional spec.
  - `--branch <name>` names a local branch (T-1111). The range and every comparison use its full ref `refs/heads/<name>`, so a tag or another ref of the same name is never read. A value is accepted only when that exact ref exists: `<name>~1`, `<name>^` or a name that differs in letter case prints `Error: "<value>" is not a local branch in <root>.`, exits 1 and starts no pick. The positional form resolves its argument as git does.
  - A range `A..B` excludes `A` (git's own meaning); use `first^..tip` to include the first commit.
  - The git operation itself is pinned to that root regardless of the caller's cwd (removes the hand-typed, cwd-dependent cherry-pick class).
  - See docs/core/ORCHESTRATION_RULES.md "Worktree integration — Main Agent".
- Runs guardMutatingRoot() FIRST (T-624/T-670 — refuses and NAMES the primary checkout on a never-a-project root or a linked worktree, never auto-retargets).
- Refuses when a cherry-pick or merge is already in progress in the resolved root.
- Picks with `git cherry-pick -x`, so every landed commit carries one whole-line origin record, `(cherry picked from commit <full-hash>)`, naming the commit it came from (T-899). `--worktree-report` and `--prune-worktrees` read it as the second integration basis (see those sections).
- Leaves three kinds of commit out of the plan in all three forms (branch, range, positional), one printed line each before the count (T-1024, T-1097):
  - already landed — a commit in HEAD's history (the carrier) holds the whole-line origin record that `cherry-pick -x` writes, naming the commit's full hash, **and** has the same author timestamp and the same subject as the commit. Printed as `already landed: <short> <subject> (carried by <short> <subject>)`. A record whose carrier differs in subject or author timestamp is ignored: the commit is picked and a `record ignored:` line names the carrier and says so. The match is the whole line on the full hash, not patch-id (a resolved conflict changes the patch) and not a substring. The same test decides the left-endpoint refusal's recorded-as-a-pick-origin condition;
  - a merge commit that is the automatic merge — exactly two parents and a tree equal to the tree `git merge-tree --write-tree` writes for those parents (exit 0; needs git 2.38 or later); printed as `not picked: <short> <subject> ...`. A merge is never placed in the plan;
  - an empty commit, such as a developer's hold commit (T-1097): exactly one parent and a tree equal to that parent's tree, decided by `isEmptyCommit()` in mavp-operator-lib.js from git objects and never from the message; printed as `not picked: <short> <subject> is an empty commit (one parent, same tree)`. A merge, a root commit, a mode-only change and a submodule change are never empty, and a commit that changes anything is picked whatever its subject says. `git cherry-pick` stops on an empty commit (an equivalence under today's git, not a guarantee), which is why it is left out. When nothing else is left, an empty commit named alone included, the command exits 0 with `<N> commit(s) are empty — nothing to integrate.` A range whose left endpoint is an empty commit is refused like any other left endpoint that is neither an ancestor of HEAD nor a recorded pick origin.
  - When every commit is left out it exits 0 with a nothing-to-integrate line saying what was left out, followed, when a commit was already landed, directly by one line saying that a pick later reverted still counts as landed and that reverting the revert re-lands it, and then one line saying that a commit with the same subject and author time as the commit, plus a record naming it, counts as its pick (T-1047).
  - Limits of the landed test: a pick later reverted still counts as landed; a commit made with another commit's subject and author time and a record naming it counts as its pick; a pick whose subject was edited during conflict resolution is not recognised and is retried; a merge made with non-default options is refused although automatic.
  - Every commit subject this command prints, and every path a refusal names, has each control character (U+0000 to U+001F, U+007F, U+0080 to U+009F) replaced by a visible escape such as `\x0d`, and each line separator, direction-changing or invisible character (U+2028, U+2029, U+200B to U+200F, U+202A to U+202E, U+2060 to U+2064, U+2066 to U+2069, U+FEFF, U+FE00 to U+FE0F and the Unicode tag block U+E0000 to U+E007F) by a visible escape such as `\u202e` (T-1047, `safeText()`).
  - The landed test is one function, `landedStatuses()` in mavp-operator-lib.js; `--integrate` imports it and holds no second copy, and the worktree classification behind `--worktree-report` and `--prune-worktrees` calls the same function (T-1047).
- Before the first pick prints `Integrating N commit(s) into <root>:` (N counts the commits to pick) and one line per commit (short hash and subject); then one `integrated: <short-hash>` line per landed commit, unchanged. A plan with no landed commit, no merge and no empty commit prints exactly as before.
- Refuses before any pick (each names its cause and says no pick was started):
  - a spec or `--branch` value beginning with a dash, before any git call (dash-leading values would be read by git as options);
  - `--branch` together with a positional spec;
  - a single positional naming a local branch more than one commit ahead of HEAD (it would land only the tip) — names `--branch`; one commit ahead proceeds;
  - a range whose left endpoint is neither an ancestor of HEAD nor recorded as a pick origin in HEAD's history — names the `first^..tip` form;
  - an index that differs from HEAD — a `REFUSED:` line naming the staged paths; when the working tree equals HEAD for those paths it says the index alone is stale and names `git reset -q`; no conflict, abort or continue wording;
  - with `--branch` only, a source branch checked out in a linked worktree holding uncommitted or untracked files — names the worktree and the paths, even when nothing is left to pick (zero commits ahead, everything already landed), where it says the files are not on the target; the check runs before every exit that picks nothing (the positional form does not inspect the source worktree);
  - a merge commit in a branch or range plan that is not the automatic merge (its tree differs from the automatic merge, its parents conflict so it was resolved by hand, it has other than two parents, or git cannot check it) and a merge commit named positionally — each names the merge (short hash and subject), the reason and the paths where its tree differs or its parents conflict, lists the plan's non-merge commits for information and says that picking them one by one does not reproduce the branch tip. It offers no ready-to-run command (HEAD does not move);
- When `--task T-NNN` is given and resolves to exactly one task block, it also prints a ready-to-run `--set-status` suggestion — `--task` is optional.
- A pick that fails with no pick left in progress prints git's stderr verbatim and none of the conflict wording below; that wording appears only when a pick is in progress.
- On conflict (a pick left in progress) exits non-zero naming `git cherry-pick --abort`/`--continue` with no auto-abort, and says the origin record is already in the pending message and survives `cherry-pick --continue`, while abort-and-reapply-by-hand loses it (git writes the origin line into the pending message before it stops on a conflict). It also says that after `cherry-pick --continue` the same command is run again: landed commits are skipped as already landed and only the missing ones are picked (the re-run route).
- Residual cases that carry no record and so stay unintegrated in the worktree surfaces: a hand-typed pick without `-x`, abort-and-reapply by hand, an empty resolution (nothing is committed), and picks made before this change. A branch whose merge was left out as automatic, or refused, still holds that merge, so its worktree stays unintegrated even after its other commits have landed (T-1108, see the `--worktree-report` section).
- Writes NO state artifacts itself, so integration and status-booking stay decoupled.

### --archive-merged

```bash
./scripts/mavp-operator --archive-merged
```

- Mid-wave archival: moves merged/deployed task blocks out of BACKLOG.md's Active Wave (and their TASK_STATUS.md Active tasks counterparts) into the same archive destinations --close-session uses, without closing the wave.
- Leaves in-flight tasks untouched.
- --close-session still surfaces these titles in its results table, and --close-wave in wave_summary, once the wave finally closes.
- Validator runs once at the end; exit `0` after the write unless the validator reports repair required or did not run (T-1046) (exit `2` for both), see the exit-code note at the top of this file.

### --park-wave

```bash
./scripts/mavp-operator --park-wave [N] --reason "text" [--until YYYY-MM-DD]
```

- Move ALL of wave N's (default: current wave) task blocks out of BACKLOG.md's Active Wave / TASK_STATUS.md's Active tasks into "## Wave N — Parked" / "## Parked tasks (Wave N)" sections.
  - It carries the wave's trailing non-task sub-heading along with its blocks, so --unpark-wave restores it under its own heading.
- Appends "Wave N — <reason>" to parked_waves.
- --agent then reports 0 active slices for that wave.
- --until additionally arms a wave-keyed rechecks[] entry due on that date (today or later, validated before any write) so the park resurfaces as a due recheck.
- Validator runs once at the end; exit `0` after the write unless the validator reports repair required or did not run (T-1046) (exit `2` for both), see the exit-code note at the top of this file.

### --unpark-wave

```bash
./scripts/mavp-operator --unpark-wave <N>
```

- Inverse of --park-wave: restores wave N's blocks (and its trailing sub-heading) to Active Wave / Active tasks byte-for-byte and removes its parked_waves entry.
- Also auto-acks any --until recheck armed for that wave, printing "acked RC-N (parked-wave reminder)".
- Validator runs once at the end; exit `0` after the write unless the validator reports repair required or did not run (T-1046) (exit `2` for both), see the exit-code note at the top of this file.

### --set-strategy-note

```bash
./scripts/mavp-operator --set-strategy-note "text"
```

- Set wave strategy context note in PROCESS_STATE.json.
- Persists across every --close-session run, cleared only when --close-wave advances the wave.
- Empty string clears.

### --set-wave-goal

```bash
./scripts/mavp-operator --set-wave-goal "text"
```

- Set the wave goal (PROCESS_STATE.json wave_goal) non-interactively.
- The sanctioned setter, since a non-interactive --close-session never prompts for one.
- Empty string clears it.
- A missing argument prints usage and exits 1 before anything is read or written.
- Only wave_goal and last_updated change, PROCESS_STATE.md is regenerated, validator runs once at the end.
- Exit code: `0` after the write when the validator reports healthy or drifting, `2` when it reports repair required or when the validator did not run (T-1046); the missing-argument usage error stays `1`.

### --close-wave

```bash
./scripts/mavp-operator --close-wave [--interactive] [--operator-confirmed "<the operator's exact statement>"] [--carry-over ["<the operator's exact statement>"]] [--next-goal "text"]
```

- The ONLY command that advances the wave counter (--close-session never does).
- Needs the operator's confirmation that the wave's goal is met, by one of two paths chosen by the same mode rule as --close-session, plus a real-terminal requirement for the terminal path.
  - Terminal path (needs a real terminal: stdin must be a terminal): prints the wave goal, summary, suite receipt and git ahead/behind, then the operator must TYPE the wave number (anything else aborts with nothing written), then is asked for the next wave's goal and a `git push` [Y/n].
  - Agent path (otherwise): requires `--operator-confirmed` with a non-empty value, optional `--next-goal`, no prompts and no push. The statement is a recorded claim: the command cannot verify that the operator made it, only that it is non-empty and where it was written.
  - The terminal path needs a real terminal. `--interactive` while stdin is not a terminal (piped or redirected input) is refused: exit 1, a message naming the two sanctioned routes (run `--close-wave` yourself at a terminal, or use the agent path with `--operator-confirmed`), and PROCESS_STATE.json, BACKLOG.md, TASK_STATUS.md and git HEAD untouched. The decision is the exported pure function `decideConfirmationPath()`.
  - Test-suite override: setting `MAVERICKS_TEST_ALLOW_PIPED_TERMINAL=1` lets piped input take the terminal path. It exists for the test suite only, never for operator use. It is recorded: the command prints one line saying the override is in effect, and the confirmation label in the trailers (`Operator-Confirmed`, `Carry-Over-Confirmed`) and in the EXECUTION_LOG line reads `piped input under test override` instead of `typed at terminal`. A terminal check does not prove a person is present (a process can allocate a pseudo-terminal and an agent can set an environment variable); the check closes the piped route, and the distinct label keeps an override run visible in the record.
- Four refusals, all exit 1 with PROCESS_STATE.json, BACKLOG.md and TASK_STATUS.md untouched, both paths except where noted:
  - (a) agent path without `--operator-confirmed` or with an empty value — `--close-wave needs operator confirmation.` followed by the terminal instruction and the agent instruction (full text in docs/core/TASK_LIFECYCLE.md);
  - (b) any entry left in TASK_STATUS.md's Active tasks section. Every entry is listed as `T-NNN still <status>`, and the guidance then splits the ids into two groups. Entries the `--close-session` sweep moves (the merged class `merged`, `runtime_verified`, `deployed_dev`, `deployed_prod`, plus `deferred` and `deprecated`) are sent to `--close-session`, then re-run `--close-wave`. Unfinished entries it never moves (`planned`, `in_progress`, `dev_done`, `qa_passed` and every other in-flight status) are told to finish them, or to run `--rescope-task T-NNN --status deferred` for each; the deferral replaces the task's status and takes the entry out of Active tasks, so `--close-session` is not needed for it. Both confirmation paths print the same guidance;
  - (c) `wave_goal` is null and the wave is not in `parked_waves` — record one with --set-wave-goal first;
  - (d) validator exit 2, or the validator did not run (T-1046): the refusal line reads `--close-wave refused — the validator did not run (<cause>), so nothing was checked; nothing was changed.` and names `--validate`.
  - Refusal (b) also names `--carry-over` as the third way out and states its precondition: the operator's own statement that the unfinished entries move to the next wave as they are, and no finished entry left in Active tasks.
- Opt-in `--carry-over` (without it every behaviour and refusal above is unchanged): the unfinished entries left in Active tasks (`planned`, `qa_passed` and the in-flight statuses) move into the next wave intact instead of refusing (b).
  - Agent path: its value is the operator's verbatim statement that the unfinished tasks move to the next wave — required and non-empty, checked right after refusal (a) (so `--carry-over` without `--operator-confirmed` gets refusal (a) first), and recorded in its own trailer. Terminal path: the unfinished tasks are listed before the prompt, the prompt names their count, and the typed wave number is the single confirmation.
  - Still refused with everything byte-identical: an Active entry at a merged-class status, `deferred` or `deprecated` (sweep it with `--close-session` first), an entry at an unrecognised status (fail-closed), a carried id with no block in BACKLOG.md's Active Wave section, and refusals (c) and (d).
  - The carried BACKLOG.md blocks move byte-for-byte, in their original order, under the fresh `## Active Wave` heading; everything else in the old section, including any non-task sub-heading, stays under the archived heading. TASK_STATUS.md is not touched, so the entries stay in Active tasks.
  - The carried ids with their statuses go into `wave_summary` (a trailing `Carried over to wave N+1: K task(s) — T-001 (planned), ...` sentence), into the trailers `Carry-Over-Confirmed: <the statement, or "typed at terminal">` and `Carried-Over: T-001 (planned), ...`, and into the printed EXECUTION_LOG line (` — carry-over-confirmed: "..." — carried over: ...` before `close commit`). Both statements pass through the same one-line normaliser, so a line break in either cannot forge a second trailer.
  - With the flag and nothing unfinished the wave closes as a plain close: no `Carry-Over-Confirmed` or `Carried-Over` trailer.
- On success it archives the Active Wave heading, increments `wave`, resets `wave_session` to 1, clears `wave_goal` and the strategy note, resets `wave_status` to `planning`, writes `wave_summary`.
- It commits (`git add -u`, tracked files only) as `chore: close wave N` with the trailers `Operator-Confirmed: <the statement, or "typed at terminal">` and `Wave-Goal: <the goal, or "parked — <reason>">`. When the closing wave is in `parked_waves`, `Wave-Goal:` is always `parked — <reason>` — the confirmation closes a parked wave and does not claim its goal was met — and a non-empty `wave_goal` is kept in a separate `Parked-Goal: <the goal>` trailer. On a parked wave the terminal path prints the parked reason first, shows the goal as `recorded goal (not confirmed as met)`, and its prompt asks to confirm closing the parked wave, not that its goal is met.
- It then prints the ready-to-paste EXECUTION_LOG line `wave close: W<N> → W<N+1> — goal: "..." — operator-confirmed: "..." — close commit <hash>` (a bare hash — never the `commit:` key form, which the validator would read as evidence; for a parked wave with a goal set, `goal:` shows the parked reason and ` — recorded goal, not confirmed as met: "<goal>"` follows it).
- On the agent path it also prints a `git push` reminder.
- It never pushes on its own (see the **Wave advance confirmation** convention in CLAUDE.md).

### --validate

```bash
./scripts/mavp-operator --validate
```

- Run the validator via the operator wrapper (equivalent to node scripts/mavp-validator.js "$(pwd)").

### --check-archive

```bash
./scripts/mavp-operator --check-archive (--range A..B | --staged)
```

- Read-only nothing-lost check for the archive-not-delete convention (.claude/rules/docs.md).
- Every non-empty trimmed line a commit removes from a layer-0/1 doc (perimeter at the parent: CLAUDE.md, its @ imports, .claude/rules/, module context_docs) must either:
  - reappear verbatim in a perimeter doc or in a docs/archive/ file that same commit added or modified (the archive copy may be blockquoted — leading `>` markers, nested too, are ignored on the archive side only; the text after them must be verbatim and a source line that is itself a blockquote keeps its marker), or
  - be amended in place (an added perimeter line keeps >=80% of its words in order, or all but one, or a same-file rewrite of a line whose key — its bold item lead or first table cell — occurs once at the parent and once at the child, counted in `keyed-amendments`; archive copies never count).
- In adopter trees (no `scripts/mavp-operator-lib.js`) installer-managed, framework-managed files are skipped from the perimeter and named on one summary line.
- --range walks first-parent commits, --staged judges the index (for a project's pre-commit.local).
- Prints a summary (commits scanned, perimeter files, removed lines, found-in-working, found-in-archive, amended-in-place, missing).
- Exit 0 nothing missing, 1 missing lines named, 2 usage or git error or a shallow clone in --range mode.

### --check-sync

```bash
./scripts/mavp-operator --check-sync
```

- Compare agent/skill files in known projects against mavericks source. An agent spec is compared with the project's declared tool grants (`.claude/project-agent-tools.json`) applied: a spec that differs from source only by those grants reports no drift, a declared grant missing from the installed spec is reported with a `run --update` fix, and any other difference reports `content differs`. See `docs/core/BOOTSTRAP_GUIDE.md` — "Project tool grants".
- Exit code: `--check-sync` exits 1 when the grant file has a refused problem (the problem the installer would refuse the run for), which is reported as drift of `.claude/project-agent-tools.json`; every other kind of drift keeps exit 0.
- Adopter-run behaviour (T-894): an adopter wrapper exports `MAVERICKS_PROJECT_ROOT` as the adopter project root, so the script treats that variable as the framework root only when it names a framework source tree (a root holding `scripts/mavp-operator-lib.js`). Otherwise the framework is the checkout the script lives in, the header names that checkout, and the adopter project is checked too, listed first, followed by any projects named in `MAVERICKS_PROJECTS` or the projects list. With `MAVERICKS_PROJECT_ROOT` naming a framework source tree, or unset, the header and the project list are as before.
- CLAUDE.md duplicate advisory (T-894): for each checked project that has a `CLAUDE.md` and is not itself a framework source tree, one summary line gives the `CLAUDE.md` size, its always-loaded size, and the characters removable now and after update, followed by one line per framework file naming its path, a state and the `CLAUDE.md` line ranges; a project with nothing to report gets a no-duplicates line, and a skipped project gets a skip line. `findClaudeMdOnDemandDuplicates()` in `mavp-operator-lib.js` computes it, with two tiers:
  - `verbatim`: a `CLAUDE.md` line of at least 40 trimmed characters that equals a line of a framework rule, skill or agent file. Floor: 40 characters.
  - `command`: a fenced `./scripts/mavp-operator --flag ...` line of at least 120 trimmed characters whose flag has a `### --flag` heading in the framework's `docs/core/OPERATOR_COMMANDS.md`. Floor: 120 characters.
  - Each character count is the raw line length plus one.
- Three states: `in_project` (the project's own copy of that framework file already holds the line, removable now), `framework_doc` (a command line whose contract is in the framework's command reference, removable now) and `after_update` (only the framework copy holds the line, removable once `mavp-install.js --update` delivers that file).
- No project text is printed: the advisory shows line numbers, character counts and framework file paths only, so text in a project-authored line or in a flagged line's comment never reaches the output. Nothing is edited: it is advisory, never changes the exit code (0) or the final in-sync or drift summary. The closing line points at `--check-archive`, which counts a removed `CLAUDE.md` line as missing unless that line is archived verbatim under `docs/archive/` in the same commit.
- Example: `./scripts/mavp-operator --check-sync` prints, for a project `my-app`, a line such as `CLAUDE.md: 2400 chars (3100 always loaded); removable now 300 chars, after update 120 chars` and then `.claude/rules/example-rule.md — in_project — CLAUDE.md lines 12-14, 30`.

### --worktree-report

```bash
./scripts/mavp-operator --worktree-report [--main-ref <ref>] [--mtime-threshold <ms>] [--json]
```

- Read-only: classify every sub-agent git worktree into dirty / unintegrated / clean-and-integrated via PATCH-EQUIVALENCE (`git cherry`) or a recorded pick origin, never raw reachability.
  - This project integrates by cherry-pick, so a worktree tip is unreachable from main by construction even once fully integrated.
  - Two bases make a clean worktree integrated (T-899): `patch-equivalence` (every non-empty commit ahead of main has a patch-equivalent commit in main; also the no-commits-ahead case), or `recorded-pick` (every non-empty commit ahead with no patch equivalent is landed on main by the landed test: a commit reachable from main holds a whole-line `(cherry picked from commit <full-hash>)` record, written by `--integrate`, naming the full hash, **and** has the same author timestamp and the same subject as that commit, T-1047). The second basis covers a pick whose diff changed on the way in, a resolved conflict or a clean pick onto drifted context, which `git cherry` can no longer match. Every such commit must pass the test; a record on a commit with another subject or another author timestamp does not count, so an unrelated commit whose message carries such a line cannot make another worktree integrated. The test is the one `--integrate` uses to leave a commit out of its plan (`landedStatuses()`), and its limits are stated in the `--integrate` section (a commit made with the same subject and author time plus a record naming the commit still counts as its pick). The dirty check and the unknown fallback keep precedence, and the mtime window still gates prunable.
  - Each entry prints a `via=` token (`patch-equivalence`, `recorded-pick` or `none`); `--json` entries gain the additive `integratedVia` field with the same values (`null` for none). `patchStatus` keeps its meaning.
  - An empty commit (one parent, that parent's tree; `isEmptyCommit()`, the definition `--integrate` uses) is not work (T-1097): it counts for neither basis nor `patchStatus`, so a branch holding only empty commits ahead of main is clean-and-integrated.
  - With a merge commit ahead of main a clean worktree that would otherwise be integrated reads unintegrated (T-1108), so such a branch stays unintegrated: `git cherry` never lists a merge (an equivalence under today's git, observed on git 2.54.0, not a guarantee), and a change the merge carries of its own would be lost by a prune. The rule holds also for a merge that changes nothing of its own, an automatic merge of main included: telling one apart takes a trial merge (`git merge-tree --write-tree`), which writes git objects while this report is read-only, and the developer role allows a worktree no plain merge. Such an entry reads `via=none` (`integratedVia` `null`) and is never prunable; `patch` keeps reporting what `git cherry` said, and empty commits are discounted whether or not a merge is ahead. The entry line ends with `merge-ahead=<hash>`, a 12-digit prefix of the hash of one such merge (the first git lists), after `held-for` when both are there, and the `--json` entry carries the additive `mergeAhead` field, `{"commit": "<full hash>"}` or `null`; no commit subject is printed. The question (`git rev-list --min-parents=2`) is asked once per worktree and only when the worktree would otherwise read clean-and-integrated; a failed answer, or output that is not exactly one hash, counts as a merge (`merge-ahead=unreadable`, `{"commit": null}`). The worktree is released in three ways: main comes to hold the merge commit itself; the branch (or detached HEAD) no longer holds it; or the operator removes the worktree and its branch by hand once the merge's change is on main as an ordinary commit. While the merge is ahead of main the framework never removes the worktree. To see what a two-parent merge holds beyond the automatic merge of its parents, a person can read `git show --remerge-diff <hash>` (never parsed by the framework): it shows no diff for an automatic merge.
  - Stay unintegrated: a hand-typed pick without `-x`, abort-and-reapply by hand, an empty resolution, picks made before `--integrate` recorded the origin, and a pick whose subject was edited while resolving a conflict.
  - Limit, branch moved back (T-1108): a branch moved back so that no commit is ahead of main reads clean-and-integrated, although the commits it left are reachable only through the reflog (the branch's and the worktree HEAD's), which a removal deletes.
- What is listed (T-1109): only a sub-agent worktree, that is a linked worktree whose real path lies inside `.claude/worktrees` of the project root and whose branch is not the main branch (`isAgentWorktree()` in mavp-operator-lib.js, one rule for this report, `--prune-worktrees` and the `--close-session` hygiene advisory; the recent-work list of `--close-session` and `--handoff` covers every linked worktree instead). The primary checkout, a bare record, the root itself, the worktree of the main branch and a linked worktree anywhere else are never listed or counted. Branch names are compared without letter case, because on a file system that ignores case a worktree on `Main` is on the branch main.
  - Not-listed line: when `git worktree list` holds other worktrees than those, the root's own and a bare one left out, one line after the hygiene line gives their count: `<N> other worktree(s) not listed: outside .claude/worktrees of this root, or on the main branch; never removed by this command.` There is no such line at a zero count, and `--json` does not carry it.
  - `--main-ref <ref>` takes a local branch name (default `main`). The name is accepted only when `refs/heads/<name>` exists as exactly that ref (`resolveMainBranch()`). A tag, a remote-tracking name such as `origin/main`, `HEAD`, a commit hash, a full ref or any other expression is refused before anything is classified, and so is an empty or missing value: exit 1, nothing on stdout, and stderr names the value and the ref that was looked for.
  - Both sides of every comparison are full refs, `refs/heads/<main>` and `refs/heads/<branch>`. Git resolves a short name to a file in the git directory, then to `refs/<name>`, then to a tag, before it looks at a branch, so a stray ref named main would otherwise hide unlanded work. A main branch that is a symbolic ref stands for the local branch it leads to, through a chain of symbolic refs too (observed on git 2.54.0); one that leads outside `refs/heads/`, for example to `refs/remotes/origin/main`, is refused like a missing branch.
  - Nested worktree: a worktree whose directory holds the project root or another worktree is never prunable, because removing it would delete the inner one with it: `.claude/worktrees` is ignored, so git does not see a worktree nested there, dirty or locked. Its line ends with `nested-worktree=<path>`, its `--json` entry carries the additive `nestedWorktree` field (a path or `null`), and it is released once the inner worktree is gone from `git worktree list`.
  - Untracked files make a worktree dirty whatever `status.showUntrackedFiles` says. So does a paused rebase or an autostash (`rebase-merge`, `rebase-apply` or `MERGE_AUTOSTASH` in the worktree's own git directory): the tree can look clean while the uncommitted edits are held only there.
  - The branch main is never the branch of a listed worktree, also when `--main-ref` names another branch, and neither is the branch a symbolic main leads to. When git cannot say where main leads, no worktree on a branch is listed.
  - Limits: a project root that is not the top level of its checkout lists nothing; a worktree a person starts inside `.claude/worktrees` is treated as an agent worktree, and when `.claude/worktrees` is a symlink so is every worktree in its target; `--main-ref` naming the wrong local branch compares against that branch, so work landed only there reads as integrated and a main branch with another name than main is not protected; before git 2.36 `git worktree list` is read by lines, so a line break in a directory name can still be misread there.
- The hold rule (T-1097): a worktree with an empty commit ahead of main whose whole subject is `mavp-hold: T-NNN`, naming a task found in BACKLOG.md in the project root with a status other than merged, deployed_dev, deployed_prod, runtime_verified, deferred or deprecated, is held for that task and is never prunable, whatever `--mtime-threshold` says. A task absent from BACKLOG.md, or no BACKLOG.md, releases the hold. An ambiguous task withholds: a heading that occurs more than once (status `duplicate heading`), a block with no Status value (`no status`), or (T-1109) a heading that names the task but is not in the form the lookup reads, for example with a hyphen in place of the em dash, also beside a heading that is read (`heading not recognised`; the block is not read, so its status does not matter, and the way out is to correct the heading). The entry line ends with a `held-for=T-NNN` token and the `--json` entry carries the additive `heldFor` field, `{"taskId", "status", "reason"}` or `null`. A hold that cannot be read also withholds: a failed lookup, a record that does not parse, or a BACKLOG.md that exists and cannot be read while a hold commit is there gives `heldFor` `{"taskId": null, "status": "hold could not be read", "reason": "git"}` (`"backlog"` for BACKLOG.md) and the token `held-for=unreadable`. The lookup passes `--no-show-signature`, so `log.showSignature` does not disturb it. A subject is author-controlled text: it can only withhold pruning, and a subject alone never makes a worktree integrated. The harness keeping a worktree whose branch has a commit of its own is an equivalence under today's harness, not a guarantee: one run on harness 2.1.358, `docs/audits/2026-12-worktree-lifetime-probe.md` (an internal measurement record not included in the public distribution).
  - Hold reason (T-1112): `reason` is `null` when the hold rests on a Status value read from the task's block. Otherwise it is one of five values (`HOLD_REASONS` in mavp-operator-lib.js): `duplicate-heading`, `no-status` or `heading-not-recognised`, with the task id set, when the block could not be read; `git`, when the log call failed or a record did not parse, or `backlog`, when BACKLOG.md exists and cannot be read, both with a null task id. The entry line shows it as `hold-reason=<value>` directly after `held-for`; a hold without a reason has no such token. The recent-work list of `--close-session` and `--handoff` puts `(git)` or `(BACKLOG.md)` after a hold that could not be read.
  - No commit (T-1112): a worktree on a branch with no commit (its `git worktree list` record has a HEAD of all zeros) is not asked for a hold, so `heldFor` is `null`. It is never prunable: without changes it reads unintegrated, with them dirty. A worktree whose branch ref was lost shows the same HEAD and is treated the same way, also when a tag named like that ref makes the comparison say integrated.
- A git operation in progress (T-1112): a worktree whose own git directory holds the state of an unfinished operation is never prunable, whatever `git status` says and whatever `--mtime-threshold` says. The state files (`readGitOperation()`): `rebase-merge` or `rebase-apply` (`rebase`), `rebase-apply/applying` (`am`), `MERGE_HEAD` or `MERGE_AUTOSTASH` (`merge`), `CHERRY_PICK_HEAD` (`cherry-pick`), `REVERT_HEAD` (`revert`), `sequencer/todo` between the picks of a series (`cherry-pick` or `revert`) and `BISECT_LOG` (`bisect`). Git is asked by name for `MERGE_AUTOSTASH`, `CHERRY_PICK_HEAD` and `REVERT_HEAD`, because a repository with the reftable format keeps no file for them. The first found is named. The token `git-operation=<name>` is the last one of the entry line, so a line that has it ends with it, and the `--json` entry carries the additive `gitOperation` field (a name or `null`). `unreadable` stands for a git directory that could not be named or read, or a ref git could not answer about. The classification does not change: a paused rebase stays dirty. The worktree is released when the operation is finished or ended (for a bisect, `git bisect reset`).
- `--json` output (T-1112): every control, direction-changing or invisible character that the text output prints as a visible escape is written, in every string of the document, as a JSON escape (a backslash, `u` and four hex digits; two such escapes for a character above U+FFFF). A parser reads the same values as before. The one function is `toSafeJson()`, with the character class of `safeText()`.
- Shared classifyWorktrees()/formatWorktreeHygieneAdvisory() in mavp-operator-lib.js also feeds the --close-session advisory and --prune-worktrees, so all three surfaces agree.
- When at least one worktree is genuinely prunable, both this report and the --close-session advisory (both modes) append a second, propose-only line naming the ready-to-run DRY-RUN prune command (`formatWorktreePruneSuggestion()` — never suggests `--yes`), so the operator no longer has to recall `--prune-worktrees` unprompted. The line attributes clean-and-integrated worktrees it does not count to what holds them: the mtime safety window, an unfinished task, a task block that could not be read (T-1112), a hold that could not be read (T-1097, with how many failed on git and on BACKLOG.md), another worktree inside (T-1109), or a git operation in progress (T-1112).

### --prune-worktrees

```bash
./scripts/mavp-operator --prune-worktrees [--yes] [--main-ref <ref>] [--mtime-threshold <ms>]
```

- Remove ONLY clean-and-integrated worktrees (same classification as --worktree-report), on either basis: patch-equivalence or a recorded pick origin (T-899) that passes the landed test, a whole-line record on a main commit with the same author timestamp and subject (T-1047, see the `--worktree-report` section). A worktree whose only evidence is a record on an unrelated commit stays unintegrated and is not listed, not even in the dry run.
- Additionally gated on an mtime safety window (default 1h) so a just-spawned live agent's still-clean worktree is never removed.
- Never removes a worktree held for an unfinished task (T-1097): an empty `mavp-hold: T-NNN` commit whose task BACKLOG.md in the project root shows outside merged, deployed_dev, deployed_prod, runtime_verified, deferred and deprecated. Such a worktree has no line in the dry run and `--yes` leaves it, whatever `--mtime-threshold` says; a hold that cannot be read does the same. The dry run, and a run that lists no worktree, also print how many are held, on three count lines, each only when its number is not zero: held for an unfinished task (holds with no reason), held because the task's block in BACKLOG.md could not be read (pointing at the `hold-reason` token), and held because the hold could not be read, with how many failed on git and how many on BACKLOG.md. A worktree on a branch with no commit is not held (T-1112). The token, the `heldFor` field and the full rule are in the `--worktree-report` section; the task status is read from BACKLOG.md in the project root, and a subject alone never makes a worktree integrated.
- Never removes a worktree whose branch has a merge commit ahead of main, or one git could not answer that about (T-1108): it has no line in the dry run and survives `--yes`, directory and branch, whatever `--mtime-threshold` says. The rule, the `merge-ahead=` token and the three ways the worktree is released are in the `--worktree-report` section.
- Never removes a worktree with an unfinished rebase, am, merge, cherry-pick, revert or bisect (T-1112), also one that `git status` calls clean, whose state git's own removal would delete with it. The dry run, and a run that lists no worktree, say how many are kept for that; the number counts every worktree with a `git-operation=` token in the report, a dirty one too. The state files and the `git-operation=` token are in the `--worktree-report` section.
- Lists and removes only sub-agent worktrees (T-1109): a linked worktree whose real path lies inside `.claude/worktrees` of the project root and whose branch is not the main branch. Any other worktree is left alone in every layout, and when there is one the not-listed line follows the hygiene line. The rule, the line, the values `--main-ref` accepts and refuses, and the limits are in the `--worktree-report` section. The limits in short: a project root that is not the top level of its checkout lists nothing; a worktree a person starts inside `.claude/worktrees` is treated as an agent worktree; when `.claude/worktrees` is a symlink, every worktree in its target counts as an agent worktree; `--main-ref` naming the wrong local branch judges the worktrees against that branch, while the branch main itself, or the one a symbolic main leads to, stays protected. Two kinds of work are not seen and go with the worktree: an independent clone inside an ignored folder, of which only the folder is named on the `ignored:` line, and edits hidden with `git update-index --assume-unchanged`, which `git status` does not report. A worktree this command leaves out is removed by hand (`git worktree remove`, then `git branch -d`).
- Never removes a worktree with another worktree inside its directory (T-1109), for example one a sub-agent created in its own `.claude/worktrees`: that directory is ignored, so git would delete the inner worktree together with the outer one, uncommitted files, lock and all. The dry run does not offer the outer one, and `--worktree-report` names the inner one as `nested-worktree=<path>`. Remove the inner worktree first, by this command or by hand; the outer one goes in the next run.
- Refused from a linked worktree (T-1109), in the dry run and with `--yes`: `guardMutatingRoot()` refuses when the project root is a linked worktree, or when the caller stands in one and targets the primary checkout, whatever letter case the path is given in on a file system that ignores it, because the task holds are read from BACKLOG.md in the root and a linked worktree's copy is stale or absent. It exits 1, prints the REFUSED line and names the primary checkout to run it from. The other never-a-project roots are refused too. `MAVERICKS_ALLOW_NEVER_PROJECT_ROOT=1` overrides the refusal; the rule above still holds then, so a run in an agent worktree lists nothing. `--help` is never refused.
  - A bare repository is exempt, since it has no primary checkout to name. A project kept in a linked worktree of a bare repository runs the command from that worktree as before: it removes the integrated agent worktrees inside that worktree's own `.claude/worktrees`, and never the project worktree or the main branch.
- The function that deletes (`removeWorktree()`) checks again (T-1109): for each worktree it re-reads `git worktree list` and removes nothing unless a record for the path exists, the record passes the rule above, its branch and HEAD are the classified ones, no other worktree lies inside it, and no git operation is unfinished in it (T-1112). Untracked files stop the removal whatever `status.showUntrackedFiles` says. The branch goes only when it still points at the classified commit and no other worktree has it checked out; otherwise it is kept, and the removal line says why. A refusal prints a line with the path and the reason and makes the run exit 1; the other worktrees are still processed. The checks narrow the time between classification and removal and do not close it: a commit made in that moment survives on its branch, while one on a detached HEAD, or a file in an ignored path, does not. So the zero-live-sub-agents rule below stays.
- Defaults to dry-run (prints what would be removed) — pass --yes to actually delete the worktree + its branch. The dry run and each removal line name the path, the branch and the branch tip's short hash (`tip <hash>`); after a real removal one line says a removed branch comes back with `git branch <name> <tip>` (T-1047).
- Ignored files go with the worktree: git's own removal does not count them, so whatever an agent left in ignored paths (review frames, local settings, build output) is deleted by a removal. Under a worktree's line, the dry run and the real run (before the removal line) print `ignored: <N> entries deleted with the worktree: <name>, <name>, ...`, the names as `git status --ignored` reports them (an ignored directory as one entry with a trailing slash, control characters shown as escapes), up to five names and then `, and <M> more` (T-1069). A worktree with no ignored entry prints no such line. Report only: the line adds no refusal and changes neither classification nor the mtime window.
- The classification hands git both sides as full refs, the branch as `refs/heads/<branch>` (T-1047) and the main branch as `refs/heads/<main>` (T-1109), never a bare short name: git resolves a tag of the same name before a branch, and a tag at the wrong commit on either side would otherwise hide the branch's unlanded commits and make the worktree read as integrated. The branch is deleted with `git update-ref -d refs/heads/<branch> <classified commit>`, which refuses a branch that moved (T-1109).
- Run the real (--yes) prune only with zero live sub-agents, since this is a repository-global exclusive-resource operation.
- Integrated does not mean the task is finished: the real prune still runs only with zero live sub-agents and no task awaiting a fix round.

### --install

```bash
./scripts/mavp-operator --install <target-dir> [--yes]
```

- Bootstrap Mavericks into a target project (operator wrapper for node scripts/mavp-install.js).
- Non-TTY runs (e.g. agent Bash) auto-proceed creating missing files without prompting; `--yes`/`-y` does the same at a real TTY.
- `--strip` is unaffected and always refuses non-interactively since it's destructive.

### --strip

```bash
./scripts/mavp-operator --strip <target-dir> [--keep-artifacts]
```

- Remove Mavericks files from a project (pre-publish cleanup).
- Prints a git-recoverability manifest before any prompt, then two-stage confirm.
  - Plumbing [y/N].
  - State artifacts (BACKLOG/TASK_STATUS/PROCESS_STATE/EXECUTION_LOG/SKILL_PROPOSALS) require typing "delete" if any state path is git-irrecoverable.
- --keep-artifacts skips the state group.
- Requires an interactive TTY.

### --apply-decomposition

```bash
./scripts/mavp-operator --apply-decomposition [FILE] [--repo <name>] [--onto LIST]
```

- Apply architect decomposition block to BACKLOG + TASK_STATUS.
- Without `--onto`, registers every task of the block under the next ids, stamped `Origin: architect`.
- The block is read with LF or CRLF line endings, or a mix of the two.
- Already registered (T-1110): a task the run would register as new (every task without `--onto`, each `new` entry with it) refuses the whole run before any write when it exists already, in both paths: exit 1, one stderr line per such task, then the batch-refused (or `--onto` refused) line, with BACKLOG.md, TASK_STATUS.md, PROCESS_STATE.json, the context bundles and the input file left untouched.
  - Registered ref: the `ref:` value is a task id that has a heading in BACKLOG.md or TASK_STATUS.md (compared by number, so `T-5` is `T-005`). The line is `apply-decomposition: task "<title>" — ref T-NNN is already registered as "<registered title>"`, followed once by `apply-decomposition: --onto changes a registered task; a task that is meant as new needs its ref line removed or written as a placeholder (T-new-<digits>)`.
  - Registered title: the title equals (trim, whitespace-collapse, case-insensitive, spacing around commas ignored) that of a task in the Active Wave section of BACKLOG.md whose status is open, which is every status but `merged`, `deployed_dev`, `deployed_prod`, `runtime_verified`, `deferred` and `deprecated`. A placeholder in a title of the block (`T-new-<digits>`, see "Placeholders" below) stands for any task id in this comparison, because the id it becomes is new on every run; every other character, a literal task id included, is compared as written. So `Retire T-new-1 writers` is refused when an open task is titled `Retire T-005 writers`, while `Retire T-004 writers` is not. Tasks the same run re-scopes are left out of the comparison, and a task refused for its ref gets no second line. The line is `apply-decomposition: task "<title>" — the title is that of open task T-NNN (<status>) "<registered title>"; --onto changes that task, and a task that is meant as new needs a title of its own`.
- Repo (T-1083): every task the run registers or re-scopes needs one. It is resolved in this order: a non-empty `repo:` value of the task in the block, else the batch `--repo <name>` value, else the only entry of `docs/REPO_MAP.md` when that file names exactly one. An empty value counts as absent, and so does a bracket-wrapped template placeholder such as `[repo-name]`, in the block, in `--repo` and as the id of the only map entry. As in the validator, the brackets are judged on the value as a whole: `[a], [b]` is a placeholder, `[a], name` is not. One name is written as `- **Repo:**`, several comma-separated names as `- **Repos:**`.
  - When the map default is used, one stdout line names it, its source and the tasks it applies to: `apply-decomposition: Repo "<id>" taken from docs/REPO_MAP.md (its only entry) for <N> task(s): "<title>", "<title>"`.
  - A task that resolves to no repo (no map file, or a map with no entry or several) refuses the whole run before any write, in both the plain path and the `--onto` path: exit 1, one stderr line per such task, `apply-decomposition: task "<title>" — no repo; give one with a "repo:" key in the block, --repo <name> for the whole batch, or a docs/REPO_MAP.md with exactly one entry`, then the batch-refused (or `--onto` refused) line. BACKLOG.md, TASK_STATUS.md, PROCESS_STATE.json and the context bundles are left untouched.
- `depends_on` resolution (T-1022): the value is split on commas and a block title is matched over a run of consecutive fragments, the longest run first, so a title that holds a comma resolves inside a list and ids and titles may be mixed on one line. Matching is same-block only (trim, whitespace-collapse, case-insensitive, spacing around commas ignored). An entry that is neither the id of another task nor the title of exactly one other task of the block (no match, a title shared by two tasks, the task itself — named by its title, by its own placeholder or by the id it receives, under `--onto` its existing id —, or a list that can be read two ways with different results) refuses the whole run before any write, in both the plain path and the `--onto` path: exit 1, one stderr line per offending entry naming the task, the text and the four accepted forms (a task id, the exact title of another task in this block, a placeholder bound by a task of this block, or an em-dash), and BACKLOG.md, TASK_STATUS.md, PROCESS_STATE.json and the context bundles are left untouched. Nothing is written verbatim any more.
- Placeholders (T-1101): a task may carry `ref: T-new-<digits>`, a stand-in for the id it does not have yet. A placeholder is a whole token (no ASCII letter or digit on either side, so `T-new-1` is not matched inside `T-new-12`), bound by the `ref:` key, never by position. Once ids are assigned, and before `depends_on` is resolved, every placeholder in every field value becomes the id of the task that binds it, in the plain path and under `--onto` (where an existing id is bound like a new one). A task merely titled with the placeholder text does not bind it. A `ref:` that is already a task id binds nothing: it is ignored on a task that `--onto` maps to an existing id and when no file has a heading for the id, and it refuses a new registration otherwise (see "Already registered" above). An empty `ref:` is ignored.
  - A FILE that holds placeholders is rewritten in place after the state files are written: the same replacements over the whole file, prose included, every other byte unchanged. Stdout carries one line per ref, `apply-decomposition: T-new-1 -> T-005 "<title>"`. Text read from stdin is not rewritten, and one line says so.
  - Refused before any write, in both paths, exit 1, one stderr line naming the token, then the batch-refused (or `--onto` refused) line, with BACKLOG.md, TASK_STATUS.md, PROCESS_STATE.json, the context bundles and the input file left untouched: a placeholder anywhere in the input that no task of the block binds (a task skipped for a missing required field binds nothing); two tasks with the same ref; a `ref:` value that is neither a placeholder nor a task id; an input file that holds placeholders and cannot be written.
- `--onto LIST` applies the block to already-registered tasks. LIST has exactly one comma-separated entry per task in the block, in block order; each entry is an existing task id (`T-NNN`, re-scoped in place) or the literal `new` (registered under the next id, as without `--onto`).
  - A re-scoped task keeps its heading position, Status, Notes and Evidence; its Origin is stamped `architect`. Both headings take the block's title, Owner role and Verification type are written in both files, and every other field is written in BACKLOG only.
  - A key absent from the block leaves the existing field untouched, except the repo, which `--repo` also writes (see below). A key present replaces it under the normalisation registration applies, so `depends_on: —`, `requires_ux: false` or an empty `touches:` removes the existing line, and a multi-paragraph `**Problem:**`, `**Proposed solution:**`, `**Acceptance criteria:**` or `**Evidence expected:**` is replaced as one field. An empty value for those four paragraph fields counts as absent.
  - Repo of a re-scoped task: a block value, else `--repo`, is written over the existing line. With neither, a `Repo`/`Repos` value the block already declares (non-empty and not a bracket-wrapped placeholder) is left untouched and not listed as replaced; with no such value the map default is written and listed; with no default the run is refused. An empty `repo:` value counts as absent, so it no longer removes an existing `Repo` line (T-1083). A `new` entry follows the registration order above.
  - The command prints, per task, which fields it replaced. The context bundle is regenerated for every task it touches.
  - `depends_on` titles resolve against the whole block in both directions, across re-scoped and new tasks alike. The comma rule below applies here too.
  - Refused with exit 1 and nothing written: an entry count different from the task count; an entry that is neither a task id nor `new`; an id with no heading (or a duplicated heading) in BACKLOG.md or TASK_STATUS.md; the same id twice; a target at `merged`, `deployed_dev`, `deployed_prod`, `runtime_verified` or `deprecated`; any task missing a required field (title, owner_role, verification_type) or carrying an unknown `verification_type`; any task that resolves to no repo (see above); any `depends_on` entry that does not resolve (see above); any placeholder refusal (see above); a `new` entry that is registered already (see above). Without `--onto`, a task missing a required field is skipped with a warning, as before.
- Validator did not run (T-1046): after the writes it prints `Validator did not run (<cause>) — nothing was checked; the writes above were made.`, skips the closing line and exits `2`; it never prints healthy or drifting for it. Exit `0` for healthy or drifting and `2` for repair required are unchanged.

### --arm-recheck

```bash
./scripts/mavp-operator --arm-recheck T-NNN --due YYYY-MM-DD [--interval 8w] [--note "..."]
```

- Register a time-based post-merge recheck for task T-NNN.
- Auto-assigns next RC-N id.
- Copies task title for self-containment.

### --ack-recheck

```bash
./scripts/mavp-operator --ack-recheck RC-N [--rearm] [--due YYYY-MM-DD]
```

- Acknowledge and remove a recheck.
- --rearm reschedules instead.
  - Without --due: sets due = today + interval, requires interval on the entry.
  - With --due YYYY-MM-DD, today or later: sets due to that explicit date, no interval required — the way to extend a --park-wave --until park past its original date.
- --due is only valid together with --rearm.

### --feedback

```bash
./scripts/mavp-operator --feedback --file <path> | --set-alias <alias> | --status | --ack <id> | --pull | --github (--file <path> | --item <id>) [--repo <owner/repo>] --operator-confirmed "<statement>" | --draft "title" [--summary "..."] [--area <text>] [--kind bug|proposal|question] | --drafts | --discard <draft path>
```

- Adopter side of the feedback loop (docs/core/FEEDBACK_INTAKE.md).
- Files a structured item from templates/FEEDBACK_ITEM_TEMPLATE.md into the per-user inbox (MAVERICKS_INTAKE_DIR, else a `.mavericks-intake` directory in the home directory).
- `--set-alias` persists `feedback_alias` in PROCESS_STATE.json (the only state write — an alias must never be a private repo name).
- `--github` posts the item as a public issue only after a blocking outbound scan finds nothing and `--operator-confirmed` carries the operator's exact in-session statement.
- `--draft`/`--drafts`/`--discard` manage the pre-approval drafts and `--file <draft>` submits one and removes it.
- `--pull` reads the maintainer's answer comment back from GitHub for each posted item.
  - Read-only on GitHub, needs `gh`, no `--operator-confirmed`, sends only the issue reference.
  - Only comments by the repository owner or an organisation member in the answer form count.
  - It stores the answer on the existing item, so `--status` and `--migrate` see it.
- Never writes BACKLOG.md or TASK_STATUS.md.

### --intake

```bash
./scripts/mavp-operator --intake [--brief [ids] | --triage <id> --disposition "<value>" [--note "text"] | --publish-answers [--operator-confirmed "<statement>"] | --pull [--repo <owner/repo>]]
```

- Framework repo only: lists the adopter inbox with repeat and version-lag hints.
- `--brief` prints the untrusted-input architect brief block to paste verbatim into the architect brief.
- `--triage` records a disposition (`fixed-in T-NNN`, `by-design`, `deferred`, `duplicate-of <item>`, `not-reproduced`) on the item and registers no task.
- `--publish-answers` refreshes Ships in / Retire workaround and, with `--operator-confirmed`, comments (never closes) on the public issues.
- `--pull` imports `[mavp-feedback]` issues.

### --migrate

```bash
./scripts/mavp-operator --migrate [--legacy]
```

- Read-only, writes nothing.
- Lists the `mavp-workaround:<alias>-NNN` tags in the repo and the harness memory directory as `retire:` / `keep:` lines plus a one-line summary.
- `--legacy` also lists lines matching phrases that released CHANGELOG sections declare under `**Supersedes adopter workarounds:**`.
- A tag on an item posted to GitHub with no fixed answer yet reads `open (posted as <owner/repo>#N — run ./scripts/mavp-operator --feedback --pull)`.
- The adopter applies every change by hand.

### --version

```bash
./scripts/mavp-operator --version
```

- Framework version.

### --help

```bash
./scripts/mavp-operator --help
```

- Show all flags.
- `--help` is honoured in any argument position (T-909) on both the canonical wrapper and the installer-generated adopter wrapper: if any argument equals `--help`, the wrapper prints its help and dispatches nothing, so `--set-next-action --help`, `--close-session --help` and `--reflect-skill developer --help` write nothing, commit nothing and start no script. The only exceptions are a first argument of `--agent` or `--snapshot`: those are dispatched as usual and keep their own `--help` usage. `--install` is not exempt: `--install --help` prints the wrapper help and does not start the installer (which has no `--help` handler of its own and would otherwise bootstrap the current directory).

### node scripts/mavp-install.js <dir>

```bash
node scripts/mavp-install.js <dir>
```

- Bootstrap a new project.
- --check to preview.
- --update to re-sync, which also seeds any missing project-owned artifact from its template without overwriting, skipped on self-install.
- Both also activate/refresh Claude Code hooks by default — --no-hooks to skip.
- --hooks-only activates/refreshes hooks only, no framework-file sync — the safe narrow command for the canonical self-install case.

### node scripts/mavp-validator.js

```bash
node scripts/mavp-validator.js
```

- Validate artifact sync.

### node --check scripts/<file>.js

```bash
node --check scripts/<file>.js
```

- Syntax-check a script without running it.
