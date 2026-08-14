/**
 * End-to-end: pattern recognizers and GLiNER in one AnalyzerEngine.
 *
 * The point is that both halves reach the same result list, are enhanced by the same
 * context pass, and are deduplicated together -- with GLiNER's async inference happening
 * once in NlpEngine.processText rather than inside a recognizer.
 */
import { AutoTokenizer } from '@huggingface/transformers';
import * as ort from 'onnxruntime-node';
import { AnalyzerEngine } from '../dist/analyzer-engine.js';
import { Gliner } from '../dist/nlp/gliner.js';
import { NlpEngine } from '../dist/nlp/engine.js';
import { WinkLemmatizer } from '../dist/nlp/wink.js';
import { PatternRecognizer } from '../dist/pattern-recognizer.js';
import { GlinerRecognizer } from '../dist/recognizers/gliner-recognizer.js';
import { IbanRecognizer } from '../dist/recognizers/iban-recognizer.js';
import { RecognizerRegistry } from '../dist/registry.js';

const DIR = '/Users/pointcoexpedro/Dev/presidio-wasm/models/gliner-pii-edge-v1.0';
const tok = await AutoTokenizer.from_pretrained(DIR, { local_files_only: true });
const gliner = new Gliner(await ort.InferenceSession.create(`${DIR}/onnx/model.onnx`),
  (t) => tok.encode(t, { add_special_tokens: false }), (ty, d, dm) => new ort.Tensor(ty, d, dm));

const LABELS = ['name', 'address', 'date of birth'];
const nlp = new NlpEngine({ lemmatizer: new WinkLemmatizer(), detector: gliner, labels: LABELS, threshold: 0.3 });

const wrap = (r, entities) => ({
  name: r.name, supportedEntities: entities, supportedLanguage: 'en', context: r.context,
  analyze: (t, e, f, a) => r.analyze(t, e, f, a),
});

const cc = new PatternRecognizer({
  name: 'CreditCardRecognizer', supportedEntity: 'CREDIT_CARD',
  patterns: [{ name: 'cc', regex: '\\b(?:\\d{4}[- ]){3}\\d{4}\\b', score: 0.3 }],
  context: ['credit', 'card'],
});

const registry = new RecognizerRegistry([
  wrap(cc, ['CREDIT_CARD']),
  wrap(new IbanRecognizer(), ['IBAN_CODE']),
  new GlinerRecognizer({ supportedEntities: LABELS }),
]);
const engine = new AnalyzerEngine({ registry });

const TEXT = 'Sarah Connor, born 1984-05-12, lives at 1600 Pennsylvania Avenue Northwest. '
  + 'Her credit card is 4095-2609-9393-4932 and her IBAN is DE89370400440532013000.';

const artifacts = await nlp.processText(TEXT);
const results = engine.analyze(TEXT, 'en', { nlpArtifacts: artifacts });

console.log(`entities offered to the registry: ${engine.getSupportedEntities('en').join(', ')}\n`);
for (const r of results) {
  const src = r.analysisExplanation?.recognizer ?? '?';
  console.log(`  ${r.score.toFixed(3)}  ${r.entityType.padEnd(14)} ${JSON.stringify(TEXT.slice(r.start, r.end)).padEnd(38)} ${src}`);
}
