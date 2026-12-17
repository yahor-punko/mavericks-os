#!/usr/bin/env node
'use strict';

/**
 * mavp-turn-notice-hook.js (T-1008)
 *
 * Opt-in Claude Code hook that counts a capped sub-agent's real turns and, from
 * its first notice turn on, injects one fixed line into the agent's context on
 * every turn, telling it to stop and write its report. The contract (prefix,
 * first-notice rule, one wording, per-role switch, resume, limits) is
 * docs/AGENT_SPEC.md - "Turn-budget notice"; the measurements behind it are in
 * docs/audits/2026-11-subagent-turn-budget-hook-probe.md. Installed only by
 * `mavp-install.js --turn-notice` (docs/core/BOOTSTRAP_GUIDE.md - "Turn-budget
 * notice hook").
 *
 * One script serves two managed hook entries:
 *   - SubagentStart: (re)sets the agent's counter to 0. The harness fires it
 *     again on a resume with the same agent_id, so a resume restarts the count.
 *   - PostToolBatch: the event whose count equals the turn cap. Adds 1 and, from
 *     the first notice turn on, prints {"hookSpecificOutput":{"hookEventName":
 *     "PostToolBatch","additionalContext":"<notice>"}} on stdout.
 *
 * Trust model. Every payload field is untrusted input:
 *   - agent_id and agent_type are used only after matching /^[A-Za-z0-9_-]{1,64}$/;
 *     anything else makes the call a silent no-op. They select exactly two paths:
 *     <project>/.claude/agents/<agent_type>.md (read) and
 *     <scratchpad_dir>/mavp-turn-notice/<agent_id>.json (read, write).
 *   - cwd, transcript_path and every other field are never read. The project root
 *     is NOT taken from the payload: the installer bakes it into the hook command
 *     (argv[2]) as the directory that holds the settings file, which is the main
 *     checkout even when the agent runs in a harness worktree (payload cwd is then
 *     the worktree). The role spec and the log of that checkout decide, because
 *     the settings file that switched the hook on lives there, a worktree is
 *     disposable and its spec copy may be stale, and a payload path must not choose
 *     which file is trusted.
 *   - scratchpad_dir (the harness's per-session scratch directory) must be an
 *     absolute, normalised path to an existing directory owned by the running
 *     user. When it is missing, relative, not normalised, not a directory or not
 *     owned by the user, the call is a silent no-op and nothing is written: there
 *     is deliberately no fallback to a shared temp directory.
 *   - the printed text is built from fixed constants and three integers that this
 *     script computed (turn, cap, turns left). No string from the payload, the
 *     spec or the filesystem reaches stdout or the state file. The log line carries
 *     the two validated identifiers (agent_type and agent_id, each matched against
 *     the pattern above) beside the integers, and nothing else from the payload.
 *
 * Failure policy: every failure path exits 0 with no output. The script never
 * exits 2, so it can never block a tool call or a stop. It reads the payload
 * from stdin only and logs no payload content.
 *
 * Stdin deadline (T-1014). The payload is read asynchronously and the read has a
 * deadline (STDIN_DEADLINE_MS). A payload that ends (stdin closes) before the
 * deadline is handled in full, whatever its size. When the deadline passes first
 * (a writer that never closes, or one that is still writing), the script exits 0
 * at once, with no output and no state change: a partial payload is never parsed.
 * A live writer that is merely slow and finishes just after the deadline therefore
 * costs that one call's count, which is acceptable: the harness writes the payload
 * in one go and closes, so a gap of seconds means a stalled harness, a missed
 * count only delays the first notice by one turn per missed call, and the
 * alternative is a hook held for the harness's default timeout on every turn.
 * Exiting through process.exit leaves no handle (timer, stdin) that could keep the
 * process alive.
 *
 * Plain node, no npm dependencies, fs and path only (it runs on every turn of
 * every sub-agent, so start-up cost matters).
 */

const fs = require('fs');
const path = require('path');

// The literal prefix every notice begins with. docs/AGENT_SPEC.md names it and
// every role spec carries it; scripts/test-agent-spec-sync.js pins all three
// copies equal to this constant.
const NOTICE_PREFIX = 'Turn budget notice:';
const NOTICE_TAIL = 'Stop starting new work. Commit any edits you have made, then write your final report now: name what you did not finish or verify, and end with the completion token.';
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const STATE_DIR_NAME = 'mavp-turn-notice';
const LOG_DIR_NAME = '.mavp';
const LOG_FILE_NAME = 'turn-notices.log';
// The read deadline for stdin. The installed entries carry a 10 second timeout;
// this is the protection that does not depend on the harness honouring it, and
// 2 seconds keeps the whole call (about 50 ms of start-up) well inside 3.
const STDIN_DEADLINE_MS = 2000;

/**
 * First notice turn for a cap: the cap minus the larger of 4 and 15 percent of
 * the cap rounded up (docs/AGENT_SPEC.md table: 15 -> 11, 20 -> 16, 40 -> 34,
 * 45 -> 38, 50 -> 42, 70 -> 59, 140 -> 119). Integer arithmetic only, so no
 * floating-point rounding can move a boundary. Never below turn 1.
 */
function firstNoticeTurn(cap) {
  const reserve = Math.max(4, Math.floor((cap * 15 + 99) / 100));
  return Math.max(1, cap - reserve);
}

/** The one notice wording; carries only constants and the three integers. */
function buildNoticeText(turn, cap) {
  const left = Math.max(0, cap - turn);
  return `${NOTICE_PREFIX} turn ${turn} of ${cap}, ${left} left. ${NOTICE_TAIL}`;
}

/**
 * Read a role spec and return its numeric maxTurns, or null when the role is not
 * notified: file missing, no numeric maxTurns in the frontmatter, or the spec
 * does not contain the prefix (the per-role switch).
 */
function readRoleCap(projectRoot, agentType) {
  let text;
  try {
    text = fs.readFileSync(path.join(projectRoot, '.claude', 'agents', agentType + '.md'), 'utf8');
  } catch (e) {
    return null;
  }
  if (!text.includes(NOTICE_PREFIX)) return null;
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!front) return null;
  const m = /^maxTurns:[ \t]*(\d{1,6})[ \t]*\r?$/m.exec(front[1]);
  if (!m) return null;
  const cap = Number(m[1]);
  return cap >= 1 ? cap : null;
}

/**
 * Validate the payload's scratch directory. Returns the directory path to use, or
 * null. Absolute and normalised (no "..", no doubled or trailing separators, no
 * NUL), an existing directory (symlinks resolved), owned by the running user.
 */
function resolveScratchDir(input) {
  if (typeof input !== 'string' || input.length === 0 || input.length > 1024) return null;
  // One trailing separator is tolerated; anything else un-normalised is refused.
  const value = input.length > 1 && input.endsWith('/') ? input.slice(0, -1) : input;
  if (value.includes('\0') || !path.isAbsolute(value)) return null;
  if (path.resolve(value) !== value) return null;
  let real;
  try {
    real = fs.realpathSync(value);
    const st = fs.statSync(real);
    if (!st.isDirectory()) return null;
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return null;
  } catch (e) {
    return null;
  }
  return real;
}

/**
 * The agent's state directory inside the scratch directory. With create, makes it
 * (mode 0700, never recursive) on SubagentStart. A symlink or a directory owned by
 * someone else at that name is refused.
 */
function stateDir(scratch, create) {
  const dir = path.join(scratch, STATE_DIR_NAME);
  try {
    if (create) {
      try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') return null; }
    }
    const st = fs.lstatSync(dir);
    if (!st.isDirectory()) return null; // lstat: a symlink reports false here
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return null;
  } catch (e) {
    return null;
  }
  return dir;
}

/** Read the stored count; null when absent, not a plain file, or malformed. */
function readCount(file) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > 256) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const n = parsed && parsed.count;
    return Number.isInteger(n) && n >= 0 && n <= 1000000 ? n : null;
  } catch (e) {
    return null;
  }
}

/** Write the count through an exclusive temp file and a rename (never follows a link). */
function writeCount(file, count) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ count }) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* nothing to clean */ }
    return false;
  }
}

/**
 * Append one first-notice line to the git-ignored log; failure never matters.
 * The log directory gets the same real-directory check as the state directory:
 * created non-recursively with mode 0700 when absent (the project root exists),
 * and refused when it is a symbolic link, not a directory, or owned by someone
 * else, so a linked .mavp can never redirect the write. The log file itself is
 * opened with O_NOFOLLOW and O_NONBLOCK, and is written only when the opened
 * descriptor is a regular file (T-1032). Without O_NONBLOCK, opening a named pipe
 * that has no reader would hold the call until the harness's entry timeout, and the
 * first notice of the run would be lost. With it that open fails at once (ENXIO) and
 * the failure is swallowed. A pipe that does have a reader opens, so the type is
 * checked with fstat on the descriptor that was opened, not with a path check
 * beforehand: nothing can swap the path between that check and the write. The
 * directory check above stays a check-then-open window (accepted boundary: a
 * directory owned by the running user can only be changed by that user).
 */
function appendLog(projectRoot, agentType, agentId, turn, cap, now) {
  try {
    const dir = path.join(projectRoot, LOG_DIR_NAME);
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') return; }
    const st = fs.lstatSync(dir);
    if (!st.isDirectory()) return; // lstat: a symlink reports false here
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return;
    const file = path.join(dir, LOG_FILE_NAME);
    const line = `${now.toISOString()} agent_type=${agentType} agent_id=${agentId} turn=${turn} cap=${cap}\n`;
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0), 0o600);
    try {
      if (!fs.fstatSync(fd).isFile()) return; // a pipe, socket or device is never written to
      fs.writeSync(fd, line);
    } finally { fs.closeSync(fd); }
  } catch (e) { /* the log is evidence, not a dependency */ }
}

/**
 * Handle one parsed payload. Returns the string to print on stdout, or null for
 * silence. Pure of process state apart from the files named in the header.
 */
function handlePayload(payload, projectRoot, now) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const event = payload.hook_event_name;
  if (event !== 'SubagentStart' && event !== 'PostToolBatch') return null;
  const agentId = payload.agent_id;
  const agentType = payload.agent_type;
  if (typeof agentId !== 'string' || !ID_PATTERN.test(agentId)) return null;
  if (typeof agentType !== 'string' || !ID_PATTERN.test(agentType)) return null;
  const scratch = resolveScratchDir(payload.scratchpad_dir);
  if (!scratch) return null;
  // A role that is not notified leaves no trace: the spec is checked before the
  // state directory is created.
  if (event === 'SubagentStart' && readRoleCap(projectRoot, agentType) === null) return null;
  const dir = stateDir(scratch, event === 'SubagentStart');
  if (!dir) return null;
  const file = path.join(dir, agentId + '.json');

  if (event === 'SubagentStart') {
    writeCount(file, 0);
    return null;
  }

  // PostToolBatch: a run that never started (or whose state is unreadable) stays silent.
  const previous = readCount(file);
  if (previous === null) return null;
  const cap = readRoleCap(projectRoot, agentType);
  if (cap === null) return null;
  const turn = previous + 1;
  if (!writeCount(file, turn)) return null;
  const first = firstNoticeTurn(cap);
  if (turn < first) return null;
  if (turn === first) appendLog(projectRoot, agentType, agentId, turn, cap, now || new Date());
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PostToolBatch', additionalContext: buildNoticeText(turn, cap) },
  });
}

/**
 * Read all of stdin and hand the text to done(), or exit 0 silently when the
 * deadline passes first (or stdin errors or closes without ending). The deadline
 * timer is cleared once the payload has ended, so on the normal path nothing is
 * left open; on the deadline path process.exit ends the process while stdin is
 * still open. process.stdin (a stream) is used on purpose: a blocking fs.read of
 * fd 0 on a worker thread was measured to leave the process hanging at exit when
 * stdin is a socket, which is how a parent process may hand it over.
 */
function readStdin(deadlineMs, done) {
  let settled = false;
  const giveUp = () => {
    settled = true;
    process.exit(0);
  };
  const timer = setTimeout(giveUp, deadlineMs);
  try {
    const chunks = [];
    const input = process.stdin;
    input.on('data', (chunk) => { chunks.push(chunk); });
    input.on('end', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done(Buffer.concat(chunks).toString('utf8'));
    });
    input.on('error', giveUp);
    input.on('close', () => { if (!settled) giveUp(); });
  } catch (e) {
    giveUp();
  }
}

function main() {
  try {
    const projectRoot = path.resolve(process.argv[2] || process.cwd());
    readStdin(STDIN_DEADLINE_MS, (text) => {
      try {
        let payload;
        try { payload = JSON.parse(text); } catch (e) { return; }
        const out = handlePayload(payload, projectRoot, new Date());
        if (out) process.stdout.write(out);
      } catch (e) {
        // never fail the harness
      }
    });
  } catch (e) {
    // never fail the harness
  }
}

if (require.main === module) {
  process.exitCode = 0;
  main();
}

module.exports = { NOTICE_PREFIX, NOTICE_TAIL, STDIN_DEADLINE_MS, firstNoticeTurn, buildNoticeText, readRoleCap, resolveScratchDir, appendLog, handlePayload };
