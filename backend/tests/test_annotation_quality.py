"""Synthetic-only editorial dashboard contract and read/access boundaries."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, select, update
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

import backend.access as access
import backend.db.annotation_quality as quality_store
from backend.db.annotation_review import baseline
from backend.db.knowledge import document_id
from backend.db.models import AnnotationHead, AnnotationRevision, KnowledgeOccurrence, ReadingDocument
from backend.db.session import Base, get_db
from backend.main import app


def _context(url="https://example.org/synthetic", version="synthetic-v1"):
    return {"paragraphs": ["从师学。"], "source_url": url, "text_version": version}


def _document(db, source, context):
    doc_id = document_id(source, context)
    row = ReadingDocument(id=doc_id, source=source, context=context, corpus_hash=doc_id)
    db.add(row)
    db.flush()
    return row


def _annotation(db, document, key="a", kind="ANNOTATION"):
    row = KnowledgeOccurrence(id=document.id[:20] + key, document_id=document.id, occurrence_key=key,
        kind=kind, paragraph_index=0, start=0, end=1, surface="从", sentence="从师学。",
        status="APPROVED", meaning="synthetic baseline")
    # Seed status must NOT imply review: effective baseline is always DRAFT.
    db.add(row)
    db.flush()
    return row


def _head(db, row, document, **changes):
    payload = {**baseline(row, document), "version": 1, **changes}
    db.add(AnnotationHead(annotation_id=row.id, version=1, payload=payload))
    db.flush()


@pytest.fixture
def quality_db(monkeypatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    corpus = {"甲 synthetic": _context(), "乙 synthetic": _context(" \t\u3000"), "空文 synthetic": _context(),
              "未入库 synthetic": _context()}
    monkeypatch.setattr(quality_store, "current_corpus", lambda: corpus)
    db = Session(engine)
    first = _document(db, "甲 synthetic", corpus["甲 synthetic"])
    second = _document(db, "乙 synthetic", corpus["乙 synthetic"])
    _document(db, "空文 synthetic", corpus["空文 synthetic"])
    old = _document(db, "甲 synthetic", _context(version="synthetic-old"))
    _annotation(db, old)
    _annotation(db, first, "position", kind="POSITION")
    rows = [_annotation(db, first, str(index)) for index in range(3)]
    _head(db, rows[1], first, status="APPROVED", citation="合成依据", source_url="https://example.org/checked",
          reviewer="not-an-identity-proof")
    _head(db, rows[2], first, citation="\n\u3000\xa0", source_url="\t\r\u3000")
    _annotation(db, second)
    db.commit()
    yield db, engine, corpus, first, rows
    db.close()
    engine.dispose()


def _assert_contract(result):
    assert set(result) == {"version", "totals", "documents"}
    assert result["version"] == "annotation-quality-v1"
    counts = quality_store.COUNT_FIELDS
    assert set(result["totals"]) == {"documents", *counts}
    assert result["totals"]["documents"] == len(result["documents"])
    for item in [result["totals"], *result["documents"]]:
        for key in counts:
            assert type(item[key]) is int and 0 <= item[key] <= 2 ** 53 - 1
        assert item["annotations"] == item["draft"] + item["approved"]
    for item in result["documents"]:
        assert set(item) == {"id", "source", *counts}
    for key in counts:
        assert result["totals"][key] == sum(item[key] for item in result["documents"])


def test_current_versions_only_head_overrides_and_exact_totals(quality_db):
    db, _, corpus, *_ = quality_db
    result = quality_store.annotation_quality(db)
    _assert_contract(result)
    assert result["totals"] == {"documents": 3, "annotations": 4, "draft": 3, "approved": 1,
                                "missing_citation": 3, "missing_source_url": 2}
    assert [(item["source"], item["id"]) for item in result["documents"]] == sorted(
        (source, document_id(source, context)) for source, context in corpus.items() if source != "未入库 synthetic")
    empty = next(item for item in result["documents"] if item["source"] == "空文 synthetic")
    assert all(empty[key] == 0 for key in quality_store.COUNT_FIELDS)
    assert "not-an-identity-proof" not in str(result)
    assert "synthetic baseline" not in str(result)
    assert "paragraphs" not in str(result)


def test_single_read_statement_no_n_plus_one_autoflush_or_revision_writes(quality_db):
    db, engine, *_ = quality_db
    statements = []
    event.listen(engine, "before_cursor_execute", lambda conn, cursor, sql, *args: statements.append(sql))
    db.add(AnnotationRevision(annotation_id="pending-must-not-write", version=1, action="EDIT",
        payload={}, actor="synthetic", note="must remain pending"))
    before = list(db.new)
    result = quality_store.annotation_quality(db)
    _assert_contract(result)
    assert list(db.new) == before
    assert len(statements) == 1 and statements[0].lstrip().upper().startswith("SELECT")
    db.rollback()
    assert db.scalars(select(AnnotationRevision)).all() == []


def test_revising_approved_annotation_returns_to_draft_without_history_rewrite(quality_db):
    from backend.db.annotation_review import detail, revise
    from backend.schemas import AnnotationEditRequest
    db, _, _, _, rows = quality_db
    row = rows[1]
    old_payload = deepcopy(db.get(AnnotationHead, row.id).payload)
    current = detail(db, row)
    request = AnnotationEditRequest(expected_version=1, actor="synthetic editor", note="synthetic edit",
        source_url=current["source_url"], citation=current["citation"],
        meaning="updated synthetic meaning", part_of_speech="动词", variability="CONTEXTUAL", reasoning="合成语境")
    revise(db, row.id, request, "EDIT")
    result = quality_store.annotation_quality(db)
    _assert_contract(result)
    assert result["totals"]["approved"] == 0 and result["totals"]["draft"] == 4
    assert old_payload["status"] == "APPROVED"
    assert row.meaning == "synthetic baseline"


def test_old_review_revisions_are_not_extra_or_current_annotations(quality_db):
    db, _, _, _, rows = quality_db
    before = quality_store.annotation_quality(db)
    for version in (1, 2, 3):
        db.add(AnnotationRevision(annotation_id=rows[2].id, version=version, action="REVIEW",
            payload={"status": "APPROVED", "citation": "old citation", "source_url": "https://example.org/old"},
            actor="synthetic historical signer", note="history only"))
    db.commit()
    after = quality_store.annotation_quality(db)
    assert after == before
    assert len(db.scalars(select(AnnotationRevision)).all()) == 3


def test_absent_effective_head_fields_count_missing_without_seed_fallback(quality_db):
    db, _, _, first, rows = quality_db
    head = db.get(AnnotationHead, rows[1].id)
    head.payload = {"status": "APPROVED"}
    db.commit()
    result = quality_store.annotation_quality(db)
    item = next(item for item in result["documents"] if item["id"] == first.id)
    assert item["missing_citation"] == 3 and item["missing_source_url"] == 2


@pytest.mark.parametrize("value", [-1, 2 ** 53])
def test_unsafe_counts_rejected_instead_of_clamped(value):
    with pytest.raises(ValueError, match="ANNOTATION_QUALITY_COUNT_OUT_OF_RANGE"):
        quality_store._safe_count(value)


@pytest.mark.parametrize("empty_corpus", [False, True])
def test_empty_database_or_empty_corpus_does_not_seed(quality_db, monkeypatch, empty_corpus):
    db, _, *_ = quality_db
    if empty_corpus:
        monkeypatch.setattr(quality_store, "current_corpus", lambda: {})
        result = quality_store.annotation_quality(db)
    else:
        engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(engine)
        with Session(engine) as empty:
            result = quality_store.annotation_quality(empty)
            assert empty.scalars(select(ReadingDocument)).all() == []
        engine.dispose()
    _assert_contract(result)
    assert result["documents"] == []
    assert not any(result["totals"].values())


@pytest.mark.parametrize("blank", [None, "", " ", "\t\n\r\v\f", "\xa0\u3000\u2002\u2029"])
def test_effective_head_blank_fields_not_filled_from_seed(quality_db, blank):
    db, _, _, first, rows = quality_db
    head = db.get(AnnotationHead, rows[1].id)
    head.payload = {**head.payload, "source_url": blank, "citation": blank}
    db.commit()
    result = quality_store.annotation_quality(db)
    item = next(item for item in result["documents"] if item["id"] == first.id)
    assert item["missing_citation"] == 3 and item["missing_source_url"] == 2
    # Blank fields do not silently revoke signed status or assert validity.
    assert item["approved"] == 1


@pytest.mark.parametrize("mode,enabled,identity,expected,code", [
    ("local", False, None, 404, "ADMIN_DISABLED"),
    ("invite", False, None, 401, "AUTH_REQUIRED"),
    ("invite", False, "admin", 404, "ADMIN_DISABLED"),
    ("invite", True, "learner", 403, "ADMIN_REQUIRED"),
    ("invite", True, "admin", 200, None),
    ("local", True, None, 200, None),
])
def test_existing_access_gate_remains_fail_closed(quality_db, monkeypatch, mode, enabled, identity, expected, code):
    db, *_ = quality_db
    settings = SimpleNamespace(mode=mode, admin_enabled=enabled, allowed_origins=("http://testserver",), production=False)
    monkeypatch.setattr(access, "load_access_settings", lambda: settings)
    monkeypatch.setattr(access, "current_session", lambda *args: None if identity is None else (
        SimpleNamespace(id="synthetic-user", role=identity), SimpleNamespace()))
    previous = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = lambda: db
    try:
        client = TestClient(app, headers={"X-Wenyan-Training-Contract": "guided-v1"})  # No lifespan: never initialize the running DB.
        try:
            response = client.get("/api/v1/admin/knowledge/quality")
        finally:
            client.close()
        assert response.status_code == expected
        assert response.headers["Cache-Control"] == "no-store"
        if code:
            assert response.json() == {"error": {"code": code}}
        else:
            _assert_contract(response.json())
    finally:
        if previous is None:
            app.dependency_overrides.pop(get_db, None)
        else:
            app.dependency_overrides[get_db] = previous


def test_concurrent_commit_cannot_split_a_quality_response(monkeypatch):
    """Commit between SELECT execution and fetch; the whole result stays coherent."""
    output = Path(__file__).resolve().parents[2] / "output" / "test-runs"
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="annotation-quality-", dir=output) as temporary:
        engine = create_engine("sqlite:///" + (Path(temporary) / "synthetic.db").as_posix())
        with engine.begin() as connection:
            connection.exec_driver_sql("PRAGMA journal_mode=WAL")
        Base.metadata.create_all(engine)
        context = _context()
        monkeypatch.setattr(quality_store, "current_corpus", lambda: {"synthetic": context})
        with Session(engine) as writer:
            document = _document(writer, "synthetic", context)
            row = _annotation(writer, document)
            _head(writer, row, document, status="APPROVED", citation="synthetic")
            writer.commit()
            row_id = row.id
        committed = False

        def commit_during_read(connection, cursor, statement, *args):
            nonlocal committed
            if not committed and statement.lstrip().upper().startswith("SELECT"):
                committed = True
                with Session(engine) as writer:
                    writer.execute(update(AnnotationHead).where(AnnotationHead.annotation_id == row_id)
                        .values(payload={"status": "DRAFT", "citation": "", "source_url": ""}))
                    writer.commit()

        event.listen(engine, "after_cursor_execute", commit_during_read)
        with Session(engine) as reader:
            before = quality_store.annotation_quality(reader)
            _assert_contract(before)
            assert before["totals"]["approved"] == 1
            assert before["totals"]["missing_citation"] == 0
        with Session(engine) as reader:
            after = quality_store.annotation_quality(reader)
            _assert_contract(after)
            assert after["totals"]["approved"] == 0
            assert after["totals"]["missing_citation"] == 1
        assert committed
        engine.dispose()
