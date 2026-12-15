"""Original-extra summaries on both public catalog surfaces."""
import pytest

from app.services.reader import library_crm_metadata, prepare_library_novels_for_access
from app.services.catalog import adapt_novel_from_db
from tests.test_crm_v20 import novel, chapter

OPEN = (True, True, True)
SUB = (False, True, True)
KEEPER = (False, False, True)
CLOSED = (False, False, False)


def metadata(book, rows, role="guest", **profile):
    return library_crm_metadata(book, rows, {"role": role, "app_access": True, **profile})


@pytest.mark.parametrize("role", ["guest", "traveler", "keeper"])
def test_paid_extras_are_identical_for_all_levels_and_parts_count_once(role):
    book = novel("gradual", 79, (79, 82, 82))
    rows = [chapter(80, SUB, extra=True),
            chapter(81, KEEPER, extra=True, part=1),
            chapter(81, KEEPER, extra=True, part=2, row=82),
            chapter(82, KEEPER, extra=True, row=83)]
    result = metadata(book, rows + [rows[1]], role)
    assert result["library_extra_labels"] == ["🎁 Экстры · 🌱 1 из 3 · 📜 3 из 3"]
    assert result["crm_extras_count"] == 3
    assert result["subscription_extras_traveler_available_count"] == 1
    assert result["subscription_extras_keeper_available_count"] == 3


def test_free_extras_and_partial_publication_require_all_parts():
    book = novel("gradual", 2, (2, 5, 5), access_model="🧲 Mini")
    rows = [chapter(3, OPEN, extra=True), chapter(4, OPEN, extra=True, part=1),
            chapter(4, KEEPER, extra=True, part=2), chapter(5, CLOSED, extra=True)]
    assert metadata(book, rows)["library_extra_labels"] == ["Экстры · 1 из 3"]
    all_open = [chapter(3, OPEN, extra=True), chapter(4, OPEN, extra=True, part=1),
                chapter(4, OPEN, extra=True, part=2), chapter(5, OPEN, extra=True)]
    assert metadata(book, all_open)["library_extra_labels"] == ["Экстры · 3"]


def test_mixed_categories_one_line_each_and_restricted_counts():
    book = novel("gradual", 2, (2, 4, 4), access_model="🧲 Mini")
    rows = [chapter(3, OPEN, extra=True), chapter(4, SUB, extra=True),
            chapter(5, CLOSED, extra=True, part=1), chapter(5, CLOSED, extra=True, part=2),
            chapter(6, CLOSED, extra=True)]
    expected = ["Экстры · 1", "🎁 Экстры · 🌱 1 из 1 · 📜 1 из 1", "🔒 Экстры · 2"]
    for role in ("guest", "traveler", "keeper"):
        assert metadata(book, rows, role, has_full_book_access=True)["library_extra_labels"] == expected
    locked = novel("locked", 30, (10, 10, 20))
    assert metadata(locked, [chapter(31, CLOSED, extra=True), chapter(32, CLOSED, extra=True)])["library_extra_labels"] == ["🔒 Экстры · 2"]


def test_subscription_unreleased_source_and_snapshot_safety():
    book = novel("gradual", 2, (2, 5, 5))
    rows = [chapter(3, SUB, extra=True, part=1),
            chapter(3, CLOSED, extra=True, part=2, main_date="2020-01-01"),
            chapter(4, CLOSED, extra=True, source=False), chapter(5, SUB, extra=True)]
    assert metadata(book, rows)["library_extra_labels"] == ["🎁 Экстры · 🌱 1 из 3 · 📜 1 из 3"]
    stale = dict(rows[0], crm_snapshot_id=9)
    inactive = dict(rows[0], crm_active=False)
    assert metadata(book, [stale, inactive, chapter(1, OPEN)])["library_extra_labels"] == []
    assert metadata(book, [])["library_extra_labels"] == []
    assert metadata(book, rows, "keeper", app_access=False)["library_extra_labels"] == metadata(book, rows)["library_extra_labels"]


def test_main_chapter_counts_keep_publication_row_semantics():
    book = novel("gradual", 2, (2, 4, 4))
    book["translated_original_chapters"] = 4
    book["total_chapters"] = 4
    rows = [chapter(1, OPEN), chapter(2, OPEN), chapter(3, SUB, extra=True, part=1),
            chapter(3, SUB, extra=True, part=2), chapter(4, KEEPER, extra=True)]
    result = prepare_library_novels_for_access([adapt_novel_from_db(book)], rows,
        {"__fast_access_profile": {"role": "guest", "app_access": True}},
        complete_chapter_snapshot=True)[0]
    assert result["free_chapters_count"] == 2
    assert result["traveler_display_count"] == 4
    assert result["keeper_chapters_count"] == 5
    assert result["crm_original_count"] == 4
    assert result["crm_extras_count"] == 2
    assert result["library_extra_labels"] == ["🎁 Экстры · 🌱 1 из 2 · 📜 2 из 2"]
