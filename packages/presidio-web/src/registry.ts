/**
 * Stage 5a: `RecognizerRegistry` — which recognizers run for a given request.
 *
 * Mirrors `recognizer_registry.py`. Two selection modes: `allFields` (every recognizer
 * for the language) or an explicit entity list (the union of recognizers supporting any
 * requested entity).
 *
 * One deliberate difference. Upstream accumulates matches into a `set` and returns
 * `list(to_return)`, so the dispatch order varies between processes -- the same class of
 * defect as `remove_duplicates` (docs/upstream-findings.md §6). Order is observable here:
 * results are collected recognizer by recognizer, and where scores tie, the order they
 * were appended in survives into the output. This port keeps registration order instead,
 * which is deterministic and a superset of upstream's guarantees -- upstream promises
 * nothing about order, so matching it exactly is neither possible nor meaningful.
 */

import type { NlpArtifacts } from './context-enhancer.js';
import type { RecognizerResult } from './types.js';

export interface RegisteredRecognizer {
  readonly name: string;
  readonly supportedEntities: string[];
  readonly supportedLanguage: string;
  readonly context?: string[];
  /**
   * Per-entity and `default` score thresholds, resolved before the engine default.
   * Empty when the recognizer sets none.
   */
  readonly scoreThresholds?: Record<string, number>;
  /**
   * @param nlpArtifacts Passed to every recognizer, as Presidio does. Pattern recognizers
   *   ignore it; NLP-backed ones (GLiNER) read their entire result out of it.
   */
  analyze(
    text: string,
    entities?: string[],
    regexFlags?: number,
    nlpArtifacts?: NlpArtifacts | null,
  ): RecognizerResult[];
}

export class RecognizerRegistry {
  readonly recognizers: RegisteredRecognizer[];

  constructor(recognizers: RegisteredRecognizer[] = []) {
    this.recognizers = [...recognizers];
  }

  add(recognizer: RegisteredRecognizer): void {
    this.recognizers.push(recognizer);
  }

  /** Every entity any recognizer for this language can produce. */
  getSupportedEntities(language: string): string[] {
    const entities = new Set<string>();
    for (const recognizer of this.recognizers) {
      if (recognizer.supportedLanguage !== language) continue;
      for (const entity of recognizer.supportedEntities) entities.add(entity);
    }
    return [...entities];
  }

  getRecognizers(
    language: string,
    entities?: string[],
    allFields = false,
    adHocRecognizers: RegisteredRecognizer[] = [],
  ): RegisteredRecognizer[] {
    if (!language) throw new Error('No language provided');
    if (!entities && !allFields) throw new Error('No entities provided');

    const candidates = [...this.recognizers, ...adHocRecognizers];
    if (allFields) {
      return candidates.filter((r) => r.supportedLanguage === language);
    }

    // Deduplicate by identity while preserving registration order: a recognizer
    // supporting two requested entities must still run once.
    const selected = new Set<RegisteredRecognizer>();
    for (const entity of entities ?? []) {
      for (const recognizer of candidates) {
        if (recognizer.supportedLanguage !== language) continue;
        if (recognizer.supportedEntities.includes(entity)) selected.add(recognizer);
      }
    }

    // Upstream raises rather than returning nothing, and only when *no* requested entity
    // matched -- asking for ["ZIP", "UNKNOWN"] warns about UNKNOWN and serves ZIP.
    // Returning an empty list instead would silently report "no PII found" for what is
    // actually a caller error, which is the wrong answer for a redaction tool.
    if (selected.size === 0) {
      throw new Error('No matching recognizers were found to serve the request.');
    }
    return candidates.filter((r) => selected.has(r));
  }
}
