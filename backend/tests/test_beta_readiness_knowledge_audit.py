"""Knowledge readiness using new synthetic knowledge-only databases."""
from copy import deepcopy
import json
from uuid import uuid4

import pytest
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import Session

from backend.db.session import Base
from backend.db.models import ReadingDocument, KnowledgeOccurrence, AnnotationHead, AnnotationRevision
from backend.db import knowledge as store
from backend.scripts import beta_readiness_knowledge_audit as audit


def context(text, version="synthetic-v1"):
    return {"paragraphs": [text], "author": "合成作者", "era": "合成年代", "source_url": "https://example.invalid/original",
            "text_version": version, "extent": "EXCERPT", "work_note": "仅测试"}


def annotation(source, text):
    return {"source": source, "paragraph_index": 0, "anchor": text, "token": "从", "sense_key": "synthetic.follow",
            "meaning": "合成跟从义", "part_of_speech": "动词", "variability": "CONTEXTUAL", "reasoning": "合成语境推断说明"}


@pytest.fixture
def synthetic(monkeypatch):
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine, tables=[ReadingDocument.__table__, KnowledgeOccurrence.__table__, AnnotationHead.__table__, AnnotationRevision.__table__])
    corpus = {"甲": context("甲从学。𠀀"), "乙": context("人从师。")}
    monkeypatch.setattr(store, "current_corpus", lambda: corpus)
    with Session(engine) as db:
        store.seed_knowledge(db, [annotation(source, value["paragraphs"][0]) for source, value in corpus.items()], corpus)
        db.commit()
        yield db, corpus
    engine.dispose()


def test_public_seed_totals_are_field_coverage_not_dictionary_or_teacher_certification():
    report = audit.fresh_seed_report()
    totals = report["totals"]
    assert totals["documents"] == 19 and totals["annotations"] == 4012
    assert totals["lexical_positions"] == totals["covered_positions"] == 5008 and totals["missing_positions"] == 0
    assert totals["codepoint_positions"] == 6125 and totals["meaning_present"] == totals["draft"] == totals["missing_citation"] == 4012
    assert totals["contextual"] == 2686 and totals["stable"] == 1326
    assert totals["signed_approved"] == report["synthetic_head_count"] == totals["missing_source_url"] == 0
    assert report["evidence_catalog"]["targets"] == 8 and report["evidence_catalog"]["candidates"] == 16
    assert report["evidence_catalog"]["interpretation_sources"] == report["evidence_catalog"]["applied"] == 0
    assert report["evidence_catalog"]["available"] == 16
    assert report["extent_counts"] == {"CHAPTER": 4, "EXCERPT": 5, "FULL": 10}
    assert all(value is False for value in report["boundary"].values())
    assert report["scope"] == "PUBLIC_SEED_FRESH_SYNTHETIC_NOT_PRODUCTION"
    for key in audit.COUNTS:
        assert sum(document[key] for document in report["documents"]) == totals[key]


def test_compound_coverage_unicode_and_missing_characters_are_not_invented(synthetic):
    db, corpus = synthetic
    report = audit.audit_database(db, corpus)
    assert report["totals"]["annotations"] == 2
    assert report["totals"]["lexical_positions"] == 7 and report["totals"]["covered_positions"] == 2
    assert report["totals"]["missing_positions"] == 5
    assert report["totals"]["cross_document_token_candidates"] == report["totals"]["other_context_candidates"] == 2
    snapshot = {"source": "甲", "reading_context": corpus["甲"]}
    assert store.knowledge_lookup(db, snapshot, 0, 1, 2)["status"] == "ANNOTATED"
    assert store.knowledge_lookup(db, snapshot, 0, 4, 5)["status"] == "PENDING"  # 𠀀 is one codepoint.
    old = deepcopy(snapshot); old["reading_context"]["text_version"] = "unseeded-old-version"
    assert store.knowledge_lookup(db, old, 0, 1, 2)["status"] == "UNAVAILABLE"


def test_effective_head_overrides_meaning_variability_status_and_empty_source_without_fallback(synthetic):
    db, corpus = synthetic
    row = db.scalar(select(KnowledgeOccurrence).where(KnowledgeOccurrence.kind == "ANNOTATION"))
    db.add(AnnotationHead(annotation_id=row.id, version=1, payload={"meaning": "合成已修改义", "variability": "STABLE", "status": "APPROVED",
        "source_url": None, "citation": "\u001c\u00a0\u3000", "version": 1, "reviewer": "合成署名，未认证"}))
    db.commit()
    result = audit.audit_database(db, corpus)
    assert result["totals"]["signed_approved"] == 1 and result["totals"]["draft"] == 1
    assert result["totals"]["stable"] == result["totals"]["contextual"] == 1
    assert result["totals"]["missing_source_url"] == 1 and result["totals"]["missing_citation"] == 2
    assert result["boundary"]["signed_status_is_teacher_identity_verified"] is False
    assert "合成署名" not in json.dumps(result, ensure_ascii=False)


def test_head_version_mismatch_is_invalid_not_approved_or_seed_fallback(synthetic):
    db, corpus = synthetic
    row = db.scalar(select(KnowledgeOccurrence).where(KnowledgeOccurrence.kind == "ANNOTATION"))
    db.add(AnnotationHead(annotation_id=row.id, version=1, payload={"version": 2, "status": "APPROVED", "meaning": "不可用合成释义"}))
    db.commit()
    totals = audit.audit_database(db, corpus)["totals"]
    assert totals["invalid_head"] == totals["unknown_status"] == totals["missing_meaning"] == 1
    assert totals["signed_approved"] == 0 and totals["draft"] == 1


def test_historical_rows_and_position_index_do_not_count_as_annotations(synthetic):
    db, corpus = synthetic
    old = context("甲从学。𠀀", "synthetic-old")
    store.seed_knowledge(db, [annotation("甲", old["paragraphs"][0])], {"甲": old})
    db.commit()
    report = audit.audit_database(db, corpus)
    assert report["totals"]["documents"] == 2 and report["totals"]["annotations"] == 2
    assert report["sense_statistics"]["distinct_keys"] == 1


def test_null_sense_key_does_not_become_a_fake_dictionary_key(synthetic):
    db, corpus = synthetic
    row = db.scalar(select(KnowledgeOccurrence).where(KnowledgeOccurrence.kind == "ANNOTATION"))
    row.sense_key = None
    db.commit()
    assert audit.audit_database(db, corpus)["sense_statistics"]["distinct_keys"] == 1


def test_only_one_read_snapshot_no_flush_or_commit_even_with_dirty_session(synthetic):
    db, corpus = synthetic
    db.add(ReadingDocument(id=str(uuid4()), source="未提交合成记录", context={}, corpus_hash="x" * 64))
    db.autoflush = True
    statements = []
    def capture(_conn, _cursor, query, *_args): statements.append(query.lower().lstrip())
    event.listen(db.bind, "before_cursor_execute", capture)
    try:
        assert audit.audit_database(db, corpus)["totals"]["annotations"] == 2
    finally:
        event.remove(db.bind, "before_cursor_execute", capture)
    assert len(statements) == 1 and statements[0].startswith("select")
    assert db.new  # No implicit commit/flush consumed the pending row.
    db.rollback()


def test_blank_semantics_match_python_strip_including_legacy_control_whitespace():
    for value in (None, "", " \t\n", "\u001c\u001f\u00a0\u3000"):
        assert not audit._nonblank(value)
    assert audit._nonblank("\ufeff") and audit._nonblank("合成出处")


def test_internal_worker_refuses_an_unrelated_working_directory_before_importing_app(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(audit, "fresh_seed_report", lambda: pytest.fail("must not enter worker"))
    with pytest.raises(ValueError, match="READINESS_FRESH_WORKSPACE_REQUIRED"):
        audit.main(["--worker"])
