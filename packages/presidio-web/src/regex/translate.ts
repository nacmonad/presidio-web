/**
 * Translate Presidio's Python patterns into JavaScript `RegExp`.
 *
 * Presidio compiles with the `regex` PyPI module, not stdlib `re` (see
 * docs/upstream-findings.md §1). `regex` is more permissive than both `re` and
 * JavaScript, so translation cannot be a pass-through: it accepts constructs JS
 * rejects outright, and a pattern merely *compiling* in JS is not evidence it
 * behaves the way Presidio does.
 *
 * Measured against the 170 unique patterns in the corpus: 156 compile unchanged,
 * 12 need inline-flag hoisting, 2 are rejected by the `u` flag.
 */

/** Python `re`/`regex` flag bits. Presidio's default is DOTALL|MULTILINE|IGNORECASE = 26. */
export const PyFlag = {
  IGNORECASE: 2,
  LOCALE: 4,
  MULTILINE: 8,
  DOTALL: 16,
  UNICODE: 32,
  VERBOSE: 64,
  ASCII: 256,
} as const;

export interface TranslateResult {
  /** JS-safe pattern source. */
  source: string;
  /** JS flags, always including `g` (Presidio uses finditer). */
  flags: string;
  regex: RegExp;
  /**
   * Whether the `u` flag survived. False means ASCII-only `\w`/`\b`/`\d`, which
   * diverges from `regex`'s Unicode semantics -- the corpus is what catches it.
   */
  unicode: boolean;
  warnings: string[];
}

/**
 * Walk a pattern tracking character-class depth and escapes, so transformations
 * never fire on constructs that are literal text. `[(?i)]` is a character class
 * containing punctuation, not an inline flag group.
 */
function scan(
  pattern: string,
  onChar: (ch: string, i: number, inClass: boolean, escaped: boolean) => void,
): void {
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\') {
      onChar(ch, i, inClass, false);
      if (i + 1 < pattern.length) onChar(pattern[i + 1], i + 1, inClass, true);
      i++;
      continue;
    }
    if (ch === '[' && !inClass) inClass = true;
    else if (ch === ']' && inClass) inClass = false;
    onChar(ch, i, inClass, false);
  }
}

const GLOBAL_INLINE = /\(\?([aiLmsux]+)\)/g;

/**
 * Hoist global inline flag groups to the flag set.
 *
 * JS has no inline-flag syntax at all. Python allows `(?i)` and, under the `regex`
 * module, allows it at any position -- ItDriverLicenseRecognizer relies on that
 * (findings §3). Scoped groups `(?i:...)` are left alone; they are a different
 * construct and none appear in the corpus.
 */
function hoistInlineFlags(pattern: string): { source: string; flags: number; hoisted: string[] } {
  const classRanges = new Set<number>();
  scan(pattern, (_ch, i, inClass) => {
    if (inClass) classRanges.add(i);
  });

  let flags = 0;
  const hoisted: string[] = [];
  const source = pattern.replace(GLOBAL_INLINE, (match, letters: string, offset: number) => {
    if (classRanges.has(offset)) return match;
    for (const letter of letters) {
      if (letter === 'i') flags |= PyFlag.IGNORECASE;
      else if (letter === 'm') flags |= PyFlag.MULTILINE;
      else if (letter === 's') flags |= PyFlag.DOTALL;
      else if (letter === 'x') flags |= PyFlag.VERBOSE;
      else if (letter === 'a') flags |= PyFlag.ASCII;
      else if (letter === 'u') flags |= PyFlag.UNICODE;
      else if (letter === 'L') flags |= PyFlag.LOCALE;
    }
    hoisted.push(match);
    return '';
  });

  return { source, flags, hoisted };
}

/**
 * Strip whitespace and `#` comments for VERBOSE (`x`) patterns, preserving both
 * escaped whitespace and whitespace inside character classes.
 */
function stripVerbose(pattern: string): string {
  let out = '';
  let inComment = false;
  scan(pattern, (ch, _i, inClass, escaped) => {
    if (escaped) {
      out += ch;
      return;
    }
    if (inComment) {
      if (ch === '\n') inComment = false;
      return;
    }
    if (!inClass && ch === '#') {
      inComment = true;
      return;
    }
    if (!inClass && /\s/.test(ch)) return;
    out += ch;
  });
  return out;
}

/**
 * Characters JS permits immediately after a backslash in unicode mode. Anything
 * alphanumeric is left alone: it is either a recognised escape (`\d`, `\b`, `\u`)
 * or a backreference, and a genuinely unknown one (`\q`) should surface as an error
 * rather than be silently rewritten.
 */
const JS_LEGAL_ESCAPE = /[A-Za-z0-9^$\\.*+?()[\]{}|/-]/;

/**
 * Rewrite identity escapes that Python allows but JS rejects under `u`.
 *
 * Python's `regex` treats `\` before any non-alphanumeric as that literal character,
 * so `["\']` and `A\ B` are valid. JS unicode mode rejects both as `Invalid escape`.
 * Rewriting to an explicit `\uXXXX` preserves the literal meaning while keeping the
 * `u` flag -- which matters, because dropping `u` silently switches `\w`, `\b` and
 * `\d` to ASCII-only and would diverge from Presidio on non-ASCII input.
 */
function sanitizeIdentityEscapes(pattern: string): { source: string; rewritten: string[] } {
  const rewritten: string[] = [];
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch !== '\\' || i + 1 >= pattern.length) {
      out += ch;
      continue;
    }
    const next = pattern[i + 1];
    if (JS_LEGAL_ESCAPE.test(next)) {
      out += ch + next;
    } else {
      out += '\\u' + next.charCodeAt(0).toString(16).padStart(4, '0');
      rewritten.push(`\\${next}`);
    }
    i++;
  }
  return { source: out, rewritten };
}

function toJsFlags(py: number, unicode: boolean): string {
  let flags = 'g';
  if (py & PyFlag.IGNORECASE) flags += 'i';
  if (py & PyFlag.MULTILINE) flags += 'm';
  if (py & PyFlag.DOTALL) flags += 's';
  if (unicode) flags += 'u';
  return flags;
}

/**
 * @param pattern Python pattern source, verbatim from the recognizer.
 * @param pyFlags Python flag bits (Presidio's `global_regex_flags`, default 26).
 */
export function translate(pattern: string, pyFlags: number = 26): TranslateResult {
  const warnings: string[] = [];

  const { source: hoistedSource, flags: inlineFlags, hoisted } = hoistInlineFlags(pattern);
  if (hoisted.length > 0) {
    warnings.push(`hoisted inline flag group(s) ${hoisted.join(', ')} to the flag set`);
  }

  const combined = pyFlags | inlineFlags;
  let source = hoistedSource;
  if (combined & PyFlag.VERBOSE) {
    source = stripVerbose(source);
    warnings.push('applied VERBOSE: stripped unescaped whitespace and # comments');
  }

  // Prefer `u`: it gives Unicode `\w`/`\b`/`\d`, matching the `regex` module. But it
  // also rejects constructs `regex` tolerates as literals -- notably the malformed
  // `A-Z]{2}` in UsDriverLicenseRecognizer (findings §2). Falling back preserves
  // Presidio's behaviour, at the cost of ASCII-only character classes; the fallback is
  // reported so divergence is visible rather than silent.
  const wantUnicode = !(combined & PyFlag.ASCII);
  if (wantUnicode) {
    const { source: sanitized, rewritten } = sanitizeIdentityEscapes(source);
    try {
      const flags = toJsFlags(combined, true);
      const regex = new RegExp(sanitized, flags);
      if (rewritten.length > 0) {
        warnings.push(
          `rewrote Python identity escape(s) ${[...new Set(rewritten)].join(', ')} as \\uXXXX`,
        );
      }
      return { source: sanitized, flags, regex, unicode: true, warnings };
    } catch (err) {
      // Truncate: some patterns (UrlRecognizer's TLD alternation) are many KB long.
      const reason = (err as Error).message.replace(/\/.*\/[a-z]*:/s, '').trim().slice(0, 80);
      warnings.push(
        `dropped 'u' flag (${reason}); ` +
          `\\w, \\b and \\d are now ASCII-only and may diverge from the regex module`,
      );
    }
  }

  const flags = toJsFlags(combined, false);
  return { source, flags, regex: new RegExp(source, flags), unicode: false, warnings };
}
