"""Synthetic-only trial tier selection, durability and ownership contracts."""
from copy import deepcopy
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

import backend.db.training_rounds as rounds
from backend.db.models import LearnerProfile, Lesson, LessonContent, TrainingSession
from backend.db.seed import SEEDS, seed_lessons
from backend.db.session import Base
from backend.db.training_round_models import TrainingRound, TrainingRoundReceipt
from backend.domain.training_rounds import RoundCandidate
from backend.domain.training_tiers import candidates_for_tier, policy_tier, tier_catalog, tier_policy
from backend.tests.test_training_rounds import ORIGINAL_ELIGIBLE, api, candidate, count

PATH = "/api/v1/profiles/profile-a/training-tiers"
CREATE = "/api/v1/profiles/profile-a/training-rounds"


@pytest.fixture
def seeded(api, monkeypatch):
    seed_lessons(api[1])
    monkeypatch.setattr(rounds, "_eligible_candidates", ORIGINAL_ELIGIBLE)
    return api


def start(client, tier="T2", key="typed-round"):
    return client.post(CREATE, json={"training_tier": tier}, headers={"Idempotency-Key": key})


def test_real_seed_catalog_is_read_only_truthful_and_answer_free(seeded):
    client, db, *_ = seeded
    tables = [Lesson.__table__, LessonContent.__table__, LearnerProfile.__table__]
    def snapshot():
        return {table.name: [tuple(row) for row in db.execute(select(table)).all()] for table in tables}
    before = snapshot()
    payload = client.get(PATH).json()
    assert payload["schema_version"] == "training-tiers-v1"
    rows = {row["id"]: row for row in payload["tiers"]}
    assert rows["T1"]["status"] == "INSUFFICIENT_MATERIAL"
    assert rows["T1"]["eligible_pair_count"] == 1 and rows["T1"]["distinct_work_count"] == 2
    for tier in ("T2", "T3"):
        assert rows[tier]["status"] == "TRIAL_AVAILABLE" and rows[tier]["can_start"]
        assert rows[tier]["eligible_pair_count"] == 3 and rows[tier]["distinct_work_count"] == 6
        assert "尚未校准" in rows[tier]["message"] and "人工教研审核" in rows[tier]["message"]
    for tier in ("T4", "T5"):
        assert rows[tier]["status"] == "PLANNED" and not rows[tier]["can_start"]
    assert all(row["formal_ready"] is False and row["required_work_count"] == 6 for row in rows.values())
    assert not {"correct_answer", "evidence", "reviewer", "lesson_id", "profile_id"} & set(str(payload).split("'"))
    assert before == snapshot()
    assert count(db, TrainingRound) == count(db, TrainingSession) == 0


@pytest.mark.parametrize("tier,allowed", [
    ("T1", {"lesson-senior-yi-01"}),
    ("T2", {"lesson-senior-yi-01", "lesson-senior-jia-01", "lesson-senior-qiong-01"}),
    ("T3", {"lesson-senior-gui-01", "lesson-senior-jia-01", "lesson-senior-qiong-01"}),
])
def test_tier_only_contains_complete_frozen_corrected_seed_pairs(seeded, tier, allowed):
    _, db, *_ = seeded
    pool = ORIGINAL_ELIGIBLE(db, db.get(LearnerProfile, "profile-a"))
    assert {row.lesson_id for row in candidates_for_tier(pool, tier)} == allowed
    for row in pool:
        if row.lesson_id in allowed:
            changed = deepcopy(row.content)
            changed["transfer"]["hints"][0] += " changed"
            altered = RoundCandidate(row.lesson_id, row.works, changed, row.metadata)
            assert not candidates_for_tier([altered], tier)
            cloned = RoundCandidate("unknown-import", row.works, row.content, row.metadata)
            assert not candidates_for_tier([cloned], tier)


def test_modified_context_and_question_cannot_retain_trial_label(seeded):
    _, db, *_ = seeded
    pool = ORIGINAL_ELIGIBLE(db, db.get(LearnerProfile, "profile-a"))
    original = next(row for row in pool if row.lesson_id == "lesson-senior-jia-01")
    for field in ("question", "evidence", "correct_answer"):
        changed = deepcopy(original.content)
        changed[field] += " edited"
        assert not candidates_for_tier([RoundCandidate(original.lesson_id, original.works, changed, original.metadata)], "T2")
    changed = deepcopy(original.content)
    # full_text is derived from paragraphs by reading_context_for, not authored.
    changed["reading_context"]["paragraphs"][0] += "修订"
    assert not candidates_for_tier([RoundCandidate(original.lesson_id, original.works, changed, original.metadata)], "T2")


def test_drafts_and_other_school_stages_never_fill_missing_material(seeded):
    client, db, *_ = seeded
    db.get(Lesson, "lesson-senior-jia-01").status = "DRAFT"
    db.commit()
    rows = {row["id"]: row for row in client.get(PATH).json()["tiers"]}
    assert rows["T2"]["eligible_pair_count"] == 2 and not rows["T2"]["can_start"]
    assert start(client).json()["error"]["code"] == "ROUND_MATERIAL_INSUFFICIENT"
    db.get(LearnerProfile, "profile-a").school_stage = "JUNIOR"
    db.commit()
    assert all(not row["can_start"] for row in client.get(PATH).json()["tiers"])
    assert count(db, TrainingRound) == 0


def test_full_pair_search_not_counts_decides_availability(seeded, monkeypatch):
    # Six distinct vertices and three edges are still not a disjoint matching.
    import backend.domain.training_tiers as tiers
    pool = [candidate("a", "x", "a"), candidate("b", "x", "b"),
        candidate("c", "x", "c"), candidate("d", "x", "d"), candidate("e", "x", "e")]
    monkeypatch.setattr(tiers, "candidates_for_tier", lambda candidates, _: candidates)
    result = tier_catalog(pool)["tiers"][1]
    assert result["eligible_pair_count"] == 5 and result["distinct_work_count"] == 6
    assert not result["can_start"] and result["status"] == "INSUFFICIENT_MATERIAL"
    pool = [candidate("trap", "a", "b"), candidate("1", "a", "c"),
        candidate("2", "b", "d"), candidate("3", "e", "f")]
    assert tier_catalog(pool)["tiers"][1]["can_start"]


def test_catalog_is_owner_scoped_and_anonymous_denied(seeded):
    client, _, identity, *_ = seeded
    assert client.get(PATH).status_code == 200
    identity.id = "user-b"
    assert client.get(PATH).status_code == 404
    identity.id = None
    assert client.get(PATH).status_code == 401


def test_typed_create_rejects_bad_request_and_requires_csrf(seeded):
    client, db, *_ = seeded
    for tier in ("T4", "T5", "T6", "", 2, True):
        assert start(client, tier).status_code == 422
    assert client.post(CREATE, json={"training_tier": "T2"},
        headers={"Idempotency-Key": "no-csrf", "X-CSRF-Token": ""}).status_code == 403
    assert start(client, "T1").status_code == 409
    assert count(db, TrainingSession) == 0


@pytest.mark.parametrize("tier", ["T2", "T3"])
def test_tier_freezes_into_policy_and_children_then_survives_new_session(seeded, tier):
    client, db, _, _, factory = seeded
    response = start(client, tier)
    assert response.status_code == 201, response.text
    value = response.json()["round"]
    assert value["training_tier"] == tier
    assert value["selection_policy_version"] == tier_policy(tier)
    assert len({article["canonical_work_id"] for article in value["articles"]}) == 6
    for child in value["sessions"]:
        assert db.get(TrainingSession, child["session_id"]).snapshot["training_tier"] == tier
    with factory() as restored:
        assert rounds.public_round(restored, restored.get(TrainingRound, value["id"])) == value
    assert client.get(f"/api/v1/training/sessions/{value['current_session_id']}/round").json()["round"] == value
    assert start(client, tier).json()["round"] == value
    assert db.get(LearnerProfile, "profile-a").total_points == 0
    assert db.get(LearnerProfile, "profile-a").completed_levels == 0


def test_legacy_round_null_and_typed_conflicts_do_not_change_active_record(seeded):
    client, db, *_ = seeded
    legacy = client.post(CREATE, json={}, headers={"Idempotency-Key": "legacy"}).json()["round"]
    assert legacy["training_tier"] is None
    assert start(client, "T2", "legacy").json()["error"]["code"] == "ROUND_IDEMPOTENCY_CONFLICT"
    assert start(client, "T2", "typed").json()["error"]["code"] == "ROUND_OTHER_TIER_ACTIVE"
    assert client.get("/api/v1/profiles/profile-a/training-rounds/current").json()["round"] == legacy
    assert count(db, TrainingRoundReceipt) == 1 and count(db, TrainingSession) == 3


def test_typed_round_cannot_be_reinterpreted_by_another_tier_or_legacy_body(seeded):
    client, db, *_ = seeded
    original = start(client).json()["round"]
    for value in ("T3", None):
        assert start(client, value).json()["error"]["code"] == "ROUND_IDEMPOTENCY_CONFLICT"
        assert start(client, value, "other").json()["error"]["code"] == "ROUND_OTHER_TIER_ACTIVE"
    assert start(client, "T2", "same-tier-new-key").json()["round"] == original
    assert count(db, TrainingSession) == 3
    for child in original["sessions"]:
        record = db.get(TrainingSession, child["session_id"])
        record.snapshot = {**record.snapshot, "completed": True}
    db.commit()
    changed = start(client, "T3", "fresh-tier").json()["round"]
    assert changed["training_tier"] == "T3" and changed["id"] != original["id"]
    assert start(client).json()["round"]["id"] == original["id"]
    assert start(client, "T3").json()["error"]["code"] == "ROUND_IDEMPOTENCY_CONFLICT"


@pytest.mark.parametrize("tier", ["T2", "T3"])
def test_typed_six_question_real_commands_preserve_optional_reason_and_points(seeded, tier):
    client, db, *_ = seeded
    value = start(client, tier).json()["round"]
    for ordinal, item in enumerate(value["sessions"]):
        session_id = item["session_id"]
        for stage in ("CORE", "TRANSFER"):
            def command(action, payload, suffix):
                snapshot = db.get(TrainingSession, session_id).snapshot
                response = client.post(f"/api/v1/training/sessions/{session_id}/commands",
                    headers={"Idempotency-Key": f"{ordinal}-{stage}-{suffix}"},
                    json={"type": action, "expected_state_version": snapshot["state_version"], "payload": payload})
                assert response.status_code == 200, response.text
                assert db.get(TrainingSession, session_id).snapshot["training_tier"] == tier
                return response
            command("SELECT_EVIDENCE", {}, "evidence")
            snapshot = db.get(TrainingSession, session_id).snapshot
            command("SUBMIT_ATTEMPT", {"answer": snapshot["correct_answer"]}, "answer")
            if stage == "CORE":
                command("CONTINUE_TO_TRANSFER", {}, "continue")
            else:
                version = db.get(TrainingSession, session_id).snapshot["state_version"]
                command("COMPLETE_SESSION", {}, "complete")
                # Exact same key/body must replay, not increment rewards again.
                receipt = client.post(f"/api/v1/training/sessions/{session_id}/commands",
                    headers={"Idempotency-Key": f"{ordinal}-{stage}-complete"},
                    json={"type": "COMPLETE_SESSION", "expected_state_version": version, "payload": {}})
                assert receipt.status_code == 200
    completed = client.get(f"/api/v1/training/rounds/{value['id']}").json()["round"]
    assert completed["status"] == "COMPLETED" and completed["completed_questions"] == 6
    assert completed["training_tier"] == tier
    profile = db.get(LearnerProfile, "profile-a")
    assert (profile.total_points, profile.completed_levels) == (60, 3)
    assert start(client, tier).json()["round"]["id"] == value["id"]


@pytest.mark.parametrize("same_key", [False, True])
def test_competing_tiers_never_share_or_mislabel_one_winning_round(tmp_path, same_key):
    engine = create_engine("sqlite:///" + (tmp_path / "tier-race.db").as_posix(),
        connect_args={"check_same_thread": False, "timeout": 10})
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    with factory() as db:
        db.add(LearnerProfile(id="race", display_name="Synthetic", school_stage="SENIOR"))
        seed_lessons(db)
    def submit(item):
        tier, key = item
        with factory() as db:
            try:
                return rounds.create_round(db, "race", key, tier)
            except HTTPException as error:
                return error
    entries = [("T2", "first"), ("T3", "first" if same_key else "second")]
    with ThreadPoolExecutor(max_workers=2) as workers:
        results = list(workers.map(submit, entries))
    # A transient SQLite writer failure is explicit; retry with its original key.
    for index, result in enumerate(results):
        if isinstance(result, HTTPException) and result.status_code == 503:
            results[index] = submit(entries[index])
    successful = [(entries[index][0], result) for index, result in enumerate(results) if isinstance(result, dict)]
    assert len(successful) == 1
    winning_tier, value = successful[0]
    assert value["round"]["training_tier"] == winning_tier
    failure = next(result for result in results if isinstance(result, HTTPException))
    assert failure.status_code == 409
    assert failure.detail["code"] in {"ROUND_IDEMPOTENCY_CONFLICT", "ROUND_OTHER_TIER_ACTIVE"}
    with factory() as db:
        assert count(db, TrainingRound) == 1 and count(db, TrainingSession) == 3
        assert count(db, TrainingRoundReceipt) == 1
        assert {row.snapshot["training_tier"] for row in db.scalars(select(TrainingSession)).all()} == {winning_tier}
    engine.dispose()


def test_round_labels_are_not_formal_levels_or_unchecked_policy_values():
    assert policy_tier("six-distinct-works-v1") is None
    assert policy_tier("six-distinct-works-v1:tier:T5") is None
    assert policy_tier("six-distinct-works-v1:tier:T2") == "T2"
    with pytest.raises(ValueError, match="TRAINING_TIER_UNAVAILABLE"):
        candidates_for_tier([], "T4")
