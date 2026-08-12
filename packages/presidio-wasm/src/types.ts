/**
 * Core types, mirroring presidio_analyzer's dataclasses.
 */

/** A named regex with a base confidence score. */
export interface Pattern {
  name: string;
  regex: string;
  score: number;
}

/**
 * Why a result got the score it did.
 *
 * Presidio populates this per result and the corpus records it, which is what makes
 * span provenance reliable -- `recognizer` here is authoritative, unlike guessing from
 * the entity type.
 */
export interface AnalysisExplanation {
  recognizer: string;
  patternName?: string;
  pattern?: string;
  /** Score before validation and context enhancement. */
  originalScore: number;
  /** Score after all adjustments. */
  score: number;
  textualExplanation?: string;
  scoreContextImprovement: number;
  supportiveContextWord: string;
  /** Tri-state, see {@link ValidationResult}. */
  validationResult?: ValidationResult;
}

export interface RecognizerResult {
  entityType: string;
  start: number;
  end: number;
  score: number;
  analysisExplanation?: AnalysisExplanation;
}

/**
 * Tri-state outcome of a checksum or structural check.
 *
 * The middle case is the one that is easy to get wrong and impossible to see from an
 * end-to-end score. Across the 2,175 captured validation cases `null` is the most common
 * outcome by some margin -- 1,211, against 459 `true` and 505 `false` combined.
 *
 *   true  -> score is promoted to MAX_SCORE (1.0)
 *   false -> score is dropped to MIN_SCORE (0.0), removing the result
 *   null  -> no opinion; the pattern's base score stands
 *
 * Returning `false` where Presidio returns `null` silently deletes a finding.
 */
export type ValidationResult = boolean | null;

export const MAX_SCORE = 1.0;
export const MIN_SCORE = 0.0;

/**
 * Cleanse a matched string before checksumming, e.g. stripping the '-' and ' ' that
 * separate credit-card groups. Mirrors `EntityRecognizer.sanitize_value`.
 */
export function sanitizeValue(text: string, replacementPairs: [string, string][]): string {
  let out = text;
  for (const [search, replacement] of replacementPairs) {
    out = out.split(search).join(replacement);
  }
  return out;
}
