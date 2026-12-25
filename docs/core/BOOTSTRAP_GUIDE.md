# Bootstrap guide

How to set up a new project with Mavericks.

## Step 1 — Run the installer

```bash
node "$HOME/.mavericks/scripts/mavp-install.js" /path/to/your-project
```

This creates:
- `scripts/mavp-operator` — bash wrapper delegating to mavericks; the only file the installer puts in the project's `scripts/`
- `BACKLOG.md`, `TASK_STATUS.md`, `PROCESS_STATE.md` — from templates
- `PROCESS_STATE.json` — machine-readable state

A fresh install into a project that had no `.claude/` directory before this command ran requires restarting the editor before `/session-start` is available — the editor's skill discovery reads `.claude/skills/` at startup, and a directory that did not exist yet is not picked up mid-session. Restart the editor rather than trying to work around it.

**A settings write that fails is reported, counted and exits non-zero (T-1070).** The fresh install writes `.claude/settings.json` and `.claude/settings.local.json`. When one of those writes fails (a directory in the file's place, a path that cannot be created, a read-only tree) the installer prints one `not written` line naming the file, carries on with the rest of the install, and ends with `✗ Mavericks install finished with N settings file write(s) failed` instead of the `Mavericks is installed in this project` line and the next steps, with exit status 1. A run whose writes all succeed prints the same lines as before and exits 0. The same rule holds for `--update` and `--hooks-only` below; `--strip` writes neither file.

### Where the installer looks for mavericks

The generated adopter wrapper (`buildBashWrapper()` in `mavp-install.js`) resolves the mavericks install location in this order (T-736):

1. **Explicit `MAVERICKS_HOME` env var** — always wins if set, unconditionally.
2. **The install-time hint** — the framework directory the wrapper was actually generated from, baked in at install time and used only when it still probes framework-shaped (a `scripts/mavp-validator.js` file exists under it — the same project-local probe idiom the managed hook command templates already use). A wrapper installed from a non-standard framework location now follows its own source, instead of falling through to the two fixed locations below.
3. **`$HOME/.mavericks`** — the canonical default location, used if that directory exists. This is where the public installer (`install.sh`) clones mavericks.
4. **`$HOME/Documents/mavericks`** — legacy fallback, used only if none of the above resolves.

A single terminal existence check runs after this chain, covering all four branches (including the env override): if the resolved path still doesn't exist, the wrapper prints every candidate it tried plus the `MAVERICKS_HOME` remedy to stderr and exits 1 — instead of deferring to node's own module-loader stack trace under `set -euo pipefail`.

The hardened `PostToolUse`/`SessionStart` hook command templates (`buildPostToolUseHookCommand()`, `buildTranscriptArchiveHookCommand()`) still resolve independently via their own project-local-first chain (self-hosting check, then `MAVERICKS_HOME` > `~/.mavericks` > `~/Documents/mavericks`, with no install-time hint and no terminal refusal) — that gap is tracked separately as debt, not covered by this change.

**Maintainer caveat:** a wrapper generated for one project now follows the framework directory it was actually installed from, so a `~/.mavericks` directory present on the same machine no longer silently shadows a different checkout the wrapper was built against — the install-time hint (step 2) resolves before the fixed `~/.mavericks` location (step 3) ever runs. The caveat now only applies when an operator invokes framework scripts directly (not through a generated wrapper) or edits `MAVERICKS_HOME` by hand: with `MAVERICKS_HOME` unset in that direct-invocation shape, `~/.mavericks` (step 3) can still resolve ahead of a `~/Documents/mavericks` framework-developer checkout (step 4). Framework developers should set `MAVERICKS_HOME` explicitly in their shell profile to avoid running against the wrong checkout in that shape.

### Behind-upstream source guard

The resolved framework source above (wherever `mavp-install.js` itself lives — `MAVERICKS_HOME` > `~/.mavericks` > legacy) may itself be a git clone that has fallen behind its own upstream — e.g. a `~/.mavericks` checkout that was never `git pull`ed after a newer release shipped. Installing from a behind-upstream source silently syncs stale framework files and stamps a stale `mavericks_version`, which is exactly the failure mode this guard closes.

Before any file write, the installer does a best-effort `git fetch` (hard 4-second timeout — never hangs) against the source, then checks `git rev-list --count HEAD..@{upstream}`:

- **Confirmed behind (count > 0):** prints a prominent warning naming the exact commit count and the remediation command (`git -C <sourceRoot> pull`), then:
  - **Fresh install, `--update`, `--hooks-only`:** exits 1 before any file is written, unless `--stale-source-ok` is passed to proceed anyway. This behavior is identical in TTY and non-TTY sessions — it is a deterministic gate, not an interactive confirm.
  - **`--check`:** prints the same warning but always continues (read-only reporting mode).
  - **`--strip`:** skips the guard entirely — strip only removes files, it never syncs from the source.
- **Everything else — silent no-op, no warning, no exit-code change:** the source is not a git work tree, has no upstream / is on a detached HEAD, the fetch fails (offline/timeout — falls through to `rev-list` against the last-known tracking ref), or the count comes back `0` or unparseable.

```bash
node "$HOME/.mavericks/scripts/mavp-install.js" /path/to/your-project --stale-source-ok
```

This first install is a one-time human-run command: an agent session opened before Mavericks is installed may lack shell/edit permission entirely, since the permissive default (`bypassPermissions`) is created *by* this install and can't exist before it runs.

### Adopter boundary — never edit the resolved framework source

The framework source resolved above is shared machine-wide: every project that resolves to it runs whatever is in it. From an adopter session, treat that directory as **read-only** — not its docs, not its `.claude/` role specs or rules, not its gate ledger, not its rechecks or any other framework-side state. When adopter work suggests a framework change, accumulate the proposals as notes and route them to the framework repo's own architect gate and task lifecycle, where they get decomposed, reviewed and versioned like any other change.

The rationale that makes this stick: from the adopter's viewpoint a framework edit is both invisible and unbounded. It leaves no diff in the adopter's own git history — so the adopter's review, CI and release notes never see it — while taking effect immediately for every other project on the machine, including ones whose operator never agreed to it. A change with machine-wide blast radius and no local audit trail is exactly the change that belongs in the owning repo.

Mechanical coverage is only partial today, and knowing that is part of honouring the boundary. `guardMutatingRoot()` refuses operator ritual commands when the resolved root is the framework clone rather than a real project — e.g. `--integrate` against a `$HOME/.mavericks` root prints `REFUSED: --integrate refuses to run against a never-a-project repo root.` with `matched discriminator: root resolves to $HOME/.mavericks (the adopter-resolved framework-source clone)`. A plain editor write into that same directory is intercepted by nothing, so this boundary is prose-enforced where it matters most.

## Step 2 — Edit PROCESS_STATE.json

Set the initiative name and confirm wave 1:

```json
{
  "initiative": "Your project description",
  "stage": "execution",
  "wave": 1,
  "next_action": null,
  "blocker": null,
  "stage_owner": "main_agent",
  "last_updated": "YYYY-MM-DD"
}
```

## Step 3 — Add your first tasks

Either edit `BACKLOG.md` and `TASK_STATUS.md` manually, or use the interactive tool:

```bash
cd /path/to/your-project
./scripts/mavp-operator --new-task
```

Fill in `docs/ARCHITECTURE.md` — Overview, Services, Deploy contours (mark the rest DRAFT)

## What gets installed

The installer creates or copies (skipping files that already exist):

| What | Where | Source |
|---|---|---|
| `scripts/mavp-operator` | bash wrapper → delegates to mavericks | generated |
| `BACKLOG.md`, `TASK_STATUS.md`, `PROCESS_STATE.md` | live state artifacts | mavericks templates |
| `PROCESS_STATE.json` | machine-readable state | default |
| `.claude/agents/*.md` | sub-agent definitions (developer, product-docs, technical-writer, qa, ux, frontend-design, …) | copied from mavericks |
| `.claude/skills/*/SKILL.md` | user-invocable skills (session-start, validate, spawn-brief, frontend-design, …) | copied from mavericks |
| `.claude/rules/*.md` | Claude Code rules for this project; framework-owned files are re-copied by `--update`, but `.claude/rules/project-*.md` is **adopter-owned** — install and `--update` never write or delete it (put always-loaded project rules there) | copied from mavericks |
| `docs/ARCHITECTURE.md` | architecture document template (fill in at project start) | copied from mavericks |
| `.claude/settings.local.json` | seeds `effortLevel: "high"`, `alwaysThinkingEnabled: true`, and `fallbackModel: ["opus"]` (default-ceiling reasoning + opus safety net) | generated |
| `.claude/settings.json` | shared, committed project settings — seeds `permissions.defaultMode: "bypassPermissions"` | generated |
| `.vscode/settings.json` | seeds/merges `files.exclude`, `search.exclude`, `files.watcherExclude` entries for `.claude/worktrees` (see "VS Code worktree exclusion" below) | generated/merged |

No framework script is copied into a project — `mavp-operator-lib.js`, `mavp-operator-dashboard.js`, the validator, `--agent` and `--close-session` all run from the mavericks installation via the bash wrapper, so a framework update reaches every command without `--update` (DR-025). A project installed by 0.58.0 or earlier still holds `scripts/mavp-operator-agent.js` and `scripts/mavp-operator-close-session.js`; `--update` removes those two legacy copies, printing one `removed` line per file, and the project commits the deletion. Two exceptions: a `scripts/` directory that is a symbolic link is left alone (one `skipped` line, the copies stay in place), and a copy that cannot be removed is reported as `could not remove  scripts/<file> (<code> — left in place)` while the update continues and exits 0; either way the rewritten wrapper no longer runs the copy. `--check` writes nothing, even when given together with `--update`, `--hooks-only` or `--strip`: it prints a notice naming the ignored mode and runs as a plain `--check`.

**Reasoning defaults** — on a fresh install, `.claude/settings.local.json` is seeded with `effortLevel: "high"` and `alwaysThinkingEnabled: true`. This is a **default ceiling for ordinary work, not a floor for everything** — the Main Agent still varies effort per-invocation via `opts.effort`: mechanical slices (boilerplate, well-understood single-file edits, doc-only formatting) drop to `medium`, while heavy or exceptional slices (complex refactors, novel logic, high blast radius) escalate to `xhigh` or `max`. Valid values for the seeded session default are `low`, `medium`, `high`, and `xhigh`. On `--update`, each key is backfilled only if absent — an existing value (e.g. a project that deliberately set `effortLevel: "medium"`) is preserved and never overwritten. To override the seeded default, set your preferred value in `.claude/settings.local.json` before or after running the installer. For the full per-role/per-slice effort-selection policy, see `docs/AGENT_SPEC.md` — "Effort selection".

**Fallback model safety chain** — on a fresh install, `.claude/settings.local.json` is also seeded with `fallbackModel: ["opus"]`. This is a session-level safety net: if the primary session model becomes unavailable, the session falls back to Opus rather than silently degrading to a weaker model. On `--update`, the key is backfilled only if absent, with one fingerprint exception: if the existing chain deep-equals the exact old framework-seeded default `["claude-opus-4-8"]` — a single-element array with that one pinned id — the installer's own historical fingerprint — it is migrated to the alias form `["opus"]` and the migration is announced on stdout (e.g. `fallbackModel migrated: old seeded default claude-opus-4-8 → opus`). Every other chain (a different id, a longer or reordered chain, or an already-current `["opus"]`) is operator-owned and is preserved byte-identical — never overwritten. This setting is independent of, and not a substitute for, the Fable-only spawn policy for the architect, analyst and exa-researcher sub-agents (fable family only, no fallback model) described in `docs/AGENT_SPEC.md` — that policy governs which model those sub-agents are spawned with, while `fallbackModel` governs what the session itself falls back to if its configured model is unavailable. The seeded value is the unversioned `opus` alias rather than a pinned generation id, so it resolves to the latest Opus generation with no future edit required as new generations ship. Note the extended-context caveat: an alias resolves to the standard-context variant, so a session running an extended-context (`[1m]`) model does not retain the extended window when it falls back via this chain.

**Shared permission-mode default** — on a fresh install, the installer creates a committed `.claude/settings.json` with `permissions.defaultMode: "bypassPermissions"`. This is the intended shipped default — a **requested** one, not a guaranteed-honored one: a project-wide setting (checked into version control, unlike `settings.local.json` which is personal and gitignored) so every contributor starts with the same fully-autonomous baseline instead of hitting a per-tool approval prompt during agent-driven work. Claude Code's settings precedence, as documented at time of writing, is: managed settings > CLI flags > `.claude/settings.local.json` (personal) > `.claude/settings.json` (shared) > `~/.claude/settings.json` (user-global) — under this order, a personal `settings.local.json` should always win over the shared default. **This order is a sourced claim, not a verified guarantee**: a 2026-08 observation found a user-global `dontAsk` deciding sessions for roughly three weeks over the committed `bypassPermissions`, with no local override present — the layer this order ranks weakest won. Nothing in this repo's artifacts explains why; the cause is harness-owned and left unresolved on purpose (see DR-010 in `docs/core/DECISIONS.md`). Do not assume this precedence order holds — verify instead via the session-start brief's `permission_mode` field (`./scripts/mavp-operator --agent`), which reports the mode alongside `permission_mode_source` (`hook_payload` | `persisted_runtime` | `settings_file`) and `permission_mode_verified` (`true` only when a same-session harness channel confirmed it; otherwise the framework is reporting a *declared* setting, not a confirmed one). **Factual note on what `bypassPermissions` means**: unlike `acceptEdits` (which only auto-accepts file edits), `bypassPermissions` suppresses the interactive approval prompt for *every* tool call — file edits, Bash commands (including destructive ones), and network access all proceed without a prompt. The single remaining human checkpoint under this mode is the mandatory pre-push results review enforced by `--close-session` (see the **Mandatory pre-push review** convention in the root `CLAUDE.md`) — there is no other approval gate between an agent's actions and their effect. To opt out, set your own `permissions.defaultMode` (e.g. `"default"`, `"plan"`, `"acceptEdits"`, or `"dontAsk"`) in your own `.claude/settings.local.json`; it overrides the committed value without touching the shared file, since `settings.local.json` should win in the precedence order above — confirm it actually did via the `permission_mode` field rather than assuming the order held. On `--update`, `permissions.defaultMode` is migrated as follows: if an existing `.claude/settings.json` has no `defaultMode` key, it is backfilled with `bypassPermissions`; if the existing value is the legacy `acceptEdits` default, it is migrated to `bypassPermissions` (the installer prints a console line noting the migration); any other value a project has deliberately set (`plan`, `default`, `dontAsk`, or an already-current `bypassPermissions`) is left untouched as the project's opt-out and is never overwritten. Existing projects that predate this feature pick it up automatically the next time `--update` is run. **Untracked in the canonical repo (T-529)** — the canonical mavericks repo itself no longer commits its own `.claude/settings.json` (it is gitignored, still present on disk); if a fresh pull ever leaves it missing, reseed it by copying `templates/SETTINGS_TEMPLATE.json` into place or by re-running the installer with `--update`, which backfills the file via the same `permissions.defaultMode` logic described above.

**Default deny entries for `pkill` and `killall` (T-998)** — the installer also seeds four entries into `permissions.deny` of the committed `.claude/settings.json`: `Bash(pkill)`, `Bash(pkill *)`, `Bash(killall)` and `Bash(killall *)`. Both programs stop processes by matching a name pattern, and a stray trailing option can be read as a second pattern, so a coordinator that types one can stop unrelated applications and running sub-agents; the harness does the shell parsing, so a deny entry refuses the command before it runs. Syntax, as the repo's own permission-rule text shows it (`docs/AGENT_SPEC_REVIEW.md` lists `Bash(git log)` and `Bash(git log *)` as two separate entries): `Bash(cmd *)` matches the command followed by arguments and `Bash(cmd)` matches the bare command, which is why each program has both an entry with arguments and a bare entry — whether the starred form also covers the bare command is not relied on. Deny is evaluated before allow, so an `allow` entry elsewhere does not lift the refusal. **What the entries stop** — the program typed as the command word, also as any one part of a compound command (`cmd1 && pkill ...`, a pipeline, a `;` list) or inside a command substitution, as the harness documents deny matching; the forms `pkill -P <parent-pid>` and `pkill -F <pidfile>` are refused too, because the entry matches any arguments, not only a name pattern. **What they do not stop** — the same program by full path (`/usr/bin/pkill ...`), the program run through `sh -c '...'` or another interpreter, the program run from inside a script file, and `kill` fed from `pgrep` output (`kill $(pgrep ...)`, `pgrep ... | xargs kill`); the entries are a guard against the typed command, not a sandbox. **Who is affected** — only tool calls the harness evaluates (the agent's Bash tool); the operator's own terminal is unaffected. **Skip or remove** — pass `--no-deny-rules` on a fresh install or `--update` to switch the guard off (`--check` with the flag only reports what an update would record; `--hooks-only` never adds the entries and never reads or writes the record), or delete the entries from `permissions.deny` in `.claude/settings.json` by hand. **Switching the guard off is one run with the flag, and it is remembered**: `--update --no-deny-rules` (or the flag on a fresh install) adds no entry and records `pkill-killall-deny` under `installer_optouts` in the project's `PROCESS_STATE.json`, which is committed with the project, so every later `--update`, on any clone, leaves the entries out and prints one line saying the guard is off; `--check` prints the same line. The installer never deletes an entry: the ones already in the file stay until you remove them. `--update --deny-rules` clears the record and adds the missing entries. **A removal by hand alone is not remembered**: with no record, the next `--update` appends the missing entries and names the flag, because the installer cannot tell a deliberate removal from a settings file that never had the entries or lost them. In a project that does not commit `PROCESS_STATE.json` the choice holds per machine. Existing deny entries for other programs, and every other key, keep their value and position; a second `--update` changes no byte and, with the guard on, prints no line for the file; `--check` prints which entries it would add and writes nothing; a settings file that is not valid JSON is left exactly as it is. The same logic runs when `--update` creates a missing `.claude/settings.json`.

When new agents or skills are added to mavericks, re-run the installer in an existing project to pull them in (only missing files are added, existing files are never overwritten). `--update` likewise seeds any missing project-owned artifact (`BACKLOG.md`, `TASK_STATUS.md`, `PROCESS_STATE.md`, `docs/MODULES.md`, `docs/REPO_MAP.md`, `docs/ARCHITECTURE.md`) from its template — if-missing only, an existing file is never read or rewritten, and it is skipped entirely on self-install — and prints one `new  <file> (from template)` line per seeded file plus a `seeded N missing project artifact(s) from templates` summary, so a template added after your install still reaches you.

**Non-interactive installs and `--yes`** — a fresh install normally asks `Create N file(s)...? [Y/n]` at a real interactive TTY. Two ways to skip that prompt: **no TTY** (run from an agent's Bash tool, piped, or in CI) — the installer detects this automatically, auto-proceeds as if answered `Y`, and prints a one-line `Non-interactive session — creating N file(s)...` notice instead of hanging; or **`--yes` / `-y`** — accepts the default answer even at a real TTY, for scripted or runbook installs. This is safe because a fresh install is additive: it only creates files that don't already exist. `--strip` is the opposite — it is destructive, so it does **not** get this treatment: at a non-TTY it prints the deletion manifest, deletes nothing, and exits 1, and `--yes` has no effect on it (strip always requires a real interactive confirmation — see `scripts/mavp-install.js`'s header comment for the full two-stage confirm flow, and the `--strip` line in the root `CLAUDE.md`).

## What `--update` patches and what it never touches

Running `--update` does not rewrite your project. It changes some surfaces completely, tops up others, and leaves the rest alone — so a rule or note you wrote to dodge a framework bug stays in place after the bug is fixed, until you remove it yourself. The table says which surface behaves which way.

| Surface | What `--update` does | What it never does |
|---|---|---|
| **Framework-managed files** — `.claude/agents/*.md`, `.claude/skills/*/SKILL.md`, framework-owned `.claude/rules/*.md`, the `pre-commit`, `pre-push` and `prepare-commit-msg` hooks | Overwrites them from the framework source on every run; any local edit to one of these files is lost, with one exception: the tool grants you declare in `.claude/project-agent-tools.json` are re-applied to the agent specs after the overwrite (see "Project tool grants" below) | Does not keep a local edit; put project-specific rules in an adopter-owned file instead, and declare a tool grant for a shipped role in the grant file instead of editing its `tools:` line |
| **Settings keys** — `effortLevel`, `alwaysThinkingEnabled` and `fallbackModel` in `.claude/settings.local.json`, `permissions.defaultMode` in `.claude/settings.json`, the `.claude/worktrees` entries in `.vscode/settings.json` | Backfills a key only when it is absent, and migrates a value only when it exactly equals a known old framework-seeded default (announced on stdout) | Does not overwrite any other value; a value you set deliberately is your opt-out |
| **Deny entries** — `Bash(pkill)`, `Bash(pkill *)`, `Bash(killall)` and `Bash(killall *)` in `permissions.deny` of `.claude/settings.json` | Appends any of the four that is missing, at the end of the list, and writes nothing when none is missing; the step is skipped for an opted-out project (`--no-deny-rules` records the opt-out in `PROCESS_STATE.json`) with one line saying the guard is off | Does not reorder or rewrite any other key or entry, never overwrites a file that is not valid JSON, never deletes an entry, and adds back an entry you removed by hand when no opt-out is recorded |
| **Context bundle ignore line** — the `.mavp/context/` line in the project's `.gitignore` | Appends the line when it is absent (creating `.gitignore` if there is none) and writes nothing when it is present, on a fresh install and on every `--update`, `--no-hooks` included; when git still tracks files under `.mavp/context`, prints one line with their count and the command `git rm -r --cached .mavp/context` (nothing when none is tracked or the project is not a git work tree); `--check` previews both and writes nothing | Never untracks a file, never rewrites or deletes a stored bundle, never edits any other `.gitignore` line |
| **Project artifacts** — `BACKLOG.md`, `TASK_STATUS.md`, `PROCESS_STATE.md`, `docs/MODULES.md`, `docs/REPO_MAP.md`, `docs/ARCHITECTURE.md` | Seeds a missing one from its template, if-missing only | Does not read or rewrite a file that already exists |
| **Adopter-owned files** — `.claude/rules/project-*.md`, `.claude/agents/project-*.md` (pinned by Test 5 and Test 6 of `scripts/test-install-update-preserves-project-files.js`), `.claude/hooks/pre-commit.local`, `.claude/hooks/prepare-commit-msg.local`, `.claude/project-agent-tools.json`, your code and docs, and every rule, memory line or note you wrote as a stop-gap for a framework problem | Nothing | Never touched, never flagged as stale, and read only for the one `CLAUDE.md` measurement described below and for the tool-grant read described under "Project tool grants" below (the second thing `--update` reads from adopter-owned files); `--migrate` is the only mechanism that points at a stop-gap in them |
| **Harness memory** — the per-project memory directory the Claude Code harness keeps under `~/.claude/projects/<cwd-slug>/memory/` | Nothing | Invisible to `--update`; the framework neither reads nor writes it; `--migrate` looks there on a best-effort basis (see below) |

**The stored context bundle is a regenerated copy.** `--emit-bundle` rebuilds a task's bundle from the current repo map on every call and never reads the stored copy under `.mavp/context/`, so a stored bundle that was committed before the folder was ignored (and so keeps the path your repo map held when it was written, for instance after you moved the project) is harmless and can be dropped from git with the command the update prints; the installer never runs it for you.

`--migrate` is the only mechanism for the last two rows. It is read-only: it lists the stop-gaps you tagged with `mavp-workaround:<alias>-NNN` in the repository and in the harness memory directory, says which ones the installed framework version has fixed, and leaves the editing to you. When an `--update` installs a version that fixes one of your tagged workarounds, the update ends with a line pointing you at it (`workaround retirement: N tagged workaround(s) now fixed in the installed version — run ./scripts/mavp-operator --migrate`). See `docs/core/FEEDBACK_INTAKE.md` for the tag convention and the `--legacy` variant.

**Project-owned roles.** A project that wants a role of its own keeps it as `.claude/agents/project-<name>.md`, and the table's adopter-owned row is what keeps it: `--update` never writes or deletes a file with that prefix, and the framework never ships one (`scripts/test-install-update-preserves-project-files.js` — Test 5 prints `.claude/agents/project-example.md present and byte-identical after --update`, Test 6 prints `framework source ships no .claude/agents/project-* file`). Such a role follows the frontmatter contract in `docs/AGENT_SPEC.md` — "Frontmatter contract", ends its report with the completion token grammar in "Report completion token" there, and carries a "Budget awareness" section (see "Budget awareness" there) when it is report-only. It is on none of the framework's rosters, and it is not an `owner_role` value in an architect decomposition block. Never give a project-owned role file the bare name of a role the framework ships: `--update` copies every shipped spec over a same-named file, so the edit is lost on the next run, and the `project-` prefix is the only name that survives an update. The role's model and effort can be fixed for the project the same way, in a `.claude/rules/project-*.md` file, as described in `docs/AGENT_SPEC.md` — "Project standing model overrides".

**Project tool grants.** A tool you add by hand to a shipped role's `tools:` line is overwritten by the next `--update`, and the update names it as removed; to keep a grant, declare it in `.claude/project-agent-tools.json`, which the installer reads and never writes. The file is a JSON object mapping a shipped role name to an array of tool-entry strings, for example `{"developer": ["Bash(python3 *)"], "qa": ["Bash(python3 *)"]}` for a project whose tests run under pytest. Install, `--update`, `--check` and `--check-sync` all read it. After `--update` overwrites a spec from the framework source it appends each declared entry to that spec's `tools:` line and changes no other byte; an entry already on the framework's line is not duplicated, and a role with no declared entry stays a byte-exact copy of the source. A fresh install applies grants only to the specs it copies, so a default run never modifies a spec that already exists; run `--update` to apply a grant to an installed spec. A self-install (the framework's own source tree) reads no grant file. Each applied entry prints one line, with the entry JSON-quoted: `  grant    developer: "Bash(python3 *)" (applied from .claude/project-agent-tools.json to .claude/agents/developer.md)`. The file is adopter-owned in the same sense as `.claude/rules/project-*.md`: the installer never creates, rewrites or deletes it, and `scripts/test-install-update-project-tool-grants.js` pins it byte-identical after install and after `--update`.

**A grant file the installer cannot trust stops the whole run before anything is written.** An invalid file makes install, `--update` and `--check` exit 1 and leave the tree byte-identical, even for the roles whose entries were fine, and `--check-sync` reports it as drift. Each problem prints one line on stderr prefixed `refused  .claude/project-agent-tools.json: `, and the run ends with `Refusing to proceed: N problem(s) in .claude/project-agent-tools.json. Nothing was written.` Every role key, entry and installed-spec entry a line carries is JSON-quoted and printed as printable ASCII, with any other code unit as a backslash-u escape, so a hostile entry cannot rewrite the line that reports it. The refusal classes:

- **The file itself** — a path that is a symbolic link, FIFO, directory or device (`role - entry -: grant file is not a regular file (a symbolic link, FIFO, directory or device is refused)`; the target's content is never printed); a file that is not valid JSON (the line carries only `invalid JSON (line N column M)`, never any of the file's content); a top level that is not an object; a role value that is not an array of strings.
- **A role key that is not a shipped role** — `role "project-x" entry -: key is not the name of a shipped agent spec`. A `project-` role is never a shipped role, so it takes no grant.
- **An entry the installer will not write into a frontmatter line** — nested parentheses (`role "developer" entry "Bash(a(b))": entry has nested parentheses`), unbalanced parentheses, whitespace outside the parentheses (`Read Write` is refused, not read as two tools), and a line break, which has its own reason. A control or text-direction character is refused too: the C1 range U+0080 to U+009F and the text-direction characters U+202A to U+202E and U+2066 to U+2069 (`role "developer" entry "Bash(a\u202eb)": entry contains a control character`). U+0085 is reported in this class, no longer as a line break. Any other character outside printable ASCII is refused with one fixed reason, `entry contains a character outside printable ASCII`, so an entry is printable ASCII only: U+0020 to U+007E.
- **A tool the role's `deny-tools:` line denies, by its own name or by another name the installer lists with it** — `role "qa" entry "Edit": tool Edit is on this role's deny-tools line in the framework source`. The other names: `Task` and, where `Agent` is denied, `Workflow` and `RunWorkflow` (`role "developer" entry "Task": tool Task stands for Agent, which is on this role's deny-tools line in the framework source`); `MultiEdit` and `NotebookEdit` where `Edit` or `Write` is denied (`role "qa" entry "NotebookEdit": tool NotebookEdit stands for Edit, which is on this role's deny-tools line in the framework source`); `PowerShell`, `Monitor`, `REPL` and `Eval` where `Bash` is denied (`role "ux" entry "PowerShell": tool PowerShell stands for Bash, which is on this role's deny-tools line in the framework source`). The name is matched before any parenthesis, ignoring case, so `Task(developer)` and `task` are refused too. `Edit` and `Write` are each refused only by their own name, because `ui-designer` ships `Write` and denies `Edit`.

**The bound is on tool names, not on what a granted tool can do, and these grants are your own decision.** A `Bash` grant lets a role write files whatever its `deny-tools:` line says about `Edit` and `Write`, so a grant on a role that already holds `Bash` is accepted, as is a bare `Bash` on `qa` (which already ships a `Bash` grant that can write files). An `mcp__` entry is never checked against the `deny-tools:` line, so one that runs commands, such as a workspace bash tool, is outside the bound. A tool that is neither on the `deny-tools:` line nor in the installer's name list is accepted, which includes scheduling and remote-trigger tools and any tool a later harness release adds: the list was drawn from the harness at version 2.1.337, by reading its built-in tool list, its alias map and its shell-tool group. The text inside an entry's parentheses is not searched for tool names, so `Agent(developer, qa)` on `analyst` and `Read(a, Agent, b)` on `developer` are accepted as whole entries, and so is `Bash(echo one, two  three)`; that rests on the harness keeping a parenthesised argument whole when it splits a tools line, as read in that version. `scripts/test-install-update-project-tool-grants.js` pins as accepted: `NotebookEdit` on `developer`, `Write` on `ui-designer` (already on its line, so not duplicated), `Bash(python3 *)`, bare `Bash` and an `mcp__` entry on `qa`, `Workflow` on `analyst` (which denies neither `Agent` nor `Bash`), and `Monitor` and `PowerShell` on `developer` (which holds `Bash`).

**A grant the update removes is reported, never dropped silently.** When `--update` overwrites a spec whose `tools:` line carries an entry that the framework line plus your declared entries do not contain, it prints one line per such entry and still exits 0: `  removed  .claude/agents/developer.md: tool grant "Bash(rm -rf /tmp/x)" is not declared in .claude/project-agent-tools.json (add it there to keep it across --update)`. The line also names an entry the framework itself dropped from its own line between releases, because that entry is undeclared too and the overwrite removes it; to keep it, declare it, and it is kept only if it stays within the role's `deny-tools:` bound above. A run that removes nothing prints no such line, and an entry on the framework line or declared in the file never produces one.

**`--check-sync` compares the spec with your grants applied.** A spec that differs from the framework source only by its declared grants reports no drift. A declared grant missing from the installed spec is drift, with the entry JSON-quoted and the fix named: `.claude/agents/developer.md (declared grant missing from installed spec: "Bash(python3 *)" — run --update)`. Any other difference, an undeclared extra entry on the `tools:` line included, still reports `content differs`. `--check-sync` exits 1 when the grant file has a refused problem, as `--update` would; every other drift keeps exit 0 (see `docs/core/OPERATOR_COMMANDS.md` — `--check-sync`).

**`--strip` and the gitignore boundary are the same as for project rule files.** A grant file that is not committed is lost for good if you run `--strip`: the strip removes `.claude/` wholesale and reads no grant file, and its deletion manifest, printed before any prompt, lists `.claude` as one entry and labels it irrecoverable when the directory contains an untracked or ignored file, which an uncommitted grant file is. The installer's own gitignore entries (the hook debounce file, the single-use handoff file, the transcripts directory) never name the grant file, so it is tracked with the project unless you ignore it yourself; commit it, as you would `.claude/rules/project-*.md`. A clone that lacks it declares no grants, and the next `--update` removes any hand-added entry on a shipped spec, naming each in a `removed` line.

`CLAUDE.md` is never edited by `--update`, in any project. The one thing the update does with it is measure it: on a project (never on the framework's own source tree) that has a `CLAUDE.md`, the update ends by counting the characters of `CLAUDE.md` lines that a framework rule, skill, agent file or command-reference heading you already have loads on demand, and when that count is above 0 it prints exactly one line, `CLAUDE.md duplicates: N chars of CLAUDE.md already load on demand from the framework — run ./scripts/mavp-operator --check-sync`. The line carries a count and names the command only, never a line of your text; it is silent when the count is 0 or when there is no `CLAUDE.md`. `--check-sync` then lists which lines they are, and removing them stays your decision.

The same update then prints one more line, on every run for a project that has a `CLAUDE.md`: `always-loaded context: N chars against a budget of B`. N is the project's always-loaded text, counted in characters from the same single measurement as the line above: `CLAUDE.md`, the files it pulls in with `@` imports, recursively, and the `.claude/rules/` files that carry no `paths:` scope. B is the project's own budget, `artifact_budgets.always_loaded_max_chars` in `PROCESS_STATE.json`, resolved the way the validator resolves it (default 160000), and N and B are both in JavaScript string length (UTF-16 code units, not bytes, so an emoji counts as two). When B is above that framework default the line says so and names the default, so a raised budget stays visible; when N is above B the line ends with an over-budget marker that names `./scripts/mavp-operator --validate`. The line carries numbers and fixed words only, never a line of your text or the name of one of your files, and it is silent when there is no `CLAUDE.md` and on the framework's own source tree. It moves no validator exit code and changes no file. To hold your always-loaded context to a smaller ceiling, lower the budget yourself, for example `"artifact_budgets": { "always_loaded_max_chars": 60000 }` in `PROCESS_STATE.json`; the validator's `context_size_budget` advisory (info severity, never blocking) then measures against it. The two character constants in `scripts/test-context-ceiling.js` guard only the framework repository's own layer 0 and are never applied to your project.

The memory directory path is a best-effort resolution, and the directory belongs to the harness, not to the framework: `--migrate` builds the `<cwd-slug>` by replacing every path separator in the absolute project path with a hyphen, which is how the harness is observed to name it today. If a harness version names it differently, `--migrate` finds no directory and silently scans the repository only — so check the memory directory by hand if you keep workaround notes there.

**Failed settings writes in `--update` (T-1070).** Every step of `--update` that writes `.claude/settings.json` or `.claude/settings.local.json` (the reasoning-defaults and `fallbackModel` backfills, the managed hooks merge, the `permissions.defaultMode` backfill, the deny entries and the worktree base setting) prints one `not written` line naming the file when its read or write fails, for instance with a directory standing in place of the file. The closing line then reads `✗ Update finished with N settings file write(s) failed` instead of `Update complete`, N counts those lines, and the exit status is 1; the rest of the update still runs. A settings file that is not valid JSON is not a failed write: it is left byte-identical, reported by its own `malformed JSON` or `not a valid JSON object` line, and the update exits 0 as before. With `--no-hooks` the malformed `settings.local.json` line, which only the hooks merge printed, is now printed by the backfills instead, once. An update whose writes all succeed is unchanged.

## Step 4 — Verify setup

```bash
./scripts/mavp-operator --version     # should show the installed mavericks version
./scripts/mavp-operator --agent       # should show initiative + tasks
./scripts/mavp-operator --validate    # should be healthy
```

## Step 5 — Run the first cycle

1. Spawn a developer sub-agent with `.claude/agents/developer.md` as context + the task details
2. Review the output
3. Spawn a QA sub-agent with `.claude/agents/qa.md` as context if verification required
4. Accept → `merged`, or reject → `needs_fix`
5. Update artifacts, run `--close-session` at end of session

**Cross-repo slices** — when a developer agent must write to a target project (not mavericks itself), include `work_dir: [absolute path to target repo]` in the sub-agent brief. Without it, worktree isolation creates the worktree inside the mavericks installation.

## Step 6 — Scale

After one healthy cycle, parallelize narrow independent slices. Keep approval-sensitive and runtime-heavy work with the orchestrator.

## Pre-commit hook

The installer automatically sets up a git pre-commit hook that runs the validator before every commit.

**What it does:**

| Validator exit code | Meaning | Commit behaviour |
|---|---|---|
| `0` — healthy | Artifacts in sync | Silent — commit proceeds |
| `1` — drifting | Minor drift detected | Warning printed, commit proceeds |
| `2` — repair required | Artifacts out of sync | **Commit blocked** with message: `COMMIT BLOCKED: artifact repair required. Run: ./scripts/mavp-operator --validate` |
| no verdict | The validator ran without giving one: it threw or could not load (Node then exits `1`, the code for drifting), `node` is not on `PATH` (`127`), it was killed by a signal, it ended with any status other than `0`, `1` or `2`, or it ended with `0`, `1` or `2` but its first stdout line is not exactly `# MavP Validator Report` | **Commit blocked** with message: `COMMIT BLOCKED: the validator did not run (<reason>) — nothing was checked. Run: ./scripts/mavp-operator --validate`, where `<reason>` names the exit status seen. The validator's own output (stdout and stderr) is still printed above it |

A verdict counts only when the exit status is `0`, `1` or `2` **and** the first line of the validator's stdout is the report header; the hook applies the same rule as `classifyValidatorResult()` in `scripts/mavp-operator-lib.js` (T-1046), which is an equivalence under today's validator, not a guarantee. The way out of a no-verdict block is repair: read the validator's own error above the line, fix the cause, and run `./scripts/mavp-operator --validate` until it reports a verdict. `git commit --no-verify` is git's bypass of **every** pre-commit check, not only this one, and using it is a human's decision, never an agent's default (see DR-007 in `docs/core/DECISIONS.md`); the hook does not print it.

The one case that still warns and proceeds is a hook that cannot find a validator file at all (`WARNING: Mavericks validator not found at …`, exit `0`): it has nothing to run, and the fix is `MAVERICKS_HOME`. Because the hook is copied into each project, existing projects receive this behaviour through the installer's `--update` (see "Keeping the hook up to date" below); a project on an older hook keeps the older behaviour until then, and a hook older than a validator that changed the report header line would block every commit until `--update`.

**How it works:**

The hook lives at `.claude/hooks/pre-commit`. The installer runs:

```bash
git config core.hooksPath .claude/hooks/
```

This points git to the `.claude/hooks/` directory for all hooks in this repo.

**How to disable it** (temporarily or permanently):

```bash
git config --unset core.hooksPath
```

To re-enable:

```bash
git config core.hooksPath .claude/hooks/
```

**Keeping the hook up to date:**

```bash
node "$HOME/.mavericks/scripts/mavp-install.js" --update /path/to/your-project
```

This re-copies the `pre-commit`, `pre-push` and `prepare-commit-msg` hooks in `.claude/hooks/` from the mavericks source along with agents, skills, and rules. It also seeds any missing project-owned artifact (e.g. `docs/MODULES.md`) from its template without ever overwriting an existing file, and says so (`seeded N missing project artifact(s) from templates`).

### Project checks (`pre-commit.local`)

`.claude/hooks/pre-commit` is framework-owned and is overwritten by every `--update`, so do not edit it to add a project-specific check. Put that check in `.claude/hooks/pre-commit.local` instead — an optional, **adopter-owned** file that the shipped hook runs after all its own checks:

| `pre-commit.local` state | Hook behaviour |
|---|---|
| absent | No output, no change in behaviour |
| present, executable, exits `0` | Commit proceeds |
| present, executable, exits non-zero | Commit **blocked** — prints `COMMIT BLOCKED: project pre-commit.local failed (see message above)` and exits `1` |
| present, not executable | One-line warning naming `chmod +x`; the file is not run and the commit proceeds |

The file runs from the repository root, so use repo-relative paths in it. It is not a git hook name, so git never runs it on its own — only the stanza in `pre-commit` invokes it (disabling `core.hooksPath` therefore disables it too). Install and `--update` never write or delete `.claude/hooks/pre-commit.local`, nor any `.claude/rules/project-*.md` file (both facts are covered by `scripts/test-install-update-preserves-project-files.js`). **Accepted boundary:** `--strip` removes `.claude/` wholesale, so it deletes these files too; they appear in its deletion manifest, which is printed before any prompt.

**Declaring the project's verification commands.** A project declares the commands that verify its work as a list in an adopter-owned `.claude/rules/project-*.md` file, one command per line, and a brief copies that whole list into its `Verification commands:` line (see `docs/AGENT_SPEC.md` — "Sub-agent brief template"). The list names one command for every package or app that has its own configuration: for example, a typecheck run from the repository root, plus a second typecheck run inside an app directory that carries its own `tsconfig.json`, because the root command does not reach that app. A command that needs a running service is declared with that service's exact identity (for a database server, its image or version and its extensions), and a command may carry a time limit; a run in another environment says nothing about the declared one. `.claude/hooks/pre-commit.local` may run the same commands to make them blocking at commit time. The framework neither reads nor executes the list: the brief carries it to the developer and the Main Agent runs it before booking `merged`.

**Declaring the project's worktree setup commands.** A developer works in a fresh linked worktree that holds the tracked files and nothing else, so a verification command that needs installed dependencies or other untracked files cannot run there until they exist. A project lists, in the same adopter-owned `.claude/rules/project-*.md` file, the commands that make a fresh worktree able to run every verification command in its list, one command per line. Two examples only: an install step, or a copy-on-write copy of the dependency directory from the primary checkout; the project chooses its own. A brief for a worktree developer copies the whole list into its `Worktree setup:` line, placed directly after `Verification commands:` (see `docs/AGENT_SPEC.md` — "Sub-agent brief template"), and the developer runs it before the first verification command. A project that declares no list omits the line. The framework neither reads nor executes the list, exactly as it does not for the verification commands.

The third hook, `.claude/hooks/prepare-commit-msg` (see "Prepare-commit-msg hook" below), has the same chain file: an optional, adopter-owned, executable `.claude/hooks/prepare-commit-msg.local`, run after the framework hook's own check with the same arguments, and a non-zero exit from it is propagated. Install and `--update` never write or delete it. An existing `.claude/hooks/prepare-commit-msg` that is not the framework's — no framework marker line, a symbolic link or other non-regular file, or a file the installer cannot read — is left untouched and the installer prints one `kept` notice line, so the framework guard is not installed in that project until the file is moved aside; move your own check into `prepare-commit-msg.local` and re-run `--update`.

**Using `--check-archive` here (pre-commit and CI):** `./scripts/mavp-operator --check-archive --staged` needs only `HEAD` and the index, so it works in a shallow clone and is suitable for `pre-commit.local`. `--check-archive --range A..B` walks history and exits `2` on a shallow clone by design (a grafted parent would make it report a false pass), so a CI job that runs it must fetch full history (`actions/checkout` with `fetch-depth: 0`, or an equivalent `git fetch --unshallow`). In an adopter repository the files `--update` rewrites (the framework-managed `.claude/agents`, `.claude/skills` and `.claude/rules` files, hooks and wrapper) are skipped from the nothing-lost perimeter, and one summary line names them; your own `.claude/rules/project-*.md`, `.claude/hooks/pre-commit.local`, `.claude/hooks/prepare-commit-msg.local`, `.claude/settings.json` and the template-seeded `docs/MODULES.md` stay judged. **Accepted boundary:** a hand-edit in an adopter repository that removes a line from a framework-managed rule is unjudged, because the next `--update` overwrites that file anyway; put project rules in `.claude/rules/project-*.md`. **Keyed rewrites count as amended:** a removed bullet that begins with a bold lead, or a table row, is amended in place when the same file still holds exactly one line with that same bold lead (or first cell), that line is new in the commit, and the lead was unique before it too, even when the rest of the line was replaced; the summary counts these on a `keyed-amendments` line inside `amended-in-place`, and a rewrite that lands in a different file, or under a repeated lead such as several `**Note:**` bullets, is still reported missing. **Duplicate lines are counted, not just looked up:** a removed line counts as still present in your docs only while the number of copies across the perimeter has not dropped (so deleting one of several identical lines with nothing archived is reported missing, and moving a line leaves the count unchanged), except that lines made only of punctuation such as `---` keep plain does-it-still-exist matching because structural separators are not content.

## Pre-push hook

Installed the same way as the pre-commit hook above (same `.claude/hooks/` directory, same `core.hooksPath` wiring — `git config core.hooksPath` confirms it is active), `.claude/hooks/pre-push` runs two independent gates before every `git push`, each with its own escape hatch; setting one hatch never silently disables the other:

1. **Worktree refusal (T-753)** — refuses a push issued from a linked git worktree (pushes belong to the Main Agent, from the primary checkout, after integrating a sub-agent's commits by cherry-pick/merge, never straight from the worktree that produced them). Escape hatch: `MAVP_ALLOW_WORKTREE_PUSH=1` — for a bare-primary layout where every checkout on the machine is a linked worktree and no single "primary" exists to push from. This gate applies wherever the hook is installed; it is not canonical-only.
2. **Full-suite receipt gate (T-763)** — refuses a push whose HEAD has no current full-suite receipt; see `docs/core/ORCHESTRATION_RULES.md` — "Test-execution scope (worktree developers)" for what the receipt is and how staleness is judged. Escape hatch: `MAVP_SKIP_SUITE_RECEIPT=1` — for a push that genuinely cannot wait on a suite run. **This gate is inert outside the canonical repo**: it checks for `scripts/mavp-suite-receipt.js` and does nothing when the file is absent, which is the case in every adopter project (the installer never ships that checker script to a bootstrapped project); in the public mirror — which does carry the checker but is not the canonical repo — it prints a SKIP line and exits 0 rather than enforcing. **Accepted boundary:** the gate judges the checkout's HEAD, not the ref actually being pushed, so `git push origin other-branch:main` is checked against the wrong commit — accepted rather than guarded, since this repo's push convention is always HEAD → main.

## Prepare-commit-msg hook

Installed the same way as the two hooks above (same `.claude/hooks/` directory, same `core.hooksPath` wiring), `.claude/hooks/prepare-commit-msg` (T-971, T-986; DR-026 in `docs/core/DECISIONS.md`) is a plain-shell hook that guards the integration boundary. It refuses only when every one of these holds: the checkout is the primary one, a cherry-pick is in progress, no rebase is in progress, the picked commit is contained in a linked worktree's HEAD and in no branch outside the linked worktrees, no remote-tracking branch and no tag, and the message carries no whole-line origin record. It then prints `PICK REFUSED:`, leaves the pick in progress and names the recovery: `git cherry-pick --abort`, then `./scripts/mavp-operator --integrate` or `git cherry-pick -x`. Every other commit passes untouched.

Three bypasses are accepted residuals: a hand-typed pick with the record flag, a no-commit pick followed by a commit, and a raw `git merge`. Two limits are stated: a commit whose only other holders are branches checked out in linked worktrees is treated as linked-worktree work, and linked worktree paths are assumed to contain no newline. The project's own check goes in `.claude/hooks/prepare-commit-msg.local` (see "Project checks" above).

## Close-session commit contract

`--close-session` (`scripts/mavp-operator-close-session.js`, both interactive and non-interactive modes) creates a session commit — `chore: close session <date>` — as part of every close-session run, gated only by the validator's exit code:

| Validator exit code | Meaning | Session commit behaviour |
|---|---|---|
| `0` — healthy | Artifacts in sync | Commit proceeds |
| `1` — drifting | Minor drift / warnings only | Commit still proceeds |
| `2` — repair required | Artifacts out of sync | **Commit skipped** — prints `session commit SKIPPED — validator exit 2 (repair required); commit manually after repair` |
| no verdict (validator did not run) | It threw, could not be started, was killed, or printed no report header | **Commit skipped** — prints `session commit SKIPPED — the validator did not run, so nothing was checked; run ./scripts/mavp-operator --validate, then commit manually or re-run --close-session` |

This mirrors the pre-commit hook's own gate (exit 2 and a run with no verdict both block, exit 0 and exit 1 do not), so the two mechanisms never disagree about what counts as "safe to commit."

**Staging scope.** The commit stages tracked files only, via `git add -u` — it never runs `git add -A` or `git add .`. Any newly-created untracked file is left out of the session commit; if you created new files this session, stage and commit them yourself (or verify they were staged by an earlier, more targeted `git add` during the task itself). This is deliberate: `--close-session` is an end-of-session ritual over already-tracked state artifacts and code, not a catch-all for stray untracked files.

If the commit is skipped (exit 2 or no verdict), fix the reported artifact drift, re-run `--close-session` (or commit manually), then proceed to the session-close push once the session commit exists. `--close-session` never advances the wave, so its commit never changes the wave counter.

**Wave close is its own commit.** Advancing the wave is a separate, operator-confirmed act: `--close-wave` creates a second commit — `chore: close wave N`, staged the same way via `git add -u` — whose message carries the trailers `Operator-Confirmed:` (the operator's statement, or `typed at terminal`) and `Wave-Goal:`, so the confirmation is recorded in git history. It refuses before writing anything when the validator exits 2. Adopters get the command and its sibling `--set-wave-goal` through the generated `scripts/mavp-operator` wrapper: `node scripts/mavp-install.js --update` refreshes an existing project's wrapper with `--close-wave`, and until it is run the older wrapper cannot route either flag.

## Claude Code hooks activation

Separate from the git pre-commit hook above, mavericks manages four Claude Code hooks in `.claude/settings.local.json`: `SessionStart`, `PostCompact`, `PostToolUse` (the hardened validator hook, composed with the doc-sync and manifest-guard fragments), and `PreToolUse` (the shared-checkout guard, one entry with matcher `Bash` and the `: mavp-shared-checkout-guard-hook;` sentinel; see "Shared-checkout guard" below).

**Stderr policy (T-457).** The `PostToolUse` validator hook always exits 0 — it never blocks the Edit/Write tool call. Full validator output is printed to stderr ONLY when the validator itself exits 2 (repair required); when the validator exits 1 (drifting), the hook stays silent at edit time — that advisory is already surfaced by `--agent`, `--snapshot`, `--close-session`, and the pre-commit hook, so it does not need per-edit stderr noise. Silence at edit time therefore means "no repair required" (validator exit 0 or 1), not merely "healthy."

**Default-on activation.** Both a fresh install and `--update` activate all four hooks automatically — no manual JSON editing or template copying required:
- **Fresh install** seeds `.claude/settings.local.json` from scratch with all four hooks already wired in (see "What gets installed" above).
- **`--update`** merges hooks into an existing `.claude/settings.local.json` idempotently (`mergeManagedHooks()` in `scripts/mavp-install.js`): it replaces the command of the installer-managed `PostToolUse` entry with the freshly composed one — picking up new fragments (e.g. doc-sync, manifest-guard) and any validator-filename migrations — appends that entry if none is found, rewrites the installer-shaped `SessionStart`/`PostCompact` entries (see "Moved project folder" below) and adds them when absent, and adds, refreshes or collapses to exactly one the sentinel-identified `PreToolUse` guard entry.

**Absolute project path, single-quoted (T-1072).** Every managed hook command carries the project's absolute path, written when the installer runs: the `PostToolUse` validator hook, the `SessionStart` and `PostCompact` commands (`cd <project> && ./scripts/mavp-operator --agent`), the shared-checkout guard, and the opt-in transcript-archive and turn-notice hooks. The path is one single-quoted shell word, so a folder name holding a space, a quote, a backtick or `$(...)` reaches the hook as literal text and nothing in it runs.

**Moved project folder.** Because the path is fixed at install time, a moved project keeps running its hooks against the old folder, and when that folder still exists the session brief comes from there. After moving a project, run `--hooks-only` (or `--update`) against the new location: it rewrites every managed entry to the new path and prints one `updated` line per rewritten entry; `--check` previews the same lines without writing. The entries rewritten are the `PostToolUse` validator hook, the transcript-archive and turn-notice hooks and the shared-checkout guard (each recognised by its own identity signal), and a `SessionStart` or `PostCompact` entry only when its command is exactly the installer's own form, current or the older unquoted one, for any path, so an entry naming a previous folder is rewritten to the current one. Several such entries in one event are collapsed to one. An entry that holds `mavp-operator --agent` in any other shape (an extra flag, a chained step, a relative or double-quoted path) and every operator-authored entry stay byte-identical; when such an entry is present and no installer-shaped one is, nothing is added.

**Managed-entry identity and ownership.** The installer recognizes "its" `PostToolUse` entry by matching the command against known identity signals (current/legacy validator filename, the debounce token, or an explicit sentinel prefix every composed command carries). Any hook entry that does **not** match — for example, a custom Bash-matcher entry an operator wrote by hand — is left byte-identical, in its original position, on every `--update`. **Rule of thumb: never hand-edit the installer-managed `PostToolUse` entry** — its `command` is overwritten on the next `--update`. If you need additional behavior, add it as a **separate** `PostToolUse` hook entry; the installer only ever touches the one entry it recognizes as its own.

**Legacy `--validate` seed migration (T-488).** Projects bootstrapped before T-304 (commit `ca43986`) carry a naive PostToolUse hook the installer itself seeded at the time: a bare `cd <project> && ./scripts/mavp-operator --validate 2>&1`, with no file-path filter (fires on every Edit/Write of any file), no debounce, and no exit-code normalization — the validator's own exit code becomes the hook's exit code, and `2>&1` folds stderr into stdout. On a repo latched at validator exit 2, that combination reports a failed hook with "No stderr output" on literally every single edit. `isManagedPostToolUseCommand` now recognizes this exact historical fingerprint (matched by a fully-anchored regex that wildcards only the `cd <path>` segment — every other byte must match exactly) and `--update`/`--hooks-only` replace it with the current hardened managed command, same as any other managed-entry refresh. If a project happens to carry BOTH the legacy seed and a current managed entry as two separate `PostToolUse` array entries, `--update` collapses them into the single surviving managed entry rather than leaving both. The managed-entry ownership rule above is unchanged by this migration: an operator-authored hook that merely mentions `--validate` in a different shape (extra flags, different redirect, extra piping/commands) does not match the fingerprint and survives byte-identical. **The wildcarded `<path>` segment is restricted to a path-shaped character class, not a bare `.+`** — a security review round found that an open-ended `.+` let regex backtracking absorb an operator's own chained command placed between `cd <path>` and the fixed tail (e.g. `cd X && npm test && ./scripts/mavp-operator --validate 2>&1` falsely matched and would have had that `npm test` step silently destroyed on the next `--update`). The class excludes every shell metacharacter that can start a new statement or substitution — `&`, `|`, `;`, backtick, `$`, `(`, `)`, `<`, `>`, quotes, and newline — so a genuine chained command, a `;`-separated pre-step, or a `$()`/backtick subshell anywhere in the string breaks the match instead of being silently absorbed.

**Opt-out: `--no-hooks`.** Pass `--no-hooks` to `--update` to skip the hooks merge for that run — everything else `--update` does still runs:

```bash
node "$HOME/.mavericks/scripts/mavp-install.js" --update /path/to/your-project --no-hooks
```

**Narrow activation: `--hooks-only`.** Pass `--hooks-only <target-dir>` to sync ONLY the managed hooks (`PostToolUse` validator hook, `SessionStart`, `PostCompact`, the `PreToolUse` shared-checkout guard) into `.claude/settings.local.json`, plus the `.mavp-hook-ts` gitignore entry — no wrapper, no `.claude/{agents,skills,rules}` copy:

```bash
node "$HOME/.mavericks/scripts/mavp-install.js" --hooks-only /path/to/your-project
```

Use this when a project already has its wrapper/agents/rules in place and only the hooks need activating or refreshing (a moved project folder included) — this is the recommended command for the canonical self-activation case below.

When the write of `.claude/settings.local.json` fails, or the file cannot be read, `--hooks-only` prints one `not written` line naming it, ends with `✗ Hooks-only sync finished with N settings file write(s) failed` (and `0 change(s) made`) instead of `Hooks-only sync complete`, and exits 1 (T-1070). A malformed file keeps its `malformed JSON` warning and exit 0.

**Canonical self-activation step.** `.claude/settings.local.json` is personal and gitignored, so it is never populated by cloning mavericks itself. To activate hooks locally on a mavericks checkout, run the installer's `--hooks-only` mode against the framework root:

```bash
cd "$HOME/.mavericks"   # or wherever your mavericks checkout lives
node scripts/mavp-install.js --hooks-only .
```

This is the recommended, narrowest command: it touches only `.claude/settings.local.json` (gitignored) and the `.mavp-hook-ts` gitignore entry, producing **no repo diff**, and turns on the hardened validator hook plus the doc-sync and manifest-guard fragments locally. Run it once after cloning, and again any time you want to pick up new fragment additions.

Running the broader `node scripts/mavp-install.js --update .` against the framework root is **also safe** (self-install detection makes `--update` skip the wrapper/`.claude/{agents,skills,rules}` sync when the target IS the mavericks framework's own root — see the installer's header comment and DR-003 in `docs/core/DECISIONS.md`), but it does more work than needed for hook activation alone; `--hooks-only` is the recommended command.

## Worktree base setting

By default the harness starts every sub-agent worktree from the remote default branch, so a developer spawned in a session with unpushed commits starts behind your local branch and would not see that work. The harness setting `worktree.baseRef` with the value `"head"` starts the worktree from your current local HEAD instead.

**What is seeded.** A fresh install writes `"worktree": {"baseRef": "head"}` into the committed `.claude/settings.json` (next to `permissions.defaultMode` and the deny entries), and `--update` adds the same key to an existing file when it is absent. A `worktree` object that exists without `baseRef` gains only that key and keeps the rest. `--check` prints a `would add` line and writes nothing; a second run changes no byte. When the key is added, the other settings keep their values, but the file is read and written again once in the standard format (two-space indentation, one trailing newline): tabs, compact JSON and Windows line endings are reformatted, a key written twice collapses to its last value, and a number beyond JavaScript's range loses digits. If your file has duplicate keys or such numbers, check it after the update. A present value means no write at all.

**A value that is there is kept.** The installer only ever fills an absent key. Any value already present, whatever it is, is left byte-identical (`--update` says nothing about it; `--check` says the value is kept). If `worktree` is not a JSON object, or the file is not valid JSON, the file is left unchanged and one line says the key was not added; a failed write is reported the same way.

**Where the base comes from.** The worktree starts from the local HEAD of the branch that is checked out, unpushed and work-in-progress commits included. The settings file is normally committed, so the setting reaches the whole team with the next pull. Commits made in a worktree are not pushed from there: the pre-push hook the framework installs refuses a push from a linked git worktree (the pushing belongs to the primary checkout, after the worktree's commits are cherry-picked or merged into it), unless `MAVP_ALLOW_WORKTREE_PUSH=1` is set for a layout where every checkout is a linked worktree.

**To keep the previous behaviour**, set the value to `"fresh"` yourself in `.claude/settings.json` (`"worktree": {"baseRef": "fresh"}`): a present value is never changed, so no installer flag is needed. Deleting the key brings it back on the next `--update`; set `"fresh"` instead.

## VS Code worktree exclusion

Field report 2026-08-02: the harness creates a `.claude/worktrees/agent-*` checkout per background sub-agent and never removes it. Left unexcluded, these accumulate (71 at the time of the report, well over 100 since) and VS Code's file explorer, search index, and file watcher all surface the pile — the operator has repeatedly misdiagnosed real repository state as a result, down to asking why ~10K lines of changes were queued.

**Default-on, additive, idempotent.** Both a fresh install and `--update` merge three keys into the target project's `.vscode/settings.json` (`mergeVscodeWorktreeExclusions()` in `scripts/mavp-install.js`, following the same merge contract as `mergeManagedHooks()` above): `files.exclude`, `search.exclude`, and `files.watcherExclude`, each carrying a `.claude/worktrees` glob set to `true`. Only the single managed glob sub-entry is ever added under each key — any other key, and any other sub-entry already present under a managed key, survives byte-identical. A pre-existing conflicting value for the managed glob sub-entry (anything other than `true`) is left untouched, with a printed notice rather than a silent overwrite. A second run makes no further change. A file-system error while reading or writing `.vscode/settings.json` (a regular file where `.vscode` belongs, a directory where `settings.json` belongs) is reported like the `.claude` settings files: one `not written` line naming `.vscode/settings.json` with the error code, a count in the closing line and exit status 1, and the installer still runs its remaining steps; a malformed or non-object file keeps its warning and is not counted.

**What is and isn't covered.** `files.exclude`/`search.exclude` hide `.claude/worktrees` from the file explorer and search results; `files.watcherExclude` stops VS Code from deep-watching its contents for changes. Based on documented VS Code configuration semantics — not confirmed against a live VS Code session, since driving a GUI is outside what an agent can execute — the git extension's own nested-repository auto-detection scan is understood to reuse the same `files.exclude`-driven skip logic, so these three keys are expected to also address the SCM phantom-diff symptom from the field report, not just the explorer/search/watcher noise. If that assumption doesn't hold in practice, the fallback lever is `git.autoRepositoryDetection: "openEditors"` (scope nested-repo detection to open-editor files only) — not `git.openRepositoryInParentFolders` (see below), which governs the opposite direction (parent-folder discovery) and would not have addressed a subfolder case like `.claude/worktrees` regardless of the collateral concern.

**Deliberately not seeded: `git.openRepositoryInParentFolders`.** This setting is repo-global (affects every parent-folder repo the workspace might sit inside, not just this one) with legitimate-use collateral, and — independently of that — it is the wrong lever for this specific problem: it governs whether VS Code opens a repo found in a PARENT folder of the workspace, not whether it opens nested repos found in a SUBFOLDER, which is what `.claude/worktrees/agent-*` checkouts are. If you want to suppress it project-wide anyway, add it manually to your own `.vscode/settings.json`:

```json
{
  "git.openRepositoryInParentFolders": "never"
}
```

## Transcript archive

A DR's optional `Session:` field (see `docs/core/DECISIONS.md` — "Optional lineage fields") records the Claude Code session id a decision was deliberated in, so the deliberation can later be traced back to its full transcript. But Claude Code stores that transcript as a plain `.jsonl` file at `~/.claude/projects/<cwd-slug>/<session-id>.jsonl` (`<cwd-slug>` is the project's absolute path with every `/` replaced by `-`) and deletes it after `cleanupPeriodDays` — 30 days by default — so an unqualified session id is provenance that self-destructs almost exactly when someone goes looking for it.

**`--transcript-archive` — opt-in, off by default.** Pass this flag to a fresh install, `--update`, or `--hooks-only` to activate a managed `SessionStart` hook that sweeps every transcript for the current project out of Claude's local storage into `<project>/.mavp/transcripts/<session-id>.jsonl` (`scripts/mavp-transcript-archive.js`) on every session start:

```bash
node scripts/mavp-install.js /path/to/your-project --transcript-archive        # fresh install
node scripts/mavp-install.js --update /path/to/your-project --transcript-archive     # existing project
node scripts/mavp-install.js --hooks-only /path/to/your-project --transcript-archive # narrow activation
```

Installing without the flag adds no such hook. Once activated, the entry is preserved and its command refreshed by every later `--update` — with or without the flag — so a project that opted in is never silently opted back out by a plain sync.

**Privacy — opt-in, gitignored, local-disk only.** A session transcript is the full raw conversation, not just the deliberation that ended up in the DR. The installer adds `.mavp/transcripts/` to the target project's `.gitignore` the moment this hook is activated, so archived transcripts are never git-tracked and never pushed anywhere. This is why the mechanism is opt-in rather than default-on: enabling it is a deliberate choice to retain that content locally for provenance purposes.

**Crash coverage.** Because the sweep runs on every `SessionStart` (not just at the end of a session), it also picks up transcripts from prior sessions that crashed, were force-quit, or were left open across a compaction — anything still sitting in Claude's storage gets archived before the ~30-day cleanup can remove it, not just the session that happens to be ending cleanly.

**Retention — opt-in, default unlimited.** By default the archive still grows unbounded — each sweep only ever adds files, it never deletes an archived transcript, even one whose source has since been cleaned up by Claude Code. Set the `MAVP_TRANSCRIPT_RETENTION_DAYS` environment variable to a positive number of days to bound it: every sweep run then also deletes any archived `.jsonl` file whose mtime is older than that many days.

```bash
export MAVP_TRANSCRIPT_RETENTION_DAYS=90   # prune archived transcripts older than 90 days
```

Leaving the variable unset (or setting it to `0`, a negative number, or a non-numeric value) keeps the default unlimited behavior — nothing is ever deleted. Pruning only ever touches archived copies under `<project>/.mavp/transcripts/`; it never touches the live source transcripts in Claude's own storage directory (`~/.claude/projects/<cwd-slug>/`).

**Disabling.** Remove the managed `SessionStart` entry from `.claude/settings.local.json` by hand — it's identifiable by the `: mavp-transcript-archive-hook;` sentinel prefix or by the `mavp-transcript-archive.js` filename in its command. A later `--update` run without `--transcript-archive` will not re-add it.

**Don't want the hook at all? Use Claude Code's own setting instead.** If you'd rather not add any mavericks-managed hook, Claude Code's `cleanupPeriodDays` user setting controls how long it keeps local transcripts before deleting them — raising it (or disabling cleanup) extends the natural window a `Session:` id stays resolvable, with no extra moving parts, at the cost of transcripts piling up in Claude's own storage location rather than the project.

## Turn-budget notice hook

A capped sub-agent cannot see its own turn count, so a run can reach `maxTurns` without having written its report. This hook counts the turns for it and, near the cap, tells it on every turn to stop and write the report. The contract (the literal prefix, the first-notice turn for each cap, the one wording, the per-role switch, the restart on resume and the limits) is `docs/AGENT_SPEC.md` — "Turn-budget notice"; this section covers only installing, requiring and removing the hook.

**`--turn-notice` — opt-in, off by default.** Pass this flag to a fresh install, `--update`, or `--hooks-only` to add two managed entries to `.claude/settings.local.json`, `SubagentStart` and `PostToolBatch`, which run one script, `scripts/mavp-turn-notice-hook.js`, from the framework installation (the direct-reference model: nothing is copied into the project):

```bash
node scripts/mavp-install.js /path/to/your-project --turn-notice            # fresh install (when the settings file is created)
node scripts/mavp-install.js --update /path/to/your-project --turn-notice   # existing project
node scripts/mavp-install.js --hooks-only /path/to/your-project --turn-notice  # narrow activation
node scripts/mavp-install.js --check /path/to/your-project --turn-notice    # preview; writes nothing
```

Installing without the flag adds no such entry. Once present, the entries are refreshed in place by every later `--update`, with or without the flag, so a project that opted in is never silently opted out by a plain sync. `--update --no-hooks` skips them together with the rest of the hooks merge. The installer also adds `.mavp/turn-notices.log` to the project's `.gitignore`.

**Timeout.** Each installed entry carries `"timeout": 10` (seconds). `timeout` is a documented hook field, but its effect on these two events is not measured here, so the protection that can be relied on is the deadline inside the script: the hook reads its payload from stdin with a 2 second deadline and, when stdin has not ended by then, exits 0 with no output and no change to its state. A payload that ends before the deadline is handled in full whatever its size. An `--update` refreshes a managed entry that lacks the field or holds another value, and `--check` previews that as `would refresh`. An entry without the `: mavp-turn-notice-hook;` sentinel is never given the field.

**Unexpected settings shape.** With `--turn-notice`, when `hooks` in `.claude/settings.local.json` exists and is not a JSON object, or the value under `SubagentStart` or `PostToolBatch` exists and is not an array, the installer leaves that value as it is, adds neither entry, and prints one line naming the key (`hooks`, `hooks.SubagentStart` or `hooks.PostToolBatch`) and saying the turn-notice entries were not added; the exit code is unchanged. When `hooks` itself is the unexpected value, the installer leaves the whole settings file unchanged for that run, so the other managed hook entries are not merged either. Fix the value by hand and run again. Without the flag nothing is printed about this.

**How it works.** `SubagentStart` sets the agent's counter to 0 (the harness fires it again, with the same agent id, when a capped agent is resumed, so a resume restarts the count). `PostToolBatch` adds 1 and, from the first notice turn on, prints one line that the harness injects into the agent's context. The counter lives in one small file per agent id under the session scratch directory the harness names in the payload, in a `mavp-turn-notice` folder. The first notice of each run also appends one line (time, agent type, agent id, turn, cap) to `<project>/.mavp/turn-notices.log`. The log grows by one line per noticed run, is never rotated, and may be deleted at any time. No framework script reads it; the Main Agent consults it as evidence (`docs/core/ORCHESTRATION_RULES.md`), and a deleted log only means those lines are no longer there. The hook creates `.mavp` itself, with mode 0700, only when the directory is absent, and refuses to write when `.mavp` is a symbolic link, is not a directory, or is owned by another user (the notice is still printed in that case). The hook always exits 0 and never blocks a tool call. A role is notified only when its own `.claude/agents/<role>.md` in the project contains the notice prefix and a numeric `maxTurns`; the project's copy decides, and removing the spec's `## Turn-budget notice` section switches that role off. The hook reads the specs and writes the log of the checkout that holds `settings.local.json`, not of the harness worktree an agent may be running in.

**Harness requirement.** The hook needs a Claude Code version that raises the `PostToolBatch` event inside sub-agents. It was observed on 2.1.345 and 2.1.347 (`docs/audits/2026-11-subagent-turn-budget-hook-probe.md`); on a version that does not raise it, the entry never fires and the notice never arrives, with no error. The effect was measured on one role at a 20-turn cap; the 70-turn roles are unmeasured, which is why the hook is opt-in.

**Workspace trust.** Claude Code does not run hooks in a workspace the operator has not trusted. In an untrusted workspace both entries are inert, whatever `settings.local.json` says, and the budget-awareness self-count and the capped resume remain the only mechanisms.

**Disabling.** Delete both entries from `.claude/settings.local.json` by hand, under `hooks.SubagentStart` and `hooks.PostToolBatch`; each is identifiable by the `: mavp-turn-notice-hook;` sentinel prefix on its command, and an entry without that prefix is never touched by the installer. A later `--update` without `--turn-notice` will not re-add them. To switch off one role only, remove the `## Turn-budget notice` section from its spec in the project.

## Shared-checkout guard

Agents without their own worktree (and a worktree agent that changes directory into the project) share the project's primary checkout with the Main Agent: one HEAD, one index and one stash list. A sub-agent that switches a branch there moves the ref the Main Agent's next commit or push acts on (`docs/core/ORCHESTRATION_RULES.md` — "Repository-global exclusive resources"). The role specs forbid it; this hook adds a mechanical check in front of the rule. The same hook holds one rule for the Main Agent: it may not move its own shell into a linked worktree (`docs/core/ORCHESTRATION_RULES.md` — "Shell location"). The script is `scripts/mavp-shared-checkout-guard-hook.js`, run from the framework installation.

**On by default.** A fresh install (when it creates `.claude/settings.local.json`), `--update` and `--hooks-only` add one managed `PreToolUse` entry with matcher `Bash` and `"timeout": 10`. Its command starts with the sentinel `: mavp-shared-checkout-guard-hook;`, which is the only thing the installer recognises it by: an entry without the sentinel, even one that names the script, is never touched. A later run refreshes a stale managed entry in place and collapses duplicates to exactly one. `--update --no-hooks` skips it with the rest of the hooks merge, and `--check` previews it (`would add`, `would refresh`, or `entry present and current`) and writes nothing. When `hooks` or `hooks.PreToolUse` in the settings file exists with an unexpected type, the installer leaves the value as it is, adds nothing, and prints one line naming the key; the exit code is unchanged. A project that declined the guard with `--no-shared-checkout-guard` gets no entry from any of these (see "Disabling, and it is remembered" below).

**What it refuses for a sub-agent, and where.** The hook refuses a Bash call, with exit code 2 and one line on stderr, when all of these hold:
- the payload carries both `agent_type` and `agent_id`, which the harness sets for a sub-agent's call. The Main Agent's calls carry neither, so this rule always passes them. That the `PreToolUse` payload carries these two fields is assumed from the `PostToolUse`, `PostToolBatch` and `SubagentStop` payloads measured in `docs/audits/2026-11-subagent-turn-budget-hook-probe.md`; when they are absent the call passes.
- the command holds `git checkout` in its revision or branch form (a branch or revision name, `-`, `-b`, `-B`, `--orphan`, `--detach`, `--track`), `git switch`, `git reset` in a non-path form (`--soft`, `--mixed` without paths, `--hard`, `--merge`, `--keep`, `git reset` alone, or `git reset <revision>`), or `git stash` in a mutating form (anything but `list`, `show` and `create`).
- the effective directory of that command is inside the primary checkout of the repository the project root belongs to. The effective directory is the `git -C` argument, else the directory a `cd` or `pushd` earlier in the same command moved to, else the payload's `cwd`. A linked worktree of the same repository, including one under `.claude/worktrees/`, another repository, and a directory outside any work tree all pass.

The refusal text names the refused command class and three sanctioned forms: `git show <rev>:<path>` to read another revision, `git diff <base>...<rev>` to compare, and running the command inside the task worktree through `git -C <worktree> ...` or a subshell `(cd <worktree> && ...)`.

**What it refuses for the Main Agent (T-1087, T-1090).** The hook refuses a Bash call, with the same exit code 2 and one line on stderr, when all of these hold:
- the payload has neither an `agent_type` nor an `agent_id` key. A payload with only one of them, or with an empty or null value, passes. A main session that the harness gives an `agent_type` therefore passes too.
- the command holds, in the shell that outlives it, a `cd` or `pushd` whose target is inside a linked worktree of the project's repository that already exists (T-1087), or is, or is inside, the literal path of a `git worktree add` written earlier in the same command, whether or not that path exists yet (T-1090). A `cd` in a subshell `(cd <worktree> && ...)`, in `$(...)`, in a pipeline segment or in a list sent to the background with `&` does not move that shell and passes; so does the same `cd` in a `{ }`, `if` or loop that is itself piped or sent to the background.
- for an existing worktree, the payload's `cwd` is not already inside that same worktree, and the worktree is not the project root itself (a project can be installed in a linked worktree, and its Main Agent must be able to return there). A path named by a `git worktree add` of the same command has no such exemption; there the effective directory of that `git` command must be inside a work tree of the project's repository, and whether the add would succeed is not judged. The existing worktree is judged first.

A `cd` to the primary checkout, to another repository or to a directory outside any work tree passes, unless it is the path of such an add, and so does every `git -C <worktree>` command. Each `cd` is judged by itself, not by where the command ends: `cd <worktree> && make && cd <project>` is refused, because a failing middle step leaves the shell in the worktree. A `cd` that would never be reached (`false && cd <worktree>`) is refused as well, and so is one into a linked worktree the operator made for other work. By the code's logic, not tested: a session that started inside a linked worktree while the project root is the primary checkout, and whose shell has since stepped outside that worktree, is refused a bare `cd` back in; the subshell form works. The refusal text names three forms to use instead: `git -C <worktree> ...`, an absolute path for a read, and a subshell `(cd <worktree> && ...)`.

**What passes for a sub-agent.** The path forms pass: `git checkout -- <path>`, `git checkout <rev> -- <path>`, `git checkout <path>` when the name is a tracked or existing file and no revision, `git reset -- <path>`, `git reset <path>`, and `git checkout -p` or `git reset -p`. Every other git subcommand passes (`git show`, `git diff`, `git log`, `git status`, `git add`, `git commit`), and so does any command without git in it.

**Bounded matcher.** The hook reads only a simple command whose first word is `git`, or a path ending in `/git`, after variable assignments and a few leading words (`if`, `then`, `do`, `!`, `{`, `time`, `command`, `exec`, `nohup` and the like). A git command inside `sh -c`, `bash -c`, a script, a git alias, a shell function, `eval`, `xargs`, a command substitution or a here-document body is not read and passes. The Main Agent rule reads a `cd` or `pushd` in the same places, so a literal `git worktree add` followed by a top-level `cd` into that path in the same command is refused (T-1090). It has the same blind spots, plus these, as examples and not a closed list: a new worktree whose path is given through a variable or that a script, `sh -c`, `git worktree move` or another tool makes; a `git worktree add` behind `exec`, `nohup`, `env`, `sudo` or `time -p`, with an option the hook does not read (`--reason="$X"` is one), or run from inside `.git` or from a directory that does not exist yet or is not certain; a `cd` that spells the new path in another letter case on a case-insensitive disk; a path longer than 4096 characters; a command that holds a `case`, a function definition or the text `CDPATH`, everything after the first here-document line, `builtin cd`, `popd`, `cd -`, a relative `cd` after a branch, a loop or a `||`, and the last segment of a pipeline in a shell that runs it in place (zsh). The guard catches the plain mistake, not a deliberate way around it.

**Fails open.** On any doubt the call passes with no output: empty or malformed input, another event or tool, a `cwd` that does not exist or is not a git work tree, a directory given through a variable, a command substitution, `~` or a glob, unbalanced quotes, `--git-dir` or `--work-tree`, `GIT_DIR` or `GIT_WORK_TREE` in the environment or before the command, and a git query that fails or runs past its deadline. The hook reads its payload from stdin with a 2 second deadline and exits 0 when stdin has not ended by then. It starts git only when a sub-agent's command names one of the four subcommands in a form that could be refused, or a Main Agent's command holds a `cd` or `pushd` that counts and names an existing directory or a path an earlier `git worktree add` of the command names, always with an argument list and never through a shell, and the installed command passes on no exit code but 2, so a missing script or a missing `node` lets every call through.

**Measured once.** On 2026-12-22, Claude Code 2.1.353, permission mode `bypassPermissions`, after `node scripts/mavp-install.js --hooks-only .` had appended the entry: the Main Agent's own `git switch main` was not refused (`Already on 'main'`, exit 0), and a qa sub-agent told to run exactly `git switch main` in the shared checkout got a `PreToolUse:Bash hook error` carrying the refusal text above, so the harness does honour exit code 2 for a sub-agent's Bash call and hands the line back to that agent. The branch stayed `main`, and `git reflog -3` showed only the Main Agent's own entry. Not measured: a worktree developer's command aimed at the primary checkout, an untrusted workspace, other harness versions and other permission modes. Shell writes such as `sed` or a redirect are not covered at all. Keep the role-spec rule and the Main Agent's branch-and-tip check before every push (`docs/core/ORCHESTRATION_RULES.md`) as the defence for everything outside that one measurement.

**The Main Agent rule is measured once in a live session for each of its two cases.** What was run first is the script itself, as a child process with constructed payloads in a fixture repository (`scripts/test-shared-checkout-guard-hook.js`, part (i)). Then, on 2026-12-23, Claude Code 2.1.356 (VS Code extension), permission mode `bypassPermissions` as declared in settings, the Main Agent's own Bash call `cd <linked worktree> && git branch --show-current` was refused by the harness with the guard's refusal line, so the harness sends the Main Agent's payload without both identity fields, and honours exit code 2 for the Main Agent's own Bash call. `(cd <linked worktree> && git branch --show-current)` and `git -C <linked worktree> log -1` passed, and the shell's directory was the primary checkout before and after. The same-command case (T-1090) was measured once too (2026-12-23T20:59Z, Claude Code 2.1.356, VS Code extension, permission mode `bypassPermissions`): the Main Agent's own call `git worktree add --detach <path> HEAD && cd <path> ; false` was refused with the guard's line, no worktree was created and the shell stayed in the primary checkout. Not measured: other harness versions and other permission modes. Treat the rule in "Shell location" as the defence and this check as a bounded help.

**Workspace trust.** Claude Code does not run hooks in a workspace the operator has not trusted. In an untrusted workspace the entry is inert, whatever `settings.local.json` says, and the role-spec rule is the only defence.

**Disabling, and it is remembered.** Run `--update --no-shared-checkout-guard` once (the flag works the same on `--hooks-only` and on a fresh install). It records the id `shared-checkout-guard` under `installer_optouts` in the project's `PROCESS_STATE.json`, the same record the deny entries use (`--no-deny-rules`, id `pkill-killall-deny`), removes the managed entry (found by its sentinel `: mavp-shared-checkout-guard-hook;`; every other `PreToolUse` entry and hook stays as it is) and prints one line for the record and one for the removal. While the record is present every installer mode leaves the project without the managed entry: a later `--update` and a later `--hooks-only`, with no flag, add nothing and print one line saying the guard is off by the project's choice, `--check` prints the same line and writes nothing, and a fresh install seeds no guard entry. **`--hooks-only` reads the record**, unlike the deny step: it is the command that merges hooks, so it takes both flags and honours the record. `--update --shared-checkout-guard` (or `--hooks-only --shared-checkout-guard`) clears the id, deleting the key when the list becomes empty, and adds the entry back. The two flags together are refused with exit 1 before anything is written, and `--check` with either flag only reports what a run would record. When `PROCESS_STATE.json` is missing or not a valid JSON object, or `installer_optouts` is not a list, `--no-shared-checkout-guard` records nothing, leaves the settings file exactly as it was and prints one line saying so. With `--update --no-hooks` the choice is recorded but the hooks merge is skipped, so the managed entry is taken out by the next `--update` without that flag. Deleting the entry by hand, with no record, is not remembered: the next `--update` or `--hooks-only` adds it back. In a project that does not commit `PROCESS_STATE.json` the choice holds per machine. `--update --no-hooks` alone, without the flag pair, still syncs everything except the hooks.

## Deploy CI: skipping framework-only commits

When the framework is synced into an adopting project, the commit touches only framework-owned artifacts — no deployable application code. If your CI pipeline deploys on branch push, these framework-sync commits will trigger the full pipeline (e.g. terraform plan/apply) unnecessarily.

### What the installer provides

On both fresh bootstrap and `--update`, the installer emits a ready-to-use fragment at:

```
templates/deploy-ci-paths-ignore.fragment.yml
```

This file contains a `paths-ignore` list covering every framework-owned path:

```yaml
paths-ignore:
  - 'BACKLOG.md'
  - 'TASK_STATUS.md'
  - 'PROCESS_STATE.md'
  - 'PROCESS_STATE.json'
  - 'EXECUTION_LOG.md'
  - '.claude/**'
  - '.mavp/**'
  - 'SKILL_PROPOSALS/**'
  - 'scripts/mavp-operator'
  - 'scripts/mavp-operator-agent.js'
  - 'scripts/mavp-operator-close-session.js'
```

### How to wire it in

Open your deploy workflow (e.g. `.github/workflows/deploy.yml`) and add the `paths-ignore` block to the relevant `push:` or `pull_request:` trigger:

```yaml
on:
  push:
    branches: [main]
    paths-ignore:
      - 'BACKLOG.md'
      - 'TASK_STATUS.md'
      - 'PROCESS_STATE.md'
      - 'PROCESS_STATE.json'
      - 'EXECUTION_LOG.md'
      - '.claude/**'
      - '.mavp/**'
      - 'SKILL_PROPOSALS/**'
      - 'scripts/mavp-operator'
      - 'scripts/mavp-operator-agent.js'
      - 'scripts/mavp-operator-close-session.js'
```

> **Important:** Do not add `paths-ignore` to jobs triggered by `workflow_dispatch` or `schedule` — those triggers ignore path filters entirely. Apply only to `push` and `pull_request` triggers.

The installer never edits your workflow file automatically — this is intentional to avoid clobbering custom CI configurations.

### Two-commit verification

After wiring in the `paths-ignore` block, verify it works correctly with two commits:

1. **Framework-only commit** — make a change to any path in the `paths-ignore` list (e.g. update `BACKLOG.md`). Push and confirm that the deploy CI workflow is **skipped** (GitHub shows "skipped" rather than "queued" or "running").

2. **Deployable-code commit** — make a change to a path NOT in the list (e.g. `src/index.ts` or `terraform/main.tf`). Push and confirm the deploy CI workflow **runs normally**.

To check coverage locally before pushing:

```bash
# Simulate a framework-only change set
git diff --name-only HEAD~1 HEAD

# All changed paths should match patterns in the fragment.
# If any changed path is NOT in the list, CI will still run — which is correct.
```

### Keeping the fragment up to date

If new framework-owned paths are added in a future mavericks release, re-run the installer with `--update`:

```bash
node "$HOME/.mavericks/scripts/mavp-install.js" --update /path/to/your-project
```

This emits a fresh fragment only if one does not already exist. To pull in path additions to an existing file, compare your wired `paths-ignore` list against the latest `templates/deploy-ci-paths-ignore.fragment.yml` manually.

> **v1 scope:** This fragment covers GitHub Actions only. GitLab CI / CircleCI support is tracked separately.

### Verification on the deploy commit

If your deploy workflow does not run the unit runner, the deploy-commit pass is the only gate between a task's earlier pass and production. A deploy applies the tree at one commit, and that tree is a combination no task's own pass executed; without a runner on it, nothing has ever run that combination. The rule is in `docs/core/TASK_LIFECYCLE.md` — "Flow with deploy contours": before a production deploy, the runners named by the acceptance criteria of each task first reaching production run once on the exact commit being deployed, and a red runner stops the deploy and returns the responsible task to `needs_fix`.

Two remedies, pick one:

1. **Add the unit runner to the deploy workflow**, as a job that the apply step depends on, checking out the same commit the apply uses. The pipeline then runs the pass on every deploy and no one has to remember it.
2. **Have the Main Agent run the runners on the deploy commit just before the apply**, and record the commit as `deploy_verified_at: <hash>` in each shipped task's Evidence (see `docs/core/TASK_LIFECYCLE.md` — "Evidence format").

The framework does not check which of the two you chose: no ledger field names the deployed commit, so the validator cannot compare it with any pass.

## Common failure modes

| Symptom | Cause |
|---|---|
| Sub-agent output is vague or oversized | Task slice was too wide |
| `qa_passed` with no evidence | QA not actually checked |
| Artifacts out of sync | Forgot to mirror BACKLOG ↔ TASK_STATUS |
| New session can't resume | PROCESS_STATE.json not updated at session end (`--close-session` regenerates PROCESS_STATE.md automatically) |
| Wave never closes | `--close-wave` never run (it needs the operator's confirmation that the goal is met; `--close-session` alone never advances the wave), or the session's `--close-session` / `git push` is still outstanding |
