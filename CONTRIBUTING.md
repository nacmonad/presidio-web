# Contributing

Thanks for looking. This project has one unusual property that shapes everything else:
**its correctness claims are mechanical.** Almost nothing here is verified by someone
reading code and agreeing it looks right — it is verified by running Microsoft Presidio
and diffing. Please keep it that way.

## The one rule

**Never hand-write a fixture.** Everything in `fixtures/` is produced by executing
Presidio's own test suite under a capture plugin (`make oracle`). If you find yourself
typing an expected value into a JSON file, something has gone wrong: either the corpus
should be extended to cover the case, or the case belongs in a unit test whose expectation
you obtained by *running Presidio* and pasting the result.

That distinction matters more than it sounds. Twice in this project a gate was green over
a real defect, and both times the fix was better evidence rather than better code.

## Setup

Requires Node 20+, [pnpm](https://pnpm.io), Python 3.12 and [uv](https://github.com/astral-sh/uv).

```bash
git clone --recurse-submodules <repo>
pnpm install
make oracle          # installs Presidio from the pinned submodule and regenerates fixtures
```

Expect `37 failed, 3391 passed, 56 skipped, 29 errors` from the upstream suite (at `2.2.366`). The failures are
confined to Azure, langextract and `nlp_engine_provider` tests — components this port
replaces rather than ports — and to spaCy models that are not installed.

## Before you open a PR

```bash
make regex-diff validation-diff recognizer-diff context-diff \
     lemma-diff context-word-diff engine-diff type-drift
pnpm --filter presidio-web test
```

All gates must be at zero mismatches. `make gliner-diff` additionally requires
`make gliner-models` (~220 MB of weights, Apache-2.0, gitignored).

## The working method

Derived from getting it wrong. `NlpArtifacts.tokens_indices` was read during the initial
survey, dropped from the capture, and the gap only surfaced when the enhancer could not
find its match token. For each new piece of work, in order:

1. **Types first.** Write the TypeScript interface to match the Python struct *before*
   implementing. `make type-drift` fails the build when a Python field has no counterpart;
   deliberate omissions must be declared with a reason.
2. **Capture second.** Extend the oracle to record everything the algorithm consumes, then
   open the fixture and confirm it is actually in there. Missing capture is invisible until
   an implementation trips over it.
3. **Harness third**, before the implementation, so its first run is measured rather than
   eyeballed.
4. **Implement last**, against a corpus that already exists.

### Check that your gate can actually fail

A green run proves nothing until you know the corpus discriminates. The IBAN recognizer
passed 329/329 on its first run — and a deliberately naive implementation, with the entire
mechanism the override exists for removed, still passed 327/329. Before trusting a number,
break your implementation on purpose and confirm the gate notices.

Where a corpus provably cannot reach a branch, cover it with a unit test and say so in the
file header, with the expectation taken from running Presidio directly.

## When Presidio changes

The corpus is the drift detector. Presidio moving is not a threat to this design, it is the
case the design was built for.

```bash
make upstream-check     # read-only: what has changed in the analyzer since our pin
```

If there is something worth taking:

1. Bump `reference/presidio` to the new commit.
2. `make oracle` — regenerate. **The `fixtures/` diff is the behavioural change**, expressed
   in cases rather than prose. Read it.
3. Run the gates. Failures tell you exactly which stage the change touched, because the
   corpus is captured per stage rather than end to end.
4. Fix the port, update `docs/upstream-findings.md` if a recorded bug was fixed upstream,
   and note the new pin in the commit message.

New recognizers usually need no code at all: `PatternRecognizer` handles pattern-plus-
checksum recognizers generically, which is 88% of Presidio's shipped set. You will normally
only need to add a validator in `src/validators/` and let `recognizer-diff` tell you whether
it agrees.

## Diverging from Presidio deliberately

Sometimes the right answer is to do something Presidio does not. That is allowed, and there
are already several precedents — but it is governed:

- **Bugs are reproduced, not fixed.** `UsDriverLicenseRecognizer` has a missing `[` that
  kills an alternation branch; the port reproduces it exactly. A port that silently improves
  on its reference cannot be trusted to be a port, and the divergence would be invisible to
  everyone downstream. Report it upstream instead — see `docs/upstream-findings.md`.
- **Extensions must be additive and opt-out-able.** `NlpArtifacts.surfaces` exists because
  the browser lemmatizer stems harder than spaCy and loses context words. Artifacts *without*
  it behave exactly as Presidio does, which is precisely how the stage 4a corpus keeps
  verifying while the extension delivers its +3 context words.
- **Gaps in JS libraries get filled, and measured.** `libphonenumber-js` skips
  `isNationalPrefixPresentIfRequired` in its `VALID` leniency; the port implements it,
  because without it the phone corpus disagrees.
- **Every divergence is measured and written down.** A number in a commit message, a note in
  `TODO.md`, and a test pinning it in both directions so a later "cleanup" cannot quietly
  undo it.

Going meaningfully beyond Presidio — better recognizers, better context matching, entity
types it does not have — is genuinely on the table and would be welcome. Open an issue
first, because it changes what the conformance gates *mean*: once behaviour is intentionally
better than the reference, "0 mismatches" stops being the goal for that path and it needs
its own evidence.

## Reporting upstream

Porting carefully surfaces things. If you find a defect in Presidio (or in
`libphonenumber-js`, `wink-nlp`, GLiNER — all of which have entries), add it to
`docs/upstream-findings.md` with a reproduction, and add it to the contribution queue in
`TODO.md`. Filing it with the project itself is the more valuable half; the queue exists so
that work does not get lost.

## Commit messages

Explain *why*, and include the number. "Fixes span boundaries" is less useful than the
measurement that proved it — what disagreed, what you compared against, and what it reads
now. Several commits here read as short postmortems, which is deliberate: the reasoning is
the part that is expensive to reconstruct later.
