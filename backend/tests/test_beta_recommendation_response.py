"""Real invite-cookie recommendation responses never expose stored answer data."""
from copy import deepcopy

from sqlalchemy import func, select

from backend.db.learning_path import digest
from backend.db.learning_path_models import LearningPathReceipt
from backend.db.models import TrainingSession
from backend.tests.test_beta_user_flows import users  # noqa: F401 -- shared isolated real-cookie fixture
from backend.tests.test_learning_path_api import add_lesson


PRIVATE_FIELDS = {"correct_answer", "hint_ladder", "transfer_content", "validated_feedback", "lesson_summary"}


def assert_no_private_fields(value):
    if isinstance(value, dict):
        assert PRIVATE_FIELDS.isdisjoint(value), PRIVATE_FIELDS.intersection(value)
        for nested in value.values():
            assert_no_private_fields(nested)
    elif isinstance(value, list):
        for nested in value:
            assert_no_private_fields(nested)


def test_invited_recommendation_start_and_all_receipt_paths_project_answers(users):
    db, (learner, _, profile_id), (other_learner, _, _) = users
    add_lesson(db, "synthetic-beta-recommendation", stage="SENIOR")
    plan_response = learner.post(f"/api/v1/profiles/{profile_id}/recommendations", json={"practice_level": "L1"},
                                 headers={"Idempotency-Key": "synthetic-beta-generate"})
    assert plan_response.status_code == 201
    task = next(item for item in plan_response.json()["plan"]["tasks"] if item["lesson_id"] == "synthetic-beta-recommendation")
    path = f'/api/v1/profiles/{profile_id}/recommendations/{task["id"]}/start'
    first = learner.post(path, json={}, headers={"Idempotency-Key": "synthetic-beta-start"})
    assert first.status_code == 200
    public = first.json()
    assert_no_private_fields(public)
    assert public["session"]["stage"] == "CORE"
    assert public["session"]["choices"]
    session_id = public["session_id"]
    frozen = deepcopy(db.get(TrainingSession, session_id).snapshot)
    assert PRIVATE_FIELDS.issubset(frozen)
    assert frozen["correct_answer"] in frozen["choices"]
    assert frozen["transfer_content"]["correct_answer"]

    # The durable receipt intentionally keeps the complete frozen grading state;
    # the HTTP boundary, not destructive storage rewriting, removes private data.
    receipt = db.scalar(select(LearningPathReceipt).where(
        LearningPathReceipt.profile_id == profile_id,
        LearningPathReceipt.operation == "START:" + task["id"],
        LearningPathReceipt.idempotency_key == "synthetic-beta-start"))
    assert receipt is not None and PRIVATE_FIELDS.issubset(receipt.response["session"])
    receipt_before = deepcopy(receipt.response)
    replay = learner.post(path, json={}, headers={"Idempotency-Key": "synthetic-beta-start"})
    assert replay.status_code == 200 and replay.json() == public
    assert_no_private_fields(replay.json())

    # A new idempotency key takes the existing-session branch instead of replay.
    resumed = learner.post(path, json={}, headers={"Idempotency-Key": "synthetic-beta-resume"})
    assert resumed.status_code == 200 and resumed.json()["session_id"] == session_id
    assert_no_private_fields(resumed.json())

    # Explicitly seed a pre-upgrade raw receipt. Its answer-bearing payload must
    # be projected even though the request short-circuits the creation code.
    legacy_payload = {"session_id": session_id, "session": deepcopy(frozen), "task": public["task"]}
    legacy = LearningPathReceipt(profile_id=profile_id, operation="START:" + task["id"],
        idempotency_key="synthetic-legacy-receipt", request_hash=digest({"task_id": task["id"]}), response=legacy_payload)
    db.add(legacy)
    db.commit()
    historical_replay = learner.post(path, json={}, headers={"Idempotency-Key": "synthetic-legacy-receipt"})
    assert historical_replay.status_code == 200
    assert historical_replay.json()["session_id"] == session_id
    assert_no_private_fields(historical_replay.json())

    assert other_learner.post(path, json={}, headers={"Idempotency-Key": "synthetic-legacy-receipt"}).status_code == 404
    assert db.get(TrainingSession, session_id).snapshot == frozen
    db.refresh(receipt)
    db.refresh(legacy)
    assert receipt.response == receipt_before
    assert legacy.response == legacy_payload
    assert db.scalar(select(func.count()).select_from(TrainingSession)) == 1
