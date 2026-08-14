/**
 * `IbanRecognizer.analyze` — one of eight recognizers that override `analyze()` in Python,
 * so the generic `PatternRecognizer` path is not what Presidio runs for them.
 *
 * Its validator was ported in stage 2 and verified exact across 420 cases, but nothing
 * called it: without this file the port detects no IBANs at all.
 *
 * The reason for the override is trailing-character trimming. Its pattern has three capture
 * groups of decreasing greed, and `__analyze_patterns` walks them backwards (3 → 2 → 1),
 * validating progressively shorter candidates and stopping at the first that survives. For
 * "I want my deposit in DE89370400440532013000 2 days from today", the widest group swallows
 * the trailing "2"; the checksum then fails; the next group down drops it and passes.
 *
 * Three further divergences from `PatternRecognizer.__analyze_patterns`, which this method
 * is otherwise a copy of. All three are reproduced deliberately -- see the notes below and
 * docs/upstream-findings.md §5.
 */

import { buildExplanation, PatternRecognizer, type PatternRecognizerOptions } from '../pattern-recognizer.js';
import { translate } from '../regex/translate.js';
import { MAX_SCORE, MIN_SCORE, type Pattern, type RecognizerResult } from '../types.js';

/** `re.DOTALL | re.MULTILINE`. Notably *not* IGNORECASE, unlike Presidio's default 26. */
export const IBAN_REGEX_FLAGS = 24;

export const IBAN_PATTERNS: Pattern[] = [
  {
    name: 'IBAN Generic',
    regex:
      '(?<![A-Z0-9])([A-Z]{2}[0-9]{2}(?:[ -]?[A-Z0-9]{4}){2,6})' +
      '((?:[ -]?[A-Z0-9]{4})?)((?:[ -]?[A-Z0-9]{1,3})?)(?![A-Z0-9])',
    score: 0.5,
  },
];

export const IBAN_CONTEXT = ['iban', 'bank', 'transaction'];

export class IbanRecognizer extends PatternRecognizer {
  private indexed = new Map<string, RegExp>();

  constructor(options: Partial<PatternRecognizerOptions> = {}) {
    super({
      name: 'IbanRecognizer',
      supportedEntity: 'IBAN_CODE',
      patterns: IBAN_PATTERNS,
      context: IBAN_CONTEXT,
      globalRegexFlags: IBAN_REGEX_FLAGS,
      ...options,
      // exact_match drives whether the country format regex is anchored with BOS/EOS.
      // Presidio's default is false, and `validateIban` reads it from here.
      config: { exact_match: false, ...options.config },
    });
  }

  /**
   * Same translation as the base class, plus the `d` flag.
   *
   * Python reads per-group offsets with `match.span(n)`; the JS equivalent is
   * `match.indices[n]`, which only exists when the regex was compiled with `d`. It does
   * not affect what matches, only what the match object carries.
   */
  private regexWithIndices(pattern: Pattern, flags: number): RegExp {
    const key = `${pattern.regex}:${flags}`;
    let regex = this.indexed.get(key);
    if (!regex) {
      const { source, flags: jsFlags } = translate(pattern.regex, flags);
      regex = new RegExp(source, jsFlags + 'd');
      this.indexed.set(key, regex);
    }
    return regex;
  }

  analyze(text: string, _entities?: string[], regexFlags?: number): RecognizerResult[] {
    // Presidio's override ignores the `entities` argument entirely -- the registry has
    // already decided this recognizer is wanted. Reproduced rather than corrected.
    if (this.patterns.length === 0) return [];

    const flags = regexFlags ?? this.globalRegexFlags;
    const results: RecognizerResult[] = [];

    for (const pattern of this.patterns) {
      const regex = this.regexWithIndices(pattern, flags);
      regex.lastIndex = 0;

      let match: RegExpExecArray | null;
      let guard = 0;
      while ((match = regex.exec(text)) !== null) {
        if (++guard > 100_000) break;
        if (match[0] === '') {
          regex.lastIndex++;
          continue;
        }

        const start = match.index;
        const fullEnd = start + match[0].length;
        const groupCount = match.length - 1;

        // Widest candidate first, narrowing until one validates.
        for (let group = groupCount; group >= 1; group--) {
          const span = match.indices?.[group];
          // Python: `match.span(n)[1] if match.span(n)[1] > 0 else match.span(0)[1]`.
          // An unmatched group is (-1, -1) there and `undefined` here; the `> 0` test is
          // kept verbatim so a group matching empty at offset 0 falls back the same way.
          const end = span && span[1] > 0 ? span[1] : fullEnd;
          const candidate = text.slice(start, end);
          if (candidate === '') continue;

          const validationResult = this.validateResult(candidate);
          const explanation = buildExplanation(this.name, pattern, validationResult);

          let score = pattern.score;
          if (validationResult !== null) {
            score = validationResult ? MAX_SCORE : MIN_SCORE;
          }

          // Divergence 1: no `invalidate_result` call. The base class runs it after
          // validation and lets it override; this override never does.
          //
          // Divergence 2: the explanation keeps the *pre-validation* score. The base class
          // ends with `description.score = pattern_result.score` and this copy omits it, so
          // a validated IBAN reports score 1.0 with an explanation still saying 0.5. The
          // corpus records exactly that, so the omission is reproduced, not repaired.
          if (score > MIN_SCORE) {
            results.push({
              entityType: this.supportedEntity,
              start,
              end,
              score,
              analysisExplanation: explanation,
            });
            break;
          }
        }
      }
    }

    // Divergence 3: no `remove_duplicates`. The base class ends with it; this override
    // returns results as collected. The per-match `break` above already prevents the
    // overlapping spans it would collapse.
    return results;
  }
}
