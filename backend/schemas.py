from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


CommandType = Literal[
    "SAVE_REASONING", "SELECT_EVIDENCE", "DEFER_VARIABLE", "REVISIT_VARIABLE", "REQUEST_MORE_CONTEXT", "RECORD_ASSISTANCE", "REQUEST_HINT", "SUBMIT_ATTEMPT", "CONTINUE_TO_TRANSFER", "COMPLETE_SESSION"
]
SchoolStage = Literal["JUNIOR", "SENIOR"]


class CreateProfileRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: str = Field(min_length=1, max_length=20)
    school_stage: SchoolStage


class CreateSessionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    profile_id: str = Field(min_length=1, max_length=36)
    lesson_id: str | None = Field(default=None, min_length=1, max_length=36)
    entry: Literal["FIRST_READING"] | None = None


class LessonContentRequest(BaseModel):
    """Editorial payload for one complete learner-facing lesson."""

    model_config = ConfigDict(extra="forbid")
    CORE: dict[str, Any]
    TRANSFER: dict[str, Any]


class CreateAdminLessonRequest(BaseModel):
    """A new lesson always begins as a draft; publishing is an explicit action."""

    model_config = ConfigDict(extra="forbid")
    # A human editor should not have to invent an ASCII identifier for a
    # Chinese lesson title. When omitted, the service generates a draft slug.
    slug: str | None = Field(default=None, min_length=1, max_length=80, pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
    school_stage: SchoolStage
    title: str = Field(min_length=1, max_length=120)
    source: str = Field(min_length=1, max_length=120)
    difficulty: str = Field(min_length=1, max_length=30)
    estimated_minutes: int = Field(ge=1, le=180)
    summary: str = Field(min_length=1, max_length=300)
    level_order: int = Field(default=100, ge=1, le=10000)
    textbook_tags: list[str] = Field(min_length=1, max_length=12)
    theme: str = Field(min_length=1, max_length=120)
    accumulation_points: list[str] = Field(min_length=1, max_length=20)
    reasoning_points: list[str] = Field(min_length=1, max_length=20)
    reasoning_level: str = Field(min_length=1, max_length=80)
    content: LessonContentRequest | None = None


class UpdateAdminLessonRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_content_version: str | None = Field(default=None, pattern=r"^[0-9a-f]{12}$")
    slug: str | None = Field(default=None, min_length=1, max_length=80, pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
    school_stage: SchoolStage | None = None
    title: str | None = Field(default=None, min_length=1, max_length=120)
    source: str | None = Field(default=None, min_length=1, max_length=120)
    difficulty: str | None = Field(default=None, min_length=1, max_length=30)
    estimated_minutes: int | None = Field(default=None, ge=1, le=180)
    summary: str | None = Field(default=None, min_length=1, max_length=300)
    level_order: int | None = Field(default=None, ge=1, le=10000)
    textbook_tags: list[str] | None = Field(default=None, min_length=1, max_length=12)
    theme: str | None = Field(default=None, min_length=1, max_length=120)
    accumulation_points: list[str] | None = Field(default=None, min_length=1, max_length=20)
    reasoning_points: list[str] | None = Field(default=None, min_length=1, max_length=20)
    reasoning_level: str | None = Field(default=None, min_length=1, max_length=80)
    content: LessonContentRequest | None = None


class ContentVersionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_content_version: str = Field(pattern=r"^[0-9a-f]{12}$")


class ReviewAdminLessonRequest(ContentVersionRequest):
    """Local editorial attribution, not an authenticated user identity."""

    model_config = ConfigDict(extra="forbid")
    reviewer: str = Field(min_length=1, max_length=80)
    note: str = Field(default="", max_length=2000)

    @field_validator("reviewer")
    @classmethod
    def trim_reviewer(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("reviewer must not be blank")
        return value


class CommandRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: CommandType
    expected_state_version: int = Field(ge=1)
    payload: dict[str, Any] = Field(default_factory=dict)


class AnnotationReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_version: int = Field(strict=True, ge=0)
    actor: str = Field(min_length=1, max_length=80)
    note: str = Field(min_length=1, max_length=2000)

    @field_validator("actor", "note")
    @classmethod
    def not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("must not be blank")
        return value.strip()


class AnnotationEditRequest(AnnotationReviewRequest):
    meaning: str = Field(min_length=1, max_length=2000)
    part_of_speech: str = Field(min_length=1, max_length=80)
    variability: Literal["CONTEXTUAL", "STABLE"]
    reasoning: str = Field(min_length=1, max_length=4000)
    source_url: str = Field(max_length=2000)
    citation: str = Field(max_length=2000)

    @field_validator("meaning", "part_of_speech", "reasoning")
    @classmethod
    def trim_content(cls, value: str) -> str:
        return AnnotationReviewRequest.not_blank(value)

    @field_validator("source_url")
    @classmethod
    def public_source(cls, value: str) -> str:
        from urllib.parse import urlparse
        value = value.strip()
        if value:
            parsed = urlparse(value)
            if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
                raise ValueError("source must be an HTTP(S) URL without credentials")
        return value
