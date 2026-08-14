/**
 * Produces `NlpArtifacts`: the async half of the pipeline, run once per document.
 *
 * Mirrors Presidio's `NlpEngine.process_text`, which is where spaCy tokenizes, lemmatizes
 * and runs NER before any recognizer executes. Keeping that shape is what allows
 * `AnalyzerEngine.analyze` to stay synchronous while a model that must be awaited still
 * contributes: inference happens here, once, and recognizers only read the result.
 *
 * The detector is optional. Without one this is exactly the stage 4b lemmatizer and the
 * pipeline is pattern-only — which is the configuration every existing conformance gate
 * runs, and why they are unaffected by any of this.
 */

import type { NerEntity, NlpArtifacts } from '../context-enhancer.js';
import type { Lemmatizer } from './lemmatizer.js';

export type { Lemmatizer };

/**
 * Anything that can name entities in text. GLiNER is one implementation; a remote TEE
 * model or a different ONNX export would be another, and neither should require changing
 * the engine.
 */
export interface Detector {
  detect(
    text: string,
    labels: string[],
    options?: { threshold?: number },
  ): Promise<{ label: string; start: number; end: number; score: number }[]>;
}

export interface NlpEngineOptions {
  lemmatizer: Lemmatizer;
  detector?: Detector;
  /**
   * Labels to ask the detector for, and the entity types it may emit. GLiNER is zero-shot,
   * so this list *is* the model's schema -- there is no fixed label set to inherit.
   */
  labels?: string[];
  /** Minimum detector confidence. The model card suggests 0.3. */
  threshold?: number;
}

export class NlpEngine {
  private lemmatizer: Lemmatizer;
  private detector?: Detector;
  private labels: string[];
  private threshold: number;

  constructor(options: NlpEngineOptions) {
    this.lemmatizer = options.lemmatizer;
    this.detector = options.detector;
    this.labels = options.labels ?? [];
    this.threshold = options.threshold ?? 0.3;
  }

  /** Lemmas and tokens only. Synchronous, and all the pattern pipeline needs. */
  processTextSync(text: string): NlpArtifacts {
    return this.lemmatizer.process(text);
  }

  async processText(text: string): Promise<NlpArtifacts> {
    const artifacts = this.processTextSync(text);
    if (!this.detector || this.labels.length === 0) return artifacts;

    const found = await this.detector.detect(text, this.labels, { threshold: this.threshold });
    const entities: NerEntity[] = [];
    const scores: number[] = [];
    for (const entity of found) {
      entities.push({ label: entity.label, start: entity.start, end: entity.end });
      scores.push(entity.score);
    }
    return { ...artifacts, entities, scores };
  }
}
