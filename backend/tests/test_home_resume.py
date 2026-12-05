from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from backend.db import session as database
from backend.db.models import TrainingSession
from backend.main import app


def test_home_finds_owned_unfinished_lesson_before_history_limit():
    with TestClient(app, headers={"X-Wenyan-Training-Contract": "guided-v1"}) as client:
        def profile():
            response = client.post("/api/v1/profiles", json={"display_name": "合成档案", "school_stage": "SENIOR"})
            assert response.status_code == 201
            return response.json()["profile"]["id"]

        learner, other = profile(), profile()
        start = datetime(2026, 1, 1, tzinfo=timezone.utc)
        with database.SessionLocal() as db:
            rows = []
            for i in range(23):
                rows.append(TrainingSession(
                    profile_id=other if i == 22 else learner,
                    state_version=1, updated_at=start + timedelta(days=i),
                    snapshot={"completed": 0 < i < 22, "stage": "CORE", "source": "合成原文", "feedback": ""},
                ))
            db.add_all(rows)
            db.commit()
            unfinished_id = rows[0].id

        url = f"/api/v1/profiles/{learner}/sessions"
        recent = client.get(url).json()["sessions"]
        assert len(recent) == 20 and all(row["completed"] for row in recent)
        resume = client.get(url, params={"unfinished_only": True}).json()["sessions"]
        assert [row["session_id"] for row in resume] == [unfinished_id]
        assert client.get(f"/api/v1/profiles/{profile()}/sessions?unfinished_only=true").json() == {"sessions": []}
