/**
 * Stage 3: wire regex matching (stage 1) and validation (stage 2) into scored results.
 *
 * Mirrors `PatternRecognizer.__analyze_patterns`. The ordering here is load-bearing and
 * not obvious from the outside:
 *
 *   1. base score comes from the pattern
 *   2. validate_result   -- true promotes to 1.0, false drops to 0.0, null leaves it
 *   3. invalidate_result -- true drops to 0.0 regardless of what validation said
 *   4. results at exactly 0.0 are dropped entirely, not returned with a zero score
 *   5. the explanation's score is overwritten *after* all of the above
 *
 * Step 3 running after step 2 means invalidation wins: a checksum-valid value that is
 * structurally impossible is still discarded.
 */

import { translate } from './regex/translate.js';
import { validatorsFor } from './validators/index.js';
import {
  MAX_SCORE,
  MIN_SCORE,
  type AnalysisExplanation,
  type Pattern,
  type RecognizerResult,
  type ValidationResult,
} from './types.js';

/** Presidio's default: DOTALL | MULTILINE | IGNORECASE. */
export const DEFAULT_REGEX_FLAGS = 26;

export interface PatternRecognizerOptions {
  /** Class name as Presidio knows it, e.g. "CreditCardRecognizer". Selects validators. */
  name: string;
  supportedEntity: string;
  patterns?: Pattern[];
  denyList?: string[];
  denyListScore?: number;
  context?: string[];
  supportedLanguage?: string;
  globalRegexFlags?: number;
  /** Constructor options that change validator behaviour, e.g. `strict_checksum`. */
  config?: Record<string, unknown>;
}

/** Escape a literal for use inside a regex, matching Python's `re.escape` closely enough. */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\\-#&~]/g, '\\$&');
}

export function buildExplanation(
  recognizerName: string,
  pattern: Pattern,
  validationResult: ValidationResult,
): AnalysisExplanation {
  return {
    recognizer: recognizerName,
    patternName: pattern.name,
    pattern: pattern.regex,
    originalScore: pattern.score,
    score: pattern.score,
    textualExplanation: `Detected by \`${recognizerName}\` using pattern \`${pattern.name}\``,
    scoreContextImprovement: 0,
    supportiveContextWord: '',
    validationResult: validationResult ?? undefined,
  };
}

export class PatternRecognizer {
  readonly name: string;
  readonly supportedEntity: string;
  readonly patterns: Pattern[];
  readonly context: string[];
  readonly supportedLanguage: string;
  readonly globalRegexFlags: number;
  readonly config: Record<string, unknown>;

  /**
   * Upstream keeps the plural on `EntityRecognizer` (`entity_recognizer.py:60`);
   * `PatternRecognizer` takes the singular and passes `supported_entities=[supported_entity]`
   * up to it (`pattern_recognizer.py:73`). Mirrored so a recognizer satisfies
   * `RegisteredRecognizer` and can be handed to a `RecognizerRegistry` directly.
   */
  get supportedEntities(): string[] {
    return [this.supportedEntity];
  }

  private compiled = new Map<string, RegExp>();

  constructor(options: PatternRecognizerOptions) {
    this.name = options.name;
    this.supportedEntity = options.supportedEntity;
    this.context = options.context ?? [];
    this.supportedLanguage = options.supportedLanguage ?? 'en';
    this.globalRegexFlags = options.globalRegexFlags ?? DEFAULT_REGEX_FLAGS;
    this.config = options.config ?? {};

    const patterns = [...(options.patterns ?? [])];
    if (options.denyList && options.denyList.length > 0) {
      patterns.push({
        name: 'deny_list',
        regex:
          '(?:^|(?<=\\W))(' +
          options.denyList.map(escapeRegex).join('|') +
          ')(?:(?=\\W)|$)',
        score: options.denyListScore ?? 1.0,
      });
    }
    this.patterns = patterns;
  }

  private regexFor(pattern: Pattern, flags: number): RegExp {
    // Key on the regex source, not the pattern name: names are not unique. InVoter has
    // two patterns both named "VOTER" and InVehicleRegistration has four named "India
    // Vehicle Registration", so a name-keyed cache silently reuses the first pattern's
    // regex for all of them and the rest never match.
    const key = `${pattern.regex}:${flags}`;
    let regex = this.compiled.get(key);
    if (!regex) {
      regex = translate(pattern.regex, flags).regex;
      this.compiled.set(key, regex);
    }
    return regex;
  }

  validateResult(text: string): ValidationResult {
    const hook = validatorsFor(this.name).validate;
    return hook ? hook(text, this.config) : null;
  }

  invalidateResult(text: string): ValidationResult {
    const hook = validatorsFor(this.name).invalidate;
    return hook ? hook(text, this.config) : null;
  }

  /**
   * @param _entities Accepted and ignored, exactly as upstream does. Selecting which
   *   recognizers run is the registry's job; filtering again here looks harmless but is
   *   not. The engine computes the entity list from its *registry*, so an ad-hoc
   *   recognizer passed in per-request is handed a list that never contains its own
   *   entity -- a filter here silences it completely. The corpus could not see this,
   *   because it always calls a recognizer with its own entity.
   */
  analyze(text: string, _entities?: string[], regexFlags?: number): RecognizerResult[] {
    if (this.patterns.length === 0) return [];

    const flags = regexFlags ?? this.globalRegexFlags;
    const results: RecognizerResult[] = [];

    for (const pattern of this.patterns) {
      const regex = this.regexFor(pattern, flags);
      regex.lastIndex = 0;

      let match: RegExpExecArray | null;
      let guard = 0;
      while ((match = regex.exec(text)) !== null) {
        if (++guard > 100_000) break;
        const start = match.index;
        const end = start + match[0].length;
        const matched = text.slice(start, end);

        // A zero-width match would loop forever; Presidio skips empty matches too.
        if (matched === '') {
          regex.lastIndex++;
          continue;
        }

        const validationResult = this.validateResult(matched);
        const explanation = buildExplanation(this.name, pattern, validationResult);

        let score = pattern.score;
        if (validationResult !== null) {
          score = validationResult ? MAX_SCORE : MIN_SCORE;
        }

        // Invalidation runs after validation and overrides it.
        if (this.invalidateResult(matched) === true) {
          score = MIN_SCORE;
        }

        if (score > MIN_SCORE) {
          explanation.score = score;
          results.push({
            entityType: this.supportedEntity,
            start,
            end,
            score,
            analysisExplanation: explanation,
          });
        }
      }
    }

    return removeDuplicates(results);
  }
}

/**
 * Mirrors `EntityRecognizer.remove_duplicates`, applied at the end of
 * `__analyze_patterns` (pattern_recognizer.py:280).
 *
 * Without this, a recognizer with several overlapping patterns returns all of them --
 * DateRecognizer emits three nested spans for "5-MAY-2021" where Presidio emits one.
 *
 * Order matters: results are sorted by descending score, then ascending start, then
 * descending length, and a result is dropped if it is *contained in* an already-kept
 * result of the same entity type. So the highest-scoring span wins, and ties go to the
 * longest one starting earliest.
 */
export function removeDuplicates(results: RecognizerResult[]): RecognizerResult[] {
  // Python does `list(set(results))` first; equality is (entityType, score, start, end).
  const unique = new Map<string, RecognizerResult>();
  for (const r of results) {
    unique.set(`${r.start} ${r.end} ${r.score} ${r.entityType}`, r);
  }

  // Upstream 2.2.366 (e9895a51) sorts by `str(entity_type)` before grouping and then
  // stably sorts by `(-score, start, -(end - start))`, so ties break alphabetically by
  // `entityType`. Mirroring that total order here makes tie order deterministic.
  const sorted = [...unique.values()].sort(
    (a, b) =>
      b.score - a.score ||
      a.start - b.start ||
      b.end - b.start - (a.end - a.start) ||
      a.entityType.localeCompare(b.entityType),
  );

  const kept: RecognizerResult[] = [];
  for (const result of sorted) {
    if (result.score === 0) continue;
    let keep = true;
    for (const other of kept) {
      // contained_in: start >= other.start && end <= other.end
      if (
        result.start >= other.start &&
        result.end <= other.end &&
        result.entityType === other.entityType
      ) {
        keep = false;
        break;
      }
    }
    if (keep) kept.push(result);
  }
  return kept;
}
