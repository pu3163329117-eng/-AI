from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace as Row

from fastapi.testclient import TestClient

from backend.db import session as database
from backend.db.models import TrainingEvent, TrainingSession
from backend.db.profile_dashboard import CN, study_events
from backend.main import app


def sample(sid, version="A"):
    return Row(id=sid, lesson_id="lesson", snapshot={"stage": "CORE", "lesson": {"content_version": version}})


def attempt(sid, seq, iso, label, stage="CORE", variable="归"):
    kind = {"CORRECT_REASONING": "training.answer_validated", "TRANSFER_CONFIRMED": "training.transfer_validated"}
    return Row(session_id=sid, sequence_no=seq, type=kind.get(label, "training.attempt_evaluated"),
               created_at=datetime.fromisoformat(iso), payload={"stage": stage, "variable": variable, "label": label})


def test_calendar_and_first_answer_do_not_count_guesses_as_evidence_or_same_session_as_relearning():
    sessions = [sample("a"), sample("b"), sample("older-edition", "B")]
    events = [
        attempt("a", 1, "2026-11-28T15:59:59", "WRONG_CONTEXT"),
        attempt("a", 2, "2026-11-28T16:00:01", "CORRECT_BUT_GUESSING"),
        attempt("a", 3, "2026-11-28T16:00:02", "CORRECT_REASONING"),
        attempt("older-edition", 1, "2026-11-28T16:00:03", "CORRECT_REASONING"),
        attempt("b", 1, "2026-11-29T00:00:00+08:00", "WRONG_CONTEXT", "TRANSFER"),
    ]
    due, stats = study_events(sessions, list(reversed(events)), date(2026, 11, 29))
    assert list(due) == [("a", 1)] and due[("a", 1)]["dueOn"] == "2026-11-29"
    assert (stats["confirmedQuestions"], stats["confirmedMeanings"], stats["learningDays"]) == (2, 1, 2)
    assert (stats["firstCorrect"], stats["firstAnswered"]) == (1, 3)
    assert len(stats["weeks"]) == 8 and stats["weeks"][-1] == {"start": "2026-11-23", "completed": 2}
    events.append(attempt("b", 2, "2026-11-29T11:00:00+08:00", "CORRECT_REASONING"))
    assert study_events(sessions, events, date(2026, 11, 29))[0] == {}
    assert list(study_events(sessions, events, date(2026, 11, 30))[0]) == [("b", 1)]


def test_opt_in_summary_and_due_queue_are_scoped_read_only_and_match_legacy_default():
    with TestClient(app, headers={"X-Wenyan-Training-Contract": "guided-v1"}) as client:
        def make_profile(name):
            response = client.post("/api/v1/profiles", json={"display_name": name, "school_stage": "SENIOR"})
            assert response.status_code == 201
            return response.json()["profile"]["id"]
        owner, other = make_profile("个人中心合成甲"), make_profile("个人中心合成乙")
        def start(pid):
            response = client.post("/api/v1/training/sessions", json={"profile_id": pid, "lesson_id": "lesson-senior-gui-01"})
            assert response.status_code == 201
            return response.json()["session_id"]
        real, foreign = start(owner), start(other)
        when = datetime.now(timezone.utc) - timedelta(days=2)
        with database.SessionLocal() as db:
            for sid in (real, foreign):
                db.add(TrainingEvent(session_id=sid, sequence_no=1, created_at=when, type="training.attempt_evaluated",
                                     payload={"stage": "CORE", "variable": "归", "label": "WRONG_CONTEXT"}))
            db.commit()
        url = f"/api/v1/profiles/{owner}"
        original = client.get(url + "/learning-summary").json()
        result = client.get(url + "/learning-summary?dashboard=true").json()
        assert original == {"summary": result["summary"]}
        data = result["dashboard"]
        assert data["profileId"] == owner and data["unfinishedCount"] == 1
        assert data["unfinished"]["session_id"] == real and data["unfinished"]["progressLabel"].startswith("第 1 题")
        assert len(data["recent"]) == len(data["due"]) == data["mistakeCount"] == 1
        assert data["due"][0]["dueOn"] == (when.astimezone(CN).date() + timedelta(days=1)).isoformat()
        assert data["due"][0]["sessionId"] == real and data["due"][0]["canPractice"] is True
        assert client.get(url + "/mistakes?due_only=true").json()["mistakes"] == data["due"]
        assert "dueOn" not in client.get(url + "/mistakes").json()["mistakes"][0]
        with database.SessionLocal() as db:
            assert db.get(TrainingSession, real).state_version == 1
