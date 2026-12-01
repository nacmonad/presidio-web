# Upstream findings

Issues discovered in Microsoft Presidio while building the port (originally at commit `760d6c8`,
updated for release `2.2.366` / `211afc33`).
Recorded here because each one constrains the port; §2 through §7 are also worth
reporting upstream (§6 was fixed in `2.2.366`). A final section records findings in the libraries
this port depends on.

---

## 1. Presidio uses the `regex` module, not stdlib `re`

Not a bug, but the single most consequential fact for this port, and easy to miss —
both `pattern.py:4` and `pattern_recognizer.py:6` do:

```python
import regex as re
```

The [`regex`](https://pypi.org/project/regex/) PyPI module is deliberately more
permissive and more featureful than the standard library. Differences that matter here:

| | stdlib `re` | `regex` module |
| --- | --- | --- |
| Global inline flags mid-pattern (`\b(?i)...`) | `error` since 3.11 | accepted |
| `finditer(timeout=...)` | not supported | supported (Presidio relies on this) |
| Unicode `\w` / `\b` | unicode by default | unicode by default, V0/V1 modes |
| Atomic groups, possessive quantifiers, `\p{...}`, variable-length lookbehind | unsupported | supported |

**Consequence for the port:** the JavaScript translation layer must target `regex`
semantics. JS `RegExp` is stricter than both — it rejects things `regex` silently
accepts (see §2, §3) — so translation cannot be a pass-through, and a pattern
compiling in JS is *not* evidence it behaves as Presidio does.

---

## 2. `UsDriverLicenseRecognizer` — missing `[` makes one alternation branch dead

`predefined_recognizers/country_specific/us/us_driver_license_recognizer.py:32`, in the
"Driver License - Alphanumeric (weak)" pattern:

```
...|X[0-9]{8}|A-Z]{2}[0-9]{2,5}|[A-Z]{2}[0-9]{3,7}|...
                ^ missing opening bracket
```

`A-Z]{2}` is almost certainly meant to be `[A-Z]{2}`. As written, `regex` parses it as
the literal characters `A`, `-`, `Z`, then `]` repeated twice — so the branch matches the
string `"A-Z]]12"` and **not** `"AB12"`:

```python
>>> regex.search(r'A-Z]{2}[0-9]{2,5}', 'A-Z]]12')   # <re.Match ...>
>>> regex.search(r'A-Z]{2}[0-9]{2,5}', 'AB12')      # None
```

The branch is dead code, silently reducing US driver-license recall. Python accepts it
without warning; JavaScript surfaces it as `Lone quantifier brackets` under the `u` flag,
which is how it was found.

**Port decision:** reproduce Presidio's behaviour exactly (literal `A-Z]]`), so the corpus
stays green. Do not silently "fix" it — that would be a behavioural divergence hidden
inside a port. Revisit if upstream accepts a fix.

---

## 3. `ItDriverLicenseRecognizer` — inline flag mid-pattern

`predefined_recognizers/country_specific/italy/it_driver_license_recognizer.py`:

```
\b(?i)(([A-Z]{2}\d{7}[A-Z])|(U1[BCDEFGHLJKMNPRSTUWYXZ0-9]{7}[A-Z]))\b
```

The `(?i)` sits after `\b` rather than at position 0. Under stdlib `re` on Python 3.11+
this raises:

```
re.error: global flags not at the start of the expression at position 2
```

It works only because Presidio uses the `regex` module (§1). This is fragile — it is a
latent failure if the import ever changes — and inconsistent with the other 11 patterns
carrying inline flags, all of which put them at position 0.

**Port decision:** the translation layer hoists global inline flags from any position to
JS flags. Behaviour is preserved; the fragility is not inherited.

---

## 4. 201 of 559 declared context words can never match

Context words are compared against `NlpArtifacts.keywords`, and keywords are built from
lemmas — one entry per token, then split on `:`. A keyword is therefore always a single
token. `LemmaContextAwareEnhancer._find_supportive_word_in_context` asks whether a keyword
*contains* the context word:

```python
if context_word in keyword:   # keyword is one token; context_word may not be
```

So any context word containing a space or a hyphen can never be found, because no
tokenizer emits it as one token. Measured across the shipped recognizers that declare
context at `2.2.366` (`make gen-context-words && make context-word-diff`):

| | |
| --- | --- |
| Distinct context words declared | 559 |
| Matchable — spaCy produces a keyword containing them | 358 |
| Inert — multi-token, unmatchable by any engine | 201 (36%) |

Examples: `"social insurance number"` (`CaSinRecognizer`), `"australian business number"`
(`AuAbnRecognizer`), `"kv-nummer"` (`DeBsnrRecognizer`, `DeLanrRecognizer`),
`"driver's license"` (`UkDrivingLicenceRecognizer` and two others). These read
as deliberate — someone wrote the phrase intending it to be matched — so the intent and
the mechanism disagree.

Severity is moderate, not high: no recognizer's context list is *entirely* inert, so every
one retains some working words. The effect is reduced context sensitivity, not a failure.

Note this applies only to a recognizer's declared `context`. Words passed at call time as
`additional_context` are appended to the surrounding-words list verbatim and are compared
the same way, so multi-word entries there are equally inert.

*Possible fixes upstream:* match phrases against the raw surrounding text rather than
single keywords, or split declared context words on whitespace at registration.

**Port decision:** reproduce the behaviour. It is recorded here because it changes how the
port must be *evaluated* — 36% of context words failing is the upstream baseline, so a
browser lemmatizer must be scored against the 358 matchable ones, not all 559.

---

## 5. `IbanRecognizer.__analyze_patterns` has drifted from the method it was copied from

`iban_recognizer.py:139` is a near-copy of `pattern_recognizer.py:214` with the group
fallback added. Three lines of the original are missing, and one of them is a bug.

**The bug — the explanation keeps a stale score.** `PatternRecognizer` ends its loop with:

```python
# Update analysis explanation score after validation or invalidation
description.score = pattern_result.score
```

The IBAN copy omits it, so a validated IBAN is returned with `score == 1.0` while its own
`AnalysisExplanation.score` still reads `0.5`. Anything consuming explanations for audit or
debugging — which is what they are for — sees a number that contradicts the result beside
it. The corpus records it plainly: `"score": 1.0` alongside `"explanation": {"score": 0.5}`.
*Fix is one line, and `original_score` already preserves the pre-validation value, so
nothing is lost by setting it.*

**Two further omissions, currently harmless.** `invalidate_result` is never called, so a
subclass overriding it would be silently ignored (`IbanRecognizer` does not, so behaviour
is unchanged today). And `remove_duplicates` is not applied, which is fine only because the
`break` after the first accepted group already prevents overlapping spans.

**Port decision:** reproduce all three. The stale explanation score is pinned by a test in
`packages/presidio-web/src/recognizers/iban-recognizer.test.ts` so that a later upstream
fix surfaces as a visible failure rather than silent drift.

### Coverage note: the corpus barely tests the group fallback

The whole reason this method is overridden is trailing-character trimming, and 329 corpus
cases run through it. Which candidate group actually won:

| winning group | results |
| --- | --- |
| 3 (widest, no trimming) | 156 |
| 2 (trims one token) | 2 |
| 1 (narrowest) | 0 |

Replacing the entire fallback loop with "validate the full match only" still passes
**327 of 329** cases. The `None` validation branch is likewise unreachable through
`analyze()` with default flags, since the outer pattern requires `[A-Z]` and the recognizer
compiles without `IGNORECASE` — so no corpus result scores below 1.0. Both gaps are covered
by hand-written tests whose expectations were taken from running Presidio directly.

---

## 6. `remove_duplicates` returns tied results in a nondeterministic order

`entity_recognizer.py:285` begins with:

```python
results = list(set(results))
results = sorted(results, key=lambda x: (-x.score, x.start, -(x.end - x.start)))
```

`RecognizerResult.__hash__` hashes an *f-string*, and Python randomizes string hashing per
process, so `list(set(...))` produces a different order on every run. The sort that follows
does not restore one: its key omits `entity_type`, so two results with the same score,
start and length tie, and a stable sort preserves whatever order the set happened to yield.

Measured over eight `PYTHONHASHSEED` values on three tied results, three distinct orderings
appeared:

```
['C_TYPE', 'B_TYPE', 'A_TYPE']   4 seeds
['C_TYPE', 'A_TYPE', 'B_TYPE']   3 seeds
['A_TYPE', 'C_TYPE', 'B_TYPE']   1 seed
```

**Membership is not affected — only order.** Over the same eight seeds the returned set was
identical every time, because a result is only dropped when it is contained in a kept result
*of the same entity type*, and same-type results with identical spans are collapsed by
equality first. So this is a reproducibility and presentation defect, not a detection one.

It still matters to anyone diffing analyzer output between runs, and to Presidio's own test
suite, which asserts on `results[0]` in several places — those assertions pass only because
their fixtures happen not to tie.

*Fix: add `entity_type` to the sort key, giving a total order.*

**Fixed upstream in `2.2.366` (`e9895a51`, `#2280`):** `remove_duplicates` was rewritten
to sort by `(str(x.entity_type), x.start, -(x.end - x.start), -x.score)` before grouping
by entity type, and then stably sort `filtered_results` by
`(-x.score, x.start, -(x.end - x.start))` — making tied results deterministically ordered
alphabetically by `entity_type`.

**Port decision:** `removeDuplicates` now breaks ties by `entityType` to match `2.2.366`,
while the differential gates continue to compare order-insensitively.

---

## 7. `InVehicleRegistrationRecognizer` — diplomatic validation loop is unreachable

`predefined_recognizers/country_specific/india/in_vehicle_registration_recognizer.py`
indents the diplomatic-plate check *inside* the 2-letter state/UT prefix guard:

```python
if first_two_char in self.two_factor_registration_prefix:
    ...
    for diplomatic_vehicle_code in self.in_vehicle_diplomatic_codes:
        if diplomatic_vehicle_code in sanitized_value:
            vehicle_prefix = sanitized_value.partition(
                diplomatic_vehicle_code
            )[0]
            if vehicle_prefix.isnumeric() and (
                1 <= int(vehicle_prefix) <= 80
                or int(vehicle_prefix)
                in self.in_vehicle_foreign_mission_codes
            ):
                is_valid_registration = True
```

Every entry in `two_factor_registration_prefix` is a two-letter alphabetic state or
union-territory code (`"AN"`, `"DL"`, `"KA"`, ...). Inside that `if` block,
`sanitized_value` always begins with two letters, so `vehicle_prefix` either starts with
those two letters or is `""` (if the code occurs at index 0) — in both cases
`vehicle_prefix.isnumeric()` is `False`. Meanwhile genuine diplomatic plates matching
the medium pattern (`\b\d{1,3}(CD|CC|UN)[1-9]{1}[0-9]{1,3}\b`, e.g. `77CD1234`,
`99CD1234`, `884UN270`) start with digits and never enter the outer `if` block at all.

The entire diplomatic/foreign-mission loop is therefore dead code:

```python
>>> r = InVehicleRegistrationRecognizer()
>>> [r.validate_result(s) for s in ('77CD1234', '99CD1234', 'KA80CD1234', 'DL84CD1234')]
[None, None, None, None]
```

*Fix upstream:* dedent the `for diplomatic_vehicle_code` loop out of `if first_two_char
in self.two_factor_registration_prefix:` (or make it an `elif`) so numeric mission
prefixes actually reach it.

**Port decision:** mirror the upstream nesting literally in
`packages/presidio-web/src/validators/in-vehicle.ts` and pin the behaviour in
`in-vehicle.test.ts`, so diplomatic plates stay at their `0.4` pattern score exactly as
Presidio returns.

---

## 8. Regex compatibility surface (measured)

Across the 170 unique patterns in the corpus:

| | |
| --- | --- |
| Compile unchanged as JS `RegExp` with `imsu` | 156 |
| Need inline-flag hoisting | 12 |
| Rejected by the `u` flag | 2 |

The two `u`-flag rejections are §2 (`A-Z]{2}`, lone bracket) and a `deny_list` pattern
containing `A\ B` — an escaped space, which is an illegal identity escape in unicode mode
but fine without it.

Absent entirely, which is better than expected: no `(?P<name>)` named groups, no `(?P=name)`
backreferences, no `\A` / `\Z` anchors, no atomic groups, no conditionals, no `\p{...}`
properties.

**Open risk — not yet measured:** `\w`, `\b`, and `\d` are Unicode-aware in the `regex`
module but ASCII-only in JavaScript without the `u` flag. Since dropping `u` is what makes
§2's malformed pattern parse, the two requirements conflict. This will show up as corpus
failures on non-ASCII recognizers (German, Italian, Spanish, Portuguese, Thai, Korean) and
must be resolved per-pattern rather than globally.

---

## Findings in libraries this port depends on

Not Presidio issues, but they shape the port and are worth reporting to their own projects.

### `libphonenumber-js` — `VALID` leniency omits `isNationalPrefixPresentIfRequired`

Google defines `Leniency.VALID` as two checks: the number is valid, **and** a number written
in national format carries its national prefix when one is normally written for numbers of
that type. `source/findNumbers/Leniency.js` implements only the first:

```js
// Skipped for simplicity.
// return isNationalPrefixPresentIfRequired(phoneNumber, { defaultCountry, metadata })
return true
```

The consequence is over-detection against python-phonenumbers. Measured on Presidio's own
corpus, five cases differ — `"9171234567"` is accepted as a Philippine mobile though PH
writes the "0" prefix, and the fragment `"5552606"` is accepted as a German landline.
For a PII tool the failure mode is at least the safe direction (redact more), but it is a
divergence, so the check is reimplemented in `src/recognizers/phone-recognizer.ts`.

Two reasons it cannot simply be re-enabled:

1. **It reads a field that is never populated.** The function ends with
   `return Boolean(phoneNumber.nationalPrefix)`, and no parsing path in this version sets
   `nationalPrefix` — so re-enabling it would reject every national-format number. The port
   tests the raw matched text instead.
2. **It reads the optional-prefix flag from the wrong level.** It asks
   `metadata.numberingPlan.nationalPrefixIsOptionalWhenFormattingInNationalFormat()`, but
   Google reads `national_prefix_optional_when_formatting` from the *matching number
   format*. The two differ, and the difference is load-bearing: Turkey and the Philippines
   have identical numbering-plan metadata — national prefix `0`, same
   `nationalPrefixForParsing` — yet Presidio accepts `"2121234567"` (TR) and rejects
   `"9171234567"` (PH), because TR's matching format marks the prefix optional and PH's does
   not. Reading the plan-level flag cannot tell them apart; it cost 7 corpus cases here
   before being corrected.

### `libphonenumber-js` — `PhoneNumberMatcher` rejects two leniency levels it implements

`Leniency.js` defines `STRICT_GROUPING` and `EXACT_GROUPING`, but the `PhoneNumberMatcher`
constructor validates against `POSSIBLE` and `VALID` only and throws for the other two.
Presidio exposes leniency as an integer 0–3 and its tests exercise all four, so 4 corpus
cases cannot be reproduced. The port raises an explicit error for those levels rather than
silently downgrading to `VALID`, which would return more matches with nothing to say why.

### `wink-nlp` 2.4.0 — `its.lemma` cannot be passed to `.out()`

`its.lemma`, `its.stopWordFlag` and `its.type` are typed against `RawDocumentData` while
`.out()` requires a `TokenItsFunction`, so the documented call does not type-check. Runtime
behaviour is correct; only the types are wrong. Worked around with a single cast helper at
the library boundary in `src/nlp/wink.ts`.
