"""Generate the IBAN per-country pattern table as TypeScript.

Generated rather than hand-copied: 76 country regexes are exactly the kind of data
where a transcription typo produces a plausible-looking wrong answer for one country
and nothing else. Regenerating from the pinned submodule keeps it honest.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "reference/presidio/presidio-analyzer"))

from presidio_analyzer.predefined_recognizers.generic.iban_patterns import (  # noqa: E402
    BOS,
    EOS,
    regex_per_country,
)

HEADER = '''/**
 * IBAN per-country format patterns.
 *
 * GENERATED -- do not edit. Regenerate with `make gen-iban`.
 * Source: presidio_analyzer/predefined_recognizers/generic/iban_patterns.py
 */

/** Anchors applied when the recognizer is in exact-match mode. */
export const BOS = {bos};
export const EOS = {eos};

export const regexPerCountry: Record<string, string> = {table};
'''


def main() -> None:
    out = ROOT / "packages/presidio-wasm/src/recognizers/iban-patterns.ts"
    out.parent.mkdir(parents=True, exist_ok=True)
    table = json.dumps(dict(sorted(regex_per_country.items())), indent=2, ensure_ascii=False)
    out.write_text(
        HEADER.format(bos=json.dumps(BOS), eos=json.dumps(EOS), table=table),
        encoding="utf-8",
    )
    print(f"wrote {len(regex_per_country)} country patterns -> {out.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
