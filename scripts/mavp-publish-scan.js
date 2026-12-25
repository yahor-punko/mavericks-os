#!/usr/bin/env node
// mavp-publish-scan.js — pre-publish secret and private-reference re-scan gate (T-277).
//
// Runs against an already-ASSEMBLED publish tree (the output directory produced
// by scripts/mavp-publish-assemble.js — T-332), not against the source repo.
// Recursively scans every file in that tree and reports any line matching a
// secret/private-reference pattern, with file path + line number + category.
//
// Exit 0  = zero findings (clean).
// Exit 1  = one or more findings (printed to stdout before exit).
//
// No external dependencies — uses only Node's `fs` and `path`.
//
// Usage:
//   node scripts/mavp-publish-scan.js <assembled-dir> [--private-names name1,name2,...]
//
// Private-repo-name detection is RUNTIME-SUPPLIED, not hardcoded. This
// scanner ships as public source, so it must never contain the owner's
// private project/repo names as literals — that would both (a) leak those
// names into the public repo via the scanner's own source, and (b) be
// useless to any other adopter whose private names differ.
//
//   --private-names name1,name2,...   list separated by commas or line breaks, checked first
//   MAVP_PRIVATE_NAMES=name1,name2,...  env var fallback if the flag is absent
//
// If neither is supplied, the "Private repo name" category is simply
// inactive for that run (a note is printed) — every other category (secret
// token shapes, /Users/ paths, emails) remains always-on and unaffected.
//
// T-1012: the flag, when it IS present, must carry at least one usable name,
// may be given only once, and may not be followed by a dash-led token or
// carry an entry that does not begin with a letter, digit or underscore. An
// unknown token or a second positional is refused. Each of those used to be
// ignored, which switched the private-name category off without a word. A
// refusal never prints a names value; the success line states whether the
// private-name category was on and how many names it carried (never which).
//
// A supplied name ending in `-` (e.g. `acme-`) is treated as a prefix and
// matches any following identifier characters (e.g. `acme-web`); any other
// supplied name is matched as a whole word (case-insensitive).

'use strict';

const fs = require('node:fs');
const path = require('node:path');

// ---------------------------------------------------------------------------
// Detection categories (always-on)
// ---------------------------------------------------------------------------
//
// Each category has a name and one or more regexes. A line is flagged once
// per category per match. Regexes are re-created per line (via a factory) so
// global-flag `lastIndex` state never leaks across lines/files.
//
// Deliberately contains NO owner-specific private names — only generic
// secret-token shapes, path patterns, and email syntax that are safe to ship
// as public source.

const BASE_CATEGORIES = [
  {
    name: 'EXA token',
    regexes: [
      // literal exa_-prefixed key shape
      () => /\bexa_[A-Za-z0-9]{16,}\b/g,
      // EXA_API_KEY assigned an actual value (not a $VAR ref or <placeholder>)
      () => /\bEXA_API_KEY\b\s*[=:]\s*["']?([A-Za-z0-9_\-]{16,})["']?/g,
    ],
  },
  {
    name: 'SaaS live/test secret-key token',
    regexes: [
      // Subscription/SaaS-platform secret-key shape: <visibility>_<env>_<token>
      // (e.g. public_live_xxx, secret_test_xxx). Shape-based only — no
      // vendor/company name is hardcoded here by design (see file header).
      () => /\b(?:public|secret)_(?:live|test)_[A-Za-z0-9]{10,}\b/g,
    ],
  },
  {
    name: 'Figma personal token',
    regexes: [() => /\bfigd_[A-Za-z0-9_-]{20,}\b/g],
  },
  {
    name: 'AWS access key',
    regexes: [() => /\bAKIA[0-9A-Z]{16}\b/g],
  },
  {
    name: 'PEM private key header',
    regexes: [() => /-----BEGIN\s+(?:[A-Z0-9]+\s+)?PRIVATE KEY-----/g],
  },
  {
    name: 'Generic high-entropy secret assignment',
    regexes: [
      // key/token/secret/api-key/access-key = <20+ char real-looking value>.
      // Character class deliberately excludes `$` and `<` so env-var refs
      // (`$EXA_API_KEY`) and doc placeholders (`<EXA_API_KEY>`) never match —
      // this is a detection-precision measure, not a private-content allow-list.
      () =>
        /\b(?:api[_-]?key|apikey|access[_-]?key|secret|token)\b\s*[=:]\s*["']?([A-Za-z0-9_\-/+]{20,})["']?/gi,
    ],
  },
  {
    name: 'Absolute /Users/ path',
    regexes: [() => /\/Users\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*/g],
  },
  {
    name: 'Email address',
    regexes: [() => /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g],
  },
];

// ---------------------------------------------------------------------------
// Allow-list — built EMPIRICALLY by running the scanner's email regex against
// a freshly assembled clean tree (see T-277 dev evidence) and reviewing every
// match. Each entry below is an intentional, deliberately public identifier
// that is expected to ship. Nothing else is allow-listed for any category —
// token shapes and /Users/ paths are never allow-listed (per T-277 brief:
// they should never legitimately appear in the ship set).
const EMAIL_ALLOWLIST = new Set([
  // Maintainer's public OSS contact address, intentionally published in
  // SECURITY.md (security contact) and CODE_OF_CONDUCT.md (enforcement
  // contact) so external reporters/contributors can reach a real human.
  'yahorpunko@gmail.com',
  // RFC-2606/6761 reserved (.invalid) dummy address used as the throwaway
  // git-commit author in mavp-operator-demo.js's session-phase fixture
  // seeding — deliberately non-resolvable, never a real address. (Also
  // subsumed by RESERVED_EXAMPLE_DOMAINS/RESERVED_EXAMPLE_TLD_SUFFIXES
  // below; kept explicit here for documentation clarity.)
  'demo@example.invalid',
]);

// RFC 2606 ("Reserved Top Level DNS Names") and RFC 6761 ("Special-Use
// Domain Names") permanently reserve example.com/.net/.org and the
// .invalid/.test/.example/.localhost TLDs as non-routable documentation
// placeholders — no real or private address can ever be hosted there. Any
// local-part@ these domains is therefore safe to allow-list wholesale
// instead of requiring a one-off exact-string EMAIL_ALLOWLIST entry per new
// throwaway dummy address, which eliminates a recurring release-blocker:
// each new test fixture email (e.g. test@example.com) previously tripped
// the publish-scan email gate until manually allow-listed.
const RESERVED_EXAMPLE_DOMAINS = new Set(['example.com', 'example.net', 'example.org']);
const RESERVED_EXAMPLE_TLD_SUFFIXES = ['.invalid', '.test', '.example', '.localhost'];

function isReservedExampleDomain(domain) {
  const lowerDomain = domain.toLowerCase();
  if (RESERVED_EXAMPLE_DOMAINS.has(lowerDomain)) {
    return true;
  }
  return RESERVED_EXAMPLE_TLD_SUFFIXES.some((suffix) => lowerDomain.endsWith(suffix));
}

function isAllowed(categoryName, matchText) {
  if (categoryName === 'Email address') {
    const lowerMatch = matchText.toLowerCase();
    if (EMAIL_ALLOWLIST.has(lowerMatch)) {
      return true;
    }
    const atIndex = lowerMatch.lastIndexOf('@');
    if (atIndex === -1) {
      return false;
    }
    const domain = lowerMatch.slice(atIndex + 1);
    return isReservedExampleDomain(domain);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Runtime-supplied private-repo-name detection
// ---------------------------------------------------------------------------

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// A private name is only useful to the detector if it can ever match the
// word-boundary-anchored (`\b...\b`) regex buildPrivateNameRegexes builds
// for it. A name made up entirely of non-word characters (three asterisks, a
// lone dot, a bare hyphen — anything with no [A-Za-z0-9_]) can never satisfy
// a `\b` boundary against any real text, so accepting it as a "name" would
// silently disable detection for that entry while it still counts as a
// non-empty, well-formed-looking item to any caller that only checks
// list length (T-510). This is deliberately "must contain at least one word
// character", NOT "must contain no punctuation" — the latter would also
// reject this project's real trailing-hyphen prefix form (a name ending in
// `-`, used to match a family of repo names, e.g. `acme-`), which has
// exactly one non-word character but plenty of word characters before it
// and must keep working unmodified. Single source of truth for the rule —
// used by both parsePrivateNamesList (parse-time refusal, the primary
// enforcement point) and buildPrivateNameRegexes (defense in depth, in case
// a caller ever builds regexes from a list that bypassed the parser).
function isUsablePrivateName(name) {
  return /\w/.test(name);
}

// Builds one regex factory per supplied name. Names ending in `-` are
// treated as a prefix (e.g. `acme-` matches `acme-web`, `acme-locker`,
// ...); all other names are matched as a whole word. Punctuation-only names
// (see isUsablePrivateName above) are filtered out here too, even though
// parsePrivateNamesList already refuses them upstream — this keeps the two
// call sites unable to disagree by construction rather than by convention.
function buildPrivateNameRegexes(names) {
  return names
    .map((raw) => raw.trim())
    .filter(Boolean)
    .filter(isUsablePrivateName)
    .map((name) => {
      if (name.endsWith('-')) {
        const escapedPrefix = escapeRegex(name);
        return () => new RegExp(`\\b${escapedPrefix}[a-z0-9-]*\\b`, 'gi');
      }
      const escaped = escapeRegex(name);
      return () => new RegExp(`\\b${escaped}\\b`, 'gi');
    });
}

// The separators of a private-names list (T-1068, T-1078): a comma, or a line
// break, so a names file written one name per line parses into one entry per
// line. The line breaks are LF, CR LF, a lone CR, and also the line separator
// (U+2028), the paragraph separator (U+2029), the next-line control (U+0085),
// the vertical tab and the form feed, which editors, other platforms and pasted
// text produce and which would otherwise leave two names as ONE entry that
// passes the usable-name check and can match no scanned line. A CR LF pair is
// ONE separator, so a Windows-written file does not gain an empty piece per
// line. Single definition: the parser, its refusal message and
// findInvalidNamesEntryPosition() all count over the pieces this function
// returns, so the positions they print cannot drift from what the parser
// produced. Empty and padded pieces are kept (the trim and the empty filter are
// the parser's); only the cutting lives here.
function splitPrivateNamesPieces(raw) {
  return String(raw).split(/\r\n|[,\r\n\u2028\u2029\u0085\v\f]/);
}

// True when an entry holds a control character (Unicode category Cc), such as a
// tab or a NUL inside a name, or an invisible format character (category Cf:
// the zero-width space, the word joiner, the right-to-left override, a byte
// order mark inside a name and the like). The splitter removes the line-break
// controls, so what can still reach this check after splitting and trimming is
// such a character INSIDE an entry. It would glue two names into one dead entry
// (a zero-width space between two names reads as one name to a human and
// matches no scanned line), so the entry is refused by position exactly as a
// punctuation-only entry is (T-1078). A leading or trailing byte order mark is
// removed by trim() before this check; ordinary spaces (category Zs) inside a
// multi-word name are not matched and stay allowed.
function hasControlCharacter(entry) {
  return /[\p{Cc}\p{Cf}]/u.test(entry);
}

// The one refusal rule over a trimmed, non-empty entry: no ASCII word character
// (isUsablePrivateName) or a control or invisible format character inside it. Used by the parser;
// findInvalidNamesEntryPosition() applies its stricter first-character rule
// beside the same control-character check.
function isRefusedNamesEntry(entry) {
  return !isUsablePrivateName(entry) || hasControlCharacter(entry);
}

// Splits/trims/filters a raw private-names string (entries separated by commas
// or line breaks, see splitPrivateNamesPieces above) into an
// array of non-empty, trimmed names. This is the SINGLE SOURCE OF TRUTH for
// that parsing (T-511) — scripts/mavp-publish-build.js imports this exact
// function for its own mandatory-flag gate instead of carrying a duplicate
// copy, so the gate and the scanner's actual detection can never disagree on
// what counts as a valid name. Exported below alongside resolvePrivateNames.
// This function does NOT know about the MAVP_PRIVATE_NAMES env-var fallback
// (that policy lives only in resolvePrivateNames, which this repo's build
// script deliberately does not use — see the file header of
// mavp-publish-build.js on why the mandatory-flag gate stays argv-only).
//
// THROWS (T-510, T-1078) when any entry, after trim, is non-empty but
// punctuation-only (see isUsablePrivateName above), or still holds a control
// character such as a tab inside a name (see hasControlCharacter above) — e.g. "good-name,***" throws rather than
// silently returning ["good-name"]. This is a deliberate fail-closed choice,
// not a silent-drop: a mixed list is exactly the case where an operator is
// least likely to notice a silently narrowed detection set (a purely
// degenerate value like "***" alone would already be caught downstream by
// the mandatory-flag empty-list gate in mavp-publish-build.js, so the only
// behavior this predicate needs to add is catching the MIXED case, and
// refusing loudly there is consistent with how that empty-list gate already
// treats degenerate input — fail closed, not quietly narrowed). Both call
// sites (the build script's mandatory-flag gate and the scanner's own
// main()) must catch this and exit non-zero with the message rather than
// let it propagate as an uncaught exception.
function parsePrivateNamesList(raw) {
  if (!raw) return [];
  const names = splitPrivateNamesPieces(raw)
    .map((n) => n.trim())
    .filter(Boolean);
  const unusable = names.filter(isRefusedNamesEntry);
  if (unusable.length > 0) {
    // T-1038: the refused entries are NEVER printed. An entry written wholly in
    // a non-ASCII script has no ASCII word character and lands here, so echoing
    // the entry would print a real private name (at publish, at scan and, from
    // the pre-commit guard's fail-open warning, on every commit). Only the
    // 1-based positions are reported, counted over the pieces between commas and
    // line breaks exactly as findInvalidNamesEntryPosition() counts them. The names can come
    // from the command line, the environment variable or the names file, so the
    // text does not name --private-names as the only source.
    const positions = [];
    splitPrivateNamesPieces(raw).forEach((piece, i) => {
      const entry = piece.trim();
      if (entry !== '' && isRefusedNamesEntry(entry)) positions.push(i + 1);
    });
    throw new Error(
      `parsePrivateNamesList: refusing the private-name entries at ${describePositions(positions)} ` +
        '(counted over the pieces between commas and line breaks; the entries themselves are not shown) — they hold no ' +
        'ASCII letter, digit or underscore (for example punctuation-only entries, or entries written wholly ' +
        'in a non-ASCII script) or they hold a control or invisible format character (for example a tab or a zero-width space inside a name), so they cannot match the word-boundary-anchored detection regex and ' +
        'accepting them would silently disable detection for that entry. Remove or fix those entries in the ' +
        'names list that was read (the --private-names value, the MAVP_PRIVATE_NAMES variable or the ' +
        'private-names file).'
    );
  }
  return names;
}

// "position 2", "positions 2 and 3", "positions 1, 2 and 3".
function describePositions(positions) {
  if (positions.length === 1) return `position ${positions[0]}`;
  return `positions ${positions.slice(0, -1).join(', ')} and ${positions[positions.length - 1]}`;
}

// Resolves the private-name list: --private-names flag takes precedence
// over MAVP_PRIVATE_NAMES env var. Returns [] if neither is supplied.
function resolvePrivateNames(cliValue) {
  const raw = cliValue !== null && cliValue !== undefined ? cliValue : process.env.MAVP_PRIVATE_NAMES;
  return parsePrivateNamesList(raw);
}

// ---------------------------------------------------------------------------
// Category-set assembly — the SINGLE source of truth (T-523)
// ---------------------------------------------------------------------------

const PRIVATE_NAME_CATEGORY = 'Private repo name';

// Returns the complete detection category set for a run: every always-on
// BASE_CATEGORIES entry, plus the runtime-supplied private-repo-name category
// when at least one usable name was supplied (see isUsablePrivateName /
// buildPrivateNameRegexes above for what "usable" means — a name that can
// never match is not silently counted as active detection).
//
// This is the ONE definition of the category set, and it exists so two
// callers cannot disagree about what a finding is: main() below uses it for
// the assembled-tree scan, and scripts/mavp-publish-build.js imports it to
// scan the composed mirror commit message (T-523) — a second publication
// channel that must be gated by the IDENTICAL set, not by a lookalike copy.
// A duplicated security-relevant definition in this pipeline has already had
// to be de-duplicated once (T-511, parsePrivateNamesList) precisely because
// the copies could drift apart unnoticed.
//
// Pure by design: no logging, no process.exit, no filesystem access, so any
// caller (CLI, another script, a test) can build the set without side
// effects. The CLI-only "detection disabled" NOTE stays in main() — that is a
// reporting concern, not part of the category set.
function buildCategories(privateNames) {
  const categories = BASE_CATEGORIES.slice();
  const names = Array.isArray(privateNames) ? privateNames : [];
  const regexes = buildPrivateNameRegexes(names);
  if (regexes.length > 0) {
    categories.push({ name: PRIVATE_NAME_CATEGORY, regexes });
  }
  return categories;
}

// ---------------------------------------------------------------------------
// Shared command-line helpers (T-1012) — used by this script's own parseArgs()
// and by the parseArgs() of mavp-publish-build.js and mavp-publish-release.js,
// so the three command lines cannot drift apart on what counts as flag-shaped,
// how an offending token is shown, or what reaches the lock record.
// ---------------------------------------------------------------------------

// A token is dash-led when its first character, once leading whitespace and
// Unicode format characters (category Cf: the zero-width space and joiners, the
// byte-order mark, the bidirectional marks and the like) are looked through, is
// any Unicode dash punctuation (category Pd: the ASCII hyphen, en and em dashes,
// the non-breaking hyphen, the figure dash, the full-width hyphen-minus and the
// rest), the minus sign, the soft hyphen or the hyphen bullet. The soft hyphen
// is itself a format character; it is excluded from the look-through so that it
// still counts as a dash. The ASCII hyphen alone is not enough: an en-dash-led
// token typed or pasted from formatted text looks like a flag to a person and
// would otherwise be read as a names value or a directory, and a zero-width
// space in front of a flag hides it from the same check.
// One class, not two alternatives: U+FEFF is both whitespace and a format
// character, so `(?:\\s|\\p{Cf})*` matched it two ways and backtracked
// exponentially on a long run followed by a non-dash. The soft hyphen is
// carved out of the class with a lookahead, which consumes nothing.
const LEADING_SKIPPABLE = '(?:(?!\\u00AD)[\\s\\p{Cf}])*';
const DASH_LED_PATTERN = new RegExp(`^${LEADING_SKIPPABLE}[\\p{Pd}\\u2212\\u00AD\\u2043]`, 'u');
const LEADING_SKIPPABLE_PATTERN = new RegExp(`^${LEADING_SKIPPABLE}`, 'u');

function isDashLed(token) {
  return typeof token === 'string' && DASH_LED_PATTERN.test(token);
}

const ECHO_MAX_CHARS = 40;
// The only text kept after an equals sign: a boolean word, as in a mistyped
// `--dry-run=true`. Anything else after the first equals sign is dropped.
const BOOLEAN_WORD_PATTERN = /^(?:true|false|yes|no|on|off|0|1)$/i;

// The characters a flag name is made of: letters, digits, underscore and dashes
// (any of the dashes the dash-led predicate recognises). The character classes
// below are single, non-overlapping classes (no nested or alternated quantifier),
// so none of them can backtrack badly.
const FLAG_NAME_CHARS = '[\\p{L}\\p{N}_\\p{Pd}\\u2212\\u00AD\\u2043]';
const FLAG_NAME_PREFIX_PATTERN = new RegExp(`^${FLAG_NAME_CHARS}*`, 'u');
const NOT_A_PLAIN_WORD_PATTERN = new RegExp(`[^\\p{L}\\p{N}_\\p{Pd}\\u2212\\u00AD\\u2043]`, 'u');

// Renders an offending command-line token for an error message, ready to print
// (quoted). The point is that a mistyped names flag must not print the names
// list the operator typed with it, however its names are separated (comma,
// semicolon, pipe, colon, slash, whitespace, equals sign or anything else), so:
//   - a dash-led token is shown as its flag name only, cut at the first
//     character that is not a letter, digit, underscore or dash; the one text
//     kept after an equals sign is a boolean word, as in a mistyped
//     `--dry-run=true`;
//   - any other token is shown only when it is a single plain word (letters,
//     digits, underscore, dashes); one holding any other character, which could
//     be a separator between names, is not shown at all;
//   - what is shown is cut at 40 characters.
// A lone word is the named residual: one name typed alone is indistinguishable
// from a stray word and can still be shown.
// `valueSlot` is for a token that sits where a names value was expected (the
// token after the names flag): there a dash-led token is shown only when it is
// nothing but a flag name, because anything after the name part is more likely
// the start of a names list than a mistyped flag.
function describeOffendingToken(token, valueSlot) {
  const text = String(token).replace(LEADING_SKIPPABLE_PATTERN, '');
  let shown;
  if (isDashLed(text)) {
    shown = FLAG_NAME_PREFIX_PATTERN.exec(text)[0];
    const rest = text.slice(shown.length);
    if (valueSlot && rest !== '') {
      return '(text withheld: it may hold a names list)';
    }
    if (rest.startsWith('=') && BOOLEAN_WORD_PATTERN.test(rest.slice(1))) {
      shown = text;
    }
  } else {
    if (NOT_A_PLAIN_WORD_PATTERN.test(text)) {
      return '(text withheld: it may hold a names list)';
    }
    shown = text;
  }
  return JSON.stringify(Array.from(shown).slice(0, ECHO_MAX_CHARS).join(''));
}

// True for a token that looks like a (misspelt) names flag; the parsers use it
// to stop echoing positionals once a names flag has been seen on the line.
function looksLikeNamesFlag(token) {
  if (!isDashLed(token)) return false;
  const flagPart = String(token).split('=')[0];
  return /private|names/i.test(flagPart);
}

// Checks a command-line names value. Returns null when every non-empty entry
// begins with an ASCII letter, digit or underscore (the only first characters a
// private name can match on: detection is word-boundary anchored) and holds no
// control character (T-1078), otherwise
// the 1-based position of the first entry that fails either, counted over the
// pieces between commas and line breaks (splitPrivateNamesPieces, the pieces the
// parser itself produces). Only the position is ever reported, never the entry.
// Command line only: parsePrivateNamesList() and resolvePrivateNames() are
// deliberately left alone, so the environment-variable path, the pre-commit
// guard and the operator commands keep their behaviour.
function findInvalidNamesEntryPosition(raw) {
  if (typeof raw !== 'string') return null;
  const pieces = splitPrivateNamesPieces(raw);
  for (let i = 0; i < pieces.length; i++) {
    const entry = pieces[i].trim();
    if (entry !== '' && (!/^\w/.test(entry) || hasControlCharacter(entry))) return i + 1;
  }
  return null;
}

function describeInvalidNamesEntry(flag, position) {
  return (
    `${flag} entry ${position} does not begin with an ASCII letter, digit or underscore, or holds a control or invisible format character — refusing ` +
    '(only its position is shown, never the entry; a private name is matched on a word boundary, ' +
    'so an entry that begins with any other character is found only where it directly follows an ASCII ' +
    'letter, digit or underscore, which is almost never what is meant).'
  );
}

function describeRepeatedFlag(flag) {
  return `${flag} is repeated — it was given more than once; refusing to guess which value is meant (neither value is shown).`;
}

// The message for a surplus positional argument. When the line carries anything
// that looks like a names flag, or the token itself cannot be a plain word, the
// token is not shown at all: it is most likely the names list that a mistyped
// or empty names flag left behind as a positional.
function describeSurplusArgument(argv, token, position, expected) {
  if (argv.some(looksLikeNamesFlag)) {
    return (
      `unrecognised extra argument (positional argument ${position}) — expected ${expected}; ` +
      'its text is not shown because it may be a names list.'
    );
  }
  return `unrecognised extra argument ${describeOffendingToken(token)} — expected ${expected}.`;
}

const LOCK_ARGV_NAMES_PLACEHOLDER = '<private names withheld>';

// The argv recorded in the publish lock's metadata file (and printed back when
// another run contends for the lock) must not carry the names value: the lock
// file sits next to the clone directory and its text is shown to whoever
// contends. Returns a copy with the value of the names flag, in either form,
// replaced by a fixed placeholder; everything else is kept as typed.
function buildLockArgv(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--private-names') {
      out.push(arg);
      if (i + 1 < argv.length) {
        out.push(LOCK_ARGV_NAMES_PLACEHOLDER);
        i++;
      }
    } else if (typeof arg === 'string' && arg.startsWith('--private-names=')) {
      out.push(`--private-names=${LOCK_ARGV_NAMES_PLACEHOLDER}`);
    } else {
      out.push(arg);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// CLI argument parsing
// ---------------------------------------------------------------------------

// T-1012: the parser used to ignore an unknown token, take ANY next token as
// the names value and keep only the last of two names flags, so a typo could
// quietly switch private-name detection off. It now records the FIRST problem
// in `argError` (main() refuses on it before touching the filesystem) and
// reports whether the names flag was present at all.
function parseArgs(argv) {
  const positional = [];
  let privateNames = null;
  let namesFlagGiven = false;
  let argError = null;

  function noteError(message) {
    if (argError === null) argError = message;
  }

  function setNames(value) {
    if (namesFlagGiven) noteError(describeRepeatedFlag('--private-names'));
    namesFlagGiven = true;
    privateNames = value;
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--private-names') {
      const next = argv[i + 1];
      if (isDashLed(next)) {
        noteError(
          `--private-names requires a value, but the next argument is ${describeOffendingToken(next, true)}, which ` +
            'begins with a dash and is taken to be a flag — refusing to read a flag as the names value.'
        );
      }
      setNames(next || '');
      i++;
    } else if (arg.startsWith('--private-names=')) {
      setNames(arg.slice('--private-names='.length));
    } else if (isDashLed(arg)) {
      noteError(`unrecognised argument ${describeOffendingToken(arg)} — this command defines no such flag.`);
    } else {
      positional.push(arg);
      if (positional.length > 1) {
        noteError(
          describeSurplusArgument(argv, arg, positional.length, 'exactly one positional argument (<assembled-dir>)')
        );
      }
    }
  }

  return {
    targetDir: positional[0],
    privateNames,
    namesFlagGiven,
    argError,
  };
}

// ---------------------------------------------------------------------------
// File walking
// ---------------------------------------------------------------------------

// Both the assembler (mavp-publish-assemble.js) and the overlay deliberately
// preserve tracked symlinks as symlinks rather than copying their target's
// content, so a symlink entry in the assembled tree is itself something that
// can carry a private reference — its TARGET STRING (e.g. a relative `../`
// escape into a private sibling directory, or an absolute home-directory
// filesystem path) ships to the public tree exactly as written. Record symlink entries
// separately from regular files (`type: 'symlink'` vs `type: 'file'`) so the
// caller can scan the target string via readlinkSync (see scanSymlinkTarget
// below) instead of dereferencing the link to read what it points at.
// Dereferencing would let the scan wander outside the assembled tree
// entirely — its own hazard — which is why this walk never follows a
// symlink to recurse into or read through it, only records its presence.
function walk(dir, out) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      out.push({ path: full, type: 'symlink' });
    } else if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.isFile()) {
      out.push({ path: full, type: 'file' });
    }
  }
  return out;
}

// Heuristic binary-file detection: read the first chunk and check for a NUL
// byte. Binary files (images, etc.) are skipped — they cannot contain the
// text patterns we look for and may not decode cleanly as UTF-8.
function isBinary(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(8192);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    for (let i = 0; i < bytesRead; i++) {
      if (buf[i] === 0) return true;
    }
    return false;
  } catch {
    return true; // unreadable -> treat as skip-worthy
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

// Runs every detection category's regexes against a single string of text
// (a file line, or — for symlinks — the link's target string) and pushes
// any non-allow-listed match to `findings`. `lineNo` is `null` for a
// symlink-target scan (there is no line concept for a single target string);
// callers pass a real 1-based line number for actual file content.
function scanTextAgainstCategories(filePath, lineNo, text, findings, categories) {
  for (const category of categories) {
    for (const makeRegex of category.regexes) {
      const re = makeRegex();
      let m;
      while ((m = re.exec(text)) !== null) {
        const matchText = m[0];
        if (isAllowed(category.name, matchText)) continue;
        findings.push({
          file: filePath,
          line: lineNo,
          category: category.name,
          match: redact(matchText),
        });
        if (m[0].length === 0) re.lastIndex++; // guard against zero-width match loops
      }
    }
  }
}

function scanFile(filePath, findings, categories) {
  if (isBinary(filePath)) return;

  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return; // unreadable as text — skip
  }

  const lines = content.split(/\r\n|\r|\n/);

  for (let i = 0; i < lines.length; i++) {
    scanTextAgainstCategories(filePath, i + 1, lines[i], findings, categories);
  }
}

// Scans a symlink's TARGET STRING (via readlinkSync — never dereferenced,
// never followed) through the same detection categories used for file
// content. A symlink target is just a string the publish tree ships
// verbatim, so it is subject to exactly the same private-reference/secret
// categories as any other shipped text, rather than a bespoke category of
// its own — see the file-walking comment above `walk()` for why dereferencing
// is deliberately never attempted here.
function scanSymlinkTarget(filePath, findings, categories) {
  let target;
  try {
    target = fs.readlinkSync(filePath);
  } catch {
    return; // unreadable link — skip
  }
  scanTextAgainstCategories(filePath, null, target, findings, categories);
}

// ---------------------------------------------------------------------------
// Entry-path scanning (T-601)
// ---------------------------------------------------------------------------
//
// Before T-601, every detection category ran against file CONTENTS
// (scanFile) and symlink TARGET strings (scanSymlinkTarget), but never
// against an entry's own tree-relative PATH string. A ship-classified file
// whose NAME embeds a private repo name (or any other detectable shape)
// would therefore publish completely undetected — the file's bytes could be
// perfectly clean while its path alone leaked. scanEntryPath closes that
// gap by running the same category set against the path text.
//
// `PATH_LOCATION_MARKER` is passed as the `lineNo` argument to
// scanTextAgainstCategories (which stores whatever it is given verbatim on
// `finding.line`) instead of a real line number or the `null` used for
// symlink-target findings — this keeps a path finding trivially
// distinguishable from both a content finding (numeric line) and a
// symlink-target finding (`null`), without changing
// scanTextAgainstCategories' signature or its existing callers' behavior.
//
// Two parameters instead of one (unlike scanSymlinkTarget, which derives its
// own text via readlinkSync from a single path): `identityPath` is what gets
// attributed to the finding's `file` field (kept consistent with every other
// finding shape so callers/renderers that do path.relative(root, f.file)
// keep working unmodified), while `relPath` is the actual TEXT scanned — the
// tree-relative path string, never the full filesystem path (scanning the
// full path would spuriously match "Absolute /Users/ path" on every single
// entry in a locally-assembled tree). This split also suits a commit-time
// consumer (T-600) that has no assembled tree at all: it can pass the same
// repo-relative staged-file path string for both arguments, since there is
// no separate "full disk path" concept for it to track.
const PATH_LOCATION_MARKER = 'file path';

function scanEntryPath(identityPath, relPath, findings, categories) {
  scanTextAgainstCategories(identityPath, PATH_LOCATION_MARKER, relPath, findings, categories);
}

// Redact long matches in reported output so the gate's own console output
// does not become a secondary leak vector; short/structural matches
// (paths, repo names, emails) are shown in full since they are not secrets.
function redact(text) {
  if (text.length <= 12) return text;
  return `${text.slice(0, 6)}…${text.slice(-4)} (len ${text.length})`;
}

function printUsage() {
  console.error(
    'Usage: node scripts/mavp-publish-scan.js <assembled-dir> [--private-names name1,name2,...]\n' +
      '\n' +
      '  <assembled-dir>       directory produced by mavp-publish-assemble.js\n' +
      '  --private-names LIST  private repo/project names, separated by commas\n' +
      '                        or line breaks, to detect (e.g.\n' +
      '                        "acme-,foobar,widgetco"). A name\n' +
      '                        ending in "-" matches as a prefix. Falls back\n' +
      '                        to the MAVP_PRIVATE_NAMES env var if omitted.\n' +
      '                        If neither is supplied, private-repo-name\n' +
      '                        detection is disabled for the run. Given with\n' +
      '                        no usable name, given twice, or followed by a\n' +
      '                        dash-led token, it is refused.'
  );
}

function main() {
  const { targetDir, privateNames: privateNamesArg, namesFlagGiven, argError } = parseArgs(process.argv.slice(2));

  // T-1012: an argument this command does not define, a repeated or flag-shaped
  // names value, or a bad names entry refuses the run before the filesystem is
  // touched. The message never carries a names value (see describeOffendingToken).
  if (argError) {
    printUsage();
    console.error(`\nERROR: ${argError}`);
    process.exit(1);
  }

  if (!targetDir) {
    printUsage();
    process.exit(1);
  }

  // T-1012: a names flag that is present must carry a usable name. Before this
  // check an empty value (or commas only, or the flag as the final token) fell
  // through to a "detection disabled" note and exit 0, which is how a
  // private-name scan was quietly switched off. Absent flag: unchanged.
  if (namesFlagGiven) {
    let given;
    try {
      given = parsePrivateNamesList(privateNamesArg);
    } catch (err) {
      console.error(`ERROR: ${err.message}`);
      process.exit(1);
    }
    if (given.length === 0) {
      console.error(
        'ERROR: --private-names was given without a usable name — an empty value, commas and line breaks only, or the flag ' +
          'as the last argument. Refusing: this would switch private-name detection off. Supply at least one ' +
          'name, or leave the flag out (and MAVP_PRIVATE_NAMES unset) to run without that category.'
      );
      process.exit(1);
    }
    // The entry rule runs AFTER the parser above, so a punctuation-only entry
    // keeps the parser's own explanatory refusal.
    const badPosition = findInvalidNamesEntryPosition(privateNamesArg);
    if (badPosition !== null) {
      console.error(`ERROR: ${describeInvalidNamesEntry('--private-names', badPosition)}`);
      process.exit(1);
    }
  }

  let stat;
  try {
    stat = fs.statSync(targetDir);
  } catch {
    console.error(`ERROR: path does not exist: ${targetDir}`);
    process.exit(1);
  }
  if (!stat.isDirectory()) {
    console.error(`ERROR: not a directory: ${targetDir}`);
    process.exit(1);
  }

  let privateNames;
  try {
    privateNames = resolvePrivateNames(privateNamesArg);
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
  // T-523: assembled by the shared buildCategories() above rather than
  // inline here, so this CLI and mavp-publish-build.js's commit-message gate
  // can never scan against different category sets.
  const categories = buildCategories(privateNames);
  if (!categories.some((c) => c.name === PRIVATE_NAME_CATEGORY)) {
    console.error('NOTE: private-repo-name detection disabled — no --private-names supplied.');
  }

  const resolvedDir = path.resolve(targetDir);
  const entries = walk(resolvedDir, []);
  const symlinkCount = entries.filter((e) => e.type === 'symlink').length;

  const findings = [];
  for (const entry of entries) {
    // T-601: every entry's tree-relative PATH string is scanned through the
    // same category set as its content/target, in addition to (not instead
    // of) that content/target scan below — a private name can leak through
    // either channel independently.
    const relPath = path.relative(resolvedDir, entry.path);
    scanEntryPath(entry.path, relPath, findings, categories);
    if (entry.type === 'symlink') {
      scanSymlinkTarget(entry.path, findings, categories);
    } else {
      scanFile(entry.path, findings, categories);
    }
  }

  if (findings.length === 0) {
    // T-1012: state the category, so a reader of the log can tell a clean scan
    // with private-name detection on from one that ran without it. The count is
    // of usable names; no name is ever printed.
    const privateCategory = categories.find((c) => c.name === PRIVATE_NAME_CATEGORY);
    const categoryState = privateCategory ? `on (${privateCategory.regexes.length} name(s))` : 'off';
    console.log(
      `OK: scanned ${entries.length} entrie(s) (${entries.length - symlinkCount} file(s), ` +
        `${symlinkCount} symlink target(s)) in ${resolvedDir} — zero findings. ` +
        `private-name category: ${categoryState}.`
    );
    process.exit(0);
  }

  console.error(`FOUND ${findings.length} finding(s) in ${resolvedDir}:\n`);
  for (const f of findings) {
    const rel = path.relative(resolvedDir, f.file);
    const loc =
      f.line === null
        ? `${rel} (symlink target)`
        : f.line === PATH_LOCATION_MARKER
          ? `${rel} (${PATH_LOCATION_MARKER})`
          : `${rel}:${f.line}`;
    console.error(`  [${f.category}] ${loc}  ${f.match}`);
  }
  console.error(`\nFAILED: ${findings.length} finding(s) — see above.`);
  process.exit(1);
}

// Exported for the T-505 regression test (test-publish-scan-symlink.js) to
// exercise walk()/scanSymlinkTarget()/scanTextAgainstCategories() directly
// against fixture symlinks — mirrors the module.exports pattern already used
// by check-publish-manifest.js. CLI behavior is unchanged: main() still runs
// unconditionally when this file is executed directly.
//
// T-523 adds buildCategories/PRIVATE_NAME_CATEGORY: scripts/mavp-publish-
// build.js imports them (together with the already-exported
// scanTextAgainstCategories) to scan the composed mirror commit message
// through this scanner's exact category set, with no duplicated assembly and
// no temp file.
//
// T-601 adds scanEntryPath/PATH_LOCATION_MARKER — ADDITIVE exports, no
// signature change to any of the five above. scanEntryPath is designed for
// exactly two consumers: this file's own main() (assembled-tree entries) and
// T-600's commit-time backstop (scripts/mavp-private-names-guard.js) scanning
// a staged-file path list, neither of which needs an assembled tree on disk
// since scanEntryPath takes plain strings, not filesystem entries.
module.exports = {
  walk,
  scanFile,
  scanSymlinkTarget,
  scanTextAgainstCategories,
  scanEntryPath,
  PATH_LOCATION_MARKER,
  isAllowed,
  parsePrivateNamesList,
  splitPrivateNamesPieces,
  resolvePrivateNames,
  buildCategories,
  buildPrivateNameRegexes,
  isUsablePrivateName,
  PRIVATE_NAME_CATEGORY,
  // T-1012 — the shared command-line helpers (see their comment above).
  isDashLed,
  describeOffendingToken,
  describeSurplusArgument,
  describeRepeatedFlag,
  describeInvalidNamesEntry,
  findInvalidNamesEntryPosition,
  looksLikeNamesFlag,
  buildLockArgv,
  LOCK_ARGV_NAMES_PLACEHOLDER,
};

if (require.main === module) {
  main();
}
