"""Service layer for Translation CRM -> MiniApp -> Supabase sync.

This module owns payload validation/normalization and all Supabase writes for
``POST /sync`` and ``POST /api/sync``. Routers should not talk to Supabase
or know spreadsheet column aliases directly.
"""

from __future__ import annotations

import re
import traceback
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException
from fastapi.responses import JSONResponse

from ..cache import clear_catalog_cache, clear_image_cache, clear_telegraph_cache
from ..config import settings
from ..database import db_delete, db_insert, db_rpc, db_select, db_update, db_upsert, supabase_ready
from ..utils import chapter_id_matches_parts, clean_value, is_date_open, normalize_part_no_for_storage, parse_chapter_id, parse_date, to_bool, to_float, to_int, today_iso
from .access import normalize_readable_chapter_source, chapter_is_extra, chapter_extra_access_url

from . import crm_v20

EXPECTED_SCHEMA_VERSION = 20
SUPPORTED_SCHEMA_VERSIONS = frozenset({20})

# Columns introduced by recent patches. The SQL migration remains the proper
# fix, but production sync must not crash with HTTP 500 while PostgREST still
# uses an older schema cache. Only non-key compatibility fields may be omitted
# for that single sync; all core content columns remain fail-closed.
SYNC_SCHEMA_COMPAT_COLUMNS: dict[str, frozenset[str]] = {
    "novels": frozenset({
        "release_free_count",
        "premium_lead_weeks",
        "premium_count",
        "keeper_extra_chapters",
    }),
    "chapters": frozenset(),
}

_POSTGREST_MISSING_COLUMN_RE = re.compile(
    r"Could not find the ['\"](?P<column>[^'\"]+)['\"] column of ['\"](?P<table>[^'\"]+)['\"] in the schema cache",
    flags=re.IGNORECASE,
)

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
    *crm_v20.NOVEL_FIELDS,
}

CHAPTER_TABLE_COLUMNS = {
    "chapter_id", "novel_id", "volume_no", "volume_title", "chapter_no",
    "source_chapter_no", "part_no", "chapter_title", "planned_translation_date", "translation_date",
    "free_release_date", "premium_release_date", "is_extra", "prepared_platforms",
    "scheduled_platforms", "publishing_platforms", "telegraph_premium_url",
    "telegraph_premium_code", "telegraph_free_url", "telegraph_free_code",
    "traveler_access", "traveler_access_source", "keeper_access",
    "keeper_access_order", "keeper_access_source", "qa_status",
    *crm_v20.CHAPTER_FIELDS,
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


def parse_iso_datetime(value: Any) -> datetime | None:
    text = clean_value(value)
    if not text:
        return None
    parsed_date = parse_date(text)
    if parsed_date:
        return datetime.fromisoformat(parsed_date + "T00:00:00+00:00")
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None


def normalize_dict_keys(row: dict, key_map: dict[str, str]) -> dict:
    normalized = {key_map.get(key, key): value for key, value in row.items()}
    for modern, target in (("MainReleaseDate", "free_release_date"), ("EarlyAccessReleaseDate", "premium_release_date"), ("main_release_date", "free_release_date"), ("early_access_release_date", "premium_release_date")):
        if modern in row and modern in key_map:
            normalized[target] = row[modern]
    return normalized


def filter_columns(row: dict, allowed_columns: set[str]) -> dict:
    """Keep DB columns plus private sync metadata used only for diagnostics.

    Keys starting with ``__`` are never written to Supabase; database.upsert()
    strips them before HTTP requests. They let production sync errors point back
    to a Google Sheets row, e.g. ``Chapters!722``.
    """
    return {key: value for key, value in row.items() if key in allowed_columns or str(key).startswith("__")}


def attach_private_sync_metadata(target: dict, source: dict) -> dict:
    for key, value in (source or {}).items():
        if str(key).startswith("__"):
            target[str(key)] = value
    return target


def _normalize_text_list(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, (list, tuple, set)):
        raw = value
    else:
        raw = re.split(r"[\n,;]+", clean_value(value))
    result: list[str] = []
    seen: set[str] = set()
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
        "cover_url": clean_value(row.get("cover_url")) or None,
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
    for key in crm_v20.NOVEL_FIELDS:
        if key in row:
            normalized[key] = row[key]
    attach_private_sync_metadata(normalized, row)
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
    if "free_access" in row:
        normalized["free_access"] = row["free_access"]
    if "free_release_date" in row:
        normalized["main_release_date"] = normalized["free_release_date"]
    if "premium_release_date" in row:
        normalized["early_access_release_date"] = normalized["premium_release_date"]
    attach_private_sync_metadata(normalized, row)
    if "is_extra" in row:
        flag = row.get("is_extra")
        if clean_value(flag) and not (to_bool(flag, False) or not to_bool(flag, True)):
            raise ValueError(f"{chapter_id}: IsExtra должен быть логическим флагом (TRUE/FALSE)")
        normalized["is_extra"] = to_bool(flag, False)
    return filter_columns(normalized, CHAPTER_TABLE_COLUMNS)


def normalize_fox_name(value: Any) -> str:
    name = clean_value(value)
    if not name:
        return ""
    name = re.sub(r"\.(png|jpg|jpeg|webp|gif)$", "", name.strip(), flags=re.IGNORECASE)
    name = name.lower().replace("-", "_").replace(" ", "_")
    name = re.sub(r"[^a-z0-9_а-яё]+", "", name)
    name = re.sub(r"_+", "_", name).strip("_")
    aliases = {
        "peek": "fox_peek",
        "foxpeek": "fox_peek",
        "fox_peek_png": "fox_peek",
        "pic": "fox_pic",
        "foxpic": "fox_pic",
        "fox_pic_png": "fox_pic",
        "side": "fox_side",
        "foxside": "fox_side",
        "fox_side_png": "fox_side",
        "sitting": "fox_sitting_front",
        "sitting_front": "fox_sitting_front",
        "foxsittingfront": "fox_sitting_front",
        "fox_sitting_front_png": "fox_sitting_front",
        "лисичка_сбоку": "fox_side",
        "лисичка_в_шапке": "fox_peek",
        "лисичка": "fox_pic",
    }
    return aliases.get(name, name)


def resolve_external_image_url(value: Any) -> str:
    url = clean_value(value)
    if not url:
        return ""
    if url.startswith("//"):
        return "https:" + url
    if url.startswith("http://"):
        return "https://" + url[7:]
    return url


def normalize_fox_row(row: dict) -> dict:
    row = normalize_dict_keys(row, KEY_MAP_FOX)
    normalized = {"name": normalize_fox_name(row.get("name")), "url": resolve_external_image_url(row.get("url"))}
    attach_private_sync_metadata(normalized, row)
    return filter_columns(normalized, FOX_TABLE_COLUMNS)


def _chapter_has_real_free_url(chapter: dict[str, Any]) -> bool:
    """Only a real Telegraph/Teletype free source can make a chapter readable.

    TelegraphFreeCode is CRM metadata and must not affect access counters.
    """
    return bool(normalize_readable_chapter_source(chapter.get("telegraph_free_url")))


def _chapter_has_real_premium_url(chapter: dict[str, Any]) -> bool:
    """Only a real Telegraph/Teletype premium source can make a chapter readable."""
    return bool(normalize_readable_chapter_source(chapter.get("telegraph_premium_url")))


def reconcile_novel_access_counters(
    novels: list[dict[str, Any]], chapters: list[dict[str, Any]]
) -> list[str]:
    """Verify NovelStatus flags against real sources and persist matching counters.

    The chapter boundaries are calculated in ``MiniAppSync.gs`` only from the
    🌱 and 📜 columns of ``NovelStatus``.  The server never derives access from
    release dates or ``ReleaseSchedule``.  It only rejects flagged rows that do
    not contain a real Telegraph/Teletype source.
    """
    grouped: dict[int, list[dict[str, Any]]] = {}
    for chapter in chapters:
        grouped.setdefault(to_int(chapter.get("novel_id"), 0), []).append(chapter)

    warnings: list[str] = []
    for novel in novels:
        novel_id = to_int(novel.get("novel_id"), 0)
        rows = grouped.get(novel_id, [])
        is_gift = "🎁" in clean_value(novel.get("post_icons"))
        traveler_ids: set[str] = set()
        keeper_ids: set[str] = set()
        free_ids: set[str] = set()

        for chapter in rows:
            chapter_id = clean_value(chapter.get("chapter_id"))
            has_any_url = _chapter_has_real_free_url(chapter) or _chapter_has_real_premium_url(chapter)
            if not chapter_id or not has_any_url:
                continue
            if chapter_is_extra(chapter):
                if chapter_extra_access_url(chapter, "traveler"):
                    traveler_ids.add(chapter_id)
                if chapter_extra_access_url(chapter, "keeper"):
                    keeper_ids.add(chapter_id)
                continue
            if to_bool(chapter.get("traveler_access"), False):
                free_ids.add(chapter_id)
                traveler_ids.add(chapter_id)
                keeper_ids.add(chapter_id)
            if to_bool(chapter.get("keeper_access"), False):
                keeper_ids.add(chapter_id)

        traveler_count = len(traveler_ids)
        keeper_count = len(keeper_ids)
        calculated = {
            "free_chapters": 0 if is_gift else len(free_ids),
            "subscriber_chapters": traveler_count,
            "keeper_chapters": keeper_count,
            "early_access_chapters": max(0, keeper_count - traveler_count),
            "keeper_extra_chapters": max(0, keeper_count - traveler_count),
        }
        before = {key: max(0, to_int(novel.get(key), 0)) for key in calculated}
        novel.update(calculated)
        if before != calculated:
            warnings.append(
                f"NovelID {novel_id}: счётчики приведены к флагам NovelStatus и реальным Telegraph/Teletype URL "
                f"({before} -> {calculated})."
            )
    return warnings

def chapter_release_integrity_issues(chapter: dict) -> list[str]:
    """Return sync-time warnings for dangerous or inconsistent release rows."""
    issues: list[str] = []
    chapter_id = clean_value(chapter.get("chapter_id")) or "?"
    translated = bool(clean_value(chapter.get("translation_date")))
    free_date = clean_value(chapter.get("free_release_date"))
    premium_date = clean_value(chapter.get("premium_release_date"))
    free_url = normalize_readable_chapter_source(chapter.get("telegraph_free_url"))
    premium_url = normalize_readable_chapter_source(chapter.get("telegraph_premium_url"))



    # PremiumReleaseDate необязательна: ранний доступ Хранителя приходит
    # готовым флагом keeper_access из Excel/ReleaseSchedule. Пустая дата у
    # premium-ссылки не является ошибкой и не должна засорять отчёт синхронизации.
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


def _coerce_payload_collection(value: Any) -> list[Any]:
    if isinstance(value, dict):
        return list(value.values())
    if isinstance(value, list):
        return value
    return []


def source_row_label(row: dict | None, fallback: str) -> str:
    """Return a human spreadsheet label such as Chapters!722 when available."""
    if not isinstance(row, dict):
        return fallback
    sheet_name = clean_value(row.get("__sheet_name"))
    row_number = clean_value(row.get("__row_number"))
    if sheet_name and row_number:
        return f"{sheet_name}!{row_number}"
    if sheet_name:
        return sheet_name
    return fallback


def _append_issue(target: list[dict[str, Any]], *, severity: str, label: str, message: str, code: str = "validation", row: dict | None = None, field: str | None = None) -> None:
    issue = {
        "severity": severity,
        "code": code,
        "label": label,
        "message": message,
        "field": field,
    }
    if isinstance(row, dict):
        for key in ("chapter_id", "ChapterID", "novel_id", "NovelID", "name", "Name"):
            value = clean_value(row.get(key))
            if value:
                issue[key.lower()] = value
    target.append(issue)


def _issue_text(issue: dict[str, Any]) -> str:
    label = clean_value(issue.get("label"))
    message = clean_value(issue.get("message"))
    return f"{label}: {message}" if label else message


def _group_issues(issues: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    return {
        "errors": [item for item in issues if item.get("severity") == "error"],
        "warnings": [item for item in issues if item.get("severity") == "warning"],
        "info": [item for item in issues if item.get("severity") == "info"],
    }


def _v20_shape(raw: dict, fields, *, chapter=False) -> None:
    missing = [key for key in fields if key not in raw]
    if missing:
        raise ValueError("schema 20: отсутствуют обязательные поля: " + ", ".join(missing))
    if chapter:
        for key in (*crm_v20.FLAGS, "is_extra"):
            if type(raw[key]) is not bool:
                raise ValueError(f"{key}: требуется JSON boolean")
        if crm_v20.source_number(raw) is None:
            raise ValueError("source_chapter_no: требуется исходный неотрицательный номер")
        for modern, alias in (("main_release_date","free_release_date"),("early_access_release_date","premium_release_date")):
            value = raw[modern]
            if value is not None and (not isinstance(value, str) or parse_date(value) != value):
                raise ValueError(f"{modern}: требуется YYYY-MM-DD или null")
            if alias in raw and parse_date(raw[alias]) != value:
                raise ValueError(f"{modern} и {alias}: конфликт дат")
        for role in ("traveler", "keeper"):
            source = raw.get(f"{role}_access_source")
            if source != ("crm_actual" if raw[f"{role}_access"] else None):
                raise ValueError(f"{role}_access_source: должен соответствовать фактическому флагу")
    else:
        model = raw["publication_model"]
        if model is not None and model not in crm_v20.MODELS:
            raise ValueError("publication_model: gradual/locked/gift или null")
        for key in ("main_chapters", *crm_v20.LIMITS):
            if raw[key] is not None and not crm_v20.is_integer(raw[key]):
                raise ValueError(f"{key}: требуется неотрицательное целое или null")
        for key in (*crm_v20.COUNTERS, "early_access_chapters", "translated_original_chapters"):
            if not crm_v20.is_integer(raw.get(key)):
                raise ValueError(f"{key}: требуется неотрицательное целое")
        for key in crm_v20.BOUNDARIES:
            if not isinstance(raw[key], str) or not re.fullmatch(r"[0-9]+(?:-[0-9]+)?", raw[key]):
                raise ValueError(f"{key}: требуется координата исходной главы/части")


def _validate_v20_rights(novels, chapters, issues, warnings):
    groups = {}
    for chapter in chapters:
        groups.setdefault(chapter["novel_id"], []).append(chapter)
    for novel in novels:
        rows = groups.get(novel["novel_id"], [])
        label = f"NovelID {novel['novel_id']}"
        if not crm_v20.valid_policy(novel):
            warnings.append(f"{label}: модель или лимиты не настроены; доступ закрыт.")
        if all(novel.get(key) is not None for key in ("main_chapters", *crm_v20.LIMITS)) and novel.get("publication_model") in crm_v20.MODELS and not crm_v20.valid_policy(novel):
            _append_issue(issues, severity="error", code="invalid_policy", label=label, message="Несогласованные пределы доступа.")
        totals = tuple(sum(chapter.get(key) is True for chapter in rows) for key in crm_v20.FLAGS)
        if totals != tuple(novel.get(key) for key in crm_v20.COUNTERS) or novel.get("early_access_chapters") != totals[2]-totals[1]:
            _append_issue(issues, severity="error", code="access_counter_mismatch", label=label, message="Счётчики доступных строк не совпадают с фактическими флагами.")
        for chapter in rows:
            if not crm_v20.flags_valid(chapter, novel):
                _append_issue(issues, severity="error", code="invalid_actual_access", label=f"ChapterID {chapter['chapter_id']}", message="Нарушение наследования, политики или отсутствие читаемого источника.")

def validate_sync_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Validate and normalize a MiniApp sync payload without writing to Supabase."""
    issue_rows: list[dict[str, Any]] = []
    warnings: list[str] = []

    if not isinstance(payload, dict):
        return {
            "ok": False,
            "source": "Translation CRM",
            "schema_version": EXPECTED_SCHEMA_VERSION,
            "novels": [],
            "chapters": [],
            "fox": [],
            "errors": ["Корень JSON должен быть объектом."],
            "warnings": [],
            "issues": [{"severity": "error", "code": "payload_not_object", "label": "payload", "message": "Корень JSON должен быть объектом."}],
        }

    source = clean_value(payload.get("source")) or "Translation CRM"
    schema_version = payload.get("schema_version") if type(payload.get("schema_version")) is int else 0

    if schema_version not in SUPPORTED_SCHEMA_VERSIONS:
        supported = ", ".join(str(version) for version in sorted(SUPPORTED_SCHEMA_VERSIONS))
        _append_issue(
            issue_rows,
            severity="error",
            code="schema_version_mismatch",
            label="payload.schema_version",
            message=f"Неподдерживаемая версия схемы: {schema_version}. Поддерживаются: {supported}.",
            field="schema_version",
        )

    if schema_version == 20 and payload.get("full_snapshot") is not True:
        _append_issue(issue_rows, severity="error", code="full_snapshot_required", label="payload.full_snapshot", message="Schema 20 требует полного атомарного снимка.")
    if schema_version == 20:
        for key in ("novels","chapters","fox"):
            if not isinstance(payload.get(key), list):
                _append_issue(issue_rows, severity="error", code="array_required", label=key, message="Требуется JSON-массив.")
        if not payload.get("novels"):
            _append_issue(issue_rows, severity="error", code="empty_novels", label="novels", message="Пустой каталог запрещён.")

    novels_raw = _coerce_payload_collection(payload.get("novels") or payload.get("Novels") or [])
    chapters_raw = _coerce_payload_collection(payload.get("chapters") or payload.get("Chapters") or [])
    fox_raw = _coerce_payload_collection(payload.get("fox") or payload.get("Fox") or [])

    novels: list[dict[str, Any]] = []
    chapters: list[dict[str, Any]] = []
    fox_rows: list[dict[str, Any]] = []

    seen_novel_ids: set[int] = set()
    seen_chapter_ids: set[str] = set()
    seen_fox_names: set[str] = set()

    for index, raw in enumerate(novels_raw):
        label = source_row_label(raw, f"Novels[{index}]")
        if not isinstance(raw, dict):
            _append_issue(issue_rows, severity="error", code="row_not_object", label=label, message="строка должна быть объектом.")
            continue
        try:
            if schema_version == 20: _v20_shape(raw, crm_v20.NOVEL_FIELDS)
            row = normalize_novel_row(raw)
        except Exception as error:
            _append_issue(issue_rows, severity="error", code="normalization_failed", label=label, message=str(error))
            continue

        novel_id = to_int(row.get("novel_id"), 0)
        if novel_id <= 0:
            _append_issue(issue_rows, severity="error", code="novel_missing_id", label=label, message="отсутствует или некорректен novel_id.", row=row, field="novel_id")
            continue
        if novel_id in seen_novel_ids:
            _append_issue(issue_rows, severity="error", code="duplicate_novel_id", label=label, message=f"повторяется novel_id={novel_id}.", row=row, field="novel_id")
            continue
        if not clean_value(row.get("title_ru")):
            _append_issue(issue_rows, severity="error", code="novel_missing_title", label=label, message="отсутствует title_ru.", row=row, field="title_ru")
            continue
        # Обложка и описание являются необязательными полями. Пустые значения
        # сохраняются как NULL и не блокируют/не засоряют полную синхронизацию.
        seen_novel_ids.add(novel_id)
        novels.append(row)

    for index, raw in enumerate(chapters_raw):
        label = source_row_label(raw, f"Chapters[{index}]")
        if not isinstance(raw, dict):
            _append_issue(issue_rows, severity="error", code="row_not_object", label=label, message="строка должна быть объектом.")
            continue
        try:
            if schema_version == 20: _v20_shape(raw, crm_v20.CHAPTER_FIELDS, chapter=True)
            row = normalize_chapter_row(raw)
        except Exception as error:
            _append_issue(issue_rows, severity="error", code="normalization_failed", label=label, message=str(error))
            continue

        chapter_id = clean_value(row.get("chapter_id"))
        novel_id = to_int(row.get("novel_id"), 0)

        if not chapter_id:
            _append_issue(issue_rows, severity="error", code="chapter_missing_id", label=label, message="отсутствует chapter_id.", row=row, field="chapter_id")
            continue
        if chapter_id in seen_chapter_ids:
            _append_issue(issue_rows, severity="error", code="duplicate_chapter_id", label=label, message=f"повторяется chapter_id={chapter_id}.", row=row, field="chapter_id")
            continue
        if novel_id not in seen_novel_ids:
            _append_issue(issue_rows, severity="error", code="chapter_unknown_novel", label=label, message=f"NovelID {novel_id} отсутствует среди отправляемых новелл.", row=row, field="novel_id")
            continue

        seen_chapter_ids.add(chapter_id)
        chapters.append(row)

    for index, raw in enumerate(fox_raw):
        label = source_row_label(raw, f"fox[{index}]")
        if not isinstance(raw, dict):
            _append_issue(issue_rows, severity="error", code="row_not_object", label=label, message="строка должна быть объектом.")
            continue
        try:
            row = normalize_fox_row(raw)
        except Exception as error:
            _append_issue(issue_rows, severity="error", code="normalization_failed", label=label, message=str(error))
            continue

        name = clean_value(row.get("name"))
        url = clean_value(row.get("url"))
        if not name or not url:
            _append_issue(issue_rows, severity="error", code="fox_missing_name_or_url", label=label, message="отсутствует name или url.", row=row)
            continue
        if name in seen_fox_names:
            _append_issue(issue_rows, severity="error", code="duplicate_fox_name", label=label, message=f"повторяется name={name}.", row=row, field="name")
            continue
        seen_fox_names.add(name)
        fox_rows.append(row)

    if schema_version == 20:
        _validate_v20_rights(novels, chapters, issue_rows, warnings)
    # Plans and source metadata are not release evidence in v20.


    # Сохраняем порядок, но убираем полные дубли предупреждений.
    unique_warnings: list[str] = []
    seen_warnings: set[str] = set()
    for warning in warnings:
        key = warning.casefold()
        if key in seen_warnings:
            continue
        seen_warnings.add(key)
        unique_warnings.append(warning)

    errors = [_issue_text(item) for item in issue_rows if item.get("severity") == "error"]
    return {
        "ok": len(errors) == 0,
        "source": source,
        "schema_version": schema_version,
        "novels": novels,
        "chapters": chapters,
        "fox": fox_rows,
        "errors": errors,
        "warnings": unique_warnings,
        "issues": issue_rows + [
            {"severity": "warning", "code": "release_integrity", "label": "release", "message": warning}
            for warning in unique_warnings
        ],
    }


def _missing_schema_column(error: Exception, table: str) -> str:
    match = _POSTGREST_MISSING_COLUMN_RE.search(str(error))
    if not match:
        return ""
    if clean_value(match.group("table")).lower() != clean_value(table).lower():
        return ""
    return clean_value(match.group("column"))


def _upsert_with_schema_compat(
    table: str,
    rows: list[dict[str, Any]],
    conflict_key: str,
    *,
    batch_size: int,
) -> tuple[int, list[str]]:
    """Upsert rows and tolerate only known non-key columns from newer patches.

    Supabase/PostgREST can temporarily expose an older schema after deploy. A
    missing optional counter/access marker must not turn the whole Excel sync
    into HTTP 500. The function retries after removing only allow-listed fields.
    Unknown/core columns still raise the original error.
    """
    if not rows:
        return 0, []

    if table == "chapters" and any("is_extra" in row for row in rows) and any("is_extra" not in row for row in rows):
        explicit_count, explicit_omitted = _upsert_with_schema_compat(table, [row for row in rows if "is_extra" in row], conflict_key, batch_size=batch_size)
        legacy_count, legacy_omitted = _upsert_with_schema_compat(table, [row for row in rows if "is_extra" not in row], conflict_key, batch_size=batch_size)
        return explicit_count + legacy_count, sorted(set(explicit_omitted + legacy_omitted))
    allowed = set(SYNC_SCHEMA_COMPAT_COLUMNS.get(table, frozenset()))
    working_rows = [dict(row) for row in rows]
    omitted: list[str] = []

    while True:
        try:
            return db_upsert(table, working_rows, conflict_key, batch_size=batch_size), omitted
        except Exception as error:
            missing = _missing_schema_column(error, table)
            if not missing or missing not in allowed or missing == conflict_key:
                raise
            if missing in omitted:
                raise
            if not any(missing in row for row in working_rows):
                raise
            omitted.append(missing)
            working_rows = [
                {key: value for key, value in row.items() if key != missing}
                for row in working_rows
            ]


def _schema_compat_warning(table: str, omitted: list[str]) -> str:
    columns = ", ".join(omitted)
    return (
        f"Supabase: в таблице {table} пока отсутствуют поля {columns}; "
        "синхронизация продолжена в режиме совместимости. "
        "Запустите последнюю SQL-миграцию из папки sql/migrations."
    )


def normalize_payload(payload: dict[str, Any]) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    validation = validate_sync_payload(payload)
    if validation["errors"]:
        raise HTTPException(status_code=400, detail={"errors": validation["errors"][:100]})
    return validation["novels"], validation["chapters"], validation["fox"]


def build_validation_response(payload: dict[str, Any]) -> dict[str, Any]:
    validation = validate_sync_payload(payload)
    grouped = _group_issues(validation.get("issues", []))
    return {
        "status": "ok" if validation["ok"] else "error",
        "mode": "validate",
        "source": validation["source"],
        "schema_version": validation["schema_version"],
        "expected_schema_version": EXPECTED_SCHEMA_VERSION,
        "novels_received": len(validation["novels"]),
        "chapters_received": len(validation["chapters"]),
        "fox_received": len(validation["fox"]),
        "errors_count": len(validation["errors"]),
        "errors": validation["errors"][:100],
        "warnings_count": len(validation["warnings"]),
        "warnings": validation["warnings"][:100],
        "issues_by_severity": {
            "errors": grouped["errors"][:100],
            "warnings": grouped["warnings"][:100],
            "info": grouped["info"][:100],
        },
        "summary": {
            "status": "blocked" if grouped["errors"] else "attention" if grouped["warnings"] else "ok",
            "first_error": _issue_text(grouped["errors"][0]) if grouped["errors"] else "",
            "first_warning": _issue_text(grouped["warnings"][0]) if grouped["warnings"] else "",
        },
        "would_write": False,
    }


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _create_sync_run(source: str, schema_version: int) -> int | None:
    try:
        rows = db_insert(
            "sync_runs",
            {
                "source": source or "Translation CRM",
                "schema_version": schema_version or EXPECTED_SCHEMA_VERSION,
                "status": "running",
                "started_at": _utc_now_iso(),
            },
            prefer="return=representation",
        )
        if rows and isinstance(rows[0], dict):
            return to_int(rows[0].get("sync_id"), 0) or None
    except Exception as error:
        print("Could not create sync_runs row:", error)
    return None


def _finish_sync_run(sync_id: int | None, patch: dict[str, Any]) -> None:
    if not sync_id:
        return
    try:
        payload = dict(patch)
        payload["finished_at"] = _utc_now_iso()
        db_update("sync_runs", {"sync_id": f"eq.{sync_id}"}, payload)
    except Exception as error:
        print("Could not update sync_runs row:", error)



def _guard_full_snapshot_prune(novels: list[dict[str, Any]], chapters: list[dict[str, Any]], payload: dict[str, Any]) -> dict[str, Any]:
    """Block suspiciously destructive full snapshots before any write occurs.

    A truncated Apps Script payload must never silently delete a large part of
    production. Operators can explicitly set allow_large_prune=true after
    reviewing validation output when a large removal is intentional.
    """
    if payload.get("full_snapshot") is not True:
        return {"checked": False}
    if payload.get("allow_large_prune") is True:
        return {"checked": True, "override": True}

    existing_novels = db_select("novels", select="novel_id", filters={"crm_active": "eq.true"})
    existing_chapters = db_select("chapters", select="chapter_id", filters={"crm_active": "eq.true"})
    incoming_novel_ids = {to_int(row.get("novel_id"), 0) for row in novels if to_int(row.get("novel_id"), 0) > 0}
    incoming_chapter_ids = {clean_value(row.get("chapter_id")) for row in chapters if clean_value(row.get("chapter_id"))}

    def removed_ratio(existing_count: int, incoming_count: int) -> float:
        if existing_count <= 0:
            return 0.0
        return max(0.0, (existing_count - incoming_count) / existing_count)

    old_novel_ids = {to_int(row.get("novel_id"), 0) for row in existing_novels}
    old_chapter_ids = {clean_value(row.get("chapter_id")) for row in existing_chapters}
    novel_ratio = removed_ratio(len(old_novel_ids), len(old_novel_ids & incoming_novel_ids))
    chapter_ratio = removed_ratio(len(old_chapter_ids), len(old_chapter_ids & incoming_chapter_ids))
    limit = max(0.0, min(0.95, float(settings.sync_max_prune_ratio or 0.35)))
    suspicious = (len(existing_novels) >= 5 and novel_ratio > limit) or (len(existing_chapters) >= 20 and chapter_ratio > limit)
    if suspicious:
        raise HTTPException(
            status_code=409,
            detail={
                "error": "suspicious_full_snapshot_prune",
                "message": "Полный snapshot удаляет слишком большую долю каталога. Сначала проверьте источник; для осознанного массового удаления передайте allow_large_prune=true.",
                "existing_novels": len(existing_novels),
                "incoming_novels": len(incoming_novel_ids),
                "existing_chapters": len(existing_chapters),
                "incoming_chapters": len(incoming_chapter_ids),
                "novel_prune_ratio": round(novel_ratio, 4),
                "chapter_prune_ratio": round(chapter_ratio, 4),
                "max_prune_ratio": limit,
            },
        )
    return {
        "checked": True,
        "override": False,
        "novel_prune_ratio": round(novel_ratio, 4),
        "chapter_prune_ratio": round(chapter_ratio, 4),
        "max_prune_ratio": limit,
    }

def _delete_stale_chapters_for_snapshot(novels: list[dict[str, Any]], chapters: list[dict[str, Any]]) -> int:
    """Make ``chapters`` match the complete visible Excel snapshot.

    Hidden novels are intentionally absent from a full snapshot. Their chapter
    rows must therefore be removed *before* the parent novel rows, otherwise
    PostgreSQL rejects the novel deletion with ``chapters_novel_id_fkey``.
    """
    incoming_novel_ids = {to_int(row.get("novel_id"), 0) for row in novels}
    incoming_novel_ids.discard(0)
    if not incoming_novel_ids:
        # Fail closed: an accidentally empty snapshot must never wipe production.
        return 0

    incoming_chapter_ids = {
        clean_value(row.get("chapter_id"))
        for row in chapters
        if clean_value(row.get("chapter_id"))
    }
    existing = db_select("chapters", select="chapter_id,novel_id")

    removed_novel_ids = sorted({
        to_int(row.get("novel_id"), 0)
        for row in existing
        if to_int(row.get("novel_id"), 0)
        and to_int(row.get("novel_id"), 0) not in incoming_novel_ids
    })
    removed_novel_id_set = set(removed_novel_ids)
    removed_row_count = sum(
        1
        for row in existing
        if to_int(row.get("novel_id"), 0) in removed_novel_id_set
    )

    deleted = 0
    for start in range(0, len(removed_novel_ids), 100):
        batch = removed_novel_ids[start:start + 100]
        db_delete("chapters", {"novel_id": f"in.({','.join(str(value) for value in batch)})"})
    deleted += removed_row_count

    stale_ids = [
        clean_value(row.get("chapter_id"))
        for row in existing
        if to_int(row.get("novel_id"), 0) in incoming_novel_ids
        and clean_value(row.get("chapter_id"))
        and clean_value(row.get("chapter_id")) not in incoming_chapter_ids
    ]

    # Most ChapterID values are simple tokens and can be deleted in batches.
    # Opaque IDs with punctuation are deleted one-by-one so the PostgREST
    # ``in.(...)`` grammar can never misparse them.
    safe_ids = [value for value in stale_ids if re.fullmatch(r"[A-Za-z0-9_-]+", value)]
    opaque_ids = [value for value in stale_ids if value not in safe_ids]

    for start in range(0, len(safe_ids), 100):
        batch = safe_ids[start:start + 100]
        db_delete("chapters", {"chapter_id": f"in.({','.join(batch)})"})
        deleted += len(batch)

    for chapter_id in opaque_ids:
        db_delete("chapters", {"chapter_id": f"eq.{chapter_id}"})
        deleted += 1

    return deleted


def _delete_stale_novels_for_snapshot(novels: list[dict[str, Any]]) -> int:
    incoming_ids = {to_int(row.get("novel_id"), 0) for row in novels}
    incoming_ids.discard(0)
    if not incoming_ids:
        return 0
    existing = db_select("novels", select="novel_id")
    stale_ids = [str(to_int(row.get("novel_id"), 0)) for row in existing if to_int(row.get("novel_id"), 0) not in incoming_ids]
    stale_ids = [value for value in stale_ids if value != "0"]
    deleted = 0
    for start in range(0, len(stale_ids), 100):
        batch = stale_ids[start:start + 100]
        db_delete("novels", {"novel_id": f"in.({','.join(batch)})"})
        deleted += len(batch)
    return deleted


def _delete_stale_fox_for_snapshot(fox_rows: list[dict[str, Any]]) -> int:
    incoming_names = {clean_value(row.get("name")) for row in fox_rows if clean_value(row.get("name"))}
    if not incoming_names:
        return 0
    existing = db_select("fox", select="name")
    stale_names = [clean_value(row.get("name")) for row in existing if clean_value(row.get("name")) not in incoming_names]
    deleted = 0
    for start in range(0, len(stale_names), 100):
        batch = stale_names[start:start + 100]
        db_delete("fox", {"name": f"in.({','.join(batch)})"})
        deleted += len(batch)
    return deleted


def _apply_atomic_catalog_snapshot(
    novels: list[dict[str, Any]],
    chapters: list[dict[str, Any]],
    fox_rows: list[dict[str, Any]],
) -> dict[str, int]:
    """Apply a complete catalog in one database transaction.

    The RPC owns both upserts and pruning, so readers can never observe a
    half-updated full snapshot. Spreadsheet-only diagnostic keys are removed
    before the payload crosses the database boundary.
    """
    def public_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        return [
            {key: value for key, value in row.items() if not str(key).startswith("__")}
            for row in rows
        ]

    response = db_rpc(
        "apply_catalog_snapshot_v20",
        {
            "p_novels": public_rows(novels),
            "p_chapters": public_rows(chapters),
            "p_fox": public_rows(fox_rows),
        },
    )
    if isinstance(response, list):
        response = response[0] if response else {}
    if not isinstance(response, dict):
        raise RuntimeError("Supabase RPC apply_catalog_snapshot_v20 вернул некорректный ответ")

    keys = (
        "novels_upserted",
        "chapters_upserted",
        "fox_upserted",
        "stale_chapters_deleted",
        "stale_novels_deleted",
        "stale_fox_deleted",
    )
    return {key: max(0, to_int(response.get(key), 0)) for key in keys}


def crm_v20_health() -> dict:
    if not supabase_ready():
        return {"supported_sync_schema_versions": [], "crm_snapshot_ready": False}
    try:
        result = db_rpc("crm_v20_status", {})
        if isinstance(result, list):
            result = result[0] if result else {}
        if isinstance(result, dict) and result.get("schema_version") == 20:
            return {"supported_sync_schema_versions": [20], "crm_snapshot_ready": bool(result.get("snapshot_ready"))}
    except Exception:
        pass
    return {"supported_sync_schema_versions": [], "crm_snapshot_ready": False}


def run_sync(payload: dict[str, Any]) -> JSONResponse:
    """Normalize sync payload, record sync_runs, and upsert it into Supabase."""
    if not supabase_ready():
        return JSONResponse(
            {
                "status": "error",
                "stage": "configuration",
                "detail": "На Render не настроены SUPABASE_URL и SUPABASE_KEY/SUPABASE_SERVICE_KEY.",
            },
            status_code=500,
        )

    stage = "validation"
    sync_id: int | None = None

    try:
        if not isinstance(payload, dict):
            payload = {}

        validation = validate_sync_payload(payload)
        sync_id = _create_sync_run(validation["source"], validation["schema_version"])

        if validation["errors"]:
            _finish_sync_run(
                sync_id,
                {
                    "status": "error",
                    "novels_count": len(validation["novels"]),
                    "chapters_count": len(validation["chapters"]),
                    "fox_count": len(validation["fox"]),
                    "warnings": validation["warnings"][:100],
                    "error_message": "\n".join(validation["errors"][:30]),
                },
            )
            return JSONResponse(
                {
                    "status": "error",
                    "sync_id": sync_id,
                    "stage": "validation",
                    "errors_count": len(validation["errors"]),
                    "errors": validation["errors"][:100],
                    "warnings_count": len(validation["warnings"]),
                    "warnings": validation["warnings"][:100],
                    "issues_by_severity": _group_issues(validation.get("issues", [])),
                },
                status_code=400,
            )

        novels = validation["novels"]
        chapters = validation["chapters"]
        fox_rows = validation["fox"]
        warnings = validation["warnings"]

        stage = "snapshot_safety"
        snapshot_safety = _guard_full_snapshot_prune(novels, chapters, payload)

        result: dict[str, Any] = {
            "status": "ok",
            "sync_id": sync_id,
            "source": validation["source"],
            "schema_version": validation["schema_version"],
            "novels_received": len(novels),
            "chapters_received": len(chapters),
            "fox_received": len(fox_rows),
            "novels_upserted": 0,
            "chapters_upserted": 0,
            "fox_upserted": 0,
            "stale_chapters_deleted": 0,
            "stale_novels_deleted": 0,
            "stale_fox_deleted": 0,
            "warnings_count": len(warnings),
            "warnings": warnings[:100],
            "snapshot_safety": snapshot_safety,
        }

        stage = "atomic_snapshot"
        if validation["schema_version"] != 20 or payload.get("full_snapshot") is not True:
            raise HTTPException(status_code=400, detail="Only a complete schema 20 snapshot is accepted")
        result.update(_apply_atomic_catalog_snapshot(novels, chapters, fox_rows))

        result["warnings_count"] = len(warnings)
        result["warnings"] = warnings[:100]

        result["cache_cleared"] = {
            "catalog": clear_catalog_cache(),
            "telegraph": clear_telegraph_cache(),
            "images": clear_image_cache(),
        }

        _finish_sync_run(
            sync_id,
            {
                "status": "ok",
                "novels_count": len(novels),
                "chapters_count": len(chapters),
                "fox_count": len(fox_rows),
                "warnings": warnings[:100],
                "error_message": None,
            },
        )

        return JSONResponse(result)

    except HTTPException:
        raise
    except Exception as error:
        print("MiniApp sync failed at stage:", stage)
        traceback.print_exc()
        _finish_sync_run(
            sync_id,
            {
                "status": "error",
                "warnings": [],
                "error_message": f"{stage}: {error}",
            },
        )
        return JSONResponse({"status": "error", "sync_id": sync_id, "stage": stage, "detail": str(error)}, status_code=500)
