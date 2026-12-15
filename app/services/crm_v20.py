"""Translation CRM schema 20: plans are display-only; actual flags grant access."""
from __future__ import annotations

import re
from datetime import datetime
from zoneinfo import ZoneInfo
from ..utils import clean_value, parse_date

MODELS = {"gradual", "locked", "gift"}
FLAGS = ("free_access", "traveler_access", "keeper_access")
LIMITS = ("free_limit", "traveler_limit", "keeper_limit")
BOUNDARIES = ("free_access_through", "traveler_access_through", "keeper_access_through")
COUNTERS = ("free_chapters", "subscriber_chapters", "keeper_chapters")
NOVEL_FIELDS = ("publication_model", "main_chapters", *LIMITS, *BOUNDARIES, "translated_original_chapters")
CHAPTER_FIELDS = (*FLAGS, "is_extra", "main_release_date", "early_access_release_date")

def moscow_today() -> str:
    return datetime.now(ZoneInfo("Europe/Moscow")).date().isoformat()

def is_integer(value):
    return type(value) is int and value >= 0

def is_mini(novel):
    return clean_value(novel.get("access_model")) == "🧲 Mini"

def source_number(chapter):
    value = chapter.get("source_chapter_no")
    if is_integer(value):
        return value
    if isinstance(value, str) and re.fullmatch(r"[0-9]+", value):
        return int(value)
    return None

def valid_policy(novel):
    if not isinstance(novel.get("publication_model"), str) or novel["publication_model"] not in MODELS:
        return False
    if not all(is_integer(novel.get(key)) for key in ("main_chapters", *LIMITS)):
        return False
    free, traveler, keeper = (novel[key] for key in LIMITS)
    if not free <= traveler <= keeper:
        return False
    model = novel["publication_model"]
    if model == "gift" and free != 0:
        return False
    if model == "locked" and not is_mini(novel):
        return free == traveler and keeper <= novel["main_chapters"]
    return True

def readable_source(value):
    text = clean_value(value)
    if re.fullmatch(r"https?://(?:www\.)?(?:telegra\.ph/[^\s?#]+|teletype\.in/(?!files/)[^\s?#]+)(?:[?#][^\s]*)?", text, re.I):
        return "https://" + text[7:] if text.startswith("http://") else text
    return ""

def sources(chapter):
    return readable_source(chapter.get("telegraph_free_url")), readable_source(chapter.get("telegraph_premium_url"))

def eligible_roles(chapter, novel):
    """Policy is a restriction only, never evidence of a release."""
    no = source_number(chapter)
    if not valid_policy(novel) or no is None or type(chapter.get("is_extra")) is not bool:
        return (False, False, False)
    extra = chapter["is_extra"]
    model = novel["publication_model"]
    mini = is_mini(novel)
    if model == "locked" and (extra or (not mini and no > novel["main_chapters"])):
        return (False, False, False)
    free = model != "gift" and ((extra and mini) or (not extra and no <= novel["free_limit"]))
    traveler = no <= novel["traveler_limit"]
    keeper = no <= novel["keeper_limit"]
    return (free and traveler and keeper, traveler and keeper, keeper)

def flags_valid(chapter, novel):
    actual = tuple(chapter.get(key) for key in FLAGS)
    if not all(type(value) is bool for value in actual):
        return False
    free, traveler, keeper = actual
    if (free and not traveler) or (traveler and not keeper):
        return False
    if any(chapter.get(f"{role}_access_source") not in (("crm_actual",) if flag else (None, "")) for role, flag in (("traveler", traveler), ("keeper", keeper))):
        return False
    if any(actual) and not any(sources(chapter)):
        return False
    return all(not flag or permitted for flag, permitted in zip(actual, eligible_roles(chapter, novel)))

def snapshot_matches(chapter, novel):
    revision = novel.get("crm_snapshot_id")
    return (novel.get("crm_active") is not False and chapter.get("crm_active") is not False
            and type(revision) is int and revision > 0 and revision == chapter.get("crm_snapshot_id")
            and bool(clean_value(chapter.get("novel_id")))
            and clean_value(chapter.get("novel_id")) == clean_value(novel.get("novel_id") or novel.get("id")))

def flags_for_read(chapter, novel):
    if not snapshot_matches(chapter, novel) or not valid_policy(novel) or not flags_valid(chapter, novel):
        return (False, False, False)
    if chapter.get("is_visible") is not True:
        return (False, False, False)
    return tuple(chapter[key] for key in FLAGS)

def future_plan(chapter, novel, role, *, today=None):
    permitted = eligible_roles(chapter, novel)
    index = {"guest":0, "traveler":1, "keeper":2}.get(role, 0)
    if not permitted[index]:
        return ""
    fields = ("early_access_release_date", "main_release_date") if role == "keeper" else ("main_release_date",)
    dates = [parse_date(chapter.get(field)) for field in fields]
    future = [date for date in dates if date and date > (today or moscow_today())]
    return min(future, default="")

def is_v20_context(chapter=None, novel=None):
    """Database adapters always set crm_snapshot_id, even for legacy rows."""
    return ("crm_snapshot_id" in (chapter or {}) or "crm_snapshot_id" in (novel or {})
            or "free_access" in (chapter or {}) or "publication_model" in (novel or {}))
