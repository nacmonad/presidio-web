# presidio-wasm

A TypeScript/WASM port of [Microsoft Presidio](https://github.com/microsoft/presidio)'s
analyzer, so PII detection can run **in the browser** — the document never leaves the machine.

Status: **Phase 1 complete.** The differential-testing oracle is built; the port itself has not
started.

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

Generated from Presidio at commit `760d6c8`:

| | |
| --- | --- |
| Recognizers | 96 |
| Config variants | 124 |
| Recognizer cases | 1,837 |
| Engine (full-pipeline) cases | 85 |
| **Total** | **1,922** |
| Quarantined | 14 (0.7%) |

Each case records the input text, requested entities, per-call arguments, and the full result
set including `start`/`end`/`score` and the `AnalysisExplanation` — pattern name, source regex,
`original_score`, `validation_result`, and `score_context_improvement`.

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
  recognizers/<Name>.json     per recognizer, split by config variant
  engine.json                 full-pipeline AnalyzerEngine cases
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

| Phase | | Status |
| --- | --- | --- |
| 0 | Repo, pinned reference, fixture extractor | done |
| 1 | Conformance corpus + baseline | done |
| 2 | Port `Pattern`/`PatternRecognizer`/registry + 73 pattern recognizers | next |
| 3 | Browser lemmatizer + `LemmaContextAwareEnhancer` | |
| 4 | GLiNER via ONNX Runtime Web | |
| 5 | LLM-recognizer provider interface | |

Phase 3 carries the main technical risk. `LemmaContextAwareEnhancer` uses spaCy lemmas to raise
a pattern match's score when context words appear nearby ("card number:" next to a Luhn hit).
Without an equivalent, every pattern recognizer loses its context boost and all tuned thresholds
shift. The corpus records `score_context_improvement` per result, so the substitute can be
measured directly rather than guessed at.

## License

[MIT](LICENSE), matching upstream Presidio.

This is a derivative work of [Microsoft Presidio](https://github.com/microsoft/presidio)
(Copyright (c) Presidio Contributors, MIT). Both the ported source and the `fixtures/` corpus —
which is generated by executing Presidio's own test suite — incorporate upstream work, and the
attribution section of [LICENSE](LICENSE) applies to them. `reference/presidio` is a pinned
submodule; only its commit reference is recorded here, not its contents.
