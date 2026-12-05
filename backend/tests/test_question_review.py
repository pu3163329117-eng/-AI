from datetime import datetime, timedelta

from fastapi.testclient import TestClient
from backend.db.profile_dashboard import CN
from backend.main import app


def test_feedback_only_after_verified_question_and_persists_on_transfer():
    with TestClient(app, headers={"X-Wenyan-Training-Contract": "guided-v1"}) as client:
        profile_id = client.post("/api/v1/profiles", json={
            "display_name": "作答反馈合成", "school_stage": "SENIOR",
        }).json()["profile"]["id"]
        created = client.post("/api/v1/training/sessions", json={
            "profile_id": profile_id, "lesson_id": "lesson-senior-gui-01",
        }).json()
        url = "/api/v1/training/sessions/" + created["session_id"]
        info = url + "?question_review=true"
        initial = created["session"]
        assert set(client.get(url).json()) == {"session"}
        assert client.get(info).json() == {"question_review": []}
        version = initial["state_version"]

        def send(kind, payload=None):
            nonlocal version
            reply = client.post(url + "/commands", json={
                "type": kind, "expected_state_version": version, "payload": payload or {},
            }, headers={"Idempotency-Key": "feedback-synthetic-" + str(version)})
            assert reply.status_code == 200
            version = reply.json()["session"]["state_version"]

        wrong = next(c for c in initial["choices"] if c != initial["correct_answer"])
        tomorrow = (datetime.now(CN).date() + timedelta(days=1)).isoformat()
        send("SUBMIT_ATTEMPT", {"answer": wrong})
        assert client.get(info).json() == {"question_review": []}
        send("SELECT_EVIDENCE")
        send("SUBMIT_ATTEMPT", {"answer": initial["correct_answer"]})
        rows = client.get(info).json()["question_review"]
        assert len(rows) == 1
        row = rows[0]
        assert row["stage"] == "CORE" and row["source"] == initial["source"]
        assert row["first_correct"] is False and row["evidence"] == initial["evidence"]
        assert row["due_on"] == tomorrow and row["other_sources"] and initial["source"] not in row["other_sources"]
        send("CONTINUE_TO_TRANSFER")
        assert client.get(info).json()["question_review"] == rows
        assert client.get(url).json()["session"]["state_version"] == version
