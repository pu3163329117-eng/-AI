"""Synthetic-only regression for six distinct texts and durable round recovery."""
from copy import deepcopy
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import backend.access as access
import backend.db.training_rounds as rounds
from backend.auth.models import AuthSession, AuthUser, ProfileOwner
from backend.db.models import AnnotationHead, AnnotationRevision, KnowledgeOccurrence, LearnerProfile, ReadingDocument, TrainingSession
from backend.db.session import Base, get_db
from backend.db.training_round_models import TrainingRound, TrainingRoundItem, TrainingRoundReceipt
from backend.domain.training import DEFAULT_LESSON_CONTENT
from backend.domain.training_rounds import RoundCandidate, question_progress, select_candidates
from backend.main import app

ORIGINAL_ELIGIBLE = rounds._eligible_candidates


class OrderedRandom:
    def sample(self, population, k):
        return list(population)[:k]


def candidate(label, first, second):
    content = deepcopy(DEFAULT_LESSON_CONTENT)
    content["source"] = f"《合成{first}》"
    content["transfer"]["source"] = f"《合成{second}》"
    return RoundCandidate(label, (first, second), content, {"id": label, "review_status": "UNREVIEWED"})


@pytest.fixture
def api(monkeypatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    db = factory()
    for identifier, owner in (("profile-a", "user-a"), ("profile-b", "user-b")):
        db.add(LearnerProfile(id=identifier, display_name="Synthetic", school_stage="SENIOR"))
        db.add(ProfileOwner(profile_id=identifier, user_id=owner))
    db.commit()
    identity = SimpleNamespace(id="user-a", role="learner")
    settings = SimpleNamespace(mode="invite", production=False, admin_enabled=False,
        allowed_origins=("http://testserver",))
    monkeypatch.setattr(access, "load_access_settings", lambda: settings)
    monkeypatch.setattr(access, "current_session", lambda *_: (identity, SimpleNamespace()) if identity.id else None)
    def csrf(request, *_):
        if request.headers.get("X-CSRF-Token") != "synthetic":
            raise HTTPException(403, {"code": "CSRF_REJECTED"})
    monkeypatch.setattr(access, "require_csrf", csrf)
    pool = [candidate("one", "a", "b"), candidate("two", "c", "d"), candidate("three", "e", "f")]
    monkeypatch.setattr(rounds, "_eligible_candidates", lambda *_: pool)
    previous = app.dependency_overrides.get(get_db)
    def override():
        yield db
    app.dependency_overrides[get_db] = override
    client = TestClient(app, headers={"X-Wenyan-Training-Contract":"guided-v1", "Origin": "http://testserver", "X-CSRF-Token": "synthetic"})
    yield client, db, identity, pool, factory
    if previous is None:
        app.dependency_overrides.pop(get_db, None)
    else:
        app.dependency_overrides[get_db] = previous
    db.close()
    engine.dispose()


def create(client, key="round-create-1", profile="profile-a", **kwargs):
    return client.post(f"/api/v1/profiles/{profile}/training-rounds", json={},
        headers={"Idempotency-Key": key}, **kwargs)


def count(db, model):
    return db.scalar(select(func.count()).select_from(model))


def test_selection_backtracks_instead_of_greedy_dead_end():
    candidates = [candidate("trap", "a", "b"), candidate("one", "a", "c"),
        candidate("two", "b", "d"), candidate("three", "e", "f")]
    chosen = select_candidates(candidates, OrderedRandom())
    assert [row.lesson_id for row in chosen] == ["one", "two", "three"]
    assert len({work for row in chosen for work in row.works}) == 6


@pytest.mark.parametrize("pool", [[], [candidate("same", "a", "a")],
    [candidate("one", "a", "b"), candidate("two", "c", "d"), candidate("alias", "a", "e")]])
def test_insufficient_or_repeated_works_are_not_padded(pool):
    with pytest.raises(ValueError, match="ROUND_MATERIAL_INSUFFICIENT"):
        select_candidates(pool, OrderedRandom())


def test_create_freezes_six_works_and_hides_answers(api):
    client, db, *_ = api
    response = create(client)
    assert response.status_code == 201
    result = response.json()["round"]
    assert result["question_count"] == 6
    assert result["current_question"] == 1
    assert result["completed_questions"] == 0
    assert len(result["sessions"]) == 3
    assert len({article["canonical_work_id"] for article in result["articles"]}) == 6
    assert not {"correct_answer", "evidence", "transfer_content", "frozen_manifest"} & set(response.text.split('"'))
    assert count(db, TrainingRound) == 1 and count(db, TrainingSession) == 3
    assert count(db, TrainingRoundItem) == 3 and count(db, TrainingRoundReceipt) == 1
    stored = [deepcopy(db.get(TrainingSession, row["session_id"]).snapshot) for row in result["sessions"]]
    api[3][0].content["choices"].append("Later editorial change")
    replay = create(client).json()["round"]
    assert replay == result
    assert [db.get(TrainingSession, row["session_id"]).snapshot for row in result["sessions"]] == stored


def test_different_key_reuses_active_round_and_replays_after_completion(api):
    client, db, *_ = api
    original = create(client).json()["round"]
    assert create(client, "second-key").json()["round"]["id"] == original["id"]
    for item in original["sessions"]:
        session = db.get(TrainingSession, item["session_id"])
        session.snapshot = {**session.snapshot, "completed": True, "stage": "TRANSFER"}
    db.commit()
    next_round = create(client, "third-key").json()["round"]
    assert next_round["id"] != original["id"]
    assert create(client, "second-key").json()["round"]["id"] == original["id"]
    assert count(db, TrainingSession) == 6
    assert db.get(LearnerProfile, "profile-a").total_points == 0


def test_current_and_session_link_recover_after_new_db_session(api):
    client, db, _, _, factory = api
    original = create(client).json()["round"]
    first = db.get(TrainingSession, original["current_session_id"])
    first.snapshot = {**first.snapshot, "stage": "TRANSFER", "transfer_ready": False}
    db.commit()
    with factory() as restored:
        record = rounds.latest_round(restored, "profile-a")
        assert rounds.public_round(restored, record)["current_question"] == 2
    linked = client.get(f"/api/v1/training/sessions/{first.id}/round").json()["round"]
    assert linked["id"] == original["id"]
    assert linked["current_question"] == 2
    assert client.get("/api/v1/profiles/profile-a/training-rounds/current").json()["round"] == linked


def test_foreign_profile_round_and_child_reads_are_rejected(api):
    client, _, identity, *_ = api
    result = create(client).json()["round"]
    identity.id = "user-b"
    paths = [f"/api/v1/training/rounds/{result['id']}",
        f"/api/v1/training/sessions/{result['current_session_id']}/round",
        "/api/v1/profiles/profile-a/training-rounds/current"]
    for path in paths:
        response = client.get(path)
        assert response.status_code == 404
        assert response.json() == {"error": {"code": "RESOURCE_NOT_FOUND"}}
    assert create(client, profile="profile-a").status_code == 404
    identity.id = None
    assert client.get(paths[0]).status_code == 401
    assert create(client).status_code == 401


def test_csrf_body_validation_and_missing_key_create_nothing(api):
    client, db, *_ = api
    path = "/api/v1/profiles/profile-a/training-rounds"
    assert client.post(path, json={}, headers={"X-CSRF-Token": ""}).status_code == 403
    assert client.post(path, json={}).status_code == 400
    assert client.post(path, json={"profile_id": "profile-b"}, headers={"Idempotency-Key": "key"}).status_code == 422
    assert count(db, TrainingRound) == count(db, TrainingSession) == 0


def test_unknown_lesson_pool_returns_clear_no_write(api):
    api[3].clear()
    result = create(api[0])
    assert result.status_code == 409
    assert result.json() == {"error": {"code": "ROUND_MATERIAL_INSUFFICIENT"}}
    assert count(api[1], TrainingSession) == count(api[1], TrainingRound) == 0


def test_unexpected_freeze_error_rolls_back_all_children(api, monkeypatch):
    _, db, *_ = api
    real = rounds.initial_snapshot
    calls = []
    def interrupted(*args, **kwargs):
        calls.append(True)
        if len(calls) == 2:
            raise RuntimeError("synthetic freeze fault")
        return real(*args, **kwargs)
    monkeypatch.setattr(rounds, "initial_snapshot", interrupted)
    with pytest.raises(RuntimeError, match="synthetic freeze fault"):
        rounds.create_round(db, "profile-a", "fault")
    assert count(db, TrainingSession) == count(db, TrainingRound) == count(db, TrainingRoundItem) == 0


def test_commands_cannot_skip_to_future_group_but_old_sessions_work(api):
    client, db, *_ = api
    result = create(client).json()["round"]
    future = result["sessions"][1]["session_id"]
    response = client.post(f"/api/v1/training/sessions/{future}/commands",
        headers={"Idempotency-Key": "future-click"}, json={"type": "DEFER_VARIABLE", "expected_state_version": 1, "payload": {}})
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "ROUND_PREVIOUS_SESSION_INCOMPLETE"
    old = TrainingSession(id="old-two-stage", profile_id="profile-a", state_version=1,
        snapshot={"stage": "CORE", "state": "AWAITING_INITIAL_ATTEMPT", "state_version": 1})
    db.add(old)
    db.commit()
    assert client.get("/api/v1/training/sessions/old-two-stage/round").json() == {"round": None}
    rounds.assert_round_session_current(db, old.id)


def test_progress_is_from_validation_not_attempts():
    initial = {"stage": "CORE", "completed": False, "transfer_ready": False, "hint_level": 4}
    assert question_progress([initial, initial, initial]) == (0, 1)
    core_validated = {**initial, "transfer_ready": True}
    assert question_progress([core_validated, initial, initial]) == (1, 1)
    transfer = {"stage": "TRANSFER", "completed": False}
    assert question_progress([transfer, initial, initial]) == (1, 2)
    completed = {"stage": "TRANSFER", "completed": True}
    assert question_progress([completed, transfer, initial]) == (3, 4)
    assert question_progress([completed, completed, completed]) == (6, None)


def test_complete_six_questions_through_real_command_api_once(api):
    client, db, *_ = api
    round_data = create(client).json()["round"]
    assert client.get("/api/v1/profiles/profile-b/training-rounds/current").status_code == 404
    last_complete = None
    for ordinal, item in enumerate(round_data["sessions"]):
        session_id = item["session_id"]
        for stage in ("CORE", "TRANSFER"):
            snapshot = db.get(TrainingSession, session_id).snapshot
            assert snapshot["stage"] == stage
            def command(action, payload, key):
                current = db.get(TrainingSession, session_id).snapshot
                result = client.post(f"/api/v1/training/sessions/{session_id}/commands",
                    headers={"Idempotency-Key": key}, json={"type": action,
                        "expected_state_version": current["state_version"], "payload": payload})
                assert result.status_code == 200, result.text
                return result
            prefix = f"{ordinal}-{stage}"
            command("SELECT_EVIDENCE", {}, prefix + "-evidence")
            command("SUBMIT_ATTEMPT", {"answer": snapshot["correct_answer"]}, prefix + "-answer")
            if stage == "CORE":
                command("CONTINUE_TO_TRANSFER", {}, prefix + "-next")
            else:
                current = db.get(TrainingSession, session_id).snapshot
                body = {"type": "COMPLETE_SESSION", "expected_state_version": current["state_version"], "payload": {}}
                last_complete = (session_id, body, prefix + "-complete")
                command("COMPLETE_SESSION", {}, last_complete[2])
        progress = client.get(f"/api/v1/training/rounds/{round_data['id']}").json()["round"]
        assert progress["completed_questions"] == (ordinal + 1) * 2
        assert progress["current_question"] == ((ordinal + 1) * 2 + 1 if ordinal < 2 else None)
    assert progress["status"] == "COMPLETED"
    profile = db.get(LearnerProfile, "profile-a")
    assert (profile.total_points, profile.completed_levels) == (60, 3)
    session_id, body, key = last_complete
    replay = client.post(f"/api/v1/training/sessions/{session_id}/commands",
        headers={"Idempotency-Key": key}, json=body)
    assert replay.status_code == 200
    assert (profile.total_points, profile.completed_levels) == (60, 3)
    assert create(client).json()["round"]["id"] == round_data["id"]


def test_legacy_two_stage_command_and_points_are_unchanged(api):
    client, db, *_ = api
    snapshot = rounds.initial_snapshot(deepcopy(DEFAULT_LESSON_CONTENT))
    snapshot["profile_id"] = "profile-a"
    db.add(TrainingSession(id="legacy-command", profile_id="profile-a", state_version=1, snapshot=snapshot))
    db.commit()
    response = client.post("/api/v1/training/sessions/legacy-command/commands",
        headers={"Idempotency-Key": "legacy-defer"}, json={"type": "DEFER_VARIABLE", "expected_state_version": 1, "payload": {}})
    assert response.status_code == 200
    assert response.json()["session"]["deferred"] is True
    assert response.json()["session"]["state_version"] == 2
    assert count(db, TrainingRound) == 0


def test_real_public_seed_senior_round_has_six_distinct_works(api, monkeypatch):
    from backend.db.seed import seed_lessons
    client, db, *_ = api
    seed_lessons(db)
    db.commit()
    monkeypatch.setattr(rounds, "_eligible_candidates", ORIGINAL_ELIGIBLE)
    candidates = ORIGINAL_ELIGIBLE(db, db.get(LearnerProfile, "profile-a"))
    assert candidates
    assert all(candidate.metadata["review_status"] == "UNREVIEWED" for candidate in candidates)
    response = create(client)
    assert response.status_code == 201, response.text
    result = response.json()["round"]
    assert len({row["canonical_work_id"] for row in result["articles"]}) == 6
    assert all(row["source"] != "《山行》" for row in result["articles"])


def test_junior_does_not_fill_missing_prose_with_poetry_or_drafts(api, monkeypatch):
    from backend.db.seed import seed_lessons
    client, db, *_ = api
    seed_lessons(db)
    db.get(LearnerProfile, "profile-a").school_stage = "JUNIOR"
    db.commit()
    monkeypatch.setattr(rounds, "_eligible_candidates", ORIGINAL_ELIGIBLE)
    candidates = ORIGINAL_ELIGIBLE(db, db.get(LearnerProfile, "profile-a"))
    assert all("《山行》" not in (row.content["source"], row.content["transfer"]["source"]) for row in candidates)
    response = create(client)
    assert response.status_code == 409
    assert response.json() == {"error": {"code": "ROUND_MATERIAL_INSUFFICIENT"}}
    assert count(db, TrainingRound) == count(db, TrainingSession) == 0


@pytest.mark.parametrize("same_key", [False, True])
def test_concurrent_creation_is_atomic_for_same_or_different_keys(api, tmp_path, same_key):
    # New synthetic F-drive file and two independent connections; unlike a
    # shared in-memory connection, this exercises the database unique boundary.
    engine = create_engine("sqlite:///" + (tmp_path / "round-race.db").as_posix(),
        connect_args={"check_same_thread": False, "timeout": 10})
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    with factory() as db:
        db.add(LearnerProfile(id="race-profile", display_name="Synthetic race", school_stage="SENIOR"))
        db.commit()
    keys = ["same-key", "same-key" if same_key else "other-key"]
    def start(key):
        with factory() as db:
            try:
                return rounds.create_round(db, "race-profile", key)
            except HTTPException as exc:
                assert exc.status_code == 503 and exc.detail["code"] == "ROUND_WRITE_UNAVAILABLE"
                return None  # SQLite may reject one contending writer; same-key recovery follows.
    with ThreadPoolExecutor(max_workers=2) as workers:
        responses = list(workers.map(start, keys))
    for index, response in enumerate(responses):
        if response is None:
            responses[index] = start(keys[index])
    assert all(response is not None for response in responses)
    assert len({response["round"]["id"] for response in responses}) == 1
    with factory() as db:
        assert count(db, TrainingRound) == 1
        assert count(db, TrainingSession) == 3
        assert count(db, TrainingRoundItem) == 3
        assert count(db, TrainingRoundReceipt) == (1 if same_key else 2)
    engine.dispose()


def test_additive_tables_and_round_creation_preserve_legacy_identity_and_annotations(api):
    client, db, *_ = api
    # All values are generated synthetic fixtures, not current accounts/cookies.
    now = datetime.now(timezone.utc)
    db.add(AuthUser(id="user-a", username="synthetic-owner", password_hash="synthetic-unusable-hash", role="learner"))
    db.add(AuthSession(id="synthetic-auth-session", user_id="user-a", token_hash="0" * 64,
        csrf_token="synthetic-not-a-browser-token", expires_at=now + timedelta(days=7)))
    db.add(ReadingDocument(id="synthetic-document", source="Synthetic", corpus_hash="1" * 64, context={"paragraphs": ["甲"]}))
    db.add(KnowledgeOccurrence(id="synthetic-annotation", document_id="synthetic-document", occurrence_key="annotation-0",
        kind="ANNOTATION", paragraph_index=0, start=0, end=1, surface="甲", sentence="甲", status="DRAFT"))
    db.add(AnnotationHead(annotation_id="synthetic-annotation", version=2, payload={"meaning": "Synthetic preserved edit"}))
    db.add(AnnotationRevision(id="synthetic-revision", annotation_id="synthetic-annotation", version=2,
        action="SAVE", payload={"meaning": "Synthetic preserved edit"}, actor="Synthetic author", note="Preserve"))
    old = TrainingSession(id="synthetic-legacy-preserved", profile_id="profile-a", state_version=9,
        snapshot={"state_version": 9, "stage": "CORE", "private_legacy": "synthetic-only", "selected_answer": "甲"})
    db.add(old)
    db.commit()
    tables = [AuthUser.__table__, AuthSession.__table__, ProfileOwner.__table__, ReadingDocument.__table__,
        KnowledgeOccurrence.__table__, AnnotationHead.__table__, AnnotationRevision.__table__]
    def preserved_rows():
        return {table.name: [tuple(row) for row in db.execute(select(table)).all()] for table in tables}
    before = preserved_rows()
    legacy_snapshot = deepcopy(old.snapshot)
    # Metadata create_all is checkfirst/additive; it performs no row replacement.
    Base.metadata.create_all(db.get_bind())
    response = create(client)
    assert response.status_code == 201
    db.expire_all()
    assert preserved_rows() == before
    restored = db.get(TrainingSession, old.id)
    assert restored.state_version == 9 and restored.snapshot == legacy_snapshot
