# presidio-web

**PII detection that runs on the client, so the document never leaves the machine.**

A TypeScript port of [Microsoft Presidio](https://github.com/microsoft/presidio)'s analyzer —
the recognizer registry, pattern and checksum validators, context-aware score enhancement and
analysis explanations — rebuilt to run in a browser and verified case-for-case against the
Python original.

```bash
npm install presidio-web
```

## Why

Every hosted redaction service asks you to upload the document you are trying to protect. That
is not a policy problem, it is an architecture problem: a service that receives your plaintext
can always see your plaintext, whatever its privacy page says.

Presidio is the de-facto open-source PII framework and it is Python, which rules out the one
architecture where "we never see your data" is a structural fact rather than a promise. This
port moves the analyzer to where the document already is.

## Two tiers, and you only pay for what you use

Pattern and checksum detection — credit cards, IBANs, phone numbers, 70+ recognizers — is about
1 MB and effectively instant. ML detection for names, addresses and free-text entities is a
173 MB model. The split is a packaging fact, not a promise: **a pattern-only consumer installs
no ML dependency and no NLP model at all.**

```ts
import { AnalyzerEngine, RecognizerRegistry, IbanRecognizer } from 'presidio-web';

const engine = new AnalyzerEngine({ registry: new RecognizerRegistry([new IbanRecognizer()]) });
engine.analyze('IBAN DE89370400440532013000', 'en');
// [{ entityType: 'IBAN_CODE', start: 5, end: 27, score: 1.0, ... }]
```

Context-aware scoring needs a lemmatizer, which lives behind its own subpath so the 3.8 MB model
never enters a bundle that does not ask for it:

```bash
npm install wink-nlp wink-eng-lite-web-model
```

```ts
import { WinkLemmatizer } from 'presidio-web/wink';
```

Adding GLiNER for names and free-text entities keeps the engine synchronous: inference happens
once while NLP artifacts are produced, mirroring how Presidio runs spaCy before any recognizer
executes. The ONNX session, tokenizer and tensor factory are **injected**, so this library never
imports a backend — the same code runs under `onnxruntime-web` in a browser or
`onnxruntime-node` in tests.

```
1.000  CREDIT_CARD    "4095-2609-9393-4932"
1.000  IBAN_CODE      "DE89370400440532013000"
0.963  name           "Sarah Connor"
0.958  date of birth  "1984-05-12"
0.933  address        "1600 Pennsylvania Avenue Northwest"
```

## Fidelity

Held to Presidio's own behaviour by a corpus extracted from Presidio's test suite — **4,204
cases** captured at commit `760d6c8`, recorded per pipeline stage so a failure is attributable
rather than merely detectable.

| stage | what it checks | result |
| --- | --- | --- |
| 1 · regex translation | Python `regex` → JS `RegExp`, span for span | **3550 / 3550** |
| 2 · validators | checksums and structural rules, 48 of 49 recognizers | **1007**, 0 mismatch |
| 3 · recognizers | `analyze()` — matching, validation and scoring fused | **1626**, 0 mismatch |
| 4a · context enhancement | score boosts from surrounding lemmas | **133**, 0 mismatch |
| 4b · browser lemmatizer | replaces spaCy; every declared context word | **338 / 340** (99.4%) |
| 5 · analyzer engine | registry, thresholds, allow lists, deduplication | **30**, 0 mismatch |
| GLiNER | vs the reference Python implementation, same model | **14 / 14** spans, score delta −0.000 |

Plus 57 unit tests covering the branches the corpus provably cannot reach.

**What these numbers do not say.** Green gates measure agreement with Presidio, not detection
quality in absolute terms — a faithful port inherits its false negatives too. Several gates are
also narrower than their case counts suggest, and that is written down rather than glossed: the
329-case IBAN gate still passes at 327 with the mechanism it exists to test removed, and the 30
engine cases exercise no allow list, threshold or entity filter at all.

## What had to change to leave Python

| Python | browser | evidence |
| --- | --- | --- |
| `regex` module | a translation layer to JS `RegExp` | 3550 / 3550 spans; `regex` accepts patterns JS rejects, so this cannot be a pass-through |
| spaCy — tokens, lemmas, stopwords | [wink-nlp](https://winkjs.org/wink-nlp/) | 99.4% of declared context words still match |
| `phonenumbers` | [libphonenumber-js](https://github.com/catamphetamine/libphonenumber-js) | with `isNationalPrefixPresentIfRequired` ported in, which the JS library skips |
| spaCy NER | [GLiNER](https://github.com/urchade/GLiNER) via ONNX | 14 / 14 exact spans against the reference |

Arithmetic needed care too: IBAN's mod-97 checksum reaches 46 digits, far past
`Number.MAX_SAFE_INTEGER`. A running remainder agrees with Python on all 420 corpus IBANs,
where naive `Number()` agrees on 17.

Nothing here is compiled to WebAssembly. The name refers to where it runs, not how it was built.

## Status

`0.1.0`. Stages 1–5 are ported and verified and the pipeline runs end to end, but the API will
move before 1.0 and nothing has yet run in a real browser — models load under ONNX Runtime Web's
wasm backend, which is encouraging but not the same claim.

Two known refusals rather than silent wrong answers: phone-number leniency levels 2 and 3
(`STRICT_GROUPING`, `EXACT_GROUPING`) are unsupported, because libphonenumber-js implements only
`POSSIBLE` and `VALID`.

## More

Method, per-stage corpus design, the divergence policy and nine defects reported upstream are in
the [repository](https://github.com/nacmonad/presidio-web).

## License

[MIT](LICENSE), matching upstream Presidio.

This is a derivative work of [Microsoft Presidio](https://github.com/microsoft/presidio)
(Copyright (c) Presidio Contributors, MIT). Both the ported source and the corpus — generated by
executing Presidio's own test suite — incorporate upstream work; the attribution section of
[LICENSE](LICENSE) applies. **Not affiliated with or endorsed by Microsoft.**
