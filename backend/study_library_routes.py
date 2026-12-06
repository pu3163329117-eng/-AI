"""Student-owned bookmarks and notes; writes compare the caller's last seen version."""
from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

try:
    from backend.db.models import LearnerProfile, Lesson, ProfileStudyEntry
    from backend.db.session import get_db
except ModuleNotFoundError:
    from db.models import LearnerProfile, Lesson, ProfileStudyEntry
    from db.session import get_db


router = APIRouter(prefix="/api/v1/profiles/{profile_id}/study-library")
Db = Annotated[Session, Depends(get_db)]
Kind = Literal["bookmark", "note"]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20)]
LessonId = Annotated[str, StringConstraints(min_length=1, max_length=36)]
DeleteVersion = Annotated[int, Query(ge=1, le=2_147_483_646)]


class RenameProfile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: Name
    expected_display_name: str = Field(min_length=1, max_length=20)


class VersionedWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_version: int = Field(ge=0, le=2_147_483_646, strict=True)


class WriteNote(VersionedWrite):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]
    lesson_id: LessonId | None = None


def fail(code: str, status: int):
    raise HTTPException(status, detail={"code": code})


def profile_for(db: Session, profile_id: str) -> LearnerProfile:
    profile = db.get(LearnerProfile, profile_id, populate_existing=True)
    if profile is None:
        fail("PROFILE_NOT_FOUND", 404)
    return profile


def rename_profile(db: Session, profile_id: str, request: RenameProfile) -> LearnerProfile:
    changed = db.execute(update(LearnerProfile).where(
        LearnerProfile.id == profile_id, LearnerProfile.display_name == request.expected_display_name
    ).values(display_name=request.display_name))
    if changed.rowcount == 0:
        db.rollback()
        current = profile_for(db, profile_id)
        if current.display_name != request.display_name:
            fail("PROFILE_CHANGED", 409)
        return current
    db.commit()
    return profile_for(db, profile_id)


def read_library(db: Session, profile_id: str) -> dict:
    result = {"profile_id": profile_id, "bookmarks": [], "notes": [], "deleted_bookmarks": {}}
    items = db.scalars(select(ProfileStudyEntry).where(
        ProfileStudyEntry.profile_id == profile_id
    ).order_by(ProfileStudyEntry.updated_at.desc(), ProfileStudyEntry.item_id)
      .execution_options(populate_existing=True))
    for item in items:
        if item.deleted:
            if item.kind == "bookmark":
                result["deleted_bookmarks"][item.item_id] = item.version
            continue
        public = {"lesson_id": item.lesson_id, "title": item.title, "version": item.version}
        if item.kind == "bookmark":
            result["bookmarks"].append(public)
        else:
            result["notes"].append({**public, "id": item.item_id, "text": item.body})
    return result


def available_title(db: Session, school_stage: str, lesson_id: str | None) -> str | None:
    if lesson_id is None:
        return None
    lesson = db.get(Lesson, lesson_id)
    if lesson is None or lesson.status != "PUBLISHED" or lesson.school_stage != school_stage:
        fail("LESSON_NOT_FOUND", 404)
    return lesson.source or lesson.title


def save_item(db: Session, profile_id: str, kind: Kind, item_id: str, expected: int,
              *, lesson_id: str | None = None, text: str | None = None, delete: bool = False) -> dict:
    profile = profile_for(db, profile_id)
    identity = (profile_id, kind, item_id)
    current = db.get(ProfileStudyEntry, identity, populate_existing=True)

    def applied(item):
        # Recognize only the immediate retry, never a stale request after a later edit.
        return (item is not None and item.version == expected + 1 and item.deleted == delete
                and item.lesson_id == lesson_id and item.body == text)

    if applied(current):
        return read_library(db, profile_id)
    if (current.version if current else 0) != expected or (delete and (not current or current.deleted)):
        fail("LIBRARY_CHANGED", 409)

    # Retain the original published title when editing a saved note after withdrawal.
    if current and not current.deleted and current.lesson_id == lesson_id:
        title = current.title
    else:
        title = available_title(db, profile.school_stage, lesson_id)
    values = dict(body=text, lesson_id=lesson_id, title=title, version=expected + 1, deleted=delete)
    if current is None:
        db.add(ProfileStudyEntry(profile_id=profile_id, kind=kind, item_id=item_id, **values))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            raced = db.get(ProfileStudyEntry, identity)
            if raced is None:
                raise
            if not applied(raced):
                fail("LIBRARY_CHANGED", 409)
    else:
        changed = db.execute(update(ProfileStudyEntry).where(
            ProfileStudyEntry.profile_id == profile_id, ProfileStudyEntry.kind == kind,
            ProfileStudyEntry.item_id == item_id, ProfileStudyEntry.version == expected
        ).values(**values))
        if changed.rowcount == 1:
            db.commit()
        else:
            db.rollback()
            if not applied(db.get(ProfileStudyEntry, identity, populate_existing=True)):
                fail("LIBRARY_CHANGED", 409)
    return read_library(db, profile_id)


@router.get("")
def library(profile_id: str, db: Db):
    profile_for(db, profile_id)
    return read_library(db, profile_id)


@router.put("/bookmarks/{lesson_id}")
def save_bookmark(profile_id: str, lesson_id: LessonId, request: VersionedWrite, db: Db):
    return save_item(db, profile_id, "bookmark", lesson_id, request.expected_version, lesson_id=lesson_id)


@router.delete("/bookmarks/{lesson_id}")
def remove_bookmark(profile_id: str, lesson_id: LessonId, expected_version: DeleteVersion, db: Db):
    return save_item(db, profile_id, "bookmark", lesson_id, expected_version, delete=True)


@router.put("/notes/{note_id}")
def save_note(profile_id: str, note_id: UUID, request: WriteNote, db: Db):
    return save_item(db, profile_id, "note", str(note_id), request.expected_version,
                     lesson_id=request.lesson_id, text=request.text)


@router.delete("/notes/{note_id}")
def remove_note(profile_id: str, note_id: UUID, expected_version: DeleteVersion, db: Db):
    return save_item(db, profile_id, "note", str(note_id), expected_version, delete=True)
