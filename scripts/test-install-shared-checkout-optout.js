'use strict';
// Test: T-1073 - the installer remembers a declined shared-checkout guard.
//
// Contract under test (written from the task's acceptance criteria, not from the
// observed output):
//   (1) --update --no-shared-checkout-guard records the id shared-checkout-guard in
//       installer_optouts of PROCESS_STATE.json (every other key keeps value and
//       position), removes the managed PreToolUse entry recognised by its sentinel
//       and nothing else in hooks.PreToolUse, and prints one line for each; a
//       following --update and a following --hooks-only with no flag add nothing and
//       print one line saying the guard is off by the project's choice;
//       --shared-checkout-guard clears the id (deleting the key when the list is
//       empty) and adds the entry back.
//   (2) --hooks-only takes both flags and always honours the record; --check previews
//       and writes neither the settings file nor the record; the two flags together
//       are refused with exit 1 before any write; a fresh install given
//       --no-shared-checkout-guard creates no guard entry.
//   (3) PROCESS_STATE.json missing, not a valid JSON object, installer_optouts not a
//       list: the opt-out is not recorded, the settings file is left as it was, and
//       one line says so.
//   (4) the pkill-killall-deny id is not disturbed and the guard id is not reported
//       as an unknown id.
//
// Plain node, no npm deps. Every installer call passes --stale-source-ok (the
// installer is the means here; the behind-upstream guard does a live fetch) and
// MAVERICKS_HOME is pinned.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { buildSharedCheckoutGuardHookCommand } = require('./mavp-install.js');

const INSTALL_SCRIPT = path.join(__dirname, 'mavp-install.js');
const FRAMEWORK_ROOT = path.resolve(__dirname, '..');
const SENTINEL = ': mavp-shared-checkout-guard-hook;';
const GUARD_ID = 'shared-checkout-guard';
const DENY_ID = 'pkill-killall-deny';

const ENV = Object.assign({}, process.env, { MAVERICKS_HOME: FRAMEWORK_ROOT });
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'MAVERICKS_PROJECT_ROOT']) delete ENV[key];

const strip = (text) => text.replace(/\u001b\[[0-9;]*m/g, '');

function run(args, input) {
  const res = spawnSync('node', [INSTALL_SCRIPT, ...args, '--stale-source-ok'], {
    encoding: 'utf8',
    input: input === undefined ? '' : input,
    env: ENV,
  });
  return { status: res.status, out: strip((res.stdout || '') + (res.stderr || '')) };
}

const psPath = (dir) => path.join(dir, 'PROCESS_STATE.json');
const localPath = (dir) => path.join(dir, '.claude', 'settings.local.json');
const psBytes = (dir) => fs.readFileSync(psPath(dir), 'utf8');
const localBytes = (dir) => fs.readFileSync(localPath(dir), 'utf8');
const preToolUse = (dir) => JSON.parse(localBytes(dir)).hooks.PreToolUse;
const managedCount = (dir) => (preToolUse(dir) || []).flatMap((e) => e.hooks || []).filter((h) => typeof h.command === 'string' && h.command.startsWith(SENTINEL)).length;
const optouts = (dir) => JSON.parse(psBytes(dir)).installer_optouts;

const OPERATOR_ENTRY = { matcher: 'Edit', hooks: [{ type: 'command', command: 'echo operator-owned' }] };
const OPERATOR_HOOK_SHARING = { type: 'command', command: 'echo shares-an-entry-with-the-guard' };

function scratchDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-guard-optout-'));
}

// A project with the managed guard beside operator-owned PreToolUse content, a
// PROCESS_STATE.json whose key order the test can watch, and every other key a
// settings file would carry.
function project(dir, ps) {
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  const state = ps === undefined
    ? { wave: 7, wave_goal: 'goal', active_slices: ['T-1'], next_action: null, last_task_id: 9 }
    : ps;
  if (state !== null) fs.writeFileSync(psPath(dir), typeof state === 'string' ? state : JSON.stringify(state, null, 2) + '\n', 'utf8');
  const guardCommand = buildSharedCheckoutGuardHookCommand(dir);
  fs.writeFileSync(localPath(dir), JSON.stringify({
    effortLevel: 'high',
    hooks: {
      PreToolUse: [
        OPERATOR_ENTRY,
        { matcher: 'Bash', hooks: [OPERATOR_HOOK_SHARING, { type: 'command', command: guardCommand, timeout: 10 }] },
        { matcher: 'Read', hooks: [{ type: 'command', command: 'echo read-hook' }] },
      ],
    },
  }, null, 2) + '\n', 'utf8');
}

function check(name, fn) {
  const dir = scratchDir();
  try {
    fn(dir);
    console.log(`ok - ${name}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const linesWith = (out, re) => out.split('\n').filter((l) => re.test(l));
const OFF_RE = /shared-checkout guard is OFF for this project by the project's choice/;

check('(1) --update --no-shared-checkout-guard records the id, removes only the managed entry, one line for each', (dir) => {
  project(dir);
  const before = JSON.parse(psBytes(dir));
  const res = run(['--update', dir, '--no-shared-checkout-guard']);
  assert.strictEqual(res.status, 0, res.out);
  // the record: the id is there, every other key keeps value and position, the new key is last
  const after = JSON.parse(psBytes(dir));
  assert.deepStrictEqual(after.installer_optouts, [GUARD_ID]);
  const { installer_optouts: _drop, mavericks_version: _stamp, ...rest } = after;
  assert.deepStrictEqual(rest, before, 'another PROCESS_STATE.json key changed');
  assert.deepStrictEqual(Object.keys(after).slice(0, Object.keys(before).length), Object.keys(before), 'key order changed');
  assert.ok(Object.keys(after).includes('installer_optouts'));
  // the settings: the managed hook is gone, every other hook and entry is as it was
  assert.strictEqual(managedCount(dir), 0);
  assert.deepStrictEqual(preToolUse(dir), [
    OPERATOR_ENTRY,
    { matcher: 'Bash', hooks: [OPERATOR_HOOK_SHARING] },
    { matcher: 'Read', hooks: [{ type: 'command', command: 'echo read-hook' }] },
  ]);
  // one line for the record, one for the removal
  assert.strictEqual(linesWith(res.out, /installer_optouts: recorded shared-checkout-guard/).length, 1, res.out);
  assert.strictEqual(linesWith(res.out, /removed .*shared-checkout guard: the managed entry removed/).length, 1, res.out);
});

check('(1) a following --update and a following --hooks-only with no flag add nothing and print one off line each', (dir) => {
  project(dir);
  run(['--update', dir, '--no-shared-checkout-guard']);
  const local = localBytes(dir);
  const ps = psBytes(dir);
  for (const mode of ['--update', '--hooks-only']) {
    const res = run([mode, dir]);
    assert.strictEqual(res.status, 0, res.out);
    assert.strictEqual(managedCount(dir), 0, `${mode} re-added the guard`);
    assert.strictEqual(linesWith(res.out, OFF_RE).length, 1, `${mode}:\n${res.out}`);
    assert.strictEqual(linesWith(res.out, /shared-checkout guard (appended|refreshed)/).length, 0, res.out);
  }
  // --update and --hooks-only rewrite other hooks of this fixture; the guard-relevant part is unchanged
  assert.deepStrictEqual(preToolUse(dir), JSON.parse(local).hooks.PreToolUse);
  assert.strictEqual(psBytes(dir).includes(GUARD_ID), true);
  assert.deepStrictEqual(JSON.parse(psBytes(dir)).installer_optouts, [GUARD_ID]);
  assert.ok(ps.length > 0);
});

check('(1) a managed entry put back by hand is removed again while the record is present, with no flag', (dir) => {
  project(dir);
  run(['--update', dir, '--no-shared-checkout-guard']);
  const j = JSON.parse(localBytes(dir));
  j.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [{ type: 'command', command: buildSharedCheckoutGuardHookCommand(dir) }] });
  fs.writeFileSync(localPath(dir), JSON.stringify(j, null, 2) + '\n', 'utf8');
  const res = run(['--hooks-only', dir]);
  assert.strictEqual(managedCount(dir), 0, res.out);
  assert.strictEqual(linesWith(res.out, /removed .*shared-checkout guard: the managed entry removed/).length, 1, res.out);
});

check('(1) --shared-checkout-guard clears the id, deletes the key when empty, and adds the entry back', (dir) => {
  project(dir);
  run(['--update', dir, '--no-shared-checkout-guard']);
  const res = run(['--update', dir, '--shared-checkout-guard']);
  assert.strictEqual(res.status, 0, res.out);
  assert.ok(!('installer_optouts' in JSON.parse(psBytes(dir))), 'key not deleted when the list became empty');
  assert.strictEqual(managedCount(dir), 1);
  assert.strictEqual(linesWith(res.out, /installer_optouts: cleared shared-checkout-guard/).length, 1, res.out);
  // a list that still holds another id keeps it, in order
  const ps = JSON.parse(psBytes(dir));
  ps.installer_optouts = ['some-other-id', GUARD_ID];
  fs.writeFileSync(psPath(dir), JSON.stringify(ps, null, 2) + '\n', 'utf8');
  run(['--update', dir, '--shared-checkout-guard']);
  assert.deepStrictEqual(optouts(dir), ['some-other-id']);
});

check('(2) --hooks-only takes both flags and honours the record', (dir) => {
  project(dir);
  const off = run(['--hooks-only', dir, '--no-shared-checkout-guard']);
  assert.strictEqual(off.status, 0, off.out);
  assert.deepStrictEqual(optouts(dir), [GUARD_ID]);
  assert.strictEqual(managedCount(dir), 0);
  const on = run(['--hooks-only', dir, '--shared-checkout-guard']);
  assert.strictEqual(on.status, 0, on.out);
  assert.ok(!('installer_optouts' in JSON.parse(psBytes(dir))));
  assert.strictEqual(managedCount(dir), 1);
});

check('(2) --check previews and writes neither the settings file nor the record', (dir) => {
  project(dir);
  const local = localBytes(dir);
  const ps = psBytes(dir);
  const res = run(['--check', dir, '--no-shared-checkout-guard']);
  assert.strictEqual(localBytes(dir), local, 'settings.local.json written by --check');
  assert.strictEqual(psBytes(dir), ps, 'PROCESS_STATE.json written by --check');
  assert.strictEqual(linesWith(res.out, /would record .*shared-checkout-guard/).length, 1, res.out);
  assert.strictEqual(linesWith(res.out, /would remove .*shared-checkout guard/).length, 1, res.out);
  // an opted-out project: --check prints the off line and still writes nothing
  run(['--update', dir, '--no-shared-checkout-guard']);
  const local2 = localBytes(dir);
  const ps2 = psBytes(dir);
  const res2 = run(['--check', dir]);
  assert.strictEqual(linesWith(res2.out, OFF_RE).length, 1, res2.out);
  const res3 = run(['--check', dir, '--shared-checkout-guard']);
  assert.strictEqual(linesWith(res3.out, /would clear .*shared-checkout-guard/).length, 1, res3.out);
  assert.strictEqual(localBytes(dir), local2);
  assert.strictEqual(psBytes(dir), ps2);
});

check('(2) the two flags together are refused with exit 1 before any write, in every mode', (dir) => {
  project(dir);
  const local = localBytes(dir);
  const ps = psBytes(dir);
  for (const mode of ['--update', '--hooks-only', '--check', null]) {
    const args = mode ? [mode, dir] : [dir];
    const res = run([...args, '--no-shared-checkout-guard', '--shared-checkout-guard'], 'y\n');
    assert.strictEqual(res.status, 1, `${mode}: ${res.out}`);
    assert.ok(/--no-shared-checkout-guard and --shared-checkout-guard cannot be used together/.test(res.out), res.out);
    assert.strictEqual(localBytes(dir), local, `${mode} wrote the settings file`);
    assert.strictEqual(psBytes(dir), ps, `${mode} wrote the record`);
  }
});

check('(2) a fresh install given --no-shared-checkout-guard creates no guard entry and records the choice', (dir) => {
  const res = run([dir, '--no-shared-checkout-guard'], 'y\n');
  assert.strictEqual(res.status, 0, res.out);
  const local = JSON.parse(localBytes(dir));
  assert.strictEqual(local.hooks.PreToolUse, undefined, 'a PreToolUse list was seeded');
  assert.ok(!localBytes(dir).includes(SENTINEL), 'a guard entry was seeded');
  assert.deepStrictEqual(optouts(dir), [GUARD_ID]);
  assert.ok(!/PreToolUse \[shared-checkout guard\]/.test(res.out), res.out);
});

check('(2) a fresh install with no flag still seeds the guard (default on)', (dir) => {
  const res = run([dir], 'y\n');
  assert.strictEqual(res.status, 0, res.out);
  assert.strictEqual(managedCount(dir), 1, res.out);
});

check('(2) --update --no-hooks with the flag records the choice and leaves the hooks as they were', (dir) => {
  project(dir);
  const local = localBytes(dir);
  const res = run(['--update', dir, '--no-hooks', '--no-shared-checkout-guard']);
  assert.strictEqual(res.status, 0, res.out);
  assert.deepStrictEqual(optouts(dir), [GUARD_ID]);
  // --update backfills unrelated settings keys; the hooks merge is skipped, so hooks are as they were
  assert.deepStrictEqual(JSON.parse(localBytes(dir)).hooks, JSON.parse(local).hooks);
  assert.strictEqual(managedCount(dir), 1);
});

// --- (3) the states in which the record cannot be used ---------------------------------
const UNREADABLE = [
  ['PROCESS_STATE.json missing', null, /not recorded .*--no-shared-checkout-guard: PROCESS_STATE\.json is missing, so the choice could not be recorded and the settings file is left as it was/],
  ['PROCESS_STATE.json not a valid JSON object', '[1, 2]\n', /not recorded .*--no-shared-checkout-guard: PROCESS_STATE\.json is not valid JSON, so the choice could not be recorded and the settings file is left as it was/],
  ['PROCESS_STATE.json not parseable at all', '{ nope', /not recorded .*--no-shared-checkout-guard: PROCESS_STATE\.json is not valid JSON, so the choice could not be recorded and the settings file is left as it was/],
  ['installer_optouts not a list', { wave: 1, installer_optouts: { a: 1 } }, /not recorded .*--no-shared-checkout-guard: installer_optouts in PROCESS_STATE\.json is not a list, so the choice could not be recorded and the settings file is left as it was/],
];
for (const [label, ps, lineRe] of UNREADABLE) {
  for (const mode of ['--update', '--hooks-only']) {
    check(`(3) ${label}: ${mode} --no-shared-checkout-guard records nothing, leaves the settings file, one line`, (dir) => {
      project(dir, ps);
      const local = localBytes(dir);
      const psBefore = fs.existsSync(psPath(dir)) ? psBytes(dir) : null;
      const res = run([mode, dir, '--no-shared-checkout-guard']);
      assert.strictEqual(res.status, 0, res.out);
      assert.strictEqual(linesWith(res.out, lineRe).length, 1, `no matching line:\n${res.out}`);
      assert.strictEqual(managedCount(dir), 1, 'the guard entry was removed although nothing was recorded');
      assert.deepStrictEqual(preToolUse(dir), JSON.parse(local).hooks.PreToolUse, 'PreToolUse changed');
      if (psBefore === null) assert.ok(!fs.existsSync(psPath(dir)), 'PROCESS_STATE.json was created');
      else if (mode === '--hooks-only') assert.strictEqual(psBytes(dir), psBefore, 'PROCESS_STATE.json changed');
      else assert.ok(!/shared-checkout-guard/.test(psBytes(dir)), 'the id was recorded');
      console.log(`      printed: ${linesWith(res.out, lineRe)[0].trim()}`);
    });
  }
}

check('(3) installer_optouts not a list with no flag: --hooks-only names it in one line and treats it as no opt-out', (dir) => {
  project(dir, { wave: 1, installer_optouts: 'nope' });
  const res = run(['--hooks-only', dir]);
  assert.strictEqual(linesWith(res.out, /installer_optouts in PROCESS_STATE\.json is not a list/).length, 1, res.out);
  assert.strictEqual(managedCount(dir), 1);
});

// --- (4) the two ids live side by side -----------------------------------------------------
check('(4) the guard id is not reported as unknown, and the two flag pairs record independently', (dir) => {
  project(dir);
  run(['--update', dir, '--no-shared-checkout-guard']);
  const res = run(['--update', dir]);
  assert.strictEqual(linesWith(res.out, /not recognised by this installer/).length, 0, res.out);
  const both = run(['--update', dir, '--no-deny-rules']);
  assert.strictEqual(both.status, 0, both.out);
  assert.deepStrictEqual(optouts(dir), [GUARD_ID, DENY_ID]);
  run(['--update', dir, '--shared-checkout-guard']);
  assert.deepStrictEqual(optouts(dir), [DENY_ID]);
  assert.strictEqual(managedCount(dir), 1);
  run(['--update', dir, '--deny-rules']);
  assert.ok(!('installer_optouts' in JSON.parse(psBytes(dir))));
});
