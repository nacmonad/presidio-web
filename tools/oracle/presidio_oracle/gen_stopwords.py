"""Generate spaCy's English stopword list as a TypeScript table.

`NlpArtifacts.set_keywords` asks the NLP engine whether each *lemma string* is a stopword,
and spaCy answers from a fixed list -- `Lexeme.is_stop` is exactly
`text.lower() in STOP_WORDS`, verified against the loaded model.

wink has its own list and only reports the flag per token, which is the wrong shape twice
over: the judgement belongs to the string being added (a surface form and its lemma are
different strings and can differ in stopword-ness) and the list should be spaCy's, since
spaCy's keywords are what the port is reproducing.

Output: packages/presidio-wasm/src/nlp/stopwords.ts
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "reference/presidio/presidio-analyzer"))

OUT = ROOT / "packages/presidio-wasm/src/nlp/stopwords.ts"

HEADER = """/**
 * spaCy's English stopword list. GENERATED -- run `make gen-stopwords`.
 *
 * `Lexeme.is_stop` in spaCy is `text.lower() in STOP_WORDS`, so this Set reproduces it
 * exactly. Presidio calls it once per lemma when building keywords.
 *
 * Source: spacy.lang.en.stop_words.STOP_WORDS ({count} entries), spaCy {version}.
 */

export const SPACY_EN_STOPWORDS: ReadonlySet<string> = new Set([
"""


def main() -> None:
    import spacy
    from spacy.lang.en.stop_words import STOP_WORDS

    words = sorted(STOP_WORDS)

    lines = [HEADER.format(count=len(words), version=spacy.__version__)]
    # Wrap at a readable width rather than one word per line: this is a data table.
    row: list[str] = []
    width = 0
    for word in words:
        # json.dumps, not an f-string: six entries begin with an apostrophe ("'ll", "'ve").
        item = json.dumps(word) + ","
        if width + len(item) + 1 > 94:
            lines.append("  " + " ".join(row) + "\n")
            row, width = [], 0
        row.append(item)
        width += len(item) + 1
    if row:
        lines.append("  " + " ".join(row) + "\n")
    lines.append("]);\n\n")
    lines.append(
        "/** spaCy's `Lexeme.is_stop`, which is a case-insensitive membership test. */\n"
        "export function isSpacyStopword(word: string): boolean {\n"
        "  return SPACY_EN_STOPWORDS.has(word.toLowerCase());\n"
        "}\n"
    )

    OUT.write_text("".join(lines), encoding="utf-8")
    print(f"{len(words)} stopwords -> {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
