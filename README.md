# presidio-wasm

A TypeScript/WASM port of [Microsoft Presidio](https://github.com/microsoft/presidio)'s
analyzer, so PII detection can run **in the browser** — the document never leaves the machine.

Status: **stages 1–5 ported and verified against Presidio — the pipeline runs end to end.** Regex matching, checksum
validation, and scored recognizer results — including the custom `analyze()` overrides for
IBANs and phone numbers — reproduce upstream behaviour case for case. Context
enhancement does too, including the browser lemmatizer that replaces spaCy: it keeps 338 of the
340 context words that are matchable at all upstream. The analyzer engine (stage 5) is next.

## Why

Presidio is the de-facto open-source PII framework, and it is Python. That rules it out for
client-side detection, which is the only architecture where a service can honestly claim it
never sees your plaintext. This project ports the analyzer's *architecture* — recognizer
registry, pattern + checksum validators, context-aware score enhancement, analysis explanations
— to run natively in a browser.

Scope: **88% of Presidio's 83 predefined recognizers (73) are pattern + checksum** and port
mechanically. The Python NLP engines (spaCy/stanza/transformers) are replaced rather than
ported; ML detection is handled by GLiNER via ONNX Runtime Web, and Presidio's LLM-backed
recognizers (`LMRecognizer`, `LangExtractRecognizer`) become a provider interface.

## The oracle (why this repo starts with fixtures, not code)

A port is only as good as its evidence of equivalence. Rather than hand-translating Presidio's
test suite into TypeScript — producing two suites that drift — this repo **extracts a shared
corpus from Presidio's own tests** and runs both implementations against it.

The extractor intercepts recognizer calls at runtime instead of parsing
`@pytest.mark.parametrize` tables, for two reasons:

1. **There are 20+ distinct parametrize signatures** across the recognizer tests. Static
   extraction needs a bespoke handler per shape and breaks on every upstream addition.
2. **Most rows never assert scores.** `test_credit_card_recognizer.py` passes
   `expected_scores=()` on 18 of 19 cases. Extracting *assertions* would yield a corpus with
   almost no score data — exactly what the port needs most, since confidence thresholds and
   context boosts are the subtle part.

Recording actual `RecognizerResult`s captures what Presidio *does*, not what its authors
happened to assert, across every input they thought worth testing.

### Corpus

Generated from Presidio at commit `760d6c8`. Captured **per pipeline stage**, not just
end-to-end, so a future mismatch is attributable rather than merely detectable:

| Stage | What it isolates | Cases |
| --- | --- | --- |
| 1. regex match | character offsets, before any score exists | 3,549 pattern × text pairs |
| 2. validation | `validate_result` / `invalidate_result`, 88 recognizers | 2,163 |
| 3. recognizer | `analyze()` — stages 1–3 fused | 1,834 |
| 4. context | `enhance_using_context`, with the spaCy lemmas that drove it | 133 |
| 4b. context words | every context word the recognizers declare, in a carrier sentence | 541 |
| 5. engine | `AnalyzerEngine.analyze()` — the full pipeline | 71 |
| | **Total** | **4,201** + 541 |
| | Quarantined | 87 (2%) — 71 from mocked tests, 16 irreproducible |

Each recognizer case records the input text, requested entities, per-call arguments, and the
full result set including `start`/`end`/`score` and the `AnalysisExplanation` — pattern name,
source regex, `original_score`, `validation_result`, and `score_context_improvement`.

**Why stage isolation matters.** A score is not the regex's output; it is transformed at four
subsequent points. A credit card scores 0.3 from its pattern, then jumps to 1.0 because Luhn
passes. A ZIP scores 0.3, then reaches 0.65 because the lemma `"zip"` sits nearby. If the port
only checked the finished result, a wrong score would have five candidate causes. Stage 2's
capture is tri-state (`True` → 1.0, `False` → 0.0, `None` → leave alone), a distinction that is
invisible end-to-end, and stage 4's capture includes spaCy's actual lemmas — the direct target
for the browser lemmatizer that replaces it.

The stage-4b fixture is generated separately (`make gen-context-words`) rather than captured
from the test suite, because the suite exercises only about a dozen distinct context words —
too few to judge a lemmatizer swap on.

### Two things the corpus gets right that are easy to get wrong

**Recognizer class name is not identity.** Presidio's tests construct the same class several
ways — `DeVatIdRecognizer()` vs `DeVatIdRecognizer(strict_checksum=True)`, `PatternRecognizer`
with 14 different pattern sets — and these return different results for identical input. Cases
are keyed on a config fingerprint plus call arguments, so `DE123456789` correctly records
*matched at 0.5* under the default and *no match* under strict checksum. Keying on class name
alone silently discards whichever variant ran second.

**Some upstream tests monkeypatch internals.** `test_when_finditer_times_out_then_returns_empty_results`
patches `re.finditer` to raise, then asserts `[]` — recording "IbanRecognizer finds nothing in a
valid IBAN," which is false in normal operation. Any case whose result is not reproducible from
(recognizer, config, call args, entities, text) is written to `fixtures/quarantine.json` with
its originating test id and excluded from the corpus.

## Layout

```
fixtures/                     the corpus — committed, deterministic, byte-stable
  manifest.json               counts, pinned presidio commit, quarantine summary
  recognizers/<Name>.json     stage 3 -- per recognizer, split by config variant
  validation.json             stage 2 -- checksum validation in isolation
  context.json                stage 4a -- context enhancement + the lemmas behind it
  context-words.json          stage 4b -- every declared context word + spaCy's artifacts
  engine.json                 stage 5 -- full-pipeline AnalyzerEngine cases
  quarantine.json             excluded cases + why
reference/presidio/           submodule, pinned
tools/oracle/                 the extractor (pytest plugin + normalizer)
```

## Regenerating

Requires Python 3.12 and [uv](https://github.com/astral-sh/uv).

```bash
make oracle
```

This installs Presidio **from the pinned submodule** (never PyPI, so the oracle and the
reference source cannot drift), runs its full suite under the capture plugin, and normalizes
the result. Output is deterministic — a clean run produces a byte-identical corpus, so any real
behavioural change appears as a reviewable diff.

Expect `39 failed, 3166 passed, 18 errors` from the upstream suite. The failures are confined to
Azure, langextract, and `nlp_engine_provider` tests — components this port replaces rather than
ports — and to spaCy models that are not installed.

## Roadmap

| | | Status |
| --- | --- | --- |
| 0 | Repo, pinned reference, fixture extractor | done |
| 1 | Conformance corpus + baseline | done |
| 2 | Regex translation layer (stage 1) | done — 3549 / 3549 |
| 3 | Checksum + structural validators (stage 2), 48 of 49 recognizers | done — 1006, 0 mismatch |
| 4 | `PatternRecognizer`: regex + validation + scoring (stage 3) | done — 1163, 0 mismatch |
| 4b | `IbanRecognizer.analyze`: the first `analyze()` override | done — 329, 0 mismatch |
| 4c | `PhoneRecognizer` + ZA subclasses via `libphonenumber-js` | done — 134 / 138, 4 unsupported |
| 5 | `LemmaContextAwareEnhancer` (stage 4a) | done — 133, 0 mismatch |
| 6 | Browser lemmatizer replacing spaCy (stage 4b) | done — 44 / 44 cases, 338 / 340 context words |
| 7 | `AnalyzerEngine`: registry, thresholds, overlap resolution (stage 5) | done — 30 / 74 reachable, 0 mismatch |
| 8 | GLiNER via ONNX Runtime Web; LLM-recognizer provider interface | next |

Verify the ported stages with:

```bash
make regex-diff validation-diff recognizer-diff context-diff lemma-diff context-word-diff engine-diff
```

The one outstanding stage-2 recognizer is `EmailRecognizer`, which delegates to the Public
Suffix List; see [TODO.md](TODO.md) for that decision.

### Stage 4 carried the main technical risk — and it is now measured

`LemmaContextAwareEnhancer` uses spaCy lemmas to raise a pattern match's score when context
words appear nearby ("card number:" next to a Luhn hit). Without an equivalent, every pattern
recognizer loses its context boost and all tuned thresholds shift. spaCy does not run in a
browser, and no JavaScript library tokenizes the way it does.

It was split in two so the risk could be attributed. **Stage 4a** is the enhancement algorithm,
fed the lemmas spaCy actually produced (recorded in `fixtures/context.json`) — 133 cases, exact.
**Stage 4b** swaps in [wink-nlp](https://winkjs.org/wink-nlp/) and re-runs the same algorithm, so
any divergence belongs to the lemmatizer alone.

The benchmark is deliberately **outcome** agreement, not token agreement: wink keeps
`4095-2609-9393-4932` as one token where spaCy emits seven, so comparing tokens fails for every
candidate and distinguishes none of them. What downstream actually reads is the score boost.

| gate | measures | result |
| --- | --- | --- |
| `make lemma-diff` | the 44 corpus cases with a real NLP engine behind them | 44 / 44 |
| `make context-word-diff` | all 541 context words the shipped recognizers declare | 338 / 340 |

The denominator is 340, not 541: keywords are single tokens, so the 201 declared context words
containing a space or hyphen cannot be matched by *any* engine, spaCy included — see
[docs/upstream-findings.md](docs/upstream-findings.md) §4. The two remaining losses are a Turkish
and a German word that an English tokenizer splits apart.

Two deliberate divergences from Presidio make that number possible, both measured rather than
assumed and both pinned in `src/nlp/wink.test.ts`: `NlpArtifacts.surfaces` carries each token's
surface form alongside its lemma (wink stems "routing" to "rout"), and spaCy's own stopword list
replaces wink's per-token flag (wink lemmatizes "plz" to "please", then discards it as a
stopword). Artifacts without `surfaces` behave exactly as Presidio does, which is how stage 4a
keeps verifying.

**Browser cost:** ~0.98 MB gzipped for the wink model plus ~39 KB for the library, ~50 ms to
initialize. Lazy-load it — it should not sit in an initial bundle.

## License

[MIT](LICENSE), matching upstream Presidio.

This is a derivative work of [Microsoft Presidio](https://github.com/microsoft/presidio)
(Copyright (c) Presidio Contributors, MIT). Both the ported source and the `fixtures/` corpus —
which is generated by executing Presidio's own test suite — incorporate upstream work, and the
attribution section of [LICENSE](LICENSE) applies to them. `reference/presidio` is a pinned
submodule; only its commit reference is recorded here, not its contents.
