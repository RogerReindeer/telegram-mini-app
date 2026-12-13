from __future__ import annotations

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from app.routers import user as user_router
from app.schemas import SaveProgressPayload
from app.services.user_state import ChapterNotFoundError


def make_request(path: str) -> Request:
    return Request({
        "type": "http",
        "method": "PUT",
        "path": path,
        "query_string": b"",
        "headers": [],
        "client": ("127.0.0.1", 1234),
        "server": ("test", 80),
        "scheme": "http",
    })


def test_missing_chapter_returns_404_instead_of_internal_error(monkeypatch):
    router = user_router.create_user_router(
        lambda _request: {"authenticated": True, "app_access": True, "user_id": 42},
        lambda viewer: viewer,
    )
    endpoint = next(route.endpoint for route in router.routes if route.path == "/api/user/progress")
    monkeypatch.setattr(
        user_router,
        "save_user_progress",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(ChapterNotFoundError("Глава не найдена")),
    )

    with pytest.raises(HTTPException) as caught:
        endpoint(
            make_request("/api/user/progress"),
            SaveProgressPayload(novel_id=1, chapter_id="1-1", scroll_position=0.5),
        )

    assert caught.value.status_code == 404
    assert caught.value.detail == "Глава не найдена"


def test_late_offline_progress_preserves_newer_position(monkeypatch):
    from app.services import user_state
    writes = []
    def select(table, **_kwargs):
        return {
            "chapters": [{"chapter_id":"1-1", "novel_id":1}],
            "user_chapter_progress": [{"completed": False, "progress_percent": .4, "scroll_position": 321, "last_read_at":"2020-01-03T00:00:00+00:00"}],
            "user_novel_state": [{"last_read_at":"2020-01-04T00:00:00+00:00"}],
        }[table]
    monkeypatch.setattr(user_state, "db_select", select)
    monkeypatch.setattr(user_state, "_save_chapter_progress_compat", lambda row: writes.append(row))
    monkeypatch.setattr(user_state, "db_upsert", lambda *_args, **_kwargs: pytest.fail("older event must not change last chapter"))
    result = user_state.save_user_progress(42, {"novel_id":1, "chapter_id":"1-1", "scroll_position":.95, "observed_at":"2020-01-01T00:00:00Z"})
    assert result["scroll_position"] == .4
    assert result["scroll_position_px"] == 321
    assert writes[0]["completed"] is True


def test_history_book_progress_counts_only_completed_chapters():
    from app.services.user_state import normalize_history_payload
    result = normalize_history_payload([{
        "novel_id":1, "chapter_id":"1-9", "chapter_index":8,
        "available_chapters":10, "read_chapter_ids":["1-1","1-1","1-8"],
        "scroll_position":.5,
    }], [])
    assert result["history"][0]["book_progress_percent"] == 20
    assert result["history"][0]["chapter_progress_percent"] == 50


def test_chapter_position_reads_only_own_exact_chapter(monkeypatch):
    from app.services import user_state
    calls = []
    def select(table, **kwargs):
        calls.append((table, kwargs))
        return [{"novel_id": 2, "chapter_id": "2-4-1", "progress_percent": .42, "scroll_position": 800, "completed": False, "last_read_at": "2026-01-01T10:00:00Z"}]
    monkeypatch.setattr(user_state, "db_select", select)
    result = user_state.get_chapter_position(42, 2, "2-4-1")
    assert result["position"]["scroll_position"] == .42
    assert result["position"]["scroll_position_px"] == 800
    assert len(calls) == 1
    assert calls[0][0] == "user_chapter_progress"
    assert calls[0][1]["filters"] == {"telegram_user_id": "eq.42", "novel_id": "eq.2", "chapter_id": "eq.2-4-1"}
    assert calls[0][1]["limit"] == 1


def test_chapter_position_rejects_mismatched_novel_and_chapter(monkeypatch):
    from app.services import user_state
    monkeypatch.setattr(user_state, "db_select", lambda *_a, **_kw: pytest.fail("invalid chapter must not hit database"))
    with pytest.raises(user_state.UserStateError):
        user_state.get_chapter_position(42, 2, "3-1")


def test_chapter_position_requires_base_app_access(monkeypatch):
    from app.application import app
    from fastapi.testclient import TestClient
    from app.routers import user as router
    monkeypatch.setattr(router, "get_chapter_position", lambda *_: pytest.fail("unauthorized progress lookup"))
    response = TestClient(app, base_url="https://testserver").get("/api/user/chapter-position?novel_id=2&chapter_id=2-1")
    assert response.status_code in {401, 403}


def test_full_state_skips_redundant_chapter_lookup_for_known_novel_ids(monkeypatch):
    from app.services import user_state
    calls = []
    def select(table, **kwargs):
        calls.append((table, kwargs.get("filters", {})))
        if table == "user_novel_state":
            return [{"novel_id": 2, "last_chapter_id": "2-1"}]
        if table == "user_chapter_progress":
            return [{"novel_id": 2, "chapter_id": "2-1", "progress_percent": .5}]
        if table == "novels":
            return [{"novel_id": 2, "translated_chapters": 1}]
        if table == "chapters":
            return [{"novel_id": 2, "chapter_id": "2-1", "chapter_no": 1}]
        return []
    monkeypatch.setattr(user_state, "db_select", select)
    result = user_state.get_user_state_rows(42)
    assert result["history"][0]["chapter_id"] == "2-1"
    assert result["history"][0]["scroll_position"] == .5
    assert len([filters for table, filters in calls if table == "chapters"]) == 1
