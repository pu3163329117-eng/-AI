"""Read back confirmed questions without returning the current unanswered exercise."""
from datetime import datetime, timedelta

from sqlalchemy import select

from .knowledge import current_corpus, document_id
from .models import CommandReceipt, KnowledgeOccurrence, ReadingDocument, TrainingEvent, TrainingSession
from .profile_dashboard import CN, VALIDATED, study_events


def _frozen_stage(db, record, stage):
    if record.snapshot.get("stage") == stage:
        return record.snapshot
    receipt = db.scalar(select(CommandReceipt.response).where(
        CommandReceipt.session_id == record.id,
        CommandReceipt.response["session"]["stage"].as_string() == stage,
    ).order_by(CommandReceipt.created_at, CommandReceipt.id).limit(1))
    return (receipt or {}).get("session", {})


def _other_sources(db, variable, source, public_ids):
    return list(db.scalars(select(ReadingDocument.source).join(KnowledgeOccurrence).where(
        ReadingDocument.id.in_(public_ids), ReadingDocument.source != source,
        KnowledgeOccurrence.surface == variable,
    ).distinct().order_by(ReadingDocument.source).limit(4)))


def question_review_for(db, record):
    proof = db.scalars(select(TrainingEvent).where(
        TrainingEvent.session_id == record.id, TrainingEvent.type.in_(VALIDATED),
    ).order_by(TrainingEvent.sequence_no)).all()
    if not proof:
        return []

    # Candidate review dates reuse the dashboard's calendar, including tomorrow's
    # newly assigned items. Errors and later independent confirmations are scoped
    # to the student's matching lesson and frozen content version by study_events.
    lesson_records = db.scalars(select(TrainingSession).where(
        TrainingSession.profile_id == record.profile_id, TrainingSession.lesson_id == record.lesson_id,
    )).all()
    events = db.scalars(select(TrainingEvent).where(
        TrainingEvent.session_id.in_([row.id for row in lesson_records]),
        TrainingEvent.type.in_(VALIDATED | {"training.attempt_evaluated", "training.transfer_started"}),
    )).all()
    due, _ = study_events(lesson_records, events, datetime.now(CN).date() + timedelta(days=1))
    first_transfer = min((e.sequence_no for e in events if e.session_id == record.id and
                          e.type == "training.transfer_started"), default=None)
    due_for = {}
    for event in events:
        pending = due.get((event.session_id, event.sequence_no))
        if pending and event.session_id == record.id:
            stage = event.payload.get("stage") or (
                "TRANSFER" if first_transfer is not None and event.sequence_no > first_transfer else "CORE")
            due_for[(stage, event.payload.get("variable"))] = pending["dueOn"]

    public_ids = [document_id(name, ctx) for name, ctx in current_corpus().items()]
    by_stage = {}
    for event in proof:
        stage = "CORE" if event.type == "training.answer_validated" else "TRANSFER"
        if stage in by_stage:
            continue
        frozen = _frozen_stage(db, record, stage)
        variable = (event.payload or {}).get("variable")
        if not variable or variable != frozen.get("variable"):
            continue
        source = frozen.get("source")
        if not source:
            continue
        trace = (record.snapshot.get("learning_trace") or {}).get("stages", {}).get(stage, {})
        first = (trace.get("first_attempt") or {}).get("correct")
        by_stage[stage] = {
            "stage": stage, "source": source, "variable": variable,
            "first_correct": first if isinstance(first, bool) else None,
            "evidence": frozen.get("evidence") or None, "due_on": due_for.get((stage, variable)),
            "other_sources": _other_sources(db, variable, source, public_ids),
        }
    return list(by_stage.values())
