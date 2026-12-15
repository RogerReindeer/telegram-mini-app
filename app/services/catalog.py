from __future__ import annotations

import logging
import re
from typing import Any

from ..database import db_select, supabase_ready
from ..cache import cache_get_or_set, catalog_cache_ttl
from ..utils import chapter_id_matches_parts, normalize_part_no_for_storage, parse_chapter_id
from .reader import (
    clean_value,
    to_int,
    to_float,
    to_bool,
    parse_date,
    normalize_slug,
    is_date_open,
    chapter_display_title,
    parse_chapter_no_number,
)
from .sync import parse_iso_datetime
from .telegraph import resolve_external_image_url
from .access import normalize_readable_chapter_source

logger = logging.getLogger("zefirki.catalog.service")

NOVEL_TABLE_COLUMNS = {
    "novel_id", "code", "novel_short", "title_ru", "title_en", "title_original",
    "original_language", "post_icons", "status", "access_model", "schedule_mode",
    "early_access_mode", "release_year", "author_original", "author_latin",
    "author_cyrillic", "author_translated", "cover_url", "description",
    "top_description", "bottom_description", "miniapp_tags", "tags_tg_catalog",
    "tags_app_catalog", "miniapp_visible", "total_chapters", "translated_chapters",
    "free_chapters", "subscriber_chapters", "keeper_chapters",
    "early_access_chapters", "release_free_count", "premium_lead_weeks",
    "premium_count", "keeper_extra_chapters", "traveler_access_through",
    "keeper_access_through", "progress_percent", "source_url_novelupdates",
    "source_url_official", "source_chapter_url", "telegram_post_url", "boosty_url",
    "boosty_premium_url", "telegraph_catalog_url",
}

CHAPTER_TABLE_COLUMNS = {
    "chapter_id", "novel_id", "volume_no", "volume_title", "chapter_no",
    "source_chapter_no", "part_no", "chapter_title", "planned_translation_date", "translation_date",
    "free_release_date", "premium_release_date", "is_extra", "prepared_platforms",
    "scheduled_platforms", "publishing_platforms", "telegraph_premium_url",
    "telegraph_premium_code", "telegraph_free_url", "telegraph_free_code",
    "traveler_access", "traveler_access_source", "keeper_access",
    "keeper_access_order", "keeper_access_source", "qa_status",
}

FOX_TABLE_COLUMNS = {"name", "url"}

KEY_MAP_NOVEL = {
    "NovelID": "novel_id", "Code": "code", "NovelShort": "novel_short",
    "TitleRU": "title_ru", "TitleRu": "title_ru", "TitleEN": "title_en",
    "TitleOriginal": "title_original", "OriginalLanguage": "original_language",
    "PostIcons": "post_icons", "Status": "status", "AccessModel": "access_model",
    "ScheduleMode": "schedule_mode", "EarlyAccessMode": "early_access_mode",
    "ReleaseYear": "release_year", "AuthorOriginal": "author_original",
    "AuthorLatin": "author_latin", "AuthorCyrillic": "author_cyrillic",
    "AuthorTranslated": "author_translated", "CoverURL": "cover_url",
    "Description": "description", "TopDescription": "top_description",
    "BottomDescription": "bottom_description", "MiniAppTags": "miniapp_tags",
    "TagsTGCatalog": "tags_tg_catalog", "TagsAppCatalog": "tags_app_catalog",
    "MiniAppVisible": "miniapp_visible", "TotalChapters": "total_chapters",
    "TranslatedChapters": "translated_chapters", "FreeChapters": "free_chapters",
    "SubscriberChapters": "subscriber_chapters", "KeeperChapters": "keeper_chapters",
    "EarlyAccessChapters": "early_access_chapters",
    "ReleaseFreeCount": "release_free_count", "PremiumLeadWeeks": "premium_lead_weeks",
    "PremiumCount": "premium_count", "KeeperExtraChapters": "keeper_extra_chapters",
    "TravelerAccessThrough": "traveler_access_through",
    "KeeperAccessThrough": "keeper_access_through",
    "ProgressPercent": "progress_percent",
    "SourceURLNovelupdates": "source_url_novelupdates", "SourceURLOfficial": "source_url_official",
    "SourceChapterURL": "source_chapter_url", "TelegramPostURL": "telegram_post_url",
    "BoostyURL": "boosty_url", "BoostyPremiumURL": "boosty_premium_url",
    "TelegraphCatalogURL": "telegraph_catalog_url",
}

KEY_MAP_CHAPTER = {
    "ChapterID": "chapter_id", "NovelID": "novel_id", "VolumeNo": "volume_no",
    "VolumeTitle": "volume_title", "ChapterNo": "chapter_no",
    "SourceChapterNo": "source_chapter_no", "PartNo": "part_no",
    "ChapterTitle": "chapter_title", "PlannedTranslationDate": "planned_translation_date",
    "TranslationDate": "translation_date", "FreeReleaseDate": "free_release_date",
    "PremiumReleaseDate": "premium_release_date", "MainReleaseDate": "free_release_date",
    "EarlyAccessReleaseDate": "premium_release_date", "main_release_date": "free_release_date",
    "early_access_release_date": "premium_release_date", "IsExtra": "is_extra", "PreparedPlatforms": "prepared_platforms",
    "ScheduledPlatforms": "scheduled_platforms", "PublishingPlatforms": "publishing_platforms",
    "TelegraphPremiumURL": "telegraph_premium_url",
    "TeletypePremiumLink": "_teletype_premium_link",
    "TeletypePremiumURL": "_teletype_premium_link",
    "TelegraphPremiumCode": "telegraph_premium_code", "TelegraphFreeURL": "telegraph_free_url",
    "TelegraphFreeCode": "telegraph_free_code",
    "TeletypeFreeLink": "_teletype_free_link",
    "TeletypeFreeURL": "_teletype_free_link",
    "TravelerAccess": "traveler_access", "TravelerAccessSource": "traveler_access_source",
    "KeeperAccess": "keeper_access", "KeeperAccessOrder": "keeper_access_order",
    "KeeperAccessSource": "keeper_access_source", "QAStatus": "qa_status",
}

KEY_MAP_FOX = {
    "Name": "name",
    "name": "name",
    "Название": "name",
    "Fox": "name",
    "fox": "name",
    "URL": "url",
    "Url": "url",
    "url": "url",
    "Ссылка": "url",
    "ImageURL": "url",
    "ImageUrl": "url",
}

def normalize_dict_keys(row: dict, key_map: dict[str, str]) -> dict:
    normalized = {key_map.get(key, key): value for key, value in row.items()}
    for modern, target in (("MainReleaseDate", "free_release_date"), ("EarlyAccessReleaseDate", "premium_release_date"), ("main_release_date", "free_release_date"), ("early_access_release_date", "premium_release_date")):
        if modern in row and modern in key_map:
            normalized[target] = row[modern]
    return normalized


def filter_columns(row: dict, allowed_columns: set[str]) -> dict:
    return {key: value for key, value in row.items() if key in allowed_columns}


def _normalize_text_list(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, (list, tuple, set)):
        raw = value
    else:
        raw = re.split(r"[\n,;]+", clean_value(value))
    result = []
    seen = set()
    for item in raw:
        text = clean_value(item)
        key = text.casefold()
        if text and key not in seen:
            seen.add(key)
            result.append(text)
    return result


def normalize_novel_row(row: dict) -> dict:
    row = normalize_dict_keys(row, KEY_MAP_NOVEL)
    novel_id = to_int(row.get("novel_id"), 0)
    code = clean_value(row.get("code")) or str(novel_id)
    title_ru = clean_value(row.get("title_ru"))
    novel_short = clean_value(row.get("novel_short"))

    normalized = {
        "novel_id": novel_id,
        "code": code,
        "novel_short": novel_short or None,
        "title_ru": title_ru or novel_short or code,
        "title_en": clean_value(row.get("title_en")) or None,
        "title_original": clean_value(row.get("title_original")) or None,
        "original_language": clean_value(row.get("original_language")) or None,
        "post_icons": clean_value(row.get("post_icons")) or None,
        "status": clean_value(row.get("status")) or None,
        "access_model": clean_value(row.get("access_model")) or None,
        "schedule_mode": clean_value(row.get("schedule_mode")) or None,
        "early_access_mode": clean_value(row.get("early_access_mode")) or None,
        "release_year": to_int(row.get("release_year"), 0) or None,
        "author_original": clean_value(row.get("author_original")) or None,
        "author_latin": clean_value(row.get("author_latin")) or None,
        "author_cyrillic": clean_value(row.get("author_cyrillic")) or None,
        "author_translated": clean_value(row.get("author_translated")) or None,
        "cover_url": resolve_external_image_url(row.get("cover_url")) or None,
        "description": clean_value(row.get("description")) or None,
        "top_description": clean_value(row.get("top_description")) or None,
        "bottom_description": clean_value(row.get("bottom_description")) or None,
        "miniapp_tags": _normalize_text_list(row.get("miniapp_tags")),
        "tags_tg_catalog": clean_value(row.get("tags_tg_catalog")) or None,
        "tags_app_catalog": _normalize_text_list(row.get("tags_app_catalog")),
        "miniapp_visible": to_bool(row.get("miniapp_visible"), True),
        "total_chapters": max(0, to_int(row.get("total_chapters"), 0)),
        "translated_chapters": max(0, to_int(row.get("translated_chapters"), 0)),
        "free_chapters": max(0, to_int(row.get("free_chapters"), 0)),
        "subscriber_chapters": max(0, to_int(row.get("subscriber_chapters"), 0)),
        "keeper_chapters": max(0, to_int(row.get("keeper_chapters"), 0)),
        "early_access_chapters": max(0, to_int(row.get("early_access_chapters"), 0)),
        "release_free_count": max(0, to_int(row.get("release_free_count"), 0)),
        "premium_lead_weeks": max(0, to_int(row.get("premium_lead_weeks"), 0)),
        "premium_count": max(0, to_int(row.get("premium_count"), 0)),
        "keeper_extra_chapters": max(0, to_int(row.get("keeper_extra_chapters"), 0)),
        "traveler_access_through": clean_value(row.get("traveler_access_through")) or None,
        "keeper_access_through": clean_value(row.get("keeper_access_through")) or None,
        "progress_percent": max(0.0, min(1.0, to_float(row.get("progress_percent"), 0.0))),
        "source_url_novelupdates": clean_value(row.get("source_url_novelupdates")) or None,
        "source_url_official": clean_value(row.get("source_url_official")) or None,
        "source_chapter_url": clean_value(row.get("source_chapter_url")) or None,
        "telegram_post_url": clean_value(row.get("telegram_post_url")) or None,
        "boosty_url": clean_value(row.get("boosty_url")) or None,
        "boosty_premium_url": clean_value(row.get("boosty_premium_url")) or None,
        "telegraph_catalog_url": clean_value(row.get("telegraph_catalog_url")) or None,
    }
    return filter_columns(normalized, NOVEL_TABLE_COLUMNS)


def normalize_chapter_row(row: dict) -> dict:
    row = normalize_dict_keys(row, KEY_MAP_CHAPTER)
    chapter_id = clean_value(row.get("chapter_id"))
    novel_id = to_int(row.get("novel_id"), 0)
    chapter_no = to_int(row.get("chapter_no"), 0)
    source_chapter_no_raw = clean_value(row.get("source_chapter_no"))
    parsed_id = parse_chapter_id(chapter_id)
    part_no = normalize_part_no_for_storage(chapter_id, row.get("part_no"))
    if source_chapter_no_raw:
        source_chapter_no = source_chapter_no_raw
    elif parsed_id:
        # Backward compatibility for older Google Apps Script payloads that did
        # not send SourceChapterNo/PartNo. In that case the stable ChapterID is
        # the only reliable semantic source for split rows like 2-52-2.
        source_chapter_no = str(parsed_id["chapter_no"])
    elif clean_value(row.get("chapter_no")):
        source_chapter_no = str(chapter_no)
    else:
        source_chapter_no = ""
    if novel_id <= 0 or chapter_no < 0:
        raise ValueError("novel_id должен быть положительным, а chapter_no должен быть неотрицательным целым числом")
    if not parsed_id or not chapter_id_matches_parts(chapter_id, novel_id, chapter_no, part_no, source_chapter_no):
        raise ValueError(
            f"chapter_id {chapter_id!r} не соответствует NovelID/ChapterNo/SourceChapterNo/PartNo. "
            "ChapterID — это стабильный уникальный ключ строки; он может быть NovelID-ChapterNo "
            "или NovelID-SourceChapterNo-PartNo. Например: 13-0, 31-2, 2-52-1, 2-52-2."
        )
    normalized = {
        "chapter_id": chapter_id,
        "novel_id": novel_id,
        "volume_no": to_int(row.get("volume_no"), 0) if clean_value(row.get("volume_no")) else None,
        "volume_title": clean_value(row.get("volume_title")) or None,
        "chapter_no": chapter_no,
        "source_chapter_no": source_chapter_no or str(chapter_no),
        "part_no": part_no,
        "chapter_title": clean_value(row.get("chapter_title")) or None,
        "planned_translation_date": parse_date(row.get("planned_translation_date")),
        "translation_date": parse_date(row.get("translation_date")),
        "free_release_date": parse_date(row.get("free_release_date")),
        "premium_release_date": parse_date(row.get("premium_release_date")),
        "prepared_platforms": clean_value(row.get("prepared_platforms")) or None,
        "scheduled_platforms": clean_value(row.get("scheduled_platforms")) or None,
        "publishing_platforms": clean_value(row.get("publishing_platforms")) or None,
        "telegraph_premium_url": clean_value(row.get("telegraph_premium_url")) or clean_value(row.get("_teletype_premium_link")) or None,
        "telegraph_premium_code": clean_value(row.get("telegraph_premium_code")) or None,
        "telegraph_free_url": clean_value(row.get("telegraph_free_url")) or clean_value(row.get("_teletype_free_link")) or None,
        "telegraph_free_code": clean_value(row.get("telegraph_free_code")) or None,
        "traveler_access": to_bool(row.get("traveler_access"), False),
        "traveler_access_source": clean_value(row.get("traveler_access_source")) or None,
        "keeper_access": to_bool(row.get("keeper_access"), False),
        "keeper_access_order": to_int(row.get("keeper_access_order"), 0) or None,
        "keeper_access_source": clean_value(row.get("keeper_access_source")) or None,
        "qa_status": to_bool(row.get("qa_status"), False),
    }
    if "is_extra" in row:
        flag = row.get("is_extra")
        if clean_value(flag) and not (to_bool(flag, False) or not to_bool(flag, True)):
            raise ValueError(f"{chapter_id}: IsExtra должен быть логическим флагом (TRUE/FALSE)")
        normalized["is_extra"] = to_bool(flag, False)
    return filter_columns(normalized, CHAPTER_TABLE_COLUMNS)


def adapt_novel_from_db(row: dict) -> dict:
    adapted = dict(row)
    adapted["crm_snapshot_id"] = to_int(row.get("crm_snapshot_id"), 0)
    novel_id = clean_value(row.get("novel_id"))
    short_title = clean_value(row.get("novel_short")) or clean_value(row.get("title_ru"))
    title_ru = clean_value(row.get("title_ru")) or short_title
    miniapp_tags_text = "\n".join(_normalize_text_list(row.get("miniapp_tags")))
    app_catalog_tags_text = "\n".join(_normalize_text_list(row.get("tags_app_catalog")))
    adapted.update({
        "id": novel_id,
        "slug": clean_value(row.get("code")) or normalize_slug(short_title or novel_id),
        "title": short_title,
        "short_title": short_title,
        "title_ru": title_ru,
        "full_title": title_ru,
        "title_en_original": clean_value(row.get("title_en")),
        "title_en": clean_value(row.get("title_en")),
        # MiniAppTags remains the detailed tag source for the novel/TOC page.
        "tags": miniapp_tags_text,
        # Library chips and library search use only MiniAppSettings.TagsForAppCatalog.
        "library_tags": app_catalog_tags_text,
        "is_visible": to_bool(row.get("miniapp_visible"), True) and row.get("crm_active") is not False,
        "translation_status": clean_value(row.get("status")),
        "sort_order": to_float(row.get("novel_id"), 999999),
        "free_chapters_count": to_int(row.get("free_chapters"), 0),
        "traveler_chapters_count": to_int(row.get("subscriber_chapters"), 0),
        "keeper_chapters_count": to_int(row.get("keeper_chapters"), 0),
        "available_chapters_count": 0,
        "display_chapters_count": to_int(row.get("total_chapters"), 0),
        "added_date": None,
        "translation_author": clean_value(row.get("author_translated")),
    })
    return adapted


def adapt_chapter_from_db(row: dict) -> dict:
    adapted = dict(row)
    adapted["crm_snapshot_id"] = to_int(row.get("crm_snapshot_id"), 0)
    chapter_id = clean_value(row.get("chapter_id"))
    free_url = clean_value(row.get("telegraph_free_url"))
    premium_url = clean_value(row.get("telegraph_premium_url"))
    # Telegraph*Code is CRM metadata, not a page URL.
    free_source = normalize_readable_chapter_source(free_url)
    premium_source = normalize_readable_chapter_source(premium_url)
    traveler_access_present = "traveler_access" in row
    keeper_access_present = "keeper_access" in row
    traveler_access = to_bool(row.get("traveler_access"), False)
    keeper_access = to_bool(row.get("keeper_access"), False)
    # NovelStatus has already decided both role boundaries during Excel sync.
    access_level = "guest" if traveler_access else "keeper"
    adapted.update({
        "chapter_code": chapter_id,
        "chapter_id": chapter_id,
        "source_chapter_no": clean_value(row.get("source_chapter_no")) or clean_value(row.get("chapter_no")),
        "part_no": clean_value(row.get("part_no")),
        "title": chapter_display_title(row),
        "sort_order": parse_chapter_no_number(row.get("chapter_no")),
        "is_visible": bool(free_source or premium_source) and row.get("crm_active") is not False,
        "access_level": access_level,
        "traveler_access": traveler_access,
        "traveler_access_source": clean_value(row.get("traveler_access_source")),
        "_traveler_access_field_present": traveler_access_present,
        "keeper_access": keeper_access,
        "_keeper_access_field_present": keeper_access_present,
        "telegraph_url": premium_source or free_source,
    })
    return adapted


def chapter_release_integrity_issues(chapter: dict) -> list[str]:
    """Return sync-time warnings for dangerous or inconsistent release rows.

    These warnings do not reject the row: MiniApp stays fail-closed and stores the
    data, while the sync result tells the editor what must be fixed in Excel.
    """
    issues: list[str] = []
    chapter_id = clean_value(chapter.get("chapter_id")) or "?"
    translated = bool(clean_value(chapter.get("translation_date")))
    free_date = clean_value(chapter.get("free_release_date"))
    premium_date = clean_value(chapter.get("premium_release_date"))
    free_url = normalize_readable_chapter_source(chapter.get("telegraph_free_url"))
    premium_url = normalize_readable_chapter_source(chapter.get("telegraph_premium_url"))



    # PremiumReleaseDate необязательна: ранний доступ Хранителя уже
    # синхронизирован из ReleaseSchedule в поле keeper_access.
    if free_url and not free_date and not to_bool(chapter.get("is_extra"), False):
        issues.append(f"{chapter_id}: есть бесплатная ссылка, но нет MainReleaseDate; бесплатный доступ закрыт")

    if free_date and not (free_url or (to_bool(chapter.get("is_extra"), False) and premium_url)):
        issues.append(f"{chapter_id}: назначена MainReleaseDate, но нет реального Telegraph/Teletype free URL")

    if premium_date and not (premium_url or (to_bool(chapter.get("is_extra"), False) and free_url)):
        issues.append(f"{chapter_id}: назначена EarlyAccessReleaseDate, но нет реального Telegraph/Teletype premium URL")

    if free_date and premium_date:
        try:
            premium_dt = parse_iso_datetime(premium_date)
            free_dt = parse_iso_datetime(free_date)
            if premium_dt and free_dt and premium_dt > free_dt:
                issues.append(f"{chapter_id}: EarlyAccessReleaseDate позже MainReleaseDate")
        except Exception:
            issues.append(f"{chapter_id}: не удалось сравнить даты релизов")

    return issues

def normalize_fox_name(value: Any) -> str:
    name = clean_value(value)

    if not name:
        return ""

    # В листе fox имя может быть записано как fox_side.png, fox_pic.jpg и т.п.
    # Для сайта это должен быть чистый ключ: fox_side, fox_pic.
    name = re.sub(r"\.(png|jpg|jpeg|webp|gif)$", "", name.strip(), flags=re.IGNORECASE)
    name = name.lower()
    name = name.replace("-", "_").replace(" ", "_")
    name = re.sub(r"[^a-z0-9_а-яё]+", "", name)
    name = re.sub(r"_+", "_", name).strip("_")

    aliases = {
        "peek": "fox_peek",
        "foxpeek": "fox_peek",
        "fox_peek": "fox_peek",
        "fox_peek_png": "fox_peek",
        "pic": "fox_pic",
        "foxpic": "fox_pic",
        "fox_pic": "fox_pic",
        "fox_pic_png": "fox_pic",
        "side": "fox_side",
        "foxside": "fox_side",
        "fox_side": "fox_side",
        "fox_side_png": "fox_side",
        "sitting": "fox_sitting_front",
        "sitting_front": "fox_sitting_front",
        "foxsittingfront": "fox_sitting_front",
        "fox_sitting_front": "fox_sitting_front",
        "fox_sitting_front_png": "fox_sitting_front",
        "fox_sitting_side": "fox_sitting_side",
        "fox_sitting_side_png": "fox_sitting_side",
        "fox_sleeping": "fox_sleeping",
        "fox_sleeping_png": "fox_sleeping",
        "fox_standing_paws_up": "fox_standing_paws_up",
        "fox_standing_paws_up_png": "fox_standing_paws_up",
        "fox_heart": "fox_heart",
        "fox_heart_png": "fox_heart",
        "fox_jump_paws_up": "fox_jump_paws_up",
        "fox_jump_paws_up_png": "fox_jump_paws_up",
        "fox_laying_paws": "fox_laying_paws",
        "fox_laying_paws_png": "fox_laying_paws",
        "fox_peek_left": "fox_peek_left",
        "fox_peek_left_png": "fox_peek_left",
        "fox_peek_right": "fox_peek_right",
        "fox_peek_right_png": "fox_peek_right",
        "лисичка_сбоку": "fox_side",
        "лисичка_в_шапке": "fox_peek",
        "лисичка": "fox_pic",
    }

    return aliases.get(name, name)


def normalize_fox_key(name: Any) -> str:
    return normalize_fox_name(name)


def normalize_fox_row(row: dict) -> dict:
    row = normalize_dict_keys(row, KEY_MAP_FOX)
    return filter_columns(
        {
            "name": normalize_fox_name(row.get("name")),
            "url": resolve_external_image_url(row.get("url")),
        },
        FOX_TABLE_COLUMNS,
    )


def _default_fox() -> dict[str, str]:
    return {
        "fox_side": "",
        "fox_pic": "",
        "fox_peek": "",
        "fox_peek_left": "",
        "fox_peek_right": "",
        "fox_sitting_front": "",
        "fox_sitting_side": "",
        "fox_sleeping": "",
        "fox_standing_paws_up": "",
        "fox_heart": "",
        "fox_jump_paws_up": "",
        "fox_laying_paws": "",
    }


def _load_fox_uncached() -> dict[str, str]:
    # Лисички берутся не из /static, а из таблицы fox,
    # которая синхронизируется из Excel/Google Sheets листа fox.
    # url может быть прямой ссылкой на картинку Teletype/Telegraph.
    default_fox = _default_fox()

    if not supabase_ready():
        return default_fox

    try:
        rows = db_select("fox", select="name,url")
    except Exception:
        return default_fox

    for row in rows:
        name = normalize_fox_name(row.get("name"))
        url = resolve_external_image_url(row.get("url"))

        if name and url:
            default_fox[name] = url

    return default_fox


def get_fox() -> dict[str, str]:
    return cache_get_or_set(
        "catalog:fox",
        catalog_cache_ttl(),
        _load_fox_uncached,
        namespace="catalog",
    )


def _load_all_novels_uncached(include_hidden: bool = False) -> list[dict]:
    if not supabase_ready():
        return []
    filters = {"crm_active": "eq.true"}
    if not include_hidden:
        filters["miniapp_visible"] = "eq.true"
    try:
        rows = db_select("novels", select="*", filters=filters, order="novel_id.asc")
        return [adapt_novel_from_db(row) for row in rows]
    except Exception:
        # An unavailable catalog is not an empty catalog. Let the request-level
        # handler return a diagnostic 500 with X-Request-ID instead of a false
        # empty-library state.
        logger.exception("Failed to load novels from Supabase")
        raise


def get_all_novels(include_hidden: bool = False) -> list[dict]:
    return cache_get_or_set(
        f"catalog:novels:include_hidden={int(include_hidden)}",
        catalog_cache_ttl(),
        lambda: _load_all_novels_uncached(include_hidden),
        namespace="catalog",
    )


def _load_all_chapters_uncached() -> list[dict]:
    if not supabase_ready():
        return []
    try:
        rows = db_select("chapters", select="*", filters={"crm_active": "eq.true"}, order="novel_id.asc,chapter_no.asc,chapter_id.asc")
        return [adapt_chapter_from_db(row) for row in rows]
    except Exception as error:
        print("get_all_chapters error:", error)
        return []


def get_all_chapters() -> list[dict]:
    return cache_get_or_set(
        "catalog:chapters:all",
        catalog_cache_ttl(),
        _load_all_chapters_uncached,
        namespace="catalog",
    )


def _load_novel_by_slug_uncached(slug: str, include_hidden: bool = False) -> dict | None:
    if not supabase_ready():
        return None
    filters = {"code": f"eq.{slug}", "crm_active": "eq.true"}
    if not include_hidden:
        filters["miniapp_visible"] = "eq.true"
    rows = db_select("novels", select="*", filters=filters, limit=1)
    return adapt_novel_from_db(rows[0]) if rows else None


def get_novel_by_slug(slug: str, include_hidden: bool = False) -> dict | None:
    return cache_get_or_set(
        f"catalog:novel_by_slug:{slug}:include_hidden={int(include_hidden)}",
        catalog_cache_ttl(),
        lambda: _load_novel_by_slug_uncached(slug, include_hidden),
        namespace="catalog",
    )


def _load_novel_chapters_uncached(novel_id: str) -> list[dict]:
    if not supabase_ready():
        return []
    rows = db_select("chapters", select="*", filters={"novel_id": f"eq.{novel_id}", "crm_active": "eq.true"}, order="chapter_no.asc,chapter_id.asc")
    return [adapt_chapter_from_db(row) for row in rows]


def get_novel_chapters(novel_id: str, *, fresh: bool = False) -> list[dict]:
    if fresh:
        return _load_novel_chapters_uncached(novel_id)
    return cache_get_or_set(
        f"catalog:novel_chapters:{novel_id}",
        catalog_cache_ttl(),
        lambda: _load_novel_chapters_uncached(novel_id),
        namespace="catalog",
    )


def _normalize_novel_id_list(novel_ids: list[str | int]) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for value in novel_ids:
        normalized = str(to_int(value, 0))
        if normalized != "0" and normalized not in seen:
            seen.add(normalized)
            result.append(normalized)
    return sorted(result, key=int)


def _load_chapters_for_novel_ids_uncached(novel_ids: list[str]) -> list[dict]:
    if not supabase_ready() or not novel_ids:
        return []
    filter_value = "in.(" + ",".join(novel_ids) + ")"
    rows = db_select(
        "chapters",
        select="*",
        filters={"novel_id": filter_value, "crm_active": "eq.true"},
        order="novel_id.asc,chapter_no.asc,chapter_id.asc",
    )
    return [adapt_chapter_from_db(row) for row in rows]


def get_chapters_for_novel_ids(novel_ids: list[str | int]) -> list[dict]:
    """Load chapter rows only for novels whose synchronized counters are stale."""
    normalized = _normalize_novel_id_list(novel_ids)
    if not normalized:
        return []
    key = ",".join(normalized)
    return cache_get_or_set(
        f"catalog:chapters_for_novels:{key}",
        catalog_cache_ttl(),
        lambda: _load_chapters_for_novel_ids_uncached(normalized),
        namespace="catalog",
    )


def _load_chapter_by_id_uncached(chapter_id: str) -> dict | None:
    if not supabase_ready():
        return None
    rows = db_select("chapters", select="*", filters={"chapter_id": f"eq.{chapter_id}", "crm_active": "eq.true"}, limit=1)
    return adapt_chapter_from_db(rows[0]) if rows else None


def get_chapter_by_id(chapter_id: str, *, fresh: bool = False) -> dict | None:
    if fresh:
        return _load_chapter_by_id_uncached(chapter_id)
    return cache_get_or_set(
        f"catalog:chapter_by_id:{chapter_id}",
        catalog_cache_ttl(),
        lambda: _load_chapter_by_id_uncached(chapter_id),
        namespace="catalog",
    )


def _load_novel_by_id_uncached(novel_id: str) -> dict | None:
    if not supabase_ready():
        return None
    rows = db_select("novels", select="*", filters={"novel_id": f"eq.{novel_id}", "crm_active": "eq.true"}, limit=1)
    return adapt_novel_from_db(rows[0]) if rows else None


def get_novel_by_id(novel_id: str, *, fresh: bool = False) -> dict | None:
    if fresh:
        return _load_novel_by_id_uncached(novel_id)
    return cache_get_or_set(
        f"catalog:novel_by_id:{novel_id}",
        catalog_cache_ttl(),
        lambda: _load_novel_by_id_uncached(novel_id),
        namespace="catalog",
    )

