'use strict';
// Unit test: T-316 — readPermissionMode helper + --agent JSON permission_mode field
// Extended by T-318 — runtime permission-mode detection from hook stdin payload
// Extended by T-321 — persisted runtime permission_mode + close-session push gate precedence

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { readPermissionMode } = require('./mavp-operator-lib.js');

const SCRATCH_ROOT = path.join(
  process.env.CLAUDE_SCRATCHPAD || os.tmpdir(),
  `test-permission-mode-${process.pid}-${Date.now()}`
);

function makeFixture(name, { local, shared } = {}) {
  const root = path.join(SCRATCH_ROOT, name);
  const claudeDir = path.join(root, '.claude');
  fs.mkdirSync(claudeDir, { recursive: true });
  if (local !== undefined) {
    fs.writeFileSync(path.join(claudeDir, 'settings.local.json'), JSON.stringify(local, null, 2), 'utf8');
  }
  if (shared !== undefined) {
    fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify(shared, null, 2), 'utf8');
  }
  return root;
}

function cleanup() {
  fs.rmSync(SCRATCH_ROOT, { recursive: true, force: true });
}

process.on('exit', cleanup);

// Minimal validator-clean state so agent.js's (post-T-354) MAVERICKS_PROJECT_ROOT-
// redirected reads of PROCESS_STATE.json/BACKLOG.md/TASK_STATUS.md succeed
// instead of throwing ENOENT. No in-flight task by default — used by fixtures
// that only exercise permission_mode and don't care about active_slices.
function addMinimalState(root, { initiative = 'fixture-init' } = {}) {
  fs.writeFileSync(path.join(root, 'BACKLOG.md'), '# BACKLOG\n\n## Active Wave\n\n', 'utf8');
  fs.writeFileSync(path.join(root, 'TASK_STATUS.md'), '# TASK_STATUS\n\n## Active tasks\n', 'utf8');
  fs.writeFileSync(
    path.join(root, 'PROCESS_STATE.json'),
    JSON.stringify({ initiative, stage: 'execution', wave: 1, active_slices: [] }, null, 2) + '\n',
    'utf8'
  );
}

// --- Unit-level tests: readPermissionMode(root) directly ---

// Test 1: settings.json sets defaultMode "acceptEdits", no local override
{
  const root = makeFixture('shared-only', {
    shared: { permissions: { defaultMode: 'acceptEdits' } },
  });
  const mode = readPermissionMode(root);
  assert.strictEqual(mode, 'acceptEdits', 'Test 1 FAIL: expected "acceptEdits" from settings.json');
  console.log('Test 1 passed: readPermissionMode resolves "acceptEdits" from settings.json (no local override)');
}

// Test 2: settings.local.json "plan" overrides settings.json "acceptEdits" (local wins)
{
  const root = makeFixture('local-override', {
    local: { permissions: { defaultMode: 'plan' } },
    shared: { permissions: { defaultMode: 'acceptEdits' } },
  });
  const mode = readPermissionMode(root);
  assert.strictEqual(mode, 'plan', 'Test 2 FAIL: expected "plan" — local should win over shared');
  console.log('Test 2 passed: readPermissionMode resolves "plan" from settings.local.json (local wins over shared)');
}

// Test 3: neither file sets a mode -> "default"
{
  const root = makeFixture('neither-set', {});
  const mode = readPermissionMode(root);
  assert.strictEqual(mode, 'default', 'Test 3 FAIL: expected "default" when neither file exists');
  console.log('Test 3 passed: readPermissionMode falls back to "default" when neither file is present');
}

// Test 3b: files exist but do not set permissions.defaultMode -> "default"
{
  const root = makeFixture('present-but-unset', {
    local: { env: { FOO: 'bar' } },
    shared: { permissions: { allow: ['Bash(ls)'] } },
  });
  const mode = readPermissionMode(root);
  assert.strictEqual(mode, 'default', 'Test 3b FAIL: expected "default" when neither file sets defaultMode');
  console.log('Test 3b passed: readPermissionMode falls back to "default" when files exist but set no mode');
}

// Test 3c: malformed JSON is swallowed gracefully -> falls through / "default"
{
  const root = makeFixture('malformed', {});
  fs.writeFileSync(path.join(root, '.claude', 'settings.local.json'), '{ not valid json', 'utf8');
  fs.writeFileSync(path.join(root, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'acceptEdits' } }), 'utf8');
  const mode = readPermissionMode(root);
  assert.strictEqual(mode, 'acceptEdits', 'Test 3c FAIL: malformed local settings should be skipped, falling through to shared');
  console.log('Test 3c passed: malformed settings.local.json is swallowed gracefully, falls through to settings.json');
}

// Test 4: helper performs no writes — mtime of fixture files unchanged after read
{
  const root = makeFixture('no-writes', {
    shared: { permissions: { defaultMode: 'acceptEdits' } },
  });
  const sharedPath = path.join(root, '.claude', 'settings.json');
  const before = fs.statSync(sharedPath).mtimeMs;
  readPermissionMode(root);
  const after = fs.statSync(sharedPath).mtimeMs;
  assert.strictEqual(after, before, 'Test 4 FAIL: readPermissionMode must not modify files (mtime changed)');
  console.log('Test 4 passed: readPermissionMode performs no writes (mtime unchanged)');
}

// --- Integration: --agent JSON surfaces permission_mode additively via MAVERICKS_PROJECT_ROOT ---

const AGENT_SCRIPT = path.join(__dirname, 'mavp-operator-agent.js');

function runAgent(projectRoot, { input, timeout, env } = {}) {
  const options = {
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: projectRoot, ...(env || {}) },
    encoding: 'utf8',
  };
  if (input !== undefined) options.input = input;
  if (timeout !== undefined) options.timeout = timeout;
  const stdout = execFileSync('node', [AGENT_SCRIPT], options);
  return JSON.parse(stdout);
}

// Test 5: --agent JSON contains "permission_mode": "acceptEdits" (shared only)
{
  const root = makeFixture('agent-shared-only', {
    shared: { permissions: { defaultMode: 'acceptEdits' } },
  });
  addMinimalState(root);
  const output = runAgent(root);
  assert.strictEqual(output.permission_mode, 'acceptEdits', 'Test 5 FAIL: expected "acceptEdits" in --agent JSON');
  assert.ok('initiative' in output, 'Test 5 FAIL: existing "initiative" field must still be present');
  assert.ok('stage' in output, 'Test 5 FAIL: existing "stage" field must still be present');
  console.log('Test 5 passed: --agent JSON contains "permission_mode": "acceptEdits" (shared only), existing fields intact');
}

// Test 6: --agent JSON local override "plan" wins over shared "acceptEdits"
{
  const root = makeFixture('agent-local-override', {
    local: { permissions: { defaultMode: 'plan' } },
    shared: { permissions: { defaultMode: 'acceptEdits' } },
  });
  addMinimalState(root);
  const output = runAgent(root);
  assert.strictEqual(output.permission_mode, 'plan', 'Test 6 FAIL: expected "plan" (local wins) in --agent JSON');
  console.log('Test 6 passed: --agent JSON emits "plan" when local overrides shared "acceptEdits"');
}

// Test 7: --agent JSON emits "default" when neither file sets a mode
{
  const root = makeFixture('agent-neither', {});
  addMinimalState(root);
  const output = runAgent(root);
  assert.strictEqual(output.permission_mode, 'default', 'Test 7 FAIL: expected "default" in --agent JSON');
  console.log('Test 7 passed: --agent JSON emits "default" when neither settings file sets a mode');
}

// --- T-318: SessionStart hook stdin payload override, with no-hang guarantee ---

// Test 8: stdin payload with "permission_mode": "plan" overrides settings-file "acceptEdits"
{
  const root = makeFixture('agent-stdin-override', {
    shared: { permissions: { defaultMode: 'acceptEdits' } },
  });
  addMinimalState(root);
  const hookPayload = JSON.stringify({
    hook_event_name: 'SessionStart',
    source: 'startup',
    permission_mode: 'plan',
  });
  const output = runAgent(root, { input: hookPayload, timeout: 5000 });
  assert.strictEqual(output.permission_mode, 'plan', 'Test 8 FAIL: expected "plan" from stdin hook payload to override settings-file "acceptEdits"');
  console.log('Test 8 passed: --agent JSON emits "plan" from SessionStart hook stdin payload, overriding settings-file "acceptEdits"');
}

// Test 9: no stdin payload -> falls back to settings-file resolution AND does not hang.
// A hard timeout on the child process proves this: if the fix ever blocked reading stdin
// (e.g. reading from an open TTY-like fd with no EOF), execFileSync would throw ETIMEDOUT
// and this test would fail loudly instead of hanging the whole suite.
{
  const root = makeFixture('agent-no-stdin-payload', {
    shared: { permissions: { defaultMode: 'acceptEdits' } },
  });
  addMinimalState(root);
  const start = Date.now();
  let output;
  try {
    // No `input` option — mirrors the skill's `!` command path, which invokes
    // agent.js with no piped payload (stdin is either a TTY or an empty pipe).
    output = runAgent(root, { timeout: 5000 });
  } catch (err) {
    assert.fail(`Test 9 FAIL: agent.js hung or errored with no stdin payload — ${err.message}`);
  }
  const elapsedMs = Date.now() - start;
  assert.ok(elapsedMs < 5000, `Test 9 FAIL: agent.js took ${elapsedMs}ms with no stdin payload — expected a prompt, non-blocking return`);
  assert.strictEqual(output.permission_mode, 'acceptEdits', 'Test 9 FAIL: expected fallback to settings-file "acceptEdits" when no stdin payload is present');
  console.log(`Test 9 passed: --agent JSON falls back to settings-file "acceptEdits" with no stdin payload, returned promptly (${elapsedMs}ms), no hang`);
}

// --- T-321: persisted runtime permission_mode + close-session push gate precedence ---

const CLOSE_SESSION_SCRIPT = path.join(__dirname, 'mavp-operator-close-session.js');
// T-990: the one message the non-interactive path prints for --push, whatever the mode.
const { NON_INTERACTIVE_PUSH_IGNORED_MESSAGE } = require('./mavp-operator-close-session.js');

// Minimal close-session fixture: settings.json (shared permission mode),
// an empty "## Active tasks" section (so the wave is immediately "complete"
// with no active tasks), and a bare PROCESS_STATE.json/BACKLOG.md.
function makeCloseSessionFixture(name, { shared } = {}) {
  const root = makeFixture(name, { shared });
  fs.writeFileSync(path.join(root, 'BACKLOG.md'), '# BACKLOG\n', 'utf8');
  fs.writeFileSync(path.join(root, 'TASK_STATUS.md'), '# TASK_STATUS\n\n## Active tasks\n', 'utf8');
  fs.writeFileSync(path.join(root, 'PROCESS_STATE.json'), '{}\n', 'utf8');
  return root;
}

function runCloseSessionPush(root) {
  return execFileSync('node', [CLOSE_SESSION_SCRIPT, '--non-interactive', '--push'], {
    env: { ...process.env, MAVERICKS_PROJECT_ROOT: root },
    encoding: 'utf8',
    timeout: 10000,
  });
}

// T-990: the shared expectation for every --push run below: the ignored-flag message
// is printed, no permission mode is named, no push is attempted or reported.
function assertPushIgnored(output, label) {
  assert.ok(
    output.includes(NON_INTERACTIVE_PUSH_IGNORED_MESSAGE),
    `${label} FAIL: expected the ignored-flag message. Output was:\n${output}`
  );
  assert.ok(
    output.includes('--push is ignored') && output.includes('run `git push` yourself'),
    `${label} FAIL: the message must say the flag is ignored and that the operator runs git push. Output was:\n${output}`
  );
  assert.ok(!/bypassPermissions|acceptEdits|dontAsk|permission mode/i.test(output.split('\n').filter((l) => l.includes('--push is ignored')).join('\n')),
    `${label} FAIL: the message must not name a permission mode. Output was:\n${output}`);
  assert.ok(!/Pushed/.test(output), `${label} FAIL: no Pushed line may print on the non-interactive path. Output was:\n${output}`);
  assert.ok(!/Push failed or skipped/.test(output), `${label} FAIL: no push may be attempted on the non-interactive path (this fixture is not a git repo, so an attempt would print the failure line). Output was:\n${output}`);
  assert.ok(!output.includes('push suppressed under'), `${label} FAIL: the per-mode suppression line must be gone. Output was:\n${output}`);
}

// Test 10: hook payload with permission_mode "bypassPermissions" is persisted to
// .mavp/permission-mode (T-663: session-scoped JSON {mode, session_id?, written_at},
// not a bare string) even when settings files say "acceptEdits". T-990: a subsequent
// non-interactive close-session --push no longer consults that mode at all — it
// prints the one ignored-flag message and never names a permission mode.
{
  const root = makeCloseSessionFixture('close-session-persisted-bypass', {
    shared: { permissions: { defaultMode: 'acceptEdits' } },
  });

  const hookPayload = JSON.stringify({
    hook_event_name: 'SessionStart',
    source: 'startup',
    session_id: 'sess-abc123',
    permission_mode: 'bypassPermissions',
  });
  runAgent(root, { input: hookPayload, timeout: 5000 });

  const stateFilePath = path.join(root, '.mavp', 'permission-mode');
  assert.ok(fs.existsSync(stateFilePath), 'Test 10 FAIL: expected .mavp/permission-mode to be written by agent.js');
  const persistedRecord = JSON.parse(fs.readFileSync(stateFilePath, 'utf8').trim());
  assert.strictEqual(
    persistedRecord.mode,
    'bypassPermissions',
    `Test 10 FAIL: expected persisted state file's "mode" to be "bypassPermissions", got ${JSON.stringify(persistedRecord)}`
  );
  assert.strictEqual(
    persistedRecord.session_id,
    'sess-abc123',
    `Test 10 FAIL: expected persisted state file's "session_id" to carry the hook payload's session_id, got ${JSON.stringify(persistedRecord)}`
  );
  assert.ok(
    typeof persistedRecord.written_at === 'string' && persistedRecord.written_at.length > 0,
    `Test 10 FAIL: expected persisted state file to carry a "written_at" timestamp, got ${JSON.stringify(persistedRecord)}`
  );

  const output = runCloseSessionPush(root);
  assertPushIgnored(output, 'Test 10');
  console.log('Test 10 passed: hook payload permission_mode is persisted to .mavp/permission-mode as session-scoped JSON {mode, session_id, written_at}, and close-session --push ignores the flag without naming the persisted mode');
}

// Test 11: no persisted state file present — T-990: the outcome no longer depends on the
// settings-file mode in either direction: every declared mode, and none, gets the same
// ignored-flag message and no push.
{
  for (const mode of ['bypassPermissions', 'acceptEdits', 'default', 'dontAsk', undefined]) {
    const label = `Test 11 (${mode === undefined ? 'no mode declared' : mode})`;
    const root = makeCloseSessionFixture(`close-session-no-state-${mode === undefined ? 'none' : mode}`, {
      shared: mode === undefined ? undefined : { permissions: { defaultMode: mode } },
    });
    assert.ok(!fs.existsSync(path.join(root, '.mavp', 'permission-mode')), `${label} FAIL: fixture must start with no state file`);
    assertPushIgnored(runCloseSessionPush(root), label);
  }
  console.log('Test 11 passed: no state file — --push is ignored with the same message under bypassPermissions, acceptEdits, default, dontAsk and with no mode declared');
}

// --- T-354: MAVERICKS_PROJECT_ROOT redirects agent.js's data-root reads, not just permission_mode ---

// Test 12: a fixture project with a distinctive initiative and a single
// distinctive in-flight task must be reflected verbatim in --agent JSON when
// MAVERICKS_PROJECT_ROOT points at it, AND the output must contain none of the
// real mavericks repo's own state. Before T-354, agent.js hardcoded
// `ROOT = path.resolve(__dirname, '..')`, so this invocation would either
// throw ENOENT (no PROCESS_STATE.json/BACKLOG.md/TASK_STATUS.md at that path
// once __dirname is the real repo's scripts/) or, when run from within the
// real repo, silently report the REAL repo's initiative/active_slices instead
// of the fixture's — this is the assertion that would have caught the bug.
{
  const root = makeFixture('agent-project-root-redirect', {
    shared: { permissions: { defaultMode: 'acceptEdits' } },
  });
  fs.writeFileSync(
    path.join(root, 'BACKLOG.md'),
    [
      '# BACKLOG',
      '',
      '## Active Wave',
      '',
      '### T-001 — Zebra fixture task',
      '- **Status:** in_progress',
      '- **Owner role:** developer',
      '- **Verification type:** runtime',
      '- **Repo:** fixture-repo',
      '',
      '**Problem:** fixture problem statement.',
      '',
      '**Acceptance criteria:** fixture acceptance criteria.',
      '',
      '**Evidence expected:** fixture evidence.',
      '',
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(root, 'TASK_STATUS.md'),
    [
      '# TASK_STATUS',
      '',
      '## Active tasks',
      '',
      '### T-001 — Zebra fixture task',
      '- **Status:** in_progress',
      '- **Owner role:** developer',
      '',
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(root, 'PROCESS_STATE.json'),
    JSON.stringify(
      {
        initiative: 'fixture-init',
        stage: 'execution',
        wave: 1,
        active_slices: ['T-001'],
        last_updated: '2026-07-12',
      },
      null,
      2
    ) + '\n',
    'utf8'
  );

  const output = runAgent(root);
  const rawOutput = JSON.stringify(output);

  assert.strictEqual(output.initiative, 'fixture-init', `Test 12 FAIL: expected initiative "fixture-init" from the fixture's PROCESS_STATE.json, got ${JSON.stringify(output.initiative)}`);
  assert.ok(
    Array.isArray(output.active_slices) && output.active_slices.some(t => t.id === 'T-001' && t.title === 'Zebra fixture task'),
    `Test 12 FAIL: expected active_slices to contain T-001 "Zebra fixture task", got ${JSON.stringify(output.active_slices)}`
  );
  assert.ok(
    typeof output.next_action === 'string' && output.next_action.includes('T-001'),
    `Test 12 FAIL: expected next_action to reference T-001, got ${JSON.stringify(output.next_action)}`
  );

  // The real mavericks repo's own initiative/task IDs must NOT leak through —
  // this is the assertion that would have caught the pre-T-354 bug where
  // agent.js silently read the real repo's state instead of the fixture's.
  const REAL_ROOT = path.resolve(__dirname, '..');
  const realProcessState = JSON.parse(fs.readFileSync(path.join(REAL_ROOT, 'PROCESS_STATE.json'), 'utf8'));
  // T-587 — the leakage assertion below searches the output for THIS value, so
  // it only means anything when the value is a real, non-empty string. This
  // file is ship-classified and therefore also runs in the mirror-shaped
  // assembled tree, where PROCESS_STATE.json is the templates/ starter rather
  // than live state — so the search term is environment-dependent by nature.
  // Checking it explicitly keeps the test environment-INDEPENDENT in the only
  // way that matters: a template-shaped, empty, null or non-string initiative
  // now fails HERE with a message naming the cause, instead of silently
  // degrading the assertion below (`includes('')` is always true and
  // `includes(null)` searches for the substring "null", which real JSON output
  // routinely contains — both would report a bogus "leak" instead of the
  // actual problem).
  assert.ok(
    typeof realProcessState.initiative === 'string' && realProcessState.initiative.trim().length > 0,
    'Test 12 FAIL: the real PROCESS_STATE.json at ' +
      `${path.join(REAL_ROOT, 'PROCESS_STATE.json')} has no non-empty string "initiative" ` +
      `(got ${JSON.stringify(realProcessState.initiative)}) — the leakage assertion below needs a concrete ` +
      'value to search the --agent output for, so this is a hard failure rather than a vacuous pass'
  );
  assert.ok(
    !rawOutput.includes(realProcessState.initiative),
    `Test 12 FAIL: --agent output leaked the real mavericks initiative ("${realProcessState.initiative}") — MAVERICKS_PROJECT_ROOT redirect failed`
  );
  assert.ok(!/T-3\d\d/.test(rawOutput), `Test 12 FAIL: --agent output leaked a real mavericks task ID (T-3xx range), MAVERICKS_PROJECT_ROOT redirect failed. Output: ${rawOutput}`);

  console.log('Test 12 passed: MAVERICKS_PROJECT_ROOT redirects agent.js data-root reads to the fixture (initiative "fixture-init", active_slices T-001 "Zebra fixture task", next_action references T-001), with no leakage of the real mavericks repo state');
}

// --- T-663: effective-vs-declared split with provenance ---
//
// A nonexistent path is used to pin MAVERICKS_USER_GLOBAL_SETTINGS_PATH in
// Tests 13/14 below so these two tests never pick up whatever REAL
// ~/.claude/settings.json happens to exist on the machine running the
// suite — the injectability requirement (T-663) is exactly what makes this
// possible without needing a real user-global file.
const NO_USER_GLOBAL_PATH = path.join(SCRATCH_ROOT, 'no-such-user-global-settings.json');

// Test 13: stdin payload with permission_mode "bypassPermissions" ->
// permission_mode_source is "hook_payload" and permission_mode_verified is true.
{
  const root = makeFixture('t663-hook-payload-verified', {
    shared: { permissions: { defaultMode: 'acceptEdits' } },
  });
  addMinimalState(root);
  const hookPayload = JSON.stringify({
    hook_event_name: 'SessionStart',
    source: 'startup',
    permission_mode: 'bypassPermissions',
  });
  const output = runAgent(root, {
    input: hookPayload,
    timeout: 5000,
    env: { MAVERICKS_USER_GLOBAL_SETTINGS_PATH: NO_USER_GLOBAL_PATH },
  });
  assert.strictEqual(output.permission_mode, 'bypassPermissions', 'Test 13 FAIL: expected permission_mode "bypassPermissions" from hook payload');
  assert.strictEqual(output.permission_mode_source, 'hook_payload', `Test 13 FAIL: expected permission_mode_source "hook_payload", got ${JSON.stringify(output.permission_mode_source)}`);
  assert.strictEqual(output.permission_mode_verified, true, `Test 13 FAIL: expected permission_mode_verified true, got ${JSON.stringify(output.permission_mode_verified)}`);
  console.log('Test 13 passed: hook stdin payload permission_mode "bypassPermissions" yields permission_mode_source="hook_payload" and permission_mode_verified=true');
}

// Test 14: no payload, settings files only -> permission_mode_source is
// "settings_file", permission_mode_verified is false, and permission_mode
// equals the settings-file value.
{
  const root = makeFixture('t663-settings-only-unverified', {
    shared: { permissions: { defaultMode: 'acceptEdits' } },
  });
  addMinimalState(root);
  const output = runAgent(root, {
    timeout: 5000,
    env: { MAVERICKS_USER_GLOBAL_SETTINGS_PATH: NO_USER_GLOBAL_PATH },
  });
  assert.strictEqual(output.permission_mode, 'acceptEdits', 'Test 14 FAIL: expected permission_mode "acceptEdits" (the settings-file value)');
  assert.strictEqual(output.permission_mode_source, 'settings_file', `Test 14 FAIL: expected permission_mode_source "settings_file", got ${JSON.stringify(output.permission_mode_source)}`);
  assert.strictEqual(output.permission_mode_verified, false, `Test 14 FAIL: expected permission_mode_verified false, got ${JSON.stringify(output.permission_mode_verified)}`);
  assert.ok(!('permission_mode_conflict' in output), `Test 14 FAIL: expected no permission_mode_conflict field with a nonexistent stubbed user-global path, got ${JSON.stringify(output.permission_mode_conflict)}`);
  console.log('Test 14 passed: no stdin payload, settings-file only, yields permission_mode_source="settings_file", permission_mode_verified=false, and permission_mode equal to the settings-file value ("acceptEdits")');
}

// Test 15: a stubbed user-global settings file declaring "dontAsk" against a
// project-file resolution of "bypassPermissions" -> permission_mode_conflict
// reports BOTH literals, and neither is asserted as the winner (both keys
// are always present and equal to their respective declared literal).
{
  const root = makeFixture('t663-user-global-conflict', {
    shared: { permissions: { defaultMode: 'bypassPermissions' } },
  });
  addMinimalState(root);
  const stubbedUserGlobalPath = path.join(SCRATCH_ROOT, 't663-stub-user-global-settings.json');
  fs.writeFileSync(
    stubbedUserGlobalPath,
    JSON.stringify({ permissions: { defaultMode: 'dontAsk' }, approvals: ['unrelated', 'history', 'never-echoed'] }, null, 2),
    'utf8'
  );
  const output = runAgent(root, {
    timeout: 5000,
    env: { MAVERICKS_USER_GLOBAL_SETTINGS_PATH: stubbedUserGlobalPath },
  });
  assert.strictEqual(output.permission_mode_source, 'settings_file', 'Test 15 FAIL: expected permission_mode_source "settings_file" (no hook payload in this test)');
  assert.ok(output.permission_mode_conflict, `Test 15 FAIL: expected permission_mode_conflict to be present, got ${JSON.stringify(output.permission_mode_conflict)}`);
  assert.strictEqual(output.permission_mode_conflict.project, 'bypassPermissions', `Test 15 FAIL: expected permission_mode_conflict.project "bypassPermissions", got ${JSON.stringify(output.permission_mode_conflict)}`);
  assert.strictEqual(output.permission_mode_conflict.user_global, 'dontAsk', `Test 15 FAIL: expected permission_mode_conflict.user_global "dontAsk", got ${JSON.stringify(output.permission_mode_conflict)}`);
  const rawOutput15 = JSON.stringify(output);
  assert.ok(!rawOutput15.includes('unrelated') && !rawOutput15.includes('never-echoed'), `Test 15 FAIL: --agent output must never echo any other key (e.g. approval history) from the user-global file. Output: ${rawOutput15}`);
  console.log('Test 15 passed: stubbed user-global "dontAsk" vs. project "bypassPermissions" yields permission_mode_conflict reporting both literals ({project: "bypassPermissions", user_global: "dontAsk"}), with no other user-global key echoed, and no winner claimed');
}

console.log('\nAll permission_mode tests passed.');
