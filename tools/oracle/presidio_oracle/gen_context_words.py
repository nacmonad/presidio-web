"""Dump every context word Presidio's recognizers declare, with spaCy's artifacts for it.

The stage 4a corpus only covers 44 enhancer cases with a real NLP engine behind them,
which is too narrow to judge a lemmatizer swap: it exercises about a dozen distinct
context words out of the 541 the shipped recognizers declare. This widens the target.

For each context word it renders a carrier sentence and records what spaCy produced, so
the TypeScript side can run the same sentence through a browser lemmatizer and ask the
real question -- does the score boost still fire? -- rather than comparing tokens.

Output: fixtures/context-words.json
"""

from __future__ import annotations

import inspect
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "reference/presidio/presidio-analyzer"))

# The entity sits after the context word, which is where recognizers expect it: the
# default configuration looks backwards 5 words and forwards none.
CARRIER = "the {word} is 12345"
ENTITY = "12345"


def context_words() -> dict[str, list[str]]:
    """Map every declared context word to the recognizers that declare it."""
    import presidio_analyzer.predefined_recognizers as predefined
    from presidio_analyzer import EntityRecognizer

    words: dict[str, list[str]] = {}
    for name in dir(predefined):
        cls = getattr(predefined, name)
        if not (inspect.isclass(cls) and issubclass(cls, EntityRecognizer)):
            continue
        context = getattr(cls, "CONTEXT", None)
        if context is None:
            # Some recognizers build their context in __init__ rather than a class attr.
            try:
                context = getattr(cls(), "context", None)
            except Exception:  # noqa: BLE001  a recognizer needing arguments has no default context
                continue
        for word in context or []:
            if word and word.strip():
                words.setdefault(word.strip(), []).append(name)
    return {w: sorted(set(owners)) for w, owners in sorted(words.items())}


def main() -> None:
    from presidio_analyzer.nlp_engine import SpacyNlpEngine

    engine = SpacyNlpEngine()
    engine.load()

    cases = []
    for word, owners in context_words().items():
        text = CARRIER.format(word=word)
        artifacts = engine.process_text(text, "en")
        cases.append(
            {
                "word": word,
                "recognizers": owners,
                "text": text,
                "entity_start": text.index(ENTITY),
                "entity_end": text.index(ENTITY) + len(ENTITY),
                "tokens": [t.text for t in artifacts.tokens],
                "tokens_indices": list(artifacts.tokens_indices),
                "lemmas": list(artifacts.lemmas),
                # Sorted, as in the stage 4a capture: keywords are only membership-tested.
                "keywords": sorted(artifacts.keywords),
            }
        )

    out = ROOT / "fixtures/context-words.json"
    out.write_text(
        json.dumps({"carrier": CARRIER, "case_count": len(cases), "cases": cases}, indent=1),
        encoding="utf-8",
    )
    print(f"{len(cases)} context words -> {out.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
