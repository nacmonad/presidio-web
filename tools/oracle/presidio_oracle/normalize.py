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
    if rec["kind"] == "validation":
        return (rec["kind"], rec["recognizer"], rec.get("config_hash"), rec["method"], rec["text"])
    if rec["kind"] == "context":
        # Lemmas, enhancer config, and per-result recognizer contexts are all *inputs*
        # to enhancement. Omitting any of them makes distinct runs (e.g. default vs
        # configured context_suffix_count) collide and get quarantined as conflicts.
        return (
            rec["kind"],
            rec["enhancer"],
            json.dumps(rec.get("config") or {}, sort_keys=True),
            json.dumps(rec.get("result_contexts") or [], sort_keys=True),
            rec["text"],
            json.dumps(rec.get("lemmas") or [], sort_keys=True),
            json.dumps(rec.get("additional_context") or [], sort_keys=True),
            json.dumps(rec.get("before") or [], sort_keys=True, default=str),
        )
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


def _outcome(rec: dict):
    """The value that must be reproducible for a case to be a valid oracle case.

    Differs per stage: validation records a tri-state bool, context records the
    enhanced result set, everything else records RecognizerResults.
    """
    if rec["kind"] == "validation":
        return rec.get("result")
    if rec["kind"] == "context":
        return rec.get("after")
    return rec.get("results")


def _label(rec: dict) -> str:
    return rec.get("recognizer") or rec.get("enhancer") or rec["kind"]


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
    validation_cases: list[dict] = []
    validation_configs: dict[str, dict] = {}
    engine_configs: dict[str, dict] = {}
    context_cases: list[dict] = []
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
            # Mocked records are excluded from conflict detection, not just from the
            # corpus. Otherwise a mocked case poisons the key it shares with a
            # legitimate one and both get quarantined -- five valid IbanRecognizer
            # cases were lost that way, as collateral from the finditer-timeout tests.
            if rec.get("test_uses_mock"):
                continue
            k = _key(rec)
            outcome = _outcome(rec)
            if outcome not in results_for[k]:
                results_for[k].append(outcome)

    conflicted = {k for k, v in results_for.items() if len(v) > 1}
    quarantine: list[dict] = []

    for rec in records:
        k = _key(rec)
        # Cases produced while the originating test had internals monkeypatched record
        # behaviour that cannot occur in normal operation. Quarantine on the direct
        # signal rather than waiting for a key conflict, which only catches some of them.
        if rec.get("test_uses_mock") or k in conflicted:
            quarantine.append(
                {
                    "recognizer": _label(rec),
                    "stage": rec["kind"],
                    "text": rec["text"],
                    "nodeid": rec.get("nodeid"),
                    "reason": "mocked test" if rec.get("test_uses_mock") else "conflicting results",
                    "entities_requested": rec.get("entities_requested") or [],
                    "results": _outcome(rec),
                }
            )
            if not rec.get("test_uses_mock"):
                nondeterministic.append(f"{_label(rec)}: {rec['text'][:60]!r}")
            continue
        if k in seen:
            continue
        seen[k] = rec

        if rec["kind"] == "validation":
            if rec.get("config_hash"):
                validation_configs.setdefault(rec["config_hash"], rec.get("config") or {})
            validation_cases.append(
                {
                    "recognizer": rec["recognizer"],
                    "config_hash": rec.get("config_hash"),
                    "method": rec["method"],
                    "text": rec["text"],
                    "result": rec["result"],
                }
            )
        elif rec["kind"] == "context":
            context_cases.append(
                {
                    "enhancer": rec["enhancer"],
                    "text": rec["text"],
                    "config": rec.get("config") or {},
                    "result_contexts": rec.get("result_contexts") or [],
                    "tokens": rec.get("tokens") or [],
                    "tokens_indices": rec.get("tokens_indices") or [],
                    "lemmas": rec.get("lemmas") or [],
                    "keywords": rec.get("keywords") or [],
                    "additional_context": rec.get("additional_context") or [],
                    "before": rec.get("before") or [],
                    "after": rec.get("after") or [],
                }
            )
        elif rec["kind"] == "engine":
            case = _case(rec)
            case["config_hash"] = rec.get("config_hash")
            # The config body, not just its hash. An engine case is not reproducible
            # without knowing which recognizers were in the registry and what the score
            # threshold was -- there are 15 distinct engine configurations in the suite
            # and the hash alone identifies none of them.
            if rec.get("config_hash"):
                engine_configs.setdefault(rec["config_hash"], rec.get("config") or {})
            engine_cases.append(case)
        else:
            vkey = (rec["recognizer"], rec.get("config_hash") or "")
            by_variant[vkey].append(_case(rec))
            meta.setdefault(
                vkey,
                {
                    "config": rec.get("config") or {},
                    "analyze_owner": rec.get("analyze_owner"),
                    "validate_owner": rec.get("validate_owner"),
                    "invalidate_owner": rec.get("invalidate_owner"),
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
            {
                "case_count": len(engine_cases),
                "configs": engine_configs,
                "cases": engine_cases,
            },
            indent=2,
            sort_keys=True,
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )

    # Stage 2 and stage 4 in isolation. These are what make a failure attributable:
    # a score mismatch can be pinned to the checksum or the lemmatizer rather than
    # guessed at from the fused end-to-end result.
    validation_cases.sort(key=lambda c: (c["recognizer"], c["method"], c["text"]))
    (out_dir / "validation.json").write_text(
        json.dumps(
            {
                "description": "stage 2 -- validate_result/invalidate_result in isolation. "
                "Tri-state: True promotes score to 1.0, False drops to 0.0, None leaves "
                "the pattern's base score untouched.",
                "case_count": len(validation_cases),
                "configs": validation_configs,
                "cases": validation_cases,
            },
            indent=2, sort_keys=True, ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )

    context_cases.sort(key=lambda c: (c["enhancer"], c["text"]))
    (out_dir / "context.json").write_text(
        json.dumps(
            {
                "description": "stage 4 -- enhance_using_context in isolation, with the "
                "spaCy tokens/lemmas that drove it. The browser lemmatizer replacing spaCy "
                "is the main port risk; these are its target.",
                "case_count": len(context_cases),
                "cases": context_cases,
            },
            indent=2, sort_keys=True, ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )

    quarantine.sort(key=lambda q: (q["recognizer"], q["text"], q["nodeid"] or ""))
    (out_dir / "quarantine.json").write_text(
        json.dumps(
            {
                "reason": "excluded from the corpus. Either the originating test "
                "monkeypatched internals (so the recorded behaviour cannot occur in "
                "normal operation), or the results were not reproducible from "
                "(recognizer, config, call args, entities, text) alone.",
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
        "validation_case_count": len(validation_cases),
        "context_case_count": len(context_cases),
        "total_case_count": sum(counts.values()) + len(engine_cases) + len(validation_cases) + len(context_cases),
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
