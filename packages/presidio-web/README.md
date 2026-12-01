<img src="https://raw.githubusercontent.com/nacmonad/presidio-web/main/.github/assets/presidio-web-mark.png" alt="" width="80" height="80">

# presidio-web

**Presidio, right in your browser.** PII detection that runs on the client, so the document never
leaves the machine.

**[Try it in your browser →](https://nacmonad.github.io/presidio-web-demo/)** — no install, no upload.

[![npm](https://img.shields.io/npm/v/presidio-web?style=flat-square&color=4B83E6&labelColor=050B11&logo=npm&logoColor=white)](https://www.npmjs.com/package/presidio-web)
[![CI](https://img.shields.io/github/actions/workflow/status/nacmonad/presidio-web/ci.yml?branch=main&style=flat-square&label=CI&color=36C6AD&labelColor=050B11)](https://github.com/nacmonad/presidio-web/actions/workflows/ci.yml)
[![conformance](https://img.shields.io/badge/conformance-4%2C568%20cases%20%C2%B7%200%20mismatches-36C6AD?style=flat-square&labelColor=050B11)](https://github.com/nacmonad/presidio-web#verified-against-presidio-not-asserted)
[![license](https://img.shields.io/badge/license-MIT-4B83E6?style=flat-square&labelColor=050B11)](https://github.com/nacmonad/presidio-web/blob/main/LICENSE)

A TypeScript port of [Microsoft Presidio](https://github.com/microsoft/presidio)'s analyzer — the
recognizer registry, pattern and checksum validators, context-aware score enhancement and analysis
explanations — rebuilt to run in a browser and verified case-for-case against the Python original.

```bash
npm install presidio-web
```

```ts
import { AnalyzerEngine, RecognizerRegistry, IbanRecognizer } from 'presidio-web';

const engine = new AnalyzerEngine({ registry: new RecognizerRegistry([new IbanRecognizer()]) });

engine.analyze('IBAN DE89370400440532013000', 'en');
// [{ entityType: 'IBAN_CODE', start: 5, end: 27, score: 1.0, ... }]
```

No service, no Python, no build step. ESM, typed, side-effect free.

## Why

Every hosted redaction service asks you to upload the document you are trying to protect. That is
not a policy problem, it is an architecture problem: a service that receives your plaintext can
always see your plaintext, whatever its privacy page says.

Presidio is the de-facto open-source PII framework and it is Python, which rules out the one
architecture where "we never see your data" is a structural fact rather than a promise. This port
moves the analyzer to where the document already is.

## Three tiers, and you only download what you use

All three are MIT-licensed and free. The only thing that differs is what each one weighs.

| you want | you install | what it weighs |
| --- | --- | --- |
| patterns and checksums — cards, IBANs, phones, 70+ recognizers | `presidio-web` | ~1 MB, effectively instant |
| context-aware scoring | `+ wink-nlp` `wink-eng-lite-web-model` | 3.8 MB model |
| names, addresses, free-text entities | `+` a GLiNER ONNX session you supply | 173 MB model |

The split is a packaging fact, not a promise: **a pattern-only consumer installs no ML dependency
and no NLP model at all.**

Context-aware scoring needs a lemmatizer, which lives behind its own subpath so its model never
enters a bundle that does not ask for it:

```bash
npm install wink-nlp wink-eng-lite-web-model
```

```ts
import { WinkLemmatizer } from 'presidio-web/wink';
```

Adding GLiNER for names and free-text entities keeps the engine synchronous: inference happens once
while NLP artifacts are produced, mirroring how Presidio runs spaCy before any recognizer executes.
The ONNX session, tokenizer and tensor factory are **injected**, so this library never imports a
backend — the same code runs under `onnxruntime-web` in a browser or `onnxruntime-node` in tests.

```
1.000  CREDIT_CARD    "4095-2609-9393-4932"
1.000  IBAN_CODE      "DE89370400440532013000"
0.963  name           "Sarah Connor"
0.958  date of birth  "1984-05-12"
0.933  address        "1600 Pennsylvania Avenue Northwest"
```

A complete browser integration — module worker, injected ONNX session, OPFS model storage, WebGPU
with a WASM fallback, result merging — is in presidio-web-demo:
[try it](https://nacmonad.github.io/presidio-web-demo/), or read [the source](https://github.com/nacmonad/presidio-web-demo).

## Fidelity

Held to Presidio's own behaviour by a corpus extracted from Presidio's test suite — **4,568 cases**
captured at release **`2.2.366`** (`211afc33`), recorded per pipeline stage so a failure is
attributable rather than merely detectable.

| stage | what it checks | result |
| --- | --- | --- |
| 1 · regex translation | Python `regex` → JS `RegExp`, span for span | **4760 / 4760** |
| 2 · validators | checksums and structural rules, 55 of 56 recognizers | **1069**, 0 mismatch |
| 3 · recognizers | `analyze()` — matching, validation and scoring fused | **1740**, 0 mismatch |
| 4a · context enhancement | score boosts from surrounding lemmas | **250**, 0 mismatch |
| 4b · browser lemmatizer | replaces spaCy; every declared context word | **356 / 358** (99.4%) |
| 5 · analyzer engine | registry, thresholds, allow lists, deduplication | **156**, 0 mismatch |
| GLiNER | vs the reference Python implementation, same model | **14 / 14** spans, score delta −0.000 |

Plus 72 unit tests covering the branches the corpus provably cannot reach. Every gate but stage 1
runs from the committed corpus with no Python installed, on every push.

**What these numbers do not say.** Green gates measure agreement with Presidio, not detection
quality in absolute terms — a faithful port inherits its false negatives too. Several gates are also
narrower than their case counts suggest, and that is written down rather than glossed: the 329-case
IBAN gate still passes at 327 with the mechanism it exists to test removed, and the 30 engine cases
exercise no allow list, threshold or entity filter at all.

## What had to change to leave Python

| Python | browser | evidence |
| --- | --- | --- |
| `regex` module | a translation layer to JS `RegExp` | 4760 / 4760 spans; `regex` accepts patterns JS rejects, so this cannot be a pass-through |
| spaCy — tokens, lemmas, stopwords | [wink-nlp](https://winkjs.org/wink-nlp/) | 99.4% of declared context words still match |
| `phonenumbers` | [libphonenumber-js](https://github.com/catamphetamine/libphonenumber-js) | with `isNationalPrefixPresentIfRequired` ported in, which the JS library skips |
| spaCy NER | [GLiNER](https://github.com/urchade/GLiNER) via ONNX | 14 / 14 exact spans against the reference |

Arithmetic needed care too: IBAN's mod-97 checksum reaches 46 digits, far past
`Number.MAX_SAFE_INTEGER`. A running remainder agrees with Python on all 420 corpus IBANs, where
naive `Number()` agrees on 17.

Nothing here is compiled to WebAssembly. The name refers to where it runs, not how it was built.

## Privacy boundary

Analysis happens in the calling process — your tab, your worker, your Node process. The library
opens no network connections, writes no storage and emits no telemetry.

Two qualifications, because the point of this project is that claims are checkable: enabling GLiNER
fetches model artifacts from wherever you host them (model file names, not document content), and
detecting PII locally says nothing about what the rest of your system does with the text
afterwards. This is a building block for a privacy boundary, not a compliance program.

## Status

`0.1.1`. Stages 1–5 are ported and verified and the pipeline runs end to end, but the API will move
before 1.0, and browser evidence is still thinner than the conformance numbers: models load under
ONNX Runtime Web's wasm backend and the demo drives this package from a Web Worker, but there is no
automated in-browser gate yet.

Two known refusals rather than silent wrong answers: phone-number leniency levels 2 and 3
(`STRICT_GROUPING`, `EXACT_GROUPING`) are unsupported, because libphonenumber-js implements only
`POSSIBLE` and `VALID`. `EmailRecognizer` is not ported yet.

## More

Method, per-stage corpus design, the divergence policy and nine defects reported upstream are in
the [repository](https://github.com/nacmonad/presidio-web) — start with
[ABOUT](https://github.com/nacmonad/presidio-web/blob/main/ABOUT.md) or
[CONTRIBUTING](https://github.com/nacmonad/presidio-web/blob/main/CONTRIBUTING.md).

## License

[MIT](https://github.com/nacmonad/presidio-web/blob/main/LICENSE), matching upstream Presidio.

This is a derivative work of [Microsoft Presidio](https://github.com/microsoft/presidio)
(Copyright (c) Presidio Contributors, MIT). Both the ported source and the corpus — generated by
executing Presidio's own test suite — incorporate upstream work; the attribution section of LICENSE
applies. **Not affiliated with or endorsed by Microsoft.**
