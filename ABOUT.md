<div align="center">

<img src=".github/assets/presidio-web-mark.png" alt="" width="72" height="72">

# About presidio-web

**Presidio, right in your browser.**

</div>

---

## What it is

`presidio-web` is a TypeScript port of [Microsoft Presidio](https://github.com/microsoft/presidio)'s
analyzer: the recognizer registry, the pattern and checksum validators, context-aware score
enhancement, and analysis explanations. It runs wherever JavaScript runs — a browser tab, a Web
Worker, a Node process — with no Python interpreter and no analysis service in the path.

It is distributed as one npm package, [`presidio-web`](https://www.npmjs.com/package/presidio-web),
and demonstrated by a companion browser application you can
[try in your browser](https://nacmonad.github.io/presidio-web-demo/)
([source](https://github.com/nacmonad/presidio-web-demo)).

## The problem it addresses

Teams increasingly need to strip sensitive information out of documents *before* those documents
enter an application or an LLM workflow. The established tool for that job is Presidio, and Presidio
is Python: to use it you install an interpreter, resolve a dependency tree, and usually stand up a
service that receives the very plaintext you are trying to protect.

That last part is the interesting one. A hosted redaction service asks you to upload the document
you are protecting, which makes "we never see your data" a promise rather than a property. Moving
the analyzer to where the document already is turns it into a structural fact — one you can check by
disconnecting the network and redacting a document anyway.

## Who it is for

**Privacy and security engineers** building internal workflows for organizations that handle
confidential material — legal, healthcare, support, journalism. They care about where the data
boundary sits, whether it can be audited, and what the tool honestly does not do.

**Application engineers** who want PII detection inside a web app without operating another
service. They care about JavaScript ergonomics, bundle cost, runtime compatibility, and predictable
output.

**Domain users**, reached through the demo application rather than the package. They care about one
question — *does my file get uploaded?* — and should be able to answer it without reading source.

## How it relates to Microsoft Presidio

It is a port, not a reimplementation, and the distinction is enforced mechanically.

Behaviour is held to a corpus of **4,568 cases extracted by running Presidio's own test suite**
under a capture plugin, recorded per pipeline stage so any disagreement is attributable to a
specific stage rather than merely visible at the end. Fixtures are never hand-written. When
Presidio changes, the corpus is regenerated and the diff *is* the behavioural change.

Three consequences worth stating:

- **Upstream bugs are reproduced, not fixed.** A port that silently improves on its reference
  cannot be trusted to be a port. Defects go to
  [`docs/upstream-findings.md`](docs/upstream-findings.md) and upstream, not into a quiet local
  patch.
- **Divergences are governed.** Where a JavaScript library has a gap, the gap is filled and
  measured; where the browser environment forces a different approach, the extension is additive
  and opt-out-able. Every divergence carries a number.
- **Parity is claimed as "near one-to-one", never as perfect.** Two phone leniency levels are
  refused outright rather than silently downgraded, one recognizer is unported, and the limits of
  each gate are written down next to its result.

This project is independent. It is not affiliated with or endorsed by Microsoft.

## Design principles

- **Show the boundary.** Make local execution, storage and network behaviour visible, rather than
  gesturing at privacy with a padlock icon.
- **Reduce the ceremony.** A technically sophisticated tool should still be direct to operate;
  advanced detail stays available without being mandatory.
- **Earn calmness.** Restraint and factual evidence, not fear, urgency or compliance theater.
- **Stay inspectable.** Prefer explicit states, published source and reproducible numbers over
  claims that can only be taken on trust.
- **Pay only for what you use.** The 173 MB ML tier and the 3.8 MB lemmatizer sit behind separate
  installs and separate imports, so a pattern-only consumer ships neither.

## What this project refuses to be

- Not a hosted document-processing service.
- Not a compliance claim. Using it does not by itself establish HIPAA, GDPR or any other regulatory
  outcome; that depends on the whole system around it.
- Not a branded collection of regular expressions.
- Not vague about its runtime, storage, network behaviour or current limitations.
- Not a replacement for an organization's security and compliance program.

## Project shape

| piece | what it does |
| --- | --- |
| [`presidio-web`](packages/presidio-web) | the published npm package — analyzer, recognizers, validators, GLiNER runtime |
| [`fixtures/`](fixtures) | the differential corpus, generated by executing Presidio's test suite |
| [`tools/oracle/`](tools/oracle) | the pytest capture plugin and table generators that produce it |
| [conformance gates](packages/presidio-web/src/conformance) | one differential test per pipeline stage, runnable without Python |
| [`presidio-web-demo`](https://nacmonad.github.io/presidio-web-demo/) | the browser application: Web Worker, OPFS model storage, WebGPU/WASM, redaction UI ([source](https://github.com/nacmonad/presidio-web-demo)) |

## Status

`0.1.2`. Stages 1–5 are ported and verified, the pipeline runs end to end, and the package is on
npm. The API will move before 1.0. Current limitations and the ranked work queue live in
[TODO.md](TODO.md); the working method and the rules for changing any of this live in
[CONTRIBUTING.md](CONTRIBUTING.md).

## Brand

| token | value | use |
| --- | --- | --- |
| Presidio Blue | `#4B83E6` | primary mark, interactive elements, browser and runtime structure |
| Local Teal | `#36C6AD` | accent — local activity, active state, completed processing |
| Deep Ink | `#050B11` | primary dark background |
| Cloud White | `#F7F9F9` | light background, high-contrast text |

The mark is a constructed P inside a rounded browser window, with teal bars forming a W in the open
baseline: Presidio, delivered through the web. Assets live in
[`.github/assets/`](.github/assets).

## License and credit

[MIT](LICENSE), matching upstream Presidio. This is a derivative work of Microsoft Presidio
(Copyright (c) Presidio Contributors, MIT); both the ported source and the corpus incorporate
upstream work, and the attribution section of [LICENSE](LICENSE) applies.

Built on [wink-nlp](https://winkjs.org/wink-nlp/),
[libphonenumber-js](https://github.com/catamphetamine/libphonenumber-js),
[GLiNER](https://github.com/urchade/GLiNER) and
[ONNX Runtime Web](https://onnxruntime.ai/docs/get-started/with-javascript/web.html).
