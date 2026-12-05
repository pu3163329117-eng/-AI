"""Frozen-stage projections use fresh synthetic SQLite only, no web/live DB."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from backend.db.models import CommandReceipt, TrainingEvent, TrainingSession
from backend.db.session import Base
from backend.main import _mistakes_payload, _saved_evidence_count

CORE = {"stage": "CORE", "source": "合成核心篇", "passage": "学者从师学，师为讲解。", "variable": "从", "evidence": "为讲解"}
TRANSFER = {"stage": "TRANSFER", "source": "合成迁移篇", "passage": "择其善者而从之。", "variable": "从", "evidence": "择其善者"}
NOW = datetime(2026, 10, 18, 0, 0, tzinfo=timezone.utc)


@pytest.fixture
def db(tmp_path):
    engine = create_engine("sqlite:///" + (tmp_path / "synthetic-stage-projection.db").as_posix())
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        yield session
    engine.dispose()


def record(db, name, *, receipt=True):
    snapshot = {**deepcopy(TRANSFER), "lesson": {"id": "synthetic-lesson", "title": "合成同词课程"}, "transfer_content": deepcopy(TRANSFER)}
    row = TrainingSession(id=name, lesson_id="synthetic-lesson", state_version=8, snapshot=snapshot)
    db.add(row)
    db.flush()
    if receipt:
        db.add(CommandReceipt(session_id=name, idempotency_key="core-receipt", request_hash="synthetic", response={"session": deepcopy(CORE)}))
        db.flush()
    return row


def event(sid, sequence, stage, *, seconds=0, wrong=True):
    return TrainingEvent(session_id=sid, sequence_no=sequence, type="training.attempt_evaluated" if wrong else "training.answer_validated",
        payload={"label": "WRONG_CONTEXT" if wrong else "CORRECT_REASONING", "variable": "从", **({"stage": stage} if stage is not None else {})}, created_at=NOW + timedelta(seconds=seconds))


@pytest.mark.parametrize("wrong_stage", ["CORE", "TRANSFER"])
def test_wrong_stage_not_final_stage_selects_its_frozen_text(db, wrong_stage):
    row = record(db, "stage-case")
    rows = [event(row.id, 1, "CORE", wrong=wrong_stage == "CORE"), event(row.id, 3, "TRANSFER", seconds=1, wrong=wrong_stage == "TRANSFER")]
    result = _mistakes_payload(db, [row], rows)["mistakes"]
    expected = CORE if wrong_stage == "CORE" else TRANSFER
    assert len(result) == 1 and result[0]["wrong_attempts"] == 1
    assert (result[0]["source"], result[0]["passage"]) == (expected["source"], expected["passage"])
    assert expected["evidence"] in result[0]["review_hint"]


def test_both_stages_wrong_show_last_wrong_even_with_equal_sqlite_timestamps(db):
    row = record(db, "both-wrong")
    # Input order intentionally reversed: sequence, not incidental query order, wins.
    result = _mistakes_payload(db, [row], [event(row.id, 3, "TRANSFER"), event(row.id, 1, "CORE")])["mistakes"][0]
    assert result["wrong_attempts"] == 2 and result["passage"] == TRANSFER["passage"]


def test_multiple_sessions_count_all_wrongs_but_show_latest_actual_wrong(db):
    first, second = record(db, "old-session"), record(db, "new-session")
    rows = [event(first.id, 4, "TRANSFER", seconds=10), event(second.id, 1, "CORE", seconds=20), event(second.id, 5, "TRANSFER", seconds=30, wrong=False)]
    result = _mistakes_payload(db, [first, second], rows)["mistakes"][0]
    assert result["wrong_attempts"] == 2 and result["passage"] == CORE["passage"]
    assert result["latest_attempt_at"] == (NOW + timedelta(seconds=20)).isoformat()


def test_missing_frozen_core_and_unattributed_legacy_never_borrow_transfer(db):
    row = record(db, "lost-core", receipt=False)
    for stage in ("CORE", None):
        result = _mistakes_payload(db, [row], [event(row.id, 1, stage)])["mistakes"][0]
        assert result["source"] == "历史错答语境未完整保存"
        assert "未完整保存" in result["passage"] and "待核对" in result["review_hint"]
        assert TRANSFER["passage"] not in result["passage"]


def test_legacy_wrong_stage_can_be_inferred_from_real_ordered_transfer_event(db):
    row = record(db, "legacy-transition")
    transfer = TrainingEvent(session_id=row.id, sequence_no=2, type="training.transfer_started", payload={"source": TRANSFER["source"]}, created_at=NOW)
    result = _mistakes_payload(db, [row], [event(row.id, 1, None), transfer])["mistakes"][0]
    assert result["passage"] == CORE["passage"]


def graph(stage="CORE", **changes):
    return {"schema_version": 1, "stage": stage, "source": "合成证据篇", "text_version": "synthetic-v1", "reason": "理由不是语义审核", "evidence": {"paragraph_index": 0, "start": 0, "end": 2, "paragraph": "原文证据。", "token": "原文"}, **changes}


def saved(sid="s", stage="CORE", **changes):
    return SimpleNamespace(session_id=sid, type="training.reasoning_saved", payload=graph(stage, **changes))


def test_saved_evidence_counts_unique_anchors_not_reason_edits_or_read_clicks():
    records = [SimpleNamespace(id="s")]
    assert _saved_evidence_count(records, [saved(), saved(reason="修改理由不新增位置"), saved("s", "TRANSFER")]) == 2
    assert _saved_evidence_count(records, [SimpleNamespace(session_id="s", type="training.context_expanded", payload=graph())]) == 0
    assert _saved_evidence_count(records, [saved("foreign")]) == 0


@pytest.mark.parametrize("changes", [{"stage": "UNKNOWN"}, {"stage": []}, {"schema_version": True}, {"text_version": ""}, {"source": None}, {"evidence": {}}, {"evidence": {"paragraph_index": 0, "start": False, "end": 2, "paragraph": "原文", "token": "原文"}}, {"evidence": {"paragraph_index": 0, "start": 0, "end": 2, "paragraph": "原文", "token": "别文"}}])
def test_invalid_or_incomplete_saved_graphs_do_not_count(changes):
    assert _saved_evidence_count([SimpleNamespace(id="s")], [saved(**changes)]) == 0


def test_legacy_evidence_is_conservative_and_does_not_double_count_saved_anchor():
    records = [SimpleNamespace(id="s"), SimpleNamespace(id="old")]
    legacy = lambda sid, stage: SimpleNamespace(session_id=sid, type="training.evidence_selected", payload={"stage": stage})
    assert _saved_evidence_count(records, [legacy("old", "CORE"), legacy("old", "CORE")]) == 1
    assert _saved_evidence_count(records, [saved(), legacy("s", "CORE"), legacy("s", None)]) == 1
    assert _saved_evidence_count(records, [saved(), legacy("old", "CORE")]) == 2
    assert _saved_evidence_count(records, [legacy("old", None), legacy("old", "CORE")]) == 1
    assert _saved_evidence_count(records, [legacy("old", None), legacy("old", "CORE"), legacy("old", "TRANSFER")]) == 2
    assert _saved_evidence_count(records, [legacy("old", None), legacy("old", None)]) == 1
