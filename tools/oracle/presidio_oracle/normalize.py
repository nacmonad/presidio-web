"""Turn the raw JSONL capture into a deduplicated, deterministic fixture corpus.

Output layout:
    fixtures/manifest.json                 counts + pinned presidio commit
    fixtures/recognizers/<Name>.json       one file per recognizer class
    fixtures/engine.json                   full-pipeline AnalyzerEngine cases

Cases are sorted and keys are emitted sorted, so a re-run produces a byte-identical
corpus and any real behavioural change shows up as a clean diff.
"""

from __future__ import annotations

import json
import subprocess
from collections import defaultdict
from pathlib import Path


def _key(rec: dict) -> tuple:
    # config_hash is load-bearing: the same recognizer class constructed two ways
    # (e.g. DeVatIdRecognizer(strict_checksum=True)) returns different results for
    # identical input, and those are distinct cases, not a flaky test.
    return (
        rec["kind"],
        rec["recognizer"],
        rec.get("config_hash"),
        json.dumps(rec.get("call_args") or {}, sort_keys=True, default=str),
        rec.get("language") or rec.get("supported_language"),
        tuple(rec.get("entities_requested") or []),
        rec.get("nlp_artifacts_present", False),
        rec["text"],
    )


def _case(rec: dict) -> dict:
    case = {
        "text": rec["text"],
        "entities_requested": rec.get("entities_requested") or [],
        "results": rec["results"],
    }
    if rec.get("call_args"):
        case["call_args"] = rec["call_args"]
    if rec.get("nlp_artifacts_present"):
        case["nlp_artifacts_present"] = True
    if rec.get("language"):
        case["language"] = rec["language"]
    if rec.get("score_threshold") is not None:
        case["score_threshold"] = rec["score_threshold"]
    return case


def normalize(raw_path: Path, out_dir: Path, presidio_sha: str) -> dict:
    seen: dict[tuple, dict] = {}
    nondeterministic: list[str] = []
    by_variant: dict[tuple[str, str], list[dict]] = defaultdict(list)
    engine_cases: list[dict] = []
    meta: dict[tuple[str, str], dict] = {}

    # Pass 1: find keys whose results disagree. A case that is not reproducible from
    # (recognizer, config, entities, text) alone is not a valid oracle case -- upstream
    # tests that monkeypatch internals produce exactly this. Quarantine the whole group
    # rather than silently keeping whichever ran first.
    results_for: dict[tuple, list] = defaultdict(list)
    records: list[dict] = []
    with raw_path.open(encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            records.append(rec)
            k = _key(rec)
            if rec["results"] not in results_for[k]:
                results_for[k].append(rec["results"])

    conflicted = {k for k, v in results_for.items() if len(v) > 1}
    quarantine: list[dict] = []

    for rec in records:
        k = _key(rec)
        if k in conflicted:
            quarantine.append(
                {
                    "recognizer": rec["recognizer"],
                    "text": rec["text"],
                    "nodeid": rec.get("nodeid"),
                    "entities_requested": rec.get("entities_requested") or [],
                    "results": rec["results"],
                }
            )
            nondeterministic.append(f"{rec['recognizer']}: {rec['text'][:60]!r}")
            continue
        if k in seen:
            continue
        seen[k] = rec

        if rec["kind"] == "engine":
            case = _case(rec)
            case["config_hash"] = rec.get("config_hash")
            engine_cases.append(case)
        else:
            vkey = (rec["recognizer"], rec.get("config_hash") or "")
            by_variant[vkey].append(_case(rec))
            meta.setdefault(
                vkey,
                {
                    "config": rec.get("config") or {},
                    "supported_entities": rec.get("supported_entities") or [],
                    "supported_language": rec.get("supported_language"),
                    "context_words": rec.get("context_words") or [],
                },
            )

    rec_dir = out_dir / "recognizers"
    rec_dir.mkdir(parents=True, exist_ok=True)
    for stale in rec_dir.glob("*.json"):
        stale.unlink()

    grouped: dict[str, list[tuple[str, list[dict]]]] = defaultdict(list)
    for (name, chash), cases in by_variant.items():
        grouped[name].append((chash, cases))

    counts: dict[str, int] = {}
    variant_counts: dict[str, int] = {}
    for name, variants in sorted(grouped.items()):
        variants.sort(key=lambda v: v[0])
        payload = {
            "recognizer": name,
            "variant_count": len(variants),
            "case_count": sum(len(c) for _, c in variants),
            "variants": [
                {
                    "config_hash": chash,
                    **meta[(name, chash)],
                    "case_count": len(cases),
                    "cases": sorted(
                        cases, key=lambda c: (c["text"], tuple(c["entities_requested"]))
                    ),
                }
                for chash, cases in variants
            ],
        }
        (rec_dir / f"{name}.json").write_text(
            json.dumps(payload, indent=2, sort_keys=True, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        counts[name] = payload["case_count"]
        variant_counts[name] = len(variants)

    engine_cases.sort(key=lambda c: (c["text"], tuple(c["entities_requested"])))
    (out_dir / "engine.json").write_text(
        json.dumps(
            {"case_count": len(engine_cases), "cases": engine_cases},
            indent=2,
            sort_keys=True,
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )

    quarantine.sort(key=lambda q: (q["recognizer"], q["text"], q["nodeid"] or ""))
    (out_dir / "quarantine.json").write_text(
        json.dumps(
            {
                "reason": "results not reproducible from (recognizer, config, entities, text) "
                "alone -- typically upstream tests that monkeypatch internals. Excluded "
                "from the corpus; triage before use.",
                "case_count": len(quarantine),
                "cases": quarantine,
            },
            indent=2, sort_keys=True, ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )

    manifest = {
        "presidio_commit": presidio_sha,
        "quarantined_case_count": len(quarantine),
        "quarantined_tests": sorted({q["nodeid"] for q in quarantine if q["nodeid"]}),
        "recognizer_count": len(counts),
        "variant_count": sum(variant_counts.values()),
        "multi_variant_recognizers": {
            k: v for k, v in sorted(variant_counts.items()) if v > 1
        },
        "recognizer_case_count": sum(counts.values()),
        "engine_case_count": len(engine_cases),
        "total_case_count": sum(counts.values()) + len(engine_cases),
        "nondeterministic_cases": sorted(set(nondeterministic)),
        "cases_per_recognizer": dict(sorted(counts.items())),
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    return manifest


def main() -> None:
    import argparse

    root = Path(__file__).resolve().parents[3]
    ap = argparse.ArgumentParser(description="Normalize oracle capture into fixtures")
    ap.add_argument("--raw", type=Path, default=root / "tools/oracle/.raw/capture.jsonl")
    ap.add_argument("--out", type=Path, default=root / "fixtures")
    args = ap.parse_args()

    sha = subprocess.run(
        ["git", "-C", str(root / "reference/presidio"), "rev-parse", "HEAD"],
        capture_output=True, text=True,
    ).stdout.strip()

    manifest = normalize(args.raw, args.out, sha)
    print(json.dumps({k: v for k, v in manifest.items() if k != "cases_per_recognizer"}, indent=2))


if __name__ == "__main__":
    main()
