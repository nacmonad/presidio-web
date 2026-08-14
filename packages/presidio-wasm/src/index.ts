/**
 * Public surface of presidio-wasm.
 *
 * Deliberately curated rather than a barrel of everything: conformance harnesses,
 * generated tables and internal helpers stay internal, so they can change without a
 * breaking release.
 *
 * The heavy pieces are *not* here. `WinkLemmatizer` pulls a 3.8 MB model and lives at
 * `presidio-wasm/wink`; a consumer doing pattern detection only should never pay for it.
 * `Gliner` is in this entry point because the module itself is tiny — its ONNX session,
 * tokenizer and tensor factory are all injected, so importing it costs nothing until a
 * caller supplies a backend.
 */

// --- core types -------------------------------------------------------------
export {
  MAX_SCORE,
  MIN_SCORE,
  sanitizeValue,
  type AnalysisExplanation,
  type Pattern,
  type RecognizerResult,
  type ValidationResult,
} from './types.js';

// --- the pipeline -----------------------------------------------------------
export {
  AnalyzerEngine,
  removeAllowList,
  type AnalyzeOptions,
  type AnalyzerEngineOptions,
} from './analyzer-engine.js';
export { RecognizerRegistry, type RegisteredRecognizer } from './registry.js';
export {
  DEFAULT_REGEX_FLAGS,
  PatternRecognizer,
  removeDuplicates,
  type PatternRecognizerOptions,
} from './pattern-recognizer.js';

// --- context enhancement (stage 4a) -----------------------------------------
export {
  enhanceUsingContext,
  findSupportiveWord,
  type ContextEnhancerOptions,
  type NerEntity,
  type NlpArtifacts,
  type ResultContext,
} from './context-enhancer.js';

// --- recognizers ------------------------------------------------------------
export {
  GlinerRecognizer,
  IbanRecognizer,
  PhoneRecognizer,
  ZaPhoneNumberRecognizer,
  specializedRecognizerFor,
  type Recognizer,
} from './recognizers/index.js';

// --- NLP: interfaces and the async artifact producer ------------------------
// The implementations are behind subpaths; these are the seams to implement against.
export { NlpEngine, type Detector, type NlpEngineOptions } from './nlp/engine.js';
export { buildKeywords, type Lemmatizer } from './nlp/lemmatizer.js';

// --- GLiNER runtime ---------------------------------------------------------
export {
  DEFAULT_SPECIAL_TOKENS,
  Gliner,
  splitWords,
  type Encoder,
  type GlinerEntity,
  type GlinerOptions,
  type GlinerSpecialTokens,
  type OnnxSession,
  type OnnxTensor,
  type TensorFactory,
} from './nlp/gliner.js';
