'use strict';
// Regression test: T-479 — RFC-2606/6761 reserved example domains must be
// allowed by mavp-publish-scan.js's Email address category, without
// weakening detection of real-looking / non-reserved emails or any other
// detection category.
//
// Exercises mavp-publish-scan.js as a subprocess (CLI) against small fixture
// trees, since main() runs unconditionally at module load and calls
// process.exit() directly.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCAN_SCRIPT = path.join(__dirname, 'mavp-publish-scan.js');

const tempDirs = [];
function mkTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
function cleanupTempDirs() {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
process.on('exit', cleanupTempDirs);

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function runScan(dir, extraArgs = []) {
  return spawnSync(process.execPath, [SCAN_SCRIPT, dir, ...extraArgs], { encoding: 'utf8' });
}

// ---------------------------------------------------------------------------
// Test (a)+(b)+(c): reserved-example-domain emails and the explicit
// EMAIL_ALLOWLIST entry are all allowed — a fixture tree containing ONLY
// these must scan clean (exit 0, zero findings).
// ---------------------------------------------------------------------------
{
  const dir = mkTempDir('mavp-scan-allowed-');
  writeFile(
    path.join(dir, 'fixture.js'),
    [
      "const a = 'test@example.com';",
      "const b = 'any@example.org';",
      "const c = 'x@example.net';",
      "const d = 'y@foo.invalid';",
      "const e = 'z@bar.test';",
      "const f = 'w@baz.example';",
      "const g = 'v@qux.localhost';",
      "const h = 'yahorpunko@gmail.com';", // (c) explicit allowlist entry preserved
      '',
    ].join('\n')
  );

  const result = runScan(dir);
  assert.strictEqual(
    result.status,
    0,
    `Test (a)-(c) FAIL: expected exit 0 for all-reserved/allowlisted emails, got ${result.status}:\n${result.stdout}\n${result.stderr}`
  );
  assert.ok(
    /zero findings/.test(result.stdout),
    `Test (a)-(c) FAIL: expected "zero findings" in stdout, got: ${result.stdout}`
  );
  console.log('Test (a)-(c) passed: example.com/.net/.org, .invalid/.test/.example/.localhost, and the explicit allowlist entry are all allowed');
}

// ---------------------------------------------------------------------------
// Test (d): a realistic NON-reserved email must still be flagged — this is
// the regression proof that the widening covers ONLY the reserved domains
// and did not weaken detection generally.
// ---------------------------------------------------------------------------
{
  // Runtime-constructed so no literal detectable email address appears in
  // this shipped file's text (the scanner matches file text statically).
  const nonReservedEmail = 'jane' + '@acme' + 'corp.com';
  const dir = mkTempDir('mavp-scan-flagged-');
  writeFile(path.join(dir, 'fixture.js'), "const contact = '" + nonReservedEmail + "';\n");

  const result = runScan(dir);
  assert.strictEqual(
    result.status,
    1,
    `Test (d) FAIL: expected exit 1 for non-reserved email ${nonReservedEmail}, got ${result.status}:\n${result.stdout}\n${result.stderr}`
  );
  assert.ok(
    /\[Email address\]/.test(result.stderr),
    `Test (d) FAIL: expected an "Email address" finding in stderr, got: ${result.stderr}`
  );
  console.log('Test (d) passed: realistic non-reserved email ' + nonReservedEmail + ' is still flagged (regression proof)');
}

// ---------------------------------------------------------------------------
// Test (e): other detection categories (token shapes, /Users/ paths, private
// repo names) are unaffected by the Email-address-only change.
// ---------------------------------------------------------------------------
{
  // Runtime-constructed so no literal detectable AWS-key or /Users/ path
  // string appears in this shipped file's text (the scanner matches file
  // text statically, not runtime values).
  const awsKeyShape = 'AKIA' + 'ABCDEFGHIJKLMNOP';
  const usersPath = '/Use' + 'rs/someone/project/secret.txt';
  const dir = mkTempDir('mavp-scan-other-categories-');
  writeFile(
    path.join(dir, 'fixture.js'),
    [
      "const key = '" + awsKeyShape + "';", // AWS access key shape
      "const p = '" + usersPath + "';", // absolute /Users/ path
      "const n = 'acme-web-service-internal';", // private repo name (runtime-supplied)
      '',
    ].join('\n')
  );

  const result = runScan(dir, ['--private-names', 'acme-']);
  assert.strictEqual(
    result.status,
    1,
    `Test (e) FAIL: expected exit 1 for other-category findings, got ${result.status}:\n${result.stdout}\n${result.stderr}`
  );
  assert.ok(/\[AWS access key\]/.test(result.stderr), 'Test (e) FAIL: expected AWS access key finding unaffected');
  assert.ok(/\[Absolute \/Users\/ path\]/.test(result.stderr), 'Test (e) FAIL: expected /Users/ path finding unaffected');
  assert.ok(/\[Private repo name\]/.test(result.stderr), 'Test (e) FAIL: expected private repo name finding unaffected');
  console.log('Test (e) passed: token-shape, absolute-path, and private-repo-name categories remain unaffected');
}

console.log('\nAll T-479 assertions passed.');

// ---------------------------------------------------------------------------
// T-1012: the scanner's own command line. Before this task it ignored an
// unknown token, took ANY next token as the names value, and exited 0 with a
// note when the names flag was present but empty — each of which switched the
// private-name category off without the operator noticing. All names below are
// neutral synthetic placeholders; every "no echo" check asserts that none of
// them appears in anything the scanner prints.
// ---------------------------------------------------------------------------
{
  const EN = '–';
  const NAME_ONE = 'zzT1012' + 'ScanOne';
  const NAME_TWO = 'zzT1012' + 'ScanTwo';
  const LIST = `${NAME_ONE},${NAME_TWO}`;
  const cleanDir = mkTempDir('mavp-scan-t1012-clean-');
  writeFile(path.join(cleanDir, 'fixture.txt'), 'nothing to see here\n');

  // MAVP_PRIVATE_NAMES removed from the child's environment unless a case sets it.
  function runScanNoEnv(extraArgs, extraEnv) {
    const env = { ...process.env, ...(extraEnv || {}) };
    if (!extraEnv || extraEnv.MAVP_PRIVATE_NAMES === undefined) delete env.MAVP_PRIVATE_NAMES;
    return spawnSync(process.execPath, [SCAN_SCRIPT, cleanDir, ...extraArgs], { encoding: 'utf8', env });
  }

  function assertRefused(label, args, fragments, extraEnv) {
    const result = runScanNoEnv(args, extraEnv);
    assert.notStrictEqual(result.status, 0, `Test T-1012 (${label}) FAIL: expected a non-zero exit for ${JSON.stringify(args)}, got 0:\n${result.stdout}\n${result.stderr}`);
    assert.ok(!/OK: scanned/.test(result.stdout), `Test T-1012 (${label}) FAIL: no scan may have run, got stdout: ${result.stdout}`);
    for (const f of fragments) {
      assert.ok(result.stderr.includes(f), `Test T-1012 (${label}) FAIL: expected stderr to contain ${JSON.stringify(f)}, got: ${result.stderr}`);
    }
    for (const n of [NAME_ONE, NAME_TWO]) {
      assert.ok(!result.stderr.includes(n) && !result.stdout.includes(n), `Test T-1012 (${label}) FAIL: the output must not contain ${n}, got: ${result.stderr}`);
    }
    return result;
  }

  // (1) repeated names flag, every pairing of the two forms
  assertRefused('rep-ss', ['--private-names', LIST, '--private-names', LIST], ['--private-names', 'repeated']);
  assertRefused('rep-ee', [`--private-names=${LIST}`, `--private-names=${LIST}`], ['--private-names', 'repeated']);
  assertRefused('rep-se', ['--private-names', LIST, `--private-names=${LIST}`], ['--private-names', 'repeated']);
  assertRefused('rep-es', [`--private-names=${LIST}`, '--private-names', LIST], ['--private-names', 'repeated']);

  // (2)+(6) a misspelt names flag, a second positional and a dash-led token
  // after the names flag each exit non-zero before any file is scanned
  assertRefused('misspelt-eq', [`--privat-names=${LIST}`], ['"--privat-names"']);
  assertRefused('misspelt-space', ['--privat-names', LIST], ['"--privat-names"']);
  assertRefused('second-positional', ['stray-second'], ['unrecognised extra argument']);
  assertRefused('dash-after-flag', ['--private-names', '--dry-run'], ['--private-names requires a value', '"--dry-run"']);
  assertRefused('en-dash-after-flag', ['--private-names', `${EN}${LIST}`], ['--private-names requires a value']);
  assertRefused('en-dash-token', [`${EN}${EN}verbose`], ['unrecognised argument']);

  // (6) the names flag present without a usable name
  assertRefused('empty-space', ['--private-names', ''], ['without a usable name']);
  assertRefused('empty-eq', ['--private-names='], ['without a usable name']);
  assertRefused('commas-only', ['--private-names', ',,'], ['without a usable name']);
  assertRefused('commas-only-eq', ['--private-names=, ,'], ['without a usable name']);
  assertRefused('final-token', ['--private-names'], ['without a usable name']);
  assertRefused('empty-despite-env', ['--private-names='], ['without a usable name'], { MAVP_PRIVATE_NAMES: LIST });
  // an empty equals-form value followed by a list as a separate token: no echo
  assertRefused('empty-eq-then-list', ['--private-names=', LIST], ['unrecognised extra argument']);
  assertRefused('empty-eq-then-one', ['--private-names=', NAME_ONE], ['unrecognised extra argument']);

  // (3) names entries, naming only the position
  const flagEntry = assertRefused('entry-flag', ['--private-names=--dry-run'], ['entry 1']);
  assert.ok(!flagEntry.stderr.includes('--dry-run'), `Test T-1012 (entry-flag) FAIL: the entry text must not be printed, got: ${flagEntry.stderr}`);
  assertRefused('entry-second', [`--private-names=${NAME_ONE},.hidden`], ['entry 2']);
  assertRefused('entry-space', ['--private-names', `${NAME_ONE},*x`], ['entry 2']);

  // (6) absent flag, unset variable: behaves as before (the case the two older test files rely on)
  const noNames = runScanNoEnv([]);
  assert.strictEqual(noNames.status, 0, `Test T-1012 FAIL: no flag and no variable must still scan clean, got ${noNames.status}:\n${noNames.stderr}`);
  assert.ok(/NOTE: private-repo-name detection disabled/.test(noNames.stderr), `Test T-1012 FAIL: the disabled note must stay, got: ${noNames.stderr}`);

  // (7) the success line states the category
  const withNames = runScanNoEnv(['--private-names', LIST]);
  assert.strictEqual(withNames.status, 0, `Test T-1012 FAIL: a clean tree with two names must scan clean, got ${withNames.status}:\n${withNames.stderr}`);
  assert.ok(/zero findings/.test(withNames.stdout), `Test T-1012 FAIL: the zero-findings wording must stay, got: ${withNames.stdout}`);
  assert.ok(/private-name category: on \(2 name\(s\)\)/.test(withNames.stdout), `Test T-1012 FAIL: expected the category stated as on with a count of 2, got: ${withNames.stdout}`);
  assert.ok(!withNames.stdout.includes(NAME_ONE) && !withNames.stdout.includes(NAME_TWO), `Test T-1012 FAIL: no name may be printed, got: ${withNames.stdout}`);
  assert.ok(/zero findings/.test(noNames.stdout) && /private-name category: off/.test(noNames.stdout), `Test T-1012 FAIL: with no names the category must read off, got: ${noNames.stdout}`);
  const viaEnv = runScanNoEnv([], { MAVP_PRIVATE_NAMES: LIST });
  assert.strictEqual(viaEnv.status, 0, 'Test T-1012 FAIL: the environment-variable fallback must keep working');
  assert.ok(/private-name category: on \(2 name\(s\)\)/.test(viaEnv.stdout), `Test T-1012 FAIL: the fallback names count too, got: ${viaEnv.stdout}`);

  console.log('Test T-1012 passed: the scanner refuses a repeated or misspelt names flag, a second positional, a dash-led token, an empty/commas-only/final-token names flag and a bad entry before any scan, echoes no name, still runs with the flag absent, and its success line states the private-name category and count');
}

console.log('\nAll T-1012 assertions passed.');

// ---------------------------------------------------------------------------
// T-1012 follow-up: (F1) the dash predicate must run in linear time on a long
// run of leading format characters, and (F2) the token-echo helper must not
// print a names list however its names are separated. The predicate probe runs
// in a child process with a timeout so a regression fails this test instead of
// hanging it.
// ---------------------------------------------------------------------------
{
  const probeSource =
    `const s = require(${JSON.stringify(SCAN_SCRIPT)});` +
    "const run = '\\ufeff'.repeat(200);" +
    'const t0 = Date.now();' +
    "const plain = s.isDashLed(run + 'x');" +
    "const dashed = s.isDashLed(run + '-');" +
    "const enDashed = s.isDashLed(run + '\\u2013x');" +
    "const soft = s.isDashLed('\\u200b\\u00adx');" +
    "const rendered = s.describeOffendingToken(run + '--flag');" +
    'console.log(JSON.stringify({ plain, dashed, enDashed, soft, rendered, ms: Date.now() - t0 }));';
  const probe = spawnSync(process.execPath, ['-e', probeSource], { encoding: 'utf8', timeout: 20000 });
  assert.strictEqual(probe.status, 0, `Test T-1012 F1 FAIL: the predicate probe did not finish within 20 s (status ${probe.status}, signal ${probe.signal})`);
  const measured = JSON.parse(probe.stdout);
  assert.strictEqual(measured.plain, false, 'Test T-1012 F1 FAIL: 200 U+FEFF then a letter is not dash-led');
  assert.strictEqual(measured.dashed, true, 'Test T-1012 F1 FAIL: 200 U+FEFF then a hyphen is dash-led');
  assert.strictEqual(measured.enDashed, true, 'Test T-1012 F1 FAIL: 200 U+FEFF then an en dash is dash-led');
  assert.strictEqual(measured.soft, true, 'Test T-1012 F1 FAIL: a zero-width space then the soft hyphen is dash-led');
  assert.strictEqual(measured.rendered, '"--flag"', `Test T-1012 F1 FAIL: the renderer looks through the same run, got ${measured.rendered}`);
  assert.ok(measured.ms < 2000, `Test T-1012 F1 FAIL: five predicate calls on a 200-character run took ${measured.ms} ms (linear time expected)`);

  const { describeOffendingToken, buildLockArgv } = require('./mavp-publish-scan.js');
  assert.ok(typeof buildLockArgv === 'function', 'Test T-1012 F2 FAIL: shared helpers are exported');
  const WITHHELD = /^\(text withheld/;
  const nameOne = 'zzT1012' + 'EchoOne';
  const nameTwo = 'zzT1012' + 'EchoTwo';
  // a dash-led token is cut at the first character that is not a letter, digit, underscore or dash
  const dashLedCases = [
    [`--privte-names:${nameOne}`, '"--privte-names"'],
    [`--privte-names=${nameOne},${nameTwo}`, '"--privte-names"'],
    [`--privte-names;${nameOne}`, '"--privte-names"'],
    [`--privte-names|${nameOne}`, '"--privte-names"'],
    [`--privte-names/${nameOne}`, '"--privte-names"'],
    [`--privte-names,${nameOne}`, '"--privte-names"'],
    [`--privte-names ${nameOne}`, '"--privte-names"'],
    ['--dry-run=true', '"--dry-run=true"'],
    ['--dry-run', '"--dry-run"'],
    ['–flag:x', '"–flag"'],
  ];
  for (const [input, expected] of dashLedCases) {
    assert.strictEqual(describeOffendingToken(input), expected, `Test T-1012 F2 FAIL: ${JSON.stringify(input)} should render as ${expected}, got ${describeOffendingToken(input)}`);
  }
  // any other token is withheld when it holds a character that is not a letter, digit, underscore or hyphen
  for (const sep of [',', ';', '|', ':', '/', ' ', '=', '\\', '+', '.']) {
    const shown = describeOffendingToken(`${nameOne}${sep}${nameTwo}`);
    assert.ok(WITHHELD.test(shown), `Test T-1012 F2 FAIL: a plain token joined with ${JSON.stringify(sep)} must be withheld, got ${shown}`);
  }
  // a token in the names-value slot is shown only when it is nothing but a flag name
  assert.strictEqual(describeOffendingToken('--dry-run', true), '"--dry-run"', 'Test T-1012 F2 FAIL: a bare flag in the value slot is shown');
  assert.ok(WITHHELD.test(describeOffendingToken(`\u2013${nameOne},${nameTwo}`, true)), 'Test T-1012 F2 FAIL: a dash-led list in the value slot is withheld');
  assert.ok(WITHHELD.test(describeOffendingToken(`-${nameOne};${nameTwo}`, true)), 'Test T-1012 F2 FAIL: a dash-led list joined by a semicolon in the value slot is withheld');
  assert.strictEqual(describeOffendingToken('stray-third'), '"stray-third"', 'Test T-1012 F2 FAIL: a lone word may be shown (the named residual)');
  assert.ok(describeOffendingToken('x'.repeat(100)).length <= 42, 'Test T-1012 F2 FAIL: still cut at 40 characters');

  // end to end through the scanner's own command line
  const joiners = [',', ';', '|', ':', '/'];
  for (const sep of joiners) {
    const list = `${nameOne}${sep}${nameTwo}`;
    for (const args of [[list], [`--privte-names${sep}${list}`], ['--private-names=', list]]) {
      const run = spawnSync(process.execPath, [SCAN_SCRIPT, cleanDirForF2(), ...args], { encoding: 'utf8' });
      assert.notStrictEqual(run.status, 0, `Test T-1012 F2 FAIL: expected a refusal for ${JSON.stringify(args)}`);
      assert.ok(!run.stderr.includes(nameOne) && !run.stderr.includes(nameTwo) && !run.stdout.includes(nameOne), `Test T-1012 F2 FAIL: ${JSON.stringify(args)} must not print a name, got: ${run.stderr}`);
    }
  }
  function cleanDirForF2() {
    const dir = mkTempDir('mavp-scan-t1012-f2-');
    writeFile(path.join(dir, 'fixture.txt'), 'nothing to see here\n');
    return dir;
  }
  console.log('Test T-1012 follow-up passed: the dash predicate is linear on a 200-character run of format characters, and an offending token is cut at the first character outside letters, digits, underscore and dashes (dash-led) or withheld (anything else with a separator), on the scanner command line too');
}

console.log('\nAll T-1012 follow-up assertions passed.');

// ---------------------------------------------------------------------------
// T-1038: a refused names entry is never printed, the refusal gives its
// position and states the true reason. 1: the scanner's own command line, for a
// dot-led entry and for an entry whose first character is a non-ASCII letter.
// 2: the pre-commit guard, run through its own entry point, whose fail-open
// warning carries the parser's message on every commit. Every fixture name is
// built at runtime, so no non-ASCII or name-like literal sits in this file.
// ---------------------------------------------------------------------------
{
  const nonAsciiOnly = String.fromCharCode(0x44f, 0x434, 0x440, 0x43e);
  const nonAsciiLed = nonAsciiOnly + ['ab', 'c'].join('');
  const goodName = ['zzT1038', 'Good'].join('');
  const dotLed = '.' + ['zzT1038', 'Dot'].join('');
  const cleanDir = mkTempDir('mavp-scan-t1038-clean-');
  writeFile(path.join(cleanDir, 'fixture.txt'), 'nothing to see here\n');

  function scanWithNames(value) {
    const env = { ...process.env };
    delete env.MAVP_PRIVATE_NAMES;
    return spawnSync(process.execPath, [SCAN_SCRIPT, cleanDir, '--private-names', value], { encoding: 'utf8', env });
  }
  function assertNoEcho(result, refused, label) {
    const all = result.stdout + result.stderr;
    for (const r of refused) {
      assert.ok(!all.includes(r), `Test T-1038 (${label}) FAIL: the refused entry must not be printed, got: ${all}`);
    }
  }

  // (4) a dot-led entry: parser accepts, the entry rule refuses by position
  const dot = scanWithNames(dotLed);
  assert.strictEqual(dot.status, 1, `Test T-1038 (dot-led) FAIL: expected exit 1, got ${dot.status}:\n${dot.stderr}`);
  assert.ok(dot.stderr.includes('entry 1'), `Test T-1038 (dot-led) FAIL: expected entry 1 named, got: ${dot.stderr}`);
  assert.ok(!/could never match|never match/.test(dot.stderr), `Test T-1038 (dot-led) FAIL: the false claim must be gone, got: ${dot.stderr}`);
  assert.ok(dot.stderr.includes('ASCII letter, digit or underscore'), `Test T-1038 (dot-led) FAIL: expected the true reason, got: ${dot.stderr}`);
  assertNoEcho(dot, [dotLed], 'dot-led');

  // (4) first character a non-ASCII letter, later ASCII letters: the same refusal
  const led = scanWithNames(`${goodName},${nonAsciiLed}`);
  assert.strictEqual(led.status, 1, `Test T-1038 (non-ASCII-led) FAIL: expected exit 1, got ${led.status}:\n${led.stderr}`);
  assert.ok(led.stderr.includes('entry 2'), `Test T-1038 (non-ASCII-led) FAIL: expected entry 2 named, got: ${led.stderr}`);
  assert.ok(!/could never match|never match/.test(led.stderr), `Test T-1038 (non-ASCII-led) FAIL: the false claim must be gone, got: ${led.stderr}`);
  assert.ok(led.stderr.includes('ASCII letter, digit or underscore'), `Test T-1038 (non-ASCII-led) FAIL: expected the true reason, got: ${led.stderr}`);
  assertNoEcho(led, [nonAsciiLed, nonAsciiOnly, goodName], 'non-ASCII-led');

  // (2) a list refused by the parser itself, through the scanner: positions, no echo
  const parsed = scanWithNames([goodName, nonAsciiOnly, '***'].join(','));
  assert.strictEqual(parsed.status, 1, `Test T-1038 (parser) FAIL: expected exit 1, got ${parsed.status}`);
  assert.ok(/positions 2 and 3\b/.test(parsed.stderr), `Test T-1038 (parser) FAIL: expected positions 2 and 3, got: ${parsed.stderr}`);
  assertNoEcho(parsed, [nonAsciiOnly, '***', goodName], 'parser');

  // (5) the guard through its own entry point, in a fixture repository
  const guardRoot = mkTempDir('mavp-guard-t1038-');
  fs.mkdirSync(path.join(guardRoot, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(guardRoot, '.mavp'), { recursive: true });
  for (const f of ['mavp-private-names-guard.js', 'mavp-publish-scan.js']) {
    fs.copyFileSync(path.join(__dirname, f), path.join(guardRoot, 'scripts', f));
  }
  writeFile(path.join(guardRoot, 'scripts', 'publish-manifest.json'), JSON.stringify({ ship: ['README.md'], exclude: {} }));
  writeFile(path.join(guardRoot, 'README.md'), 'hello\n');
  const git = (args) => spawnSync('git', args, { cwd: guardRoot, encoding: 'utf8' });
  assert.strictEqual(git(['init', '-q', '-b', 'main']).status, 0, 'Test T-1038 (guard) FAIL: fixture git init');
  assert.strictEqual(git(['add', 'README.md']).status, 0, 'Test T-1038 (guard) FAIL: fixture git add');
  writeFile(path.join(guardRoot, '.mavp', 'private-names'), `${goodName},${nonAsciiOnly}\n`);
  const guardEnv = { ...process.env };
  delete guardEnv.MAVP_PRIVATE_NAMES;
  const guard = spawnSync(process.execPath, [path.join(guardRoot, 'scripts', 'mavp-private-names-guard.js')], {
    cwd: guardRoot,
    encoding: 'utf8',
    env: guardEnv,
  });
  assert.strictEqual(guard.status, 0, `Test T-1038 (guard) FAIL: the guard must still fail open (exit 0), got ${guard.status}:\n${guard.stderr}`);
  assert.ok(/failing open/.test(guard.stderr), `Test T-1038 (guard) FAIL: the fail-open warning must still print, got: ${guard.stderr}`);
  assert.ok(/position 2\b/.test(guard.stderr), `Test T-1038 (guard) FAIL: expected the position in the warning, got: ${guard.stderr}`);
  assertNoEcho(guard, [nonAsciiOnly, goodName], 'guard');

  console.log('Test T-1038 passed: the scanner refuses a dot-led and a non-ASCII-led entry by position with the true reason, the parser refusal reports positions 2 and 3, and the guard run through its own entry point still fails open without printing the entry');
}

console.log('\nAll T-1038 assertions passed.');
