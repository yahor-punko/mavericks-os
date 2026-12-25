#!/usr/bin/env node
'use strict';

/**
 * mavp-shared-checkout-guard-hook.js (T-1058; the Main Agent rule: T-1087, T-1090)
 *
 * Claude Code PreToolUse hook, installed on by default by mavp-install.js as one
 * managed entry (matcher Bash, sentinel `: mavp-shared-checkout-guard-hook;`). It
 * refuses a sub-agent's Bash call that would move HEAD, reset the index or touch
 * the stash in the project's primary checkout, the checkout the Main Agent works
 * in (docs/core/ORCHESTRATION_RULES.md - "Repository-global exclusive resources").
 * It also refuses the Main Agent's own `cd` or `pushd` into a linked worktree,
 * which would leave its shell standing there (the same file - "Shell location").
 * Installing, disabling and the bounds of the matcher: docs/core/BOOTSTRAP_GUIDE.md
 * - "Shared-checkout guard".
 *
 * Sub-agent rule. Refused (exit 2, one line on stderr, nothing on stdout), when
 * ALL of these hold:
 *   - hook_event_name is PreToolUse and tool_name is Bash;
 *   - the payload carries a non-empty agent_type AND a non-empty agent_id (a
 *     sub-agent; Main-Agent payloads carry neither, so this rule passes them);
 *   - the command holds, as a simple command whose first word is git, one of:
 *       git checkout in its revision or branch form (a branch, a revision, `-`,
 *         -b/-B/--orphan/--detach/--track, or `<rev> --` with no path after it),
 *       git switch (any form but help),
 *       git reset in a non-path form (no `--` followed by paths, no -p, no
 *         --pathspec-from-file, and not `git reset <rev> <path>...`),
 *       git stash in a mutating form (anything but list, show, create and help);
 *   - the effective directory of that git command - the last `git -C` argument,
 *     else the directory a `cd` or `pushd` earlier in the same command moved to,
 *     else the payload cwd - is inside the primary checkout (the worktree whose
 *     git dir is the common dir) of the repository the project root belongs to.
 *     A linked worktree of the same repository, another repository, or a
 *     directory outside any work tree passes.
 *
 * Main Agent rule (T-1087, T-1090). Refused the same way, when ALL of these hold:
 *   - hook_event_name is PreToolUse and tool_name is Bash;
 *   - the payload has neither an agent_type nor an agent_id key. One of the two,
 *     or an empty or null value, is a doubt and passes both rules;
 *   - the command holds, in the shell that outlives it, a `cd` or `pushd` whose
 *     target is one of the two below. A cd in a (...) subshell, in a pipeline
 *     segment, in an and-or list ended by `&`, or in a { } / if / loop that is
 *     itself one of these does not count;
 *   - (a) the target is inside an existing linked worktree of the project root's
 *     repository, the payload cwd is not already inside that same worktree, and
 *     that worktree is not the project root itself (a project may be installed in
 *     one); or
 *   - (b) the target is, or is inside, the literal path of a `git worktree add`
 *     written earlier in the same command, whether or not that path exists yet, and
 *     the effective directory of that git command (as in the sub-agent rule) is
 *     inside any work tree of the project root's repository. The add itself may
 *     stand anywhere in the command, a subshell included.
 * In (b) the two paths are compared as paths only, each with its nearest existing
 * ancestor resolved to a real path; whether the add would succeed is not judged.
 * (a) is judged first; the adds are read only when it does not refuse.
 * Every cd is judged by itself, not by where the command ends up:
 * `cd W && make && cd P` is refused, because a failing middle step leaves the
 * shell in W. Whether a cd would be reached (`false && cd W`) is not judged.
 * Known misses, all of which pass, for example: a new worktree whose path is given
 * through a variable or that a script, `sh -c`, `git worktree move` or another tool
 * makes; a `git worktree add` behind exec, nohup, env, sudo or `time -p`, with an
 * option worktreeAddPath() does not read (`--reason="$X"` is one; `--reason "$X"` is
 * read), or run from inside .git or from a directory that does not exist yet or is
 * not certain; a cd that spells the new path in another letter case on a
 * case-insensitive disk; a path longer than MAX_PATH_CHARS; a command holding a
 * case, a function definition or the text CDPATH; everything after the first
 * here-document line; `builtin cd`, popd, `cd -`; and a relative cd after a branch,
 * a loop or a `||` whose directory is no longer certain.
 *
 * Fail open. Every doubt exits 0 with no output: empty or malformed stdin, a
 * payload that is not an object, another event or tool, a missing identity
 * field, a cwd that is not an absolute existing directory, a project root that
 * is not a git repository, a directory given through a variable, a command
 * substitution, `~` or a glob, unbalanced quotes, a git global option this file
 * does not know (including --git-dir and --work-tree), GIT_DIR / GIT_WORK_TREE /
 * GIT_COMMON_DIR in the environment or as an assignment before git, a git call
 * that fails or runs past its deadline, a guarded invocation reached after the
 * overall git time budget (GIT_BUDGET_MS) is spent, and stdin that has not ended
 * within STDIN_DEADLINE_MS. That budget is the only bound on the git work: every
 * guarded invocation of a command is examined until it runs out, with no count cap.
 * Reading the adds of (b) and comparing their paths spends the same budget.
 *
 * Bounded matcher. Only a simple command whose first word is git (or a path whose
 * last component is git), after variable assignments and the words if, then,
 * else, elif, do, while, until, !, {, time, command, exec and nohup, is read. A
 * git command inside `sh -c`, a script, an alias, a function, eval, xargs, a
 * command substitution, or the body of a here-document passes unread.
 *
 * Trust model. No payload text ever reaches a shell. git is started with
 * spawnSync and an argument array (never a shell string), only when the command
 * names one of the four subcommands in a form that could be refused: once for the
 * project root, once per distinct effective directory and a few times per
 * revision to check. Each call has its own timeout and all of them share one
 * overall budget; no count of invocations bounds them. For the Main Agent git is
 * started only when a cd or pushd that counts names an existing directory or a path
 * an earlier `git worktree add` of the command names. Every git process runs
 * with lazy fetching of missing objects switched off through the environment
 * (see gitEnv()), and each path git prints is read as one value with only its
 * final line break removed, so a path holding a line break is read whole.
 * Both refusal lines are built from constants only; no payload string is echoed.
 *
 * Plain node, no npm dependencies (it runs on every Bash call of every agent).
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// The stdin read deadline. The installed entry carries a 10 second timeout; this
// is the protection that does not depend on the harness honouring it.
const STDIN_DEADLINE_MS = 2000;
const MAX_STDIN_BYTES = 4 * 1024 * 1024;
const MAX_COMMAND_CHARS = 256 * 1024;
// Each git call, and all of them together, are bounded; past the budget the call passes.
// The budget is the only bound: there is no cap on the number of guarded invocations.
const GIT_CALL_TIMEOUT_MS = 1500;
const GIT_BUDGET_MS = 5000;
// A longer path names nothing a file system accepts; it is not compared (realTarget()).
const MAX_PATH_CHARS = 4096;

const GUARDED_SUBCOMMANDS = new Set(['checkout', 'switch', 'reset', 'stash']);
const GIT_LOCATION_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR'];
const LEADING_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', 'time', 'command', 'exec', 'nohup']);
// git global options that take no value and do not change which repository is used.
const GIT_FLAG_OPTIONS = new Set([
  '-p', '--paginate', '-P', '--no-pager', '--no-replace-objects', '--literal-pathspecs',
  '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs', '--no-optional-locks',
  '--no-advice', '--no-lazy-fetch', '--exec-path',
]);

const REFUSAL_CLASSES = {
  checkout: 'git checkout <revision or branch>',
  switch: 'git switch',
  reset: 'git reset (a non-path form)',
  stash: 'git stash (a mutating form)',
};

/** The one refusal line. Built from constants only. */
function refusalText(subcommand) {
  const cls = REFUSAL_CLASSES[subcommand];
  return `Refused by the mavericks shared-checkout guard: a sub-agent may not run ${cls} in the project's primary checkout, whose HEAD, index and stash the Main Agent and other agents share. ` +
    'Read another revision with `git show <rev>:<path>`, compare with `git diff <base>...<rev>`, ' +
    'or run the command inside your task worktree through `git -C <worktree> ...` or a subshell `(cd <worktree> && ...)`.';
}

/** The Main Agent rule's one refusal line (T-1087). A constant. */
const MAIN_AGENT_CD_REFUSAL = 'Refused by the mavericks shared-checkout guard: the Main Agent may not change its shell directory into a linked worktree of the project, because the directory persists and every later Bash call would run there. ' +
  'Use `git -C <worktree> ...` for git, an absolute path for a read, ' +
  'or a parenthesised subshell `(cd <worktree> && ...)` for anything that must run inside.';

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function nonEmptyString(v) {
  return typeof v === 'string' && v.length > 0;
}

// ---------------------------------------------------------------------------
// Lexer: a bounded reading of bash syntax. Returns an array of tokens, or null
// when the text cannot be read with confidence (the caller then fails open).
//   { t: 'w', v: <literal text>, dyn: <true when the word holds an expansion> }
//   { t: 'op', v: ';' | '&&' | '||' | '|' | '&' | '(' | ')' | '\n' }
// ---------------------------------------------------------------------------

/** Index just past the `)` matching src[open] === '(', honouring quotes; -1 when unbalanced. */
function skipBalanced(src, open, openCh, closeCh) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') { i++; continue; }
    if (c === "'") {
      const j = src.indexOf("'", i + 1);
      if (j < 0) return -1;
      i = j;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === '\\' ? 2 : 1;
      if (j >= src.length) return -1;
      i = j;
      continue;
    }
    if (c === openCh) depth++;
    else if (c === closeCh) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/** Index just past an expansion starting at src[i] ('$' or '`'); -1 when it is unterminated. */
function skipExpansion(src, i) {
  const c = src[i];
  if (c === '`') {
    for (let j = i + 1; j < src.length; j++) {
      if (src[j] === '\\') { j++; continue; }
      if (src[j] === '`') return j + 1;
    }
    return -1;
  }
  const d = src[i + 1];
  if (d === '(') return skipBalanced(src, i + 1, '(', ')');
  if (d === '{') return skipBalanced(src, i + 1, '{', '}');
  if (d === "'") {
    for (let j = i + 2; j < src.length; j++) {
      if (src[j] === '\\') { j++; continue; }
      if (src[j] === "'") return j + 1;
    }
    return -1;
  }
  if (d !== undefined && /[A-Za-z_]/.test(d)) {
    let j = i + 1;
    while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
    return j;
  }
  if (d !== undefined && /[0-9@*#?$!-]/.test(d)) return i + 2;
  return i + 1; // a lone `$` (or `$"`): consumed, the word is marked dynamic anyway
}

function lex(src) {
  const toks = [];
  let word = null;
  let discardNext = false; // the next word is a redirection target
  let heredoc = false; // stop at the end of this line: a here-document body follows
  const startWord = () => { if (!word) word = { t: 'w', v: '', dyn: false }; };
  const endWord = () => {
    if (!word) return;
    if (discardNext) discardNext = false;
    else toks.push(word);
    word = null;
  };
  const pushOp = (v) => { endWord(); discardNext = false; toks.push({ t: 'op', v }); };
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); i++; continue; }
    if (c === '\n') {
      pushOp('\n');
      if (heredoc) return toks;
      i++;
      continue;
    }
    if (c === '\\') {
      if (src[i + 1] === '\n') { i += 2; continue; }
      startWord();
      if (i + 1 < n) word.v += src[i + 1];
      i += 2;
      continue;
    }
    if (c === "'") {
      const j = src.indexOf("'", i + 1);
      if (j < 0) return null;
      startWord();
      word.v += src.slice(i + 1, j);
      i = j + 1;
      continue;
    }
    if (c === '"') {
      startWord();
      i++;
      for (;;) {
        if (i >= n) return null;
        const d = src[i];
        if (d === '"') { i++; break; }
        if (d === '\\' && i + 1 < n && '"\\$`\n'.includes(src[i + 1])) {
          if (src[i + 1] !== '\n') word.v += src[i + 1];
          i += 2;
          continue;
        }
        if (d === '$' || d === '`') {
          const r = skipExpansion(src, i);
          if (r < 0) return null;
          word.dyn = true;
          i = r;
          continue;
        }
        word.v += d;
        i++;
      }
      continue;
    }
    if (c === '$' || c === '`') {
      const r = skipExpansion(src, i);
      if (r < 0) return null;
      startWord();
      word.dyn = true;
      i = r;
      continue;
    }
    if (c === '#' && !word) {
      const j = src.indexOf('\n', i);
      i = j < 0 ? n : j;
      continue;
    }
    if (c === ';') {
      if (src[i + 1] === ';' || src[i + 1] === '&') return null; // case arms: not read
      pushOp(';');
      i++;
      continue;
    }
    if (c === '&') {
      if (src[i + 1] === '&') { pushOp('&&'); i += 2; continue; }
      if (src[i + 1] === '>') {
        endWord();
        i += src[i + 2] === '>' ? 3 : 2;
        discardNext = true;
        continue;
      }
      pushOp('&');
      i++;
      continue;
    }
    if (c === '|') {
      if (src[i + 1] === '|') { pushOp('||'); i += 2; continue; }
      pushOp('|');
      i += src[i + 1] === '&' ? 2 : 1;
      continue;
    }
    if (c === '(') {
      if (word) return null; // a function definition or an array assignment: not read
      pushOp('(');
      i++;
      continue;
    }
    if (c === ')') { pushOp(')'); i++; continue; }
    if (c === '<' || c === '>') {
      // A word of digits right before the operator is a file descriptor number.
      if (word && !word.dyn && /^\d+$/.test(word.v)) word = null;
      else endWord();
      if (src[i + 1] === '(') { // process substitution
        const r = skipBalanced(src, i + 1, '(', ')');
        if (r < 0) return null;
        startWord();
        word.dyn = true;
        i = r;
        continue;
      }
      if (c === '<' && src[i + 1] === '<') {
        if (src[i + 2] === '<') { i += 3; discardNext = true; continue; } // here-string
        heredoc = true;
        i += src[i + 2] === '-' ? 3 : 2;
        discardNext = true;
        continue;
      }
      i++;
      if (src[i] === '>' || src[i] === '&' || src[i] === '|' || (c === '<' && src[i] === '>')) i++;
      discardNext = true;
      continue;
    }
    startWord();
    if (c === '~' && word.v === '' && !word.dyn) word.dyn = true; // tilde expansion
    if (c === '*' || c === '?' || c === '[') word.dyn = true; // pathname expansion
    word.v += c;
    i++;
  }
  endWord();
  return toks;
}

// ---------------------------------------------------------------------------
// From tokens to the git invocations of interest, each with its effective dir.
// ---------------------------------------------------------------------------

/** Split tokens into simple commands, each with the operator before and after it. */
function simpleCommands(tokens) {
  const out = [];
  let words = [];
  let prev = null;
  for (const tok of tokens) {
    if (tok.t === 'w') { words.push(tok); continue; }
    out.push({ words, prev, term: tok.v });
    words = [];
    prev = tok.v;
  }
  out.push({ words, prev, term: null });
  return out;
}

const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)\+?=/;

/** Resolve a cd/pushd/-C target against the current directory; null when unknown. */
function resolveDir(current, word) {
  if (!word || word.dyn || word.v === '' || word.v === '-') return null;
  if (path.isAbsolute(word.v)) return path.resolve(word.v);
  if (current === null) return null;
  return path.resolve(current, word.v);
}

/** The directory a cd or pushd moves to; null when unknown. */
function cdTarget(current, args) {
  let k = 0;
  while (k < args.length && !args[k].dyn && /^-[LPe@]+$/.test(args[k].v)) k++;
  if (k < args.length && !args[k].dyn && args[k].v === '--') k++;
  const target = args[k];
  if (!target) return null; // `cd` alone goes to $HOME
  if (!target.dyn && !path.isAbsolute(target.v) && nonEmptyString(process.env.CDPATH)) return null;
  return resolveDir(current, target);
}

/**
 * Walk the simple commands, tracking the effective directory through cd, pushd and
 * subshells, and return the git invocations whose subcommand is guarded:
 * { dir: <absolute path or null>, sub, args: [word...] }. A command this reader
 * cannot place is left out (the call passes for it).
 */
function guardedInvocations(tokens, cwd) {
  const found = [];
  const stack = [];
  let dir = cwd;
  for (const cmd of simpleCommands(tokens)) {
    let words = cmd.words;
    let k = 0;
    let doubt = false;
    for (;;) {
      while (k < words.length && !words[k].dyn && LEADING_KEYWORDS.has(words[k].v)) {
        if (words[k].v === 'command' && words[k + 1] && words[k + 1].v.startsWith('-')) { doubt = true; break; }
        k++;
      }
      if (doubt) break;
      const m = k < words.length ? ASSIGNMENT.exec(words[k].v) : null;
      if (!m) break;
      if (GIT_LOCATION_ENV.includes(m[1])) doubt = true;
      k++;
    }
    words = words.slice(k);
    const head = words[0];
    // A command run in the background or in a pipeline runs in a subshell:
    // a cd there does not move the rest of the command.
    const ownShell = cmd.term !== '|' && cmd.term !== '&' && cmd.prev !== '|';
    if (head && !head.dyn && (head.v === 'cd' || head.v === 'pushd')) {
      if (ownShell) dir = cdTarget(dir, words.slice(1));
    } else if (head && !head.dyn && head.v === 'popd') {
      if (ownShell) dir = null;
    } else if (head && !head.dyn && !doubt && (head.v === 'git' || head.v.endsWith('/git'))) {
      const inv = parseGit(dir, words.slice(1));
      if (inv) found.push(inv);
    }
    if (cmd.term === '(') {
      stack.push(dir);
    } else if (cmd.term === ')') {
      if (stack.length === 0) return null;
      dir = stack.pop();
    }
  }
  return found;
}

// Reserved words that close a compound command, with the word that opened it.
const COMPOUND_CLOSERS = { '}': '{', fi: 'if', done: 'loop' };
// Reserved words inside a compound command, with the word that opened it.
const COMPOUND_MIDDLES = { then: 'if', elif: 'if', else: 'if', do: 'loop' };

/**
 * The directories the command's own top-level shell moves to through cd or pushd
 * (T-1087), in order, each { dir: <absolute path>, after: <how many of gits were
 * written before it> }; [] when there are none or the shape is not read with
 * confidence. Every git command, in whatever shell it runs, is appended to gits
 * unread, as { dir: <the shell's directory or null>, words } (T-1090). Three levels decide what counts: a pipeline of two or more
 * segments, an and-or list ended by `&` and a (...) each run in a subshell, so the
 * moves inside them are dropped and the directory goes back to where it was. A
 * { }, if or loop hands its moves to the pipeline segment it stands in.
 */
function topLevelMoves(tokens, cwd, gits = []) {
  let dir = cwd;
  const newFrame = (kind) => ({ kind, start: dir, listDir: dir, pipeDir: dir, done: [], list: [], pipe: [], multi: false, open: false });
  const stack = [newFrame('top')];
  const top = () => stack[stack.length - 1];
  const endPipeline = () => {
    const f = top();
    if (f.multi) dir = f.pipeDir;
    else f.list.push(...f.pipe);
    f.pipe = [];
    f.multi = false;
    f.pipeDir = dir;
  };
  const endList = (background) => {
    endPipeline();
    const f = top();
    if (background) dir = f.listDir;
    else f.done.push(...f.list);
    f.list = [];
    f.listDir = f.pipeDir = dir;
  };

  for (const cmd of simpleCommands(tokens)) {
    const { words, prev, term } = cmd;
    let k = 0;
    let closed = prev === ')'; // only reserved words may follow a closed compound command
    for (; k < words.length && !words[k].dyn; k++) {
      const v = words[k].v;
      if (v === 'case' || v === 'function') return [];
      if (v === '!' || v === 'time') {
        if (closed) return [];
      } else if (v === '{' || v === 'if' || v === 'while' || v === 'until' || v === 'for' || v === 'select') {
        if (closed) return [];
        stack.push(newFrame(v === '{' || v === 'if' ? v : 'loop'));
        if (v === 'for' || v === 'select') { k = words.length; break; }
      } else if (Object.prototype.hasOwnProperty.call(COMPOUND_MIDDLES, v)) {
        if (top().kind !== COMPOUND_MIDDLES[v]) return [];
        endList(false);
        if ((v === 'else' || v === 'elif') && dir !== top().start) dir = null;
        closed = false;
      } else if (Object.prototype.hasOwnProperty.call(COMPOUND_CLOSERS, v)) {
        if (top().kind !== COMPOUND_CLOSERS[v]) return [];
        endList(false);
        const f = stack.pop();
        if (f.kind !== '{' && dir !== f.start) dir = null; // which branch ran is not known
        top().pipe.push(...f.done);
        closed = true;
      } else break;
    }
    let rest = words.slice(k);
    if (rest.length > 0 && (closed || term === '(')) return []; // a function definition, a case arm, a test
    if (words.length > 0) top().open = false;

    let j = 0;
    while (j < rest.length && (ASSIGNMENT.test(rest[j].v) || (!rest[j].dyn && rest[j].v === 'command'))) j++;
    const relocated = rest.slice(0, j).some((w) => GIT_LOCATION_ENV.includes((ASSIGNMENT.exec(w.v) || [])[1]));
    rest = rest.slice(j);
    const head = rest[0];
    if (head && !head.dyn && (head.v === 'cd' || head.v === 'pushd')) {
      const args = rest.slice(1);
      const targets = args.filter((a) => a.dyn || !/^-[LPe@-]+$/.test(a.v));
      dir = targets.length === 1 ? cdTarget(dir, args) : null;
      if (dir !== null) top().pipe.push({ dir, after: gits.length });
    } else if (head && !head.dyn && head.v === 'popd') {
      dir = null;
    } else if (head && !head.dyn && !relocated && (head.v === 'git' || head.v.endsWith('/git'))) {
      gits.push({ dir, words: rest.slice(1) });
    }

    if (term === '(') {
      stack.push(newFrame('('));
    } else if (term === ')') {
      if (top().kind !== '(' || (prev === '(' && words.length === 0)) return []; // `name ()`
      dir = stack.pop().start;
      top().open = false;
    } else if (term === '|') {
      top().multi = true;
      top().open = true;
      dir = top().pipeDir;
    } else if (term === '&&' || term === '||') {
      endPipeline();
      if (term === '||' && dir !== top().listDir) dir = top().pipeDir = null; // did the cd before it fail?
      top().open = true;
    } else if (term === '\n' && words.length === 0 && top().open) {
      // a line break after &&, || or | continues the list
    } else if (term !== null) {
      endList(term === '&');
    }
  }
  // An unclosed compound command or an unfinished list (its end sits past a
  // here-document): how it ends is not known, so only finished lists count.
  if (stack.length === 1 && !top().open) endList(false);
  return stack[0].done;
}

const WORKTREE_SUBCOMMAND = new Set(['worktree']);
const WORKTREE_ADD_FLAG = /^(-[fdq]+|--(no-)?(force|orphan|detach|checkout|lock|quiet|track|guess-remote|relative-paths)|--reason=.*)$/s;

/**
 * The literal path of a `git worktree <args>` that is an add (T-1090); null for
 * another verb, a path that is not literal, or an option not known here.
 */
function worktreeAddPath(args) {
  if (!args[0] || args[0].dyn || args[0].v !== 'add') return null;
  let added = null;
  for (let k = 1; k < args.length; k++) {
    const { v, dyn } = args[k];
    if (!dyn && v === '--') return added !== null ? added : literalPath(args[k + 1]);
    if (!v.startsWith('-')) {
      // the first positional is the path, a later one the commit
      if (added === null && (added = literalPath(args[k])) === null) return null;
    } else if (/^(-[fdq]*[bB]|--reason)$/.test(v) && !dyn) {
      k++; // the next word is its value, literal or not
    } else if (!/^-[fdq]*[bB]./s.test(v) && (dyn || !WORKTREE_ADD_FLAG.test(v))) {
      return null;
    }
  }
  return added;
}

function literalPath(word) {
  return word && !word.dyn && word.v !== '' ? word.v : null;
}

/**
 * Read git's global options; returns { dir, sub, args } for a subcommand in subs, else
 * null. expired() turning true stops the reading (each -C may lengthen the directory).
 */
function parseGit(dir, words, subs = GUARDED_SUBCOMMANDS, expired = () => false) {
  let k = 0;
  let d = dir;
  while (k < words.length) {
    const w = words[k];
    if (w.dyn) return null;
    if (w.v === '-C') {
      const arg = words[k + 1];
      if (!arg || arg.dyn || expired()) return null;
      if (arg.v !== '') d = resolveDir(d, arg); // git ignores an empty -C
      k += 2;
      continue;
    }
    if (w.v === '-c') { k += 2; continue; }
    if (w.v.startsWith('--config-env=')) { k++; continue; }
    if (w.v === '--namespace') { k += 2; continue; }
    if (w.v.startsWith('--namespace=') || w.v.startsWith('--exec-path=')) { k++; continue; }
    if (GIT_FLAG_OPTIONS.has(w.v)) { k++; continue; }
    if (w.v.startsWith('-')) return null; // --git-dir, --work-tree, --bare or an unknown option
    break;
  }
  const sub = words[k];
  if (!sub || sub.dyn || !subs.has(sub.v)) return null;
  return { dir: d, sub: sub.v, args: words.slice(k + 1) };
}

// ---------------------------------------------------------------------------
// Classification of the four subcommands. Returns 'allow', 'refuse', or
// { rev: <text> } when the answer depends on whether <text> names a commit.
// ---------------------------------------------------------------------------

const ALLOW = 'allow';
const REFUSE = 'refuse';

function isHelp(args) {
  return args.some((a) => !a.dyn && (a.v === '-h' || a.v === '--help'));
}

function classifyCheckout(args) {
  if (isHelp(args)) return ALLOW;
  const positionals = [];
  let dashdash = false;
  let afterDashdash = 0;
  let endOfOptions = false;
  let noGuess = false;
  for (const a of args) {
    if (dashdash) { afterDashdash++; continue; }
    if (a.dyn) { positionals.push(a); continue; }
    const v = a.v;
    if (v === '--') { dashdash = true; continue; }
    if (!endOfOptions && v === '--end-of-options') { endOfOptions = true; continue; }
    if (!endOfOptions && v.startsWith('--')) {
      const name = v.split('=')[0];
      if (name === '--detach' || name === '--orphan' || name === '--track') return REFUSE;
      if (name === '--patch' || name === '--pathspec-from-file') return ALLOW;
      if (name === '--no-guess') noGuess = true;
      continue;
    }
    if (!endOfOptions && v.length > 1 && v.startsWith('-')) {
      const letters = v.slice(1);
      if (/[bBt]/.test(letters)) return REFUSE;
      if (letters.includes('p')) return ALLOW;
      continue;
    }
    positionals.push(a);
  }
  if (dashdash) {
    if (afterDashdash > 0) return ALLOW; // `git checkout [<tree-ish>] -- <path>...`
    return positionals.length > 0 ? REFUSE : ALLOW; // `git checkout <rev> --` names a revision
  }
  if (positionals.length === 0) return ALLOW;
  if (positionals.length >= 2) return ALLOW; // `git checkout <tree-ish> <path>...` or paths only
  const x = positionals[0];
  if (x.dyn) return ALLOW;
  if (x.v === '-') return REFUSE;
  return { rev: x.v, checkout: true, noGuess };
}

function classifyReset(args) {
  if (isHelp(args)) return ALLOW;
  const positionals = [];
  let dashdash = false;
  let afterDashdash = 0;
  let mode = null;
  for (const a of args) {
    if (dashdash) { afterDashdash++; continue; }
    if (a.dyn) { positionals.push(a); continue; }
    const v = a.v;
    if (v === '--') { dashdash = true; continue; }
    if (v.startsWith('--')) {
      const name = v.split('=')[0];
      if (name === '--patch' || name === '--pathspec-from-file') return ALLOW;
      if (['--soft', '--mixed', '--hard', '--merge', '--keep'].includes(name)) mode = name;
      continue;
    }
    if (v.length > 1 && v.startsWith('-')) {
      if (v.slice(1).includes('p')) return ALLOW;
      continue;
    }
    positionals.push(a);
  }
  if (dashdash && afterDashdash > 0 && (mode === null || mode === '--mixed')) return ALLOW;
  if (mode !== null && mode !== '--mixed') return REFUSE;
  if (positionals.length === 0) return REFUSE; // `git reset`: the whole index
  if (dashdash) return REFUSE; // `git reset <rev> --` names a revision
  if (positionals.length >= 2) return ALLOW; // `git reset <tree-ish> <path>...` or paths only
  const x = positionals[0];
  if (x.dyn) return ALLOW;
  return { rev: x.v, checkout: false, noGuess: true };
}

function classifySwitch(args) {
  return isHelp(args) ? ALLOW : REFUSE;
}

function classifyStash(args) {
  const first = args[0];
  if (!first) return REFUSE; // bare `git stash` is `git stash push`
  if (first.dyn) return ALLOW;
  if (['list', 'show', 'create', '-h', '--help'].includes(first.v)) return ALLOW;
  return REFUSE;
}

function classify(inv) {
  switch (inv.sub) {
    case 'checkout': return classifyCheckout(inv.args);
    case 'reset': return classifyReset(inv.args);
    case 'switch': return classifySwitch(inv.args);
    case 'stash': return classifyStash(inv.args);
    default: return ALLOW;
  }
}

// ---------------------------------------------------------------------------
// git queries. Argument arrays only; every failure reads as "not known" (pass).
// ---------------------------------------------------------------------------

/**
 * The environment of every git process the hook starts.
 *
 * GIT_NO_LAZY_FETCH=1 switches off the lazy fetching of a missing object from a
 * promisor remote (a partial clone), so a revision check never reaches the
 * network. It is set through the environment and not through the --no-lazy-fetch
 * option on purpose: a git that does not know an option rejects the whole call,
 * and a failed revision check would read as "not a commit" and pass, whereas a
 * git that does not know an environment variable ignores it.
 *
 * External invariant (git's, not this file's): under today's inputs - git 2.44
 * or later, where the variable is documented, measured on git 2.54.0 - setting
 * it is equivalent to passing --no-lazy-fetch to each of the hook's git calls.
 * An older git ignores it and may still fetch lazily. Nothing here claims that
 * no git call can ever reach the network; it claims only that equivalence.
 */
function gitEnv() {
  const env = Object.assign({}, process.env, { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' });
  for (const key of GIT_LOCATION_ENV) delete env[key];
  return env;
}

/** The hook's git runner. env defaults to gitEnv(); tests may pass another. */
function makeGit(budgetEnd, envOverride) {
  const env = envOverride || gitEnv();
  return function git(dir, args) {
    const remaining = budgetEnd - Date.now();
    if (remaining <= 0) return null;
    let r;
    try {
      r = spawnSync('git', ['-c', 'core.fsmonitor=false', '-C', dir].concat(args), {
        encoding: 'utf8',
        env,
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: Math.min(GIT_CALL_TIMEOUT_MS, remaining),
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      });
    } catch (e) {
      return null;
    }
    if (!r || r.error || typeof r.status !== 'number') return null;
    return { status: r.status, stdout: r.stdout || '' };
  };
}

function realDir(p) {
  try {
    const real = fs.realpathSync(p);
    return fs.statSync(real).isDirectory() ? real : null;
  } catch (e) {
    return null;
  }
}

/**
 * A resolver of absolute paths, existing or not, to { real, exists }: the path with its
 * nearest existing ancestor made real; null when too long. Every directory on the way
 * is looked up once for the life of the resolver, and nothing below a missing one is.
 */
function makeRealTarget() {
  const known = new Map();
  return function realTarget(p) {
    if (p.length > MAX_PATH_CHARS) return null;
    const todo = [];
    let head = p;
    for (; !known.has(head); head = path.dirname(head)) {
      if (path.dirname(head) === head) known.set(head, { real: head, exists: true });
      else todo.push(head);
    }
    let at = known.get(head);
    while (todo.length > 0) {
      const next = todo.pop();
      const real = (at.real.endsWith(path.sep) ? at.real : at.real + path.sep) + path.basename(next);
      at = at.exists ? lookUp(real) : { real, exists: false };
      known.set(next, at);
    }
    return at;
  };
}

/** One entry of a directory whose own path is already real. */
function lookUp(p) {
  try {
    return { real: fs.lstatSync(p).isSymbolicLink() ? fs.realpathSync(p) : p, exists: true };
  } catch (e) {
    return { real: p, exists: false };
  }
}

/**
 * The effective directories of the `git worktree add` commands whose new worktree a
 * later move enters (T-1090); [] once expired() turns true. No git: the caller asks
 * which repository each directory belongs to. Adds are found by path, from the move's
 * target upwards, so the cost does not grow with adds times moves.
 */
function enteredAdds(moves, gits, expired) {
  const realTarget = makeRealTarget();
  const made = new Map(); // new path -> Map(effective directory -> index of its first add)
  for (let i = 0; i < gits.length; i++) {
    if (expired()) return [];
    const inv = parseGit(gits[i].dir, gits[i].words, WORKTREE_SUBCOMMAND, expired);
    const added = inv && inv.dir !== null ? worktreeAddPath(inv.args) : null;
    const base = added !== null ? realTarget(inv.dir) : null;
    if (!base || !base.exists) continue;
    const target = realTarget(path.resolve(base.real, added)); // git resolves its path from the real directory
    if (!target) continue;
    if (!made.has(target.real)) made.set(target.real, new Map());
    if (!made.get(target.real).has(inv.dir)) made.get(target.real).set(inv.dir, i);
  }
  if (made.size === 0) return [];
  const last = new Map(moves.map((move) => [move.dir, move.after])); // the last move to a directory has the most adds before it
  const dirs = new Set();
  for (const [moveDir, after] of last) {
    if (expired()) return [];
    const target = realTarget(moveDir);
    for (let p = target && target.real; p; p = path.dirname(p) === p ? null : path.dirname(p)) {
      for (const [dir, index] of made.get(p) || []) if (index < after) dirs.add(dir);
    }
  }
  return [...dirs];
}

/**
 * One value git printed: its output with only the final line break removed.
 * git prints a path unquoted, so a path may itself hold a line break; reading
 * line by line would cut it. Empty output, or output without the final line
 * break, is not a value git printed whole: null.
 */
function oneValue(stdout) {
  if (typeof stdout !== 'string' || !stdout.endsWith('\n')) return null;
  const v = stdout.slice(0, -1);
  return v.length > 0 ? v : null;
}

/** The real path of the repository's common dir for dir, or null. */
function commonDirOf(git, dir) {
  const r = git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!r || r.status !== 0) return null;
  const v = oneValue(r.stdout);
  return v ? realDir(v) : null;
}

/** True when dir is inside the primary checkout of the repository whose common dir is rootCommon. */
function isPrimaryCheckout(git, dir, rootCommon) {
  if (!realDir(dir)) return false;
  // One call per path, each read as one value. The first answer starts with the
  // fixed word `true` and its own line break, then the git dir as one value.
  const r = git(dir, ['rev-parse', '--is-inside-work-tree', '--path-format=absolute', '--git-dir']);
  if (!r || r.status !== 0 || !r.stdout.startsWith('true\n')) return false;
  const gitDirText = oneValue(r.stdout.slice('true\n'.length));
  if (!gitDirText) return false;
  const gitDir = realDir(gitDirText);
  const common = commonDirOf(git, dir);
  return gitDir !== null && gitDir === common && common === rootCommon;
}

/**
 * Which work tree holds dir: { gitDir, common } as real paths, null when git says
 * dir is in no work tree, undefined when that is not known (no such directory, or
 * a git call that did not finish).
 */
function workTreeOf(git, dir) {
  if (!realDir(dir)) return undefined;
  const r = git(dir, ['rev-parse', '--is-inside-work-tree', '--path-format=absolute', '--git-dir']);
  if (!r) return undefined;
  if (r.status !== 0 || !r.stdout.startsWith('true\n')) return null;
  const gitDirText = oneValue(r.stdout.slice('true\n'.length));
  const gitDir = gitDirText ? realDir(gitDirText) : null;
  const common = commonDirOf(git, dir);
  return gitDir && common ? { gitDir, common } : undefined;
}

/** Condition (a) of the Main Agent rule (T-1087): true when one of moves enters a linked worktree it may not stand in. */
function entersLinkedWorktree(git, moves, cwd, projectRoot) {
  const root = workTreeOf(git, projectRoot);
  if (!root) return false;
  let here; // asked only once a move turns out to enter a linked worktree
  let asked = false;
  for (const dir of new Set(moves)) {
    const target = workTreeOf(git, dir);
    if (!target || target.common !== root.common) continue; // outside any work tree, or another repository
    if (target.gitDir === target.common || target.gitDir === root.gitDir) continue; // the primary checkout, or the project root
    if (!asked) { here = workTreeOf(git, cwd); asked = true; }
    if (here === undefined) return false;
    if (here === null || here.gitDir !== target.gitDir) return true;
  }
  return false;
}

/** Condition (b) of the Main Agent rule (T-1090): true when a move enters a worktree the command itself adds. */
function entersAddedWorktree(git, moves, gits, projectRoot, expired) {
  const dirs = enteredAdds(moves, gits, expired);
  const root = dirs.length > 0 ? workTreeOf(git, projectRoot) : null;
  if (!root) return false;
  for (const dir of dirs) {
    if (expired()) return false;
    const from = workTreeOf(git, dir);
    if (from && from.common === root.common) return true;
  }
  return false;
}

/** Decide a { rev } classification in dir. */
function resolveRevision(git, dir, item) {
  const r = git(dir, ['rev-parse', '--verify', '--quiet', '--end-of-options', item.rev + '^{commit}']);
  if (r && r.status === 0) return REFUSE;
  if (!r) return ALLOW;
  if (!item.checkout) return ALLOW; // reset: not a commit, so a path
  // checkout: a path on disk or in the index is the path form.
  try {
    fs.lstatSync(path.resolve(dir, item.rev));
    return ALLOW;
  } catch (e) { /* not on disk */ }
  const tracked = git(dir, ['ls-files', '--error-unmatch', '--', item.rev]);
  if (!tracked) return ALLOW;
  if (tracked.status === 0) return ALLOW;
  if (item.noGuess) return ALLOW;
  // Neither a commit nor a path: `git checkout <name>` creates a branch from a
  // remote-tracking branch of that name (the guess mode), which moves HEAD.
  const refs = git(dir, ['for-each-ref', '--format=%(refname)', 'refs/remotes/']);
  if (!refs || refs.status !== 0) return ALLOW;
  const suffix = '/' + item.rev;
  return refs.stdout.split('\n').some((ref) => ref.startsWith('refs/remotes/') && ref.endsWith(suffix) && ref.length > 'refs/remotes/'.length + suffix.length) ? REFUSE : ALLOW;
}

// ---------------------------------------------------------------------------
// Decision.
// ---------------------------------------------------------------------------

/**
 * Decide one parsed payload. Returns the refusal line, or null to let the call
 * run. opts.git may replace the git runner (tests); opts.env the environment;
 * opts.budgetEnd the time at which the Main Agent rule's budget is spent.
 */
function decide(payload, projectRoot, opts) {
  const env = (opts && opts.env) || process.env;
  if (!isPlainObject(payload)) return null;
  if (payload.hook_event_name !== 'PreToolUse' || payload.tool_name !== 'Bash') return null;
  const subAgent = nonEmptyString(payload.agent_type) && nonEmptyString(payload.agent_id);
  const mainAgent = payload.agent_type === undefined && payload.agent_id === undefined;
  if (!subAgent && !mainAgent) return null;
  const input = payload.tool_input;
  if (!isPlainObject(input) || typeof input.command !== 'string') return null;
  const command = input.command;
  if (command.length === 0 || command.length > MAX_COMMAND_CHARS) return null;
  if (subAgent && !/(^|[^A-Za-z0-9_.-])git([^A-Za-z0-9_.-]|$)/.test(command)) return null;
  if (mainAgent && (!/(^|[^A-Za-z0-9_.-])(cd|pushd)([^A-Za-z0-9_.-]|$)/.test(command) || command.includes('CDPATH'))) return null;
  if (GIT_LOCATION_ENV.some((key) => nonEmptyString(env[key]))) return null;
  const cwd = payload.cwd;
  if (typeof cwd !== 'string' || cwd.includes('\0') || !path.isAbsolute(cwd) || !realDir(cwd)) return null;
  if (typeof projectRoot !== 'string' || !path.isAbsolute(projectRoot) || !realDir(projectRoot)) return null;

  const tokens = lex(command);
  if (!tokens) return null;
  if (mainAgent) {
    const gits = [];
    const all = topLevelMoves(tokens, path.resolve(cwd), gits);
    const moves = all.map((move) => move.dir).filter(realDir);
    if (moves.length === 0 && (all.length === 0 || gits.length === 0)) return null;
    const budgetEnd = (opts && opts.budgetEnd) || Date.now() + GIT_BUDGET_MS;
    const runner = (opts && opts.git) || makeGit(budgetEnd);
    if (moves.length > 0 && entersLinkedWorktree(runner, moves, cwd, projectRoot)) return MAIN_AGENT_CD_REFUSAL;
    return entersAddedWorktree(runner, all, gits, projectRoot, () => Date.now() >= budgetEnd) ? MAIN_AGENT_CD_REFUSAL : null;
  }
  const invocations = guardedInvocations(tokens, path.resolve(cwd));
  if (!invocations) return null;

  // Classify without git first: a form that is always allowed costs no process.
  const candidates = [];
  for (const inv of invocations) {
    if (inv.dir === null) continue;
    const verdict = classify(inv);
    if (verdict !== ALLOW) candidates.push({ inv, verdict });
  }
  if (candidates.length === 0) return null;

  const git = (opts && opts.git) || makeGit(Date.now() + GIT_BUDGET_MS);
  const rootCommon = commonDirOf(git, projectRoot);
  if (!rootCommon) return null;
  const primary = new Map();
  // Every candidate is examined; the git budget is the only bound (past it every
  // git call answers null, which reads as "not the primary checkout": pass).
  for (const { inv, verdict } of candidates) {
    if (!primary.has(inv.dir)) primary.set(inv.dir, isPrimaryCheckout(git, inv.dir, rootCommon));
    if (!primary.get(inv.dir)) continue;
    const final = verdict === REFUSE ? REFUSE : resolveRevision(git, inv.dir, verdict);
    if (final === REFUSE) return refusalText(inv.sub);
  }
  return null;
}

/**
 * Read all of stdin and hand the text to done(), or exit 0 silently when the
 * deadline passes first, stdin errors, closes without ending, or grows past
 * MAX_STDIN_BYTES. process.stdin (a stream) is used for the reason given in
 * mavp-turn-notice-hook.js: a blocking read of fd 0 can hang at exit on a socket.
 */
function readStdin(deadlineMs, done) {
  let settled = false;
  let size = 0;
  const giveUp = () => {
    settled = true;
    process.exit(0);
  };
  const timer = setTimeout(giveUp, deadlineMs);
  try {
    const chunks = [];
    const input = process.stdin;
    input.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_STDIN_BYTES) { giveUp(); return; }
      chunks.push(chunk);
    });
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
    const projectRoot = process.argv[2];
    readStdin(STDIN_DEADLINE_MS, (text) => {
      try {
        let payload;
        try { payload = JSON.parse(text); } catch (e) { return; }
        const refusal = decide(payload, projectRoot);
        if (refusal) {
          // exitCode, not exit(): the stderr write must be flushed before the process ends.
          process.stderr.write(refusal + '\n');
          process.exitCode = 2;
        }
      } catch (e) {
        process.exitCode = 0; // never fail closed on an internal error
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

module.exports = {
  STDIN_DEADLINE_MS, REFUSAL_CLASSES, refusalText, MAIN_AGENT_CD_REFUSAL, lex, guardedInvocations, topLevelMoves, classify, decide,
  gitEnv, makeGit,
};
