from __future__ import annotations

import logging
import re
from urllib.parse import quote, urlencode

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import RedirectResponse
from fastapi.templating import Jinja2Templates

from ..config import settings
from ..utils import parse_chapter_id

from ..services.access import (
    access_copy,
    access_paywall_copy,
    apply_novel_status_access_boundaries,
    decide_chapter_access,
    novel_is_gift,
    novel_status_boundary_count_hint,
    viewer_can_access_required_role,
)
from ..services.auth import public_viewer, viewer_access_profile, viewer_fast_access_profile, viewer_from_request, viewer_has_app_identity
from ..services import crm_v20
from ..services.catalog import get_all_novels, get_chapter_by_id, get_chapters_for_novel_ids, get_fox, get_novel_by_id, get_novel_by_slug, get_novel_chapters
from ..services.reader import (
    build_chapter_display_list_for_access,
    get_chapter_index_info_for_access,
    get_neighbor_chapters_for_access,
    get_next_locked_chapter_for_access,
    prepare_chapter_for_access_template,
    prepare_library_novels_for_access,
    prepare_novel_for_template,
)
from ..services.telegraph import fetch_chapter_content


logger = logging.getLogger("zefirki.catalog")
CHAPTER_MISSING_NOTICE = "chapter-not-found"


def _missing_chapter_redirect(novel: dict | None = None) -> RedirectResponse:
    # Hidden or removed novels are never disclosed, even by a guessed shared URL.
    slug = str(novel.get("slug") or novel.get("code") or "") if _novel_is_reader_visible(novel) else ""
    target = "/novel/" + quote(slug, safe="") if slug else "/library"
    return RedirectResponse(
        url=target + "?" + urlencode({"notice": CHAPTER_MISSING_NOTICE}), status_code=303
    )


def chapter_share_link(chapter_id: str) -> str:
    base = settings.miniapp_telegram_link.rstrip("/")
    if not re.fullmatch(r"https://t\.me/[A-Za-z0-9_]+(?:/[A-Za-z0-9_]+)?",base):
        return ""
    if not re.fullmatch(r"[0-9]+-[0-9]+(?:-[0-9]+)?",chapter_id) or not parse_chapter_id(chapter_id):
        return ""
    return base+"?"+urlencode({"startapp":"chapter_"+chapter_id})


def _counter_recovery_novel_ids(novels: list[dict]) -> list[str]:
    """Return novels whose stored counters disagree with NovelStatus endpoints."""
    result: list[str] = []
    for novel in novels:
        traveler_boundary = novel.get("traveler_access_through")
        keeper_boundary = novel.get("keeper_access_through") or traveler_boundary
        traveler_stored = int(novel.get("traveler_chapters_count") or novel.get("subscriber_chapters") or 0)
        keeper_stored = int(novel.get("keeper_chapters_count") or novel.get("keeper_chapters") or 0)
        traveler_hint = novel_status_boundary_count_hint(traveler_boundary)
        keeper_hint = novel_status_boundary_count_hint(keeper_boundary)
        novel_id = str(novel.get("novel_id") or novel.get("id") or "").strip()
        needs_recovery = bool(
            (traveler_boundary and traveler_stored != traveler_hint)
            or (keeper_boundary and keeper_stored != keeper_hint)
        )
        if novel_id and needs_recovery:
            result.append(novel_id)
    return result


def _visible_novel_ids(novels: list[dict]) -> list[str]:
    """Return only MiniAppVisible novel IDs for the library access snapshot."""
    result: list[str] = []
    seen: set[str] = set()
    for novel in novels:
        novel_id = str(novel.get("novel_id") or novel.get("id") or "").strip()
        is_visible = novel.get("miniapp_visible", novel.get("is_visible", True))
        if novel_id and is_visible is not False and novel_id not in seen:
            seen.add(novel_id)
            result.append(novel_id)
    return result


def _library_access_chapters(novels: list[dict]) -> list[dict]:
    """Load all chapter rows for visible cards and rebuild access from real URLs.

    Stored counters can be stale after a partial sync or a schema-compatible
    fallback.  MiniAppVisible decides whether a novel is present; it must not
    turn a visible novel with readable chapters into the section “Скоро”.
    """
    return get_chapters_for_novel_ids(_visible_novel_ids(novels))




def _novel_is_reader_visible(novel: dict | None) -> bool:
    if not novel:
        return False
    return novel.get("crm_active") is not False and novel.get("miniapp_visible", novel.get("is_visible", True)) is not False


def _only_visible_novels(novels: list[dict]) -> list[dict]:
    """Defensive MiniAppVisible filter for every library representation."""
    return [novel for novel in novels if _novel_is_reader_visible(novel)]


def _viewer_with_fast_access_profile(viewer: dict, novel_id: int | None = None) -> dict:
    prepared = dict(viewer)
    prepared["__fast_access_profile"] = viewer_fast_access_profile(viewer, novel_id)
    return prepared


def _prepare_library_items(viewer: dict) -> list[dict]:
    novels = _only_visible_novels(get_all_novels(include_hidden=False))
    return prepare_library_novels_for_access(
        novels,
        _library_access_chapters(novels),
        _viewer_with_fast_access_profile(viewer),
        complete_chapter_snapshot=True,
    )


def _viewer_can_use_app(viewer: dict) -> bool:
    return viewer_has_app_identity(viewer)


def create_catalog_router(*, templates: Jinja2Templates, app_title: str) -> APIRouter:
    router = APIRouter()

    def access_gate(request: Request, viewer: dict):
        return templates.TemplateResponse(request, "access_gate.html", {
            "app_title": app_title,
            "fox": get_fox(),
            "viewer": viewer,
            "main_group_invite_url": settings.main_group_invite_url,
        })

    @router.get("/", include_in_schema=False)
    def index(request: Request):
        # В Telegram Mini App не нужен промежуточный экран "загружается":
        # корень сразу ведёт в библиотеку. Шаблон index.html остаётся только
        # как безопасный HTML fallback для ошибок приложения.
        launch = request.query_params.get("tgWebAppStartParam") or request.query_params.get("startapp") or ""
        match = re.fullmatch(r"chapter_([0-9]+-[0-9]+(?:-[0-9]+)?)", launch)
        if match and len(match[1]) <= 64 and parse_chapter_id(match[1]):
            return RedirectResponse(url="/chapter/"+match[1]+"?shared=1", status_code=307)
        return RedirectResponse(url="/library", status_code=307)

    @router.get("/library")
    def library(request: Request):
        viewer = public_viewer(viewer_from_request(request))
        if not _viewer_can_use_app(viewer):
            return access_gate(request, viewer)
        # Library preparation errors must reach the global exception handler.
        # Returning [] here makes a backend failure look like an actually empty catalog.
        try:
            prepared = _prepare_library_items(viewer)
        except Exception:
            logger.exception(
                "Failed to prepare library",
                extra={"request_id": getattr(request.state, "request_id", "unknown")},
            )
            raise
        return templates.TemplateResponse(request, "library.html", {
            "app_title": app_title,
            "fox": get_fox(),
            "viewer": viewer,
            "novels": prepared,
            "chapter_missing_notice": request.query_params.get("notice") == CHAPTER_MISSING_NOTICE,
        })

    @router.get("/novel/{slug}")
    def novel(request: Request, slug: str):
        viewer = public_viewer(viewer_from_request(request))
        if not _viewer_can_use_app(viewer):
            return access_gate(request, viewer)
        raw_novel = get_novel_by_slug(slug, include_hidden=False)
        if not _novel_is_reader_visible(raw_novel):
            raise HTTPException(status_code=404, detail="Novel not found")
        novel_id = int(raw_novel.get("novel_id") or raw_novel.get("id") or 0) or None
        page_profile = viewer_fast_access_profile(viewer, novel_id)
        fast_viewer = dict(viewer)
        fast_viewer["__fast_access_profile"] = page_profile
        raw_chapters = get_novel_chapters(str(raw_novel.get("novel_id") or raw_novel.get("id")))
        raw_chapters = apply_novel_status_access_boundaries(raw_chapters, raw_novel)
        prepared_novels = prepare_library_novels_for_access([raw_novel], raw_chapters, fast_viewer, complete_chapter_snapshot=True)
        novel_prepared = prepared_novels[0] if prepared_novels else prepare_novel_for_template(raw_novel)
        chapters, hidden_subscriber_count = build_chapter_display_list_for_access(raw_chapters, raw_novel, page_profile)
        subscription_gate = bool(
            novel_is_gift(raw_novel)
            and (crm_v20.is_v20_context(novel=raw_novel) or not page_profile.get("has_full_book_access"))
            and not viewer_can_access_required_role(str(page_profile.get("role") or "guest"), "traveler")
            and (not crm_v20.is_v20_context(novel=raw_novel) or novel_prepared.get("traveler_chapters_count", 0) > 0)
        )
        if subscription_gate:
            # The blurred table of contents is a visual preview, not an access
            # path. Keep every prepared row visible behind an inert overlay.
            hidden_subscriber_count = 0
            for chapter_item in chapters:
                chapter_item["is_paid_extra"] = False
                chapter_item["hidden"] = False
        return templates.TemplateResponse(request, "novel.html", {
            "app_title": app_title,
            "fox": get_fox(),
            "viewer": viewer,
            "novel": novel_prepared,
            "chapters": chapters,
            "hidden_subscriber_count": hidden_subscriber_count,
            "subscription_gate": subscription_gate,
            "chapter_missing_notice": request.query_params.get("notice") == CHAPTER_MISSING_NOTICE,
            "boosty_traveler_url": settings.boosty_traveler_url,
        })

    @router.get("/chapter/{chapter_id}")
    def chapter(request: Request, chapter_id: str, shared: bool = False):
        viewer = public_viewer(viewer_from_request(request))
        if not _viewer_can_use_app(viewer):
            return access_gate(request, viewer)
        raw_chapter = get_chapter_by_id(chapter_id, fresh=True)
        if not raw_chapter:
            parsed = parse_chapter_id(chapter_id) if len(chapter_id) <= 64 else None
            if parsed:
                novel = get_novel_by_id(str(parsed["novel_id"]), fresh=True)
                if _novel_is_reader_visible(novel):
                    return _missing_chapter_redirect(novel)
            if shared:
                return _missing_chapter_redirect()
            raise HTTPException(status_code=404, detail="Chapter not found")
        raw_novel = get_novel_by_id(str(raw_chapter.get("novel_id")), fresh=True)
        # MiniAppVisible is the source of truth for whether a novel exists in
        # the reader at all.  A guessed /chapter/<id> URL must not bypass the
        # library/TOC visibility filter, including in browser admin-preview.
        if not _novel_is_reader_visible(raw_novel):
            if shared:
                return _missing_chapter_redirect()
            raise HTTPException(status_code=404, detail="Novel not found")
        raw_chapters = get_novel_chapters(str(raw_chapter.get("novel_id")), fresh=True)
        raw_chapters = apply_novel_status_access_boundaries(raw_chapters, raw_novel)
        listed_chapter = next(
            (chapter for chapter in raw_chapters
             if str(chapter.get("chapter_id") or chapter.get("id") or "") == chapter_id),
            None,
        )
        if crm_v20.is_v20_context(raw_chapter, raw_novel):
            if listed_chapter is None or listed_chapter.get("crm_snapshot_id") != raw_chapter.get("crm_snapshot_id"):
                raw_chapter = dict(raw_chapter, crm_snapshot_id=0)
            else:
                raw_chapter = listed_chapter
        elif listed_chapter is not None:
            raw_chapter = listed_chapter
        profile = viewer_fast_access_profile(viewer, int(raw_chapter.get("novel_id") or 0) or None)
        access_decision = decide_chapter_access(raw_chapter, raw_novel, profile)
        decision = access_decision
        # A shared link to an existing but closed chapter follows the same
        # role-aware paywall / scheduled-release / permanent-lock path as TOC.
        prepared_chapter = prepare_chapter_for_access_template(raw_chapter, raw_novel, profile)
        prepared_novel = prepare_novel_for_template(raw_novel)
        info = get_chapter_index_info_for_access(raw_chapters, chapter_id, raw_novel, profile)
        previous_chapter, next_chapter = get_neighbor_chapters_for_access(raw_chapters, chapter_id, raw_novel, profile)
        next_locked_chapter = (
            get_next_locked_chapter_for_access(raw_chapters, chapter_id, raw_novel, profile)
            if decision.allowed
            else None
        )
        telegraph_content, telegraph_error = (None, "")
        if decision.allowed and decision.url:
            telegraph_content, telegraph_error = fetch_chapter_content(decision.url)
        return templates.TemplateResponse(request, "chapter.html", {
            "app_title": app_title,
            "fox": get_fox(),
            "viewer": viewer,
            "novel": prepared_novel,
            "chapter": prepared_chapter,
            "chapter_share_url": chapter_share_link(chapter_id),
            "chapter_index": info.get("chapter_index", 0),
            "available_chapters": info.get("available_chapters", 0),
            "is_locked": not decision.allowed,
            "telegraph_content": telegraph_content,
            "telegraph_error": telegraph_error,
            "access_copy": access_copy(decision.required_role),
            "access_paywall": access_paywall_copy(decision, raw_novel, profile, raw_chapter),
            "boosty_traveler_url": settings.boosty_traveler_url,
            "boosty_keeper_url": settings.boosty_keeper_url,
            "traveler_chat_id": settings.normalized_traveler_chat_id,
            "keeper_chat_id": settings.normalized_keeper_chat_id,
            "previous_chapter": previous_chapter,
            "next_chapter": next_chapter,
            "next_locked_chapter": next_locked_chapter,
        })

    @router.get("/api/library")
    def api_library(request: Request):
        viewer = public_viewer(viewer_from_request(request))
        if not viewer.get("authenticated") or (not viewer.get("user_id") and not viewer.get("admin_preview")):
            raise HTTPException(status_code=401, detail="Откройте приложение внутри Telegram")
        if not viewer.get("app_access"):
            raise HTTPException(status_code=403, detail="Доступ к читалке закрыт")
        # Keep HTML and JSON library access decisions on the same fast snapshot.
        # This prevents the two endpoints from drifting in role/entitlement logic.
        return {"items": _prepare_library_items(viewer)}

    return router
