"""Access-decision matrix for app/services/access.py.

This is the single place that decides whether a viewer may read a chapter or
see a novel, so a regression here is a direct revenue/paywall leak (as
happened once already with the cross-novel has_full_book_access bug). These
tests pin down the documented rules in _decide_chapter_access_raw's
docstring:

- Gift novels remain visible as cards for subscription upsell, while their
  chapters require Traveler/Keeper access.
- Premium dates alone do not open chapters; synchronized access boundaries do.
- Keeper reads chapters once premium_release_date has passed.
- A full-book entitlement reads every translated chapter of that novel.
- Everyone may read chapters once free_release_date has passed.
- Hidden chapter rows fail closed for ordinary users.
"""

from __future__ import annotations

from app.services.access import (
    _decide_chapter_access_raw,
    can_view_novel_for_profile,
    normalize_required_role,
    novel_is_gift,
    viewer_can_access_required_role,
)

PAST = "2000-01-01"
FUTURE = "2999-01-01"


def make_chapter(**overrides):
    base = {
        "is_visible": True,
        "translation_date": PAST,
        "access_level": "guest",
        "free_release_date": PAST,
        "premium_release_date": PAST,
        "telegraph_free_url": "https://telegra.ph/free",
        "telegraph_premium_url": "https://telegra.ph/premium",
        "telegraph_url": "https://telegra.ph/legacy",
    }
    base.update(overrides)
    return base


def make_novel(**overrides):
    base = {"post_icons": "", "access_model": ""}
    base.update(overrides)
    return base


def make_profile(role="guest", has_full_book_access=False):
    return {"role": role, "has_full_book_access": has_full_book_access}


GIFT_NOVEL = make_novel(post_icons="🎁 популярное")


# ---------------------------------------------------------------------------
# Small helpers used throughout the access decision
# ---------------------------------------------------------------------------

def test_novel_is_gift_detects_emoji_marker():
    assert novel_is_gift(make_novel(post_icons="🎁"))
    assert not novel_is_gift(make_novel(post_icons="🔥 популярное"))


def test_novel_is_gift_ignores_legacy_access_model_fallback():
    assert not novel_is_gift(make_novel(access_model="BoostyOnly"))
    assert not novel_is_gift(make_novel(access_model="boosty only"))


def test_normalize_required_role_buckets():
    assert normalize_required_role("") == "guest"
    assert normalize_required_role("free") == "guest"
    assert normalize_required_role("subscriber") == "traveler"
    assert normalize_required_role("premium") == "keeper"
    assert normalize_required_role("странствующий") == "traveler"
    assert normalize_required_role("something unrecognized") == "keeper"


def test_viewer_can_access_required_role_uses_role_rank():
    assert viewer_can_access_required_role("keeper", "traveler")
    assert viewer_can_access_required_role("traveler", "traveler")
    assert not viewer_can_access_required_role("traveler", "keeper")
    assert not viewer_can_access_required_role("guest", "traveler")


def test_can_view_novel_for_profile_keeps_gift_card_visible_for_upsell():
    guest = make_profile(role="guest")
    traveler = make_profile(role="traveler")
    assert can_view_novel_for_profile(GIFT_NOVEL, guest)
    assert can_view_novel_for_profile(GIFT_NOVEL, traveler)


def test_can_view_novel_for_profile_non_gift_always_visible():
    novel = make_novel()
    assert can_view_novel_for_profile(novel, make_profile(role="guest"))


def test_can_view_novel_for_profile_full_book_access_bypasses_gift_gate():
    guest_with_entitlement = make_profile(role="guest", has_full_book_access=True)
    assert can_view_novel_for_profile(GIFT_NOVEL, guest_with_entitlement)


# ---------------------------------------------------------------------------
# _decide_chapter_access_raw: the core paywall decision
# ---------------------------------------------------------------------------

def test_hidden_chapter_denied_for_ordinary_viewer():
    chapter = make_chapter(is_visible=False)
    decision = _decide_chapter_access_raw(chapter, make_novel(), make_profile(role="guest"))
    assert decision.status == "hidden"
    assert not decision.allowed


def test_hidden_chapter_visible_to_keeper():
    chapter = make_chapter(is_visible=False)
    decision = _decide_chapter_access_raw(chapter, make_novel(), make_profile(role="keeper"))
    assert decision.status != "hidden"


def test_hidden_chapter_visible_with_full_book_access():
    chapter = make_chapter(is_visible=False)
    profile = make_profile(role="guest", has_full_book_access=True)
    decision = _decide_chapter_access_raw(chapter, make_novel(), profile)
    assert decision.status != "hidden"


def test_real_source_is_translation_evidence_without_legacy_date():
    chapter = make_chapter(translation_date="")
    decision = _decide_chapter_access_raw(chapter, make_novel(), make_profile(role="keeper"))
    assert decision.status == "public_open"
    assert decision.allowed


def test_full_book_access_opens_translated_chapter_preferring_premium_url():
    chapter = make_chapter()
    profile = make_profile(role="guest", has_full_book_access=True)
    decision = _decide_chapter_access_raw(chapter, make_novel(), profile)
    assert decision.status == "full_book_entitlement"
    assert decision.allowed
    assert decision.url == "https://telegra.ph/premium"


def test_full_book_access_falls_back_to_public_url_when_no_premium_source():
    chapter = make_chapter(telegraph_premium_url="")
    profile = make_profile(role="guest", has_full_book_access=True)
    decision = _decide_chapter_access_raw(chapter, make_novel(), profile)
    assert decision.status == "full_book_entitlement"
    assert decision.url == "https://telegra.ph/free"


def test_full_book_purchase_opens_gift_novel_too():
    profile = make_profile(role="guest", has_full_book_access=True)
    decision = _decide_chapter_access_raw(make_chapter(), GIFT_NOVEL, profile)
    assert decision.status == "full_book_entitlement"
    assert decision.allowed


def test_chapter_purchase_opens_only_owned_chapter():
    chapter = make_chapter(chapter_id="501-12")
    owned = make_profile(role="guest") | {"chapter_entitlements": ["501-12"]}
    other = make_profile(role="guest") | {"chapter_entitlements": ["501-11"]}
    assert _decide_chapter_access_raw(chapter, GIFT_NOVEL, owned).status == "chapter_entitlement"
    assert not _decide_chapter_access_raw(chapter, GIFT_NOVEL, other).allowed


def test_full_book_access_without_any_source_falls_through_instead_of_granting():
    """A full_book_access grant never fabricates a URL: with no source at all
    the decision must still be a denial, not `allowed=True, url=""`."""
    chapter = make_chapter(telegraph_premium_url="", telegraph_free_url="", telegraph_url="")
    profile = make_profile(role="guest", has_full_book_access=True)
    decision = _decide_chapter_access_raw(chapter, make_novel(), profile)
    assert not decision.allowed
    assert not decision.url


def test_gift_novel_denies_guest_without_full_book_access():
    decision = _decide_chapter_access_raw(make_chapter(), GIFT_NOVEL, make_profile(role="guest"))
    assert decision.status == "book_access_denied"
    assert not decision.allowed
    assert decision.required_role == "traveler"


def test_gift_novel_open_chapter_readable_by_traveler():
    decision = _decide_chapter_access_raw(make_chapter(), GIFT_NOVEL, make_profile(role="traveler"))
    assert decision.status == "subscription_open"
    assert decision.allowed


def test_keeper_reads_premium_ready_chapter():
    chapter = make_chapter(premium_release_date=PAST, free_release_date=FUTURE)
    decision = _decide_chapter_access_raw(chapter, make_novel(), make_profile(role="keeper"))
    assert decision.status == "premium_open"
    assert decision.allowed
    assert decision.url == "https://telegra.ph/premium"


def test_traveler_does_not_get_early_premium_access():
    """Traveler only gains gift-novel visibility; a premium release date must
    not open the chapter for them ahead of the free release date."""
    chapter = make_chapter(premium_release_date=PAST, free_release_date=FUTURE)
    decision = _decide_chapter_access_raw(chapter, make_novel(), make_profile(role="traveler"))
    assert not decision.allowed
    assert decision.status != "premium_open"


def test_anyone_reads_after_free_release_date():
    chapter = make_chapter(free_release_date=PAST, premium_release_date=FUTURE)
    for role in ("guest", "traveler", "keeper"):
        decision = _decide_chapter_access_raw(chapter, make_novel(), make_profile(role=role))
        assert decision.status == "public_open", role
        assert decision.allowed, role


def test_keeper_sees_premium_scheduled_before_release():
    chapter = make_chapter(premium_release_date=FUTURE, free_release_date=FUTURE)
    decision = _decide_chapter_access_raw(chapter, make_novel(), make_profile(role="keeper"))
    assert decision.status == "premium_scheduled"
    assert not decision.allowed
    assert decision.release_date == FUTURE


def test_guest_sees_closed_boundary_when_source_is_outside_synced_ranges():
    chapter = make_chapter(free_release_date=FUTURE, premium_release_date=FUTURE)
    decision = _decide_chapter_access_raw(chapter, make_novel(), make_profile(role="guest"))
    assert decision.status == "premium_scheduled"
    assert not decision.allowed
    assert decision.release_date == FUTURE


def test_guest_sees_no_content_source_when_nothing_is_scheduled_or_linked():
    chapter = make_chapter(
        free_release_date=FUTURE,
        premium_release_date=FUTURE,
        telegraph_free_url="",
        telegraph_premium_url="",
        telegraph_url="",
    )
    decision = _decide_chapter_access_raw(chapter, make_novel(), make_profile(role="guest"))
    assert decision.status == "no_content_source"
    assert not decision.allowed


def test_subscription_lookup_outage_is_not_a_confirmed_denial(monkeypatch):
    from app.services import auth
    from fastapi import HTTPException
    import pytest
    monkeypatch.setattr(auth, "supabase_ready", lambda: True)
    def unavailable(*args, **kwargs):
        raise RuntimeError("database temporarily unavailable")
    monkeypatch.setattr(auth, "db_select", unavailable)
    with pytest.raises(HTTPException) as exc:
        auth.get_active_external_subscriptions(42)
    assert exc.value.status_code == 503


def test_unverified_reader_sees_only_initial_loading_gate(monkeypatch):
    from app.application import app
    from app.routers import catalog
    from fastapi.testclient import TestClient
    from bs4 import BeautifulSoup
    import pytest
    monkeypatch.setattr(catalog, "get_fox", lambda: {})
    monkeypatch.setattr(catalog, "get_chapter_by_id", lambda *_: pytest.fail("protected content lookup before auth"))
    response = TestClient(app, base_url="https://testserver").get("/chapter/1-1")
    assert response.status_code == 200
    soup = BeautifulSoup(response.text, "html.parser")
    assert not soup.select_one('[data-gate-view="loading"]').has_attr("hidden")
    assert soup.select_one('[data-gate-view="denied"]').has_attr("hidden")
    assert soup.select_one('[data-gate-view="error"]').has_attr("hidden")


def test_library_role_counts_cache_invalidates_sources_and_date(monkeypatch):
    from app.services import reader
    from app.cache import app_cache

    app_cache.clear("catalog")
    calls = []
    monkeypatch.setattr(reader, "catalog_cache_ttl", lambda: 60)
    monkeypatch.setattr(reader, "today_iso", lambda: "2026-12-13")
    def count(chapters, novel):
        calls.append(chapters)
        return {"free_chapters_count": 1, "traveler_chapters_count": 2, "keeper_chapters_count": 3}
    monkeypatch.setattr(reader, "source_backed_access_counts", count)
    novel = {"id": 91827, "available_chapters_count": 1}
    chapters = [{"chapter_id": "91827-1", "telegraph_url": "https://telegra.ph/test"}]
    try:
        assert reader.source_backed_access_counts_for_profile(chapters, novel, make_profile())["available_chapters_count"] == 1
        novel["available_chapters_count"] = 3
        assert reader.source_backed_access_counts_for_profile(chapters, novel, make_profile("keeper"))["available_chapters_count"] == 3
        assert len(calls) == 1
        chapters[0]["telegraph_url"] = ""
        reader.source_backed_access_counts_for_profile(chapters, novel, make_profile())
        assert len(calls) == 2
        monkeypatch.setattr(reader, "today_iso", lambda: "2026-12-14")
        reader.source_backed_access_counts_for_profile(chapters, novel, make_profile())
        assert len(calls) == 3
    finally:
        app_cache.clear("catalog")


def test_complete_library_snapshot_does_not_show_missing_chapters():
    from app.services.reader import prepare_library_novels_for_access

    novel = {"id": 91828, "novel_id": 91828, "title": "Test", "free_chapters_count": 7,
             "traveler_chapters_count": 7, "keeper_chapters_count": 7, "total_chapters": 7}
    [item] = prepare_library_novels_for_access([novel], [], {"__fast_access_profile": make_profile()},
                                               complete_chapter_snapshot=True)
    assert item["available_chapters_count"] == 0
    assert item["free_chapters_count"] == 0
    assert item["keeper_chapters_count"] == 0
