"""Check our TypeScript types against the Python structs they mirror.

Exists because a field was dropped by hand: NlpArtifacts.tokens_indices was read during
the initial port-surface survey, then omitted from the stage-4 capture, and the gap only
surfaced when the enhancer could not locate its match token. A field present in Python
and absent here should fail a build, not wait for an implementation to trip over it.

Reports three states per struct:
  MISSING   in Python, not in the TS type       -> almost always a bug
  EXTRA     in the TS type, not in Python       -> usually fine, ours may add fields
  ignored   deliberately excluded, listed below with the reason
"""

from __future__ import annotations

import inspect
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "reference/presidio/presidio-analyzer"))

# python struct -> (TS file, TS interface, {python field: why it is excluded})
MAPPING = {
    "presidio_analyzer.nlp_engine.nlp_artifacts.NlpArtifacts": (
        "packages/presidio-wasm/src/context-enhancer.ts",
        "NlpArtifacts",
        {
            "nlp_engine": "python-only handle; the port has no engine object",
            "language": "carried on the recognizer, not the artifacts",
            "entities": "spaCy NER output, replaced by GLiNER",
            "scores": "accompanies entities, replaced with them",
        },
    ),
    "presidio_analyzer.pattern.Pattern": (
        "packages/presidio-wasm/src/types.ts",
        "Pattern",
        {
            "compiled_regex": "python compile cache; the port caches in the recognizer",
            "compiled_with_flags": "ditto",
        },
    ),
    "presidio_analyzer.analysis_explanation.AnalysisExplanation": (
        "packages/presidio-wasm/src/types.ts",
        "AnalysisExplanation",
        {"regex_flags": "flags live on the recognizer in the port"},
    ),
}


def snake_to_camel(name: str) -> str:
    head, *rest = name.split("_")
    return head + "".join(p.title() for p in rest)


def python_fields(dotted: str) -> set[str]:
    module_name, class_name = dotted.rsplit(".", 1)
    module = __import__(module_name, fromlist=[class_name])
    cls = getattr(module, class_name)

    fields = set()
    # Constructor parameters, plus anything assigned to self in __init__ -- some of
    # these structs set attributes that are not parameters.
    try:
        for name, param in inspect.signature(cls.__init__).parameters.items():
            if name not in ("self", "args", "kwargs") and param.kind not in (
                param.VAR_POSITIONAL,
                param.VAR_KEYWORD,
            ):
                fields.add(name)
    except (TypeError, ValueError):
        pass
    try:
        source = inspect.getsource(cls.__init__)
        fields.update(re.findall(r"self\.([a-zA-Z_][a-zA-Z0-9_]*)\s*=", source))
    except (OSError, TypeError):
        pass
    return {f for f in fields if not f.startswith("_")}


def ts_fields(path: Path, interface: str) -> set[str]:
    source = path.read_text(encoding="utf-8")
    match = re.search(rf"interface\s+{interface}\s*\{{(.*?)^\}}", source, re.S | re.M)
    if not match:
        raise SystemExit(f"interface {interface} not found in {path}")
    body = re.sub(r"/\*.*?\*/", "", match.group(1), flags=re.S)
    body = re.sub(r"//.*", "", body)
    return set(re.findall(r"^\s*([a-zA-Z_][a-zA-Z0-9_]*)\??\s*:", body, re.M))


def main() -> None:
    failures = 0
    for dotted, (ts_path, interface, ignored) in MAPPING.items():
        py = python_fields(dotted)
        ts = ts_fields(ROOT / ts_path, interface)
        ts_snake = {f for f in ts}

        missing = {
            f
            for f in py
            if f not in ignored and snake_to_camel(f) not in ts_snake and f not in ts_snake
        }
        extra = {
            f
            for f in ts
            if f not in {snake_to_camel(p) for p in py} and f not in py
        }

        status = "MISSING" if missing else "ok"
        print(f"{status:8} {interface:22} ({dotted.rsplit('.', 1)[1]})")
        if missing:
            failures += len(missing)
            for f in sorted(missing):
                print(f"           MISSING: {f}  (python has it, {interface} does not)")
        for f in sorted(extra):
            print(f"           extra:   {f}  (port-only, fine unless unintended)")
        for f, why in sorted(ignored.items()):
            if f in py:
                print(f"           ignored: {f}  -- {why}")

    if failures:
        print(f"\n{failures} field(s) present in Python and missing from the TS types")
        raise SystemExit(1)
    print("\nno drift")


if __name__ == "__main__":
    main()
