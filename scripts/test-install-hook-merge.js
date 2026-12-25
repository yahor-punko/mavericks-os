'use strict';
// Regression test: T-404 — installer activates the shipped hook fragments.
//
// Fresh install composes buildPostToolUseHookCommand() + the doc-sync and
// manifest-guard fragment strings (read live from templates/*.fragment.json)
// into a single sentinel-prefixed managed PostToolUse command. `--update`
// merges that composition into an existing project's .claude/settings.local.json
// idempotently: replaces the managed entry (however stale/naive it is),
// appends it if absent, adds SessionStart/PostCompact only if absent, and
// never touches unrelated hook entries.
//
// This test seeds a scratch fixture with:
//   - no settings.local.json initially written by the installer (we hand-seed
//     it directly to control its exact starting shape), containing:
//     (i)  one "legacy naive" PostToolUse entry (matcher Edit|Write) — an old
//          validate-only hook with no fragments, no sentinel;
//     (ii) one operator-custom PostToolUse entry (matcher Bash) that must
//          survive untouched.
// Runs `mavp-install.js --update <scratch>` and asserts:
//   1. the managed PostToolUse command contains all three tokens
//      (mavp-validator.js, mavp-operator-doc-sync-check.js,
//      mavp-manifest-guard.js), each positioned before the final `exit 0`;
//   2. the legacy entry was REPLACED in place, not duplicated (PostToolUse
//      array length unchanged);
//   3. the custom Bash entry survives byte-identical;
//   4. a second --update leaves settings.local.json deep-equal (no dup hook,
//      no further command change);
//   5. --no-hooks leaves the hooks block completely untouched;
//   6. (T-457) the hook always exits 0, and full validator output is printed
//      to stderr ONLY when the validator itself exits 2 (repair required):
//      (a) a validator exit-1 condition (ENOENT on a missing BACKLOG.md)
//          produces NO stderr; (b) an unrelated file path exits 0 silently;
//      (c) a genuine validator exit-1 (drifting/warning-only) fixture
//          produces NO stderr; (d) a genuine validator exit-2 (repair
//          required/failure) fixture prints the full validator report on
//          stderr; (e) (T-628) the same exit-2 fixture, edited via a
//          PROCESS_STATE.json payload instead of BACKLOG.md, also prints the
//          full validator report — proving the file-path filter now fires on
//          PROCESS_STATE.json too.
//   7. (T-430) buildPostToolUseHookCommand() self-preference: a self-hosting
//      checkout (own scripts/mavp-validator.js) resolves MAVERICKS to its own
//      scripts/, never a stale MAVERICKS_HOME.
//   8. (T-435) buildTranscriptArchiveHookCommand() self-preference: same
//      proof as (7), but for the opt-in transcript-archive SessionStart hook.
//   9-11. (T-488) migration of the pre-T-304 seeded `--validate` PostToolUse
//      hook (commit ca43986: a bare `cd <dir> && ./scripts/mavp-operator
//      --validate 2>&1`, no file filter, no debounce, exit code propagated,
//      stderr folded into stdout):
//      9.  legacy fingerprint present ALONE → replaced by the composed
//          managed command; exactly one PostToolUse Edit|Write entry remains.
//      10. legacy fingerprint AND the current sentinel-managed entry BOTH
//          present (two separate PostToolUse array entries) → collapses to
//          exactly one managed entry, not two.
//      11. an operator-authored hook that merely *mentions* --validate (e.g.
//          extra piping after the redirect) but does not match the exact
//          historical fingerprint → survives byte-identical; a fresh managed
//          entry is appended alongside it (unrecognised-hook + append-new
//          behavior unchanged from pre-T-488).
//      9-unit-security. (T-488, security review round 2) the wildcarded
//          `<path>` segment of the fingerprint must be path-shaped, not a bare
//          `.+` — a bare `.+` lets regex backtracking absorb an operator's own
//          chained command placed between `cd <path>` and the fixed tail.
//          Covers: a custom command chained with `&&`, a `;`-separated
//          pre-step, and `$()`/backtick command substitution embedded
//          directly in the path with no secondary `&&` at all.
//      9-unit-security2. (T-495) the excluded-character class also rejects a
//          CR, U+2028 LINE SEPARATOR, U+2029 PARAGRAPH SEPARATOR, or U+00A0
//          NBSP embedded in the path segment — closing the informational
//          (not exploitable) gap T-488's security review deliberately left
//          open, one assertion per added character.
//      9-unit-ordinary-paths. (T-495) the tightened class still matches
//          ordinary real-world paths: spaces, a tilde, brackets, and an `=`
//          inside a path segment.
//
// Plain node, no npm deps.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { composePostToolUseHookCommand, isManagedPostToolUseCommand, isLegacySeededValidateHookCommand } = require('./mavp-install.js');

const INSTALL_SCRIPT = path.join(__dirname, 'mavp-install.js');
// This checkout's own repo root — used as MAVERICKS_HOME when *executing* the
// composed hook command, so it resolves scripts/mavp-validator.js etc.
// deterministically from this checkout regardless of the machine's ~/.mavericks.
const FRAMEWORK_ROOT = path.resolve(__dirname, '..');

const LEGACY_HOOK_CMD =
  'INPUT=$(cat); FP=$(node -e "try{const d=JSON.parse(require(\'fs\').readFileSync(0,\'utf8\'));process.stdout.write((d.tool_input&&d.tool_input.file_path)||\'\')}catch(e){}" <<< "$INPUT"); ' +
  'case "$FP" in *BACKLOG.md|*TASK_STATUS.md) ;; *) exit 0 ;; esac; ' +
  'VOUT=$(node "$MAVERICKS/mavp-validator.js" 2>&1); VCODE=$?; exit 0';
const CUSTOM_BASH_ENTRY = {
  matcher: 'Bash',
  hooks: [{ type: 'command', command: 'echo "custom operator hook — do not touch"' }],
};

function makeScratchDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function seedFixture(prefix) {
  const scratch = makeScratchDir(prefix);
  fs.mkdirSync(path.join(scratch, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(scratch, '.claude'), { recursive: true });

  const seededSettings = {
    effortLevel: 'high',
    alwaysThinkingEnabled: true,
    hooks: {
      PostToolUse: [
        { matcher: 'Edit|Write', hooks: [{ type: 'command', command: LEGACY_HOOK_CMD }] },
        JSON.parse(JSON.stringify(CUSTOM_BASH_ENTRY)),
      ],
    },
  };
  fs.writeFileSync(
    path.join(scratch, '.claude', 'settings.local.json'),
    JSON.stringify(seededSettings, null, 2) + '\n',
    'utf8'
  );
  return { scratch, seededSettings };
}

function readSettings(scratch) {
  return JSON.parse(fs.readFileSync(path.join(scratch, '.claude', 'settings.local.json'), 'utf8'));
}

function runUpdate(scratch, extraArgs) {
  const args = [INSTALL_SCRIPT, '--update', scratch, '--stale-source-ok'].concat(extraArgs || []);
  return execFileSync('node', args, { encoding: 'utf8' });
}

function findEntryByMatcher(postToolUse, matcher) {
  return postToolUse.find(e => e && e.matcher === matcher);
}

const cleanupDirs = [];
function trackedScratch(prefix) {
  const r = seedFixture(prefix);
  cleanupDirs.push(r.scratch);
  return r;
}

try {
  // ============================================================
  // Assertions 1-3: fresh --update on a hand-seeded fixture
  // ============================================================
  const { scratch, seededSettings } = trackedScratch('mavp-hook-merge-');

  runUpdate(scratch);
  const merged = readSettings(scratch);

  assert.ok(Array.isArray(merged.hooks.PostToolUse), 'FAIL: hooks.PostToolUse missing after --update');
  assert.strictEqual(
    merged.hooks.PostToolUse.length,
    2,
    'FAIL: PostToolUse array length changed — legacy entry should be replaced in place, not duplicated'
  );

  const managedEntry = findEntryByMatcher(merged.hooks.PostToolUse, 'Edit|Write');
  assert.ok(managedEntry, 'FAIL: managed Edit|Write PostToolUse entry not found after --update');
  const managedCmd = managedEntry.hooks[0].command;

  const REQUIRED_TOKENS = ['mavp-validator.js', 'mavp-operator-doc-sync-check.js', 'mavp-manifest-guard.js'];
  for (const token of REQUIRED_TOKENS) {
    assert.ok(managedCmd.includes(token), `FAIL: managed command missing required token: ${token}`);
  }
  const finalExitIdx = managedCmd.lastIndexOf('; exit 0');
  assert.ok(finalExitIdx > -1, 'FAIL: managed command missing trailing "; exit 0"');
  for (const token of REQUIRED_TOKENS) {
    assert.ok(
      managedCmd.indexOf(token) < finalExitIdx,
      `FAIL: token "${token}" is not positioned before the final "exit 0"`
    );
  }
  console.log('Assertion 1 passed: managed command contains all three tokens, all before the final exit 0');

  assert.notStrictEqual(managedCmd, LEGACY_HOOK_CMD, 'FAIL: legacy command was left untouched, not replaced');
  console.log('Assertion 2 passed: legacy PostToolUse entry replaced in place (not duplicated)');

  const customEntry = findEntryByMatcher(merged.hooks.PostToolUse, 'Bash');
  assert.deepStrictEqual(
    customEntry,
    seededSettings.hooks.PostToolUse[1],
    'FAIL: operator-custom Bash PostToolUse entry was modified'
  );
  console.log('Assertion 3 passed: operator-custom Bash entry survives byte-identical');

  // SessionStart/PostCompact should have been added since absent from the seed.
  assert.ok(
    Array.isArray(merged.hooks.SessionStart) && merged.hooks.SessionStart.length === 1,
    'FAIL: SessionStart lifecycle hook not added'
  );
  assert.ok(
    Array.isArray(merged.hooks.PostCompact) && merged.hooks.PostCompact.length === 1,
    'FAIL: PostCompact lifecycle hook not added'
  );
  console.log('Bonus: SessionStart/PostCompact lifecycle hooks added since absent from the seed');

  // ============================================================
  // Assertion 4: second --update is a no-op (idempotent)
  // ============================================================
  const beforeSecond = readSettings(scratch);
  runUpdate(scratch);
  const afterSecond = readSettings(scratch);
  assert.deepStrictEqual(
    afterSecond,
    beforeSecond,
    'FAIL: a second --update changed settings.local.json (hooks merge is not idempotent)'
  );
  console.log('Assertion 4 passed: second --update leaves settings.local.json deep-equal (idempotent)');

  // ============================================================
  // Assertion 5: --no-hooks leaves hooks completely untouched
  // ============================================================
  const { scratch: scratchNoHooks, seededSettings: seededNoHooks } = trackedScratch('mavp-hook-merge-nohooks-');
  runUpdate(scratchNoHooks, ['--no-hooks']);
  const afterNoHooks = readSettings(scratchNoHooks);
  assert.deepStrictEqual(
    afterNoHooks.hooks,
    seededNoHooks.hooks,
    'FAIL: --no-hooks did not leave the hooks block untouched'
  );
  console.log('Assertion 5 passed: --no-hooks leaves hooks block completely untouched');

  // ============================================================
  // Assertion 6 (T-457): executing the composed managed command — the
  // exit-2-only stderr gate. The hook must ALWAYS exit 0, but full validator
  // output is printed to stderr ONLY when the validator itself exits 2
  // (repair required). Exit 1 (drifting) must stay silent at edit time.
  // ============================================================
  const execEnv = Object.assign({}, process.env, { MAVERICKS_HOME: FRAMEWORK_ROOT });

  // (a) BACKLOG.md edit payload, no BACKLOG.md present in the fixture — the
  // validator throws ENOENT and its own catch-block sets exitCode 1 (not the
  // "repair required" exit 2). Two independent stderr sources exist in the
  // composed command: (i) the sync-status pre-step, which always emits its
  // own "BACKLOG.md not found" diagnostic unconditionally (not gated by
  // VCODE — orthogonal to this task's scope, unchanged by T-457), and (ii)
  // the validator's own VOUT, gated by the T-457 VCODE>=2 rule. Since the
  // validator here exits 1 (not 2), its own full report must NOT appear in
  // stderr, even though sync-status's unrelated diagnostic does.
  const backlogPayload = JSON.stringify({ tool_input: { file_path: path.join(scratch, 'BACKLOG.md') } });
  const backlogRun = spawnSync('bash', ['-c', managedCmd], {
    input: backlogPayload,
    encoding: 'utf8',
    env: execEnv,
    timeout: 15000,
  });
  assert.strictEqual(backlogRun.status, 0, 'FAIL: managed hook did not exit 0 on a BACKLOG.md edit (must always exit 0)');
  assert.ok(
    !backlogRun.stderr.includes('MavP Validator Report'),
    'FAIL: managed hook printed the full validator report on stderr for a validator exit-1 condition — exit 1 must stay silent under the exit-2-only gate'
  );
  console.log('Assertion 6a passed: BACKLOG.md payload with validator exit 1 (ENOENT) produces no full-validator-report stderr, hook exits 0');

  // (b) unrelated file path payload — should exit 0 silently, no output at all.
  const unrelatedPayload = JSON.stringify({ tool_input: { file_path: path.join(scratch, 'README.md') } });
  const unrelatedRun = spawnSync('bash', ['-c', managedCmd], {
    input: unrelatedPayload,
    encoding: 'utf8',
    env: execEnv,
    timeout: 15000,
  });
  assert.strictEqual(unrelatedRun.status, 0, 'FAIL: managed hook did not exit 0 on an unrelated file path');
  assert.strictEqual(unrelatedRun.stdout, '', 'FAIL: managed hook produced stdout for an unrelated file path');
  assert.strictEqual(unrelatedRun.stderr, '', 'FAIL: managed hook produced stderr for an unrelated file path');
  console.log('Assertion 6b passed: unrelated file path payload exits 0 silently, no output');

  // Note (T-430): assertion 6a/6b above already double as the "adopter fixture
  // falls through to the existing chain unchanged" proof — `scratch` has a
  // scripts/ dir with no mavp-validator.js in it, and the command still
  // resolves via the MAVERICKS_HOME env var exactly as before self-preference
  // was added.

  // (c) T-457: a fixture whose validator run exits 1 (drifting — warning
  // severity only, e.g. an in_progress task missing its Repo: field) must
  // still produce NO stderr — silent covers exit 0 AND exit 1.
  const warnScratch = makeScratchDir('mavp-hook-exit1-');
  cleanupDirs.push(warnScratch);
  fs.writeFileSync(
    path.join(warnScratch, 'BACKLOG.md'),
    [
      '# BACKLOG',
      '',
      '## Active Wave',
      '',
      '### T-200 — Warning-only test',
      '- **Status:** in_progress',
      '- **Owner:** developer',
      '- **Depends on:** —',
      '- **Acceptance criteria:** n/a',
      '- **Verification type:** artifact',
      '- **Evidence expected:** n/a',
      '',
      '## Completed tasks',
      '',
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(warnScratch, 'TASK_STATUS.md'),
    [
      '# TASK STATUS',
      '',
      '## Active tasks',
      '',
      '### T-200 — Warning-only test',
      '- **Status:** in_progress',
      '- **Owner:** developer',
      '- **Verification type:** artifact',
      '- **Last verified by:** —',
      '- **Evidence:** —',
      '- **Notes:** —',
      '',
      '## Recently completed tasks',
      '',
    ].join('\n'),
    'utf8'
  );
  // Sanity: confirm this fixture really does trigger validator exit 1 (drifting),
  // not exit 0 or exit 2, before relying on it to prove the gate.
  const directWarnRun = spawnSync('node', [path.join(FRAMEWORK_ROOT, 'scripts', 'mavp-validator.js'), warnScratch], {
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.strictEqual(directWarnRun.status, 1, `FAIL: exit-1 fixture sanity check — expected validator exit 1, got ${directWarnRun.status}`);

  // MAVROOT is baked into the composed command at build time (not derived
  // from the hook payload's file_path), so a command bound to `scratch` would
  // always validate `scratch`, not warnScratch — build a fresh command whose
  // MAVROOT is warnScratch itself.
  const warnCmd = composePostToolUseHookCommand(warnScratch);
  const warnPayload = JSON.stringify({ tool_input: { file_path: path.join(warnScratch, 'BACKLOG.md') } });
  const warnRun = spawnSync('bash', ['-c', warnCmd], {
    input: warnPayload,
    encoding: 'utf8',
    env: execEnv,
    timeout: 15000,
  });
  assert.strictEqual(warnRun.status, 0, 'FAIL: managed hook did not exit 0 on a validator exit-1 (drifting) fixture');
  assert.strictEqual(
    warnRun.stderr,
    '',
    'FAIL: managed hook produced stderr for a validator exit-1 (drifting) fixture — exit 1 must stay silent'
  );
  console.log('Assertion 6c passed: validator exit-1 (drifting) fixture produces NO stderr, hook exits 0');

  // (d) T-457: a fixture whose validator run exits 2 (repair required — a
  // failure-severity finding, e.g. a duplicated T-NNN in BACKLOG.md) MUST
  // produce the full validator report on stderr.
  const failScratch = makeScratchDir('mavp-hook-exit2-');
  cleanupDirs.push(failScratch);
  fs.writeFileSync(
    path.join(failScratch, 'BACKLOG.md'),
    [
      '# BACKLOG',
      '',
      '## Active Wave',
      '',
      '### T-100 — Dup test',
      '- **Status:** planned',
      '- **Owner:** developer',
      '- **Depends on:** —',
      '- **Acceptance criteria:** n/a',
      '- **Verification type:** artifact',
      '- **Evidence expected:** n/a',
      '',
      '### T-100 — Dup test',
      '- **Status:** planned',
      '- **Owner:** developer',
      '- **Depends on:** —',
      '- **Acceptance criteria:** n/a',
      '- **Verification type:** artifact',
      '- **Evidence expected:** n/a',
      '',
      '## Completed tasks',
      '',
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(failScratch, 'TASK_STATUS.md'),
    [
      '# TASK STATUS',
      '',
      '## Active tasks',
      '',
      '### T-100 — Dup test',
      '- **Status:** planned',
      '- **Owner:** developer',
      '- **Verification type:** artifact',
      '- **Last verified by:** —',
      '- **Evidence:** —',
      '- **Notes:** —',
      '',
      '## Recently completed tasks',
      '',
    ].join('\n'),
    'utf8'
  );
  // Sanity: confirm this fixture really does trigger validator exit 2 (repair
  // required), not exit 0 or exit 1, before relying on it to prove the gate.
  const directFailRun = spawnSync('node', [path.join(FRAMEWORK_ROOT, 'scripts', 'mavp-validator.js'), failScratch], {
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.strictEqual(directFailRun.status, 2, `FAIL: exit-2 fixture sanity check — expected validator exit 2, got ${directFailRun.status}`);

  // Same reasoning as warnCmd above: build a fresh command bound to failScratch.
  const failCmd = composePostToolUseHookCommand(failScratch);
  const failPayload = JSON.stringify({ tool_input: { file_path: path.join(failScratch, 'BACKLOG.md') } });
  const failRun = spawnSync('bash', ['-c', failCmd], {
    input: failPayload,
    encoding: 'utf8',
    env: execEnv,
    timeout: 15000,
  });
  assert.strictEqual(failRun.status, 0, 'FAIL: managed hook did not exit 0 on a validator exit-2 (repair required) fixture');
  assert.ok(
    failRun.stderr && failRun.stderr.includes('duplicate_task_id'),
    'FAIL: managed hook did not print full validator output on stderr for a validator exit-2 (repair required) fixture'
  );
  assert.ok(
    failRun.stderr.includes('REPAIR REQUIRED'),
    'FAIL: managed hook stderr for the exit-2 fixture does not contain the validator\'s full repair-required report'
  );
  console.log('Assertion 6d passed: validator exit-2 (repair required) fixture prints full validator output on stderr, hook exits 0');

  // (e) T-628: the file-path filter must additionally fire on PROCESS_STATE.json
  // edits (previously BACKLOG.md/TASK_STATUS.md only), so the same exit-2 gate
  // proven in 6d also fires when the edited file is PROCESS_STATE.json.
  const processStatePayload = JSON.stringify({ tool_input: { file_path: path.join(failScratch, 'PROCESS_STATE.json') } });
  const processStateRun = spawnSync('bash', ['-c', failCmd], {
    input: processStatePayload,
    encoding: 'utf8',
    env: execEnv,
    timeout: 15000,
  });
  assert.strictEqual(processStateRun.status, 0, 'FAIL: managed hook did not exit 0 on a PROCESS_STATE.json edit (must always exit 0)');
  assert.ok(
    processStateRun.stderr && processStateRun.stderr.includes('duplicate_task_id'),
    'FAIL: managed hook did not print full validator output on stderr for a PROCESS_STATE.json edit against a validator exit-2 (repair required) fixture'
  );
  console.log('Assertion 6e passed: PROCESS_STATE.json payload against a validator exit-2 fixture prints full validator output on stderr, hook exits 0 (T-628 filter extension)');

  // ============================================================
  // Assertion 7 (T-430): self-preference — a target project that IS a full
  // mavericks checkout (has its own scripts/mavp-validator.js) must resolve
  // MAVERICKS to its own scripts/ dir, even when MAVERICKS_HOME points at a
  // deliberately stale sibling installation. Uses stub validator scripts with
  // distinct markers so we can tell which one actually ran.
  // ============================================================
  // T-457: the stub validator must exit(2) — not exit(1) — so its stderr
  // marker still leaks through the hook's exit-2-only stderr gate (VCODE>=2).
  // An exit(1) stub would be silent under the new gate and this assertion
  // would no longer be able to tell which validator ran.
  function seedStubMavericksScripts(dir, marker) {
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'scripts', 'mavp-validator.js'),
      `#!/usr/bin/env node\nprocess.stderr.write(${JSON.stringify(marker)} + '\\n');\nprocess.exit(2);\n`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(dir, 'scripts', 'mavp-operator-sync-status.js'),
      '#!/usr/bin/env node\n// no-op stub for T-430 hook-resolution test\n',
      'utf8'
    );
  }

  const selfHostScratch = makeScratchDir('mavp-hook-selfpref-');
  cleanupDirs.push(selfHostScratch);
  fs.mkdirSync(path.join(selfHostScratch, '.claude'), { recursive: true });
  seedStubMavericksScripts(selfHostScratch, 'LOCAL_VALIDATOR_RAN');

  runUpdate(selfHostScratch);
  const selfHostSettings = readSettings(selfHostScratch);
  const selfHostManagedEntry = findEntryByMatcher(selfHostSettings.hooks.PostToolUse, 'Edit|Write');
  assert.ok(selfHostManagedEntry, 'FAIL: managed Edit|Write PostToolUse entry not found for self-host fixture');
  const selfHostCmd = selfHostManagedEntry.hooks[0].command;

  const staleHome = makeScratchDir('mavp-hook-stalehome-');
  cleanupDirs.push(staleHome);
  seedStubMavericksScripts(staleHome, 'STALE_VALIDATOR_RAN');

  const selfPrefEnv = Object.assign({}, process.env, { MAVERICKS_HOME: staleHome });
  const selfPrefPayload = JSON.stringify({ tool_input: { file_path: path.join(selfHostScratch, 'BACKLOG.md') } });
  const selfPrefRun = spawnSync('bash', ['-c', selfHostCmd], {
    input: selfPrefPayload,
    encoding: 'utf8',
    env: selfPrefEnv,
    timeout: 15000,
  });
  assert.strictEqual(selfPrefRun.status, 0, 'FAIL: managed hook did not exit 0 with self-preference active (must always exit 0)');
  assert.ok(
    selfPrefRun.stderr.includes('LOCAL_VALIDATOR_RAN'),
    'FAIL: self-hosting fixture did not run its own local scripts/mavp-validator.js'
  );
  assert.ok(
    !selfPrefRun.stderr.includes('STALE_VALIDATOR_RAN'),
    'FAIL: self-hosting fixture ran the stale MAVERICKS_HOME validator instead of preferring its own local scripts/'
  );
  console.log('Assertion 7 passed: self-hosting checkout resolves MAVERICKS to its own scripts/, ignoring a deliberately stale MAVERICKS_HOME');

  // ============================================================
  // Assertion 8 (T-435): self-preference for buildTranscriptArchiveHookCommand
  // — mirrors Assertion 7, but for the transcript-archive SessionStart sweep
  // hook rather than the PostToolUse validator hook. The transcript-archive
  // hook is opt-in (--transcript-archive), so this reuses the same
  // selfHostScratch/staleHome fixtures from Assertion 7 (each already carrying
  // a scripts/mavp-validator.js with a distinct marker) and adds a stub
  // scripts/mavp-transcript-archive.js to each, with its own distinct marker,
  // so we can observe which one the composed command actually invokes.
  // ============================================================
  function seedStubTranscriptArchiveScript(dir, marker) {
    fs.writeFileSync(
      path.join(dir, 'scripts', 'mavp-transcript-archive.js'),
      `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(marker)} + '\\n');\n`,
      'utf8'
    );
  }

  seedStubTranscriptArchiveScript(selfHostScratch, 'LOCAL_ARCHIVE_RAN');
  seedStubTranscriptArchiveScript(staleHome, 'STALE_ARCHIVE_RAN');

  runUpdate(selfHostScratch, ['--transcript-archive']);
  const selfHostSettingsWithArchive = readSettings(selfHostScratch);
  const sessionStartEntries = selfHostSettingsWithArchive.hooks.SessionStart || [];
  let transcriptArchiveCmd = null;
  for (const entry of sessionStartEntries) {
    if (!entry || !Array.isArray(entry.hooks)) continue;
    for (const h of entry.hooks) {
      if (h && typeof h.command === 'string' && h.command.includes('mavp-transcript-archive.js')) {
        transcriptArchiveCmd = h.command;
      }
    }
  }
  assert.ok(
    transcriptArchiveCmd,
    'FAIL: transcript-archive SessionStart hook command not found after --update --transcript-archive'
  );

  const archivePrefEnv = Object.assign({}, process.env, { MAVERICKS_HOME: staleHome });
  const archivePrefRun = spawnSync('bash', ['-c', transcriptArchiveCmd], {
    encoding: 'utf8',
    env: archivePrefEnv,
    timeout: 15000,
  });
  assert.strictEqual(
    archivePrefRun.status,
    0,
    'FAIL: transcript-archive hook did not exit 0 with self-preference active (must always exit 0)'
  );
  assert.ok(
    archivePrefRun.stdout.includes('LOCAL_ARCHIVE_RAN'),
    'FAIL: self-hosting fixture did not run its own local scripts/mavp-transcript-archive.js'
  );
  assert.ok(
    !archivePrefRun.stdout.includes('STALE_ARCHIVE_RAN'),
    'FAIL: self-hosting fixture ran the stale MAVERICKS_HOME transcript-archive script instead of preferring its own local scripts/'
  );
  console.log('Assertion 8 passed: transcript-archive hook resolves MAVERICKS to its own scripts/, ignoring a deliberately stale MAVERICKS_HOME');

  // ============================================================
  // Assertions 9-11 (T-488): pre-T-304 seeded `--validate` hook migration.
  // ============================================================

  // Unit-level sanity check on the fingerprint predicate itself, before the
  // integration-level --update runs below.
  const unitFixtureDir = '/private/tmp/example-scratch-project';
  const exactLegacyCmd = `cd ${unitFixtureDir} && ./scripts/mavp-operator --validate 2>&1`;
  assert.strictEqual(
    isLegacySeededValidateHookCommand(exactLegacyCmd),
    true,
    'FAIL: isLegacySeededValidateHookCommand did not recognise the exact historical fingerprint'
  );
  assert.strictEqual(
    isManagedPostToolUseCommand(exactLegacyCmd),
    true,
    'FAIL: isManagedPostToolUseCommand did not recognise the exact historical fingerprint as managed'
  );
  const nearMissCmds = [
    `cd ${unitFixtureDir} && ./scripts/mavp-operator --validate 2>&1 | tee /tmp/hook.log`,
    `cd ${unitFixtureDir} && ./scripts/mavp-operator --validate --verbose 2>&1`,
    `cd ${unitFixtureDir} && ./scripts/mavp-operator --validate`,
    `echo pre && cd ${unitFixtureDir} && ./scripts/mavp-operator --validate 2>&1`,
    `cd ${unitFixtureDir} && ./scripts/mavp-operator --validate 2>&1; echo done`,
  ];
  for (const cmd of nearMissCmds) {
    assert.strictEqual(
      isLegacySeededValidateHookCommand(cmd),
      false,
      `FAIL: fingerprint falsely matched a near-miss custom hook: ${cmd}`
    );
  }
  console.log('Assertion 9-unit passed: fingerprint matches the exact historical shape only, rejects near-miss variants');

  // Security-review regression (T-488, round 2): the wildcarded `<path>`
  // segment must be path-shaped, NOT a bare `.+`. A bare `.+` is greedy but
  // not possessive, so JS regex backtracking can let that segment "absorb" an
  // operator's own chained pre-step placed between `cd <path>` and the fixed
  // `&& ./scripts/mavp-operator --validate 2>&1` tail — the engine just
  // retries with a shorter `.+` match until the fixed suffix literal lines up
  // later in the string. Confirmed live by the security reviewer with three
  // shapes; a fourth (command substitution with no secondary `&&` at all) is
  // added here to prove the fix holds for a different member of the same
  // "compound shell syntax hiding inside a supposedly-bare path" class, not
  // just the `&&`-chained one the reviewer happened to hand us.
  const compoundCommandCmds = [
    // (a) the reviewer's confirmed shape: a custom command chained between cd and the tail.
    `cd ${unitFixtureDir} && ./scripts/my-custom-lint.sh && ./scripts/mavp-operator --validate 2>&1`,
    // (b) a `;`-separated pre-step (no `&&` at all before the tail's own `&&`).
    `cd ${unitFixtureDir}; ./scripts/mavp-operator --validate 2>&1`,
    // (c) command substitution embedded directly in the path segment, with
    // only the ONE required `&&` present — proves the character class itself
    // (not just the `&`/`;` chained-command exclusion) is doing the work,
    // since there is no secondary `&&`/`;` here for a naive fix to catch.
    `cd ${unitFixtureDir}/$(touch /tmp/pwned) && ./scripts/mavp-operator --validate 2>&1`,
    // (d) a subshell via backticks, same reasoning as (c).
    `cd ${unitFixtureDir}/\`touch /tmp/pwned\` && ./scripts/mavp-operator --validate 2>&1`,
  ];
  for (const cmd of compoundCommandCmds) {
    assert.strictEqual(
      isLegacySeededValidateHookCommand(cmd),
      false,
      `FAIL: fingerprint falsely matched a compound-command shape (security regression): ${cmd}`
    );
  }
  console.log('Assertion 9-unit-security passed: fingerprint rejects compound-command shapes (chained command, ;-separated pre-step, $() and backtick subshells)');

  // T-495: the excluded-character class additionally excludes CR, U+2028 LINE
  // SEPARATOR, U+2029 PARAGRAPH SEPARATOR, and U+00A0 NBSP — closing the
  // informational (not exploitable) gap T-488's security review deliberately
  // left open: none of these five bytes is a bash metacharacter or default-IFS
  // whitespace, so none could ever hide a second executed command, but the
  // surrounding comment claimed the class excluded any control/separator byte
  // and it did not. One assertion per added character, each differing from the
  // genuine seed only by that character appearing inside the path segment.
  const CR = String.fromCharCode(0x0d);
  const LINE_SEPARATOR = String.fromCharCode(0x2028);
  const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);
  const NBSP = String.fromCharCode(0xa0);
  const addedExclusionCmds = {
    CR: `cd ${unitFixtureDir}/sub${CR}dir && ./scripts/mavp-operator --validate 2>&1`,
    LINE_SEPARATOR: `cd ${unitFixtureDir}/sub${LINE_SEPARATOR}dir && ./scripts/mavp-operator --validate 2>&1`,
    PARAGRAPH_SEPARATOR: `cd ${unitFixtureDir}/sub${PARAGRAPH_SEPARATOR}dir && ./scripts/mavp-operator --validate 2>&1`,
    NBSP: `cd ${unitFixtureDir}/sub${NBSP}dir && ./scripts/mavp-operator --validate 2>&1`,
  };
  for (const [label, cmd] of Object.entries(addedExclusionCmds)) {
    assert.strictEqual(
      isLegacySeededValidateHookCommand(cmd),
      false,
      `FAIL: fingerprint falsely matched a path containing ${label} (T-495 regression): ${JSON.stringify(cmd)}`
    );
  }
  console.log('Assertion 9-unit-security2 passed: fingerprint rejects CR, U+2028, U+2029, and NBSP embedded in the path segment');

  // T-495: confirm the tightened class still matches ordinary real-world paths
  // (spaces, tilde, brackets, an `=` inside a segment) — a class so tight it
  // rejects real paths would silently stop migrating real legacy hooks.
  const ordinaryPaths = [
    `${unitFixtureDir}/my project with spaces`,
    `${unitFixtureDir}/~backup-project`,
    `${unitFixtureDir}/[archived]-project`,
    `${unitFixtureDir}/key=value-project`,
  ];
  for (const p of ordinaryPaths) {
    const cmd = `cd ${p} && ./scripts/mavp-operator --validate 2>&1`;
    assert.strictEqual(
      isLegacySeededValidateHookCommand(cmd),
      true,
      `FAIL: fingerprint rejected an ordinary real-world path (T-495 regression): ${JSON.stringify(p)}`
    );
  }
  console.log('Assertion 9-unit-ordinary-paths passed: fingerprint still matches ordinary paths with spaces, tilde, brackets, and an = segment');

  // --- Assertion 9: legacy fingerprint present ALONE -> replaced ---
  const legacyOnlyScratch = makeScratchDir('mavp-hook-legacy-only-');
  cleanupDirs.push(legacyOnlyScratch);
  fs.mkdirSync(path.join(legacyOnlyScratch, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(legacyOnlyScratch, '.claude'), { recursive: true });
  const legacyOnlyCmd = `cd ${legacyOnlyScratch} && ./scripts/mavp-operator --validate 2>&1`;
  const legacyOnlySettingsBefore = {
    hooks: {
      PostToolUse: [
        { matcher: 'Edit|Write', hooks: [{ type: 'command', command: legacyOnlyCmd }] },
      ],
    },
  };
  fs.writeFileSync(
    path.join(legacyOnlyScratch, '.claude', 'settings.local.json'),
    JSON.stringify(legacyOnlySettingsBefore, null, 2) + '\n',
    'utf8'
  );
  console.log('Assertion 9 — before:', JSON.stringify(legacyOnlySettingsBefore.hooks.PostToolUse));
  runUpdate(legacyOnlyScratch);
  const legacyOnlyAfter = readSettings(legacyOnlyScratch);
  console.log('Assertion 9 — after:', JSON.stringify(legacyOnlyAfter.hooks.PostToolUse));
  assert.strictEqual(
    legacyOnlyAfter.hooks.PostToolUse.length,
    1,
    'FAIL: legacy-only fixture did not collapse to exactly one PostToolUse entry'
  );
  assert.strictEqual(
    legacyOnlyAfter.hooks.PostToolUse[0].matcher,
    'Edit|Write',
    'FAIL: surviving PostToolUse entry lost its Edit|Write matcher'
  );
  assert.notStrictEqual(
    legacyOnlyAfter.hooks.PostToolUse[0].hooks[0].command,
    legacyOnlyCmd,
    'FAIL: legacy-only fixture command was left untouched, not replaced'
  );
  assert.strictEqual(
    isManagedPostToolUseCommand(legacyOnlyAfter.hooks.PostToolUse[0].hooks[0].command),
    true,
    'FAIL: surviving command after legacy-only migration is not recognised as managed'
  );
  console.log('Assertion 9 passed: legacy-only fixture replaced, exactly one PostToolUse entry remains');

  // --- Assertion 10: legacy fingerprint AND current managed entry BOTH present -> collapse to one ---
  const bothScratch = makeScratchDir('mavp-hook-legacy-and-managed-');
  cleanupDirs.push(bothScratch);
  fs.mkdirSync(path.join(bothScratch, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(bothScratch, '.claude'), { recursive: true });
  const bothLegacyCmd = `cd ${bothScratch} && ./scripts/mavp-operator --validate 2>&1`;
  const bothManagedCmd = composePostToolUseHookCommand(bothScratch);
  const bothSettingsBefore = {
    hooks: {
      PostToolUse: [
        { matcher: 'Edit|Write', hooks: [{ type: 'command', command: bothLegacyCmd }] },
        { matcher: 'Edit|Write', hooks: [{ type: 'command', command: bothManagedCmd }] },
      ],
    },
  };
  fs.writeFileSync(
    path.join(bothScratch, '.claude', 'settings.local.json'),
    JSON.stringify(bothSettingsBefore, null, 2) + '\n',
    'utf8'
  );
  console.log('Assertion 10 — before:', JSON.stringify(bothSettingsBefore.hooks.PostToolUse.map(e => ({ matcher: e.matcher, cmdLen: e.hooks[0].command.length }))));
  runUpdate(bothScratch);
  const bothAfter = readSettings(bothScratch);
  console.log('Assertion 10 — after:', JSON.stringify(bothAfter.hooks.PostToolUse.map(e => ({ matcher: e.matcher, cmdLen: e.hooks[0].command.length }))));
  assert.strictEqual(
    bothAfter.hooks.PostToolUse.length,
    1,
    'FAIL: legacy+managed fixture did not collapse to exactly one PostToolUse entry'
  );
  assert.strictEqual(
    bothAfter.hooks.PostToolUse[0].hooks[0].command,
    bothManagedCmd,
    'FAIL: surviving command after collapse does not equal the composed managed command'
  );
  console.log('Assertion 10 passed: legacy+managed fixture collapses to exactly one managed PostToolUse entry');

  // --- Assertion 11: operator-authored hook mentioning --validate in a different shape -> survives byte-identical ---
  const customScratch = makeScratchDir('mavp-hook-custom-validate-');
  cleanupDirs.push(customScratch);
  fs.mkdirSync(path.join(customScratch, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(customScratch, '.claude'), { recursive: true });
  // Deliberately similar-looking to the historical fingerprint but NOT an
  // exact match: extra piping after the redirect. An operator could plausibly
  // have written this themselves — it must never be silently replaced.
  const customValidateCmd = `cd ${customScratch} && ./scripts/mavp-operator --validate 2>&1 | tee /tmp/custom-hook.log`;
  const customValidateEntry = { matcher: 'Edit|Write', hooks: [{ type: 'command', command: customValidateCmd }] };
  const customSettingsBefore = {
    hooks: { PostToolUse: [JSON.parse(JSON.stringify(customValidateEntry))] },
  };
  fs.writeFileSync(
    path.join(customScratch, '.claude', 'settings.local.json'),
    JSON.stringify(customSettingsBefore, null, 2) + '\n',
    'utf8'
  );
  console.log('Assertion 11 — before:', JSON.stringify(customSettingsBefore.hooks.PostToolUse));
  runUpdate(customScratch);
  const customAfter = readSettings(customScratch);
  console.log('Assertion 11 — after:', JSON.stringify(customAfter.hooks.PostToolUse));
  const survivingCustomEntry = customAfter.hooks.PostToolUse.find(
    e => e && e.hooks && e.hooks[0] && e.hooks[0].command === customValidateCmd
  );
  assert.ok(
    survivingCustomEntry,
    'FAIL: operator-authored near-miss --validate hook was not found untouched after --update'
  );
  assert.deepStrictEqual(
    survivingCustomEntry,
    customValidateEntry,
    'FAIL: operator-authored near-miss --validate hook was modified'
  );
  console.log('Assertion 11 passed: operator-authored hook mentioning --validate in a different shape survives byte-identical');

  // ============================================================
  // T-1033: an unexpected settings shape is left as written, the merge that needed
  // it is skipped with one line naming the key, and independent merges still run.
  // ============================================================
  const SHAPE_BASE = { effortLevel: 'high', alwaysThinkingEnabled: true, fallbackModel: ['opus'] };
  const shapeFixture = (prefix, local, shared) => {
    const dir = makeScratchDir(prefix);
    cleanupDirs.push(dir);
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
    if (local) fs.writeFileSync(path.join(dir, '.claude', 'settings.local.json'), JSON.stringify(Object.assign({}, SHAPE_BASE, local), null, 2) + '\n', 'utf8');
    if (shared) fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify(shared, null, 2) + '\n', 'utf8');
    return dir;
  };
  const rawLocal = (dir) => fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8');
  const rawShared = (dir) => fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8');
  const linesAbout = (out, needle) => out.split('\n').filter(l => l.includes(needle));
  const hasManaged = (list) => Array.isArray(list) && list.some(e => e && Array.isArray(e.hooks) && e.hooks.some(h => h && typeof h.command === 'string' && isManagedPostToolUseCommand(h.command)));
  const hasLifecycle = (list) => Array.isArray(list) && list.some(e => e && Array.isArray(e.hooks) && e.hooks.some(h => h && typeof h.command === 'string' && h.command.includes('mavp-operator --agent')));

  // (1) hooks that is not an object: the file is byte-identical, one line names hooks.
  for (const [label, odd] of [['an array', [{ keep: 'me' }]], ['a string', 'oops'], ['null', null]]) {
    const dir = shapeFixture('mavp-shape-hooks-', { hooks: odd });
    const before = rawLocal(dir);
    const out = runUpdate(dir);
    assert.strictEqual(rawLocal(dir), before, `FAIL: hooks as ${label}: settings.local.json is not byte-identical`);
    const said = linesAbout(out, '(hooks is not a JSON object');
    assert.strictEqual(said.length, 1, `FAIL: hooks as ${label}: expected exactly one line naming hooks\n${out}`);
    assert.ok(said[0].includes('hooks merge skipped'), `FAIL: hooks as ${label}: the line must say the hooks merge was skipped\n${said[0]}`);
  }
  console.log('T-1033 (1) passed: hooks as an array, a string or null leaves the file byte-identical with one naming line');

  // (2) an event value of the wrong type is deep-equal afterwards, one line names it, the rest is still merged.
  const EVENT_SHAPES = [
    ['PostToolUse', { matcher: 'Edit|Write', hooks: [] }],
    ['SessionStart', { hooks: [] }],
    ['PostCompact', { hooks: [] }],
    ['PostToolUse', 'oops'],
    ['SessionStart', null],
  ];
  for (const [eventName, odd] of EVENT_SHAPES) {
    const dir = shapeFixture('mavp-shape-event-', { hooks: { Custom: [{ keep: 'me' }], [eventName]: JSON.parse(JSON.stringify(odd)) } });
    const out = runUpdate(dir);
    const after = readSettings(dir);
    const where = `hooks.${eventName} as ${JSON.stringify(odd)}`;
    assert.deepStrictEqual(after.hooks[eventName], odd, `FAIL: ${where} was changed`);
    const said = linesAbout(out, `(hooks.${eventName} is not an array`);
    assert.strictEqual(said.length, 1, `FAIL: ${where}: expected exactly one line naming the key\n${out}`);
    assert.deepStrictEqual(after.hooks.Custom, [{ keep: 'me' }], `FAIL: ${where}: another hook key changed`);
    if (eventName !== 'PostToolUse') assert.ok(hasManaged(after.hooks.PostToolUse), `FAIL: ${where}: the managed PostToolUse entry was not added`);
    if (eventName !== 'SessionStart') assert.ok(hasLifecycle(after.hooks.SessionStart), `FAIL: ${where}: SessionStart lifecycle hook was not added`);
    if (eventName !== 'PostCompact') assert.ok(hasLifecycle(after.hooks.PostCompact), `FAIL: ${where}: PostCompact lifecycle hook was not added`);
  }
  // SessionStart with --transcript-archive: no transcript entry, no ignore line for a dir nothing writes, still one line.
  {
    const dir = shapeFixture('mavp-shape-ts-', { hooks: { SessionStart: { hooks: [] } } });
    const out = runUpdate(dir, ['--transcript-archive']);
    assert.deepStrictEqual(readSettings(dir).hooks.SessionStart, { hooks: [] }, 'FAIL: SessionStart changed with --transcript-archive');
    assert.strictEqual(linesAbout(out, '(hooks.SessionStart is not an array').length, 1, `FAIL: SessionStart named more or less than once with --transcript-archive\n${out}`);
    const gi = fs.existsSync(path.join(dir, '.gitignore')) ? fs.readFileSync(path.join(dir, '.gitignore'), 'utf8') : '';
    assert.ok(!gi.split('\n').includes('.mavp/transcripts/'), 'FAIL: a transcripts ignore line was added though no hook was');
  }
  console.log('T-1033 (2) passed: a non-array event value is left deep-equal, named once, and the other managed entries are still added');

  // (4) the permissions backfill beside the defaultMode seeding.
  for (const [label, odd] of [['a string', 'oops'], ['an array', ['x']], ['null', null], ['false', false], ['a number', 0]]) {
    const dir = shapeFixture('mavp-shape-perm-', { hooks: {} }, { permissions: odd, keep: 'me', worktree: { baseRef: 'fresh' } });
    const before = rawShared(dir);
    const out = runUpdate(dir);
    assert.strictEqual(rawShared(dir), before, `FAIL: permissions as ${label}: settings.json is not byte-identical`);
    assert.strictEqual(linesAbout(out, 'permissions.defaultMode backfill skipped').length, 1, `FAIL: permissions as ${label}: expected exactly one naming line from the defaultMode backfill\n${out}`);
  }
  {
    // the usual shapes still seed: absent permissions and an object without defaultMode
    const absent = shapeFixture('mavp-shape-perm-ok-', { hooks: {} }, { keep: 'me' });
    runUpdate(absent);
    assert.strictEqual(JSON.parse(rawShared(absent)).permissions.defaultMode, 'bypassPermissions', 'FAIL: absent permissions no longer seeded');
    const obj = shapeFixture('mavp-shape-perm-ok2-', { hooks: {} }, { permissions: { allow: ['Read'] } });
    runUpdate(obj);
    const seeded = JSON.parse(rawShared(obj)).permissions;
    assert.strictEqual(seeded.defaultMode, 'bypassPermissions', 'FAIL: permissions object without defaultMode no longer seeded');
    assert.deepStrictEqual(seeded.allow, ['Read'], 'FAIL: permissions.allow changed');
  }
  console.log('T-1033 (4) passed: a non-object permissions value is left byte-identical with one naming line; usual shapes still seed');

  // ============================================================
  // T-1033 follow-up (security review): no silent gaps.
  // ============================================================
  const runInstallRaw = (dir, args) => execFileSync('node', [INSTALL_SCRIPT, ...args, dir, '--stale-source-ok'].filter(a => a !== undefined), { encoding: 'utf8' });
  const gitignoreOf = (dir) => (fs.existsSync(path.join(dir, '.gitignore')) ? fs.readFileSync(path.join(dir, '.gitignore'), 'utf8') : '').split('\n');

  // (5) the real run says the deny entries were not added, and why; no line when opted out.
  const DENY_NOT_ADDED = 'permissions.deny entries were not added';
  const rawSharedText = (dir) => fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8');
  for (const [label, shared, key] of [
    ['permissions is a string', { permissions: 'oops', worktree: { baseRef: 'fresh' } }, '(permissions is not a JSON object'],
    ['permissions is null', { permissions: null, worktree: { baseRef: 'fresh' } }, '(permissions is not a JSON object'],
    ['permissions.deny is an object', { permissions: { defaultMode: 'plan', deny: { a: 1 } }, worktree: { baseRef: 'fresh' } }, '(permissions.deny is not an array'],
    ['permissions.deny is a string', { permissions: { defaultMode: 'plan', deny: 'oops' }, worktree: { baseRef: 'fresh' } }, '(permissions.deny is not an array'],
    ['top level is an array', [{ permissions: {} }], '(file is not a valid JSON object'],
  ]) {
    const dir = shapeFixture('mavp-shape-deny-', { hooks: {} }, shared);
    const before = rawSharedText(dir);
    const out = runUpdate(dir);
    assert.strictEqual(rawSharedText(dir), before, `FAIL: ${label}: settings.json is not byte-identical`);
    const said = linesAbout(out, DENY_NOT_ADDED);
    assert.strictEqual(said.length, 1, `FAIL: ${label}: expected exactly one line saying the deny entries were not added\n${out}`);
    assert.ok(said[0].includes(key), `FAIL: ${label}: the line must name ${key}\n${said[0]}`);
  }
  {
    // opted out: the record is in PROCESS_STATE.json, or --no-deny-rules is given: no such line
    const dir = shapeFixture('mavp-shape-deny-optout-', { hooks: {} }, { permissions: 'oops' });
    fs.writeFileSync(path.join(dir, 'PROCESS_STATE.json'), JSON.stringify({ wave: 1, installer_optouts: ['pkill-killall-deny'] }, null, 2) + '\n', 'utf8');
    const recorded = runUpdate(dir);
    assert.strictEqual(linesAbout(recorded, DENY_NOT_ADDED).length, 0, `FAIL: a line about added deny entries printed for an opted-out project\n${recorded}`);
    const flagged = runUpdate(shapeFixture('mavp-shape-deny-flag-', { hooks: {} }, { permissions: 'oops' }), ['--no-deny-rules']);
    assert.strictEqual(linesAbout(flagged, DENY_NOT_ADDED).length, 0, `FAIL: a line about added deny entries printed with --no-deny-rules\n${flagged}`);
  }
  console.log('T-1033 (5) passed: --update says the deny entries were not added for permissions, permissions.deny and a top-level array; silent when opted out');

  // (6) the two gitignore lines are ensured on every return path of the hooks merge.
  for (const [label, makeLocal, extra] of [
    ['hooks is a string', () => JSON.stringify({ ...SHAPE_BASE, hooks: 'oops' }, null, 2) + '\n', []],
    ['hooks is a string with --turn-notice', () => JSON.stringify({ ...SHAPE_BASE, hooks: 'oops' }, null, 2) + '\n', ['--turn-notice']],
    ['malformed JSON', () => '{ "hooks": ', []],
    ['top level is an array', () => '[1, 2]\n', []],
  ]) {
    for (const mode of ['--update', '--hooks-only']) {
      const dir = makeScratchDir('mavp-shape-gi-');
      cleanupDirs.push(dir);
      fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.claude', 'settings.local.json'), makeLocal(), 'utf8');
      const before = rawLocal(dir);
      const out = mode === '--update' ? runUpdate(dir, extra) : runInstallRaw(dir, ['--hooks-only', ...extra]);
      const where = `${label} (${mode})`;
      assert.strictEqual(rawLocal(dir), before, `FAIL: ${where}: settings.local.json changed`);
      const gi = gitignoreOf(dir);
      assert.ok(gi.includes('.mavp-hook-ts'), `FAIL: ${where}: .mavp-hook-ts not in .gitignore\n${out}`);
      assert.ok(gi.includes('HANDOFF.md'), `FAIL: ${where}: HANDOFF.md not in .gitignore\n${out}`);
    }
  }
  console.log('T-1033 (6) passed: the debounce and HANDOFF.md gitignore lines are ensured on --update and --hooks-only for every early return');

  // (7) a top-level array settings.local.json is left byte-identical, with no success line.
  {
    const dir = makeScratchDir('mavp-shape-toparr-');
    cleanupDirs.push(dir);
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude', 'settings.local.json'), '[ 1,   2 ]', 'utf8');
    const out = runUpdate(dir);
    assert.strictEqual(rawLocal(dir), '[ 1,   2 ]', 'FAIL: a top-level array settings.local.json was rewritten');
    assert.strictEqual(linesAbout(out, 'backfilled').filter(l => l.includes('settings.local.json')).length, 0, `FAIL: a backfill success line was printed for a top-level array\n${out}`);
    assert.strictEqual(linesAbout(out, 'fallbackModel').length, 0, `FAIL: a fallbackModel line was printed for a top-level array\n${out}`);
  }
  console.log('T-1033 (7) passed: a top-level array settings.local.json stays byte-identical with no backfill line');

  // ============================================================
  // T-1058: the shared-checkout guard, one managed PreToolUse entry, on by default.
  // ============================================================
  {
    const GUARD = ': mavp-shared-checkout-guard-hook;';
    const GUARD_SCRIPT = 'mavp-shared-checkout-guard-hook.js';
    const guardHooks = (settings) => ((settings.hooks && Array.isArray(settings.hooks.PreToolUse)) ? settings.hooks.PreToolUse : [])
      .flatMap((e) => (e && Array.isArray(e.hooks) ? e.hooks.map((h) => ({ e, h })) : []))
      .filter(({ h }) => h && typeof h.command === 'string' && h.command.startsWith(GUARD));
    const install = (args) => {
      const r = spawnSync('node', [INSTALL_SCRIPT, ...args, '--stale-source-ok'], { encoding: 'utf8' });
      return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
    };
    const freshDir = (prefix) => { const d = makeScratchDir(prefix); cleanupDirs.push(d); return d; };
    const expectOneGuard = (dir, where) => {
      const found = guardHooks(readSettings(dir));
      assert.strictEqual(found.length, 1, `FAIL: ${where}: expected exactly one managed PreToolUse guard, found ${found.length}`);
      assert.strictEqual(found[0].e.matcher, 'Bash', `FAIL: ${where}: the guard entry must carry matcher Bash`);
      assert.strictEqual(found[0].h.type, 'command', `FAIL: ${where}: type`);
      assert.strictEqual(found[0].h.timeout, 10, `FAIL: ${where}: timeout 10`);
      assert.ok(found[0].h.command.includes(GUARD_SCRIPT) && found[0].h.command.endsWith('[ $? -eq 2 ] && exit 3; exit 0 ); [ $? -eq 3 ] && exit 2; exit 0'), `FAIL: ${where}: command shape\n${found[0].h.command}`);
      return found[0];
    };
    // Operator-authored PreToolUse entries: one names the script but has no sentinel.
    const OPERATOR_PRE = [
      { matcher: 'Bash', hooks: [{ type: 'command', command: `node /opt/custom/${GUARD_SCRIPT} --mine` }] },
      { matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'echo operator pre-edit', timeout: 3 }] },
    ];

    // (f1) fresh install adds exactly one; a second fresh install and an --update change nothing.
    const fresh = freshDir('mavp-guard-fresh-');
    const f1 = install([fresh]);
    assert.strictEqual(f1.status, 0, f1.out);
    const freshGuard = expectOneGuard(fresh, 'fresh install');
    assert.strictEqual(readSettings(fresh).hooks.PreToolUse.length, 1, 'FAIL: fresh install: one PreToolUse entry');
    const freshRaw = rawLocal(fresh);
    assert.strictEqual(install([fresh]).status, 0);
    assert.strictEqual(rawLocal(fresh), freshRaw, 'FAIL: a second fresh install changed settings.local.json');
    assert.strictEqual(install(['--update', fresh]).status, 0);
    assert.strictEqual(rawLocal(fresh), freshRaw, 'FAIL: --update after a fresh install changed settings.local.json');
    console.log('T-1058 (f1) passed: fresh install adds exactly one managed PreToolUse guard (matcher Bash, timeout 10); a second run changes nothing');

    // (f2) --update and --hooks-only: exactly one, operator entries byte-identical, second run no-op.
    for (const mode of ['--update', '--hooks-only']) {
      const { scratch: dir } = trackedScratch('mavp-guard-merge-');
      const seeded = readSettings(dir);
      seeded.hooks.PreToolUse = JSON.parse(JSON.stringify(OPERATOR_PRE));
      fs.writeFileSync(path.join(dir, '.claude', 'settings.local.json'), JSON.stringify(seeded, null, 2) + '\n', 'utf8');
      const r1 = install([mode, dir]);
      assert.strictEqual(r1.status, 0, r1.out);
      assert.strictEqual(linesAbout(r1.out, 'hooks.PreToolUse shared-checkout guard appended').length, 1, `FAIL: ${mode}: one line says the guard was appended\n${r1.out}`);
      expectOneGuard(dir, mode);
      const after = readSettings(dir);
      assert.strictEqual(after.hooks.PreToolUse.length, OPERATOR_PRE.length + 1, `FAIL: ${mode}: operator entries plus one managed entry`);
      for (let i = 0; i < OPERATOR_PRE.length; i++) {
        assert.strictEqual(JSON.stringify(after.hooks.PreToolUse[i]), JSON.stringify(OPERATOR_PRE[i]), `FAIL: ${mode}: operator PreToolUse entry ${i} is not byte-identical`);
      }
      const raw = rawLocal(dir);
      const r2 = install([mode, dir]);
      assert.strictEqual(r2.status, 0, r2.out);
      assert.strictEqual(rawLocal(dir), raw, `FAIL: a second ${mode} changed settings.local.json`);
      assert.strictEqual(linesAbout(r2.out, 'shared-checkout guard').length, 0, `FAIL: a second ${mode} printed a guard line\n${r2.out}`);
    }
    console.log('T-1058 (f2) passed: --update and --hooks-only each leave exactly one managed guard, operator PreToolUse entries byte-identical, a second run changes nothing');

    // (f3) --update --no-hooks adds nothing.
    {
      const { scratch: dir } = trackedScratch('mavp-guard-nohooks-');
      const hooksBefore = readSettings(dir).hooks;
      const r = install(['--update', dir, '--no-hooks']);
      assert.strictEqual(r.status, 0, r.out);
      assert.deepStrictEqual(readSettings(dir).hooks, hooksBefore, 'FAIL: --update --no-hooks changed the hooks block');
      assert.strictEqual(linesAbout(r.out, 'shared-checkout guard').length, 0, `FAIL: --update --no-hooks printed a guard line\n${r.out}`);
      assert.ok(!rawLocal(dir).includes(GUARD), 'FAIL: --update --no-hooks added the guard');
    }
    console.log('T-1058 (f3) passed: --update --no-hooks adds nothing');

    // (f4) --check: would-add, writes nothing; then present-and-current; then would-refresh.
    {
      const { scratch: dir } = trackedScratch('mavp-guard-check-');
      const raw = rawLocal(dir);
      const c1 = install(['--check', dir]);
      const wouldAdd = linesAbout(c1.out, 'would add');
      assert.strictEqual(wouldAdd.filter((l) => l.includes('hooks.PreToolUse shared-checkout guard')).length, 1, `FAIL: --check must print one would-add line for the guard\n${c1.out}`);
      assert.strictEqual(rawLocal(dir), raw, 'FAIL: --check wrote settings.local.json');
      install(['--update', dir]);
      const c2 = install(['--check', dir]);
      assert.strictEqual(linesAbout(c2.out, 'shared-checkout guard: entry present and current').length, 1, `FAIL: --check after --update\n${c2.out}`);
      const stale = readSettings(dir);
      guardHooks(stale)[0].h.command = `${GUARD} echo stale`;
      fs.writeFileSync(path.join(dir, '.claude', 'settings.local.json'), JSON.stringify(stale, null, 2) + '\n', 'utf8');
      const staleRaw = rawLocal(dir);
      const c3 = install(['--check', dir]);
      assert.strictEqual(linesAbout(c3.out, 'would refresh').filter((l) => l.includes('shared-checkout guard command differs')).length, 1, `FAIL: --check on a stale guard\n${c3.out}`);
      assert.strictEqual(rawLocal(dir), staleRaw, 'FAIL: --check wrote a stale settings file');
      // and --update refreshes it in place
      install(['--update', dir]);
      assert.strictEqual(expectOneGuard(dir, 'refresh').h.command, freshGuard.h.command.split(fresh).join(dir), 'FAIL: --update did not refresh the stale guard command');
    }
    console.log('T-1058 (f4) passed: --check prints a would-add line and writes nothing; reports present-and-current and would-refresh; --update refreshes');

    // (f5) duplicates and a guard under another matcher collapse into exactly one.
    {
      const { scratch: dir } = trackedScratch('mavp-guard-dup-');
      const seeded = readSettings(dir);
      seeded.hooks.PreToolUse = [
        { matcher: 'Read', hooks: [{ type: 'command', command: `${GUARD} echo wrong matcher` }, { type: 'command', command: 'echo operator read hook' }] },
        { matcher: 'Bash', hooks: [{ type: 'command', command: `${GUARD} echo first` }] },
        { matcher: 'Bash', hooks: [{ type: 'command', command: `${GUARD} echo second` }] },
      ];
      fs.writeFileSync(path.join(dir, '.claude', 'settings.local.json'), JSON.stringify(seeded, null, 2) + '\n', 'utf8');
      assert.strictEqual(install(['--update', dir]).status, 0);
      expectOneGuard(dir, 'duplicates');
      const after = readSettings(dir).hooks.PreToolUse;
      assert.deepStrictEqual(after[0], { matcher: 'Read', hooks: [{ type: 'command', command: 'echo operator read hook' }] }, 'FAIL: the operator hook beside a misplaced guard must stay');
      assert.strictEqual(after.length, 2, 'FAIL: the empty duplicate entry must be dropped');
    }
    console.log('T-1058 (f5) passed: duplicate and misplaced managed guards collapse into exactly one under matcher Bash');

    // (f6) an unexpected shape: left as it is, one line naming the key, exit code unchanged.
    for (const mode of ['--update', '--hooks-only', '--check']) {
      // the exit code of the same mode on the usual shape is the one that must not change
      const baseline = install([mode, shapeFixture('mavp-guard-shape-base-', { hooks: {} })]).status;
      for (const [label, odd] of [['a string', 'oops'], ['an array', [{ keep: 'me' }]], ['null', null]]) {
        const dir = shapeFixture('mavp-guard-shape-hooks-', { hooks: odd });
        const before = rawLocal(dir);
        const r = install([mode, dir]);
        const where = `hooks as ${label} (${mode})`;
        assert.strictEqual(r.status, baseline, `FAIL: ${where}: exit code changed from ${baseline}\n${r.out}`);
        assert.strictEqual(rawLocal(dir), before, `FAIL: ${where}: settings.local.json is not byte-identical`);
        assert.strictEqual(linesAbout(r.out, '(hooks is not a JSON object').length, 1, `FAIL: ${where}: expected exactly one line naming hooks\n${r.out}`);
      }
      for (const [label, odd] of [['a string', 'oops'], ['an object', { matcher: 'Bash', hooks: [] }], ['null', null], ['a number', 42]]) {
        const dir = shapeFixture('mavp-guard-shape-pre-', { hooks: { PreToolUse: JSON.parse(JSON.stringify(odd)), Custom: [{ keep: 'me' }] } });
        const before = rawLocal(dir);
        const r = install([mode, dir]);
        const where = `hooks.PreToolUse as ${label} (${mode})`;
        assert.strictEqual(r.status, baseline, `FAIL: ${where}: exit code changed from ${baseline}\n${r.out}`);
        const after = readSettings(dir);
        assert.deepStrictEqual(after.hooks.PreToolUse, odd, `FAIL: ${where}: the value changed`);
        assert.deepStrictEqual(after.hooks.Custom, [{ keep: 'me' }], `FAIL: ${where}: another key changed`);
        const said = linesAbout(r.out, '(hooks.PreToolUse is not an array');
        assert.strictEqual(said.length, 1, `FAIL: ${where}: expected exactly one line naming hooks.PreToolUse\n${r.out}`);
        assert.ok(said[0].includes('shared-checkout guard'), `FAIL: ${where}: the line must name what was skipped\n${said[0]}`);
        if (mode === '--check') assert.strictEqual(rawLocal(dir), before, `FAIL: ${where}: --check wrote the file`);
        else assert.ok(hasManaged(after.hooks.PostToolUse), `FAIL: ${where}: the other managed hooks must still be merged`);
      }
    }
    console.log('T-1058 (f6) passed: hooks or hooks.PreToolUse of an unexpected type is left as it is, named in one line, exit code unchanged (--update, --hooks-only, --check)');

    // (f7) the installed command, run through bash: refuses for a sub-agent, passes the Main Agent, fails open without the script.
    {
      const dir = freshDir('mavp-guard-e2e-');
      execFileSync('git', ['init', '-q', '-b', 'main', dir]);
      assert.strictEqual(install([dir]).status, 0);
      const command = expectOneGuard(dir, 'e2e').h.command;
      const gitFree = Object.assign({}, process.env);
      for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) delete gitFree[key];
      const send = (identity, home) => spawnSync('bash', ['-c', command], {
        input: JSON.stringify(Object.assign({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git switch main' }, cwd: dir }, identity)),
        encoding: 'utf8',
        cwd: os.tmpdir(),
        env: Object.assign({}, gitFree, { MAVERICKS_HOME: home }),
        timeout: 20000,
      });
      const refused = send({ agent_type: 'qa', agent_id: 'a1' }, FRAMEWORK_ROOT);
      assert.strictEqual(refused.status, 2, `FAIL: e2e sub-agent: exit ${refused.status}\n${refused.stderr}`);
      assert.ok(refused.stderr.includes('shared-checkout guard') && refused.stdout === '', `FAIL: e2e sub-agent output\n${refused.stderr}`);
      const mainAgent = send({}, FRAMEWORK_ROOT);
      assert.strictEqual(mainAgent.status, 0, 'FAIL: e2e Main Agent must pass');
      assert.strictEqual(mainAgent.stdout + mainAgent.stderr, '');
      const noScript = send({ agent_type: 'qa', agent_id: 'a1' }, freshDir('mavp-guard-noframework-'));
      assert.strictEqual(noScript.status, 0, 'FAIL: e2e without the framework script must fail open');
      assert.strictEqual(noScript.stdout + noScript.stderr, '');
    }
    console.log('T-1058 (f7) passed: the installed command exits 2 for a sub-agent git switch in the primary checkout, 0 for the Main Agent, 0 when the script is missing');
  }

  // ============================================================
  // T-1072: every managed hook command carries the project path as one
  // single-quoted shell word, and installer-shaped session entries are refreshed.
  // ============================================================
  {
    const {
      buildTranscriptArchiveHookCommand, buildTurnNoticeHookCommand, buildSessionHookCommand,
      isInstallerSessionHookCommand, isManagedTranscriptArchiveCommand, isManagedTurnNoticeCommand,
      mergeSessionHookEntries,
    } = require('./mavp-install.js');
    // The contract's quoting rule, written here independently of the installer's helper:
    // wrap in single quotes, write each embedded ' as '\''.
    const q = (s) => "'" + String(s).split("'").join("'\\''") + "'";
    const run = (args) => {
      const r = spawnSync('node', [INSTALL_SCRIPT, ...args, '--stale-source-ok'], { encoding: 'utf8' });
      return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
    };
    const freshScratch = (prefix) => { const d = fs.realpathSync(makeScratchDir(prefix)); cleanupDirs.push(d); return d; };
    const SESSION_TAIL = {
      SessionStart: ' && ./scripts/mavp-operator --agent',
      PostCompact: " && echo '=== STATE RESTORED AFTER COMPACTION ===' && ./scripts/mavp-operator --agent",
    };
    // The commands the previous installer version wrote (path in double quotes, or after cd unquoted).
    const previous = {
      postToolUse: (dir) => composePostToolUseHookCommand(dir).replace(`MAVROOT=${q(dir)};`, `MAVROOT="${dir}";`),
      transcript: (dir) => buildTranscriptArchiveHookCommand(dir).replace(`MAVROOT=${q(dir)};`, `MAVROOT="${dir}";`),
      turnNotice: (dir) => buildTurnNoticeHookCommand(dir).replace(`MAVROOT=${q(dir)};`, `MAVROOT="${dir}";`),
      session: (hookName, dir) => `cd ${dir}${SESSION_TAIL[hookName]}`,
    };

    // (a) the generated commands carry the path as exactly one single-quoted word.
    const oddDir = "/srv/a b/it's \"x\" `y` $(z)";
    assert.strictEqual(buildSessionHookCommand('SessionStart', oddDir), `cd ${q(oddDir)}${SESSION_TAIL.SessionStart}`, 'FAIL T-1072 (a): SessionStart command shape');
    assert.strictEqual(buildSessionHookCommand('PostCompact', oddDir), `cd ${q(oddDir)}${SESSION_TAIL.PostCompact}`, 'FAIL T-1072 (a): PostCompact command shape');
    assert.strictEqual(buildSessionHookCommand('SessionStart', "/a b/it's"), "cd '/a b/it'\\''s' && ./scripts/mavp-operator --agent", 'FAIL T-1072 (a): literal SessionStart form');
    for (const [label, cmd] of [['PostToolUse', composePostToolUseHookCommand(oddDir)], ['transcript-archive', buildTranscriptArchiveHookCommand(oddDir)], ['turn-notice', buildTurnNoticeHookCommand(oddDir)]]) {
      assert.ok(cmd.includes(` MAVROOT=${q(oddDir)}; `), `FAIL T-1072 (a): ${label} must assign MAVROOT one single-quoted word\n${cmd}`);
      assert.strictEqual(cmd.split('/srv/a b').length, 2, `FAIL T-1072 (a): ${label} must name the path exactly once\n${cmd}`);
    }
    for (const [label, cmd] of [['previous PostToolUse', previous.postToolUse(oddDir)], ['previous transcript', previous.transcript(oddDir)], ['previous turn-notice', previous.turnNotice(oddDir)]]) {
      assert.ok(cmd.includes(`MAVROOT="${oddDir}";`), `FAIL T-1072 (a): fixture for the ${label} command was not built`);
    }
    console.log('T-1072 (a) passed: the five managed commands carry the project path as one single-quoted word');

    // (b) behaviour: each of the five installer-generated commands, run through bash,
    // acts on a project whose directory name holds a space, both quotes, a backtick
    // and a command substitution, and no marker file appears. The framework root is
    // pinned to a stub framework (hermetic rule, .claude/rules/scripts.md).
    const STUB_SCRIPTS = ['mavp-validator.js', 'mavp-operator-sync-status.js', 'mavp-transcript-archive.js', 'mavp-turn-notice-hook.js', 'mavp-operator-doc-sync-check.js'];
    const projectNames = [
      'fixture dir "dq" \'sq\' `touch bt-marker` $(touch cs-marker)',
      'fixture $(touch cs-marker) sub',
      "fixture it's alone",
    ];
    for (const name of projectNames) {
      const sandbox = freshScratch('mavp-t1072-quote-');
      const stubHome = path.join(sandbox, 'framework');
      fs.mkdirSync(path.join(stubHome, 'scripts'), { recursive: true });
      for (const script of STUB_SCRIPTS) {
        fs.writeFileSync(path.join(stubHome, 'scripts', script),
          `require('fs').appendFileSync(process.env.T1072_LOG, JSON.stringify({ script: ${JSON.stringify(script)}, cwd: process.cwd(), argv: process.argv.slice(2), root: process.env.MAVERICKS_PROJECT_ROOT || null }) + '\\n');\n`, 'utf8');
      }
      const project = path.join(sandbox, 'projects', name);
      fs.mkdirSync(path.join(project, 'scripts'), { recursive: true });
      fs.writeFileSync(path.join(project, 'scripts', 'mavp-operator'), '#!/usr/bin/env bash\nprintf \'STUB-OPERATOR %s|%s\\n\' "$(pwd -P)" "$*"\n', { mode: 0o755 });
      fs.writeFileSync(path.join(project, 'BACKLOG.md'), '# BACKLOG\n', 'utf8');
      const runDir = path.join(sandbox, 'run');
      fs.mkdirSync(runDir);
      const logPath = path.join(sandbox, 'calls.log');
      const where = `T-1072 (b) [${name}]`;

      const inst = run(['--hooks-only', project, '--transcript-archive', '--turn-notice']);
      assert.strictEqual(inst.status, 0, `FAIL ${where}: --hooks-only exit ${inst.status}\n${inst.out}`);
      const settings = readSettings(project);
      const commandsOf = (eventName) => (settings.hooks[eventName] || []).flatMap((e) => (e && Array.isArray(e.hooks) ? e.hooks : [])).map((h) => h.command);
      const pick = (eventName, test, label) => {
        const found = commandsOf(eventName).filter(test);
        assert.strictEqual(found.length, 1, `FAIL ${where}: expected one ${label} command, found ${found.length}`);
        return found[0];
      };
      const commands = {
        PostToolUse: pick('PostToolUse', isManagedPostToolUseCommand, 'PostToolUse validator'),
        SessionStart: pick('SessionStart', (c) => c.includes('mavp-operator --agent'), 'SessionStart'),
        PostCompact: pick('PostCompact', (c) => c.includes('mavp-operator --agent'), 'PostCompact'),
        transcript: pick('SessionStart', isManagedTranscriptArchiveCommand, 'transcript-archive'),
        turnNotice: pick('SubagentStart', isManagedTurnNoticeCommand, 'turn-notice'),
      };
      const sh = (command, input) => spawnSync('bash', ['-c', command], {
        input: input || '{}',
        encoding: 'utf8',
        cwd: runDir,
        env: Object.assign({}, process.env, { MAVERICKS_HOME: stubHome, T1072_LOG: logPath }),
        timeout: 20000,
      });
      const calls = () => (fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
      const realProject = fs.realpathSync(project);

      for (const hookName of ['SessionStart', 'PostCompact']) {
        const r = sh(commands[hookName]);
        assert.strictEqual(r.status, 0, `FAIL ${where}: ${hookName} exit ${r.status}\n${r.stderr}`);
        assert.ok(r.stdout.split('\n').includes(`STUB-OPERATOR ${realProject}|--agent`), `FAIL ${where}: ${hookName} did not run the project's own scripts/mavp-operator in the project\n${r.stdout}${r.stderr}`);
        if (hookName === 'PostCompact') assert.ok(r.stdout.includes('=== STATE RESTORED AFTER COMPACTION ==='), `FAIL ${where}: PostCompact banner missing`);
      }
      const post = sh(commands.PostToolUse, JSON.stringify({ tool_input: { file_path: path.join(project, 'BACKLOG.md') } }));
      assert.strictEqual(post.status, 0, `FAIL ${where}: PostToolUse exit ${post.status}\n${post.stderr}`);
      const validatorCalls = calls().filter((c) => c.script === 'mavp-validator.js');
      assert.strictEqual(validatorCalls.length, 1, `FAIL ${where}: PostToolUse did not run the validator once\n${JSON.stringify(calls())}`);
      assert.strictEqual(validatorCalls[0].cwd, realProject, `FAIL ${where}: the validator ran in ${validatorCalls[0].cwd}`);
      assert.strictEqual(validatorCalls[0].root, project, `FAIL ${where}: MAVERICKS_PROJECT_ROOT was ${validatorCalls[0].root}`);
      assert.ok(calls().some((c) => c.script === 'mavp-operator-sync-status.js' && c.cwd === realProject), `FAIL ${where}: the BACKLOG.md sync step did not run in the project`);
      const archive = sh(commands.transcript);
      assert.strictEqual(archive.status, 0, `FAIL ${where}: transcript-archive exit ${archive.status}`);
      assert.ok(calls().some((c) => c.script === 'mavp-transcript-archive.js' && c.cwd === realProject), `FAIL ${where}: transcript-archive did not run in the project\n${JSON.stringify(calls())}`);
      const notice = sh(commands.turnNotice);
      assert.strictEqual(notice.status, 0, `FAIL ${where}: turn-notice exit ${notice.status}`);
      assert.ok(calls().some((c) => c.script === 'mavp-turn-notice-hook.js' && c.argv[0] === project), `FAIL ${where}: turn-notice was not given the project path\n${JSON.stringify(calls())}`);

      const markers = [];
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.name === 'bt-marker' || entry.name === 'cs-marker') markers.push(path.join(dir, entry.name));
          if (entry.isDirectory()) walk(path.join(dir, entry.name));
        }
      };
      walk(sandbox);
      assert.deepStrictEqual(markers, [], `FAIL ${where}: a command substitution from the path ran and created a marker file`);
    }
    console.log('T-1072 (b) passed: all five installed commands act on a project whose name holds a space, quotes, a backtick and a substitution, and no marker file appears');

    // (c) identity: the session predicate recognises the installer's form, current or
    // previous, for any path, and nothing else.
    const here = '/srv/current project';
    for (const hookName of ['SessionStart', 'PostCompact']) {
      const yes = [
        ['current form, this path', buildSessionHookCommand(hookName, here)],
        ['current form, odd other path', `cd ${q(oddDir)}${SESSION_TAIL[hookName]}`],
        ['previous form, this path', previous.session(hookName, here)],
        ['previous form, a previous folder', previous.session(hookName, '/old/place/of the project')],
      ];
      const no = [
        ['relative path', `cd .${SESSION_TAIL[hookName]}`],
        ['operator chained step', `cd /x && npm test${SESSION_TAIL[hookName]}`],
        ['semicolon pre-step', `cd /x; ./scripts/mavp-operator --agent`],
        ['substitution in an unquoted path', `cd /x/$(touch m)${SESSION_TAIL[hookName]}`],
        ['backtick in an unquoted path', 'cd /x/`touch m`' + SESSION_TAIL[hookName]],
        ['double-quoted path', `cd "/x"${SESSION_TAIL[hookName]}`],
        ['extra flag', `${buildSessionHookCommand(hookName, here)} --brief`],
        ['broken single quoting', `cd '/x'y'${SESSION_TAIL[hookName]}`],
        ['quoted word followed by more text', `cd '/x' && true${SESSION_TAIL[hookName]}`],
        ['prefix before cd', `echo hi && ${buildSessionHookCommand(hookName, here)}`],
        ['not a string', null],
      ];
      for (const [label, cmd] of yes) assert.strictEqual(isInstallerSessionHookCommand(hookName, cmd, here), true, `FAIL T-1072 (c): ${hookName} ${label} must be recognised\n${cmd}`);
      for (const [label, cmd] of no) assert.strictEqual(isInstallerSessionHookCommand(hookName, cmd, here), false, `FAIL T-1072 (c): ${hookName} ${label} must not be recognised\n${cmd}`);
      // The previous form for the current project is recognised whatever its path holds.
      assert.strictEqual(isInstallerSessionHookCommand(hookName, previous.session(hookName, oddDir), oddDir), true, `FAIL T-1072 (c): ${hookName} previous form for this project's odd path must be recognised`);
    }
    assert.strictEqual(isInstallerSessionHookCommand('SessionStart', buildSessionHookCommand('PostCompact', here), here), false, 'FAIL T-1072 (c): a PostCompact command is not the SessionStart form');
    // An event holding the token only in another shape: no change, nothing added.
    const otherShape = [{ hooks: [{ type: 'command', command: `cd "${here}" && ./scripts/mavp-operator --agent` }] }];
    const otherResult = mergeSessionHookEntries(otherShape, 'SessionStart', here, false);
    assert.strictEqual(otherResult.changes, 0, 'FAIL T-1072 (c): an operator-shaped token entry must cause no change');
    assert.deepStrictEqual(otherResult.list, otherShape, 'FAIL T-1072 (c): an operator-shaped token entry must stay as written');
    console.log('T-1072 (c) passed: the session-hook identity matches the current and previous installer forms for any path, and no operator shape');

    // (d) refresh: --update and --hooks-only rewrite every managed entry the previous
    // version wrote, leave one managed entry per hook, keep operator entries as written,
    // print one line per refresh; --check previews the same lines without writing.
    const operatorSession = { hooks: [{ type: 'command', command: 'echo "operator session hook"' }] };
    const tokenOtherShape = { hooks: [{ type: 'command', command: 'cd /x && npm test && ./scripts/mavp-operator --agent' }] };
    const operatorCompact = { matcher: 'manual', hooks: [{ type: 'command', command: "cd '/x' && ./scripts/mavp-operator --agent --brief" }] };
    const seedPrevious = (dir) => {
      fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
      fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
      const settings = {
        hooks: {
          PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: previous.postToolUse(dir) }] }, JSON.parse(JSON.stringify(CUSTOM_BASH_ENTRY))],
          SessionStart: [
            { hooks: [{ type: 'command', command: previous.session('SessionStart', '/previous/folder of the project') }] },
            JSON.parse(JSON.stringify(operatorSession)),
            JSON.parse(JSON.stringify(tokenOtherShape)),
            { hooks: [{ type: 'command', command: previous.transcript(dir) }] },
          ],
          PostCompact: [
            { hooks: [{ type: 'command', command: previous.session('PostCompact', dir) }] },
            JSON.parse(JSON.stringify(operatorCompact)),
            { hooks: [{ type: 'command', command: buildSessionHookCommand('PostCompact', '/previous/folder') }] },
          ],
          SubagentStart: [{ hooks: [{ type: 'command', command: previous.turnNotice(dir), timeout: 10 }] }],
          PostToolBatch: [{ hooks: [{ type: 'command', command: previous.turnNotice(dir), timeout: 10 }] }],
        },
      };
      fs.writeFileSync(path.join(dir, '.claude', 'settings.local.json'), JSON.stringify(settings, null, 2) + '\n', 'utf8');
    };
    const count = (out, needle) => out.split('\n').filter((l) => l.includes(needle)).length;
    const EXPECTED_LINES = [
      ['PostToolUse', 'hooks.PostToolUse managed validator hook command'],
      ['SessionStart', 'hooks.SessionStart lifecycle hook command'],
      ['PostCompact', 'hooks.PostCompact lifecycle hook command'],
      ['transcript-archive', 'hooks.SessionStart transcript-archive hook command'],
      ['SubagentStart turn-notice', 'hooks.SubagentStart turn-notice hook command'],
      ['PostToolBatch turn-notice', 'hooks.PostToolBatch turn-notice hook command'],
    ];
    for (const mode of ['--update', '--hooks-only']) {
      const dir = path.join(freshScratch('mavp-t1072-refresh-'), 'fixture old');
      fs.mkdirSync(dir);
      seedPrevious(dir);
      const where = `T-1072 (d) ${mode}`;
      const rawBefore = fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8');

      const check = run(['--check', dir]);
      // (--check exits 1 here only because the fixture has no wrapper yet: "not fully bootstrapped".)
      for (const [label, needle] of EXPECTED_LINES) {
        assert.strictEqual(check.out.split('\n').filter((l) => l.includes('would refresh') && l.includes(`${needle} differs`)).length, 1, `FAIL ${where}: --check must preview the ${label} refresh in one line\n${check.out}`);
      }
      assert.strictEqual(count(check.out, 'duplicate managed PostCompact hook collapsed'), 1, `FAIL ${where}: --check must preview the PostCompact collapse\n${check.out}`);
      assert.strictEqual(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8'), rawBefore, `FAIL ${where}: --check wrote settings.local.json`);

      const r = run([mode, dir]);
      assert.strictEqual(r.status, 0, `FAIL ${where}: exit ${r.status}\n${r.out}`);
      for (const [label, needle] of EXPECTED_LINES) {
        assert.strictEqual(r.out.split('\n').filter((l) => l.includes('updated') && l.includes(`${needle} refreshed`)).length, 1, `FAIL ${where}: expected exactly one updated line for ${label}\n${r.out}`);
      }
      assert.strictEqual(count(r.out, 'duplicate managed PostCompact hook collapsed'), 1, `FAIL ${where}: expected one collapse line for PostCompact\n${r.out}`);
      const after = readSettings(dir);
      const all = (eventName) => after.hooks[eventName].flatMap((e) => e.hooks);
      const managedSession = (hookName) => all(hookName).filter((h) => isInstallerSessionHookCommand(hookName, h.command, dir));
      assert.deepStrictEqual(all('PostToolUse').filter((h) => isManagedPostToolUseCommand(h.command)).map((h) => h.command), [composePostToolUseHookCommand(dir)], `FAIL ${where}: PostToolUse`);
      assert.deepStrictEqual(managedSession('SessionStart').map((h) => h.command), [buildSessionHookCommand('SessionStart', dir)], `FAIL ${where}: SessionStart must hold exactly one managed hook naming the current folder`);
      assert.deepStrictEqual(managedSession('PostCompact').map((h) => h.command), [buildSessionHookCommand('PostCompact', dir)], `FAIL ${where}: PostCompact must hold exactly one managed hook`);
      assert.deepStrictEqual(all('SessionStart').filter((h) => isManagedTranscriptArchiveCommand(h.command)).map((h) => h.command), [buildTranscriptArchiveHookCommand(dir)], `FAIL ${where}: transcript-archive`);
      for (const ev of ['SubagentStart', 'PostToolBatch']) {
        assert.deepStrictEqual(all(ev).map((h) => h.command), [buildTurnNoticeHookCommand(dir)], `FAIL ${where}: ${ev} turn-notice`);
      }
      assert.deepStrictEqual(after.hooks.PostToolUse[1], CUSTOM_BASH_ENTRY, `FAIL ${where}: operator PostToolUse entry changed`);
      assert.deepStrictEqual(after.hooks.SessionStart[1], operatorSession, `FAIL ${where}: operator SessionStart entry changed`);
      assert.deepStrictEqual(after.hooks.SessionStart[2], tokenOtherShape, `FAIL ${where}: an entry holding the token in another shape changed`);
      assert.deepStrictEqual(after.hooks.PostCompact[1], operatorCompact, `FAIL ${where}: operator PostCompact entry changed`);
      assert.strictEqual(after.hooks.PostCompact.length, 2, `FAIL ${where}: the duplicate PostCompact entry must be dropped`);

      const rawAfter = fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8');
      const again = run([mode, dir]);
      assert.strictEqual(again.status, 0);
      assert.strictEqual(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8'), rawAfter, `FAIL ${where}: a second run changed the file`);
      assert.strictEqual(count(again.out, 'lifecycle hook command refreshed'), 0, `FAIL ${where}: a second run refreshed again\n${again.out}`);
      const checkAgain = run(['--check', dir]);
      assert.ok(checkAgain.out.includes('managed hooks: PostToolUse, SessionStart and PostCompact entries present and current'), `FAIL ${where}: --check after the refresh\n${checkAgain.out}`);
    }
    console.log('T-1072 (d) passed: --update and --hooks-only rewrite every managed entry the previous version wrote (a moved folder included), keep one per hook and operator entries as written, one line per refresh; --check previews them without writing');

    // (e) the identity predicates recognise entries written by the previous and the
    // new version, and --strip lists the settings folder holding either for removal.
    const both = '/srv/both versions';
    for (const [label, oldCmd, newCmd, predicate] of [
      ['PostToolUse', previous.postToolUse(both), composePostToolUseHookCommand(both), isManagedPostToolUseCommand],
      ['transcript-archive', previous.transcript(both), buildTranscriptArchiveHookCommand(both), isManagedTranscriptArchiveCommand],
      ['turn-notice', previous.turnNotice(both), buildTurnNoticeHookCommand(both), isManagedTurnNoticeCommand],
      ['SessionStart', previous.session('SessionStart', both), buildSessionHookCommand('SessionStart', both), (c) => isInstallerSessionHookCommand('SessionStart', c, both) && c.includes('mavp-operator --agent')],
      ['PostCompact', previous.session('PostCompact', both), buildSessionHookCommand('PostCompact', both), (c) => isInstallerSessionHookCommand('PostCompact', c, both) && c.includes('mavp-operator --agent')],
    ]) {
      assert.notStrictEqual(oldCmd, newCmd, `FAIL T-1072 (e): ${label} fixture must differ between versions`);
      assert.strictEqual(predicate(oldCmd), true, `FAIL T-1072 (e): ${label} written by the previous version not recognised`);
      assert.strictEqual(predicate(newCmd), true, `FAIL T-1072 (e): ${label} written by the new version not recognised`);
    }
    for (const version of ['previous', 'new']) {
      const dir = freshScratch(`mavp-t1072-strip-${version}-`);
      assert.strictEqual(run([dir, '--yes']).status, 0, `FAIL T-1072 (e): fresh install for --strip (${version})`);
      if (version === 'previous') seedPrevious(dir);
      const raw = fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8');
      const strip = spawnSync('node', [INSTALL_SCRIPT, '--strip', dir], { encoding: 'utf8', input: '' });
      const out = (strip.stdout || '') + (strip.stderr || '');
      assert.ok(/^\s+\.claude\s/m.test(out), `FAIL T-1072 (e): --strip (${version}) must list .claude for removal\n${out}`);
      assert.ok(out.includes('Nothing has been deleted'), `FAIL T-1072 (e): --strip without a terminal deletes nothing\n${out}`);
      assert.strictEqual(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8'), raw, `FAIL T-1072 (e): --strip (${version}) changed the settings file`);
    }
    console.log('T-1072 (e) passed: the identity predicates recognise previous- and new-version entries; --strip lists the settings folder holding either');
  }

  console.log('\nAll T-404/T-430/T-435/T-488/T-1033/T-1058/T-1072 hook-merge assertions passed.');
} finally {
  for (const dir of cleanupDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
