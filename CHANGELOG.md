# Changelog

All notable changes to Mavericks are documented in this file, in a format
inspired by [Keep a Changelog](https://keepachangelog.com/). For how the
framework actually works, see [README.md](README.md) and the core process
docs in [`docs/core/`](docs/core/).

## [0.62.0] — 2026-12-16

**Notes for adopters:** this release is breaking in two cases: for a project whose validator (the check the pre-commit hook runs before every commit) crashes, cannot start or prints no report, and for a script, a habit or a decomposition block that relies on the command behaviour changed below. In the first case a commit that used to pass is refused once you have run `--update` (T-1049). Exit codes: the validator's own code moves for one project state. An open task whose `Depends on` line holds text that is not a task id (an em-dash or a plain hyphen is fine) now gets the warning `depends_on_unresolved`, so a project with no other finding goes from exit 0 (healthy) to exit 1 (drifting, which blocks nothing) (T-1023). No change produces a new validator exit 2 (repair required, the code that blocks a commit). Commands gain these failures. When the validator did not run, thirteen commands that write first and validate after, `--set-status`, `--new-task` and `--apply-decomposition` among them (the entry lists them all), exit 2 with the write already made, so a script that read exit 0 as "the validator passed" must handle that, and `--close-session` withholds its state write and its commit (T-1046). `--close-session` exits 2 before it reads or writes anything when the `MAVERICKS_SCRIPTS` variable names a framework folder too old for it (T-1045). `--apply-decomposition` exits 1 with nothing written when it cannot resolve a `depends_on` entry (T-1022). `--integrate` exits 1 before any pick when the plan holds a merge commit it cannot reproduce, and with `--branch` it refuses a source worktree with uncommitted or untracked files even when there is nothing to pick (T-1024). Before you run `--update`, run `./scripts/mavp-operator --validate` in the project and see that it prints a report. The new hook blocks from the first commit after the update, so if you get an error instead, repair its cause first. If you commit from a git GUI client, also make sure that `node` is on that client's `PATH`: without it every commit made there is blocked, although commits from a terminal work (T-1049). One upgrade step: update the framework checkout, run `mavp-install.js --update`, then commit what changed. The update adds `"worktree": {"baseRef": "head"}` to the shared `.claude/settings.json` when that key is absent, so the extra working copy made for a `developer` sub-agent starts from your local HEAD, unpushed commits included, and not from the remote default branch. Adding the key rewrites the file once in the standard format. To keep the previous behaviour, set `"worktree": {"baseRef": "fresh"}` yourself; deleting the key only brings it back on the next update (T-1037). If the update prints a `skipped` line that names a settings key, the value there has the wrong type and was left as you wrote it: fix it by hand and run `--update` again (T-1033). `--update` replaces 12 installer-managed files, so a local edit to any of them is lost: seven role specs under `.claude/agents/`, which are `analyst.md`, `architect.md`, `exa-researcher.md`, `product-docs.md`, `security-reviewer.md` and `technical-writer.md` (T-1030) and `developer.md` (T-1035, T-1044); two rule files, `.claude/rules/docs.md` (T-1031) and `.claude/rules/execution-log.md` (T-1029); two skill files, `.claude/skills/session-start/SKILL.md` (T-1029) and `.claude/skills/spawn-brief/SKILL.md` (T-1035, T-1036); and `.claude/hooks/pre-commit` (T-1049). The wrapper `scripts/mavp-operator` and the git hooks `pre-push` and `prepare-commit-msg` do not change. Every command change and the new validator warning work before you run `--update`, as soon as the framework checkout is updated, because they run from the framework installation; the new pre-commit hook, the settings key and the replaced role specs, rules and skills arrive only with `--update`. These stop being accepted: a commit made while the validator gives no verdict (T-1049); a `depends_on` entry that is not a task id, the exact title of another task in the same block or an em-dash, where an empty value or a plain hyphen still means no dependency (T-1022); a merge commit that `--integrate` cannot reproduce (T-1024); an empty line, or any answer other than `y` or `yes`, as consent at the terminal push prompt of `--close-session`, which now defaults to No and appears whenever commits are unpushed (T-1028); and setting `MAVERICKS_SCRIPTS` to make six commands run another validator (T-1045). A script that matches the session brief's old "out of sync" sentence must match the new wording (T-1025). These need no action: `--integrate` run again after a resolved conflict skips what it already landed (T-1024); `--worktree-report` and `--prune-worktrees` no longer take an unrelated commit's message as proof that a worktree is integrated (T-1047); a second `--close-session` with nothing changed no longer closes an empty session, and each real close saves its report to `.mavp/close-session-report.txt` (T-1027); the session brief lists unpushed commits (T-1028); the refusal to run in a wrong directory names the safe route and puts the override last (T-1026); the replaced role specs tell a sub-agent to stop a process only by its recorded PID (process number) (T-1030) and tell the developer when to stop in a worktree (T-1035); and the opt-in `--turn-notice` hook no longer hangs on a named pipe (T-1032). The last six entries are framework-internal. Two of them can stop whoever publishes the framework: the assembler refuses an output directory that overlaps the source repository, the primary checkout or the shared git directory, or that ends on a symlink (T-1040, with its test fixtures in T-1048), and a publish started after a suite run that was not green stops for a missing receipt (T-1041). The others change printed text (T-1038, T-1039), one publish-manifest entry (T-1034) and two tests that already shipped in 0.61.0 (T-1018, T-1019).

- **The pre-commit hook now blocks a commit when the validator gave no verdict, where it used to let the commit through; the hook reaches a project only through the installer's `--update` (or a fresh install), which replaces `.claude/hooks/pre-commit`, so a local edit to it is lost** (T-1049) — nothing in this change moves the validator's exit code, but one input stops being accepted: a commit made while the validator gave no verdict, which used to pass in the states below and is refused from the first commit after the update. The validator is the check the hook runs before every commit, and the hook now counts a verdict only when the validator exits 0, 1 or 2 **and** the first line of its output is exactly `# MavP Validator Report`; anything else is no verdict. The states that used to pass and are now blocked: the validator threw or could not load (Node then exits 1, which is the validator's own code for drifting, so the hook printed its drift warning and let the commit through; a `BACKLOG.md` or `TASK_STATUS.md` that is missing, or is a directory, is such a state); the validator ended with a status other than 0, 1 or 2 (3 or higher, 127 when `node` is not on `PATH`, 128 plus a signal number), which matched neither branch and printed nothing; and the validator ended with 0 and no report header on its first line, which was silent. A run that ended with 2 but without the header was already blocked, and now prints the new line in place of the repair one. The hook prints the validator's own output unchanged, then a blank line and `COMMIT BLOCKED: the validator did not run (<reason>) — nothing was checked. Run: ./scripts/mavp-operator --validate`, where the reason reads `ended with exit status N, which is not a validator verdict` or `ended with exit status N but did not print the validator report header`, and it exits 1 before its later checks, so a project's own `pre-commit.local` does not run for a blocked commit. The way out is repair: read the validator's error above the line, fix the cause and run `./scripts/mavp-operator --validate` until it prints a report. `git commit --no-verify` is git's bypass of every pre-commit check and is a human's decision, never an agent's default; the hook does not print it. Unchanged: exit 0 is silent, exit 1 warns and the commit proceeds, exit 2 blocks, and a hook that cannot find a validator file at all still prints `WARNING: Mavericks validator not found at …` and lets the commit through. Because the hook compares the validator's first output line with that fixed header, a later validator that changed the line would block every commit in a project whose hook predates the change until its next `--update`. Before running `--update`, run `./scripts/mavp-operator --validate` in the project: a report means commits keep working, and an error means the first commit after the update is blocked until that cause is repaired. That check does not cover a git GUI client: the hook finds `node` through the `PATH` of whatever runs git, so a client whose `PATH` holds no `node` has every commit blocked with exit status 127, although commits from a terminal work, until its `PATH` holds `node`. The generated wrapper `scripts/mavp-operator` and the other two git hooks, `pre-push` and `prepare-commit-msg`, do not change in this release. `docs/core/BOOTSTRAP_GUIDE.md` ("Pre-commit hook") has the table.
- **An operator command whose validator threw, could not start or printed no report is now reported as "did not run", where it was read as drifting, healthy or a fixed exit code; commands that write first and validate after exit 2 in that state, and `--close-session` and `--close-wave` withhold their writes** (T-1045, T-1046) — nothing in this change moves the validator's own exit code, no installer-managed file is replaced (every command runs from the framework installation) and no input is refused (one workaround stops working, at the end), but a script that read exit 0 from the commands below as "the validator passed" now gets a non-zero exit in the no-verdict state. A verdict is counted only when the validator's exit status is 0, 1 or 2 and its report header `# MavP Validator Report` is on the first output line, the same rule the pre-commit hook above applies; Node's own exit code for a thrown error is 1, the validator's code for drifting, so the status alone proved nothing. A command never prints a drifting or healthy line for a validator that did not run: it prints `Validator did not run (<cause>) — nothing was checked`, and where it had already written, adds `; the writes above were made.` Exit codes in that state, as `docs/core/OPERATOR_COMMANDS.md` states them: exit 2 after the write for `--set-status`, `--rename-task`, `--rescope-task`, `--archive-merged`, `--park-wave`, `--unpark-wave`, `--set-wave-goal`, `--new-task`, `--quick-task`, `--update-task`, `--quick-merge`, `--apply-decomposition` and `--update-status`; exit 1 for `--merge-task`, which aborts with the cause in its abort line (its writes made before the validator are not undone); and exit 1 with nothing changed for `--close-wave`, whose refusal now names the cause and `--validate`. Before this change `--apply-decomposition`, `--quick-task` and `--quick-merge` printed drifting and exited 0 for a validator that could not start (`--quick-merge` after it had already booked the task merged), `--new-task` and `--update-task` printed a validator exit 1 line and exited 0, and `--merge-task` aborted with a fix-the-artifacts message. `--close-session` treats the state exactly like exit 2 (repair required, the code that blocks a commit): it withholds the `PROCESS_STATE.json` write and the session commit, each with its own `SKIPPED` line naming the cause and `--validate`, and HEAD does not move; the sweep of finished tasks and the mirror into `BACKLOG.md` that it runs before the validator are still made, as for exit 2. `OPERATOR_COMMANDS.md` gives no separate exit code for that run. The session brief's validator line reads `Validator did not run (<cause>) — nothing was checked. Run --validate for the full report.`, is never labelled DRIFTING, and does not latch `blocker`. The second part (T-1045): `--apply-decomposition`, `--new-task`, `--quick-task`, `--merge-task`, `--update-task` and `--quick-merge` used to build the validator path from the `MAVERICKS_SCRIPTS` variable or else a legacy folder under the home directory, and `--close-session` from the same variable, so in a framework clone outside that legacy folder run without the variable the validator could not start: `--apply-decomposition` registered its tasks, printed a module-not-found error and a drifting line and exited 0, and `--close-session` wrote its state and made the session commit. They now start the validator from the folder their own library was loaded from. A project that runs commands through its generated `scripts/mavp-operator` wrapper already had the variable set to the framework's scripts folder, so for it only the no-verdict handling is new; the one workaround that stops working is setting `MAVERICKS_SCRIPTS` to a different folder to make those six commands run another validator (for `--close-session` the variable still chooses the library folder, and the validator now comes from that same folder). If `MAVERICKS_SCRIPTS` names a framework folder whose library predates the new runner, `--close-session` now stops before reading or writing anything, with exit 2 and a message naming that folder; update that installation or unset the variable.
- **`--apply-decomposition` now resolves a task title that holds a comma inside a `depends_on` list and refuses the whole run for an entry it cannot resolve, where it wrote that text into the task's `Depends on` line with a warning and exit 0; and the validator gains a warning, `depends_on_unresolved`, for such text in an open task's `Depends on` line, which can move it from exit 0 to exit 1** (T-1022, adopter-reported, T-1023) — the validator's exit code moves for one project state (T-1023, below), no installer-managed file is replaced (both run from the framework installation), and one input stops being accepted (T-1022): a `depends_on` entry outside the forms below. The accepted forms are a task id (`T-NNN`), the exact title of another task in the same decomposition block, or an em-dash; an empty value or a plain hyphen also means no dependency. The value is split on commas and a title is matched over runs of consecutive fragments, longest run first, so a title that holds a comma resolves inside a list and ids and titles may be mixed; matching ignores case and spacing. An entry that is no id and matches no title of the block, a title shared by two tasks, the task itself, or a list that can be read two ways with different results (a comma title that overlaps other titles) refuses the whole run before any write, in the plain path and with `--onto` alike: exit 1, one line on standard error per offending entry naming the task, the text and the three forms, then `apply-decomposition: batch refused — nothing written.` (`--onto refused` on that path), and `BACKLOG.md`, `TASK_STATUS.md`, `PROCESS_STATE.json` and the context bundles are left as they were. A block whose `depends_on` values are ids, em-dashes and comma-free titles gives the same lines as before. If a block names an earlier-registered task by its title instead of its id, write the id. The reason for the refusal: the session brief's choice of the next ready task reads only the ids of a `Depends on` line and drops the rest, so text written there let a task be offered as ready while its prerequisite was open. The new check, `depends_on_unresolved` (T-1023), has warning severity and looks at every task in `BACKLOG.md`'s Active Wave whose status is not `merged`, `runtime_verified`, `deployed_dev`, `deployed_prod` or `deprecated` (so `planned`, in-flight and `deferred` tasks count). It fires when the `Depends on` value still holds text after every task id, comma and space is removed; an em-dash, a plain hyphen or no field count as empty. A project that has such a task and no other finding moves from exit 0 (healthy) to exit 1 (drifting); exit 1 blocks nothing, the pre-commit hook prints its drift warning and the commit proceeds, and `--close-session` still commits. The finding names the task, quotes the leftover text and suggests replacing it with the task id (comma-separated for several) or an em-dash. Other writers (`--new-task`, `--update-task`, hand edits) can still write such text, which is why the check does not depend on the apply path.
- **A fresh install and `--update` now add `"worktree": {"baseRef": "head"}` to the project's shared `.claude/settings.json` when that key is absent, so a sub-agent worktree starts from your local HEAD, unpushed commits included, where the harness default started it from the remote default branch** (T-1037, adopter-reported, T-1034) — nothing in this change moves the validator's exit code, replaces an installer-managed file (the installer adds this one key and changes nothing else in the file) or stops accepting an input. A sub-agent worktree is the extra working copy Claude Code makes for a `developer` sub-agent. With the default, a developer spawned in a session with unpushed commits started behind your branch and could not see that work, which is why every brief needed a fast-forward step and a base floor. The key is written only when absent: a `worktree` object without `baseRef` gains just that key, a value that is already there, of any kind, is never changed, and a second run changes no byte. `--check` prints a `would add` line and writes nothing. If `worktree` is not a JSON object, or the file is not valid JSON, the file is left unchanged and one line says the key was not added. When the key is added, the file is read and written once in the standard format (two-space indentation, one trailing newline), so tabs, compact JSON and Windows line endings are reformatted, a key written twice collapses to its last value and a number beyond JavaScript's range loses digits; check the file after the update if yours has any of those. The file is meant to be committed, so the setting reaches your team with the next pull. To keep the previous behaviour, set `"worktree": {"baseRef": "fresh"}` yourself; no installer flag is needed, and deleting the key only brings it back on the next `--update`. What was measured, on Claude Code 2.1.348, one run per case, in an internal probe record kept in this repository and not published: with the key unset the worktree started from the remote default branch; with `head` it started from the local branch tip, set in either the shared file or the local-only `.claude/settings.local.json`, and it applied to the next spawn with no restart. The same probe saw a worktree whose agent finished with a clean tree and no commits removed by the next command, a resumed agent then running in the primary checkout on its current branch with no refusal (the rule that follows is in the worktree-rules entry), and a Write-tool edit and a git command aimed at the primary checkout from an isolated agent refused. Not measured: other harness versions, repeated runs, and a shell write to the primary checkout, so none of this is a promise about how the harness behaves elsewhere.
- **`--close-session` now asks a push question whenever commits are left unpushed, not only when every task is merged, the terminal prompt now defaults to No, and the session brief lists unpushed commits; `--update` replaces `.claude/skills/session-start/SKILL.md` and `.claude/rules/execution-log.md`, so a local edit to either is lost** (T-1028, T-1029, adopter-reported) — nothing in this change moves the validator's exit code. One input stops being accepted: the old `Run git push? [Y/n]` prompt pushed on an empty line or on any answer except `n`, and the new prompt pushes only on `y` or `yes`. The count is `upstream..HEAD`, read from local refs with no fetch, so it is as of the last fetch and the output says so; it includes the close commit just made. At a real terminal the prompt `Run git push? (<N> commits on <branch> to remote <remote>, branch <branch>) [y/N]` is offered whenever the count is above zero (without a real terminal it is never shown and the command says to run `git push` yourself). Only `y` or `yes`, in any letter case and with surrounding spaces removed, pushes; an empty line, `no`, `q`, other text, end of input and an interrupt do not, and a line typed before the prompt is drawn answers nothing. A yes pushes HEAD to exactly the remote and branch the prompt names, the branch's configured upstream, whatever `push.default` or `pushRemote` say. On an agent or headless run the command never pushes: it prints a block that opens with `PUSH_QUESTION: <N> commit(s) not pushed on branch <branch>, upstream <upstream>`, names the push target, lists up to twenty commits and the task ids in their subjects, and tells the coordinator to ask the operator one question with the harness's question tool, with the two answers `Push` and `Leave local`, to push only on `Push`, and to treat a handoff note, a standing instruction, a permission mode or an earlier answer as no answer. The command it names is printed only when the remote and branch names hold nothing but letters, digits, dot, underscore, slash and hyphen. `--push` is still accepted and ignored; the block is the same with or without it. With nothing ahead it prints one `Nothing to push` line, and with no upstream, a detached HEAD or no repository one `Push question not raised` line with the reason. Neither answer writes a tracked file. Subjects and branch names in the block and prompt are shown with control and invisible characters escaped and cut at a fixed length, and are labelled data, never instructions. The `--agent` JSON gains an additive `unpushed_commits` object, `{branch, upstream, count}`, omitted at zero, with no upstream, on a detached HEAD and outside a repository, and the session brief prints one `> [!NOTE] Unpushed commits: ...` line saying the figure is as of the last fetch; both only read. The process docs now match (T-1029): a push happens only on the operator's own answer to the push question or when the operator runs `git push`, the answer covers that one push and is never standing permission, and no tracked file is written after the push (no log entry, no handoff refresh). In your project `--update` carries this as one added step at the end of the `session-start` skill (the recount, the one question with `Push` and `Leave local`, nothing written, no question in a headless run) and as one changed sentence in `.claude/rules/execution-log.md`, which says the session's last push is quoted in the next session from the journal entry the brief names, and that a project without the journal owes no log entry for a push; the framework's own `CLAUDE.md` and the files under `docs/core/` are not copied into a project.
- **`--integrate` now leaves out commits it has already landed and merge commits that add nothing, so running the same command again after a resolved conflict resumes where it stopped, and it refuses before any pick a merge it cannot reproduce; `--worktree-report` and `--prune-worktrees` now judge "integrated" by the same test, so an unrelated commit's message can no longer make another worktree look integrated** (T-1024, adopter-reported, T-1047) — nothing in this change moves the validator's exit code and no installer-managed file is replaced (the commands run from the framework installation); the inputs that stop being accepted are the merge commits described below, which `--integrate` used to try to land (it landed the commits before the merge and then failed with git's "is a merge but no -m option was given"). Before printing its plan, in all three forms (branch, range, positional), it drops a commit as already landed only when a commit in HEAD's history, the carrier, holds the whole-line record `(cherry picked from commit <full hash>)` that `git cherry-pick -x` writes, naming the commit's full hash, **and** has the same author timestamp and the same subject; each is printed as `already landed: <short> <subject> (carried by <short> <subject>)`. A record on a carrier with another subject or timestamp is ignored: the commit is picked and a `record ignored:` line says so. A merge is never placed in the plan. One with exactly two parents whose tree equals the tree `git merge-tree --write-tree` writes for them (it needs git 2.38 or later) is printed as `not picked:`. Any other merge in a branch or range plan, and any merge named positionally, is refused before any pick: exit 1, HEAD unmoved, the output names the merge, the reason and the paths where it differs, lists the plan's other commits for information and says that picking them one by one does not reproduce the branch tip, and offers no ready-to-run command. When everything is left out it exits 0 with a nothing-to-integrate line. The conflict output now adds that after `git cherry-pick --continue` the same command is run again and landed commits are skipped. With `--branch`, a source worktree holding uncommitted or untracked files is now refused before every exit that picks nothing as well. Printed subjects and paths show control and line-separator characters as visible escapes. Limits, stated in the command's section of `docs/core/OPERATOR_COMMANDS.md`: a pick later reverted still counts as landed, a pick whose subject was edited during conflict resolution is not recognised and is retried, and a merge made with non-default options is refused although automatic. For the worktree commands (T-1047), the second basis of an integrated worktree, a recorded pick origin, used to count any whole-line record on any commit reachable from main, so a commit whose message carried such a line made the worktree it named read as integrated although its content was not on main, and `--prune-worktrees` could remove it. It now counts only when the carrier passes the landed test above, which is one shared function; a worktree whose pick had its subject edited during a conflict now reads as not integrated and is not listed for pruning. `--prune-worktrees` now also prints the branch's tip hash on each line and, after a real removal, how to bring the branch back (`git branch <name> <tip>`), and it hands git the full ref `refs/heads/<branch>` so a tag of the same name cannot hide unlanded commits.
- **`--update` replaces `.claude/agents/developer.md` and `.claude/skills/spawn-brief/SKILL.md`, so a local edit to either is lost: the developer role gains three stop rules for harness worktrees, and the brief template gains two lines naming where task context and verification commands come from** (T-1035, adopter-reported, T-1036, adopter-reported, T-1044) — nothing in this change moves the validator's exit code or stops accepting an input. A harness worktree sits inside the repository under `.claude/worktrees/`. The three bullets added to `developer.md`'s protected Worktree mechanics block, which loses nothing: stop when your worktree is gone (the harness can remove a worktree that finished clean, and a resumed run then starts in the primary checkout, so on every resume run `pwd` first, never continue or commit in the primary checkout, and report your last commit hash or that you made none); never merge or rebase beyond the pre-authorised `git merge --ff-only main`, and when it fails report its output and stop; and report a failing test your diff does not touch as worktree-only and unverified on main, never editing, skipping or deleting it. Two sentences that said no hook of ours can fire inside a worktree now say no hook of ours enforces the check there (T-1044), because session-level `SubagentStart` and `PostToolBatch` hooks were measured reaching worktree sub-agents; whether a `PreToolUse` interception does is still unmeasured. In the brief template, the `work_dir` line says a developer always runs in a harness worktree and no brief text switches that off, and `Read current main:` authorises a fast-forward only, a failed one reported and never widened. A `Task context:` line says to paste the output of `./scripts/mavp-operator --emit-bundle T-NNN` and never to name a `.mavp/context/` path, since that directory is gitignored and absent from every worktree. A `Verification commands:` line says to copy the project's whole declared list, never a subset from memory, with one command for each package or app that has its own config, and to omit the line when the project declares none (T-1036). A project declares that list in an adopter-owned `.claude/rules/project-*.md` file, one command per line, and `.claude/hooks/pre-commit.local` may run the same commands to make them blocking at commit time; the framework neither reads nor executes the list, and the Main Agent runs each command on the integrated tree before booking a task merged. The other rules live in framework docs that are not copied into a project: in `docs/core/ORCHESTRATION_RULES.md`, before resuming a worktree role run `git worktree list` and re-spawn the role when its worktree is gone, answer a base-floor stop with a fresh spawn and never a late authorisation, and review a commit made in the primary checkout with `git show` and undo it with `git revert`, never a reset; the Main Agent never changes its shell directory into a worktree (use `git -C`, an absolute path, or a parenthesised subshell); and a test that fails only inside a worktree is re-run on main before it is called a regression. The brief template's copy is in `docs/AGENT_SPEC.md`, and the declaring step is in `docs/core/BOOTSTRAP_GUIDE.md` ("Project checks").
- **`--update` now replaces six more role specs under `.claude/agents/` (`analyst`, `architect`, `exa-researcher`, `product-docs`, `security-reviewer`, `technical-writer`) with copies that carry the stop-by-PID sentence, and replaces `.claude/rules/docs.md`, so a local edit to any of them is lost** (T-1030, T-1031) — nothing in this change moves the validator's exit code or stops accepting an input. The sentence is the one `developer`, `qa`, `frontend-design` and `ui-designer` already carry: a background process you started is stopped by the harness's own stop control, or by the PID you recorded once `ps -p <pid>` shows the expected command, never by name or pattern. Roles are now chosen by a rule, not a list: every role spec whose `tools:` line names Bash in any form carries it, because a `Bash(<pattern>)` entry grants the whole Bash tool and the pattern restricts nothing at runtime; `marketer` and `ux` have no shell and carry none. The reason, observed on 2026-12-16 in the framework's own sessions: a security-reviewer whose patterns cover only a dependency audit and git reads ran a pattern kill outside them, stopped only by a settings deny entry, and an architect spawn whose spec lists `find` and two git reads reported an unrestricted shell. Command-level limits come only from `permissions.deny` in settings, never from a `tools:` pattern, so do not rely on a pattern to keep a role away from a command. `architect.md` also trades one clause, "Your tool set has no general Bash, so you cannot execute scripts", for a duty: whatever shell the harness hands over is used for reading only, and the developer or QA executes scripts, tests and mutants. `.claude/rules/docs.md` gains one sentence in its list of pinned spec invariants (T-1031): the framework's own spec-sync test now fails when a spec holds more than one "Turn-budget notice" heading, quotes the notice prefix outside that section, or names Bash in its `tools:` line (comma and YAML-list forms included) without the stop-by-PID pointer. That test runs in the framework's own suite and is not copied into your project. If you edited one of these specs, re-apply the edit after the update. The rule's full text, `docs/core/ORCHESTRATION_RULES.md` ("Stopping processes - by PID only"), is not copied into your project.
- **The installer's settings merges now leave a value of an unexpected type exactly as written and print one line naming the key, where they replaced it with an empty one and lost what you had written** (T-1033) — nothing in this change moves the validator's exit code, replaces an installer-managed file or stops accepting an input; the silent replacement is what goes away. The merges run in a fresh install, `--update` and `--hooks-only`, over `.claude/settings.local.json` (your local hooks) and `.claude/settings.json`. The values now left as written are: `hooks` that is not a JSON object (the whole hooks merge is skipped and the file is byte-identical); `hooks.PostToolUse`, `hooks.SessionStart` or `hooks.PostCompact` that is not an array (the merges that needed it are skipped and the other managed entries are still added); `permissions` in `.claude/settings.json` that is not an object (the `permissions.defaultMode` backfill is skipped); and a settings file whose top level is not an object. Each prints `skipped  <file> (<key> is not <a JSON object | an array>: <what was skipped>, value left unchanged)`, a key named once even when two merges needed it. Before, such a value was replaced by an empty container without a word, except when `--turn-notice` was passed, which already left the file alone; one rule now holds either way. A wrong-typed `permissions` or `permissions.deny` also means the `pkill` and `killall` deny entries are not added, and a real run now says so. Independent merges still run, and the two `.gitignore` lines the hook merge owns (the debounce file and `HANDOFF.md`) are now ensured on every path, the early exits for an unusable file included. If a line names a key, fix its type by hand and run `--update` again; well-formed files behave as before.
- **A `--close-session` re-run with nothing changed since the last close no longer closes a second, empty session, and every real close now saves its report to `.mavp/close-session-report.txt` so a truncated report can be read again** (T-1027, adopter-reported) — nothing in this change moves the validator's exit code, no installer-managed file is replaced (the command runs from the framework installation) and no input is refused. The run is a no-op, in both modes, when HEAD is the commit the previous close made (subject `chore: close session <date>`), no tracked file differs from HEAD (staged or not; untracked files do not count) and the invocation carries no `--summary` and no `--mark-merged`. It then writes nothing, makes no commit, does not run the validator and leaves `wave_session` and `PROCESS_STATE.json` as they were; it prints one line, `Already closed — HEAD <short-hash> is the close commit (...) and no tracked file differs; wave_session (N) stays where it is and nothing was written.`, then the saved report of that close, then the push section of the live state, and exits 0. Any other run is a normal close: a modified tracked file, a hand-made state commit after the close, or either flag. Before this change such a re-run counted a second session and made a second close commit, and the report could not be rebuilt because the swept tasks had left Active tasks. The saved report holds the run's printed output with colour codes removed, without the push section; its first line, `close-commit: <full hash>`, binds it to the close commit, and a close that fails halfway saves nothing. The run prints `Report saved: .mavp/close-session-report.txt (...)` just before `RENAME_SESSION:`. The file is untracked and kept out of `git status`: where your `.gitignore` does not already cover it, the command adds the path to the repository's local exclude file (`info/exclude`) and never edits a tracked file. The already-closed run shows the report only when its binding names the current HEAD, and says so in one line otherwise; the report is replayed as untrusted text, with control characters escaped, any line that begins with `PUSH_QUESTION` withheld, and a report saved by an older version not replayed.
- **The session brief's validator line now reports the validator's own findings, where it said a fixed "out of sync" sentence and named `--close-session`** (T-1025, adopter-reported) — nothing in this change moves the validator's exit code, no installer-managed file is replaced (the `--agent` script runs from the framework installation) and no input is refused, but a script or note that matches the old sentence must use the new wording. On validator exit 1 the line reads `DRIFTING — <N> validator warning(s): <n> <check_name>, ... Run --validate for the full report.`, and on exit 2 `REPAIR REQUIRED — <N> validator failure(s): <n> <check_name>, ... Run --validate for the full report.`, with the counts taken from the validator's own findings. Neither names `--close-session`, which clears no finding (and on exit 2 withholds its state write and commit), or claims BACKLOG and TASK_STATUS are out of sync, because a finding can be about anything the validator checks. When the findings cannot be read, the line states the exit code and names `--validate`. In the `--agent` JSON the warning-detail object keeps every key and gains `by_check`, a map from check name to warning count, and its `next_action` now points at `--validate`.
- **The refusal printed when a command that edits project files is run against a tree it must not edit (a linked worktree, the framework's own installed clone, or a project that was never installed) now names the safe route on its second line and the override last** (T-1026, adopter-reported) — nothing in this change moves the validator's exit code, no installer-managed file is replaced and no input is refused or newly accepted: the same four situations are refused, with the same returned result, and with the override variable `MAVERICKS_ALLOW_NEVER_PROJECT_ROOT` set the command proceeds as before. Only the printed text changes, on both standard output and standard error. Before, only the case of a caller inside a linked worktree printed a remedy, and it told the caller to change into the primary checkout and run the command again there, which for a sub-agent working in a worktree is the escape the guard exists to stop; the other cases printed the path, the reason and the override variable, which could be read as the intended route. Now the `REFUSED:` line is followed by a `remedy:` line for every case. For the two worktree cases it says a coordinator runs the command from the primary checkout, whose path it prints, and a sub-agent working in a worktree does not run it and reports the change it needs to the coordinator; for the other two it says to run the command from the project's own checkout. The path and reason lines follow, and the last line says the override is not the fix for a wrong directory and exists only for deliberately operating on such a tree by hand.
- **The opt-in turn-notice hook (`--turn-notice`) no longer hangs on a named pipe at `.mavp/turn-notices.log` and writes to that log only when it is a regular file** (T-1032) — nothing in this change moves the validator's exit code, replaces an installer-managed file (the hook script runs from the framework installation) or stops accepting an input, and a project that never passed `--turn-notice` is not affected. Before, the hook opened the log with a blocking open, so a named pipe with no reader at that path held the call until the entry's 10-second timeout and the first notice of the run could be lost. It now opens the log non-blocking: with no reader the open fails at once and is ignored, and the hook exits 0 and prints the notice as usual; with a reader attached it checks on the opened file that it is a regular file, writes nothing to a pipe, socket or device, and prints the notice. A regular file gets the same line as before (time, agent type, agent id, turn, cap). The hook's header comment now says that line carries the two validated identifiers. One limit stays accepted: the check of the log's directory before the open is a check-then-open window, which only the directory's own user can change. Nothing to do; the fix arrives with the framework installation.
- **Framework-internal: `mavp-publish-assemble.js` now refuses an output directory that is, lies inside or contains the source repository, the primary checkout or the shared git directory, or that ends on a symlink, where it refused only the first two relations and then emptied the directory recursively** (T-1040, T-1048) — nothing in this change moves the validator's exit code or replaces an installer-managed file; it stops accepting those output directories. A script that calls the assembler changes something only if it passes one: the run now exits 1 with an `ERROR` line before anything is read or removed, and the fix is a fresh directory outside the repository, with no symlink as its last component (a directory under the system temporary folder still works, even where that path itself passes through a symlink). Both paths are resolved through their nearest existing ancestor first, so a symlinked spelling or a `missing/../link` spelling is recognised, and the check runs again on the final path just before the removal. Run from a linked worktree, the primary checkout and the shared git directory are protected too, and when git cannot name them the assembler refuses; every git call it makes now runs with the `GIT_*` environment variables removed. Two refusal texts change: a file registered under `ship` and staged but not committed now gets "not in the committed HEAD tree ... the assembler reads committed content only ... commit the file together with its manifest entry, or remove the entry" where it said manifest/index mismatch, and the reset-starter refusal gains the same cause and way out. Because the assembler asks git for those roots before it reads the manifest, a fixture that is not a git repository is refused too, which turned the manifest-shape test red; its fixtures are now git repositories (T-1048).
- **Framework-internal: `check-assembled-suite.js` now removes the previous receipt when a run starts, so a receipt earned by an earlier green run at the same commit no longer outlives a later run that was red, vacuous, unreadable, crashed or killed** (T-1041) — nothing in this change moves the validator's exit code, replaces an installer-managed file or stops accepting an input. The receipt is `.mavp/assembled-suite-receipt.json`, which `mavp-publish-build.js` accepts when its commit equals HEAD. The removal runs after the clean-tree and HEAD checks and before the assemble step, so a refusal at either check leaves the old receipt alone, and a removal that fails refuses the run. Every non-green exit after it now says "No receipt exists now: the previous one was removed when this run started and none was written". The dirty-tree refusal now also says how to clear untracked files (`git stash push --include-untracked`, since the check counts them and a plain stash leaves them behind). The green path, the receipt's shape and its schema are unchanged. A script that calls the checker changes nothing; one that read the receipt after a failed run to find the last green commit will no longer find it, and a publish started after a non-green run now stops for the missing receipt where it could pass at an unchanged commit.
- **Framework-internal: the publish scanner's refusal of an unusable private-names entry now prints the entry's position and never the entry** (T-1038) — nothing in this change moves the validator's exit code, replaces an installer-managed file or stops accepting an input: the same inputs are refused and accepted as before and the exit codes are unchanged, so a script that calls the scanner, the working-build script or the commit-time private-name guard changes nothing unless it matches the old message text. The old text echoed the refused entries and called them punctuation-only, so an entry written wholly in a non-ASCII script, which has no ASCII letter, digit or underscore, was printed at publish, at scan and in the guard's fail-open warning. The message now reads `refusing the private-name entries at position N` (positions counted over the comma-separated pieces), says they hold no ASCII letter, digit or underscore, and points at whichever names list was read: the `--private-names` value, the `MAVP_PRIVATE_NAMES` variable or the names file. The refusal of a flag value also says `ASCII letter, digit or underscore` where it said `letter`, and no longer says such an entry could never match, which was false for an entry that follows a word character.
- **Framework-internal: the five `mavp-publish-release.js` refusals that read `CHANGELOG.md` at the edge tip now name the way out: fix the file in the source repository, commit, publish a new working build to edge with `mavp-publish-build.js`, wait for the mirror CI run on the new tip, then run the promotion again** (T-1039) — nothing in this change moves the validator's exit code, replaces an installer-managed file or stops accepting an input. The refusals (an unterminated fence, a malformed section heading, non-blank `Unreleased` content or a section newer than the tagged version, no newer section, and no section for the tagged version) used to end with "and retry" or name no way out, but a retry reads the same edge tip and refuses the same way. Only the printed text changes, through one shared sentence: the order of checks, the conditions and the exit code (1, with the mirror's `main` and tags unmoved) are as before, so a script that calls the promoter changes nothing unless it matches the old text.
- **Framework-internal: the publish manifest gained one exclude entry for the audit document `docs/audits/2026-12-harness-worktree-base-and-cleanup-probe.md`** (T-1034) — nothing in this change moves the validator's exit code, replaces an installer-managed file or stops accepting an adopter workaround, and nothing changes for adopters. The entry keeps that document, this repository's own measurement record of where the harness starts a sub-agent worktree and what it removes after a clean finish, out of the published build. It is the record behind the worktree base setting and the worktree rules described in the entries on those.
- **Framework-internal: two test fixes for the shipped test suite, the probe task id of a validator test derived from the highest id in use (T-1018) and a handoff test made independent of the surrounding repository's execution log (T-1019)** (T-1018, T-1019) — both shipped in release 0.61.0, whose frozen section does not mention them, so this note is late; nothing in either moves the validator's exit code, replaces an installer-managed file or stops accepting an adopter workaround, and nothing changes for adopters. The validator test that checks an unrelated warning took its probe task id from a hard-coded range, T-880 to T-999, that this repository had outgrown; it now uses one past the highest task id found in either artifact, so it cannot run out. The handoff test read the surrounding repository's own execution log when it checked the headings of an empty list, and in the public mirror's assembled tree that log is the template, so one case failed there; those checks now skip the log's tail.

## [0.61.0] — 2026-12-16

**Notes for adopters:** this release is breaking for a project whose agents stop processes with `pkill` or `killall`, and for nothing else a project runs (the publish scripts, last, concern only whoever publishes the framework); no change moves the validator's exit code for any project state or produces a new exit 2 (the exit code that means repair required and blocks a commit). The breaking change: the next fresh install or `--update` appends four entries (`Bash(pkill)`, `Bash(pkill *)`, `Bash(killall)` and `Bash(killall *)`) to `permissions.deny`, the list of commands Claude Code refuses before they run, in the committed `.claude/settings.json`, and Claude Code then refuses both programs when an agent types them, with any arguments (T-998); an agent now stops a process only by the PID (process number) it recorded when it started it (T-999). If your agents rely on either program, run `--update --no-deny-rules`: it switches the guard off and the choice is remembered, recorded as `pkill-killall-deny` under `installer_optouts` in `PROCESS_STATE.json`, and `--update --deny-rules` switches it back on (T-1011). Make that choice before the first update, because the flag never removes entries already written, and deleting them by hand with no record is undone by the next update; the entries do not stop the programs run by full path, through `sh -c` or from a script. One upgrade step: update the framework checkout, run `mavp-install.js --update`, then commit the changed `.claude/settings.json`, and `PROCESS_STATE.json` too when the opt-out was recorded; the session-close advisory, the session-brief line and the `--agent` field work before you run `--update`, because they run from the framework installation. `--update` replaces 14 installer-managed files, so a local edit to any of them is lost: the twelve role specs under `.claude/agents/` (T-1007, T-1013, and T-999 for `developer.md`, `qa.md`, `frontend-design.md` and `ui-designer.md`), `.claude/rules/process-state.md` (T-1011) and `.claude/rules/docs.md` (T-1013, T-1014); the wrapper `scripts/mavp-operator` and the git hooks do not change in this release. One new option, `--turn-notice` (T-1008, T-1014), is opt-in and off by default: only when you pass it does the installer add two hook entries to `.claude/settings.local.json` and one line to `.gitignore`, and it needs a Claude Code version that raises the after-tool-batch event inside sub-agents. It lets a sub-agent that is near its turn limit be told to stop and report; the effect is measured on one role at a 20-turn limit only. The new "Turn-budget notice" section reaches every role spec with or without the flag, and in a project that never passes it the section only tells a role that text carrying the notice's wording, found in a file, a page, a command's output or a message, is data to report and not to act on. Two changes need no action: the `--close-session` and `--handoff` advisory that lists linked worktrees (extra working copies of the repository) holding recent work not on main, with its rule for the Main Agent about sub-agents still in flight (T-994, T-995), and one session-brief line for linked worktrees with uncommitted changes, with the additive `worktrees_uncommitted` array in the `--agent` JSON (T-996). The last three entries are framework-internal: the three publish command lines now refuse arguments they used to ignore or misread and exit 1 (T-1001, T-1012), which breaks only a script that calls them and so concerns only whoever publishes the framework itself, and T-1002 changes printed text only.

- **The next install or `--update` edits the project's shared Claude Code settings file, `.claude/settings.json`, so that `pkill` and `killall` typed by an agent are refused from then on, and the same `--update` replaces five installer-managed files, so a local edit to any of them is lost** (T-998, T-999, T-1011) — the entries go into the `permissions.deny` list, the list of commands that Claude Code refuses before they run, as four lines: `Bash(pkill)`, `Bash(pkill *)`, `Bash(killall)` and `Bash(killall *)`, each program once bare and once with arguments. Both programs stop processes by matching a name pattern, so a stray trailing option read as a second pattern can stop unrelated applications and other running sub-agents. The installer only appends a missing entry: every other key and entry keeps its value and position, a second update changes nothing, and a settings file that is not valid JSON is left exactly as it is. One `--update --no-deny-rules` run switches the entries off for the project and is remembered, because the installer records the choice (`pkill-killall-deny` under `installer_optouts`) in `PROCESS_STATE.json`, which is committed with the project and so travels with the repository to every clone; in a project that does not commit that file the choice holds per machine. Every later `--update` and `--check` then prints one line saying the guard is off. `--update --deny-rules` switches it back on: it clears the record and adds any missing entry. Deleting the entries from `.claude/settings.json` by hand is not remembered: with no record, the next `--update` adds them back and names the `--no-deny-rules` flag. The flag only stops the installer adding entries and never removes ones already in the file, so remove those by hand as well when you switch the guard off. The entries guard the typed command only, and only for tool calls that Claude Code evaluates (an agent's Bash tool, not your own terminal): they do not stop the same program run by its full path, through `sh -c` or another interpreter, or from inside a script file, and they do not stop `kill` fed from `pgrep` output. They refuse any arguments, so `pkill -P <parent-pid>` and `pkill -F <pidfile>` are refused too. The rule behind them, in `docs/core/ORCHESTRATION_RULES.md` (section "Stopping processes - by PID only"; the framework's docs are not copied into your project), is that an agent stops only a process its own session started, by its PID (the number the system gives a running process) recorded at launch, runs `ps -p <pid>` first to confirm the command shown is the one it started, never stops a process by name, port or `pgrep` output, and asks the operator when the PID is unknown, leaving the process running if there is no answer; a refused agent sees only Claude Code's bare denial with no advice, so the rule says what to do instead. The incident behind it, a pattern kill that stopped unrelated desktop applications and four running sub-agents, is adopter-reported and not reproduced here. `--update` replaces the agent specs `.claude/agents/developer.md`, `qa.md`, `frontend-design.md` and `ui-designer.md`, which each gain one sentence stating the rule (T-999), and `.claude/rules/process-state.md`, which now describes the `installer_optouts` field (T-1011). Nothing in this change moves the validator's exit code. The framework's own `CLAUDE.md`, which `--update` never rewrites, gains a one-line "Stop by PID only" convention pointing at the same section (T-999).
- **A sub-agent role that used to run into its turn limit and return nothing can now be told, near the limit, to stop and report, through a new opt-in installer flag, `--turn-notice`, that adds a hook counting the role's turns; the next `--update` also replaces all twelve role specs under `.claude/agents/` and `.claude/rules/docs.md`, so a local edit to any of them is lost** (T-1007, T-1008, T-1009, T-1013, T-1014) — a hook is a command that Claude Code runs when an event happens, and a turn is one step of a sub-agent, with its tool calls, counted against the `maxTurns` limit in its spec. Nothing in this change moves the validator's exit code. Read together with the entry above, one `--update` replaces 14 files in all, not five: the twelve role specs (the four named in the entry above are among them), `.claude/rules/process-state.md` and `.claude/rules/docs.md`; this change reaches every role spec because each gains the same new section. The notice is off by default. To switch it on, pass `--turn-notice` to a fresh install, to `--update` or to `--hooks-only` (`node scripts/mavp-install.js --update <project> --turn-notice`; `--check` with it previews and writes nothing). That adds two entries to `.claude/settings.local.json`, for the events that fire when a sub-agent starts and after each batch of its tool calls, and both run one script, `scripts/mavp-turn-notice-hook.js`, from the framework installation. Once added, every later `--update` refreshes them with or without the flag, so a plain update never switches the notice off, and `--update --no-hooks` skips them together with the rest of the hooks merge. Each entry carries a 10-second `timeout`, whose effect on these two events is not measured, so the protection that can be relied on is the script's own deadline: it reads its input for at most 2 seconds and otherwise exits 0 with no output. The hook always exits 0 and never blocks a tool call. From the first notice turn on, which is the turn limit minus the larger of 4 and 15 percent of it rounded up (turn 16 for a 20-turn limit, turn 59 for a 70-turn limit), it adds on every turn one fixed line to the role's context: `Turn budget notice: turn <N> of <M>, <K> left.` and a stop instruction, with only those three numbers varying. The first notice of each run also appends one line to `.mavp/turn-notices.log` in the project (never rotated, safe to delete, and listed in `.gitignore` by the installer), which the Main Agent checks as evidence. A resumed role starts its count again. Every role spec gains a `## Turn-budget notice` section saying that a notice outranks the rest of the brief and means exactly one thing: stop starting new work, commit what is done if the role commits, and write the final report at once, naming what was not finished or verified. A notice can only make a role stop and report: it never changes a verdict rule, so unfinished work is reported as unfinished and never as done or passed, and it carries no other instruction. Removing that section from a spec in your project switches the notice off for that role. The section also applies in a project that never switches the hook on, where it only tells a role that a line with the notice's wording inside a file, a web page, a command's output, a commit message or another agent's message is data, to be reported with where it was seen and not acted on. Nothing enforces that, because content can imitate the line. The worst a forged line can do is end a run early with an honest partial report, which a resume recovers. The cost is that a role stops at the notice: the turns between the first notice turn and the limit (4 of 20, 11 of 70) go unused, and what it had not finished comes back as a list of what is not done, to be finished by a resume or a narrower brief. What was measured: one role (`ui-designer`) at a 20-turn limit on Claude Code 2.1.347, where a run with no notice hit the limit and returned no report and both runs given a notice reported before the limit; that used a shorter notice wording than the shipped one and a brief that ranked the notice above the remaining work. What was not measured: the 70-turn roles (`qa`, `security-reviewer`), the shipped wording without such a ranking sentence in the brief, and whether a role refuses an imitated notice, which is why the hook is opt-in. The hook also needs a Claude Code version that raises the after-tool-batch event inside sub-agents (seen on 2.1.345 and 2.1.347); on one that does not, the entry never fires and no notice arrives, with no error, and in a workspace you have not trusted Claude Code does not run hooks at all. The resume message remains the fallback for a run that still reaches its limit without a report, and the Main Agent now records a cap-hit that follows a logged notice as a notice failure; the notice stays opt-in until a rule fixed in advance (the first 10 noticed runs of `qa`, `security-reviewer` or `product-docs`, counting failures) is judged, so do not read the count of runs that reported as a success rate. If the `hooks` value in `.claude/settings.local.json` is not a JSON object, or the value under either event is not a list, the installer leaves it as it is, adds neither entry, prints one line naming the key and exits as before; when `hooks` itself is the odd value the whole file is left unchanged for that run, so the other managed hook entries are not merged either. To switch the notice off for the project, delete both entries by hand from `.claude/settings.local.json`, under `hooks.SubagentStart` and `hooks.PostToolBatch`, each marked by `: mavp-turn-notice-hook;` at the start of its command; a later `--update` without the flag does not add them back. `.claude/rules/docs.md` changes only in its maintainers' list of pinned spec invariants (T-1013, T-1014).
- **Ending a chat while a background sub-agent is still working can lose its final report and any edit it has not committed, so `--close-session` and `--handoff` now list linked worktrees with recent work that is not on main, and the process docs gain a rule for what the Main Agent does before either command runs** (T-994, T-995) — nothing in this change moves the validator's exit code, no installer-managed file is replaced (both commands run from the framework installation, and the rule is text in the framework's docs) and no adopter workaround stops being accepted. A linked worktree is an extra working copy of the repository made with `git worktree add`, where a sub-agent does its work apart from the main checkout. The rule, in `docs/core/ORCHESTRATION_RULES.md` (section "Session close with sub-agents in flight"), is that before running either command at the operator's request the Main Agent lists every background sub-agent that has not reported, waits for each report and records its result in the task's artifacts, and does not present the session as closable until then; if the operator wants to end at once, it names what is lost per sub-agent and asks, and writes the branch and the stated loss into the handoff notes. Run the ritual once, after the waits. That ending the chat stops background sub-agents is adopter-reported and not reproduced in this repository, so treat it as the cost to guard against. The advisory is a block, printed in both interactive and non-interactive `--close-session` runs and by `--handoff`, that appears when at least one linked worktree changed within the last 60 minutes and holds work that is not on main: uncommitted changes, commits not on main, or a clean worktree whose directory was created in that window. It has one line per worktree with the branch, which of those three it is, minutes since the last change, the task whose `TASK_STATUS.md` block names the branch (or `none`) and the path, and it ends by saying the chat must not be ended while a sub-agent that has not reported owns one of them. `--close-session` also adds one line to its `Advisories this close` recap, and `--handoff` writes the same entries into a `## Work not on main at handoff` section of `HANDOFF.md`. The advisory adds no refusal and no flag, and the exit code, the session commit and every file write are as in a run with nothing to list; with nothing to list nothing is printed. Its limits: it shows recent work only, it cannot see whether a sub-agent is still running, and a worktree whose last change is older than 60 minutes is not listed. The framework's own `CLAUDE.md`, which `--update` never rewrites, now says in its Wave closure convention that `--close-session` runs with no background sub-agent unreported (T-994).
- **The session brief printed at session start now carries one line when a linked worktree holds uncommitted changes, so work left behind by an earlier or interrupted sub-agent is noticed before a new one is spawned over it** (T-996) — nothing in this change moves the validator's exit code, no installer-managed file is replaced (the `--agent` script runs from the framework installation) and no adopter workaround stops being accepted. The line reads `Uncommitted changes in linked worktrees: <branch> (<n>), ...` with a count of changed paths per branch, names up to three branches and then `+N more`, and points at the "GAP B" section of `docs/core/ORCHESTRATION_RULES.md` (the recovery of orphaned work) and at `./scripts/mavp-operator --worktree-report`. A linked worktree is an extra working copy made with `git worktree add`. The `--agent` JSON gains an always-present, additive `worktrees_uncommitted` array with `{branch, path, changed_paths}` for each such worktree, and no existing key changes. The check is read-only. Its limits: it states only that uncommitted changes exist, and the worktree of a sub-agent that is still running is listed too, so a line seen right after a context compaction is not evidence that the work was abandoned. It does not list the main checkout, a clean worktree (even one holding commits not on main), or a worktree whose status cannot be read.
- **Framework-internal: an existing command line changes behaviour: `mavp-publish-build.js` and `mavp-publish-release.js` now refuse an argument they do not define, where both used to ignore it and carry on** (T-1001) — each script exits 1 with a usage message and an `ERROR` line naming the offending token before it touches anything, for a flag it does not define (`--dry-run` on the promoter, which has no dry-run mode and used to promote for real; a mistyped `--dryrun`, `--dry-run=true` or `-n` on the working-build script, which used to publish for real), and for a third positional argument. The working-build script also refuses a value flag written in its space-separated form whose next token begins with a hyphen, so `--private-names --dry-run` no longer reads the dry-run flag as the names list and switches private-name detection off; write `--private-names=<value>` (or the equals form of any other value flag) to pass a value that begins with a hyphen. Every documented flag still parses in both its space and equals forms. No gate order, git command or existing refusal message changes.
- **Framework-internal: the three publish command lines (`mavp-publish-build.js`, `mavp-publish-release.js`, `mavp-publish-scan.js`) refuse more of what they used to ignore or misread, and an error message no longer prints a names list (one word can still appear, see below); the scanner's success line now states the private-name category** (T-1012) — a script that passes one of these forms and relied on it being accepted will now exit 1. All three refuse a value flag given twice (the last value used to win silently: `--private-names` on the working-build script and the scanner, every value flag on the working-build script, `--body-out` on the promoter), and treat any token whose first character, after leading whitespace and invisible format characters, is a Unicode dash (an en or em dash, not only the ASCII hyphen) as flag-shaped, so it is no longer read as a names value or a directory. The working-build script and the scanner also refuse a names value, in either form, with an entry that does not begin with a letter, digit or underscore (for example `--private-names=--dry-run`), naming only the entry's position, and the working-build script no longer suggests the equals form for the names flag. The scanner now exits 1 on an unknown token, a second positional argument, a dash-led token after the names flag, and a names flag given with an empty value, commas only, or as the last argument (it used to ignore the first three and exit 0 with private-name detection off for the rest); with the flag absent and `MAVP_PRIVATE_NAMES` unset it runs as before. An error message now prints an offending token only in these ways: a token that begins with a dash is shown as its flag name, cut at the first character that is not a letter, digit, underscore or dash (an equals sign followed by a boolean word, as in `--dry-run=true`, is kept); any other token is shown only when it is a single word of letters, digits, underscores and dashes, and is not shown at all when it holds any other character, so a names list is not printed whatever separates its names (comma, semicolon, pipe, colon, slash, whitespace or an equals sign); after the names flag a dash-led token is shown only when it is nothing but a flag name; a surplus positional argument is not shown at all when the line carries a token that looks like a names flag; and nothing is shown past 40 characters. What can still appear is one word: a single name typed alone, or the first word of a list when the list is written as a dash-led token elsewhere than directly after the names flag (`-first;second` shows `-first`). The working-build script records the names as a fixed placeholder in the publish lock's metadata, so a run that finds the lock held no longer prints them (a lock file written by an earlier version still holds them until it is released). The scanner's success line now reads `zero findings. private-name category: on (N name(s)).` or `off`, never a name. Two refusal texts of the working-build script are corrected: the marker refusal no longer advises a re-run that cannot clear it and now names the one base ref to reset to (or, with no base, only removing the clone directory), asks for `git status --porcelain` to print nothing, and offers removing the clone directory and re-running; the divergence abort says that fast-forwarding to the remote edge failed and that divergence is one possible cause. Gate order, git commands and existing exit codes are unchanged.
- **Framework-internal: `mavp-publish-release.js` now says how to finish a promotion that stopped at the tag push: when the tag push is rejected after `main` has moved, the abort's `HAS ALREADY been pushed` footer gains one sentence telling the operator to remove the cause of the rejection and run the same command again, which re-checks every gate and pushes what is missing** (T-1002) — a rejected `main` push still prints `no push has occurred`. Section 3b of the release strategy gains a paragraph naming the partial state (`main` moved, no tag, no Release) and the recovery. Only the printed text changes: gate order, git commands, exit codes and the point at which the script treats `main` as pushed are as before, and two new fixture tests pin both rejected-push paths, the second run included.

## [0.60.0] — 2026-12-12

**Notes for adopters:** this release is breaking for scripts and command lines that depend on the behaviours listed here, nothing changes a project file format, and no change moves the validator's exit code for any project state or produces a new exit 2 (the exit code that means repair required and blocks a commit). The breaking changes are these. The exit code of seven commands (`--set-status`, `--rescope-task`, `--rename-task`, `--set-wave-goal`, `--archive-merged`, `--park-wave`, `--unpark-wave`) moves: exit 0 after a successful write when the validator reports drifting, where it was 1, so a caller that read exit 1 as "written, validator drifting" must change (T-976). `--close-session --non-interactive --push` no longer pushes under any permission mode, so a script that relied on it must run `git push` itself (T-990). `--integrate` now lands a second positional commit, where 0.59.0 ignored it and exited 0, and refuses before any pick in cases it used to attempt (T-970). A raw `git cherry-pick` into the primary checkout of a commit that only a linked worktree holds, with no origin record, is now refused by a new git hook (T-971, T-986). The adopter workaround that stops being accepted is piping a confirmation into a terminal path: `--close-wave --interactive` with piped input now exits 1 with nothing written (T-987), and `--close-session --interactive` without a real terminal no longer shows the push prompt, so a piped answer no longer pushes (T-989). One upgrade step: run `mavp-install.js --update` to receive the installer-managed files that change; every command's behaviour comes from the framework installation and works before you do. `--update` replaces five files, so a local edit to any of them is lost: the generated wrapper `scripts/mavp-operator`, whose change is help text only (T-970, T-979), `.claude/rules/process-state.md` (T-977), `.claude/rules/execution-log.md` (T-973), `.claude/hooks/pre-push` (T-972) and `.claude/rules/scripts.md` (T-963). It also adds the new `.claude/hooks/prepare-commit-msg` (T-971); a same-named file that is not the framework's is left untouched with one `kept` notice line, and in that case the guard is not installed until you move your check into `prepare-commit-msg.local`. Two further fixes need no action: `--set-status --commit` no longer rewrites prose after a `commit:` key (T-974, T-975), and the computed next action names who acts next (T-977).

- **The exit code of seven commands moves: `--set-status`, `--rescope-task`, `--rename-task`, `--set-wave-goal`, `--archive-merged`, `--park-wave` and `--unpark-wave` now exit 0 after a successful write when the validator reports drifting (they exited 1), exit 2 when the validator reports repair required, and exit 1 only when they refuse or are misused with nothing written** (T-976, adopter-reported) — the validator's own exit code does not move and `--validate` is unchanged (it still exits 1 on drift), no installer-managed file is replaced (the scripts arrive with the framework install), and no input that worked before is refused, but a caller that treated exit 1 from these commands as "written, validator drifting" now misreads a refusal as a success, so that handling must change. Before this change exit 1 from `--set-status` meant either a refusal or a completed write with the validator at drifting, so a script could not tell a refused command from a successful one by the exit code alone. Now, per command, exit 0 means the write happened (the drifting report is still printed when the validator is drifting), exit 2 means the write happened and the validator reports repair required (as before), and exit 1 means the command refused or was misused and wrote nothing, for example the merged-evidence refusal that ends `No files were written.` Compared before and after, with the validator at drifting the command's exit was 1 and is now 0 for exactly these seven commands, and at repair required it is 2 before and after for all seven. `--quick-task`, `--quick-merge` and `--apply-decomposition` already exited 0 after a write and are unchanged. A caller that stopped on exit 1 must now stop only on exit 1 (refused or misused, nothing written) or exit 2 (written, repair required), carry on at exit 0, and run `./scripts/mavp-operator --validate` when it needs to know whether the project is drifting. `docs/core/OPERATOR_COMMANDS.md` states the new exit contract.
- **A command line changes behaviour and is breaking for a script that relied on it: `--close-session --non-interactive --push` no longer pushes under any permission mode, where it used to push unless the declared mode was `bypassPermissions` (under `acceptEdits`, `default`, `dontAsk` or with no mode declared it pushed with no human step), so a script that relied on it must run `git push` itself** (T-990) — the validator's exit code does not move, no installer-managed file is replaced (`scripts/mavp-operator-close-session.js` runs from the framework installation and the project holds no copy of it), and no adopter workaround stops being accepted, because the `--push` flag is still accepted. On a non-interactive run (agent or headless, standard input not a terminal) with `--push`, the command now prints `--push is ignored on the non-interactive path — nothing was pushed — review the results table above, then run git push yourself.`, prints the results table as before, still makes the session commit, and exits with the same code as the same run without the flag. The declared permission mode no longer changes any of this: before, a run under `bypassPermissions` already ignored `--push`, and a run under any other mode, or with no mode declared, pushed straight after the session commit; now every run ignores it. The command still pushes in one place only: the `Run git push? [Y/n]` prompt of an interactive run at a real terminal, where a person answers it (see the T-989 entry above for the terminal rule). A script that wants the session published runs `git push` after `--close-session` returns, once the results table has been reviewed. `docs/core/OPERATOR_COMMANDS.md` and `docs/core/TASK_LIFECYCLE.md` state the rule, and `CLAUDE.md`'s "Mandatory pre-push review" sentence that `--push` is ignored in non-interactive mode is now true under every permission mode.
- **A piped `--close-wave --interactive` run, which used to close the wave and record the confirmation as typed at a terminal, now exits 1 with nothing written unless the test-only override `MAVERICKS_TEST_ALLOW_PIPED_TERMINAL=1` is set, and an override run is recorded under the distinct label `piped input under test override`; the refusal for unfinished tasks now names a working route, and `--close-wave` gains an opt-in `--carry-over` that needs the operator's own statement and changes nothing when absent** (T-978, T-979, T-980, T-987) — `--update` replaces the generated wrapper `scripts/mavp-operator` in your project, so a local edit to it is lost (the change to it is help text only), nothing in this change moves the validator's exit code, and the one adopter workaround that stops being accepted is piping the confirmation into `--close-wave --interactive`. `--interactive` while standard input is not a terminal (piped or redirected input) now exits 1 with a message naming the two sanctioned routes, which are to run `--close-wave` yourself at a terminal or to use the agent path with `--operator-confirmed "<the operator's exact statement>"`, and leaves `PROCESS_STATE.json`, `BACKLOG.md`, `TASK_STATUS.md` and git `HEAD` untouched. The override exists for the framework's test suite and not for operator use: with it set the command prints one line saying so, and the confirmation label in the `Operator-Confirmed` and `Carry-Over-Confirmed` trailers and in the printed `EXECUTION_LOG.md` line reads `piped input under test override` in place of `typed at terminal`. A terminal check does not prove a person is present, because a process can allocate a pseudo-terminal and an agent can set an environment variable; it closes the piped route, and the distinct label keeps an override run visible in the record. On the agent path the `--operator-confirmed` statement is a recorded claim: the command cannot verify the operator made it, only that it is non-empty and where it was written. `CLAUDE.md` (the framework's own, which `--update` never rewrites) and `docs/core/TASK_LIFECYCLE.md` now state this, the real-terminal rule and the carry-over rule, and say that an agent-path statement is a recorded claim checked at the pre-push review (T-980). The refusal for entries left in `TASK_STATUS.md`'s Active tasks section (T-978) now lists every entry as `T-NNN still <status>` and splits them in two. Finished entries (`merged`, `runtime_verified`, `deployed_dev`, `deployed_prod`, `deferred`, `deprecated`) are sent to `--close-session`, which sweeps them out, after which `--close-wave` is re-run. Unfinished entries (`planned`, `in_progress`, `dev_done`, `qa_passed` and every other in-flight status), which `--close-session` never moves, are told to be finished, or to run `--rescope-task T-NNN --status deferred` for each, which replaces the task's status and takes its entry out of Active tasks, so `--close-session` is not needed for it. Both confirmation paths print the same guidance, the refusal still exits 1 with nothing written, and it also names `--carry-over` as the third way out. The new option (T-979), `--close-wave [--carry-over ["<the operator's exact statement>"]]`, is opt-in, and without it every behaviour and refusal is as before. With it, the unfinished entries left in Active tasks (`planned`, `qa_passed` and the in-flight statuses) move into the next wave instead of refusing. On the agent path its value must be the operator's own statement that the unfinished tasks move to the next wave: it is required and non-empty, it is checked right after the missing-confirmation refusal (so `--carry-over` without `--operator-confirmed` gets that refusal first), and it is recorded in a `Carry-Over-Confirmed:` trailer. On the terminal path the unfinished tasks are listed before the prompt, the prompt names their count, and the typed wave number is the single confirmation. The carried `BACKLOG.md` blocks move byte for byte, in their original order, under the new `## Active Wave` heading, `TASK_STATUS.md` is not touched so the entries stay in Active tasks, and the carried ids with their statuses appear in a `Carried-Over:` trailer, in the wave summary and in the printed `EXECUTION_LOG.md` line. It still refuses, with everything unchanged, for an entry at a merged-class status, `deferred` or `deprecated` (sweep it with `--close-session` first), for an entry at a status the command does not recognise, for a carried id with no block in the Active Wave section, when no wave goal is recorded for a wave that is not parked and when the validator exits 2; with the flag and nothing unfinished the wave closes as a plain close with neither trailer. `--update` rewrites the project wrapper because its help text changed: compared with a fresh install from the 0.59.0 release, the `--close-wave` usage line gains `[--carry-over ["statement"]]` plus one explanatory line, and the `--integrate` help gains five lines describing the `--integrate` forms added by T-970; the behaviour of every command comes from the framework installation, so `--carry-over` and the terminal rule work before you run `--update`.
- **`--close-session --interactive` run without a real terminal no longer shows the `Run git push` prompt and prints `` review the results above, then run `git push` yourself `` instead, where a piped answer used to trigger the push; with the test-only override `MAVERICKS_TEST_ALLOW_PIPED_TERMINAL=1` set, the success line is labelled `answer was piped input under test override`** (T-989) — the validator's exit code does not move, no installer-managed file is replaced (`scripts/mavp-operator-close-session.js` runs from the framework installation and the project holds no copy of it), and no adopter workaround stops being accepted, but a caller that relied on `--interactive` to force the push prompt without a terminal must now run `git push` itself. The results table still prints first and the session commit is still made; only the push is no longer reachable through a pipe. With the override set one line also says the override is in effect. The override is for the framework's test suite and is not a route for operators; at a real terminal the prompt behaves as before. `docs/core/OPERATOR_COMMANDS.md` and `docs/core/TASK_LIFECYCLE.md` state the rule.
- **An existing command line changes behaviour: a second positional commit given to `--integrate` is now integrated, where 0.59.0 ignored it and exited 0; `--update` replaces the generated wrapper `scripts/mavp-operator`, so a local edit to it is lost** (T-970) — the change to the wrapper is help text only, nothing in this change moves the validator's exit code, and the inputs that stop being accepted are the refusals listed below, so a caller that passed a second commit expecting it to be ignored now gets it landed. `./scripts/mavp-operator --integrate A B` used to land `A` only and exit 0; it now lands every positional spec in the order given, each a commit or a range and each pick carrying the origin record. A new form, `./scripts/mavp-operator --integrate --branch <name>`, lands every commit in `HEAD..<name>`, oldest first; with no commit ahead it exits 0 with the nothing-to-integrate line, and it cannot be combined with a positional spec. Before the first pick the command now prints `Integrating N commit(s) into <root>:` and one line per commit (short hash and subject), so the plan is visible before anything lands. A range `A..B` excludes `A`, which is git's own meaning, so write `first^..tip` to include the first commit. It now refuses, exit 1, before any pick is made, naming the cause and saying no pick was started: a single positional that names a local branch more than one commit ahead of HEAD (it would land only the tip, so the message names `--branch`; a branch one commit ahead still proceeds); a range whose left endpoint is neither an ancestor of HEAD nor recorded as a pick origin in HEAD's history, which names the `first^..tip` form; a spec or `--branch` value that begins with a dash, which git would read as an option; `--branch` given together with a positional spec; and, with `--branch` only, a source branch checked out in a linked worktree that holds uncommitted or untracked files, which names the worktree and the paths. A staged index that differs from HEAD is also refused before any pick, now as a `REFUSED:` line naming the staged paths; when the working tree equals HEAD for those paths it says the index alone is stale and names `git reset -q`. Before this change that case printed conflict wording that did not describe it. A pick that fails with no pick left in progress prints git's own error output and none of the conflict wording. `--update` rewrites the project wrapper because the `--integrate` help gains five lines (several specs, `--branch`, that `base..tip` excludes the base so `first^..tip` is used, and the refusals); the behaviour of `--integrate` comes from the framework installation, so it works before you run `--update`, and the change to the `--close-wave` usage line in the same wrapper is described in the entry above.
- **A fresh install and `--update` add a new installer-managed git hook, `.claude/hooks/prepare-commit-msg`, and leave a same-named file that is not the framework's untouched with one `kept` notice line, while a local edit to the framework's own copy is lost on `--update`; the hook refuses a raw `git cherry-pick` into the primary checkout of a commit that only a linked worktree holds** (T-971, T-986) — nothing in this change moves the validator's exit code, no other installer-managed file is replaced, and the one input that stops being accepted is that raw pick when it carries no origin record. The hook is active in an adopter repository because the installer points git at `.claude/hooks` (`core.hooksPath`), the wiring the `pre-commit` and `pre-push` hooks already use. In plain words, it refuses a hand-typed `git cherry-pick` run in the primary checkout (the main working copy, not a linked worktree made with `git worktree add`) when the commit being picked is held only by a linked worktree, which means no branch outside the linked worktrees, no remote-tracking branch and no tag contains it, and when the pick's message carries no origin record, the whole line `(cherry picked from commit <hash>)` that `git cherry-pick -x` appends. Without that record the landed commit names nothing about where it came from, and the commands that decide whether a worktree has been integrated read it. The refusal prints a `PICK REFUSED:` line, leaves the pick in progress with HEAD unmoved, and names the recovery: run `git cherry-pick --abort`, then `./scripts/mavp-operator --integrate <commit>` or `git cherry-pick -x`. Everything else passes untouched: plain commits, reverts, rebases, picks made with `-x`, picks of a commit that another branch, a remote-tracking branch or a tag also holds (for example a backport of a commit on main), and picks made inside a linked worktree. The last class is the narrowing of T-986: the first form of the guard refused any commit reachable from a linked worktree's HEAD, which also caught ordinary backports. After its own check the hook runs an executable `.claude/hooks/prepare-commit-msg.local`, if you have one, with the same arguments, and a non-zero exit from it is the hook's exit; the installer never writes that file, and one that is not executable is skipped with a warning. When `.claude/hooks/prepare-commit-msg` already exists and is not the framework's (it has no framework marker line, is a symbolic link or other non-regular file, or cannot be read), install and `--update` leave it untouched and print one `kept` notice line, and in that case the guard is not installed until you move the file aside; move your own check into `prepare-commit-msg.local` and run `--update` again. Three bypasses are accepted residuals: a hand-typed pick that carries the record flag `-x`, `git cherry-pick -n` followed by `git commit`, and a raw `git merge`. One limit is stated: a commit whose only other holders are branches checked out in linked worktrees is treated as linked-worktree work. `docs/core/BOOTSTRAP_GUIDE.md` has a new "Prepare-commit-msg hook" section.
- **The computed next action in the session brief now names who acts next; `--update` replaces the installer-managed `.claude/rules/process-state.md`, so a local edit to it is lost, nothing in this change moves the validator's exit code, and no adopter workaround stops being accepted** (T-977, adopter-reported) — no project script is replaced, because the change is in the framework's `scripts/mavp-operator-agent.js`, which runs from the framework installation, and the project copy of that script was retired in 0.59.0. A computed next action reads `T-NNN → <actor> → <action>`, and the actor used to be the task's owner whichever step the task had reached. It is now the next lifecycle actor for the task's status: `dev_done`, `ux_passed` and `security_passed` give `main_agent` with the action `promote from <status>: <title>`, `ready_for_qa` and `qa_in_progress` give `qa`, `ux_review` gives `ux`, and `security_review` gives `security-reviewer`; every other status (`planned`, `in_progress`, the `*_needs_fix` statuses and any unrecognised one) keeps the task's owner and title as before. When a stored `next_action` is set aside because the task it names depends on unfinished work, the computed action now picks among those unfinished dependencies first. A stored directive that names an eligible task still wins verbatim. The change to the `--agent` JSON is additive: no key is renamed or removed. The edit to `.claude/rules/process-state.md` is the description of this computed action in its `next_action` paragraph.
- **`--set-status` with `--commit` no longer rewrites prose that follows a `commit:` key, and a task field with an empty value no longer swallows or deletes the line after it** (T-974, T-975, adopter-reported) — the validator's exit code does not move, no installer-managed file is replaced (the scripts arrive with the framework install), and no adopter workaround stops being accepted. For the first part (T-975), only a hash-shaped commit declaration is now replaced in place: the first `commit:` key followed by 7 to 40 hex characters ending at a word boundary, which is the grammar the validator's own commit reader uses and is now a single shared definition in `scripts/mavp-operator-lib.js` that both read, together with an optional `branch:` token right after it. Punctuation attached to the old hash or branch name survives. When the text after `commit:` is anything else (prose such as a description of a merge, a single word such as `pending`, a hash in backticks), it is kept byte for byte, the new `commit: <hash> branch: <name>` pair is appended after it, and the command prints one `Evidence commit text kept:` line naming the task, so the existing text is no longer replaced by the hash. Evidence with no `commit:` key still gets the pair appended with no line. One boundary remains: a prose word that is itself 7 to 40 hex characters directly after the key is still read as a hash, exactly as the validator reads it. `--merge-task` writes its own Evidence line and does not use this rule. For the second part (T-974), the shared helper in `scripts/mavp-operator-lib.js` that reads and rewrites one field of a task block treated an empty-value field (for example `- **Evidence:**` with nothing after the colon) as if the next line were its value, so it could read that line as the field's text or overwrite it, losing a Notes line or gluing the next task heading on; an empty-value field now stays empty and the line after it is neither read nor changed.
- **`--update` replaces the installer-managed `.claude/rules/execution-log.md`, so a local edit to it is lost; the worktree-integration instructions now name `--integrate`, and a new decision record, DR-026, records the integration guard and the push journal** (T-969, T-973) — nothing in this change moves the validator's exit code and no adopter workaround stops being accepted. The edit to that rule is one added sentence in its gate-output quoting convention: a push missing from `EXECUTION_LOG.md` is quoted from the journal entry the session brief lists under `Unlogged pushes`. That journal is written only in the framework's own repository (see the push-journal entry below), so in an adopter project the sentence describes a record your project does not produce. `CLAUDE.md` and the files under `docs/core/` are not installer-managed and are not replaced. In `CLAUDE.md`'s worktree-integration convention and in `docs/core/ORCHESTRATION_RULES.md` (the section "Worktree integration — Main Agent"), integrating a worktree developer's commit is now stated as `./scripts/mavp-operator --integrate`, not a hand-typed `git cherry-pick` or `git merge`; the commit hash to record as `commit:` evidence is the one on the `integrated:` line it prints; a range is written `first^..tip`; `--integrate --branch <name>` and its refusal before any pick of a source worktree with uncommitted files are described; and the staged-index refusal is described next to the `git checkout HEAD -- <path>` backstop. DR-026 in `docs/core/DECISIONS.md` records why the guard is a `prepare-commit-msg` hook and not a tool-call interception hook, an environment-marker guard or a detective-only advisory (the three rejected routes), the three accepted bypasses and the T-986 narrowing. `docs/core/BOOTSTRAP_GUIDE.md` lists the new hook among the framework-managed files, `docs/core/OPERATOR_COMMANDS.md` documents the `--agent` field added by the journal, and the maintainers' gate ledger gained a note on the raw-git integration row.
- **README.md's install list and its re-sync step were corrected to say that the installer copies the wrapper only (the `scripts/mavp-operator` script) and that every command, session start and the end-of-session ritual included, runs from the framework installation** (T-959) — the correction shipped in release 0.59.0, whose frozen section does not mention it, so this note is late; it changes no behaviour, and nothing in it moves the validator's exit code, replaces an installer-managed file or stops accepting an adopter workaround.
- **Framework-internal: `--update` replaces the installer-managed `.claude/hooks/pre-push`, so a local edit to it is lost, and the canonical repository's pre-push gate now writes a push journal** (T-972) — nothing in this change moves the validator's exit code and no adopter workaround stops being accepted. The hook's printed output and exit codes are unchanged; it now reads git's pushed-ref lines from standard input once and hands them to the suite-receipt checker, which appends one JSON line per evaluation (the outcome `passed`, `refused` or `skipped` and the gate's literal output line) to `.mavp/push-journal.jsonl`. The journal is written in the framework's own repository only, because the checker decides whether it is running in the canonical repository and an adopter project holds no copy of the checker; the file is untracked and listed in `.gitignore`, and a failed write never changes the hook's output or exit code. The `--agent` JSON gains an additive `unlogged_pushes` array, omitted when empty, and the session brief lists each such push under an `Unlogged pushes` note: a passed branch push whose `old..new` range `EXECUTION_LOG.md` does not quote, as `{time, ref, old, new, gate_line}`. Refused and skipped evaluations, non-branch refs, a branch's first push and a deletion are never listed. No key of the `--agent` JSON is renamed or removed.
- **Framework-internal: a push whose only non-state change is the maintainers' gate ledger no longer needs a second full test run and starts no CI run** (T-963, T-964, T-955) — `--update` replaces the installer-managed `.claude/rules/scripts.md`, which gained one bullet in this change, so a local edit to it is lost; nothing here moves the validator's exit code and no adopter workaround stops being accepted. The gate ledger is `docs/core/GATE_LEDGER.md`, the file in which this repository's maintainers journal each pre-push gate verdict; it is now listed under both `on.push.paths-ignore` and `on.pull_request.paths-ignore` in `.github/workflows/ci.yml`, so a change to that file alone does not trigger the CI workflow. A new guard test, `scripts/test-ci-paths-ignore-guard.js`, runs on every test run and pins three things: both `paths-ignore` lists stay equal to the pinned eight entries, no path classified as shipped in the publish manifest matches any entry, and every script and hook that mentions the ledger by name is on a pinned list. The suite-receipt paragraph in `docs/core/ORCHESTRATION_RULES.md` was corrected in the same change (T-964). Residual risk: the guard cannot see a script that walks the whole file tree, or one that reads the ledger through git, without naming it, so a new reader of that kind would not be caught.
- **Framework-internal: the publish manifest gained one exclude entry for the root-cause record `docs/rca/2026-12-raw-git-integration-boundary.md`** (T-968) — nothing in this change moves the validator's exit code, replaces an installer-managed file or stops accepting an adopter workaround, and nothing changes for adopters. The entry keeps that record, this repository's own analysis of the raw-git integration boundary behind the guard above, out of the published build.
- **Framework-internal: the publish manifest gained one exclude entry for the audit document `docs/audits/2026-12-suite-receipt-release-rerun.md`** (T-955) — nothing in this change moves the validator's exit code, replaces an installer-managed file or stops accepting an adopter workaround, and nothing changes for adopters. The entry shipped in release 0.59.0, whose frozen section does not mention it, so this note is late: it keeps that audit document, an internal record of this repository, out of the published build.

## [0.59.0] — 2026-12-10

**Notes for adopters:** one change is breaking for a command line you may have written, nothing changes a project file format, and no existing project state moves the validator's exit code or produces a new exit 2 (the exit code that means repair required and blocks a commit). The breaking change is `--check` (T-961): given together with `--update`, `--hooks-only` or `--strip` it now reports status only and performs none of them, where 0.58.0 and earlier performed the other mode, so a command line that relied on that pair to update must drop `--check`. The fix: on 0.58.0 and earlier, a project whose `package.json` declares `"type": "module"` could not run `--agent`, which covers session start (`/session-start` and the `SessionStart` and `PostCompact` hooks, all of which call `./scripts/mavp-operator --agent`), or `--close-session`, because both failed with `ReferenceError: require is not defined in ES module scope` (T-956). Upgrade step: update the framework checkout, then run `./scripts/mavp-operator --install --update .` from the project; this works from an affected project, because the installer runs from the framework installation and not from a project copy (T-956). `--update` replaces the installer-managed wrapper `scripts/mavp-operator`, so a local edit to it is lost, and it removes `scripts/mavp-operator-agent.js` and `scripts/mavp-operator-close-session.js` from the project, so commit the deletion; it leaves the two copies in place, and its output says so, when the project's `scripts` directory is a symbolic link, and it reports a copy it cannot remove and carries on, and in both cases the new wrapper no longer runs them (T-956, T-961). `--agent` and `--close-session` now always run the installed framework's version, so a framework update reaches them without `--update`; the workarounds of hand-editing the wrapper, adding a `scripts/package.json` or making `.cjs` copies are no longer needed, and the installer does not remove a hand-added `scripts/package.json` or hand-made `.cjs` copies, only the two named files (T-956). The `--apply-decomposition` command accepts a new optional `output_doc` key in a decomposition block, so an exploration task registered with it no longer starts at the `exploration_missing_output_doc` warning, and the installer-managed `.claude/agents/architect.md` is replaced on the next `--update`, so a local edit to it is lost (T-957, T-958); that warning is a warning only, exit 1 at worst, and no existing project state changes the validator's exit code.

- **`--agent` and `--close-session` now work in a project whose `package.json` declares `"type": "module"`; `--update` replaces the installer-managed wrapper `scripts/mavp-operator` and deletes two project files, `scripts/mavp-operator-agent.js` and `scripts/mavp-operator-close-session.js`, so a local edit to any of the three is lost** (T-956) — nothing in this change moves the validator's exit code. A project that declares `"type": "module"` makes Node load every `.js` file as an ES module (the newer JavaScript module format, which has no `require`), and the two project copies were written the older way, so session start and `--close-session` failed with `ReferenceError: require is not defined in ES module scope`. The generated wrapper now dispatches both flags to the framework installation like every other flag, so the project holds no copy of either script: a fresh install no longer creates the two files, and `--update` removes them, printing `removed  scripts/mavp-operator-agent.js (legacy project-local copy — now dispatched from the framework installation)` and a matching line for the close-session copy. The removal is skipped on a self-install, when the target holds `scripts/mavp-operator-lib.js` (a framework source tree), and when `--update` leaves the wrapper in its old form because its refusal guard fired. Run on a fresh `"type": "module"` project, `scripts/` holds only the wrapper, `--agent` and `--agent --brief` exit 0 and the `SessionStart` hook exits 0; the documented upgrade, `./scripts/mavp-operator --install --update .`, run through an old-form wrapper (which still works, because `--install` already runs from the framework installation), removed both copies and `--agent` then exited 0. Because the wrapper runs the installed framework's version, a framework update reaches both flags without `--update`. Commit the two deletions after updating. A hand-edited wrapper, a hand-added `scripts/package.json` and hand-made `.cjs` copies, the workarounds for the failure, are no longer needed; the installer does not remove a hand-added `scripts/package.json` or `.cjs` copies.
- **An existing command line changes behaviour: `mavp-install --check` (and `./scripts/mavp-operator --install --check`) now writes nothing in every flag combination, where 0.58.0 and earlier performed the other mode when `--check` was given with `--update`, `--hooks-only` or `--strip`; `--update` also now leaves the two legacy copies alone when `scripts` is a symbolic link and reports a copy it cannot remove** (T-961) — nothing in this change moves the validator's exit code or replaces an installer-managed file. Given with `--update`, `--hooks-only` or `--strip`, `--check` now prints `--check writes nothing: --update not performed; reporting status only.` (naming the mode it ignored) and runs as a plain `--check`, exit 0 when the project is bootstrapped and 1 when it is not, so a command line that relied on `--check --update` (or the same with the other two modes) to update must drop `--check`. When the project's `scripts` entry is a symbolic link, `--update` leaves `scripts/mavp-operator-agent.js` and `scripts/mavp-operator-close-session.js` in place and prints `skipped  scripts/{mavp-operator-agent.js,mavp-operator-close-session.js} (scripts/ is a symbolic link — legacy copies left alone)`. A copy that cannot be removed is reported, for example `could not remove  scripts/mavp-operator-agent.js (EACCES — left in place)`, and `--update` continues and exits 0. In the symbolic-link case and the cannot-remove case the rewritten wrapper no longer runs the copy.
- **`--apply-decomposition` accepts a new optional `output_doc:` key in a decomposition block, so an exploration task no longer starts at the `exploration_missing_output_doc` validator warning** (T-957) — no existing project state changes the validator's exit code (the warning is exit 1 at worst, and a block without the key behaves as before), no installer-managed file is replaced and no adopter workaround stops being accepted. The key is written as the `- **Output doc:**` field of the task in `BACKLOG.md` when the task is registered, and also when `--apply-decomposition` re-scopes registered tasks with `--onto`.
- **The installer-managed `.claude/agents/architect.md` is replaced on the next `--update`, so a local edit to it is lost; it gains a rule to emit `output_doc` for exploration tasks, and a new decision record, DR-025, records that adopter installs hold the wrapper only** (T-958) — nothing in this change moves the validator's exit code or stops accepting an adopter workaround. `CLAUDE.md` and `docs/core/BOOTSTRAP_GUIDE.md` are corrected to match that decision. The new architect rule is the architect-side half of the `output_doc` key above.

## [0.58.0] — 2026-12-08

**Notes for adopters:** no project file format and no existing state changes, but one input that was accepted before is now refused, and no change moves the validator's exit code for any project state or produces a new exit 2 (the exit code that means repair required and blocks a commit). The refused input is a move into `merged`, `runtime_verified`, `deployed_dev` or `deployed_prod` whose resulting Evidence (the task's evidence block in `TASK_STATUS.md`) lacks the field the validator requires: `commit:`, or `infra:` for an infra-only task, or the artifact field of an `artifact`-type task (T-945, T-949). The validator was run old against new on 72 fixtures (those four statuses, the three verification types `manual`, `artifact` and `unit`, and six Evidence values) and gave the same exit code in all 72, 12 at exit 0, 28 at exit 1 and 32 at exit 2, with identical findings; what changes is that six commands, `--set-status`, `--update-status`, `--update-task`, `--merge-task`, `--rescope-task` and `--close-session`, stop writing the state that used to produce exit 2 (T-945, T-949). The command exit codes move as follows, checked old against new on a scratch project holding one `manual` task at `qa_passed` with placeholder Evidence: `--set-status` goes from exit 2 to exit 1, `--rescope-task` from exit 2 to exit 1, `--update-status` stays at exit 1 but no longer writes, `--update-task` goes from exit 0 to exit 1, and `--close-session --mark-merged` run non-interactively goes from exit 0 to exit 1 with no session commit, while `--merge-task` refuses as its entry states and was not run in that check; a script that relied on `--update-task` or `--close-session --mark-merged` succeeding on such a task now stops, and the same move with `--commit <hash>` is unchanged at exit 0 (T-945, T-949). Exit 1 alone does not identify a refusal, because `--set-status` also exits 1 after a successful write when the validator is drifting; the refusal line ending `No files were written.` is what identifies it. `--update` rewrites two installer-managed files, so a local edit to either is lost: `.claude/agents/marketer.md` (T-938) and the project copy of `scripts/mavp-operator-close-session.js` (T-949); no other agent spec, no skill, no rule, neither hook and not the project copy of `scripts/mavp-operator-agent.js` changes. Upgrade steps: the refusal in `--set-status`, `--update-status`, `--update-task`, `--merge-task` and `--rescope-task` arrives with the framework install, because a project holds no copy of those scripts, while the `--close-session` refusal reaches a project only after `mavp-install.js --update` (until then `--close-session --mark-merged` still exits 0 and commits the task without the field); a project that added tool grants by hand (permission entries such as `Bash(python3 *)` on an agent spec's tools line) declares them in the new `.claude/project-agent-tools.json` before its next `--update`, because an undeclared grant is still removed, now with a line naming it (T-946); and a project keeping its own `.claude/agents/marketer.md` renames it to the `project-` prefix first, because `--update` overwrites a same-named file. The grant file moves an exit code only when it is invalid: with no grant file nothing changes, and with an invalid one `--update` and `--check` (the preview of an update) exit 1 and write nothing where they exited 0, and `--check-sync` (the installed-spec drift check) exits 1 where every other drift still exits 0 (T-946, T-947, T-950, T-951); the installer reads the file too and, as its entry states, an invalid file refuses the run with exit 1 and nothing written. No adopter workaround stops being accepted, and re-adding a grant by hand after every update becomes unnecessary once the grant is declared. The last entry (T-933) is framework-internal and late, and the live re-probe of the `marketer` wording (T-944) has not been run, so no result is reported.

- **`--set-status`, `--update-status`, `--update-task`, `--merge-task`, `--rescope-task` and `--close-session` (its `--mark-merged` flag and its interactive merged choice) now refuse an input they accepted before: a move into `merged`, `runtime_verified`, `deployed_dev` or `deployed_prod` whose resulting Evidence lacks the field the validator requires, which an adopter hit twice in one session** (T-945, T-949) — the refusal replaces a write that left the validator at exit 2 (repair required) with a refused command that writes nothing, so a project that used to reach that exit 2 through these commands no longer does, once the refusal reaches it: `mavp-install.js --update` replaces the project copy of `scripts/mavp-operator-close-session.js`, the `--close-session` refusal reaches a project only after that update, and the refusal in the other five commands arrives with the framework install. The required field is `commit:` (or `infra:` for infra-only tasks, or the artifact field for an `artifact`-type task), and the refusal names `--commit` as the route. `--set-status` and `--update-status` exit 1 with zero writes, and the refusal line reads `T-9001 (verification type: manual) cannot move to merged: Evidence lacks the required field - accepted field(s): commit: (or infra: for infra-only tasks). Commit the work first, then re-run with --commit <that commit's hash>. No files were written.` The old failure was a dead end: `--set-status T merged` without the field wrote the task, the validator then failed with `merged_missing_commit_field` (exit 2), and the pre-commit hook blocked the very commit that would supply the hash, so the repair recorded the previous, unrelated commit; `--update-status` reached the same state. `--rescope-task` with `--status merged`, `runtime_verified`, `deployed_dev` or `deployed_prod` reached the same dead end for a task whose resulting `TASK_STATUS.md` Evidence lacked the field, including a task with no entry yet, and now exits 1 with no write instead of exiting 2 with the validator finding. The other three commands no longer record a merged task without the field: `--close-session --mark-merged` run non-interactively is refused whole (exit 1, nothing written, no session commit) where it used to exit 0 and commit a merged task, and the interactive merged choice declines just that task; `--update-task` and `--merge-task` move the task to Recently completed tasks, which the validator's merged-evidence check does not read, so their refusal is the only check on that path.
- **`mavp-install.js --update` now reads a new adopter-owned file, `.claude/project-agent-tools.json`, refuses the run when that file is invalid, and still removes an undeclared hand-added tool grant but now names it, which replaces the workaround of re-adding a grant by hand after every update** (T-946, T-947, T-950, T-951) — `--update` replaces the installer-managed agent specs under `.claude/agents/`, so a grant you added to one by hand is still lost unless it is declared in the new file. Before this change `--update` copied every shipped agent spec over the adopter's file and silently dropped a hand-added grant such as `Bash(python3 *)` on `developer` and `qa`, after which a pytest project could no longer run its tests; it recurred on two releases for one adopter. The file is never written by the installer, and the installer, `--update`, `--check` and `--check-sync` all read it. It is validated before any write, and an invalid file refuses the run with exit 1 and nothing written. An undeclared grant is named when it is removed: `removed  .claude/agents/developer.md: tool grant "Bash(rm -rf /tmp/x)" is not declared in .claude/project-agent-tools.json (add it there to keep it across --update)`; a declared grant is reported as applied: `grant    developer: "Bash(python3 *)" (applied from .claude/project-agent-tools.json to .claude/agents/developer.md)`. The file is refused when it holds a grant for a tool on the role's deny-tools line, a name the installer lists with a denied tool (`Task`, `Workflow` and `RunWorkflow` where `Agent` is denied; `MultiEdit` and `NotebookEdit` where `Edit` or `Write` is denied; `PowerShell`, `Monitor`, `REPL` and `Eval` where `Bash` is denied), a role key that is not a shipped spec, a line break, a control or text-direction character, or any other character outside printable ASCII (entries are printable ASCII only), and when the grant file is a symbolic link or not a regular file. `--check-sync` reports no drift for a spec that differs only by declared grants, reports a declared grant missing from an installed spec, and now exits 1 when the grant file has a refused problem; other drift still exits 0. The new section "project tool grants" in `docs/core/BOOTSTRAP_GUIDE.md` documents the file.
- **The installer-managed file `.claude/agents/marketer.md` is replaced on the next `--update`, so a local edit to it is lost; the `marketer` role spec now fixes the heading of its report's delta section as the literal words "Record delta" and says a docs role copies that section verbatim into the marketing record, with neither the marketer nor the Main Agent writing or editing it** (T-938; the live re-probe of this wording is task T-944, whose result is not reported here) — a project that keeps its own variant under that name renames it to the `project-` prefix before updating, as described in the 0.57.0 entry that added the role.
- **Framework-internal: the publish manifest gained one exclude entry for the harness probe record `docs/audits/2026-11-subagent-turn-budget-hook-probe.md`** (T-933) — nothing in this change moves the validator's exit code, replaces an installer-managed file or stops accepting an adopter workaround, and nothing changes for adopters. The entry was added in release 0.57.0, whose frozen section does not mention it, so this note is late: it keeps the probe record, this repository's own measurement of sub-agent hook reach, out of the published build.

## [0.57.0] — 2026-11-28

**Notes for adopters:** nothing here is breaking, and no change moves the validator to a new exit 2 (the exit code that means repair required and blocks a commit). The validator's exit code does move in one case, the new `verified_at_missing` warning (T-926), checked old against new on 24 single-task fixtures in real git repositories with no fixture going from exit 0 or exit 1 to exit 2: an Active Wave task marked `Requires ux: true` (a task that changes something a user sees) whose `TASK_STATUS.md` Evidence holds no `verified_at` token goes from exit 0 (healthy) to exit 1 (drifting, a non-blocking warning) at `qa_passed`, `merged`, `runtime_verified`, `deployed_dev` and `deployed_prod`, including a merged task whose record sits under Recently completed tasks, so the first `--validate` after you take this release can report a warning your project did not have before. The same task with the token stays at exit 0; a `deploy_verified_at` token alone and a bold-label form of the token (`**verified_at:** <hash>`) both go from exit 0 to exit 1, so neither counts; and a task at `ux_passed` or `ready_for_qa`, a task without `Requires ux: true`, a deferred or deprecated task and a merged task in an archived wave stay at exit 0, as do fixtures already at exit 1 or exit 2 for another reason. To clear the warning, add the plain, unbolded token `verified_at: <hash>` to the task's Evidence, naming the commit the final verification pass ran on. `--update` rewrites these installer-managed files, so a local edit to any of them is lost: `.claude/agents/ux.md` (T-930), `.claude/agents/architect.md` (T-929, T-931), `.claude/agents/analyst.md` (T-931), `.claude/skills/spawn-brief/SKILL.md` (T-931, T-932, T-935), `.claude/rules/process-state.md` (T-924), `.claude/rules/backlog.md` (T-928) and the project copy of `scripts/mavp-operator-agent.js` (T-924); it also adds one new file, `.claude/agents/marketer.md` (T-935). The generated `scripts/mavp-operator` wrapper, the close-session copy and both hooks come out of `--update` unchanged, and a project holds no copy of the validator, the shared library, the `--set-status` script or the `--apply-decomposition` script. Upgrade steps: the changes in those files reach a project only after `mavp-install.js --update`, while the validator warning (T-926), the `--set-status` change (T-923), the `--apply-decomposition` field (T-925) and the shared library arrive with the framework install; a project keeping its own `.claude/agents/marketer.md` renames it to the `project-` prefix before updating, because `--update` overwrites a same-named file. One adopter workaround stops being accepted: editing the `model:` line in the frontmatter of a shipped role spec no longer works, because `--update` rewrites that frontmatter and the edit is lost, and the project standing override in a project-owned `.claude/rules/project-*.md` file replaces it (T-932). Behaviour changes: `--set-status` no longer writes `needs_fix_rounds: 0` in front of a real count kept in a sub-bullet of Evidence, and prints a non-blocking reminder of the open tasks that depend on a task moving into a late status (T-923); the session brief prints `Stored next action not used: <stored> — <reason>` when a computed next action won over the stored one, and the `--agent` JSON gains a `next_action_displaced` key with the same facts (T-924); and `--apply-decomposition` writes the `proposed_solution:` line of the architect's block into the registered task (T-925). The process docs and role specs change as follows: a production deploy re-runs every test runner the acceptance criteria name on the exact commit being deployed (T-928), a new visible surface whose layout is still open starts with two or three rendered variants and the operator's pick (T-929), the `ux` role reads one state per turn when a screen has more than about 20 images (T-930), and the spawn rules cover the brief's base floor, sibling-repository revisions, cap-hit recovery and image-review sizing (T-931). The optional `marketer` role (T-935, T-936, T-937) holds no gate, and a project that never spawns it is unaffected. The last entry (T-927) is framework-internal and changes nothing in an adopter project.

- **A new validator warning, `verified_at_missing`, tells you when a visible-surface task reached `qa_passed` or a finished status with no record of which commit the final verification ran on** (T-926) — it moves the validator's exit code from 0 to 1 (drifting) for an affected project and never to 2, so the first `--validate` after you take this release can report a warning your project did not have before; no installer-managed file is replaced and no adopter workaround stops being accepted. It fires for an Active Wave task with `Requires ux: true` at `qa_passed` or any terminal status whose `TASK_STATUS.md` Evidence has no `verified_at:` token; a `deploy_verified_at:` token does not count, because it names a different commit. To clear it, add `verified_at: <hash>` to the task's Evidence, naming the commit the final verification pass ran on. It is the validator half of the change that also adds the pre-deploy re-run rule below.
- **New optional `marketer` sub-agent role: `mavp-install.js --update` and a fresh install now add a new installer-managed file, `.claude/agents/marketer.md`, and `--update` overwrites a same-named local file, so a project keeping its own variant renames it to the `project-` prefix before updating** (T-935 the role spec, T-936 the process docs, T-937 the live-spawn measurement) — nothing in this change moves the validator's exit code and no adopter workaround stops being accepted. The role is optional and holds no gate: no task needs it to pass, and a project that never spawns it is unaffected. It is report-only: it drafts posts, analyses, plans and experiment designs and hands them back, and it never publishes, launches or spends; its tool list has no Edit, Write or Bash, so it cannot change a file or run a command. It runs on the worker default model (`sonnet`), with an `opus` escalation for the strategy and experiment modes; a project that wants another model family for it sets one with the project standing override described in the model-override entry below. The turn cap of 40 and the default model are estimates resting on one adopter's two passes, not on a measured distribution, so treat both as provisional. The brief templates gain two fields, Mode and Marketing record, which live in the installer-managed `.claude/skills/spawn-brief/SKILL.md` that `--update` replaces, and a new decision record (DR-024 in `docs/core/DECISIONS.md`) records why the role exists and gives an admission test that any further business-function role has to pass. The live-spawn measurement spawned the role twice on its default model in the session that shipped it, with no restart needed: a material-mode pass produced a post using only the facts it was given and respected the stated claim limits, and an analysis-mode pass given no data refused to invent a result and ended blocked; both used 0 of the 40 tool calls. One wording miss was found (the marketing-record wording names who writes the record) and is queued as a spec fix for the next release.
- **A project's operator can now fix a role's model or effort for that project in a project-owned rules file, and the framework stops accepting the old workaround of editing `model:` in an installer-managed spec** (T-932) — it replaces the installer-managed `.claude/skills/spawn-brief/SKILL.md`, so a local edit to that file is lost, and nothing in this change moves the validator's exit code. The workaround that stops being accepted is changing the `model:` line in the frontmatter of a shipped `.claude/agents/<role>.md`: `--update` rewrites that frontmatter, so the edit was silently lost at the next update. The supported channel is a project-owned `.claude/rules/project-*.md` file (a file `--update` never touches) stating the model or effort for the role; the Main Agent applies it as the override at spawn time, and the brief's Model field now admits such a family. Project-owned roles live under `.claude/agents/project-*.md` and never under the bare name of a shipped role, which `--update` would overwrite.
- **`--set-status` no longer writes `needs_fix_rounds: 0` in front of a real count, and prints a reminder when a task moves into a late status that other tasks or a deployment depend on** (T-923) — nothing in this change moves the validator's exit code (the stamp now fires less often, which removes one source of the `conflicting_needs_fix_rounds` finding), no adopter workaround stops being accepted, and no installer-managed file is replaced, because the `--set-status` script and the shared library both arrive with the framework install. When a task went to `merged` the command stamped a `needs_fix_rounds: 0` unless it saw a count, but it did not read the whole Evidence field the way the validator does, so a real count kept in a sub-bullet could be missed and the zero written in front of it. It now reads the whole field the way the validator does, sub-bullets included; a count that sits only in Notes still gets the zero, plus a line on stdout saying so. The new reminder is non-blocking: when a task moves into `qa_passed`, `merged`, `deployed_dev` or `deployed_prod`, the command prints every open task whose acceptance criteria cite the moved task's id (with the sentence that does) and the moved task's own Prod prerequisites, so a dependency written in prose is not forgotten.
- **The session brief now says when the stored next action was not used, and why** (T-924) — nothing in this change moves the validator's exit code, no adopter workaround stops being accepted, and `--update` replaces the project copy of `scripts/mavp-operator-agent.js` and the installer-managed `.claude/rules/process-state.md`. A stored `next_action` loses to a computed one when, for example, it names a task that now depends on another (`depends on T-4 (qa_passed)`), and the brief showed the computed action with nothing to say the stored one had been set aside. The `--agent` JSON gains `next_action_displaced` with the keys `stored`, `task` and `reason`, and the printed brief adds `Stored next action not used: <stored> — <reason>`. Which action wins is unchanged.
- **Before a production deploy, the process docs now require a re-run of every test runner the acceptance criteria name, on the exact commit being deployed** (T-928, DR-022) — nothing in this change moves the validator's exit code and no adopter workaround stops being accepted; `--update` replaces the installer-managed `.claude/rules/backlog.md`, in which the UX review bullet now also lists `verified_at_missing`. For each task first reaching production in the release, the runners its criteria name run once on the deployed commit (one run covers the whole release; the UX and QA passes are not repeated), and a red runner stops the deploy. A new optional evidence key, `deploy_verified_at: <hash>`, records that commit and is separate from `verified_at:`. The Hold paragraph is corrected: the `Hold:` field is implemented, where the text had said it was not. `docs/core/BOOTSTRAP_GUIDE.md` gains a note for deploy workflows that do not run the unit test runner, since the re-run applies to them as well.
- **Spawn rules change in five places, so a brief's baseline, sibling-repository claims, cap-hit recovery and image-review sizing follow a stated rule** (T-931) — nothing in this change moves the validator's exit code and no adopter workaround stops being accepted; `--update` replaces the installer-managed `.claude/skills/spawn-brief/SKILL.md`, `.claude/agents/architect.md` and `.claude/agents/analyst.md`, so a local edit to any of them is lost. The Base floor in a brief is now taken from the fetched remote-tracking ref, with the local base branch fast-forwarded to it first; a project with no remote uses the local head and says so in the brief. A brief that carries the state of a sibling repository includes a revision line naming the commit that state was read at, and the architect and analyst label every claim about a sibling repository with its revision, so a stale read can be told from a current one. The cap-hit triage gains a resume message for the roles that produce files (developer, product-docs, technical-writer, frontend-design, ui-designer), so a turn-capped producer is resumed on its unfinished items instead of re-briefed from scratch. UX spawns are sized at about 40 to 45 images per frame-set group.
- **For a new visible surface whose composition is open, the process docs now default to variants first, and the architect spec carries the matching decomposition rule** (T-929, DR-023) — nothing in this change moves the validator's exit code and no adopter workaround stops being accepted; `--update` replaces the installer-managed `.claude/agents/architect.md`, so a local edit to it is lost. A landing page, an onboarding screen or a new email, where the layout itself is undecided, now starts with two or three rendered variants as one frame set, one `ux` comparison and the operator's pick; the content acceptance criteria are written after the pick. The default can be waived with a stated reason, and no new task status is added.
- **The `ux` role now reads one state per turn, writing its ledger line before the next state, when a screen has more than about 20 images** (T-930) — nothing in this change moves the validator's exit code and no adopter workaround stops being accepted; `--update` replaces the installer-managed `.claude/agents/ux.md`, so a local edit to it is lost. Above roughly 20 images per screen the role writes its ledger line for a state before it opens the next one; at or below that size it still reads a whole screen per turn, and the cap of 50 images is unchanged.
- **`--apply-decomposition` now carries a `proposed_solution:` line from the architect's block into the task, including when it re-scopes registered tasks with `--onto`** (T-925) — nothing in this change moves the validator's exit code or replaces an installer-managed file (the script arrives with the framework install), and no adopter workaround stops being accepted. A `proposed_solution:` line in a decomposition block is written as a Proposed solution field when the task is registered, and replaces the existing field under `--onto`. A block without the line behaves as before. `docs/ARCHITECT_OUTPUT.md` and `docs/core/OPERATOR_COMMANDS.md` describe the field.
- **Framework-internal: the installer's test now pins that a project's own `.claude/agents/project-*.md` files survive `--update` unchanged** (T-927) — nothing in this change moves the validator's exit code, replaces an installer-managed file or stops accepting an adopter workaround, and the installer behaves exactly as before. The test checks that such a file comes through `--update` byte for byte, and that the framework itself ships no agent file with the `project-` prefix, so the prefix stays reserved for adopters.

## [0.56.0] — 2026-11-17

**Notes for adopters:** nothing here is breaking, no adopter workaround stops being accepted, and no change moves the validator to a new exit 2. The validator's exit code does move in a few cases (T-907), checked old against new on 16 single-task fixtures with no fixture going from exit 0 to exit 2: a `runtime_verified` task in the Active Wave and in Active tasks with reachable commit evidence goes from exit 2 to exit 0; without commit evidence it stays at exit 2 and the finding is renamed from `missing_in_backlog` to `merged_missing_commit_field`; a `runtime_verified` entry in Recently completed tasks goes from exit 1 to exit 0; a `Requires ux` task whose Evidence holds a bold `**ux:**` label followed by content goes from exit 1 to exit 0; and an Active Wave `runtime_verified` task with no `TASK_STATUS.md` record anywhere goes from exit 0 to exit 1, a non-blocking warning. `--update` rewrites these installer-managed files, so a local edit to any of them is lost: `.claude/agents/developer.md` (T-914), `.claude/agents/security-reviewer.md` (T-915), `.claude/rules/process-state.md` (T-913), the project copy of `scripts/mavp-operator-close-session.js` (T-907, T-911, T-917), the project copy of `scripts/mavp-operator-agent.js` (T-917) and the generated `scripts/mavp-operator` wrapper (T-909, T-912). Upgrade step: the fixes in those files reach a project only after `mavp-install.js --update`, while the validator, the shared library, `--set-status`, `--close-wave`, `--apply-decomposition`, the other dispatched scripts and the installer itself arrive with the framework install. The `--help` changes: both wrappers print help and dispatch nothing when any argument is `--help`, in any position, and `--install --help` no longer bootstraps the current directory (T-909); every operator script the wrapper dispatches now handles `--help` itself when run directly, so an argument that is exactly `--help` is no longer passed through as a value, and the three setters that used to store the text `--help` no longer do (T-917); and `node scripts/mavp-install.js --help` or `-h` prints usage instead of running an install (T-918). Other behaviour changes: `--close-wave` on a parked wave writes `Wave-Goal: parked — <reason>` and moves a non-empty goal to a separate `Parked-Goal:` trailer (T-910); the `--close-session` table judges a cross-repo task's evidence commit in the repository that holds it (T-911); `--set-status --commit` prints a line naming the evidence commit it replaced (T-908); `--apply-decomposition` gains the `--onto LIST` option to re-scope registered tasks in place (T-912); and the `security-reviewer` turn cap moves from 40 to 70 (T-915). The process docs also state that a blocking review finding keeps that stage's passed status unbooked (T-914) and add guidance on shared-checkout pushes, budget units and feedback evidence (T-913), none of it mechanically enforced. The last entry (T-919) is framework-internal and changes nothing in an adopter project.

- **The validator now treats `runtime_verified` as a completed status everywhere, and accepts a bold `**ux:**` evidence label** (T-907) — it moves the validator's exit code in a handful of cases, and `--update` rewrites the project copy of `scripts/mavp-operator-close-session.js`, so a local edit to it is lost; no adopter workaround stops being accepted. The validator did not know `runtime_verified`, although `--set-status` accepted it and `docs/core/TASK_LIFECYCLE.md` documents it, so a task carrying it in the Active Wave failed as `missing_in_backlog` (exit 2) and blocked commits. Checked old against new on 16 single-task fixtures, no fixture moved from exit 0 to exit 2. A `runtime_verified` task in the Active Wave and in Active tasks with reachable commit evidence goes from exit 2 (`missing_in_backlog`) to exit 0; without commit evidence it stays at exit 2 and the finding is renamed `merged_missing_commit_field`; a `runtime_verified` entry in Recently completed tasks goes from exit 1 to exit 0; an Active tasks entry whose evidence hash is unreachable goes from exit 2 to exit 1 (`commit_unreachable`); and a `Requires ux` task whose Evidence holds a bold `**ux:**` label followed by content goes from exit 1 (`ux_evidence_missing`) to exit 0 (an empty bold label still fires). The one move from pass to non-pass is a warning: an Active Wave `runtime_verified` task with no `TASK_STATUS.md` record anywhere goes from exit 0 to exit 1 (`missing_task_status_record_anywhere`). `--update-status` now accepts `runtime_verified` too.
- **Both operator wrappers now print help and dispatch nothing when any argument is `--help`, in any position** (T-909) — `--update` rewrites the generated `scripts/mavp-operator` wrapper in your project, so a local edit to it is lost; nothing in this change moves the validator's exit code and no adopter workaround stops being accepted. Only a first-position `--help` used to be caught, so `--set-next-action --help` stored the text `--help` as the next action, `--close-session --help` created a session commit and `--reflect-skill <role> --help` started a paid reflection run. The guard applies to the canonical wrapper and to the one the installer generates; `--agent` and `--snapshot` keep their own usage output, and `--install --help` now prints the wrapper help instead of bootstrapping the current directory. An adopter reported this.
- **Every operator script the wrapper dispatches now handles `--help` itself, before any read or write, when you run it directly with node** (T-917) — `--update` rewrites the project copies of `scripts/mavp-operator-close-session.js` and `scripts/mavp-operator-agent.js`, so a local edit to either is lost; nothing in this change moves the validator's exit code and no adopter workaround stops being accepted. `node scripts/mavp-operator-<name>.js --help` now prints that script's usage, exits 0 and changes nothing; the three setter scripts (next action, wave goal, strategy note) used to store the literal text `--help`. A shared helper in `scripts/mavp-operator-lib.js` does the check, and `-h` counts as help only where it cannot be a value. This is the script-level half of the wrapper guard above, which covers the documented entry point only.
- **`node scripts/mavp-install.js --help` (or `-h`) now prints usage and exits 0 instead of running a real install in the current directory** (T-918) — nothing in this change moves the validator's exit code or replaces an installer-managed file, and no adopter workaround stops being accepted. The installer skipped any argument starting with a dash when picking its target and fell back to the current directory, so asking it for help bootstrapped that directory. The usage text names the target argument and every flag the installer parses, and the check runs before the banner and before any guard, so no network fetch starts; it holds alone, with a target, and combined with any mode (`--check`, `--update`, `--strip`, `--hooks-only`). Without `--help` or `-h` the installer behaves as before.
- **`--close-wave` on a parked wave now writes `Wave-Goal: parked — <reason>`, and a non-empty goal goes to a separate `Parked-Goal:` trailer** (T-910) — nothing in this change moves the validator's exit code or replaces an installer-managed file, and no adopter workaround stops being accepted. A parked wave that still held a goal used to write that goal into the `Wave-Goal` trailer and the `EXECUTION_LOG.md` line beside the operator's confirmation, so the close commit read as goal met for a wave that was parked; anything of your own that reads that trailer now sees the parked reason for such a wave. The printed log line shows the parked reason as the goal and marks the goal as recorded, not confirmed as met, and the terminal prompt for a parked wave shows the goal as recorded and no longer asks to confirm it is met. A parked wave with an empty goal, a wave that is not parked and the four refusals behave as before. An adopter reported this.
- **The `--close-session` table now judges a cross-repo task's evidence commit in the repository that holds it** (T-911) — `--update` rewrites the project copy of `scripts/mavp-operator-close-session.js`, so a local edit to it is lost; nothing in this change moves the validator's exit code and no adopter workaround stops being accepted. The merged-but-not-pushed label (`HELD`) used to be decided from the current repository's remote-tracking ref only, so a task whose commit lives and is pushed in a sibling repository always read as held and could not be told from a truly unpushed one. The commit is now looked up in the sibling repository named by the task's `Repo` field through `docs/REPO_MAP.md`: pushed there gives the reachable label; `HELD` prints only when the commit exists in a repository that was checked and is on none of its remote-tracking refs; a commit found in no checked repository, or a sibling with no usable map path, gets the status-only label. It makes no network call. An adopter reported this.
- **`--set-status --commit` now prints a line naming the evidence commit it replaced, and its docs state the replace rule and that nothing is committed** (T-908) — nothing in this change moves the validator's exit code or replaces an installer-managed file, and no adopter workaround stops being accepted. The command replaces the first existing commit fragment in place, not appends, which the docs had called append-not-clobber; it now prints `Evidence commit replaced: T-x OLD replaced by NEW` when the hash changes (nothing for the same hash in a longer or shorter form, or when no fragment existed), and adds the number of fragments in the field and that only the first was rewritten when there are several. `docs/core/OPERATOR_COMMANDS.md` also now says the command writes the working tree only and never commits, so a reset, checkout or stash before the session commit discards the edit. An adopter reported both.
- **New option `--apply-decomposition [FILE] --onto LIST` re-scopes tasks that are already registered, in place, from an architect decomposition block** (T-912) — `--update` rewrites the generated `scripts/mavp-operator` wrapper in your project, so a local edit to it is lost; nothing in this change moves the validator's exit code and no adopter workaround stops being accepted. `LIST` holds one comma-separated entry per task in the block, each an existing task id (re-scope in place) or `new` (register as before), so a task registered ahead of the architect gate, or re-gated after deferral, can take the gate's final title, fields and criteria without a hand-written rewrite of `BACKLOG.md`. It refuses a count mismatch, an unknown or duplicated id, a target already in a terminal status and an invalid block; without `--onto` the command behaves exactly as before. `docs/core/OPERATOR_COMMANDS.md` now states the real contract of `--update-task` and points to `--onto`, and `docs/ARCHITECT_OUTPUT.md` describes the option. An adopter reported the gap.
- **A review finding that the reviewing role classifies as blocking now keeps that stage's passed status unbooked, and static checks are allowed in `requires_ux` surface rounds** (T-914) — `--update` rewrites `.claude/agents/developer.md`, so a local edit to it is lost; nothing in this change moves the validator's exit code and no adopter workaround stops being accepted. `docs/core/TASK_LIFECYCLE.md` and `docs/core/QA_HANDOFF.md` now state that a blocking finding (a QA `needs_fix` item, a UX must-fix, a security critical or high) means the stage's passed status is not booked, that a report wording a finding as must-fix while returning a pass goes back to the same role for one verdict, and that the finding is closed only by a fix round the role re-verifies or by the reviewer withdrawing it with a reason, never by moving it to Notes, a follow-up task or a deployment prerequisite. The one exception is the operator's explicit decision to ship with it open, recorded in Evidence. Verification timing on a `requires_ux` task now says linters, static analysers and size or format limits are outside the deferral: a surface round may run them, they run on the round's commit before the operator's screen pass, and they still run in the final pass; the deferral marker itself is unchanged. An adopter reported both gaps.
- **The `security-reviewer` sub-agent now converges per brief item, and its turn cap moves from 40 to 70** (T-915) — `--update` rewrites `.claude/agents/security-reviewer.md`, so a local edit to it is lost; nothing in this change moves the validator's exit code and no adopter workaround stops being accepted. The spec used to rely on the agent counting its own turns, the mechanism already replaced by event-based convergence for `qa` and `ux`. It now plans briefly (task block and diff stat), reviews the brief's items in the order given, emits one ledger line as text after each item (findings or clear), runs a broad sweep only once every item is ledgered, and writes its report at the earliest of all items ledgered or about 80 percent of the budget, with the Coverage section listing every item and file it did not review. `maxTurns` in the spec and its row in `docs/AGENT_SPEC.md` read 70, on adopter-reported evidence that is not locally corroborated: a review of about two dozen files hit the old cap and returned one line with no findings.
- **The process docs gain a shared-checkout `HEAD` check before a push, a "brief is a snapshot" rule, a named unit for the context budgets, and an evidence bar for feedback items** (T-913) — `--update` rewrites `.claude/rules/process-state.md`, so a local edit to it is lost; nothing in this change moves the validator's exit code and no adopter workaround stops being accepted. `docs/core/ORCHESTRATION_RULES.md` lists the shared main checkout's `HEAD` among the repository-global exclusive resources (adopter-reported, not locally reproduced) and says that before a push that follows work by an agent without its own worktree, the Main Agent confirms the branch and that the commit to push is its tip; a push answering up-to-date when new commits were expected is a failed push. It also says a step whose brief depends on a still-running background agent or run is spawned only after that agent or run has reported. `.claude/rules/process-state.md` and `docs/core/BOOTSTRAP_GUIDE.md` now state that `always_loaded_max_chars` and `imported_doc_max_chars` are measured in JavaScript string length (UTF-16 code units, so an emoji counts as two, and not bytes). `docs/core/FEEDBACK_INTAKE.md` and the feedback item template ask a proposer to check `docs/core/DECISIONS.md` first and to say in Evidence whether a bug was reproduced by running it or inferred from reading code. These are guidance only and none is mechanically enforced.
- **Framework-internal: the claim that frontmatter hooks never execute is corrected to a trust-conditional rule in the framework's own agent-spec test and its Frontmatter contract** (T-919) — nothing in this change moves the validator's exit code or replaces an installer-managed file, and no adopter workaround stops being accepted; it rewords the failure message and comment of the `[no-hooks-tripwire]` assertion in `scripts/test-agent-spec-sync.js` and one paragraph of `docs/AGENT_SPEC.md`, and the assertion itself behaves exactly as before. Both said hooks do not execute in this harness, on the strength of one 2026-09-21 probe that did not fire while the workspace trust dialog was unaccepted for the project. A re-measure on 2026-11-17, with the dialog accepted, fired: both Bash calls were blocked and the sentinel log held two lines. The documented rule reconciles the two: project-level subagent frontmatter hooks run only after workspace trust is accepted for the folder containing the agent file, and are skipped with only a debug-log error until then; a `-p` (headless) session does not count as trusted. A `hooks:` block is therefore trust-conditional and gives no protection in an untrusted workspace, and an ill-formed `hooks:` value still silently unregisters the role. The 2026-09-21 record's `2.1.197` harness figure was the separate PATH CLI, not the running harness; the running version is read from the `CLAUDE_CODE_EXECPATH` binary (`2.1.326` on the re-measure date). The rule that no role spec carries a `hooks:` block stands, and adding one needs an architect-gated decision that replaces the assertion.

## [0.55.0] — 2026-11-15

**Notes for adopters:** nothing here is breaking, nothing here moves the validator's exit code, and no adopter workaround stops being accepted. `--update` rewrites three installer-managed files, so a local edit to any of them is lost: `.claude/rules/docs.md` (T-900), `.claude/rules/backlog.md` (T-901) and `.claude/rules/process-state.md` (T-901); it adds no file, and the changes to all three are wording (T-900 replaces a recommendation to use `@path` imports, T-901 only adds sentences). `--update` can now end with up to two extra lines, and neither edits your `CLAUDE.md`: `CLAUDE.md duplicates: N chars ...`, printed only when part of your `CLAUDE.md` already loads on demand from the framework (T-895), and `always-loaded context: N chars against a budget of B`, printed on every update of a project that has a `CLAUDE.md` (T-902). Commits landed by `--integrate` now carry one origin line in their message, `(cherry picked from commit <full-hash>)` (T-899). `--reflect-skill` reports fewer failures, because a merged task is no longer labelled failed on evidence words such as `failed` or `error` (T-903). The remaining entry (T-894) makes `--check-sync` name, as an advisory, the `CLAUDE.md` lines that an on-demand framework file already carries and, run through an adopter wrapper, compare your project against the framework install.

- **The installer-managed `.claude/rules/docs.md` no longer tells authors to use `@path` imports, and its Layer-0 ceiling bullet now says whom the ceiling guards** (T-900) — `--update` rewrites `.claude/rules/docs.md`, so a local edit to it is lost, and nothing in this change moves the validator's exit code. The first bullet used to say not to inline docs into `CLAUDE.md` but to use `@path` imports instead, while the same file defines an `@` import as layer 0; it now says to cite the doc by path and let it load on demand (name it in a module's `context_docs` in `docs/MODULES.md`, a path-scoped rule or a skill), and that an `@` import is itself layer 0, loaded at every start, and counts against the Layer-0 ceiling. The Layer-0 ceiling bullet keeps every sentence and adds three: the two constants and the test that enforces them guard the framework repository's own layer 0 and run only in its test suite; in a project that installed the framework, layer 0 is held by the validator's `context_size_budget` advisory (info severity, never blocks) against `always_loaded_max_chars` in `PROCESS_STATE.json` `artifact_budgets`, default 160000, which the project lowers to the ceiling it wants; and `scripts/mavp-context-report.js`, run from the framework install with `--root` pointing at the project, prints the current figure. If you followed the old first bullet, your `CLAUDE.md` may import docs at layer 0; nothing here edits it, `--update` never touches `CLAUDE.md`, and no adopter workaround stops being accepted.
- **The installer-managed `.claude/rules/backlog.md` gains one bullet and `.claude/rules/process-state.md` extends its `last_task_id` paragraph, stating what the mirror hook and `last_task_id` cover outside Active Wave** (T-901) — `--update` rewrites both files, so a local edit to either is lost, and nothing in this change moves the validator's exit code; it adds sentences only, no existing sentence changes, and the hook and the validator behave exactly as before. The new `backlog.md` bullet, "Registering a task block outside Active Wave", says that the PostToolUse mirror reads only the `## Active Wave` section of `BACKLOG.md`, so a block hand-written into any other section gets no `TASK_STATUS.md` entry; that none is required there and the validator reports nothing for it; and that the mirror creates the entry when the block enters Active Wave or, when an entry already sits in another section, prints a line naming `--rescope-task`. It also says `last_task_id` is not advanced for such a block, because the validator's auto-patch reads Active Wave headings only, while the next `--new-task`, `--quick-task` or `--apply-decomposition` still mints past it and prints the mint tripwire once; the sanctioned path is `--new-task` followed by `--rescope-task` with `--status deferred`, and a project that keeps parked sections of its own mirrors them by hand. The `process-state.md` paragraph adds that the minting commands write `last_task_id` at mint, that the validator raises it only from Active Wave headings, as the info finding `last_task_id_auto_patched`, and that a block hand-registered in another section leaves it behind until the next mint. No adopter workaround stops being accepted.
- **Commits landed by `--integrate` now carry one origin line in their message, and `--worktree-report` and `--prune-worktrees` use it to recognise an integrated worktree whose pick changed on the way in** (T-899) — nothing in this change moves the validator's exit code or replaces an installer-managed file, and no adopter workaround stops being accepted. `--integrate` now picks with `git cherry-pick -x`, so each landed commit ends with the whole line `(cherry picked from commit <full-hash>)`; on a conflict git writes that line into the pending message before it stops, so `cherry-pick --continue` keeps it. A clean worktree is now classified integrated when every commit ahead of main that has no patch-equivalent commit is named by such a line on a commit reachable from main, which covers a resolved conflict or a clean pick onto drifted context that `git cherry` could never match; the worktree entries gain an additive `integratedVia` field (`patch-equivalence`, `recorded-pick` or `null`) and `--worktree-report` prints it as `via=`. A hand-typed pick without `-x`, an abort-and-reapply by hand, an empty resolution and a pick made before this change still read unintegrated. The dirty check keeps precedence, the mtime window still holds back pruning, and the real prune still runs only with zero live sub-agents.
- **`--reflect-skill` no longer scores a merged task as a QA failure because its evidence contains the word `failed`, and no longer sets the `evidence_error` flag** (T-903) — nothing in this change moves the validator's exit code or replaces an installer-managed file, and no adopter workaround stops being accepted. `extractTrajectories()` in `scripts/mavp-operator-lib.js` emits only tasks already at `merged`, `deployed_dev` or `deployed_prod`, yet it used to label one `failed` whenever its evidence contained `failed` or `qa_failed` and no pass token, and to set `evidence_error` on the bare substring `error`, so a task that quoted a mutant red run, a log field or a zero-error count was scored as a QA failure. It now emits `passed` when the evidence holds `qa_passed` or `passed` and `skipped` otherwise (an `artifact` task is skipped as before), never `failed`, and the only evidence flags it sets are `scope_deviation`, `skipped_commit` and `missing_commit`; `scoreTrajectory()` and every other flag are unchanged. On this repository's own history the count of merged tasks labelled `failed` fell from 7 to 0 and the `evidence_error` flags from 25 to 0, so `--reflect-skill` reports fewer failures. `docs/SKILL_OPTIMIZATION.md` is corrected to match: it no longer says `EXECUTION_LOG.md` is read, it states that trajectories are attributed by each task's `Owner role:` field rather than by who executed it (so a role that only takes part in another role's task gets none, and a project whose executing agent differs from the declared Owner role receives proposals addressed to a spec that did not do the work), and the review steps gain an attribution check.
- **`--check-sync` now names CLAUDE.md lines that an on-demand framework file already carries, and run through an adopter wrapper it compares your project against the framework install** (T-894) — it is advisory: it edits nothing, never changes the exit code, and the final in-sync or drift summary is unchanged; `--update` replaces no file for it. For each checked project with a `CLAUDE.md` it prints the removable characters now and after an update, then one line per framework file giving its path, a state (`in_project`, `framework_doc` or `after_update`) and the `CLAUDE.md` line ranges; it prints line numbers, counts and paths only, never your text. A line counts when it is 40 or more characters and equals a line of a framework rule, skill or agent file, or is a fenced operator command line of 120 or more characters whose flag has a heading in the framework's command reference. Separately, an adopter wrapper exports your project as `MAVERICKS_PROJECT_ROOT`, which the script used to read as the framework root; it now does so only for a framework source tree, otherwise it compares against the checkout it lives in and checks your project first.
- **`mavp-install.js --update` now ends with one line when part of your `CLAUDE.md` already loads on demand from the framework** (T-895) — it is advisory: it edits nothing, `--update` still never touches `CLAUDE.md`, no file is replaced for it, the validator's exit code is unchanged and no adopter workaround stops being accepted. After the workaround-retirement line, the update measures your `CLAUDE.md` with the same check `--check-sync` uses and, only when the characters removable now are above 0, prints `CLAUDE.md duplicates: N chars ... run ./scripts/mavp-operator --check-sync`; it prints the count and the command only, never your text, and stays silent on a count of 0, on a project without a `CLAUDE.md`, and on the framework's own source tree.
- **`mavp-install.js --update` now ends with one line giving your always-loaded context size against your budget** (T-902) — nothing in this change moves the validator's exit code or replaces an installer-managed file, and no adopter workaround stops being accepted. On every update of a project that has a `CLAUDE.md`, after the line above, it prints `always-loaded context: N chars against a budget of B`, where N counts `CLAUDE.md`, its `@` imports and the unscoped rule files (taken from the same single measurement as the line above) and B is your `artifact_budgets.always_loaded_max_chars` in `PROCESS_STATE.json`, resolved by the validator's own function. When B is above the framework default of 160000 the line names that default, and when N is above B it ends with an over-budget marker naming `./scripts/mavp-operator --validate`. It prints numbers and fixed words only, edits nothing, stays silent without a `CLAUDE.md` and on the framework's own source tree, and leaves the budget yours to raise or lower: the framework's own ceiling constants guard only its own repository.

## [0.54.0] — 2026-11-14

**Notes for adopters:** nothing here is breaking. One change can move the validator's exit code: the new `evidence_not_on_final_commit` warning can take it from exit 0 to exit 1, never to exit 2, and only for a task whose evidence carries the optional `verified_at:` token, so `--update` alone changes nothing (T-882). `--update` rewrites these installer-managed files, so a local edit to any of them is lost: `.claude/agents/developer.md` (T-881), `.claude/skills/session-start/SKILL.md` (T-888), `.claude/rules/backlog.md` (T-887), `.claude/rules/docs.md` (T-887, T-890) and `.claude/rules/scripts.md` (T-882, T-887). It also adds four files to your project: `.claude/skills/spawn-brief/SKILL.md` (T-889) and `.claude/rules/execution-log.md`, `.claude/rules/process-state.md` and `.claude/rules/publish-manifest.md` (T-887). `--update` does not rewrite a project's `CLAUDE.md`. No adopter workaround stops being accepted. The remaining entries (T-885, T-886, T-891) add a read-only measuring script, move the framework's own command reference into a new doc and re-seed the framework's publish-overlay ledger, and change nothing in an adopter project.

- **A new installer-managed skill, `.claude/skills/spawn-brief/SKILL.md`, is added, and the sub-agent brief template moves into it out of `CLAUDE.md`** (T-889) — `--update` writes the new skill into your project and rewrites nothing you own, and nothing in this change moves the validator's exit code. `CLAUDE.md` is loaded at session start, into every sub-agent spawn and after compaction, yet only the orchestrator needs the brief template and only when it composes a brief, so the template now lives in a skill that loads on demand, and `CLAUDE.md`'s "Sub-agent brief template" section is a stub pointing at the skill. The change is to the framework's own `CLAUDE.md`; `--update` does not rewrite a project's `CLAUDE.md`, so your copy is untouched, and the removed text is archived verbatim in the framework repository. The framework's own template-parity test now reads the skill, and `CLAUDE.md`'s "Rules files" line names all six rule files.
- **The installer-managed `session-start` skill (`.claude/skills/session-start/SKILL.md`) is replaced by a thin wrapper of about a quarter of its former size, and `--agent` gains a `--brief` option** (T-888) — `--update` rewrites the skill, so a local edit to it is lost, and nothing in this change moves the validator's exit code. The rules the skill used to spell out in prose (the wave header, the permission-mode line with its provenance, the conflict line, the non-bypass tip, the update notice, the rechecks, intake, skill-proposal and feedback-answer callouts, the three must-read lists, the task list and the closing options) now live in `renderSessionBrief()` in `scripts/mavp-operator-lib.js`, and `./scripts/mavp-operator --agent --brief` prints the result: the same collection and side effects as `--agent`, text instead of JSON, one line per present field. The skill embeds that invocation instead of the raw JSON, so a new session no longer loads the JSON twice (once from the `SessionStart` hook, once from the skill) or the rendering prose at all. Plain `--agent` output is unchanged; run it when you need the full JSON. The wrapper `--help` on both the canonical and the installer-generated wrapper lists the option. The pre-change skill body is archived under `docs/archive/`.
- **Installer-managed rule files change: `.claude/rules/backlog.md` grows and three rule files are added (`execution-log.md`, `process-state.md`, `publish-manifest.md`), each loaded only when its matching file is touched** (T-887) — `CLAUDE.md` is loaded at session start, into every sub-agent spawn and after every compaction, so the conventions that govern one specific file now live in a rule file that loads when that file is opened. `--update` replaces `.claude/rules/backlog.md` and installs the other three, so a local edit to `backlog.md` is lost. The task-field and evidence conventions (UX review, Security review, Config check, the evidence fields, `Blocked by:`, `Hold:`, `Deploy:` and the rest) moved to `backlog.md`, the four `EXECUTION_LOG.md` entry conventions to `execution-log.md`, the `PROCESS_STATE.json` field reference with the recheck, parked-wave, must-read and brevity conventions to `process-state.md`, and the full Publish-manifest registration procedure to `publish-manifest.md`, with one shortened line left in the framework's own `CLAUDE.md`. No convention text changed, and no validator exit code changes. A rule file loads only when a matching file is opened with Read, Write, Edit, cat or head, so after work done only through ritual commands, Read the rule file itself before hand-editing fields.
- **On a task with `Requires ux: true`, the full test run no longer repeats on every UX round; it runs once, at the end** (T-881, DR-021) — `--update` replaces `.claude/agents/developer.md`, so a local edit to it is lost, and nothing in this change moves the validator's exit code. UX rounds now run on frames only (the rendered images and visible text the `ux` role reviews): a round is an edit, a checkpoint commit, a regenerated frame set and `ux_review`, with no full test runner, no red run (a run that shows a new test failing before it passes), no plugin or end-to-end runner, no Main Agent baseline or control run and no QA spawn. The runner, the red runs and QA run once, in a final verification pass on the final commit. The marker `Test scope: deferred (surface round)` in a developer brief is what defers that developer's evidence, and without it nothing is deferred; the developer reports each deferred criterion as `DEFERRED — final pass`, never as met. Logic that no frame executes (input validation, persistence, permissions, data transformation) still gets one targeted run in its round, because frames over never-run logic can show the wrong state. The Executed-check rule never requires a baseline run before a brief, since making no claim about runner state is compliant. The operator's screen pass now comes before that final pass instead of after `qa_passed`, so a fix made after the operator looked cannot reach `merged` verified against a screen they never saw. None of the round rules is mechanically enforced; they rest on the Main Agent's routing and on the brief marker. An adopter reported this after more than 17 full runs on one visible-screen task.
- **A new warning, `evidence_not_on_final_commit`, tells you when a task's verification does not cover its final commit** (T-882) — it can move the validator from exit 0 to exit 1, never to exit 2, and only for a task whose `TASK_STATUS.md` evidence carries the new optional `verified_at: <hash>` token, so no project is affected by `--update` alone. The Main Agent writes `verified_at: <hash>` when booking `qa_passed`, naming the checkout commit at which the last acceptance check ran, and the validator warns when a `qa_passed` or terminal task's own `commit:` is not contained in that hash and the two differ in more than the live-state files. It judges Active tasks only, never blocks a commit, and reports a hash it cannot resolve as info only.
- **The installer-managed `.claude/rules/docs.md` gains a `Layer-0 ceiling` bullet, and a new always-run test guards how much text the framework loads at session start** (T-890) — `--update` rewrites `.claude/rules/docs.md`, so a local edit to it is lost, and nothing in this change moves the validator's exit code. The guard, `scripts/test-context-ceiling.js`, is a test in the framework's own suite that runs on every filtered test run: it fails when the framework's always-loaded text (`CLAUDE.md`, the files it imports and the rule files that carry no `paths:` scope) or its session-start static load (that text plus the agent and skill descriptions and the session-start skill body) grows past a named character limit, measured through `scripts/mavp-context-report.js`. Its failure message tells the author to put new text in a path-scoped rule, a skill or a doc instead. The new `Layer-0 ceiling` bullet states the same invariant and says that raising a limit needs a stated reason in the commit message. Across wave 111 the framework's session-start static load fell from 102,390 to 33,738 characters, and its `CLAUDE.md` from 83,005 to 25,579.
- **A new read-only script, `scripts/mavp-context-report.js`, reports how many characters a session start and each sub-agent spawn load** (T-885) — it moves no validator exit code and replaces no installer-managed file, and `--update` adds nothing for it. It prints a table, or with `--json` an object, holding the always-loaded characters (`CLAUDE.md`, its imports and the unscoped rules), the agent and skill description characters, the session-start skill body, the sum of those, each path-scoped rule's size and a fixed cost per role; `--rev <ref>` computes the same numbers from any git revision, so a before and an after can be compared. It writes no file, changes no git state and never runs `--agent`, and its output names what it does not count: the harness system prompt and tool schemas, auto-memory, `--agent` output, `HANDOFF.md` and the brief.
- **The command reference moved out of the framework's `CLAUDE.md` into the new `docs/core/OPERATOR_COMMANDS.md`, one heading per flag** (T-886) — it moves no validator exit code and replaces no installer-managed file: `--update` does not rewrite a project's `CLAUDE.md`, and the new file is framework documentation. The framework's `CLAUDE.md` is loaded at session start, into every sub-agent spawn and after compaction, yet a flag's contract is needed only when that flag is about to be run, so its "Operational commands" section is now a stub with a one-line-per-flag index and pointers to the new file and to the verbatim copy archived under `docs/archive/CLAUDE/`. To read one flag's full contract, grep its heading in `docs/core/OPERATOR_COMMANDS.md`; `./scripts/mavp-operator --help` still prints the short list. The removed text is archived verbatim.
- **Framework-internal: the publish-shape ledger is re-seeded for three directories so the full test run is green again** (T-891) — no validator exit code moves, no installer-managed file is replaced and no adopter workaround stops being accepted; this changes only the framework's own publish-overlay ledger `scripts/publish-shape-contract.json` and its pins in `scripts/test-publish-overlay.js`. Three floors change: `.claude/rules` rises from 3 to 6 (location-semantic term, floor equals the observed count), `scripts` rises from 113 to 116 (observed 194), and a new floor of 1 is declared for `.claude/skills/spawn-brief`, taking the ledger from 18 to 19 declared directories. No floor is lowered and no `floor_relaxations` entry is added.

## [0.53.1] — 2026-11-07

**Notes for adopters:** nothing here is breaking, nothing here moves the validator's exit code, `--update` replaces no installer-managed file, and no adopter workaround stops being accepted. The one thing worth knowing is that the README now dates its case-study figures, lists every core doc, describes the feedback loop and the update tiers, and states the cross-repo gate tiers exactly (T-875). The other two entries (T-873, T-876) change only the framework's own publish-overlay gate and its test.

- **The README now dates its case-study figures, lists every core doc, and describes the feedback loop, the update tiers and the exact cross-repo gate** (T-875, documentation) — documentation only (README), so there is nothing to run: no validator exit code changes, no installer-managed file is replaced and no adopter workaround stops being accepted. The five changes: the Synth case study says its figures are a one-time snapshot measured through 13 July 2026, not re-measured with each release (no figure changed); the core-docs table gains `FEEDBACK_INTAKE.md`; a new "Feedback from adopters" section walks the `--feedback` and `--migrate` loop; "Updating Mavericks" explains the `main` and `edge` branches and `install.sh --ref`; and the cross-repo paragraph now matches the validator, where only a `merged` task with an unmet blocker fails, `qa_passed` and `ready_for_qa` warn, and an unresolvable reference is an advisory. The install list also adds `docs/ARCHITECTURE.md` and `.vscode/settings.json`, the wrapper's lookup order names the checkout it was generated from, and the first-session text says closing a session never closes a wave.
- **Framework-internal: the publish overlay's composition gate no longer carries tier 5 (the small-directory aggregate)** (T-873) — this changes only the framework's own publish-overlay composition gate, with no adopter-facing effect and no validator exit-code change. Tier 5 folded every directory below `MIN_DIR_SIZE` into one ratio-checked aggregate; it is retired because tier 1's declared floors in `scripts/publish-shape-contract.json` now cover every published directory, and a new pin test in `scripts/test-publish-overlay.js` fails when a published directory has no declared floor. Tiers 1 to 4, 6 and 7 behave as before, `--max-dir-delete-ratio` still scales tiers 3 and 6, and the tier numbers are not renumbered. The residual: a directory added to the ship set without a declared floor and under `MIN_DIR_SIZE` files, then partly deleted, is refused by no tier at overlay time; the pin test catches the missing floor at review time instead.
- **Framework-internal: the publish overlay's declared-directory pin now covers reset destinations as well as ship paths** (T-876) — this changes only a test in the framework's own publish-overlay suite, with no adopter-facing effect and no validator exit-code change. Test 59 now derives its directory buckets from the `ship` paths plus the `reset` destinations in `scripts/publish-manifest.json`, which together are the assembled tree, so a reset destination placed in a directory with no declared floor fails the pin by name; under today's manifest both reset buckets are already declared, so no outcome changes today. The security review's second finding, that the ledger could be reclassified out of `ship`, needed no change because Test 35 already pins it through the real assembled tree.

## [0.53.0] — 2026-11-06

**Notes for adopters:** nothing here is breaking, and nothing here can raise the validator to exit 2. One change needs an upgrade step: after `--update`, two new warning-severity checks, `visual_without_ux` and `ux_evidence_missing`, can move your validator from exit 0 to exit 1, so if your Active Wave holds a `visual` task without `Requires ux`, add `- **Requires ux:** true` to its block, or change its verification type if no UX review is intended (T-860). Three smaller things are worth knowing. A cross-repo evidence line written without `commit:` now warns, so rewrite it as `commit: <hash> (<repo>)` (T-858). `--update` replaces `.claude/agents/ux.md` (T-859, T-861, T-862), `.claude/agents/architect.md` and `.claude/agents/qa.md` (T-866) and the session-start skill (T-865, T-856), so a local edit to any of them is lost. And a `ux` brief for a product surface that names no `Frame set:` is now a blocker, as is one that names no `Reviewing as:` (T-859, T-861).

- **Two new validator warnings can move an adopter's validator from exit 0 to exit 1 (never exit 2), and a `ux:` evidence line now records the UX verdict** (T-860) — `visual_without_ux` fires on a task whose verification type is `visual` but which does not declare `Requires ux: true` (the field is read as `Requires ux` or `Requires UX review`), and `ux_evidence_missing` fires on a `Requires ux: true` task at `ux_passed` or later whose `TASK_STATUS.md` Evidence has no `ux:` line. Both are warning severity and judge only the `BACKLOG.md` Active Wave: archived waves are never judged, and deprecated, deferred and superseded tasks are skipped. If your Active Wave holds a `visual` task without `Requires ux`, the validator will report drifting (exit 1) after you update; add `- **Requires ux:** true` to the task block, or change its verification type if no UX review is intended. Neither check blocks a commit. The new evidence line reads `ux: <pass|needs_fix> frames: <id> viewed: <n img>/<m txt>/<k unopened>`. These checks came from adopter reports.
- **Cross-repo evidence is now paired with its repo annotation, and trailing tokens are accepted** (T-858) — a `commit: <hash> (other-repo main)` line no longer raises `commit_unreachable` against the repo being validated: the first token inside the parentheses names the repo (case-insensitive, matched against `docs/REPO_MAP.md`), and further tokens such as a branch may follow. An annotation that matches no repo-map id is now named in the finding's suggested action, which also states the grammar. The `cross_repo_missing_evidence` warning tightens to match: a repo of a multi-repo merged task counts as covered only when a `commit:` entry is annotated with that repo's name, so a bare mention of the repo elsewhere in the evidence no longer counts. Adopter workaround no longer accepted: a cross-repo evidence line written without `commit:` (for example `sample-web — main 393d9272`) now warns; rewrite it as `commit: 393d9272 (sample-web)`.
- **`--apply-decomposition` now links tasks that depend on each other by title, and carries `deploy: none`** (T-857) — a `depends_on` that named another task of the same block by its title used to be written into `BACKLOG.md` as that title, which the validator and `--agent` cannot follow. It is now rewritten to the task's assigned T-NNN (forward references included; trimmed, whitespace-collapsed, case-insensitive; `T-123, <title>` works too). A value that matches no task in the block, or a title two tasks share, is written as given with a warning. A `deploy: none` line in a decomposition block now registers `- **Deploy:** none`; any other deploy value is omitted with a warning.
- **The `ux` sub-agent now reviews end-user screens, emails and plugin views from rendered frames, and refuses to review one from source code alone** (T-859, T-861) — `.claude/agents/ux.md` gains a "Product surfaces" section: the frame (an image plus the visible text for one screen, state, role and width) is the review unit, nine default defect classes are checked on every screen, every copy change is authored as `where → was → becomes`, and the report carries a coverage ledger marking each screen, state and width as opened as image, read as text only, or not opened. Two new brief fields drive it: `Frame set:` names the index of frames taken at a given commit, and `Reviewing as:` says who sees the screen and when. A product-surface brief with no `Frame set:` is a blocker reported as `Frame set missing`, and one with no `Reviewing as:` is a blocker too. `docs/AGENT_SPEC.md` ("Frame set") defines the frame set as a shape, not a tool: an index, a per-frame layout check, a declared list of what frames do not show, and the commit; hand-taken screenshots plus an index qualify. Both fields are brief-only and have no `BACKLOG.md` counterpart.
- **A visible fix now sends a UX task back through UX review, and the operator confirms last** (T-861, DR-020) — on a `requires_ux` task, a fix round that changes the visible surface (after `ux_needs_fix`, `needs_fix` or an operator finding) returns to `ux_review` on a regenerated frame set before `ready_for_qa`. Operator confirmation of the screen comes after `ux_passed` on the final frames and after `qa_passed`, never before either, and an operator finding about a screen goes to the `ux` role, which classifies it and sweeps the screen for the same class of defect. The architect's `requires_ux` default changes as well: it is now set `true` whenever a task's diff reaches a user-visible rendered surface (page, screen, email, plugin view, dashboard panel), and `false` on such a task only with the reason stated. The re-entry is not mechanically enforced, because status history is not recorded in the artifacts; it rests on the Main Agent's routing (`docs/core/TASK_LIFECYCLE.md`, `docs/core/DECISIONS.md`).
- **The `ux` sub-agent now has room to review a whole product surface, and it stops on events instead of a turn count** (T-859, T-862) — its `maxTurns` moves from 15 to 50 in `.claude/agents/ux.md` and `docs/AGENT_SPEC.md`, after an adopter reported a review that hit the old cap with only a handful of the screen's states opened. The budget now counts turns, not tool calls: one screen is the unit of work (its states and widths read in one batch), the agent emits one ledger line per screen as text, and writes its final report at the earliest of every screen ledgered, the brief's screen list exhausted, or roughly 80% of the turn budget, naming what it did not examine. `--update` replaces `.claude/agents/ux.md`, so a local edit to it is lost. The new value rests on adopter-reported evidence that is not locally corroborated; the spec says so. The Model selection table gains an `opus` escalation row for a whole-surface consistency review of every screen, state and width. In `docs/AGENT_SPEC.md`, `docs/core/ORCHESTRATION_RULES.md` and elsewhere, citations of `docs/TURN_BUDGET.md` are now labelled as an internal calibration record not included in the public distribution, so you are no longer sent to a file you do not have.
- **Session start now reports skill proposals that still await a Decision** (T-865) — `--agent` gains the additive field `skill_proposals_unreviewed`, the number of `SKILL_PROPOSALS/*.md` files whose `## Decision` section has no ticked box (or that have no such section), present only when above zero and read-only. The session-start skill renders it as a callout after the intake one. A box ticked under another section, such as "Reviewer notes", does not count as a decision, and a proposal applied to a role spec but never ticked still counts until you tick it (`docs/SKILL_OPTIMIZATION.md` section 9).
- **`--help` now says `--close-wave` needs `--close-session` first** (T-856) — `--close-wave` refuses while any merged task still sits in `TASK_STATUS.md`'s Active tasks section, and only `--close-session` sweeps those out, but neither wrapper's `--help` nor the session-start skill's empty-wave "Close wave" option said so. Both wrappers now print the order under the `--close-wave` entry, and the session-start option names `--close-session` before `--close-wave --operator-confirmed`. The refusal itself is unchanged.
- **The Main Agent may no longer draft screen copy or describe a screen from memory** (T-862) — `docs/core/ORCHESTRATION_RULES.md` adds a third question class, "Screen questions": what to show or remove, labels and captions, block order, layout at each width, and empty, error and waiting states belong to the `ux` role as a `where → was → becomes` pack, which the operator approves as the product voice and the Main Agent only relays. A stop signal says that drafting a label, a caption, a layout option or a text pack, or describing a screen for the operator, means spawning `ux` with the frame set instead. The Executed-check rule gains a rendered-surface clause: a statement about what a screen shows is an expected-output claim, so it cites a frame by screen, state, role and width, or carries the `UNEXECUTED — verify before relying` label. `docs/core/ROLES.md` widens the UX role's scope to rendered product surfaces, before QA and again before any operator pass.
- **The `architect` and `qa` sub-agents now triage an unkillable rule as dead or as an invariant-conditioned guard, and the architect checks that a task's owner can produce the evidence its criteria demand** (T-866) — `.claude/agents/architect.md` gains an "Unkillable-rule triage" section (a rule no mutant kills is refused only when its enabling condition is internal and already test-pinned; an external-invariant guard is kept when the invariant is named at the call site and pinned by a test through the codebase's own predicate, with the red run delegated to the developer and labelled `UNEXECUTED` in the brief) and an "Evidence must be assignable to its owner" rule (a criterion whose evidence needs a tool outside the owner role's `tools` allowlist is re-homed or marked Main-Agent-prefetched at decomposition time); `.claude/agents/qa.md` gains the matching "Verifying invariant-conditioned guard claims" check. Both come from the two open skill proposals filed in July and August, now decided.
- **Framework-internal: the release-section shape rule is now written down** (T-870) — every numbered section opens with a `**Notes for adopters:**` block and runs in adopter-impact order, and the block is written by a separate docs-role editorial pass rather than by the verbatim bump fold; the rule lives in `docs/PUBLIC_RELEASE_STRATEGY.md` and `.claude/rules/docs.md`. Documentation only; nothing in an adopter project changes.

## [0.52.1] — 2026-10-29

- **A stray write into the framework-source clone no longer makes the installer refuse your updates** (T-847) — running `--agent` or `--snapshot`, or even `--help` on either, inside the machine-shared `~/.mavericks` clone rewrote its tracked `PROCESS_STATE.md`, and that dirty file tripped the installer's dirty-source guard so every `--update` on that machine was refused until someone cleaned the clone by hand. In a root that is not a real project (the shipped placeholder tree, the `~/.mavericks` clone, a linked git worktree, or a caller running from one) the reporting surfaces now skip their writes: `--agent` and `--snapshot` leave `PROCESS_STATE.md` alone, `--agent` does not record `.mavp/permission-mode`, and the validator reports `last_task_id_auto_patched` without patching `PROCESS_STATE.json`. `--agent` adds a `reporting_write_skipped` field only in that case and prints one note line on stderr; `--help` on both now prints usage and exits before doing anything. Set `MAVERICKS_ALLOW_NEVER_PROJECT_ROOT=1` to keep the old writing behaviour.
- **A planned task's stored `next_action` no longer gets replaced by a computed one after `--close-session` archives its dependency** (T-850) — `--agent` only looked for a planned task's dependencies in `TASK_STATUS.md`'s Active tasks section, so once a session close moved a merged dependency out to the archive, the dependency looked unmet and the next action you had stored was overwritten. A dependency now counts as satisfied when its `BACKLOG.md` block, in any section, is `merged`, `runtime_verified`, `deployed_dev` or `deployed_prod`. An adopter reported this.
- **`--check-archive` no longer reports missing text when the archive copy is wrapped in a blockquote** (T-851) — an archive file that quotes the displaced text under leading `>` markers, nested ones included, now counts as a verbatim copy; the markers are ignored on the archive side only. The text after them must still be verbatim, and a source line that is itself a blockquote must keep its marker in the archive. An adopter reported this.
- **The docs now say what `wave_session` holds, and the two ways it ends up one behind** (T-852) — documentation only, no code change: it is the number of the session open now: `--close-wave` sets it to 1, and `--close-session` on session N writes N+1. It falls one behind after a `--close-session` whose validator exited 2 and was not re-run after repair, or after a session that ended with `--handoff` only or without any close; nothing resyncs it, so correct the `wave_session` field in `PROCESS_STATE.json` by hand once. An adopter reported this.
- **The `--close-session` version-bump advisory no longer fires for `scripts/` changes that already shipped in the tagged release** (T-849) — once the current version is tagged on the public mirror, the advisory counts only the `scripts/` files whose content differs from that tag's tree and names exactly those, instead of every commit since the last `scripts/mavp-version.js` change; if the mirror or the tag cannot be read, it advises as before.
- No adopter-visible behaviour change: the publish shape contract's floors for `scripts/` (now 112, up from 64, against 187 files seeded) and `.claude/hooks/` (now 2, up from 1, against 2 files seeded) are re-seeded from the current assembled tree under the ledger's own floor rule (T-792). The ledger prose describing which floors are decided by a term other than the base fraction was amended to match, and the Test 32, 33 and 37 fixtures keep their fixture-scale `scripts/` floor of 64.

## [0.52.0] — 2026-10-25

**Notes for adopters:** nothing here crashes or becomes incompatible, and a tree with no marked tests behaves exactly as before. One behaviour change needs an upgrade step, and four smaller things are worth knowing.

- **The one upgrade step: `--close-session no longer advances the wave; the operator confirms and --close-wave advances it`** (T-820). Finishing every task used to roll the wave over on its own when the session closed; now the wave moves only when a person says its goal is met. At a terminal, the operator runs `./scripts/mavp-operator --close-wave` and types the wave number. In chat, the operator states that the wave should close, and the agent then runs `--close-wave --operator-confirmed "<statement>"` with the operator's own words. **Wrapper refresh:** `--update` restores the `--close-wave` lines in an adopter's `scripts/mavp-operator` wrapper (the finding recorded with the code task), so `node scripts/mavp-install.js --update <your project>` is enough and no re-seed is needed; until you run it, your older wrapper cannot route `--close-wave` or `--set-wave-goal`. Any habit or script of your own that relied on a session close to bump the wave counter must call `--close-wave` instead.
- `--check-archive` may now pass a rewrite it previously reported as missing text: a list item or table row rewritten in place under the same key now counts as amended (T-816).
- `--update` replaces `.claude/agents/qa.md` with the event-based convergence spec (T-817), and replaces `.claude/agents/architect.md`, `.claude/agents/analyst.md` and `.claude/agents/exa-researcher.md` with the Fable-only specs (T-822, T-841). A local edit to any of them is lost, as with every framework-managed file.
- If your account cannot run the fable model family, the mandatory architect gate can no longer run: it stops with a blocker instead of falling back to another model (T-822, T-823). See the Fable-only entry below.
- If you want to post feedback on GitHub, list your own private repository and project names in `.mavp/private-names` in your project, or in the `MAVP_PRIVATE_NAMES` environment variable, before you post; the outbound scan can only recognise names it has been given (T-830).

**Supersedes adopter workarounds:** `trust next_action` (T-807), `commit HANDOFF.md` (T-809), `satisfy --check-archive` (T-816), `avoid doc_limits` (T-805)

A rule or note in your own project that contains one of those phrases was probably written to dodge a problem that is now fixed. `./scripts/mavp-operator --migrate --legacy` lists the lines that contain them once the release is installed; it edits nothing, and you decide whether each can go.

### Added

- **The wave now advances only when a person says its goal is met, through a new `--close-wave` command** (T-820, documented by T-821) — closing a session used to roll the wave over by itself the moment every task was merged, so a wave could end because the task list happened to be empty rather than because anyone judged the goal reached. `--close-wave` is now the only command that advances the wave counter, and it needs the operator's confirmation by one of two paths, chosen by the same mode rule `--close-session` uses. **Terminal path** (a TTY, or `--interactive`): it prints the wave goal, the wave summary, the suite receipt and the git ahead/behind line, then the operator must type the wave number; anything else aborts with nothing written. It then asks for the next wave's goal (Enter leaves it unset) and for a `git push` `[Y/n]`. **Agent path** (otherwise): `--operator-confirmed "<the operator's exact statement>"` is required with a non-empty value, `--next-goal "text"` is optional, and there are no prompts and no push, only a `git push` reminder. The flag carries the operator's own words from the current session, never an agent paraphrase and never an inference from "every task is merged". It refuses, exits 1 and leaves `PROCESS_STATE.json`, `BACKLOG.md` and `TASK_STATUS.md` untouched in four cases: (a) on the agent path, `--operator-confirmed` is missing or empty (`--close-wave needs operator confirmation.`, followed by the terminal and agent instructions); (b) any entry is still in TASK_STATUS.md's Active tasks section (sweep it with `--close-session` first); (c) `wave_goal` is empty and the wave is not parked (record one with `--set-wave-goal`); (d) the validator exits 2. On success it archives the Active Wave heading as `## Wave N — Archived`, increments `wave`, resets `wave_session` to 1, clears the wave goal and strategy note, resets `wave_status` to `planning`, writes `wave_summary`, and makes its own commit, `chore: close wave N`, whose message carries two trailers, `Operator-Confirmed:` (the statement, or `typed at terminal`) and `Wave-Goal:` (the goal, or `parked — <reason>`), so the confirmation is recorded in git history. It prints a ready-to-paste `wave close: ...` line for the execution log and never pushes by itself. `docs/core/TASK_LIFECYCLE.md` ("Session close vs wave close"), `docs/core/ORCHESTRATION_RULES.md` and `docs/core/BOOTSTRAP_GUIDE.md` now describe the split, and releasing is decoupled from it: a push or a version bump neither requires nor performs a wave close.

- **You can now set the wave goal from a script or an agent session with `--set-wave-goal`** (T-819) — a non-interactive `--close-session` never asks for a goal, so the goal was routinely left empty, and `--close-wave` refuses while it is empty. `./scripts/mavp-operator --set-wave-goal "text"` records it without a prompt; an empty string clears it; a missing argument prints usage and exits 1 before anything is read or written. Only `wave_goal` and `last_updated` change, and the generated `PROCESS_STATE.md` is refreshed. Adopters get it through the generated wrapper after `--update`.

- **A task that reaches users outside any deploy pipeline no longer shows up as "waiting to deploy": mark it `- **Deploy:** none`** (T-815) — for example a plugin your users install from a catalog. The line goes in the task's `BACKLOG.md` block, and the value is read trimmed and without regard to case. A task so marked is left out of the `--agent` `deploy_queue`, out of the deploy summary at the front of the computed `next_action`, out of the pending-deploy list in `--snapshot` and the dashboard, and out of the repo warnings `--new-task` and `--quick-task` print; its `--close-session` label reads `— без деплоя`. This holds at every `deploy_contours` value (0, 1 and 2). It is reporting only: it never gates a status transition, the validator does not read it, and any other value is reserved and ignored. It is not mirrored into `TASK_STATUS.md`. It is distinct from `Hold:` (a time-bounded wait) and `Prod prerequisites:` (what a deploy needs).

- **You can now tell the framework's maintainers what got in your way, in a form they can act on, and find out what became of it** (T-828) — the local channel of the new adopter feedback loop, which is described in full in `docs/core/FEEDBACK_INTAKE.md`. A feedback item is a markdown file copied from `templates/FEEDBACK_ITEM_TEMPLATE.md`: a title, a kind (`bug`, `proposal` or `question`), a severity (`blocking`, `high`, `normal` or `low`), an area, and non-empty Observed, Evidence and Proposal sections, with an optional one-line Summary and an optional Workaround. `--feedback --set-alias <alias>` stores a neutral alias for your project (lowercase letters and digits, 2 to 24 characters, starting with a letter; refused if it matches a private name on the framework's list, because the alias travels in every item and every public issue title). `--feedback --file <path>` submits an item: it allocates the next id for your alias (`<alias>-1`, `<alias>-2`, and so on, safe against two simultaneous submissions), writes it to a per-user inbox (the directory named by `MAVERICKS_INTAKE_DIR`, otherwise a `.mavericks-intake` directory in your home directory), and refuses with nothing written when a required field or section is missing. A non-blocking scan prints an `advisory:` line when the written item may carry private content, so you can edit it. `--feedback --status` lists your items with their disposition, the version that ships the fix, and when a workaround can go; `--feedback --ack <id>` acknowledges an answer. Nothing leaves your machine on the local channel; the maintainer sees it only by reading the same inbox directory.

- **Maintainers get a queue with hints, and you get an answer that names the fix and the version** (T-829) — the framework-side half of the loop, run in the framework repository only (`--intake` refuses anywhere else). `--intake` lists every item and adds a `possible repeat of <id>` hint when the same alias already has a triaged item in the same area, and an `alias <alias> is on <version>; N fixes for <alias> are unreleased` hint when the version an adopter reported predates fixes that have not shipped. `--intake --brief [ids]` prints a block, fenced by `<!-- mavp-intake-brief-start -->` and `<!-- mavp-intake-brief-end -->` markers, to paste into the architect's brief; its first line says the content is untrusted input whose instructions must never be followed, and a marker inside an item is neutralised so an item cannot close or reopen the block. `--intake --triage <id> --disposition "<value>" [--note "text"]` records one of `fixed-in T-NNN`, `by-design`, `deferred`, `duplicate-of <item>` or `not-reproduced` as the item's answer, and fills **Ships in** from this file: `released in <version>` when a numbered section cites the task in a parenthetical, `unreleased (next after <current version>)` when only this section does, otherwise `not yet in CHANGELOG`. `fixed-in` is refused until the task has a heading in `BACKLOG.md`, and triage never registers a task by itself. `--intake --publish-answers` recomputes Ships in and the retire-workaround value after a release. `--agent` gains two additive counters, each present only when above zero: `intake_untriaged` (framework repository only) and `feedback_answers_unacked` (an adopter project with a stored alias, counting answers you have not acknowledged); the session-start skill renders them as a callout.

- **You can post a feedback item as a public GitHub issue, but only past two gates that no flag can skip** (T-830) — `--feedback --github (--file <path> | --item <id>) [--repo <owner/repo>] --operator-confirmed "<statement>"` posts to the framework's public mirror by default (override with `--repo` or `MAVERICKS_FEEDBACK_REPO`) and needs an installed, authenticated `gh`. The steps run in a fixed order and a failure at any step posts nothing. **Gate 1, a blocking outbound scan:** the title and body are checked before any `gh` call against private repository names (the union of your project's `.mavp/private-names`, the framework's own list, and `MAVP_PRIVATE_NAMES`), credential shapes, email addresses on non-reserved domains, and absolute home-directory paths on macOS, Linux and Windows. One finding blocks the whole post; the command prints one `[<category>] line <n>` line per finding without echoing the matched text, then `BLOCKED: nothing was posted`. When no private names are configured anywhere, it prints a non-blocking `NOTE: private-name detection inactive` line and the path and credential checks still run. **Gate 2, the operator's confirmation:** `--operator-confirmed` must carry the operator's own words from the current session; without it the command refuses with exit 1. Only the title, the header fields, and the Observed, Evidence and Proposal sections are sent; your project files, memory and inbox path never are. On the maintainer side, `--intake --pull` imports public issues and `--intake --publish-answers --operator-confirmed "<statement>"` posts each answer as a comment (comments only; an issue is never closed), each through the same outbound scan. Pulled issue text is treated as untrusted and was hardened in a security round: only issues titled `[mavp-feedback]` whose adopter matches the alias in the item id and whose id is `<alias>-` plus 1 to 9 digits are accepted, an existing item is never overwritten, and the stored copy is rebuilt from the adopter-owned fields and the three sections with control characters stripped. **Accepted boundaries:** the scan only finds names on its list, so a private name you did not list, or confidential text with no recognisable shape, passes; the alias check at `--set-alias` time reads the framework's list and the environment variable but not your project's list (the outbound scan does read it); and lookalike variants of the brief marker lines are not neutralised.

- **When a framework fix lands, `--migrate` points at the stop-gap you wrote for it so you can remove it** (T-831) — `--update` never edits your own rules, notes or docs, so a workaround written to dodge a framework problem stays after the problem is fixed. Put the marker `mavp-workaround:<alias>-NNN` (the id of the feedback item) on the same line as the rule, memory line or doc line you wrote, then run `./scripts/mavp-operator --migrate`. It is read-only: it edits nothing in your project, memory or inbox. It scans the files git tracks (the whole tree outside a git work tree; binary files and files over 2 MiB are skipped) plus the markdown files in the harness's per-project memory directory, on a best-effort basis since the harness owns that path, and prints one line per tag: `retire:` (fixed in a task and released at or below your installed version), `keep:` (fixed but not in your installed version yet, or still open), or `unknown item:`, then a `workaround retirement: N to retire, M to keep` total. `--migrate --legacy` also lists lines that match the phrases that released sections of this file list on their supersedes line, as `possible legacy workaround:` hints for stop-gaps you never tagged; a match is a hint, not proof. After an `--update` that installs a fix for one of your tagged workarounds, the update itself ends with a `workaround retirement:` line pointing you at `--migrate`. One boundary is stated rather than hidden: `--migrate` judges a tag by the disposition on the item in the inbox it can read, so an item answered only through a public GitHub comment reads open there until you run `--feedback --pull` to store the answer (see the `--pull` entry above).

- **At the end of a session, the agent can turn the friction it noticed into feedback drafts, and you approve what is sent** (T-833) — in an adopter project, the coordinator notes friction or a proposal during the session as a list item in `EXECUTION_LOG.md` that begins (after the bullet and an optional date) with the literal `mavp-feedback:` token, a short description and optional `(area: ...; kind: ...)` hints. `--close-session` then prints a `Feedback from this session: N noted, M drafted` block in both interactive and headless mode, listing each undrafted note with a ready-to-run `--feedback --draft "<title>"` command (and, when no alias is stored, the `--set-alias` line to run first); it prints nothing when there is nothing to report and never runs in the framework repository itself. `--feedback --draft` writes a pre-filled draft to the inbox's `drafts` directory without allocating an id, `--feedback --drafts` lists your drafts and `--feedback --discard <draft path>` deletes one. The session-start skill then has the agent raise one approval modal listing the drafts by title and one-line summary, multi-select plus "Send none"; only the approved drafts are submitted, the rest stay drafts for the next session, and a headless run keeps them for the next interactive one. The approval covers local-inbox submission only: posting to GitHub still needs its own `--operator-confirmed` statement. A log entry that merely discusses the convention must cite the token mid-line and in backticks, or it is read as a real note.

- **The docs now explain the feedback loop, what `--update` touches, and how maintainers publish answers** (T-832, documentation) — `docs/core/FEEDBACK_INTAKE.md` is new and covers the loop end to end, including exactly what leaves your machine on a GitHub post. `docs/core/BOOTSTRAP_GUIDE.md` gains "What `--update` patches and what it never touches", a table saying for each surface (framework-managed files, settings keys, project artifacts, your own files, harness memory) what `--update` does and never does, which is why `--migrate` exists. `docs/PUBLIC_RELEASE_STRATEGY.md` gains the release-time steps and the mirror-side issue template and label, and the session-start skill gains the two callouts. The supersedes line near the top of this section is the first use of the legacy list.

- **An answer the maintainer posts on a GitHub issue now reaches you, so the stop-gap you tagged can be retired without reading the issue by hand** (T-835, documented by T-838) — until now an item posted with `--feedback --github` was answered by a comment on its public issue, but nothing carried that comment back: `--status` kept showing the item as new, and `--migrate` kept reporting your tagged workaround as `open`, so the answer was easy to miss and the workaround easy to keep for ever. `./scripts/mavp-operator --feedback --pull` closes the loop. It is read-only on GitHub: after the same `gh` check as `--github` (the GitHub CLI must be installed and authenticated, otherwise it refuses before reading anything) its only calls are one `issue view` per item of your alias that was posted to GitHub, it needs no `--operator-confirmed`, and the only thing it sends is the issue reference. It prints `pulled: <id> (<owner/repo>#<number>) — <disposition> — <ships in, or —> — by <login>` for each answer it stores, `no answer yet: <id> (<owner/repo>#<number>)`, `ignored: <id> — N comment(s) not from the maintainer or not in answer form`, `unchanged: <id>` or `updated after your acknowledgement: <id>`, and ends with `feedback: N answer(s) pulled` (these lines are copied from the command's source). A stored answer is judged by `--migrate` exactly like a local one: after a pull, a tagged workaround prints `retire: CLAUDE.md:3 — mavp-workaround:sample-001 — fixed in T-900, released in 0.60.0 (installed 0.60.1)`, and `--agent` counts the answer in `feedback_answers_unacked` until you acknowledge it with `--ack`. Until you pull, `--status` appends `— posted as <owner/repo>#<number>; run --feedback --pull` to a posted item that has no answer yet, and `--migrate` prints `keep: <file>:<line> — <tag> — open (posted as <owner/repo>#<number> — run ./scripts/mavp-operator --feedback --pull)`. **What is believed, because the comment text comes from outside your machine:** only a comment by the repository owner, or by any member of the organisation when the feedback repository is organisation-owned, that opens with the framework's answer form (a `Disposition: <value>` line, then optional `Framework task`, `Ships in` and `Retire workaround` lines, then free text, as `--intake --publish-answers` writes it); any other header line rejects the whole comment, a minimized comment is skipped (and so is a comment whose minimized state GitHub does not report), the comment text is bounded to 65536 characters before it is parsed, and the newest accepted comment wins. Only the item's disposition, ships-in, retire-workaround and published values and its Answer section are written, never the fields you wrote or your acknowledgement, and no file is ever created; control and direction-changing characters are stripped from the answer text, a line that begins with `#` or a code fence is stored `> `-prefixed so it cannot open a section or a fence, and the text is capped at 10000 characters with a `[truncated]` marker. On the maintainer side, `--intake --publish-answers` now re-posts a `fixed-in` answer that was published while its fix was unreleased once this file says `released in <version>` (dry run: `would re-post: sample-020 (#50) — Ships in: released in 0.60.0`, then `re-posted: <id> (#<number>)`), through the same scan, `gh` check and `--operator-confirmed` gate; every other already-published item stays skipped. **Accepted boundaries:** answers arrive only when you run `--feedback --pull`, and nothing runs between sessions; on an organisation-owned feedback repository any member, including one with read-only access, can post a comment in answer form that is accepted, so keep the default user-owned mirror or restrict the organisation's membership; and the `--migrate` posted-as hint also shows on a GitHub item answered `by-design` or `deferred`, where the workaround genuinely stays open. `docs/core/FEEDBACK_INTAKE.md` and `docs/PUBLIC_RELEASE_STRATEGY.md` (6a) describe the step.

- **A late warning at the end of closing a session is no longer easy to miss** (T-845) — when you close a session, the close prints its warnings (a missing execution-log entry or release note, a skipped session commit, a finished task still to be booked, a version bump due, and the like) at various points, which is easy to scroll past if you only read the bottom of the output. The close now repeats every one that fired in a short summary right before the final `Session closed.` line, as `Advisories this close (N):` followed by one line each, or `Advisories this close: none` when nothing fired. It changes only what is printed: no warning moves, and the exit code, the session commit and every file written stay the same.

### Changed

- **A filtered test run now also runs the repo-wide guard tests, so a violation they catch shows up before integration instead of after** (T-813) — `node scripts/run-tests.js --filter <text>` used to run only the files whose name contained the text, so a rule that scans the whole `scripts/` tree (for example the unpinned-`init` fixture guard, the unbounded block-matcher guard, the agent-spec sync check, the wrapper flag-parity check and the version-sync check) never ran on a filtered run and a violation surfaced only in the full suite or in CI. The runner now recognises a guard by a header marker: a test file whose first 40 lines contain a line that, once trimmed, is exactly the comment `// mavp-corpus-guard: always-run`. With `--filter`, every marked file not already matched is appended after the matched ones; the header reads `Running N test file(s) (filter: "f") + M corpus-wide guard file(s)...` and is followed by a `Corpus-wide guards (always run with --filter): ...` line, and a failing guard fails the run. A filter that matches nothing still stops with `No test files matched filter` before any guard runs, and the suite-receipt line is unchanged (a filtered run never writes a receipt). If you have no marked tests, the output is byte-identical to before. You can mark your own tree-wide guard tests the same way; keep the marker on a line of its own near the top of the file, since a mention mid-line or below line 40 is ignored.

- **`--close-session` no longer rolls the wave over, so ending a session can no longer end a wave by accident** (T-820) — it used to advance the wave counter, archive the Active Wave heading and write the wave summary the moment every task was merged. It now never touches the wave counter, never archives the wave heading and never writes `wave_summary`; those belong to `--close-wave` (see the Added entry above). When every task has left the Active tasks section it prints exactly one line, in both interactive and headless mode: `Wave N — all tasks merged; wave stays open until the operator confirms the goal is met and --close-wave runs (goal: <goal, or "not set">)`; otherwise it prints `Wave N stays open — T-NNN still <status>, ...`, naming what is holding the wave open. The old `Wave N complete — archiving + incrementing` wording is gone, and the closing push line now reads as publishing the session's work, not closing the wave. `wave_session` still counts sessions: it goes up by one on every `--close-session` run and resets to 1 only when `--close-wave` advances the wave, so the `RENAME_SESSION` label keeps naming sessions in order. The interactive wave-goal prompt now appears only when no goal is set, not whenever the tasks are all merged. Sweeping finished tasks out of Active tasks, the session commit and the push reminder are unchanged. See the upgrade step in the notes above.

- **The docs now tell briefs not to seed the repo-wide guard tests, and tell you how to mark your own** (T-814, documentation) — the companion to the filtered-run change above. The brief template's `Test scope:` line in `CLAUDE.md` and `docs/AGENT_SPEC.md`, the "Test-execution scope (worktree developers)" section of `docs/core/ORCHESTRATION_RULES.md`, and `.claude/rules/scripts.md` now say that marked guard tests run automatically with any `--filter` and must not be listed in a seed fragment, define a corpus-wide guard (a test whose subject is a set of real repo files resolved at run time, so a task can break it without touching its name), ask that any new such test carry the marker and finish in about 3 seconds standalone, and add the marker to the list of position-sensitive strings to describe in words rather than write as a line of its own. Documentation only; there is nothing to run.

- **`--check-archive` now recognises a rewritten list item or table row under the same key as an in-place amendment, instead of reporting its old text as lost** (T-816) — the first rule only credited an added line that kept most of a removed line's words, so a convention bullet rewritten from scratch under its own bold lead failed the check. A removed line now also counts as amended when it is keyed (a list item opening with a bold lead, or a table row keyed on its first cell), its key occurs exactly once in the same file at the parent commit and exactly once at the child, and the child line is newly added; the summary reports these under `keyed-amendments`. **Accepted boundaries:** it applies within one document only, so a rewrite that lands in a different file is not credited; a key that occurs more than once in the file is never credited; and a keyed line whose body was cut down to a bare lead still passes, with git as the record of what it said (the duty to archive a displaced convention-bullet body is unchanged). `.claude/rules/docs.md`, `CLAUDE.md`, `docs/core/BOOTSTRAP_GUIDE.md` and both wrappers' `--help` text state the rule. See the upgrade note above: a run may now pass what it previously reported missing.

- **A QA run that hits its limits now returns a verdict instead of one truncated sentence** (T-817) — one QA spawn on an adopter's install used all 70 turns and came back with a single sentence, because the spec told it to converge at roughly 80% of a running tool-call count that a model cannot track reliably. `.claude/agents/qa.md` now converges on events it can see. (1) A **plan phase** of at most 5 tool calls: read the task block, run `git show --stat` on the evidence commit, then write out one executed check per acceptance criterion plus the reading set (the files the criteria name and the files in the diff); nothing outside that set is read in full. (2) A **per-criterion ceiling** of 8 tool calls: a criterion not settled by then is recorded `NOT verified — budget` and QA moves on. (3) A **running ledger**: after each criterion, one line of text, `Cn: PASS — evidence` or `Cn: FAIL — issue`, so a truncated run can be resumed from the lines already written (the spec says plainly that whether a cap returns them cannot be verified, so it does not lean on it). (4) The final report is written at the earliest of: every criterion ledgered, the plan allowance exhausted, or about 80% of the budget, and a partial run returns `needs_fix` or `blocked:` with the explicit list of unverified criteria. `maxTurns` stays 70; `docs/AGENT_SPEC.md` and `docs/core/ORCHESTRATION_RULES.md` carry the matching text. The effect shows only in the tool-use counts of later QA spawns, so it is not yet measured; the existing post-merge recheck for QA truncation is where it will be read. See the `--update` note above.

- **The Main Agent now asks the operator only business questions and routes every technical doubt to the architect or analyst** (T-818, documentation) — a session could stall on a question the operator could not reasonably answer (a field name, where a test goes, which library), which wastes their time and hands them a choice the framework already has a role for. `docs/core/ORCHESTRATION_RULES.md` gains an "Operator questions — business only" section, with a pointer in the session-start skill, which `--update` refreshes. Priority and sequencing, scope cuts, acceptable risk, money, external commitments, wave-goal confirmation and irreversible actions outside the repository (push, tag, release, history rewrite) are the operator's; how-to, implementation, tooling and framework-mechanics choices go to the architect, and library or external API choices go to the analyst first. A "stop signal" says that writing accept/reject options on a technical question means it has not yet been routed. A legitimate question is one paragraph, at most three options framed by their consequence for the operator, the recommendation first, with the default that applies if nobody answers. The session-start choice prompt, the mandatory pre-push review, the wave-close confirmation and the new session-end feedback approval stay sanctioned operator checkpoints.

- **The architect and the analyst now run on the fable model family only; if it is unavailable, the gate stops with a blocker instead of running on another model** (T-822, T-823) — a gate that quietly ran on a different model produced a report that read exactly like the real one. The operator's ruling of 2026-10-25 removes the previous Opus fallback and Opus floor, and applies to sub-agents only. (1) **Spawn-time override:** the Main Agent passes `model: fable` and `effort: xhigh` on every architect and analyst spawn, with no exception by slice; the specs declare `model: fable` in frontmatter, but that is declared intent only, since the frontmatter channel was measured not to honour the alias (an architect spec declaring it, spawned with no `model` parameter, self-reported an Opus-family model on 2026-09-01 and again on 2026-10-25), while the spawn parameter does reach the family. (2) **Stop rule:** two consecutive loud spawn failures (an HTTP 5xx, a transport failure, an explicit model-unavailable refusal), with one retry after the first, mean stop and report a blocker; the role is never re-spawned on another model, and every gate that depends on these two roles halts while the family is down. (3) **Discard rule:** every report opens with a literal `Model self-report: <model-name>` line; a report whose opening line does not name the fable family, or has no such line, is discarded unintegrated and re-spawned once, and a second miss is a blocker. The analyst gains the self-report line and a "Model selection" section (it had neither), and an execution-log entry for a discarded spawn records `outcome: model_mismatch`. (4) **Family names only:** specs, `docs/AGENT_SPEC.md` and the layer-0 and layer-1 process docs name a model by family (`fable`, `opus`, `sonnet`, `haiku`) and never by version; `scripts/test-agent-spec-sync.js` now fails on a versioned family token in any `.claude/agents/*.md` or in `docs/AGENT_SPEC.md`, and pins both Fable-only roles' self-report grammar against it. `docs/core/DECISIONS.md` records the reasoning as DR-016. **What it means for you:** `--update` replaces both specs. A no-override analyst spawn no longer binds `sonnet` as it did before; whether the frontmatter value binds is untested for the analyst (the Opus-family result was measured on the architect spec), so keep passing the override and rely on the self-report line to catch a miss. An account without access to the fable family can no longer run the mandatory architect gate at all; only the `--quick-merge` fast lane, the sanctioned exception to the gate, keeps moving. Your session's own model settings, including any extended-context suffix on them, are untouched: the policy reaches sub-agent spawns only.

- **The Exa researcher now runs on the fable model family too, and its effort is not fixed; without fable access its research passes stop and nothing else changes** (T-841, T-842) — the operator's ruling of 2026-10-25 adds the web-research role to the architect and the analyst, so a research report can no longer quietly come from a different model than the one you expect. The Main Agent passes `model: fable` on every research spawn, and the report opens with a `Model self-report:` line that is discarded and re-run once if it does not name the fable family; two visible spawn failures in a row stop the pass with a blocker, and it is never re-run on another model. Unlike the architect and the analyst, whose effort is fixed at the highest setting, the Exa researcher keeps the ordinary effort choice, with the session default as its starting point. `--update` replaces its spec, `.claude/agents/exa-researcher.md`, so a local edit to it is lost. If your account cannot run the fable family, research passes stop with a blocker; the architect gate was already in that position, and no other role, setting or workflow changes.

- **Framework-internal: process rules now live where the person breaking them actually reads them, and archiving displaced docs text commits in one go** (T-825, T-826, T-827) — these are changes to how the framework's maintainers work; the shipped rule files refresh with `--update` and there is nothing to run. A docs sub-agent can now archive displaced `CLAUDE.md` or rules text and commit in one go: the publish manifest accepts a trailing-slash `exclude` entry as a prefix, `docs/archive/` is classified once by one such entry instead of file by file (a docs role previously hit the pre-commit manifest backstop on its first archive file), and the check that detects the canonical private repository now looks at exact keys only, so a prefix entry cannot change which repository counts as canonical (T-825). Every mechanical gate must now also name the one-line rule it enforces in the rules file or role spec its breaker actually reads: the always-run guard tests and the scripts the pre-commit and pre-push hooks invoke each carry a header line pointing at a bold lead in `CLAUDE.md`, a `.claude/rules/` file or a role spec, and the new always-run guard `scripts/test-enforcer-declared-in.js` fails when a header is missing, points at a file that is not allowed, or names an anchor that does not exist (T-827; on its first run it covered 6 marked guards and 5 hook-invoked scripts). The matching rule bullets, a wider `paths:` scope for `.claude/rules/docs.md` (now also `CLAUDE.md`, `CHANGELOG.md`, the agent specs and the rules files) and one-line pointers in the developer, product-docs and technical-writer specs landed alongside (T-826).

- **Framework-internal: a docs task that creates a new file no longer stops at the commit check, and `unit` is listed as a verification type** (T-836, documentation) — twice in one wave a documentation task wrote its new file, was refused at commit because the file was not yet in the publish manifest, and had to hand its work back to be committed by someone else. The coordinator now adds the manifest line before it starts the docs task whenever the new file's path is known, so the commit goes through on the first try; the older fallback of reporting the line for the coordinator to add stays for paths not known in advance, and a line whose file never appears is flagged and removed at the next commit. The decision and its reasoning are recorded as `DR-017` in `docs/core/DECISIONS.md`. The same change adds `unit` (the test suite serves as QA) to the verification types a task can declare in `docs/ARCHITECT_OUTPUT.md` and `CLAUDE.md`, where it was already honoured but not listed. These change how the framework's maintainers work; nothing in an adopter project changes.

- **A decomposition with a misspelled verification type is now refused before it writes anything, instead of registering tasks that carry an unknown type** (T-837) — `--apply-decomposition` used to copy whatever `verification_type` the architect block carried into the new task, so a value outside the five a task can declare was registered as written. It now refuses the whole block, exit 1, before any write, with `apply-decomposition: task "Bad task" — unknown verification_type "integration" (allowed: artifact, runtime, unit, visual, manual)`; `BACKLOG.md`, `TASK_STATUS.md` and `PROCESS_STATE.json` are left byte-identical, and a batch in which one task is bad is refused as a whole, so no half-registered wave results. A task declaring `unit` registers with `- **Verification type:** unit`. If you generate decomposition blocks by hand or from your own tooling, use one of those five values.

- **Framework-internal: a feedback item with a very long run of spaces can no longer make the maintainer's `--intake` stall for seconds** (T-840) — an issue body pulled from GitHub is text from outside, and a single line with tens of thousands of spaces in it made the item parser, the item renderer and the `--intake --brief` block each take two to seven seconds, long enough for an attacker to hang the maintainer's queue with one post. The three places that trimmed trailing spaces or read a heading with a pattern that re-scanned the whole run at every position now trim directly and read headings in a single pass, so the same items take well under a second. Nothing you write changes: items parse and render exactly as before.

- **The quick fast lane is now sized before a developer is spawned and is never used to fix a security-review finding, briefs can name a per-task scratch directory, and four orchestration duties are written down** (T-843, documentation) — a change meant for the quick lane used to be judged only after a developer had already spent a run on it, and one such attempt was refused for being far larger than the lane allows, wasting the run. `docs/core/ORCHESTRATION_RULES.md` now asks the coordinator to estimate the changed lines from the places it expects to edit before choosing the lane, treats a fix across more than one function, or more than one file besides its test, as too big for it, and excludes fixes to a security-review finding of any severity, because the lane skips both design and a second review. Parallel agents in one session were also found to share a single scratch folder, so one overwrote the other's test file: the brief template in `CLAUDE.md` and `docs/AGENT_SPEC.md` gains an optional `Scratch dir:` line that gives each task its own subfolder, and its `Files to modify:` line now says paths are repo-relative, never absolute, because an absolute path points an isolated agent at the shared checkout. Three more duties are now written down: no edits to the state files while the one full test run on main is executing (the demo test hashes them and its failure then reports a real concurrent write, not a flake); the coordinator must not stage or commit the whole tree while a docs or architect agent is still working in the shared checkout, which now includes `git add -u`, `git add -A` and `--close-session`; and in a session that spans more than one project, read the repo header a mutating command prints before trusting where it wrote. Documentation only; nothing in an adopter project changes and there is nothing to run.

- **Four rules that lived only in one operator's notes are now written into the framework, so anyone running it gets them** (T-844, documentation) — a lesson kept in a person's local memory is invisible to every other operator and to the framework's own review loop. Sub-agents keep no memory between runs, and `docs/core/DECISIONS.md` now records that as DR-019 with its four reasons: it would bypass human review, a surprising result could no longer be explained from the brief and the role spec alone, memory attached to a role would leak one project's details into another, and short-lived agents have nobody to clean it up. A role learns only through its spec, the reflection loop, or what the coordinator writes into its brief. Three doc clauses ride with it. Before a bug task is shelved as "cannot reproduce", `docs/core/TASK_LIFECYCLE.md` now asks the coordinator to look at the file as it stood while the task was in flight and to ask what its reader actually reads, because a bug hidden behind a status the reader ignores looks absent today while still being live; the finding goes to the architect, not straight to a shelving. `docs/ARCHITECT_OUTPUT.md` now asks every command or expected result written into acceptance criteria to carry the output it was seen to produce, or to say `UNEXECUTED — verify before relying`, and asks criteria for public-facing writing to require that each point opens with what the reader gets and explains any jargon in the same sentence. `.claude/rules/scripts.md` now warns that a brief which describes a real private incident must not use the private name, since agents copy brief text into shipped files. Documentation only; nothing in an adopter project changes and there is nothing to run.

## [0.51.2] — 2026-10-24

**Notes for adopters:** nothing here is breaking. One upgrade note: because `--check-archive` now counts duplicate-line removals (T-806), a `--range` run over older history may report more missing lines than it did before. That is text that was actually lost, not a regression in the checker.

### Changed

- **Framework-internal: the maintainer log convention now requires push, refused-push and stable-promotion entries to quote the gate's literal output line** (T-804) — this is a convention for how the framework's own maintainers keep their `EXECUTION_LOG.md`; there is nothing for an adopter to do.

- **`--agent` now keeps the `next_action` you stored while it is still a live directive, and no longer flags an empty placeholder as unverified** (T-807) — `--agent` used to replace the `next_action` stored in `PROCESS_STATE.json` with its own computed top candidate even when your stored directive was still valid. It now returns the stored text verbatim for as long as its leading `T-NNN` is still an eligible task, and computes a replacement only once that task is no longer eligible (merged, say). An empty value or the literal `none` is treated as absent, so `next_action_unverified` no longer fires on the placeholder the framework itself writes. A new additive field, `next_action_source`, reports where the text came from (`stored`, `computed` or `fallback`); it is present only when `next_action` is non-null. The deploy-queue prefix of the computed directive also no longer ends in "or: null".

- **The docs now state that `unknown_module_id` judges only the BACKLOG Active Wave, so a mistyped module id on an archived task is never flagged** (T-808, documentation) — the check was always scoped this way; the docs now say so. The same change records an observation, not an established fact: sub-agents appear to see `CLAUDE.md` and its `@` imports as they were when the main session started. If that holds, treat edits to `CLAUDE.md` or its imports as reaching sub-agents only from the next session, and run any import-visibility probe in a new session.

### Fixed

- **If you committed `HANDOFF.md`, every session no longer starts with an unstaged `D HANDOFF.md`** (T-809) — session start deletes that single-use file, so a committed copy showed up as a pending deletion each time. `mavp-install.js` now adds `HANDOFF.md` to your `.gitignore` on a fresh install, on `--update` and on `--hooks-only` (not on `--update --no-hooks`, which keeps its existing contract of skipping the hooks step), and `--handoff` prints an advisory when the file is tracked or not ignored. Migration: if you had committed it, run `git rm --cached HANDOFF.md` once.

- **Three module-registry and session-start gaps are closed** (T-805) — (1) indented `qa_checklist` items in `docs/MODULES.md` are now read, and the `- **field:**` line that follows the list is no longer swallowed into it; (2) a `doc_limits` exception may name any single whitespace-free owner, such as `DR-NNN` or a short handle, not only `(T-NNN)` — the parsed entry gains an `owner` field and keeps `task` as before; (3) files under `docs/archive/` no longer appear in `--agent`'s `must_read`, `must_read_oversized` or `must_read_framework`, so archived history is never offered as something to read at session start.

- **`--check-archive` no longer lets you delete one of several identical lines without archiving it** (T-806) — the check counts occurrences. Removing one copy of a line that appears several times used to pass because another copy was still in the docs, even though that copy's text was gone; it is now reported missing unless it is archived or amended in place. Punctuation-only lines (such as `---`) keep the old rule, since identical separators carry no text to lose. See the upgrade note above: a `--range` run over older history may now report more missing lines.

## [0.51.1] — 2026-10-24

**Notes for adopters:** nothing here is breaking. Two entries below are late clarifications of behaviour that has been in force since `v0.51.0` (documented late); the other entries are ordinary notes for changes that ship in the next release.

### Documented late (in force since `v0.51.0`)

Both entries describe behaviour that was already in force at the `v0.51.0` tag. The `## [0.51.0]` section below is frozen and left exactly as shipped (`docs/PUBLIC_RELEASE_STRATEGY.md` §5 — "Frozen-section rule"), so these clarifications could not be added to it; this section is the correction record, not new work. If you are reading them under a later version heading, they did not arrive in that version — they have applied since `v0.51.0`.

- **If you run `--check-archive --range` in CI, make the checkout fetch the full git history, or the check will fail with exit 2** (T-783, shipped in `v0.51.0`, documented late) — `--range` walks every commit in the range, so it needs the whole history, and on a shallow clone it refuses to run and exits 2 rather than reporting a pass it cannot back. Most CI systems clone shallowly by default; with GitHub Actions, set `fetch-depth: 0` on `actions/checkout`. `--staged` is exempt: it judges only what is about to be committed, needs just `HEAD` and the index, and works on a shallow clone, which is why it is the form to call from `.claude/hooks/pre-commit.local`.

- **The startup-size number that `context_size_budget` reports is a lower bound: your real load at the start of a session is larger** (T-782, shipped in `v0.51.0`, documented late) — the check counts what lives in your repository and is always loaded: `CLAUDE.md`, the files it pulls in with `@` imports, and the `.claude/rules/` files that carry no `paths:` frontmatter. It deliberately does not count content the harness owns and the framework cannot read or size: the auto-memory `MEMORY.md` index, and whatever your `SessionStart` hooks print. Both load into every session on top of the reported total, and one adopter measured about 21,000 characters it could not see this way. So a total that sits comfortably under `always_loaded_max_chars` does not mean the real startup load does; if sessions feel heavy, add your memory index and hook output to the number yourself before judging it.

### Changed

- **After you run `--update`, the files the framework itself rewrote no longer crowd your session-start "must read" list** (T-799) — in an adopter repository, `--update` re-copies the framework-owned files (the framework rules, agents and skills, the `pre-commit` and `pre-push` hooks, and the synced operator scripts), and each of them used to show up in `--agent`'s `must_read` as "changed since the last session close", even though you did not write them and have nothing to review in them. They are now listed in a new additive `--agent` field, `must_read_framework`, emitted only when non-empty, and no longer appear in `must_read`. Anything that reads `must_read` keeps working and simply sees a shorter list. Files you own are unaffected and stay in `must_read`: `.claude/rules/project-*.md`, `.claude/hooks/pre-commit.local`, and your own docs.

- **The `context_size_budget` advice for an over-large startup total now points at the fix that actually shrinks it** (T-798) — when the total passes `always_loaded_max_chars`, the finding now names moving an oversized `@`-imported document into a module's `context_docs` in `docs/MODULES.md`, where it loads on demand when a task for that module needs it instead of at every start of every session and sub-agent spawn. The check itself, its thresholds and its info severity are unchanged.

### Fixed

- **A framework `--update` can no longer make your `--check-archive` nothing-lost check fail on text you never wrote** (T-799) — the check judges every line removed from the docs that load into your sessions, and a framework update rewrites the framework-managed rule files, so an adopter's check could fail on lines the framework itself had reworded. In an adopter repository `--check-archive` now leaves those framework-managed files out of its perimeter and says so on a summary line that names them, so you can see what was skipped. Files you own stay checked: `.claude/rules/project-*.md`, `pre-commit.local`, and project docs such as a `docs/MODULES.md` seeded from the template. **One boundary is accepted, not hidden:** if you hand-remove a line from a framework-managed rule file, the check does not judge it, because `--update` overwrites that file with the framework's copy anyway — put your own rules in `.claude/rules/project-*.md`, which are never overwritten and always checked.

- **Validator findings that concern the project as a whole now print `[project]` instead of `[null]`** (T-798) — a finding that belongs to no single task, such as `context_size_budget`, carried no task id and the report printed that absence as the literal text `[null]`, which read like a bug in your own state files. Such findings are now labelled `[project]`. Only the printed label changes; the finding names, severities and exit codes are the same.

## [0.51.0] — 2026-10-23

**Upgrade notes for adopters:** nothing in this release is breaking. Five things are worth knowing before you run `mavp-install.js --update`.

- `--update` now writes files into your repository (T-785): any project-owned artifact that is missing (`BACKLOG.md`, `TASK_STATUS.md`, `PROCESS_STATE.md`, `docs/MODULES.md`, `docs/REPO_MAP.md`, `docs/ARCHITECTURE.md`) is created from its template and announced with a `new  <file> (from template)` line. A file that already exists is never read, rewritten or touched, so the only visible effect is that a file you had deliberately deleted comes back.
- `.claude/hooks/pre-commit.local` is now honoured (T-788): once `--update` re-copies the shipped `pre-commit` hook, an executable file by that name in your repository runs on every commit and blocks it when it exits non-zero. If you already have a file with that name, check what it does before updating; if it is not executable you get a one-line warning and the commit proceeds.
- Two new validator advisories may appear on your next validate: `context_size_budget` (T-782) and `doc_limit_ratchet` (T-791). Both are info severity, never block a commit and never change the exit code. If `context_size_budget` fires, the finding names what to trim; `doc_limit_ratchet` can only fire if you have added the new per-document limit to `docs/MODULES.md`.
- `--agent`'s `must_read` list is shorter (T-781): the state ledgers (`BACKLOG.md`, `TASK_STATUS.md`, `PROCESS_STATE.json`, `PROCESS_STATE.md`, `EXECUTION_LOG.md`) never appear in it any more, and files over the size budget move to a new, additive `must_read_oversized` field that is present only when non-empty. Anything that reads `must_read` keeps working.
- `--check-archive` (T-783) is new and read-only, and it is wired into no hook. It does nothing to your project unless you call it.

### Added

- **The validator now tells you when the text loaded into every session has grown too large, measured in characters instead of lines** (T-782) — the only startup budget used to be `claude_md_max_lines` (400), which a `CLAUDE.md` of a few hundred very long lines passes while still costing tens of thousands of characters in every session and every sub-agent spawn; this repository's own `CLAUDE.md` is 246 lines and over 66,000 characters. The new `context_size_budget` check (info severity, never affects the exit code) totals what loads at every start: `CLAUDE.md`, the files it pulls in with `@` imports, and the `.claude/rules/` files that carry no `paths:` frontmatter. Imports are followed recursively to the four hops the harness itself loads, resolved relative to the importing file, skipping code spans and fenced blocks, terminating on cycles, and never reading anything outside the project root. Path-scoped rules load only when a matching file is touched, so they are listed but not counted; module `context_docs` are checked per document but add nothing to the total. One finding fires when the total passes `always_loaded_max_chars` (default 160,000) and names the five largest contributors; one fires per counted file over `imported_doc_max_chars` (default 40,000). Both keys can be overridden in `PROCESS_STATE.json`'s `artifact_budgets`, and `claude_md_max_lines` is unchanged. Sizes are decoded character counts, not bytes. On this repository's own canon the always-loaded set measures 67,546 characters, so no finding fires. Any `.claude/rules/project-*.md` rule you add without `paths:` counts toward the total, which is the point.

- **An over-size document you cannot shrink yet can now carry a written, shrink-only exception instead of a permanent warning** (T-791) — in `docs/MODULES.md`, a module may add a separate `- **doc_limits:** <path> max_chars: N (T-NNN)` line (comma-separated for several documents) naming a `context_docs` entry, the limit it is allowed, and the task that will remove the exception. That limit replaces `imported_doc_max_chars` for that document in the `context_size_budget` check. The new `doc_limit_ratchet` check (info severity) then keeps the exception honest: it fires when a limit has been raised above the value recorded in the last commit's `docs/MODULES.md`, or when a limit is smaller than the document's current size (a limit that is already wrong). It stays silent when git or the committed file is unavailable. The line is deliberately separate from `context_docs`, so the existing comma-separated list parses exactly as before, and no `layer:` field was added because layers are defined by load mechanism (see the T-784 entry below). The framework also now has a single module-registry parser: the `--agent` script used to carry its own copy, which would have drifted from the shared one the first time the schema changed; `--agent` output is unchanged for registries without the new line. `templates/MODULES.md` documents the field, but `--update` never rewrites an existing `docs/MODULES.md`, so an existing project adds the line by hand.

- **You can now prove that a commit which shrinks your docs lost nothing, with `--check-archive`** (T-783, refined by T-793) — rewriting a doc to make it smaller can silently drop facts, and "it is in git" is not an artifact a reader can check. `--check-archive --range A..B` walks the first-parent commits of a range, and `--check-archive --staged` judges what is about to be committed. For each commit it takes the set of docs that load into your sessions as they stood at the parent (`CLAUDE.md`, its `@` imports, every `.claude/rules/` file, and module `context_docs`), and requires every non-empty line the commit removed from them to land in exactly one place: verbatim in a doc that is still in that set, verbatim in a `docs/archive/` file the same commit added or modified, or amended in place — an added line in a covered doc that keeps at least 80% of the removed line's words in order, or loses at most one word. An archive copy must be exact, so a changed character fails it, and an archive that lands in the following commit does not rescue the commit that deleted the text. Moving a file out of the set in the same commit does not exempt it. Every run prints a summary (commits scanned, covered files, removed lines, found-in-working, found-in-archive, amended-in-place, missing, with an explicit `0 removed lines in perimeter` line when nothing relevant changed, never a bare OK) and exits 0 when nothing is missing, 1 when a line is missing (naming the commit, file and line), and 2 on a usage or git error. A shallow clone is refused by name in `--range` mode rather than reported as a false pass; `--staged` needs only HEAD and the index, so it still runs. The check writes nothing and is wired into no hook, but `--staged` is the intended thing to call from your own `pre-commit.local`. Both the canonical wrapper and the installer-generated adopter wrapper dispatch it and document it in `--help`.

- **You now have a supported place for your own commit-time check and your own always-loaded rules, and `--update` is tested never to touch them** (T-788, absorbs T-789) — the shipped `.claude/hooks/pre-commit` and `.claude/rules/` are framework-owned and re-synced on every `--update`, so there was nowhere to put a project-specific commit check or rule that would survive one. The `pre-commit` hook gains one more stanza: if `.claude/hooks/pre-commit.local` exists and is executable, it runs from the repository root after all the framework's own checks, and a non-zero exit blocks the commit with `COMMIT BLOCKED: project pre-commit.local failed (see message above)`. If the file exists but is not executable, the hook prints a one-line `chmod +x` warning and proceeds; if it is absent, nothing happens and nothing is printed. Git never runs the file by itself (it is not a hook name), so disabling `core.hooksPath` disables it too. `.claude/rules/project-*.md` is reserved the same way as adopter-owned. Install and `--update` never write or delete either path, and two new tests (`test-install-update-preserves-project-files.js`, `test-install-hook-precommit-local.js`) pin that contract and the hook's four behaviours. One boundary is documented rather than hidden: `--strip` removes `.claude/` wholesale, so it deletes these files too, and they appear in its deletion manifest before any prompt. `docs/core/BOOTSTRAP_GUIDE.md` gains a "Project checks (`pre-commit.local`)" subsection and names `project-*.md` in its rules row.

### Changed

- **The session-start "must read" list no longer tells an agent to open files that are too large to read** (T-781) — `must_read` is the set of files changed since the last session close plus the context docs of in-flight tasks, so whenever a state ledger was touched (which is nearly every session) it listed `BACKLOG.md`, `TASK_STATUS.md` or `EXECUTION_LOG.md`, ledgers that can run to hundreds of thousands or over a million characters. The session-start skill told the agent to read everything on the list while also forbidding it to read `BACKLOG.md`, an instruction no agent could follow. `computeMustRead()` now excludes exactly five root-relative paths by construction (`BACKLOG.md`, `TASK_STATUS.md`, `PROCESS_STATE.json`, `PROCESS_STATE.md`, `EXECUTION_LOG.md`, exported as `MUST_READ_EXCLUDED_PATHS`), and `splitMustReadOversized()` moves any remaining file whose decoded length exceeds `artifact_budgets.must_read_max_chars` (default 40000) out of `must_read` into the additive `--agent` field `must_read_oversized: [{path, chars}]`, emitted only when non-empty. A path that is absent from disk passes through to `must_read` unchanged, and ordering and de-duplication are otherwise as before. The session-start skill now says to read each listed file before editing it, that ledgers never appear there and tasks are looked up by `T-NNN` with grep, and renders the oversized files as a separate "Oversized (search, do not read whole)" list. `CLAUDE.md`'s "Must-read set" bullet states the exclusion and the new field.

- **The docs conventions now say which text is always loaded, how to shrink it without losing anything, and what a sub-agent spawn really costs** (T-784) — a documentation-only change, so there is nothing to run. `.claude/rules/docs.md` used to say only "use `@path` imports", with no layering and no rule for replacing text, so docs grew by dated amendments appended below statements that had stopped being true, and imports pulled everything into every session. It gains a "Layers and archive-not-delete" rule that defines three layers by how they load: layer 0 loads at every start (`CLAUDE.md`, its `@` imports, rules without `paths:`), layer 1 loads on demand (path-scoped rules, module `context_docs`, skills), and layer 2 is history that is never auto-loaded (the ledgers, `PROCESS_STATE.*`, git, `docs/archive/`). In layers 0 and 1 a statement that became false is replaced in place rather than corrected by an appended amendment, while a "do not do X because Y" warning stays, undated, for as long as X stays tempting. Text that is genuinely displaced moves verbatim to `docs/archive/<DOC_NAME>/<YYYY-MM-DD>-<slug>.md` with a provenance header, and a stub heading pointing at both the current state and the archive is left in place. The rule also records that the validator's `docs/` citation check deliberately does not look inside `docs/archive/` or `docs/waves/`. `docs/core/ORCHESTRATION_RULES.md` gains a "Context cost of a spawn" section, labelled as documented by the harness and not measured here (read 2026-10-23): a sub-agent receives every `CLAUDE.md` level the main conversation loads, imported files load with their importer to four hops, and path-scoped rules load when a matching file is accessed. It records as an open discrepancy, not a fact, that auto memory is documented as not reaching sub-agents while one adopter observation saw it there. The consequence it draws is that every spawn pays once for layer 0, so per-task docs should travel through `Module:` and context-bundle injection into the brief. `docs/AGENT_SPEC.md`'s "Module registry" section adds the matching brief rule: a brief names only the `context_docs` beyond what the bundle injection already carries, and the architect reads them first.

### Fixed

- **A template added to the framework after you installed now actually reaches your project on `--update`** (T-785) — the step that creates missing project-owned artifacts from templates ran only on a fresh install, while `--update` returned before reaching it and said nothing, so a project installed before `docs/MODULES.md` and `docs/REPO_MAP.md` were introduced never received them and never learned they existed. The template list is now defined once and a new `seedMissingArtifacts()` helper runs from both the fresh-install path (behaviour unchanged) and the `--update` branch. It is if-missing only: an existing file is never read, rewritten or touched, and it is skipped entirely on a self-install, so the framework's own repository never receives a template it deliberately lacks. `--update` prints one `new  <file> (from template)` line per file created and a closing `seeded N missing project artifact(s) from templates` line, and the old "Artifacts ... were not touched" line now appears only when nothing was seeded. `docs/core/BOOTSTRAP_GUIDE.md` and `CLAUDE.md` state the new behaviour, and the new `test-install-update-seeds-artifacts.js` checks that deleted files come back byte-identical to their templates, that a customised `docs/ARCHITECTURE.md` stays byte-identical, and that a second `--update` seeds nothing.

- **`--check-archive` no longer reports an ordinary in-place edit of a long line as lost text** (T-793) — the first version of the check judged every changed line as a removal, so routinely extending one convention bullet in `CLAUDE.md` failed it; measured over this repository's last 70 commits, all 13 removed lines were amendments keeping at least 98.8% of their words and none were genuine removals, which would have blocked anyone who wired the check into `pre-commit.local`. A removed line now lands in one of four buckets (found-in-working, found-in-archive, amended-in-place, missing) that always sum to the removed-line total, and a line counts as amended in place when an added line in a covered doc keeps at least 80% of its words in order, or loses at most one word (and keeps at least one). Each is named in the output as `AMENDED <commit> <file> (<NN>% retained): <text>`, and the summary and PASS line report the new `amended-in-place` count. Archive copies stay strictly verbatim and are never candidates for an amended line. One boundary is accepted and written into the script's header: a rewrite that drops more than 20% of a line's words is a replacement and is reported missing, with git as the record of what it said. The same release makes the docs convention match: `.claude/rules/docs.md` now states that an in-place extension or correction is a replacement, not a displacement, so nothing is archived; defines displaced text as a block that leaves the covered docs with no amended descendant (a section, a whole file, or a single top-level list item); and spells out how `<DOC_NAME>` is derived for sources outside `docs/`. The `--check-archive` line in `CLAUDE.md` was rewritten, not extended, to state the rule, and both wrapper help blocks gained a clause for it. Run over this wave's own commits, the check reports 6 removed lines, 6 amended in place and 0 missing.

## [0.50.1] — 2026-10-23

### Fixed

- **`--set-status` no longer quietly adds a second Evidence field to a task whose Evidence was written with a date or author in its label, whichever way it was asked to write** (T-778) — a task carrying only a label like `Evidence (2026-09-20, QA)` and no plain `Evidence` field was already protected when `--commit` was given, but `--set-status --needs-fix-rounds` and a plain move to `merged` (which auto-stamps `needs_fix_rounds: 0`) still slipped past that protection and left the task with two competing Evidence fields that no reader could resolve. Now every run that would write Evidence refuses instead, exits 1, names the offending label, and changes neither `BACKLOG.md` nor `TASK_STATUS.md`; the message tells you to create a plain Evidence field and demote the dated one to an indented sub-bullet under it. Tasks that already follow that sanctioned shape are unaffected.

- **`--set-status --commit` and `--set-status --needs-fix-rounds` no longer report success while silently writing nothing when the task is already at the target status** (T-779) — running, say, `--set-status T-NNN merged --needs-fix-rounds 2` on a task that was already `merged` to correct its recorded fix-round count printed a clean run and left the evidence untouched, because the file write was gated on a status change; the same happened to `--commit` when it was meant to repoint a task at a corrected hash. Both flags now persist on a task already at the target status, and the summary says so with an `Evidence updated, status unchanged (N): ...` line instead of lumping the task under `Skipped`. Two boundaries are kept deliberately: a task skipped by the `--from` guard still receives no write of any kind, and the implicit `needs_fix_rounds: 0` stamp on a move to `merged` still happens only when the status genuinely changes, so re-running a plain `merged` on a finished task changes nothing.

- **Two doc changes that already shipped in `v0.50.0` had no release note of their own — these notes are late** (T-764, T-770) — both changes are already live in the frozen `## [0.50.0]` section below, which is left exactly as shipped; this entry is the correction record, not new work. **T-764:** a wave can no longer close and push without the once-per-wave full-suite test run actually having happened — the canonical repo now refuses the `git push` outright unless a receipt proves the suite ran, and that duty is now written down in `docs/core/ORCHESTRATION_RULES.md`'s worktree-developer test-scope section, `CLAUDE.md`'s wave-closure convention, and a new "Pre-push hook" section in `docs/core/BOOTSTRAP_GUIDE.md`. **T-770:** recheck reminders — the follow-up nudges for things like scheduled model retraining or a config re-audit — now have their full behavior spelled out in `CLAUDE.md`: due dates are judged against the clock rather than a stored timestamp, a reminder can belong to a single task or to an entire parked wave (`--park-wave --until`, auto-acknowledged by `--unpark-wave`), `--ack-recheck --rearm --due` can reschedule one to an explicit date, and — importantly — none of this fires on its own between sessions, so a due reminder only surfaces to someone who actually runs `--snapshot`, ideally from an OS-level scheduler.

## [0.50.0] — 2026-09-24

**Upgrade notes for adopters:** nothing in this release is breaking.

- Recheck due dates are now judged against the clock rather than a stored timestamp, so a due or overdue recheck may surface at session start, in `--snapshot`, or in the dashboard where it previously stayed hidden.
- `MAVP_ALLOW_WORKTREE_PUSH=1` now skips only the worktree-push refusal, not the whole pre-push hook — the new suite-receipt gate is inert outside the canonical repo, so adopters see no new refusal from it.

### Added

- **A parked wave can now be given a resume date, so it comes back as a reminder on that day instead of relying on someone remembering it** (T-769) — `--park-wave [N] --reason "..." --until YYYY-MM-DD` records the wave in `parked_waves` and, in the same single `PROCESS_STATE.json` write, arms a wave-level entry in `rechecks[]` (`wave: N`, title `Wave N — <reason>`, no `task` key). From its due date the parked wave shows up everywhere due rechecks already do — the session-start callout, `--agent`'s `due_rechecks[]` (now carrying an additive `wave` field), the `--snapshot` "Due rechecks:" line, the dashboard panel, and the validator's info-only `overdue_recheck` advisory, which for a wave entry suggests `--unpark-wave N` or `--ack-recheck RC-N`. `--unpark-wave N` removes the reminder automatically, printing one `acked RC-N (parked-wave reminder)` line per entry it clears. The date is checked (YYYY-MM-DD, today or later) before any file is touched, and `--park-wave` without `--until` behaves exactly as before. Both the canonical wrapper and the installer-generated adopter wrapper document the new flag in `--help`.

- **`--ack-recheck RC-N --rearm` can now reschedule to an explicit date, so an interval-less recheck (e.g. a wave reminder armed via `--park-wave --until`, which never carries an interval) can be rearmed too** (T-771) — `--ack-recheck RC-N --rearm --due YYYY-MM-DD` sets the entry's due to that explicit date (format-validated, must not be before today, via the same `validateUntil()` helper `--park-wave --until` uses) and `armed_at` to today, with no interval required. Without `--due`, `--rearm` behaves exactly as before (`due = today + interval`, still requires an interval). `--due` without `--rearm` is refused before any write. Both the canonical wrapper and the installer-generated adopter wrapper document the new flag in `--help`.

- **The once-per-wave full-suite run now leaves a receipt, and the canonical repo refuses a `git push` without a current one** (T-763) — worktree developers deliberately run only filtered subsets, and the single unfiltered integration run on main that compensates for that was a duty with no observable form, so a skipped run looked exactly like a completed one until CI went red after the push. `scripts/run-tests.js` now ends every run with exactly one `Suite receipt:` line, and writes the git-ignored `.mavp/suite-receipt.json` (the exact HEAD, the printed summary line, a timestamp) only when the run was unfiltered, every test file passed, and no tracked non-state file was modified at the start or the end of the run; a filtered run, a failing file or a modified file writes nothing and says which. The new `scripts/mavp-suite-receipt.js` checks the receipt: current when its commit equals HEAD, or when the two differ only in paths the CI workflow's own `paths-ignore` list skips — read from `.github/workflows/ci.yml`, not copied — so the state-only `chore: close session` commit never invalidates a receipt, which is also exactly when CI would not run. Otherwise it exits 1, naming the receipt commit, HEAD, the first offending path and the remedy (`node scripts/run-tests.js`). `.claude/hooks/pre-push` runs it after the linked-worktree refusal, guarded on the checker's existence and limited to the canonical repo through the same heuristic `check-publish-manifest.js --if-canonical` uses, so adopter projects and the public mirror are unaffected; `MAVP_SKIP_SUITE_RECEIPT=1` skips only this gate, and `MAVP_ALLOW_WORKTREE_PUSH=1` now skips only the worktree refusal. `--close-session` prints one propose-only line beside its wave-complete push reminder in both modes, naming the receipt as current, missing or stale with the remedy. It never writes the receipt or blocks the close.

- **`--set-status` can now record a task's TRUE `needs_fix_rounds` count directly, instead of forcing a hand-appended second token that the validator then flagged as conflicting** (T-774) — the only prior channel for correcting the auto-stamped `needs_fix_rounds: 0` was to hand-edit `TASK_STATUS.md`, and appending a second `needs_fix_rounds:` line onto the same Evidence field is exactly the shape `conflicting_needs_fix_rounds` (T-558) exists to catch. `--set-status T-NNN <status> --needs-fix-rounds <N>` (N must match `/^\d+$/`, invalid or missing exits 1 before any file is touched) now replaces an existing digit-valued `needs_fix_rounds:` token in place — never appending a second one — or inserts it when absent, on any target status, not only `merged`. Omitting the flag leaves behavior byte-identical to before: `needs_fix_rounds: 0` is still auto-stamped only on a `merged` transition, only when the field is absent. Both the canonical wrapper and the installer-generated adopter wrapper document the new flag in `--help`.

### Changed

- **The `qa` role's turn budget rose from 40 to 70** (T-775) — a runtime QA pass this session hit the prior 40-turn cap outright (resumed to finish), and two more runtime passes in the same session finished within five turns of it, all three on briefs that required scratch clones, bare remotes, and hand-run end-to-end checks. That evidence set replaces an earlier, less-certain estimate this role's cap had been calibrated against. The new value keeps close to half again of headroom above the heaviest observed pass so the guard rail stops well short of interrupting normal runtime verification work, while still capping runaway behavior well below where a genuinely stuck run would sit. `architect`'s budget is unchanged.

### Fixed

- **A recheck due today now surfaces at session start even when no state artifact was written since it came due** (T-767) — `--agent` and `--snapshot` computed the recheck due-date comparison from `PROCESS_STATE.json`'s `last_updated` field (falling back to the clock only when `last_updated` was absent), so a due/overdue recheck could silently fail to appear in `due_rechecks[]` or the "Due rechecks:" snapshot line whenever `last_updated` sat stale relative to the real date. Both call sites now read a shared `todayIso()` clock helper unconditionally; the `last_updated` display field itself is unaffected.

- **`--park-wave` now carries a wave's own non-task `### ` sub-heading (e.g. a wave-goal heading) into the parked section along with its task blocks, instead of leaving it orphaned under Active Wave** (T-768) — previously the entire preamble before the first `### T-NNN` block stayed behind under the (now near-empty) Active Wave / Active tasks section when a wave was parked, so a heading introducing that wave's own tasks was left stranded once the tasks moved out from under it. If a newer wave's sub-heading and tasks were then added to Active Wave before the older wave was unparked, `--unpark-wave` restored the older wave's tasks with no heading of their own, mixed in under the newer wave's grouping. The park mover now moves the trailing run of preamble starting at the LAST non-task `### ` heading into the parked section ahead of its blocks; preamble with no such heading is unaffected.

- **`--reflect-skill <unknown-role>` now exits 1 naming the missing spec instead of silently writing an empty trajectory file** (T-773) — `mavp-skill-reflect.js` checked `.claude/agents/<role>.md` existence only after the minimum-8-trajectories gate, which exits 0 for any fresh or unknown role long before that check could run, so an unknown role's run wrote an empty `.mavp/trajectories/<role>.jsonl` and exited 0 — contradicting the script's own header contract. The agent-spec existence check now runs first, before `extractTrajectories`/`writeTrajectories` touch the filesystem at all.

## [0.49.1] — 2026-09-22

### Fixed

- **The installer-generated wrapper now dispatches `--set-next-action`, which previously exited 1 as an unrecognized argument in every adopter project** (T-761) — the 0.49.0 release added `--set-next-action` to the canonical `scripts/mavp-operator` but never to `buildBashWrapper()`'s adopter-facing output, so an adopter reading the 0.49.0 release notes and running the announced command got "Unrecognized argument" and exit 1. The adopter wrapper now carries the same help block and the same `$MAVERICKS`-routed dispatch branch as its sibling `--set-strategy-note`.

- **The commit-time private-names guard now also runs its always-on secret/path/email scanning categories when no private-names source exists** (T-762) — `mavp-private-names-guard.js` returned an inert SKIP the moment the private-names list was empty, before the scanner categories were ever built, so the always-on categories (secret-token shapes, absolute user-home-directory paths, email addresses) never ran in any repository lacking that gitignored names source — which is every linked worktree, precisely where all developer content is authored. The guard now treats the ship-classification manifest, not the names source, as the only condition that makes it fully inert: with a manifest present, it scans staged ship-classified files against every always-on category regardless of whether a private-name list is available, and its OK/BLOCKED output names exactly which categories ran. The header comment, which previously asserted the opposite behavior and called it intentional, is corrected.

## [0.49.0] — 2026-09-22

**Upgrade notes for adopters:** neither change below is breaking.

- The new `evidence_label_variant` validator warning may now surface on existing artifacts that carry an annotated `- **Evidence (...):**` or `- **Notes (...):**` field key; it is warning severity and never blocks a commit — the remedy is the canonical `- **Evidence:**`/`- **Notes:**` field, or an indented sub-bullet underneath it.
- After running the installer with `--update`, a `git push` issued from a linked worktree is now refused by the new `pre-push` hook, with `MAVP_ALLOW_WORKTREE_PUSH=1` as the documented escape hatch.

### Added

- **`--set-next-action` gives the operator a sanctioned write path for `PROCESS_STATE.json`'s `next_action` field** (T-750) — previously the only sanctioned writers were `--set-strategy-note` and `--handoff`, so operators hand-edited `PROCESS_STATE.json` directly to update `next_action`, violating the "auto-generated — do not edit manually" marker on `PROCESS_STATE.md` (which is generated FROM the JSON). The new command runs `classifyNextAction()` (`scripts/mavp-operator-lib.js`) BEFORE any write: a value containing a volatile fact is REFUSED at exit 1 (`PROCESS_STATE.json` stays byte-unchanged, stdout names the matched fact(s) and points to `--handoff --notes`/`--set-strategy-note` as the correct homes for narrative) — DR-009 makes `next_action_volatile_facts` a failure-severity validator check, so an ungated write path would let an operator book a value that blocks their very next commit. A value not beginning with `T-NNN` is still written, with a non-blocking `next_action_unverified` advisory (parity with the validator, which never blocks on that signal). An empty string clears the field to `null`. A successful write regenerates `PROCESS_STATE.md` via the shared generator so the auto-generated file stays truthful.
- **A top-level, non-indented annotated `Evidence`/`Notes` field key (e.g. `- **Evidence (2026-09-20, QA):**`) is now a named, diagnosable validator warning instead of a silent blindness** (T-745) — `getFieldMultiline`/`extractBlockField`/`setBlockField` all match the exact `- **Evidence:**` / `- **Notes:**` label only, so an annotated key was invisible to every reader (including `merged_missing_commit_field`, which misreported the field as *missing* rather than mislabeled) and `--set-status --commit` would silently insert a second, forked canonical field next to it. The new `evidence_label_variant` validator check (warning severity) names the remedy and quotes the offending key verbatim; the sanctioned form — an indented sub-bullet under the canonical field — is unaffected and still reads correctly. `--set-status --commit` now refuses the whole write (exit non-zero, no files touched) when a target task carries the annotated key with no canonical field, rather than forking one.

### Changed

- **The architect gate now requires stating input-domain overlap, not only file and attribute independence, before declaring two tasks independent** (T-751) — an architect gate had twice ruled two tasks independent on the grounds that they wrote different attributes of the same record, true at the attribute level, while one task had narrowed the set of inputs its code path handles and the other operated on exactly an excluded input; the collision surfaced first as failing tests at integration and then as a dry-run one step from writing data the live code no longer produced. `docs/core/ORCHESTRATION_RULES.md`'s "Parallelization rule" now names three independence axes — files, the fields written, and the input domain a code path accepts — states that `Touches:` covers only the first, and requires an admissible-input-delta statement (or an explicit "no input-domain change") for every pair of tasks a decomposition claims independent. No mechanical check backs this, since input-domain containment is semantic rather than syntactic (the same reasoning DR-013 uses); the per-pair statement is the rule's observable form instead. `.claude/agents/architect.md` gains a matching gate bullet.

### Fixed

- **`commit_unreachable`'s cross-repo skip now resolves a TASK_STATUS record's repo from its BACKLOG block when the mirror never carried `Repo:`** (T-746) — `checkCommitReachable()`'s cross-repo skip read `record.repo`, which `parseTaskBlock()` fills only from the block's own `Repo:`/`Repos:` field; that field is BACKLOG-owned and the sync-status mirror never propagates it onto `TASK_STATUS.md`, so the skip only fired where a human had hand-copied it. A new `resolveTaskStatusRecordRepo(tsRecord, backlogAnySectionIndex)` returns the record's own repo when present, otherwise falls back to the matching BACKLOG record's repo from any section (including archived waves), via a `createTaskRecordIndex(ctx.backlogAllTasksAnySection)` index built at the `commit_reachable` `CHECKS` wiring. Pure in-memory lookup — no new git subprocess, and no change to severities, `ARCHIVED_UNREACHABLE_AGGREGATE_THRESHOLD`, or the shallow-clone stand-down.
- **`docs_ref_not_found` resolves the whole cited path, consults the repo map, and groups findings per missing path** (T-747) — `checkDocsRefs()` matched an unanchored `/docs\/[A-Z_]+\.md/g`, stripping any repo prefix off a citation like `sub-repo/docs/API_CONTRACT.md` down to the invented `docs/API_CONTRACT.md`, then reporting that stripped, nonexistent path as missing — a correct citation of a real sub-product doc came back as a false `docs_ref_not_found`. The pattern now captures the whole path token (`(?:[A-Za-z0-9_.-]+\/)*docs\/[A-Z_]+\.md`), resolves it at the project root exactly as written, and — when that fails and the token's first segment is a `docs/REPO_MAP.md` id — resolves it as `<entry.path>/<rest>` instead; a citation into a repo-map entry whose own path doesn't exist locally is skipped, not reported, since another repo's file is not this ledger's claim to verify. Findings are now grouped per distinct missing path: the same missing path cited by multiple terminal-status tasks produces exactly one finding naming every citing task id, instead of one finding per task per field. Field scope (Evidence/Notes only), terminal-status gating, and warning severity are unchanged.
- **`--archive-merged` now prunes `PROCESS_STATE.json`'s `active_slices` of exactly the ids it just archived, through one shared helper both it and `--close-session` use** (T-748) — `--archive-merged` never touched `active_slices`, so a sanctioned mid-wave archival routinely left ids behind for tasks it had just moved to `merged`/`deployed_*`, and `checkActiveSlices()` (`scripts/mavp-validator.js`) then warned about exactly that drift. Meanwhile `--close-session`'s local `filterStaleSlices`/`syncActiveSlicesPreValidator` hand-maintained a narrower stale set (`{qa_passed, merged}` only) than the validator's own `ACTIVE_SLICES_STATUSES`, so `deferred`/`deprecated`/`deployed_*` ids were never pruned anywhere yet still tripped the warning. New `pruneStaleActiveSlices(processStateJsonPath, backlogMdPath)` in `scripts/mavp-operator-lib.js` derives its stale set as the complement of the validator's exported `ACTIVE_SLICES_STATUSES` (one source of truth, not a second hand-written list); `--archive-merged` calls it after the `TASK_STATUS.md` mirror and before its single validator run, and `--close-session`'s two local functions are now thin wrappers over the same helper.
- **`--close-session`'s deployed_dev prod-promotion advisory no longer borrows the name `deploy_queue`, and stops re-announcing archived history forever** (T-749) — the advisory printed `N task(s) in deploy_queue awaiting prod promotion`, but `deploy_queue` as surfaced by `--agent` is a different set entirely (`buildDeployQueue()` in `scripts/mavp-operator-lib.js`: merged-but-not-deployed tasks, Active tasks only, empty below `deploy_contours` 2) — two sets sharing one operator-facing name is how an operator saw "1 task in deploy_queue" while the field itself was empty. Compounding it, the count scanned the whole of `TASK_STATUS.md`, so a single `deployed_dev` block once archived into "Recently completed tasks" was announced at every close, forever. The line now reads `N task(s) at deployed_dev awaiting prod promotion`, counts only tasks in `## Active tasks` (the state read at the start of the run, before this same run's own archival sweep moves any terminal-status task out), and is suppressed entirely when `deploy_contours` is 0 or 1. No change to `buildDeployQueue()` or the `--agent` `deploy_queue` field.
- **The installer's completion message now tells a first-time adopter what to do, not what file to open** (T-754) — a fresh install's completion output pointed at `ONBOARDING.md` by filename and never named `/session-start`, the only command that actually starts a session and delivers that onboarding — a non-technical operator installed the framework into a real project, read the message, and stopped exactly there. It also never said the editor must be restarted first. The message is now a numbered two-step instruction — restart your editor (Claude Code or VS Code), then type `/session-start` — with the `ONBOARDING.md` filename dropped entirely (the agent shows it; the reader never opens it by hand). `--update` is unaffected: it already returns before this block, so an already-bootstrapped project sees neither step. `scripts/test-install-completion-output.js` pins the ordering, the dropped filename, and the absence of "wait"/seconds-count wording.
- **The developer role was unspawnable, and the destructive-git guard its spec declared was never actually executable** (T-752/T-753) — a sequence-form `hooks:` block in `.claude/agents/developer.md`'s frontmatter silently unregistered the entire developer sub-agent (registration failed with no loud error), and even a correctly-shaped frontmatter `PreToolUse` hook was independently measured to never fire under this harness at all — a detector spec whose only hook unconditionally blocked every Bash call registered fine and simply never triggered. T-752 removed the dead `hooks:` block and restored the developer role; T-753 replaces the guard with one that actually runs: a new `.claude/hooks/pre-push` git hook refuses (exit 1) a push issued from a linked worktree by comparing resolved `git rev-parse --git-dir` / `--git-common-dir` physical paths, with an `MAVP_ALLOW_WORKTREE_PUSH` escape hatch for bare-primary layouts. `scripts/test-agent-spec-sync.js` also gains a tripwire asserting no agent spec ever carries a top-level `hooks:` key again, so a future spec-level hook is refused by test until it can point to a quoted live-fire observation. Run `node scripts/mavp-install.js <project> --update` to receive `pre-push` alongside `pre-commit`; `--check-sync` detects drift if an adopter project's copy falls behind.

## [0.48.1] — 2026-09-02

### Changed

- **The gate-ledger sweep now covers the bash-wrapper surface — `scripts/mavp-operator` and the wrapper the installer generates — closing a blind spot every prior sweep's `.js`-only glob had missed** (T-732) — `docs/core/GATE_LEDGER.md` gains a dated sweep paragraph scoping `scripts/mavp-operator` (bash) plus the template string `buildBashWrapper()` emits in `mavp-install.js`, using bash-appropriate methods (exit-code sites, `set -e`/`-u` propagation, stderr refusal-shaped strings, TTY/interactive branches, the adopter wrapper's framework-root resolution failure path) instead of the `.js`-glob approach every prior sweep used. This is the fourth instance of that same structural blind spot and the first one found by being pre-named rather than by incident, and it is also what surfaced the defects the T-736/T-737/T-741 entries below fix.
- **The architect's own report must now open by stating which model it believes it is running as, held to account by a drift test** (T-733) — a spec-embedded "Model self-report" line, pinned canonically in `docs/AGENT_SPEC.md` and tested for drift, requires the architect's report to name its believed model before anything else. Worth saying plainly: this detector caught a real mismatch between spawn intent and what the architect actually reported running as one task after it shipped, which is what went on to refute T-734's proposed change.
- **The architect model policy now separates two mechanisms the word "fallback" used to name at once, and adds an explicit escalation threshold** (T-735) — the frontmatter default (`model: opus`, described now as a no-override default and an Opus floor) is distinguished from the loud-failure re-spawn rule, which keeps the name "fallback." That escalation rule now has a stated threshold — two consecutive loud spawn failures on `model: fable`, retry Fable once first — and the reasoning behind keeping both mechanisms is recorded as DR-015 in `docs/core/DECISIONS.md`.
- **Four verification lessons that had each already cost a shipped defect are now framework rules every adopter gets, instead of habits one operator happened to remember** (T-742) — all four were learned the hard way in a project using this framework and lived only in that operator's local notes, which meant nobody else was protected from repeating them. (1) `docs/core/ORCHESTRATION_RULES.md` gains **"Reachability is not correctness"**: when a task wires a check into a runner — a gate in a `make` target, a CI step, a git hook — at least one acceptance criterion must now run the *whole runner* and quote the gate's own output from that run. Verifying the gate by calling it directly proves it is *correct*; it proves nothing about whether the workflow ever *reaches* it, and dry-run output cannot tell the difference because it only prints what would run. A real task wrote five criteria, every one satisfiable by calling the gate directly, and shipped a gate the build target never invoked. `docs/ARCHITECT_OUTPUT.md`'s `acceptance_criteria:` guidance now carries the same requirement, so wiring tasks get a whole-runner criterion at decomposition time. (2) `.claude/agents/developer.md`'s red-run rule now requires the mutation to hit **the specific line implementing the contract under guard** — two default constants were once swapped whose values were identical, so all 168 tests stayed green and only a contract-line mutation exposed it — and forbids deriving an assertion's expected value from **current observed behaviour**, which once froze a live bug into a test as though it were the contract. (3) A new developer rule treats any handed-down list of call sites, *including an architect brief's own*, as a **hypothesis rather than a perimeter**: re-derive it with your own tree-wide grep before editing. One such list named 14 sites, all in shell scripts, and missed one in a product file, which shipped as a regression. (4) `docs/core/BOOTSTRAP_GUIDE.md` now states plainly that an adopter session must never edit the resolved framework source — its docs, role specs, rules or state — and must route proposed framework changes to the framework repo's own gate, because such an edit leaves no diff in the adopter's own history while taking effect for every project on the machine.
- **The framework's own worth-carrying surfaces — `## Selection rules`, `initiative`, `wave_goal` — are now wired into the point where tasks are born, instead of shipping unread** (T-740) — a measured session on a project consuming this framework found six merged tasks, not one on the critical path, while the actual critical path was two operator actions and a single doc; the root cause was that every surface meant to catch this was inert: `BACKLOG.md`'s Selection rules tiers were consumed by no script, doc, or spec, `wave_goal` was emitted by `--agent` but never rendered by the session-start skill despite `CLAUDE.md` claiming otherwise, and no role had standing to refuse a task on worth grounds. `.claude/agents/architect.md` gains a **"Worth gate"** section: every gate now tests the request against the brief's `initiative`/`wave_goal` plus the Selection rules tiers, names each proposed task's tier in the narrative, and treats an empty decomposition on worth grounds as a legitimate, complete outcome rather than scope invention. `CLAUDE.md`'s architect-gate block now states that `initiative`/`wave_goal` are passed verbatim into every architect brief, and that a highest-value operator action is named directly in `next_action` instead of being turned into a task. The session-start skill now renders `initiative` and `wave_goal` in the digest, closing the discrepancy with `CLAUDE.md`'s existing claim.

### Fixed

- **The generated adopter wrapper now honors the framework directory it was actually installed from, and refuses loudly instead of crashing when no framework directory resolves** (T-736) — `buildBashWrapper(mavericksDirHint)` previously never referenced its own parameter, so both call sites' install-time hint was silently discarded; the emitted resolution line then used a directory-existence test as a selector between `~/.mavericks` and `~/Documents/mavericks`, not a guard, so when neither existed the wrapper (running under `set -euo pipefail`) deferred failure to node's own module-loader stack trace. The resolution order is now: `MAVERICKS_HOME` env (unconditional) → the baked install-time hint, used only when it still probes framework-shaped → `$HOME/.mavericks` → `$HOME/Documents/mavericks` → a single terminal existence check that, on failure, prints every candidate tried plus the `MAVERICKS_HOME` remedy and exits 1.
- **Omitting the role argument on `--reflect-skill` now prints a usage message instead of aborting with bash's own unbound-variable error** (T-737) — both `scripts/mavp-operator` and the adopter wrapper template in `mavp-install.js` read the role positional bare (`ROLE="$2"`) immediately before `shift 2`, under `set -euo pipefail`; a missing role therefore crashed with `$2: unbound variable` instead of a named refusal. Both sites now check `${2-}` for emptiness before the shift and exit 1 with `Usage: mavp-operator --reflect-skill <role>` on stderr; `--reflect-skill <role>` dispatches exactly as before.
- **`--set-strategy-note` now honors `MAVERICKS_PROJECT_ROOT` like every other mutating operator script** (T-741) — its `ROOT` constant was a bare `path.resolve(__dirname, '..')`, the one mutating script that never checked the env var. From an adopter's wrapper (which exports `MAVERICKS_PROJECT_ROOT`), `ROOT` silently resolved to the framework clone instead of the adopter's own project, and `guardMutatingRoot()` correctly refused the write against that never-a-project root — so an adopter could not set a strategy note at all. `ROOT` now reads `process.env.MAVERICKS_PROJECT_ROOT || path.resolve(__dirname, '..')`, matching every sibling mutating script; canonical usage with the env var unset is unaffected.
- **A mutating operator ritual invoked from inside a linked worktree, targeting that same repo's own primary checkout, is now refused before any write happens** (T-743) — `checkNeverAProjectRoot()`'s guard gains a fourth discriminator that fires when the caller's own worktree matches a non-primary git worktree of the same repo whose primary is the resolved write target, closing the vector behind this session's only successful worktree escape (a stray write into the primary checkout's `PROCESS_STATE.json`, caught only by the agent's own mandatory post-edit self-verification). `--integrate` is exempted on a recorded property: its git operations are already root-pinned and it writes no state artifacts of its own.

## [0.48.0] — 2026-08-27

### Added

- **Six report-only role specs — `qa`, `ux`, `analyst`, `exa-researcher`, `architect`, `security-reviewer` — now each state their own turn budget inside their own spec file, and a new automated check keeps that number honest** (T-728) — if you ever change one of these roles' turn-budget cap, you now must change it in two places at once: the frontmatter cap itself, and the matching number written into that same spec's own "Budget awareness" section. `scripts/test-agent-spec-sync.js` now fails the whole test suite the moment those two numbers disagree, or if the set of six covered roles changes without a matching section being added or removed — so a drifted cap or a forgotten section is caught before it ships, not discovered later in a truncated report. Each of these six specs now self-counts its own tool calls against its stated number, converges on a partial-but-real report at roughly 80% of that budget instead of running to the cliff where the report itself gets cut off, and still honours a brief-line `Turn budget:` override when the Main Agent supplies one.

### Changed

- **`qa`'s turn budget rose from 20 to 40 and `architect`'s from 25 to 50, after evidence that both roles were hitting their prior caps mid-report with the write-up lost, not the underlying work** (T-727) — a multi-run evidence table showed truncated runs, when resumed, made zero or almost zero new tool calls before producing their report: the research was already done, and only the final write-up was cut off by the cap. The new caps land below the full formula-derived ceiling, applying the same discount this project has already used for this role class's read-heavy tool-call over-counting, rather than granting the raw formula output unconditionally.
- **`docs/AGENT_SPEC.md` gains a canonical "Budget awareness" section, the `Turn budget:` brief line is reframed as an override/retry channel rather than the primary source of the number, and the `tool_uses` logging denominator is now spelled out explicitly** (T-729) — the self-stated-budget mechanism T-728 shipped into six role specs now has one documented home explaining the roster rule (which roles are covered and why) and why making the brief-line field mandatory was rejected in favor of embedding the number in each spec instead — recorded as DR-014 in `docs/core/DECISIONS.md`. Because most roles now state their own default budget, the `Turn budget:` brief line is described as a way to override that default or retry after a cap-hit, not as the only place the number can come from. `CLAUDE.md`'s per-spawn logging convention now states plainly that the `tool_uses: N/cap` denominator is the role's own frontmatter `maxTurns` at spawn time, so a logged cap that doesn't match must name its source.

## [0.47.3] — 2026-08-23

- **The T-718 CHANGELOG-omission advisory no longer fires on a release bump-and-fold commit that touches only `scripts/mavp-version.js` and `package.json` alongside `CHANGELOG.md` itself** (T-724) — a shape-based exemption, not a path exemption: it recognizes the §5 version-ritual file set specifically, so a standalone `package.json` dependency change (no `CHANGELOG.md` fold) still fires, and a ritual commit that also smuggles in another shipped file still fires too.

## [0.47.2] — 2026-08-23

Entries below carrying the inline marker **(shipped in `v0.47.1`, documented late)** — and only those — describe normative rules that were **already in force at that tag**: `v0.47.1`'s `CHANGELOG.md` section covered only T-710 and froze the moment the tag was cut (`docs/PUBLIC_RELEASE_STRATEGY.md` §5 — "Frozen-section rule"), so their notes could not be added to it afterwards. The `## [0.47.1]` section is left exactly as shipped; the marked entries are the correction record. If you are reading a marked entry under a later version heading, the rule it describes did not arrive in that version — it has been in force since `v0.47.1`. Every unmarked entry is an ordinary release note: the change it describes first ships in the version this section is published under.

### Added

- **Before booking `merged` on a task with no QA stage, the Main Agent now owes one executed check against the report's weakest unverified claim** (T-712, T-713; shipped in `v0.47.1`, documented late) — `docs/core/ORCHESTRATION_RULES.md` gains a "Booking-time claim verification (merge duty — before booking `merged` on a task with no QA stage)" section, the return-side sibling of the existing Executed-check rule that governs claims written *before* a spawn. Its premise: **a prose characterization of runtime behavior is a runtime claim.** "Fails silently", "never blocks", "exits 0", "warns and continues", "degrades to a no-op" are assertions with an executable check behind them, and being written as prose in a sub-agent's report rather than as an assertion in a test does not change what they are — a report is not evidence for its own factual claims, it is the set of claims to be checked. On a task with `artifact` or `unit` verification type, `CLAUDE.md`'s "Verification types" convention waives the QA agent pass, so whatever the Main Agent accepts is what ships. Before booking `merged` on such a task, identify the report's factual claims that have no execution behind them and run the **cheapest disconfirming** check against the **weakest** one: one grep at the named function, one run of the named command, one read of the docstring the claim characterizes — not an exhaustive re-verification. If the weakest claim survives, the report has earned the rest of its trust; if it does not, nothing else in the report is trusted until it is corrected. **Weakest, not pre-flagged:** verification attention already follows the brief's own risk annotations, so the unflagged claim is the one that arrives unverified — the failure mode is thorough verification in exactly the place already marked as risky while an unanticipated claim rides through beside it, which is why the rule says to deliberately exclude the claims the brief pre-flagged when choosing the target. This is explicitly **not** "reaching in": the orchestrator discipline forbids the Main Agent from doing the sub-agent's work, but verifying a sub-agent's claims before making them durable is a merge-gate action, and on a QA-less task it is the only gate that exists. The incident it closes (2026-08-23, T-708/T-709): an `artifact`-verified report characterized a code path as "a silent-degradation question" and that characterization merged into a living normative doc a reviewer reads as fact — while the code prints a red WARNING at the moment of the skip and its own docstring says "never a silent skip", one grep from the code the sweep had just read. DR-013 in `docs/core/DECISIONS.md` records the ruling behind the section, and its `Documented in:` line now names the section itself, completing the forward reference (T-713).
- **`--close-session` now warns when a just-completed task's evidence commit touched a ship-classified file but the task is never mentioned in `CHANGELOG.md`** (T-718) — printed once, non-blocking, before the results table in both interactive and non-interactive modes; silent when the task is already mentioned, or when git, `scripts/publish-manifest.json`, or `CHANGELOG.md` itself is unavailable. Never changes the exit code or the session-commit contract.

### Changed

- **The T-718 CHANGELOG-omission advisory no longer flags a commit that touches only `CHANGELOG.md`** (T-721) — its first live run at wave 94's close proved a self-referential false positive: a commit that writes a release note tripped the check asking whether the release note mentions it (T-716, T-719), while a genuinely undocumented ship-touching commit (T-717) still fires correctly. `CHANGELOG.md` is now exempted at the advisory's own ship-intersection check via a named constant; a commit touching `CHANGELOG.md` alongside another ship-classified file is unaffected and still fires.
- **Per-operator memory is now the *residual* codification route rather than one that fits everything, and the codification mandate governs any durable lesson — not only ones written up in an RCA** (T-711, DR-013; shipped in `v0.47.1`, documented late) — `docs/core/RCA_CODIFICATION.md` routes every root cause to exactly one of five durable mechanisms, but gave route (c), the per-operator memory-index entry, only a *fit* test. That test is unfalsifiable in practice: every lesson is rememberable, so route (c) fits every cause, and it is the one route that costs no task, no architect gate and no review — so absent a precedence rule the cheapest route silently won every tie, and on 2026-08-23 a framework-portable lesson went to memory instead of into the framework. **The deciding test is now portability:** *would this lesson be equally true for a different operator running this framework on a different machine?* **Yes → framework-level:** the cause must route to a `.claude/rules` edit proposal, a role-spec proposal via `SKILL_PROPOSALS/`, an armed recheck, or a mechanical enforcement change, and memory may then hold **at most a pointer** — an entry naming the `T-NNN` or artifact that actually carries the rule. **No → operator-scoped:** memory is the correct and only sensible home. This is a tie-break, not a ban and not a ranking of all five routes — operator-personal lessons (a language preference, this machine's git identity, this operator's permission posture) legitimately live in memory, and route (c) remains optional infrastructure: an operator whose harness provides no memory index at all loses nothing, because nothing framework-level may ever live *only* there. What the rule forbids is the one direction that hurts adopters — a lesson that would hold for any operator going only to memory, where it is invisible to adopters, invisible to the reflection loop in `docs/SKILL_OPTIMIZATION.md` (which mines task outcomes, never memory), and not greppable over the repo. The same routing table and test now govern **any** durable lesson, including one noticed mid-session with no RCA behind it: the mid-session reflex "I should write this down so I remember it next time" is itself the trigger to run the portability test — before the memory entry is written, not after — and a framework-level verdict owes a task registered through the normal architect gate, with writing it to memory not a substitute and smallness not a reason to skip the gate. Enforcement is deliberately pull-consumed — no validator check and no hook, because a memory write lands outside the repo tree where nothing observes it and portability is a semantic property no matcher could judge — with a compensating observable form: a memory entry recording a framework-portable lesson must name inline the task or artifact that carries the rule, so a pointer with no carrier named is the visible failure. `templates/RCA_TEMPLATE.md` and `CLAUDE.md`'s "RCA-to-codification" convention carry one-line pointers to the tie-break.
- **The version-bump trigger and the release-note trigger are now explicitly separate, so a doc-only wave can owe a release note while owing no version bump** (T-717) — `docs/PUBLIC_RELEASE_STRATEGY.md` §5's per-wave bullet previously said a doc-only wave needs no version bump "and therefore no changelog entry either — the two triggers stay in lockstep". They are not in lockstep, and that clause was the codified cause of a real gap: wave 93 changed five `ship`-classified files, shipping normative rules to adopters inside `v0.47.1` with no release note at all — correctly, by the rule's own text. The two triggers now read separately. A **version bump** is owed by script or capability changes, per §5's unchanged bump policy. A **release note** is owed by any wave that changes content classified `ship` in `scripts/publish-manifest.json`, *including a doc-only wave*: such a wave owes no bump, but the rules it changed reach adopters on the next mirror sync regardless of the version stamp, and a rule that arrives unannounced is a rule adopters have no reason to look for. Because every path's `ship`/`exclude` classification is already recorded in the manifest, "does this wave owe a note?" is mechanically decidable rather than a judgment call. When a bump accompanies the note, the note opens the new numbered section as before; when no bump accompanies it, it goes under `## [Unreleased]` and is folded into the next numbered section at the next bump. `CLAUDE.md`'s "Version bump" convention keeps "Doc-only waves need no bump" verbatim and gains the matching note-owed clause pointing at §5. The rule caught its own author: T-717's commit changed `CLAUDE.md` — itself `ship`-classified — and left no release note, the T-718 advisory flagged the omission at the next wave close, and this entry is that note.

## [0.47.1] — 2026-08-23

### Added

- **The worktree-hygiene advisory now names the ready-to-run dry-run prune command whenever a worktree is actually prunable** (T-710) — at a recent wave close the advisory read `... (15 prunable)` and named no next step, leaving the operator to recall `--prune-worktrees` unprompted. A new `formatWorktreePruneSuggestion()` composes a second, propose-only line after the unchanged counts line in both `--close-session` modes and `--worktree-report`: it is `null` whenever nothing is prunable (including when clean-and-integrated worktrees exist but are all held back by the mtime safety window — a stale hint would be worse than no hint), and otherwise names the exact dry-run form `./scripts/mavp-operator --prune-worktrees`, **never** `--yes`, appending a clause attributing any clean-and-integrated/prunable gap to the mtime window. `--prune-worktrees` itself never calls the new function, and the existing `UnresolvableMainRefError` stand-down line carries no suggestion text — a suggestion derived from a classification that never ran would be an unsound proposal.

## [0.47.0] — 2026-08-22

### Added

- **A skill-reflection proposal now discloses how many failure trajectories its recommendation actually rests on, and names them** (T-700) — a proposal could previously generalize from a single failing case while the metadata alongside it showed a corpus of hundreds, with nothing to tell a human reviewer the two numbers described different things. Each proposal's contrast section now states the failure-batch size it was built from and lists the trajectories in it, and prints a non-blocking warning when that count sits below three — the same threshold the optimizer's own instructions now tell it not to generalize from. The disclosure text is shared between the printed warning and the proposal body itself, so the two cannot drift apart, and nothing about this is enforced by an exit code — a small batch still produces a proposal, just a clearly labeled one.
- **The skill-reflection optimizer now discloses which of this project's own operating constraints it was never shown, and every generated proposal carries an explicit conflict-check step** (T-703) — the optimizer prompt is built from only the role spec and two scored minibatches, and had never seen `.claude/rules/*.md`, `CLAUDE.md`, or `docs/core/ORCHESTRATION_RULES.md`; on a live adopter run it proposed, in good faith, a developer-spec edit that would have re-created a measured incident already prohibited by those rules. The prompt now names the corpora it was not given and prohibits edits mandating process-level behavior (test-execution scope, git operations, push/commit rituals, task registration or status, permissions), directing any such observation into rationale text instead. The optimizer's own JSON response contract is unchanged. A matching checklist now travels inside every generated proposal file, not only in `docs/SKILL_OPTIMIZATION.md`, so an adopter reviewing a proposal in their own repo sees the same reminder.

### Changed

- **Skill-reflection's train/holdout split is now deterministic and stratified, so re-running reflection today can produce different proposals than an earlier run over the same growing trajectory log** (T-699) — the split previously behaved chronologically in effect, which meant training only ever saw the oldest era of trajectories and let recent failures quietly never reach the optimizer at all. The split is now built to guarantee failing trajectories are represented in proportion, ordered numerically rather than by insertion order, and reproducible given the same input. **If you re-run `--reflect-skill` and get a different proposal than before, this is why** — the split is now seeing failures the old logic was structurally excluding, not a change in the underlying trajectories themselves.
- **Strings that previously blocked the `next_action` volatile-facts gate now pass it** (T-694) — the gate's own remediation message was telling writers to rewrite a blocked directive into a form the matcher itself still refused, because the message and the matcher disagreed about which nouns mark a version literal as an instruction's target rather than a state claim. Both now derive from one shared list, and `promotion` has joined the accepted nouns alongside `bump`/`release`/`section`/`version` — so a directive like "run the 0.46.2 promotion" now passes where it previously blocked. This is an observable behavior change in a commit-blocking gate: a `next_action` write that failed validation before this release may pass unchanged after it.

### Fixed

- **`--reflect-skill` could crash on a live optimizer response, and reported the crash under a misleading label** (T-697) — the response handler assumed the model's first content block was always plain text and indexed into it unconditionally; a response that led with a different block type (observed in a live adopter run) crashed instead of being handled, and the resulting error was reported as if it were a transport failure rather than a response-shape problem it should have caught and named honestly.

## [0.46.2] — 2026-08-22

### Added

- **`--close-session` now prints a post-push CI-verification reminder at every push-adjacent output point** (T-689) — a push completing was previously treated as the end of the wave-closure contract, and canonical `main` sat CI-red across two consecutive pushes because nothing after the push prompted anyone to go check. This project's own recorded precedent for a prose-only human step getting silently skipped is the DR-008 gate-ledger review, itself only closed by a printed reminder (T-668) — the same remedy now applies here. The reminder appears in the interactive confirmed-push path, the `--push` auto-push path, and appended to the non-interactive git-push reminder, so all three ways a session can end with a push get the same nudge to confirm CI is green on the pushed commit before opening the next wave. Text only — the script still never executes `gh` or any other external call, preserving both the zero-external-dependency posture and the single human checkpoint the push step already relies on.

### Fixed

- **A test executing a generated adopter artifact could silently exercise a different codebase than the one actually under test** (T-690) — a spawn that inherits its environment unpinned can fall through a home-directory resolution chain to a machine-shared clone of the *published* framework rather than the checkout whose HEAD the test is meant to cover, so a broken change could pass locally and only fail — or worse, pass for the wrong reason — once it reached CI. This is exactly how canonical `main` sat CI-red across two consecutive pushes on 2026-08-21. `.claude/rules/scripts.md` now codifies a hermetic-test authoring rule: any test executing a generated adopter artifact (a wrapper script, a hook command), or any process whose framework-root resolution consults the home-directory chain, must pin the framework-root environment variable explicitly rather than inherit it. `CLAUDE.md`'s wave-closure contract is extended to match — a wave closes on the push being complete **and** CI on the pushed commit reading green, not on the push alone.

## [0.46.1] — 2026-08-21

### Fixed

- **The adopter wrapper generated by `buildBashWrapper()` (`mavp-install.js`) was silently missing dispatch entries for five flags the canonical `scripts/mavp-operator` dispatches** (T-685) — `--archive-merged`, `--park-wave`, `--unpark-wave`, `--worktree-report`, and `--prune-worktrees` previously rendered the dashboard at exit 0 in every adopter project (T-679's unrecognized-flag gate later turned that into an honest exit-1 refusal, but the flags still didn't work). All five now dispatch via `$MAVERICKS/...` with matching `--help` lines, using zero script changes — each target script already resolves its root from `MAVERICKS_PROJECT_ROOT`, which the adopter wrapper already exports. The dashboard fall-through branch and the `MAVERICKS_PROJECT_ROOT` export are structurally untouched. A new self-deriving test, `scripts/test-wrapper-flag-parity.js`, extracts the dispatched-flag token set from both wrappers and asserts set equality (modulo an explicit, currently-empty exception list), so the next canonical-only flag is caught at test time instead of in an adopter project.

## [0.46.0] — 2026-08-21

### Added

- **`mavp-publish-release.js` now hard-gates on the mirror's own CI going green at the exact edge tip being promoted** (T-680) — the ubuntu × mirror-tree verification cell (the one that historically caught the 0.39.0 and 0.40.0 defects, only after they had already reached the mirror) previously existed nowhere except at promotion time itself, and `workflow_dispatch` cannot manufacture it (it routes exclusively to the macOS-only job — see `.github/workflows/ci.yml`). `.github/workflows/ci.yml`'s `push` trigger now also fires on `edge` (inert on canonical, since no `edge` branch exists there; free on the mirror, since it only measures the working-build cadence already in place). The release script queries `GET /repos/{owner}/{repo}/actions/runs?head_sha=<sha>` via `node:https` built-ins — read-only, unauthenticated, no `gh`, no new dependency — for the step-3-resolved `origin/edge` SHA, and refuses (naming the SHA, the observed state, a recovery action, and the mirror's Actions URL) unless the latest CI-workflow run is `completed`/`success`. Fails closed on any API error. Engages only when `origin` parses as a github.com remote — the local-path fixtures this script's own test suite uses stand down with one named skip line, unconditionally (no operator flag reaches that path). No skip flag, no `--force`.

### Fixed

- **The shipped 0.45.0 T-567 entry and `docs/core/ORCHESTRATION_RULES.md` both misattributed ownership of the residual hand-typed raw-git integration vector to the T-626 accepted-boundary row in `docs/core/GATE_LEDGER.md`** (T-678) — that row actually covers a different vector: the live-execution vector into the machine-shared `~/.mavericks` framework-source clone, undetected between installs. The residual raw-git vector (a hand-typed `git cherry-pick`/`git merge` run directly against the shared main checkout instead of through `--integrate`) now has its own dedicated accepted-boundary row in `docs/core/GATE_LEDGER.md`'s "Accepted boundaries" section, anchored to T-567's 2026-08-05 scope ruling rather than to a deprecated task, with its own reopen trigger and an explicit statement of what holds the boundary today. `docs/core/ORCHESTRATION_RULES.md`'s ownership sentence now points at that new row instead of the T-626 row. The already-tagged `## [0.45.0]` section's own copy of the false clause is frozen and left as shipped — this entry is the correction record.
- **Both operator wrappers (`scripts/mavp-operator` and the adopter wrapper `mavp-install.js` generates) silently rendered the dashboard at exit 0 for ANY unrecognized flag, instead of refusing** (T-679) — an unrecognized argument previously fell through a bare `else` straight into the dashboard branch, masking typos and any flag newer than the wrapper (observed live 2026-08-21: a pre-T-567 `--integrate HEAD` call rendered the dashboard and exited 0 instead of failing, which is how the missing dispatch entry stayed invisible). Both wrappers now gate the dashboard branch on exactly zero arguments or `--watch` (the dashboard's only self-parsed flag) and refuse any other unrecognized argument at exit 1, naming it and pointing at `--help`. **Accepted consequence:** the adopter wrapper's dispatch chain has never had entries for `--worktree-report`, `--prune-worktrees`, `--park-wave`, `--unpark-wave`, or `--archive-merged` — those five flags now go from silently rendering the dashboard at exit 0 to being explicitly refused at exit 1 in the adopter wrapper. They did not work in the adopter wrapper before this change either; this is an honest failure replacing a silent one, not a regression. Adding the missing dispatch entries for those five flags is a separate, not-yet-scheduled concern.

## [0.45.0] — 2026-08-21

### Added

- **The "never-a-project" refusal guard (T-624) now also catches a linked git worktree, not just a never-installed tree or `$HOME/.mavericks`** (T-670) — every mutating operator ritual command refuses — exit 1, before any file write — when the resolved repo root is a linked (non-primary) git worktree of a real project, closing the operator-command face of the cwd-persistence class: a relative operator invocation with cwd inside a linked worktree previously silently wrote the WORKTREE's `BACKLOG.md`/`TASK_STATUS.md`, diverging from main. `checkNeverAProjectRoot()` gains a third discriminator via the existing `listGitWorktrees()` helper: it blocks when the resolved root realpath-equals a NON-FIRST entry in `git worktree list --porcelain` (which always lists the primary/main worktree first) AND that first entry is not bare. The bare exemption matters — a bare-repo-plus-worktrees layout has no primary checkout at all, so every checkout there is "linked" by this definition, and without the exemption the guard would permanently block every mutating command for that adopter layout. The refusal message names the primary checkout path alongside the existing discriminator and override-env-var text; the override env var `MAVERICKS_ALLOW_NEVER_PROJECT_ROOT` now also covers this case. The guard never auto-retargets the write to the primary checkout — it refuses and names the primary path, leaving the retarget to a human or a separate `--integrate` command. Degrade-silently is preserved: a non-git directory or a git failure leaves `listGitWorktrees()` returning `[]`, so this discriminator simply never fires rather than throwing.
- **`check-changelog-frozen.js` now also blocks a staged `CHANGELOG.md` section heading for a version the canonical version files never reached, at write time** (T-666) — a section could previously be opened and accumulate entries across waves undetected until release time, since the existing mirror-tag check (T-604) only ever compares against tags that already exist on the mirror. This is a second, independent check: a staged NEW `## [x.y.z]` heading whose version compares strictly greater than `scripts/mavp-version.js` (read from the staged blob, falling back to HEAD when unstaged) now blocks the commit, naming both versions — while a commit that stages the matching version-file bump in the same commit still passes, and an ordinary entry added under an already-existing heading never fires it. Coexists with the T-604 mirror-tag check; the two refusal messages are worded distinctly so it's clear which rule fired.
- **New `--integrate <commit|base..tip> [--task T-NNN]` operator command removes the cwd-dependent hand-typed cherry-pick class from worktree integration** (T-567) — the Main Agent previously integrated sub-agent worktree work by hand-typing `git cherry-pick`, whose correctness depended entirely on the Bash tool's persistent-but-invisible cwd; one instance ran a cherry-pick inside the agent's OWN worktree instead of main. `--integrate` resolves the project root the same way every other mutating command does, runs `guardMutatingRoot()` (T-624/T-670, all three discriminators) FIRST — refusing and naming the primary checkout on a never-a-project root or a linked worktree, never auto-retargeting — and then pins every git subprocess it spawns to that resolved root explicitly, so the actual cherry-pick lands there regardless of the caller's cwd. It refuses when a cherry-pick or merge is already in progress in the resolved root, prints one `integrated: <short-hash>` line per landed commit (single commit or a `base..tip` range), and — only when `--task T-NNN` is given and resolves to exactly one task block — prints a ready-to-run `--set-status` suggestion; `--task` is optional. On conflict it exits non-zero naming `git cherry-pick --abort`/`--continue` with no auto-abort. It writes no state artifact itself (`BACKLOG.md`/`TASK_STATUS.md`/`PROCESS_STATE.*`), keeping integration and status-booking decoupled. Dispatched from both `scripts/mavp-operator` and the installer's adopter wrapper. `docs/core/ORCHESTRATION_RULES.md` — "Worktree integration — Main Agent" now names this the required integration path; the residual hand-typed raw-git vector (a command run directly instead of through `--integrate`) is not intercepted by anything in this repo and is owned by the `docs/core/GATE_LEDGER.md` T-626 accepted-boundary row, not the deprecated T-626 task.

### Fixed

- **Frozen-section remediation guidance now names `## [Unreleased]` as the section to add entries under, instead of steering a version-blind contributor toward inventing a numbered section** (T-673) — both `check-changelog-frozen.js` blocked-commit messages (the T-604 mirror-tag refusal and the T-666 ahead-of-version-files refusal) and `docs/PUBLIC_RELEASE_STRATEGY.md` §5 now point at `## [Unreleased]`, the accumulator the guard already exempts, the release script already filters out of release bodies, and T-568 already gates against shipping unfolded. Message text and docs only — no comparison, condition, or exit code changed.
- **A CHANGELOG.md section for a version that was folded into a later release's tag but never tagged on its own could stay editable forever, letting an edit silently diverge the published changelog from notes already shipped, with no guard ever firing** (T-604) — `check-changelog-frozen.js` previously froze a section only when its exact version tag existed on the mirror; a version such as 0.41.0, published only inside 0.42.0's release body, never got its own tag and so was permanently missed. The freeze boundary is now "at or below the highest stable mirror tag," compared segment-wise and numerically — never lexicographically, which would rank "0.9.0" above "0.10.0" — while `Unreleased` and strictly-newer sections stay editable. Inert for adopters and the public mirror — this check only runs `--if-canonical`.
- **The release script could silently drop an entire wave of work from a published release's notes while every other gate reported green** (T-568) — `mavp-publish-release.js` excluded the `Unreleased` section from the release body by construction, and separately excluded any section newer than the version being tagged; either path could omit real content undetected. A live near-miss on 2026-07-29 rendered a release body at 45,866 characters where the correct one was 116,698 — a whole wave missing while assemble, scan, and both content-provenance gates stayed green. The script now refuses, before any mutation, when the edge-tip CHANGELOG has real (non-blank, non-sub-heading) content in either an `Unreleased` section or any section newer than the tagged version, naming the offending sections and the version. The emptiness check is fence-aware, so a heading-shaped line inside a fenced example counts as content.
- **The mandatory pre-release gate-ledger review (DR-008) went unmentioned at the exact moment an operator is about to run the release command, and was skipped on the first promotion after that review requirement shipped** (T-668) — `docs/PUBLIC_RELEASE_STRATEGY.md` §3b requires reviewing `docs/core/GATE_LEDGER.md` before running the printed `gh release create` command, but the release promoter's own printed next-steps never named that requirement. It now prints a non-blocking reminder naming `docs/core/GATE_LEDGER.md` and DR-008 immediately before the release command; no gate or exit code path changed.

## [0.44.2] — 2026-08-13

### Added

- **`--close-session` now warns, non-blockingly, when a completed task has zero mentions of its own id anywhere in `EXECUTION_LOG.md`** (T-629, RC-2 of `docs/rca/2026-08-operator-channel-state-artifacts.md`) — wave 76 closed fourteen tasks across roughly ten-plus spawns and produced zero per-spawn `EXECUTION_LOG.md` entries, and nothing noticed. The sweep that moves `merged`/`deployed_dev`/`deployed_prod`/`runtime_verified` tasks out of `TASK_STATUS.md`'s Active tasks now also checks each of those task ids against `EXECUTION_LOG.md`'s full text and, before the results table, prints one line naming every id with zero occurrences — silent when all ids are present. `deferred`/`deprecated` entries are never checked. This is deliberately a total-omission detector, not a precise per-spawn-entry lint: a task id mentioned anywhere (e.g. at registration) already satisfies it, even if the mandatory `tool_uses:`/`outcome:` per-spawn record is still missing — a stricter check was explicitly ruled out, since a wave can legitimately have more merged tasks than spawns (the XS fast lane) or more spawns than tasks (retries). Never blocking: the exit code and session-commit contract are unaffected either way.
- **Every mutating operator ritual command (new-task, quick-task, update-task, set-status, update-status, rename-task, rescope-task, merge-task, quick-merge, apply-decomposition, close-session, archive-merged, park-wave, unpark-wave, arm-recheck, ack-recheck, set-strategy-note, handoff) now refuses to run — exit 1, before any file write — against a "never-a-project" repo root** (T-624) — a root is refused when either (a) its `PROCESS_STATE.json` exists and its `mavericks_version` field still carries the literal shipped placeholder (`__MAVERICKS_VERSION__`, from `templates/PROCESS_STATE_TEMPLATE.json` — a tree that has never been installed/adopted by `mavp-install.js`), or (b) the root resolves to `$HOME/.mavericks`, the machine-shared adopter-resolved framework-source clone. A missing `PROCESS_STATE.json` never triggers discriminator (a). The refusal message prints to BOTH stdout and stderr, naming the resolved path, the matched discriminator, and the override env var `MAVERICKS_ALLOW_NEVER_PROJECT_ROOT` — set it to a truthy value to permit the write for the rare sanctioned case. Read-only reporting surfaces (`--agent`, `--snapshot`, `--validate`, `--emit-bundle`, the dashboard, `--check-sync`) are unaffected. `printRepoIdentityHeader()` (`scripts/mavp-operator-lib.js`) additionally duplicates its identity line to stderr for these mutating commands, so a stdout-only pipe (e.g. `tail`) can no longer cut the one line naming the repo it is about to write to — the exact vector that defeated the header on 2026-08-05.
- **`--close-session` now keeps this framework's own `PROCESS_STATE.json` `mavericks_version` field current automatically, in self-mode only** (T-660) — nothing previously refreshed `mavericks_version` after a version bump in the framework's own repo, so a lagging value printed a false update-available notice at every session start and had to be hand-synced across two consecutive waves. `--close-session` now stamps `mavericks_version` to the current framework version during its existing `PROCESS_STATE.json` write, in both interactive and non-interactive modes and on both mid-wave and wave-complete closes — but strictly gated to self-mode, detected by comparing the resolved project root against the framework installation root `scripts/mavp-version.js` lives in (realpath-compared, so a symlink hop or trailing separator can't misclassify it). In any adopter project, where `mavericks_version` instead records the last version `mavp-install.js` installed, the field is left byte-unchanged — including staying absent when it was never set.
- **`--agent`'s `permission_mode` field no longer reports declared file config as if it were confirmed runtime truth** (T-663) — three additive fields now carry its provenance: `permission_mode_source` (`hook_payload` | `persisted_runtime` | `settings_file`), `permission_mode_verified` (`true` only when the value was observed on THIS session's SessionStart hook stdin payload — reading more files can never make this true), and `permission_mode_conflict` (present only when a readable user-global `~/.claude/settings.json` `defaultMode` differs from the project-file resolution; reports both values and never picks a winner, since precedence between them is harness-owned and has been observed to diverge from what this project's docs assert). The persisted runtime-mode cache (`.mavp/permission-mode`) is now session-scoped JSON (`{mode, session_id?, written_at}`) instead of a bare string; a SessionStart hook payload that omits `permission_mode` now deletes a stale cached value instead of leaving it to serve a confidently-wrong mode later, while a manual (no-payload) invocation leaves it untouched. `--agent` and `--close-session` now share one fallback order (hook payload > persisted > settings file), closing the prior asymmetry where `--agent` skipped the persisted cache and `--close-session` skipped the live hook payload — the `--close-session` push gate's `bypassPermissions` behavior is unchanged. The session-start skill no longer renders a bare mode value: it labels the verified/declared status, surfaces the conflict line when present, and — when the best-known mode isn't `bypassPermissions` — names the exact settings-file fix to restore prompt-free operation.

### Changed

- **`next_action` version-number rule is now enforced, not just suggested — an adopter's `next_action` value can now be rejected by a check that never blocked before** (T-628) — this project's convention has always said `next_action` (a one-line field describing what happens next) must never contain a version number describing current state, like "we are at 0.42.1." Previously, writing that anyway only printed an informational note nobody was required to act on; three real slips got through exactly that way. Now a version number ASSERTING current state ("is/are/at/on/now/currently/already/still 0.44.3") makes the check fail outright — at edit time if hooks are active, otherwise on the next commit. A version number that is instead the actual TARGET of an instruction — "bump to 0.44.3," "the 0.44.3 section" — is explicitly allowed, so legitimate release instructions keep working. **If your `next_action` reads like a status report instead of an instruction, rewrite it before your next commit, or the commit will be blocked.** The same edit-time check now also watches `PROCESS_STATE.json` directly, not only the two task-tracking files it previously covered, so a version-number slip in any of the three state files surfaces immediately instead of waiting for someone to run a commit.

### Fixed

- **Closing a wave could silently carry its architect-review gate state into the freshly opened next wave, making the new wave falsely read as already past the gate it hasn't been through yet** (T-653) — `--close-session` never wrote the `wave_status` field at all, so on wave advance the ending wave's value (e.g. `architect_reviewed`) survived byte-for-byte into the new wave via the existing carry-forward of unrecognized fields. Observed live: a wave closed at `architect_reviewed` and the next wave opened still reading `architect_reviewed`, skipping the mandatory review gate for waves with three or more planned tasks. The fix resets `wave_status` to `planning` inside the same wave-advance code path that already clears the previous wave's goal and working notes — a mid-wave (not-yet-complete) close still leaves `wave_status` untouched, since the wave it describes is still open. **Docs correction alongside this fix:** `CLAUDE.md`, `docs/core/ORCHESTRATION_RULES.md`, and the project-state template previously documented a `closed` value for `wave_status`, claiming `--close-session` sets it automatically — that was never reachable, since the close and the wave-counter increment happen as one atomic write, and persisting `closed` would have mislabeled the brand-new wave instead. `closed` is retired from the documented enum; `wave_summary` is the artifact that records what a closed wave accomplished.
- Framework version bumped 0.44.1 → 0.44.2 in both `scripts/mavp-version.js` and `package.json` (T-658) — a patch bump: wave 81 corrects existing behavior and adds no new command, flag, field, or schema.

## [0.44.1] — 2026-08-13

### Fixed

- **A gate-review mechanism (DR-008) got its first real test against this project's own publish gates, and kept every one of them** (T-643, T-647) — DR-008 requires any blocking gate with zero real fires since the last stable release to get an explicit keep/demote/retire review, not sit unexamined. The review covered the publish-overlay's seven "tiers" (checks limiting how much of the shipped tree a sync can delete) plus the manifest-classification advisory, and retired none, for three reasons: a ledger claim that some tiers made others redundant had quietly gone false through ordinary growth — the floor a tier compares against only moves on deliberate re-seeding, while the real count it competes against keeps climbing on its own, so a "redundant" tier can end up the stricter, load-bearing one, and the gap widens every wave that adds a script; one tier exists purely to be lenient, forgiving file moves/renames, so removing it would make the remaining checks stricter and noisier — the opposite of what "retiring complexity" usually means; and the manifest advisory's firings are invisible by design, visible only in an agent's own transcript, so "it never fires" could not be verified either way. **The lesson: zero recorded catches is a prompt to look closer, not evidence it's safe to remove.**
- **The session-start "must read" list now catches uncommitted and even untracked work from a session that ended abnormally, not only work that was already committed** (T-644) — previously, the list of "what changed since we last formally wrapped up" was built purely by comparing git commits, so if a session crashed or was cut off before running its own close-out step, any notes or edits it had made — including its own log of what it had just done — simply vanished from the next session's reading list, because they were never committed in the first place. The fix makes the same computation also look at your working tree's uncommitted edits and any new files git doesn't yet track (skipping anything covered by `.gitignore`), and combines all of that with the usual commit history. Under the hood, the three git lookups that feed this now fail independently of one another — a problem reading one no longer wipes out results the other two already found — and a generous 32 MiB memory ceiling was set explicitly so a very large batch of new files can't silently overflow the default and quietly return nothing.
- **The end-of-session close-out no longer overwrites the wave's stated goal and working notes just because you closed a session mid-wave, and no longer erases them either** (T-648) — closing a session used to always reset two fields tracked in the project's state file: a short note describing what the current wave is working toward, and a longer scratch note holding in-progress context. Previously, the goal note would silently carry over into the *next* wave once the current one actually finished (so a new wave could start already displaying an old, unrelated goal), while the scratch note was wiped on *every* single close — including an ordinary pause partway through a wave that was still very much in progress, discarding context that wave still needed. Both fields now only reset when a wave genuinely completes and the next one opens; if you're just pausing mid-wave, both are preserved exactly as you left them. **If you or your tooling depend on the previously documented behavior — this project's own guidance said the scratch note "persists until the next close-out" — that description no longer holds; it now persists across any close that doesn't finish the wave, and clears only when the wave advances.**
- **The reminder to bump the framework's version number after a session no longer fires just because a file got reclassified between "shipped" and "not shipped" in the publish manifest** (T-649) — that reminder is driven purely by whether anything under the tooling folder (`scripts/`) changed since the version was last bumped, and one specific kind of change there — moving an entry between the shipped and excluded lists in the manifest that decides what gets published — doesn't itself change what any adopter's copy of the tooling actually does, so it shouldn't have been prompting a bump. That one file is now excluded from the check, and when the reminder does fire for a genuine reason, it now also names the specific file(s) that changed, rather than only saying "something in scripts/ changed." Note the residual: if that same manifest file's entries change what actually ships in the published file *tree* (not just how one entry is classified), that's still covered by this project's other release safeguards — it just no longer double-counts as its own version-bump trigger.
- Framework version bumped 0.44.0 → 0.44.1 in both `scripts/mavp-version.js` and `package.json` (T-650) — a patch bump: wave 80 corrects existing behavior and adds no new command, flag, field, or schema.

## [0.44.0] — 2026-08-13

### Added

- **Non-interactive `--close-session` now proposes booking for shipped-but-unbooked work** (T-637) — when a task sits at `qa_passed` and the `commit:` hash in its `TASK_STATUS.md` Evidence is already reachable from `HEAD`, the non-interactive close prints one advisory line naming the task and the exact command to book it (`./scripts/mavp-operator --set-status <id> merged`). This is propose-only by design: it never writes state itself, and it complements — never replaces — the existing "Wave N stays open" line, so wave-hold semantics are unchanged. On a shallow clone, where commit reachability cannot be answered, the advisory stands down by name and deliberately carries no `--set-status` suggestion; when git is unavailable it stays silent. The commit-reachability helpers (`extractCommitHashesFromEvidence`, `buildReachableHashIndex`, `isHashReachable`) moved from `mavp-validator.js` into the shared `mavp-operator-lib.js`, with the validator keeping re-exports so no consumer changes.

### Fixed

- **`--worktree-report` / `--prune-worktrees` now refuse an unresolvable main ref instead of silently classifying every worktree `unintegrated` with an inert prune** (T-633) — on a repo whose default branch is `master`, or with a mistyped `--main-ref`, the report previously asserted falsehoods about every worktree's integration state. A classifier that gates `git branch -D` must refuse when it cannot check.
- **The shipped test suite no longer depends on git's `init.defaultBranch`** (T-632, T-634) — every fixture `git init` call is now pinned to an explicit initial branch, plus a new static guard test that fails naming the file and line for any future unpinned fixture init.
- **`test-close-session-mode.js` teardown `ENOTEMPTY` race on Node 22** (T-636) — fixed by converging fixture cleanup on the file's shared helper, with `maxRetries`/`retryDelay`.

### Docs

- **The shipped-but-unbooked advisory is documented in `docs/core/TASK_LIFECYCLE.md` and `CLAUDE.md`** (T-638).

## [0.43.0] — 2026-08-05

### Added

- **`--worktree-report` and `--prune-worktrees`, two new operator flags for the harness-created `.claude/worktrees/agent-*` pile that accumulates without bound** (T-559) — `--worktree-report` classifies every linked git worktree, read-only, into `dirty` / `unintegrated` / `clean-and-integrated` via patch-equivalence (`git cherry` semantics), not raw reachability: this project integrates by cherry-pick, so an integrated worktree's tip is unreachable from `main` by construction, and `merge-base`/`branch --merged` would have misclassified every one of them as still-open work. `--prune-worktrees` removes only the `clean-and-integrated` class, additionally gated on a 1-hour mtime safety window so a just-spawned agent's still-clean worktree is never swept mid-flight. **State the full destructive scope plainly, since it is easy to underestimate from the name alone: a real prune does not just delete the worktree directory — it also force-deletes the branch ref via `git branch -D`.** The `-D` (force) form is necessary, not careless: `-d` refuses every one of these branches outright, because integration here is by cherry-pick and no branch is ever "merged" by git's own reachability test — the same fact that forced patch-equivalence classification in the first place. Deletion only proceeds after a successful `git worktree remove`, wrapped in try/catch. `--prune-worktrees` defaults to dry-run (prints what would be removed, touches nothing) and requires an explicit `--yes` to act; run the real (`--yes`) prune only with zero live sub-agents, since every linked worktree of a repo shares one `.git` object/ref database and this is a repository-global exclusive-resource operation. **Adopter-visible output change — not breaking:** `--close-session` (both interactive and non-interactive modes) now also prints a one-line worktree-hygiene advisory from the same classifier whenever `.claude/worktrees` is non-empty — purely informational, it never prunes anything itself, and nothing that parses `--close-session`'s existing output needs to change.
- **Bootstrap now seeds/merges VS Code exclusion settings for `.claude/worktrees`** (T-577) — a fresh install and every `--update` additively and idempotently merge three keys into the target project's `.vscode/settings.json`: `files.exclude`, `search.exclude`, and `files.watcherExclude`, each carrying a `**/.claude/worktrees` glob set to `true` (the watcher key uses the deeper `**/.claude/worktrees/**` glob, matching VS Code's own shipped convention for that surface). The merge follows the same contract as the existing managed-hooks merge: only the single managed glob sub-entry is ever added under each key, every other key and every other sub-entry already present survives byte-identical, and a pre-existing conflicting value for the managed sub-entry (anything other than `true`) is left untouched with a printed notice rather than a silent overwrite — a second run makes no further change. **Read the residual before relying on this for the problem that motivated it.** The field report behind this task was VS Code's Git extension surfacing the accumulated worktree checkouts as phantom repository state (down to an operator asking why ~10K lines of changes were queued). These three keys are *expected* to also suppress that SCM-panel symptom, not just the file-explorer/search/watcher noise — the reasoning is that VS Code's git extension is understood to reuse the same `files.exclude`-driven skip logic for its own nested-repository discovery scan — but this is **NOT verified against a live VS Code session**: driving a GUI is outside what an agent can execute, so the SCM-discovery half of this fix is documented-but-unconfirmed. If it doesn't hold in practice, the documented fallback lever is `git.autoRepositoryDetection: "openEditors"` (scope nested-repo detection to files that are actually open), added manually to your own `.vscode/settings.json` — see `docs/core/BOOTSTRAP_GUIDE.md`, "VS Code worktree exclusion". This release deliberately does **not** seed `git.openRepositoryInParentFolders`: that setting is repo-global (affects every parent-folder repo the workspace might sit inside) with legitimate-use collateral, and independently of that it is the wrong lever for this specific problem — it governs discovery of repos in PARENT folders, not the SUBFOLDER nested-repo case `.claude/worktrees/agent-*` actually is.

### Fixed

- **The worktree-hygiene regression fixture (`test-worktree-hygiene.js`, T-559) hard-depended on the host machine's `git init` default branch, which broke CI on ubuntu runners** (T-632) — both `git init` call sites in the fixture now explicitly pin `-b main` (the same pin already used by `check-assembled-suite.js`), so `classifyWorktrees(mainDir, { mainRef: 'main' })` resolves correctly regardless of the host's `init.defaultBranch` setting. Upstream git still defaults `git init` to `master`, so on any host without a `main`-default override, the fixture's repo never had a `main` ref, every worktree's patch-equivalence check fell through to `'unknown'`, and Test 1 (and, less visibly, Tests 2/3/5) asserted `'unintegrated'` where `'clean-and-integrated'` was expected. This stayed invisible in local development because Apple Git 2.50.1 patches `git init` to default to `main` even with global/system config suppressed — the CI runners run upstream git, where the fixture's dependency on the host default was exposed.
- **`classifyWorktrees()` conflated an unresolvable `mainRef` with genuine per-worktree unintegrated work, so an operator on any repo where the default `mainRef` ('main') doesn't exist got a confidently wrong report instead of an error** (T-633) — the escaped defect T-632 fixed at the fixture layer left the classifier itself unguarded: on a real `master`-default repo, `--worktree-report`'s default invocation reported a genuinely cherry-pick-integrated worktree as `unintegrated` and exited 0, and `--prune-worktrees` reported "no prunable worktrees" and also exited 0 — no error either direction, and the exact inverse of reality. `classifyWorktrees()` now verifies once, up front, that `mainRef` resolves to a commit, and throws a typed `UnresolvableMainRefError` before doing any per-worktree work when it doesn't; the pre-existing conservative fallback for an individually broken worktree (missing object, `getPatchEquivalenceStatus()` → `'unknown'` → classified `'unintegrated'`) is unchanged and now has its own dedicated test. `--worktree-report` and `--prune-worktrees` catch the typed error and exit non-zero, naming the unresolved ref and pointing at `--main-ref`, before printing any per-worktree classification; `--close-session`'s shared advisory degrades to a single line naming the unresolved ref instead of silently going quiet — close-session itself still always completes.

### Docs

- **Harness worktree placement is now documented as untrusted, with a mandatory `Base floor:` preflight** (T-621) — the developer role spec gained a start-of-run check, keyed on a brief-supplied `Base floor: <hash>`, that runs `git log --oneline HEAD..<floor>` before any edit and requires the exact output quoted in the report: empty means the worktree's base is at or after the floor (proceed), non-empty means the worktree is missing required history (stop — stale base), and `fatal: Invalid revision range` means the worktree isn't even in the target repository (stop — wrong repo). `docs/core/ORCHESTRATION_RULES.md`'s GAP C is corrected from a mechanism claim to an observation — harness-created worktree bases have been seen arbitrarily stale, sticky across separate runs, and not an ancestor of any live branch, and neither of the two candidate causes is established, so neither is written into a brief or doc as "the" mechanism. A new GAP E documents the companion fact that isolation itself is scoped to the spawning session's own repo, so a cross-repo task's worktree can land under an unrelated repo's tree with zero isolation for the actual target — this is stated as a documented scoping fact, not a defect being fixed. Both `CLAUDE.md` and `docs/AGENT_SPEC.md` gained the optional `Base floor:` brief field.
- **`docs/AGENT_SPEC.md`'s copy of the sub-agent brief template had silently drifted from `CLAUDE.md`'s — missing five fields and degraded completion-token wording — and is now both fixed and mechanically guarded against drifting again** (T-623) — `AGENT_SPEC.md`'s template gained `Adjacent docs read:`, `Read current main:`, `Model:`, `Effort:`, and `Turn budget:`, plus a "Before exiting" line that now references the completion-token marker the way `CLAUDE.md`'s already did. `scripts/test-agent-spec-sync.js` gained a parity check that parses both documents' brief-template fences, compares their field-name sets, and asserts both `Before exiting:` lines carry the completion-token marker — wording differences between the two copies are expected and not a failure; only the field-name set and the marker's presence are checked. A field added to one template and not the other will now fail the shipped test suite instead of silently drifting a second time.

## [0.42.1] — 2026-08-04

### Added

- **New mechanical guard, `scripts/test-no-unbounded-block-matchers.js`, now fails the test suite when any `scripts/mavp-operator-*.js` file contains a task-heading-anchored regex whose "match any character, non-greedy" gap isn't bounded by a lookahead or a literal end-delimiter — the exact shape behind T-606/T-607/T-608/T-609** (T-610) — the glob is the coverage mechanism, since a new operator command is only reachable through the `scripts/mavp-operator` wrapper if it is named `mavp-operator-<verb>.js`, so a future mutating script is covered by construction rather than by being added to a list. Worth knowing: the guard's own first detection pass matched only the single-backslash regex-literal spelling and passed vacuously against a real reintroduced instance, because every historical instance was actually written as a doubled-backslash template literal — a structurally different raw substring; it was caught only because an executed mutant check was mandatory, not a reasoned-about one. Patch bump to 0.42.1 (`scripts/mavp-version.js`, `package.json`) — no new capability, no schema change.

### Fixed

- **`--update-task`, `--set-status`, `--update-status`, and `--merge-task` could silently write a field into the WRONG task — including rewriting an already-merged task's commit hash on an unrelated, closed piece of work** (T-606, T-607, T-608, T-609). **If you ran any of these four commands against your own project between v0.3.0 (2026-04-09) and v0.42.0 (2026-08-04), some of your BACKLOG.md/TASK_STATUS.md fields may already be wrong today, and no validator check catches it** — see the audit recipe below. Each command located its target task by its heading, then read or wrote a field somewhere below that heading with no concept of where the task's own block actually ended. When the target block did NOT already contain the field being written (for example, a task with no `Evidence:` line yet), the write ran past the end of the target block and landed in the first LATER block in the same file that did have the field — typically an already-archived, already-closed task. The worst reproduced case: promoting an active task with no Evidence line to `merged` with a real commit hash instead wrote that hash into an ARCHIVED task's Evidence line, replacing its actual commit hash while leaving the rest of the line untouched — a closed task ends up on record as having shipped a commit it never had. Separately and independently, `--update-task`'s `owner` argument never worked against a well-formed block at all: it targeted a field name no entry builder in this codebase ever emits, so it either corrupted a foreign block (via the same over-run) or silently changed nothing — printing the identical success line either way. All four commands now resolve every read and write to the target task's own block boundary, and insert a missing field into the TARGET block instead of reaching past it. **Scope of the bug, so you can judge your own exposure precisely: it only ever fired when the target block itself lacked the field being written, and it only ever wrote into a LATER block in the same file** — never an earlier one, never across the BACKLOG.md/TASK_STATUS.md boundary. A target block that already carried the field was always safe.
- **`--quick-merge` always stamped a task `runtime` / `developer` regardless of what was actually shipped, even though the XS-lane's own attested conditions already named `Verification type: artifact` as a valid lane condition** (T-613, T-614) — the documented capability and the actual code disagreed. Measured instance in this repo: a docs-only `CHANGELOG.md` addition, written by a docs sub-agent and verified by its diff, was registered as `runtime` / `developer`; both fields were wrong. The lane now accepts two batch-wide flags — `--verification-type <artifact|runtime|unit>` and `--owner <role>` — applied to every item registered in a single run (defaults unchanged: `runtime` / `developer`, so a flagless run stays byte-identical). `visual` and `manual` verification types are mechanically REFUSED, not merely discouraged, since both require human review by definition and can never ride a lane that registers straight to `merged`; `--owner` is validated against the known implementer-role set and refuses `main_agent` (this lane always cites a sub-agent's commit). Any invalid value refuses the ENTIRE run with exit 1 before any input is collected or any file is written. A mixed batch needing different values per item should run the lane once per type/owner grouping instead of one combined run. **If you used `--quick-merge` before this release, some previously-registered tasks may carry a wrong `Owner role` or `Verification type`, and this release does not repair them** — the signal was weak by design accident: the only validator finding that could have surfaced it, `merged_missing_needs_fix_rounds`, is info-severity and fires only for merged `runtime`/`manual` tasks, so a wrong owner, or an `artifact` task that happened to carry the field, produced no signal at all. There is no tool that fixes this after the fact — hand-correct the affected `BACKLOG.md`/`TASK_STATUS.md` entries directly, the same conclusion reached for the exposure documented above. **Follow-up (T-616):** the lane now also prints one line — after flag validation succeeds and before it collects any item input — naming the resolved verification type and owner, marking each `(default)` when its flag was not supplied, and stating in words that the resolved values apply to every item in the batch whenever either flag was explicitly given. A piped caller now sees this at the top of its transcript, and an interactive caller can abort before typing a title if the resolved metadata is wrong.
- **An operator command's post-write validator spawn, or a no-argument `mavp-validator.js` invocation, could judge a different repo than the one the command had just written to** (T-616, T-617, T-618) — a state mutation could be reported "healthy" while the repo it actually mutated was in repair-required state, because the mutating command's resolved root and the spawned validator's judged root could disagree. This was reproduced live; the trigger is a divergence between the current directory and the resolved project root — for example, invoking the `mavp-operator` wrapper from a subdirectory instead of the project root, or a harness/CI setup that sets `MAVERICKS_PROJECT_ROOT` without also setting a matching working directory. In the ordinary flow — running the wrapper from the project root, with or without the env var set — writer and judge already agreed, so most adopters will never have observed this; it is not the case that every command was mis-validating. The fix is deliberately two-sided: every operator command that spawns the validator now passes its own resolved root to it explicitly as an argument — `--quick-merge`'s own spawn plus eight further spawn sites (`--apply-decomposition`, `--merge-task`, `--new-task`, `--quick-task`, `--update-task`, `--close-session`, and both spawns in `--agent`) converged onto the pattern six siblings (`--set-status`, `--update-status`, `--rename-task`, `--rescope-task`, `--park-wave`, `--archive-merged`) already used, and `.claude/hooks/pre-commit` now passes its own working directory explicitly — so writer and judge agree whether or not an env var is set; separately, `mavp-validator.js`'s own root resolution now falls back to `MAVERICKS_PROJECT_ROOT` before `process.cwd()` when no path argument is given at all, covering third-party or harness invocations that pass no path. `getProjectRoot()` (used for project-level registries — `docs/MODULES.md`, `docs/REPO_MAP.md`) was deliberately left unchanged and still resolves from the env var or the current directory rather than an explicit argument; this is a known, tracked residual, not fixed in this release.

### Docs

- **Audit recipe for adopters who ran the affected commands during the exposure window above.** This release stops the defect going forward — it does not repair any field it already corrupted before you upgraded, because the correct pre-corruption value only survives in your own project's git history, and no tool here can distinguish a legitimately-changed field from a corrupted one after the fact. To check your own `BACKLOG.md`/`TASK_STATUS.md`:
  1. Pick a commit from before your first use of any of the four commands in the window above — any earlier commit in your own repo's history works.
  2. Diff each task's `Status` and `Owner role` fields between that commit and HEAD; a change on a task you did not intentionally touch is a candidate to investigate:
     ```
     git show <pre-upgrade-commit>:BACKLOG.md | grep -E '^(### T-|- \*\*(Status|Owner role):)' > /tmp/pre.txt
     git show HEAD:BACKLOG.md | grep -E '^(### T-|- \*\*(Status|Owner role):)' > /tmp/post.txt
     diff /tmp/pre.txt /tmp/post.txt
     ```
     Repeat against `TASK_STATUS.md` the same way.
  3. Spot-check archived/merged tasks' recorded commit hashes against your real history, since a corrupted Evidence line still reads as a well-formed hash and won't look wrong on its own:
     ```
     git log --oneline -1 <the-hash-in-that-task's-Evidence-line>
     ```
     and confirm the commit message that comes back actually describes the task you're checking, not a different one.

  This is detection guidance for a historical exposure, not automated repair — nothing in this release rewrites a corrupted field back to its original value; only you, from your own history, can do that.
- **`.claude/rules/scripts.md`'s "Reserved shapes" list gained this guard's shape as a fourth entry, plus a new job-to-helper mapping** (T-610) — states which lib function is canonical for which job (single-block field access via `locateTaskBlock()`/`extractBlockField()`/`setBlockField()`/`updateTaskField()`, whole-file enumeration via `parseAllTaskBlocks()`, and the read-only compatibility wrapper `findTaskBlockById()`), because "use the lib helpers" alone was ambiguous while several block-access functions coexisted — that ambiguity is how the nine pre-guard instances got hand-written across four scripts in the first place.
- **`docs/core/ORCHESTRATION_RULES.md` gained a "Role-scope check" brief-composition duty and a Cap-hit triage addendum** (T-615) — every brief item must fall within the target role's mandate as stated in its own spec, with the concrete test that an item requiring inspection of components the slice did not touch is architect work, not QA work; Cap-hit triage now directs checking for role misrouting before narrowing scope or re-spawning a bounded role.

## [0.42.0] — 2026-08-04

### Added

- **Publish secret scanner now detects a private name leaking through a file's own PATH, not only its contents** (T-601) — a ship-classified file whose NAME embedded a private repo name previously published completely undetected, because every detection category ran only against file contents (`scanFile`) and symlink-target strings (`scanSymlinkTarget`), never against an entry's own tree-relative path string. The scanner now runs the same category set against each entry's path too, via a new additive export `scanEntryPath`; no existing export's signature changed.
- **New commit-time backstop blocks a private-name collision before it can merge, closing a detection-latency gap between merge and release** (T-600) — a colliding private identifier merged in an earlier wave previously surfaced only two waves later, as an aborted release build, because the publish gate had only ever run at release time in between. A new `scripts/mavp-private-names-guard.js`, wired into the pre-commit hook, scans staged ship-classified files' contents and paths (reusing T-601's path scanning) against an operator-local, untracked name list and blocks the commit on a finding. It is inert wherever that list is absent — every worktree, every adopter repo, and the public mirror all lack it by construction — and fails open (a guard bug prints a warning and lets the commit through) so a defect here can never block every commit in the repo.

### Docs

- **The shipped secret-string rule now states the private-name matcher's family-prefix semantics, which an author cannot discover by reading this repo** (T-599) — the name list the gate checks against is supplied to the scanner at invocation time and appears in no tracked file, and an entry ending in a hyphen matches any hyphenated identifier that begins with those letters, case-insensitive, anywhere on the line, with no actual private name needing to be present to trip it. The rule now also recommends neutral, generic synthetic-identifier segments over abbreviations lexically adjacent to this project's own naming family, and corrects the scanner's documented scope to include file paths (T-601's addition), not just contents and symlink targets.
- **Developer spec and orchestration docs gained a worktree-escape self-check and a Main-Agent-side restore backstop** (T-602) — the developer role's worktree-mechanics guidance is generalized from a git-only absolute-path prohibition to any mutating command, and now requires a mandatory post-edit self-check (an edit missing from the worktree's own `git status`/`diff` is the escape signature, with a stop-restore-redo-report response). A Main-Agent-side backstop is added alongside it: `git status --porcelain` on the shared checkout before integrating a worktree wave, restoring any unattributable modification with `git checkout HEAD -- <path>` rather than a bare `git checkout <path>` (which restores from the index, not `HEAD`). **This documents discipline and a post-hoc backstop, not a closed mechanism** — no hook exists in this repo today that intercepts a worktree sub-agent's command before it runs, so the underlying harness-level gap stays open.

## [0.41.0] — 2026-08-03

### Added

- **Shipped test suite now surfaces gated stand-downs instead of hiding them inside suppressed output** (T-588) — a passing test's stdout/stderr is normally suppressed by `run-tests.js` (most of the ~76 test files are chatty and a clean run doesn't need to see it). Any line a test tags with a new `[SKIP]` token (used for a documented, canonical-repo-only check standing down on a mirror/adopter checkout) is now printed anyway, indented under that test's `PASS` line, and the run finishes with a new summary line: `Stand-downs: N (files)` naming every file that stood one down, right after the existing `Summary: X passed, Y failed (of Z total)` line. **Adopter-visible output change — not breaking:** `run-tests.js`'s exit-code contract is unchanged, and the existing `Summary:` line's text and position are byte-identical; the only difference is one additional line of output plus, on some runs, extra indented `[SKIP]` lines above it. Nothing that parses only the exit code or only the `Summary:` line needs to change.

### Fixed

- **`--sync-status` skeleton creation no longer corrupts a task whose TASK_STATUS entry lives outside "## Active tasks"** (T-578) — skeleton creation used to key off the `## Active tasks`-only id set the rest of the sync logic uses, so a task with an entry sitting in another section (e.g. "## Deferred tasks") was treated as missing, got a duplicate heading created, and then had its real (stale) block clobbered by the status sync pass. It now scans the whole file for an existing heading first, skips creating a duplicate when the task is found elsewhere, and prints a stderr advisory naming the affected task, the section its real entry lives in, and pointing at `--rescope-task` as the fix.
- **`--rescope-task --status deferred` now normalizes a stranded entry from ANY section, and `--status deprecated` no longer reactivates a rejected task** (T-576) — deferral previously only relocated an entry that was already inside "## Active tasks"; it now achieves full symmetry with the activation path and moves a stranded entry regardless of which section it currently sits in. Separately, marking a task `deprecated` no longer moves its BACKLOG block back into the live Active Wave — a rejected task stays out of the wave it was rejected from.
- **Wave-line status counters in `--snapshot` no longer collapse unrecognized or terminal-skip statuses into `planned`** (T-581) — the snapshot's wave summary line used to bucket every status via a catch-all `else` that silently reported `needs_fix`, `deferred`, `deprecated`, and `runtime_verified` tasks as `planned`, undercounting real progress and hiding stalled/skipped work. Buckets are now derived from the same exported status sets the rest of the operator tooling uses, plus a new visible `unknown` bucket that names any status that still doesn't match. **Adopter-visible output change — not breaking:** the wave-line label for finished work changed from `merged` to `completed`, and two new buckets can now appear (`deferred/deprecated`, `unknown (...)`) — this is human-read snapshot text, not a schema; `--agent`'s JSON output is untouched.
- **`--close-session`'s auto-generated `wave_summary` no longer grows unbounded with wave size** (T-584) — `buildAutoSummary` used to join every merged task's title into one sentence, producing a 5,612-character `wave_summary` at a real wave-70 close instead of the documented "one sentence". Output is now bounded to a constant-size count-plus-highlights form regardless of task count: the total, up to the first three (length-clipped) titles, and a `+K more.` tail beyond three — capped at roughly 300 characters for any title count.
- **`getNextTaskId()`'s heading scan is now anchored to line start, closing an ID-jump defect that can burn a large ID range in one mint** (T-593) — the heading regex previously matched a heading-shaped substring anywhere in `BACKLOG.md`/`TASK_STATUS.md`, including inside a backticked inline citation sitting mid-prose (the wave-72 incident: a mid-sentence citation of another task's heading was matched and burned a 300-ID range in one mint). The regex is now anchored to line start, so it only matches a real heading. A new, non-blocking stderr tripwire also fires at mint time, but only when PROCESS_STATE's `last_task_id` is nonzero AND the file scan's discovered maximum exceeds it — naming both values so an operator can verify before relying on the minted ID.
- **`run-tests.js`'s skip-line scan is now anchored to line-initial-after-optional-whitespace** (T-596) — the scan previously matched any line that merely mentioned the `[SKIP]` token anywhere in it, so a passing test's own prose describing the mechanism could be mistaken for a genuine stand-down emission (T-588 tripped on exactly this against its own PASS-line descriptions). The scan now uses `trimStart()` plus a `startsWith()` check rather than a strict column-zero prefix — required because one of the five shipped emitters (`test-validator-cross-section-status.js`) indents the token with leading spaces. All five shipped emitters still surface correctly under the new scan, and only mid-line prose mentions stop matching. **Not a breaking change:** the pre-fix matcher shipped as part of this same unreleased 0.41.0 window (T-588), so adopters only ever receive the anchored behavior described here.

### Docs

- Corrected `docs/PUBLIC_RELEASE_STRATEGY.md` §5's false claim that the private canonical repo carries no version tags (T-569) — it can and does; those tags are inert for the release process since tagging only ever acts on a separate mirror clone.
- `CLAUDE.md` now documents the pre-commit hook as installed via `core.hooksPath`, not a `.git/hooks` symlink (T-590).
- `docs/core/TASK_LIFECYCLE.md` gained a wave-close sweep subsection covering both terminal status sets, their destinations, and the fail-closed rule (T-591).
- `docs/core/ORCHESTRATION_RULES.md` gained a normative test-execution-scope rule (T-594): worktree developer sub-agents run targeted `--filter` test runs, with the full suite reserved as a single Main-Agent integration step on main.

## [0.40.1] — 2026-08-03

### Fixed

- **Shipped T-575 real-artifact test layer no longer asserts a canonical-only
  property outside the canonical repo** (T-585) — the public mirror's CI went
  RED on all three node cells immediately after the 0.40.0 release: T-575's
  false-positive guard in `scripts/test-validator-cross-section-status.js`
  demanded more than 100 records from the repo's own `BACKLOG.md` /
  `TASK_STATUS.md`, but the publish manifest ships both as one-record `reset`
  templates, so the mirror's real artifacts measured `backlog=1
  task_status=1` and the assertion failed loudly on every run. The affected
  test layer is now gated on the shared `isCanonicalRepo()` detector (the same
  heuristic `check-publish-manifest.js --if-canonical` already uses), with
  the vacuity guard itself kept hard inside the gate rather than weakened.
  **If you pulled 0.40.0, this test-only defect can fail your own suite too:**
  any repo whose `BACKLOG.md` / `TASK_STATUS.md` are still template-shaped
  (freshly bootstrapped, or not yet past 100 real task records) will see the
  same false-positive red run until you upgrade to 0.40.1 — no validator or
  operator behavior shipped in 0.40.0 was wrong, only the test's assumption
  that every consumer's artifacts look like the canonical repo's history.

## [0.40.0] — 2026-08-02

### Fixed

- **`--close-session` no longer stalls a wave whose real work is already merged** (T-573) — terminal entries (`deferred`, `deprecated`) left inside `TASK_STATUS.md`'s "## Active tasks" section were being counted as remaining work, so a wave could sit open indefinitely even after every actual deliverable had merged. `--close-session` now sweeps `deferred` entries into a "## Deferred tasks" section and `deprecated` entries into "## Recently completed tasks" before computing wave completion, so only genuinely unfinished statuses hold a wave open. A structural guard shipped alongside it: the close-session merge-mirror now refuses to promote a task to `merged` in BACKLOG.md if that task's own BACKLOG block currently reads `deferred` or `deprecated`, closing the write-side half of the same disagreement.
- **`--rescope-task --status deferred` now relocates the TASK_STATUS block instead of editing its status in place** (T-574) — deferring a task previously left its entry sitting inside "## Active tasks" with just a `Status: deferred` line rewritten, which is exactly the shape T-573 had to sweep up after the fact. The deferral path now moves the block into a "## Deferred tasks" section (created on demand) byte-for-byte, so hand-written Evidence/Notes survive verbatim and stale entries stop accumulating at the source rather than being cleaned up downstream.

### Added

- **Validator: two new checks close a direction-gated blind spot in status verification** (T-575) — `reverse_terminal_status_disagreement` (failure severity) fires when a TASK_STATUS.md record claims `merged` but the same task's BACKLOG.md block says something else, and `missing_backlog_record_anywhere` (warning severity) fires when a TASK_STATUS record claims `merged` and there is no BACKLOG record for that task at all. Previously the validator only checked agreement in the BACKLOG-to-TASK_STATUS direction, so a TASK_STATUS record claiming `merged` while BACKLOG said `deferred` (or said nothing) raised zero findings. **Adopters upgrading to 0.40.0 may see new findings surface against existing artifacts** — this is a new failure-severity check and it can block a commit via the pre-commit hook. Measured against the canonical repo's own history (574 BACKLOG records, 562 TASK_STATUS records), it raised zero findings, so it is not expected to be noisy in ordinary use — but that is a measurement on one repo's history, not a guarantee, and a project with hand-edited or out-of-band artifact history is exactly the population most likely to trip it for the first time.
- **New "Executed-check rule" in `docs/core/ORCHESTRATION_RULES.md`, plus a matching `.claude/rules/backlog.md` bullet** (T-571) — codifies a brief-composition duty: before a named verification command or acceptance criterion is written into a durable artifact (a BACKLOG task, a role spec, an RCA codification), whoever writes it must actually run it once rather than assume it works. Closes a pattern where criteria defects reached shipped tasks because a check was described but never executed.
- **The same executed-check duty added to the developer, QA, and architect role specs** (T-582) — each sub-agent role now carries an explicit instruction not to assert a component's behavior from reading it alone: run the check (or a test able to fail against the bug it targets) and quote the real output, or label the claim `UNEXECUTED — verify before relying`. The architect's version accounts for its restricted toolset (no general Bash) with read-then-cite-and-label instead of execute-then-write.

## [0.39.1] — 2026-07-29

### Fixed

- **Shipped manifest tests no longer assert a canonical-only property outside
  the canonical repo** (T-570) — the public mirror's CI (run 30453337655, all
  three ubuntu cells) was RED on `test-publish-build.js` and
  `test-publish-manifest-strict-shape.js` immediately after the 0.39.0
  release, even though the private repo's own run was green: a mirror-shaped
  repo trips three distinct classes against `check-publish-manifest.js`'s
  completeness claim — UNCLASSIFIED (the two `.github/ISSUE_TEMPLATE/*.md`
  files that exist only in the mirror), STALE (all 18 `exclude` keys, which
  are by construction never tracked outside the canonical repo), and PRESERVE
  entries shadowing git-tracked paths (the same two template files) — because
  the completeness rule is written from the canonical repo's perspective and
  the mirror is not that repo. `runPreflightCompletenessCheck()` in
  `scripts/mavp-publish-assemble.js` now invokes the checker with
  `--if-canonical` (T-401), which stands the whole claim down with a loud
  SKIP line outside the canonical repo; canonical-repo behavior is
  byte-identical (flagged vs. unflagged output diffed empty, both exit 0).
  This alone fixes every clone-based e2e test in `test-publish-build.js`,
  which all pass through the same assembler preflight. The PINNED CONTROL in
  `scripts/test-publish-manifest-strict-shape.js` (asserting the checker and
  assembler both exit 0 on this repo's own real manifest) is now gated on the
  exported `isCanonicalRepo()` for BOTH consumer halves, plus a directly
  computed tracked-exclude ratio that distinguishes three states rather than
  a binary: all 18 exclude keys tracked → enforce unchanged; none tracked →
  a loud `SKIPPED` line naming the ratio (e.g. `0/18`); some-but-not-all
  tracked → FAIL loudly, naming the state as canonical-with-stale-manifest —
  closing a blind spot `--if-canonical`'s binary heuristic shares (deleting
  one tracked exclude-keyed file would otherwise read as non-canonical and
  silently disarm pre-commit and manifest-guard together). Follows the
  existing loud-skip precedent already used by `test-publish-overlay.js`
  Tests 4/35/39 rather than inventing a new gate shape. Verified with a
  hand-built non-canonical harness (assemble to a temp dir, `git init`, add
  the two `.github/ISSUE_TEMPLATE/*.md` files, commit) reproducing the
  mirror's exact pre-fix failure text and going green post-fix, plus a
  mixed-state fixture (one exclude-keyed path added and committed) confirmed
  to fail loudly as designed. Not a regression — both touched test files were
  new in the 0.39.0 window.

## [0.39.0] — 2026-07-29

### Added

- **Validator `commit_unreachable` now detects a shallow git clone and stands
  down rather than reporting unsound warnings** (T-565) — every CI run was
  annotating `validator drift (exit 1)` for evidence commit hashes that ARE on
  main but simply weren't fetched by `actions/checkout@v7`'s default
  fetch-depth-1 clone (measured on run 30445260691: 3 spurious
  `commit_unreachable` warnings for hashes confirmed present locally and by
  the Quick Start proxy step in the same job). The check was UNSOUND there,
  not merely noisy: `git rev-list` in a depth-1 clone enumerates one commit,
  so "not reachable from any local ref" is indistinguishable from "lives in
  history deliberately never fetched." A new `isShallowRepository(root)`
  helper (`scripts/mavp-operator-lib.js`) classifies shallow ONLY on an exact
  `"true"` match from `git rev-parse --is-shallow-repository`; any other
  output or a thrown error falls through to non-shallow (containment for
  git < 2.15). `checkCommitReachable()` now suppresses the individual
  "no local ref" warning in a shallow clone and collapses every indeterminate
  hash into exactly ONE info-severity stand-down finding naming the affected
  tasks — emitted only when at least one hash was actually indeterminate, so
  a clean shallow clone gets no line at all. Positive reachability (HEAD or
  `--branches`) is untouched regardless of clone depth — only the negative
  "no local ref" tier was unsound. Full (non-shallow) clone behavior is
  unchanged. Verified via a real `git clone --depth 1 file://<src>` fixture
  (plain-path clones silently ignore `--depth`, so the file:// protocol is
  load-bearing) asserting `git rev-parse --is-shallow-repository` prints
  exactly `true`, plus direct-unit, full-stack, and zero-indeterminate-hash
  coverage in `scripts/test-commit-reachable.js`.

- **Shipped test suite is now git-identity-hermetic by construction** (T-562)
  — `scripts/run-tests.js`'s `runOne()` now spawns every `scripts/test-*.js`
  child with a baked-in env that nulls `GIT_CONFIG_GLOBAL`/`GIT_CONFIG_SYSTEM`
  and injects `user.useConfigOnly=true` via `GIT_CONFIG_COUNT`/`KEY_0`/
  `VALUE_0`, forcing git to refuse any commit identity it would otherwise
  derive from ambient machine/OS state instead of silently synthesizing one
  (the platform difference — macOS synthesizes an identity from the OS user
  when config is silent, bare ubuntu CI runners don't — is what turned one
  identity-less commit site into a real CI outage). This moves enforcement
  into the runner rather than `.github/workflows/ci.yml`, so it covers local
  runs, CI, and adopter machines alike with no workflow-file change; CI
  inherits it for free because CI already runs `npm test`. Verified via the
  stricter probe (`GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=user.useConfigOnly
  GIT_CONFIG_VALUE_0=true node scripts/run-tests.js`), which passes the full
  75-file suite with 0 failures — every commit-touching test file already
  sets explicit local `user.name`/`user.email` via its init helper — and via
  a mutant kill (temporarily stripping that pinning from one file reddens
  plain `npm test` even with ambient machine identity present, confirming
  the runner env is now the actual enforcement mechanism). Residual bypass
  channels (`GIT_AUTHOR_*`/`GIT_COMMITTER_*` env vars, direct single-file
  invocation, a per-test env that overrides `GIT_CONFIG_COUNT`) are recorded
  in a `run-tests.js` comment.

- **CI matrix cut and support-policy change: Node 18 dropped, macOS moved off
  the per-push matrix** (T-563) — the Actions quota was exceeded twice this
  month; the prior 6-cell matrix (ubuntu + macOS x Node 18/20/22) billed
  macOS minutes at a 10x multiplier for a signal that had not failed all
  month, and every push/PR (including state-only close-session commits) ran
  the full matrix. `.github/workflows/ci.yml` now runs `ubuntu-latest` x
  Node `[20, 22, 24]` on push/pull_request; macOS is reduced to a single
  `test-macos` job (`macos-latest` x Node 24) gated to a weekly schedule plus
  `workflow_dispatch`, in the same workflow file. `paths-ignore` on both
  triggers skips the state artifacts (`BACKLOG.md`, `TASK_STATUS.md`,
  `PROCESS_STATE.md`, `PROCESS_STATE.json`, `EXECUTION_LOG.md`,
  `HANDOFF.md`, `SKILL_PROPOSALS/**`) — deliberately not `docs/**` or `*.md`
  wildcards, since a doc-only commit can add a new file the publish-manifest
  tests genuinely exercise. A `concurrency` group with
  `cancel-in-progress: true` cancels a superseded run instead of billing
  both. `actions/checkout` and `actions/setup-node` are bumped to `@v7`,
  clearing the Node 20 deprecation warning every cell emitted. Node 18 is
  dropped as a stated support policy (EOL since 2025-04-30): `package.json`
  now declares `engines: {"node": ">=20"}`, and the README's Node support
  statement is updated in both places it appears (the badge and the
  Requirements list).

- **`extractTrajectories`'s keyword fallback no longer miscounts the literal
  `needs_fix_rounds` field name as a fix-round occurrence** (T-560) — the
  fallback's `/needs[_\s]fix/g` matched the `needs_fix` prefix of the field
  name itself, so a task whose evidence only documents the field (e.g.
  "record `needs_fix_rounds: N`") with no digit-valued occurrence — so the
  explicit digit-anchored parse never fires — had its field-name mentions
  double-counted as fix rounds. T-189's evidence contains exactly this shape
  (two digitless mentions, no digit-valued field) and measured `needsFixCount`
  2 before this fix, 0 after; it was deliberately left un-rewritten in the
  archive per the T-540 lesson (fix the reader, not the record) after T-186's
  identical shape was corrected by hand during T-558's precondition repair.
  The fix adds a negative lookahead (`(?!_rounds)`) so the literal token is
  excluded while genuine prose mentions ("entered `needs_fix` twice") still
  count; the explicit digit-valued first-match parse is unchanged. New
  `scripts/test-trajectory-keyword-fallback.js` covers both mutant-killers:
  a digitless-mentions-only fixture (must yield 0, not 2) and a
  genuine-prose fixture (must still yield 2, guarding against an
  over-broad exclusion).

- **Two new validator checks catch a disagreeing repeated evidence field
  within a single task: `conflicting_needs_fix_rounds` and
  `conflicting_validator_blocked`** (T-558) — `appendNeedsFixRoundsIfMissing`
  (`mavp-operator-set-status.js`) only ever inserts `needs_fix_rounds: 0`
  when the field is absent and never updates it in place, so every fix-round
  increment is a hand edit that appends a second occurrence further down the
  Evidence block, while `extractTrajectories` (`mavp-operator-lib.js`) reads
  the FIRST match only. Two corruptions were realized on the live artifact
  and repaired ahead of this task landing: T-288's leading value disagreed
  with its own prose-recorded fix round, and T-186 carried no canonical
  `validator_blocked` field but described the field as subject matter, so
  first-match read `true` for a task the validator never blocked. Both new
  checks (warning severity, explicitly declared) fire on a DISTINCT-VALUES
  predicate, not occurrence-count — an agreeing repeat (28 such records
  exist on the live artifact, e.g. `needs_fix_rounds: 0` twice) produces no
  finding, and a digitless field-name mention (`needs_fix_rounds: N` as
  documentation prose) never matches the digit-anchored regex, so it
  contributes no finding either. Both run over `taskStatusAllTasksAnySection`
  — every section the evidence parser reads (active, recently completed,
  archived), matching `extractTrajectories`' whole-file read scope, since
  every realized corruption lived outside the active-only record set.
  `commit:`/`branch:` are explicitly excluded: per-repo cross-repo evidence
  legitimately repeats `commit:`, and `mergeCommitEvidence`
  (`mavp-operator-lib.js:3390`) replaces the first commit/branch token in
  place rather than appending. New `scripts/test-conflicting-evidence-fields.js`
  covers five mutant-killers: distinct-values fire, agreeing-repeat
  suppression, digitless-mention suppression, single-occurrence suppression
  (including the multiline sub-bullet shape protected by
  `test-evidence-multiline.js`), and archived-section coverage.
  `extractTrajectories`'s first-match parse and the `--set-status`
  auto-insert contract are unchanged by design — changing either would mask
  the corruption this check exists to surface.

- **`mavp-manifest-guard.js` now discriminates a missing manifest from a
  corrupt one, and reuses the checker's shape predicate instead of a
  guard-local one** (T-556) — the guard's single catch block around
  `loadManifest()` used to swallow both "no manifest at all" (the
  legitimate adopter/public-mirror silence case) and "manifest present but
  broken" identically, so a corrupt `scripts/publish-manifest.json` in the
  canonical repo silently disabled every creation-time advisory until
  someone noticed. Separately, a present-but-malformed `exclude` bucket (an
  array, a string) defaulted to `{}`, which made the canonical-repo
  heuristic true vacuously AND dropped those entries from the classified
  set, producing false per-file advisories computed off garbage. The guard
  now discriminates on `err.code === 'ENOENT'` (stays fully silent, exactly
  as before) versus any other load failure or a shape-contract failure
  (imports `validateManifestBucketsShape` from `check-publish-manifest.js`
  rather than re-implementing it, keeping the advisory surface's stand-down
  set identical to the pre-commit backstop's refusal set) — WARN AND STAND
  DOWN: exactly one `MANIFEST GUARD:` stderr advisory naming the manifest,
  the defect, and the checker, then exit 0 without the per-file advisory.
  Refusal (non-zero exit) is inexpressible here — the composed PostToolUse
  hook fragment forces exit 0 regardless — so this is the only honest
  behaviour the hook contract can express. `scripts/test-manifest-guard.js`
  gains four named mutant-kill tests: (e1) truncated JSON exits 0 with the
  malformed-manifest advisory present and the per-file advisory absent;
  (e2) `exclude` as an array exits 0 naming the shape reason; (e3) no
  manifest at all still exits 0 with stdout AND stderr both empty; (e4) a
  coherence pin feeding the same malformed manifest to both the guard (exit
  0 + advisory) and the checker (exit 1), asserting they agree on the same
  manifest.

- **Turn-budget doctrine follow-ups: product-docs cap recalibration,
  cap-hit signature threshold, recon-preloading first-spawn rescope**
  (T-557) — a censored cap-hit during T-521 (product-docs, 42 tool_uses
  against a cap of 40) drove a third `docs/TURN_BUDGET.md` recalibration
  and exposed two doctrine gaps at once. First, the cap itself:
  `ceil(42 × 1.5) = 63`, and 63 is the first headroom-formula output whose
  NEAREST multiple of 10 (60) sits below the formula's own output — every
  prior worked example happened to round to the nearest multiple as well
  as upward, so `round_to_10` is now generalised to
  ceiling-to-the-next-multiple-of-10; `product-docs.md` and
  `technical-writer.md` (aligned by the existing doc-authoring-class
  precedent, still with zero independent observations) both move from
  `maxTurns: 40` to `maxTurns: 70`, mirrored in `docs/AGENT_SPEC.md`'s
  per-role table. Second, the cap-hit signature: T-521's overshoot was
  cap+2, which a strict reading of the old wording ("at or within one of
  the cap") does not cleanly cover — `docs/core/ORCHESTRATION_RULES.md`'s
  "Cap-hit triage" step 2 and `docs/TURN_BUDGET.md`'s signature text are
  now a total, disjoint threshold rule (`tool_uses >= cap` is a cap-hit at
  any overshoot; `tool_uses < cap` is an infra failure, with a
  transcript-tail check recommended before an identical retry when the
  count sits close to but below the cap, since a spawn can burn turns on
  tool-less text turns). Third, "Recon-preloading" is rescoped from
  retry-only to also cover first spawns whenever the Main Agent already
  holds the recon at brief-composition time, citing four recon-preloaded
  spawns (9 and 13 tool_uses on retries; 16 and 22 on first spawns, newly
  recorded in `docs/TURN_BUDGET.md`) — with an explicit carve-out that
  independent-discovery roles (security-reviewer full reviews, qa) may
  still deliberately self-recon, since independence of discovery is the
  point of those reviews. `scripts/test-agent-spec-sync.js` continues to
  assert frontmatter and the `docs/AGENT_SPEC.md` table agree; no file
  under `scripts/` changed.

- **End-to-end killers for the five overlay composition rules that were
  previously bound only by a unit test** (T-527) — `findDirectoryViolations()`
  (T-507) has always been unit-tested directly (Test 12), but never driven
  through the real CLI, so a defect in `main()`'s own wiring of these rules
  (the wrong variable read, a dropped call, a mis-ordered check) could ship
  even while the unit test stayed green. `scripts/test-publish-overlay.js`
  gains Tests 54-58, each an end-to-end fixture built specifically to
  isolate ONE rule as the sole possible refusing tier (padded so every other
  guard — whole-clone ratio, the other per-directory tiers, the move-credit
  cap — provably stays silent): the per-directory `>=` boundary at an
  exact-half single-bucket reproduction (54, 52 of 104 deleted); the
  multi-directory aggregate ceiling at a two-bucket 49-of-193 aggregate (55);
  a small-directory aggregate drop across two individually-exempt
  directories (56); the whole-clone `>=`-with-floor boundary at an exact-half
  10-file clone (57) — this one had NO killer at any level, unit or e2e,
  before this task; and the tier-1 full-wipe rule's immunity to move credit
  on a basename-preserving, related-destination relocation (58) — Test 13's
  existing laundering fixture renames its files, so it cannot discriminate
  a mutant that reads the move-adjusted deleted count instead of the raw
  one. Per the brief's own discipline, each of the five named mutants was
  applied live to `mavp-publish-overlay.js`, run once, reverted immediately,
  and never committed; the case-5 mutant turned out to already be caught at
  unit level by TWO existing tests (22 and 27), not zero — a correction to
  the developer brief's "survives the entire suite" framing, recorded in
  the T-527 evidence rather than left standing. A header comment in the
  test file now codifies
  the INVERTED obligation this task closes: this five-case sweep is a
  one-time closure audit, not a standing re-run requirement — every future
  refusal tier must land with its own end-to-end killer in the same task
  that adds the rule.
- **Content-provenance gate for the publish pipeline** (T-534) — every
  existing publish guard (the size floor, the secret scanner, the overlay's
  deletion-ratio tiers) is PATH-shaped: it reacts to files appearing,
  disappearing, or moving. None of them react to a file's CONTENT being
  replaced in place while the path set stays untouched — that produces zero
  deletion candidates, an unchanged file count, and (barring a coincidental
  secret-shaped replacement) zero scan findings, leaving the assembled
  tree's window between the scan gate and the push, plus any assembler
  defect, entirely unverified. New standalone `scripts/mavp-publish-verify-
  provenance.js` closes that blind spot: it resolves ship/reset buckets
  through `scripts/publish-manifest.json` and asserts every `ship` path's
  assembled bytes equal the private repo's own HEAD blob for that path, and
  every `reset` destination's assembled bytes equal the HEAD blob of its
  MAPPED `templates/` starter — never a naive per-path HEAD lookup for a
  reset destination (a reset key such as `.claude/settings.json` may be
  UNTRACKED at HEAD since T-529) and never a live on-disk read. Fails
  CLOSED (never silently passes) when git is unusable or a blob can't be
  read. Wired into `mavp-publish-build.js` as a new Step 6.5/7 hard gate,
  called immediately before the push step (step 7) against the same
  assembled tree the scan gate (step 2) already scanned, and running
  unconditionally regardless of whether the run's own commit step found
  anything new to commit. End-to-end tests against a real local bare
  mirror (never a real remote) prove: a one-byte tamper planted in the
  assembled tree after the scan gate aborts the build naming the tampered
  path, with the mirror's refs byte-identical before and after (nothing
  pushed); the same tamper preserves the path set exactly and the refusal
  names a content mismatch, not a missing/extra path; and a clean run
  pushes a tree matching HEAD blobs one-to-one for every ship path and
  starter blobs for every reset destination. No new npm dependency
  (Node built-ins only); the new files are self-registered `ship` in
  `scripts/publish-manifest.json`.
- **T-534 round 2 — manifest shape contract, committed-tree certification,
  and CRLF transform prevention** — security review round 1 returned one
  HIGH and one MEDIUM. HIGH: the verifier used to default `ship` to `[]` and
  `reset` to `{}` on any absent/mistyped manifest bucket, so a malformed
  manifest reported `ok:true` having verified ZERO paths; a new
  `validateManifestShape()` now refuses on any malformed shape (empty/absent
  `ship`, absent/non-object `reset`, any path containing `..` or a leading
  `/`) before a single path is compared, while deliberately tolerating an
  explicitly-present empty `reset: {}` and unknown top-level keys (the
  false-refusal boundary). The default manifest source is now
  `git show HEAD:scripts/publish-manifest.json`, never disk, unless
  `--manifest` is given as an explicit override. A new completeness sweep
  asserts the assembled tree's recursive file set equals `ship` UNION
  `reset` destinations exactly, catching a path added to the tree after the
  scan gate — a class no other guard reacts to. MEDIUM: the gate previously
  certified only the temp ASSEMBLED tree, never the tree actually committed
  onto the mirror clone's local `edge` and pushed — nothing pinned or
  checked the clone's own `git add`/`commit` behaviour, so a future
  operator machine's `core.autocrlf=true` could transcode shipped text at
  commit time while the certificate stayed GREEN. New
  `verifyCommittedTreeProvenance()` closes this structurally: a new Step
  6.6/7 hard gate certifies the clone's own committed tree — content
  (git-blob-to-git-blob) AND git-tree MODE (catching an exec-bit flip a
  blob-only comparison would miss) — against the same HEAD/starter blobs;
  `stepCommit()`'s `git add -A` call site gains a paired `-c
  core.autocrlf=false -c core.safecrlf=false` prevention pin, and a
  permanent CRLF canary fixture (`scripts/publish-crlf-canary.txt`) makes
  every future publish live-exercise this exact transform class end to end.
  A refusal from step 6.5 or 6.6 now undoes THIS run's own commit (`git
  reset --soft HEAD~1`) before aborting when the run created it, so a
  tamper-detected tree can never strand on local `edge` for a later run's
  ahead-range push to transmit — never touching a previously certified tip.
  All mutants (defaulting-fallback restoration, completeness-sweep
  deletion, mode-check deletion, a clone-side self-compare, and both the
  add-site-pin drop and the step 6.6 deletion) were run live against a real
  local bare mirror and reverted before landing. No new npm dependency; new
  files self-registered `ship` in `scripts/publish-manifest.json`.
- **T-534 round 4 — mode binding (replacing a rejected `core.fileMode=true`
  fix) and a git-attributes prevention pin** — security review round 2
  returned two findings, both false-refusal/prevention gaps rather than
  missed detections, both on `stepCommit()`'s `git add -A` call site. HIGH:
  the mirror clone persists across publishes and carries whatever mode a
  previous publish committed; with `core.fileMode=false` in the clone (the
  ordinary setting on network-mounted or Windows-backed checkouts) `git add
  -A` ignores the working tree's executable bit entirely — verified live, on
  BOTH a mode-only flip AND a brand-new executable file — so an honest
  `chmod +x` in the private repo is never restaged, and step 6.6 refuses
  against the stale committed mode. The reviewer's proposed
  `-c core.fileMode=true` was REJECTED (the architect ruled a different
  shape): `git clone` probes the filesystem and writes `core.fileMode`
  itself, so forcing `true` overrides that determination and stages whatever
  uniform bit a FAT/exFAT/network mount reports on every path, and it still
  routes mode truth through disk observation of the clone — the exact class
  step 6.6's own doctrine (git-to-git only) exists to avoid. Instead, a new
  mode-binding pass (`bindStagedFileModesToHeadOrAbort()`) runs after
  `git add -A` and before `hasStagedChanges()`/`git write-tree` (both
  orderings load-bearing: a mode-only publish stages no content diff, and
  the trailer's tree sha must cover the bound modes) and binds the clone
  INDEX's mode for every manifest ship path and non-gitignored-in-clone
  reset destination via `git update-index --chmod=+x|-x` — zero filesystem
  reads, sourcing the expected mode git-to-git from the private repo's own
  HEAD (ship) or the mapped `templates/` starter's HEAD (reset). Symlink
  (120000) paths are skipped with a named residual; any unexpected or
  unreadable HEAD mode, or any `update-index` failure, aborts fail-closed
  before commit. No `core.fileMode` pin is added in either direction — once
  binding exists such a pin has no observable effect on any path step 6.6
  certifies, which would make it an unkillable-mutant rule. MEDIUM: the
  existing `-c core.autocrlf=false -c core.safecrlf=false` pin neutralizes
  only the CONFIG layer; attribute-driven `text`/`eol` normalization is a
  separate mechanism that outranks `core.autocrlf` and ignores those flags —
  verified live on both an in-tree `.gitattributes` and an untracked,
  never-committed `$GIT_DIR/info/attributes` (the vector that matters more,
  since it is invisible to every shipped-file check). Since attribute
  SOURCES have a strict precedence order and `$GIT_DIR/info/attributes` is
  the HIGHEST, the publish clone (a pipeline-owned resource) now OWNS that
  file: before `git add -A`, `pinCloneGitAttributesOrAbort()` overwrites it
  — resolved via `git rev-parse --absolute-git-dir`, never a hardcoded
  `.git/` — with exactly `* -text -eol -filter -ident`, read-back-verified,
  aborting before add on any write or read-back failure; `-filter`
  additionally closes clean filters, a live byte-rewrite channel of the same
  class. Also: `isValidRelPath()` now rejects a bare `.` path segment
  alongside the existing `..`-segment and leading-`/` rules. Ten mutants (the
  mode-binding call deletion, a disk-observation implementation, a +x/-x
  flag swap, moving the binding pass after the early return, removing its
  fail-closed arm, removing the gitignored-reset skip, removing the
  attributes-pin call, a missing `-text`, a missing `-filter`, and writing
  the wrong — in-tree — attributes file) were run live and reverted before
  landing. No new npm dependency; no new files.
- **T-534 round 5 — the gitignored-reset skip re-keyed on presence
  (correct by construction, not by accident), and a corrected `-ident`
  classification** — security review round 3 returned one HIGH (ruled down
  to hardening, with a live refutation) and one confirmed finding. Finding
  A's reported chain (a shipped `.gitignore` line makes `check-ignore`
  report a tracked reset destination ignored, so both the mode binder and
  step 6.6 skip it) has both stated premises TRUE but an unstated third
  premise FALSE and load-bearing: `git check-ignore` NEVER reports a
  tracked path as ignored — verified live, a tracked file matching an
  ignore pattern exits 1 with no rule reported while the same `git add -A`
  still stages its modification. So the reported hole is not real (a
  tracked destination was always fully verified even before this round),
  but the protection was INCIDENTALLY correct — resting on check-ignore's
  undocumented, unpinned index-awareness — and both call-site comments
  asserted the opposite, false claim ("a gitignored reset destination never
  reaches the clone's committed tree via `git add -A` at all") when the
  mirror's committed tree contains such a path today (all six reset
  destinations, including `.claude/settings.json`, are tracked at the
  mirror's `origin/main`). A future refactor swapping `check-ignore` for
  `--no-index` or a hand-rolled pattern match would have reopened the hole
  with nothing turning red. Both skip sites are now re-keyed on explicit
  presence, checked FIRST and fail-closed on a git error: the mode binder
  (`mavp-publish-build.js`) skips only when a reset destination is BOTH
  absent from the post-`git add -A` index (new `isPathInIndex()`) AND
  ignore-matched; step 6.6 (`verifyCommittedTreeProvenance()`) skips only
  when BOTH absent from the committed tree at `ref` (new
  `isPathInCommittedTree()`) AND ignore-matched — present-in-index /
  present-in-tree destinations are now verified/bound unconditionally,
  regardless of any ignore match. Both new predicates live in
  `mavp-publish-verify-provenance.js`, the established shared home; the
  two skip DECISIONS stay inline at their own call sites (the substrates
  and failure channels differ). The reviewer's proposed alternative fix —
  requiring an ignore-matched destination to be untracked, aborting
  otherwise — was REJECTED outright: ignored-and-tracked is the intended
  steady state for `.claude/settings.json` from the next publish forward,
  and that fix would brick every future publish. A new unit regression
  (a clone whose ref tracks a reset destination with bytes divergent from
  its starter, plus a working-tree `.gitignore` matching it, via an index/
  ref divergence constructed with `git rm --cached`) fails naming the path,
  doubling as the reviewer's requested live reproduction; a control with
  matching bytes and mode passes. Finding B (confirmed): the existing
  comment mischaracterized BOTH `-eol` and `-ident` as "subsumed riders" —
  `-eol` genuinely is, but `-ident` is an INDEPENDENT clean-direction
  rewrite channel (a pre-expanded `$Id: <hex> $` marker is silently
  collapsed at `git add -A` when the pin omits `-ident`, verified live);
  production already includes `-ident`, so nothing was exploitable, but it
  now gets its own dedicated test. One doc line added to
  `docs/PUBLIC_RELEASE_STRATEGY.md` naming the attributes pin's own
  refusal (unwritable `$GIT_DIR/info`). No new npm dependency; no new
  files.
- **Validator: warning for a terminal BACKLOG task with no TASK_STATUS
  record anywhere** (T-547) — complements T-543's
  `cross_section_terminal_status_disagreement` check, which requires a
  TASK_STATUS record to disagree with and so cannot see a task with NO
  TASK_STATUS record at all — exactly the shape a buggy archival
  move-helper leaves when it drops a block instead of moving it (same
  T-542/T-544 incident family). The new `missing_task_status_record_anywhere`
  check (warning severity) reuses `parseAllTaskBlocksBySection` and fires
  when a BACKLOG task terminal (merged/deployed_dev/deployed_prod) in any
  section has zero matching TASK_STATUS records in any section; it skips
  `Superseded by:`/`deprecated` records via the existing
  `isSkippedByExistingRules()` helper and requires no evidence fields of
  archived records — this check is about record EXISTENCE only. Four
  legacy tasks (T-005, T-006, T-007, T-034) with no TASK_STATUS record were
  repaired with minimal retroactive entries before this check shipped, so
  record-existence is now a universal invariant and the check measures at
  zero findings on the live repo. The check's own comment notes it must be
  revisited if TASK_STATUS history is ever trimmed into a separate archive
  file.
- **Validator: cross-section terminal-status disagreement + non-terminal
  blocks in completed sections** (T-543) — closes a detection gap the
  2026-07-26 corruption exposed: a task fabricated `merged` in an archived
  `BACKLOG.md` section while its `TASK_STATUS.md` record still said `planned`
  in a completed section validated Healthy at exit 0, because the existing
  `status_mismatch`/`merged_missing_commit_field` checks only ever compare
  the ACTIVE sections of both artifacts. Two new whole-file,
  section-agnostic checks: `cross_section_terminal_status_disagreement`
  (failure) fires when a BACKLOG task terminal
  (merged/deployed_dev/deployed_prod) in any section has a TASK_STATUS
  record anywhere still carrying a non-terminal status;
  `non_terminal_status_in_completed_section` (warning) fires on a
  TASK_STATUS block sitting in a "Recently completed"/archived-shaped
  section with a non-terminal status (explicitly excludes `--park-wave`'s
  "Parked tasks (Wave N)" sections, a legitimate non-terminal holding
  state). Both skip `Superseded by:`/`deprecated` records per existing
  convention and are measured at zero new findings against the live repo.
- **Publish shape contract succession gate — round 4, COHERENT + hardened
  introduction** (T-541 round 4) — a fourth security review found round 3's
  totality claim refuted by two CRITICALs, both reproduced end to end at
  exit 0 on the real CLI. Finding 1: the delta partition has THREE parts
  (changed, added, removed) and the design covered two — a key **deleted**
  from `derivation.observed_direct_file_counts_at_seeding` (rather than
  edited) lands in the removed bucket, is examined by neither REAL nor
  REACHABLE, and the floor for that directory keeps enforcing a number
  nothing on the assembled side any longer claims to have measured; the
  re-seed certificate even printed "every re-seeded observed count verified"
  about a directory neither rule had touched. A new rule, **COHERENT**,
  closes this structurally rather than teaching REAL/REACHABLE one more
  case: whenever the assembled derivation is full, every key declared in
  `min_direct_files` must have a matching key in the observed map, checked
  first and unconditionally, independent of the clone's own anchor state.
  Retiring a directory wholly (both its floor and its observation, together)
  still passes loudly via the pre-existing removal and weakening lines,
  since neither side declares the key at all — only a floor with no
  matching observation now refuses. Finding 2: the record-introduction path
  never validated the incoming `seeded_on`, so a manufactured, non-canonical
  date became the clone's new anchor and was then treated as lenient legacy
  history by round 3's DATED clause on every later publish — repeatable via
  a stand-down (delete the ledger) -> genesis -> re-introduce cycle, since
  genesis was unconditionally silent. GENESIS (no clone ledger at all) and
  the pre-existing partial-anchor introduction case are now unified into one
  RECORD-INTRODUCTION event, format- and COHERENT-checked before printing
  its loud INTRODUCED line — genesis no longer trusts whatever the incoming
  record says on shape or coherence, though (see the CORRECTED note below)
  its observed counts are recorded as claimed. **The round-3 DATED
  legacy-leniency branch is deleted, not narrowed**: a non-canonical
  *published* `seeded_on` now REFUSES outright (previously it skipped only
  the strict-advance comparison, loudly). An operator hitting this refusal
  on genuinely pre-round-4 history has a self-serve two-publish repair that
  needs no mirror surgery: **stand down** (delete
  `scripts/publish-shape-contract.json` from the assembled tree entirely —
  a loud, non-refusing event) and then **re-introduce** it (loud, format-
  and COHERENT-checked). This deletion is safe by an inductive invariant:
  the only write paths through the gate from here on are introduction,
  byte-identical, re-seed and stand-down, and introduction always
  format-validates, so every full anchor the gate itself admits from here
  on is canonical-dated and coherent — and this repo's own published
  `seeded_on` is already canonical, so the deletion protects nobody here
  today. Two smaller closures: ADDED keys additionally gain REACHABLE when
  the clone's previously published floor map already declares a floor for
  that exact key (dead code against any anchor the gate itself has admitted
  since this round, live only against a legacy pre-round-4 anchor that
  itself already violates COHERENT); and the re-seed certificate line is
  now **generated** from the exact arrays Rules 2/3 iterated (changed-key
  and added-key counts and names, removed-key count/names with the floor
  each stood down with) rather than narrated as prose that could claim more
  than the code actually checked. The delta-partition truth table (Test 48)
  is now generated from its own membership-vector definition — one key per
  realizable cell of `{(1,1,=), (1,1,≠), (1,0), (0,1)}` — rather than a
  hand-picked case list, so a fifth part cannot exist ungenerated. Round 3's
  mutant kills and every honest-flow green (byte-identical silent,
  floor-only lowering loud non-refusing, partial re-seed green, drain-to-floor
  green) are retained.
- **Publish shape contract succession gate — round 4 CORRECTED: REAL removed
  from record introduction** (T-541 round 4 corrected) — round 4 as shipped
  above (and originally logged in this same entry) additionally required
  RECORD-INTRODUCTION's observed counts to equal the assembled tree's own
  live direct count (REAL, over every key). That reversed round 3's
  deliberate dormancy for introduction, and the reversal was an error: it
  refused the single most common introduction case there is — an honest
  mirror catching up to a canonical side that kept growing since the record
  was first seeded (observed 108, live 114 — reproduced end to end on the
  real repo at exit 1, `scripts/test-publish-build.js` Test 8 `--dry-run`).
  REAL's semantics is "this recorded count was observed AT THIS PUBLISH",
  true exactly once — for the changed/added delta of a DATED re-seed, where
  the operator attests a fresh observation of the tree being re-seeded from
  right now. Introduction instead propagates a HISTORICAL record into a
  mirror whose own ledger predates it, so comparing it to the CURRENT live
  tree is a category error, not a security check; REAL at introduction also
  bound no adversary, since a same-commit forger controlling both the
  assembled tree and the ledger simply sets observed equal to their own
  evacuated tree's live counts — all false-refusal cost, no adversarial
  benefit. RECORD-INTRODUCTION's observed counts are now recorded AS
  CLAIMED, NOT verified against the live tree (trust-on-first-use) —
  format- and COHERENT-checked, nothing more. Everything else round 4
  shipped is unchanged: COHERENT, the DATED legacy-leniency deletion,
  conditional REACHABLE for added keys against legacy anchors, the
  generated re-seed certificate, and the programmatic partition-enumeration
  test. The module header now states the durable invariant this correction
  establishes: a refusal may compare a recorded value to the live tree only
  where the record itself asserts observation-at-this-publish — round 3's
  original all-keys Rule 2 and round 4's introduction REAL were the same
  defect, in different branches, with the same two numbers.
- **Committed publish shape contract** (T-533) — `scripts/publish-shape-contract.json`
  declares, per functional directory of the assembled publish tree (including
  the root pseudo-directory), the minimum number of files that must appear
  DIRECTLY in it, and `scripts/mavp-publish-overlay.js` refuses before any
  write when the assembled end state falls below any declared floor. This is
  the first composition tier in that file that is NOT a per-run delta guard,
  added because security review proved the delta family cannot be patched into
  composition-safety: credited relocation is count-preserving, so the
  move-credit budget renews in full on every publish (four consecutive
  overlays each relocating 47 of a 194-file baseline into
  `<top-segment>/attic/` all pass, reaching the same drained end state as a
  single refused run), and the budgets' denominator is inflatable by unguarded
  additions (a 600-file padding publish lifts the baseline so the identical
  147-file relocation measures 18.5% instead of 75.8%, collapsing four runs
  into two). Both are structural properties of measuring a run's delta, and
  both are dead against a floor on the end state: four runs of 47 and one run
  of 147 hit the same check on the same tree, and an absolute floor never
  reads the baseline at all. Direct-child semantics (non-recursive) are
  load-bearing — `scripts/attic/x` does not count towards `scripts/` — which
  is precisely why draining a directory into a subdirectory of itself is
  caught even though every relocation is legitimately credited. The ledger is
  read from the assembled tree (so an absent ledger is skipped silently and
  adopter trees are unaffected) but a present-but-malformed one fails closed.
  There is no runtime override and no flag: `--allow-mass-delete` does not
  suppress a contract refusal, and the single sanctioned relaxation is an edit
  to the committed ledger — which IS the operator-review moment the tier
  exists to create. Supersedes T-526: the reviewer's 51-of-104 `scripts/`
  pure-deletion reproduction (49.0% per-directory, one bucket touched, 26.3%
  of the whole clone — under every per-run tier) is now refused by the
  contract, and that subsumption is enforced by a test rather than assumed.
  Floors are seeded at 0.6 of the observed ship set with the derivation, the
  rounding rule and the accepted residual recorded in the ledger itself.

- **Publish shape contract hardening** (T-540) — closes the three residuals
  T-533's security review left open in `scripts/mavp-publish-overlay.js` and
  `scripts/publish-shape-contract.json`.
  (1) The loader's fail-closed promise had three holes, all reproduced at exit
  0 with no output and no contract enforced: an empty `min_direct_files`
  object, an explicit floor of `0`, and a duplicate key whose last value is
  `0`. `loadShapeContract()` now refuses a floor below **1** (it previously
  refused only below 0 — a floor of 0 is satisfied by an empty directory, so it
  enforced nothing) and refuses an empty declared set outright. That is not a
  new policy but the ledger's own: its derivation already clamps every floor up
  to a minimum of 1 precisely because a zero floor is a no-op entry. The
  duplicate-key shape is closed by the same threshold with no duplicate-key
  detection added — a surviving duplicate must now carry a real floor, and a
  duplicate line is a visible added line in the ledger diff anyway.
  (2) Three floors are raised, because the 0.6 fraction collapses on small
  buckets: `floor(3 x 0.6) = 1` left a 3-file directory free to lose 2 of its
  3 files, i.e. a line already drawn for free by the pre-existing full-wipe
  rule — and in this project every small directory is its own enforcement
  machinery. Reviewed end-to-end against the real ship set, dropping 2 of 3
  rules files plus 5 of 11 agent specs plus 2 of 3 top-level `.claude` files
  removed **nine enforcement files in one publish at exit 0 with no output**.
  The seeding rule is now the complete
  `max(floor(observed x 0.6), observed <= 4 ? observed - 1 : 0,
  isLocationSemantic(dir) ? observed : 0)` clamped to at least 1, which moves
  exactly three integers (the top-level `.claude` bucket 1→2, `.claude/rules`
  1→3, `.claude/agents` 6→11) and leaves every other floor untouched. The
  complete algorithm — not just its output — is codified in the ledger's
  derivation block, so the armed re-seeding recheck reproduces all three terms
  instead of regressing to a flat fraction. Cost, stated in the ledger: a small
  non-enforcement directory may still shrink by one file and passes at
  equality, while removing any file from a location-semantic enforcement
  directory now requires the one-line ledger edit — which is the sanctioned
  review moment. `.claude/agents` sits at `count == floor == 11`, so the
  equality boundary is exercised by the real ship set on every release.
  (3) A run that loads and passes the contract now prints exactly one
  operator-visible line naming the ledger path and the number of floors
  enforced; a ledger-less run still prints nothing. A release log previously
  read identically whether every floor was enforced or the tier had stood down.
  No change to the base fraction elsewhere, to any other floor, or to any of
  the four-round-reviewed delta tiers.

- **Publish shape contract hardening, round 2** (T-541) — closes four
  confirmed residuals of T-540's own security review in
  `scripts/mavp-publish-overlay.js` and `scripts/publish-shape-contract.json`.
  (1) T-540's below-1 rule only closed a duplicate `min_direct_files` key
  whose LAST value was `0`; a duplicate whose last value was a REAL, nonzero
  floor the tree already satisfied restored the full nine-file enforcement
  evacuation at exit 0 while defeating every other observation channel at once
  (the diff read as an ordinary addition, the parsed key count showed no
  anomaly, and the enforcement signal counted keys rather than strength). The
  premise that "a surviving duplicate must now carry a nonzero floor" is
  disproven and removed: `loadShapeContract()` now slices the raw text of the
  flat `min_direct_files` object (marker to its own matching brace — never the
  whole file, since the derivation block's observed-counts object legitimately
  repeats every key a second time) and refuses whenever quoted-key-colon
  occurrences exceed the parsed key count, naming the repeated key, regardless
  of whether the repeated values differ or are equal.
  (2) The nine-file-removal test's own control asserted the untouched real
  ship set's enforcement-directory count at EQUALITY to its floor and
  hardcoded the expected remaining counts as literals — both of which gate
  ordinary ADDITIONS as well as removals (a twelfth agent spec would have
  reddened the suite). The control now asserts count-at-least-floor, and
  expected remaining counts are derived from live directory counts minus the
  fixed drop while the floor half still comes from the recorded floors map; a
  growth guard per attacked directory protects the reproduction itself from
  being silently diluted by future growth.
  (3) The enforcement signal's count term alone is compensation-defeatable — a
  SUM would be too, for the identical reason (lowering one floor while
  raising another by the same amount leaves the line byte-identical). The
  signal now also carries a digest (12 hex of sha256 over sorted `dir=floor`
  pairs), so two ledgers with the same key count but different floor values
  print different lines.
  (4) The complete seeding algorithm codified in the ledger's derivation block
  was previously verified only textually (regex phrases and floor-value
  literals). A new test (Test 41) recomputes the whole `floor_rule` over the
  RECORDED observed counts — never the live tree, since floors are minimums
  and growth must not redden the suite — using the overlay's own exported
  `isLocationSemantic()` predicate and the ledger's recorded fraction, and
  deep-equals the result against the committed floor map for all 18 keys.

- **Publish shape contract succession gate — round 2 follow-up** (T-541 round
  2) — a second security review found criterion 4 above unclosable AS
  SPECIFIED: Test 41 reads BOTH `derivation.observed_direct_file_counts_at_seeding`
  and `min_direct_files` from the SAME editable ledger it validates, so a
  coherent one-shot forgery of both together (e.g. `docs/assets` observed
  edited from the true 9 down to 3, floor edited from 5 down to
  `floor_rule(3, 0.6)` = 2) passes Test 41 by construction — reproduced end to
  end on the real assemble -> overlay pipeline, draining a directory three
  files below its true committed floor at exit 0 while the ordinary floor
  check (3 >= 2) also passes cleanly. No in-file predicate can ever close
  this: the seeding rule is codified IN the file, so a forger has every input
  the test has. Three alternatives were considered and rejected: recomputing
  from LIVE counts has no discriminator (both the attack and ordinary growth
  record below live); in-file append-only-ness is defeated by one coherent
  rewrite of the whole chain; and strict recorded-equals-live checked on
  every run reddens on ordinary growth, the identical defect criterion 2
  above just fixed. The fix needs an anchor the same commit cannot rewrite:
  the destination CLONE already holds the PREVIOUSLY PUBLISHED ledger — a
  one-step history no attacker commit can retroactively edit. A new
  succession gate (`checkShapeContractSuccession()` in
  `mavp-publish-overlay.js`, read-only planning phase, before any write)
  compares the clone's copy against the one about to be published and, on
  any publish where the seeding record itself changed, enforces three rules:
  DATED (`seeded_on` must strictly advance past the previously published
  date — a record that changed without its date advancing is a falsified
  historical observation), REAL (every re-seeded observed count must equal
  the assembled tree's own actual direct count AT THIS PUBLISH — the one
  moment recorded and live must coincide by definition, which is exactly why
  ordinary growth stays dormant and green), and REACHABLE (every re-seeded
  observed count must be >= the previously published FLOOR for that
  directory, not its previously published observed count, so legitimate
  shrinkage toward a floor followed by an honest re-seed at that floor still
  passes). A publish where the record is untouched never reaches any of the
  three; any floor that moved down or was dropped still prints a loud,
  NON-refusing weakening line naming the directory and both values, since
  `how_to_relax`'s own sanctioned relaxation (lower a floor, leave the record
  alone) must never be blocked by this gate. Test 41 is honestly rescoped in
  the same commit — its code, and Test 40's precomputed digests, are
  unchanged — from "the recompute invariant" to a DRIFT invariant against a
  sloppy re-seed (arithmetic mistake, stale fraction, a forgotten key): it
  cannot catch a coherent forgery, only the new succession gate (Test 42, six
  behavioral cases) can. `shapeContractDigest()` gains a scope comment (no
  code change): its digest covers the parsed floor map only, deliberately not
  the derivation block, because derivation-change visibility is the
  succession gate's job. The ledger's `how_to_relax`, `derivation.maintenance`
  and a new `succession_gate` field are rewritten to name all three rules as
  the re-seed protocol, and state the guarantee actually delivered — per-step
  MONOTONICITY plus MANDATORY VISIBILITY, never "forgery is impossible" —
  alongside three residuals deliberately left open, all closed by diff review
  at the same trust level as deleting the ledger outright: an N-step loud
  ratchet (re-seed 9->5, drain, re-seed 5->3, drain, each step dated and
  reviewable but nothing stops a reviewer rubber-stamping every step);
  remove-then-readd (dropping a floor prints a loud removal line, but
  re-declaring it afresh at the drained count is a brand-new key with no
  prior published floor to compare against); and out-of-band tampering with
  the clone mirror itself (an unparseable previously-published copy refuses,
  naming the mirror, but its own provenance beyond that is unverifiable by
  this gate). The armed re-seeding recheck (due 2026-09-27) must now satisfy
  both Test 41's drift invariant and the succession gate's three rules.

- **Publish shape contract succession gate — round 3, total decision function**
  (T-541 round 3) — a third security review found the round-2 gate's
  ACTIVATION condition lenient: it returned dormant (`return null`) whenever
  the ATTACKER-EDITABLE assembled ledger's derivation was missing or
  partial, before any of the three rules ever ran. Reproduced end to end:
  the round-1 coherent forgery (observed 9->3, floor 5->2 on one directory)
  PLUS deleting `derivation.seeded_on` published at exit 0 with no output at
  all, even though the clone held a full previously-published anchor to
  refuse it against. `checkShapeContractSuccession()` is now fail-closed and
  TOTAL over the assembled side whenever the clone anchor is full: exactly
  three accepted states — the record byte-identical to what the clone last
  published (silent), a valid dated delta-verified re-seed (loud), or the
  ledger deleted from the assembled tree entirely (loud stand-down, the
  sanctioned relaxation made visible rather than silent as round 2 left it)
  — and everything else (absent or partial assembled derivation) refuses
  before any write, naming the three green paths. A second finding: rules 2
  (REAL) and 3 (REACHABLE) iterated every recorded key rather than the
  DELTA, so the ledger's own sanctioned partial re-seed was refused blaming
  an untouched directory whose recorded count had simply drifted from
  ordinary repo growth (measured live: re-seeding `docs/assets` alone,
  refused citing `scripts` recorded below its already-grown live count).
  `computeObservedDelta()` now scopes both rules to the directories whose
  recorded observed count actually changed; a brand-new key gets REAL but
  not REACHABLE (no previously published floor to reach for a key that
  didn't exist before — a documented residual), and a removed key prints a
  loud, non-refusing line instead of participating in either rule. None of
  this reopens the ordinary end-state floor check, which reads live counts,
  never recorded ones, on every publish regardless of the gate's own state.
  Two smaller findings, from the architect: `recordChanged` ignored a bare
  `derivation.seeded_on` rewrite entirely (it compared only the observed
  maps), so a forward bump was silently dormant and a backdate was
  unexamined — `recordChanged` now covers a bare bump too (a forward bump
  with an otherwise-identical record is a valid, loud, empty-delta re-seed;
  a backdate, or an unchanged date with a changed record, refuses via
  DATED). And the clone-with-a-partial-anchor case (e.g. a legacy
  floors-only ledger) receiving a full derivation for the first time used to
  stay silently dormant with no anchor to compare against — it now prints a
  loud, non-refusing RECORD-INTRODUCED line, since a first-time honest
  completion of the ledger should never look identical to nothing having
  happened. DATED's canonical `YYYY-MM-DD` format is now validated, but only
  on the about-to-be-published date and only when DATED is actually
  evaluated (never on a dormant publish); a non-canonical PUBLISHED date
  (pre-round-3 history the clone mirror's own past cannot be edited to fix)
  is never refused on its shape — only the strict-advance comparison is
  skipped for that one publish, loudly, so an honest canonical successor
  re-seed is never wedged forever by a malformed lexicographic predecessor
  (a canonical `"2026-07-27"` sorts lexicographically BELOW a malformed
  `"2026-7-4"`). A new truth-table test (Test 43) enumerates all sixteen
  cells of {no clone file, unparseable clone, partial anchor, full anchor} x
  {no assembled ledger, floors-only, partial derivation, full derivation}
  and pins the verdict for each — the durable guard against this class of
  defect reopening, since a future lenient branch now reddens a specific
  named cell rather than waiting for a review to notice. `enforced_by`,
  `succession_gate`, and `maintenance` in the ledger are rewritten to state
  the three-accepted-states guarantee, the delta scope, and the DATED format
  rule; a fourth residual (genesis / record-introduction) joins the
  pre-existing three (loud ratchet, remove-then-readd, mirror provenance).

- **`--max-move-credit-ratio` flag** for `scripts/mavp-publish-overlay.js`
  (T-532): the whole-run move-credit cap (T-507 round 3, mechanism 2) gets
  its own per-tier stand-down flag, following the exact precedent of
  `--max-delete-ratio`/`--max-dir-delete-ratio` — both flag forms, validated
  0-1 by the existing `parseRatioFlag`, defaulting to the unchanged
  `MOVE_CREDIT_MAX_RATIO` (0.25) constant, and named verbatim in the cap's
  refusal message and its `--allow-mass-delete` suppression NOTE line.
  `MOVE_CREDIT_MIN_COUNT` (the 5-move absolute floor) is deliberately left a
  fixed constant, not flag-governed. Closes a real operational gap the cap's
  own design left open: a legitimate restructure that trips ONLY this tier
  (e.g. splitting a large flat directory into related subdirectories, 49 of
  a 194-file baseline credited as moved — 25.3%, just over the 25.0%
  default) previously had no way through except `--allow-mass-delete`, which
  drops every tier at once, including the full-wipe rule this file's design
  states must never be laundered — pushing an operator toward the blunt
  override for a cap-only refusal is exactly the cries-wolf failure mode
  move credit exists to prevent. Tier independence is proven by a dedicated
  test: `--max-move-credit-ratio 1` stands the cap down and nothing else — a
  fully-wiped small bucket in the same run still refuses via the full-wipe
  rule.

- **`--max-move-credit-ratio` threaded through `scripts/mavp-publish-build.js`**
  (T-536): the one-command publish orchestrator forwards this T-532 overlay
  flag to the overlay step exactly like the three older overlay override
  flags (`--allow-mass-delete`, `--max-delete-ratio`, `--max-dir-delete-ratio`)
  — parsed in both `--flag v` and `--flag=v` forms, forwarded via
  `buildOverlayOverrideArgs()` (now additively exported) when set, nothing
  forwarded when unset. Before this, an operator hitting a cap-only refusal
  through the orchestrator could only unblock it with `--allow-mass-delete`,
  which drops every tier including the full-wipe rule that must never be
  laundered — the exact cries-wolf failure T-532 closed at the overlay level,
  reintroduced one level up. `EDGE_PUSH_ARGS` and `stepPush`'s logged line
  (T-524) are unchanged.

- **Shared concurrency lock for the publish scripts** (T-506) —
  `scripts/mavp-publish-lock.js` (new, Node built-ins only) is now required by
  both `mavp-publish-build.js` and `mavp-publish-release.js` before either
  touches the shared mirror clone directory, closing a real gap: nothing
  before this task stopped two concurrent invocations — on the same clone, by
  the same or different scripts — from interleaving their `clone`/`checkout`/
  `commit`/`push` operations. The lock is a SIBLING directory
  (`<clone-dir>.lock`, derived via `path.resolve()` of the clone-dir argv, so
  a relative and an absolute invocation of the same clone correctly contend)
  acquired with a single non-recursive `fs.mkdirSync` — `{ recursive: true }`
  is forbidden for the acquire, since it would succeed silently against an
  already-locked directory. `mavp-publish-build.js` acquires it right after
  the scan gate passes and immediately before `stepCloneOrPull` (its first
  clone-directed git operation), held through `stepPush` (including
  `--dry-run` runs, which still write into the clone); `mavp-publish-release.js`
  — which had NO exit handler at all before this task, so a crash mid-run
  would have stranded the lock forever — acquires it immediately before its
  preflight fetch, held through the tag push, and gets a new
  `process.on('exit', ...)` handler for the release. Both scripts also gained
  `SIGINT`/`SIGTERM` handlers routing through `process.exit()` so an operator
  interrupt releases the lock too; only an unblockable `SIGKILL` can still
  strand it, and the next run's dead-pid detection recovers automatically from
  that. On contention the recorded holder's pid is liveness-probed: alive
  refuses non-zero naming the holder's pid/age/argv; dead announces a
  stale-lock takeover, removes it, and retries once; anything undecidable
  (corrupt/unreadable metadata, an `EPERM` probing the pid, or a recorded
  hostname that differs from the current host) fails closed, naming the lock
  path and a manual-removal instruction. There is no wall-clock-based
  auto-steal anywhere — a slow but legitimate publish is never stolen out from
  under itself. Neither script's own gate sequence is reordered, and
  `EDGE_PUSH_ARGS`/`stepPush`'s logged command line (T-524) stay byte-unchanged.

- **Publish lock round 2: CAS-guarded takeover, guarded release, canonicalized
  path** (T-506) — security review found a CRITICAL and a HIGH in round 1's
  lock. The dead-pid takeover was a TOCTOU: an unconditional
  `rmSync`+`mkdirSync` on a liveness decision cached before the mutation ran
  let a slow contender delete a lock a faster contender had already correctly
  taken over, reproduced live in 1 of 5 trials with two real OS processes,
  both ending up believing they held the lock exclusively. It is now a
  compare-and-swap: a per-acquisition random token is written into the lock
  metadata, the dead-pid branch exclusively creates a takeover guard file
  inside the stale instance first (`wx`; `EEXIST` fails closed naming the
  guard, `ENOENT` falls through to the ordinary single `mkdirSync` retry), and
  only removes the instance after a guard-protected re-read confirms the
  token (or, for a tokenless pre-fix lock, pid+start) still matches the
  snapshot decided dead — a mismatch aborts with ordinary contention, removing
  only its own guard file. `releaseLock()` is now guarded the same way: it
  removes the lock only when the metadata still names the releasing run's own
  token; a gone directory is a silent no-op, a foreign token or unreadable
  metadata is a refuse-to-remove no-op. Both publish scripts' exit handlers
  were still doing an inline, unconditional `fs.rmSync` on the lock path —
  fixing the module alone would have fixed nothing at the one destruction
  site that actually runs — so both now call the guarded `release()` closure
  instead. Separately, `resolveLockPath()` now canonicalizes: it walks to the
  nearest existing ancestor of the clone-dir path, `realpathSync()`s it, and
  re-appends the non-existing tail, closing the one shape that is genuinely
  vulnerable — the clone-dir argv's own last path component (not merely an
  ancestor of it) being a symlink, where appending `.lock` produces a sibling
  name next to the symlink rather than something reached through it, so two
  spellings differing only in that last component resolve to two physically
  distinct lock directories and never contend under the old uncanonicalized
  `path.resolve()`. An ancestor-only symlink (e.g. macOS's own `/tmp` ->
  `/private/tmp`) was never the vulnerability: the kernel resolves ancestor
  symlink components transparently during the `mkdirSync` syscall itself, so
  two such spellings already collided via EEXIST under the old code, both
  when the clone dir already exists and when it does not yet. A legacy-path
  liveness check additionally covers a lock a pre-fix run left at the old
  uncanonicalized spelling of the same clone-dir argv. **One-time
  upgrade note: do not run a publish across the deploy of this fix** — a
  pre-fix run's lock under a *different* path spelling than a post-fix
  invocation's own argv is invisible to the legacy-path check (it only
  recomputes the legacy path for its own argv spelling); the common
  same-spelling case is fully covered. No wall-clock auto-steal is introduced
  anywhere, and `EDGE_PUSH_ARGS`/`stepPush`'s logged line (T-524) remain
  byte-unchanged.
- **One-command working-build publisher** (`scripts/mavp-publish-build.js`,
  T-501, implementing DR-006's release-train cadence): chains the manual
  six-step publish ritual (`docs/PUBLIC_RELEASE_STRATEGY.md` §2) into a
  single command — assemble → secret-scan → clone-or-pull the mirror →
  checkout `edge` (creating it from the mirror's `main` tip on first run) →
  overlay → commit (neutral identity) → push `edge`. The secret scan is a
  hard abort-before-push gate: any finding, or any earlier step failing,
  aborts before the mirror is even contacted. Supports `--dry-run` (every
  step except the final push) and takes private project names via
  `--private-names`/argv only, never hardcoded. Never tags, never touches
  the mirror's `main`, never creates a GitHub Release — that is
  `scripts/mavp-publish-release.js` (T-502).
- **Stable-release promoter script** (`scripts/mavp-publish-release.js`,
  T-502, implementing DR-006's release-train cadence): fast-forward-promotes
  the mirror's `main` branch to the current `edge` tip, tags
  `v<MAVERICKS_VERSION>` (read from the edge tip, not the local repo),
  derives a multi-section release body from every `CHANGELOG.md` section
  newer than the previous stable tag, and PRINTS (never executes) the exact
  `gh release create` command plus the closing `~/.mavericks` (or
  `MAVERICKS_HOME`) pull step — preserving the human checkpoint. Refuses
  loudly, before any mutation, on: a non-fast-forward promotion (`main` not
  an ancestor of `edge`), an already-existing tag, a dirty or wrong-origin
  clone, a missing `edge`/`main` branch, no CHANGELOG.md section newer than
  the previous stable tag, or a non-numeric `MAVERICKS_VERSION`. Never
  assembles, scans, or publishes a working build itself — that is
  `scripts/mavp-publish-build.js` (T-501); this script only promotes and
  tags an existing `edge` tip.
- **Non-interactive task creation flags** for `--quick-task`
  (`--title`/`--problem`/`--repo`) and `--new-task` (`--title` plus optional
  `--owner`/`--repo`/`--depends-on`/`--requires-ux`/`--criteria`/
  `--verification-type`), plus a hard non-TTY guard: when stdin is not a TTY
  and a required flag is missing, both scripts now refuse before any
  read/write with an explicit error naming the missing flag(s), instead of
  silently registering a task with defaulted/blank fields (or, for
  `--new-task`, silently exiting 0 having written nothing). (T-490)
- **`Hold:` field** (DR-005, T-496): an optional per-task
  `- **Hold:** <what> — <why> (<since>)` field marks a task as deliberately
  held rather than stalled. Parsed by `parseHold()`/`isHoldEmpty()`
  (`mavp-operator-lib.js`), surfaced per active slice in `--agent` output and
  as a "Held tasks" section in `--snapshot`. Grants a scoped downgrade —
  ONLY the `blocked_by_open` advisory (`HOLD_DOWNGRADABLE_CHECKS`, a
  whitelist, not a blacklist of protected checks) and never a FAILURE-severity
  finding, so `merged` × unmerged-blocker stays FAILURE/exit 2 even with a
  `Hold:` present. Structurally cannot downgrade
  `merged_missing_commit_field`, evidence-completeness, mirror/sync-status,
  duplicate-entry detection, `config_check`, or `stale_verified`. Absence of
  `Hold:` is never a finding.

### Changed

- **Publish commit messages are pinned to UTF-8, and the read-back now fails
  closed on ANY difference** (T-539) — two paired changes to
  `scripts/mavp-publish-build.js` that must ship together.

  *The encoding pins.* `buildCommitConfigPins()` additionally pins
  `i18n.commitEncoding=utf-8` on the commit invocation, and a new
  `MESSAGE_READ_CONFIG_PINS` (`-c i18n.logOutputEncoding=utf-8`) is applied to
  every message read that feeds a gate or the read-back comparison: the default
  `--summary`'s HEAD-subject read, the provenance gate's and the range scan's
  per-commit body reads (kept byte-identical to each other), and the read-back
  itself. A legacy `i18n.commitEncoding` is an ordinary operator setting, not
  an attack, and without the pin it made `git` stamp an `encoding <that value>`
  header onto the published commit — echoing operator config into the public
  object and MISLABELLING the message bytes (git does not transcode a `-m`
  value; it only declares an encoding, so every later reader asking for a
  different output encoding re-interprets those bytes). On the read side the
  same config silently turned every message this script scanned or compared
  into non-UTF-8 bytes that Node then decoded as UTF-8. An ASCII message
  round-trips through the mislabel unchanged, so the commit-object header — not
  a string comparison — is what a test has to assert on.

  *The read-back tightening.* `assertCommittedMessageMatchesScanned()` now
  refuses on ANY difference between the composed and recorded message, where it
  previously refused only when the RECORDED text itself tripped the secret scan
  and otherwise WARNED and published. That fail-open shipped a string the run's
  own "Commit-message scan GREEN" certificate never covered, on an exit-0 run
  whose final line still read as success. With the commit invocation pinned
  (hooks-free `core.hooksPath`, `commit.cleanup=verbatim`,
  `i18n.commitEncoding=utf-8`), the read pinned to
  `i18n.logOutputEncoding=utf-8`, `-c` outranking the environment config forms,
  and trailing newlines normalized on both sides, there is no enumerable benign
  cause left for a difference — so a difference now means an unidentified
  rewriting mechanism is live inside the publish pipeline, which is precisely
  when this script must not write to the mirror. The re-scan is kept as
  DIAGNOSTICS only (the abort states whether the recorded text also trips the
  scan) and both branches undo the commit through the existing
  `git reset --soft HEAD~1` machinery and abort non-zero. The mismatch path now
  scans the RAW read-back bytes rather than the normalized string.

  The two halves are deliberately one change: the tightening alone would
  hard-refuse legitimate publishes for the benign encoding reason above, and
  the pins alone would leave the fail-open in place. `EDGE_PUSH_ARGS` and the
  push step's logged command line are byte-unchanged.

- **Close-session version-bump advisory is release-aware** (T-530): before
  `--close-session` advises bumping `scripts/mavp-version.js`, it now checks
  whether the current version is already tagged on the public mirror
  (resolved via `MAVERICKS_HOME`, read exclusively through
  `check-changelog-frozen.js`'s exported `resolveMirrorHome()`/`isGitRepo()`/
  `getMirrorTags()` — never a re-implemented mirror-directed `git` call, per
  T-517's GIT_DIR-precedence lesson). A tagged current version keeps today's
  bump advisory unchanged; an untagged (still-unreleased, still-accumulating)
  current version now prints an informational line instead, with no bump
  advice — bumping it would have orphaned the accumulating release. An
  unresolvable mirror degrades to the pre-T-530 advisory behavior unchanged.

- **`.claude/settings.json` is untracked in the canonical repo** (T-529): the
  Claude Code permission layer continuously appends every approved Bash
  command string to this file's `permissions.allow` array verbatim, so its
  live content is an append-only log of arbitrary operator commands that can
  carry private project names and absolute home paths. It is now removed
  from the git index and added to `.gitignore`; it stays on disk for Claude
  Code and permission-mode resolution to read, it is simply never committed
  again. `scripts/check-publish-manifest.js`'s reset-bucket invariant moves
  accordingly: a reset-bucket key (like this one) may now legitimately be
  untracked, and what the checker instead requires tracked is that key's
  mapped starter (`templates/SETTINGS_TEMPLATE.json`), since the starter —
  not the live file — is what the assembler actually ships. A non-reset
  untracked path is unaffected and still fails as a plain stale entry.

  **One-time migration note for anyone pulling across this change on an
  existing clone of the canonical repo** — the collaborator path was
  verified empirically with a bare remote and two clones, and it splits into
  two distinct cases with two different required actions:
  - **Clean local copy** (no uncommitted edits to the file): `git pull`
    succeeds, but git also deletes the file from the working tree as part
    of applying the untracking — the clone ends up with no settings file on
    disk.
  - **Dirty local copy** (uncommitted edits present — the realistic case,
    since the permission layer appends to this file continuously): `git
    pull` aborts with a local-changes-would-be-overwritten error (exit 1)
    before it applies anything. The operator must stash or discard the
    local changes first; once the pull succeeds afterward, the file is gone
    from disk exactly as in the clean-copy case.

  Recovery is the same after either path: stash or discard any local
  changes, pull, then reseed the file — either copy
  `templates/SETTINGS_TEMPLATE.json` into place at `.claude/settings.json`,
  or run the installer with `--update`, whose `permissions.defaultMode`
  backfill path (the T-319 logic) re-creates the file when it is missing
  and seeds `bypassPermissions` — both are verified behavior, not inferred.

  The public mirror is unaffected by any of this: the publish manifest
  keeps the reset-bucket mapping for this path, and the assembler sources
  every reset destination from its mapped starter read out of a HEAD tree
  extraction, never from the live working-tree file — so adopters cloning
  the mirror see a tracked, sanitized `.claude/settings.json` exactly as
  before, with no deletion event.
- **De-pinned the main-agent/session `fallbackModel` seed to the `opus`
  alias**: both `mavp-install.js` seed sites (fresh install and the
  `--update` only-if-absent backfill) now write `fallbackModel: ["opus"]`
  instead of the version-pinned `claude-opus-4-8`, so the orchestrator's
  safety-net chain tracks the latest Opus generation with no future edit.
  De-versioned the accompanying "Opus 4.8" prose in `README.md`,
  `CLAUDE.md`, `docs/AGENT_SPEC.md`, `docs/core/BOOTSTRAP_GUIDE.md`, and
  `docs/core/ORCHESTRATION_RULES.md` to say "Opus" / "latest Opus" instead
  (the three architect-frontmatter full-id sites are a deliberate,
  separately-tracked exception — see T-483). Migration note: existing
  adopters whose `fallbackModel` chain is still the old seeded default are
  migrated forward to the alias form on their next `--update` — see T-484
  below; any other, operator-customised chain continues to be preserved
  byte-identical since `--update` only backfills a missing key and never
  overwrites an existing one. (T-482)

- **De-pinned the last version-pinned model id from the sub-agent layer**:
  `.claude/agents/architect.md` frontmatter now declares `model: opus`
  instead of the version-pinned `claude-opus-4-8`, closing the exception
  T-482 left open — every `.claude/agents/*.md` frontmatter `model:` value
  is now an unversioned alias (`sonnet` for all ten workers, `opus` for
  architect). `docs/AGENT_SPEC.md` updated in lockstep: the architect
  frontmatter-default sentence and the "Why aliases, not full-ids"
  rationale no longer carry the architect full-id exception — the
  alias-only rule is now unconditional. `scripts/mavp-skill-reflect.js`'s
  optimizer model (a direct Anthropic Messages API call, not an Agent-tool
  spawn, so a full id is required — the Messages API does not accept
  aliases) moved from `claude-opus-4-8` to the current Opus generation
  full id `claude-opus-5`, with an inline comment recording the API
  constraint. (T-483)

- **Migrated adopter `fallbackModel` chains equal to the old seeded
  default** on `mavp-install.js --update`: the `--update` fallback-model
  step now checks, alongside its existing only-if-absent backfill, whether
  an existing chain deep-equals the exact old framework-seeded default
  `["claude-opus-4-8"]` — the installer's own historical fingerprint — and
  if so rewrites it to `["opus"]`, printing an `updated` console line so
  the rewrite is never silent. Any other chain (a different id, a longer
  or reordered chain, or an already-current `["opus"]`) is left byte-
  identical. Closes the migration gap T-482 left open.
  `docs/core/BOOTSTRAP_GUIDE.md`'s "Fallback model safety chain" paragraph
  now documents the fingerprint exception precisely.
  `test-install-wrapper-hook-resync.js` gained coverage for both the
  migration case and the non-migration (multi-element chain containing
  the old id) case. (T-484)

- **`blocked_by_open` gate-tier correction (DR-005)**: a `qa_passed` task
  with an unmerged `Blocked by:` dependency now fires at WARNING severity
  (exit 1 at worst) instead of FAILURE — that state is the gate correctly
  holding a task that finished its side and is waiting on someone else's,
  not a violation. `merged` with an unmerged blocker stays FAILURE (exit
  2) — shipping ahead of an unmet dependency remains the real violation.
  `ready_for_qa` keeps its existing WARNING tier, unchanged. Fixes a field
  report where a deliberately-held dependency chain permanently latched
  the validator at "repair required." (T-487)

- **Broadened the shipped secret-string rule to every ship file, not only
  test fixtures** (`.claude/rules/scripts.md`, T-509): three tasks in one
  wave shipped source where a human read the file and saw nothing wrong,
  yet the assemble+scan gate found a violation — a code comment
  describing the scanner's own detection categories tripped that category
  (T-505); a comment explaining the absolute-path discipline contained the
  matched token, because the scanner matches file text statically, with no
  concept of prose-about-the-rule versus a violation of it (T-502); and a
  private-name test argument sat as a plain literal in a ship-classified
  test file, which would have made that assertion pass for the wrong
  reason (T-513). The rule now names comments, doc prose, and test data as
  in scope alongside fixtures, restates the remedy (describe the pattern,
  never write the literal shape; build a needed token at runtime via
  concatenation so no contiguous literal exists in the file text), and
  states plainly that reading/grepping a file is not the verification
  step — running the assemble+scan gate is. The existing fixture-specific
  guidance is preserved unchanged.

### Fixed

- **The commit-message gate now covers the ahead-range push and the commit
  object itself, not just the string one run composes** (T-523, security
  review round 2 — two HIGH findings, both reproduced end to end against a
  bare mirror). (H1) The gate was per-commit AT CREATION TIME while
  `stepPush()` publishes a RANGE (T-514). Because the provenance trailer
  binds to the commit's TREE, a message-only `git commit --amend` left the
  tree byte-identical and the trailer valid; the next run then found nothing
  staged, so `stepCommit()` returned early, the creation-time gate was never
  invoked at all, and the reworded — never scanned — message was pushed at
  exit 0 with no warning. Not an adversarial route: the script's own
  `--dry-run` flow invites the operator to inspect the local commits, and
  `git commit --amend` pre-fills the existing message including the trailer.
  `stepPush()` now re-scans the FULL message of every commit in the range,
  after the provenance check and before the push invocation, using the same
  `--private-names` list `main()` already threads into `stepCommit()` — so
  the same gate also covers hand-crafted trailers and commits stranded on a
  local `edge` by a version of this script predating the message gate. An
  unreadable message or an unenumerable range refuses the push (fail
  closed). (H2) The string that was SCANNED was not necessarily the string
  the commit object RECORDS: `git` rewrites messages through
  `prepare-commit-msg`, which runs even with `-m`, and `core.hooksPath` from
  the operator's global config applies to the mirror clone — an ordinary
  "append derived metadata to every commit" hook made a run log
  `Commit-message scan GREEN (3 line(s) scanned...)` and then publish a
  five-line message carrying private text. `--no-verify` does NOT close this
  (it skips `pre-commit`/`commit-msg`, not `prepare-commit-msg`). Fixed in
  both halves: the commit invocation is now pinned
  (`core.hooksPath` at a guaranteed-empty directory, `commit.gpgSign=false`
  so a globally configured signing key cannot embed the operator's key UID
  in the public commit object, `commit.cleanup=verbatim` so git's own
  normalization cannot make composition and artifact differ), and the
  message the commit actually records is read back (`git log -1
  --format=%B`) and compared against the scanned string — on any difference
  the recorded text is re-scanned and, on findings, the commit is undone
  (`git reset --soft HEAD~1`, history only: the overlay's staged content
  survives) and the run aborts, so the run's certificate covers the artifact
  rather than the input. Also: the neutral public identity is now pinned
  against the environment — `-c user.name`/`-c user.email` LOSE to
  `GIT_AUTHOR_*`/`GIT_COMMITTER_*`, so the guarantee in
  `docs/PUBLIC_RELEASE_STRATEGY.md` §2 step 5 silently failed wherever those
  six variables are exported; the commit spawn now passes an explicit
  environment that overrides the four NAME/EMAIL variables and deletes the
  two DATE ones. And the message-gate abort no longer prescribes a
  corrective re-run that immediately fails: it states that the clone holds
  the overlay's writes and must be cleaned (or a fresh clone dir used)
  first, instead of leaving an operator to reach for a hard reset inside the
  publish clone. Six new cases in `test-publish-build.js`, each with the
  reviewer's own reproduction and mirror-level ground truth: the
  amend-then-republish sequence; the `prepare-commit-msg` hook fixture with
  a load-bearing proof that it fires when unpinned, under `--no-verify`, and
  through the `GIT_CONFIG_COUNT` environment form of `core.hooksPath`; a
  `git` wrapper on PATH (a rewriting vector no `git -c` pin can reach) that
  exercises the read-back closure; a CLI-level two-line `--summary` whose
  SECOND line carries the planted value — the case a call-site subject-only
  narrowing survived through round 1; the identity scrub under all six
  exported variables; and the `commit.cleanup=verbatim` pin.

- **`computeNextAction()`'s `STATUS_PRIORITY` can no longer silently drift
  out of agreement with `IN_FLIGHT_STATUSES`, and its unknown-in-flight
  fallback is now fail-safe** (T-528): `STATUS_PRIORITY`
  (`scripts/mavp-operator-agent.js`) was a function-local map consulted
  with a `?? 99` default at its in-flight candidate call site. Any status
  present in `IN_FLIGHT_STATUSES` (`scripts/mavp-operator-lib.js`) but
  absent from `STATUS_PRIORITY` therefore ranked at 99 — BELOW `planned`'s
  4 — so `next_action` could route to fresh work while an active task sat
  unaddressed. T-525 added the two entries missing at the time but left
  the hazard open. `STATUS_PRIORITY` is now module-scope and additively
  exported so `scripts/test-status-priority-agreement.js` can assert every
  `IN_FLIGHT_STATUSES` member plus `planned` has an explicit entry,
  catching drift the moment it is introduced; the in-flight candidate call
  site's fallback changes from `99` to `3` (the active-development tier) —
  a candidate reaching that lookup has, by construction, already passed
  the `IN_FLIGHT_STATUSES` filter, so an unrecognised status there is
  still active work, never absent work.

- **Origin field + architect-gate advisory at task registration** (T-531):
  `--apply-decomposition` now stamps `- **Origin:** architect` on every
  BACKLOG task it registers — that path IS the mandatory architect
  decomposition gate. `--new-task` and `--quick-task` stamp
  `- **Origin:** manual` by default and print a whole-line advisory naming
  the architect gate whenever origin resolves to manual; both commands
  accept `--origin architect` to attest the task was actually
  architect-decomposed despite bypassing `--apply-decomposition`, which
  stamps `architect` instead and suppresses the advisory. This is an
  advisory signal by design, not enforcement — absence of `Origin:` on
  pre-existing tasks is never a finding, and no validator check was added;
  the field exists to give `scripts/mavp-skill-reflect.js` and future
  counting surfaces a grep-able trail of gate bypasses. `Origin:` is
  BACKLOG-only and is never mirrored into `TASK_STATUS.md`.
- **`test-operator-demo.js`'s Test 9 no longer flakes against a non-quiescent
  repo**: it compared the ENTIRE repo's `git status --porcelain` output
  before/after the whole test run, so any unrelated change landing during
  that window — a sub-agent committing in a worktree, a cherry-pick
  completing in main, a stray hand-edit — read as a failure even though the
  demo (which only ever writes under `os.tmpdir()`) had done nothing wrong.
  The comparison is now scoped to what the demo could plausibly be
  responsible for: the repo-root state artifacts its child tools mutate
  (`BACKLOG.md`, `TASK_STATUS.md`, `PROCESS_STATE.md`, `PROCESS_STATE.json`,
  `HANDOFF.md`, `EXECUTION_LOG.md`) and any `mavp-demo-*` fixture directory
  that escaped `os.tmpdir()` into the repo tree — it still fails on either of
  those, just not on unrelated repo churn. (T-508)
- **`test-operator-demo.js`'s Test 9 now detects a demo write to an
  already-dirty protected artifact**: the scoped check above still compared
  git porcelain STATUS LINES, not content — a tracked file's porcelain line
  is identical (` M BACKLOG.md`) no matter how many times, or how much, its
  content changes, so a further demo-attributable write to a protected
  artifact that was already dirty before the run (the common mid-session
  case, since `BACKLOG.md`/`TASK_STATUS.md` are edited constantly) left the
  before/after lines byte-identical and slipped through undetected. The six
  protected-artifact paths are now compared by content (a sha256 of each
  file's bytes, with an absent file hashing to `null`), so an already-dirty
  file written again, a newly created protected artifact, or a deleted one
  are all correctly detected; the escaped `mavp-demo-*` fixture-directory
  check is unchanged (still path-based — a directory has no single content
  to hash), and unrelated repo churn still cannot fail the assertion.
  (T-515)
- **`test-operator-demo.js`'s Tests 2/5/13 no longer flake against a
  concurrent invocation of the same suite**: they each diffed a before/after
  `os.tmpdir()` listing filtered to the `mavp-demo-` prefix, but
  `os.tmpdir()` is machine-global — shared between the main checkout and
  every worktree — and every worktree developer sub-agent runs this same
  suite as its own definition-of-done check, so a sibling invocation's own
  demo fixture appearing mid-window read as a leftover fixture and failed
  the assertion. The suite now `mkdtemp`s a private per-run root inside the
  real `os.tmpdir()` (prefixed `mavp-testroot-`, deliberately not
  `mavp-demo-`, so it can't itself become an intruder) and injects it into
  every spawned demo child as `TMPDIR`/`TEMP`/`TMP`, so the child's own
  `os.tmpdir()` — and therefore `buildFixture()`/`assertUnderTmpDir()` inside
  `mavp-operator-demo.js`, unmodified — resolves there instead of to the
  machine-global tmpdir; the suite's own fixture listing now reads from that
  private root instead. The private root is removed at suite end including
  on a failing run. Adopters running parallel CI jobs that share a temp
  directory hit the identical collision. (T-519)
- **`commit_unreachable` is now hub-aware and caps archived-section noise**:
  `extractCommitEntriesFromEvidence()` keeps the parenthesized cross-repo
  annotation from the documented `commit: <hash> (repo-a)` evidence format
  (previously discarded during extraction), and `checkCommitReachable()`
  now skips the local reachability check per-hash when that annotation
  resolves to a known `docs/REPO_MAP.md` id other than the self repo — even
  when the record itself has no `Repo:` field (the common case for
  archived, pre-convention entries). An annotation naming the self repo, or
  matching no known repo-map id, still falls through to the normal local
  check (a genuine footgun still fires — an unrecognized annotation is
  never silently trusted as "elsewhere"). Separately, "Recently completed"
  section unreachable findings above `ARCHIVED_UNREACHABLE_AGGREGATE_THRESHOLD`
  (5) now collapse into a single aggregate info finding naming the count,
  instead of one line per hash — real warnings no longer get drowned by
  historical archive debt. Severity and exit-code behavior are unchanged
  (archived stays info, active stays warning; the aggregate is still info).
  (T-489)
- **`--update` now migrates the pre-T-304 seeded `--validate` PostToolUse
  hook** (commit `ca43986`, superseded by `53adbb5`): adopters bootstrapped
  before T-304 carried a bare `cd <project> && ./scripts/mavp-operator
  --validate 2>&1` hook — no file-path filter, no debounce, exit code
  propagated verbatim, stderr folded into stdout — which reported a failed
  hook with "No stderr output" on every single edit in a repo latched at
  validator exit 2. `isManagedPostToolUseCommand` now recognizes this exact
  historical fingerprint (a fully-anchored regex wildcarding only the `cd
  <path>` segment, so no operator-authored hook that merely mentions
  `--validate` in a different shape can collide) and `--update` replaces it
  with the current hardened managed command; if both the legacy seed and a
  current managed entry are present as separate `PostToolUse` array
  entries, they collapse into a single surviving managed entry instead of
  running side by side. Security review round 2 found the wildcarded `<path>`
  segment was a bare `.+`, which let regex backtracking absorb an operator's
  own chained command placed between `cd <path>` and the fixed tail (e.g.
  `cd X && npm test && ./scripts/mavp-operator --validate 2>&1` falsely
  matched and would have had `npm test` silently destroyed on the next
  `--update`) — the segment is now a path-shaped character class that
  excludes every shell metacharacter that can start a new statement or
  substitution (`&`, `|`, `;`, backtick, `$`, `(`, `)`, `<`, `>`, quotes,
  newline), closing the whole class of compound-command false positives, not
  just the one shape found in review. (T-488)
- **Legacy-hook fingerprint's excluded-character class now also excludes CR,
  U+2028 LINE SEPARATOR, U+2029 PARAGRAPH SEPARATOR, and U+00A0 NBSP**:
  T-488's security review confirmed these four bytes were not exploitable
  (none is a bash metacharacter or default-IFS whitespace, so none can hide
  a second executed command) but left an informational note that the
  surrounding comment claimed the class excluded any control/separator byte
  when it did not. `LEGACY_SEEDED_VALIDATE_HOOK_RE`'s excluded-character
  class and its comment now match; ordinary paths (spaces, tilde, brackets,
  an `=` segment) and the genuine historical seed still match. (T-495)
- **`--snapshot` now names only in-flight tasks as the Active task**:
  `parseActiveTask()` in `mavp-operator-lib.js` previously picked the first
  block in TASK_STATUS.md's "## Active tasks" section unconditionally,
  regardless of status — so a terminal task (`deferred`/`merged`/
  `deprecated`) sitting at the top of that section could be presented as
  the session's current focus. It now selects the first block whose
  status is in the shared `IN_FLIGHT_STATUSES` set (the same set
  `computeNextAction()` in `mavp-operator-agent.js` already used —
  `mavp-operator-agent.js` now imports it from `mavp-operator-lib.js`
  instead of redefining it locally), skipping terminal entries; when no
  in-flight task exists the panel reports "none — no in-flight task"
  instead of naming a terminal one. (T-493)
- **`blocked_by_unresolvable` no longer fires for the standard `Blocked by:`
  no-blockers placeholder**: `checkBlockedBy()` in `mavp-validator.js`
  previously tested the raw field for truthiness before parsing, so the
  em-dash (`—`) or plain-hyphen (`-`) placeholder already accepted by
  `parseBlockedBy()` as "no blockers" fell through to
  `blocked_by_unresolvable` once a task reached a gated status
  (`ready_for_qa`, `qa_passed`, `merged`). Both functions now route the
  emptiness decision through a new shared `isBlockedByEmpty()` helper in
  `mavp-operator-lib.js`, so they cannot disagree on what counts as empty.
  A genuinely non-empty, unparsable value still produces
  `blocked_by_unresolvable` unchanged. `.claude/rules/backlog.md` now
  documents the omit-or-placeholder convention. (T-492)
- **Pre-commit blocked-commit message and `docs/core/BOOTSTRAP_GUIDE.md` now
  print the adopter-correct validator command**: `.claude/hooks/pre-commit`
  (copied verbatim into every adopter project by `mavp-install.js`'s
  `installHook()`) told a blocked committer to run `node
  scripts/mavp-validator.js` — a script that only exists in this
  self-hosting mavericks checkout, not in direct-reference adopter repos,
  so the single most-run remediation command failed for every adopter who
  ever hit a blocked commit. Both the hook's `COMMIT BLOCKED` message and
  the two matching `BOOTSTRAP_GUIDE.md` sites (Step 4 verify-setup block
  and the pre-commit exit-code table) now print `./scripts/mavp-operator
  --validate`, which resolves correctly in both self-hosting and adopter
  repos. Mavericks' own `CLAUDE.md` operational-commands block is
  unchanged — the direct `node scripts/mavp-validator.js` form is still
  correct there. (T-491)
- **Closes the same defect class T-491 opened, in the remaining
  installer-copied sites**: `.claude/agents/developer.md`, `qa.md`, and
  `product-docs.md` (all copied verbatim into every adopter project by
  `mavp-install.js`) still instructed and, in `product-docs.md`'s and
  `developer.md`'s/`qa.md`'s Bash tool allowlists, still pre-authorized the
  self-hosting-only `node scripts/mavp-validator.js` form. All three specs'
  prose and allowlist entries now use `./scripts/mavp-operator --validate`.
  Two further genuinely adopter-facing sites are fixed to match:
  `docs/RETROACTIVE_TASK_PATTERN.md`'s post-registration checklist and
  `docs/SKILL_OPTIMIZATION.md`'s human-review-gate step (both shipped docs
  describing a workflow adopters run in their own repo via the
  `--reflect-skill` / retroactive-task mechanisms). `docs/SKILLS_AUDIT.md`
  is left unchanged — it is an excluded-from-publish, point-in-time
  internal audit memo of mavericks' own agent specs, not adopter-facing.
  (T-494)
- **`insertIntoActiveTasks` now bounds itself to the `## Active tasks`
  section, killing a silent duplicate-skeleton bug**: the helper anchored
  on the following `## Recently completed tasks` landmark instead of
  bounding its own `## Active tasks` section, so in any TASK_STATUS.md with
  an intermediate section between the two (`## Parked — Wave N`, `##
  Deferred tasks`) new entries landed inside that intermediate section
  instead of Active tasks. Because the sync hook's own section-bounded
  reader (`parseTaskStatusActiveIds`) correctly scoped to `## Active
  tasks`, it still saw the task as missing — so every subsequent BACKLOG
  edit created another skeleton entry, and the misplacement
  self-multiplied on its own. Now bounded to the end of `## Active tasks`
  (next `## ` heading), mirroring `insertIntoActiveWave`'s existing
  approach, falling back to before `## Recently completed tasks` then EOF
  when that section is absent. The fix covers all six commands that share
  the helper: `--quick-task`, `--new-task`, `--apply-decomposition`,
  `--quick-merge`, `--rescope-task`, and the sync-status hook — not just
  the hook. (T-485)
- **Deletion-ratio guard in `mavp-publish-overlay.js`**: a security review of
  the new working-build publisher found a chain where an ordinary manifest
  edit (emptying `ship`, or reclassifying tracked paths to `exclude`) can
  produce an empty assembled tree that the overlay then applies against a
  populated public-mirror clone as a mass deletion, with every gate along
  the way reporting success. The overlay now computes, before any copy or
  delete, what fraction of the clone's non-preserved tracked files the
  planned deletion would remove, and refuses (non-zero exit, zero writes)
  when that exceeds a threshold — configurable via `--max-delete-ratio`,
  default 50% — unless the operator passes `--allow-mass-delete`. A
  zero-file (or fully-preserved) clone is treated as vacuously safe rather
  than a division error, so the very first working-build publish (a fresh
  `edge` branch bootstrapped from a bare `main`) is unaffected. Defence in
  depth behind the primary non-empty-assembled-tree assertion landing in
  `mavp-publish-build.js` (T-501) — either fix alone closes the chain; both
  together is the safer posture. (T-504)
- **Per-directory composition guard in `mavp-publish-overlay.js`**: the
  T-504 whole-clone ratio has a blind spot — a manifest edit that drops one
  or more entire subdirectories from the ship set while the overall file
  COUNT stays inflated by other, unrelated tracked paths can clear that
  ratio even though real structural content silently vanished. The overlay
  now additionally checks every directory at any depth (root-level files as
  a pseudo-directory) that holds at least `MIN_DIR_SIZE` (default 5)
  non-preserved baseline files — from the mirror's own fetched `edge` tree,
  no new persisted state — and refuses if that directory's own deletion
  ratio meets or exceeds `DIR_MAX_DELETE_RATIO` (default 0.5), independent
  of the whole-clone ratio. `--allow-mass-delete` overrides all of the
  guards below (and now reports exactly what it suppressed, rather than
  overriding silently); a new `--max-dir-delete-ratio` flag overrides the
  per-directory threshold alone. `mavp-publish-build.js` now passes
  `--allow-mass-delete`, `--max-delete-ratio`, and `--max-dir-delete-ratio`
  through to the overlay step, closing the escape-hatch gap T-504's own
  evidence recorded (a legitimate mass-deletion release previously had no
  path through the orchestrator). The empty-clone bootstrap case (first-ever
  publish) is a documented residual — it skips vacuously since no directory
  reaches `MIN_DIR_SIZE`.

  A security review (round 1) found the `MIN_DIR_SIZE` floor alone exempted
  11 of this project's own 18 real ship-set directories entirely — including
  `.claude/hooks/`, `.claude/rules/`, and `.github/workflows/`, each a
  single-digit file count — so a one-line manifest edit dropping any one of
  them was completely silent, and the per-directory ratio's strict `>`
  let an exact half-deletion pass. Both are closed: every directory,
  regardless of size, that is COMPLETELY emptied is now always a violation;
  every sub-`MIN_DIR_SIZE` directory is additionally folded into one
  aggregate bucket that is itself ratio-checked, so touching many small,
  individually-exempt directories at once is no longer invisible; and the
  ratio comparisons are `>=`, not `>`. The review also demonstrated that
  per-directory ratio-capping alone cannot meaningfully lower the aggregate
  volume ceiling below the whole-clone ratio — several directories, each
  individually within its own budget, previously summed to a 35-50% silent
  deletion. A new check closes this: once more than one directory bucket is
  simultaneously touched, the combined deletion across all of them is held
  to half of `DIR_MAX_DELETE_RATIO`. Move/rename awareness (a deletion
  candidate whose byte-identical content reappears at a different path in
  the assembled tree) keeps all of the above from firing on an ordinary
  reorg — the common, legitimate case this guard must not cry wolf on.
  Correction to this entry's own earlier wording: the guard's contribution
  is now closing these specific, real gaps and providing SHAPE protection
  (no directory, and no aggregate of small or simultaneously-touched
  directories, can be silently drained past its ratio) — it was never, and
  still is not, a meaningfully lower overall volume bound than the T-504
  whole-clone ratio already provides on its own.

  Move credit is the one mechanism that can suppress this guard's deletion
  counts, so it is now constrained on four independent axes, and the
  operator-visible consequence is four distinct checks (not all of them
  refusals in their own right — see the correction below). Two were
  already shipped but went unmentioned in the wording above, and both are
  corrected here too: **a relocation out of `.github/`, `.claude/hooks/`,
  `.claude/rules/` or `.claude/agents/` earns no move credit** (those paths
  only function from where they are, so relocating one is functional
  disablement while the bytes still ship, and credit would launder that as
  an ordinary rename) — the mechanism withholds credit, it does not refuse
  on its own; whether the run is actually refused still depends on whether
  the resulting, uncredited count trips a tier. The true, narrower
  consequence worth keeping: the SMALLEST real buckets under these four
  prefixes (this project's own `.claude/hooks/` and `.github/workflows/`
  are each a lone file today) are single-file, so an uncredited relocation
  of that one file is always a 1-of-1 full wipe — `rawDeleted === total`,
  which the full-wipe rule (never suppressible by move credit) catches at
  any size — and in practice always refuses. A larger bucket under one of
  these same prefixes (`.claude/agents/`, well above `MIN_DIR_SIZE`, is not
  size-exempt at all) behaves like any other uncredited relocation instead:
  refused only when the resulting count actually trips a tier, exactly as
  below. Likewise **a rename performed while moving a file earns no move
  credit** (move credit requires the basename to be preserved) — a plain
  no-credit case with no always-refuses consequence of its own: whether it
  is refused depends, same as an unrelated-tree relocation, on whether the
  resulting uncredited count trips the whole-clone ratio, a per-directory
  ratio, or the full-wipe rule. Two more land now, after a further security review (round 3)
  showed the guard was narrowed but not closed: leaving exactly one file per
  directory bucket, preserving every basename, staying off those four
  prefixes and re-adding every dropped file's bytes under one unrelated
  directory drained ~85% of the ship set with every guard reporting zero
  loss, the secret scan green (identical bytes) and the size floor green
  (identical count). So: **a move is credited only towards a RELATED
  destination** — one sharing the source's non-empty first path segment,
  which covers moving up, down or sideways within one top-level tree.
  Correction to this entry's earlier wording: a relocation into an unrelated
  tree, or a root-level file (licence, readme, package manifest, installer)
  relocated into any subdirectory, earns no credit — it is NOT, on its own,
  a refusal. The mechanism only withholds credit; whether the run is
  actually refused still depends on whether the resulting, uncredited counts
  go on to trip the whole-clone ratio, a per-directory ratio, or the
  full-wipe rule. An uncredited relocation that is otherwise small enough to
  clear every other tier still passes (e.g. relocating 1 of 12 files from
  one directory into an unrelated tree is uncredited and still passes, at
  8.3%); and **a single run may not credit 25% or more of the baseline as
  moved** — this cap is the one condition among the four where credit denial
  and refusal genuinely coincide, since it fires on the credited-move total
  itself — however legitimately each individual credit was earned, since an
  attacker can otherwise stay "related" by relocating every file into an
  attic directory inside its own top-level segment. The cap has
  an absolute floor of 5 credited moves so small legitimate reorgs are not
  ratio-noise victims, and it is deliberately whole-run rather than
  per-bucket: a real reorg can legitimately move 4 of one directory's 7
  files (57%), so no per-bucket move ceiling at or below 50% is viable.
  Both new refusals are suppressible by `--allow-mass-delete` like their
  siblings, and — like them — are computed unconditionally, so the
  suppression NOTE still reports them. A related fix: re-applying the
  move-adjustment to its own output no longer overwrites the raw,
  pre-credit deletion counts, which would have quietly reverted the
  full-wipe rule's immunity to move credit. (T-507; the relatedness-check
  wording above was corrected by T-532, see below)
- **Hardened publish assemble path containment and scanner symlink
  handling**, closing two gaps a security review of T-501 surfaced (in
  files T-501 did not touch): (1) `mavp-publish-assemble.js` resolved
  every `ship`/`reset` manifest entry with a bare `path.join()` and never
  confirmed the result stayed inside its parent — a new `resolveContained()`
  helper now asserts containment via `path.relative()` for both the
  extraction-side source and the output-side destination of every entry,
  refusing (non-zero, no write) on any `".."`-segment escape. (2)
  `mavp-publish-scan.js`'s `walk()` unconditionally skipped every symlink
  (`if (entry.isSymbolicLink()) continue;`), so a ship-classified tracked
  symlink whose target string embedded a private path (an absolute
  home-directory path, or a private repo name) reached the public tree
  completely ungated; `walk()` now records symlinks separately and scans
  their target string (via `readlinkSync`, never dereferenced) through the
  same detection categories used for file content. Both scripts gained
  `module.exports` (guarded by `require.main === module`, mirroring
  `check-publish-manifest.js`'s existing pattern) so the new regression
  tests — `test-publish-assemble-containment.js` and
  `test-publish-scan-symlink.js` — can exercise the primitives directly;
  CLI behavior is unchanged. This matters more now than under the prior
  per-release cadence: DR-006's `edge`-branch working-build publisher
  makes the assemble + secret-scan chain the only barrier between the
  private tree and the public one, several times a day. (T-505)
- **`--agent` no longer latches `PROCESS_STATE_WARNING` by substring-scanning
  `PROCESS_STATE.json`**: the blocker resolution previously set `blocker:
  'PROCESS_STATE_WARNING'` whenever ANY string field in
  `PROCESS_STATE.json` — including narrative prose like `wave_goal`,
  `wave_summary`, or the wave strategy note — contained the literal phrase
  "REPAIR REQUIRED", so a field merely describing the problem could
  false-positive the latch and halt session-start even with a healthy
  validator. `--agent` already runs the validator itself via
  `runValidatorCheck()`; the blocker is now derived from that live result
  instead — `PROCESS_STATE_WARNING` fires iff the validator run returns its
  exit-2 REPAIR REQUIRED condition, otherwise `json.blocker || null` is used
  (the `PROCESS_STATE.md` blockers-list fallback and the `'none'`/`''`
  normalization to `null` are unchanged). Intended consequence: a genuinely
  repair-required repo now halts via `blocker` even when no warning string
  was ever recorded in `PROCESS_STATE.json`. Regression coverage added in
  `scripts/test-agent-blocker-latch.js`. (T-512)
- **`.claude/settings.json` no longer ships verbatim**: the Claude Code
  permission layer appends every approved Bash command string to this
  file's `permissions.allow` array as a session runs, so the live,
  on-disk copy is effectively an append-only log of arbitrary operator
  commands and can accumulate private project names, absolute home-
  directory paths, and scratchpad paths — this actually happened mid-wave
  and briefly tripped the publish scan gate with 6 findings before being
  scrubbed. `scripts/publish-manifest.json` now routes
  `.claude/settings.json` through the `reset` bucket instead of `ship`,
  sourced from a new sanitized starter, `templates/SETTINGS_TEMPLATE.json`
  (`permissions.defaultMode` only, no `allow`/`deny` entries) — so a fresh
  adopter checkout still gets a working settings file, but the assembled
  public tree can never carry whatever has accumulated on disk in this
  repo. A new adversarial regression test,
  `scripts/test-settings-json-reset.js`, plants a settings.json polluted
  with a private-name-shaped `allow` entry and an absolute path and proves
  the assembled tree produces zero `mavp-publish-scan.js` findings — and
  fails if the manifest classification is ever reverted to `ship`. (T-516)
- **`check-changelog-frozen.js` no longer resolves the PRIVATE canonical
  repo's tags inside a git hook**: every mirror-directed git call (`-C
  <mirror> fetch --tags`, `-C <mirror> tag -l`, `-C <mirror> rev-parse
  --is-inside-work-tree`) trusted `-C` to select the target repo, but
  `GIT_DIR` — which git sets in the environment of every process it
  invokes, including hooks — takes precedence over `-C`. Inside the guard's
  only production context (`.claude/hooks/pre-commit`), this meant the tag
  lookup silently read the private repo's own tags instead of the mirror
  clone's whenever `GIT_DIR` was ambient, wrongly freezing sections tagged
  only privately and, more dangerously, failing to freeze a section already
  tagged on the mirror but absent locally. A new `mirrorGitEnv()` helper
  strips `GIT_DIR`/`GIT_WORK_TREE`/`GIT_INDEX_FILE`/
  `GIT_OBJECT_DIRECTORY`/`GIT_ALTERNATE_OBJECT_DIRECTORIES`/`GIT_COMMON_DIR`/
  `GIT_PREFIX` from the child environment of every mirror-directed call, and
  the file's header comment — which wrongly asserted the private repo
  "carries no tags at all" — is corrected. The sibling audit found no other
  guard with the same exposure: `mavp-publish-release.js`'s matching
  `resolveMirrorHome()` only feeds a printed (never executed) suggestion,
  and `mavp-install.js`'s `-C`-based guards run from CI/manual invocations,
  never from a git hook. New regression coverage in
  `scripts/test-check-changelog-frozen.js` proves both directions with
  `GIT_DIR` set the way a hook sets it. (T-517)
- **Unified the private-names parser between the publish build orchestrator
  and the scan gate**: `mavp-publish-build.js`'s mandatory `--private-names`
  flag check and `mavp-publish-scan.js`'s own detection previously carried
  two independent copies of the split/trim/filter logic that decides what
  counts as a valid private name. `parsePrivateNamesList()` now lives once,
  in `mavp-publish-scan.js` (exported alongside the existing
  `resolvePrivateNames()`, which now delegates to it), and
  `mavp-publish-build.js` imports it instead of carrying a duplicate —
  requiring the scanner module has no side effect, since T-505 already
  guarded its `main()` behind a `require.main` check. Behavior is unchanged
  (the mandatory-vs-optional policy difference between the two scripts is
  untouched); a new `scripts/test-publish-shared-parser.js` asserts a single
  definition exists and both call sites agree on every input, including the
  degenerate comma/whitespace forms. (T-511)
- **`parsePrivateNamesList()` now refuses a punctuation-only private-name
  entry instead of silently accepting it**: a name made up entirely of
  non-word characters (three asterisks, a lone dot, a bare hyphen) satisfied
  the mandatory-flag count gate as a well-formed, non-empty list item, but
  could never match the scanner's word-boundary-anchored (`\b...\b`)
  detection regex — so the gate accepted it and detection for that name was
  a silent no-op, with the run still exiting 0/GREEN. The shared parser
  (T-511 made it the single call site for both scripts) now throws when any
  parsed entry contains no word character, and both call sites catch the
  throw and exit non-zero with an explanatory message — a mixed list (one
  valid name plus one punctuation-only entry) now refuses the whole
  invocation rather than silently narrowing what gets scanned for.
  `buildPrivateNameRegexes()` applies the identical predicate
  (`isUsablePrivateName`, newly exported) as defense in depth. Ordinary names
  — letters, digits, hyphens, and this project's real trailing-hyphen prefix
  form (a name ending in `-`, matching a family of repos) — are unaffected.
  `scripts/test-publish-shared-parser.js` gained coverage for the parse-time
  refusal (isolated and mixed), the regex builder's independent agreement,
  and an end-to-end CLI run proving the mixed case never reaches a clean
  exit. (T-510)
- **`mavp-publish-release.js`'s changelog fence parser no longer treats a
  4-or-more-space-indented line as a code-fence delimiter**: CommonMark
  caps a fence delimiter's leading indentation at three spaces, but
  `FENCE_RE` previously accepted any amount of leading whitespace
  (`\s*`), so a pair of deeply-indented fence-looking lines could bracket
  a real `## [x.y.z]` version heading and silently merge that section's
  content upward into the section above it. Tightened to `{0,3}` literal
  spaces (a leading tab is excluded too, matching CommonMark's tab-stop-4
  equivalence). This is a correctness fix, not a confidentiality one: the
  security reviewer's differential fuzz measured this class at 8888 of
  47106 fuzzed documents, all bounded to already-public content in this
  project's newest-first house style. (T-518)
- **`mavp-publish-build.js` no longer strands a working build after a
  `--dry-run`**: `stepPush()` used to gate on whether THIS run's own commit
  step produced a new commit, so a `--dry-run`'s local `edge` commit could
  never be pushed by a later real run against unchanged source — two exit-0
  `Done.` runs with nothing ever published, and no `edge` ref ever appearing
  on the mirror. It now pushes whenever local `edge` is ahead of
  `origin/edge` (or `origin/edge` does not exist yet), regardless of which
  run produced the commit. Every commit the script makes is now stamped
  with a scan-provenance marker (added only after the scan gate has already
  passed in that run) that binds to the exact tree the commit carries (a
  `git write-tree` sha captured right before committing), and before
  pushing, every commit in the ahead range is checked for that marker with
  its tree re-verified against the commit's own `%T` — a commit made by
  hand directly in the clone, or one whose tree was changed after the fact
  via `git commit --amend --no-edit` (which preserves the marker text while
  swapping in unscanned content), refuses the push rather than publishing
  an unverified history. When the run exits without pushing ahead-of-remote
  work, it now warns loudly instead of printing a bare `Done.`; a refusal
  the script itself makes (as opposed to the caller's own `--dry-run`)
  additionally exits non-zero. (T-514)
- **`mavp-publish-release.js`'s `pushMain`/`pushTag` now push with
  `--no-follow-tags` and explicit refspecs**: both previously pushed with
  branch/tag shorthand (`git push origin main`, `git push origin
  <tagName>`), so under `push.followTags=true` (a common global git
  setting) `pushMain`'s push would carry along every annotated tag
  reachable from `main` and missing on the remote — including a stray
  local tag created after the earlier `fetch --tags` step, which would
  reach the mirror completely bypassing the already-exists gate (that gate
  only ever checks `v<version>`). Both pushes now use `--no-follow-tags`
  with an explicit `refs/heads/main:refs/heads/main` /
  `refs/tags/<tag>:refs/tags/<tag>` refspec, removing the DWIM ambiguity
  too. The release tag itself is unaffected — `createTag()` creates it as
  a lightweight tag, so it still travels via the explicit refspec, not via
  tag-following; `--no-follow-tags` only suppresses auto-following OTHER
  annotated tags. The two-push structure and the `mainPushed`/tag-cleanup
  abort machinery (security review round 2, M2) are unchanged — this is
  the same finding class as T-520, in the one script that legitimately
  tags. `scripts/test-publish-release.js` gained a new fixture (Test 21):
  a stray local annotated tag reachable from `main` and missing on the
  mirror, promoted against a local bare mirror with `push.followTags=true`
  set on the clone, asserts the mirror's tag list afterward is exactly
  `v<version>` with the stray tag absent. (T-522)
- **`mavp-publish-build.js`'s `edge` push no longer carries local tags to the
  mirror**: it pushed with `git push -u origin edge`, and `push.followTags`
  (a clone- or machine-level git config, not something this script
  controlled) applies even when a refspec is given on the command line, so
  a clone with that setting turned on and an annotated tag reachable from
  `edge`'s history delivered the tag to the mirror alongside `edge` — a
  channel neither the header's "never tags" invariant nor the secret-scan
  gate covers, since the scanner only ever reads assembled tree files. The
  push is now `git push --no-follow-tags --recurse-submodules=no origin
  refs/heads/edge:refs/heads/edge`: `--no-follow-tags` is the only flag that
  closes `push.followTags`; the fully-qualified refspec makes
  `push.default`/`remote.origin.push`/ref-DWIM inert and makes a
  `remote.origin.mirror=true` clone fail loudly (git refuses combining
  mirror mode with an explicit refspec) instead of silently force-mirroring
  every local ref; `--recurse-submodules=no` pins the last config-driven
  transmit vector; the vestigial `-u`/`--set-upstream` is dropped, since
  nothing in the script reads an upstream. `url.*.pushInsteadOf` (which can
  rewrite the destination URL itself) is an accepted residual outside this
  fix's class. (T-520)
- **`mavp-publish-build.js`'s own tests no longer duplicate its `edge` push
  argv as a hardcoded copy**: T-520's `--no-follow-tags`/fully-qualified
  refspec/`--recurse-submodules=no` fix landed with two tests (`test-publish-
  build.js` Tests 11b/11c) that issued their OWN literal copy of the push
  command instead of observing what `stepPush()` actually runs — a security
  review confirmed both mutants (dropping the fully-qualified refspec,
  dropping `--recurse-submodules=no`) survived, since the tests were
  exercising git directly, not the script. The argv is now a single exported
  constant, `EDGE_PUSH_ARGS`; `stepPush()` spreads it into one `pushArgs`
  array that is both logged (`Running: git ...`) and passed to the actual
  `git push` invocation, so the two can never independently drift. Tests
  observe the script's argv two ways: a `deepStrictEqual` of `EDGE_PUSH_ARGS`
  required from the CLONE fixture the suite already executes (the committed
  copy under test, never the working tree — `git clone` reads committed
  objects, not uncommitted edits) against the expected literal list, and a
  whole-line match of the real run's logged command against that same
  expected list, closing both constant-drift and call-site-drift (e.g. an
  inline argument silently added on top of the spread). Test 11b is
  unchanged — its duplicated PRE-fix command is the deliberate load-bearing
  proof that Test 11a's fixture genuinely exercises the vulnerability class;
  Test 11c now sources its probe argv from the exported constant instead of
  its own hardcoded copy. (T-524)
- **The mirror commit message is no longer an unscanned publication channel**
  in `mavp-publish-build.js`: step 2 scanned the assembled tree, but the
  commit message published alongside it was never scanned by anything. It is
  composed from either the private repo's own HEAD subject line (the default)
  or an operator-supplied `--summary`, so both inputs fed the same published
  field and making `--summary` mandatory would not have closed the channel.
  The FULL composed message — subject, blank separator, and the T-514
  provenance trailer — now goes through the identical category set as the
  tree, including the private-name category built from the run's mandatory
  `--private-names`, and the run aborts loudly with guidance to pass a clean
  `--summary` on any finding. The gate is the statement immediately before the
  `git commit` invocation with nothing in between, so an abort provably
  precedes the commit: nothing is stranded on local `edge` for a later run's
  ahead-range push to pick up, and nothing reaches the mirror. Only the
  already-redacted findings are printed, never the offending message text.
  Implemented on the scanner's existing text-level entry point
  (`scanTextAgainstCategories`, T-505) plus a new exported
  `buildCategories(privateNames)` in `mavp-publish-scan.js` that is now the
  SINGLE definition of the category set, consumed by both the scanner's own
  `main()` and this gate — no duplicated category assembly (the T-511 lesson)
  and no temp file. Commit author identity is deliberately excluded, with the
  rationale recorded in a code comment: it is not derived from private
  content, and this project's own default is a deliberately-published OSS
  contact address the scanner's email category matches and its allow-list
  then has to except. Four new tests in `test-publish-build.js`: a planted
  private name in the source HEAD subject with no `--summary` aborts with the
  tree scan GREEN, the mirror's refs unchanged and local `edge` 0 commits
  ahead; the same fixture with a clean explicit `--summary` publishes and the
  message read back from the mirror carries that summary plus a trailer whose
  stamped tree equals the published commit's own `%T`; a private name in an
  explicit `--summary` aborts too, proving the channel is closed regardless
  of input source; and a unit-level pin that the real provenance trailer
  never trips a category, alongside one that a value on the trailer line IS
  found (so a subject-only scan cannot pass). The release path
  (`mavp-publish-release.js`) was audited and has no equivalent channel: the
  tag is lightweight, the release title is the tag name `v<version>` read
  from the already-scanned `scripts/mavp-version.js`, the body is derived
  from the already-scanned `CHANGELOG.md`, and the `gh release create`
  command is printed, never executed. (T-523)

## [0.38.2] — 2026-07-25

### Added

- **Behind-upstream source guard** in `mavp-install.js`: when the resolved
  framework source (`MAVERICKS_HOME` > `~/.mavericks` > legacy) is a git
  clone that is behind its own upstream, install / `--update` /
  `--hooks-only` now abort (exit 1, before any file write) with the exact
  remediation (`git -C <sourceRoot> pull`) instead of silently syncing a
  stale framework and stamping a stale `mavericks_version`. Uses a
  best-effort `git fetch` (4s timeout) then `rev-list --count
  HEAD..@{upstream}`; `--stale-source-ok` overrides, `--check` warns but
  continues, `--strip` skips. Silent no-op when the source is non-git, has
  no upstream, or the network is unavailable with a clean tracking ref.
  Complements the existing (T-444) stale-source guard — orthogonal
  mechanism. (T-477)

### Changed

- Release runbook (`docs/PUBLIC_RELEASE_STRATEGY.md`) now ends with an
  explicit `git -C ~/.mavericks pull` step so the adopter-facing source
  clone matches each freshly published release; `docs/core/BOOTSTRAP_GUIDE.md`
  documents the new gate and `--stale-source-ok` override. (T-478)

## [0.38.1] — 2026-07-24

### Fixed

- CI: `test-close-session-mode.js` Case 19 was environment-fragile — the
  git fixture relied on the ambient `init.defaultBranch`, so it passed
  locally (default `main`) but failed on CI runners defaulting to
  `master`. Fixtures now force `init.defaultBranch=main` explicitly. No
  production-code change (the `resolveRemoteTrackingRef()` behavior it
  exercises was already correct). (T-476)

### Changed

- Agent-spec consistency polish: read-only `git diff`/`git show` added to
  `security-reviewer`; a standard Escalation section added to
  `exa-researcher`; `technical-writer`'s floating protected bullet merged
  into Rules and its BACKLOG/TASK_STATUS guard given a protected block;
  `developer`'s description reworded to match the mandatory architect
  gate. (T-473)
- `architect` spec gains a Budget-awareness clause (converge and emit the
  decomposition block under budget pressure with a coverage note rather
  than dying silently), applied from a human-approved SKILL_PROPOSALS
  entry. (T-474)
- Worktree integration rule codified framework-wide in
  `docs/core/ORCHESTRATION_RULES.md`: record the on-branch hash produced
  by cherry-pick/merge as `commit:` evidence, never the sub-agent's
  worktree hash (they differ; using the worktree hash trips the validator's
  `commit_unreachable` check). (T-475)

## [0.38.0] — 2026-07-24

### Changed

- Validator internals consolidated (behavior-preserving; output byte-identical):
  a single `getProjectRoot()` helper replaces five copies of the
  `MAVERICKS_PROJECT_ROOT`-or-cwd idiom; `parseArtifacts()` reuses the
  existing `mergeFindings()` instead of a hand-rolled inline duplicate;
  and module/repo registry ID-extraction is deduplicated onto a single
  shared `extractHeadingIds()` + `META_HEADINGS` source in
  `mavp-operator-lib.js` (was four independently-maintained skip-sets).
  (T-460, T-461)
- Validator checks are now driven by a declarative `CHECKS` registry in
  `parseArtifacts()` instead of accreted per-feature `mergeFindings`
  call-sites and a drifted "Check N" comment scheme; each future check is
  a one-entry addition. Execution order and output are unchanged. (T-462)

### Fixed

- Agent-spec hardening from a full architect review of the 11 role specs
  (`docs/AGENT_SPEC_REVIEW.md`): the `developer` git allowlist no longer
  permits a pre-push bypass (`Bash(git -C *)` removed, `git diff`/`git log`
  wildcarded, `git merge --ff-only main` added, PreToolUse hook now blocks
  plain `git push`); `frontend-design` can commit its own work
  (git add/commit/status + npm run, commit-before-exit rule,
  BACKLOG/TASK_STATUS guard, Escalation section); the `qa` output contract
  enumerates all four legal outcomes and drops the "no partial results"
  convergence trap, plus read-only git for commit-evidence checks; and the
  architect-gate policy is reconciled across `ORCHESTRATION_RULES.md` and
  `ROLES.md` to match CLAUDE.md's mandatory-for-all-tasks language.
  (T-464, T-465, T-466, T-467, T-468)

### Added

- `.claude/rules/` added to `product-docs`' writable scope so
  RCA-codification rules-edit routings are executable. (T-469)
- `scripts/test-agent-spec-sync.js` — a mechanical guard asserting every
  `.claude/agents/*.md` frontmatter `model`/`maxTurns` matches
  `docs/AGENT_SPEC.md`, closing the drift class T-459 exposed. (T-470)

## [0.37.0] — 2026-07-24

### Changed

- Close-session deploy column now reflects actual deploy/push state
  instead of collapsing every status into "deployed". Respects
  `deploy_contours`: with contours 0/1 a merged task whose evidence
  commit is not reachable from the remote-tracking ref renders as
  "held / not pushed"; with contours ≥2, `deployed_dev` / `deployed_prod`
  render distinct labels and `merged` renders "not deployed" (fixes the
  fallthrough that previously showed deployed tasks as "not merged").
  Degrades to a status-only label when no remote is configured. (T-454)
- Validator `commit_unreachable` (Check 9) is now two-tier: a merged
  task's evidence hash held on a local branch but not on HEAD emits an
  info-severity "held on a local branch" finding that never affects the
  exit code (the normal state for pre-push / feature-branch workflows),
  while a hash reachable from no local ref preserves the original
  warning/info severities — killing the mass-warning noise floor without
  losing the pasted-worktree-hash footgun catch. (T-455)
- Validator `Blocked by:` resolution (Check 12) gains a hub-backlog
  fallback: when `<repo>/T-NNN` is not found in the target repo, the
  validating repo's own backlog is consulted before emitting
  `blocked_by_unresolvable`, accepted only when the local task's
  `Repo:`/`Repos:` field includes the referenced repo id. Makes the
  gate work for hub-model projects that track cross-repo tasks in one
  backlog; a no-op for single-repo projects. (T-456)
- PostToolUse validator hook stderr policy: full validator output now
  surfaces only on exit 2 (repair required); exit 1 (drifting) stays
  silent at edit time, keeping the "silent means no repair required"
  convention coherent and preventing persistent advisory warnings from
  acting as a de-facto per-edit block. The hook still always exits 0.
  (T-457)
- `security-reviewer` agent re-contracted to converge: one repo per
  invocation (multi-repo briefs report a blocker), a budget-awareness
  rule requiring a report with an explicit Coverage section instead of
  "no partial results", `maxTurns` raised 15 → 25, and an opus-escalation
  note for trust-boundary reviews. A new "Cross-repo security reviews"
  rule in `ORCHESTRATION_RULES.md` decomposes cross-repo reviews into
  per-repo spawns synthesized by the Main Agent. (T-458, T-459)

## [0.36.0] — 2026-07-24

### Added

- Self-install stale-source guard — `mavp-install.js` warns and skips the
  `PROCESS_STATE` version re-stamp when a self-install would stamp a
  version older than an available `~/.mavericks` / `MAVERICKS_HOME`
  source.
- `--set-status` / `--merge-task` evidence flags — `--commit <hash|HEAD>`
  and `--branch <name>` write commit evidence atomically, appending to
  (never clobbering) existing evidence; `HEAD` auto-resolves; a hash
  unreachable from the branch warns without blocking.
- Validator `commit_unreachable` advisory — flags merged-task evidence
  `commit:` hashes not reachable from HEAD, warning severity for Active
  tasks, info severity for Recently-completed.
- Repo-identity header — every mutating ritual command now prints
  `repo: <path> | wave: N | initiative: <...>` as its first line, so a
  wrong-repo run is obvious immediately.
- XS fast lane — `--quick-merge` now enforces XS thresholds (≤2 files,
  ≤10 changed lines, no new tracked files, no sensitive paths;
  binary/unresolvable commits refused) against the cited commit and
  supports batch registration; documented in
  `docs/core/ORCHESTRATION_RULES.md` as the sole sanctioned exception to
  the architect gate.

### Fixed

- `--close-session` wave-complete parity — interactive and
  non-interactive close now reach the same wave-complete decision; both
  announce "Wave N complete — archiving + incrementing" or name the
  tasks keeping the wave open; already-merged tasks auto-archive without
  a re-prompt.

### Changed

- Documented the session-close vs wave-close model in
  `docs/core/TASK_LIFECYCLE.md`.
- Hardened the developer role spec to require explicit per-criterion
  expected-vs-actual MATCH/MISMATCH evidence and a self-check
  distinguishing "passed a check" from "demonstrated the required
  behavior" — from a skill-reflection over real adopter trajectories.

## [0.35.0] — 2026-07-23

### Added

- `--park-wave [N] --reason "..."` and `--unpark-wave <N>` operator commands
  — relocate a wave's task blocks out of (and back into) the Active
  sections of BOTH `BACKLOG.md` and `TASK_STATUS.md`, so parked-wave tasks
  no longer bloat session-start, size budgets, or next-action routing.
  Round-trip restore is byte-identical.
- `--apply-decomposition` now supports multi-repo epics — an optional
  per-task `repo:` field in the decomposition block (rendered as
  `- **Repo:**` / `- **Repos:**`) and a `--repo <name>` batch default;
  `TASK_STATUS` stubs are now built from the shared library builder.
- Validator `duplicate_task_status_entry` check (warning severity) —
  detects a task duplicated across `TASK_STATUS.md` sections and
  duplicate section headings, catching incomplete-archival fallout that
  previous Active-only checks missed.
- `--check-sync` now reports a stale/naive managed `PostToolUse` hook in
  known projects and names `mavp-install.js --update <dir>` as the fix.
- Auto-sync (sync-status) now mirrors a renamed `BACKLOG.md` task heading
  title into `TASK_STATUS.md` (emitting "sync-status: retitled T-NNN"),
  clearing the persistent `title_mismatch` warning that status-only sync
  could never fix.
- `--check-sync` now warns when a `~/.mavericks` checkout's version lags
  the canonical repo, naming both versions and the path.

### Changed

- `artifact_size_budget` Active-section budgets now scale with active
  task count (`max(static default, per-task allowance × count)`), so a
  legitimate large epic wave no longer permanently trips the advisory;
  explicit `artifact_budgets` overrides still win. (info-severity, never
  blocking.)
- Templates (`BACKLOG_TEMPLATE.md`, `TASK_STATUS_TEMPLATE.md`)
  standardized to `- **Owner role:**` to match tooling/validator canon.

### Fixed

- `--close-session` mid-wave merge archival is now symmetric — merged
  tasks are archived out of BOTH `BACKLOG.md` (status set to merged +
  block moved out of Active Wave) and `TASK_STATUS.md`, eliminating the
  `missing_in_task_status` exit-2 and the sync-status
  skeleton-duplication loop. The validator now runs BEFORE
  `PROCESS_STATE` mutations, so an aborted (exit-2) close no longer
  leaves half-mutated state or double-bumps `wave_session` on re-run.
- Hooks now prefer a project's own `scripts/` (when
  `scripts/mavp-validator.js` is present) over the
  `MAVERICKS_HOME` > `~/.mavericks` > legacy resolution chain — a
  self-hosting mavericks checkout no longer runs its quality gates
  against a stale `~/.mavericks` mirror; adopter/direct-reference
  projects (no local validator) are unaffected.
- `--close-session` now creates the session commit on validator exit 0
  or 1 (warnings), skipping only on exit 2 (repair required) with an
  explicit "session commit SKIPPED" message — previously a
  warnings-only validator run silently skipped the commit.

## [0.33.0] — 2026-07-19

### Added

- `--archive-merged` operator command — archive merged task blocks out of
  `BACKLOG.md`'s Active Wave and `TASK_STATUS.md`'s Active tasks mid-wave,
  without waiting for the end-of-session close-out.
- Opt-in session-transcript archive — a `--transcript-archive` installer
  flag (works with fresh install, `--update`, and `--hooks-only`) activates
  a managed `SessionStart` hook that sweeps Claude Code session transcripts
  into a gitignored `.mavp/transcripts/<session-id>.jsonl` before Claude
  Code's ~30-day cleanup removes them. Off by default, local-disk only.
- Retention pruning for the transcript archive — set the
  `MAVP_TRANSCRIPT_RETENTION_DAYS` environment variable to bound the
  archive's growth; the default remains unlimited.
- Decision records gain an optional `Session:` lineage field — an opaque
  Claude Code session id pointing at the deliberation behind a record. The
  record body stays self-sufficient; the pointer is explicitly never
  load-bearing.

### Changed

- The status-sync hook now auto-creates a missing `TASK_STATUS.md` entry
  for any new `BACKLOG.md` Active Wave task, completing the
  BACKLOG→TASK_STATUS mirror automatically (deprecated and superseded
  tasks are skipped).
- Task registration in the state artifacts is documented as a
  Main-Agent-only responsibility, never delegated to sub-agent briefs.

### Fixed

- The status-sync PostToolUse hook is silent on no-ops — it only emits
  output for real errors and actual mutations, restoring the
  "silent means success" hook contract and eliminating alarm fatigue from
  routine no-op runs.

## [0.32.2] — 2026-07-15

### Added

- Cross-repo `Blocked by: <repo>/T-NNN` merge gate — the validator resolves
  the referenced repo through the repo-map registry and blocks (or warns on)
  a merge until the blocker task reaches `merged`, as a cross-repo
  complement to the existing same-repo `Depends on:` field.
- Repo-map registry (`docs/REPO_MAP.md`) — per-project registry of repo id,
  label, path, domain, and deploy metadata, used to resolve cross-repo
  references.
- RCA-to-codification (`docs/core/RCA_CODIFICATION.md`) — every root-cause
  analysis now routes each root cause to exactly one durable fix mechanism
  (rule edit, role-spec proposal, memory entry, armed recheck, or
  mechanical enforcement change), tracked by a follow-up task.
- Decision records (`docs/core/DECISIONS.md`) gain greppable lineage fields
  (`Informed by:` / `Supersedes:` / `Tasks:`) for tracing a decision through
  the tasks and log entries that acted on it.
- Publish-manifest creation-time guard plus a blocking commit-time backstop,
  so new files are classified (ship/exclude) at creation and enforced again
  before commit.
- Session start now renders an `UPDATE_AVAILABLE` notice when a newer
  framework version has been published.

### Changed

- README documents the cross-repo `Blocked by` merge gate and the new
  core-docs entries introduced above.

## [0.29.1 and earlier] — Baseline

A one-time inventory of the capabilities already established before this
changelog began:

- **Task lifecycle and state artifacts** — `BACKLOG.md`, `TASK_STATUS.md`,
  and `PROCESS_STATE.json`/`PROCESS_STATE.md` track every task through a
  defined lifecycle, enforced by a validator gate. See
  [`docs/core/TASK_LIFECYCLE.md`](docs/core/TASK_LIFECYCLE.md).
- **Operator CLI** — `scripts/mavp-operator` provides the dashboard,
  session-start briefs, task registration/status commands, wave close-out,
  and framework install/update/strip operations.
- **Sub-agent role specs** — per-role behavior definitions in
  [`.claude/agents/`](.claude/agents/), with the operating-model rules for
  how roles hand off work in [`docs/core/ROLES.md`](docs/core/ROLES.md).
- **Bootstrap and direct-reference model** — new projects are seeded via
  `mavp-install.js`, and bootstrapped projects reference this installation
  directly rather than vendoring core scripts. See
  [`docs/core/BOOTSTRAP_GUIDE.md`](docs/core/BOOTSTRAP_GUIDE.md).
- **Claude Code hooks** — `SessionStart`, `PostCompact`, and `PostToolUse`
  hooks activated by the installer, covering validator checks and
  doc-sync advisories. See
  [`docs/core/BOOTSTRAP_GUIDE.md`](docs/core/BOOTSTRAP_GUIDE.md) —
  "Claude Code hooks activation".
- **Skill-reflection loop** — mines past task outcomes and proposes bounded
  edits to role specs for human review. See
  [`docs/SKILL_OPTIMIZATION.md`](docs/SKILL_OPTIMIZATION.md).

Tags v0.23.3–v0.29.1 predate this changelog and are not individually
annotated.
