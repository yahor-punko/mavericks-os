'use strict';
// Regression test: T-946 — install, --update and --check-sync honour the adopter-owned
// .claude/project-agent-tools.json, so a tool grant the adopter added to a role's tools
// line survives a framework update, and every undeclared grant an update removes is named.
//
// Expected values come from the task contract, never from observed output: the tools line
// the installer must write is the framework line followed by the declared entries, computed
// here by plain line operations (no use of the composer under test).
//
// Every installer spawn pins the framework-root variable (MAVERICKS_HOME) and passes
// --stale-source-ok (the installer is the subject, but the behind-upstream guard is not).
// Nothing here runs git init. The fixtures are tmp dirs; the real tree is never a target.

const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const FRAMEWORK_ROOT = path.resolve(__dirname, '..');
const INSTALL_SCRIPT = path.join(__dirname, 'mavp-install.js');
const CHECK_SYNC_SCRIPT = path.join(__dirname, 'mavp-operator-check-sync.js');
const GRANT_REL = '.claude/project-agent-tools.json';
const PY = 'Bash(python3 *)';
const ENV = { ...process.env, MAVERICKS_HOME: FRAMEWORK_ROOT };
const ANSI = /\x1b\[[0-9;]*m/g;

const lib = require('./mavp-operator-lib.js');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mavp-t946-'));
let counter = 0;
let cases = 0;

const failures = [];
function test(name, fn) {
  // A failing case is recorded and the run continues, so one run shows every red case.
  try {
    fn();
    cases += 1;
    console.log(`  ok - ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  not ok - ${name}\n    ${String(err && err.message).split('\n')[0]}`);
  }
}

function fresh(label) {
  counter += 1;
  const dir = path.join(scratch, `${String(counter).padStart(2, '0')}-${label}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function strip(text) { return String(text || '').replace(ANSI, ''); }

function run(args, timeout) {
  const r = spawnSync('node', [INSTALL_SCRIPT, ...args, '--stale-source-ok'], { encoding: 'utf8', env: ENV, timeout });
  const stdout = strip(r.stdout);
  const stderr = strip(r.stderr);
  return { status: r.status, signal: r.signal, stdout, stderr, all: `${stdout}\n${stderr}` };
}

function srcSpec(role) {
  return fs.readFileSync(path.join(FRAMEWORK_ROOT, '.claude', 'agents', `${role}.md`), 'utf8');
}
function installedSpec(dir, role) {
  return fs.readFileSync(path.join(dir, '.claude', 'agents', `${role}.md`), 'utf8');
}
function writeGrants(dir, textOrObject) {
  const file = path.join(dir, ...GRANT_REL.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof textOrObject === 'string' ? textOrObject : JSON.stringify(textOrObject, null, 2) + '\n');
  return file;
}

/** The framework tools line plus the given entries, by plain string work (contract, not composer). */
function expectedSpec(role, entries) {
  const lines = srcSpec(role).split('\n');
  const i = lines.findIndex((l) => l.startsWith('tools:'));
  assert.ok(i > 0 && i < 12, `precondition: ${role}.md has a tools line in its frontmatter`);
  lines[i] = [lines[i], ...entries].join(' ');
  return lines.join('\n');
}

function hashTree(dir) {
  const h = crypto.createHash('sha256');
  (function walk(d) {
    for (const name of fs.readdirSync(d).sort()) {
      const full = path.join(d, name);
      const st = fs.lstatSync(full);
      h.update(`${path.relative(dir, full)}\0${st.isDirectory() ? 'D' : st.isSymbolicLink() ? 'L' : st.isFile() ? 'F' : 'O'}\0`);
      if (st.isDirectory()) walk(full);
      else if (st.isSymbolicLink()) h.update(fs.readlinkSync(full));
      else if (st.isFile()) h.update(fs.readFileSync(full));
      else h.update('special'); // a FIFO or device: never read it, a read can block
    }
  })(dir);
  return h.digest('hex');
}

function installedFixture(label) {
  const dir = fresh(label);
  const r = run([dir]);
  assert.strictEqual(r.status, 0, `precondition: fresh install exits 0\n${r.all}`);
  return dir;
}

function refusedLines(text) { return text.split('\n').filter((l) => /^refused\s/.test(l)); }
function removedLines(text) { return text.split('\n').filter((l) => /^\s*removed\s/.test(l)); }

try {
  // ---- (a) --update applies declared grants; idempotent ------------------------------
  test('(a) --update: tools line = framework line + entry for developer and qa, every other byte equals source, stdout names each grant, second --update is byte-identical', () => {
    const dir = installedFixture('a');
    writeGrants(dir, { developer: [PY], qa: [PY] });
    const r = run([dir, '--update']);
    assert.strictEqual(r.status, 0, r.all);
    for (const role of ['developer', 'qa']) {
      const got = installedSpec(dir, role);
      assert.strictEqual(got, expectedSpec(role, [PY]), `${role}.md must be framework text with the entry appended to the tools line`);
      assert.strictEqual(got.replace(` ${PY}\n`, '\n'), srcSpec(role), `${role}.md: removing the entry must give the source byte for byte`);
      assert.ok(r.stdout.split('\n').some((l) => l.includes('grant') && l.includes(role + ':') && l.includes(PY)), `stdout names the ${role} grant\n${r.stdout}`);
    }
    // a role with no declared grant is a byte-exact copy
    assert.strictEqual(installedSpec(dir, 'ux'), srcSpec('ux'));
    const before = { d: installedSpec(dir, 'developer'), q: installedSpec(dir, 'qa') };
    const again = run([dir, '--update']);
    assert.strictEqual(again.status, 0, again.all);
    assert.strictEqual(installedSpec(dir, 'developer'), before.d, 'second --update: developer.md byte-identical');
    assert.strictEqual(installedSpec(dir, 'qa'), before.q, 'second --update: qa.md byte-identical');
    assert.strictEqual(removedLines(again.stdout).length, 0, 'second --update removes nothing');
  });

  // ---- (b) fresh install --------------------------------------------------------------
  test('(b) fresh install into a project holding the grant file gives the same result; a default run never modifies an existing spec', () => {
    const dir = fresh('b');
    writeGrants(dir, { developer: [PY], qa: [PY] });
    const existing = path.join(dir, '.claude', 'agents', 'ux.md');
    fs.mkdirSync(path.dirname(existing), { recursive: true });
    fs.writeFileSync(existing, 'ADOPTER-EDITED ux spec\n');
    // an already-present developer spec must not be touched by a default run either
    fs.writeFileSync(path.join(dir, '.claude', 'agents', 'architect.md'), 'ADOPTER-EDITED architect spec\n');
    const r = run([dir]);
    assert.strictEqual(r.status, 0, r.all);
    assert.strictEqual(installedSpec(dir, 'developer'), expectedSpec('developer', [PY]));
    assert.strictEqual(installedSpec(dir, 'qa'), expectedSpec('qa', [PY]));
    assert.strictEqual(fs.readFileSync(existing, 'utf8'), 'ADOPTER-EDITED ux spec\n', 'existing ux.md untouched');
    assert.strictEqual(installedSpec(dir, 'architect'), 'ADOPTER-EDITED architect spec\n', 'existing architect.md untouched');
    for (const role of ['developer', 'qa']) {
      assert.ok(r.stdout.split('\n').some((l) => l.includes('grant') && l.includes(role + ':') && l.includes(PY)), `stdout names the ${role} grant`);
    }
    // grant declared for a spec that already exists: a default run does not apply it
    const dir2 = fresh('b2');
    writeGrants(dir2, { developer: [PY] });
    fs.mkdirSync(path.join(dir2, '.claude', 'agents'), { recursive: true });
    const pre = srcSpec('developer');
    fs.writeFileSync(path.join(dir2, '.claude', 'agents', 'developer.md'), pre);
    const r2 = run([dir2]);
    assert.strictEqual(r2.status, 0, r2.all);
    assert.strictEqual(installedSpec(dir2, 'developer'), pre, 'default run leaves an existing spec byte-identical');
    assert.ok(!r2.stdout.split('\n').some((l) => l.includes('grant') && l.includes('developer:')), 'no grant line for a spec the run did not write');
  });

  // ---- (c) removal line ---------------------------------------------------------------
  test('(c) a hand-added entry with no grant file is overwritten, named once with the file, the entry and the grant file path, exit 0; nothing removed prints no line; a declared entry prints none', () => {
    const dir = installedFixture('c');
    const hand = 'Bash(rm -rf build)';
    const devPath = path.join(dir, '.claude', 'agents', 'developer.md');
    fs.writeFileSync(devPath, expectedSpec('developer', [hand]));
    const r = run([dir, '--update']);
    assert.strictEqual(r.status, 0, r.all);
    assert.strictEqual(installedSpec(dir, 'developer'), srcSpec('developer'), 'overwritten as today');
    const lines = removedLines(r.stdout);
    assert.strictEqual(lines.length, 1, `exactly one removal line\n${r.stdout}`);
    assert.ok(lines[0].includes('.claude/agents/developer.md'), 'names the file');
    assert.ok(lines[0].includes(hand), 'names the removed entry');
    assert.ok(lines[0].includes(GRANT_REL), 'names the grant file path');
    // nothing removed: no such line
    const clean = run([dir, '--update']);
    assert.strictEqual(removedLines(clean.stdout).length, 0, 'nothing removed -> no removal line');
    // declared: no removal line, entry kept
    writeGrants(dir, { developer: [hand] });
    fs.writeFileSync(devPath, expectedSpec('developer', [hand]));
    const kept = run([dir, '--update']);
    assert.strictEqual(kept.status, 0, kept.all);
    assert.strictEqual(removedLines(kept.stdout).length, 0, 'a declared entry produces no removal line');
    assert.strictEqual(installedSpec(dir, 'developer'), expectedSpec('developer', [hand]));
    // two undeclared entries -> both named
    fs.writeFileSync(path.join(dir, '.claude', 'agents', 'qa.md'), expectedSpec('qa', ['Bash(one *)', 'Bash(two *)']));
    const two = run([dir, '--update']);
    const l2 = removedLines(two.stdout);
    assert.strictEqual(l2.length, 2);
    assert.ok(l2.some((l) => l.includes('Bash(one *)')) && l2.some((l) => l.includes('Bash(two *)')));
  });

  // ---- (d) refusals --------------------------------------------------------------------
  const REFUSALS = [
    { name: 'invalid JSON', file: '{not json', expect: [{ reason: 'invalid JSON' }] },
    { name: 'top level array', file: '[]', expect: [{ reason: 'top level is not a JSON object' }] },
    { name: 'top level string', file: '"x"', expect: [{ reason: 'top level is not a JSON object' }] },
    { name: 'top level null', file: 'null', expect: [{ reason: 'top level is not a JSON object' }] },
    { name: 'value is a string', file: { developer: 'Bash(x)' }, expect: [{ role: 'developer', reason: 'not an array of strings' }] },
    { name: 'array holds a number', file: { developer: [1] }, expect: [{ role: 'developer', reason: 'not an array of strings' }] },
    { name: 'value is an object', file: { qa: { a: 1 } }, expect: [{ role: 'qa', reason: 'not an array of strings' }] },
    { name: 'unknown role', file: { nosuchrole: ['Bash(x)'] }, expect: [{ role: 'nosuchrole', reason: 'not the name of a shipped agent spec' }] },
    { name: 'project- prefixed role', file: { 'project-example': ['Bash(x)'] }, expect: [{ role: 'project-example', reason: 'not the name of a shipped agent spec' }] },
    { name: 'path-shaped role', file: { '../developer': ['Bash(x)'] }, expect: [{ role: '../developer', reason: 'not the name of a shipped agent spec' }] },
    { name: 'role with extension', file: { 'developer.md': ['Bash(x)'] }, expect: [{ role: 'developer.md', reason: 'not the name of a shipped agent spec' }] },
    { name: 'prototype key', file: '{"__proto__":["Bash(x)"]}', expect: [{ role: '__proto__', reason: 'not the name of a shipped agent spec' }] },
    { name: 'line break in entry', file: { developer: ['Bash(a\nb)'] }, expect: [{ role: 'developer', entry: 'Bash(a\nb)', reason: 'line break' }] },
    { name: 'unicode line separator in entry', file: { developer: ['Bash(a\u2028b)'] }, expect: [{ role: 'developer', entry: 'Bash(a\u2028b)', reason: 'line break' }] },
    { name: 'nested parentheses', file: { developer: ['Bash(a(b))'] }, expect: [{ role: 'developer', entry: 'Bash(a(b))', reason: 'nested parentheses' }] },
    { name: 'unbalanced open', file: { developer: ['Bash(a'] }, expect: [{ role: 'developer', entry: 'Bash(a', reason: 'unbalanced parentheses' }] },
    { name: 'unbalanced close', file: { developer: ['Bash(a))'] }, expect: [{ role: 'developer', entry: 'Bash(a))', reason: 'unbalanced parentheses' }] },
    { name: 'whitespace before parentheses', file: { developer: ['Bash (a)'] }, expect: [{ role: 'developer', entry: 'Bash (a)', reason: 'whitespace outside' }] },
    { name: 'two tools in one entry', file: { developer: ['Read Write'] }, expect: [{ role: 'developer', entry: 'Read Write', reason: 'whitespace outside' }] },
    { name: 'deny-tools: Edit for qa', file: { qa: ['Edit'] }, expect: [{ role: 'qa', entry: 'Edit', reason: 'deny-tools' }] },
    { name: 'deny-tools: Edit with argument for qa', file: { qa: ['Edit(src/*)'] }, expect: [{ role: 'qa', entry: 'Edit(src/*)', reason: 'deny-tools' }] },
    { name: 'deny-tools: a Bash grant for ux', file: { ux: [PY] }, expect: [{ role: 'ux', entry: PY, reason: 'deny-tools' }] },
    { name: 'deny-tools: Agent for developer', file: { developer: ['Agent'] }, expect: [{ role: 'developer', entry: 'Agent', reason: 'deny-tools' }] },
    {
      name: 'several problems give one line each',
      file: { developer: ['Bash(a(b))', PY, 'Agent'], nosuchrole: [], qa: 'x' },
      expect: [
        { role: 'developer', entry: 'Bash(a(b))', reason: 'nested parentheses' },
        { role: 'developer', entry: 'Agent', reason: 'deny-tools' },
        { role: 'nosuchrole', reason: 'not the name of a shipped agent spec' },
        { role: 'qa', reason: 'not an array of strings' },
      ],
    },
  ];

  function assertRefusal(lines, expected, label) {
    assert.strictEqual(lines.length, expected.length, `${label}: one refused line per problem (got ${lines.length})\n${lines.join('\n')}`);
    for (const e of expected) {
      const hit = lines.find((l) => l.includes(e.reason)
        && (e.role === undefined || l.includes(`role ${JSON.stringify(e.role)}`))
        && (e.entry === undefined || l.includes(`entry ${JSON.stringify(e.entry).replace(/\u2028/g, '\\u2028')}`)));
      assert.ok(hit, `${label}: a line naming ${JSON.stringify(e)}\n${lines.join('\n')}`);
      assert.ok(!hit.includes('\u2028'), `${label}: the line carries no raw line separator`);
    }
  }

  test('(d) every invalid grant file is refused before any write: exit 1, byte-identical tree, one line per problem naming role, entry and reason (--update, fresh install and --check)', () => {
    const base = installedFixture('d-base');
    fs.writeFileSync(path.join(base, '.claude', 'rules', 'scripts.md'), 'TAMPERED so that --update would have work\n');
    for (const c of REFUSALS) {
      const dir = fresh('d');
      fs.cpSync(base, dir, { recursive: true });
      writeGrants(dir, c.file);
      const before = hashTree(dir);
      const u = run([dir, '--update']);
      assert.strictEqual(u.status, 1, `${c.name}: --update exits 1\n${u.all}`);
      assert.strictEqual(hashTree(dir), before, `${c.name}: --update leaves the tree byte-identical`);
      assertRefusal(refusedLines(u.all), c.expect, `${c.name} (--update)`);
      const k = run([dir, '--check']);
      assert.strictEqual(k.status, 1, `${c.name}: --check exits 1\n${k.all}`);
      assert.strictEqual(hashTree(dir), before, `${c.name}: --check writes nothing`);
      assert.deepStrictEqual(refusedLines(k.all), refusedLines(u.all), `${c.name}: --check prints the same lines as --update`);
      // fresh install into a project that holds only the grant file
      const only = fresh('d-fresh');
      writeGrants(only, c.file);
      const beforeOnly = hashTree(only);
      const f = run([only]);
      assert.strictEqual(f.status, 1, `${c.name}: fresh install exits 1\n${f.all}`);
      assert.strictEqual(hashTree(only), beforeOnly, `${c.name}: fresh install writes nothing`);
      assert.deepStrictEqual(refusedLines(f.all), refusedLines(u.all), `${c.name}: fresh install prints the same lines`);
    }
  });

  // ---- (e) injection ------------------------------------------------------------------
  test('(e) an entry carrying a line break and a hooks key never reaches a spec file', () => {
    const hooksKey = 'hoo' + 'ks:'; // built at runtime: no contiguous literal in this file
    const entry = `Bash(x)\n${hooksKey}\n  PreToolUse: []`;
    const dir = installedFixture('e');
    writeGrants(dir, { developer: [entry], qa: [PY] });
    const before = hashTree(dir);
    const r = run([dir, '--update']);
    assert.strictEqual(r.status, 1, r.all);
    assert.strictEqual(hashTree(dir), before, 'nothing written, qa grant included');
    assert.strictEqual(refusedLines(r.all).length, 1);
    // the composer itself refuses too (defence in depth: a caller that skipped the reader)
    assert.throws(() => lib.composeAgentSpecContent(srcSpec('developer'), [entry]), /refusing to write tool entry/);
    assert.throws(() => lib.composeAgentSpecContent(srcSpec('qa'), ['Edit']), /deny-tools/);
    // and after a valid run no spec file anywhere carries a hooks key line
    const ok = installedFixture('e-ok');
    writeGrants(ok, { developer: [PY] });
    assert.strictEqual(run([ok, '--update']).status, 0);
    for (const n of fs.readdirSync(path.join(ok, '.claude', 'agents'))) {
      const text = fs.readFileSync(path.join(ok, '.claude', 'agents', n), 'utf8');
      assert.ok(!text.split('\n').some((l) => l.startsWith(hooksKey)), `${n} has no hooks key`);
    }
  });

  // ---- (f) grant file untouched ---------------------------------------------------------
  test('(f) the grant file is byte-identical after install and after --update; isInstallerManagedPath is false for its path', () => {
    const odd = '{ "developer" : [ "Bash(python3 *)" ] ,\r\n "qa":["Bash(python3 *)"]}'; // CRLF, no final newline
    const dir = fresh('f');
    const file = writeGrants(dir, odd);
    assert.strictEqual(run([dir]).status, 0);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), odd, 'identical after install');
    assert.strictEqual(run([dir, '--update']).status, 0);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), odd, 'identical after --update');
    assert.strictEqual(lib.isInstallerManagedPath(GRANT_REL), false);
    assert.strictEqual(lib.isInstallerManagedPath(`./${GRANT_REL}`), false);
    assert.strictEqual(lib.PROJECT_AGENT_TOOLS_REL, GRANT_REL);
  });

  // ---- (g) no grant file ---------------------------------------------------------------
  test('(g) with no grant file every installed spec is byte-identical to its source after --update, spaces inside parentheses included', () => {
    const dir = installedFixture('g');
    fs.writeFileSync(path.join(dir, '.claude', 'agents', 'developer.md'), 'stale\n');
    const r = run([dir, '--update']);
    assert.strictEqual(r.status, 0, r.all);
    const names = fs.readdirSync(path.join(FRAMEWORK_ROOT, '.claude', 'agents')).filter((n) => n.endsWith('.md'));
    assert.ok(names.length >= 10, 'precondition: the framework ships its specs');
    for (const n of names) {
      assert.ok(fs.readFileSync(path.join(dir, '.claude', 'agents', n)).equals(fs.readFileSync(path.join(FRAMEWORK_ROOT, '.claude', 'agents', n))), `${n} byte-identical`);
    }
    assert.ok(installedSpec(dir, 'developer').includes('Bash(git commit -m *)'), 'a shipped entry with spaces inside parentheses survives');
    assert.ok(!r.stdout.split('\n').some((l) => /^\s*grant\s/.test(l)), 'no grant line without a grant file');
  });

  // ---- (h) --check-sync -----------------------------------------------------------------
  function checkSync(dir, extraEnv, timeout) {
    const r = spawnSync('node', [CHECK_SYNC_SCRIPT], {
      encoding: 'utf8',
      timeout,
      env: { ...process.env, MAVERICKS_HOME: FRAMEWORK_ROOT, MAVERICKS_PROJECT_ROOT: FRAMEWORK_ROOT, MAVERICKS_PROJECTS: dir, ...(extraEnv || {}) },
    });
    return { status: r.status, signal: r.signal, out: strip(r.stdout) + '\n' + strip(r.stderr) };
  }

  test('(h) --check-sync: declared grants are no drift, any other difference is "content differs", a missing declared grant names --update', () => {
    // installed spec built by hand (not by the composer): framework line + entry
    const dir = installedFixture('h');
    writeGrants(dir, { developer: [PY], qa: [PY] });
    for (const role of ['developer', 'qa']) {
      fs.writeFileSync(path.join(dir, '.claude', 'agents', `${role}.md`), expectedSpec(role, [PY]));
    }
    const ok = checkSync(dir);
    assert.ok(/— all in sync/.test(ok.out) && !/drifted/.test(ok.out), `no drift for a spec differing only by its declared grants\n${ok.out}`);

    // any other difference still reports content differs
    fs.writeFileSync(path.join(dir, '.claude', 'agents', 'developer.md'), expectedSpec('developer', [PY]) + 'one extra line\n');
    const body = checkSync(dir);
    assert.ok(/developer\.md[^\n]*content differs/.test(body.out), `body difference -> content differs\n${body.out}`);

    // an undeclared extra entry on the tools line is a difference too
    fs.writeFileSync(path.join(dir, '.claude', 'agents', 'developer.md'), expectedSpec('developer', [PY, 'Bash(undeclared *)']));
    const extra = checkSync(dir);
    assert.ok(/developer\.md[^\n]*content differs/.test(extra.out), `undeclared entry -> content differs\n${extra.out}`);

    // declared grant missing from the installed spec: reason names --update
    fs.writeFileSync(path.join(dir, '.claude', 'agents', 'developer.md'), srcSpec('developer'));
    const miss = checkSync(dir);
    const line = miss.out.split('\n').find((l) => l.includes('developer.md'));
    assert.ok(line && line.includes('declared grant missing') && line.includes(PY) && line.includes('--update'), `missing grant names --update\n${miss.out}`);
    assert.ok(!/qa\.md/.test(miss.out), 'qa.md (grant present) is not reported');

    // with no grant file a framework-identical project is in sync and a changed spec still differs
    const plain = installedFixture('h-plain');
    assert.ok(/— all in sync/.test(checkSync(plain).out));
    fs.writeFileSync(path.join(plain, '.claude', 'agents', 'qa.md'), srcSpec('qa') + 'x\n');
    assert.ok(/qa\.md[^\n]*content differs/.test(checkSync(plain).out));

    // an invalid grant file is reported with the installer's line
    const bad = installedFixture('h-bad');
    writeGrants(bad, { qa: ['Edit'] });
    const badOut = checkSync(bad);
    assert.ok(/drifted/.test(badOut.out) && badOut.out.includes(GRANT_REL) && badOut.out.includes('deny-tools'), badOut.out);

    // the installer and --check-sync share ONE composing function
    const syncSrc = fs.readFileSync(CHECK_SYNC_SCRIPT, 'utf8');
    const installSrc = fs.readFileSync(INSTALL_SCRIPT, 'utf8');
    assert.ok(/composeAgentSpecContent/.test(syncSrc) && /composeAgentSpecContent/.test(installSrc));
    assert.ok(!/function composeAgentSpecContent/.test(syncSrc + installSrc), 'the composer is defined once, in the lib');
  });

  // ---- (i) no duplicate -----------------------------------------------------------------
  test('(i) a declared entry already on the framework line is not duplicated, nor is an entry declared twice', () => {
    const dir = installedFixture('i');
    writeGrants(dir, { developer: ['Bash(node *)', PY, PY], qa: ['Bash(node *)'] });
    const r = run([dir, '--update']);
    assert.strictEqual(r.status, 0, r.all);
    assert.strictEqual(installedSpec(dir, 'developer'), expectedSpec('developer', [PY]));
    assert.strictEqual(installedSpec(dir, 'qa'), srcSpec('qa'), 'nothing to append -> byte-exact copy');
    assert.ok(!r.stdout.split('\n').some((l) => /^\s*grant\s/.test(l) && l.includes('Bash(node *)')), 'an entry already present is not reported as applied');
  });

  // ---- (j) self-install, --check ---------------------------------------------------------
  test('(j) self-install prints its skipped line and reads no grant file; --check writes nothing', () => {
    const root = fresh('j-fw');
    const scriptsDir = path.join(root, 'scripts');
    fs.mkdirSync(scriptsDir, { recursive: true });
    for (const f of ['mavp-install.js', 'mavp-version.js', 'mavp-operator-lib.js']) {
      fs.copyFileSync(path.join(__dirname, f), path.join(scriptsDir, f));
    }
    fs.mkdirSync(path.join(root, '.claude', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude', 'agents', 'developer.md'), '---\nname: developer\ntools: Read\ndeny-tools: Agent\n---\nbody\n');
    const invalid = '{ this grant file would be refused if it were read';
    writeGrants(root, invalid);
    const specBefore = fs.readFileSync(path.join(root, '.claude', 'agents', 'developer.md'), 'utf8');
    const r = spawnSync('node', [path.join(scriptsDir, 'mavp-install.js'), root, '--update', '--stale-source-ok'], { encoding: 'utf8', env: ENV });
    const out = strip(r.stdout) + strip(r.stderr);
    assert.strictEqual(r.status, 0, out);
    assert.ok(/skipped\s+\.claude\/\{agents,skills,rules\} \(self-install/.test(out), `skipped line as today\n${out}`);
    assert.strictEqual(refusedLines(out).length, 0, 'no grant file read on self-install');
    assert.strictEqual(fs.readFileSync(path.join(root, ...GRANT_REL.split('/')), 'utf8'), invalid);
    assert.strictEqual(fs.readFileSync(path.join(root, '.claude', 'agents', 'developer.md'), 'utf8'), specBefore);

    // --check on a bootstrapped project with a valid file: today's output, exit 0, no write
    const dir = installedFixture('j-check');
    writeGrants(dir, { developer: [PY] });
    const before = hashTree(dir);
    const c = run([dir, '--check']);
    assert.strictEqual(c.status, 0, c.all);
    assert.ok(c.stdout.includes('Project already bootstrapped'), c.stdout);
    assert.strictEqual(refusedLines(c.all).length, 0);
    assert.strictEqual(hashTree(dir), before, '--check writes nothing');
    // --check on a project that is not bootstrapped: today's exit 1 and line, still no write
    const empty = fresh('j-empty');
    writeGrants(empty, { developer: [PY] });
    const beforeEmpty = hashTree(empty);
    const e = run([empty, '--check']);
    assert.strictEqual(e.status, 1);
    assert.ok(e.stdout.includes('Project not fully bootstrapped'), e.stdout);
    assert.strictEqual(hashTree(empty), beforeEmpty);
  });

  // ==== T-950: other names of a denied tool, unsafe characters, a non-regular grant file ====
  // Expected values come from the task contract: which shipped role denies which tool is read
  // from the shipped deny-tools lines by plain line work, never from the table under test.
  let base950 = null;
  function copyOfInstalled(label) {
    if (base950 === null) base950 = installedFixture('t950-base');
    const dir = fresh(label);
    fs.cpSync(base950, dir, { recursive: true });
    return dir;
  }
  function onlyLine(text, label) {
    const lines = refusedLines(text);
    assert.strictEqual(lines.length, 1, `${label}: exactly one refused line\n${text}`);
    return lines[0];
  }

  // ---- (a) aliases of a denied tool -----------------------------------------------------
  const ALIAS_REFUSALS = [
    { role: 'developer', entry: 'Task', stands: 'Agent' },
    { role: 'developer', entry: 'Task(developer)', stands: 'Agent' },
    { role: 'developer', entry: 'task', stands: 'Agent' },
    { role: 'qa', entry: 'NotebookEdit', stands: 'Edit' },
    { role: 'qa', entry: 'MultiEdit', stands: 'Edit' },
    { role: 'ui-designer', entry: 'NotebookEdit', stands: 'Edit' },
  ];

  test('T-950 (a) another name of a denied tool is refused before any write: exit 1, byte-identical tree, one line naming role, entry and the denied tool it stands for', () => {
    const dir = copyOfInstalled('t950-a');
    for (const c of ALIAS_REFUSALS) {
      // contract precondition: the shipped role really denies the tool the entry stands for
      const denyLine = srcSpec(c.role).split('\n').find((l) => l.startsWith('deny-tools:'));
      assert.ok(denyLine && denyLine.split(/\s+/).includes(c.stands), `precondition: ${c.role} denies ${c.stands}`);
      writeGrants(dir, { [c.role]: [c.entry] });
      const before = hashTree(dir);
      const r = run([dir, '--update']);
      assert.strictEqual(r.status, 1, `${c.role} ${c.entry}: exit 1\n${r.all}`);
      assert.strictEqual(hashTree(dir), before, `${c.role} ${c.entry}: tree byte-identical`);
      const line = onlyLine(r.all, `${c.role} ${c.entry}`);
      assert.ok(line.includes(`role ${JSON.stringify(c.role)}`), `names the role\n${line}`);
      assert.ok(line.includes(`entry ${JSON.stringify(c.entry)}`), `names the entry\n${line}`);
      assert.ok(line.includes(`stands for ${c.stands}`) && line.includes('deny-tools'), `names the denied tool it stands for\n${line}`);
      // the same grant file through the reader and the composer, directly
      const read = lib.readProjectAgentToolGrants(dir, FRAMEWORK_ROOT);
      assert.strictEqual(read.problems.length, 1);
      assert.strictEqual(read.grants.size, 0, 'a refused file applies nothing');
      let composed;
      assert.throws(() => { composed = lib.composeAgentSpecContent(srcSpec(c.role), [c.entry]); }, /stands for/);
      assert.strictEqual(composed, undefined, 'the composer returned no content');
    }
  });

  test('T-950 (a) still accepted: developer NotebookEdit, ui-designer Write (not duplicated), qa python3 Bash grant', () => {
    const dir = copyOfInstalled('t950-a-ok');
    writeGrants(dir, { developer: ['NotebookEdit'], 'ui-designer': ['Write'], qa: [PY] });
    const r = run([dir, '--update']);
    assert.strictEqual(r.status, 0, r.all);
    assert.strictEqual(installedSpec(dir, 'developer'), expectedSpec('developer', ['NotebookEdit']));
    assert.strictEqual(installedSpec(dir, 'qa'), expectedSpec('qa', [PY]));
    assert.strictEqual(installedSpec(dir, 'ui-designer'), srcSpec('ui-designer'), 'Write is already on the line: nothing is appended');
    const tools = installedSpec(dir, 'ui-designer').split('\n').find((l) => l.startsWith('tools:')).split(/\s+/);
    assert.strictEqual(tools.filter((t) => t === 'Write').length, 1, 'Write appears once');
    assert.ok(!r.stdout.split('\n').some((l) => /^\s*grant\s/.test(l) && l.includes('ui-designer:')), 'no grant line for the duplicate');
  });

  // ---- (b) composer called directly -------------------------------------------------------
  test('T-950 (b) the composer called directly with Task on the developer source throws and returns no content; lower-case and argument forms too', () => {
    let content;
    assert.throws(() => { content = lib.composeAgentSpecContent(srcSpec('developer'), ['Task']); }, /refusing to write tool entry "Task": tool Task stands for Agent/);
    assert.strictEqual(content, undefined);
    assert.throws(() => lib.composeAgentSpecContent(srcSpec('developer'), ['Bash(a)', 'task(x)']), /stands for Agent/);
    assert.throws(() => lib.composeAgentSpecContent(srcSpec('qa'), ['MultiEdit']), /stands for Edit/);
    // the other direction of the table: a spec that denies Task refuses Agent
    const denyTask = '---\nname: x\ntools: Read\ndeny-tools: Task\n---\n';
    assert.throws(() => lib.composeAgentSpecContent(denyTask, ['Agent']), /stands for Task/);
    // write-only denial refuses the edit family as well; Edit denial does not refuse Write
    const denyWrite = '---\nname: x\ntools: Read\ndeny-tools: Write\n---\n';
    assert.throws(() => lib.composeAgentSpecContent(denyWrite, ['NotebookEdit']), /stands for Write/);
    const denyEdit = '---\nname: x\ntools: Read\ndeny-tools: Edit\n---\n';
    assert.strictEqual(lib.composeAgentSpecContent(denyEdit, ['Write']).applied[0], 'Write', 'Write is refused only by its own name');
    assert.strictEqual(lib.composeAgentSpecContent(srcSpec('developer'), ['NotebookEdit']).applied[0], 'NotebookEdit');
  });

  // ---- (c) outside the bound -----------------------------------------------------------------
  test('T-950 (c) qa with an unrestricted Bash grant and qa with an mcp__ entry are accepted, and the comment above the grant functions states the bound', () => {
    const mcp = 'mcp__' + 'sample__lookup';
    const dir = copyOfInstalled('t950-c');
    writeGrants(dir, { qa: ['Bash', mcp] });
    const r = run([dir, '--update']);
    assert.strictEqual(r.status, 0, r.all);
    assert.strictEqual(installedSpec(dir, 'qa'), expectedSpec('qa', ['Bash', mcp]));
    assert.strictEqual(lib.composeAgentSpecContent(srcSpec('qa'), ['Bash']).applied[0], 'Bash');
    assert.strictEqual(lib.composeAgentSpecContent(srcSpec('qa'), [mcp]).applied[0], mcp);
    // the declared bound sits in the comment block directly above the grant functions
    const src = fs.readFileSync(path.join(__dirname, 'mavp-operator-lib.js'), 'utf8');
    const start = src.indexOf('Security properties, all enforced HERE');
    const end = src.indexOf("const PROJECT_AGENT_TOOLS_REL = ");
    assert.ok(start > 0 && end > start, 'precondition: the security-properties comment is found');
    const comment = src.slice(start, end).replace(/\n \*\s*/g, ' ').replace(/\s+/g, ' ');
    assert.ok(/covers a denied tool's own name and the table's other names only/.test(comment), 'states what the bound covers');
    assert.ok(/does NOT cover a Bash grant on a role that holds Bash/.test(comment), 'states a Bash grant on a role that holds Bash is outside the bound');
    assert.ok(/does NOT cover mcp__ entries/.test(comment), 'states mcp__ entries are outside the bound');
  });

  // ---- (d) C1 and bidi characters ------------------------------------------------------------------
  const UNSAFE_POINTS = [];
  for (let cp = 0x80; cp <= 0x9f; cp += 1) UNSAFE_POINTS.push(cp);
  for (let cp = 0x202a; cp <= 0x202e; cp += 1) UNSAFE_POINTS.push(cp);
  for (let cp = 0x2066; cp <= 0x2069; cp += 1) UNSAFE_POINTS.push(cp);
  const UNSAFE_RAW = /[\u0080-\u009f\u202a-\u202e\u2066-\u2069]/;
  const esc = (cp) => `\\u${cp.toString(16).padStart(4, '0')}`;

  test('T-950 (d) every C1 and bidi code point, at any position in an entry, is refused with the control-character reason and printed only as a backslash-u escape', () => {
    const dir = fresh('t950-d');
    for (const cp of UNSAFE_POINTS) {
      const c = String.fromCodePoint(cp);
      const positions = [`${c}Bash(x)`, `Bash(a${c}b)`, `Bash(${c}x)`, `Bash(x${c})`, `Bash(x)${c}`, `Ba${c}sh`];
      for (const entry of positions) {
        writeGrants(dir, { developer: [entry] });
        const read = lib.readProjectAgentToolGrants(dir, FRAMEWORK_ROOT);
        assert.strictEqual(read.problems.length, 1, `U+${cp.toString(16)} in ${JSON.stringify(entry)}: refused`);
        assert.ok(read.problems[0].reason.includes('control character'), `U+${cp.toString(16)}: control-character reason, got ${read.problems[0].reason}`);
        const line = lib.formatGrantProblemLine(read.problems[0]);
        assert.ok(!UNSAFE_RAW.test(line), `U+${cp.toString(16)}: the report line holds no raw code point`);
        assert.ok(line.includes(esc(cp)), `U+${cp.toString(16)}: the report line holds its escape ${esc(cp)}`);
        assert.throws(() => lib.composeAgentSpecContent(srcSpec('developer'), [entry]), (err) => !UNSAFE_RAW.test(err.message) && err.message.includes(esc(cp)));
      }
    }
  });

  test('T-950 (d) through the installer: an entry, a role key and a hand-added installed entry carrying such a code point print no raw code point', () => {
    for (const cp of [0x80, 0x85, 0x9b, 0x9f, 0x202a, 0x202e, 0x2066, 0x2069]) {
      const c = String.fromCodePoint(cp);
      const dir = copyOfInstalled('t950-d-cli');
      writeGrants(dir, { developer: [`Bash(a${c}b)`], [`qa${c}`]: [PY] });
      const before = hashTree(dir);
      const r = run([dir, '--update']);
      assert.strictEqual(r.status, 1, r.all);
      assert.strictEqual(hashTree(dir), before);
      assert.strictEqual(refusedLines(r.all).length, 2, r.all);
      assert.ok(!UNSAFE_RAW.test(r.all), `U+${cp.toString(16)}: no raw code point in the output`);
      assert.ok(r.all.includes(esc(cp)), `U+${cp.toString(16)}: escaped form present`);
      assert.ok(refusedLines(r.all).some((l) => l.includes('control character')));
      assert.ok(refusedLines(r.all).some((l) => l.includes('not the name of a shipped agent spec')));
      // a hand-added entry on an installed spec's tools line, reported in a removed line
      const dir2 = copyOfInstalled('t950-d-removed');
      fs.writeFileSync(path.join(dir2, '.claude', 'agents', 'developer.md'), expectedSpec('developer', [`Bash(a${c}b)`]));
      const u = run([dir2, '--update']);
      assert.strictEqual(u.status, 0, u.all);
      const rem = removedLines(u.stdout);
      assert.strictEqual(rem.length, 1, u.stdout);
      assert.ok(!UNSAFE_RAW.test(u.all), `U+${cp.toString(16)}: removed line holds no raw code point`);
      assert.ok(rem[0].includes(esc(cp)), `removed line carries the escape\n${rem[0]}`);
    }
  });

  // ---- (e) a grant path that is not a regular file --------------------------------------------------
  const NOT_REGULAR = 'not a regular file';
  const SKIP = '[' + 'SKIP' + ']';

  test('T-950 (e) a symbolic link at the grant path is refused by --update and --check-sync: exit 1, fixed reason, target content never printed, tree byte-identical', () => {
    const marker = 'zq' + 'Marker' + 'Content' + String(process.pid);
    const outside = fresh('t950-e-target');
    const target = path.join(outside, 'target.txt');
    fs.writeFileSync(target, marker);
    const dir = copyOfInstalled('t950-e');
    const file = path.join(dir, ...GRANT_REL.split('/'));
    try { fs.symlinkSync(target, file); } catch (err) { console.log(`${SKIP} symlink unavailable (${err.code})`); return; }
    const before = hashTree(dir);
    const u = run([dir, '--update']);
    assert.strictEqual(u.status, 1, u.all);
    assert.ok(onlyLine(u.all, 'update').includes(NOT_REGULAR), u.all);
    assert.ok(!u.all.includes(marker), 'the target content is not in the output');
    assert.strictEqual(hashTree(dir), before, 'tree byte-identical');
    const s = checkSync(dir);
    assert.strictEqual(s.status, 1, s.out);
    assert.ok(s.out.includes(NOT_REGULAR), s.out);
    assert.ok(!s.out.includes(marker), 'check-sync does not print the target content');
    assert.strictEqual(hashTree(dir), before, 'check-sync writes nothing');
  });

  test('T-950 (e) a FIFO at the grant path returns inside the spawn timeout with exit 1 and the same fixed reason (--update and --check-sync)', () => {
    const dir = copyOfInstalled('t950-e-fifo');
    const file = path.join(dir, ...GRANT_REL.split('/'));
    const mk = spawnSync('mkfifo', [file], { encoding: 'utf8' });
    if (mk.error || mk.status !== 0) { console.log(`${SKIP} mkfifo unavailable`); return; }
    const before = hashTree(dir);
    const u = run([dir, '--update'], 20000);
    assert.strictEqual(u.signal, null, 'did not hang until the spawn timeout');
    assert.strictEqual(u.status, 1, u.all);
    assert.ok(onlyLine(u.all, 'fifo update').includes(NOT_REGULAR), u.all);
    assert.strictEqual(hashTree(dir), before);
    const s = checkSync(dir, {}, 20000);
    assert.strictEqual(s.signal, null, 'check-sync did not hang');
    assert.strictEqual(s.status, 1, s.out);
    assert.ok(s.out.includes(NOT_REGULAR), s.out);
    assert.strictEqual(hashTree(dir), before);
  });

  test('T-950 (e) a directory at the grant path gets the same fixed reason', () => {
    const dir = copyOfInstalled('t950-e-dir');
    fs.mkdirSync(path.join(dir, ...GRANT_REL.split('/')));
    const r = lib.readProjectAgentToolGrants(dir, FRAMEWORK_ROOT);
    assert.strictEqual(r.problems.length, 1);
    assert.ok(r.problems[0].reason.includes(NOT_REGULAR), r.problems[0].reason);
  });

  // ---- (f) the invalid-JSON line never echoes the file ---------------------------------------------------
  test('T-950 (f) the invalid-JSON line holds no six-character run of the file content and carries line and column when the parser reports them', () => {
    const marker = 'qv' + 'Zk8Wn' + 'Rt3Ypm';
    const cases = [marker, `{${marker}`, `{\n  ${marker}`, `{"developer": [${marker}]}`];
    for (const text of cases) {
      const dir = fresh('t950-f');
      writeGrants(dir, text);
      const r = lib.readProjectAgentToolGrants(dir, FRAMEWORK_ROOT);
      assert.strictEqual(r.problems.length, 1);
      const reason = r.problems[0].reason;
      assert.ok(reason.startsWith('invalid JSON'), reason);
      const line = lib.formatGrantProblemLine(r.problems[0]);
      for (let i = 0; i + 6 <= marker.length; i += 1) {
        assert.ok(!line.includes(marker.slice(i, i + 6)), `the line echoes ${marker.slice(i, i + 6)}\n${line}`);
      }
      // the runtime's own parser decides whether a line and column exist
      let parserMsg = '';
      try { JSON.parse(text); } catch (err) { parserMsg = err.message; }
      const m = /\(line (\d+) column (\d+)\)$/.exec(parserMsg);
      if (m) assert.ok(reason.includes(`line ${m[1]} column ${m[2]}`), `carries line ${m[1]} column ${m[2]}: ${reason}`);
      else assert.ok(!/line \d/.test(reason), `no position invented: ${reason}`);
    }
    // through the installer: same line, nothing written
    const dir = copyOfInstalled('t950-f-cli');
    writeGrants(dir, `{${marker}`);
    const before = hashTree(dir);
    const r = run([dir, '--update']);
    assert.strictEqual(r.status, 1, r.all);
    assert.ok(!r.all.includes(marker.slice(0, 6)) && !r.all.includes(marker.slice(-6)), r.all);
    assert.strictEqual(hashTree(dir), before);
  });

  // ==== T-951: shell and workflow names, printable ASCII only, an escaped report ====
  // Expected values come from the task contract (which shipped role denies which tool is read
  // from the shipped deny-tools lines by plain line work; the reasons and the escape forms are
  // spelled out here), never from running the code first. Every non-ASCII character is built
  // at runtime from its code point, so this file holds none of them as raw text.
  const hex4 = (n) => n.toString(16).padStart(4, '0');
  /** The report escape of one code point: one escape per UTF-16 code unit (an astral one gives two). */
  function escOf(cp) {
    const s = String.fromCodePoint(cp);
    let out = '';
    for (let i = 0; i < s.length; i += 1) out += `\\u${hex4(s.charCodeAt(i))}`;
    return out;
  }
  const PRINTABLE_ONLY = /^[\x20-\x7e]*$/;
  function denyNamesOf(role) {
    const line = srcSpec(role).split('\n').find((l) => l.startsWith('deny-tools:'));
    return line ? line.slice('deny-tools:'.length).trim().split(/\s+/) : [];
  }
  function toolNamesOf(role) {
    const line = srcSpec(role).split('\n').find((l) => l.startsWith('tools:'));
    return line.slice('tools:'.length).trim().split(/\s+/).map((t) => t.replace(/\(.*$/, ''));
  }

  // ---- (a) the shell family and the workflow names -----------------------------------------
  const FAMILY_REFUSALS = [
    { role: 'ux', entry: 'PowerShell', stands: 'Bash' },
    { role: 'ux', entry: 'Monitor', stands: 'Bash' },
    { role: 'ux', entry: 'powershell(x)', stands: 'Bash' },
    { role: 'ux', entry: 'REPL', stands: 'Bash' },
    { role: 'ux', entry: 'Eval', stands: 'Bash' },
    { role: 'marketer', entry: 'PowerShell', stands: 'Bash' },
    { role: 'marketer', entry: 'Monitor', stands: 'Bash' },
    { role: 'developer', entry: 'Workflow', stands: 'Agent' },
    { role: 'developer', entry: 'RunWorkflow', stands: 'Agent' },
    { role: 'qa', entry: 'Workflow', stands: 'Agent' },
    { role: 'ux', entry: 'Workflow', stands: 'Agent' },
  ];

  test('T-951 (a) PowerShell, Monitor, REPL and Eval on a role that denies Bash, Workflow and RunWorkflow on a role that denies Agent: refused before any write, exit 1, byte-identical tree, one line naming role, entry and the denied tool; the reader refuses too', () => {
    const dir = copyOfInstalled('t951-a');
    for (const c of FAMILY_REFUSALS) {
      assert.ok(denyNamesOf(c.role).includes(c.stands), `precondition: ${c.role} denies ${c.stands}`);
      writeGrants(dir, { [c.role]: [c.entry] });
      const before = hashTree(dir);
      const r = run([dir, '--update']);
      assert.strictEqual(r.status, 1, `${c.role} ${c.entry}: exit 1\n${r.all}`);
      assert.strictEqual(hashTree(dir), before, `${c.role} ${c.entry}: tree byte-identical`);
      const line = onlyLine(r.all, `${c.role} ${c.entry}`);
      assert.ok(line.includes(`role ${JSON.stringify(c.role)}`), `names the role\n${line}`);
      assert.ok(line.includes(`entry ${JSON.stringify(c.entry)}`), `names the entry\n${line}`);
      assert.ok(line.includes(`stands for ${c.stands}`) && line.includes('deny-tools'), `names the denied tool it stands for\n${line}`);
      const read = lib.readProjectAgentToolGrants(dir, FRAMEWORK_ROOT);
      assert.strictEqual(read.problems.length, 1, `${c.role} ${c.entry}: one reader problem`);
      assert.strictEqual(read.grants.size, 0, 'a refused file applies nothing');
    }
  });

  test('T-951 (a) the composer called directly with each of those entries throws and returns no content', () => {
    for (const c of FAMILY_REFUSALS) {
      assert.ok(denyNamesOf(c.role).includes(c.stands), `precondition: ${c.role} denies ${c.stands}`);
      let composed;
      assert.throws(() => { composed = lib.composeAgentSpecContent(srcSpec(c.role), [c.entry]); }, new RegExp(`stands for ${c.stands}`), `${c.role} ${c.entry}: the composer throws`);
      assert.strictEqual(composed, undefined, `${c.role} ${c.entry}: the composer returned no content`);
    }
  });

  // ---- (b) still accepted ----------------------------------------------------------------------
  test('T-951 (b) still accepted and pinned: analyst Workflow (its deny line names neither Agent nor Bash), developer Monitor and PowerShell (developer holds Bash)', () => {
    const analystDeny = denyNamesOf('analyst');
    assert.ok(!analystDeny.includes('Agent') && !analystDeny.includes('Bash') && !analystDeny.includes('Task'), 'precondition: analyst denies neither Agent nor Bash');
    assert.ok(toolNamesOf('developer').includes('Bash') && !denyNamesOf('developer').includes('Bash'), 'precondition: developer holds Bash and does not deny it');
    const dir = copyOfInstalled('t951-b');
    writeGrants(dir, { analyst: ['Workflow'], developer: ['Monitor', 'PowerShell'] });
    const r = run([dir, '--update']);
    assert.strictEqual(r.status, 0, r.all);
    assert.strictEqual(installedSpec(dir, 'analyst'), expectedSpec('analyst', ['Workflow']));
    assert.strictEqual(installedSpec(dir, 'developer'), expectedSpec('developer', ['Monitor', 'PowerShell']));
    assert.strictEqual(lib.composeAgentSpecContent(srcSpec('analyst'), ['Workflow']).applied[0], 'Workflow');
    assert.deepStrictEqual(lib.composeAgentSpecContent(srcSpec('developer'), ['Monitor', 'PowerShell']).applied, ['Monitor', 'PowerShell']);
  });

  // ---- (c) a comma inside parentheses is accepted -----------------------------------------------------
  test('T-951 (c) no comma refusal: a Bash entry whose argument holds a comma and spaces is one entry (removedToolEntries: nothing when declared, exactly the whole entry when not); analyst Agent(developer, qa) and developer Read(a, Agent, b) are accepted', () => {
    const comma = 'Bash(echo one, two  three)';
    const dir = copyOfInstalled('t951-c');
    writeGrants(dir, { developer: [comma, 'Read(a, Agent, b)'], analyst: ['Agent(developer, qa)'] });
    const r = run([dir, '--update']);
    assert.strictEqual(r.status, 0, r.all);
    assert.strictEqual(installedSpec(dir, 'developer'), expectedSpec('developer', [comma, 'Read(a, Agent, b)']), 'applied as whole entries');
    assert.strictEqual(installedSpec(dir, 'analyst'), expectedSpec('analyst', ['Agent(developer, qa)']));
    assert.strictEqual(refusedLines(r.all).length, 0);
    // the comma entry is ONE token for the removal helper
    const composed = lib.composeAgentSpecContent(srcSpec('developer'), [comma]);
    assert.deepStrictEqual(composed.applied, [comma]);
    assert.deepStrictEqual(lib.removedToolEntries(composed.content, srcSpec('developer'), [comma]), [], 'declared: nothing is removed');
    assert.deepStrictEqual(lib.removedToolEntries(composed.content, srcSpec('developer'), []), [comma], 'undeclared: exactly the one whole entry is removed');
    // undeclared on an installed spec, through the installer: one removal line naming the whole entry
    const dir2 = copyOfInstalled('t951-c-removed');
    fs.writeFileSync(path.join(dir2, '.claude', 'agents', 'developer.md'), composed.content);
    const u = run([dir2, '--update']);
    assert.strictEqual(u.status, 0, u.all);
    const rem = removedLines(u.stdout);
    assert.strictEqual(rem.length, 1, u.stdout);
    assert.ok(rem[0].includes(JSON.stringify(comma)), `names the whole entry\n${rem[0]}`);
  });

  // ---- (d) printable ASCII only ------------------------------------------------------------------------
  const NON_ASCII_REASON = 'entry contains a character outside printable ASCII';
  const NON_ASCII_POINTS = [0x00a0, 0x0430, 0x061c, 0x200b, 0x200d, 0x200e, 0x200f, 0x2060, 0xfe0f, 0xfeff, 0xe0041];

  test('T-951 (d) a code unit outside U+0020 to U+007E is refused at every position with one fixed reason, by the reader and the composer', () => {
    const dir = fresh('t951-d');
    for (const cp of NON_ASCII_POINTS) {
      const c = String.fromCodePoint(cp);
      for (const entry of [`${c}Bash(x)`, `Ba${c}sh`, `Bash(a${c}b)`, `Bash(${c}x)`, `Bash(x${c})`, `Bash(x)${c}`]) {
        writeGrants(dir, { developer: [entry] });
        const read = lib.readProjectAgentToolGrants(dir, FRAMEWORK_ROOT);
        assert.strictEqual(read.problems.length, 1, `U+${cp.toString(16)} in ${JSON.stringify(entry)}: refused`);
        assert.strictEqual(read.problems[0].reason, NON_ASCII_REASON, `U+${cp.toString(16)}: the fixed reason, got ${read.problems[0].reason}`);
        assert.throws(() => lib.composeAgentSpecContent(srcSpec('developer'), [entry]), (err) => err.message.endsWith(`: ${NON_ASCII_REASON}`));
      }
    }
  });

  test('T-951 (d) the line-break and control-character reasons are unchanged and win over the new one; printable ASCII with spaces inside parentheses is accepted', () => {
    const lineBreak = `Bash(a${String.fromCodePoint(0x2028)}b${String.fromCodePoint(0x430)})`;
    assert.strictEqual(lib.validateToolEntry(lineBreak, []), 'entry contains a line break');
    const control = `Bash(a${String.fromCodePoint(0x85)}b${String.fromCodePoint(0x430)})`;
    assert.strictEqual(lib.validateToolEntry(control, []), 'entry contains a control character');
    assert.strictEqual(lib.validateToolEntry('Bash(a b ~ ! )', []), null, 'space, tilde and bang are printable ASCII');
  });

  // ---- (e) the report escaper -----------------------------------------------------------------------------
  test('T-951 (e) quoteForReport output holds only U+0020 to U+007E for every code unit; every non-ASCII one is its backslash-u escape, an astral character its two surrogate escapes', () => {
    for (let u = 0; u <= 0xffff; u += 1) {
      const q = lib.quoteForReport(String.fromCharCode(u), true);
      assert.ok(PRINTABLE_ONLY.test(q), `code unit ${u.toString(16)} printed non-printable text`);
      if (u >= 0x7f && !(u >= 0xd800 && u <= 0xdfff)) assert.strictEqual(q, `"\\u${hex4(u)}"`, `code unit ${u.toString(16)}`);
    }
    for (const cp of NON_ASCII_POINTS) {
      assert.strictEqual(lib.quoteForReport(`a${String.fromCodePoint(cp)}b`, true), `"a${escOf(cp)}b"`, `U+${cp.toString(16)}`);
    }
    assert.strictEqual(lib.quoteForReport(String.fromCodePoint(0xe0041), true), '"\\udb40\\udc41"', 'astral: two surrogate escapes');
    // a clip that lands between the two halves of an astral character still prints printable text only
    const clipped = lib.quoteForReport('x'.repeat(116) + String.fromCodePoint(0xe0041) + 'tail');
    assert.ok(PRINTABLE_ONLY.test(clipped), clipped);
  });

  test('T-951 (e) formatGrantProblemLine and the composer error message hold only printable ASCII and carry the escape', () => {
    for (const cp of NON_ASCII_POINTS) {
      const c = String.fromCodePoint(cp);
      const line = lib.formatGrantProblemLine({ role: `qa${c}`, entry: `Bash(a${c}b)`, reason: NON_ASCII_REASON });
      assert.ok(PRINTABLE_ONLY.test(line), `U+${cp.toString(16)}: line is printable ASCII\n${line}`);
      assert.strictEqual(line.split(escOf(cp)).length - 1, 2, `U+${cp.toString(16)}: the escape appears for the role and for the entry\n${line}`);
      assert.throws(() => lib.composeAgentSpecContent(srcSpec('developer'), [`Bash(a${c}b)`]), (err) => PRINTABLE_ONLY.test(err.message) && err.message.includes(escOf(cp)));
    }
  });

  test('T-951 (e) through the installer: an entry, a role key and a hand-added installed entry print only printable ASCII on every refused and removed line, with the expected escape', () => {
    for (const cp of [0x00a0, 0x0430, 0x061c, 0x200b, 0xfeff, 0xe0041]) {
      const c = String.fromCodePoint(cp);
      const dir = copyOfInstalled('t951-e-cli');
      writeGrants(dir, { developer: [`Bash(a${c}b)`], [`qa${c}`]: [PY] });
      const before = hashTree(dir);
      const r = run([dir, '--update']);
      assert.strictEqual(r.status, 1, r.all);
      assert.strictEqual(hashTree(dir), before);
      const refused = refusedLines(r.all);
      assert.strictEqual(refused.length, 2, r.all);
      for (const l of refused) {
        assert.ok(PRINTABLE_ONLY.test(l), `U+${cp.toString(16)}: refused line is printable ASCII\n${l}`);
        assert.ok(l.includes(escOf(cp)), `U+${cp.toString(16)}: refused line carries ${escOf(cp)}\n${l}`);
      }
      assert.ok(refused.some((l) => l.includes(NON_ASCII_REASON)) && refused.some((l) => l.includes('not the name of a shipped agent spec')));
      const dir2 = copyOfInstalled('t951-e-removed');
      fs.writeFileSync(path.join(dir2, '.claude', 'agents', 'developer.md'), expectedSpec('developer', [`Bash(a${c}b)`]));
      const u = run([dir2, '--update']);
      assert.strictEqual(u.status, 0, u.all);
      const rem = removedLines(u.stdout);
      assert.strictEqual(rem.length, 1, u.stdout);
      assert.ok(PRINTABLE_ONLY.test(rem[0]), `U+${cp.toString(16)}: removed line is printable ASCII\n${rem[0]}`);
      assert.ok(rem[0].includes(escOf(cp)), `U+${cp.toString(16)}: removed line carries ${escOf(cp)}\n${rem[0]}`);
    }
  });

  // ---- (f) the grant line and the missing-grant line quote their entries --------------------------------------------
  test('T-951 (f) the installer grant line (--update and fresh install) and the --check-sync missing-grant line print the entry in the same quoted form as the refused and removed lines', () => {
    const quoted = JSON.stringify(PY);
    assert.strictEqual(lib.quoteForReport(PY, true), quoted, 'the quoted form is the JSON-quoted entry');
    const withQuote = 'Bash(echo "hi")';
    const dir = copyOfInstalled('t951-f');
    writeGrants(dir, { developer: [PY, withQuote] });
    const u = run([dir, '--update']);
    assert.strictEqual(u.status, 0, u.all);
    const grantLines = u.stdout.split('\n').filter((l) => /^\s*grant\s/.test(l) && l.includes('developer:'));
    assert.strictEqual(grantLines.length, 2, u.stdout);
    assert.ok(grantLines[0].includes(`developer: ${quoted} `), `update grant line quotes the entry\n${grantLines[0]}`);
    assert.ok(grantLines[1].includes(`developer: ${JSON.stringify(withQuote)} `), `the quote inside an entry is escaped\n${grantLines[1]}`);
    // a fresh install into a project holding only the grant file
    const only = fresh('t951-f-fresh');
    writeGrants(only, { developer: [PY] });
    const f = run([only]);
    assert.strictEqual(f.status, 0, f.all);
    assert.ok(f.stdout.split('\n').some((l) => /^\s*grant\s/.test(l) && l.includes(`developer: ${quoted} `)), `fresh install grant line quotes the entry\n${f.stdout}`);
    // --check-sync: a declared grant missing from the installed spec
    fs.writeFileSync(path.join(dir, '.claude', 'agents', 'developer.md'), srcSpec('developer'));
    writeGrants(dir, { developer: [PY] });
    const s = checkSync(dir);
    const line = s.out.split('\n').find((l) => l.includes('declared grant missing'));
    assert.ok(line && line.includes(`declared grant missing from installed spec: ${quoted} `) && line.includes('--update'), `missing-grant line quotes the entry\n${s.out}`);
  });

  // ---- (g) the security-properties comment ----------------------------------------------------------------------
  test('T-951 (g) the comment above the grant functions states the harness version and what was read, what is outside the bound, the parenthesised-argument assumption and printable ASCII', () => {
    const src = fs.readFileSync(path.join(__dirname, 'mavp-operator-lib.js'), 'utf8');
    const start = src.indexOf('Security properties, all enforced HERE');
    const end = src.indexOf('const PROJECT_AGENT_TOOLS_REL = ');
    assert.ok(start > 0 && end > start, 'precondition: the security-properties comment is found');
    const comment = src.slice(start, end).replace(/\n \*\s*/g, ' ').replace(/\s+/g, ' ');
    assert.ok(/drawn from the harness at version 2\.1\.337, by reading its built-in tool list, its alias map and its shell-tool group/.test(comment), 'states the harness version and what was read');
    assert.ok(/A scheduling or remote-trigger tool, a tool the harness adds later and any tool not in the table are also outside the bound/.test(comment), 'states what is outside the bound');
    assert.ok(/text inside an entry's parentheses is not searched for tool names, because the harness keeps a parenthesised argument whole when it splits a tools line, as read in that version/.test(comment), 'states the parenthesised-argument assumption');
    assert.ok(/An entry is printable ASCII only/.test(comment), 'states an entry is printable ASCII only');
  });

  // ---- (h) this file holds no raw invisible or text-direction code point -------------------------------------------
  test('T-951 (h) this test file holds no raw code point in U+0080-U+009F, U+061C, U+200B-U+200F, U+2028-U+202E, U+2060-U+206F or U+FEFF', () => {
    const text = fs.readFileSync(__filename, 'utf8');
    const found = [];
    for (const ch of text) {
      const c = ch.codePointAt(0);
      if ((c >= 0x80 && c <= 0x9f) || c === 0x61c || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2060 && c <= 0x206f) || c === 0xfeff) found.push(c.toString(16));
    }
    assert.deepStrictEqual(found, [], `raw code points in this file: ${found.join(',')}`);
  });

  if (failures.length > 0) {
    console.error(`FAIL: test-install-update-project-tool-grants (${failures.length} failing case(s))`);
    process.exitCode = 1;
  } else {
    console.log(`PASS: test-install-update-project-tool-grants (${cases} cases)`);
  }
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
