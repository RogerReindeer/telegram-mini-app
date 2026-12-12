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
