'use strict';
// Regression test: T-1058 fix round 1 - the generated shared-checkout guard
// PreToolUse command (buildSharedCheckoutGuardHookCommand in mavp-install.js) is
// safe for any project path.
//
// Before this fix the project path was written into the command inside double
// quotes, unescaped. Under `sh -c` a path holding a double quote was a syntax
// error (shell exit 2, which a PreToolUse command reports as a refusal of every
// Bash call, the Main Agent's included), and a path holding a command
// substitution or a backtick ran that command on every Bash call.
//
// Asserted, for project paths holding a double quote, an apostrophe, a command
// substitution that would create a marker file, a backtick substitution, a
// variable reference, a space, a newline, and all of them at once:
//   Q1  the command parses (`sh -n`) under every shell present (/bin/sh, bash, dash)
//   Q2  the path reaches the guard script byte-exact as argv[2], and is its only
//       argument (a stand-in script records its argv)
//   Q3  exit mapping: the script's exit 2 gives 2; its exit 0, 1, 3 and 42 give 0;
//       a missing script gives 0; no node on PATH, a node that is not executable
//       and a node killed by a signal all give 0 - only the script's own 2 blocks
//   Q4  with the real guard script and the path a real fixture checkout: the Main
//       Agent gets 0; a sub-agent `git switch main` there gets exactly the exit
//       code and stderr of the script run directly with no shell, which is 2 with
//       the guard's stderr line for every path without a newline (the script
//       itself fails open on a newline path); the same sub-agent call from a
//       directory outside any checkout gets 0
//   Q5  no marker file is ever created, anywhere under the fixture or in the
//       shell's working directory
//   Q6  the generated command's own wrapper and tail, with only the subshell
//       body swapped for one that dies of a fatal shell error (dash exits 2 on
//       it) or exits 2 or 1 by itself, give 0: a shell-level status that is not
//       the script's refusal never blocks
//   I1  the real installer (fresh install) writes exactly the built command for a
//       hostile path, and that installed command refuses and passes as in Q4
//   I2  an entry installed by the previous builder (the unquoted form) is
//       recognised by its sentinel and replaced with the new command by --update
//       and by --hooks-only; a second run changes nothing
//
// Plain node, no npm deps. Every installer call passes --stale-source-ok (the
// installer is the means here; the behind-upstream guard does a live fetch).
// MAVERICKS_HOME is pinned on every command run.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { buildSharedCheckoutGuardHookCommand } = require('./mavp-install.js');

const INSTALL_SCRIPT = path.join(__dirname, 'mavp-install.js');
const FRAMEWORK_ROOT = path.resolve(__dirname, '..');
const SENTINEL = ': mavp-shared-checkout-guard-hook;';
const GUARD_SCRIPT = 'mavp-shared-checkout-guard-hook.js';

const cleanup = [];
function scratch(prefix) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanup.push(d);
  return d;
}

const BASE_ENV = Object.assign({}, process.env);
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'MAVERICKS_HOME', 'MAVERICKS_PROJECT_ROOT']) delete BASE_ENV[key];

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: BASE_ENV });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
}

// The command the previous builder produced, reproduced verbatim so I2 can seed it.
function previousBuilderCommand(targetDir) {
  return `${SENTINEL} MAVROOT="${targetDir}"; if [ -f "$MAVROOT/scripts/mavp-validator.js" ]; then MAVERICKS="$MAVROOT/scripts"; else MAVERICKS="\${MAVERICKS_HOME:-$( [ -d "$HOME/.mavericks" ] && printf %s "$HOME/.mavericks" || printf %s "$HOME/Documents/mavericks" )}/scripts"; fi; [ -f "$MAVERICKS/${GUARD_SCRIPT}" ] || exit 0; node "$MAVERICKS/${GUARD_SCRIPT}" "$MAVROOT"; [ $? -eq 2 ] && exit 2; exit 0`;
}

const SHELLS = ['/bin/sh', '/bin/bash', '/bin/dash', '/usr/bin/bash', '/usr/bin/dash']
  .filter((s) => fs.existsSync(s))
  .filter((s, i, all) => all.indexOf(s) === i);

// Path segments under test. The marker names are relative, so an unquoted
// substitution would create them in the shell's working directory.
const SEGMENTS = [
  ['double quote', 'with"quote'],
  ['apostrophe', "with'apostrophe"],
  ['command substitution', 'with$(touch MARKER)sub'],
  ['backtick', 'with`touch MARKER`tick'],
  ['variable', 'with$HOME var'],
  ['space', 'with space'],
  ['newline', 'with\nnewline'],
  ['all at once', "a'b\"c$(touch MARKER)`touch MARKER`$HOME \n'\\''end\\"],
];

const MARKER_NAMES = new Set(['MARKER']);
function findMarkers(root) {
  const found = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (MARKER_NAMES.has(ent.name)) found.push(p);
      if (ent.isDirectory() && ent.name !== '.git') walk(p);
    }
  };
  walk(root);
  return found;
}

try {
  const base = scratch('mavp-guard-quoting-');
  const shellCwd = path.join(base, 'shell-cwd');
  const home = path.join(base, 'home');
  const outside = path.join(base, 'outside-any-checkout');
  for (const d of [shellCwd, home, outside]) fs.mkdirSync(d);

  // A stand-in framework whose guard script records its argv and exits with a chosen code.
  const fakeHome = path.join(base, 'fake-framework');
  fs.mkdirSync(path.join(fakeHome, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(fakeHome, 'scripts', GUARD_SCRIPT),
    "require('fs').writeFileSync(process.env.GUARD_ARGV_OUT, JSON.stringify(process.argv.slice(2)));\n" +
    'process.exit(Number(process.env.GUARD_FAKE_EXIT || 0));\n');
  const emptyHome = path.join(base, 'no-framework');
  fs.mkdirSync(path.join(emptyHome, 'scripts'), { recursive: true });
  const argvOut = path.join(base, 'argv.json');

  // PATH variants for Q3's shell-level failures.
  const noNodeBin = path.join(base, 'bin-no-node');
  fs.mkdirSync(noNodeBin);
  const nonExecBin = path.join(base, 'bin-nonexec-node');
  fs.mkdirSync(nonExecBin);
  fs.writeFileSync(path.join(nonExecBin, 'node'), '#!/bin/sh\nexit 2\n', { mode: 0o644 });
  const killedBin = path.join(base, 'bin-killed-node');
  fs.mkdirSync(killedBin);
  fs.writeFileSync(path.join(killedBin, 'node'), '#!/bin/sh\nkill -9 $$\n', { mode: 0o755 });

  const run = (shell, command, { mavHome, payload, extraEnv, pathOverride }) => spawnSync(shell, ['-c', command], {
    input: payload === undefined ? '' : JSON.stringify(payload),
    encoding: 'utf8',
    cwd: shellCwd,
    env: Object.assign({}, BASE_ENV, { HOME: home, MAVERICKS_HOME: mavHome, GUARD_ARGV_OUT: argvOut },
      pathOverride ? { PATH: pathOverride } : {}, extraEnv || {}),
    timeout: 20000,
  });
  const subAgent = (cwd) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git switch main' }, cwd, agent_type: 'qa', agent_id: 'a1' });
  const mainAgent = (cwd) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git switch main' }, cwd });

  for (const [label, segment] of SEGMENTS) {
    const project = path.join(base, segment);
    fs.mkdirSync(project, { recursive: true });
    git(project, ['init', '-q', '-b', 'main']);
    const command = buildSharedCheckoutGuardHookCommand(project);
    assert.ok(command.startsWith(SENTINEL), `FAIL: ${label}: the command must start with the sentinel`);
    // The real script run directly (argument array, no shell): the reference verdict for Q4.
    const direct = spawnSync('node', [path.join(FRAMEWORK_ROOT, 'scripts', GUARD_SCRIPT), project], {
      input: JSON.stringify(subAgent(project)), encoding: 'utf8', cwd: shellCwd, env: Object.assign({}, BASE_ENV, { HOME: home }), timeout: 20000,
    });

    for (const shell of SHELLS) {
      const where = `${label} under ${shell}`;
      // Q1
      const parse = spawnSync(shell, ['-n', '-c', command], { encoding: 'utf8', cwd: shellCwd, env: BASE_ENV });
      assert.strictEqual(parse.status, 0, `FAIL: Q1 ${where}: the command does not parse\n${parse.stderr}`);

      // Q2 + Q3: the stand-in script
      for (const [code, expected] of [[0, 0], [1, 0], [2, 2], [3, 0], [42, 0]]) {
        fs.rmSync(argvOut, { force: true });
        const r = run(shell, command, { mavHome: fakeHome, payload: subAgent(project), extraEnv: { GUARD_FAKE_EXIT: String(code) } });
        assert.strictEqual(r.status, expected, `FAIL: Q3 ${where}: script exit ${code} must give ${expected}, got ${r.status}\n${r.stderr}`);
        assert.ok(fs.existsSync(argvOut), `FAIL: Q2 ${where}: the guard script was not reached\n${r.stderr}`);
        assert.deepStrictEqual(JSON.parse(fs.readFileSync(argvOut, 'utf8')), [project], `FAIL: Q2 ${where}: argv[2] is not the project path byte-exact`);
      }
      const missing = run(shell, command, { mavHome: emptyHome, payload: subAgent(project) });
      assert.strictEqual(missing.status, 0, `FAIL: Q3 ${where}: a missing script must give 0, got ${missing.status}\n${missing.stderr}`);
      for (const [what, bin] of [['no node on PATH', noNodeBin], ['a node that is not executable', nonExecBin], ['a node killed by a signal', killedBin]]) {
        const r = run(shell, command, { mavHome: fakeHome, payload: subAgent(project), pathOverride: bin });
        assert.strictEqual(r.status, 0, `FAIL: Q3 ${where}: ${what} must give 0, got ${r.status}\n${r.stderr}`);
      }

      // Q4: the real guard script. The command must give what the script gives
      // when run directly with no shell; for a path without a newline that is the
      // refusal. (The script itself fails open on a project path holding a
      // newline, since it reads git's output line by line - its behaviour, not
      // the command's.)
      const refused = run(shell, command, { mavHome: FRAMEWORK_ROOT, payload: subAgent(project) });
      assert.strictEqual(refused.status, direct.status, `FAIL: Q4 ${where}: the command gave ${refused.status}, the script run directly gave ${direct.status}\n${refused.stderr}`);
      assert.strictEqual(refused.stderr, direct.stderr, `FAIL: Q4 ${where}: stderr differs from a direct run`);
      if (!segment.includes('\n')) {
        assert.strictEqual(refused.status, 2, `FAIL: Q4 ${where}: a sub-agent git switch in the checkout must give 2, got ${refused.status}\n${refused.stderr}`);
        assert.ok(refused.stderr.includes('shared-checkout guard') && refused.stdout === '', `FAIL: Q4 ${where}: refusal output\n${refused.stderr}`);
      }
      const main = run(shell, command, { mavHome: FRAMEWORK_ROOT, payload: mainAgent(project) });
      assert.strictEqual(main.status, 0, `FAIL: Q4 ${where}: the Main Agent must get 0, got ${main.status}\n${main.stderr}`);
      assert.strictEqual(main.stdout + main.stderr, '', `FAIL: Q4 ${where}: the Main Agent call printed output`);
      const elsewhere = run(shell, command, { mavHome: FRAMEWORK_ROOT, payload: subAgent(outside) });
      assert.strictEqual(elsewhere.status, 0, `FAIL: Q4 ${where}: a sub-agent outside any checkout must get 0, got ${elsewhere.status}\n${elsewhere.stderr}`);
    }
  }
  // Q6: the outer wrapper of the generated command, with only the subshell body
  // swapped for one that dies of a fatal shell error (assigning a readonly
  // variable; dash exits 2 on that, bash 1). The wrapper must still give 0, so a
  // shell-level 2 that is not the script's refusal never blocks.
  {
    const command = buildSharedCheckoutGuardHookCommand(path.join(base, 'with space'));
    const open = `${SENTINEL} ( `;
    const close = command.lastIndexOf(' ); ');
    assert.ok(command.startsWith(open) && close > 0, `FAIL: Q6: the command is not a sentinel plus a subshell body plus a tail\n${command}`);
    const tail = command.slice(close);
    for (const shell of SHELLS) {
      for (const [what, body] of [['a fatal shell error', 'readonly R=1; R=2; exit 0'], ['a bare shell exit 2', 'exit 2'], ['a bare shell exit 1', 'exit 1']]) {
        const wrapped = `${open}${body}${tail}`;
        const inner = spawnSync(shell, ['-c', `( ${body} ); echo $?`], { encoding: 'utf8', env: BASE_ENV });
        const r = spawnSync(shell, ['-c', wrapped], { encoding: 'utf8', cwd: shellCwd, env: BASE_ENV });
        assert.strictEqual(r.status, 0, `FAIL: Q6 ${what} under ${shell} (the body alone exits ${inner.stdout.trim()}): the wrapper must give 0, got ${r.status}`);
      }
    }
  }
  console.log(`T-1058 (Q6) passed: a body ending in a fatal shell error, a bare exit 2 or a bare exit 1 gives 0 through the generated wrapper under ${SHELLS.join(', ')}`);

  // Q5
  assert.deepStrictEqual(findMarkers(base), [], 'FAIL: Q5: a marker file was created');
  console.log(`T-1058 (Q1-Q5) passed: ${SEGMENTS.length} hostile project paths under ${SHELLS.join(', ')}: the command parses, argv[2] is byte-exact, only the script's exit 2 blocks, the real guard refuses only in the checkout, no marker file`);

  // I1: the real installer writes exactly the built command for a hostile path.
  const install = (args) => {
    const r = spawnSync('node', [INSTALL_SCRIPT, ...args, '--stale-source-ok'], { encoding: 'utf8', cwd: shellCwd, env: Object.assign({}, BASE_ENV, { HOME: home }) });
    return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
  };
  const readLocal = (dir) => fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8');
  const guards = (dir) => (JSON.parse(readLocal(dir)).hooks.PreToolUse || [])
    .flatMap((e) => (e && Array.isArray(e.hooks) ? e.hooks.map((h) => ({ e, h })) : []))
    .filter(({ h }) => h && typeof h.command === 'string' && h.command.startsWith(SENTINEL));
  {
    const installBase = scratch('mavp-guard-quoting-install-');
    const project = path.join(installBase, "proj'x\"y$(touch MARKER)`touch MARKER` $HOME");
    fs.mkdirSync(project);
    git(project, ['init', '-q', '-b', 'main']);
    const r = install([project]);
    assert.strictEqual(r.status, 0, `FAIL: I1: fresh install into a hostile path failed\n${r.out}`);
    const found = guards(project);
    assert.strictEqual(found.length, 1, 'FAIL: I1: exactly one managed guard');
    assert.strictEqual(found[0].h.command, buildSharedCheckoutGuardHookCommand(project), 'FAIL: I1: the installed command is not the built command');
    const refused = run('/bin/sh', found[0].h.command, { mavHome: FRAMEWORK_ROOT, payload: subAgent(project) });
    assert.strictEqual(refused.status, 2, `FAIL: I1: the installed command must refuse a sub-agent git switch, got ${refused.status}\n${refused.stderr}`);
    const main = run('/bin/sh', found[0].h.command, { mavHome: FRAMEWORK_ROOT, payload: mainAgent(project) });
    assert.strictEqual(main.status, 0, `FAIL: I1: the installed command must pass the Main Agent, got ${main.status}\n${main.stderr}`);
    assert.deepStrictEqual(findMarkers(installBase).concat(findMarkers(shellCwd)), [], 'FAIL: I1: a marker file was created');
  }
  console.log('T-1058 (I1) passed: a fresh install into a hostile path writes exactly the built command; it refuses the sub-agent and passes the Main Agent; no marker file');

  // I2: an entry from the previous builder is replaced by --update and --hooks-only; a second run is a no-op.
  for (const mode of ['--update', '--hooks-only']) {
    for (const name of ['plain', "with 'apostrophe' and space"]) {
      const project = path.join(scratch('mavp-guard-quoting-migrate-'), name);
      fs.mkdirSync(path.join(project, '.claude'), { recursive: true });
      fs.mkdirSync(path.join(project, 'scripts'));
      const operatorEntry = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo operator pre-bash' }] };
      fs.writeFileSync(path.join(project, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { PreToolUse: [
        operatorEntry,
        { matcher: 'Bash', hooks: [{ type: 'command', command: previousBuilderCommand(project), timeout: 10 }] },
      ] } }, null, 2) + '\n');
      const where = `${mode} on "${name}"`;
      const r1 = install([mode, project]);
      assert.strictEqual(r1.status, 0, `FAIL: I2 ${where}\n${r1.out}`);
      assert.ok(r1.out.includes('shared-checkout guard command refreshed'), `FAIL: I2 ${where}: no refresh line\n${r1.out}`);
      const found = guards(project);
      assert.strictEqual(found.length, 1, `FAIL: I2 ${where}: exactly one managed guard`);
      assert.strictEqual(found[0].h.command, buildSharedCheckoutGuardHookCommand(project), `FAIL: I2 ${where}: the previous command was not replaced`);
      assert.notStrictEqual(found[0].h.command, previousBuilderCommand(project), `FAIL: I2 ${where}: still the previous command`);
      assert.deepStrictEqual(JSON.parse(readLocal(project)).hooks.PreToolUse[0], operatorEntry, `FAIL: I2 ${where}: the operator entry changed`);
      const raw = readLocal(project);
      const r2 = install([mode, project]);
      assert.strictEqual(r2.status, 0, `FAIL: I2 second ${where}\n${r2.out}`);
      assert.strictEqual(readLocal(project), raw, `FAIL: I2 a second ${where} changed settings.local.json`);
      assert.ok(!r2.out.includes('shared-checkout guard'), `FAIL: I2 a second ${where} printed a guard line\n${r2.out}`);
    }
  }
  console.log('T-1058 (I2) passed: an entry from the previous builder is replaced by --update and --hooks-only (plain and hostile path); a second run changes nothing');

  console.log('\nAll T-1058 guard-command quoting assertions passed.');
} finally {
  for (const d of cleanup) fs.rmSync(d, { recursive: true, force: true });
}
