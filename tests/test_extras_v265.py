from app.services import access, catalog, sync, reader
from tests.test_access import make_chapter, make_novel, make_profile, PAST, FUTURE

def test_main_release_extras_open_for_both_subscriptions_never_guest():
    row = make_chapter(is_extra=True, chapter_id="1-1", novel_id=1)
    novel = make_novel()
    for role, expected in (("guest", False), ("traveler", True), ("keeper", True)):
        decision = access.decide_chapter_access(row, novel, make_profile(role))
        assert decision.allowed is expected
        assert bool(decision.url) is expected
        if not expected:
            assert decision.status == "extra_subscription_required"
            copy = access.access_paywall_copy(decision, novel, make_profile(role), row)
            assert copy["show_traveler_purchase"] and copy["show_keeper_purchase"]
            assert "В свободный доступ она не выйдет" in copy["description"]
    assert not access.chapter_guest_free_url(row, novel)
    assert not access.chapter_content_url_for_role(row, "guest", novel)

def test_extra_early_date_preserves_keeper_early_access_and_stale_flags_do_not_leak():
    row = make_chapter(is_extra=True, free_release_date=FUTURE, premium_release_date=PAST,
                       traveler_access=True, keeper_access=True)
    novel = make_novel()
    assert access.decide_chapter_access(row, novel, make_profile("keeper")).allowed
    for role in ("guest", "traveler"):
        decision = access.decide_chapter_access(row, novel, make_profile(role))
        assert not decision.allowed and not decision.url
        assert decision.status == "extra_early_access"
        copy = access.access_paywall_copy(decision, novel, make_profile(role), row)
        assert not copy["show_traveler_purchase"] and copy["show_keeper_purchase"]
        assert "В свободный доступ" not in copy["description"]
    row["premium_release_date"] = FUTURE
    assert not access.decide_chapter_access(row, novel, make_profile("keeper")).allowed

def test_undated_extra_not_opened_by_novel_status_range():
    row = make_chapter(is_extra=True, chapter_id="1-2", chapter_no=2,
                       free_release_date=None, premium_release_date=None,
                       traveler_access=False, keeper_access=False)
    novel = make_novel(traveler_access_through="2", keeper_access_through="2")
    prepared = access.apply_novel_status_access_boundaries([row], novel)[0]
    for role in ("guest", "traveler", "keeper"):
        assert not access.decide_chapter_access(prepared, novel, make_profile(role)).allowed

def test_renamed_crm_fields_take_precedence_and_legacy_flag_is_not_reset():
    for normalizer in (sync.normalize_chapter_row, catalog.normalize_chapter_row):
        row = normalizer({"NovelID": 1, "ChapterID": "1-1", "ChapterNo": 1,
                          "MainReleaseDate": PAST, "FreeReleaseDate": FUTURE,
                          "EarlyAccessReleaseDate": "", "PremiumReleaseDate": PAST,
                          "IsExtra": True})
        assert row["is_extra"] is True
        assert row["free_release_date"] == PAST and row["premium_release_date"] is None
        assert "is_extra" not in normalizer({"NovelID": 1, "ChapterID": "1-1", "ChapterNo": 1})

def test_library_counts_extra_as_paid_and_toc_keeps_marker():
    novel = make_novel(novel_id=1)
    regular = make_chapter(chapter_id="1-1", chapter_no=1, novel_id=1)
    extra = make_chapter(chapter_id="1-2", chapter_no=2, novel_id=1, is_extra=True)
    counts = reader.source_backed_access_counts([regular, extra], novel)
    assert counts == {"free_chapters_count": 1, "traveler_chapters_count": 2, "keeper_chapters_count": 2}
    summary = reader.finalize_novel_access_summary(dict(counts, display_chapters_count=2, has_subscription_extras=True))
    assert summary["traveler_display_count"] == 2 and not summary["all_chapters_free"]
    item = reader.prepare_chapter_for_access_template(extra, novel, make_profile())
    assert item["is_extra"] and not item["is_available"]
    assert item["toc_date_label"] == "По подписке"

def test_personal_book_entitlement_stays_intact():
    row = make_chapter(is_extra=True)
    assert access.decide_chapter_access(row, make_novel(), make_profile(has_full_book_access=True)).allowed

def test_noncontiguous_extra_does_not_open_next_normal_chapter_by_counter():
    regular = make_chapter(chapter_id="1-1", chapter_no=1, traveler_access=True)
    future = make_chapter(chapter_id="1-2", chapter_no=2, free_release_date=FUTURE,
                          premium_release_date=FUTURE, traveler_access=False, keeper_access=False)
    extra = make_chapter(chapter_id="1-80", chapter_no=80, is_extra=True)
    novel = make_novel(free_chapters_count=1, traveler_chapters_count=2, keeper_chapters_count=2)
    effective = access.apply_novel_status_access_boundaries([regular, future, extra], novel)
    for role in ("guest", "traveler", "keeper"):
        assert not access.decide_chapter_access(effective[1], novel, make_profile(role)).allowed
