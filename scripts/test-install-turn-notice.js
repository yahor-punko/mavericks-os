'use strict';
// Regression test: T-1008 - opt-in --turn-notice installer flag.
//
// mavp-install.js gains an opt-in `--turn-notice` flag (default OFF) that merges two
// sentinel-identified managed entries, SubagentStart and PostToolBatch, running
// scripts/mavp-turn-notice-hook.js, and adds `.mavp/turn-notices.log` to the
// project's .gitignore. The mechanism is the transcript-archive one (T-422), with
// one deliberate difference: entries are recognised by the sentinel prefix ONLY.
//
// Asserted, all against the real installer in scratch projects:
//   A1  fresh install WITHOUT the flag adds no entry and no gitignore line
//   A2  `--update --turn-notice --no-hooks` adds nothing (--no-hooks skips them), and a
//       plain `--update` without the flag adds nothing either
//   A3  `--check --turn-notice` previews both entries and writes nothing
//   A4  `--hooks-only --turn-notice` adds both entries, leaves an operator-authored
//       entry that names the hook script (but has no sentinel) byte-identical
//   B1  fresh install WITH the flag adds both entries, the gitignore line, and
//       `git check-ignore` confirms the log path is ignored
//   B2  the installed command, run through bash, resolves the framework script and
//       prints the notice at the first notice turn (end to end)
//   B3  a later `--update` WITHOUT the flag refreshes stale entries in place, and a
//       second `--update` changes nothing
//   B4  `--check` reports present-and-current, then a stale entry as would-refresh
//   B5  removing both entries by hand and running `--update` without the flag leaves
//       them removed
//   (T-1014)
//   C1  both installed entries carry `timeout: 10`
//   C2  `--update` refreshes a managed entry that lacks the timeout or holds another
//       value, `--check` previews that, and an operator entry is never given one
//   C3  an unexpected shape (hooks not a plain object, either event not an array) is
//       left byte-identical with `--turn-notice`: neither entry is added, one line
//       names the key, the exit code is unchanged; the usual shape behaves as before
//   (T-1072)
//   D1  both entries the previous version wrote, with the project path in double quotes,
//       are rewritten by `--hooks-only` to the command that carries the path as one
//       single-quoted word, one updated line each; `--check` previews both first
//
// Plain node, no npm deps. Every gated installer call passes --stale-source-ok (the
// installer is the means here, and the behind-upstream guard does a live fetch).

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const FRAMEWORK_ROOT = path.resolve(__dirname, '..');
const INSTALL_SCRIPT = path.join(__dirname, 'mavp-install.js');
const SENTINEL = ': mavp-turn-notice-hook;';
const SCRIPT_NAME = 'mavp-turn-notice-hook.js';
const LOG_ENTRY = '.mavp/turn-notices.log';
const EVENTS = ['SubagentStart', 'PostToolBatch'];

const cleanup = [];
function scratch(prefix) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanup.push(d);
  return d;
}

function install(args) {
  const r = spawnSync('node', [INSTALL_SCRIPT].concat(args).concat(['--stale-source-ok']), { encoding: 'utf8' });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

const settingsPath = (dir) => path.join(dir, '.claude', 'settings.local.json');
const readSettings = (dir) => JSON.parse(fs.readFileSync(settingsPath(dir), 'utf8'));
const readRaw = (dir) => fs.readFileSync(settingsPath(dir), 'utf8');
const gitignore = (dir) => (fs.existsSync(path.join(dir, '.gitignore')) ? fs.readFileSync(path.join(dir, '.gitignore'), 'utf8') : '');

function managedEntries(settings, eventName) {
  return (settings.hooks && settings.hooks[eventName] || []).flatMap((entry) =>
    (entry && Array.isArray(entry.hooks) ? entry.hooks : []).filter((h) => h && typeof h.command === 'string' && h.command.startsWith(SENTINEL)));
}

function gitInit(dir) {
  const r = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, 'git init: ' + r.stderr);
}

try {
  // ---------------- A: a project that never opted in ----------------
  const a = scratch('mavp-tn-install-a-');
  const a1 = install([a]);
  assert.strictEqual(a1.status, 0, a1.out);
  for (const ev of EVENTS) assert.strictEqual(managedEntries(readSettings(a), ev).length, 0, `A1 ${ev}: no entry without the flag`);
  assert.ok(!gitignore(a).split('\n').includes(LOG_ENTRY), 'A1: no gitignore line without the flag');
  assert.ok(!readRaw(a).includes(SCRIPT_NAME), 'A1: script name absent from settings');
  console.log('A1 passed: fresh install without --turn-notice adds nothing');

  const rawA = readRaw(a);
  const a2 = install(['--update', a, '--turn-notice', '--no-hooks']);
  assert.strictEqual(a2.status, 0, a2.out);
  assert.strictEqual(readRaw(a), rawA, 'A2: --no-hooks left settings.local.json byte-identical');
  assert.ok(!gitignore(a).split('\n').includes(LOG_ENTRY), 'A2: no gitignore line');
  console.log('A2 passed: --update --turn-notice --no-hooks adds nothing');

  const a2b = install(['--update', a]);
  assert.strictEqual(a2b.status, 0, a2b.out);
  for (const ev of EVENTS) assert.strictEqual(managedEntries(readSettings(a), ev).length, 0, `A2 ${ev}: --update without the flag adds no entry`);
  assert.ok(!gitignore(a).split('\n').includes(LOG_ENTRY), 'A2: --update without the flag adds no gitignore line');
  console.log('A2 passed: --update without the flag adds nothing either');
  const rawA2 = readRaw(a);

  const gitignoreBefore = gitignore(a);
  const a3 = install(['--check', a, '--turn-notice']);
  assert.ok(/would add.*hooks\.SubagentStart/.test(a3.out) && /would add.*hooks\.PostToolBatch/.test(a3.out), 'A3: preview names both entries\n' + a3.out);
  assert.strictEqual(readRaw(a), rawA2, 'A3: --check wrote nothing to settings');
  assert.strictEqual(gitignore(a), gitignoreBefore, 'A3: --check wrote nothing to .gitignore');
  const a3plain = install(['--check', a]);
  assert.ok(/not installed \(opt in with --turn-notice\)/.test(a3plain.out), 'A3: --check without the flag reports not installed\n' + a3plain.out);
  console.log('A3 passed: --check previews both entries and writes nothing');

  // An operator-authored entry that names the script but carries no sentinel.
  const operatorCommand = `node /opt/custom/${SCRIPT_NAME} --my-flag`;
  const operatorEntry = { hooks: [{ type: 'command', command: operatorCommand }] };
  const seeded = readSettings(a);
  seeded.hooks.SubagentStart = [JSON.parse(JSON.stringify(operatorEntry))];
  seeded.hooks.PostToolBatch = [JSON.parse(JSON.stringify(operatorEntry))];
  fs.writeFileSync(settingsPath(a), JSON.stringify(seeded, null, 2) + '\n', 'utf8');
  const a4 = install(['--hooks-only', a, '--turn-notice']);
  assert.strictEqual(a4.status, 0, a4.out);
  const afterA = readSettings(a);
  for (const ev of EVENTS) {
    assert.strictEqual(managedEntries(afterA, ev).length, 1, `A4 ${ev}: exactly one managed entry added`);
    assert.deepStrictEqual(afterA.hooks[ev][0], operatorEntry, `A4 ${ev}: operator-authored entry untouched, still first`);
    assert.strictEqual(afterA.hooks[ev].length, 2, `A4 ${ev}: operator entry plus managed entry`);
  }
  assert.ok(gitignore(a).split('\n').includes(LOG_ENTRY), 'A4: gitignore line added');
  console.log('A4 passed: --hooks-only --turn-notice adds both entries and never touches an operator entry');

  // ---------------- B: a project that opted in at fresh install ----------------
  const b = scratch('mavp-tn-install-b-');
  gitInit(b);
  const b1 = install([b, '--turn-notice']);
  assert.strictEqual(b1.status, 0, b1.out);
  const settingsB = readSettings(b);
  const commands = EVENTS.map((ev) => {
    const found = managedEntries(settingsB, ev);
    assert.strictEqual(found.length, 1, `B1 ${ev}: exactly one managed entry`);
    assert.ok(found[0].command.includes(SCRIPT_NAME) && found[0].command.endsWith('exit 0'), `B1 ${ev}: runs the script and always exits 0`);
    assert.strictEqual(found[0].type, 'command');
    assert.strictEqual(found[0].timeout, 10, `C1 ${ev}: installed entry carries timeout 10`);
    return found[0].command;
  });
  assert.strictEqual(commands[0], commands[1], 'B1: both events run the same command');
  assert.ok(gitignore(b).split('\n').includes(LOG_ENTRY), 'B1: gitignore line present');
  const ci = spawnSync('git', ['check-ignore', '-v', LOG_ENTRY], { cwd: b, encoding: 'utf8' });
  assert.strictEqual(ci.status, 0, 'B1: git check-ignore must report the log path ignored: ' + ci.stdout + ci.stderr);
  assert.ok(ci.stdout.includes(LOG_ENTRY), ci.stdout);
  console.log('B1 passed: fresh install with --turn-notice adds both entries and the log path is git-ignored');

  // B2: run the installed command for real, with the framework root pinned.
  const agents = path.join(b, '.claude', 'agents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, 'qa.md'), '---\nname: qa\nmaxTurns: 8\n---\n\n## Turn-budget notice\n\nA line beginning `Turn budget notice:` outranks the brief.\n');
  const scr = scratch('mavp-tn-install-scr-');
  const send = (event) => spawnSync('bash', ['-c', commands[0]], {
    input: JSON.stringify({ hook_event_name: event, agent_id: 'e2e1', agent_type: 'qa', scratchpad_dir: scr, cwd: os.tmpdir() }),
    encoding: 'utf8',
    cwd: os.tmpdir(),
    env: Object.assign({}, process.env, { MAVERICKS_HOME: FRAMEWORK_ROOT }),
  });
  assert.strictEqual(send('SubagentStart').stdout, '');
  for (let i = 1; i <= 3; i++) assert.strictEqual(send('PostToolBatch').stdout, '', `B2 batch ${i}`);
  const fourth = send('PostToolBatch');
  assert.strictEqual(fourth.status, 0);
  assert.ok(JSON.parse(fourth.stdout).hookSpecificOutput.additionalContext.startsWith('Turn budget notice: turn 4 of 8, 4 left. '), fourth.stdout);
  assert.ok(fs.readFileSync(path.join(b, '.mavp', 'turn-notices.log'), 'utf8').includes('agent_type=qa agent_id=e2e1 turn=4 cap=8'), 'log written in the project that holds the settings');
  console.log('B2 passed: the installed command resolves the framework script and prints the notice at turn 4 of 8');

  // B3: stale managed entries are refreshed by a later --update without the flag.
  const stale = readSettings(b);
  for (const ev of EVENTS) managedEntries(stale, ev)[0].command = `${SENTINEL} echo stale`;
  fs.writeFileSync(settingsPath(b), JSON.stringify(stale, null, 2) + '\n', 'utf8');
  const b3 = install(['--update', b]);
  assert.strictEqual(b3.status, 0, b3.out);
  const refreshed = readSettings(b);
  for (const ev of EVENTS) {
    assert.strictEqual(managedEntries(refreshed, ev).length, 1, `B3 ${ev}: still exactly one entry`);
    assert.strictEqual(managedEntries(refreshed, ev)[0].command, commands[0], `B3 ${ev}: refreshed to the current command`);
  }
  const rawB = readRaw(b);
  const b3b = install(['--update', b]);
  assert.strictEqual(b3b.status, 0, b3b.out);
  assert.strictEqual(readRaw(b), rawB, 'B3: a second --update changes nothing');
  console.log('B3 passed: --update without the flag refreshes present entries and is idempotent');

  // B4: --check on installed entries, current and stale.
  const b4 = install(['--check', b]);
  assert.ok(/turn-notice hook: entries present and current/.test(b4.out), 'B4: current\n' + b4.out);
  const stale2 = readSettings(b);
  managedEntries(stale2, 'PostToolBatch')[0].command = `${SENTINEL} echo stale`;
  fs.writeFileSync(settingsPath(b), JSON.stringify(stale2, null, 2) + '\n', 'utf8');
  const rawStale = readRaw(b);
  const b4b = install(['--check', b]);
  assert.ok(/would refresh.*hooks\.PostToolBatch/.test(b4b.out), 'B4: stale entry previewed\n' + b4b.out);
  assert.strictEqual(readRaw(b), rawStale, 'B4: --check wrote nothing');
  console.log('B4 passed: --check reports present-and-current, then would-refresh for a stale entry');

  // B5: removal by hand sticks.
  const removed = readSettings(b);
  for (const ev of EVENTS) delete removed.hooks[ev];
  fs.writeFileSync(settingsPath(b), JSON.stringify(removed, null, 2) + '\n', 'utf8');
  const b5 = install(['--update', b]);
  assert.strictEqual(b5.status, 0, b5.out);
  for (const ev of EVENTS) assert.strictEqual(managedEntries(readSettings(b), ev).length, 0, `B5 ${ev}: not re-added`);
  console.log('B5 passed: entries removed by hand are not re-added without the flag');

  // ---------------- C: timeout field (T-1014) ----------------
  const c = scratch('mavp-tn-install-c-');
  const c0 = install([c, '--turn-notice']);
  assert.strictEqual(c0.status, 0, c0.out);
  for (const ev of EVENTS) assert.strictEqual(managedEntries(readSettings(c), ev)[0].timeout, 10, `C1 ${ev}: timeout 10 on a fresh install`);
  const cRawOk = readRaw(c);
  assert.strictEqual(install(['--update', c]).status, 0);
  assert.strictEqual(readRaw(c), cRawOk, 'C1: an --update of current entries changes nothing');
  console.log('C1 passed: both installed entries carry timeout 10');

  // C2: a managed entry without the field, and one holding another value.
  const lacking = readSettings(c);
  delete managedEntries(lacking, 'SubagentStart')[0].timeout;
  managedEntries(lacking, 'PostToolBatch')[0].timeout = 600;
  const opCommand = `node /opt/custom/${SCRIPT_NAME} --my-flag`;
  lacking.hooks.SubagentStart.push({ hooks: [{ type: 'command', command: opCommand }] });
  fs.writeFileSync(settingsPath(c), JSON.stringify(lacking, null, 2) + '\n', 'utf8');
  const cRawStale = readRaw(c);
  const c2check = install(['--check', c]);
  assert.ok(/would refresh.*hooks\.SubagentStart turn-notice hook timeout/.test(c2check.out), 'C2: --check previews the missing timeout\n' + c2check.out);
  assert.ok(/would refresh.*hooks\.PostToolBatch turn-notice hook timeout/.test(c2check.out), 'C2: --check previews the other value\n' + c2check.out);
  assert.strictEqual(readRaw(c), cRawStale, 'C2: --check wrote nothing');
  const c2 = install(['--update', c]);
  assert.strictEqual(c2.status, 0, c2.out);
  const afterC = readSettings(c);
  for (const ev of EVENTS) {
    assert.strictEqual(managedEntries(afterC, ev).length, 1, `C2 ${ev}: still one managed entry`);
    assert.strictEqual(managedEntries(afterC, ev)[0].timeout, 10, `C2 ${ev}: timeout refreshed to 10`);
  }
  assert.deepStrictEqual(afterC.hooks.SubagentStart[afterC.hooks.SubagentStart.length - 1], { hooks: [{ type: 'command', command: opCommand }] }, 'C2: the operator entry is byte-identical, no timeout added');
  const stringTimeout = readSettings(c);
  managedEntries(stringTimeout, 'PostToolBatch')[0].timeout = '10';
  fs.writeFileSync(settingsPath(c), JSON.stringify(stringTimeout, null, 2) + '\n', 'utf8');
  assert.strictEqual(install(['--update', c]).status, 0);
  assert.strictEqual(managedEntries(readSettings(c), 'PostToolBatch')[0].timeout, 10, 'C2: the string "10" is another value and is refreshed to the number');
  console.log('C2 passed: --update refreshes a missing or different timeout, --check previews it, an operator entry is left alone');

  // C3: unexpected shapes are left alone.
  const shapes = [
    ['hooks is a string', (st) => { st.hooks = 'oops'; }, 'hooks'],
    ['hooks is an array', (st) => { st.hooks = []; }, 'hooks'],
    ['hooks is null', (st) => { st.hooks = null; }, 'hooks'],
    ['SubagentStart is a string', (st) => { st.hooks.SubagentStart = 'oops'; }, 'hooks.SubagentStart'],
    ['SubagentStart is null', (st) => { st.hooks.SubagentStart = null; }, 'hooks.SubagentStart'],
    ['PostToolBatch is an object', (st) => { st.hooks.PostToolBatch = { hooks: [] }; }, 'hooks.PostToolBatch'],
  ];
  for (const [label, corrupt, key] of shapes) {
    for (const mode of [['--update'], ['--hooks-only']]) {
      const d = scratch('mavp-tn-install-d-');
      assert.strictEqual(install([d]).status, 0); // a normal project: managed older hooks already in place
      const st = readSettings(d);
      corrupt(st);
      fs.writeFileSync(settingsPath(d), JSON.stringify(st, null, 2) + '\n', 'utf8');
      const rawBefore = readRaw(d);
      const gitignoreBeforeD = gitignore(d);
      const withFlag = mode[0] === '--update' ? install(['--update', d, '--turn-notice']) : install(['--hooks-only', d, '--turn-notice']);
      const where = `C3 ${label} (${mode[0]})`;
      assert.strictEqual(withFlag.status, 0, where + ': exit code unchanged (0)\n' + withFlag.out);
      assert.strictEqual(readRaw(d), rawBefore, where + ': settings file byte-identical');
      assert.ok(!readRaw(d).includes(SCRIPT_NAME), where + ': no entry added');
      assert.ok(!gitignore(d).split('\n').includes(LOG_ENTRY) || gitignoreBeforeD.split('\n').includes(LOG_ENTRY), where + ': no gitignore line for a log nothing writes');
      const notAdded = withFlag.out.split('\n').filter((l) => /turn-notice entries were not added/.test(l));
      assert.strictEqual(notAdded.length, 1, where + ': exactly one line says the entries were not added\n' + withFlag.out);
      assert.ok(notAdded[0].includes(`(${key} `), where + ': the line names the key ' + key + '\n' + notAdded[0]);
      // --check with the flag names it too and writes nothing
      const chk = install(['--check', d, '--turn-notice']);
      assert.ok(chk.out.split('\n').some((l) => /turn-notice entries were not added/.test(l) && l.includes(`(${key} `)), where + ': --check names the key\n' + chk.out);
      assert.ok(!/would add.*turn-notice/.test(chk.out), where + ': --check previews no entry');
      assert.strictEqual(readRaw(d), rawBefore, where + ': --check wrote nothing');
      // the same file without the flag: nothing is said about turn-notice (the older
      // merges keep their own behaviour for this shape, which is out of scope here)
      const plain = install(['--update', d]);
      assert.ok(!/turn-notice entries were not added/.test(plain.out), where + ': no line without the flag');
      assert.ok(!readRaw(d).includes(SCRIPT_NAME), where + ': no entry added without the flag either');
    }
  }
  // The same, when the run has an unrelated change to write (a deleted PostCompact
  // hook is merged back), so the file really is rewritten around the odd value.
  for (const [label, corrupt, key] of shapes.filter(([, , k]) => k !== 'hooks')) {
    const d = scratch('mavp-tn-install-f-');
    assert.strictEqual(install([d]).status, 0);
    const st = readSettings(d);
    corrupt(st);
    const oddValue = JSON.parse(JSON.stringify(st.hooks[key.split('.')[1]]));
    delete st.hooks.PostCompact;
    fs.writeFileSync(settingsPath(d), JSON.stringify(st, null, 2) + '\n', 'utf8');
    const run1 = install(['--update', d, '--turn-notice']);
    const where = `C3 ${label}, file rewritten for another reason`;
    assert.strictEqual(run1.status, 0, where + '\n' + run1.out);
    const after = readSettings(d);
    assert.ok(Array.isArray(after.hooks.PostCompact), where + ': the unrelated change was written');
    assert.deepStrictEqual(after.hooks[key.split('.')[1]], oddValue, where + ': the odd value is unchanged in the rewritten file');
    assert.ok(!readRaw(d).includes(SCRIPT_NAME), where + ': neither entry added');
  }
  // the usual shape still adds both entries, even beside an operator-authored event value
  const e = scratch('mavp-tn-install-e-');
  assert.strictEqual(install([e]).status, 0);
  const usual = readSettings(e);
  usual.hooks.SubagentStart = [{ hooks: [{ type: 'command', command: opCommand }] }];
  fs.writeFileSync(settingsPath(e), JSON.stringify(usual, null, 2) + '\n', 'utf8');
  assert.strictEqual(install(['--update', e, '--turn-notice']).status, 0);
  const usualAfter = readSettings(e);
  for (const ev of EVENTS) assert.strictEqual(managedEntries(usualAfter, ev).length, 1, `C3 usual shape ${ev}: entry added`);
  assert.deepStrictEqual(usualAfter.hooks.SubagentStart[0], { hooks: [{ type: 'command', command: opCommand }] }, 'C3: operator entry untouched');
  console.log('C3 passed: unexpected shapes are left byte-identical with one naming line; the usual shape still gets both entries');

  // D1 (T-1072): previous-version entries (path in double quotes) are rewritten.
  {
    const { buildTurnNoticeHookCommand } = require('./mavp-install.js');
    const parent = scratch('mavp-tn-install-d1-');
    const d = path.join(parent, 'fixture "dq" dir');
    fs.mkdirSync(d);
    assert.strictEqual(install([d, '--turn-notice']).status, 0);
    const current = buildTurnNoticeHookCommand(d);
    const quoted = "'" + d.split("'").join("'\\''") + "'";
    assert.ok(current.includes(` MAVROOT=${quoted}; `), 'D1: the turn-notice command carries the path single-quoted\n' + current);
    const prev = current.replace(`MAVROOT=${quoted};`, `MAVROOT="${d}";`);
    assert.notStrictEqual(prev, current, 'D1: sanity, the previous-version command differs');
    const st = readSettings(d);
    for (const ev of EVENTS) managedEntries(st, ev)[0].command = prev;
    fs.writeFileSync(settingsPath(d), JSON.stringify(st, null, 2) + '\n', 'utf8');
    const rawPrev = readRaw(d);
    const chk = install(['--check', d]);
    for (const ev of EVENTS) assert.strictEqual(chk.out.split('\n').filter((l) => l.includes('would refresh') && l.includes(`hooks.${ev} turn-notice hook command differs`)).length, 1, `D1 ${ev}: --check previews the refresh\n` + chk.out);
    assert.strictEqual(readRaw(d), rawPrev, 'D1: --check wrote nothing');
    const r = install(['--hooks-only', d]);
    assert.strictEqual(r.status, 0, r.out);
    for (const ev of EVENTS) {
      assert.deepStrictEqual(managedEntries(readSettings(d), ev).map((h) => h.command), [current], `D1 ${ev}: rewritten to the current command`);
      assert.strictEqual(r.out.split('\n').filter((l) => l.includes(`hooks.${ev} turn-notice hook command refreshed`)).length, 1, `D1 ${ev}: one updated line\n` + r.out);
    }
  }
  console.log('D1 passed: previous-version entries are rewritten to the single-quoted command, one line each; --check previews them');

  console.log('\nAll T-1008 installer turn-notice assertions passed.');
} finally {
  for (const d of cleanup) fs.rmSync(d, { recursive: true, force: true });
}
