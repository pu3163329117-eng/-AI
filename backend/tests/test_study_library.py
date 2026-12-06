"""Real authenticated HTTP, isolated on a synthetic SQLite file."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, select
from sqlalchemy.orm import sessionmaker

from backend.auth.models import AuthUser, ProfileOwner
from backend.auth.service import hash_password
from backend.db.models import LearnerProfile, Lesson, ProfileStudyEntry
from backend.db.session import Base, get_db
from backend.main import app


ORIGIN = "https://library.test"
BASE = "/api/v1/profiles/"
PASSWORD = "Synthetic-Notebook-Only-617!"


@pytest.fixture
def site(tmp_path, monkeypatch):
    for name, value in {"WENYAN_ENV":"test", "WENYAN_ACCESS_MODE":"invite",
                        "WENYAN_AUTH_ORIGINS":ORIGIN, "WENYAN_AUTH_COOKIE_SECURE":"1",
                        "WENYAN_AUTH_LOGIN_METHOD":"password", "WENYAN_AI_ENABLED":"0",
                        "WENYAN_COLLABORATION_ENABLED":"0", "WENYAN_ADMIN_ENABLED":"0"}.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("VERCEL", raising=False)
    url = "sqlite:///" + (tmp_path / "library.sqlite").as_posix()
    engine = create_engine(url)
    factory = sessionmaker(engine, expire_on_commit=False)
    # Reproduce the old schema, insert existing profiles/content, then apply normal startup.
    Base.metadata.create_all(engine, tables=[t for t in Base.metadata.sorted_tables
                                              if t.name != "profile_study_entries"])
    with factory() as db:
        for user in ("reader_a", "reader_b"):
            db.add(AuthUser(id=user, username=user, password_hash=hash_password(PASSWORD), role="learner"))
            db.add(LearnerProfile(id=user, display_name="读者", school_stage="JUNIOR", total_points=11))
            db.add(ProfileOwner(profile_id=user, user_id=user))
        for slug, stage, status in [("one","JUNIOR","PUBLISHED"),("draft","JUNIOR","DRAFT"),
                                    ("other","SENIOR","PUBLISHED")]:
            db.add(Lesson(id=slug, slug=slug, title="阅读课", source="《本站示例》", school_stage=stage,
                          level_order=1, estimated_minutes=5, difficulty="入门", summary="示例", status=status))
        db.commit()
    assert "profile_study_entries" not in inspect(engine).get_table_names()
    from backend.db import init as startup
    monkeypatch.setattr(startup, "engine", engine)
    monkeypatch.setattr(startup, "SessionLocal", factory)
    startup.init_db()
    startup.init_db()
    assert "profile_study_entries" in inspect(engine).get_table_names()

    def dependency():
        with factory() as db:
            yield db
    monkeypatch.setitem(app.dependency_overrides, get_db, dependency)
    clients = []
    def device(user="reader_a"):
        client = TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN})
        clients.append(client)
        if user is not None:
            response = client.post("/api/v1/auth/login", json={"username":user, "password":PASSWORD})
            assert response.status_code == 200, response.text
            client.headers["X-CSRF-Token"] = response.json()["csrf_token"]
        return client
    yield device, factory, engine
    for client in clients:
        client.close()
    engine.dispose()


def test_upgrade_devices_and_conflict(site):
    device, factory, engine = site
    first, second = device(), device()
    profile = BASE + "reader_a"
    library = profile + "/study-library"
    book = library + "/bookmarks/one"
    note = library + "/notes/" + str(uuid4())
    assert first.get(library).json() == {"profile_id":"reader_a", "bookmarks":[], "notes":[], "deleted_bookmarks":{}}
    profile_response = first.patch(profile, json={"expected_display_name":"读者", "display_name":"  小雨  "})
    assert profile_response.status_code == 200
    assert profile_response.json()["profile"]["total_points"] == 11
    assert second.get(profile).json()["profile"]["display_name"] == "小雨"
    assert second.patch(profile, json={"expected_display_name":"读者", "display_name":"小雨"}).status_code == 200
    assert second.patch(profile, json={"expected_display_name":"读者", "display_name":"冲突"}).status_code == 409
    assert first.put(book, json={"expected_version":0}).json()["bookmarks"] == [
        {"lesson_id":"one","title":"《本站示例》","version":1}]
    initial = {"expected_version":0, "lesson_id":"one", "text":" 从在这里表示跟随。 "}
    assert first.put(note, json=initial).json()["notes"][0]["version"] == 1
    assert second.put(note, json=initial).json()["notes"][0]["version"] == 1
    engine.dispose()
    fresh = device()
    item = fresh.get(library).json()["notes"][0]
    assert item == {"id":note.rsplit("/",1)[1], "text":"从在这里表示跟随。", "version":1,
                    "lesson_id":"one", "title":"《本站示例》"}
    with factory() as db:
        db.get(Lesson, "one").status = "DRAFT"
        db.commit()
    change = {"expected_version":1, "text":"重新读过原句。", "lesson_id":"one"}
    assert fresh.put(note, json=change).json()["notes"][0]["version"] == 2
    assert first.put(note, json={**change, "text":"不能覆盖另一设备"}).status_code == 409
    assert fresh.delete(note+"?expected_version=2").json()["notes"] == []
    assert fresh.delete(note+"?expected_version=2").status_code == 200
    assert fresh.put(note, json=initial).status_code == 409
    assert fresh.delete(book+"?expected_version=1").json()["deleted_bookmarks"] == {"one":2}
    assert fresh.put(book, json={"expected_version":0}).status_code == 409
    assert fresh.put(book, json={"expected_version":2}).status_code == 404
    with factory() as db:
        db.get(Lesson,"one").status = "PUBLISHED"
        db.commit()
        assert db.scalar(select(ProfileStudyEntry.body).where(ProfileStudyEntry.kind=="note")) is None
    assert first.put(book,json={"expected_version":2}).json()["bookmarks"][0]["version"] == 3
    assert second.delete(book+"?expected_version=1").status_code == 409


def test_library_owner_csrf_validation(site):
    device, _, _ = site
    owner, outsider, anon = device(), device("reader_b"), device(None)
    profile = BASE + "reader_a"
    library = profile+"/study-library"
    note = library+"/notes/"+str(uuid4())
    for client, status in [(anon,401),(outsider,404)]:
        assert client.get(library).status_code == status
        assert client.patch(profile,json={"expected_display_name":"读者","display_name":"修改"}).status_code == status
        assert client.put(note,json={"expected_version":0,"text":"私有笔记"}).status_code == status
        assert client.delete(note+"?expected_version=1").status_code == status
        assert client.put(library+"/bookmarks/one",json={"expected_version":0}).status_code == status
    assert owner.put(note,json={"expected_version":0,"text":"私有笔记"},headers={"X-CSRF-Token":""}).status_code == 403
    assert owner.get(library).json()["notes"] == []
    assert owner.put(note,json={"expected_version":0,"text":" "}).status_code==422
    too_long = owner.put(note,json={"expected_version":0,"text":"甲"*1001})
    assert too_long.status_code == 422 and too_long.json() == {"error":{"code":"STUDY_INPUT_INVALID"}}
    assert owner.patch(profile,json={"expected_display_name":"读者","display_name":" ","school_stage":"SENIOR"}).status_code==422
    for lesson in ("draft","missing","other"):
        assert owner.put(library+"/bookmarks/"+lesson,json={"expected_version":0}).status_code==404
        assert owner.put(note,json={"expected_version":0,"text":"笔记","lesson_id":lesson}).status_code==404
    assert owner.put(note,json={"expected_version":0,"text":"单独的想法"}).json()["notes"][0]["lesson_id"] is None
    assert outsider.get(BASE+"reader_b/study-library").json()["notes"]==[]


def test_two_concurrent_writers_compare_and_swap(site):
    device, _, _ = site
    clients = [device(), device()]
    note = BASE+"reader_a/study-library/notes/"+str(uuid4())
    assert clients[0].put(note, json={"expected_version":0,"text":"原文"}).status_code == 200
    ready = Barrier(2)
    def write(index):
        ready.wait(timeout=15)
        return clients[index].put(note, json={"expected_version":1,"text":f"想法 {index}"}).status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(write,[0,1])) == [200,409]
    items = clients[0].get(BASE+"reader_a/study-library").json()["notes"]
    assert len(items)==1 and items[0]["version"]==2
