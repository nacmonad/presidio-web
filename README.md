# presidio-web

**PII detection that runs on the client, so the document never leaves the machine.**

A TypeScript port of [Microsoft Presidio](https://github.com/microsoft/presidio)'s analyzer —
the recognizer registry, pattern and checksum validators, context-aware score enhancement and
analysis explanations — rebuilt to run in a browser, verified case-for-case against the Python
original.

> **On the name:** nothing here is compiled to WebAssembly. The port is plain TypeScript. The
> only WASM involved belongs to ONNX Runtime Web, a third-party backend the *consumer* supplies
> to run the optional ML detector. The name predates that understanding and is likely to change.

## Why this exists

Every hosted redaction service asks you to upload the document you are trying to protect. That
is not a policy problem, it is an architecture problem: a service that receives your plaintext
can always see your plaintext, whatever its privacy page says.

Presidio is the de-facto open-source PII framework and it is Python, which rules out the one
architecture where "we never see your data" is a structural fact rather than a promise. This
port moves the analyzer to where the document already is.

That matters most for the people with the least room for error — clinicians handling patient
records, lawyers with privileged material, journalists protecting sources, support teams
scrubbing tickets before they reach a vendor. For them the useful property is not accuracy
alone; it is being able to *demonstrate* that nothing was transmitted. Disconnect the network
and redact a document anyway.

## Fidelity

The port is held to Presidio's own behaviour by a corpus extracted from Presidio's test suite —
**4,204 cases** captured at commit `760d6c8`, recorded per pipeline stage so a failure is
attributable rather than merely detectable.

| stage | what it checks | result |
| --- | --- | --- |
| 1 · regex translation | Python `regex` → JS `RegExp`, span for span | **3550 / 3550** |
| 2 · validators | checksums and structural rules, 48 of 49 recognizers | **1007**, 0 mismatch |
| 3 · recognizers | `analyze()` — matching, validation and scoring fused | **1626**, 0 mismatch |
| 4a · context enhancement | score boosts from surrounding lemmas | **133**, 0 mismatch |
| 4b · browser lemmatizer | replaces spaCy; measured across every declared context word | **338 / 340** (99.4%) |
| 5 · analyzer engine | registry, thresholds, allow lists, deduplication | **30**, 0 mismatch |
| GLiNER | vs the reference Python implementation, same model | **14 / 14** spans, score delta −0.000 |

Plus 57 unit tests covering the branches the corpus provably cannot reach.

Reproduce any of it:

```bash
make regex-diff validation-diff recognizer-diff context-diff lemma-diff context-word-diff engine-diff type-drift
```

**What these numbers do not say.** Green gates measure agreement with Presidio, not detection
quality in absolute terms — inheriting a faithful port means inheriting its false negatives too.
Several gates are also narrower than their case counts suggest, and where that is true it is
written down rather than glossed: the 329-case IBAN gate still passes at 327 with the mechanism
it exists to test removed, and the 30 engine cases exercise no allow list, threshold or entity
filter at all. Those paths are covered by hand-written tests instead, with expectations taken
from running Presidio directly.

## What had to change to run in a browser

Presidio leans on four Python-only dependencies. Each needed a replacement, and each replacement
is measured rather than assumed:

| Python | browser | evidence |
| --- | --- | --- |
| `regex` module | a translation layer to JS `RegExp` | 3550 / 3550 spans; `regex` accepts patterns JS rejects, so this cannot be a pass-through |
| spaCy — tokens, lemmas, stopwords | [wink-nlp](https://winkjs.org/wink-nlp/) | 99.4% of declared context words still match; ~1 MB gzipped |
| `phonenumbers` | [libphonenumber-js](https://github.com/catamphetamine/libphonenumber-js) | with `isNationalPrefixPresentIfRequired` ported in, which the JS library skips |
| spaCy NER | [GLiNER](https://github.com/urchade/GLiNER) via ONNX | 14 / 14 exact spans against the reference |

Three findings from that work are worth stating plainly, because they were surprises:

- **wink does not tokenize remotely like spaCy** — and still reproduces context enhancement
  almost exactly, because only the *score boost* reaches downstream, not the tokens. Benchmarking
  token agreement would have rejected every candidate and taught us nothing.
- **wink stems harder than spaCy** ("routing" → "rout"), which silently loses recognizer context
  words. Carrying the surface form alongside the lemma recovers them.
- **GLiNER's `words_splitter_type: "whitespace"` is a misnomer.** It is
  `\w+(?:[-_]\w+)*|\S`, which splits punctuation into its own tokens. Taking the name at face
  value produced spans like `"078-05-1120."` and confidence around 0.6 where the reference
  reports 0.94.

Arithmetic needed care too: IBAN's mod-97 checksum reaches 46 digits, far past
`Number.MAX_SAFE_INTEGER`. A running remainder agrees with Python on all 420 corpus IBANs where
naive `Number()` agrees on 17.

## Two tiers

Pattern and checksum detection — credit cards, IBANs, phone numbers, 70+ recognizers — is about
1 MB and effectively instant. ML detection for names, addresses and free-text entities is a
173 MB model. They are deliberately separable, and the package makes that a packaging fact
rather than a promise: a pattern-only consumer installs no ML dependency at all.

```ts
import { AnalyzerEngine, RecognizerRegistry, IbanRecognizer } from 'presidio-web';

const engine = new AnalyzerEngine({ registry: new RecognizerRegistry([...]) });
engine.analyze('IBAN DE89370400440532013000', 'en');
// [{ entityType: 'IBAN_CODE', start: 5, end: 27, score: 1.0, ... }]
```

Adding GLiNER keeps the engine synchronous: inference happens once while NLP artifacts are
produced, mirroring how Presidio runs spaCy before any recognizer executes. The ONNX session and
tokenizer are injected, so the library never imports a backend and the same code runs under
`onnxruntime-web` in a browser or `onnxruntime-node` in tests.

```
1.000  CREDIT_CARD    "4095-2609-9393-4932"
1.000  IBAN_CODE      "DE89370400440532013000"
0.963  name           "Sarah Connor"
0.958  date of birth  "1984-05-12"
0.933  address        "1600 Pennsylvania Avenue Northwest"
```

## How the evidence works

Rather than hand-translating Presidio's tests into TypeScript — producing two suites that drift —
this repo **extracts a shared corpus by running Presidio's own suite** under a capture plugin,
then holds both implementations to it.

Interception happens at runtime rather than by parsing `@pytest.mark.parametrize`, for two
reasons: there are 20+ distinct parametrize shapes, and most rows never assert scores at all
(`test_credit_card_recognizer.py` passes `expected_scores=()` on 18 of 19 cases). Recording what
Presidio *does* captures the confidence data the port needs most, rather than what its authors
happened to assert.

Details, including the two things the corpus gets right that are easy to get wrong, are in
[docs/](docs/) and [TODO.md](TODO.md).

## Findings reported upstream

Porting something carefully tends to surface things. Six defects in Presidio, plus three in
dependencies, are written up with reproductions in
[docs/upstream-findings.md](docs/upstream-findings.md) — among them a regex missing a `[` that
silently kills a US driver-licence branch, a `remove_duplicates` that returns tied results in
nondeterministic order, and 201 of 541 declared context words that can never match under any
tokenizer.

Each is reproduced faithfully in the port rather than quietly fixed, so the corpus stays honest.

## Status

Stages 1–5 are ported and verified; the pipeline runs end to end. Nothing has yet run in an
actual browser — fp32 and quantized models load under ONNX Runtime Web's wasm backend, which is
encouraging but not the same claim. The browser demo is designed but unbuilt; see
[TODO.md](TODO.md).

## Contributing

The unusual thing about this project is that its correctness claims are mechanical: almost
nothing is verified by reading code and agreeing it looks right, but by running Presidio and
diffing. [CONTRIBUTING.md](CONTRIBUTING.md) covers the working method, how to keep a gate
honest, what happens when Presidio changes (`make upstream-check`), and the rules for
deliberately diverging from the reference.

## License

[MIT](LICENSE), matching upstream Presidio.

This is a derivative work of [Microsoft Presidio](https://github.com/microsoft/presidio)
(Copyright (c) Presidio Contributors, MIT). Both the ported source and the `fixtures/` corpus —
generated by executing Presidio's own test suite — incorporate upstream work, and the attribution
section of [LICENSE](LICENSE) applies. `reference/presidio` is a pinned submodule; only its commit
reference is recorded here, not its contents. Not affiliated with or endorsed by Microsoft.
