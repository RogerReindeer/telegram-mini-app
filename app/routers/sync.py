from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from ..security import SYNC_JSON_BODY_LIMIT_BYTES, read_json_payload, require_sync_token
from ..services.sync import build_validation_response, run_sync

router = APIRouter()


def _json_response_payload(response: Any) -> dict[str, Any]:
    if isinstance(response, JSONResponse):
        body = response.body.decode("utf-8") if isinstance(response.body, (bytes, bytearray)) else str(response.body)
        return json.loads(body or "{}")
    if isinstance(response, dict):
        return response
    return {}


@router.post("/api/sync")
async def api_sync(request: Request):
    require_sync_token(request)
    payload = await read_json_payload(request, max_bytes=SYNC_JSON_BODY_LIMIT_BYTES)
    return await run_in_threadpool(run_sync, payload)


@router.post("/sync")
async def legacy_sync(request: Request):
    require_sync_token(request)
    payload = await read_json_payload(request, max_bytes=SYNC_JSON_BODY_LIMIT_BYTES)
    return await run_in_threadpool(run_sync, payload)


@router.post("/api/sync/validate")
async def api_sync_validate(request: Request):
    require_sync_token(request)
    payload = await read_json_payload(request, max_bytes=SYNC_JSON_BODY_LIMIT_BYTES)
    return build_validation_response(payload)


@router.post("/sync/validate")
async def legacy_sync_validate(request: Request):
    require_sync_token(request)
    payload = await read_json_payload(request, max_bytes=SYNC_JSON_BODY_LIMIT_BYTES)
    return build_validation_response(payload)


@router.post("/api/sync/session/{action}")
async def sync_transport_action(action: str, request: Request):
    import hashlib
    from ..security import read_limited_body, token_from_request
    from ..services import sync_transport as transport
    require_sync_token(request)
    body = await read_limited_body(request, max_bytes=transport.MAX_REQUEST_BYTES)
    try:
        payload = transport.parse_json(body.decode("utf-8"))
        if not isinstance(payload, dict):
            raise ValueError()
    except (ValueError, UnicodeError, RecursionError):
        transport.fail(422, "invalid_json")
    # Same configured sync credential; session_id never authorizes a request.
    owner = hashlib.sha256(("crm-transport-v1:" + token_from_request(request)).encode("utf-8")).hexdigest()
    result = await run_in_threadpool(transport.handle, action, payload, hashlib.sha256(body).hexdigest(),
                                    owner, len(body), getattr(request.state,"request_id",""))
    return JSONResponse(result)
