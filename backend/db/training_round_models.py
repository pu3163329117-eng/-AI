"""Additive round records. Existing sessions, receipts and scores are unchanged."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import DateTime, ForeignKey, Integer, JSON, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .session import Base


class TrainingRound(Base):
    __tablename__ = "training_rounds"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    profile_id: Mapped[str] = mapped_column(ForeignKey("learner_profiles.id"), nullable=False, index=True)
    # A unique nullable slot serializes concurrent creation even across workers.
    # It is released only when a subsequent explicit create observes completion.
    active_profile_id: Mapped[str | None] = mapped_column(String(36), nullable=True, unique=True)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    selection_policy_version: Mapped[str] = mapped_column(String(64), nullable=False)
    articles: Mapped[list] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False,
        default=lambda: datetime.now(timezone.utc))


class TrainingRoundItem(Base):
    __tablename__ = "training_round_items"
    __table_args__ = (UniqueConstraint("round_id", "ordinal", name="uq_round_item_ordinal"),)
    round_id: Mapped[str] = mapped_column(ForeignKey("training_rounds.id"), primary_key=True)
    ordinal: Mapped[int] = mapped_column(Integer, primary_key=True)
    session_id: Mapped[str] = mapped_column(ForeignKey("training_sessions.id"), nullable=False, unique=True)


class TrainingRoundReceipt(Base):
    __tablename__ = "training_round_receipts"
    __table_args__ = (UniqueConstraint("profile_id", "idempotency_key", name="uq_round_create_receipt"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    profile_id: Mapped[str] = mapped_column(ForeignKey("learner_profiles.id"), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False)
    round_id: Mapped[str] = mapped_column(ForeignKey("training_rounds.id"), nullable=False)
