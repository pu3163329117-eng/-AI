"""Synthetic API journey, not a claim of phone UI / real email delivery QA.

Uses real invitation/OTP/session/CSRF handlers, a captured mock mail adapter,
and a new file SQLite database. Answers below are human-authored readings of
the public prompts; no private answer/evidence fields are read to drive actions.
"""
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend.ai import settings as ai_settings
from backend.auth import email_service
from backend.auth.service import create_invite
from backend.db.session import Base, get_db
from backend.db.seed import seed_lessons
from backend.db.knowledge import seed_knowledge
from backend.db.assessment import seed_assessment_bank
from backend.experience_routes import TOUR_VERSION
from backend.main import app

ORIGIN = "http://127.0.0.1:5173"


@pytest.fixture
def journey(tmp_path, monkeypatch):
    for key, value in {
        "WENYAN_ENV": "test", "WENYAN_ACCESS_MODE": "invite", "WENYAN_ADMIN_ENABLED": "0",
        "WENYAN_AUTH_LOGIN_METHOD": "email_code", "WENYAN_AUTH_EMAIL_PROVIDER": "mock",
        "WENYAN_AUTH_OTP_SECRET": "synthetic-mobile-journey-otp-secret-at-least-32",
        "WENYAN_AUTH_ORIGINS": ORIGIN, "WENYAN_AUTH_COOKIE_SECURE": "0",
        "WENYAN_AI_ENABLED": "0", "WENYAN_COLLABORATION_ENABLED": "0",
        "WENYAN_COLLABORATION_REAL_CALLS_ENABLED": "0",
    }.items():
        monkeypatch.setenv(key, value)
    monkeypatch.delenv("VERCEL", raising=False)
    # Even a disabled AI loader must never inspect the developer's private .env.
    monkeypatch.setattr(ai_settings, "load_settings", lambda **_: ai_settings.AISettings())
    original_read = Path.read_text
    def no_private_env(path, *args, **kwargs):
        assert path.name != ".env", "test must not read any private environment file"
        return original_read(path, *args, **kwargs)
    monkeypatch.setattr(Path, "read_text", no_private_env)
    engine = create_engine("sqlite:///" + (tmp_path / "synthetic-learning.db").as_posix(), connect_args={"check_same_thread": False, "timeout": 15})
    Base.metadata.create_all(engine)
    factory = sessionmaker(engine, expire_on_commit=False)
    with factory() as db:
        seed_lessons(db)
        seed_knowledge(db)
        seed_assessment_bank(db)
        db.commit()
    def dependency():
        with factory() as db:
            yield db
    previous = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = dependency
    delivered = []
    monkeypatch.setattr(email_service, "send_code", lambda config, request, email, code, challenge_id: delivered.append((email, code, challenge_id)))
    clients = []
    def client():
        result = TestClient(app, base_url=ORIGIN, headers={"X-Wenyan-Training-Contract":"guided-v1", "Origin": ORIGIN})
        clients.append(result)
        return result
    def register(suffix):
        result = client()
        email = f"synthetic-mobile-{suffix}@example.com"
        with factory() as db:
            invitation, _ = create_invite(db, role="learner", email=email)
        proof = result.post("/api/v1/auth/email/request", json={"email": email, "purpose": "register", "invite_code": invitation})
        assert proof.status_code == 200, proof.text
        assert delivered[-1][0] == email
        verified = result.post("/api/v1/auth/email/verify", json={"email": email, "invite_code": invitation, "challenge_id": proof.json()["challenge_id"], "code": delivered[-1][1]})
        assert verified.status_code == 200, verified.text
        assert verified.json()["authenticated"] and verified.json()["profile_id"] is None
        result.headers["X-CSRF-Token"] = verified.json()["csrf_token"]
        return result
    yield SimpleNamespace(register=register, client=client)
    for result in clients:
        result.close()
    if previous is None:
        app.dependency_overrides.pop(get_db, None)
    else:
        app.dependency_overrides[get_db] = previous
    engine.dispose()


def profile(client):
    response = client.post("/api/v1/profiles", json={"display_name": "合成手机学习验收", "school_stage": "JUNIOR"})
    assert response.status_code == 201, response.text
    return response.json()["profile"]["id"]


def command(client, session_id, state, kind, payload=None, key=None):
    body = {"type": kind, "expected_state_version": state["state_version"], "payload": payload or {}}
    return client.post(f"/api/v1/training/sessions/{session_id}/commands", json=body, headers={"Idempotency-Key": key or str(uuid4())})


def positioned(state, text):
    for index, paragraph in enumerate(state["reading_context"]["paragraphs"]):
        if text in paragraph:
            start = paragraph.index(text)
            return {"paragraph_index": index, "start": start, "end": start + len(text)}
    raise AssertionError("Expected public evidence not found")


def test_registered_learner_tour_training_transfer_review_report_and_assessment(journey):
    client = journey.register("main")
    for step in range(4):
        response = client.post("/api/v1/experience/tour", json={"version": TOUR_VERSION, "step": step, "complete": False})
        assert response.status_code == 200, response.text
    assert client.post("/api/v1/experience/tour", json={"version": TOUR_VERSION, "step": 3, "complete": True}).status_code == 200
    assert client.get("/api/v1/experience/tour").json()["completed"]
    pid = profile(client)
    assert client.get("/api/v1/auth/session").json()["profile_id"] == pid
    assert client.get(f"/api/v1/profiles/{pid}/mistakes").json()["mistakes"] == []
    assert client.get(f"/api/v1/profiles/{pid}/observations/report").json()["report"]["records"] == []
    catalog = client.get("/api/v1/lessons?school_stage=JUNIOR").json()["lessons"]
    assert any(item["id"] == "lesson-junior-cong-01" for item in catalog)
    created = client.post("/api/v1/training/sessions", json={"profile_id": pid, "lesson_id": "lesson-junior-cong-01"})
    assert created.status_code == 201, created.text
    sid, current = created.json()["session_id"], created.json()["session"]
    for field in ("correct_answer", "transfer_content", "hint_ladder"):
        assert field not in current
    assert current["evidence"] == ""

    # A deliberately wrong public choice supplies a real wrong-word review case.
    assert "来自" in current["choices"]
    wrong = command(client, sid, current, "SUBMIT_ATTEMPT", {"answer": "来自"})
    assert wrong.status_code == 200, wrong.text
    current = wrong.json()["session"]
    assert not current["transfer_ready"]
    word_position = positioned(current, current["variable"])
    allowed = command(client, sid, current, "RECORD_ASSISTANCE", {"kind": "WORD_MEANING", **word_position})
    assert allowed.status_code == 200, allowed.text
    current = allowed.json()["session"]
    lookup = client.get("/api/knowledge/lookup", params={"session_id": sid, **word_position, "offset": 0, "limit": 5})
    assert lookup.status_code == 200 and lookup.json()["status"] in {"ANNOTATED", "PENDING", "UNAVAILABLE"}
    assert client.get(f"/api/v1/training/sessions/{sid}").json()["session"] == current

    for stage, evidence, conclusion in [("CORE", "为执经讲解", "跟从求教"), ("TRANSFER", "择其善者", "跟随、学习")]:
        assert current["stage"] == stage and conclusion in current["choices"]
        selection = positioned(current, evidence)
        for scope in ("WORD", "SENTENCE", "PARAGRAPH", "WORK", "ERA"):
            expanded = command(client, sid, current, "REQUEST_MORE_CONTEXT", {**selection, "scope": scope})
            assert expanded.status_code == 200, expanded.text
            current = expanded.json()["session"]
            assert current["context_selection"]["token"] == evidence and current["context_selection"]["scope"] == scope
        invalid = command(client, sid, current, "REQUEST_MORE_CONTEXT", {**selection, "start": True, "scope": "WORD"})
        assert invalid.status_code == 409
        assert client.get(f"/api/v1/training/sessions/{sid}").json()["session"] == current
        before = current
        key = str(uuid4())
        payload = {**selection, "reason": "结合原文人物关系与后续行为判断此处词义。", "conclusion": conclusion}
        saved = command(client, sid, before, "SAVE_REASONING", payload, key)
        assert saved.status_code == 200, saved.text
        assert command(client, sid, before, "SAVE_REASONING", payload, key).json() == saved.json()
        assert command(client, sid, before, "SAVE_REASONING", {**payload, "reason": "不同的未保存合成理由不可替换已收回执。"}, key).status_code == 409
        assert command(client, sid, before, "SAVE_REASONING", payload).status_code == 409
        current = saved.json()["session"]
        assert current["reasoning_graph"]["reason_review_status"] == "UNREVIEWED"
        assert client.get(f"/api/v1/training/sessions/{sid}").json()["session"] == current
        history = client.get(f"/api/v1/training/sessions/{sid}/reasoning").json()["records"]
        assert len(history) == (1 if stage == "CORE" else 2)
        validated = command(client, sid, current, "SUBMIT_ATTEMPT", {"answer": conclusion})
        assert validated.status_code == 200, validated.text
        current = validated.json()["session"]
        assert current["transfer_ready"] if stage == "CORE" else current["summary_ready"]
        if stage == "CORE":
            moved = command(client, sid, current, "CONTINUE_TO_TRANSFER")
            assert moved.status_code == 200, moved.text
            current = moved.json()["session"]
            assert current["reasoning_graph"] is None and current["context_selection"] is None

    before = current
    key = str(uuid4())
    finished = command(client, sid, before, "COMPLETE_SESSION", key=key)
    assert finished.status_code == 200, finished.text
    assert command(client, sid, before, "COMPLETE_SESSION", key=key).json() == finished.json()
    assert finished.json()["session"]["completed"]
    summary = client.get(f"/api/v1/profiles/{pid}/learning-summary").json()["summary"]
    assert summary["completed_sessions"] == 1 and summary["total_points"] == 20
    mistake = client.get(f"/api/v1/profiles/{pid}/mistakes").json()["mistakes"][0]
    assert mistake["variable"] == "从" and mistake["source"] == "《宋史·范仲淹传》"
    assert mistake["passage"] == "学者多从质问，为执经讲解，亡所倦。"
    evidence_achievement = next(item for item in client.get(f"/api/v1/profiles/{pid}/achievements").json()["achievements"] if item["id"] == "EVIDENCE_KEEPER")
    assert evidence_achievement["current"] == 2
    report = client.get(f"/api/v1/profiles/{pid}/observations/report").json()["report"]
    assert len(report["records"]) == 2 and report["totals"]["observed_stages"] == 2
    assert client.get(f"/api/v1/profiles/{pid}/observations/report").json()["report"] == report
    assert client.get(f"/api/v1/profiles/{pid}/daily-mission").json()["mission"]["completed"]
    plans = client.get(f"/api/v1/profiles/{pid}/practice-plans?group_by=theme").json()["plans"]
    assert plans
    practice = client.post("/api/v1/training/sessions", json={"profile_id": pid, "lesson_id": plans[0]["lessons"][0]["id"]})
    assert practice.status_code == 201 and practice.json()["session_id"] != sid
    assert client.get(f"/api/v1/profiles/{pid}/sessions").json()["sessions"]
    assert client.get(f"/api/v1/profiles/{pid}/ability").status_code == 200
    assert not client.get("/api/v1/assessments/availability").json()["formal_available"]
    assert client.post("/api/v1/assessments", json={"profile_id": pid, "mode": "FORMAL"}).status_code == 409

    created = client.post("/api/v1/assessments", json={"profile_id": pid, "mode": "PILOT"})
    assert created.status_code == 201, created.text
    assessment = created.json()["assessment"]
    aid = assessment["id"]
    assert len(assessment["questions"]) == 24
    for index, question in enumerate(assessment["questions"]):
        assert not {"answer_id", "correct_option_id", "explanation"}.intersection(question)
        # First displayed option, never an internal answer; no promised score.
        body = {"type": "SAVE_ANSWER", "expected_state_version": assessment["state_version"], "payload": {"question_id": question["id"], "option_id": question["options"][0]["id"], "current_index": min(index + 1, 23)}}
        response = client.post(f"/api/v1/assessments/{aid}/commands", json=body, headers={"Idempotency-Key": str(uuid4())})
        assert response.status_code == 200, response.text
        assessment = response.json()["assessment"]
        assert client.get(f"/api/v1/assessments/{aid}").json()["assessment"] == assessment
    body = {"type": "COMPLETE_ASSESSMENT", "expected_state_version": assessment["state_version"], "payload": {}}
    key = str(uuid4())
    done = client.post(f"/api/v1/assessments/{aid}/commands", json=body, headers={"Idempotency-Key": key})
    assert done.status_code == 200, done.text
    assert client.post(f"/api/v1/assessments/{aid}/commands", json=body, headers={"Idempotency-Key": key}).json() == done.json()
    assert done.json()["assessment"]["result"]["suggested_level"] is None
    assert client.get(f"/api/v1/profiles/{pid}").json()["profile"]["total_points"] == 20


def test_other_account_and_anonymous_cannot_read_or_change_learner_progress(journey):
    owner = journey.register("owner")
    pid = profile(owner)
    created = owner.post("/api/v1/training/sessions", json={"profile_id": pid})
    sid = created.json()["session_id"]
    stranger = journey.register("stranger")
    for endpoint in [f"/api/v1/profiles/{pid}", f"/api/v1/profiles/{pid}/mistakes", f"/api/v1/profiles/{pid}/observations/report", f"/api/v1/training/sessions/{sid}", f"/api/v1/training/sessions/{sid}/reasoning"]:
        assert stranger.get(endpoint).status_code == 404
        assert journey.client().get(endpoint).status_code == 401
    assert stranger.post("/api/v1/training/sessions", json={"profile_id": pid}).status_code == 404
    assert owner.get("/api/v1/admin/lessons").status_code == 404
    assert owner.post(f"/api/v1/ai/sessions/{sid}/reason-feedback", json={}).status_code == 404
    assert owner.post(f"/api/v1/training/sessions/{sid}/commands", json={"type": "REQUEST_HINT", "expected_state_version": 1, "payload": {}}, headers={"X-CSRF-Token": "", "Idempotency-Key": str(uuid4())}).status_code == 403
