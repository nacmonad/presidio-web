ROOT     := $(shell pwd)
VENV     := $(ROOT)/.venv
PY       := $(VENV)/bin/python
ANALYZER := $(ROOT)/reference/presidio/presidio-analyzer
RAW      := $(ROOT)/tools/oracle/.raw/capture.jsonl

.PHONY: oracle upstream-check venv capture normalize clean regex-spans regex-diff validation-diff gen-iban gen-in-vehicle recognizer-diff context-diff lemma-diff context-word-diff gen-context-words gen-stopwords engine-diff gliner-models gliner-bench gliner-diff type-drift

## What has changed in Presidio's analyzer since the pinned commit?
## Read-only: fetches, reports, and touches nothing. Bumping the submodule and running
## `make oracle` turns any of it into a reviewable fixtures/ diff.
upstream-check:
	@cd $(ROOT)/reference/presidio && git fetch --quiet origin 2>/dev/null || true; \
		PINNED=$$(git rev-parse --short HEAD); \
		LATEST=$$(git rev-parse --short origin/main 2>/dev/null || git rev-parse --short FETCH_HEAD); \
		echo "pinned   $$PINNED"; \
		echo "upstream $$LATEST"; \
		if [ "$$PINNED" = "$$LATEST" ]; then echo; echo "up to date."; exit 0; fi; \
		N=$$(git rev-list --count HEAD..$$LATEST -- presidio-analyzer/presidio_analyzer 2>/dev/null || echo 0); \
		echo; echo "$$N analyzer commit(s) behind"; echo; \
		echo "recognizers touched:"; \
		git diff --name-only HEAD..$$LATEST -- presidio-analyzer/presidio_analyzer/predefined_recognizers 2>/dev/null \
			| sed 's|.*/||' | sort -u | sed 's/^/  /' | head -30; \
		echo; echo "engine / core touched:"; \
		git diff --name-only HEAD..$$LATEST -- \
			presidio-analyzer/presidio_analyzer/analyzer_engine.py \
			presidio-analyzer/presidio_analyzer/pattern_recognizer.py \
			presidio-analyzer/presidio_analyzer/entity_recognizer.py \
			presidio-analyzer/presidio_analyzer/context_aware_enhancers \
			presidio-analyzer/presidio_analyzer/recognizer_registry 2>/dev/null \
			| sed 's|.*/||' | sort -u | sed 's/^/  /' | head -20; \
		echo; \
		echo "next: bump the submodule, then \`make oracle\` -- the fixtures/ diff is the"; \
		echo "      behavioural change, and the gates say whether the port still matches."

## Regenerate the differential-testing corpus from scratch.
oracle: venv capture normalize

venv:
	@test -d $(VENV) || uv venv --python 3.12 $(VENV)
	@# Install Presidio from the pinned submodule, never PyPI: the oracle and the
	@# reference source must not be able to drift.
	@VIRTUAL_ENV=$(VENV) uv pip install -q -e $(ANALYZER) pytest

capture:
	@mkdir -p $(dir $(RAW))
	@cd $(ANALYZER) && \
		PYTHONPATH=$(ROOT)/tools/oracle \
		PRESIDIO_ORACLE_OUT=$(RAW) \
		$(PY) -m pytest tests/ -p presidio_oracle.plugin -q --continue-on-collection-errors \
		|| true

normalize:
	@PYTHONPATH=$(ROOT)/tools/oracle $(PY) -m presidio_oracle.normalize

clean:
	rm -rf $(VENV) $(dir $(RAW))

## Dump per-pattern Python match spans for the regex differential test.
regex-spans:
	@PYTHONPATH=$(ROOT)/tools/oracle $(PY) -m presidio_oracle.dump_spans

## Validate the JS regex translation against Python, pattern by pattern.
regex-diff: regex-spans
	@pnpm --filter presidio-web build >/dev/null
	@node packages/presidio-web/dist/conformance/regex-diff.js

## Stage 2 conformance: ported validators vs Presidio.
validation-diff:
	@pnpm --filter presidio-web build >/dev/null
	@node packages/presidio-web/dist/conformance/validation-diff.js

## Regenerate the IBAN country pattern table from the pinned submodule.
gen-iban:
	@PYTHONPATH=$(ROOT)/tools/oracle $(PY) -m presidio_oracle.gen_iban_patterns

## Regenerate India RTO district tables.
gen-in-vehicle:
	@PYTHONPATH=$(ROOT)/tools/oracle $(PY) -m presidio_oracle.gen_in_vehicle

## Stage 3 conformance: PatternRecognizer.analyze vs Presidio.
recognizer-diff:
	@pnpm --filter presidio-web build >/dev/null
	@node packages/presidio-web/dist/conformance/recognizer-diff.js

## Stage 4a conformance: context enhancer vs Presidio, with spaCy artifacts supplied.
context-diff:
	@pnpm --filter presidio-web build >/dev/null
	@node packages/presidio-web/dist/conformance/context-diff.js

## Stage 4b conformance: browser lemmatizer vs the spaCy artifacts it replaces.
lemma-diff:
	@pnpm --filter presidio-web build >/dev/null
	@node packages/presidio-web/dist/conformance/lemma-diff.js

## Regenerate the context-word breadth fixture (needs spaCy, so it runs from the venv).
gen-context-words:
	@PYTHONPATH=$(ROOT)/tools/oracle $(PY) -m presidio_oracle.gen_context_words

## Regenerate spaCy's English stopword table used when building keywords.
gen-stopwords:
	@PYTHONPATH=$(ROOT)/tools/oracle $(PY) -m presidio_oracle.gen_stopwords

## Stage 4b breadth: how many of the 541 declared context words survive the lemmatizer.
context-word-diff:
	@pnpm --filter presidio-web build >/dev/null
	@node packages/presidio-web/dist/conformance/context-word-diff.js

## Stage 5 conformance: AnalyzerEngine full pipeline vs Presidio.
engine-diff:
	@pnpm --filter presidio-web build >/dev/null
	@node packages/presidio-web/dist/conformance/engine-diff.js

## Download GLiNER weights (~220 MB, gitignored). Apache-2.0.
gliner-models:
	@mkdir -p models/gliner-pii-edge-v1.0/onnx
	@cd models/gliner-pii-edge-v1.0 && \
		B=https://huggingface.co/knowledgator/gliner-pii-edge-v1.0/resolve/main && \
		for f in gliner_config.json special_tokens_map.json tokenizer.json tokenizer_config.json; do \
			test -s $$f || curl -sL -o $$f "$$B/$$f"; done && \
		test -s onnx/model_quint8.onnx || curl -sL -o onnx/model_quint8.onnx "$$B/onnx/model_quint8.onnx" && \
		test -s onnx/model.onnx || curl -sL -o onnx/model.onnx "$$B/onnx/model.onnx"
	@du -h models/gliner-pii-edge-v1.0/onnx/*.onnx

## Differential test: our GLiNER decode vs the reference Python implementation.
gliner-diff:
	@pnpm --filter presidio-web build >/dev/null
	@node packages/presidio-web/bench/gliner-diff.mjs

## Measure quantized vs full-precision GLiNER recall.
gliner-bench:
	@pnpm --filter presidio-web build >/dev/null
	@node packages/presidio-web/bench/gliner.mjs

## Fail if a Python struct has a field our TS types lack.
type-drift:
	@PYTHONPATH=$(ROOT)/tools/oracle $(PY) -m presidio_oracle.type_drift
