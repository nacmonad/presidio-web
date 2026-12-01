"""Dump per-pattern match spans from Python, for differential-testing the JS translation.

The corpus (fixtures/) records what each *recognizer* returns, which folds in validation,
scoring and context enhancement. This dumps one layer lower -- raw regex spans per pattern
per input -- so the regex translation layer can be validated in isolation, before any of
the recognizer logic exists to confound a failure.

Uses `regex`, not stdlib `re`, because that is what Presidio compiles with
(docs/upstream-findings.md §1).
"""

from __future__ import annotations

import glob
import json
from pathlib import Path

import regex


def dump(fixtures_dir: Path, out_path: Path) -> int:
    rows = []
    seen_pairs: set[tuple[str, str, int, str]] = set()

    def record(recognizer: str, patterns: list[dict], flags: int, texts: list[str]) -> None:
        for pattern in patterns:
            rx = pattern.get("regex")
            if not rx:
                continue
            try:
                compiled = regex.compile(rx, flags)
            except Exception as exc:  # noqa: BLE001 - recorded, not raised
                rows.append(
                    {
                        "recognizer": recognizer,
                        "pattern": pattern["name"],
                        "error": str(exc),
                    }
                )
                continue
            for text in texts:
                key = (recognizer, rx, flags, text)
                if key in seen_pairs:
                    continue
                seen_pairs.add(key)
                rows.append(
                    {
                        "recognizer": recognizer,
                        "pattern": pattern["name"],
                        "regex": rx,
                        "flags": flags,
                        "text": text,
                        "spans": [[m.start(), m.end()] for m in compiled.finditer(text)],
                    }
                )

    for path in sorted(glob.glob(str(fixtures_dir / "recognizers" / "*.json"))):
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        for variant in data["variants"]:
            texts = sorted({c["text"] for c in variant["cases"]})
            flags = variant["config"].get("global_regex_flags", 26)
            record(data["recognizer"], variant["config"].get("patterns", []), flags, texts)

    # Also cover recognizers tested exclusively through AnalyzerEngine (e.g. the US
    # healthcare recognizers added in 2.2.366), which carry patterns on registry_members.
    engine_path = fixtures_dir / "engine.json"
    if engine_path.exists():
        engine = json.loads(engine_path.read_text(encoding="utf-8"))
        texts_by_cfg: dict[str, set[str]] = {}
        for case in engine.get("cases", []):
            texts_by_cfg.setdefault(case["config_hash"], set()).add(case["text"])
        for chash, cfg in sorted(engine.get("configs", {}).items()):
            texts = sorted(texts_by_cfg.get(chash, ()))
            if not texts:
                continue
            for member in cfg.get("registry_members", []):
                mcfg = member.get("config") or {}
                flags = mcfg.get("global_regex_flags", 26)
                record(member["class"], mcfg.get("patterns", []), flags, texts)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(rows, sort_keys=True), encoding="utf-8")
    return len(rows)


def main() -> None:
    root = Path(__file__).resolve().parents[3]
    count = dump(root / "fixtures", root / "fixtures" / "regex-spans.json")
    print(f"wrote {count} pattern x text pairs")


if __name__ == "__main__":
    main()
