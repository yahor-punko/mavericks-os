'use strict';
// Regression test: T-1008 - the opt-in turn-budget notice hook
// (scripts/mavp-turn-notice-hook.js).
//
// Every behavioural case feeds payload fixtures on stdin of the real script, run as
// a child process the way the installed hook runs it, against a fixture project
// whose role specs decide who is notified. Expected values below are written from
// the contract (docs/AGENT_SPEC.md - "Turn-budget notice" and the T-1008 acceptance
// criteria), not read back from the script's output.
//
//   1. notice text, first-notice turn, and per-turn repetition (cap 70 and cap 20)
//   2. a second SubagentStart for the same agent_id restarts the count
//   3. silence and no file written for every non-notified shape
//   4. interleaved agents keep independent counts
//   5. unsafe ids are ignored; nothing outside the agents dir and the state dir is
//      touched; payload strings never reach the output
//   6. one log line per first notice; the log path is git-ignored in this repository
//   7. the project root comes from argv, never from payload cwd (worktree case)
//   8. scratchpad_dir that is missing, relative, un-normalised, a file, or foreign
//      is a silent no-op; symlinks in the state path are never followed
//   9. malformed stdin and unknown events exit 0 silently
//  10. the first-notice rule equals the table in docs/AGENT_SPEC.md
//  11. (T-1014) the log directory gets the state directory's real-directory check:
//      a linked .mavp is never followed, a real one is appended to, an absent one
//      is created non-recursively with mode 0700
//  12. (T-1014) the stdin deadline: a stdin that never closes, or a writer still
//      writing after the deadline, ends the call with exit 0, no output and no state
//      change within three seconds; a payload that ends in time is handled in full,
//      a 2 MB one included, and the process does not linger after a normal call
//  13. (T-1032) the log append never blocks and never writes to a non-regular file:
//      a named pipe at the log path with no reader costs no wait and loses no notice,
//      one with a reader attached receives zero bytes, and a regular file gets the
//      line in exactly the documented format
//
// Plain node, no npm deps.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const HOOK = path.join(__dirname, 'mavp-turn-notice-hook.js');
const hook = require(HOOK);

const PREFIX = 'Turn budget notice:';
const TAIL = 'Stop starting new work. Commit any edits you have made, then write your final report now: name what you did not finish or verify, and end with the completion token.';
const noticeText = (turn, cap, left) => `${PREFIX} turn ${turn} of ${cap}, ${left} left. ${TAIL}`;

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    console.error(`  FAIL  ${name}`);
    console.error(e && e.stack ? e.stack : e);
    process.exitCode = 1;
  }
}

function tmp(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function spec(maxTurns, withPrefix) {
  return `---\nname: x\nmodel: sonnet\nmaxTurns: ${maxTurns}\n---\n\nBody.\n` + (withPrefix ? `\n## Turn-budget notice\n\nA line beginning \`${PREFIX}\` outranks the brief.\n` : '');
}

function makeProject() {
  const root = tmp('mavp-tn-proj-');
  const agents = path.join(root, '.claude', 'agents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, 'qa.md'), spec(70, true));
  fs.writeFileSync(path.join(agents, 'ui-designer.md'), spec(20, true));
  fs.writeFileSync(path.join(agents, 'noprefix.md'), spec(70, false));
  fs.writeFileSync(path.join(agents, 'nocap.md'), `---\nname: x\n---\n\n${PREFIX}\n`);
  fs.writeFileSync(path.join(agents, 'strcap.md'), `---\nname: x\nmaxTurns: "70"\n---\n\n${PREFIX}\n`);
  fs.writeFileSync(path.join(agents, 'bodycap.md'), `---\nname: x\n---\n\nmaxTurns: 70\n${PREFIX}\n`);
  return root;
}

function listTree(dir) {
  const out = [];
  (function walk(d) {
    for (const n of fs.readdirSync(d).sort()) {
      const p = path.join(d, n);
      const st = fs.lstatSync(p);
      out.push(path.relative(dir, p) + (st.isFile() ? ':' + fs.readFileSync(p, 'utf8') : st.isSymbolicLink() ? '->' + fs.readlinkSync(p) : '/'));
      if (st.isDirectory()) walk(p);
    }
  })(dir);
  return out;
}

function run(root, payload, opts = {}) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const args = opts.noRootArg ? [HOOK] : [HOOK, root];
  const t0 = Date.now();
  const r = spawnSync('node', args, { input, encoding: 'utf8', cwd: opts.cwd || root, timeout: opts.timeout });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, signal: r.signal, error: r.error, elapsed: Date.now() - t0 };
}

function ev(name, agentId, agentType, scratch, extra) {
  return Object.assign({
    hook_event_name: name,
    session_id: 's1',
    cwd: '/nonexistent-payload-cwd',
    scratchpad_dir: scratch,
    agent_id: agentId,
    agent_type: agentType,
  }, name === 'PostToolBatch' ? { tool_calls: [] } : {}, extra || {});
}

// In-process twin of run() for setup loops and input sweeps (a child process costs
// ~60 ms); the cases that assert on stdout framing and exit codes use run().
function quick(root, payload) {
  const out = hook.handlePayload(payload, root, new Date());
  return { status: 0, stdout: out || '', stderr: '' };
}

const stateFile = (scratch, id) => path.join(scratch, 'mavp-turn-notice', id + '.json');
const readState = (scratch, id) => JSON.parse(fs.readFileSync(stateFile(scratch, id), 'utf8'));
const logPath = (root) => path.join(root, '.mavp', 'turn-notices.log');

function expectSilent(r, label) {
  assert.strictEqual(r.status, 0, `${label}: exit code`);
  assert.strictEqual(r.stdout, '', `${label}: stdout`);
}

test('cap 70: first 58 batches silent, 59th and 60th print the exact notice', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  expectSilent(run(root, ev('SubagentStart', 'a1', 'qa', scratch)), 'start');
  for (let i = 1; i <= 58; i++) expectSilent(run(root, ev('PostToolBatch', 'a1', 'qa', scratch)), `batch ${i}`);
  const r59 = run(root, ev('PostToolBatch', 'a1', 'qa', scratch));
  assert.strictEqual(r59.status, 0);
  assert.deepStrictEqual(JSON.parse(r59.stdout), {
    hookSpecificOutput: { hookEventName: 'PostToolBatch', additionalContext: noticeText(59, 70, 11) },
  });
  assert.strictEqual(
    JSON.parse(r59.stdout).hookSpecificOutput.additionalContext,
    'Turn budget notice: turn 59 of 70, 11 left. Stop starting new work. Commit any edits you have made, then write your final report now: name what you did not finish or verify, and end with the completion token.'
  );
  const r60 = run(root, ev('PostToolBatch', 'a1', 'qa', scratch));
  assert.strictEqual(JSON.parse(r60.stdout).hookSpecificOutput.additionalContext, noticeText(60, 70, 10));
  assert.strictEqual(readState(scratch, 'a1').count, 60);
});

test('resume: a second SubagentStart for the same agent_id restarts the count at 1', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  run(root, ev('SubagentStart', 'a1', 'qa', scratch));
  for (let i = 1; i <= 60; i++) quick(root, ev('PostToolBatch', 'a1', 'qa', scratch));
  assert.strictEqual(readState(scratch, 'a1').count, 60);
  expectSilent(run(root, ev('SubagentStart', 'a1', 'qa', scratch)), 'resume start');
  assert.strictEqual(readState(scratch, 'a1').count, 0);
  expectSilent(run(root, ev('PostToolBatch', 'a1', 'qa', scratch)), 'first batch after resume');
  assert.strictEqual(readState(scratch, 'a1').count, 1);
});

test('cap 20: first notice at turn 16 with 4 left, silent before', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  run(root, ev('SubagentStart', 'u1', 'ui-designer', scratch));
  for (let i = 1; i <= 15; i++) expectSilent(run(root, ev('PostToolBatch', 'u1', 'ui-designer', scratch)), `batch ${i}`);
  const r16 = run(root, ev('PostToolBatch', 'u1', 'ui-designer', scratch));
  assert.strictEqual(JSON.parse(r16.stdout).hookSpecificOutput.additionalContext, noticeText(16, 20, 4));
});

test('silent with no file written: Main Agent, empty/unknown type, bad specs, no start, malformed', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  const before = listTree(root);
  const cases = [
    ['main agent (no agent_id)', ev('SubagentStart', undefined, undefined, scratch)],
    ['main agent batch', ev('PostToolBatch', undefined, undefined, scratch)],
    ['empty agent_type start', ev('SubagentStart', 'h1', '', scratch)],
    ['empty agent_type batch', ev('PostToolBatch', 'h1', '', scratch)],
    ['unknown agent_type start', ev('SubagentStart', 'h2', 'Explore', scratch)],
    ['unknown agent_type batch', ev('PostToolBatch', 'h2', 'Explore', scratch)],
    ['spec without maxTurns', ev('SubagentStart', 'h3', 'nocap', scratch)],
    ['spec with string maxTurns', ev('SubagentStart', 'h4', 'strcap', scratch)],
    ['maxTurns only in the body', ev('SubagentStart', 'h5', 'bodycap', scratch)],
    ['spec without the prefix', ev('SubagentStart', 'h6', 'noprefix', scratch)],
    ['batch with no prior start', ev('PostToolBatch', 'h7', 'qa', scratch)],
  ];
  for (const [label, payload] of cases) { expectSilent(run(root, payload), label); expectSilent(quick(root, payload), label + ' (in-process)'); }
  for (const bad of ['', 'not json', '[]', 'null', '"x"', '123', '{"hook_event_name":'])
    expectSilent(run(root, bad), `malformed ${JSON.stringify(bad)}`);
  // a batch for a role whose spec has no prefix, after a start that was refused
  expectSilent(run(root, ev('PostToolBatch', 'h6', 'noprefix', scratch)), 'noprefix batch');
  assert.deepStrictEqual(listTree(scratch), [], 'scratch dir untouched');
  assert.deepStrictEqual(listTree(root), before, 'project tree untouched (no log either)');
});

test('removing the prefix from a spec switches the role off even mid-run', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  run(root, ev('SubagentStart', 'a1', 'qa', scratch));
  for (let i = 1; i <= 58; i++) quick(root, ev('PostToolBatch', 'a1', 'qa', scratch));
  fs.writeFileSync(path.join(root, '.claude', 'agents', 'qa.md'), spec(70, false));
  expectSilent(run(root, ev('PostToolBatch', 'a1', 'qa', scratch)), 'batch 59 without prefix');
  assert.strictEqual(readState(scratch, 'a1').count, 58, 'count not advanced for a switched-off role');
});

test('two agents with interleaved events keep independent counts', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  run(root, ev('SubagentStart', 'a1', 'qa', scratch));
  run(root, ev('SubagentStart', 'u1', 'ui-designer', scratch));
  let lastU = null;
  for (let i = 1; i <= 16; i++) {
    quick(root, ev('PostToolBatch', 'a1', 'qa', scratch));
    lastU = quick(root, ev('PostToolBatch', 'u1', 'ui-designer', scratch));
  }
  assert.strictEqual(readState(scratch, 'a1').count, 16);
  assert.strictEqual(readState(scratch, 'u1').count, 16);
  assert.strictEqual(JSON.parse(lastU.stdout).hookSpecificOutput.additionalContext, noticeText(16, 20, 4));
  // qa at 16 of 70 stays silent even though ui-designer is already notified
  expectSilent(run(root, ev('PostToolBatch', 'a1', 'qa', scratch)), 'qa turn 17');
  run(root, ev('SubagentStart', 'u1', 'ui-designer', scratch)); // restarting one agent does not touch the other
  assert.strictEqual(readState(scratch, 'u1').count, 0);
  assert.strictEqual(readState(scratch, 'a1').count, 17);
});

test('unsafe agent_id / agent_type are ignored; no file outside the agents dir and state dir', () => {
  const root = makeProject();
  const parent = tmp('mavp-tn-parent-');
  const scratch = path.join(parent, 'scratch');
  fs.mkdirSync(scratch);
  // canaries a traversal would read or overwrite
  fs.writeFileSync(path.join(parent, 'escape.json'), '{"count":58}\n');
  fs.writeFileSync(path.join(root, '.claude', 'evil.md'), spec(70, true));
  fs.writeFileSync(path.join(parent, 'evil.md'), spec(70, true));
  run(root, ev('SubagentStart', 'ok1', 'qa', scratch)); // creates the state dir
  const badIds = ['../escape', '../../escape', 'a/b', 'a\\b', 'a.b', 'a b', 'a\nb', 'a;b', 'é1', '', 'x'.repeat(65), '$(id)', '..'];
  const snapshotParent = listTree(parent);
  const snapshotRoot = listTree(root);
  for (const id of badIds) {
    expectSilent(quick(root, ev('SubagentStart', id, 'qa', scratch)), `start id ${JSON.stringify(id)}`);
    expectSilent(quick(root, ev('PostToolBatch', id, 'qa', scratch)), `batch id ${JSON.stringify(id)}`);
  }
  for (const id of [42, null, ['a1'], { x: 1 }, true]) {
    expectSilent(quick(root, ev('SubagentStart', id, 'qa', scratch)), `non-string id ${JSON.stringify(id)}`);
  }
  const badTypes = ['../agents/qa', '../evil', '../../evil', 'evil/../qa', '.', '..', 'qa.md', 'q a', 'qa\n', '/etc/passwd', 'x'.repeat(65)];
  for (const t of badTypes) {
    expectSilent(quick(root, ev('SubagentStart', 'ok2', t, scratch)), `start type ${JSON.stringify(t)}`);
    expectSilent(quick(root, ev('PostToolBatch', 'ok2', t, scratch)), `batch type ${JSON.stringify(t)}`);
  }
  for (const t of [7, null, ['qa']]) expectSilent(quick(root, ev('SubagentStart', 'ok2', t, scratch)), 'non-string type');
  // the same hostile shapes through the real process, a sample
  for (const [i, t] of [['../escape', 'qa'], ['ok2', '../evil'], ['a/b', 'qa']]) {
    expectSilent(run(root, ev('SubagentStart', i, t, scratch)), `process start ${i} ${t}`);
    expectSilent(run(root, ev('PostToolBatch', i, t, scratch)), `process batch ${i} ${t}`);
  }
  assert.deepStrictEqual(listTree(parent), snapshotParent, 'nothing changed beside or above the scratch dir');
  assert.deepStrictEqual(listTree(root), snapshotRoot, 'nothing changed in the project');
  assert.deepStrictEqual(fs.readdirSync(path.join(scratch, 'mavp-turn-notice')), ['ok1.json'], 'only the valid agent has state');
  assert.strictEqual(fs.readFileSync(path.join(parent, 'escape.json'), 'utf8'), '{"count":58}\n');
});

test('printed text carries no string taken from the payload', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  const marker = 'PAYLOAD-INJECTION-MARKER';
  const id = 'agent-' + marker.replace(/[^A-Za-z0-9]/g, '');
  const extra = { prompt_id: marker, model: marker, effort: marker, tool_calls: [{ tool_name: marker, tool_response: marker }], last_assistant_message: marker };
  run(root, ev('SubagentStart', id, 'ui-designer', scratch, extra));
  const outs = [];
  for (let i = 1; i <= 18; i++) outs.push(run(root, ev('PostToolBatch', id, 'ui-designer', scratch, extra)).stdout);
  const out = outs.join('');
  assert.ok(out.includes('turn 18 of 20'), 'notices were printed');
  assert.ok(!out.includes(marker) && !out.includes(id) && !out.includes('ui-designer') && !out.includes('nonexistent'), 'no payload string in the output');
  // and only the fixed text plus three integers varies
  for (const line of outs.filter(Boolean)) {
    const text = JSON.parse(line).hookSpecificOutput.additionalContext;
    assert.ok(/^Turn budget notice: turn \d+ of 20, \d+ left\. /.test(text) && text.endsWith(TAIL), text);
  }
  const state = fs.readFileSync(stateFile(scratch, id), 'utf8');
  assert.ok(!state.includes(marker) && /^\{"count":\d+\}\n$/.test(state), 'state file holds the count only');
  const log = fs.readFileSync(logPath(root), 'utf8');
  assert.ok(!log.includes(marker));
});

test('first notice of each run appends one log line; later notices do not; resume logs again', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  assert.ok(!fs.existsSync(logPath(root)));
  run(root, ev('SubagentStart', 'a1', 'qa', scratch));
  for (let i = 1; i <= 58; i++) quick(root, ev('PostToolBatch', 'a1', 'qa', scratch));
  assert.ok(!fs.existsSync(logPath(root)), 'no log before the first notice');
  run(root, ev('PostToolBatch', 'a1', 'qa', scratch));
  run(root, ev('PostToolBatch', 'a1', 'qa', scratch));
  let lines = fs.readFileSync(logPath(root), 'utf8').split('\n').filter(Boolean);
  assert.strictEqual(lines.length, 1, 'one line for the run');
  assert.ok(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z agent_type=qa agent_id=a1 turn=59 cap=70$/.test(lines[0]), lines[0]);
  run(root, ev('SubagentStart', 'a1', 'qa', scratch));
  for (let i = 1; i <= 59; i++) quick(root, ev('PostToolBatch', 'a1', 'qa', scratch));
  lines = fs.readFileSync(logPath(root), 'utf8').split('\n').filter(Boolean);
  assert.strictEqual(lines.length, 2, 'the resumed run logs its own first notice');
});

test('the log path is git-ignored in this repository', () => {
  const r = spawnSync('git', ['check-ignore', '-v', '.mavp/turn-notices.log'], { cwd: ROOT, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, 'git check-ignore must report the path as ignored: ' + r.stdout + r.stderr);
  assert.ok(r.stdout.includes('.gitignore'), r.stdout);
});

test('worktree: spec and log come from the root in argv, never from payload cwd', () => {
  const root = makeProject();
  const worktree = tmp('mavp-tn-wt-');
  fs.mkdirSync(path.join(worktree, '.claude', 'agents'), { recursive: true });
  // The worktree's copy of the spec would notify at turn 16 (cap 20) if it were used.
  fs.writeFileSync(path.join(worktree, '.claude', 'agents', 'qa.md'), spec(20, true));
  fs.writeFileSync(path.join(worktree, '.claude', 'agents', 'only-in-worktree.md'), spec(20, true));
  const scratch = tmp('mavp-tn-scr-');
  const extra = { cwd: worktree };
  run(root, ev('SubagentStart', 'w1', 'qa', scratch, extra), { cwd: worktree });
  for (let i = 1; i <= 58; i++) expectSilent(quick(root, ev('PostToolBatch', 'w1', 'qa', scratch, extra)), `batch ${i}`);
  const r = run(root, ev('PostToolBatch', 'w1', 'qa', scratch, extra), { cwd: worktree });
  assert.strictEqual(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, noticeText(59, 70, 11));
  assert.ok(fs.existsSync(logPath(root)), 'log written in the settings checkout');
  assert.ok(!fs.existsSync(path.join(worktree, '.mavp')), 'nothing written in the worktree');
  // a role that exists only in the worktree is not notified
  expectSilent(run(root, ev('SubagentStart', 'w2', 'only-in-worktree', scratch, extra), { cwd: worktree }), 'worktree-only role');
  assert.ok(!fs.existsSync(stateFile(scratch, 'w2')));
});

test('scratchpad_dir missing, relative, un-normalised, a file, absent or foreign: silent, nothing written', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  const asFile = path.join(scratch, 'a-file');
  fs.writeFileSync(asFile, 'x');
  const values = [undefined, null, '', 'relative/dir', './x', scratch + '/../' + path.basename(scratch), scratch + '/./', scratch + '//sub',
    path.join(scratch, 'does-not-exist'), asFile, 42, ['x'], scratch + '\0x'];
  if (typeof process.getuid === 'function' && process.getuid() !== 0) values.push('/', '/etc');
  for (const v of values) {
    const p = ev('SubagentStart', 'a1', 'qa', v);
    if (v === undefined) delete p.scratchpad_dir;
    expectSilent(quick(root, p), `start scratch ${JSON.stringify(v)}`);
    expectSilent(quick(root, ev('PostToolBatch', 'a1', 'qa', v)), `batch scratch ${JSON.stringify(v)}`);
  }
  assert.deepStrictEqual(listTree(scratch), ['a-file:x'], 'scratch dir untouched except the fixture file');
  assert.ok(!fs.existsSync(path.join(os.tmpdir(), 'mavp-turn-notice', 'a1.json')), 'no fallback to a shared temp directory');
  assert.ok(!fs.existsSync(path.join('/', 'mavp-turn-notice')) && !fs.existsSync('/etc/mavp-turn-notice'));
  // one trailing separator is tolerated
  expectSilent(run(root, ev('SubagentStart', 'a2', 'qa', scratch + '/')), 'trailing slash start');
  assert.strictEqual(readState(scratch, 'a2').count, 0);
});

test('symlinks in the state path are never followed', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  const victimDir = tmp('mavp-tn-victim-');
  // state dir is a symlink to a directory elsewhere
  fs.symlinkSync(victimDir, path.join(scratch, 'mavp-turn-notice'));
  expectSilent(run(root, ev('SubagentStart', 'a1', 'qa', scratch)), 'start via linked state dir');
  assert.deepStrictEqual(fs.readdirSync(victimDir), [], 'nothing written through the linked directory');
  fs.unlinkSync(path.join(scratch, 'mavp-turn-notice'));
  // state file is a symlink to a victim file
  run(root, ev('SubagentStart', 'a2', 'qa', scratch));
  const victim = path.join(victimDir, 'victim.json');
  fs.writeFileSync(victim, '{"count":58}\n');
  fs.unlinkSync(stateFile(scratch, 'a2'));
  fs.symlinkSync(victim, stateFile(scratch, 'a2'));
  expectSilent(run(root, ev('PostToolBatch', 'a2', 'qa', scratch)), 'batch via linked state file');
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), '{"count":58}\n', 'victim untouched by a batch');
  run(root, ev('SubagentStart', 'a2', 'qa', scratch));
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), '{"count":58}\n', 'victim untouched by a start');
  assert.ok(!fs.lstatSync(stateFile(scratch, 'a2')).isSymbolicLink(), 'the link was replaced, not followed');
  // a corrupt state file is silent and left alone
  fs.writeFileSync(stateFile(scratch, 'a3'), 'garbage');
  expectSilent(run(root, ev('PostToolBatch', 'a3', 'qa', scratch)), 'corrupt state');
  assert.strictEqual(fs.readFileSync(stateFile(scratch, 'a3'), 'utf8'), 'garbage');
});

test('unknown events and a missing root argument exit 0 silently', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  for (const name of ['PreToolUse', 'PostToolUse', 'SubagentStop', 'SessionStart', undefined, 42]) {
    const p = ev('SubagentStart', 'a1', 'qa', scratch);
    p.hook_event_name = name;
    expectSilent(run(root, p), `event ${name}`);
  }
  assert.deepStrictEqual(listTree(scratch), []);
  // no argv root: falls back to the hook process cwd (the project dir), still exits 0
  const r = run(root, ev('SubagentStart', 'a9', 'qa', scratch), { noRootArg: true, cwd: root });
  expectSilent(r, 'no argv root');
  assert.strictEqual(readState(scratch, 'a9').count, 0);
});

test('first-notice rule equals the table in docs/AGENT_SPEC.md and the exported builders', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'AGENT_SPEC.md'), 'utf8');
  const section = doc.slice(doc.indexOf('### Turn-budget notice'));
  const rows = [...section.slice(0, section.indexOf('- **One wording.**')).matchAll(/^\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*$/gm)];
  assert.ok(rows.length >= 7, 'the table rows were found');
  for (const [, cap, first] of rows) assert.strictEqual(hook.firstNoticeTurn(Number(cap)), Number(first), `cap ${cap}`);
  assert.strictEqual(hook.NOTICE_PREFIX, PREFIX);
  assert.strictEqual(hook.buildNoticeText(59, 70), noticeText(59, 70, 11));
  assert.strictEqual(hook.firstNoticeTurn(1), 1);
  assert.strictEqual(hook.firstNoticeTurn(4), 1);
  assert.ok(hook.buildNoticeText(72, 70).includes('0 left'), 'turns left never goes negative');
});

// ---- T-1014: log directory checks ----

// Put an agent at the turn before its first notice (cap 70: first notice turn 59).
function seedBeforeFirstNotice(root, scratch, id) {
  run(root, ev('SubagentStart', id, 'qa', scratch));
  fs.writeFileSync(stateFile(scratch, id), JSON.stringify({ count: 58 }) + '\n');
}

test('log: .mavp a symbolic link - the notice still prints, nothing is written in the link target', () => {
  for (const dangling of [false, true]) {
    const root = makeProject();
    const scratch = tmp('mavp-tn-scr-');
    const outside = tmp('mavp-tn-out-');
    const target = dangling ? path.join(outside, 'not-yet') : outside;
    fs.symlinkSync(target, path.join(root, '.mavp'));
    seedBeforeFirstNotice(root, scratch, 'l1');
    const r = run(root, ev('PostToolBatch', 'l1', 'qa', scratch));
    assert.strictEqual(r.status, 0);
    assert.strictEqual(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, noticeText(59, 70, 11), 'notice printed');
    assert.deepStrictEqual(fs.readdirSync(outside), [], `link target untouched (dangling=${dangling})`);
    assert.ok(fs.lstatSync(path.join(root, '.mavp')).isSymbolicLink(), 'the link itself is left alone');
  }
});

test('log: a real .mavp owned by the running user gets the line appended', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  fs.mkdirSync(path.join(root, '.mavp'), { mode: 0o755 });
  fs.writeFileSync(logPath(root), 'earlier line\n');
  seedBeforeFirstNotice(root, scratch, 'l2');
  run(root, ev('PostToolBatch', 'l2', 'qa', scratch));
  const lines = fs.readFileSync(logPath(root), 'utf8').split('\n').filter(Boolean);
  assert.strictEqual(lines.length, 2);
  assert.strictEqual(lines[0], 'earlier line');
  assert.ok(/ agent_type=qa agent_id=l2 turn=59 cap=70$/.test(lines[1]), lines[1]);
  assert.strictEqual(fs.statSync(path.join(root, '.mavp')).mode & 0o777, 0o755, 'an existing directory keeps its mode');
});

test('log: an absent .mavp is created non-recursively with mode 0700', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  assert.ok(!fs.existsSync(path.join(root, '.mavp')));
  seedBeforeFirstNotice(root, scratch, 'l3');
  run(root, ev('PostToolBatch', 'l3', 'qa', scratch));
  assert.strictEqual(fs.statSync(path.join(root, '.mavp')).mode & 0o777, 0o700);
  assert.ok(fs.readFileSync(logPath(root), 'utf8').includes('agent_id=l3 turn=59 cap=70'));
  // non-recursive: a project root that does not exist is not created
  const missingRoot = path.join(tmp('mavp-tn-gone-'), 'no', 'such', 'project');
  hook.appendLog(missingRoot, 'qa', 'l3', 59, 70, new Date());
  assert.ok(!fs.existsSync(path.join(tmp('mavp-tn-gone-'), 'no')) && !fs.existsSync(path.dirname(missingRoot)), 'no parent directories were created');
});

test('log: .mavp that is a regular file, or owned by someone else, is refused and the notice still prints', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  fs.writeFileSync(path.join(root, '.mavp'), 'not a directory');
  seedBeforeFirstNotice(root, scratch, 'l4');
  const r = run(root, ev('PostToolBatch', 'l4', 'qa', scratch));
  assert.strictEqual(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, noticeText(59, 70, 11));
  assert.strictEqual(fs.readFileSync(path.join(root, '.mavp'), 'utf8'), 'not a directory');
  if (typeof process.getuid === 'function') {
    const root2 = makeProject();
    fs.mkdirSync(path.join(root2, '.mavp'));
    const real = process.getuid;
    process.getuid = () => real.call(process) + 1; // the directory now looks foreign
    try { hook.appendLog(root2, 'qa', 'l4', 59, 70, new Date()); } finally { process.getuid = real; }
    assert.deepStrictEqual(fs.readdirSync(path.join(root2, '.mavp')), [], 'a directory owned by someone else is not written to');
    hook.appendLog(root2, 'qa', 'l4', 59, 70, new Date());
    assert.strictEqual(fs.readdirSync(path.join(root2, '.mavp')).length, 1, 'control: the same call writes when the owner matches');
  }
});

// ---- T-1032: the log append never blocks and writes only to a regular file ----

const CHILD_TIMEOUT_MS = 5000;
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function waitFor(cond, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (cond()) return true; sleepMs(20); }
  return cond();
}

// A project whose log path is a named pipe. Returns null where a pipe cannot be made.
function makeProjectWithLogPipe() {
  const root = makeProject();
  fs.mkdirSync(path.join(root, '.mavp'), { mode: 0o700 });
  let made;
  try { made = spawnSync('mkfifo', [logPath(root)]).status === 0; } catch (e) { made = false; }
  if (!made || !fs.lstatSync(logPath(root)).isFIFO()) return null;
  return root;
}

// A reader process that holds the pipe open for reading (non-blocking, so it counts
// as a reader at once) and counts every byte that arrives. It runs beside the test
// because the hook runs under spawnSync, which blocks this process. It ends when
// the stop file appears (or on its own after 20 s) and then writes its byte count.
function startPipeReader(fifo, dir) {
  const files = { ready: path.join(dir, 'ready'), stop: path.join(dir, 'stop'), result: path.join(dir, 'result') };
  const script = `
    const fs = require('node:fs');
    const [fifo, ready, stop, result] = process.argv.slice(1);
    const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    const fd = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    fs.writeFileSync(ready, '1');
    let total = 0;
    const buf = Buffer.alloc(4096);
    const drain = () => { for (;;) { try { const n = fs.readSync(fd, buf, 0, buf.length, null); if (n === 0) return; total += n; } catch (e) { return; } } };
    const end = Date.now() + 20000;
    while (!fs.existsSync(stop) && Date.now() < end) { drain(); sleep(20); }
    drain();
    fs.writeFileSync(result, String(total));
  `;
  const child = require('node:child_process').spawn('node', ['-e', script, fifo, files.ready, files.stop, files.result], { stdio: 'ignore' });
  child.unref();
  assert.ok(waitFor(() => fs.existsSync(files.ready), 5000), 'the pipe reader started');
  return {
    // Stop the reader, return the number of bytes it received. The recorded handle is
    // the only thing ever signalled, and only when the reader failed to end on its own.
    finish() {
      fs.writeFileSync(files.stop, '1');
      const ended = waitFor(() => fs.existsSync(files.result), 5000);
      if (!ended) child.kill();
      assert.ok(ended, 'the pipe reader reported its byte count');
      return Number(fs.readFileSync(files.result, 'utf8'));
    },
  };
}

test('log: a named pipe with no reader costs no wait - exit 0 at once, the notice printed', () => {
  const root = makeProjectWithLogPipe();
  if (!root) { console.log('  (mkfifo unavailable: skipped)'); return; }
  const scratch = tmp('mavp-tn-scr-');
  seedBeforeFirstNotice(root, scratch, 'p1');
  const r = run(root, ev('PostToolBatch', 'p1', 'qa', scratch), { timeout: CHILD_TIMEOUT_MS });
  assert.ok(!r.error, `the hook did not return within the ${CHILD_TIMEOUT_MS} ms child timeout (${r.error && r.error.code}, signal ${r.signal}): the log open is blocking on the pipe`);
  assert.strictEqual(r.status, 0, `exit code (signal ${r.signal})`);
  assert.ok(r.elapsed < 2000, `the call took ${r.elapsed} ms, expected under 2000`);
  assert.deepStrictEqual(JSON.parse(r.stdout), {
    hookSpecificOutput: { hookEventName: 'PostToolBatch', additionalContext: noticeText(59, 70, 11) },
  });
  assert.ok(fs.lstatSync(logPath(root)).isFIFO(), 'the pipe is left as it was');
  assert.strictEqual(readState(scratch, 'p1').count, 59, 'the count advanced');
});

test('log: a named pipe with a reader attached - exit 0, the notice printed, zero bytes reach the reader', () => {
  const root = makeProjectWithLogPipe();
  if (!root) { console.log('  (mkfifo unavailable: skipped)'); return; }
  const scratch = tmp('mavp-tn-scr-');
  const ctl = tmp('mavp-tn-reader-');
  seedBeforeFirstNotice(root, scratch, 'p2');
  const reader = startPipeReader(logPath(root), ctl);
  let r;
  let received;
  try {
    r = run(root, ev('PostToolBatch', 'p2', 'qa', scratch), { timeout: CHILD_TIMEOUT_MS });
  } finally {
    received = reader.finish();
  }
  assert.ok(!r.error, `the hook did not return within the child timeout (${r.error && r.error.code})`);
  assert.strictEqual(r.status, 0, `exit code (signal ${r.signal})`);
  assert.strictEqual(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, noticeText(59, 70, 11), 'notice printed');
  assert.strictEqual(received, 0, `the reader received ${received} byte(s) from the hook, expected none`);
  assert.ok(fs.lstatSync(logPath(root)).isFIFO(), 'the pipe is left as it was');
});

test('log: a regular file gets exactly one line in the documented format, created or appended to', () => {
  // Written from the contract: ISO time, agent_type, agent_id, turn, cap, one space
  // apart, key=value, newline-terminated (docs/core/BOOTSTRAP_GUIDE.md - "How it works").
  const at = new Date('2026-01-02T03:04:05.678Z');
  const expected = '2026-01-02T03:04:05.678Z agent_type=qa agent_id=r1 turn=59 cap=70\n';
  const created = makeProject();
  hook.appendLog(created, 'qa', 'r1', 59, 70, at);
  assert.strictEqual(fs.readFileSync(logPath(created), 'utf8'), expected, 'a created log');
  assert.ok(fs.lstatSync(logPath(created)).isFile());
  assert.strictEqual(fs.statSync(logPath(created)).mode & 0o777, 0o600, 'a created log has mode 0600');
  const appended = makeProject();
  fs.mkdirSync(path.join(appended, '.mavp'));
  fs.writeFileSync(logPath(appended), 'earlier line\n');
  hook.appendLog(appended, 'qa', 'r1', 59, 70, at);
  assert.strictEqual(fs.readFileSync(logPath(appended), 'utf8'), 'earlier line\n' + expected, 'an appended log');
  // and through the real process
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  seedBeforeFirstNotice(root, scratch, 'r2');
  const r = run(root, ev('PostToolBatch', 'r2', 'qa', scratch), { timeout: CHILD_TIMEOUT_MS });
  assert.strictEqual(r.status, 0);
  const lines = fs.readFileSync(logPath(root), 'utf8').split('\n');
  assert.strictEqual(lines.length, 2, 'one line, newline-terminated');
  assert.ok(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z agent_type=qa agent_id=r2 turn=59 cap=70$/.test(lines[0]) && lines[1] === '', lines[0]);
});

// ---- T-1014: stdin deadline ----

// Start the hook with a stdin the test controls. `plan` is a list of
// { at: ms, data } writes followed by an optional close at `closeAt` ms (omitted:
// stdin is never closed). Reports how long the hook took to exit. The harness is a
// child node process so the parent test stays synchronous.
function runWithOpenStdin(root, plan, closeAt, fifo) {
  const harness = `
    const { spawn } = require('node:child_process');
    const fs = require('node:fs');
    const [hook, root, planJson, closeAt, fifo] = process.argv.slice(1);
    const plan = JSON.parse(planJson);
    const t0 = Date.now();
    // fifo: stdin is a real named pipe whose write end this harness holds open
    const holder = fifo ? fs.openSync(fifo, 'r+') : null;
    const child = spawn('node', [hook, root], { stdio: [fifo ? holder : 'pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    if (child.stdin) child.stdin.on('error', () => {});
    for (const w of plan) setTimeout(() => { try { if (child.stdin) child.stdin.write(w.data); else fs.writeSync(holder, w.data); } catch (e) {} }, w.at);
    if (closeAt !== '') setTimeout(() => { try { if (child.stdin) child.stdin.end(); else fs.closeSync(holder); } catch (e) {} }, Number(closeAt));
    const guard = setTimeout(() => { child.kill(); }, 7000);
    child.on('close', (code, signal) => {
      clearTimeout(guard);
      console.log(JSON.stringify({ code, signal, out, err, elapsed: Date.now() - t0 }));
      process.exit(0);
    });
  `;
  const r = spawnSync('node', ['-e', harness, HOOK, root, JSON.stringify(plan), closeAt === undefined ? '' : String(closeAt), fifo || ''], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('stdin that never closes: exit 0 within three seconds, no output, state untouched', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  run(root, ev('SubagentStart', 'd1', 'qa', scratch));
  fs.writeFileSync(stateFile(scratch, 'd1'), JSON.stringify({ count: 58 }) + '\n');
  const before = listTree(scratch);
  const payload = JSON.stringify(ev('PostToolBatch', 'd1', 'qa', scratch));
  for (const [label, plan] of [['nothing written', []], ['a whole payload written but stdin left open', [{ at: 0, data: payload }]]]) {
    const r = runWithOpenStdin(root, plan);
    assert.strictEqual(r.code, 0, `${label}: exit code (signal ${r.signal})`);
    assert.strictEqual(r.out, '', `${label}: stdout`);
    assert.strictEqual(r.err, '', `${label}: stderr`);
    assert.ok(r.elapsed < 3000, `${label}: exited in ${r.elapsed} ms, expected under 3000`);
    assert.deepStrictEqual(listTree(scratch), before, `${label}: state file untouched`);
    assert.ok(!fs.existsSync(path.join(root, '.mavp')), `${label}: no log`);
  }
  assert.ok(hook.STDIN_DEADLINE_MS < 3000);
});

test('stdin that never closes, handed over as a real named pipe: same outcome', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  const fifo = path.join(tmp('mavp-tn-fifo-'), 'stdin');
  if (spawnSync('mkfifo', [fifo]).status !== 0) { console.log('  (mkfifo unavailable: skipped)'); return; }
  run(root, ev('SubagentStart', 'd4', 'qa', scratch));
  const before = listTree(scratch);
  const r = runWithOpenStdin(root, [], undefined, fifo);
  assert.strictEqual(r.code, 0, `exit code (signal ${r.signal})`);
  assert.strictEqual(r.out, '');
  assert.ok(r.elapsed < 3000, `exited in ${r.elapsed} ms`);
  assert.deepStrictEqual(listTree(scratch), before);
});

test('a writer still writing when the deadline passes: exit 0 within three seconds, nothing parsed or written', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  run(root, ev('SubagentStart', 'd2', 'qa', scratch));
  fs.writeFileSync(stateFile(scratch, 'd2'), JSON.stringify({ count: 58 }) + '\n');
  const before = listTree(scratch);
  const payload = JSON.stringify(ev('PostToolBatch', 'd2', 'qa', scratch));
  const half = Math.floor(payload.length / 2);
  // the rest arrives and stdin closes only after the deadline
  const r = runWithOpenStdin(root, [{ at: 0, data: payload.slice(0, half) }, { at: hook.STDIN_DEADLINE_MS + 700, data: payload.slice(half) }], hook.STDIN_DEADLINE_MS + 800);
  assert.strictEqual(r.code, 0, 'exit code');
  assert.strictEqual(r.out, '', 'stdout');
  assert.ok(r.elapsed < 3000, `exited in ${r.elapsed} ms`);
  assert.deepStrictEqual(listTree(scratch), before, 'a payload that was not whole at the deadline is not acted on');
});

test('a slow writer that finishes before the deadline is handled in full', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  run(root, ev('SubagentStart', 'd3', 'qa', scratch));
  fs.writeFileSync(stateFile(scratch, 'd3'), JSON.stringify({ count: 58 }) + '\n');
  const payload = JSON.stringify(ev('PostToolBatch', 'd3', 'qa', scratch));
  const half = Math.floor(payload.length / 2);
  const r = runWithOpenStdin(root, [{ at: 0, data: payload.slice(0, half) }, { at: 700, data: payload.slice(half) }], 750);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(JSON.parse(r.out).hookSpecificOutput.additionalContext, noticeText(59, 70, 11));
  assert.strictEqual(readState(scratch, 'd3').count, 59);
});

test('a 2 MB payload that ends before the deadline is handled in full (start and batch)', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  const pad = { tool_calls: [{ tool_response: 'x'.repeat(2 * 1024 * 1024) }] };
  const started = run(root, ev('SubagentStart', 'big1', 'qa', scratch, pad));
  expectSilent(started, 'large start');
  assert.strictEqual(readState(scratch, 'big1').count, 0, 'large SubagentStart reset the counter');
  fs.writeFileSync(stateFile(scratch, 'big1'), JSON.stringify({ count: 58 }) + '\n');
  const big = ev('PostToolBatch', 'big1', 'qa', scratch);
  big.tool_calls = pad.tool_calls;
  assert.ok(JSON.stringify(big).length > 2 * 1024 * 1024);
  const t0 = Date.now();
  const r = run(root, big);
  const elapsed = Date.now() - t0;
  assert.strictEqual(r.status, 0);
  assert.strictEqual(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, noticeText(59, 70, 11), 'large batch printed the notice');
  assert.strictEqual(readState(scratch, 'big1').count, 59);
  assert.ok(elapsed < 2000, `large payload took ${elapsed} ms`);
});

test('after a normal call the process exits at once: no timer or stdin handle is left open', () => {
  const root = makeProject();
  const scratch = tmp('mavp-tn-scr-');
  const t0 = Date.now();
  run(root, ev('SubagentStart', 'x1', 'qa', scratch));
  const startMs = Date.now() - t0;
  assert.ok(startMs < hook.STDIN_DEADLINE_MS - 500, `a normal call took ${startMs} ms; the deadline timer is lingering`);
  const t1 = Date.now();
  const r = run(root, 'not json');
  expectSilent(r, 'malformed');
  assert.ok(Date.now() - t1 < hook.STDIN_DEADLINE_MS - 500, 'a malformed payload also ends at once');
  // and stdin at EOF straight away (no payload at all)
  const t2 = Date.now();
  expectSilent(run(root, ''), 'empty');
  assert.ok(Date.now() - t2 < hook.STDIN_DEADLINE_MS - 500, 'an empty stdin ends at once');
});

console.log(`\n${passed} passed`);
