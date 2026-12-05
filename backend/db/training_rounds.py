"""Atomic, owner-scoped round creation and read-only recovery.

Only public metadata leaves this module. Every private answer, evidence rule,
option order and source version stays frozen in the existing child sessions.
"""
from __future__ import annotations

from copy import deepcopy

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from .models import LearnerProfile, Lesson, TrainingSession
from .training_round_models import TrainingRound, TrainingRoundItem, TrainingRoundReceipt
try:
    from backend.domain.training_rounds import GROUP_COUNT, QUESTION_COUNT, ROUND_POLICY_VERSION, RoundCandidate, question_progress, select_candidates
    from backend.domain.training import initial_snapshot
    from backend.domain.reading_context import reading_context_for
    from backend.domain.training_tiers import candidates_for_tier, policy_tier, tier_catalog, tier_policy
except ModuleNotFoundError:
    from domain.training_rounds import GROUP_COUNT, QUESTION_COUNT, ROUND_POLICY_VERSION, RoundCandidate, question_progress, select_candidates
    from domain.training import initial_snapshot
    from domain.reading_context import reading_context_for
    from domain.training_tiers import candidates_for_tier, policy_tier, tier_catalog, tier_policy


def fail(code: str, status: int = 409):
    raise HTTPException(status, detail={"code": code})


def _items(db: Session, record: TrainingRound):
    rows = db.execute(select(TrainingRoundItem, TrainingSession)
        .join(TrainingSession, TrainingSession.id == TrainingRoundItem.session_id)
        .where(TrainingRoundItem.round_id == record.id)
        .order_by(TrainingRoundItem.ordinal)).all()
    if len(rows) != GROUP_COUNT or any(session.profile_id != record.profile_id for _, session in rows):
        fail("ROUND_RECORD_INCOMPLETE")
    return rows


def public_round(db: Session, record: TrainingRound) -> dict:
    rows = _items(db, record)
    completed_questions, current_question = question_progress([session.snapshot for _, session in rows])
    current_session = next((session.id for _, session in rows if not session.snapshot.get("completed")), None)
    return {"id": record.id, "profile_id": record.profile_id, "schema_version": record.schema_version,
        "selection_policy_version": record.selection_policy_version, "training_tier": policy_tier(record.selection_policy_version),
        "question_count": QUESTION_COUNT,
        "status": "COMPLETED" if current_session is None else "IN_PROGRESS",
        "completed_questions": completed_questions, "current_question": current_question,
        "current_session_id": current_session, "articles": deepcopy(record.articles),
        "sessions": [{"session_id": session.id, "ordinal": item.ordinal,
            "completed": bool(session.snapshot.get("completed"))} for item, session in rows]}


def latest_round(db: Session, profile_id: str):
    if db.get(LearnerProfile, profile_id) is None:
        fail("PROFILE_NOT_FOUND", 404)
    return db.scalar(select(TrainingRound).where(TrainingRound.profile_id == profile_id)
        .order_by(TrainingRound.created_at.desc(), TrainingRound.id.desc()).limit(1))


def session_round(db: Session, session_id: str):
    return db.scalar(select(TrainingRound).join(TrainingRoundItem, TrainingRoundItem.round_id == TrainingRound.id)
        .where(TrainingRoundItem.session_id == session_id))


def assert_round_session_current(db: Session, session_id: str) -> None:
    record = session_round(db, session_id)
    if record is None:
        return  # All old two-stage sessions remain fully compatible.
    for _, session in _items(db, record):
        if session.id == session_id:
            return
        if not session.snapshot.get("completed"):
            fail("ROUND_PREVIOUS_SESSION_INCOMPLETE")


def _eligible_candidates(db: Session, profile: LearnerProfile) -> list[RoundCandidate]:
    # Reuse publication validation and fingerprints instead of reimplementing
    # the editorial contract. Import lazily, as the legacy learning path does.
    try:
        from backend.main import _editorial_content_rows, _lesson_content, _lesson_snapshot_meta, _validate_editorial_content
        from backend.schemas import LessonContentRequest
        from backend.domain.corpus_registry import canonical_work_id
    except ModuleNotFoundError:
        from main import _editorial_content_rows, _lesson_content, _lesson_snapshot_meta, _validate_editorial_content
        from schemas import LessonContentRequest
        from domain.corpus_registry import canonical_work_id
    candidates = []
    lessons = db.scalars(select(Lesson).where(Lesson.status == "PUBLISHED",
        Lesson.school_stage == profile.school_stage).order_by(Lesson.level_order, Lesson.id)).all()
    for lesson in lessons:
        authored = _editorial_content_rows(db, lesson)
        if not {"CORE", "TRANSFER"} <= authored.keys():
            continue
        try:
            _validate_editorial_content(LessonContentRequest(CORE=authored["CORE"], TRANSFER=authored["TRANSFER"]))
            frozen = {stage: {**deepcopy(authored[stage]), "reading_context": reading_context_for(authored[stage])}
                for stage in ("CORE", "TRANSFER")}
            works = tuple(canonical_work_id(frozen[stage]["source"]) for stage in ("CORE", "TRANSFER"))
        except (ValueError, TypeError, KeyError, HTTPException):
            continue
        # This round promises articles, not poetry. Unknown sources and aliases
        # never become a second article just because their spelling differs.
        if any(not work for work in works) or len(set(works)) != 2 or any(
            frozen[stage]["source"] == "《山行》" for stage in ("CORE", "TRANSFER")):
            continue
        metadata = _lesson_snapshot_meta(db, lesson, frozen)
        # UNREVIEWED published practice remains explicitly trial content; no
        # teacher identity/approval or formal ability grading is fabricated.
        candidates.append(RoundCandidate(lesson.id, works, _lesson_content(db, lesson, frozen), metadata))
    return candidates


def _receipt(db: Session, profile_id: str, key: str):
    return db.scalar(select(TrainingRoundReceipt).where(TrainingRoundReceipt.profile_id == profile_id,
        TrainingRoundReceipt.idempotency_key == key))


def training_tiers(db: Session, profile_id: str) -> dict:
    profile = db.get(LearnerProfile, profile_id)
    if profile is None:
        fail("PROFILE_NOT_FOUND", 404)
    return tier_catalog(_eligible_candidates(db, profile))


def _same_requested_tier(record: TrainingRound | None, training_tier: str | None, code: str) -> None:
    if record is None:
        fail("ROUND_RECORD_INCOMPLETE")
    if policy_tier(record.selection_policy_version) != training_tier:
        fail(code)


def create_round(db: Session, profile_id: str, key: str | None, training_tier: str | None = None) -> dict:
    try:
        selection_policy = tier_policy(training_tier)
    except ValueError as error:
        fail(str(error), 422)
    if not isinstance(key, str) or not 1 <= len(key) <= 128 or any(ord(char) < 33 or ord(char) > 126 for char in key):
        fail("IDEMPOTENCY_KEY_REQUIRED", 400)
    profile = db.get(LearnerProfile, profile_id)
    if profile is None:
        fail("PROFILE_NOT_FOUND", 404)
    previous = _receipt(db, profile_id, key)
    if previous:
        record = db.get(TrainingRound, previous.round_id)
        _same_requested_tier(record, training_tier, "ROUND_IDEMPOTENCY_CONFLICT")
        return {"round": public_round(db, record)}
    try:
        active = db.scalar(select(TrainingRound).where(TrainingRound.active_profile_id == profile_id))
        if active and public_round(db, active)["status"] == "COMPLETED":
            active.active_profile_id = None
            db.flush()
            active = None
        if active:
            _same_requested_tier(active, training_tier, "ROUND_OTHER_TIER_ACTIVE")
        if active is None:
            try:
                pool = _eligible_candidates(db, profile)
                selected = select_candidates(candidates_for_tier(pool, training_tier) if training_tier else pool)
            except ValueError as error:
                fail(str(error))
            active = TrainingRound(profile_id=profile_id, active_profile_id=profile_id,
                selection_policy_version=selection_policy, articles=[])
            db.add(active)
            db.flush()  # Unique active slot is acquired before creating children.
            articles = []
            for index, candidate in enumerate(selected, start=1):
                snapshot = initial_snapshot(candidate.content, candidate.metadata)
                snapshot["profile_id"] = profile_id
                if training_tier:
                    snapshot["training_tier"] = training_tier
                child = TrainingSession(profile_id=profile_id, lesson_id=candidate.lesson_id,
                    state_version=snapshot["state_version"], snapshot=snapshot)
                db.add(child)
                db.flush()
                db.add(TrainingRoundItem(round_id=active.id, ordinal=index, session_id=child.id))
                for stage_index, content in enumerate((candidate.content, candidate.content["transfer"])):
                    articles.append({"source": content["source"], "canonical_work_id": candidate.works[stage_index]})
            if len({article["canonical_work_id"] for article in articles}) != QUESTION_COUNT:
                fail("ROUND_MATERIAL_INSUFFICIENT")
            active.articles = articles
        db.add(TrainingRoundReceipt(profile_id=profile_id, idempotency_key=key, round_id=active.id))
        db.flush()
        result = {"round": public_round(db, active)}
        db.commit()
        return result
    except IntegrityError:
        # The unique active slot/receipt also covers different concurrent keys.
        # Roll back *all* child sessions before recovering the winning round.
        db.rollback()
        previous = _receipt(db, profile_id, key)
        if previous:
            record = db.get(TrainingRound, previous.round_id)
            _same_requested_tier(record, training_tier, "ROUND_IDEMPOTENCY_CONFLICT")
            return {"round": public_round(db, record)}
        active = db.scalar(select(TrainingRound).where(TrainingRound.active_profile_id == profile_id))
        if active is None:
            fail("ROUND_CREATION_CONFLICT")
        _same_requested_tier(active, training_tier, "ROUND_OTHER_TIER_ACTIVE")
        db.add(TrainingRoundReceipt(profile_id=profile_id, idempotency_key=key, round_id=active.id))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            previous = _receipt(db, profile_id, key)
            if previous is None or previous.round_id != active.id:
                fail("ROUND_CREATION_CONFLICT")
            _same_requested_tier(db.get(TrainingRound, previous.round_id), training_tier, "ROUND_IDEMPOTENCY_CONFLICT")
        return {"round": public_round(db, active)}
    except HTTPException:
        db.rollback()
        raise
    except OperationalError as error:
        db.rollback()
        raise HTTPException(503, detail={"code": "ROUND_WRITE_UNAVAILABLE"}) from error
    except Exception:
        # No partial group/session set may survive an unexpected freeze error.
        db.rollback()
        raise
