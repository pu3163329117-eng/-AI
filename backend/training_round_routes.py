"""Learner-owned six-question rounds; the existing command API remains intact."""
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

try:
    from backend.db.session import get_db
    from backend.db.training_round_models import TrainingRound
    from backend.db.training_rounds import create_round, latest_round, public_round, session_round, training_tiers
except ModuleNotFoundError:
    from db.session import get_db
    from db.training_round_models import TrainingRound
    from db.training_rounds import create_round, latest_round, public_round, session_round, training_tiers

router = APIRouter()
DbSession = Annotated[Session, Depends(get_db)]


class CreateRoundRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    training_tier: Literal["T1", "T2", "T3"] | None = None


@router.get("/api/v1/profiles/{profile_id}/training-tiers")
def get_training_tiers(profile_id: str, db: DbSession):
    return training_tiers(db, profile_id)


@router.post("/api/v1/profiles/{profile_id}/training-rounds", status_code=201)
def start_training_round(profile_id: str, body: CreateRoundRequest, db: DbSession,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None):
    # Preserve the old three-argument contract for legacy clients/test doubles.
    if body.training_tier is None:
        return create_round(db, profile_id, idempotency_key)
    return create_round(db, profile_id, idempotency_key, training_tier=body.training_tier)


@router.get("/api/v1/profiles/{profile_id}/training-rounds/current")
def get_current_training_round(profile_id: str, db: DbSession):
    record = latest_round(db, profile_id)
    return {"round": public_round(db, record) if record else None}


@router.get("/api/v1/training/rounds/{round_id}")
def get_training_round(round_id: str, db: DbSession):
    record = db.get(TrainingRound, round_id)
    if record is None:
        raise HTTPException(404, detail={"code": "ROUND_NOT_FOUND"})
    return {"round": public_round(db, record)}


@router.get("/api/v1/training/sessions/{session_id}/round")
def get_session_training_round(session_id: str, db: DbSession):
    record = session_round(db, session_id)
    return {"round": public_round(db, record) if record else None}
