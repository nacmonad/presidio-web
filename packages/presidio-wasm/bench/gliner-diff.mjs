/**
 * Differential test against the reference GLiNER (Python, gliner 0.2.28).
 *
 * The same method the rest of this port uses: record what the reference actually does,
 * then hold the TypeScript to it. `fixtures/gliner-oracle.json` was produced by running
 * `GLiNER.predict_entities` on the same texts, labels and threshold.
 *
 * Needs `make gliner-models`; weights are gitignored.
 */
import { readFileSync } from 'node:fs';
import { AutoTokenizer } from '@huggingface/transformers';
import * as ort from 'onnxruntime-node';
import { Gliner } from '../dist/nlp/gliner.js';

const DIR = '/Users/pointcoexpedro/Dev/presidio-wasm/models/gliner-pii-edge-v1.0';
const oracle = JSON.parse(readFileSync(new URL('../../../fixtures/gliner-oracle.json', import.meta.url), 'utf8'));
const LABELS = ['name','phone number','email address','address','social security number','credit card number','date of birth'];

const tok = await AutoTokenizer.from_pretrained(DIR, { local_files_only: true });
const MODEL = process.argv[2] ?? 'model.onnx';
const g = new Gliner(await ort.InferenceSession.create(`${DIR}/onnx/${MODEL}`),
  (t) => tok.encode(t, { add_special_tokens: false }), (ty, d, dm) => new ort.Tensor(ty, d, dm));

const key = (e) => `${e.label}|${e.start}|${e.end}`;
let exact = 0, missing = 0, spurious = 0, scoreGap = [];
for (const c of oracle) {
  const got = await g.detect(c.text, LABELS, { threshold: 0.3 });
  const want = new Map(c.entities.map((e) => [key(e), e]));
  const mine = new Map(got.map((e) => [key(e), e]));
  for (const [k, e] of want) {
    if (mine.has(k)) { exact++; scoreGap.push(mine.get(k).score - e.score); }
    else { missing++; console.log(`  MISSING   ${e.label.padEnd(22)} ${JSON.stringify(e.text)}`); }
  }
  for (const [k, e] of mine) {
    if (!want.has(k)) { spurious++; console.log(`  SPURIOUS  ${e.label.padEnd(22)} ${JSON.stringify(e.text)}  (${e.score.toFixed(3)})  in ${JSON.stringify(c.text.slice(0,40))}`); }
  }
}
const total = exact + missing;
const avgGap = scoreGap.reduce((a,b)=>a+b,0) / (scoreGap.length || 1);
console.log(`\ngliner-diff -- ${MODEL} vs reference GLiNER 0.2.28 (fp32), threshold 0.3\n`);
console.log(`  exact span+label matches  ${exact} / ${total}`);
console.log(`  missing                   ${missing}`);
console.log(`  spurious                  ${spurious}`);
console.log(`  mean score delta          ${avgGap >= 0 ? '+' : ''}${avgGap.toFixed(3)}`);
process.exit(missing + spurious === 0 ? 0 : 1);
