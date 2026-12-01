<div align="center">

<img src=".github/assets/presidio-web-mark.png" alt="" width="92" height="92">

# presidio-web

**Presidio, right in your browser.**

PII detection that runs on the client, so the document never leaves the machine.

### [Try it in your browser →](https://nacmonad.github.io/presidio-web-demo/)

No install, no sign-up, no upload — open the page and analyze a document on your own machine.

[![npm](https://img.shields.io/npm/v/presidio-web?style=flat-square&color=4B83E6&labelColor=050B11&logo=npm&logoColor=white)](https://www.npmjs.com/package/presidio-web)
[![CI](https://img.shields.io/github/actions/workflow/status/nacmonad/presidio-web/ci.yml?branch=main&style=flat-square&label=CI&color=36C6AD&labelColor=050B11)](https://github.com/nacmonad/presidio-web/actions/workflows/ci.yml)
[![conformance](https://img.shields.io/badge/conformance-4%2C568%20cases%20%C2%B7%200%20mismatches-36C6AD?style=flat-square&labelColor=050B11)](#verified-against-presidio-not-asserted)
[![types](https://img.shields.io/badge/types-TypeScript-4B83E6?style=flat-square&labelColor=050B11)](packages/presidio-web/src/types.ts)
[![license](https://img.shields.io/badge/license-MIT-4B83E6?style=flat-square&labelColor=050B11)](LICENSE)

[Try it](https://nacmonad.github.io/presidio-web-demo/) · [Quickstart](#quickstart) · [Why](#why-this-exists) · [Fidelity](#verified-against-presidio-not-asserted) · [Architecture](#what-had-to-change-to-leave-python) · [About](ABOUT.md) · [Contributing](CONTRIBUTING.md)

</div>

---

A TypeScript port of [Microsoft Presidio](https://github.com/microsoft/presidio)'s analyzer — the
recognizer registry, pattern and checksum validators, context-aware score enhancement and analysis
explanations — rebuilt to run in a browser and verified case-for-case against the Python original.

## Quickstart

```bash
npm install presidio-web
```

```ts
import { AnalyzerEngine, RecognizerRegistry, IbanRecognizer } from 'presidio-web';

const engine = new AnalyzerEngine({ registry: new RecognizerRegistry([new IbanRecognizer()]) });

engine.analyze('IBAN DE89370400440532013000', 'en');
// [{ entityType: 'IBAN_CODE', start: 5, end: 27, score: 1.0, ... }]
```

No build step, no service, no Python. Pattern and checksum detection is synchronous and works in
Node and the browser alike. Everything heavier — the lemmatizer, the ML model — is opt-in, behind
its own import, and adds nothing to your bundle until you ask for it.

Every tier is MIT-licensed and free; what differs between them is bytes on the wire.

| you want | you install | what it weighs |
| --- | --- | --- |
| patterns and checksums — cards, IBANs, phones, 70+ recognizers | `presidio-web` | ~1 MB, instant |
| context-aware scoring (Presidio's lemma boost) | `+ wink-nlp` `wink-eng-lite-web-model` | 3.8 MB model |
| names, addresses, free-text entities | `+` a GLiNER ONNX session you supply | 173 MB model |

<details>
<summary><b>Context-aware scoring</b> — the lemmatizer lives behind its own subpath</summary>

```bash
npm install wink-nlp wink-eng-lite-web-model
```

```ts
import { WinkLemmatizer } from 'presidio-web/wink';
```

</details>

<details>
<summary><b>Adding GLiNER</b> — the engine stays synchronous</summary>

Inference happens once while NLP artifacts are produced, mirroring how Presidio runs spaCy before
any recognizer executes. The ONNX session, tokenizer and tensor factory are **injected**, so this
library never imports a backend — the same code runs under `onnxruntime-web` in a browser and
`onnxruntime-node` in tests.

```
1.000  CREDIT_CARD    "4095-2609-9393-4932"
1.000  IBAN_CODE      "DE89370400440532013000"
0.963  name           "Sarah Connor"
0.958  date of birth  "1984-05-12"
0.933  address        "1600 Pennsylvania Avenue Northwest"
```

</details>

The browser demo wires all three together — module worker, injected ONNX session, OPFS model
storage, WebGPU with a WASM fallback. [Try it](https://nacmonad.github.io/presidio-web-demo/) to see what the
pipeline does; read [its source](https://github.com/nacmonad/presidio-web-demo) as the starting point for a real
integration.

## Why this exists

Every hosted redaction service asks you to upload the document you are trying to protect. That is
not a policy problem, it is an architecture problem: a service that receives your plaintext can
always see your plaintext, whatever its privacy page says.

Presidio is the de-facto open-source PII framework and it is Python, which rules out the one
architecture where "we never see your data" is a structural fact rather than a promise. This port
moves the analyzer to where the document already is — your computer.

That matters most for the people with the least room for error: clinicians handling patient
records, lawyers with privileged material, journalists protecting sources, support teams scrubbing
tickets before they reach a vendor. For them the useful property is not accuracy alone; it is being
able to *demonstrate* that nothing was transmitted. Disconnect the network and redact a document
anyway.

## Verified against Presidio, not asserted

The port is held to Presidio's own behaviour by a corpus extracted from Presidio's test suite —
**4,568 cases** captured at release **`2.2.366`** (`211afc33`), recorded per pipeline stage so a
failure is attributable rather than merely detectable.

| stage | what it checks | result |
| --- | --- | --- |
| 1 · regex translation | Python `regex` → JS `RegExp`, span for span | **4760 / 4760** |
| 2 · validators | checksums and structural rules, 55 of 56 recognizers | **1069**, 0 mismatch |
| 3 · recognizers | `analyze()` — matching, validation and scoring fused | **1740**, 0 mismatch |
| 4a · context enhancement | score boosts from surrounding lemmas | **250**, 0 mismatch |
| 4b · browser lemmatizer | replaces spaCy; measured across every declared context word | **356 / 358** (99.4%) |
| 5 · analyzer engine | registry, thresholds, allow lists, deduplication | **156**, 0 mismatch |
| GLiNER | vs the reference Python implementation, same model | **14 / 14** spans, score delta −0.000 |

Plus 72 unit tests covering the branches the corpus provably cannot reach.

Reproduce any of it. Every gate but `regex-diff` runs from the committed corpus with no Python
installed:

```bash
pnpm install
pnpm verify        # build · 72 unit tests · six conformance gates
```

The seventh gate, `regex-diff`, needs Python once to dump reference spans, and `type-drift`
compares against the pinned submodule:

```bash
make regex-diff type-drift    # requires the Python oracle; see CONTRIBUTING.md
```

**What these numbers do not say.** Green gates measure agreement with Presidio, not detection
quality in absolute terms — inheriting a faithful port means inheriting its false negatives too.
Several gates are also narrower than their case counts suggest, and where that is true it is
written down rather than glossed: the 329-case IBAN gate still passes at 327 with the mechanism it
exists to test removed, and the 156 engine cases still exercise no allow list at all (and only 2
ad-hoc recognizer cases). Those paths are covered by hand-written tests instead, with expectations
taken from running Presidio directly.

## What had to change to leave Python

Presidio leans on four Python-only dependencies. Each needed a replacement, and each replacement is
measured rather than assumed:

| Python | browser | evidence |
| --- | --- | --- |
| `regex` module | a translation layer to JS `RegExp` | 4760 / 4760 spans; `regex` accepts patterns JS rejects, so this cannot be a pass-through |
| spaCy — tokens, lemmas, stopwords | [wink-nlp](https://winkjs.org/wink-nlp/) | 99.4% of declared context words still match; ~1 MB gzipped |
| `phonenumbers` | [libphonenumber-js](https://github.com/catamphetamine/libphonenumber-js) | with `isNationalPrefixPresentIfRequired` ported in, which the JS library skips |
| spaCy NER | [GLiNER](https://github.com/urchade/GLiNER) via ONNX | 14 / 14 exact spans against the reference |

Three findings from that work are worth stating plainly, because they were surprises:

- **wink does not tokenize remotely like spaCy** — and still reproduces context enhancement almost
  exactly, because only the *score boost* reaches downstream, not the tokens. Benchmarking token
  agreement would have rejected every candidate and taught us nothing.
- **wink stems harder than spaCy** ("routing" → "rout"), which silently loses recognizer context
  words. Carrying the surface form alongside the lemma recovers them.
- **GLiNER's `words_splitter_type: "whitespace"` is a misnomer.** It is `\w+(?:[-_]\w+)*|\S`, which
  splits punctuation into its own tokens. Taking the name at face value produced spans like
  `"078-05-1120."` and confidence around 0.6 where the reference reports 0.94.

Arithmetic needed care too: IBAN's mod-97 checksum reaches 46 digits, far past
`Number.MAX_SAFE_INTEGER`. A running remainder agrees with Python on all 420 corpus IBANs where
naive `Number()` agrees on 17.

Nothing here is compiled to WebAssembly. The name refers to where it runs, not how it was built.

## How the evidence works

Rather than hand-translating Presidio's tests into TypeScript — producing two suites that drift —
this repo **extracts a shared corpus by running Presidio's own suite** under a capture plugin, then
holds both implementations to it.

Interception happens at runtime rather than by parsing `@pytest.mark.parametrize`, for two reasons:
there are 20+ distinct parametrize shapes, and most rows never assert scores at all
(`test_credit_card_recognizer.py` passes `expected_scores=()` on 18 of 19 cases). Recording what
Presidio *does* captures the confidence data the port needs most, rather than what its authors
happened to assert.

Details, including the two things the corpus gets right that are easy to get wrong, are in
[docs/](docs/) and [TODO.md](TODO.md).

## Findings reported upstream

Porting something carefully tends to surface things. Seven findings in Presidio, plus three in
dependencies, are written up with reproductions in
[docs/upstream-findings.md](docs/upstream-findings.md) — among them a regex missing a `[` that
silently kills a US driver-licence branch, an unreachable diplomatic-plate loop in
`InVehicleRegistrationRecognizer`, and 201 of 559 declared context words that can never match under
any tokenizer (a sixth, nondeterministic tie order in `remove_duplicates`, was fixed upstream in
`2.2.366`).

Each is reproduced faithfully in the port rather than quietly fixed, so the corpus stays honest.

## Status

`0.1.2`, [published on npm](https://www.npmjs.com/package/presidio-web). Stages 1–5 are ported and
verified and the pipeline runs end to end, but the API will move before 1.0.

Known and deliberate:

- **Two refusals rather than silent wrong answers.** Phone leniency levels 2 and 3
  (`STRICT_GROUPING`, `EXACT_GROUPING`) are unsupported, because libphonenumber-js implements only
  `POSSIBLE` and `VALID`.
- **`EmailRecognizer` is not ported yet** — 4 corpus cases, tracked in [TODO.md](TODO.md).
- **`IpRecognizer`'s validator transcribes CPython's `ipaddress.ip_interface` directly**,
  because upstream's tests never exercise most of that grammar (leading zeros, `::`
  compression bounds, dotted-quad netmasks, zone suffixes, length limits). Those branches
  are verified against CPython and pinned by unit tests in `src/validators/ip.test.ts`;
  the rules the corpus cannot reach are listed in [TODO.md](TODO.md).
- **Browser runtime evidence is still thin.** Models load under ONNX Runtime Web's wasm backend and
  the [demo](https://nacmonad.github.io/presidio-web-demo/) drives the published package from a Web Worker, but
  there is no automated in-browser gate yet — so nothing here should be read as a measured browser
  result the way the conformance table is.

## Repo layout

| path | what it is |
| --- | --- |
| `packages/presidio-web/` | the published package — [source](packages/presidio-web/src), [README](packages/presidio-web/README.md) |
| `packages/presidio-web/src/conformance/` | the differential gates, one per pipeline stage |
| `fixtures/` | the corpus, generated by running Presidio. **Never hand-written** |
| `tools/oracle/` | the pytest capture plugin and generators that produce `fixtures/` |
| `reference/presidio` | Presidio, pinned as a submodule. Only the commit is recorded here |
| `docs/upstream-findings.md` | defects found in Presidio and its dependencies, with reproductions |
| `Makefile` | every gate and every regeneration step, one target each |

## Contributing

The unusual thing about this project is that its correctness claims are mechanical: almost nothing
is verified by reading code and agreeing it looks right, but by running Presidio and diffing.
[CONTRIBUTING.md](CONTRIBUTING.md) covers the working method, how to keep a gate honest, what
happens when Presidio changes (`make upstream-check`), and the rules for deliberately diverging
from the reference.

Good first contributions are listed in [TODO.md](TODO.md) — most new recognizers need no code at
all, just a validator and a gate that agrees.

## Privacy boundary

`presidio-web` performs analysis in the calling process — your browser tab, your worker, your Node
process. The library opens no network connections and emits no telemetry.

Two honest qualifications, because the point of this project is that claims are checkable:

- Enabling GLiNER means **fetching model artifacts** from wherever you host them. That request
  carries model file names, not document content.
- Detecting PII locally says nothing about what the *rest* of your system does with the text
  afterwards. This is a building block for a privacy boundary, not a compliance program, and using
  it does not by itself establish HIPAA, GDPR or any other regulatory outcome.

## License

[MIT](LICENSE), matching upstream Presidio.

This is a derivative work of [Microsoft Presidio](https://github.com/microsoft/presidio)
(Copyright (c) Presidio Contributors, MIT). Both the ported source and the `fixtures/` corpus —
generated by executing Presidio's own test suite — incorporate upstream work, and the attribution
section of [LICENSE](LICENSE) applies. `reference/presidio` is a pinned submodule; only its commit
reference is recorded here, not its contents. **Not affiliated with or endorsed by Microsoft.**
