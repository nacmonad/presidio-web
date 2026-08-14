/**
 * Measure what quantization costs GLiNER recall.
 *
 * The quantized model is the only realistic browser download (43.7 MB against fp32's
 * 172.7 MB), so the question is not whether it runs but whether it still detects. Run
 * `make gliner-models` first; weights are gitignored.
 *
 * Small by design and small in what it proves: 8 sentences, 13 expected labels, scored on
 * whether the label was found at all rather than on span boundaries. Enough to reject a
 * precision, not enough to accept one.
 */
import { AutoTokenizer } from '@huggingface/transformers';
import * as ort from 'onnxruntime-node';
import { Gliner } from '../dist/nlp/gliner.js';
const DIR = '/Users/pointcoexpedro/Dev/presidio-wasm/models/gliner-pii-edge-v1.0';
const tok = await AutoTokenizer.from_pretrained(DIR, { local_files_only: true });
const mk = async (f) => new Gliner(await ort.InferenceSession.create(`${DIR}/onnx/${f}`),
  (t) => tok.encode(t, { add_special_tokens: false }), (ty, d, dm) => new ort.Tensor(ty, d, dm));

const LABELS = ['name','phone number','email address','address','social security number','credit card number','date of birth'];
const CASES = [
  ['John Smith called from 415-555-1234 about his account.', ['name','phone number']],
  ['Please email maria.garcia@example.org before Friday.', ['email address']],
  ['Patient Sarah Connor, DOB 1984-05-12, SSN 078-05-1120.', ['name','date of birth','social security number']],
  ['Ship it to 1600 Pennsylvania Avenue Northwest Washington DC 20500.', ['address']],
  ['My card is 4095-2609-9393-4932 and expires soon.', ['credit card number']],
  ['Dr. Emily Watson can be reached at +44 20 7946 0958.', ['name','phone number']],
  ['The meeting with Robert Chen is at noon.', ['name']],
  ['Contact: alice@corp.co.uk, phone 020 7946 0018.', ['email address','phone number']],
];

// fp16 is deliberately absent: its exported graph does not load under *any* backend --
// onnxruntime-node CPU and onnxruntime-web wasm both reject it with
//   Type (tensor(float16)) of output arg (.../rotary_emb/Cast_1_output_0) does not match
//   expected type (tensor(float))
// which is a malformed export, not a missing kernel. See TODO.md.
const models = { quint8: await mk('model_quint8.onnx'), fp32: await mk('model.onnx') };
const stats = {};
for (const [name, g] of Object.entries(models)) {
  let hit = 0, want = 0, times = [];
  const misses = [];
  for (const [text, expected] of CASES) {
    const t0 = performance.now();
    const out = await g.detect(text, LABELS, { threshold: 0.3 });
    times.push(performance.now() - t0);
    const got = new Set(out.map(e => e.label));
    for (const e of expected) { want++; if (got.has(e)) hit++; else misses.push(`${e} in ${JSON.stringify(text.slice(0,38))}`); }
  }
  stats[name] = { hit, want, ms: (times.reduce((a,b)=>a+b,0)/times.length).toFixed(0), misses };
}
for (const [n, s] of Object.entries(stats)) {
  console.log(`${n.padEnd(7)} label recall ${s.hit}/${s.want}   avg ${s.ms} ms/doc`);
  for (const m of s.misses) console.log(`          MISS ${m}`);
}
