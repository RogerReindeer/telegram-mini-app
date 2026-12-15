from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request, Response
from starlette.concurrency import run_in_threadpool

from ..config import settings
from ..security import read_json_payload, require_admin_token
from ..services.auth import AUTH_COOKIE_NAME, authenticate_telegram_viewer, make_session_token, public_subscription_summary, viewer_access_profile, viewer_from_request

SESSION_COOKIE = AUTH_COOKIE_NAME


def create_auth_router() -> APIRouter:
    router = APIRouter(prefix="/api/auth")

    @router.get("/me")
    def me(request: Request):
        viewer = viewer_from_request(request)
        return {"viewer": viewer, "access": viewer_access_profile(viewer)}

    @router.get("/subscription")
    def subscription(request: Request, refresh: bool = True):
        viewer = viewer_from_request(request)
        profile = viewer_access_profile(viewer, force_group_refresh=refresh)
        summary = public_subscription_summary(viewer, profile)
        # Boosty links are public UI configuration. Returning both levels lets
        # Settings render one compact support-level control.
        summary["support"] = {
            "traveler_url": settings.boosty_traveler_url,
            "keeper_url": settings.boosty_keeper_url,
        }
        if viewer.get("authenticated") or viewer.get("admin_preview"):
            from ..services.catalog import get_all_novels, get_chapters_for_novel_ids
            from ..services.reader import subscription_catalog_benefits
            novels=get_all_novels()
            summary["catalog_benefits"]=subscription_catalog_benefits(
                novels,get_chapters_for_novel_ids([n["novel_id"] for n in novels]))
        return summary

    @router.post("/telegram")
    async def telegram(request: Request, response: Response):
        payload = await read_json_payload(request, max_bytes=64 * 1024)
        viewer = await run_in_threadpool(
            authenticate_telegram_viewer,
            str(payload.get("init_data") or ""),
        )
        response.set_cookie(SESSION_COOKIE, make_session_token(viewer), httponly=True, secure=True, samesite="none")
        return {"status": "ok", "viewer": viewer}

    @router.post("/logout")
    def logout(response: Response):
        response.delete_cookie(SESSION_COOKIE)
        return {"status": "ok"}

    @router.get("/debug")
    def debug(request: Request, refresh: bool = False):
        if not settings.access_debug_enabled:
            raise HTTPException(status_code=404, detail="Not found")
        if settings.app_env == "production":
            require_admin_token(request)
        viewer = viewer_from_request(request)
        profile = viewer_access_profile(viewer, force_group_refresh=refresh)
        groups = profile.get("groups") or {}
        subscriptions = profile.get("subscriptions") or []
        entitlements = profile.get("book_entitlements") or []
        role = profile.get("role") or "guest"
        rights = {
            "role": role,
            "can_use_app": bool(profile.get("app_access")),
            "app_access_source": profile.get("app_access_source") or "",
            "group_role": profile.get("group_role") or "guest",
            "subscription_role": profile.get("subscription_role") or "guest",
            "can_view_gift_books": role in {"traveler", "keeper"},
            "can_read_premium_releases": role == "keeper",
            "book_entitlements_count": len(entitlements),
            "full_book_novel_ids": [
                item.get("novel_id")
                for item in entitlements
                if item.get("access_type") == "full_book" and item.get("novel_id") is not None
            ],
            "has_full_book_access": bool(profile.get("has_full_book_access")),
        }
        return {
            "viewer": viewer,
            "telegram": viewer,
            "rights": rights,
            "groups": groups,
            "subscriptions": subscriptions,
            "reader_coin_entitlements": profile.get("reader_coin_entitlements") or [],
            "chapter_entitlements": profile.get("chapter_entitlements") or [],
            "book_entitlements": entitlements,
            "configuration": {
                "main": {
                    "label": "Основная группа",
                    "chat_id": settings.main_chat_id,
                    "normalized_chat_id": settings.normalized_main_chat_id,
                    "invite_url": settings.main_group_invite_url,
                },
                "traveler": {
                    "label": "🌱 Странствующий читатель",
                    "chat_id": settings.traveler_chat_id,
                    "normalized_chat_id": settings.normalized_traveler_chat_id,
                    "chat_ids": list(settings.traveler_chat_ids),
                    "payment_url": settings.boosty_traveler_url,
                },
                "keeper": {
                    "label": "📜 Хранитель свитков",
                    "chat_id": settings.keeper_chat_id,
                    "normalized_chat_id": settings.normalized_keeper_chat_id,
                    "chat_ids": list(settings.keeper_chat_ids),
                    "payment_url": settings.boosty_keeper_url,
                },
            },
            "checked_at": profile.get("checked_at"),
            "refresh": refresh,
        }

    return router
