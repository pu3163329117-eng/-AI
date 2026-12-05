"""Read-only calendar and learning projections from confirmed training events."""
from collections import defaultdict
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from .training_round_models import TrainingRound, TrainingRoundItem


CN = timezone(timedelta(hours=8))
TYPES = {"training.attempt_evaluated", "training.answer_validated", "training.transfer_validated"}
VALIDATED = {"training.answer_validated", "training.transfer_validated"}


def utc(value):
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def study_events(records, events, today):
    by_id = {record.id: record for record in records}
    transitions = {e.session_id: e.sequence_no for e in events if e.type == "training.transfer_started"}
    questions, confirmed, meanings, days = {}, set(), set(), set()
    wrong, right = defaultdict(list), defaultdict(list)
    week_start = today - timedelta(days=today.weekday() + 49)
    weeks = [dict(start=(week_start + timedelta(weeks=i)).isoformat(), completed=0) for i in range(8)]
    ordered = sorted((e for e in events if e.type in TYPES and e.created_at and isinstance(e.payload, dict)),
                     key=lambda e: (utc(e.created_at), e.session_id, e.sequence_no))
    for event in ordered:
        record = by_id.get(event.session_id)
        if record is None:
            continue
        stage = event.payload.get("stage")
        if stage not in {"CORE", "TRANSFER"}:
            if event.type in VALIDATED:
                stage = "CORE" if event.type == "training.answer_validated" else "TRANSFER"
            elif record.id in transitions:
                stage = "TRANSFER" if event.sequence_no > transitions[record.id] else "CORE"
            elif record.snapshot.get("stage") == "CORE":
                stage = "CORE"
            else:
                continue  # Older events without a trustworthy question identity.
        validated = event.type in VALIDATED
        label = event.payload.get("label")
        if not validated and label not in {"WRONG_CONTEXT", "CORRECT_BUT_GUESSING"}:
            continue
        when = utc(event.created_at)
        day = when.astimezone(CN).date()
        key = (record.id, stage)
        days.add(day)
        questions.setdefault(key, validated or label == "CORRECT_BUT_GUESSING")
        if validated and key not in confirmed:
            confirmed.add(key)
            if week_start <= day <= today:
                weeks[(day - week_start).days // 7]["completed"] += 1
        variable = event.payload.get("variable")
        if not record.lesson_id or not isinstance(variable, str) or not variable.strip():
            continue
        version = (record.snapshot.get("lesson") or {}).get("content_version")
        # Missing frozen versions can be shown for review but never silently
        # matched to a confirmed answer from another version or another session.
        identity = (record.lesson_id, version or record.id, stage, variable)
        if validated:
            meanings.add((record.lesson_id, stage, variable))
            right[identity].append(event)
        elif label == "WRONG_CONTEXT":
            wrong[identity].append(event)

    due = {}
    for identity, attempts in wrong.items():
        last = attempts[-1]
        when = utc(last.created_at)
        due_on = when.astimezone(CN).date() + timedelta(days=1)
        if due_on > today or any(e.session_id != last.session_id and utc(e.created_at) > when
                                 for e in right[identity]):
            continue
        due[(last.session_id, last.sequence_no)] = dict(
            dueOn=due_on.isoformat(), sessionId=last.session_id, wrong_attempts=len(attempts))
    return due, dict(learningDays=len(days), confirmedQuestions=len(confirmed), confirmedMeanings=len(meanings),
                     firstCorrect=sum(questions.values()), firstAnswered=len(questions), weeks=weeks)


def dashboard_history(db, profile_id, records, events, serialize):
    def entry(record):
        row = serialize(record)
        number = 2 if row["stage"] == "TRANSFER" else 1
        state = record.snapshot.get("state")
        if row["completed"]:
            step = "本组已完成"
        elif record.snapshot.get("summary_ready"):
            step = "依据已确认，待完成本组"
        elif record.snapshot.get("transfer_ready") and row["stage"] == "CORE":
            step = "依据已确认，待进第二题"
        elif state in {"AWAITING_REASONING", "AWAITING_TRANSFER_REASONING"}:
            step = "待选原文依据"
        elif state in {"AWAITING_INITIAL_ATTEMPT", "AWAITING_TRANSFER_ATTEMPT"}:
            step = "待选词义"
        else:
            step = "继续上次练习"
        return {**row, "progressLabel": step if row["completed"] else f"第 {number} 题 · {step}"}

    round_ids = set(db.scalars(select(TrainingRoundItem.session_id).join(
        TrainingRound, TrainingRoundItem.round_id == TrainingRound.id).where(TrainingRound.profile_id == profile_id)))
    practiced = {e.session_id for e in events}
    earliest = datetime.min.replace(tzinfo=timezone.utc)
    ordered = sorted(records, key=lambda r: (utc(r.updated_at) if r.updated_at else earliest, r.id), reverse=True)
    unfinished = [r for r in ordered if r.id not in round_ids and r.snapshot.get("completed") is False]
    # A round preallocates later children; only actual activity makes one history.
    recent = [r for r in ordered if r.id not in round_ids or r.id in practiced or r.snapshot.get("completed")]
    return dict(unfinishedCount=len(unfinished), unfinished=entry(unfinished[0]) if unfinished else None,
                recent=[entry(r) for r in recent[:5]])
