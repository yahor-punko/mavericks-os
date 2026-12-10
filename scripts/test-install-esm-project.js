'use strict';
// Regression test: T-956 — an adopter project whose package.json declares
// "type": "module" must be able to run --agent (session start, the SessionStart
// hook) and --close-session. Both used to be dispatched from project-local .js
// copies under the project's scripts/ directory; node reads the project's
// package.json to decide how to load a .js file there, so a CommonJS copy of the
// operator scripts died with "require is not defined in ES module scope" in
// every such project. The adopter wrapper now dispatches both scripts from the
// framework installation (where a type-less package.json shields them), and
// `mavp-install.js --update` removes the two legacy project-local copies.
//
// Fixture A — fresh install into a git repo whose package.json is type-module:
//   (a) --agent exits 0 with JSON, (b) --agent --brief exits 0, (c) the
//   SessionStart command string from the fixture's settings, run through bash
//   exactly as written, exits 0 with JSON, (d) --close-session --non-interactive
//   exits 0 and the fixture's git log gains a "chore: close session" commit
//   (which runs the installed pre-commit hook), (e) scripts/ holds only the
//   wrapper.
// Fixture B — the migration: a type-module project holding an old-form wrapper
//   plus both legacy copies. --agent fails through it (the control), the
//   documented upgrade (--install --update through that same old wrapper)
//   succeeds, removes both copies, rewrites the wrapper, and --agent works.
// Guards — --update leaves the copies alone in a framework source tree and when
//   the wrapper stayed in canonical form, unlinks a symlink without touching its
//   target, leaves a directory alone; plain install, --hooks-only and --check
//   remove nothing and the status block names each copy as removed by --update.
// Guards added by T-961 (residuals of the removal) —
//   F3: --check writes nothing in any flag combination. --check --update,
//     --update --check and --check --hooks-only each leave a fresh stale fixture
//     byte-identical (path, content hash, mode, link target), print one notice line
//     naming the ignored mode, print no removed line and exit 0; --check --strip
//     exits 0 with the same notice (the test is non-interactive, so that row pins
//     precedence and not write-safety, because strip refuses without a terminal
//     anyway); --check --update in an empty directory exits 1 and leaves it empty.
//     Controls on the same fixture state: --update alone changes the tree and
//     removes both copies, --hooks-only alone creates the settings file.
//   F1: a scripts/ entry that is a symbolic link to a sibling directory: --update
//     removes nothing there, prints one skipped line naming the link, and still
//     writes the wrapper through it (a deliberate pin of unchanged behaviour); a
//     plain --check names each copy as left alone by --update.
//   F2: a failing unlink (a fault preload, written at run time) is reported as one
//     could-not-remove line naming the file and the error code, the other copy is
//     removed and --update finishes with exit 0, the version stamp and the hooks.
//
// Hermetic: the framework-root env var is pinned to this checkout in every
// spawn env, every installer call passes --stale-source-ok, every git init pins
// the branch, fixtures live under the OS temp dir. Plain node, no npm deps.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { MAVERICKS_VERSION } = require('./mavp-version.js');

const FRAMEWORK_ROOT = path.resolve(__dirname, '..');
const INSTALL_SCRIPT = path.join(__dirname, 'mavp-install.js');
const LEGACY = ['mavp-operator-agent.js', 'mavp-operator-close-session.js'];
const OLD_DISPATCH = {
  agent: 'node "$SCRIPT_DIR/mavp-operator-agent.js" "$@"',
  close: 'node "$SCRIPT_DIR/mavp-operator-close-session.js" "$@"',
};

let failures = 0;
function check(condition, message, detail) {
  if (condition) {
    console.log('PASS: ' + message);
  } else {
    failures += 1;
    console.error('FAIL: ' + message + (detail ? '\n  detail: ' + String(detail).trim().slice(-400) : ''));
  }
}

const tmpDirs = [];
function scratch(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

// Framework-root pinned; no project-root or scripts-dir override leaks in.
function pinnedEnv() {
  const env = { ...process.env, MAVERICKS_HOME: FRAMEWORK_ROOT };
  delete env.MAVERICKS_PROJECT_ROOT;
  delete env.MAVERICKS_SCRIPTS;
  return env;
}

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, env: pinnedEnv(), encoding: 'utf8', timeout: 120000 });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', all: (r.stdout || '') + (r.stderr || '') };
}

function git(cwd, args) {
  return run('git', args, cwd);
}

function stripAnsi(s) {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*m/g, '');
}

function makeEsmGitProject(prefix) {
  const dir = scratch(prefix);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture-esm', private: true, type: 'module' }) + '\n');
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.name', 'Fixture User']);
  git(dir, ['config', 'user.email', 'fixture@example.com']);
  return dir;
}

function install(dir, extra) {
  return run(process.execPath, [INSTALL_SCRIPT, ...(extra || []), dir, '--stale-source-ok'], dir);
}

function legacyBody(name) {
  // A CommonJS body: under a type-module project this is exactly what fails.
  return `// fixture legacy copy of ${name}\nconst fs = require('fs');\nconsole.log(typeof fs);\n`;
}

function writeLegacyCopies(dir) {
  for (const name of LEGACY) fs.writeFileSync(path.join(dir, 'scripts', name), legacyBody(name));
}

// The old wrapper form: the current generated wrapper with the two dispatch
// lines put back to the project-local script path.
function toOldWrapper(text) {
  const agentNew = /node "\$MAVERICKS\/mavp-operator-agent\.js" "\$@"/;
  const closeNew = /node "\$MAVERICKS\/mavp-operator-close-session\.js" "\$@"/;
  if (!agentNew.test(text) || !closeNew.test(text)) throw new Error('generated wrapper lacks the expected framework dispatch lines');
  return text.replace(agentNew, OLD_DISPATCH.agent).replace(closeNew, OLD_DISPATCH.close);
}

function readOrNull(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return null; }
}

function parseJsonOrNull(s) {
  try { return JSON.parse(s); } catch { return null; }
}

function esmError(text) {
  return /ReferenceError/.test(text) || /ES module scope/.test(text);
}

// ---- T-961 helpers -----------------------------------------------------------
// Every path under dir except .git, with content hash, mode and link target.
function snapshotTree(dir) {
  const rows = new Map();
  (function walk(rel) {
    for (const name of fs.readdirSync(path.join(dir, rel)).sort()) {
      const r = rel ? path.join(rel, name) : name;
      if (r === '.git') continue;
      const st = fs.lstatSync(path.join(dir, r));
      const mode = (st.mode & 0o7777).toString(8);
      if (st.isSymbolicLink()) rows.set(r, `link ${mode} -> ${fs.readlinkSync(path.join(dir, r))}`);
      else if (st.isDirectory()) { rows.set(r, `dir ${mode}`); walk(r); }
      else rows.set(r, `file ${mode} ${crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, r))).digest('hex')}`);
    }
  })('');
  return rows;
}

function diffTrees(a, b) {
  const changed = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(k) !== b.get(k)) changed.push(k);
  }
  return changed.sort();
}

function outLines(res) {
  return stripAnsi(res.all).split('\n');
}

// A bootstrapped type-module fixture holding both legacy copies, a stale
// stand-in wrapper (old dispatch form, so --update rewrites it) and no settings file.
function stageStale(prefix) {
  const dir = scratch(prefix);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture-esm', private: true, type: 'module' }) + '\n');
  install(dir);
  const wrapperPath = path.join(dir, 'scripts', 'mavp-operator');
  fs.writeFileSync(wrapperPath, toOldWrapper(fs.readFileSync(wrapperPath, 'utf8')));
  fs.chmodSync(wrapperPath, 0o755);
  writeLegacyCopies(dir);
  fs.rmSync(path.join(dir, '.claude', 'settings.local.json'), { force: true });
  return dir;
}

function installRaw(dir, flags) {
  return run(process.execPath, [INSTALL_SCRIPT, ...flags, dir, '--stale-source-ok'], dir);
}

try {
  // ---------------------------------------------------------------- Fixture A
  {
    const dir = makeEsmGitProject('mavp-esm-a-');
    const inst = install(dir);
    check(inst.status === 0, `(A) fresh install into a type-module git repo exits 0 (got ${inst.status})`);

    // Commit the seeded state so --close-session has a baseline (runs the installed pre-commit hook).
    git(dir, ['add', '-A']);
    const seed = git(dir, ['commit', '-q', '-m', 'fixture: seed']);
    check(seed.status === 0, `(A) seed commit exits 0 (got ${seed.status})`, seed.all);

    // (a)
    const agent = run('./scripts/mavp-operator', ['--agent'], dir);
    const agentJson = parseJsonOrNull(agent.stdout);
    check(agent.status === 0, `(A)(a) ./scripts/mavp-operator --agent exits 0 (got ${agent.status})`);
    check(agentJson !== null && 'permission_mode' in agentJson && 'wave' in agentJson,
      '(A)(a) --agent stdout parses as JSON with the keys permission_mode and wave');
    check(!esmError(agent.all), '(A)(a) --agent stdout+stderr carry neither "ReferenceError" nor "ES module scope"');

    // (b)
    const brief = run('./scripts/mavp-operator', ['--agent', '--brief'], dir);
    check(brief.status === 0 && brief.stdout.trim().length > 0, `(A)(b) --agent --brief exits 0 with a non-empty brief (status ${brief.status}, ${brief.stdout.trim().length} chars)`);

    // (c) the installed SessionStart hook, executed through bash exactly as written
    const settings = parseJsonOrNull(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8'));
    const startCommands = ((settings && settings.hooks && settings.hooks.SessionStart) || [])
      .flatMap(entry => (entry.hooks || []).map(h => h.command))
      .filter(c => typeof c === 'string' && c.includes('--agent'));
    check(startCommands.length >= 1, '(A)(c) the fixture settings carry a SessionStart command that invokes --agent');
    if (startCommands.length >= 1) {
      const hook = run('bash', ['-c', startCommands[0]], os.tmpdir());
      const hookJson = parseJsonOrNull(hook.stdout);
      check(hook.status === 0 && hookJson !== null,
        `(A)(c) the SessionStart command run through bash as written exits 0 with JSON on stdout (status ${hook.status})`);
      check(!esmError(hook.all), '(A)(c) the hook run carries no ES-module error');
    }

    // (d)
    const before = git(dir, ['log', '--format=%s']).stdout.trim().split('\n').filter(Boolean);
    const close = run('./scripts/mavp-operator', ['--close-session', '--non-interactive', '--summary', 'fixture close'], dir);
    check(close.status === 0, `(A)(d) --close-session --non-interactive exits 0 (got ${close.status})`, close.all);
    check(!esmError(close.all), '(A)(d) --close-session output carries no ES-module error');
    const after = git(dir, ['log', '--format=%s']).stdout.trim().split('\n').filter(Boolean);
    check(after.length === before.length + 1 && after[0].startsWith('chore: close session'),
      `(A)(d) the fixture git log gains a commit whose subject starts "chore: close session" (newest subject: ${JSON.stringify(after[0])})`);

    // (e)
    const names = fs.readdirSync(path.join(dir, 'scripts'));
    check(names.includes('mavp-operator'), '(A)(e) scripts/ holds the wrapper');
    check(!names.some(n => /\.(js|cjs|mjs)$/.test(n)) && !names.includes('package.json'),
      `(A)(e) scripts/ holds no .js/.cjs/.mjs file and no package.json (entries: ${names.join(', ')})`);
  }

  // ---------------------------------------------------------------- Fixture B
  {
    const dir = makeEsmGitProject('mavp-esm-b-');
    install(dir);
    const wrapperPath = path.join(dir, 'scripts', 'mavp-operator');
    fs.writeFileSync(wrapperPath, toOldWrapper(fs.readFileSync(wrapperPath, 'utf8')));
    fs.chmodSync(wrapperPath, 0o755);
    for (const name of LEGACY) {
      // Byte copies of the real framework scripts, as an old install would have left them.
      fs.copyFileSync(path.join(__dirname, name), path.join(dir, 'scripts', name));
    }

    const control = run('./scripts/mavp-operator', ['--agent'], dir);
    check(control.status !== 0 && esmError(control.all),
      `(B) control: --agent through the old wrapper fails with the ES-module ReferenceError (status ${control.status})`);

    const upgrade = run('./scripts/mavp-operator', ['--install', '--update', dir, '--stale-source-ok'], dir);
    const out = stripAnsi(upgrade.all);
    check(upgrade.status === 0, `(B) the documented upgrade through the old wrapper exits 0 (got ${upgrade.status})`);
    for (const name of LEGACY) {
      check(!fs.existsSync(path.join(dir, 'scripts', name)), `(B) legacy copy scripts/${name} is gone`);
      const lines = out.split('\n').filter(l => new RegExp(`^\\s*removed\\s+scripts/${name.replace(/\./g, '\\.')}`).test(l));
      check(lines.length === 1, `(B) exactly one removed line for scripts/${name} (got ${lines.length})`);
    }
    const newWrapper = fs.readFileSync(wrapperPath, 'utf8');
    check(!newWrapper.includes('$SCRIPT_DIR/mavp-operator-agent.js') && !newWrapper.includes('$SCRIPT_DIR/mavp-operator-close-session.js'),
      '(B) the rewritten wrapper dispatches neither script from $SCRIPT_DIR');
    const after = run('./scripts/mavp-operator', ['--agent'], dir);
    check(after.status === 0 && parseJsonOrNull(after.stdout) !== null, `(B) --agent now exits 0 with JSON (status ${after.status})`);
  }

  // ------------------------------------------------------------------ Guards
  // G1: a target that holds scripts/mavp-operator-lib.js is a framework source tree.
  {
    const dir = scratch('mavp-esm-g1-');
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.writeFileSync(path.join(dir, 'scripts', 'mavp-operator-lib.js'), '// stand-in for the framework library\n');
    writeLegacyCopies(dir);
    const r = install(dir, ['--update']);
    check(r.status === 0, `(G1) --update into a framework-source-tree target exits 0 (got ${r.status})`);
    for (const name of LEGACY) {
      check(readOrNull(path.join(dir, 'scripts', name)) === legacyBody(name), `(G1) scripts/${name} byte-identical in a target holding the framework lib`);
    }
  }

  // G2: symlink is unlinked with its target untouched; a directory is left alone.
  {
    const dir = scratch('mavp-esm-g2-');
    const outside = scratch('mavp-esm-g2-outside-');
    fs.mkdirSync(path.join(dir, 'scripts'));
    const outsideFile = path.join(outside, 'keep.txt');
    fs.writeFileSync(outsideFile, 'must survive\n');
    fs.symlinkSync(outsideFile, path.join(dir, 'scripts', LEGACY[0]));
    fs.mkdirSync(path.join(dir, 'scripts', LEGACY[1]));
    fs.writeFileSync(path.join(dir, 'scripts', LEGACY[1], 'inner.txt'), 'inner\n');
    const r = install(dir, ['--update']);
    check(r.status === 0, `(G2) --update exits 0 (got ${r.status})`);
    let linkGone = false;
    try { fs.lstatSync(path.join(dir, 'scripts', LEGACY[0])); } catch { linkGone = true; }
    check(linkGone, '(G2) the symlink at a legacy path was unlinked');
    check(readOrNull(outsideFile) === 'must survive\n', '(G2) the symlink target file is untouched');
    check(readOrNull(path.join(dir, 'scripts', LEGACY[1], 'inner.txt')) === 'inner\n',
    '(G2) a directory at a legacy path is left alone with its contents');
  }

  // G3: plain install, --hooks-only and --check remove nothing; the status block names each copy.
  {
    const dir = makeEsmGitProject('mavp-esm-g3-');
    install(dir);
    writeLegacyCopies(dir);
    const plain = install(dir);
    const hooks = run(process.execPath, [INSTALL_SCRIPT, '--hooks-only', dir, '--stale-source-ok'], dir);
    const chk = run(process.execPath, [INSTALL_SCRIPT, '--check', dir, '--stale-source-ok'], dir);
    check(plain.status === 0 && hooks.status === 0, `(G3) plain install and --hooks-only exit 0 (got ${plain.status}, ${hooks.status})`);
    for (const name of LEGACY) {
      check(readOrNull(path.join(dir, 'scripts', name)) === legacyBody(name),
        `(G3) scripts/${name} still present and unchanged after plain install, --hooks-only and --check`);
      for (const [label, res] of [['plain install', plain], ['--check', chk]]) {
        const hit = stripAnsi(res.all).split('\n').some(l => l.includes(`scripts/${name}`) && l.includes('removed by --update'));
        check(hit, `(G3) the ${label} status block names scripts/${name} as removed by --update`);
      }
    }
  }

  // G4: a wrapper kept in canonical form still dispatches the copies, so they stay.
  {
    const dir = scratch('mavp-esm-g4-');
    fs.mkdirSync(path.join(dir, 'scripts'));
    const canonical = '#!/usr/bin/env bash\nSCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"\nnode "$SCRIPT_DIR/mavp-operator-dashboard.js" "$@"\n';
    fs.writeFileSync(path.join(dir, 'scripts', 'mavp-operator'), canonical);
    writeLegacyCopies(dir);
    const r = install(dir, ['--update']);
    check(r.status === 0, `(G4) --update exits 0 (got ${r.status})`);
    check(readOrNull(path.join(dir, 'scripts', 'mavp-operator')) === canonical, '(G4) the canonical-form wrapper was left unchanged');
    for (const name of LEGACY) {
      check(fs.existsSync(path.join(dir, 'scripts', name)), `(G4) scripts/${name} kept while the wrapper stays canonical`);
    }
  }

  // T-961 F3: --check writes nothing in any flag combination. Each combination
  // runs on its own freshly staged fixture (a shared one would show zero changes
  // only because the first combination had already done the work).
  {
    const combos = [
      ['--check --update', ['--check', '--update'], '--update'],
      ['--update --check', ['--update', '--check'], '--update'],
      ['--check --hooks-only', ['--check', '--hooks-only'], '--hooks-only'],
      ['--check --strip', ['--check', '--strip'], '--strip'],
    ];
    for (const [label, flags, ignored] of combos) {
      const dir = stageStale('mavp-esm-f3-');
      const before = snapshotTree(dir);
      const r = installRaw(dir, flags);
      const changed = diffTrees(before, snapshotTree(dir));
      check(r.status === 0, `(F3) ${label} exits 0 (got ${r.status})`, r.all);
      // The --strip row runs non-interactively, where strip refuses anyway: it pins
      // that --check takes precedence (exit 0 and the notice), not write-safety.
      if (ignored !== '--strip') {
        check(changed.length === 0, `(F3) ${label} leaves the fixture tree identical (changed: ${changed.join(', ') || 'none'})`);
      }
      const ls = outLines(r);
      check(!ls.some(l => /^\s*removed\b/.test(l)), `(F3) ${label} prints no line starting with removed`);
      const notices = ls.filter(l => l.includes('--check') && l.includes(ignored) && /not performed/.test(l));
      check(notices.length === 1, `(F3) ${label} prints exactly one notice line naming --check and ${ignored} (got ${notices.length})`, r.all);
      if (ignored === '--update') {
        for (const name of LEGACY) {
          check(ls.some(l => l.includes(`scripts/${name}`) && l.includes('removed by --update')),
            `(F3) ${label} still names scripts/${name} as removed by --update`);
        }
      }
    }
    // Empty directory: --check --update behaves as a plain --check.
    const empty = scratch('mavp-esm-f3-empty-');
    const er = installRaw(empty, ['--check', '--update']);
    check(er.status === 1, `(F3) --check --update in an empty directory exits 1 (got ${er.status})`);
    check(fs.readdirSync(empty).length === 0, `(F3) the empty directory is still empty (entries: ${fs.readdirSync(empty).join(', ')})`);
    // Controls: the same fixture state is changed by the modes --check must suppress.
    const ctlUpdate = stageStale('mavp-esm-f3-ctl-u-');
    const beforeU = snapshotTree(ctlUpdate);
    const ur = installRaw(ctlUpdate, ['--update']);
    check(ur.status === 0 && diffTrees(beforeU, snapshotTree(ctlUpdate)).length > 0, `(F3) control: --update alone changes the tree (exit ${ur.status})`);
    check(LEGACY.every(n => !fs.existsSync(path.join(ctlUpdate, 'scripts', n))), '(F3) control: --update alone removes both legacy copies');
    const ctlHooks = stageStale('mavp-esm-f3-ctl-h-');
    const hr = installRaw(ctlHooks, ['--hooks-only']);
    check(hr.status === 0 && fs.existsSync(path.join(ctlHooks, '.claude', 'settings.local.json')), `(F3) control: --hooks-only alone creates the settings file (exit ${hr.status})`);
  }

  // T-961 F1: a scripts/ entry that is a symbolic link is never followed for removal.
  {
    const dir = scratch('mavp-esm-f1-');
    const sibling = scratch('mavp-esm-f1-sibling-');
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}\n');
    for (const name of LEGACY) fs.writeFileSync(path.join(sibling, name), legacyBody(name));
    fs.writeFileSync(path.join(sibling, 'other.js'), '// unrelated file\n');
    fs.symlinkSync(sibling, path.join(dir, 'scripts'));
    const files = [...LEGACY, 'other.js'];
    const beforeBytes = files.map(n => readOrNull(path.join(sibling, n)));
    const chk = installRaw(dir, ['--check']);
    const r = installRaw(dir, ['--update']);
    check(r.status === 0, `(F1) --update exits 0 (got ${r.status})`, r.all);
    files.forEach((n, i) => check(readOrNull(path.join(sibling, n)) === beforeBytes[i], `(F1) ${n} in the linked sibling directory is byte-identical`));
    const ls = outLines(r);
    check(!ls.some(l => /^\s*removed\b/.test(l)), '(F1) the --update output has no removed line');
    const skipped = ls.filter(l => /^\s*skipped\b/.test(l) && /symbolic link/.test(l));
    check(skipped.length === 1, `(F1) exactly one skipped line names the symbolic link (got ${skipped.length})`, r.all);
    // Deliberate pin of UNCHANGED behaviour: the wrapper write still goes through
    // the linked scripts/ directory. Only the legacy removal is hardened here.
    check(fs.existsSync(path.join(sibling, 'mavp-operator')), '(F1) pin: the wrapper is still written through the link (unchanged behaviour)');
    for (const name of LEGACY) {
      const named = outLines(chk).filter(l => l.includes(`scripts/${name}`));
      check(named.some(l => l.includes('left alone by --update')) && !named.some(l => l.includes('removed by --update')),
        `(F1) a plain --check names scripts/${name} as left alone by --update and not as removed`, chk.all);
    }
  }

  // T-961 F2: a failing unlink is reported, the run carries on and exits 0.
  {
    const dir = stageStale('mavp-esm-f2-');
    const psPath = path.join(dir, 'PROCESS_STATE.json');
    const ps = JSON.parse(fs.readFileSync(psPath, 'utf8'));
    ps.mavericks_version = '0.0.1';
    fs.writeFileSync(psPath, JSON.stringify(ps, null, 2) + '\n');
    const faultDir = scratch('mavp-esm-f2-fault-');
    const preload = path.join(faultDir, 'unlink-fault.js');
    fs.writeFileSync(preload, [
      "const fs = require('fs'); const real = fs.unlinkSync;",
      'fs.unlinkSync = function (p) {',
      "  if (String(p).endsWith(process.env.FIXTURE_UNLINK_FAULT)) { const e = new Error('EACCES: permission denied, unlink'); e.code = 'EACCES'; throw e; }",
      '  return real.apply(this, arguments);',
      '};',
      ''
    ].join('\n'));
    const keptBefore = readOrNull(path.join(dir, 'scripts', LEGACY[0]));
    const spawned = spawnSync(process.execPath, ['--require', preload, INSTALL_SCRIPT, '--update', dir, '--stale-source-ok'], {
      cwd: dir, env: { ...pinnedEnv(), FIXTURE_UNLINK_FAULT: LEGACY[0] }, encoding: 'utf8', timeout: 120000,
    });
    const r = { status: spawned.status, all: (spawned.stdout || '') + (spawned.stderr || '') };
    check(r.status === 0, `(F2) --update with a failing unlink exits 0 (got ${r.status})`, r.all);
    const ls = outLines(r);
    const couldNot = ls.filter(l => l.includes('could not remove'));
    check(couldNot.length === 1 && couldNot[0].includes(LEGACY[0]) && couldNot[0].includes('EACCES'),
      `(F2) exactly one could-not-remove line naming ${LEGACY[0]} and EACCES (got ${couldNot.length})`, r.all);
    const removedLines = ls.filter(l => /^\s*removed\b/.test(l));
    check(removedLines.length === 1 && removedLines[0].includes(LEGACY[1]), `(F2) exactly one removed line, for ${LEGACY[1]} (got ${removedLines.length})`, r.all);
    check(!fs.existsSync(path.join(dir, 'scripts', LEGACY[1])), `(F2) ${LEGACY[1]} is gone`);
    check(keptBefore !== null && readOrNull(path.join(dir, 'scripts', LEGACY[0])) === keptBefore, `(F2) ${LEGACY[0]} is still present and byte-identical`);
    const psAfter = parseJsonOrNull(readOrNull(psPath));
    check(psAfter !== null && psAfter.mavericks_version === MAVERICKS_VERSION, `(F2) PROCESS_STATE.json carries the current version (${psAfter && psAfter.mavericks_version})`);
    const settings = parseJsonOrNull(readOrNull(path.join(dir, '.claude', 'settings.local.json')));
    check(settings !== null && settings.hooks && Object.keys(settings.hooks).length > 0, '(F2) .claude/settings.local.json exists with the managed hooks');
    check(!/install failed/.test(r.all), '(F2) the output has no install failed text');
  }
} finally {
  for (const d of tmpDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
  }
}

if (failures > 0) {
  console.error(`\n${failures} assertion(s) failed.`);
  process.exitCode = 1;
} else {
  console.log('\nAll T-956 / T-961 type-module project assertions passed.');
}
