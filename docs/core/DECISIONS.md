# Framework decisions

Lightweight decision records for choices about framework structure. Each record states the problem, what was considered, what was rejected and why, and what was adopted instead.

## Optional lineage fields

Each DR record may declare three optional fields so the what-to-why chain (task ↔ decision ↔ log entry) is traceable by grepping a single id:

- **`Informed by:`** — upstream inputs this decision drew on (e.g. another DR id, an exploration task's output doc, an analyst/architect brief).
- **`Supersedes:`** — the id of a prior DR this one replaces, if any.
- **`Tasks:`** — the `T-NNN` id(s) this DR governs or was produced by.
- **`Session:`** — an opaque Claude Code session id, manually copied at DR-writing time, pointing at the deliberation this record summarizes. Three rules govern it:
  1. **Id only, never content or paths.** Record the bare session id — never transcript content, and never a transcript file path (machine-specific local paths must not enter shipped docs).
  2. **The DR body is the durable provenance; the id must never be load-bearing.** The record's own Problem / What was considered / Why rejected / What was adopted sections must stand on their own as the full, self-sufficient account of the decision. The session id is a convenience pointer, not a dependency — a reader must be able to understand and trust the decision with the id unresolvable.
  3. **Durability caveat.** Claude Code deletes local session transcripts after roughly 30 days by default, so an unqualified session id is provenance that self-destructs. The id stays resolvable only in projects that opted in to the transcript archive at bootstrap (`--transcript-archive`, see `docs/core/BOOTSTRAP_GUIDE.md` — "Transcript archive"), where it resolves to `.mavp/transcripts/<session-id>.jsonl`. In projects without the archive enabled, treat the id as best-effort and likely to go stale.

These fields are metadata only — omit any that don't apply, and add no new required structure. Combined with the `EXECUTION_LOG.md` entry convention (see CLAUDE.md — "Key conventions"), grepping a DR id across this file, `EXECUTION_LOG.md`, and `BACKLOG.md`/`TASK_STATUS.md` surfaces the decision itself, every log entry that acted on it, and every task that cites it. **Graph-rendering or lineage-visualization tooling is explicitly out of scope** — the mechanism is plain grep over existing text artifacts, not a new tool.

---

## DR-001 — Research-first tasks: `exploration` type over a new lifecycle status

**Date:** 2026-05-31

**Informed by:** none (first decision record)

**Tasks:** T-214 (registered this record and the research-first convention it documents)

**Problem:** Tasks whose correct solution is unknown before investigation do not fit the standard lifecycle. The immediate workaround — setting `owner: architect` on a backlog task — is a semantic mismatch because the architect role is a pre-task decomposition step, not an active investigator.

**What was considered:** Adding a new validator-aware lifecycle status (`needs_research` or `spike`) that would sit before `in_progress` and signal that the task requires a research phase.

**Why rejected:**
- A new status adds complexity for every framework adopter, even those who never do pre-investigation work.
- The status would require validator changes, template updates, and documentation across multiple files.
- Two existing mechanisms already cover the need: the `exploration` task type (produces a doc artifact with no deliverable code) and the architect gate (pre-task decomposition and design review).
- Adding a third mechanism would overlap with both without removing either.

**What was adopted instead:** The research-first convention using `exploration` type:
1. Register the investigation as an `exploration` task (`Output doc:`, `Owner role: main_agent`, `Verification type: artifact`).
2. Main agent runs the investigation and writes the findings document.
3. Register a follow-up implementation task that references the findings.

This keeps investigation and implementation as separate, visible backlog items with proper evidence trails, and re-uses existing validator support for `exploration` tasks without adding new lifecycle states.

**Documented in:** `docs/core/TASK_LIFECYCLE.md` — "Task types / exploration" section.

---

## DR-002 — Main Agent may apply publish-manifest registration entries directly

**Date:** 2026-07-14

**Informed by:** `docs/rca/2026-07-publish-manifest-registration.md` (RC-1 and RC-3)

**Tasks:** T-398 (the fix this decision generalizes from), T-399 (this record), T-400, T-401 (follow-up codification tasks)

**Problem:** T-397 created two new git-tracked framework files without classifying them in `scripts/publish-manifest.json`, which was only caught later at publish-assembly time and required a full follow-up task (T-398) to fix. `product-docs` and `technical-writer` are scope-forbidden from editing `scripts/` and (for technical-writer) tool-unequipped to run node — so a "self-register" instruction is unexecutable for them. Something must apply the one-line manifest entry on their behalf without reintroducing the friction of spawning a whole developer task for a single classification line.

**What was considered:** Requiring a dedicated developer task for every manifest registration, mirroring the existing rule that all other `scripts/publish-manifest.json` changes go through a developer task.

**Why rejected:** A full developer-task cycle (architect gate, brief, spawn, review, merge) for a single ship/exclude line is exactly the friction that turned a same-task fix into T-398, a whole separate task. Requiring it for every future registration would recreate the same overhead on every doc-authoring task that creates a new file — disproportionate to the size of the change and a disincentive to comply promptly.

**What was adopted instead:** `scripts/publish-manifest.json` **registration entries** (adding a path to the `ship` or `exclude` list with its classification) are treated as a state-adjacent classification ledger action, the same doctrine already applied to rules-file edits under mechanism (a) in `docs/core/RCA_CODIFICATION.md`. The Main Agent may apply a registration entry directly when a scope-forbidden role emits the `MANIFEST_REGISTRATION_NEEDED: <path> -> <ship|exclude> (<reason>)` token in its final report (see `.claude/rules/docs.md` / `.claude/rules/scripts.md`, filed by T-400). All **other** changes to `scripts/publish-manifest.json` — restructuring, reclassifying existing entries, or any change beyond adding a new registration line — still require a developer task.

**Documented in:** `docs/core/RCA_CODIFICATION.md` (mechanism (a) routing example), `.claude/rules/docs.md`, `.claude/rules/scripts.md` (via T-400).

---

## DR-003 — Canonical self-install is a first-class installer mode

**Date:** 2026-07-15

**Informed by:** the T-405 canonical self-activation incident — the guide's shipped instruction to run a full `--update .` against the framework root clobbered the tracked `scripts/mavp-operator` wrapper and other framework-owned files, because the installer treated the framework's own checkout as an ordinary adopter target.

**Tasks:** T-404 (incident), T-405 (hook-activation docs that shipped the unsafe instruction), T-406 (installer self-install detection + `--hooks-only` mode), T-407 (wrapper flag parity), T-408 (this record; doc correction)

**Problem:** Running the installer against the mavericks framework's own directory is a legitimate, recurring operation (activating Claude Code hooks locally after cloning), but the installer had no way to distinguish "target is a normal adopter project" from "target IS the framework itself." Treating the two identically meant a full `--update` would overwrite the framework's own tracked wrapper, agents, and rules with a copy of themselves — a no-op at best, a downgrade at worst — while the guide's advertised "no repo diff" claim was false as shipped.

**What was considered:** Treat canonical self-install as a normal adopter case and rely on documentation alone to warn operators to use a narrower command by hand.

**Why rejected:** Documentation-only guidance does not prevent the mistake — it already existed and still shipped an incorrect full-`--update` recommendation (T-405). Nothing stopped a future run of the documented command from clobbering the wrapper again; the failure mode is mechanical and should be caught mechanically, not by relying on every future reader to notice the risk.

**What was adopted instead:** The installer detects when the resolved target directory IS the framework's own root (via `fs.realpathSync` comparison, catching symlinked homes) and degrades automatically: `--update` (and a fresh install's wrapper write) skip overwriting `scripts/mavp-operator`, the project-specific script sync, and the `.claude/{agents,skills,rules}` copy — those files are the source in this case, so only the hooks/config-related steps still run (managed hooks merge, settings backfills, the `.mavp-hook-ts` gitignore entry, the pre-commit hook copy). `--hooks-only <dir>` is shipped as the explicit, minimal command for this case and is now the documented recommendation for canonical self-activation (see `docs/core/BOOTSTRAP_GUIDE.md` — "Claude Code hooks activation"). A full `--update .` against the framework root remains safe post-fix (self-install detection skips the framework-file sync automatically) but is no longer the recommended command, since it does more work than hook activation requires.

**Documented in:** `docs/core/BOOTSTRAP_GUIDE.md` ("Claude Code hooks activation" — narrow activation and canonical self-activation step), `scripts/mavp-install.js` header comment ("Self-install detection").

---

## DR-004 — Decision-record `Session:` field as durable-synthesis-plus-pointer, not a bare link

**Date:** 2026-07-19

**Tasks:** T-417, T-422

**Problem:** Decision records capture the outcome of a deliberation (problem / considered / rejected / adopted), but not the deliberation itself — the back-and-forth reasoning that produced it. Adding a pointer from a DR back to the Claude Code session it was written in would let a future reader recover that context. But Claude Code session transcripts are ordinary local `.jsonl` files and are deleted after roughly 30 days by default (`cleanupPeriodDays`), so any provenance mechanism built on session ids has to reckon with that expiry rather than assume the pointer stays valid.

**What was considered:**
1. A bare `Session:` field holding only a chat/session link, with no other change to the DR format or the framework.
2. Auto-stamping the current session id onto a DR via operator tooling at write time, rather than a manually-copied field.
3. Relying entirely on the existing `EXECUTION_LOG.md` and `HANDOFF.md` artifacts for deliberation context instead of adding any session pointer to DRs.
4. Making transcript backup mandatory (on-by-default) so every session's full transcript is always preserved outside Claude's local storage.

**Why rejected:**
1. A bare link decays in ~30 days under Claude Code's default cleanup, so the field would silently become dead provenance in almost every project that didn't separately think to preserve transcripts — the DR would look complete but point at nothing.
2. Reliable auto-stamping requires identifying "the current session" programmatically; the only available signal is filesystem mtime-latest transcript, which is unreliable under parallel sessions (e.g. concurrent worktree agents writing to the same project's transcript directory) and unstable across resume/compaction (a resumed or compacted session can change its file's mtime ordering relative to siblings). A manually-copied id sidesteps this entirely and costs one copy-paste at DR-writing time.
3. `EXECUTION_LOG.md` and `HANDOFF.md` record actions taken and state handed off, not the deliberation that led to a decision — they answer "what happened" and "what's next," not "why did we choose this over the alternatives," which is exactly what a DR's own body already exists to capture. They are complementary, not substitutes for a session pointer.
4. A full transcript is the raw conversation, not just the deliberation that ended up in the DR, and is privacy-sensitive (it can contain anything discussed in-session, not just decision-relevant content). Making backup mandatory and on-by-default would retain that content in every project without an explicit choice to do so, and would also need to be git-tracked or otherwise shipped somewhere to be durable — which conflicts with keeping raw transcripts local-only and gitignored.

**What was adopted instead:** A hybrid design, split across two tasks:
- **T-417 (this record):** the DR body itself is the durable, self-sufficient provenance — Problem / What was considered / Why rejected / What was adopted must stand alone. The optional `Session:` field is a manually-copied, best-effort pointer only, explicitly never load-bearing (see the three rules under "Optional lineage fields" above).
- **T-422 (already merged):** an opt-in, off-by-default `--transcript-archive` installer flag that activates a `SessionStart` hook (`scripts/mavp-transcript-archive.js`) sweeping the current project's transcripts out of Claude's local storage into `.mavp/transcripts/<session-id>.jsonl` before the ~30-day cleanup can remove them. The destination is gitignored — opt-in and local-disk-only, addressing the privacy concern raised against option 4 while still giving projects that want it a path to keep the `Session:` pointer resolvable past the default cleanup window.

Together: the id is cheap to attach and never required for the DR to be understood, while the archive is an independent, deliberately opt-in mechanism for projects that want the pointer to actually resolve later.

**Documented in:** `docs/core/DECISIONS.md` — "Optional lineage fields" (`Session:` field and its three rules), `docs/core/BOOTSTRAP_GUIDE.md` — "Transcript archive".

---

## DR-005 — Deliberately-held tasks: gate-tier correction plus an additive `Hold:` field, not a new lifecycle status

**Date:** 2026-07-25

**Informed by:** `EXECUTION_LOG.md` — "2026-07-25 — Adopter field report (framework 0.38.2) → T-485..T-493" (the adopter's field report and the architect's read-only triage against both the adopter repo and this repo's validator)

**Tasks:** T-486 (this record), T-487 (implementation of the gate-tier correction and any `Hold:` field surfacing)

**Problem:** A real adopter session (hub-model, multi-repo, framework 0.38.2) ended in a state the lifecycle cannot express: code `qa_passed`, deployed to a dev contour, with prod deliberately postponed — not blocked, not forgotten, held on purpose. The operator had no field for this and fell back to encoding it as prose in `Notes`. Worse, the validator penalized the honest encoding: five tasks in that deliberately-held chain produced `blocked_by_open` FAILUREs, latching the validator at exit 2 indefinitely. The architect's triage traced this specifically to the `qa_passed` × open-blocker cell of `BLOCKED_BY_GATE_STATUSES` (`mavp-validator.js:1790-1794`) — distinct from, and previously conflated with, a separate archived-section `commit_unreachable` INFO flood that cannot itself set exit 2. Observed field consequences: the "repair required" bit stopped meaning anything, the pre-commit hook became an obstacle routinely bypassed with `--no-verify`, and every other signal in the session (hook output, the archived-finding flood, a stale `next_action`) got learned-ignored along with it. A permanently-red gate is worse than no gate.

**What was considered:**
1. Correct the `blocked_by_open` gate tier for `qa_passed` — downgrade `qa_passed` × unmerged-blocker from FAILURE to WARNING, leaving `merged` × unmerged-blocker at FAILURE.
2. Add an explicit, optional `Hold:` field to a task, naming what is held, why, and since when.
3. Add a new lifecycle status, `dev_live`, sitting between `qa_passed`/`merged` and a full prod deploy.
4. Extend the existing `deploy_contours` concept to carry per-task exceptions.

**Why rejected (3, 4):**
- **`dev_live` (3):** it would touch every valid-status list, the close-session sweep, active-task counters, sync-status mirroring, and adopter muscle memory — a wide mechanical footprint for one convention. It would also hard-code one specific deploy topology ("dev from a branch, prod on merge") into a framework that already parameterizes deploy shape through `deploy_contours`, and it is the wrong shape for the observed reality: holds are not confined to one status or one topology — the same adopter session had a deliberately-held `deferred` branch as well. A status can only describe *where* a task is; a field can describe *why* it is waiting there, at any status. This mirrors DR-001 ("Research-first tasks: `exploration` type over a new lifecycle status"), which chose a `Type:` field over a new status for the identical structural reason — prefer an additive field over a new lifecycle state when the distinction is orthogonal to position in the lifecycle, not a replacement for it.
- **Extending `deploy_contours` (4):** contours describe a project's deploy topology, which is a project-level constant set once at bootstrap. A hold is a per-task, time-bounded exception. Overloading the topology field with per-task exceptions would make the common case (a project with no holds at all) pay a modeling cost for the rare one.

**What was adopted instead (1, 2):**

- **Accepted (1):** `qa_passed` with an unmerged `Blocked by:` dependency becomes a WARNING-severity finding, not a FAILURE. Rationale: `qa_passed` while your blocker is still unmerged is precisely the state the `Blocked by:` gate exists to hold a task in — the task owner finished their side and is correctly waiting on someone else's. Failing that state at FAILURE severity punishes correct behavior, and that punishment is what burned the exit-2 bit in the field report. `merged` with an unmerged blocker stays FAILURE — that is the actual violation the gate exists to prevent (shipping ahead of an unmet dependency). `ready_for_qa` keeps its existing WARNING tier unchanged.
- **Accepted (2):** an optional, per-task `Hold:` field naming what is held, why, and since when, e.g. `- **Hold:** prod — waiting on a coordinated deploy window (2026-07-24)`. Once implemented, it is intended to be surfaced by `--agent` and `--snapshot` so a held task reads as deliberate rather than stalled.

**Scope limit on what a `Hold:` may downgrade — load-bearing constraint:** a `Hold:` may downgrade only deploy- and blocker-adjacent advisories on that same task (the `blocked_by_open` tier addressed above, and any comparable deploy-pending signal). It must **never** downgrade or silence: `merged_missing_commit_field`, any evidence-completeness check, mirror/sync-status checks, duplicate-entry detection, `config_check`, or `stale_verified`. A hold explains a *wait*; it is not an amnesty for missing evidence. The field-report session is itself the argument for this limit: the evidence-before-merged discipline forced the operator to write out the evidence for one acceptance criterion, and in doing so they caught that their own proof was confounded — it did not actually establish what they were about to claim — preventing a false "confirmed" from being recorded; a hold able to mute evidence checks would have removed the very step that caught the bad proof.

**Cost of the accepted option, stated plainly:**
- It adds one more optional convention for adopters to learn and for the validator to parse.
- A `Hold:` that is never cleared becomes silent debt in the same way a stale `next_action` did in the field report; the existing recheck mechanism (`--arm-recheck` / `--ack-recheck`) is the intended companion for a hold that has a known revisit date, so a hold with a target date should generally be paired with an armed recheck rather than left to be noticed by chance.
- The downgrade scope above must be enforced in the validator's implementation, not merely documented here, or it will erode over time into a general-purpose mute for whatever finding is inconvenient that day.

**Status of this record:** this DR is the decision, not the shipped behavior. The `qa_passed` × unmerged-blocker gate-tier correction and any `Hold:` field parsing or surfacing are T-487's implementation scope and are not yet implemented as of this record.

**Documented in:** `docs/core/DECISIONS.md` (this record); `CLAUDE.md` and `docs/core/TASK_LIFECYCLE.md` are to be updated by T-487 once the gate-tier correction and any `Hold:` field are actually shipped.

---

## DR-006 — Release-train cadence: `edge` working builds plus tagged stable releases, numeric-only version stamps

**Date:** 2026-07-25

**Informed by:** `EXECUTION_LOG.md` — the T-497 release-bookkeeping failure this session (a released `v0.38.2` mirror section was edited locally after publication because release state was read from `PROCESS_STATE` narrative fields rather than from the mirror itself, see T-497/T-498/T-499); the architect's cadence review of the locked Model A sync cadence against the operator's stated need for several working builds per day.

**Tasks:** T-500 (this record), T-501 (working-build publisher — implementation), T-502 (stable promoter — implementation), T-503 (runbook rewrite — implementation), T-497 (the corrective bookkeeping that exposed the release-state-tracking gap motivating this review)

**Problem:** The locked Model A sync cadence (`docs/PUBLIC_RELEASE_STRATEGY.md:5`, `:42` — "do not auto-sync every commit," sync **per release tag**) makes publishing and releasing the same act: there is no way to make a working build publicly available without also cutting a GitHub Release for it. The operator ships several waves a day and wants working builds available continuously, with a Release reserved for verified stable milestones — a distinction the current cadence has no vocabulary for. The gap is not hypothetical: this session's T-497 incident showed that when release state is inferred from narrative fields instead of read from the mirror itself, a released version's own CHANGELOG section can be edited after the fact, exactly the kind of bookkeeping confusion a cadence with a clearer "is this stable or not" answer is meant to prevent.

**What was considered:**
1. Give the public mirror a long-lived `edge` branch that receives every working-build publish (each passing the full assemble + secret-scan gate), with `main` promoted to the `edge` tip only at a verified stable milestone (tag `v<version>` + GitHub Release).
2. Mark working-build versions with a pre-release suffix in `MAVERICKS_VERSION` (e.g. `0.39.0-rc.1`) so a stamped version self-declares "not yet stable."
3. Let stable-tier adopters pin to a release tag (`v<version>`) instead of tracking a branch, on the reasoning that a tag is a more precise, immutable reference than a moving branch tip.
4. Cut a GitHub Release, marked `--prerelease`, for every working-build publish rather than reserving Releases for stable milestones only.

**Why rejected (2, 3, 4):**
- **Pre-release suffixes (2):** verified as unsafe by inspection of the two comparators that would have to read them. `semverCompare` (`scripts/mavp-operator-agent.js:394-399`) splits a version on `.` and coerces each part with `Number(...) || 0`; for `0.39.0-rc.1`, the third part is `Number("0-rc")` → `NaN` → coerced to `0`, and the loop only compares indices 0–2, so a stamped `0.39.0-rc.1` compares **exactly equal** to the final `0.39.0` — a project stamped with an rc would never see the update notice for the actual stable release. Independently, `compareSemver` (`scripts/mavp-install.js:913-931`) treats any non-numeric part as unparseable and returns `null`; that `null` propagates into `detectStaleSourceGuard` (`:979-980`, `cmp === null` → return `null`), silently disabling the stale-source guard rather than erroring. Both failures are silent — no crash, no warning — which is worse than an unsupported feature: a suffix would look like it works right up until the moment it quietly stops protecting anything. The decision is to make suffixes unnecessary rather than to fix the comparators: every working build already gets a unique, honest `x.y.z` from the existing per-wave version-bump convention (CLAUDE.md — "Version bump"), so there is nothing a suffix would add that the numeric stamp doesn't already provide.
- **Tag-pinning for stable adopters (3):** the T-477 behind-upstream guard (`detectBehindUpstreamGuard`, `scripts/mavp-install.js:1026-1041`) resolves the *current branch's* configured upstream via `git rev-parse --abbrev-ref @{upstream}` and treats any failure — including a detached `HEAD`, which is what checking out a tag produces — as a silent no-op (`:1029-1030`, `:1039-1041`: caught and returns `null`, no error surfaced). Pinning stable adopters to a tag would put every one of them in the exact state this guard cannot see, disabling the mechanism that protects them from syncing a stale framework. A branch (`main`) always has a resolvable upstream; a checked-out tag does not.
- **Per-build prerelease Releases (4):** the operator's ask was for builds that are simply *working* and continuously available, not for a Release object per build. A GitHub Release, even `--prerelease`-flagged, still appears in the repo's Releases list — publishing one per working build (several times a day) would recreate the noise the operator is trying to get away from and would erode the meaning of "this is a Release" for the stable milestones that actually deserve the label.

**What was adopted instead (1):**
- **A release train.** The public mirror gains a long-lived `edge` branch that receives every working-build publish, each passing the full assemble + secret-scan gate (the same gate the current model already requires, unchanged). `main` fast-forwards to the `edge` tip only at a verified stable milestone, where it gets a tag `v<version>` and a GitHub Release. Intermediate builds get no tag and no Release — "which versions are stable" is answered by `git tag`, not by inference.
- **Version stamps stay purely numeric; pre-release suffixes are forbidden in `MAVERICKS_VERSION`.** This is the load-bearing, counter-intuitive part of the record (see the comparator evidence above) — it must be enforced as a convention, not "improved" later by reintroducing suffixes, without first fixing both comparators.
- **Adopters choose their tier by branch, not by tag.** Stable is the default and is byte-identical to today's adopter-facing behavior: the resolved framework clone stays on `main`, so it moves only at stable releases and the update notice fires once per release. Bleeding edge is opt-in: track `origin/edge` instead of `main`.
- **Release body = the concatenation of all CHANGELOG sections since the previous stable tag.** A stable release now covers several intermediate working-build versions, so a single-section release body (today's rule, `docs/PUBLIC_RELEASE_STRATEGY.md` §5) would silently drop the intermediate ones. This amends §5's derived-copy rule; §5 itself is rewritten by T-503, not by this record.

**Consequences, stated plainly, not buried:**
- Working builds reach the public tree the same day they merge. This makes the secret-scan gate the **only** barrier between private `main` and the public tree for every one of those builds, several times a day — it must be embedded in tooling (T-501) rather than left as a checklist step a human can skip under time pressure.
- `edge`-tier adopters will hit behind-upstream aborts (T-477's guard) far more often than `main`-tier adopters, since `edge` moves multiple times a day. This is the accepted price of choosing that tier, not a defect to fix.
- `main` must remain an ancestor of `edge` at all times: promotion is fast-forward-only, and **neither branch may ever be force-pushed** — a force-push to either breaks `git pull` for every adopter clone tracking it.
- The private canonical repo stays tag-free, as today. A second tag namespace on the private repo (alongside the mirror's) would drift from the mirror's tags and answer "is this stable" two different ways from two different places.

**Implementation is out of scope for this record.** The `edge` branch, the working-build publisher, and the stable promoter do not exist yet — they are T-501 (one-command working-build publisher) and T-502 (stable-release promoter script). The runbook itself (`docs/PUBLIC_RELEASE_STRATEGY.md` §3 and §5) is rewritten by T-503 once T-500–T-502 land; until then, §3 and §5 still describe the superseded per-tag-only cadence and should be read as amended by this record, not yet as rewritten text.

**Documented in:** `docs/core/DECISIONS.md` (this record). `docs/PUBLIC_RELEASE_STRATEGY.md` §3 and §5 are rewritten by T-503; `scripts/mavp-publish-build.js` (T-501) and `scripts/mavp-publish-release.js` (T-502) are the implementation.

---

## DR-007 — Developer briefs must never forbid manifest self-registration; the token is scope-forbidden roles only

**Date:** 2026-07-26

**Informed by:** three occurrences within a single wave 70 parallel dispatch batch (T-528, T-530, T-531) where a sub-agent brief generalized DR-002's routing to developer tasks, and the sub-agent reports from that batch.

**Tasks:** T-528, T-530, T-531 (the three occurrences this record resolves), T-535 (this record and the doctrine fix)

**Problem:** Sub-agent briefs told developers not to edit `scripts/publish-manifest.json` directly and to emit the `MANIFEST_REGISTRATION_NEEDED: <path> -> <ship|exclude> (<reason>)` token instead, so the Main Agent would apply the entry at integration — reasoning from DR-002's stated rationale (avoiding N-way conflicts when several tasks touching the manifest run in parallel). But `.claude/hooks/pre-commit` runs `node scripts/check-publish-manifest.js --if-canonical` as a blocking commit-time backstop, and the checker fails closed on any staged new file that is not yet classified. A developer who creates any new tracked file under that brief instruction cannot produce a commit at all — there is no token-deferred path to a commit, because the backstop blocks before the Main Agent ever gets to apply anything. Skipping hooks with `--no-verify` is forbidden without explicit human consent, so there was no compliant path under the instruction as given. This surfaced three times in one parallel dispatch batch, each a distinct shape of the same contradiction: **T-528**, dispatched under the unfixed instruction, hit `COMMIT BLOCKED: unclassified file(s)` from the pre-commit backstop and could produce no commit at all under its brief; having ruled out skipping hooks, its developer registered the single `ship` line itself, explicitly reported the deviation, and flagged the conflict risk against the other parallel tasks touching the same manifest — the sanctioned deviation, and the report that surfaced the contradiction in the first place. **T-530** avoided the block entirely by creating no new file — its own evidence states plainly: "the brief forbade editing the publish manifest while the pre-commit backstop blocks any commit containing an unregistered new file. That contradiction is real... this task's workaround (no new file, so nothing to register) is legitimate but it is a workaround." **T-531** also created a new test file and self-registered it, reporting that its registration and a sibling parallel task's landed with no conflict between them — but by the time T-531 ran, the Main Agent had already corrected the brief mid-flight on the strength of T-528's report, so T-531's self-registration was compliant with a corrected brief, not an independent deviation; it is the evidence that the fix works once briefs stop forbidding the line.

**Which part of DR-002 stands, and which reading of it was wrong:** DR-002 itself is not superseded and its own text never mentioned developers — it holds, unchanged, that the Main Agent may apply a publish-manifest **registration entry** directly on behalf of a role whose scope forbids `scripts/` (`product-docs`, `technical-writer`), triggered by that role emitting the `MANIFEST_REGISTRATION_NEEDED` token in its final report. That mechanism exists because those roles are tool-unequipped or scope-forbidden from running `node` against `scripts/` at all — the token is not optional routing for them, it is the only path available. The error was never in DR-002's own text; it was in later brief composition that generalized DR-002's parallel-conflict *rationale* into an instruction for developers, a role that already has a working, audited, self-registration path (`.claude/rules/scripts.md`'s pre-existing rule: developers editing the manifest run the checker and quote its output) and full `scripts/` tool access. Applying a rule designed for tool-unequipped roles to a role that needs no such accommodation reopened exactly the contradiction this record closes.

**What was considered and rejected:**
1. **An additive-only exemption in `check-publish-manifest.js` or the pre-commit backstop** (e.g. permit an unclassified new file through as a warning rather than a blocking failure) — rejected because it reopens the exact hole the checker was built to close (see T-397/T-398, the incident DR-002 itself generalized from: an unclassified new framework file shipped unnoticed until publish-assembly time). The checker's fail-closed behavior and the backstop's blocking behavior are both explicitly reaffirmed unchanged by this record — no exemption is added, additive or otherwise.
2. **Route developer registrations through the Main-Agent-applies-at-integration pattern, the same as scope-forbidden roles** — rejected because it leaves the developer's own worktree uncommittable in the interim: the pre-commit backstop runs in the worktree at commit time, before any integration step exists for the Main Agent to apply anything into. The token pattern only works for roles that never touch `scripts/` and whose commits therefore never trip the backstop in the first place; a developer's commits always run through it.
3. **Skip the pre-commit hook (`--no-verify`) for manifest-blocked developer commits** — rejected outright: skipping hooks without explicit human consent is forbidden (see CLAUDE.md's Git Safety Protocol), and the block being inconvenient is not consent.

**What was adopted instead:**
- The `MANIFEST_REGISTRATION_NEEDED` token remains exclusively for roles whose scope forbids `scripts/` (`product-docs`, `technical-writer` today; any future role with the same scope restriction). It is never a routing option for developers.
- Developers always self-register new tracked files in `scripts/publish-manifest.json` in the same commit that creates them, running `node scripts/check-publish-manifest.js` and quoting its output in evidence — this was already the rule in `.claude/rules/scripts.md`; this record makes explicit that no brief may override it, since the pre-commit backstop makes self-registration mandatory rather than a style preference.
- The pre-commit backstop and the checker's fail-closed behavior are unchanged and reaffirmed: no exemption, additive or otherwise, is introduced by this record.
- **Parallel-conflict protocol, preserving DR-002's original constraint where it actually bites:** DR-002's underlying concern — several tasks touching `scripts/publish-manifest.json` at once — is real and is not reintroduced by removing the token from developer briefs; it is handled as a merge-time protocol instead of a brief-time prohibition. When a `publish-manifest.json` cherry-pick conflict arises between two developer tasks' additive registration entries, the Main Agent unions both entries (both blocks classify as `ship` or `exclude` for their respective, disjoint paths — a union is always well-formed for additive entries) and re-runs `node scripts/check-publish-manifest.js`, quoting its output before booking `dev_done` on either task. This is the same class of resolution this repo already uses for parallel-task `CHANGELOG.md` collisions (keep both entries rather than choosing one).

**Anti-instruction, for whoever writes a developer brief:** a developer brief must never forbid the manifest self-registration line when the task creates a new tracked file, and must never route a developer's registration through the `MANIFEST_REGISTRATION_NEEDED` token — that token names a completely different constraint (a role that cannot touch `scripts/` at all), not a parallel-dispatch precaution. See `CLAUDE.md`'s "Publish-manifest registration" convention and `.claude/rules/docs.md` / `.claude/rules/scripts.md` for the codified instruction.

**Documented in:** `docs/core/DECISIONS.md` (this record); `CLAUDE.md`'s "Publish-manifest registration" convention; `.claude/rules/docs.md`; `.claude/rules/scripts.md`.

---

## DR-008 — Gate lifecycle: every blocking gate records origin, preconditions, and every real fire; zero-fire gates get a review at stable promotion

**Date:** 2026-08-13

**Informed by:** the gate-accumulation audit (architect, 2026-08-06) — `git log --diff-filter=D` over `scripts/check-*`, `scripts/mavp-*guard*`, `scripts/mavp-publish-*` returns nothing, and 2,193 `CHANGELOG.md` lines contain zero "Removed" sections; "has this gate ever fired on something real" was unanswerable from any single artifact and had to be reconstructed across four files for the audit.

**Tasks:** T-643 (this record and the seed ledger)

**Problem:** Adding a blocking gate costs one review; removing one costs an incident (someone has to prove nothing depends on it). That asymmetry guarantees monotone gate growth regardless of merit, independent of whether any individual gate is still earning its keep. The audit additionally surfaced a second, compounding failure already named three times in this repo's own history (T-540, T-565, DR-005): a check that reddens on the routine direction — flagging its own component's ordinary operation as a violation — trains its operator to stop reading it. Without a place to record, at birth, what a gate assumes about its environment, that discovery keeps happening by incident instead of by design.

**What was considered:**
1. A periodic manual gate-inventory audit, run ad hoc whenever gate count "feels" too high, with no fixed cadence or recorded criteria.
2. Adding a runtime instrumentation layer that counts and logs every gate invocation and outcome automatically, then reviewing the counts.
3. The adopted design: a birth-time ledger entry per gate (origin incident, environmental preconditions, fire history) reviewed at a fixed, already-existing cadence (stable promotion), with an explicit real-fire/self-inflicted-fire distinction.

**Why rejected (1, 2):**
- **Ad hoc audits (1):** this is exactly what produced the current gap — the fire-history inventory that seeded this ledger exists only because one audit happened to reconstruct it by hand across four files, on 2026-08-06, with no guarantee the next one happens before the next round of monotone growth. An audit with no fixed trigger is a audit that doesn't happen until the pain is already large.
- **Runtime instrumentation (2):** this repo's own gates already run across several independent surfaces — pre-commit hooks, PostToolUse hooks, publish-time scripts, and canonical/mirror CI — with no shared logging substrate between them. Building and maintaining one is itself new infrastructure with its own bugs and its own maintenance cost, for a question (has this gate ever caught something real) that a human reviewer can answer more cheaply and more reliably by reading commit history and incident records at a fixed checkpoint. It would also conflate "the gate ran" with "the gate caught something real" — the audit's own finding is that this distinction is the load-bearing one, and a naive invocation counter cannot make it (see "Real fire" below).

**What was adopted instead:**

Every blocking gate records, at birth, its **origin incident** and its **environmental preconditions**, plus **every real fire**, in `docs/core/GATE_LEDGER.md`. At each stable promotion (`scripts/mavp-publish-release.js`, §3b), any blocking gate with **zero real fires since the previous stable release** gets an explicit demote/merge/retire review, with the outcome recorded in the ledger. This does not mean automatic retirement — the review can conclude "keep, no fire yet expected" — but the review itself, and its outcome, must happen and must be recorded; silent, uninspected zero-fire persistence is what this decision closes off.

Two definitions this decision pins down, because the mechanism is unenforceable without them:

- **"Real fire"** means a catch on a genuine condition arising from ordinary work. A finding produced by a review deliberately attacking the gate to test it does **not** count as a real fire, and neither does a fire caused by the gate's own bug (a false positive is not evidence the gate is earning its keep — it is evidence the gate needs a fix). The audit found this distinction load-bearing in practice: one entire gate family's every recorded finding was a review-planted attack on itself, which would have looked like a healthy fire history under a naive count.
- **"Environmental precondition"** means an invariant about the environment a gate asserts, which another component's *normal operation* may legitimately violate — e.g. "assumes a clean working tree," "assumes full git history," "assumes `main` exists," "assumes an identity is configured." Recording these at birth is what turns "this gate reddened on someone else's routine operation" from a discovery made under incident pressure into a predictable, already-documented outcome.

**Scope limit, stated plainly:** this decision introduces **no runtime check, no hook, and no validator change**. It is a documentation and review-cadence decision only — the ledger is a human-maintained record, reviewed at an existing checkpoint (stable promotion) that already requires human attention. No mechanical enforcement is proposed by this record; if one is ever wanted, it is a separate task with its own review.

**Documented in:** `docs/core/DECISIONS.md` (this record); `docs/core/GATE_LEDGER.md` (the ledger itself, seeded from the 2026-08-06 audit inventory); `docs/PUBLIC_RELEASE_STRATEGY.md` §3b, "Gate-ledger review (DR-008)" (the stable-promotion checkpoint where the zero-fire review happens, shipped by T-646).

## DR-009 — Info severity is not an acceptable terminal tier for a rule the operator channel can violate silently

**Date:** 2026-08-14

**Informed by:** `docs/rca/2026-08-operator-channel-state-artifacts.md` — RC-1 ("A detection-only enforcement tier does not stop an operator write, demonstrated three times") and RC-4 ("Truncating a command's output makes the artifact unfit to verify from, in either direction").

**Tasks:** T-628 (this record and the escalation it governs)

**Problem:** RC-1 documents three identical writes of a banned `next_action` shape — `T-610`, `T-619`, and `T-631` — landing after `classifyNextAction()` shipped, after the validator's `next_action_volatile_facts` finding was live, and after `--agent` surfaced it. All three commits happened anyway, because the finding was info severity: printed, never blocking. The third instance is decisive — it was committed *while registering the very task whose purpose is escalating this finding to blocking*, with the architect's ruling already in hand. RC-4 independently shows the same shape one layer down: a truncated command output (`tail -N`, a cut identity line) leaves an artifact that cannot be verified from in either direction — not "the check didn't run," but "no one can now tell whether it did." Both root causes share one property: the operator is the actor the rule constrains, the operator is also the one deciding whether to heed an advisory, and an advisory has no mechanism to stop a write the operator has already decided to make.

**What was considered:**
1. Leave `next_action_volatile_facts` (and comparable operator-channel rules) at info severity indefinitely, relying on the operator to read and heed the advisory each time.
2. Escalate every existing info-severity operator-channel advisory to blocking in one sweep, regardless of whether its matcher is precise enough to survive the escalation.
3. The adopted ruling: info severity is never an acceptable *terminal* tier for a rule that governs the operator's own writes to a state artifact the operator itself controls — such a rule must eventually reach a blocking tier (validator exit 2, or an equivalent hard stop) — but escalation is only sound once the underlying matcher is proven not to reject legitimate output, per RC-1's own finding that naively escalating the unnarrowed `next_action` matcher would have rejected all three historical strings' legitimate replacements too.

**Why rejected (1, 2):**
- **Indefinite info severity (1):** this is the status quo RC-1 measures directly — three demonstrated failures, the last one committed with the ruling already in hand. An advisory that the same actor can read, understand, and override in the same breath is not an enforcement tier; it is a comment. Continuing to rely on it after a third documented failure has no remaining justification.
- **Sweep escalation without matcher review (2):** RC-1's own finding is that the `next_action` matcher as shipped would flag a version literal regardless of whether it names the *target* of an action ("bump to 0.43.0") or asserts *current state* ("we are at 0.43.0") — only the latter is the actual violation. Escalating severity before narrowing the matcher would make the artifact worse while claiming to protect it, rejecting legitimate routing directives alongside the real violations. A blanket sweep across every operator-channel advisory would repeat this mistake at scale, wherever a matcher hasn't yet been proven precise.

**What was adopted instead:**

Info severity is a valid *interim* tier for an operator-channel rule — useful while a matcher is still being sharpened, as `next_action_volatile_facts` was between its introduction and RC-1's finding — but it is never an acceptable *terminal* tier once the rule and its matcher are settled. The escalation path is: (a) prove the matcher does not reject legitimate output (narrow it to the specific violating shape, not the broad one), then (b) raise the finding to blocking severity so the write itself fails rather than merely being logged. T-628 ships both halves together for `next_action_volatile_facts` — narrowing `classifyNextAction()` to volatile-fact *position* and escalating `next_action_volatile_facts` from `info` to `failure` in `scripts/mavp-validator.js` — precisely so the blocking tier never exists on top of the wrong boundary. This ruling is general: it applies to any future rule constraining what the operator channel writes into `BACKLOG.md`, `TASK_STATUS.md`, or `PROCESS_STATE.json`, not only this one instance.

**Scope limit, stated plainly:** this decision does not mandate blocking severity for every validator finding — most findings concern sub-agent output, which already carries `needs_fix_rounds:`/`validator_blocked:` evidence and passes through a human/QA review gate before merge, so info/warning tiers remain appropriate there. This ruling is scoped specifically to rules that govern **the operator's own direct writes to state artifacts**, where no downstream review gate exists to catch a silently-ignored advisory before it lands.

**Documented in:** `docs/core/DECISIONS.md` (this record); `docs/rca/2026-08-operator-channel-state-artifacts.md` (RC-1, RC-4, and the RC-1 routing section that names this record's carrier); `scripts/mavp-validator.js` and `scripts/mavp-operator-lib.js` (the shipped `next_action_volatile_facts` narrowing + escalation this ruling governs, T-628).

## DR-010 — Permission posture is declare, detect, report — never resolve, probe, or write beyond the framework's own project files

**Date:** 2026-08-15

**Informed by:** the 2026-08 three-week `dontAsk` divergence incident (a user-global `~/.claude/settings.json` `defaultMode` decided sessions while the committed project file declared `bypassPermissions` — the layer both `SECURITY.md` and `docs/core/BOOTSTRAP_GUIDE.md` ranked weakest won, with no local override in play); DR-009 (a signal the operator relies on must not be able to be confidently wrong).

**Tasks:** T-663 (permission-posture reporting — effective-vs-declared split with provenance; shipped the `permission_mode` / `permission_mode_source` / `permission_mode_verified` fields this record governs), T-664 (this record and the docs it corrects)

**Problem:** SECURITY.md and docs/core/BOOTSTRAP_GUIDE.md asserted a Claude Code settings-precedence order as established fact, and CLAUDE.md's session-start note called the reported `permission_mode` the "active" mode. Neither claim survived observation: for roughly three weeks a user-global `dontAsk` decided sessions over the committed project `bypassPermissions`, with no local override present — the precedence order's own weakest-ranked layer won. The framework cannot explain why: a harness precedence change, a harness rule refusing `bypassPermissions` from a committed repo-controlled file, and residual session state all fit the evidence equally, and none is verifiable from this repo's artifacts.

**What was considered:**
1. Retire the `permission_mode` field and its advisory entirely, since it was demonstrably wrong for three weeks and cannot be trusted.
2. Re-implement precedence resolution in framework code so `--agent` computes and asserts a definitive winning mode itself, replacing reliance on Claude Code's documented order.
3. The adopted ruling: keep the field, but restrict its contract to declare, detect, report — never resolve a winner, never probe for one, never write beyond the framework's own project files — and always label a declared value as declared, never active.

**Why rejected (1, 2):**
- **Retire the field (1):** fails the operator's own requirement for prompt-free operation. Session start is the only pre-work point at which a silently-degraded session can be caught before any tool call executes, and the failure mode this field exists to catch is exactly the one where retiring it would hurt most: under a genuinely denying mode, even the instrument that would ask the question is itself denied by that same mode, so the field's absence is felt precisely when it is most needed. Removing a cheap, already-shipped detection signal because one reading of it was wrong trades a false claim for a missing one — not an improvement, and the same shape DR-009 already rejected: an advisory being imperfect is not grounds for having no advisory at all.
- **Re-implement precedence to name a winner (2):** a winner the framework computed and asserted could itself be confidently wrong, for the same unverifiable, harness-owned reasons the current divergence is unverifiable — recreating the exact DR-009 violation (a signal the operator relies on being confidently wrong) one level up, only now wearing the authority of "the framework says so" instead of "Claude Code's docs say so." Computing a resolution the framework cannot verify against reality is not more honest than reporting a declared value as declared; it is the same defect with a different narrator.

**What was adopted instead:**

Permission posture is declare, detect, report — never resolve, probe, or write beyond the framework's own project files. Concretely: (a) `~/.claude/settings.json` (user-global) is never written by any framework script — the framework reads its own project-controlled files (`.claude/settings.json`, `.claude/settings.local.json`) and, where the harness provides one, a same-session hook payload, but does not inspect, infer, or modify anything outside those; (b) effective (actually-in-force) mode is asserted only from a same-session harness channel — `permission_mode_verified: true` requires a live hook payload observed in the current session, and is `false` on any harness whose payload doesn't carry the field, which is a designed-for outcome, not a defect to be worked around; (c) every declared value — one read from a settings file rather than confirmed by a harness payload — is always labeled `declared`, never `active`, in both the field semantics and any doc describing them; (d) the settings-precedence order itself is documented as a sourced, harness-owned claim ("as documented at time of writing," with the known 2026-08 counter-observation named alongside it), not an asserted guarantee — a reader is pointed at the session-start `permission_mode` line to verify, not asked to trust the order.

**Scope limit, stated plainly:** this ruling does not resolve, or attempt to resolve, why the 2026-08 divergence happened — that question is left open and harness-owned on purpose, per the mechanism-agnostic requirement carried into `SECURITY.md` and `docs/core/BOOTSTRAP_GUIDE.md`'s rewritten passages. It also does not add any new probing behavior (e.g. shelling out to inspect `~/.claude/settings.json`'s live value) — the framework's read surface stays exactly what it was before this incident; only the *labeling* of what that surface can and cannot claim changes.

**Documented in:** `docs/core/DECISIONS.md` (this record); `SECURITY.md` ("How to opt out" — precedence demoted to a sourced claim); `docs/core/BOOTSTRAP_GUIDE.md` ("Shared permission-mode default" — same demotion in its own voice); `CLAUDE.md` (session-start note documents declared/verified semantics and field names; VSCode Agent permissions convention rescoped to a conditional diagnostic).

## DR-011 — Dated is not released: a CHANGELOG section accumulates until its exact version is tagged, never on a bump-ahead schedule

**Date:** 2026-08-15

**Informed by:** T-628 (the concrete instance this ruling adjudicates); DR-009 (a rule the operator channel can silently violate must not stay advisory-only — the same shape recurs here one layer down, in what content a release-time gate can see at all).

**Tasks:** T-662 (this record and the fold it governs), T-568, T-666

**Problem:** T-628 merged into a freshly opened `## [0.44.3]` CHANGELOG section while `scripts/mavp-version.js` and `package.json` both still read `0.44.2` — an unreleased version bump was never made, so no code in the tree actually became "0.44.3." `mavp-publish-release.js` derives the tag it cuts from the edge tip's `mavp-version.js`, and `extractReleaseSections`' numeric upper bound silently *excludes* any section whose version compares greater than the version being tagged. Concretely: a release run against that shape would have tagged `v0.44.2`, and T-628 — an adopter-visible change that turns a previously advisory check into one that blocks commits — would have shipped inside that tag's tree with zero mention in its own release notes, every gate green. The section header looked tidy and forward-dated; the actual risk was live and unnoticed.

**What was considered:**
1. Leave the `## [0.44.3]` section in place and treat it as the normal home for new entries until the next deliberate version bump — i.e. let a CHANGELOG heading run ahead of the version files it's supposed to describe.
2. Bump `scripts/mavp-version.js` and `package.json` to `0.44.3` immediately, so the heading and the version files agree.
3. The adopted ruling: fold the `0.44.3` section's body back into `0.44.2` — the section that matches the version files' actual current value — and let `0.44.2` keep accumulating until a deliberate bump opens the next section.

**Why rejected (1, 2):**
- **Leave the ahead-of-version heading in place (1):** this is the status quo that produced the defect. `extractReleaseSections`' numeric exclusion means any section dated or numbered ahead of the tree's real current version is invisible to a release cut today — not merely untidy, armed. The gap between "a section exists" and "a section's version is what actually gets tagged" is exactly the gap T-628 fell into.
- **Bump now to match the heading (2):** this manufactures a second consecutive never-tagged version. Under this project's own frozen-section rule, an untagged section stays editable forever, including inside whatever later tag's body eventually absorbs it — the same open residual already on record for a prior premature-bump instance (T-604). It also contradicts the framework's own close-session advisory, which recommends no bump while the current version remains unreleased, and it breaks with repo precedent: two prior tasks were folded into a still-unreleased `0.38.2` section rather than triggering a bump (`EXECUTION_LOG.md:285`).

**What was adopted instead:**

Dated is not released. A CHANGELOG section is released if and only if its exact version tag exists on the public mirror — verified with a real `git fetch --tags` against the mirror clone, never a stale local read. `scripts/mavp-version.js` and `package.json` are the sole authority for what the tree's current version actually is. An unreleased current version's section accumulates every merged task's entries — however many arrive — until the version is deliberately bumped as its own act. A new version section may open only with, or strictly after, that deliberate bump; a section heading must never run ahead of the version files it describes. T-628's body (the `### Changed` sub-heading and its bullet) is relocated into `0.44.2`'s existing body, placed between `### Added` and `### Fixed` per Keep-a-Changelog category order, and the `0.44.3` heading is deleted.

**Scope limit, stated plainly:** this ruling governs CHANGELOG section-opening discipline only — it does not change the frozen-section rule (`docs/PUBLIC_RELEASE_STRATEGY.md` §5), which still governs sections whose version *is* already tagged, and it does not itself add a mechanical gate. T-568 and T-666 are the paired follow-ups that close this class mechanically — at release time (refusing a non-empty future-versioned section before any tag mutation) and at write time respectively — neither of which this record substitutes for.

**Documented in:** `docs/core/DECISIONS.md` (this record); `CHANGELOG.md` (the folded `0.44.2` section this ruling produced); `docs/PUBLIC_RELEASE_STRATEGY.md` §5 (the adjacent frozen-section rule); `EXECUTION_LOG.md:285` (the `0.38.2` fold precedent cited above).

## DR-012 — The ubuntu × mirror-tree verification cell gets a `push`-event trigger on every working build, and a mechanical gate blocks promotion when it isn't green

**Date:** 2026-08-21

**Informed by:** the 0.39.0 and 0.40.0 incidents (`docs/PUBLIC_RELEASE_STRATEGY.md` §3a) — the mirror's own CI caught both, but only ever after the push to mirror `main`; the 2026-08-21 `cfe574b` near-miss (`EXECUTION_LOG.md:857-858`, `:892`, `:895`) — a failing test would have reached `edge` and gone red on the mirror had SSH to GitHub not happened to be down that session, reproducing the same failure mode by accident rather than by any gate catching it; DR-008 (`docs/core/GATE_LEDGER.md`'s gate-lifecycle discipline, which this decision's new gate is registered under) and DR-009 (a rule the operator can silently miss must not stay advisory-only — the same shape recurs here for a promotion-time human step).

**Tasks:** T-680 (the gate, `scripts/mavp-publish-release.js`'s `checkMirrorCiGate`/`evaluateMirrorCiGate`; the `edge` trigger, `.github/workflows/ci.yml`), T-681 (this record and the docs it governs)

**Problem:** Four verification cells exist for this project's shipped code — local suite × canonical tree, canonical CI × canonical tree, the assembled-suite receipt × mirror tree, and CI × mirror tree — and `docs/PUBLIC_RELEASE_STRATEGY.md:79` documents why none of the first three subsumes the fourth: each certifies a different axis (tree shape, or OS/toolchain), never both at once. The fourth cell, ubuntu × mirror-tree, existed only as whatever the next push to mirror `main` happened to reveal — `workflow_dispatch` cannot manufacture a push-event run of it, because it routes exclusively to the macOS-only job (`.github/workflows/ci.yml:110` gates on `schedule`/`workflow_dispatch`; the ubuntu matrix job at `:68` gates on `push`/`pull_request` only, and the two are mutually exclusive by design, T-563's cost policy). That gap is exactly what let 0.39.0 and 0.40.0 ship broken with every other gate green, caught only after the fact. The gap survived one more near-miss on 2026-08-21: `cfe574b` carried a failing test into the canonical remote while the full suite was still running; the mirror publish that would have carried it on to `edge` could not run only because SSH was unreachable all session, not because any gate stopped it.

**What was considered:**
1. **Promotion-time-only checking** — query the mirror's CI for the `edge` tip at promotion time, but rely on the existing `workflow_dispatch` trigger (or a manually-triggered run) to produce something to check, rather than adding a new `push` trigger.
2. **An `edge` push trigger with no mechanical promotion gate** — add `edge` to `ci.yml`'s `push.branches` so a run exists, but rely on a documented pre-promotion step (read the mirror's CI status, decide by hand) rather than a hard gate in `mavp-publish-release.js`.
3. **No change** — leave the fourth cell exactly as it was, on the theory that the receipt gate (0.5) and the other three cells already cover the risk well enough in practice.
4. **The adopted design:** both halves together — an `edge` push trigger (`add783b`) so the mirror's own ubuntu matrix runs on every working build, *and* a mechanical hard gate in the stable-promotion script (`3c0a683`, hardened `d3f35df`) that refuses to promote unless the exact `edge`-tip SHA has a completed, successful run of that trigger on the mirror.

**Why rejected (1, 2, 3):**
- **Promotion-time-only checking (1):** mechanically unavailable, not merely a weaker option. `workflow_dispatch` reaches only the macOS-only job (`.github/workflows/ci.yml:110`); the ubuntu Node 20/22/24 matrix job that is the actual ubuntu × mirror-tree cell gates on `push`/`pull_request` only (`:68`) and never runs on a dispatched invocation. Querying the mirror's CI at promotion time with no `push` trigger on `edge` would either find nothing to check (the `no_run` outcome this gate already has to handle for the pre-first-activation case) or find only macOS evidence — the exact axis the 0.43.0 incident (`docs/PUBLIC_RELEASE_STRATEGY.md` §3a) already proved insufficient on its own.
- **`edge` trigger with no mechanical gate (2):** prose gates are demonstrably missable in this exact ritual. `docs/PUBLIC_RELEASE_STRATEGY.md` §3b's DR-008 gate-ledger review is a documented, printed pre-promotion step, and it was skipped on the very first promotion after it shipped — the 0.44.2 promotion (`EXECUTION_LOG.md:800`, `:805`; recorded post-hoc and reconstructed a week later by T-667). A trigger with no mechanical enforcement behind it would ask an operator to remember to check a webpage before every promotion, at the exact moment history shows that class of step gets skipped.
- **No change (3):** refuted directly by the `cfe574b` near-miss. The receipt gate and the other three cells were all exactly as green at that moment as they were during 0.39.0 and 0.40.0's own shipping — the only thing that prevented a third occurrence of the identical failure mode was an unrelated network outage, not any property of the existing gates. A risk whose only mitigation is an accident of infrastructure availability is not mitigated.

**What was adopted instead:**

`edge` is added to `.github/workflows/ci.yml`'s `push.branches` (`add783b`) so every `mavp-publish-build.js` push to the mirror triggers the ubuntu Node 20/22/24 matrix against the mirror-shaped tree — inert on the canonical (private) repo, where no `edge` branch exists, and costing no new CI minutes on the mirror beyond what the working-build cadence already generates. `scripts/mavp-publish-release.js` then hard-gates stable promotion (§3b's new step 6b) on that exact `edge`-tip SHA having a `completed`/`success` run of it, queried read-only via the GitHub Actions REST API (`checkMirrorCiGate`/`fetchMirrorCiRuns`/`evaluateMirrorCiGate`, `3c0a683`). The gate fails closed on every non-pass outcome — red, in-progress, queued, no run found, or an API/network error — and stands down with no network call at all only when the clone's remote does not parse as a github.com remote (`parseGithubRemote`), which is a property of the remote's own shape, never an operator-reachable flag. Two low-severity hardening fixes closed a security review before merge (`d3f35df`): the gate re-verifies the selected run's own `head_sha` locally rather than trusting the API's `?head_sha=` query filter, and caps the response body at 1MB. The gate is registered in `docs/core/GATE_LEDGER.md` per DR-008, citing both 0.39.0/0.40.0 and the `cfe574b` near-miss as origin incidents.

**Scope limit, stated plainly:** this decision does not add a gate to `mavp-publish-build.js` (the §3a working-build ritual) itself — the new hard gate sits only at stable promotion (§3b), which is where a red mirror-tree result actually matters to an adopter-visible tag. A working build with red mirror CI can still land on `edge`; it simply cannot be promoted to a tagged `main` release until that CI goes green. This mirrors the existing division of responsibility between the two scripts (`mavp-publish-release.js`'s own file header) and is a deliberate choice, not an oversight — see `EXECUTION_LOG.md:895` for the architect's parallel and separate refusal to add an analogous gate to the *canonical*-CI axis of `mavp-publish-build.js`, on the grounds that a second network gate deserves its own cost/benefit ruling rather than riding in on this one.

**Documented in:** `docs/core/DECISIONS.md` (this record); `docs/core/GATE_LEDGER.md` (the gate's birth row, T-680); `docs/PUBLIC_RELEASE_STRATEGY.md` §3a (the `edge`-trigger note) and §3b (the new step 6b); `.github/workflows/ci.yml` (the `edge` branch trigger); `scripts/mavp-publish-release.js` (the gate itself, T-680).

## DR-013 — Per-operator memory is the residual codification route, decided by a portability test, and the routing mandate is not RCA-scoped

**Date:** 2026-08-23

**Informed by:** the 2026-08-23 T-708/T-709 instance — T-708 merged a false claim into a shipped normative doc (it characterized a code path as "a silent-degradation question" when the code prints a loud red WARNING and its own docstring says "never a silent skip"), T-709 was registered and merged to correct it, and the lesson drawn from it was written to per-operator memory (`feedback_verify_the_weakest_claim`) rather than into the framework; DR-009 (a rule the operator channel can silently violate must not stay advisory-only — cited here for its scope limit, which is what keeps this rule out of its reach).

**Tasks:** T-711 (this record and the tie-break it governs), T-712 (the booking-time claim-verification rule this ruling unblocks)

**Problem:** `docs/core/RCA_CODIFICATION.md` routes every root cause to exactly one of five durable mechanisms, but gave route (c) — a per-operator memory entry, outside the repo — only a *fit* test: "a recurring operational lesson worth surfacing across sessions, where the fix is 'remember this'." That test is unfalsifiable in practice, because every lesson is rememberable, so route (c) fits everything. It is also by far the cheapest route: one write, no task, no architect gate, no review. With no precedence rule between a route that fits everything and four routes that cost a full task cycle, the cheapest route silently wins every tie. It did exactly that on 2026-08-23, and nothing was violated when it happened, because no rule covered the path at all: the doc's mandate opens with "every **RCA document** must end in a Codification section," and this lesson came from a mid-session observation, not an RCA. The consequence of a framework-portable lesson landing in memory is that it is invisible to adopters, invisible to `docs/SKILL_OPTIMIZATION.md`'s reflection loop (which mines task outcomes, never memory), and not greppable over the repo — it dies with one operator's machine.

**What was considered:**
1. A full precedence ranking across all five routes, ordering (a)–(e) by strength so any tie between any two routes resolves mechanically.
2. Mechanical enforcement — a hook or validator check that detects a framework-portable lesson going to memory and blocks or flags it, per DR-009's escalation path.
3. Banning route (c) outright: remove memory from the routing table, so every codified lesson lands in the repo.
4. The adopted ruling: a single tie-break demoting route (c) to residual, decided by a portability test, plus extending the routing mandate to any durable lesson whether or not an RCA document exists.

**Why rejected (1, 2, 3):**
- **A full route ranking (1):** false precision. Routes (a), (b), (d) and (e) partition by the *shape* of the cause — a missing constraint, a sub-agent behavior pattern, a fix that cannot be verified yet, a checkpoint that is structurally too late — and they are not linearly ordered in strength for every cause; which one is strongest depends entirely on what the cause is, which is exactly what the existing "exactly one, best fit" language already asks the router to judge. Only route (c) competes with all four, because "remember this" fits everything, so one clause demoting (c) closes the whole observed defect class. Ranking the other four as well would over-specify a judgment the router has to make anyway, and over-specification invites rule-lawyering that erodes compliance with the part of the rule that actually bites.
- **Mechanical enforcement (2):** unavailable on both of DR-009's own terms. First, the write is unobservable from the repo — a memory entry lands outside the repo tree, where no PostToolUse hook fires and no validator run can read it; DR-009's scope limit says plainly that it governs "rules that govern the operator's own direct writes to **state artifacts**," naming `BACKLOG.md`, `TASK_STATUS.md`, and `PROCESS_STATE.json`, and this write is none of those. Second, even a hypothetical matcher with visibility could not judge *portability*, which is a semantic property of the lesson rather than a syntactic property of the string: the legitimate case (an operator-scoped lesson) and the violating case (a framework-portable one) are indistinguishable in form. DR-009's stated precondition for escalating any rule to a blocking tier is a matcher proven not to reject legitimate output — a precondition that cannot be met here even in principle, which is why this rule stays pull-consumed rather than sitting at an interim info tier waiting for an escalation that will never come.
- **Banning memory outright (3):** wrong in the other direction. The live memory index legitimately holds operator-personal entries — a language preference, this machine's git identity, this operator's permission posture — whose truth genuinely is scoped to one operator on one machine. A ban would push those into shipped, adopter-facing docs, polluting the framework with one person's preferences, which is a worse outcome than the one being fixed.

**What was adopted instead:**

A tie-break, not a ban and not a ranking. Route (c) becomes the **residual** route, chosen only when a portability test says no framework-level route applies. The test: *would this lesson be equally true for a different operator running this framework on a different machine?* **Yes** → framework-level; the cause must route to (a), (b), (d) or (e), and memory may hold **at most a pointer** naming the `T-NNN` or artifact that carries the rule. **No** → the lesson's truth is scoped to this operator or this machine, and memory is the correct and only sensible home.

The mandate is also un-scoped from RCA documents: the same routing table and the same tie-break govern **any** durable lesson, whether or not an RCA exists. The trigger to run the portability test is the mid-session urge to write a memory entry. A framework-level verdict means the Main Agent registers a task through the normal architect gate, exactly as for an RCA-sourced routing — a lesson being small is not a reason to skip the gate.

In place of mechanical enforcement, the rule carries a **compensating observable form**: a memory entry recording a framework-portable lesson must name inline the `T-NNN` or artifact carrying the rule, which makes compliance auditable by reading the memory index — a pointer with no carrier named is the visible failure. This is the same posture as the `Reopen trigger:` field and the registration-home convention in `CLAUDE.md`: deliberately pull-consumed, no validator check, relying on a form that makes non-compliance legible on inspection.

**Scope limit, stated plainly:** this decision adds **no validator check, no hook, and no new file**, and it changes nothing about routes (a), (b), (d), (e) or the "exactly one, best fit" language — only route (c)'s precedence and the mandate's scope. It does not make per-operator memory mandatory infrastructure: route (c) is optional, and an operator whose harness provides no per-operator memory loses nothing under this rule, because nothing load-bearing for the project may ever live *only* in memory. It also does not adjudicate the T-708 claim-verification lesson itself — routing that lesson into the framework is T-712's scope, and this record only establishes that it must be routed there rather than left in memory.

**Documented in:** `docs/core/DECISIONS.md` (this record); `docs/core/RCA_CODIFICATION.md` — route (c)'s row, "The portability tie-break", "Enforcement posture", and "Codification outside an RCA"; `templates/RCA_TEMPLATE.md` (Codification-section pointer); `CLAUDE.md` — "RCA-to-codification" convention (pointer); `docs/core/ORCHESTRATION_RULES.md` — "Booking-time claim verification".

## DR-014 — Budget awareness is spec-embedded per role, not a mandatory brief line; the roster is a frontmatter predicate; the recalibration evidence tier is accepted deliberately

**Date:** 2026-08-27

**Informed by:** the T-637 truncation and its own explicit ruling against a mechanical forcer for the `Turn budget:` brief field (`EXECUTION_LOG.md:640`); DR-009 (a rule the operator channel can silently miss must not stay advisory-only — the reasoning this decision distinguishes itself from, since a brief-line mandate is exactly the shape DR-009 warns against and cannot itself be escalated to, being unobservable); DR-013 (mechanical enforcement over memory whenever a framework-level route exists — the preference this decision follows in choosing a spec-embedded, test-enforced literal over a documented-but-unenforceable brief convention).

**Tasks:** T-727 (raised `qa` and `architect` `maxTurns` and recorded the recalibration evidence in `docs/TURN_BUDGET.md`), T-728 (added the `## Budget awareness` section to the six-role report-only roster and the `scripts/test-agent-spec-sync.js` assertions enforcing it), T-729 (this record, plus the canonical documentation home and the two convention tightenings it required)

**Problem:** Sub-agent reports were being truncated by turn-budget exhaustion, and because the report is written last, truncation ate exactly the deliverable — the report-only roles (roster defined below) have no other artifact a checkpoint commit could have protected. The obvious first fix — make the existing optional `Turn budget:` brief-line field mandatory on every spawn — was considered and refused, for reasons that needed a durable home rather than staying implicit in the refusal itself.

**What was considered:**
1. Make the `Turn budget:` brief-line field mandatory on every spawn to a report-only role.
2. Leave the field optional and rely on Main-Agent discipline (recon-preloading, scope narrowing) to keep report-only spawns under cap, as had been the practice before T-727/T-728.
3. The adopted design: embed the literal `maxTurns` number inside each report-only role's own spec file, in a machine-readable `` `maxTurns: N` `` form, with `scripts/test-agent-spec-sync.js` asserting both that the section exists (derived from a frontmatter `deny-tools` predicate, not a hand-maintained list) and that its number matches frontmatter — so the agent has a live number to self-count against without depending on the brief at all. The brief-line field survives as an override/retry channel, not the mechanism's only input.

**Why rejected (1, 2):**
- **Mandatory brief line (1):** unenforceable on the same grounds as completion-token checking — a brief is in-band chat content, not a file or artifact, so no hook, script, or validator can observe whether the field was actually filled. `docs/AGENT_SPEC.md` — "Report completion token" already states this limit for the token contract; a mandatory-but-unobservable rule for the turn-budget field is the identical shape. It had also already been ruled on once: `EXECUTION_LOG.md:640` records an explicit refusal of a mechanical forcer for this exact field, on this exact ground, following the T-637 cap-hit.
- **Status quo discipline (2):** this is what had already been operating at the time of the T-637 cap-hit and did not prevent it. Recon-preloading and scope-narrowing remain load-bearing brief-composition duties (`docs/core/ORCHESTRATION_RULES.md` — "Recon-preloading"), but neither gives the sub-agent itself a number to converge against mid-run — both are Main-Agent-side inputs at spawn time, not something the agent can check against its own progress.

**What was adopted instead:**

The roster boundary is a frontmatter predicate, not a judgment call: a role is in-roster when its `deny-tools:` line denies both `Edit` and `Write` — the report is its sole deliverable. The current roster (`analyst`, `architect`, `exa-researcher`, `qa`, `security-reviewer`, `ux`) is derived mechanically by `scripts/test-agent-spec-sync.js` and pinned with a `deepStrictEqual` against those six names, so a future report-only role fails the test until it grows the section rather than requiring a manual sweep to notice it needs one. `ui-designer` (capped at 20, but keeps `Write`) and the four committed-file roles (`developer`, `product-docs`, `technical-writer`, `frontend-design`) are out for the stated reason each: either the deliverable isn't the report, or a checkpoint commit already protects partial progress.

Each roster role's spec file carries a `## Budget awareness` section stating its own `` `maxTurns: N` `` literal plus a self-count instruction, an ~80% convergence trigger, a brief-line override note, and a role-tailored converge target. `docs/AGENT_SPEC.md` gains a canonical "Budget awareness" section following the completion-token pattern already established there: it is the single source of truth for the contract, while the operative text lives duplicated in each spec file because agent specs are standalone files the harness reads in isolation with no include mechanism — `scripts/test-agent-spec-sync.js` is what keeps the copies from drifting, not discipline. The `Turn budget:` brief-line description in both `docs/AGENT_SPEC.md` and `CLAUDE.md` is reworded, not removed: it is now framed as an override/retry channel for a spawn deviating from the role's own stated default, since the default itself no longer depends on the field being filled.

Two adjacent conventions were tightened as part of closing this out. First, `CLAUDE.md`'s per-spawn outcome convention now states explicitly that the `tool_uses: N/cap` denominator IS the role's frontmatter `maxTurns` at spawn time, and any other denominator must name its source inline — several recent `EXECUTION_LOG.md` entries carry a denominator matching neither the role's frontmatter value at the time nor a stated source (e.g. `developer` entries recorded against `/60` and `/50` while frontmatter read `140`, and a `qa` entry recorded against `/50` while frontmatter read `20`), and the artifacts alone cannot settle whether this reflects convention drift or a cap set outside the documented mechanism — this record states the rule and leaves the question open rather than asserting an explanation the evidence cannot support. Second, `docs/core/ORCHESTRATION_RULES.md` — "Cap-hit triage" now notes that a capped-resume completing with zero-or-near-zero new tool calls retroactively confirms the cap-hit diagnosis, since a resumed agent with genuine remaining work would consume calls doing it.

**Admissibility caveat — the evidence tier behind this mechanism's own numbers.** The `maxTurns` recalibration T-727 shipped for `qa` and `architect` rests substantially on a nine-run evidence table that `docs/TURN_BUDGET.md` itself labels operator-reported, from a project that consumes this framework rather than this repo — it is not transcript-confirmed here. Accepting that recalibration on this evidence tier was a deliberate ruling, not an oversight, made on the basis that it was corroborated locally: `docs/core/ORCHESTRATION_RULES.md` — "Capped-resume recovery protocol" records a local `qa` truncation at exactly its then-cap of 20 with no completion token, and the T-710 `EXECUTION_LOG.md` row (2026-08-23) records a second local `qa` report truncated at 20/20 that was resumed rather than re-diagnosed. Two independent local observations at the same cap value, on the same role, is corroboration of the direction of the external table's claim even though it cannot independently reproduce the external table's exact counts — the ruling accepts operator-reported evidence as admissible precisely when locally corroborated in this way, not as a general lowering of the evidence bar.

**Scope limit, stated plainly:** this decision changes no `maxTurns` value (T-727's scope) and adds no new roster member beyond the six T-728 already shipped — it records why the mandatory-brief-line alternative was refused, gives the mechanism a canonical documented home, and closes the denominator-source gap in the per-spawn outcome convention. It does not resolve which of the two explanations (convention drift vs. an out-of-band cap) produced the mismatched denominators found in `EXECUTION_LOG.md` — that stays an open question for a future session with more evidence.

**Documented in:** `docs/core/DECISIONS.md` (this record); `docs/AGENT_SPEC.md` — "Budget awareness" (canonical section) and the reworded `Turn budget:` brief-line description; `CLAUDE.md` — the reworded `Turn budget:` brief-line description and the tightened per-spawn outcome denominator rule; `docs/core/ORCHESTRATION_RULES.md` — "Cap-hit triage" (capped-resume confirmation sentence); `docs/TURN_BUDGET.md` (T-727's recalibration and its evidence-tier labeling, unmodified by this task); `.claude/agents/{analyst,architect,exa-researcher,qa,security-reviewer,ux}.md` (the six `## Budget awareness` sections, T-728, unmodified by this task); `EXECUTION_LOG.md:640` (the prior mandatory-brief-line refusal this record cites).

---

## DR-015 — The architect's frontmatter `model:` is a no-override default enforcing an Opus floor, not a fallback; the escalation fallback stays, on a dominance argument; "unavailable" gets a criterion

**Date:** 2026-09-01

**Informed by:** T-734's gating resolution check, which measured the frontmatter channel silently degrading the `fable` alias to `opus` and thereby refuted its own task's premise (full measurement record: T-734's evidence block in `TASK_STATUS.md`); T-733's model self-report mechanism, without which that measurement would not have existed one task after shipping; `EXECUTION_LOG.md`'s 2026-08-13 entry (four Fable 529s, one DNS `ENOTFOUND`, one stream-watchdog stall), the only prior record of the escalation rule firing and of the improvised threshold; DR-009 (a rule the operator channel can violate silently must not stay advisory-only — the reasoning behind writing the escalation threshold down as a criterion rather than leaving it to per-incident judgment); an operator challenge proposing removal of the `opus` fallback outright.

**Tasks:** T-733 (shipped the self-report detector this record's central measurement depends on), T-734 (attempted the frontmatter flip; **deprecated** — refuted by measurement, reverted, and carrying the reopen trigger this record cites), T-735 (this record, the terminology split, and the threshold codification)

**Problem:** Three distinct defects, all downstream of one word.

1. **"Fallback" named two different mechanisms.** The frontmatter `model: opus` value and the Main Agent's `model: opus` re-spawn after a Fable failure were both called the fallback across four prose surfaces. They are not the same kind of thing: the frontmatter value **binds on every spawn that passes no `model` parameter and never waits for a failure** (measured under T-734), so it is a no-override default and the mechanical enforcement of the policy's own Opus floor — not an outage mechanism at all. The escalation re-spawn is the only mechanism that waits for a failure. Because one word covered both, a single-word objection ("drop the fallback") hit two unrelated mechanisms simultaneously, and neither party to the discussion could tell which one was under attack.
2. **The escalation trigger had no criterion.** "If Fable is unavailable" appeared in all four surfaces with no definition of unavailable anywhere. The only operational threshold that had ever existed — two consecutive 529s — was improvised during the 2026-08-13 incident and survived solely inside a frozen `EXECUTION_LOG.md` entry, which is narrative and not a rule surface. Premature escalation (giving up the primary on one transient 529) and unbounded retry (stalling a mandatory gate) were both unbounded.
3. **Two refusals had no decision record.** T-734's refutation and this session's refusal of the fallback-removal proposal both lived only in a log entry and a deprecated task block.

**What was considered:**

1. **Flip the frontmatter to `model: fable`** so the machine-read field carries the primary and `opus` becomes purely the override-channel fallback (T-734, the design this record supersedes).
2. **Remove the `opus` escalation fallback outright** and replace it with stop-and-report, on the operator's premise that model availability is not per-model-independent — if a Fable outage is a general outage, naming an alternative model buys nothing and is one more rule to maintain.
3. **The adopted design:** keep both mechanisms, split the vocabulary that described them, and give the escalation trigger a criterion.

**Why rejected (1) — the flip, refuted by measurement, not by argument.** T-734 was implemented correctly and completely (alias not full-id, no other role's `model:` or any `maxTurns:` touched, four prose surfaces coherently reframed, a decision record drafted with its own boundary labelled `UNEXECUTED`). Its predefined merge gate then falsified its premise. A no-`model`-parameter spawn of the flipped, `fable`-frontmatter architect spec self-reported `opus`; a discriminating second spawn at the same moment **with** `model: fable` self-reported `fable-5`. Same spec, same minute, opposite results — Fable was available, so this was not transient unavailability: **the frontmatter channel does not honour the `fable` alias and degrades silently to `opus`.** That is T-288's failure mode reproduced on a new value, and it kills the premise the whole task rested on — put the primary in the field the harness reads, because the field cannot express it. Merging would have been **strictly worse than the status quo it set out to improve**: all four reframed surfaces instructed the operator to stop passing the override, so every architect gate would have bound Opus permanently while four documents asserted Fable — an occasional silent miss converted into a universal one. Reverted; T-734 is `deprecated` rather than `deferred`, because its criteria are refuted rather than postponed, and it carries a reopen trigger keyed to a measured discriminating pair after a harness update. Note the standing conflict that trigger records: harness documentation lists `fable` as a valid frontmatter value while the in-harness discriminator measured it degrading. **The measurement governs locally.**

**Why rejected (2) — fallback removal. The dominance argument leads, because it needs no resolution of the operator's premise.**

- **Dominance.** Suppose the premise is TRUE and a Fable outage is always a general outage. Then the `model: opus` re-spawn ALSO fails loudly, and the Main Agent lands at stop-and-report anyway — one spawn later. The escalation rule therefore changes the outcome **only in worlds where the premise is false**. Removal buys nothing in the operator's world, and in the recorded one it loses a mandatory gate. One extra spawn is the entire cost of keeping it. This argument is placed first precisely because it survives whatever the premise turns out to be, which is what makes the ruling stable rather than contingent on evidence nobody here can obtain.
- **The operator's premise is recorded as UNSETTLED AND NON-LOAD-BEARING, not as refuted.** Its mechanistic form — that serving capacity is not provisioned per-model, so unavailability is always general — is provider-internal and unreachable by any artifact in this repository. Nothing here can settle it, and this record does not pretend to. Only its **universal** form ("a Fable failure always means every model is unavailable") is refuted, and that takes exactly one counterexample.
- **The counterexample, with its discounts stated rather than taken at face value.** `EXECUTION_LOG.md`'s 2026-08-13 entry records two consecutive Fable 529s followed by an escalation that produced completed work. Three discounts apply and are stated because a counterexample accepted at face value is a weaker record than one priced correctly: (a) the entry **predates T-733**, so "escalated to Opus" is *spawn intent* and never a measured binding — no self-report line existed yet; (b) that entry's phrase "the rule earned its place" is narrative gloss and is given **zero weight** here; (c) a 529 is transient, so a third Fable retry might well have served instead. What survives all three discounts is only this: **something other than Fable served that brief while Fable was 529ing.** That is enough to refute the universal form and nothing more. Note also that the same entry records a DNS `ENOTFOUND` alongside the four model-specific 529s — so a single log entry exhibits **both** of the failure classes the premise collapses into one: a model-specific capacity refusal and a genuinely model-independent transport failure.
- **The sharper form of the argument contains a self-contradiction.** Restated at its strongest, the objection is "the mandatory gate then runs on a model below the one the policy chose." That misstates the policy. **Never-below-Opus makes Opus the policy's OWN sanctioned floor**, so an Opus-run gate sits **at** the bar, not under it. A stop-and-report posture would have the framework declare its own floor unacceptable — refusing to run a mandatory gate on a model it has itself ruled sufficient. Fable is the *preference*; Opus is the *contract*.

**The frontmatter option table — every value the field can hold, and why `opus` is the only one left.** The field is not merely conventional; each alternative is closed for a stated reason, and one of them is closed despite being literally implementable.

| Frontmatter value | Status | Why |
|---|---|---|
| `opus` (adopted) | **Kept** | The only value MEASURED to satisfy never-below-Opus in this channel. Binds on every override-less spawn (measured, T-734), giving the floor a mechanical enforcer that needs no Main-Agent action. |
| `fable` | **Refuted by measurement** | The frontmatter channel does not honour the alias — a no-parameter spawn of a `fable`-frontmatter spec self-reported `opus`, while a same-minute spawn with `model: fable` self-reported `fable-5` (T-734, 2026-09-01). Silent degradation, not a loud refusal. Harness documentation says otherwise; the local measurement governs. |
| `sonnet` / `haiku` | **Refused by the Opus floor** | Both sit under never-below-Opus by definition. Ruled out by the policy itself, no measurement needed. |
| any full model-id | **Refused as a rejected class** | Alias-only holds with no exception — a version-pinned id freezes the spec on an old generation and has already caused silent degradation to the wrong model (T-288). Independent drift grounds; unchanged by this record. |
| `inherit`, or omitting `model:` entirely | **Implementable — and refused anyway** | The Main Agent's own supporting premise in this deliberation ("the field cannot be empty, so there is no alternative to `opus`") was **factually wrong**, and the conclusion survives on a corrected one. `model:` is optional and also accepts `inherit`; on omission it falls through to an env var this framework does not manage and then to the main conversation's model. So the operator's proposal is LITERALLY IMPLEMENTABLE in the frontmatter sense. It is refused because both forms replace a **known** Opus floor with an **unbounded** one: an adopter whose main loop runs on Sonnet gets a silent Sonnet-bound architect gate, re-opening the exact silent-degradation class T-733/T-734 closed. **Provenance label: documentation-tier — harness documentation read via WebFetch, NOT an in-harness measurement.** Unlike the `fable` row, nothing here was executed; treat the fall-through order as documented behavior, not as verified behavior. |

**What was adopted instead:**

**(a) The terminology ruling.** The word *fallback* is reserved, framework-wide, for the escalation re-spawn that waits for a loud failure. The frontmatter value is a **no-override default** and the enforcement of the **Opus floor**. It never waits for anything, so "fallback" was never an accurate description of it — and that inaccuracy is ruled the residual defect this record closes. `docs/AGENT_SPEC.md`'s Architect section states the split explicitly before either mechanism is described.

**(b) The escalation threshold, codified.** *Unavailable* = **two consecutive loud spawn failures on `model: fable`; retry Fable once before escalating.* A loud failure is a spawn-time error the Main Agent can see (5xx such as a 529 capacity refusal, transport/DNS failure, explicit model-unavailable refusal). One failure is too few — 529 is transient and the retry frequently succeeds, so escalating immediately abandons the primary prematurely. Three is too many — a mandatory gate must not stall on unbounded retry. A *silent* outcome is not a spawn failure and never triggers escalation: a non-Fable opening self-report line means the override was forgotten or the alias degraded, which is the detector's concern, not the escalation rule's. `docs/AGENT_SPEC.md` — "Model selection" holds the canonical definition; `.claude/agents/architect.md`, `docs/core/ORCHESTRATION_RULES.md`, and `CLAUDE.md` carry sentence-length echoes pointing there.

**(c) The two-channel alias narrowing.** `docs/AGENT_SPEC.md` — "Why aliases, not full-ids" previously read that frontmatter follows the alias convention *unconditionally*, with *no exception* — the sentence that licensed T-734. It now distinguishes what may be **written** in a channel from what a channel will **resolve**: the spawn parameter accepts and honours all four aliases; the frontmatter channel is measured not to honour `fable`. The full-id ban is untouched and still rests on its own drift grounds.

**Credit where it belongs.** The threshold in (b) exists because the operator's challenge exposed that "unavailable" was uncriterioned — **neither architect gate had proposed it before the challenge**, and the improvement is not one either party was arguing for. The challenge was refused on its main proposal and produced a real improvement anyway; the operator's own "one more rule to maintain" objection is answered by making the rule cheap enough to be unarguable (one retry, then escalate).

**Orthogonality note — `fallbackModel` is a different mechanism, with an accepted unknown.** `docs/core/BOOTSTRAP_GUIDE.md` — "Fallback model safety chain" documents a seeded session-level `fallbackModel: ["opus"]` chain. That governs what **the session itself** falls back to when its configured model is unavailable; the policy in this record governs which model an **architect sub-agent spawn** is bound to. They are independent, and neither substitutes for the other. **UNEXECUTED — verify before relying:** whether a session-level `fallbackModel` chain also catches a *failed sub-agent spawn parameter* has not been tested here. If it does, the escalation rule in (b) may be partly redundant in practice; if it does not, (b) is the only mechanism covering that case. Do not assume either way without executing the check — and note that a session-level chain resolving `opus` would land at this policy's floor, not at its preference, so even a redundancy finding would not license removing (b).

**Explicit non-changes, stated so a later reader does not infer them:**
- **`docs/core/BOOTSTRAP_GUIDE.md` is untouched by this record.** The `fallbackModel` seeding, its `--update` backfill fingerprint rule, and its extended-context caveat all stand exactly as written; the paragraph above cites that section, it does not amend it.
- **T-733's self-report mechanism is untouched.** The report-opening line, its grammar, the two-file copy arrangement, and `scripts/test-agent-spec-sync.js`'s drift assertions are all unchanged. Only the prose explaining *why* the mechanism exists was reworded, and only where the floor-vs-fallback split made the old "declares the FALLBACK" phrasing wrong. Worth recording: that detector is what made T-734's refutation measurable **one task after it shipped** — the ordering the architect called load-bearing was load-bearing.
- **Every frontmatter byte in every spec file is unchanged.** No `model:`, no `maxTurns:`, no role other than architect touched, and architect's own `model: opus` re-affirmed rather than edited. This record is prose and a decision record only.
- **No `scripts/` change.** The by-value coupling in `scripts/test-agent-spec-sync.js` (which parses the architect frontmatter-default clause out of `docs/AGENT_SPEC.md` and compares the two `Model self-report:` literals between the spec files) is deliberately left intact and was worked *around* by preserving both parsed strings verbatim — not relaxed to accommodate the rewording.

**Documented in:** `docs/core/DECISIONS.md` (this record); `docs/AGENT_SPEC.md` — "Model selection" / Architect (the terminology split, the canonical escalation threshold), "Model self-report" (the reworded rationale), "Why aliases, not full-ids" (the two-channel narrowing); `.claude/agents/architect.md` — "Model selection" and "Model self-report" (the operative copies); `docs/core/ORCHESTRATION_RULES.md` — "Architect model spawn rule"; `CLAUDE.md` — the architect model spawn rule bullet; `TASK_STATUS.md` — T-734's evidence block (the measurement record); `BACKLOG.md` — T-734's deprecated block and its reopen trigger; `docs/core/BOOTSTRAP_GUIDE.md` — "Fallback model safety chain" (cited, not modified).

---

## DR-016 — The architect and the analyst run on the fable family only: no fallback model, no floor, `xhigh` effort fixed, family-only model names; the stop rule replaces escalation

**Date:** 2026-10-25

**Supersedes:** DR-015 — clauses (a) (the terminology ruling that reserved "fallback" for the escalation re-spawn, and that treated the frontmatter value as the enforcement of an Opus floor) and (b)'s fallback half (the `model: opus` re-spawn and the never-below-Opus floor it enforced), plus the `opus` row of DR-015's frontmatter option table. DR-015's clause (b) *criterion* — two consecutive loud spawn failures, retry once after the first — survives unchanged, but as the trigger of a stop-and-report, not of an escalation. DR-015's clause (c) (the two-channel alias narrowing and the full-id ban) is **kept**. DR-015 itself is not edited.

**Informed by:** the operator directive of 2026-10-25 (architect and analyst run on the fable family only — no Opus fallback, no Opus floor; effort `xhigh` fixed; model names are family names only, never versions; these rules apply to sub-agents only, never to the orchestrator); T-734 (measured — the frontmatter channel does not honour the `fable` alias; full record in T-734's evidence block in `TASK_STATUS.md`); the 2026-10-25 re-measurement recorded below; the Main Agent's 2026-07-01 full-id notes (**Main-Agent-reported, not in-repo** — no artifact in this repository carries them, so nothing here can be re-checked against one); DR-015.

**Tasks:** T-822 (specs, `docs/AGENT_SPEC.md` policy sections and test roster pins), T-823 (this record and the layer-0/1 process-doc alignment)

**Problem:** DR-015 ruled that Opus is the policy's own sanctioned floor and kept an `opus` escalation re-spawn after two loud Fable failures. The operator has withdrawn that: the architect and the analyst are to run on the fable family or not at all. Four surfaces still instructed the Opus re-spawn and floor (`CLAUDE.md`, `docs/core/ORCHESTRATION_RULES.md`, plus the specs and `docs/AGENT_SPEC.md` already flipped by T-822), two role tables named a versioned Fable and an "Opus fallback", the per-spawn outcome convention had no value for a report discarded because it came from the wrong family, and no decision record superseded the clauses doing the instructing.

**Measurement (2026-10-25, re-run by the Main Agent after T-822 integrated).** The same architect spec, whose frontmatter now declares `model: fable`, was spawned twice. With **no** `model` parameter its opening self-report line read `claude-opus-5-5 (Opus 5.5)`; with `model: fable` it read `fable-5.1`. The frontmatter channel therefore **still does not honour `fable` as of 2026-10-25 (re-measured)**: the T-734 finding of 2026-09-01 reproduces. These two strings are quoted verbatim as measurement evidence and are the only versioned model strings this record carries; every other surface in the policy uses family names only.

**What was considered — the frontmatter `model:` value.** Every value the field can hold, with its evidence tier:

| Frontmatter value | Status | Evidence label | Why |
|---|---|---|---|
| `fable` | **Adopted** — declared intent, not an enforced channel | **Measured not honoured** (T-734, 2026-09-01; re-measured 2026-10-25) | It states the policy in the field a reader and the harness's own documentation look at. It does not bind: an override-less spawn lands on Opus (measured), so the spawn-time `model: fable` override stays the only channel that reaches the family, and the discard rule (below) is what makes a miss visible. Adopted anyway because the alternatives are worse and because it is correct the day the channel is fixed. |
| `opus` | **Rejected** | **Measured** (the binding behaviour, T-734 and the 2026-10-25 re-measurement) | It is the removed model: it would bind on every override-less spawn and make the forgotten-override case a *sanctioned* outcome instead of a detectable defect. DR-015 adopted it only to enforce a floor this record abolishes. |
| any full model-id | **Rejected** | The spawn parameter's rejection of full ids is **Main-Agent-reported (2026-07-01 notes), not in-repo, UNEXECUTED here**; the degradation of a full id to an older generation is in-repo (T-288, cited by DR-015) | Independent grounds, all pre-existing: the spawn parameter does not accept one; a pinned id once degraded silently to an older generation; and a versioned id violates the family-only naming rule. The full-id ban of DR-015 clause (c) is unchanged. |
| `inherit`, or omitting `model:` | **Rejected** | **Documentation-tier, UNEXECUTED here** (harness documentation, as in DR-015) | The role would land on the session's model, which an adopter controls and this framework does not: a session on a worker-grade model gets a silently worker-grade gate, the unbounded degradation class T-733/T-734 closed. |
| `sonnet` / `haiku` | **Rejected** | Assumed (by policy, no measurement needed) | Not the fable family; ruled out by the directive itself. |

**What was adopted:**

1. **Fable-only.** The architect and the analyst run on the fable family only. Every spawn passes a spawn-time `model: fable` override **and** `effort: xhigh`; neither varies with the slice. Their specs declare `model: fable` in frontmatter as intent.
2. **Stop rule, no fallback.** Two consecutive loud spawn failures on `model: fable` (retry once after the first) mean stop and report a blocker to the operator. The role is never re-spawned on another model. There is no Opus floor and no Opus fallback anywhere in the sub-agent policy.
3. **Discard rule, keyed on the family.** A report whose opening `Model self-report:` line does not name the fable family is discarded unintegrated and re-spawned once with the same override; a second miss is a blocker. Both roles now carry the self-report line (the analyst gained it). The spawn is booked `outcome: model_mismatch`, a fourth value beside `completed|cap_hit|infra_failure`; "an architect spawn's model label" generalises to architect or analyst.
4. **Family-only model names.** Specs and policy text name a model by family (`fable`, `opus`, `sonnet`, `haiku`) and never by version, enforced for `.claude/agents/*.md` and `docs/AGENT_SPEC.md` by `scripts/test-agent-spec-sync.js`; this task extended the same discipline to the layer-0/1 process docs by hand.
5. **Sub-agents only.** The rule never reaches the orchestrator. The Main Agent's own session model and settings, including any extended-context suffix on it, are out of scope and unchanged.

**Accepted risk:** a fable outage now halts every mandatory gate. The architect gate is mandatory before every task, so with the family unavailable no task can be decomposed and registered; only the XS `--quick-merge` lane (the sanctioned exception to the gate) keeps moving. DR-015's dominance argument (a fallback changes the outcome only in worlds where outages are model-specific) is not re-litigated: the operator has ruled that a stopped gate is preferable to a gate on another model, and this record takes that preference as given rather than as a finding.

**Explicit non-changes, stated so a later reader does not infer them:**
- The worker `sonnet` → `opus` escalation table in `docs/AGENT_SPEC.md` is unchanged — it governs workers, never these two roles.
- Every `maxTurns` value in every spec is unchanged.
- `exa-researcher` and every other worker role are untouched.
- The orchestrator's and any session's model settings are untouched, including any 1M-context suffix on the Main Agent model and the `fallbackModel` seeding, `effortLevel` text and `--update` handling in `docs/core/BOOTSTRAP_GUIDE.md` (only that guide's parenthetical describing the sub-agent policy was updated, to stop naming a fallback).
- Code literals stay as they are: the installer's `fallbackModel` migration fingerprint and the skill-reflect SDK model id are code, not policy text, and are outside the family-name sweep.
- The two `docs/AGENT_SPEC.md` sentences parsed by `scripts/test-agent-spec-sync.js` and the `Model self-report: <model-name>` literal are not reworded.
- DR-015 is not edited; the supersession lives in this record.

**Documented in:** `docs/core/DECISIONS.md` (this record); `docs/AGENT_SPEC.md` — "Model selection" / "Fable-only roles (architect, analyst)", "Model self-report", "Why aliases, not full-ids"; `.claude/agents/architect.md` and `.claude/agents/analyst.md` — "Model selection" and "Model self-report" (the operative copies); `docs/core/ORCHESTRATION_RULES.md` — "Fable-only spawn rule (architect, analyst)" and "Cap-hit triage" (the `model_mismatch` outcome); `CLAUDE.md` — the Fable-only spawn rule bullet and the per-spawn outcome convention; `docs/core/ROLES.md` (role table and policy pointer); `docs/core/BOOTSTRAP_GUIDE.md` — "Fallback model safety chain" (parenthetical only).

---

## DR-017 — The Main Agent pre-registers a docs task's new file in the publish manifest before spawning, so docs roles stop hitting the pre-commit backstop

**Date:** 2026-10-25

**Informed by:** the `EXECUTION_LOG.md` entries "T-823 product-docs merged" and "T-832 technical-writer merged" (both Wave 106); DR-002 and DR-007 (the doctrine this extends, not edited).

**Tasks:** T-823, T-832 (the two occurrences), T-836 (this record and the procedure's codification)

**Problem:** Two docs-role tasks in one wave each created a new tracked file (T-823 an archive file, T-832 `docs/core/FEEDBACK_INTAKE.md`) and each writer returned `verdict=blocked`: `.claude/hooks/pre-commit` runs the manifest checker as a blocking backstop, the unclassified new file failed it, and the writer — scope-forbidden from `scripts/` — could only emit the `MANIFEST_REGISTRATION_NEEDED` token and stop. The Main Agent then applied the entry (DR-002) and committed the writer's staged set under the writer's message. Nothing was lost, but each task paid a blocked round, a Main-Agent hand-commit of someone else's work, and a `blocked` verdict for a step that was predictable at planning time: the brief already named the new file. The cause is commit order, not a missing rule: the entry arrives after the commit it is needed by.

**What was considered:**
1. **A `ship` prefix entry for `docs/core/`** — rejected. `ship` is exact-path by contract across the assembler, the overlay and provenance; a prefix there would change what publishes for every future file under the directory and remove the by-name review that a new shipped file gets today.
2. **A pre-spawn helper command** (an operator command that writes the entry) — deferred, not rejected. It would be a mutating script for a one-line JSON edit the Main Agent may already apply directly under DR-002. Reopen trigger: a hand-typed pre-spawn entry blocks a commit twice.
3. **Same-commit checker acceptance** (let the checker accept an entry that lands in the same commit as its file) — rejected as a change; it is already the status quo. The checker accepts a classification present in the working tree whether or not it is committed. The blocked round was caused by commit order, so there is nothing in the checker to change.
4. **Docs-role self-registration** (add `scripts/` or the manifest to `product-docs` and `technical-writer` scope) — rejected. It moves `scripts/` into role scopes and contradicts the reasoning DR-002 and DR-007 rest on, that these roles are scope-forbidden and the token is their path. Reopen trigger: the pre-spawn procedure misses twice because the paths were not known at planning.
5. **A checker exemption for unclassified new files** — rejected by DR-007 §1 and not reopened: it removes the fail-closed property the backstop exists for.

**What was adopted:** a Main-Agent procedure, before spawning a `product-docs` or `technical-writer` task whose brief names a new tracked file at a known path. (a) Commit the task registration first. (b) Add the `ship` or `exclude` entry to `scripts/publish-manifest.json` in the working tree, uncommitted — a registration entry, which DR-002 already lets the Main Agent apply directly. (c) Name the path in the brief's `Files to modify` as pre-registered, with no token. (d) Let the entry ride into the booking commit. The `MANIFEST_REGISTRATION_NEEDED` token is unchanged and remains the fallback for a path not known at spawn. An entry whose file never appears is reported as `STALE manifest entries` by the checker at the next commit and is removed then; a stale entry blocks, so it cannot be forgotten silently. DR-002, DR-007, the checker and the backstop are unchanged.

**Preconditions:** the procedure works only while both hold. (1) Docs roles carry no `isolation: worktree` in `.claude/agents/product-docs.md` and `.claude/agents/technical-writer.md`, so they commit on the shared checkout where the uncommitted working-tree entry is visible to them. If a docs role ever gains `isolation: worktree`, the entry becomes invisible to it and this record must be revisited. (2) `scripts/check-publish-manifest.js` reads the manifest from the working tree while the tracked paths come from `git ls-files`, so an uncommitted entry classifies a staged new file.

**Documented in:** `docs/core/DECISIONS.md` (this record); `CLAUDE.md`'s "Publish-manifest registration" convention; `.claude/rules/docs.md`; `.claude/rules/scripts.md`.

---

## DR-018 — The exa-researcher joins the Fable-only roster on the model axis only: `model: fable` on every spawn, effort stays on the ordinary table row

**Date:** 2026-10-25

**Supersedes:** DR-016 — only its explicit non-change clause stating that `exa-researcher` and every other worker role are untouched. Everything else in DR-016 (the stop rule, the discard rule, family-only names, the `xhigh` fixing for the architect and the analyst, the supersession of DR-015) stands unchanged. DR-016 itself is not edited.

**Informed by:** the operator decision of 2026-10-25 (the exa-researcher runs on the fable family, like the architect and the analyst); DR-016; the T-822 discriminating pair recorded in DR-016's measurement paragraph (frontmatter `model: fable` not honoured, spawn-time override honoured, on the architect spec); the architect brief for T-841 and T-842.

**Tasks:** T-841 (the role spec's "Model selection" and "Model self-report" sections, `docs/AGENT_SPEC.md` roster and effort row, test roster pin), T-842 (this record and the layer-0/1 process-doc alignment)

**Problem:** DR-016 listed the exa-researcher among the untouched workers, so it kept the `sonnet` default and, like every worker, the `sonnet` to `opus` escalation table. The operator has ruled that its research passes run on the fable family too. The roster was spelled out as "architect, analyst" in several layer-0/1 sentences and in the per-spawn outcome convention, so a roster change that updated only the spec would have left the rule text, the discard-and-respawn remedy and the role table contradicting it.

**Measurement (2026-10-25, T-841, after integration on main).** The same exa-researcher spec, whose frontmatter now declares `model: fable`, was spawned twice with a trivial brief. With **no** `model` parameter its opening self-report line read `Model self-report: Sonnet 5.5 (claude-sonnet-5-5)`; with a spawn-time `model: fable` it read `Model self-report: Fable 5.1 (claude-fable-5-1)`. Frontmatter binding on this spec is therefore **measured, not untested**: the frontmatter channel does not honour `fable` on this spec either, which reproduces the T-734 and DR-016 finding on a second role. These two strings are quoted verbatim as measurement evidence; every other surface in the policy uses family names only. Caveat, as for every self-report: the line is a detector, not proof of the serving model.

**What was considered:**
1. **Wholesale membership, including the fixed `xhigh`** — rejected. It would make the exa-researcher's effort as immovable as the gate roles', although it does retrieval and summarising passes whose cost the operator wants to scale with the slice. The fixing of `xhigh` exists for the roles whose output gates every task; this role gates nothing.
2. **The model flip without the self-report line** — rejected. The frontmatter value is declared intent only (measured above), so a forgotten spawn override is silent: a report from the wrong model reads exactly like one from the fable family. Without the opening line, the discard rule has nothing to key on and the model change would be unverifiable, which is the failure DR-016 introduced the line to close.
3. **Staying on `sonnet` with the existing `opus` escalation** — rejected. It leaves the operator's ruling unmet, and the escalation table is a per-slice judgment the operator has replaced with a fixed family for this role.
4. **Adopted design: roster membership on the model axis, wholesale; effort by the ordinary table row.** The exa-researcher gets the spawn-time `model: fable` override, the stop rule, the discard rule and the self-report line exactly as the other two do, and its effort is the table row `Exa researcher (all invocations) | high` in `docs/AGENT_SPEC.md` (session default, per-invocation override per the worker rows). One roster, two independent axes: model membership is by role, effort is by table row. This keeps the three rule sentences identical in structure and puts the one difference, effort, where it already lives.

**What was adopted:**
1. **Fable-only on the model axis.** Every exa-researcher spawn passes a spawn-time `model: fable` override, on every slice. Its spec declares `model: fable` in frontmatter as intent.
2. **Effort not fixed.** `xhigh` stays fixed for the architect and the analyst only. The exa-researcher runs on the session default and may be overridden per invocation per "Effort selection".
3. **Stop rule and discard rule apply unchanged.** Two consecutive loud spawn failures on `model: fable` (retry once after the first) mean stop and report a blocker; the role is never re-spawned on another model. A report whose opening `Model self-report:` line does not name the fable family is discarded unintegrated and re-spawned once; a second miss is a blocker.
4. **Outcome convention generalised.** `outcome: model_mismatch` and the spawn model label apply to a Fable-only role (architect, analyst, exa-researcher), not to a two-role pair.
5. **Worker wording.** Worker sub-agents other than these three run on the `sonnet` alias and follow the escalation table.

**Accepted risk:** a fable outage now halts research passes as well as the architect gate. This is lower stakes than the mandatory gate: a research pass is optional per task, no task registration depends on it, and the operator can proceed on the architect's and analyst's own sources or wait. The same preference DR-016 took as given is taken here: a stopped pass is preferable to a pass on another model.

**Explicit non-changes, stated so a later reader does not infer them:**
- The exa-researcher's `maxTurns` (15) is unchanged, as is its "Budget awareness" section.
- Its tool list and deny-tools are unchanged; it stays a report-only role.
- The report-only roster and every other role's spec are unchanged.
- The `sonnet` to `opus` escalation table is unchanged for the eight remaining workers (developer, qa, ux, product-docs, technical-writer, security-reviewer, frontend-design, ui-designer); only the exa-researcher leaves it.
- The orchestrator's and any session's model settings are untouched, including the `fallbackModel` seeding in `docs/core/BOOTSTRAP_GUIDE.md` (only that paragraph's parenthetical naming the sub-agent roster was updated).
- Code literals stay as they are: the installer's `fallbackModel` migration fingerprint and the skill-reflect SDK model id are code, not policy text.
- DR-016 and DR-017 are not edited; the supersession lives in this record.

**Evidence label:** the claim that frontmatter binding on this spec does not honour `fable` is **measured** (T-841's discriminating pair, quoted above), not UNEXECUTED; the earlier pair in DR-016 was on the architect spec only. The spawn-time override and the discard rule are load-bearing for this role for that reason.

**Documented in:** `docs/core/DECISIONS.md` (this record); `docs/AGENT_SPEC.md` — "Model selection" / "Fable-only roles (architect, analyst, exa-researcher)", "Model self-report", "Effort selection"; `.claude/agents/exa-researcher.md` — "Model selection" and "Model self-report" (the operative copies); `docs/core/ORCHESTRATION_RULES.md` — "Fable-only spawn rule (architect, analyst, exa-researcher)" and "Cap-hit triage" (the `model_mismatch` outcome); `CLAUDE.md` — the Fable-only spawn rule bullet and the per-spawn outcome convention; `docs/core/ROLES.md` (role table and policy pointer); `docs/core/BOOTSTRAP_GUIDE.md` — "Fallback model safety chain" (parenthetical only); `CHANGELOG.md` — the `## [0.52.0]` adopter note.

---

## DR-019 — Sub-agents carry no persistent memory; durable role knowledge lives only in the role spec, the reflection loop and Main-Agent brief injection

**Date:** 2026-10-25

**Informed by:** the operator decision of 2026-07-11 (sub-agents stay stateless; no per-role or shared memory store is introduced); the operator directive of 2026-10-25 (framework-operating knowledge must not live only in an operator's local memory); DR-013 (the portability test that sends a framework-portable lesson to a framework route, which is what put this ruling in front of the framework instead of leaving it in one operator's memory).

**Tasks:** T-844 (this record)

**Problem:** The stance that sub-agents carry no persistent memory was decided on 2026-07-11 and has since been applied in every spawn, but it was recorded only in one operator's local memory. An adopter, or a later maintainer, who asks "should the developer role keep notes between spawns?" would find no ruling in the repository and could reasonably re-open a settled question, or build a memory feature on the assumption that nothing had been decided. DR-013's portability test says such a lesson is equally true for any operator on any machine and therefore belongs in the framework.

**What was considered:**
1. **Per-role free-form auto-memory** — each role keeps its own notes between spawns, written and read by the sub-agent itself.
2. **A shared cross-role memory store** — one store that every sub-agent can read from and append to, so a lesson one role learns reaches the others.
3. **Adopted stance: stateless sub-agents** — no persistent memory of any kind for a sub-agent; durable role knowledge has exactly three homes (see "What was adopted").

**Why rejected (1, 2):**
- **It breaks the human-review gate of artifact-first truth.** The framework's premise is that state and rules become real only as reviewable artifacts (specs, briefs, `BACKLOG.md`, git). Free-form memory a sub-agent writes to itself changes its future behavior without passing any review: a person reading the diff of a spec or a brief would not see it.
- **Behavior must be explainable from the brief plus the spec.** When a sub-agent's output surprises someone, the explanation has to be recoverable from the two inputs the Main Agent controls. Hidden accumulated notes add a third input nobody can enumerate, so a defect can no longer be traced or reproduced.
- **Specs are shared across bootstrapped projects, so memory would leak project to project.** A role spec is copied into every adopter by the installer. A memory attached to the role, rather than to one project's artifacts, would carry one project's incidents, names and conventions into another's spawns.
- **Ephemeral agents have no curator, so write-heavy memory rots.** A sub-agent lives for one slice. Nobody prunes, deduplicates or invalidates what it wrote, so entries go stale and contradict each other while still being trusted as if current.

**What was adopted:** sub-agents are stateless. A durable lesson about how a role should behave reaches that role only by one of three routes, all of them reviewable: (a) an edit to the role spec in `.claude/agents/`, (b) a bounded proposal from the reflection loop in `docs/SKILL_OPTIMIZATION.md`, which lands in `SKILL_PROPOSALS/` and needs human review before it is applied, or (c) the Main Agent injecting the relevant content into the brief of the spawn that needs it. Each of the three is a text artifact in the repository or the brief, so it can be read, diffed and grepped. Which route a given lesson takes follows `docs/core/RCA_CODIFICATION.md`.

**Scope limit:** this decision adds no validator check, no hook and no new file, and it governs sub-agents only. It does not restrict the Main Agent's or an operator's own per-operator memory, whose use DR-013 already bounds (route (c) there is residual, chosen by the portability test). It does not forbid a sub-agent from reading the repository's artifacts, which is how it gets its context. Reopen trigger: a role whose spec and briefs demonstrably cannot carry a lesson that recurs across spawns, shown by the reflection loop's evidence, not by preference.

**Documented in:** `docs/core/DECISIONS.md` (this record); `docs/SKILL_OPTIMIZATION.md` (the reflection loop, one of the three routes); `docs/core/RCA_CODIFICATION.md` (routing of a durable lesson); `CHANGELOG.md` — the `## [0.52.0]` entry for T-844.

---

## DR-020 — A user-visible surface defaults to a UX review on regenerated frames, a fix round re-enters that review, and the operator confirms last

**Date:** 2026-11-06

**Informed by:** adopter reports wpadopter-007, wpadopter-008, wpadopter-009, wpadopter-010, wpadopter-011, wpadopter-012 and wpadopter-013 (one adopter's account of reviewing end-user screens, including a table clipped by an `overflow:hidden` rule that neither the frames nor the reviewer could see); the ux role's product-surface section added by T-859; the validator's `visual_without_ux` and `ux_evidence_missing` warnings added by T-860.

**Tasks:** T-859, T-860, T-861 (this record and the lifecycle, decomposition and brief-template text), T-862, T-863. T-864 holds the deferred follow-ups and is the reopen holder named below.

**Problem:** The lifecycle already had an optional `ux_review` stage, but nothing made a task that renders something to an end user enter it. `requires_ux` was a per-task opt-in the architect had no stated duty to set. The stage was also entered once: a `needs_fix` or operator finding after `ux_passed` sent the task back to a developer and on to QA with no second look at the changed screen. The operator was asked to confirm before the final frames were reviewed, and when the operator reported a screen defect the orchestrator wrote the fix pack, so the same class of defect stayed on the screens nobody re-swept. A review done from source code, with no image or text of the rendered screen, could not see clipping at all.

**What was considered:**
1. **A validator check that blocks a visual task without `requires_ux`** — rejected. Whether a diff reaches a rendered surface is a judgment about the change, and a blocking rule on it would force an escape hatch on every false positive. The adopted design is a warning (`visual_without_ux`) plus the architect's default.
2. **A mechanical check that a fix round re-entered `ux_review`** — rejected as not possible: status history is not recorded in the artifacts, so a task that went `ux_passed` → `needs_fix` → `ready_for_qa` is indistinguishable from one that went `ux_passed` → `ready_for_qa`. The rule is stated plainly as unenforced and rests on the Main Agent's routing.
3. **Letting the orchestrator author the fix pack for an operator finding** — rejected. The orchestrator fixes the one screen named and has no mandate to sweep for the class; the ux role classifies the finding and sweeps every screen for it, so the class is closed rather than the instance.
4. **Reviewing from source code with a description of the screen** — rejected. Code tells why a screen looks as it does, not what it looks like; a clipped element is invisible in it. The frame (image plus visible text per screen, state, role and width) is the review unit.
5. **Prescribing a screenshot tool** — rejected. The frame set is defined as a shape; hand-taken screenshots plus an index file satisfy it, and a tool that generates frames is a deferred follow-up.

**What was adopted:**
1. The architect sets `requires_ux: true` whenever a task's diff reaches a user-visible rendered surface (page, screen, email, plugin view, dashboard panel), and sets it `false` on such a task only with the reason stated in `problem:` or `acceptance_criteria:`.
2. On a `requires_ux` task every fix round that changes the visible surface (after `ux_needs_fix`, `needs_fix` or an operator finding) re-enters `ux_review` on a regenerated frame set before `ready_for_qa`. Not mechanically enforced, for the reason in consideration 2.
3. The Visual QA order: operator confirmation comes after `ux_passed` on the final frames and after `qa_passed`; an operator finding is handed to ux, which classifies it and sweeps the screen for the same class; the orchestrator never authors the fix pack.
4. The evidence line `ux: <pass|needs_fix> [frames: <id>] [viewed: <n img>/<m txt>/<k unopened>]`, whose absence on a requires-ux task at `ux_passed` or later the validator reports as the warning `ux_evidence_missing` (Active Wave only).
5. Two optional brief fields, `Frame set:` and `Reviewing as:`, and a "Frame set" field description in `docs/AGENT_SPEC.md` defining the shape: an index of screen × state × role × width to image and visible text, a per-frame layout-check result, a declared list of what frames do not show, and the commit the set was taken at. It is produced by the Main Agent or CI before the spawn, regenerated on every fix round, cited by frame name in every finding, and the operator reviews the same set.

**Scope limit:** no new status, no blocking validator check, no script and no screenshot tool. The two validator checks are warnings and were added by T-860; this record adds none. Only the requires-ux path changes; a task without `requires_ux` follows the lifecycle exactly as before.

**Reopen trigger:** T-864 holds the deferred follow-ups: the blind-pass protocol, a `frames_command` that generates a frame set, and `ui_paths` that lets a check recognise a task reaching a rendered surface. Reopen this decision if a re-entry that should have happened is shown to have been skipped in more than one task, which would make the unenforced rule of adopted item 2 a candidate for a recorded signal.

**Documented in:** `docs/core/DECISIONS.md` (this record); `docs/core/TASK_LIFECYCLE.md` — "Flow with UX review", "Transition rules", "Verification types" (Visual QA order) and "Evidence format"; `docs/ARCHITECT_OUTPUT.md` — the `requires_ux:` row; `.claude/agents/architect.md` — Rules; `docs/AGENT_SPEC.md` — the brief template and "Frame set"; `CLAUDE.md` — the brief template; `.claude/agents/ux.md` — "Product surfaces" (T-859); `CLAUDE.md` — the UX review convention (T-860).

---

## DR-021 — On a requires_ux task the UX rounds run on frames only and the full verification runs once on the final commit, after the operator's screen pass

**Date:** 2026-11-14

**Informed by:** adopter report wpadopter-015 (an orchestrator ran the full runner, mutants and control QA on every UX round of one visible-screen task, more than 17 full runs, none of the first round's evidence used at acceptance); DR-020 (the UX review on regenerated frames, the fix-round re-entry, and the Visual QA order this record amends).

**Supersedes:** only the "and after `qa_passed`" clause of DR-020 adopted item 3. The rest of DR-020 stands unchanged.

**Tasks:** T-881 (this record and the lifecycle, rule, role-spec and brief-template text), T-882, T-883, T-884.

**Problem:** The framework text never said a UX round is reviewed on frames only. The developer spec owed the full evidence (runner, red runs with green restore) on every report, the lifecycle sent every surface-changing fix round through `dev_done` and `ux_review` again, and the Executed-check rule never stated that making no claim is compliant. An orchestrator therefore ran a baseline before every brief and a control run after every round. The Visual QA order also contradicted the Visual QA rule on a `visual` task: operator confirmation after `qa_passed` versus confirmation before it.

**What was considered:**
1. **Deferring all execution during rounds, including logic** — rejected. Frames over never-executed logic can be frames of the wrong state, and a late logic fix that changes the surface costs a further UX round. A round whose diff changes logic no frame executes gets one targeted run, with no red run.
2. **A validator check that the verified commit equals the final commit (hash equality)** — rejected as the rule's enforcement. It is deferred to T-884 as a presence warning; the round rules themselves are not mechanically enforced.
3. **A new lifecycle status for the final verification pass** — rejected. The task stays `ux_passed` during the developer's part and moves to `ready_for_qa` when the evidence exists on the final commit; no status is added.
4. **Keeping the operator's screen pass after `qa_passed`** — rejected. A surface-changing fix after the operator pass would then reach `merged` verified against a surface the operator never saw. The operator pass moves before the final verification pass (operator decision, 2026-11-14).
5. **A new brief field for the deferral** — rejected. The existing `Test scope:` line carries the literal marker `deferred (surface round)`; no field name is added or removed.

**What was adopted:**
1. A round is edit, checkpoint commit, regenerated frame set, `ux_review`. During rounds: no full runner, no red run or mutant, no plugin or end-to-end runner, no Main Agent baseline or control run, no QA spawn.
2. The per-round floor: the check that lets the surface render, plus the frame set with its layout-check result; plus one targeted run for logic no frame executes.
3. The final verification pass happens once, after `ux_passed` and after the operator's screen pass where the task needs one, on the final commit: the developer's complete evidence, then integration, then QA per verification type.
4. The Main Agent records `verified_at: <hash>` when booking `qa_passed`; any later commit to the task's non-state files voids the pass, and a commit that changes the visible surface re-enters `ux_review` first.
5. The operator's screen pass comes after `ux_passed` on the final frames and before the final verification pass; on a `visual` task it still permits `qa_passed`.
6. The brief marker `Test scope: deferred (surface round)` on a surface-round developer brief; without it nothing is deferred. The Executed-check rule gains a paragraph stating that it constrains what is written, not when a runner runs.

**Scope limit:** `requires_ux` tasks only; every other task follows the lifecycle unchanged. No new status, no new brief field, no script. No mechanical check enforces the round rules.

**Reopen trigger:** T-884 holds the deferred presence-warning debt task. Reopen this decision if a task is shown to have been booked `qa_passed` on a commit that a later non-state commit had voided, in more than one task.

**Documented in:** `docs/core/DECISIONS.md` (this record); `docs/core/TASK_LIFECYCLE.md` — "Flow with UX review", "ready_for_qa", "Verification types" (Visual QA order), "Transition rules" and "Evidence format"; `docs/core/ORCHESTRATION_RULES.md` — "Executed-check rule"; `.claude/agents/developer.md` — "Maximizing QA outcomes"; `docs/AGENT_SPEC.md` — the brief template's Test scope line.

## DR-022 — A production deploy re-runs the task runners on the exact deployed commit: a lifecycle rule and an optional evidence key, with no new status and no validator check for `deployed_prod`

**Date:** 2026-11-28

**Informed by:** an adopter report (wpadopter-037) that a production deploy applied a commit no task's pass had run on; DR-005 (the `Hold:` field, whose held tasks are the ones whose pass ages longest); DR-021 (the final verification pass on the final commit, which this record extends from the merge to the deploy). The evidence tier is adopter-reported: the report is one adopter's account, not a measurement made in this repository.

**Tasks:** T-926 (the `verified_at_missing` validator warning), T-928 (this record and the lifecycle, bootstrap and rule text), T-934 (the changelog entry).

**Problem:** Every pass the lifecycle books is taken on the commit the task was verified at. A deploy applies a different commit whenever other tasks merged in between or a held task waited, so it ships a combination that no pass executed. The lifecycle named no step that runs anything on the commit actually deployed, and an adopter whose deploy workflow does not run the unit runner had no gate at all on that combination.

**What was considered:**
1. **A new lifecycle status for the deploy-commit pass** — rejected. The task is already `merged`; the pass checks a release, not one task, and a status per task would be booked for a run that covers all of them.
2. **A validator check on `deployed_prod`** (a task at `deployed_prod` with no `deploy_verified_at:` token, or one whose hash differs from the deployed commit) — declined. No ledger field names the deployed commit, so the validator can test only that a token exists, which a pasted hash satisfies without any runner having run. The check would be presence theatre, and it would turn exit 0 into exit 1 for every adopter whose deploy already runs the runner in its pipeline and never writes the key. The same reasoning DR-021 applied to its own hash-equality check.
3. **Repeating UX and QA on the deploy commit** — rejected. The deploy-commit pass exists to catch a combination failing, which the runners show; a repeated UX or QA pass would cost a full round per deploy for no added signal.
4. **A run per task** — rejected. One run on the release commit covers every task in the release.

**What was adopted:**
1. A rule in `docs/core/TASK_LIFECYCLE.md` — "Flow with deploy contours": before a production deploy, every runner named by the acceptance criteria of each task first reaching production in it runs on the exact commit being deployed, by the deploy pipeline or by the Main Agent just before the apply. One run covers the release; UX and QA are not repeated; a red runner stops the deploy and returns the responsible task to `needs_fix`; the rule applies at the merge where merging is the deployment.
2. An optional evidence key `deploy_verified_at: <hash>` recording the commit that run covered. Nothing reads it; it is not a substitute for `verified_at`, and the `verified_at_missing` warning is not satisfied by it.
3. The `Held/waiting state` paragraph of `docs/core/TASK_LIFECYCLE.md` states the current `Hold:` behaviour and that a held task's pass ages, pointing to the rule in item 1.
4. `docs/core/BOOTSTRAP_GUIDE.md` tells an adopter that when the deploy workflow does not run the unit runner the deploy-commit pass is the only gate, with two remedies: the runner as a job the apply depends on, or the Main Agent's run just before the apply.

**Scope limit:** documentation only. No new status, no new brief field, no script, no validator check added by this record. No mechanical check enforces the rule.

**Reopen trigger:** reopen this decision if a ledger field naming the deployed commit is ever added (the check in item 2 above would then compare real facts), or if a deploy is shown to have shipped a red combination in more than one adopter.

**Documented in:** `docs/core/DECISIONS.md` (this record); `docs/core/TASK_LIFECYCLE.md` — "Flow with deploy contours", "qa_passed" (Held/waiting state) and "Evidence format"; `docs/core/BOOTSTRAP_GUIDE.md` — "Verification on the deploy commit"; `.claude/rules/backlog.md` — "UX review".

---

## DR-023 — A new visible surface with open composition defaults to variants first: a waivable lifecycle step and an architect decomposition rule, with no new status and no mechanical check

**Date:** 2026-11-28

**Informed by:** adopter report wpadopter-044 (on a new marketing surface, three developer rounds and two ux rounds were spent on a composition the owner rejected on first sight of the whole page, then replaced from three quickly rendered variants); DR-020 (the UX review on regenerated frames and the frame-set shape this record reuses); DR-021 (the frames-only round rules). The evidence tier is one adopter task, not locally corroborated: the report is one adopter's account of one task, not a measurement made in this repository.

**Tasks:** T-929 (this record, the lifecycle subsection and the architect rule).

**Problem:** The lifecycle fixes content criteria first and reviews the composition afterwards, in rounds. For a surface that did not exist before and whose composition is a judgment call, the first look at the whole page comes only after the rounds are spent, and a rejection then discards all of them. The existing machinery could have caught it earlier (a frame set, the `ux_review` status, `--apply-decomposition --onto`), but no text said to use it before the criteria were fixed, and the architect had no rule for splitting such a request.

**What was considered:**
1. **A new lifecycle status for the variant pick** (for example a `variant_review` stage) — rejected. The variants are an ordinary `requires_ux` task that ends at `ux_passed` with the operator's pick recorded in Notes; a status would add a state to every validator and dashboard for a step that existing statuses already carry.
2. **Mandatory for every `requires_ux` task** — rejected. Most `requires_ux` tasks change an existing screen or follow a design canon, where the composition is not in question, and a forced variants round there is pure cost. The step is scoped to a new surface with open composition and can be waived with the reason stated.
3. **Leaving it to adopters** — rejected. The adopter report is that a process without the step produced exactly this waste, and the architect is the one role placed to split the request before any developer round starts; a rule left to each adopter would not reach the decomposition.

**What was adopted:**
1. A subsection of `docs/core/TASK_LIFECYCLE.md` — "Flow with UX review" — "A new visible surface: variants first": two or three rendered variants of the first screen at a phone and a desktop width as a frame set; one ux comparison pass naming the variant that best serves the `Reviewing as:` viewer; the operator's pick asked as a business question with the frames and recorded in TASK_STATUS Notes with the variant and the frame-set path; content criteria written against the chosen variant, with criteria written earlier marked as hypothesis until the pick and finalised by a second gate applied in place with `--apply-decomposition --onto`; composition-independent mechanics allowed to proceed in parallel as separate tasks; text for approval shown as rendered frames, never a list of strings; the step waivable with the reason stated in the task's `problem:` or `acceptance_criteria:`.
2. One rule bullet in `.claude/agents/architect.md` — Rules: decompose such a request as a variants task with `requires_ux: true`, composition-independent mechanics tasks, content tasks that depend on the variants task with hypothesis-marked criteria, or a stated waiver reason.

**Scope limit:** documentation and one role-spec rule only. No new status, no new brief field, no script, no validator check. Nothing enforces the step mechanically; it rests on the architect's decomposition and the Main Agent's routing.

**Reopen trigger:** reopen this decision if a second adopter task shows the same late rejection of a composition (which would corroborate the tier), or if the step is shown to have been waived without a stated reason in more than one task (a candidate for a recorded signal).

**Documented in:** `docs/core/DECISIONS.md` (this record); `docs/core/TASK_LIFECYCLE.md` — "A new visible surface: variants first"; `.claude/agents/architect.md` — Rules.

---

## DR-024 — The marketer ships as an optional report-only advisory role outside the task lifecycle: worker class, one escalation row, a 40-turn estimate, installed by default; a further business-function role must meet a stated admission criterion

**Date:** 2026-11-28

**Informed by:** adopter report wpadopter-048 (an adopter proposes a customer-acquisition role after running that function as one-off agent passes); the operator ruling of 2026-11-28 below; DR-019 (sub-agents are stateless, so the role's only memory is the project's own record); DR-016 and DR-018 (the Fable-only roster this role does not join); the project standing model override documented by T-932.

**Tasks:** T-935 (the role spec, its `docs/AGENT_SPEC.md` rows and brief fields), T-936 (this record and the process-doc alignment), T-937 (the live-spawn probe that adds the first local turn observations).

**Operator ruling (2026-11-28), quoted verbatim.** Asked «Адоптер предлагает новую роль marketer, агента по привлечению клиентов (wpadopter-048). Это выходит за рамки фреймворка для разработки. Добавлять во фреймворк роли для бизнес-функций?» (an adopter proposes a marketer role, an agent for acquiring customers; this is outside a development framework; should business-function roles be added to the framework?), the operator answered «в эту волну» (in this wave). Follow-up rulings the same day: asked whether the marketer defaults to the worker class (Sonnet) or is Fable-only, the operator answered «Sonnet по умолчанию (Recommended)» (Sonnet by default); asked whether to install it for all adopters by default, the operator answered «По умолчанию, как все роли (Recommended)» (by default, like every role).

**Problem:** A framework for development gave an adopter who wanted acquisition work no shipped place for it, so that adopter ran the function as one-off agent passes whose brief shape and report shape lived only in its own project. Left there, each further adopter would re-derive the same role, and the hand-off from such a report into the framework's own gate was undefined: a marketer report briefed straight to a developer would ship a plan nobody decomposed. The ruling also opened a question the framework had never answered: what a business-function role must show before it is admitted at all.

**Evidence tier.** One adopter, two one-off passes on the fable family at `xhigh` effort, about 485 thousand tokens for one pass, and no tool-call counts. This is a hypothesis and not a measurement: it was not reproduced in this repository, it says nothing about a pass on the worker class, and tokens cannot be converted into turns. The operator's ruling is the reason the role ships; the evidence is only the reason its numbers are estimates.

**What was considered:**
1. **A skill** — rejected. A skill runs inside the Main Agent's own context, so the pass's cost and the drafting of outward text would sit in the orchestrator, and it carries no tool deny list, turn cap or completion token. The role has to be spawnable and report-only by construction.
2. **A project-owned role only** (the `project-` prefix) — rejected as the whole answer, kept as the home for functions that fail the admission criterion below. Left alone, every adopter would re-derive the same spec and none of them could state its hand-offs against the shipped analyst, architect and ux roles, which only the framework can keep consistent.
3. **Merging into the analyst** — rejected. The analyst surveys the outside world and holds no thesis; the marketer holds one. Whoever holds the thesis does not collect its evidence, so the marketer writes a research request and the analyst answers it.
4. **Merging into ux** — rejected. ux owns surfaces rendered from the repository and ends in `ux_passed` or `ux_needs_fix`, a lifecycle gate. Acquisition design sits upstream of any surface, includes channels and text that never enter the repository, and must not acquire a gate status.
5. **Fable-only roster membership** — rejected, on cost (about 485 thousand tokens for one pass on that family) and because the project standing override already reaches that family: a project that wants the marketer on it fixes its model by that route, so a roster entry would impose the cost on every adopter to serve the few who opt in.
6. **An `owner_role` value** — rejected. `owner_role` names who implements a task that ends in a commit; a marketer pass has no commit and runs before the gate, so no decomposition ever names it.
7. **A routing mandate for market questions** — rejected. Requiring every market question to pass through the marketer would turn an optional role into a gate, the opposite of what the ruling asked for.
8. **A marketing-record template** — rejected. It would freeze one adopter's record shape into every project from a single data point and add a shipped file. The role reads whichever document the brief's `Marketing record:` field names.
9. **The Main Agent writing the record itself** — rejected. The record is documentation content, which the Main Agent never edits directly, and a paraphrase by the orchestrator would lose the frozen decision rule the delta carries.

**What was adopted:**
1. An optional, report-only advisory role, `marketer`, outside the task lifecycle: no status, no gate, no validator check, and it is never required for any task.
2. Worker class on the `sonnet` default, with one escalation row in `docs/AGENT_SPEC.md` (`opus` for `strategy` or `experiment` mode only); a project may fix its model by the standing override route.
3. `maxTurns: 40`, stated as a role-class estimate, with the basis and its gaps in `docs/TURN_BUDGET.md` — "marketer estimate (wave 114, adopter-reported)".
4. Installed by default, like every shipped role.
5. Five hand-off forms, each with one receiver: research request to an analyst spawn; work order to the architect gate as the raw problem statement, never a developer brief; message brief to the gate input for the surface task and then the ux brief; outside text and operator instruction to the operator verbatim; record delta to a docs role that writes it verbatim. Money, budget, launch and publication stay operator decisions. See `docs/core/ORCHESTRATION_RULES.md` — "Pre-task gate".

**Admission criterion for any further business-function role.** A role for a business function (sales, support, finance, and the like) is admitted to the shipped roster only when all of the following hold:
1. an explicit operator ruling for that role;
2. at least one adopter has run the function as a one-off agent twice, with the brief shape and the report shape filed;
3. the role is report-only, with no Bash, and has no gate or status of its own;
4. its hand-off forms are stated against every neighbouring shipped role, with technical work reaching code only through the architect gate and money or outside actions going only to the operator;
5. it needs no connector or credential the framework does not already ship;
6. no context-ceiling constant is raised for it.

A function that fails any one of these stays a project-owned role under the `project-` prefix. The marketer is the first admission and is not a precedent for the others by itself.

**Limits and reopen triggers:**
- **Default model (`sonnet`).** The evidence passes ran on the fable family, so no worker-class pass has been seen here. Reopen if a worker-class pass returns a report the operator judges unusable where the escalation row or a project override would have served, in more than one pass.
- **Turn cap (40).** An estimate with no tool-call counts and no local observation. Reopen at the first marketer spawn that hits its cap, or when T-937's observations show a need above 80% of it, whichever comes first, and re-derive by the Headroom formula.
- **`owner_role`.** Not a value. Reopen if an architect decomposition needs to name the marketer as a task owner, shown in more than one decomposition; until then a pass is a spawn, not a task.
- **Record routing.** The routing rests on the Main Agent and is not mechanically enforced, and there is no record template and no fixed record path. Reopen if a record delta is shown to have been lost or hand-edited in more than one pass, or if two adopters file records of the same shape, which would make a template worth its cost.

**Scope limit:** documentation and one role spec. No new status, no script, no validator check, no brief template changed by this record, and no Fable-only rule touched. Nothing enforces the routing mechanically.

**Documented in:** `docs/core/DECISIONS.md` (this record); `.claude/agents/marketer.md` (the operative spec); `docs/AGENT_SPEC.md` — the marketer maxTurns row, the escalation row, and the `Mode:` and `Marketing record:` brief fields; `docs/core/ROLES.md` — both role tables and "Marketer sub-agent"; `docs/core/ORCHESTRATION_RULES.md` — "Pre-task gate"; `CLAUDE.md` — the role-definitions sentence; `docs/ARCHITECT_OUTPUT.md` — the `owner_role:` row; `docs/TURN_BUDGET.md` — "marketer estimate (wave 114, adopter-reported)".

---

## DR-025 — An adopter project holds the wrapper and no framework JavaScript: `--agent` and `--close-session` run from the framework installation, and `--update` removes the two legacy project-local copies

**Date:** 2026-12-10

**Informed by:** a report from an adopter project, whose `package.json` declares `"type": "module"`, that the project-local `--agent` and `--close-session` copies fail on start while every other flag works; DR-021 to DR-023 (the form of the Reopen trigger below); the security review of the removal path (the residual rows in the table below). The evidence tier is adopter-reported and then reproduced here: the architect re-ran the failure in scratch fixtures, and QA ran a fresh install and a migration independently.

**Tasks:** T-956 (the wrapper dispatch, the install change and the `--update` removal), T-961 (`--check` read-only in every mode; the symbolic-link and could-not-remove guards on the removal), T-957 (the optional `output_doc:` key of `--apply-decomposition`, whose architect-spec bullet T-958 adds), T-958 (this record and the doc corrections). Ships in 0.59.0.

**Problem:** Until 0.58.0 the installer copied `scripts/mavp-operator-agent.js` and `scripts/mavp-operator-close-session.js` into every project, and the generated wrapper ran those two flags from the project while it ran every other flag from the framework installation. The two copies are CommonJS files named `.js`. In a project whose nearest `package.json` declares `"type": "module"`, Node loads every `.js` file under it as an ES module, so each copy stops at its first `require`. The project's two session-boundary commands then fail on start, and the copy is also a stale-copy-against-new-library skew, since the copy changes only when `--update` re-copies it while the library it requires is read from the framework.

**Executed evidence.** Rows E1 to E8 ran on Node v22.22.2; nothing in this table is asserted beyond what its row says ran.

| Row | Executor, date | What ran | Result |
|---|---|---|---|
| E1 | Architect, 2026-12-10, scratch fixtures against main at e41eb3bb | byte copies of both scripts in a fixture whose `package.json` declares `"type": "module"`, `--help` | both exit 1, `ReferenceError: require is not defined in ES module scope` |
| E2 | Architect, same | the wrapper generated by `buildBashWrapper()` in that fixture, `--agent --brief` (its `--agent` and `--close-session` lines dispatched `"$SCRIPT_DIR/..."`) | exit 1, same error |
| E3 | Architect, same | the same wrapper with those two lines changed to `"$MAVERICKS/..."` | `--agent --brief` exit 0; `--agent` exit 0 with JSON |
| E4 | Architect, same | the framework's own copies run directly with the working directory inside the fixture | exit 0 |
| E5 | Architect, same | the same bytes renamed `.cjs` | exit 0 (a rejected alternative) |
| E6 | Architect, same | a `scripts/package.json` of `{"type":"commonjs"}` | the copy runs, but an adopter's own ESM file in `scripts/` fails with `SyntaxError: Cannot use import statement outside a module` (a rejected alternative) |
| E7 | Architect, same | `node -e` snippets, as the PostToolUse hook uses, with the working directory inside the fixture | exit 0, unaffected |
| E8 | Architect, same | a CommonJS script in a nested directory with its own type-less `package.json` under the fixture, and the same script without it | runs with it; `ReferenceError` without it (why the framework install directory is safe) |
| R1 | Architect, 2026-12-10 13:49-13:53Z, a git-archive copy at fdfa3f58 (security residual rows) | `--update` with a symbolically linked `scripts/`; an injected EACCES on unlink; `--check --update` and `--check --hooks-only` | the link let `--update` delete both fixed-name files outside the project; the EACCES made `--update` exit 1 before the version stamp and the hooks merge; both `--check` forms wrote (an empty directory gained eight entries). Fixed by T-961 |
| Q1 | QA, 2026-12-10 (T-956 criterion 10) | an independent fresh install into a type-module project | `ls scripts/` showed only the wrapper; `--agent` exit 0 with JSON; `--agent --brief` exit 0; the SessionStart hook run through bash exit 0 |
| Q2 | QA, same | a migration through an old-form wrapper | printed `removed  scripts/mavp-operator-agent.js (legacy project-local copy — now dispatched from the framework installation)` and the close-session counterpart, then `--agent` exit 0 |

**What was considered:**
1. **Copying the two scripts as `.cjs`** — rejected. It works (E5) but keeps framework JavaScript in every project and the stale-copy-against-new-library skew with it, and it needs the same cleanup of the `.js` copies already installed.
2. **A `scripts/package.json` of `{"type":"commonjs"}`** — rejected. It breaks an adopter's own ESM script under `scripts/` (E6) and collides with a `scripts/package.json` the project already has.
3. **Renaming the framework sources to `.cjs`** — rejected. About 60 references would change, and `mavp-operator-close-session` would fall out of the `scripts/mavp-operator-*.js` glob that the unbounded-matcher guard scans.

**What was adopted:**
1. The wrapper `buildBashWrapper()` generates dispatches `--agent` and `--close-session` to `"$MAVERICKS/..."`, the framework installation, like every other flag. A fresh install copies neither script; the project's `scripts/` holds only the wrapper (Q1).
2. `--update` removes the two legacy copies from a project installed by 0.58.0 or earlier and prints one `removed` line per file (Q2). The project commits the deletion. The removal is skipped on a self-install, skipped when the target holds `scripts/mavp-operator-lib.js` (a framework source tree), kept when `--update` leaves the wrapper in its old form because the wrapper refusal guard fired, left in place with one `skipped` line when the project's `scripts/` entry is a symbolic link, and reported as `could not remove  scripts/<file> (<code> — left in place)` when the unlink fails, in which case `--update` continues and exits 0.
3. `--check` writes nothing in any combination: with `--update`, `--hooks-only` or `--strip` it prints a notice naming the ignored mode and runs as a plain `--check`.
4. `LEGACY_PROJECT_SCRIPTS` in `scripts/mavp-operator-lib.js` names the two files. `isInstallerManagedPath()` still treats both as managed, and `MAVERICKS_IGNORE_PATTERNS`, the CI `paths-ignore` fragment and the `--strip` list keep the two names, because a project that has not run `--update` still holds the files.

**Consequences:** A framework update reaches both commands without `--update`, since neither runs from a project copy. `--update` removes two files from the project's own scripts directory; when that directory is a symbolic link it leaves them in place and says so, and when it cannot remove a copy it reports that and does not stop the update. Until the project runs `--update` and commits the deletion, a project on an old-form wrapper keeps running the copies.

**Reopen trigger:** the installer's writes (the wrapper and its temporary file, the `.claude` content, the settings file) still follow a symbolic link at an intermediate path component. This is accepted, because refusing them would stop a project with a linked scripts directory from receiving the fix. Reopen this decision if an adopter reports an installer write or delete landing outside its project directory, or if a second installer path outside `--strip` gains a delete.

**Standing warning:** do not reintroduce a project-local copy of a framework script, whatever its extension, and do not add a `scripts/package.json` to a project to make one run. The failure in E1 and the rejected alternatives in E5 and E6 are the reasons; a project-local copy is also a stale copy by construction.

**Documented in:** `docs/core/DECISIONS.md` (this record); `CLAUDE.md` — "Direct-reference model" and "Bootstrap"; `docs/core/BOOTSTRAP_GUIDE.md` — "Step 1", "What gets installed" and "What `--update` patches and what it never touches"; `.claude/agents/architect.md` — Rules under "Task decomposition output format".

## DR-026 — A raw pick in the primary checkout of work only a linked worktree holds is refused by an installer-managed `prepare-commit-msg` hook; the three bypasses are accepted residuals, and the other routes are rejected

**Date:** 2026-12-12

**Informed by:** `docs/rca/2026-12-raw-git-integration-boundary.md` (root causes RC-1 to RC-5, the rulings and the rejected alternatives recorded in its "Rulings" section); the security review of the first form of the guard (the narrowing below). The evidence tier is an incident record: five hand-typed raw picks in one window carried no origin record, and the instruction text that named the required command sits in an on-demand document the session never loaded.

**Tasks:** T-968 (the RCA), T-969 (the three instruction sites name `--integrate`), T-970 (`--integrate` takes several specs and `--branch`, echoes its plan and refuses before any pick on the cases named in `### --integrate` of `docs/core/OPERATOR_COMMANDS.md`), T-971 (the hook), T-986 (the security-residual fix: the narrowed containment condition below), T-972 (the push journal), T-973 (this record and the doc corrections). Ships in 0.60.0.

**Problem:** The boundary between the shared main checkout and the worktrees of sub-agents was held by prose alone. A raw `git cherry-pick` run in the primary checkout lands work with no origin record, so the commands that decide whether a worktree is integrated cannot tell that it was. Prose failed five of five picks in a session that never loaded it.

**What was considered:**
1. **A Claude Code tool-call interception hook** — rejected. Whether such a hook fires on the Main Agent session at settings level is unmeasured, it would cost every Bash call, and it matches the command text rather than the effect, so a differently spelled command passes.
2. **An environment-marker guard** (the tool sets a marker and a hook refuses any pick without it) — rejected. It breaks the documented `git cherry-pick --continue` recovery, which runs outside the tool, and it blocks an adopter's own `-x` picks.
3. **A detective-only advisory** — rejected. The record is already lost when it fires.

**What was adopted:** `.claude/hooks/prepare-commit-msg`, a third installer-managed git hook written in plain shell. It refuses (prints `PICK REFUSED:`, leaves the pick in progress and names `git cherry-pick --abort` followed by `./scripts/mavp-operator --integrate`, or `git cherry-pick -x`) only when all of these hold: the checkout is the primary one, a pick is in progress, no rebase is in progress, the picked commit is contained in a linked worktree's HEAD and in no branch outside the linked worktrees, no remote-tracking branch and no tag, and the message carries no whole-line origin record. After its own check it runs an executable `.claude/hooks/prepare-commit-msg.local` with the same arguments and propagates a non-zero exit. Install and `--update` leave a same-named file that is not the framework's (no marker line, a symbolic link or other non-regular file, or an unreadable file) untouched and print one `kept` notice line.

**The containment condition was narrowed after the security review.** The first form refused any pick of a commit contained in a linked worktree's HEAD, which counts every ancestor of that HEAD, so an ordinary backport of an old commit that a worktree's history happened to include was refused. The condition now also requires that no branch outside the linked worktrees, no remote-tracking branch and no tag contains the commit, so only work that nothing but a linked worktree holds is refused. T-986 carries the change.

**The NUL-delimited worktree listing is deferred.** The hook reads the porcelain worktree list, which does not quote a path, so a worktree path holding a newline can add or hide an entry. A NUL-delimited listing would close it, and it is not adopted: the case is not reachable by anyone who does not already control the repository, and the form is a version-dependent parsing path whose failure would silently disable the guard. No git version number is stated for it, because none was prefetched for this record. Reopen trigger for this deferral: the guard being relied on against such an actor, or a mis-parse of the worktree list in ordinary work.

**Accepted residuals and limits.** Three bypasses stay open: a hand-typed pick with the record flag (`-x`), a no-commit pick followed by a commit (no pick is in progress at commit time), and a raw `git merge`. Two limits are stated: a commit whose only other holders are branches checked out in linked worktrees is treated as linked-worktree work, and linked worktree paths are assumed to contain no newline.

**Beside the hook:** `--integrate` echoes its plan and refuses before any pick (T-970), and the canonical pre-push gate appends every evaluation to an untracked `.mavp/push-journal.jsonl`, from which `--agent` names passed branch pushes whose range `EXECUTION_LOG.md` does not quote (T-972; `unlogged_pushes` under `### --agent` in `docs/core/OPERATOR_COMMANDS.md`).

**Consequences:** A raw pick of worktree-only work stops with the recovery named, in every project that ran `--update`. An adopter's existing `prepare-commit-msg` file is never overwritten and is never chained unless it is the framework's own. The three residuals and two limits remain discipline-held and are carried by the gate ledger's raw-git integration boundary bullet.

**Reopen trigger:** reopen this decision when a pick of linked-worktree work lands in the primary checkout without a record after the guard ships, when a hand-typed pick lands in the wrong checkout, or when a raw merge causes an incident.

**Documented in:** `docs/core/DECISIONS.md` (this record); `CLAUDE.md` — "Worktree integration"; `docs/core/ORCHESTRATION_RULES.md` — "Worktree integration — Main Agent"; `docs/core/GATE_LEDGER.md` — the raw-git integration boundary bullet; `docs/core/BOOTSTRAP_GUIDE.md` — "Prepare-commit-msg hook" and "Project checks"; `docs/core/OPERATOR_COMMANDS.md` — `### --agent`; `.claude/rules/execution-log.md` — the gate-output quoting convention.
