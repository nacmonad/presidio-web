"""Pytest plugin: record every recognizer invocation made by Presidio's own test suite.

Why runtime interception instead of parsing @pytest.mark.parametrize tables:

  1. There are 20+ distinct parametrize signatures across the recognizer tests
     ("text, expected_len, expected_positions, expected_score_ranges",
      "number, expected", "text, expected_len, deny_list", ...). Static extraction
     needs a bespoke handler per shape and breaks whenever upstream adds another.

  2. Most rows do not assert scores at all. test_credit_card_recognizer.py passes
     expected_scores=() on 18 of 19 cases. Static extraction of *assertions* would
     therefore produce a corpus with almost no score data -- exactly the data the
     TypeScript port needs most, since confidence thresholds are the subtle part.

Recording actual returned RecognizerResults sidesteps both problems: we capture
what Presidio *does*, not what its authors happened to assert, for every input
they thought worth testing.

Usage (see extract.py, which drives this):
    PRESIDIO_ORACLE_OUT=raw.jsonl pytest -p presidio_oracle.plugin ...
"""

from __future__ import annotations

import json
import os
import threading
from typing import Any, Iterator

_state = threading.local()
_lock = threading.Lock()
_out = None


def _depth() -> int:
    return getattr(_state, "depth", 0)


def _bump(delta: int) -> None:
    _state.depth = _depth() + delta


def _all_subclasses(cls: type) -> Iterator[type]:
    for sub in cls.__subclasses__():
        yield sub
        yield from _all_subclasses(sub)


def _explanation(exp: Any) -> dict | None:
    """AnalysisExplanation -> plain dict. This is what fixes span-source attribution."""
    if exp is None:
        return None
    return {
        "recognizer": getattr(exp, "recognizer", None),
        "pattern_name": getattr(exp, "pattern_name", None),
        "pattern": getattr(exp, "pattern", None),
        "original_score": getattr(exp, "original_score", None),
        "score": getattr(exp, "score", None),
        "textual_explanation": getattr(exp, "textual_explanation", None),
        "score_context_improvement": getattr(exp, "score_context_improvement", None),
        "supportive_context_word": getattr(exp, "supportive_context_word", None),
        "validation_result": getattr(exp, "validation_result", None),
    }


_CONFIG_SKIP = {"patterns", "context", "supported_entities", "supported_language", "name", "id"}


def _json_safe(v: Any) -> bool:
    if isinstance(v, (bool, int, float, str, type(None))):
        return True
    if isinstance(v, (list, tuple, set)):
        return all(isinstance(x, (bool, int, float, str, type(None))) for x in v)
    return False


def _config(self: Any) -> dict:
    """Fingerprint an instance's configuration.

    Recognizer *class name is not identity*. Presidio's tests construct the same
    class several ways -- DeVatIdRecognizer() vs DeVatIdRecognizer(strict_checksum=True),
    PatternRecognizer with different pattern sets -- and those produce genuinely
    different results for identical input. Keying the corpus on class name alone
    silently drops whichever variant ran second.

    The generic __dict__ sweep (rather than an allow-list of flags we know about)
    means constructor options added upstream are captured without changing this code.
    """
    cfg: dict[str, Any] = {}

    patterns = getattr(self, "patterns", None)
    if patterns:
        cfg["patterns"] = [
            {
                "name": getattr(p, "name", None),
                "regex": getattr(p, "regex", None),
                "score": getattr(p, "score", None),
            }
            for p in patterns
        ]

    for key, value in sorted(vars(self).items()):
        if key.startswith("_") or key in _CONFIG_SKIP:
            continue
        if _json_safe(value):
            cfg[key] = sorted(value) if isinstance(value, (set,)) else value

    return cfg


def _call_args(args: tuple, kwargs: dict) -> dict:
    """Capture per-call arguments that change results.

    Both PatternRecognizer.analyze(regex_flags=...) and AnalyzerEngine.analyze(
    allow_list=..., ad_hoc_recognizers=..., score_threshold=...) alter output without
    touching instance state, so they belong in the corpus key alongside the config.
    """
    out: dict[str, Any] = {}
    for i, value in enumerate(args):
        if _json_safe(value):
            out[f"arg{i}"] = value
    for key, value in kwargs.items():
        if _json_safe(value):
            out[key] = value
        elif isinstance(value, (list, tuple)) and value:
            # e.g. ad_hoc_recognizers -- capture full member spec so stage 5 can rebuild them
            out[key] = [
                {
                    "class": type(v).__name__,
                    "config": _config(v),
                    "supported_entities": sorted(getattr(v, "supported_entities", None) or []),
                    "supported_language": getattr(v, "supported_language", None),
                    "context_words": list(getattr(v, "context", None) or []),
                    "score_thresholds": getattr(v, "score_thresholds", None) or {},
                    "analyze_owner": _owner(v, "analyze"),
                }
                if hasattr(v, "supported_entities")
                else str(v)
                for v in value
            ]
    return out


def _owner(obj: Any, method: str) -> str | None:
    """Which class in the MRO actually defines `method`.

    Lets the conformance harness decide what the generic PatternRecognizer path is
    even expected to reproduce, instead of maintaining a hand-written list of
    recognizers that override analyze(). That list was already wrong: it named
    ZaPhoneNumberRecognizer but not its subclasses ZaMobileNumberRecognizer and
    ZaTelephoneNumberRecognizer, which inherit the override and carry no patterns.
    """
    for cls in type(obj).__mro__:
        if method in cls.__dict__:
            return cls.__name__
    return None


def _config_hash(cfg: dict) -> str:
    import hashlib

    blob = json.dumps(cfg, sort_keys=True, default=str).encode()
    return hashlib.sha256(blob).hexdigest()[:12]


def _result(r: Any) -> dict:
    return {
        "entity_type": r.entity_type,
        "start": r.start,
        "end": r.end,
        "score": round(float(r.score), 6),
        "explanation": _explanation(getattr(r, "analysis_explanation", None)),
    }


_current_nodeid = ""
_current_uses_mock = False

_MOCK_MARKERS = ("mock.patch", "patch(", "MagicMock", "Mock(", "monkeypatch")


def _emit(record: dict) -> None:
    if _out is None:
        return
    record["nodeid"] = _current_nodeid
    record["test_uses_mock"] = _current_uses_mock
    with _lock:
        _out.write(json.dumps(record, sort_keys=True, default=str) + "\n")


def pytest_runtest_protocol(item, nextitem) -> None:
    """Attribute every captured case to its test, and flag tests that monkeypatch.

    Both matter for triage. Tests that patch recognizer internals record behaviour that
    is impossible in normal operation -- patching `re.compile` so `finditer` raises
    TimeoutError makes a valid pattern return nothing, and patching `re.finditer` makes
    IbanRecognizer find nothing in a valid IBAN.

    The conflict-based quarantine in normalize.py catches only some of these: it fires
    when two cases share a key but disagree. A mocked test whose configuration happens
    to differ (a pattern named "slow" instead of "test") produces no conflict and slips
    through, so detect the mocking directly instead of inferring it.
    """
    global _current_nodeid, _current_uses_mock
    _current_nodeid = item.nodeid

    _current_uses_mock = False
    try:
        import inspect

        source = inspect.getsource(item.function)
        _current_uses_mock = any(marker in source for marker in _MOCK_MARKERS)
    except (OSError, TypeError, AttributeError):
        pass
    return None


def _wrap_recognizer(cls: type) -> None:
    original = cls.__dict__["analyze"]

    def analyze(self, text, entities, nlp_artifacts=None, *args, **kwargs):
        # Only record the outermost call. Subclasses that delegate to
        # super().analyze() would otherwise emit the same case twice.
        outer = _depth() == 0
        _bump(1)
        try:
            results = original(self, text, entities, nlp_artifacts, *args, **kwargs)
        except TypeError:
            # A few recognizers take (text, entities) only.
            results = original(self, text, entities, *args, **kwargs)
        finally:
            _bump(-1)

        if outer and isinstance(text, str):
            cfg = _config(self)
            _emit(
                {
                    "kind": "recognizer",
                    "recognizer": type(self).__name__,
                    "config": cfg,
                    "config_hash": _config_hash(cfg),
                    "analyze_owner": _owner(self, "analyze"),
                    "validate_owner": _owner(self, "validate_result"),
                    "invalidate_owner": _owner(self, "invalidate_result"),
                    "supported_entities": sorted(
                        getattr(self, "supported_entities", []) or []
                    ),
                    "supported_language": getattr(self, "supported_language", None),
                    "context_words": sorted(getattr(self, "context", None) or []),
                    "call_args": _call_args(args, kwargs),
                    "entities_requested": sorted(entities or []),
                    "nlp_artifacts_present": nlp_artifacts is not None,
                    "text": text,
                    "results": [_result(r) for r in (results or [])],
                }
            )
        return results

    analyze.__wrapped__ = original  # type: ignore[attr-defined]
    cls.analyze = analyze


def _wrap_engine(cls: type) -> None:
    """AnalyzerEngine.analyze is the full-pipeline oracle: registry dispatch,
    context enhancement, and the decision process, all folded in."""
    original = cls.__dict__["analyze"]

    def analyze(self, text, language, *args, **kwargs):
        _bump(1)
        try:
            results = original(self, text, language, *args, **kwargs)
        finally:
            _bump(-1)
        if isinstance(text, str):
            cfg = _config(self)
            # Which NLP engine backed this request decides whether context enhancement
            # can fire at all. Several suites build an engine with NlpEngineMock, whose
            # artifacts carry no tokens or lemmas, so no score is ever boosted -- while
            # the spaCy-backed suites do boost. Without this the two are indistinguishable
            # and the port has to guess, which it will get wrong 3 cases out of 30.
            cfg["nlp_engine"] = type(getattr(self, "nlp_engine", None)).__name__
            enhancer = getattr(self, "context_aware_enhancer", None)
            if enhancer is not None:
                cfg["context_aware_enhancer"] = {
                    "class": type(enhancer).__name__,
                    "config": {
                        k: v
                        for k, v in sorted(vars(enhancer).items())
                        if not k.startswith("_") and _json_safe(v)
                    },
                }
            registry = getattr(getattr(self, "registry", None), "recognizers", []) or []
            # Registry composition changes results as much as any flag does.
            cfg["registry_recognizers"] = sorted(type(r).__name__ for r in registry)
            # Class names alone do not identify a registry member, and recognizers tested
            # only through AnalyzerEngine (such as the US healthcare recognizers added in
            # 2.2.366) never produce a standalone stage 3 file. Record the member config
            # and hook owners alongside the hash so stage 5 and regex-diff can exercise
            # them directly rather than skipping them as test-only.
            members = []
            for r in registry:
                member_cfg = _config(r)
                members.append(
                    {
                        "class": type(r).__name__,
                        "config_hash": _config_hash(member_cfg),
                        "config": member_cfg,
                        "supported_entities": sorted(getattr(r, "supported_entities", None) or []),
                        "supported_language": getattr(r, "supported_language", None),
                        "context_words": list(getattr(r, "context", None) or []),
                        # A property backed by _score_thresholds, so _config() -- which
                        # skips underscore-prefixed attributes -- never sees it. The
                        # engine's threshold resolution reads it before falling back to
                        # its own default, so it has to be captured explicitly.
                        "score_thresholds": getattr(r, "score_thresholds", None) or {},
                        # Which class defines analyze()/validate/invalidate, so the port
                        # knows whether the generic PatternRecognizer path applies.
                        "analyze_owner": _owner(r, "analyze"),
                        "validate_owner": _owner(r, "validate_result"),
                        "invalidate_owner": _owner(r, "invalidate_result"),
                    }
                )
            cfg["registry_members"] = sorted(
                members, key=lambda m: (m["class"], m["config_hash"])
            )
            _emit(
                {
                    "kind": "engine",
                    "recognizer": type(self).__name__,
                    "config": cfg,
                    "config_hash": _config_hash(cfg),
                    "language": language,
                    "call_args": _call_args(args, kwargs),
                    "entities_requested": sorted(kwargs.get("entities") or []),
                    "score_threshold": kwargs.get("score_threshold"),
                    "text": text,
                    "results": [_result(r) for r in (results or [])],
                }
            )
        return results

    analyze.__wrapped__ = original  # type: ignore[attr-defined]
    cls.analyze = analyze


def _wrap_validator(cls: type, method: str) -> None:
    """Capture stage 2 (checksum validation) in isolation.

    Presidio's suite calls validate_result/invalidate_result directly in 59 places
    across 21 recognizers, because the return is *tri-state* and that distinction is
    invisible end-to-end: True promotes the score to 1.0, False drops it to 0.0, and
    None leaves the pattern's base score untouched. Capturing only analyze() fuses
    stages 1-3 and loses the ability to attribute a score mismatch to the checksum.
    """
    original = cls.__dict__[method]

    def wrapper(self, pattern_text, *args, **kwargs):
        result = original(self, pattern_text, *args, **kwargs)
        if isinstance(pattern_text, str):
            cfg = _config(self)
            _emit(
                {
                    "kind": "validation",
                    "method": method,
                    "recognizer": type(self).__name__,
                    "config": cfg,
                    "config_hash": _config_hash(cfg),
                    "text": pattern_text,
                    "result": result,
                }
            )
        return result

    wrapper.__wrapped__ = original  # type: ignore[attr-defined]
    setattr(cls, method, wrapper)


def _wrap_enhancer(cls: type) -> None:
    """Capture stage 4 (context-aware score enhancement) in isolation.

    This is the highest-value capture for the port. The browser lemmatizer that
    replaces spaCy is the main technical risk, and recording the lemmas spaCy actually
    produced -- alongside the score delta they caused -- turns that risk into a
    measurable target instead of something inferred from end-to-end score drift.
    """
    original = cls.__dict__["enhance_using_context"]

    def enhance_using_context(self, text, raw_results, nlp_artifacts, recognizers, *args, **kwargs):
        # Capture before the call: enhance_using_context deep-copies its input, but the
        # recognizer lookup it performs is not reconstructible from the output alone.
        by_id = {r.id: r for r in (recognizers or [])}
        result_contexts = []
        for r in raw_results or []:
            metadata = getattr(r, "recognition_metadata", None) or {}
            recognizer = by_id.get(metadata.get("recognizer_identifier"))
            result_contexts.append(
                {
                    "recognizer": metadata.get("recognizer_name"),
                    # None means "no recognizer matched" -- the enhancer skips those,
                    # which is different from a recognizer with an empty context list.
                    #
                    # NOT sorted: _find_supportive_word_in_context returns the *first*
                    # match in declared order, so the order is semantically load-bearing.
                    # Sorting it makes CreditCardRecognizer report "card" where Presidio
                    # reports "credit" -- same score, different explanation.
                    "context": list(getattr(recognizer, "context", None) or [])
                    if recognizer is not None
                    else None,
                    "already_boosted": bool(metadata.get("is_score_enhanced_by_context")),
                }
            )

        results = original(self, text, raw_results, nlp_artifacts, recognizers, *args, **kwargs)
        if isinstance(text, str):
            _emit(
                {
                    "kind": "context",
                    "enhancer": type(self).__name__,
                    "text": text,
                    "config": {
                        k: v
                        for k, v in vars(self).items()
                        if not k.startswith("_") and _json_safe(v)
                    },
                    "result_contexts": result_contexts,
                    "tokens": list(getattr(nlp_artifacts, "tokens", []) or []),
                    "tokens_indices": list(getattr(nlp_artifacts, "tokens_indices", []) or []),
                    "lemmas": list(getattr(nlp_artifacts, "lemmas", []) or []),
                    "keywords": sorted(getattr(nlp_artifacts, "keywords", []) or []),
                    "additional_context": sorted(kwargs.get("context") or args[0] or [])
                    if (kwargs.get("context") or (args and args[0]))
                    else [],
                    "before": [_result(r) for r in (raw_results or [])],
                    "after": [_result(r) for r in (results or [])],
                }
            )
        return results

    enhance_using_context.__wrapped__ = original  # type: ignore[attr-defined]
    cls.enhance_using_context = enhance_using_context


def pytest_configure(config) -> None:
    global _out

    path = os.environ.get("PRESIDIO_ORACLE_OUT")
    if not path:
        return
    _out = open(path, "w", encoding="utf-8")

    from presidio_analyzer import AnalyzerEngine, EntityRecognizer
    import presidio_analyzer.predefined_recognizers  # noqa: F401  registers subclasses

    wrapped = 0
    for cls in {EntityRecognizer, *_all_subclasses(EntityRecognizer)}:
        # Patch only classes that define their own analyze(); inherited ones are
        # already covered by the base they inherit from.
        if "analyze" in cls.__dict__ and not hasattr(cls.__dict__["analyze"], "__wrapped__"):
            _wrap_recognizer(cls)
            wrapped += 1

    validators = 0
    for cls in {EntityRecognizer, *_all_subclasses(EntityRecognizer)}:
        for method in ("validate_result", "invalidate_result"):
            if method in cls.__dict__ and not hasattr(cls.__dict__[method], "__wrapped__"):
                _wrap_validator(cls, method)
                validators += 1

    if "analyze" in AnalyzerEngine.__dict__:
        _wrap_engine(AnalyzerEngine)

    enhancers = 0
    from presidio_analyzer.context_aware_enhancers import ContextAwareEnhancer

    for cls in {ContextAwareEnhancer, *_all_subclasses(ContextAwareEnhancer)}:
        if "enhance_using_context" in cls.__dict__ and not hasattr(
            cls.__dict__["enhance_using_context"], "__wrapped__"
        ):
            _wrap_enhancer(cls)
            enhancers += 1

    config._oracle_wrapped = wrapped
    config._oracle_validators = validators
    config._oracle_enhancers = enhancers


def pytest_terminal_summary(terminalreporter, exitstatus, config) -> None:
    if _out is None:
        return
    _out.flush()
    _out.close()
    terminalreporter.write_line(
        f"[oracle] patched {getattr(config, '_oracle_wrapped', 0)} recognizer classes "
        f"-> {os.environ.get('PRESIDIO_ORACLE_OUT')}"
    )
