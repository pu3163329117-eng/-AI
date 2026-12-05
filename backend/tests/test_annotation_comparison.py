"""Current-material, read-only comparisons against isolated synthetic SQLite."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

import backend.access as access
import backend.db.annotation_comparison as store
from backend.db.annotation_review import baseline
from backend.db.knowledge import document_id
from backend.db.models import AnnotationHead, AnnotationRevision, KnowledgeOccurrence, ReadingDocument
from backend.db.session import Base, get_db
from backend.main import app


def _seed(db):
    contexts = {
        "A 合成材料": {"paragraphs": ["𠀀从师学。从友学。", "从众。"], "source_url": "https://example.org/a", "text_version": "v1"},
        "B 合成材料": {"paragraphs": ["从师学。似友学。"], "source_url": "https://example.org/b", "text_version": "v1"},
        "未入库材料": {"paragraphs": ["从。"], "source_url": "", "text_version": "v1"},
    }
    documents = {}
    for source in ("A 合成材料", "B 合成材料"):
        context = contexts[source]
        doc_id = document_id(source, context)
        documents[source] = ReadingDocument(id=doc_id, source=source, corpus_hash=doc_id, context=context)
        db.add(documents[source])
    old_context = {**contexts["A 合成材料"], "text_version": "old"}
    old_id = document_id("A 合成材料", old_context)
    documents["old"] = ReadingDocument(id=old_id, source="A 合成材料", corpus_hash=old_id, context=old_context)
    db.add(documents["old"])
    db.flush()
    rows = {}

    def add(key, source, paragraph, start, end, token, sense, kind="ANNOTATION"):
        row = KnowledgeOccurrence(id=key, document_id=documents[source].id, occurrence_key=key, kind=kind,
            paragraph_index=paragraph, start=start, end=end, surface=token,
            sentence=documents[source].context["paragraphs"][paragraph], sense_key=sense,
            meaning="合成释义 " + key, part_of_speech="动词", variability="CONTEXTUAL",
            reasoning="仅合成例证，不是真实教研", status="APPROVED")
        rows[key] = row
        db.add(row)

    add("anchor", "A 合成材料", 0, 1, 2, "从", "follow")
    add("overlap-large", "A 合成材料", 0, 0, 3, "𠀀从师", "follow")
    add("overlap-alternate", "A 合成材料", 0, 1, 2, "从", "another-key")
    add("adjacent", "A 合成材料", 0, 2, 3, "师", "follow")
    add("later", "A 合成材料", 0, 5, 6, "从", "another-key")
    add("paragraph", "A 合成材料", 1, 0, 1, "从", "follow")
    add("other-token", "B 合成材料", 0, 4, 5, "似", "follow")
    add("same-token", "B 合成材料", 0, 0, 1, "从", "other")
    add("unrelated", "B 合成材料", 0, 5, 6, "友", "friend")
    add("position", "B 合成材料", 0, 0, 1, "从", "follow", "POSITION")
    add("historical", "old", 0, 1, 2, "从", "follow")
    db.flush()
    head = {**baseline(rows["other-token"], documents["B 合成材料"]), "version": 2,
            "meaning": "有效修订释义", "status": "APPROVED", "citation": "合成注本",
            "part_of_speech": "修订词性", "variability": "STABLE", "reasoning": "修订语境说明",
            "source_url": "", "reviewer": "不要返回的署名", "reviewed_at": "2026-10-01"}
    db.add(AnnotationHead(annotation_id="other-token", version=2, payload=head))
    db.add(AnnotationRevision(annotation_id="later", version=1, action="REVIEW",
        payload={"meaning": "旧修订不返回", "status": "APPROVED"}, actor="历史署名", note="历史记录"))
    db.commit()
    return contexts, documents, rows


@pytest.fixture
def comparison_db(monkeypatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    db = Session(engine)
    corpus, documents, rows = _seed(db)
    monkeypatch.setattr(store, "current_corpus", lambda: corpus)
    yield SimpleNamespace(db=db, engine=engine, corpus=corpus, documents=documents, rows=rows)
    db.close()
    engine.dispose()


def _assert_contract(result):
    assert set(result) == {"version", "anchor", "offset", "limit", "total", "items"}
    assert result["version"] == "annotation-comparison-v1"
    assert set(result["anchor"]) == {"id", "document_id", "version", "token", "sense_key"}
    assert len(result["items"]) <= result["limit"] <= 10
    assert type(result["total"]) is int and result["total"] >= len(result["items"])
    for item in result["items"]:
        assert set(item) == set(store._ITEM_FIELDS)
        assert item["status"] in {"DRAFT", "APPROVED"}
        assert item["variability"] in {"CONTEXTUAL", "STABLE"}
        assert item["match"] in {"SAME_KEY", "SAME_TOKEN"}
        assert isinstance(item["source_url"], str)
    assert "不要返回的署名" not in str(result) and "旧修订不返回" not in str(result)


def test_exact_matches_current_materials_overlap_exclusion_order_and_head(comparison_db):
    result = store.annotation_comparisons(comparison_db.db, "anchor", 0)
    _assert_contract(result)
    assert result["total"] == 5
    assert [item["id"] for item in result["items"]] == ["adjacent", "paragraph", "other-token", "later", "same-token"]
    assert [item["match"] for item in result["items"]] == ["SAME_KEY"] * 3 + ["SAME_TOKEN"] * 2
    revised = result["items"][2]
    assert revised["meaning"] == "有效修订释义" and revised["version"] == 2
    assert revised["status"] == "APPROVED" and revised["citation"] == "合成注本" and revised["source_url"] == ""
    assert (revised["part_of_speech"], revised["variability"], revised["reasoning"]) == ("修订词性", "STABLE", "修订语境说明")
    assert result["items"][0]["status"] == "DRAFT"  # Seed status is not a signed head.
    assert result["items"][0]["citation"] == ""
    assert result["items"][0]["source_url"] == "https://example.org/a"
    assert result["anchor"]["token"] == "从"


@pytest.mark.parametrize("offset,limit,expected", [(0, 1, ["adjacent"]), (2, 2, ["other-token", "later"]),
    (4, 10, ["same-token"]), (5, 5, []), (store.MAX_SAFE_INTEGER, 10, [])])
def test_stable_offset_limit_and_out_of_range_page(comparison_db, offset, limit, expected):
    first = store.annotation_comparisons(comparison_db.db, "anchor", 0, offset, limit)
    second = store.annotation_comparisons(comparison_db.db, "anchor", 0, offset, limit)
    _assert_contract(first)
    assert first == second
    assert first["total"] == 5 and first["offset"] == offset and first["limit"] == limit
    assert [item["id"] for item in first["items"]] == expected


@pytest.mark.parametrize("target", ["missing", "position", "historical"])
def test_unavailable_anchors(comparison_db, target):
    with pytest.raises(HTTPException) as error:
        store.annotation_comparisons(comparison_db.db, target, 0)
    assert error.value.status_code == 404
    assert error.value.detail == {"code": "ANNOTATION_COMPARISON_UNAVAILABLE"}


def test_current_anchor_disappears_when_corpus_version_changes(comparison_db):
    comparison_db.corpus["A 合成材料"]["text_version"] = "not-in-database"
    with pytest.raises(HTTPException) as error:
        store.annotation_comparisons(comparison_db.db, "anchor", 0)
    assert error.value.status_code == 404


def test_anchor_head_version_conflict_and_empty_page_still_checks_version(comparison_db):
    f = comparison_db
    payload = {**baseline(f.rows["anchor"], f.documents["A 合成材料"]), "version": 3}
    f.db.add(AnnotationHead(annotation_id="anchor", version=3, payload=payload))
    f.db.commit()
    for offset in (0, 100):
        with pytest.raises(HTTPException) as error:
            store.annotation_comparisons(f.db, "anchor", 0, offset)
        assert error.value.status_code == 409
        assert error.value.detail == {"code": "ANNOTATION_VERSION_CONFLICT"}
    assert store.annotation_comparisons(f.db, "anchor", 3)["anchor"]["version"] == 3


@pytest.mark.parametrize("key", [None, "", " \t\u3000"])
def test_empty_keys_do_not_match_all_other_empty_keys(comparison_db, key):
    f = comparison_db
    for name in ("anchor", "other-token", "adjacent", "paragraph"):
        f.rows[name].sense_key = key
    f.db.commit()
    result = store.annotation_comparisons(f.db, "anchor", 0)
    _assert_contract(result)
    assert result["anchor"]["sense_key"] == (key or "")
    assert [item["id"] for item in result["items"]] == ["later", "paragraph", "same-token"]
    assert all(item["match"] == "SAME_TOKEN" for item in result["items"])
    assert next(item for item in result["items"] if item["id"] == "paragraph")["sense_key"] == (key or "")


def test_no_candidates_and_supplementary_unicode_exact_token(comparison_db):
    f = comparison_db
    f.rows["anchor"].surface = "𠀀"
    f.rows["anchor"].sense_key = "unicode-alone"
    f.db.commit()
    empty = store.annotation_comparisons(f.db, "anchor", 0)
    _assert_contract(empty)
    assert empty["total"] == 0 and empty["items"] == []
    f.rows["same-token"].surface = "𠀀"
    f.db.commit()
    result = store.annotation_comparisons(f.db, "anchor", 0)
    assert result["total"] == 1 and result["items"][0]["id"] == "same-token"
    assert result["items"][0]["match"] == "SAME_TOKEN"
    assert result["anchor"]["token"] == "𠀀"


def test_empty_current_corpus_is_unavailable_without_seeding(comparison_db, monkeypatch):
    monkeypatch.setattr(store, "current_corpus", lambda: {})
    with pytest.raises(HTTPException) as error:
        store.annotation_comparisons(comparison_db.db, "anchor", 0)
    assert error.value.status_code == 404
    assert not comparison_db.db.new and not comparison_db.db.dirty


@pytest.mark.parametrize("url", [None, ""])
def test_head_empty_url_does_not_reuse_baseline_url(comparison_db, url):
    head = comparison_db.db.get(AnnotationHead, "other-token")
    head.payload = {**head.payload, "source_url": url}
    comparison_db.db.commit()
    result = store.annotation_comparisons(comparison_db.db, "anchor", 0)
    item = next(item for item in result["items"] if item["id"] == "other-token")
    assert item["source_url"] == ""


def test_same_sort_positions_break_ties_by_id(comparison_db):
    f = comparison_db
    original = f.rows["same-token"]
    tied = KnowledgeOccurrence(id="same-token-2", document_id=original.document_id, occurrence_key="tie",
        kind="ANNOTATION", paragraph_index=original.paragraph_index, start=original.start, end=original.end,
        surface=original.surface, sentence=original.sentence, sense_key=original.sense_key,
        meaning="合成 tie", part_of_speech="动词", variability="STABLE", reasoning="合成依据")
    f.db.add(tied)
    f.db.commit()
    page1 = store.annotation_comparisons(f.db, "anchor", 0, 4, 1)
    page2 = store.annotation_comparisons(f.db, "anchor", 0, 5, 1)
    assert page1["total"] == page2["total"] == 6
    assert [page1["items"][0]["id"], page2["items"][0]["id"]] == ["same-token", "same-token-2"]


@pytest.mark.parametrize("field,value", [("status", "UNKNOWN"), ("variability", "UNKNOWN")])
def test_invalid_existing_classifications_fail_closed_without_invention(comparison_db, field, value):
    head = comparison_db.db.get(AnnotationHead, "other-token")
    head.payload = {**head.payload, field: value}
    comparison_db.db.commit()
    with pytest.raises(HTTPException) as error:
        store.annotation_comparisons(comparison_db.db, "anchor", 0)
    assert error.value.status_code == 503
    assert error.value.detail == {"code": "ANNOTATION_COMPARISON_INVALID_DATA"}


def test_single_select_without_autoflush_or_commits(comparison_db):
    f = comparison_db
    statements = []
    event.listen(f.engine, "before_cursor_execute", lambda conn, cursor, sql, *args: statements.append(sql))
    pending = AnnotationRevision(annotation_id="anchor", version=99, action="EDIT", payload={}, actor="pending", note="no flush")
    f.db.add(pending)
    result = store.annotation_comparisons(f.db, "anchor", 0)
    _assert_contract(result)
    assert list(f.db.new) == [pending]
    assert len(statements) == 1 and statements[0].lstrip().upper().startswith("WITH")
    assert not f.db.dirty and f.db.in_transaction()
    f.db.rollback()
    assert not f.db.scalar(select(AnnotationRevision).where(AnnotationRevision.version == 99))


@pytest.mark.parametrize("version,offset,limit", [(-1, 0, 5), (True, 0, 5), (0, -1, 5), (0, False, 5),
    (0, 0, 0), (0, 0, 11), (0, 0, True), (store.MAX_SAFE_INTEGER + 1, 0, 5), (0, store.MAX_SAFE_INTEGER + 1, 5)])
def test_invalid_direct_arguments_fail_before_query(comparison_db, version, offset, limit):
    with pytest.raises(HTTPException) as error:
        store.annotation_comparisons(comparison_db.db, "anchor", version, offset, limit)
    assert error.value.status_code == 422


@pytest.mark.parametrize("mode,enabled,identity,expected", [("local", False, None, 404),
    ("invite", False, None, 401), ("invite", False, "admin", 404), ("invite", True, "learner", 403),
    ("invite", True, "admin", 200), ("local", True, None, 200)])
def test_comparison_inherits_admin_gate(comparison_db, monkeypatch, mode, enabled, identity, expected):
    settings = SimpleNamespace(mode=mode, admin_enabled=enabled, allowed_origins=("http://testserver",), production=False)
    monkeypatch.setattr(access, "load_access_settings", lambda: settings)
    monkeypatch.setattr(access, "current_session", lambda *args: None if identity is None else (
        SimpleNamespace(id="synthetic-user", role=identity), SimpleNamespace()))
    previous = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = lambda: comparison_db.db
    client = TestClient(app, headers={"X-Wenyan-Training-Contract": "guided-v1"})  # No lifespan and therefore no runtime DB init.
    try:
        response = client.get("/api/v1/admin/knowledge/annotations/anchor/comparisons", params={"expected_version": 0})
        assert response.status_code == expected and response.headers["Cache-Control"] == "no-store"
        if expected == 200:
            _assert_contract(response.json())
    finally:
        client.close()
        if previous is None:
            app.dependency_overrides.pop(get_db, None)
        else:
            app.dependency_overrides[get_db] = previous


@pytest.mark.parametrize("params", [{}, {"expected_version": -1}, {"expected_version": "true"},
    {"expected_version": 0, "offset": -1}, {"expected_version": 0, "limit": 11},
    {"expected_version": 0, "limit": 0}, {"expected_version": 0, "offset": 10 ** 30}])
def test_http_query_validation(comparison_db, monkeypatch, params):
    monkeypatch.setattr(access, "load_access_settings", lambda: SimpleNamespace(mode="local", admin_enabled=True, production=False))
    previous = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = lambda: comparison_db.db
    client = TestClient(app, headers={"X-Wenyan-Training-Contract": "guided-v1"})
    try:
        assert client.get("/api/v1/admin/knowledge/annotations/anchor/comparisons", params=params).status_code == 422
    finally:
        client.close()
        if previous is None:
            app.dependency_overrides.pop(get_db, None)
        else:
            app.dependency_overrides[get_db] = previous


def test_concurrent_writer_cannot_mix_anchor_version_total_and_page(monkeypatch):
    output = Path(__file__).resolve().parents[2] / "output/test-runs"
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="annotation-comparison-", dir=output) as temporary:
        engine = create_engine("sqlite:///" + (Path(temporary) / "synthetic.db").as_posix())
        with engine.begin() as connection:
            connection.exec_driver_sql("PRAGMA journal_mode=WAL")
        Base.metadata.create_all(engine)
        with Session(engine) as writer:
            corpus, documents, rows = _seed(writer)
            anchor_payload = deepcopy(baseline(rows["anchor"], documents["A 合成材料"]))
            candidate_payload = deepcopy(baseline(rows["adjacent"], documents["A 合成材料"]))
        monkeypatch.setattr(store, "current_corpus", lambda: corpus)
        committed = False

        def update_after_select(connection, cursor, statement, *args):
            nonlocal committed
            if committed or not statement.lstrip().upper().startswith("WITH"):
                return
            committed = True
            with Session(engine) as writer:
                writer.add(AnnotationHead(annotation_id="anchor", version=1, payload={**anchor_payload, "version": 1}))
                writer.add(AnnotationHead(annotation_id="adjacent", version=1,
                    payload={**candidate_payload, "version": 1, "meaning": "并发新释义"}))
                writer.get(KnowledgeOccurrence, "same-token").surface = "不再匹配"
                writer.commit()

        event.listen(engine, "after_cursor_execute", update_after_select)
        with Session(engine) as reader:
            before = store.annotation_comparisons(reader, "anchor", 0)
            assert before["anchor"]["version"] == 0 and before["total"] == 5
            assert before["items"][0]["meaning"] == "合成释义 adjacent"
        with Session(engine) as reader:
            after = store.annotation_comparisons(reader, "anchor", 1)
            assert after["total"] == 4 and after["items"][0]["meaning"] == "并发新释义"
            with pytest.raises(HTTPException) as error:
                store.annotation_comparisons(reader, "anchor", 0)
            assert error.value.status_code == 409
        assert committed
        engine.dispose()
