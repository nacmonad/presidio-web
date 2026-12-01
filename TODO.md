# TODO

## ▶ Resume here

**State:** stages 1–5 ported and verified. The pipeline runs end to end. Tree clean, submodule clean, corpus
deterministic. Everything below is reproducible from the repo — no context needed.

```bash
make regex-diff validation-diff recognizer-diff context-diff lemma-diff context-word-diff engine-diff type-drift
pnpm --filter presidio-web test
make gliner-models && make gliner-diff   # needs ~220 MB of weights, gitignored
```

| gate | result |
| --- | --- |
| stage 1 — regex translation | 4760 / 4760 |
| stage 2 — validators (55 of 56 recognizers) | 1069 agreed, 0 mismatch |
| stage 3 — `PatternRecognizer` + IBAN + phones | 1740 agreed, 0 mismatch, 4 unsupported |
| stage 4a — context enhancer | 250 agreed, 0 mismatch |
| stage 4b — browser lemmatizer, corpus | 128 / 128 cases, 91 / 91 boost cases |
| stage 4b — browser lemmatizer, breadth | 356 / 358 context words kept (99.4%) |
| stage 5 — `AnalyzerEngine` | 156 agreed, 0 mismatch (42 skipped: 35 nlp, 6 test-only, 1 mock) |
| GLiNER vs reference `gliner` 0.2.28 | 14 / 14 spans, 0 spurious, score delta -0.000 |
| type-drift | no drift |
| unit tests | 72 pass |

**The browser-detection premise now has a number behind it: a browser lemmatizer
reproduces Presidio's context enhancement on 99.4% of the context words that work at
all under spaCy.** The two it loses — `kayıt`, `st.-nr` — are non-English words the
English tokenizer splits apart (`kay`/`ı`/`t`, `st.`/`-`/`nr`). Tokenization failures,
not lemmatization ones, so no adapter tuning will recover them; only a per-language
model would.

**Every recognizer with corpus evidence is now ported.** The three remaining `analyze()`
overrides are NLP-engine recognizers (`SpacyRecognizer`, `HuggingFaceNerRecognizer`,
`MedicalNERRecognizer`, 39 cases) that GLiNER replaces, plus `ConcreteLMRecognizer` (3),
which becomes the LLM provider interface.

**GLiNER is ported and exact** (`src/nlp/gliner.ts`, `make gliner-diff`). `@lmoe/gliner-onnx`
was evaluated and rejected — it cannot run in a browser — so the runtime is a port with an
injected session and tokenizer. Decision taken: ship fp32; size is fine once cached.

**GLiNER is wired in.** `NlpEngine.processText` (async) runs the lemmatizer and the
detector once per document; `GlinerRecognizer` is a synchronous filter over
`artifacts.entities`, exactly as Presidio's `SpacyRecognizer` reads spaCy's NER back out.
So `AnalyzerEngine.analyze` stays synchronous and every existing gate is untouched.
`bench/pipeline.mjs` shows patterns and GLiNER in one result list:

```
1.000  CREDIT_CARD    "4095-2609-9393-4932"                CreditCardRecognizer
1.000  IBAN_CODE      "DE89370400440532013000"             IbanRecognizer
0.963  name           "Sarah Connor"                       GlinerRecognizer
0.958  date of birth  "1984-05-12"                         GlinerRecognizer
0.933  address        "1600 Pennsylvania Avenue Northwest"  GlinerRecognizer
```

Adding `entities`/`scores` to `NlpArtifacts` also removed the last two `type-drift`
exemptions — those fields now exist rather than being declared out of scope.

**Synced to Presidio `2.2.366` (`211afc33`, latest tagged release).** Capturing inline
registry member configs, `context_aware_enhancer` config, and full `ad_hoc_recognizers`
specs brought all 118 engine cases from the 6 new US Healthcare recognizers (`#2159`) and
the configurable suffix-context cases (`#2373`) into stage 5 (`156 agreed, 0 mismatch`)
and their variable-length lookbehind patterns into `regex-diff` (`4760 / 4760`). Upstream
`e9895a51` (`#2280`) also made `remove_duplicates` deterministic by `entity_type`, now
mirrored in `removeDuplicates`. Next up (post-`2.2.366`): multi-word phrase context
enhancement (`#2394`) and opt-in text normalization (`#2397`) from `05b60e1a` / `2.2.367`.

**Issue #2 closed the `IpRecognizer` and `InVehicleRegistrationRecognizer` validator gaps**
(`IpRecognizer.invalidate_result` now transcribes CPython's `ipaddress.ip_interface`, and
`InVehicleRegistrationRecognizer` mirrors upstream's nested diplomatic branch verbatim;
only `EmailRecognizer` remains unimplemented in stage 2). Because upstream's tests never
exercise most of `ipaddress.ip_interface` or the dead diplomatic branch, those rules are
pinned by unit tests — see the coverage table under Corpus.

**Next: the browser, and it needs a design discussion before code.** wink,
libphonenumber-js and GLiNER are verified only under Node; the only browser-runtime
evidence so far is that fp32 and quint8 load under `onnxruntime-web`'s wasm backend.
Open questions to settle first — worker vs main thread, WebGPU vs wasm, Cache Storage vs
OPFS for a 173 MB model, whether this becomes a PWA, and what the UI shows during a
one-time multi-minute download.

The 31 engine cases whose registries hold `SpacyRecognizer` remain skipped: their expected
results come from spaCy's NER, which GLiNER does not reproduce label-for-label. Reaching
them would mean re-recording those cases against a GLiNER-backed engine, which makes them
a new corpus rather than a conformance target.

Follow the working method below — types → capture → harness → implement.
And check the corpus actually *discriminates* before trusting a green run: the IBAN
override scored 329/329 immediately, yet a deliberately naive implementation scored
327/329, so the number alone proved almost nothing about the mechanism. The phone corpus
by contrast is sharp — it caught two distinct bugs worth 5 and 7 cases.

**Reading order for a cold start:** this file → `README.md` (architecture and corpus
design) → `docs/upstream-findings.md` (Presidio bugs).

Detail for the upstream items lives in [docs/upstream-findings.md](docs/upstream-findings.md).

## Upstream PR candidates (microsoft/presidio)

Found while porting; each is independently useful to upstream regardless of this project.

- [ ] **`UsDriverLicenseRecognizer`: missing `[` makes an alternation branch dead.**
      `us_driver_license_recognizer.py:32` has `|A-Z]{2}[0-9]{2,5}|` where `[A-Z]{2}` is
      intended. As written it matches the literal `"A-Z]]12"` and never `"AB12"`, so the
      branch silently reduces recall. Python accepts it without warning.
      *Fix is one character. Should include a test asserting `AB12345` matches.*

- [ ] **`ItDriverLicenseRecognizer`: inline flag not at position 0.**
      Its pattern is `\b(?i)(...)`, which raises
      `error: global flags not at the start of the expression` under stdlib `re` on
      Python 3.11+. It works only because Presidio imports the `regex` module. Latent
      failure if that import ever changes, and inconsistent with the other 11 patterns
      carrying inline flags, all of which put them at position 0.
      *Fix: move `(?i)` to the front, or drop it since `global_regex_flags` already
      includes IGNORECASE.*

- [ ] **`IbanRecognizer`: the tri-state `None` branch has no test coverage.**
      All 420 IBAN cases extracted from the suite return `True` or `False`. The `None`
      branch is reachable and meaningful — a checksum-valid but lowercase IBAN
      (`al47212110090000000235698741`) returns `None`, because the per-country format
      regex is compiled with `DOTALL|MULTILINE` and deliberately without `IGNORECASE`,
      so its literal `(AL)` cannot match. Presidio therefore declines to rule either way.
      *This is the branch most likely to be broken by a refactor without any test
      failing, and collapsing it to `False` would delete valid IBANs rather than
      mis-score them.*
      *Fix: add parametrized cases for lowercase and mixed-case checksum-valid IBANs.
      Ours are in `packages/presidio-web/src/recognizers/iban.test.ts`.*

- [ ] **`MedicalLicenseRecognizer.__luhn_checksum` is not Luhn.**
      `medical_license_recognizer.py:65` implements the DEA registration-number check —
      `2 * (2nd + 4th + 6th) + (1st + 3rd + 5th) - check ≡ 0 (mod 10)` over
      `sanitized_value[2:]` — which is a different algorithm from the Luhn used by
      `CreditCardRecognizer.__luhn_checksum` a few files away. The behaviour is correct;
      the name is not, and the collision invites exactly the mistake it caused here
      (reusing a shared `luhn()` helper, which strips letters instead of skipping two
      characters, shifting every digit's parity and failing every prefixed DEA number).
      *Fix: rename to `__dea_checksum` and document the algorithm. Low risk — the method
      is private and has one caller.*

- [ ] **`IbanRecognizer.__analyze_patterns` drops `description.score = pattern_result.score`.**
      It is a near-copy of `PatternRecognizer.__analyze_patterns` with the group fallback
      added, and omits the base class's final explanation-score update. A validated IBAN is
      returned with `score == 1.0` while its own `AnalysisExplanation.score` still reads
      `0.5` — visible in the corpus. Explanations exist for audit and debugging, so one
      contradicting its own result is a real defect.
      *Fix is one line; `original_score` already preserves the pre-validation value.*
      Also omitted, currently harmless: `invalidate_result` is never called (a subclass
      overriding it would be silently ignored), and `remove_duplicates` is not applied.
      Detail in upstream-findings §5.

- [ ] **201 of 541 declared context words can never match.** Keywords are single tokens,
      and `_find_supportive_word_in_context` asks `context_word in keyword`, so any context
      word containing a space or hyphen — `"social insurance number"`,
      `"australian business number"`, `"kv-nummer"` — is inert under every tokenizer.
      Measured with `make gen-context-words && make context-word-diff`; 37% of declared
      context is dead. They read as intentional, so intent and mechanism disagree.
      Moderate rather than severe: no recognizer's context list is *entirely* inert.
      *Fix: match phrases against the raw surrounding text, or split declared context
      words on whitespace at registration. Detail in upstream-findings §4.*

Findings against libraries this port depends on rather than Presidio — two in
`libphonenumber-js` (its `VALID` leniency skips
`isNationalPrefixPresentIfRequired`; its `PhoneNumberMatcher` rejects two leniency levels
it implements) and one in `wink-nlp` (`its.lemma` cannot be passed to `.out()` under its
own types) — are written up in the last section of
[docs/upstream-findings.md](docs/upstream-findings.md). Each is worth reporting to its own
project.

Not upstream-worthy, recorded for context: Presidio imports `regex` rather than stdlib
`re` (`pattern.py:4`, `pattern_recognizer.py:6`). Deliberate — it needs
`finditer(timeout=)` — but undocumented and consequential for anyone reimplementing.

## Browser demo — design, to argue before any code

### Should the demo be a separate project?

**Yes — a separate repo consuming this one as a package.** Three reasons, in order of how
much they actually matter:

1. **The commercial surface must not sit inside the MIT library.** The product direction
   below involves a merchant-of-record payment path, x402 inference passthrough and a paid
   TEE tier. This library is the open-source artifact whose whole pitch is auditability;
   the site is a business. Entangling them makes the licence story worse and the
   contribution story harder.
2. **It is the same integration path SoulVault will use.** SoulVault consumes this as a
   dependency. If the demo does too, the demo *is* the integration test for the public API.
   A demo living in this repo can reach into `dist/` and never exercise the entry point
   anyone else has.
3. **Dependency hygiene.** A demo brings a bundler, a UI framework, a service worker
   toolchain. None of that belongs near a package whose credibility rests on being a
   small, dependency-light, conformance-tested port.

**Prerequisite — done.** The package previously declared `main: "./dist/index.js"` with no
`src/index.ts`, so it could not be imported at all.

- [x] `src/index.ts` is a curated public surface, not a barrel: engine, registry,
      recognizers, `NlpEngine`, `Gliner`, and the `Detector` / `Lemmatizer` /
      `RegisteredRecognizer` seams. Conformance harnesses and generated tables stay
      internal so they can change without a breaking release.
- [x] `@huggingface/transformers` moved from dependency to **optional peer**. `gliner.ts`
      imports nothing from it — session, tokenizer and tensor factory are all injected — so
      the consumer decides whether to pay for it, and for `sharp` behind it.
- [x] Subpath exports: `presidio-web` carries the whole pipeline including `Gliner` (the
      module is tiny, since the backend is injected), while `presidio-web/wink` isolates
      the only heavy static import, a 3.8 MB model.
- [x] Verified as an external consumer would: installed via `file:` into a scratch package
      and imported **by package name**, not a `dist/` path. Pattern-only detection returns
      CREDIT_CARD and IBAN_CODE with no ML dependency installed at all.
- [ ] During development, link locally (`pnpm link` or `file:`) rather than publishing.
- [ ] Decide the package name and whether to publish before or after the demo exists.

### Runtime architecture

**Two tiers, not one load.** Patterns plus wink are ~1 MB and effectively instant;
GLiNER is 173 MB and needs a download. Blocking the first behind the second wastes the
best property this design has — that regex, checksum and context detection are *already*
useful with no model at all. Tier 1 should return results immediately and tier 2 should
merge in when the model is ready, with the UI making that visible rather than hiding it
behind one long spinner.

**Worker, not main thread.** ORT Web compiles wasm and runs ~20 ms/doc inference (Node
timing; browser will be slower). Both block. The `AnalyzerEngine` staying *synchronous*,
which fell out of the `NlpArtifacts` design, makes the split clean: the worker owns
`NlpEngine.processText` (the async, expensive half) and can own the engine too, with only
text in and results out. Structured-clone cost is negligible against inference.

**Execution provider: wasm baseline, WebGPU opportunistic.** wasm is the only one proven
here — fp32 and quint8 both load under `onnxruntime-web`. WebGPU is faster but coverage is
uneven and the ModernBERT encoder may lack kernels for some ops. Measure before committing;
do not make WebGPU a requirement.

- [ ] Measure wasm vs WebGPU on the same documents, in a real browser, and record it the
      way every other number in this project is recorded.
- [ ] Check SIMD and multi-threading (needs COOP/COEP headers, which constrains hosting).

**Caching: OPFS, not Cache Storage.** 173 MB in Cache Storage invites quota pressure and
silent eviction, especially on Safari. OPFS gives durable storage, resumable chunked
writes, and a progress signal worth showing. This decision shapes the loading UI, so make
it before designing that UI.

- [ ] Confirm actual quota behaviour per browser rather than trusting documentation.
- [ ] Decide the eviction story: what happens when the model disappears mid-session.

**PWA: yes, and for a real reason.** The offline story *is* the privacy story. A page that
works with the network disconnected is a demonstrable claim rather than a marketing one —
open devtools, go offline, redact a document. That is worth more than any privacy-policy
copy, and it is the single most persuasive demo this project can give.

### Open questions

- [ ] Where does the manual review UI live — demo only, or a component the library ships?
      It leans product, but it is also the thing that makes the tool trustworthy.
- [ ] Which GLiNER labels are the default schema? Zero-shot means the label list is a
      product decision, not a model property, and it directly sets recall.
- [ ] Chunking for long documents. GLiNER has `max_len: 2048` and the encoder is quadratic
      in attention; a real document needs a windowing strategy with overlap, and spans that
      straddle a boundary need merging.
- [ ] Worker warm-up policy: eager on page load, or on first use? Eager burns bandwidth for
      visitors who never redact anything.

## PDF layer — design, to argue before any code

The demo proving the whole redaction flow forces the packaging question: what does this
repo absorb, and what stays product? The split that falls out of the same reasoning that
kept the demo out:

**The core package stays text-in, spans-out.** Its credibility is mechanical — every stage
diffs against Presidio. PDF handling has no Presidio counterpart to diff against, so
anything PDF-shaped inside `presidio-web` would be the one unverified surface sitting under
the conformance badge. Import-path legibility is worth something here: if PDF work lives at
`presidio-web/pdf`, a reader of the README table can see it carries a different kind of
guarantee before they build on it.

**The repo absorbs the layer developers get wrong, not the plumbing.** Opening a PDF and
painting boxes is product. The part that is genuinely hard — and easy to get *dangerously*
wrong — is mapping analyzer spans onto PDF text runs, and the redaction discipline around
burning them. That layer is small, pure, and testable with no PDF backend installed.

### The seam

Same pattern as `Gliner`'s injected ONNX session: the library never imports a PDF backend.
The consumer injects one — pdf.js in a browser, `pdfjs-dist`'s legacy build or `unpdf`
under Node.

```ts
// presidio-web/pdf — no static PDF dependency anywhere in the package
export interface PdfTextItem {
  page: number;                 // 0-based
  text: string;                 // decoded text of the run
  x: number; y: number;         // PDF user space — geometry is required, because
  width: number; height: number; // redaction and hit-testing both need it
}

export interface PdfTextExtractor {
  /** One flattened, decoded run at a time. */
  extractItems(source: PdfSource): Promise<PdfTextItem[]>;
}

type PdfSource = Uint8Array | ArrayBuffer; // never a path, never a URL: I/O is the caller's
```

### The two functions that are the actual product

Both pure, both testable against hand-built item fixtures with no PDF anywhere:

```ts
/** items → page text, plus the item↔offset index everything downstream needs. */
export function buildPageText(items: PdfTextItem[]): PdfPageText;

/** `RecognizerResult` spans → which items (or which parts of items) must burn. */
export function mapSpans(pageText: PdfPageText, results: RecognizerResult[]): MappedSpan[];
```

`buildPageText` is where naive implementations fail, so it owns the decisions:

- **Synthetic spaces.** PDF runs often arrive with none; gap inference scaled by font size
  is required or "ACME Corp" extracts as "ACMECorp" and a detected span no longer points at
  the real text. This is a heuristic and it will be wrong sometimes — the mismatch is
  visible in `mapSpans`, so surface it rather than hide it.
- **Hyphenation.** A span straddling a line-break hyphen maps to *both* fragments.
- **UTF-16.** JS offsets are UTF-16 code units; Presidio's are Python character offsets.
  The difference is invisible until an astral char appears — state it in the type docs.

`mapSpans` owns partial overlap: a result covering part of an item's text cannot be
redacted by dropping the item — the run must be split, which is content-stream surgery
and the reason this layer exists at all.

### Redaction discipline — enforce the safe path, verify the result

Wrong redaction leaks; it does not fail. The module makes the safe path the default:

- glyphs removed from the content stream (run rewritten), never an opaque box drawn over
  them — boxes leave the text extractable, the classic failure;
- **invisible text is the worst case:** OCR underlays on scanned pages and render-mode-3
  text are present but unseen, so box-drawing tools redact nothing while looking like they
  did;
- strip XMP + Info metadata, annotations and their appearance streams, attachments,
  thumbnails, and outline entries quoting removed text;
- flatten AcroForm fields — field values are a PII channel outside the content stream;
- **verify, don't assume:** re-extract after redaction and assert no redacted span
  substring survives. `redact → re-extract → diff` is this surface's conformance gate —
  its own oracle, same shape as everything else in the repo, just not Presidio's.

### Decisions needed

- [ ] Subpath (`presidio-web/pdf`) vs separate package (`presidio-pdf`). Subpath ships with
      the core version but the import path still marks the different guarantee; a separate
      package makes the boundary structural. Lean subpath until it grows a *writer*
      (`pdf-lib`-style surgery) — at that point it must split, because writing PDFs is
      heavy and a different risk class from reading them.
- [ ] Fixtures before implementation, per the working method. Real PDFs exercising TJ
      kerning arrays, subset fonts with custom encodings, ligatures, hyphenation,
      fake-bold double-painted text (redacting one copy leaves the other), a scanned page
      with an OCR underlay, and AcroForm fields. Hand-built item fixtures cover
      `buildPageText` / `mapSpans`; the PDF-level fixtures cover the extractor seam.
- [ ] Pure functions first (`buildPageText`, `mapSpans`), extractor-backed composition
      second, the redaction verification gate third — so the first redaction is measured,
      not eyeballed.
- [ ] The demo adopts the module and keeps everything visual — rendering, hit-testing, the
      review UI. The module stays headless.
- [ ] README: the PDF surface must not sit under the conformance badge without a
      qualifier. It gets its own row with its own gate, or it stays out of the table.

## Contribution queue

Everything found while porting, ranked by how ready it is to become a PR. Each is
independently useful to its project regardless of this one.

**Ready now — real bugs, one-line fixes, evidence already written up:**

1. **presidio — `UsDriverLicenseRecognizer` missing `[`** (findings §2). One character.
   The branch is dead code today and silently reduces recall. Ship with a test asserting
   `AB12345` matches. *Best first PR: unarguable, tiny, clearly a bug.*
2. **presidio — `remove_duplicates` returns tied results in nondeterministic order**
   (findings §6). Fix is adding `entity_type` to the sort key. Comes with a reproducible
   demonstration across eight `PYTHONHASHSEED` values, and the write-up already separates
   what breaks (order) from what does not (membership).
3. **presidio — `IbanRecognizer` drops the explanation-score update** (findings §5). One
   line, copy-paste drift from `PatternRecognizer`. The corpus shows a result scored 1.0
   whose own explanation still reads 0.5.
4. **presidio — IBAN tri-state `None` branch has no test coverage.** Pure test PR, nothing
   to argue about, and ours are already written in `iban.test.ts` to crib from.

**Needs discussion before code:**

5. **presidio — 201 of 541 declared context words can never match** (findings §4). Highest
   real impact, but the fix is a design choice (match phrases against raw text, or split
   on whitespace at registration), so open an issue before a PR.

**Against other dependencies:**

6. **libphonenumber-js — `VALID` leniency skips `isNationalPrefixPresentIfRequired`.**
   The function already exists in `Leniency.js` and is called by the stricter levels; the
   `VALID` call site is commented out with "Skipped for simplicity". Strong report: the fix
   is uncommenting plus populating `nationalPrefix`, which currently never gets set.
7. **libphonenumber-js — `PhoneNumberMatcher` rejects two leniency levels it implements.**
   `STRICT_GROUPING` and `EXACT_GROUPING` exist in `Leniency.js` but the constructor's
   validation only accepts `POSSIBLE` and `VALID`.
8. **wink-nlp — `its.lemma` cannot be passed to `.out()` under its own types.** Typed
   against `RawDocumentData` where `.out()` needs a `TokenItsFunction`, so the documented
   call does not type-check.
9. **knowledgator/gliner-pii-edge-v1.0 — `onnx/model_fp16.onnx` cannot be loaded** by any
   execution provider; malformed export. Model-repo issue rather than a code PR.

**Smallest:**

10. **GLiNER — `WordsSplitter` docstring calls `whitespace` "Simple whitespace-based
    splitting".** It is `re.compile(r"\w+(?:[-_]\w+)*|\S")`, which also splits punctuation
    into its own tokens. The `WhitespaceTokenSplitter` docstring itself is accurate; only
    the factory's option list and the `words_splitter_type` config value mislead. One-line
    doc fix — but it cost real debugging here, so it is worth fixing.

## Product direction

The point of this port is that **as much as possible runs in the client's browser**. That
constrains what the surrounding product can do, so record it here rather than rediscover it.

- [ ] **GLiNER via ONNX Runtime Web** is the other half of browser-side detection.

      **`@lmoe/gliner-onnx` evaluated and rejected as a dependency — it cannot run in a
      browser.** Not a configuration problem; an architecture mismatch. Both of its code
      paths (`dist/runtime.js` and `dist/gliner1/runtime.js`) do:

      ```js
      import * as fs from 'node:fs';
      import * as ort from 'onnxruntime-node';
      ...
      if (!fs.existsSync(modelPath) || !fs.statSync(modelPath).isDirectory()) throw ...
      return ort.InferenceSession.create(filePath, { executionProviders: providers });
      ```

      It reads a model *directory* off disk and runs inference through the native N-API
      binding. `node:fs` has no browser equivalent and `onnxruntime-node` is a compiled
      addon. Only the tokenizer comes from `@huggingface/transformers`.

      Notably this is the package's own choice, not a limitation of the ecosystem: its
      dependency `@huggingface/transformers` 3.8.1 ships **both** `onnxruntime-web`
      (1.22.0-dev) and `onnxruntime-node` (1.21.0) and selects per environment. The
      browser path exists; gliner-onnx just does not take it.

      **Still valuable as a reference implementation** (MIT). Its ~300 lines of
      pre/post-processing are exactly what a browser runtime must reproduce: schema-prefix
      NER input construction (`( [P] entities ( [E] label ... ) ) [SEP_TEXT] text`),
      whitespace word offsets, `generateSpans` over `max_width`, span/label dot-product
      scoring through `count_embed`, sigmoid, and same-label overlap dedup. Port it the way
      Presidio was ported rather than depending on it.

      **Model cost, measured** — `knowledgator/gliner-pii-edge-v1.0`, Apache-2.0, via the
      HF API (no weights downloaded):

      | file | size |
      | --- | --- |
      | `onnx/model.onnx` (fp32) | 172.7 MB |
      | `onnx/model_fp16.onnx` | 86.6 MB |
      | `onnx/model_quint8.onnx` | **43.7 MB** |
      | `tokenizer.json` | 3.4 MB |

      So ~47 MB quantized. Two orders of magnitude above the wink model (0.98 MB gzipped)
      and ~1000x the phone metadata (39 KB). This has to be an explicit, lazily loaded,
      cache-backed opt-in — never part of an initial page load, and worth a visible
      progress affordance in any UI.

      **Ported instead: `src/nlp/gliner.ts`.** Runs, verified against both precisions.
      The session, tokenizer and tensor factory are all injected, so it holds no reference
      to a filesystem or a backend and the same code runs under `onnxruntime-web` in a
      browser and `onnxruntime-node` in tests.

      **This model is token-level GLiNER**, which is a second and independent reason
      gliner-onnx could never have driven it: the graph takes
      `input_ids, attention_mask, words_mask, text_lengths` and returns one `logits`
      tensor of `[batch, words, labels, 3]`. There is no `span_idx`/`span_mask`, so a
      span-mode decoder has nothing to feed.

      The three channels are **start, end, inside**, identified by running the model rather
      than guessing: on "1600 Pennsylvania Avenue Northwest Washington", channel 0 fires
      only on "1600" (0.887), channel 1 only on "Washington" (0.846), and channel 2 across
      all five words (~0.95). A span therefore scores as its weakest link,
      `min(start[i], end[j], inside[i..j])`.

      **Verified against the reference implementation — `make gliner-diff`:**
      14 / 14 exact span+label matches, 0 missing, 0 spurious, mean score delta -0.000,
      against `gliner` 0.2.28 running the same model. `fixtures/gliner-oracle.json` records
      the reference output, the same way Presidio's behaviour is recorded.

      Getting there fixed two real bugs, neither of which eyeballing would have caught:

      1. **The word splitter.** The config says `words_splitter_type: "whitespace"`, which
         is a misnomer — `WhitespaceTokenSplitter` is `re.compile(r"\w+(?:[-_]\w+)*|\S")`,
         so punctuation is its own token. Splitting on actual whitespace gave spans like
         `"078-05-1120."` and `"Sarah Connor, DOB"` and scores around 0.6 where the
         reference reports 0.94 — the word grid the model scores against was simply wrong.
      2. **`flat` defaulted to false.** `predict_entities` has `flat_ner: bool = True`, so
         overlap resolution runs across labels. With it off, "415-555-1234" came back as
         both a phone number (0.925) and a social security number (0.347).

      **Correction to an earlier note in this file:** quantization is not nearly as costly
      as first measured. That figure was mostly the splitter bug. Re-measured with the
      decode correct — `make gliner-bench`:

      | precision | download | label recall | avg |
      | --- | --- | --- | --- |
      | quint8 | 43.7 MB | 11 / 13 | 13 ms/doc |
      | fp32 | 172.7 MB | **13 / 13** | 26 ms/doc |

      So ~15 points, not ~31. fp32 is still the one to ship — the decision is that download
      size is acceptable once cached, and accuracy wins — but quint8 is a legitimate
      fallback for constrained clients rather than the disaster the first number implied.
      Caveat stands: 8 sentences, 13 labels, scored on label presence, not span boundaries.

      **Decision taken: ship fp32.** Download size is acceptable once cached; the UI
      carries the expectation with a visible one-time progress affordance.

      - [ ] Widen `fixtures/gliner-oracle.json` beyond 7 texts. 14 matches is exact
            agreement on a small sample, and the sample is now the limit on what it proves.
      - [ ] Wire it in behind the `Detector` interface and into `RecognizerRegistry`, so it
            fills the `SpacyRecognizer` slot and unblocks the 31 skipped engine cases.
      - [ ] **First browser-runtime evidence, and it is only partial.** fp32 and quint8
            both load under `onnxruntime-web`'s wasm backend, which is what a browser uses.
            Still nothing has run in an actual browser — no page, no worker, no cache — and
            wink and libphonenumber-js remain Node-only verified.
      **fp16 is dead — it does not load under any backend.** Measured, not assumed:

      | model | onnxruntime-node (CPU) | onnxruntime-web (wasm) |
      | --- | --- | --- |
      | `model_fp16.onnx` | fails | fails |
      | `model_quint8.onnx` | loads | loads |
      | `model.onnx` (fp32) | loads | loads |

      ```
      Type (tensor(float16)) of output arg
        (/core/token_rep_layer/bert_layer/model/layers.0/attn/rotary_emb/Cast_1_output_0)
        does not match expected type (tensor(float))
      ```

      A declared-type mismatch inside the graph, so it is a malformed export rather than a
      missing CPU kernel — no execution provider will rescue it. The 86.6 MB middle option
      does not exist in practice, which makes the fp32 decision the only one available and
      settles the question rather than deferring it.
      - [ ] Worth reporting to knowledgator: their `onnx/model_fp16.onnx` cannot be loaded.

      **quint8 measured properly** — `make gliner-bench` and
      `node bench/gliner-diff.mjs model_quint8.onnx`: 11/13 label recall against fp32's
      13/13, and 13/14 exact spans against the reference with a mean score delta of
      **-0.213**. So quantization mostly costs confidence rather than position: the spans it
      does find are the right spans, scored about 0.2 lower, which matters if thresholds are
      tuned on fp32 numbers.
      - [ ] WASM vs WebGPU throughput in an actual browser; timings above are Node.

- [ ] **TEE/LLM inference stays optional.** It is the only component with marginal cost and
      the only one that can be metered, which makes it the natural paid tier. It is also the
      only component where data leaves the machine, so it must be opt-in and visibly so.
- [ ] **Manual review UI** — good product, and the basis for a human-in-the-loop workflow.

- [ ] ⚠️ **Do not harvest review corrections as training data.** A correction *is* the PII:
      marking "this span is a person's name" exfiltrates the name plus the context that makes
      it identifying — from exactly the users who chose a browser-only tool to prevent that.
      Terms and conditions do not resolve this; it is an architectural contradiction, not a
      consent gap. Under GDPR, "improving our models" is also a weak lawful basis, and weaker
      still for special-category (health) data.
      Viable alternatives, in preference order:
      1. **Local-only learning** — corrections tune that user's own config (custom
         recognizers, deny lists, thresholds) and never leave. Sells as retention
         ("it learns your document types"), costs nothing, strengthens the pitch.
      2. **Synthetic contribution** — on an opt-in correction, emit a synthetic analogue
         (same shape, fabricated values); only that leaves. Shape carries most of the
         training signal for pattern recognizers.
      3. **Explicit paid data partnerships** with named, knowingly-consenting customers, as
         a separate commercial motion.

- [ ] **Monetisation tension to decide deliberately:** client-side execution means you cannot
      meter what you cannot see. The moat and the revenue problem are the same property.
      Likely chargeable surfaces are TEE inference passthrough, team features (shared
      taxonomies, policy management), compliance artifacts (audit trail, attestation) and
      support/indemnity — not detection itself.

## Working method (adopt for every remaining stage)

Derived from getting it wrong: `NlpArtifacts.tokens_indices` was read during the initial
port-surface survey and then dropped from the stage-4 capture, and the gap only surfaced
when the enhancer could not locate its match token. Having the struct and not using it.

For each stage, in order:

1. **Types first.** Enumerate the Python struct's fields and write the TS interface to
   match *before* implementing. `make type-drift` enforces this — it fails when a Python
   field has no TS counterpart, and deliberate omissions must be declared with a reason
   in `tools/oracle/presidio_oracle/type_drift.py`.
2. **Capture second.** Extend the oracle to record everything the algorithm consumes,
   then confirm a fixture actually contains it. Missing capture is invisible until an
   implementation trips over it.
3. **Conformance harness third**, before the implementation, so the first run of the
   implementation is measured rather than eyeballed.
4. **Implement last**, against a corpus that already exists.

- [ ] Extend `type-drift` to cover `RecognizerResult` and the registry structs when
      stage 5 lands, and the GLiNER I/O structs for the ONNX work.

## Decisions needed

- [ ] **`EmailRecognizer` — bundle a Public Suffix List, or approximate?**
      Its `validate_result` is `tldextract.extract(text).fqdn != ""`, and `tldextract`
      resolves against the real [Public Suffix List](https://publicsuffix.org/). A
      faithful port therefore needs the PSL, which is ~250 KB — material for a library
      whose whole premise is running in the browser.
      Deliberately left unimplemented rather than faked. All 4 corpus cases return
      `True`, and they would pass a naive "contains a dot and a plausible TLD" check —
      but that check would agree with the corpus while disagreeing with `tldextract` on
      real input, which is the worst outcome: a green conformance run hiding a
      behavioural difference. The corpus cannot distinguish the two, so the decision has
      to be made on the merits, not on a test result.
      Options: (a) bundle the PSL, (b) bundle a trimmed ICANN-only PSL, (c) make it an
      injectable dependency so callers choose, (d) document the divergence and ship the
      approximation.
      **Leaning (c)** — expose a `TldResolver` interface so an existing npm package
      (`tldts`, `parse-domain`, …) can be swapped in, with no resolver bundled by
      default. Keeps the core dependency-free and makes the PSL cost opt-in.

- [ ] **Non-English context enhancement.** wink's English model is the only one bundled,
      and it is what loses `kayıt` (Turkish) and `st.-nr` (German) — both split apart by an
      English tokenizer. Presidio has the same shape of problem when `en_core_web_lg` runs
      over German text, but ships per-language spaCy models as the answer.
      Options: (a) accept English-only enhancement and document it, (b) load a per-language
      wink model where one exists, (c) skip lemmatization for non-English text entirely.
      Note (c) does **not** help here: these are tokenization failures, so surface forms
      are split the same way. Only (b) addresses the actual cause.
      Low priority — 2 words out of 340, both in recognizers whose other context words
      still work.

- [ ] **`ZaIdNumberRecognizer` is time-dependent.** It resolves the birth-date century
      with `date.today().year % 100` and rejects future dates, so its answers change as
      the clock advances. The captured corpus for it has a shelf life; the same applies
      to `SgUenRecognizer` format B and `ZaCompanyRegistrationRecognizer`, which compare
      against the current year. Consider injecting a clock so the corpus can be pinned
      to its capture date.

## Port

- [x] Stage 2: 48 of 49 recognizers ported, 1,007 cases, zero mismatches.
      Only `EmailRecognizer` outstanding, pending the PSL decision above.
- [x] Stage 3: `PatternRecognizer` wiring stages 1–3 together, 1,163 cases, zero
      mismatches. Registry still to come with stage 5.
- [x] Stage 4a: `LemmaContextAwareEnhancer` algorithm, 133 cases, zero mismatches.
      Takes NLP artifacts as input, so it is proven independently of the lemmatizer.
- [x] Stage 4b: **browser lemmatizer** (`src/nlp/wink.ts`) producing `tokens` /
      `tokensIndices` / `lemmas` / `keywords`. Two gates, both green:

      | gate | measures | result |
      | --- | --- | --- |
      | `make lemma-diff` | the 44 corpus cases with a real NLP engine behind them | 44 / 44, incl. 34 / 34 where Presidio changed a score |
      | `make context-word-diff` | all 541 context words the shipped recognizers declare | 338 / 340 matchable words kept (99.4%) |

      Both gates run every adapter configuration side by side, so each option's
      contribution is measured rather than asserted:

      | configuration | context words kept |
      | --- | --- |
      | wink lemmas alone | 334 / 340 (98.2%) |
      | `+surface` | 337 / 340 (99.1%) |
      | `+surface +spacy-stopwords` (default) | 338 / 340 (99.4%) |

      The second gate exists because the first is too narrow — the upstream suite exercises
      about a dozen distinct context words. `make gen-context-words` renders each declared
      word into a carrier sentence and records spaCy's artifacts; the TS side runs the same
      sentence through wink and asks whether the boost still fires. Denominator is 340, not
      541: 201 context words are multi-token and unmatchable by *any* engine
      (upstream-findings §4).

      **The two remaining losses are tokenization, not lemmatization:** `kayıt` becomes
      `kay`/`ı`/`t` and `st.-nr` becomes `st.`/`-`/`nr`. A context word split across tokens
      can never be a keyword, so no adapter option recovers them — only a per-language
      model would. (`plz` was a third until spaCy's stopword list replaced wink's; wink
      lemmatizes it to "please" and then flags that as a stopword.)

      **Second deliberate divergence: spaCy's stopword list, not wink's.** Presidio asks
      spaCy about each *lemma string*; wink only reports a flag per token, which is the
      wrong granularity — a surface form and its lemma are different strings and can differ
      in stopword-ness. `make gen-stopwords` emits spaCy's 326 entries
      (`src/nlp/stopwords.ts`, ~3 KB) and `isSpacyStopword` reproduces `Lexeme.is_stop`
      exactly, which is `text.lower() in STOP_WORDS` — verified against the loaded model.

      **First deliberate divergence: `NlpArtifacts.surfaces`.** wink stems
      harder than spaCy — "routing" becomes "rout", losing `AbaRoutingRecognizer`'s context
      word. Since matching is substring with the collected word as haystack, a lemma and a
      surface form each catch words the other misses ("license" matches the *lemma* of
      "licence"; "routing" matches only the *surface* of "routing"). The adapter supplies
      both; `addNWords` offers both and charges them one shared budget slot. Worth +3
      context words and the one corpus case. Artifacts without `surfaces` behave exactly as
      Presidio does, which is how stage 4a keeps verifying — both directions are pinned in
      `src/nlp/wink.test.ts`.

      **Browser cost, measured:** ~0.98 MB gzipped for the model (3.8 MB raw, dominated by
      a 2.9 MB POS model) plus ~39 KB gzipped for wink itself. Init is ~50 ms, all of it
      model loading. The pipeline is restricted to `['pos']` — the only stage lemmatizing
      needs — which cuts per-document work but not the download. **A UI must lazy-load
      this**; it should not sit in the initial bundle.

      **wink-nlp 2.4.0 typing bug, worked around:** `its.lemma`, `its.stopWordFlag` and
      `its.type` are typed against `RawDocumentData` while `.out()` demands a
      `TokenItsFunction`, so the documented call does not type-check. Isolated to one cast
      helper at the library boundary. Candidate upstream report to winkjs.

      **Measured 2026-08-13 — neither candidate tokenizes like spaCy:**

      ```
      spaCy      [' ','Credit','card',':','4095','-','2609','-','9393','-','4932']  11
      wink-nlp   ['Credit','card',':','4095-2609-9393-4932']                          4
      compromise ['Credit','card','4095-2609-9393-4932']                              3
      ```

      spaCy splits on hyphens and keeps whitespace/punctuation as tokens; both JS
      libraries keep the number whole, and compromise drops punctuation.

      | | wink-nlp | compromise |
      | --- | --- | --- |
      | packages | `wink-nlp` + `wink-eng-lite-web-model` | `compromise` |
      | license | MIT | MIT |
      | installed | 772 KB + 3.8 MB model | 4.0 MB |
      | lemmas | yes (`its.lemma`) | no true lemmatizer; compose `.toInfinitive()` etc. |
      | stopwords | yes (`its.stopWordFlag`) | via tags, indirect |
      | offsets | yes (`its.span`) | yes (`.json({offset:true})`), verified |

      **Decided: `wink-nlp`.** Its API maps 1:1 onto the four `NlpArtifacts` fields, where
      compromise would need a lemmatizer built on POS transforms — new logic to get wrong.
      (Correction to an earlier note in this file: wink-nlp is not ~200 KB. The library is
      772 KB; the model it requires is 3.8 MB unpacked.)

      **Therefore token-level agreement is the wrong benchmark** — it fails for both and
      tells us nothing. Measure **outcome agreement** instead: does the score boost fire
      identically? The enhancer only asks whether a recognizer context word appears among
      the keyword-filtered lemmas inside the window, so differing tokenization may still
      produce identical enhancement. *Confirmed by the result above: wink shares almost no
      tokenization with spaCy and still reproduces 99.1% of the enhancement.*
- [x] `IbanRecognizer.analyze` — the group-fallback override, 329 cases, zero mismatches.
      Routed through `make recognizer-diff` via `src/recognizers/index.ts` rather than a
      separate gate, so future overrides slot in the same way.

      **The green run proved less than it looked.** A deliberately naive implementation —
      validate the full match, no group fallback at all — still passes 327 / 329. Which
      candidate group actually wins: group 3 on 156 results, group 2 on 2, group 1 on
      **none**. The `None` validation branch is unreachable through `analyze()` with
      default flags, since the pattern needs `[A-Z]` and the recognizer compiles without
      IGNORECASE, so no corpus result scores below 1.0.
      Both gaps are now pinned in `src/recognizers/iban-recognizer.test.ts`, with every
      expectation taken from running real Presidio rather than derived from the port.

      Three divergences from `PatternRecognizer` reproduced deliberately: no
      `invalidate_result`, no `remove_duplicates`, and the explanation keeps its
      pre-validation score. The last is an upstream defect — see above and §5.
- [x] `PhoneRecognizer` + the two ZA subclasses via `libphonenumber-js` — 134 of 138 cases,
      0 mismatches, 4 refused explicitly.

      Presidio delegates to python-phonenumbers' `PhoneNumberMatcher`;
      `libphonenumber-js` is a re-implementation against the same metadata, and the
      **metadata is only 156 KB raw / 39 KB gzipped** (`max` bundle, needed because the ZA
      subclasses classify by number type). Library code adds ~140 KB gzipped. Cheap next to
      the wink model, and it makes phone detection fully browser-side.

      The corpus proved sharply discriminating here — two separate bugs, both real:

      | bug | cost | cause |
      | --- | --- | --- |
      | missing `isNationalPrefixPresentIfRequired` | 5 cases | libphonenumber-js's `VALID` leniency skips Google's second check, so "9171234567" passes as a PH mobile without its "0" |
      | flag read at plan level, not format level | 7 cases | `national_prefix_optional_when_formatting` belongs to the matching *format*; TR and PH have identical plan metadata but Presidio accepts TR without a prefix and rejects PH |

      The second only surfaced *because* fixing the first broke Turkey — worth remembering
      as an argument for re-running the whole gate after every change, not just the cases
      a fix targets.

      **4 cases unsupported, and they fail loudly.** Leniency 2/3 (`STRICT_GROUPING`,
      `EXACT_GROUPING`) exist in libphonenumber-js's `Leniency.js` but its
      `PhoneNumberMatcher` constructor rejects them. Silently downgrading to `VALID` would
      over-detect with nothing to indicate why, so the port throws; the gate reports them
      under `UNSUPPORTED` rather than counting them as agreement. Detail in
      upstream-findings.

      The gate also had to stop skipping NLP-bearing cases for these recognizers —
      Presidio threads `nlp_artifacts` through `PhoneRecognizer.analyze` without ever
      reading it, so skipping them discarded 26 cases of real evidence for no reason.
- [x] Stage 5: `AnalyzerEngine` + `RecognizerRegistry` — 30 of 74 cases, 0 mismatches.
      `src/analyzer-engine.ts`, `src/registry.ts`, gate `make engine-diff`.

      **Three capture gaps had to be closed first**, none of which an implementation
      would have revealed as anything but a wrong answer:
      1. `normalize.py` kept the engine `config_hash` and discarded the config body, so
         15 engine configurations were indistinguishable.
      2. The config recorded registry *class names* only. A name does not identify an
         instance — two `PatternRecognizer`s differ by pattern set — so members are now
         recorded with the stage-3 config fingerprint and resolve to a captured variant.
      3. The NLP engine class was not recorded. `NlpEngineMock` and `NoOpNlpEngine`
         produce no lemmas, so context enhancement cannot fire; `SpacyNlpEngine` does.
         Without this the port boosts scores Presidio left alone — worth exactly 3 of 30.

      **44 cases remain unreachable**, and only the first group is worth chasing:
      | reason | cases |
      | --- | --- |
      | registry holds `SpacyRecognizer` — needs GLiNER | 31 |
      | registry holds a recognizer defined in Presidio's tests | 6 |
      | a member's config variant was never captured | 7 |

      **The 30 that pass are a weaker gate than the number suggests.** Measured against
      what they exercise: allFields dispatch 30, caller context words 17, context boost
      actually firing 4, engine default threshold 1 — and **zero** for explicit entity
      filters, per-request thresholds, recognizer thresholds, allow lists and ad-hoc
      recognizers. All of those are covered instead by `src/analyzer-engine.test.ts`,
      with every expectation taken from running Presidio directly.

      Writing those tests found a real bug seeded back in stage 3: our
      `PatternRecognizer.analyze` filtered by the `entities` argument, which upstream
      ignores entirely. Harmless while the corpus only ever calls a recognizer with its
      own entity — and silently fatal for ad-hoc recognizers, which the engine hands an
      entity list computed from the registry they are not in. Fixed; stage 3 still 1626.

      One deliberate behavioural match worth noting: requesting an entity no recognizer
      supports **raises** rather than returning an empty list. For a redaction tool,
      reporting "no PII found" for a caller typo is the dangerous answer.
- [ ] Decide `u`-flag policy for `UsLicenseRecognizer` once the upstream bug is resolved —
      it is currently the only pattern falling back to ASCII-only character classes.

## Coverage gaps — recognizers with zero conformance evidence

These override `analyze()` in Python, so the generic `PatternRecognizer` path is not what
Presidio runs for them. All the ones with real corpus evidence are now ported. The 42 cases
that remain belong to recognizers this port replaces by design rather than ports.

| Recognizer | Cases | Why it overrides | Circle back? |
| --- | --- | --- | --- |
| ~~`IbanRecognizer`~~ | ~~329~~ | Custom `__analyze_patterns` with false-positive trimming | **Done** — `src/recognizers/iban-recognizer.ts`, 329 / 329 |
| ~~`PhoneRecognizer`~~ | ~~110~~ | Delegates to the `phonenumbers` library | **Done** — `libphonenumber-js`, 106 / 110 (4 unsupported leniency levels) |
| ~~`ZaTelephoneNumberRecognizer`~~ | ~~14~~ | Inherits `ZaPhoneNumberRecognizer` | **Done** — 14 / 14 |
| ~~`ZaMobileNumberRecognizer`~~ | ~~14~~ | Inherits `ZaPhoneNumberRecognizer` | **Done** — 14 / 14 |
| `SpacyRecognizer` | 17 | NLP engine recognizer | No — replaced by GLiNER/ONNX |
| `HuggingFaceNerRecognizer` | 15 | NLP engine recognizer | No — replaced |
| `MedicalNERRecognizer` | 7 | NLP engine recognizer | No — replaced |
| `ConcreteLMRecognizer` | 3 | LLM recognizer | No — becomes the provider interface |

Nothing with corpus evidence is outstanding. The remaining 42 cases sit behind the three
NLP-engine recognizers GLiNER replaces and the one LLM recognizer that becomes a provider
interface. Every recognizer with patterns is fully verified.

## Corpus

- [ ] 81 quarantined cases: 71 from tests that monkeypatch internals (correctly excluded —
      including them would force the port to reproduce a mocked `TimeoutError`), and 10
      whose results are not reproducible from recorded state. Of those 10, five are
      `AnalyzerEngine` cases using mocked NLP engines whose config is not fingerprintable
      — revisit when stage 5 lands. The rest are HuggingFace/MedicalNER/LemmaContext
      cases that depend on NLP artifact *content*, recorded only as a boolean.
- [ ] Branch-coverage audit for the rest of stage 2, as done for IBAN: the corpus proves
      agreement only on paths Presidio's own tests exercise.

      Measured for the two recognizers from issue #2, by clobbering each rule and
      re-diffing all 115 `IpRecognizer` texts against `ipaddress.ip_interface`:

      | rule | corpus catches it? |
      | --- | --- |
      | IPv6 hextet check | 28 texts |
      | dotted-quad tail expansion | 18 texts |
      | prefix range | 2 texts |
      | no-`::` endpoint check | 3 texts |
      | octet leading zeros | **0** |
      | single `::` | **0** (unless the part-count check is also removed: 2) |
      | zone present at all / once / non-empty | **0** |
      | 45-character limit | **0** |
      | dotted quad validity | **0** (the regex bounds octets) |
      | `InVehicleRegistrationRecognizer`: every rule | **0** — all nine plates return from the district branch |

      All of these are pinned in `src/validators/ip.test.ts` and `in-vehicle.test.ts`
      instead, with expectations taken from the reference. Upstream's own tests never
      hit them either, which is why the capture has nothing to record: extending the
      corpus here means adding cases to Presidio's suite first.
