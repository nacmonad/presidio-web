/**
 * The GLiNER counterpart to Presidio's `SpacyRecognizer`.
 *
 * Upstream that class exists only to read back what the NLP engine already produced:
 * "since the spaCy pipeline is ran by the AnalyzerEngine/SpacyNlpEngine, this recognizer
 * only extracts the entities from the NlpArtifacts and returns them."
 *
 * That is precisely what lets an async model sit behind a synchronous recognizer. GLiNER
 * inference happens once, while artifacts are produced, and this stays a pure filter over
 * `nlpArtifacts.entities`. No await, no engine restructuring, and one model pass per
 * document rather than one per recognizer.
 */

import type { NlpArtifacts } from '../context-enhancer.js';
import type { RegisteredRecognizer } from '../registry.js';
import type { RecognizerResult } from '../types.js';

const DEFAULT_EXPLANATION = 'Identified as {} by GLiNER';

export interface GlinerRecognizerOptions {
  /** Entity types this recognizer is allowed to emit. */
  supportedEntities: string[];
  supportedLanguage?: string;
  name?: string;
  context?: string[];
  scoreThresholds?: Record<string, number>;
}

export class GlinerRecognizer implements RegisteredRecognizer {
  readonly name: string;
  readonly supportedEntities: string[];
  readonly supportedLanguage: string;
  readonly context: string[];
  readonly scoreThresholds?: Record<string, number>;

  constructor(options: GlinerRecognizerOptions) {
    this.name = options.name ?? 'GlinerRecognizer';
    this.supportedEntities = options.supportedEntities;
    this.supportedLanguage = options.supportedLanguage ?? 'en';
    this.context = options.context ?? [];
    this.scoreThresholds = options.scoreThresholds;
  }

  /**
   * Unlike `PatternRecognizer`, this honours `entities`.
   *
   * `SpacyRecognizer` filters on both the requested list *and* its own supported set, so a
   * caller asking only for PERSON does not get every label the model produced. Reproduced,
   * because here the model is genuinely asked for many labels at once.
   */
  analyze(
    text: string,
    entities?: string[],
    _regexFlags?: number,
    nlpArtifacts?: NlpArtifacts | null,
  ): RecognizerResult[] {
    const found = nlpArtifacts?.entities;
    if (!found || found.length === 0) return [];
    const scores = nlpArtifacts.scores ?? [];

    const results: RecognizerResult[] = [];
    found.forEach((entity, index) => {
      if (entities && entities.length > 0 && !entities.includes(entity.label)) return;
      if (!this.supportedEntities.includes(entity.label)) return;

      const score = scores[index] ?? 0;
      results.push({
        entityType: entity.label,
        start: entity.start,
        end: entity.end,
        score,
        analysisExplanation: {
          recognizer: this.name,
          originalScore: score,
          score,
          textualExplanation: DEFAULT_EXPLANATION.replace('{}', entity.label),
          scoreContextImprovement: 0,
          supportiveContextWord: '',
        },
      });
    });
    return results;
  }
}
