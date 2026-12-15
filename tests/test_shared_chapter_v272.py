"""Shared chapter links must distinguish missing, closed and open chapters."""
from types import SimpleNamespace

import pytest
from bs4 import BeautifulSoup
from fastapi.testclient import TestClient

from app.main import app
from app.routers import catalog
from tests.test_crm_v20 import novel, chapter


@pytest.fixture
def shared_reader(monkeypatch):
    book = novel("gradual", 253, (253, 253, 253))
    book.update(code="test-book", slug="test-book", title="Тестовая новелла")
    rows = {
        "1-1": chapter(1, (True, True, True)),
        "1-2": chapter(2, (False, True, True)),
        "1-3": chapter(3, (False, False, True)),
        "1-4": chapter(4, (False, False, False), main_date="2099-01-01"),
    }
    viewer = {"authenticated": True, "user_id": 42, "role": "guest", "app_access": True}
    fetches = []
    monkeypatch.setattr(catalog, "viewer_from_request", lambda _request: viewer)
    monkeypatch.setattr(catalog, "viewer_fast_access_profile", lambda v, *_a: dict(v))
    monkeypatch.setattr(catalog, "get_chapter_by_id", lambda cid, **_kw: rows.get(cid))
    monkeypatch.setattr(catalog, "get_novel_by_id", lambda nid, **_kw: book if nid == "1" else None)
    monkeypatch.setattr(catalog, "get_novel_by_slug", lambda slug, **_kw: book if slug == "test-book" else None)
    monkeypatch.setattr(catalog, "get_novel_chapters", lambda *_a, **_kw: list(rows.values()))
    monkeypatch.setattr(catalog, "get_chapters_for_novel_ids", lambda *_a: list(rows.values()))
    monkeypatch.setattr(catalog, "get_all_novels", lambda **_kw: [book])
    monkeypatch.setattr(catalog, "get_fox", lambda: {})
    def fetch(url):
        fetches.append(url)
        return {"content_html": "<p>CHAPTER_TEXT</p>"}, ""
    monkeypatch.setattr(catalog, "fetch_chapter_content", fetch)
    monkeypatch.setattr(catalog, "settings", SimpleNamespace(**{
        key: getattr(catalog.settings, key) for key in
        ("main_group_invite_url", "miniapp_telegram_link", "normalized_traveler_chat_id", "normalized_keeper_chat_id")
    }, boosty_traveler_url="https://boosty.to/test/traveler", boosty_keeper_url="https://boosty.to/test/keeper"))
    return SimpleNamespace(client=TestClient(app), book=book, rows=rows, viewer=viewer, fetches=fetches)


def soup(response):
    assert response.status_code == 200
    return BeautifulSoup(response.text, "html.parser")


def test_missing_shared_chapter_uses_original_novel_toc_and_transient_notice(shared_reader):
    r = shared_reader
    link = r.client.get("/?startapp=chapter_1-254", follow_redirects=False)
    assert link.headers["location"] == "/chapter/1-254?shared=1"
    result = r.client.get(link.headers["location"], follow_redirects=False)
    assert result.status_code == 303
    assert result.headers["location"] == "/novel/test-book?notice=chapter-not-found"
    page = soup(r.client.get(result.headers["location"]))
    assert page.select_one("[data-novel-page]")
    toast = page.select_one("[data-chapter-missing-notice]")
    assert toast.get_text(strip=True) == "Такой главы не существует"
    assert toast["role"] == "status"
    assert not soup(r.client.get("/novel/test-book")).select_one("[data-chapter-missing-notice]")
    assert not r.fetches


def test_unknown_or_hidden_novel_redirects_to_library_without_revealing_hidden_novel(shared_reader):
    r = shared_reader
    absent = r.client.get("/chapter/999-254?shared=1", follow_redirects=False)
    assert absent.headers["location"] == "/library?notice=chapter-not-found"
    assert soup(r.client.get(absent.headers["location"])).select_one("[data-chapter-missing-notice]")
    r.book["miniapp_visible"] = False
    hidden = r.client.get("/chapter/1-1?shared=1", follow_redirects=False)
    assert hidden.headers["location"] == absent.headers["location"]
    assert not r.fetches


def test_missing_direct_link_to_known_novel_also_redirects(shared_reader):
    r = shared_reader
    result = r.client.get("/chapter/1-254", follow_redirects=False)
    assert result.status_code == 303
    assert result.headers["location"] == "/novel/test-book?notice=chapter-not-found"


@pytest.mark.parametrize("role,cid,traveler,keeper", [
    ("guest","1-2",True,True),
    ("guest","1-3",False,True),
    ("traveler","1-3",False,True),
    ("guest","1-4",False,False),
    ("keeper","1-4",False,False),
])
def test_existing_closed_shared_chapter_shows_only_appropriate_paywall(shared_reader, role, cid, traveler, keeper):
    r = shared_reader
    r.viewer["role"] = role
    page = soup(r.client.get("/chapter/"+cid+"?shared=1", follow_redirects=False))
    assert page.select_one('[data-chapter-page][data-is-locked="true"]')
    assert page.select_one(".chapter-paywall")
    assert not page.select_one("[data-chapter-missing-notice]")
    assert bool(page.select_one("[data-paywall-unlock-open]")) == (traveler or keeper)
    assert bool(page.select_one(".chapter-access-purchase-traveler")) == traveler
    assert bool(page.select_one(".chapter-access-purchase-keeper")) == keeper
    assert page.select_one(".chapter-access-secondary-button")["href"] == "/novel/test-book"
    assert "CHAPTER_TEXT" not in page.get_text()
    assert not r.fetches


def test_permanently_locked_shared_chapter_does_not_sell_subscription(shared_reader):
    r = shared_reader
    r.book.update(publication_model="locked", free_limit=1, traveler_limit=1, keeper_limit=2)
    r.rows["1-4"] = chapter(4, (False, False, False))
    page = soup(r.client.get("/chapter/1-4?shared=1"))
    assert page.select_one('[data-chapter-page][data-is-locked="true"]')
    assert "не входит в доступ по обычным подпискам" in page.get_text()
    assert not page.select_one("[data-paywall-unlock-open]")
    assert not r.fetches


def test_existing_open_shared_chapter_reads_normally(shared_reader):
    r = shared_reader
    r.viewer["role"] = "keeper"
    page = soup(r.client.get("/chapter/1-3?shared=1"))
    assert page.select_one('[data-chapter-page][data-is-locked="false"]')
    assert "CHAPTER_TEXT" in page.get_text()
    assert len(r.fetches) == 1


def test_auth_still_precedes_chapter_lookup(shared_reader, monkeypatch):
    r = shared_reader
    r.viewer["app_access"] = False
    monkeypatch.setattr(catalog, "get_chapter_by_id", lambda *_a, **_kw: pytest.fail("lookup before auth"))
    page = soup(r.client.get("/chapter/1-254?shared=1"))
    assert page.select_one("[data-app-access-gate]")
    assert not page.select_one("[data-chapter-missing-notice]")


def test_database_failure_is_not_mislabeled_as_missing_chapter(shared_reader, monkeypatch):
    from app.database import SupabaseError
    def failure(*_a, **_kw):
        raise SupabaseError("database down")
    monkeypatch.setattr(catalog, "get_chapter_by_id", failure)
    result = TestClient(app, raise_server_exceptions=False).get("/chapter/1-254?shared=1", follow_redirects=False)
    assert result.status_code >= 500
    assert "chapter-not-found" not in result.headers.get("location", "")
