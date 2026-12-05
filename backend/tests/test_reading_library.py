from fastapi.testclient import TestClient

from backend.domain.reading_library import reading_library_fields
from backend.main import app


def test_shelf_reads_only_the_published_stage_and_does_not_change_the_default_catalogue():
    with TestClient(app, headers={"X-Wenyan-Training-Contract": "guided-v1"}) as client:
        for stage in ("JUNIOR", "SENIOR"):
            url = "/api/v1/lessons"
            old = client.get(url, params={"school_stage": stage}).json()["lessons"]
            shelf = client.get(url, params={"school_stage": stage, "reading_library": True})
            assert shelf.status_code == 200
            items = shelf.json()["lessons"]
            assert items and [item["id"] for item in items] == [item["id"] for item in old]
            assert any(item["opening_line"] and item["reading_genre"] and item["study_points"] for item in items)
            for previous, item in zip(old, items):
                assert set(item) - set(previous) == {"opening_line", "opening_scope", "reading_genre", "study_points"}
                assert {key: item[key] for key in previous} == previous
                assert len(item["opening_line"]) <= 100


def test_shelf_uses_authored_scope_and_never_fills_missing_genre_or_returns_a_whole_prompt():
    fields = reading_library_fields({"source": "合成篇", "passage": "问曰：“君安往？”答曰：“归。”",
                                     "correct_answer": "仅用于安全测试"}, ["推断", "", "推断"])
    assert fields == {"opening_line": "问曰：“君安往？”", "opening_scope": "PROMPT", "reading_genre": "", "study_points": ["推断"]}
    assert reading_library_fields({"source": "合成篇", "passage": "文"*120}, [])["opening_line"] == "文"*99 + "…"
    assert reading_library_fields(None, None)["opening_line"] == ""
