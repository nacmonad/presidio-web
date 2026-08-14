/**
 * Stage 5: `AnalyzerEngine` — the full pipeline.
 *
 * Mirrors `analyzer_engine.py:analyze`. The order is load-bearing and mostly not
 * obvious:
 *
 *   1. registry selects recognizers for the language and requested entities
 *   2. each runs, and its results are tagged with the recognizer that produced them
 *   3. context enhancement raises scores using nearby lemmas
 *   4. low scores are dropped -- *before* deduplication, deliberately, so a
 *      recognizer-specific threshold is not lost when duplicate spans collapse
 *   5. remove_duplicates
 *   6. the allow list removes results whose text the caller declared safe
 *
 * Step 4 before step 5 is called out in a comment upstream; getting it backwards keeps
 * results that a recognizer threshold should have dropped.
 *
 * The threshold itself resolves through four levels: an explicit per-request
 * `scoreThreshold` overrides everything; otherwise the recognizer's entity-specific
 * threshold, then its `default`, then the engine default.
 */

import { enhanceUsingContext, type ContextEnhancerOptions, type NlpArtifacts, type ResultContext } from './context-enhancer.js';
import { removeDuplicates } from './pattern-recognizer.js';
import { translate } from './regex/translate.js';
import type { RecognizerResult } from './types.js';
import type { RecognizerRegistry, RegisteredRecognizer } from './registry.js';

export interface AnalyzerEngineOptions {
  registry: RecognizerRegistry;
  /** Applied when neither the request nor the recognizer supplies one. */
  defaultScoreThreshold?: number;
  supportedLanguages?: string[];
  contextEnhancerOptions?: ContextEnhancerOptions;
  /** Produces NLP artifacts when the caller does not pass them. */
  lemmatizer?: { process(text: string): NlpArtifacts };
}

export interface AnalyzeOptions {
  entities?: string[];
  scoreThreshold?: number;
  adHocRecognizers?: RegisteredRecognizer[];
  /** Extra context words, merged with each recognizer's own for enhancement. */
  context?: string[];
  allowList?: string[];
  allowListMatch?: 'exact' | 'regex';
  /** Only used when `allowListMatch` is "regex". Presidio's default is 26. */
  regexFlags?: number;
  nlpArtifacts?: NlpArtifacts | null;
}

/** A result plus the recognizer that produced it, which the enhancer and thresholds need. */
interface Tagged {
  result: RecognizerResult;
  recognizer: RegisteredRecognizer;
}

export class AnalyzerEngine {
  readonly registry: RecognizerRegistry;
  readonly defaultScoreThreshold: number;
  readonly supportedLanguages: string[];
  private contextEnhancerOptions: ContextEnhancerOptions;
  private lemmatizer?: { process(text: string): NlpArtifacts };

  constructor(options: AnalyzerEngineOptions) {
    this.registry = options.registry;
    this.defaultScoreThreshold = options.defaultScoreThreshold ?? 0;
    this.supportedLanguages = options.supportedLanguages ?? ['en'];
    this.contextEnhancerOptions = options.contextEnhancerOptions ?? {};
    this.lemmatizer = options.lemmatizer;
  }

  getSupportedEntities(language: string): string[] {
    return this.registry.getSupportedEntities(language);
  }

  analyze(text: string, language: string, options: AnalyzeOptions = {}): RecognizerResult[] {
    const allFields = !options.entities || options.entities.length === 0;

    const recognizers = this.registry.getRecognizers(
      language,
      options.entities,
      allFields,
      options.adHocRecognizers ?? [],
    );

    const entities = allFields ? this.getSupportedEntities(language) : options.entities;

    // `null` is meaningful and distinct from absent: it means "this request has no NLP
    // artifacts", which makes the enhancer a no-op. Only `undefined` triggers the
    // lemmatizer.
    let artifacts: NlpArtifacts | null;
    if (options.nlpArtifacts !== undefined) {
      artifacts = options.nlpArtifacts;
    } else {
      artifacts = this.lemmatizer ? this.lemmatizer.process(text) : null;
    }

    const tagged: Tagged[] = [];
    for (const recognizer of recognizers) {
      for (const result of recognizer.analyze(text, entities, undefined, artifacts)) {
        tagged.push({ result, recognizer });
      }
    }

    const enhanced = this.enhance(tagged, artifacts, options.context ?? []);
    const kept = this.removeLowScores(enhanced, options.scoreThreshold);
    let results = removeDuplicates(kept.map((t) => t.result));

    if (options.allowList && options.allowList.length > 0) {
      results = removeAllowList(
        results,
        options.allowList,
        text,
        options.allowListMatch ?? 'exact',
        options.regexFlags ?? 26,
      );
    }

    return results;
  }

  /**
   * Engine-level context enhancement.
   *
   * Presidio also calls `recognizer.enhance_using_context` per recognizer first, but the
   * base implementation is a no-op and no shipped recognizer overrides it, so only the
   * enhancer stage is reproduced here.
   */
  private enhance(tagged: Tagged[], artifacts: NlpArtifacts | null, context: string[]): Tagged[] {
    if (tagged.length === 0) return tagged;

    const contexts: ResultContext[] = tagged.map(({ result, recognizer }) => ({
      context: recognizer.context ?? null,
      alreadyBoosted: (result.analysisExplanation?.scoreContextImprovement ?? 0) > 0,
    }));

    const enhanced = enhanceUsingContext(
      tagged.map((t) => t.result),
      artifacts,
      contexts,
      context,
      this.contextEnhancerOptions,
    );

    return enhanced.map((result, i) => ({ result, recognizer: tagged[i].recognizer }));
  }

  private removeLowScores(tagged: Tagged[], scoreThreshold?: number): Tagged[] {
    // An explicit per-request threshold bypasses every recognizer-level threshold.
    if (scoreThreshold !== undefined && scoreThreshold !== null) {
      return tagged.filter((t) => t.result.score >= scoreThreshold);
    }
    return tagged.filter((t) => t.result.score >= this.thresholdFor(t));
  }

  private thresholdFor({ result, recognizer }: Tagged): number {
    const thresholds = recognizer.scoreThresholds;
    if (!thresholds) return this.defaultScoreThreshold;
    const entityThreshold = thresholds[result.entityType];
    if (entityThreshold !== undefined) return entityThreshold;
    const recognizerDefault = thresholds.default;
    if (recognizerDefault !== undefined) return recognizerDefault;
    return this.defaultScoreThreshold;
  }
}

/**
 * Mirrors `_remove_allow_list`. Compares the *matched text*, not the whole document.
 *
 * In regex mode the terms are joined with `|` into one pattern and `search`ed, so a term
 * matching any part of the span removes it. Empty terms are dropped first -- without that
 * the joined pattern would contain an empty alternative and match everything.
 */
export function removeAllowList(
  results: RecognizerResult[],
  allowList: string[],
  text: string,
  match: 'exact' | 'regex',
  regexFlags: number,
): RecognizerResult[] {
  if (match === 'exact') {
    return results.filter((r) => !allowList.includes(text.slice(r.start, r.end)));
  }
  if (match !== 'regex') {
    throw new Error("allowListMatch must either be set to 'exact' or 'regex'.");
  }

  const terms = allowList.filter((term) => term);
  if (terms.length === 0) return [...results];

  const regex = translate(terms.join('|'), regexFlags).regex;
  return results.filter((r) => {
    regex.lastIndex = 0;
    return !regex.test(text.slice(r.start, r.end));
  });
}
