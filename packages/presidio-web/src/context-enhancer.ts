/**
 * Stage 4a: context-aware score enhancement.
 *
 * Mirrors `LemmaContextAwareEnhancer.enhance_using_context`. A pattern match gets a
 * score boost when a recognizer-declared context word appears in the lemmas nearby --
 * "card number:" next to a Luhn hit takes ZIP-style 0.3 up to 0.65.
 *
 * Deliberately takes NLP artifacts as *input* rather than computing them. That splits
 * stage 4 into a deterministic half (this file, verifiable against Presidio using the
 * lemmas spaCy actually produced) and a risky half (the browser lemmatizer that must
 * reproduce those lemmas). When the second half is wrong, this one is already proven,
 * so the failure is attributable.
 */

import { MAX_SCORE, type RecognizerResult } from './types.js';

export interface NlpArtifacts {
  tokens: string[];
  /** Character offset of each token in the source text. */
  tokensIndices: number[];
  lemmas: string[];
  /** Lemmas minus stopwords, punctuation, "-PRON-" and "be", lowercased and `:`-split. */
  keywords: string[];
  /**
   * Port extension, absent from Presidio: the surface form of each token, supplied only
   * when a lemmatizer stems more aggressively than spaCy does.
   *
   * Context matching is substring with the collected word as the haystack, so a lemma and
   * a surface form each catch words the other misses -- "license" matches the lemma of
   * "licence" but not its surface, and "routing" matches the surface of "routing" but not
   * wink's lemma "rout". Offering both recovers context words that would otherwise be lost
   * to the browser lemmatizer. Omit it and the enhancer behaves exactly as Presidio does,
   * which is how the stage 4a corpus keeps verifying.
   */
  surfaces?: string[];
  /**
   * Named entities found by the NLP engine, in character offsets.
   *
   * Presidio's `SpacyRecognizer` exists only to read these back out —
   * "since the spaCy pipeline is ran by the AnalyzerEngine/SpacyNlpEngine, this recognizer
   * only extracts the entities from the NlpArtifacts and returns them". GLiNER takes that
   * slot here, which is what lets an async model sit behind a synchronous recognizer: the
   * inference happens once, while artifacts are being produced.
   */
  entities?: NerEntity[];
  /** Parallel to `entities`; spaCy has no per-entity confidence and uses a flat default. */
  scores?: number[];
}

/** One NER span. Mirrors a spaCy `Span`: `label_`, `start_char`, `end_char`. */
export interface NerEntity {
  label: string;
  start: number;
  end: number;
}

export interface ContextEnhancerOptions {
  contextSimilarityFactor?: number;
  minScoreWithContextSimilarity?: number;
  contextPrefixCount?: number;
  contextSuffixCount?: number;
  contextMatchingMode?: 'substring' | 'whole_word';
}

/** Per-result recognizer info the enhancer needs, resolved from recognition_metadata. */
export interface ResultContext {
  /** Context words declared by the recognizer that produced this result. */
  context: string[] | null;
  /** Already boosted at recognizer level; the enhancer skips these. */
  alreadyBoosted?: boolean;
}

const DEFAULTS: Required<ContextEnhancerOptions> = {
  contextSimilarityFactor: 0.35,
  minScoreWithContextSimilarity: 0.4,
  contextPrefixCount: 5,
  contextSuffixCount: 0,
  contextMatchingMode: 'substring',
};

/**
 * Locate the token covering a match.
 *
 * Presidio matches on *position*, not text equality, because a match and a token
 * frequently disagree: "555-124564" tokenizes with "555" first, so comparing strings
 * would fail. Throws in Python when nothing is found; we return -1 and the caller
 * skips, since a thrown error here would abort a whole document.
 */
function findMatchTokenIndex(start: number, tokens: string[], tokensIndices: number[]): number {
  for (let i = 0; i < tokens.length; i++) {
    if (tokensIndices[i] === start || start < tokensIndices[i] + tokens[i].length) {
      return i;
    }
  }
  return -1;
}

/**
 * Collect up to `nWords` keyword-bearing lemmas walking outward from `index`.
 *
 * The budget is `nWords + 1`, not `nWords`: the matched entity's own lemma is counted
 * so that a context word fused to it without whitespace still gets picked up.
 */
function addNWords(
  index: number,
  nWords: number,
  lemmas: string[],
  keywords: string[],
  backward: boolean,
  surfaces?: string[],
): string[] {
  const collected: string[] = [];
  let remaining = nWords + 1;
  let i = index;
  while (i >= 0 && i < lemmas.length && remaining > 0) {
    const lower = lemmas[i].toLowerCase();
    const surface = surfaces?.[i]?.toLowerCase();
    const lemmaHit = keywords.includes(lower);
    // A surface form is an alternative spelling of the same token, so it shares the
    // token's budget slot rather than consuming another.
    const surfaceHit = surface !== undefined && surface !== lower && keywords.includes(surface);
    if (lemmaHit || surfaceHit) {
      if (lemmaHit) collected.push(lower);
      if (surfaceHit) collected.push(surface as string);
      remaining--;
    }
    i = backward ? i - 1 : i + 1;
  }
  return collected;
}

function extractSurroundingWords(
  artifacts: NlpArtifacts,
  start: number,
  prefixCount: number,
  suffixCount: number,
): string[] {
  if (artifacts.tokens.length === 0) return [''];

  const index = findMatchTokenIndex(start, artifacts.tokens, artifacts.tokensIndices);
  if (index === -1) return [''];

  return [
    ...addNWords(index, prefixCount, artifacts.lemmas, artifacts.keywords, true, artifacts.surfaces),
    ...addNWords(index, suffixCount, artifacts.lemmas, artifacts.keywords, false, artifacts.surfaces),
  ];
}

/**
 * First recognizer context word supported by the surrounding lemmas, or ''.
 *
 * Default mode is substring, not whole-word: 'card' matches 'creditcard'. That is
 * deliberately loose and is why 'lic' matches 'duplicate'.
 */
export function findSupportiveWord(
  surrounding: string[],
  recognizerContext: string[],
  mode: 'substring' | 'whole_word' = 'substring',
): string {
  if (!surrounding || !recognizerContext) return '';
  for (const candidate of recognizerContext) {
    const needle = candidate.toLowerCase();
    const hit = surrounding.some((keyword) => {
      const hay = keyword.toLowerCase();
      return mode === 'substring' ? hay.includes(needle) : hay === needle;
    });
    if (hit) return candidate;
  }
  return '';
}

/**
 * @param resultContexts Parallel to `results`: the recognizer context words behind each.
 *                       A null `context` means no recognizer matched, which the enhancer
 *                       skips -- distinct from a recognizer declaring no context words.
 */
export function enhanceUsingContext(
  results: RecognizerResult[],
  artifacts: NlpArtifacts | null,
  resultContexts: ResultContext[],
  additionalContext: string[] = [],
  options: ContextEnhancerOptions = {},
): RecognizerResult[] {
  const opts: Required<ContextEnhancerOptions> = {
    contextSimilarityFactor: options.contextSimilarityFactor ?? DEFAULTS.contextSimilarityFactor,
    minScoreWithContextSimilarity:
      options.minScoreWithContextSimilarity ?? DEFAULTS.minScoreWithContextSimilarity,
    contextPrefixCount: options.contextPrefixCount ?? DEFAULTS.contextPrefixCount,
    contextSuffixCount: options.contextSuffixCount ?? DEFAULTS.contextSuffixCount,
    contextMatchingMode: options.contextMatchingMode ?? DEFAULTS.contextMatchingMode,
  };
  // Deep-copy: Presidio never mutates its input, and callers rely on that.
  const enhanced = results.map((r) => ({
    ...r,
    analysisExplanation: r.analysisExplanation ? { ...r.analysisExplanation } : undefined,
  }));

  if (artifacts === null) return enhanced;

  const extra = additionalContext.map((w) => w.toLowerCase());

  for (let i = 0; i < enhanced.length; i++) {
    const result = enhanced[i];
    const info = resultContexts[i];

    // No recognizer resolved, recognizer declares no context, or already boosted.
    if (!info || info.context === null || info.context.length === 0) continue;
    if (info.alreadyBoosted) continue;

    const surrounding = extractSurroundingWords(
      artifacts,
      result.start,
      opts.contextPrefixCount,
      opts.contextSuffixCount,
    );
    surrounding.push(...extra);

    const supportive = findSupportiveWord(surrounding, info.context, opts.contextMatchingMode);
    if (supportive === '') continue;

    const before = result.score;
    let score = result.score + opts.contextSimilarityFactor;
    score = Math.max(score, opts.minScoreWithContextSimilarity);
    score = Math.min(score, MAX_SCORE);
    result.score = score;

    if (result.analysisExplanation) {
      result.analysisExplanation.supportiveContextWord = supportive;
      result.analysisExplanation.score = score;
      result.analysisExplanation.scoreContextImprovement = score - before;
    }
  }

  return enhanced;
}
