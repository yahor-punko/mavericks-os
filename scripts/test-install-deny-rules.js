'use strict';
// Test: T-998 — the installer seeds permission deny entries for pkill and killall
// into the shared .claude/settings.json, additively, without disturbing anything
// already in that file.
//
// Contract under test (written from the task's definition of done, not from the
// observed output): a fresh install writes the entries; --update appends the
// missing ones at the end of permissions.deny and leaves every other key and entry
// unchanged in value and order; a second run changes no byte and prints no change
// line for that file; --check previews and writes nothing; --no-deny-rules adds
// nothing in that run; --hooks-only adds nothing; a settings file that is not valid
// JSON is never overwritten.
//
// T-1011 adds the remembered opt-out: --no-deny-rules records the id pkill-killall-deny
// in PROCESS_STATE.json installer_optouts and later runs leave the entries out and say
// so; --deny-rules clears the record. Plain node, no npm deps.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const INSTALL_SCRIPT = path.join(__dirname, 'mavp-install.js');

// The four entries, spelled out from the contract: each program bare and with arguments.
const EXPECTED_ENTRIES = ['Bash(pkill)', 'Bash(pkill *)', 'Bash(killall)', 'Bash(killall *)'];

function scratch(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function run(args, input) {
  const res = spawnSync('node', [INSTALL_SCRIPT, ...args, '--stale-source-ok'], {
    encoding: 'utf8',
    input: input === undefined ? '' : input,
  });
  return { status: res.status, out: (res.stdout || '') + (res.stderr || '') };
}

function settingsPath(dir) {
  return path.join(dir, '.claude', 'settings.json');
}

function seed(dir, obj) {
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(settingsPath(dir), typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

function bytes(dir) {
  return fs.readFileSync(settingsPath(dir), 'utf8');
}

function fixture() {
  return {
    permissions: {
      allow: ['Bash(git status)', 'Bash(ls *)', 'Bash(cat *)'],
      deny: ['Bash(curl *)'],
      additionalDirectories: ['../shared'],
      defaultMode: 'plan',
    },
    env: { SAMPLE: '1' },
    worktree: { baseRef: 'fresh' },
  };
}

function check(name, fn) {
  const dir = scratch('mavp-deny-');
  try {
    fn(dir);
    console.log(`ok - ${name}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

check('--update appends the four entries after the existing deny entry, nothing else moves', (dir) => {
  seed(dir, fixture());
  const res = run(['--update', dir]);
  assert.strictEqual(res.status, 0, res.out);
  const after = JSON.parse(bytes(dir));
  const expected = fixture();
  expected.permissions.deny = ['Bash(curl *)', ...EXPECTED_ENTRIES];
  assert.deepStrictEqual(after, expected, 'settings differ from fixture + four appended entries');
  assert.deepStrictEqual(Object.keys(after), ['permissions', 'env', 'worktree'], 'top-level key order changed');
  assert.deepStrictEqual(
    Object.keys(after.permissions),
    ['allow', 'deny', 'additionalDirectories', 'defaultMode'],
    'permissions key order changed'
  );
  assert.strictEqual(after.permissions.defaultMode, 'plan');
  assert.ok(/permissions\.deny: added/.test(res.out), 'no change line printed for the first run');
});

check('a second --update changes no byte and prints no settings.json change line', (dir) => {
  seed(dir, fixture());
  run(['--update', dir]);
  const first = bytes(dir);
  const res = run(['--update', dir]);
  assert.strictEqual(res.status, 0, res.out);
  assert.strictEqual(bytes(dir), first, 'second run changed the file');
  assert.ok(!/settings\.json/.test(res.out), `second run printed a settings.json line:\n${res.out}`);
});

check('only the missing entries are appended; an existing one is not duplicated', (dir) => {
  const f = fixture();
  f.permissions.deny = ['Bash(pkill *)', 'Bash(curl *)'];
  seed(dir, f);
  run(['--update', dir]);
  assert.deepStrictEqual(JSON.parse(bytes(dir)).permissions.deny, [
    'Bash(pkill *)',
    'Bash(curl *)',
    'Bash(pkill)',
    'Bash(killall)',
    'Bash(killall *)',
  ]);
});

check('--update on a file with no permissions.deny key creates it and keeps the rest', (dir) => {
  seed(dir, { permissions: { defaultMode: 'plan', allow: ['Bash(ls *)'] } });
  run(['--update', dir]);
  const after = JSON.parse(bytes(dir));
  assert.deepStrictEqual(after.permissions.deny, EXPECTED_ENTRIES);
  assert.deepStrictEqual(after.permissions.allow, ['Bash(ls *)']);
  assert.strictEqual(after.permissions.defaultMode, 'plan');
});

check('--update on a project with no settings.json creates it with defaultMode and the entries', (dir) => {
  const res = run(['--update', dir]);
  assert.strictEqual(res.status, 0, res.out);
  const after = JSON.parse(bytes(dir));
  assert.strictEqual(after.permissions.defaultMode, 'bypassPermissions');
  assert.deepStrictEqual(after.permissions.deny, EXPECTED_ENTRIES);
});

check('a fresh install writes the entries next to defaultMode', (dir) => {
  const res = run([dir], 'y\n');
  assert.strictEqual(res.status, 0, res.out);
  assert.deepStrictEqual(JSON.parse(bytes(dir)), {
    permissions: { defaultMode: 'bypassPermissions', deny: EXPECTED_ENTRIES },
    worktree: { baseRef: 'head' },
  });
});

check('a fresh install with --no-deny-rules writes defaultMode only', (dir) => {
  const res = run([dir, '--no-deny-rules'], 'y\n');
  assert.strictEqual(res.status, 0, res.out);
  assert.deepStrictEqual(JSON.parse(bytes(dir)), { permissions: { defaultMode: 'bypassPermissions' }, worktree: { baseRef: 'head' } });
});

check('--update --no-deny-rules adds nothing and leaves the file byte-identical', (dir) => {
  seed(dir, fixture());
  const before = bytes(dir);
  const res = run(['--update', dir, '--no-deny-rules']);
  assert.strictEqual(res.status, 0, res.out);
  assert.strictEqual(bytes(dir), before);
});

check('--check previews the entries and writes nothing, on an existing file', (dir) => {
  seed(dir, fixture());
  const before = bytes(dir);
  const res = run(['--check', dir]);
  assert.strictEqual(bytes(dir), before, '--check changed the file');
  assert.ok(/would add/.test(res.out) && /Bash\(pkill \*\)/.test(res.out) && /Bash\(killall\)/.test(res.out), res.out);
});

check('--check on a directory with no settings.json creates no file; --check --update also writes nothing', (dir) => {
  const res = run(['--check', dir]);
  assert.ok(/would add/.test(res.out), res.out);
  assert.strictEqual(fs.existsSync(settingsPath(dir)), false, '--check created settings.json');
  assert.strictEqual(fs.existsSync(path.join(dir, '.claude')), false, '--check created .claude/');
  run(['--check', '--update', dir]);
  assert.strictEqual(fs.existsSync(settingsPath(dir)), false, '--check --update created settings.json');
});

check('--check --no-deny-rules does not preview the entries', (dir) => {
  seed(dir, fixture());
  const res = run(['--check', dir, '--no-deny-rules']);
  assert.ok(!/would add.*permissions\.deny/.test(res.out), res.out);
});

check('--hooks-only adds no entries and creates no settings.json', (dir) => {
  seed(dir, fixture());
  const before = bytes(dir);
  run(['--hooks-only', dir]);
  assert.strictEqual(bytes(dir), before, '--hooks-only changed the shared settings file');
  const other = scratch('mavp-deny-hooks-');
  try {
    run(['--hooks-only', other]);
    assert.strictEqual(fs.existsSync(settingsPath(other)), false, '--hooks-only created settings.json');
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
  }
});

check('a settings file that is not valid JSON is never overwritten (--update and --check)', (dir) => {
  const broken = '{ "permissions": { "deny": [ ';
  seed(dir, broken);
  const upd = run(['--update', dir]);
  assert.strictEqual(bytes(dir), broken, '--update overwrote an invalid settings file');
  assert.ok(!/permissions\.deny: added/.test(upd.out), upd.out);
  const chk = run(['--check', dir]);
  assert.strictEqual(bytes(dir), broken, '--check overwrote an invalid settings file');
  assert.ok(!/would add.*permissions\.deny/.test(chk.out), chk.out);
});

check('a deny value that is not an array is left alone', (dir) => {
  const odd = JSON.stringify({ permissions: { defaultMode: 'plan', deny: 'Bash(curl *)' }, worktree: { baseRef: 'fresh' } }, null, 2) + '\n';
  seed(dir, odd);
  run(['--update', dir]);
  assert.strictEqual(bytes(dir), odd);
});

check('the exported constant equals the contract list', () => {
  const { DENY_RULE_ENTRIES } = require('./mavp-install.js');
  assert.deepStrictEqual([...DENY_RULE_ENTRIES], EXPECTED_ENTRIES);
});

// ---------------------------------------------------------------------------
// T-1011 — remembered opt-out. Expected values below are written from the task's
// acceptance criteria, not from observed output.
// ---------------------------------------------------------------------------

const OPTOUT_ID = 'pkill-killall-deny';
const MARKER_HINT = 'one run with --no-deny-rules keeps them off and is remembered';

function strip(text) {
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

function psPath(dir) {
  return path.join(dir, 'PROCESS_STATE.json');
}

function psBytes(dir) {
  return fs.readFileSync(psPath(dir), 'utf8');
}

// A PROCESS_STATE.json with a deliberate, non-alphabetical key order in the shape the
// installer's own writer produces, so a rewrite that reorders or reformats shows.
function seedPs(dir, extra) {
  const ps = {
    initiative: 'Fixture project',
    wave: 3,
    next_action: null,
    active_slices: [],
    last_updated: '2026-12-16',
    mavericks_version: '0.0.1',
    ...(extra || {}),
  };
  fs.writeFileSync(psPath(dir), JSON.stringify(ps, null, 2) + '\n', 'utf8');
}

function offLine(n, m) {
  return `opted out  .claude/settings.json permissions.deny (pkill/killall guard is OFF for this project: recorded in PROCESS_STATE.json installer_optouts; ${n} of ${m} entries present and left as they are; --update --deny-rules switches it back on)`;
}

function denyOf(dir) {
  return JSON.parse(bytes(dir)).permissions.deny;
}

function projectWith(dir, settings) {
  seed(dir, settings || fixture());
  seedPs(dir);
}

function syncedCount(out) {
  return Number(strip(out).match(/(\d+) file\(s\) synced/)[1]);
}

check('(1) --update --no-deny-rules adds no entry, records the id, keeps other keys in order, prints the off line', (dir) => {
  projectWith(dir);
  const res = run(['--update', dir, '--no-deny-rules']);
  assert.strictEqual(res.status, 0, res.out);
  assert.deepStrictEqual(denyOf(dir), ['Bash(curl *)']);
  const ps = JSON.parse(psBytes(dir));
  assert.deepStrictEqual(ps.installer_optouts, [OPTOUT_ID]);
  assert.deepStrictEqual(
    Object.keys(ps),
    ['initiative', 'wave', 'next_action', 'active_slices', 'last_updated', 'mavericks_version', 'installer_optouts'],
    'key order changed or the new key is not last'
  );
  assert.strictEqual(ps.initiative, 'Fixture project');
  assert.strictEqual(ps.wave, 3);
  assert.ok(strip(res.out).includes(offLine(0, 4)), strip(res.out));
});

check('(1) a following plain --update changes no byte of either file and prints the off line again', (dir) => {
  projectWith(dir);
  run(['--update', dir, '--no-deny-rules']);
  const s1 = bytes(dir);
  const p1 = psBytes(dir);
  const res = run(['--update', dir]);
  assert.strictEqual(res.status, 0, res.out);
  assert.strictEqual(bytes(dir), s1, 'settings.json changed');
  assert.strictEqual(psBytes(dir), p1, 'PROCESS_STATE.json changed');
  assert.ok(strip(res.out).includes(offLine(0, 4)), strip(res.out));
});

check('(1) with the settings file deleted between the two runs, no entry comes back', (dir) => {
  projectWith(dir);
  run(['--update', dir, '--no-deny-rules']);
  const p1 = psBytes(dir);
  fs.rmSync(settingsPath(dir));
  const res = run(['--update', dir]);
  assert.strictEqual(res.status, 0, res.out);
  assert.strictEqual(psBytes(dir), p1, 'PROCESS_STATE.json changed');
  // the pre-existing defaultMode backfill may recreate the file; it must carry no deny entry
  const recreated = fs.existsSync(settingsPath(dir)) ? JSON.parse(bytes(dir)) : { permissions: {} };
  assert.deepStrictEqual(recreated.permissions.deny, undefined, 'an entry came back');
  assert.ok(strip(res.out).includes(offLine(0, 4)), strip(res.out));
});

check('(2) with the opt-out recorded, entries already present are left exactly as they are and counted', (dir) => {
  for (const present of [['Bash(pkill)'], ['Bash(pkill)', 'Bash(killall *)'], EXPECTED_ENTRIES]) {
    const f = fixture();
    f.permissions.deny = ['Bash(curl *)', ...present];
    projectWith(dir, f);
    run(['--update', dir, '--no-deny-rules']);
    const s1 = bytes(dir);
    const res = run(['--update', dir]);
    assert.strictEqual(bytes(dir), s1, 'settings.json changed');
    assert.deepStrictEqual(denyOf(dir), ['Bash(curl *)', ...present]);
    assert.ok(strip(res.out).includes(offLine(present.length, 4)), `${present.length}: ${strip(res.out)}`);
  }
});

check('(3) --update --deny-rules clears the id, appends the missing entries, prints both; the next update prints no off line', (dir) => {
  projectWith(dir);
  run(['--update', dir, '--no-deny-rules']);
  const res = run(['--update', dir, '--deny-rules']);
  assert.strictEqual(res.status, 0, res.out);
  const out = strip(res.out);
  assert.ok(/installer_optouts: cleared pkill-killall-deny/.test(out), out);
  assert.ok(/permissions\.deny: added Bash\(pkill\)/.test(out), out);
  assert.deepStrictEqual(denyOf(dir), ['Bash(curl *)', ...EXPECTED_ENTRIES]);
  assert.ok(!('installer_optouts' in JSON.parse(psBytes(dir))), 'id still recorded');
  const next = run(['--update', dir]);
  assert.ok(!/opted out/.test(strip(next.out)), strip(next.out));
});

check('(4) with no record, entries deleted by hand come back in constant order, and the line names the flag', (dir) => {
  const subsets = [[], ['Bash(pkill *)'], ['Bash(killall)', 'Bash(pkill)'], ['Bash(pkill)', 'Bash(pkill *)', 'Bash(killall *)']];
  for (const keep of subsets) {
    const f = fixture();
    f.permissions.deny = ['Bash(curl *)', ...keep];
    projectWith(dir, f);
    const res = run(['--update', dir]);
    const missing = EXPECTED_ENTRIES.filter(e => !keep.includes(e));
    assert.deepStrictEqual(denyOf(dir), ['Bash(curl *)', ...keep, ...missing]);
    const out = strip(res.out);
    assert.ok(out.includes(`added ${missing.join(', ')}`), out);
    assert.ok(out.includes(MARKER_HINT), out);
  }
});

check('(5) --check on an opted-out project prints the off line and writes nothing', (dir) => {
  projectWith(dir);
  run(['--update', dir, '--no-deny-rules']);
  const s1 = bytes(dir);
  const p1 = psBytes(dir);
  const res = run(['--check', dir]);
  assert.strictEqual(bytes(dir), s1);
  assert.strictEqual(psBytes(dir), p1);
  assert.ok(strip(res.out).includes(offLine(0, 4)), strip(res.out));
});

check('(5) --check --no-deny-rules on a project not opted out says an update would record it, and writes nothing', (dir) => {
  projectWith(dir);
  const s1 = bytes(dir);
  const p1 = psBytes(dir);
  const res = run(['--check', dir, '--no-deny-rules']);
  assert.strictEqual(bytes(dir), s1);
  assert.strictEqual(psBytes(dir), p1);
  const out = strip(res.out);
  assert.ok(/would record/.test(out) && out.includes('--no-deny-rules') && out.includes(OPTOUT_ID), out);
  assert.ok(!/would add.*permissions\.deny/.test(out), out);
});

check('(6) a fresh install with --no-deny-rules writes settings without the entries and PROCESS_STATE.json with the id', (dir) => {
  const res = run([dir, '--no-deny-rules'], 'y\n');
  assert.strictEqual(res.status, 0, res.out);
  assert.deepStrictEqual(JSON.parse(bytes(dir)), { permissions: { defaultMode: 'bypassPermissions' }, worktree: { baseRef: 'head' } });
  assert.deepStrictEqual(JSON.parse(psBytes(dir)).installer_optouts, [OPTOUT_ID]);
});

check('(7) both flags exit 1 before any write, with one line naming both', (dir) => {
  projectWith(dir);
  const s1 = bytes(dir);
  const p1 = psBytes(dir);
  for (const mode of [['--update'], ['--check'], []]) {
    const res = run([...mode, dir, '--no-deny-rules', '--deny-rules'], 'y\n');
    assert.strictEqual(res.status, 1, res.out);
    const lines = res.out.split('\n').filter(l => l.trim() !== '');
    assert.strictEqual(lines.length, 1, res.out);
    assert.ok(lines[0].includes('--no-deny-rules') && lines[0].includes('--deny-rules'), res.out);
  }
  assert.strictEqual(bytes(dir), s1);
  assert.strictEqual(psBytes(dir), p1);
});

check('(8) an unreadable record: the flag adds no entry, records nothing and says it applies to this run only', (dir) => {
  const cases = {
    missing: () => {},
    invalid: () => fs.writeFileSync(psPath(dir), '{ "wave": ', 'utf8'),
    notlist: () => fs.writeFileSync(psPath(dir), JSON.stringify({ wave: 1, installer_optouts: OPTOUT_ID }, null, 2) + '\n', 'utf8'),
  };
  for (const [name, setup] of Object.entries(cases)) {
    seed(dir, fixture());
    if (fs.existsSync(psPath(dir))) fs.rmSync(psPath(dir));
    setup();
    const res = run(['--update', dir, '--no-deny-rules']);
    const out = strip(res.out);
    assert.deepStrictEqual(denyOf(dir), ['Bash(curl *)'], `${name}: an entry was added`);
    const hits = out.split('\n').filter(l => /could not be recorded and applies to this run only/.test(l));
    assert.strictEqual(hits.length, 1, `${name}: ${out}`);
    if (name === 'invalid') assert.strictEqual(psBytes(dir), '{ "wave": ', 'invalid file was rewritten');
    if (name === 'missing') assert.strictEqual(fs.existsSync(psPath(dir)), false, 'file was created');
    if (name === 'notlist') assert.strictEqual(JSON.parse(psBytes(dir)).installer_optouts, OPTOUT_ID, 'value changed');
  }
});

check('(8) without the flag such a project is treated as not opted out, with one line for the not-a-list case', (dir) => {
  seed(dir, fixture());
  fs.writeFileSync(psPath(dir), JSON.stringify({ wave: 1, installer_optouts: { a: 1 } }, null, 2) + '\n', 'utf8');
  const res = run(['--update', dir]);
  const out = strip(res.out);
  assert.deepStrictEqual(denyOf(dir), ['Bash(curl *)', ...EXPECTED_ENTRIES]);
  assert.strictEqual(out.split('\n').filter(l => /is not a list/.test(l)).length, 1, out);
  fs.rmSync(psPath(dir));
  seed(dir, fixture());
  const noPs = run(['--update', dir]);
  assert.ok(!/is not a list|could not be recorded/.test(strip(noPs.out)), strip(noPs.out));
});

check('(9) an unknown id in the list is kept and reported in one line by --update and --check', (dir) => {
  seed(dir, fixture());
  seedPs(dir, { installer_optouts: ['some-other-id'] });
  for (const mode of ['--update', '--check']) {
    const res = run([mode, dir]);
    const lines = strip(res.out).split('\n').filter(l => l.includes('some-other-id'));
    assert.strictEqual(lines.length, 1, `${mode}: ${res.out}`);
  }
  assert.deepStrictEqual(JSON.parse(psBytes(dir)).installer_optouts, ['some-other-id']);
  run(['--update', dir, '--no-deny-rules']);
  assert.deepStrictEqual(JSON.parse(psBytes(dir)).installer_optouts, ['some-other-id', OPTOUT_ID]);
});

check('(10) --hooks-only neither reads nor writes the record and adds no entry', (dir) => {
  projectWith(dir);
  const s1 = bytes(dir);
  const p1 = psBytes(dir);
  const res = run(['--hooks-only', dir, '--no-deny-rules']);
  assert.strictEqual(res.status, 0, res.out);
  assert.strictEqual(bytes(dir), s1);
  assert.strictEqual(psBytes(dir), p1);
  assert.ok(!/opted out|installer_optouts/.test(strip(res.out)), strip(res.out));
});

check('(11) the off line is exact, is not dim and is not counted as an update', (dir) => {
  projectWith(dir);
  run(['--update', dir, '--no-deny-rules']);
  const res = run(['--update', dir]);
  const raw = res.out.split('\n').find(l => /opted out/.test(l));
  assert.strictEqual(strip(raw), '  ' + offLine(0, 4));
  assert.ok(!raw.includes('\u001b[2m'), 'the off line carries a dim escape');
  // a project with the guard on and nothing left to add reports the same synced count:
  // the off line adds nothing to it
  const other = scratch('mavp-deny-count-');
  try {
    projectWith(other);
    run(['--update', other]);
    assert.strictEqual(syncedCount(res.out), syncedCount(run(['--update', other]).out), 'the off line changed the synced-file count');
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
  }
});

check('(12) an injected fifth entry: opted out gets none and counts out of five; not opted out gets it appended', (dir) => {
  const { runDenyRulesStep } = require('./mavp-install.js');
  const five = [...EXPECTED_ENTRIES, 'Bash(fifth *)'];
  const lines = [];
  const log = (l) => lines.push(strip(l));
  projectWith(dir);
  runDenyRulesStep(dir, { entries: five, log });
  assert.deepStrictEqual(denyOf(dir), ['Bash(curl *)', ...five], 'fifth entry not appended');
  // opted out with the four known entries present: the fifth is not added, the count is out of five
  const f = fixture();
  f.permissions.deny = ['Bash(curl *)', ...EXPECTED_ENTRIES];
  projectWith(dir, f);
  lines.length = 0;
  runDenyRulesStep(dir, { entries: five, noDenyRules: true, log });
  assert.deepStrictEqual(denyOf(dir), ['Bash(curl *)', ...EXPECTED_ENTRIES], 'an entry was added for an opted-out project');
  assert.ok(lines.includes('  ' + offLine(4, 5)), lines.join('\n'));
});

check('(12) a comment at the constant says the list is one guard under one id and others ship as their own set', () => {
  const src = fs.readFileSync(INSTALL_SCRIPT, 'utf8');
  const at = src.indexOf('const DENY_RULE_ENTRIES');
  const before = src.slice(Math.max(0, at - 1500), at).replace(/\n\s*\*/g, '');
  assert.ok(/This list is one guard under one opt-out id/.test(before), 'one-guard sentence missing');
  assert.ok(/ships as its own set with its own id/.test(before), 'own-set sentence missing');
});

check('(13) the id survives --set-next-action, the validator and a non-interactive --close-session', (dir) => {
  assert.strictEqual(spawnSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q', dir]).status, 0);
  const inst = run([dir, '--no-deny-rules'], 'y\n');
  assert.strictEqual(inst.status, 0, inst.out);
  const env = { ...process.env, MAVERICKS_PROJECT_ROOT: dir, MAVERICKS_HOME: path.join(__dirname, '..') };
  const exec = (script, args) => spawnSync('node', [path.join(__dirname, script), ...args], { cwd: dir, env, encoding: 'utf8' });
  const has = () => JSON.parse(psBytes(dir)).installer_optouts;
  assert.deepStrictEqual(has(), [OPTOUT_ID]);
  const sna = exec('mavp-operator-set-next-action.js', ['Operator: review the draft']);
  assert.strictEqual(sna.status, 0, sna.stdout + sna.stderr);
  assert.deepStrictEqual(has(), [OPTOUT_ID], 'lost after --set-next-action');
  const val = exec('mavp-validator.js', []);
  assert.strictEqual(val.status, 0, val.stdout + val.stderr);
  assert.deepStrictEqual(has(), [OPTOUT_ID], 'lost after the validator');
  spawnSync('git', ['add', '-A'], { cwd: dir });
  spawnSync('git', ['-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture', 'commit', '-q', '--no-verify', '-m', 'fixture'], { cwd: dir });
  const cs = exec('mavp-operator-close-session.js', ['--non-interactive']);
  assert.strictEqual(cs.status, 0, cs.stdout + cs.stderr);
  assert.deepStrictEqual(has(), [OPTOUT_ID], 'lost after --close-session');
});

check('(14) entries removed by hand: the plain update after a flagged update expects no entries; --deny-rules restores them', (dir) => {
  projectWith(dir);
  run(['--update', dir]);
  const stripped = JSON.parse(bytes(dir));
  stripped.permissions.deny = ['Bash(curl *)'];
  seed(dir, stripped);
  const flagged = run(['--update', dir, '--no-deny-rules']);
  assert.strictEqual(flagged.status, 0, flagged.out);
  assert.deepStrictEqual(denyOf(dir), ['Bash(curl *)']);
  run(['--update', dir]);
  assert.deepStrictEqual(denyOf(dir), ['Bash(curl *)'], 'the plain update brought entries back');
  run(['--update', dir, '--deny-rules']);
  assert.deepStrictEqual(denyOf(dir), ['Bash(curl *)', ...EXPECTED_ENTRIES]);
});

check('(15) the usage text describes both flags', () => {
  const out = spawnSync('node', [INSTALL_SCRIPT, '--help'], { encoding: 'utf8' }).stdout;
  assert.ok(/--no-deny-rules\s+Switch the pkill\/killall deny entries/.test(out), out);
  assert.ok(/installer_optouts/.test(out) && /Never deletes an entry/.test(out), out);
  assert.ok(/--deny-rules\s+Switch the guard back on/.test(out), out);
});

console.log('\nAll T-998 and T-1011 deny-rule assertions passed.');
