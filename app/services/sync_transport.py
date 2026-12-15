"""CRM v20 transport v1. The DB owns receipts, staging and atomic publication."""
from __future__ import annotations

import hashlib
import json
import logging
import re
import time
import uuid
from datetime import datetime
from typing import Any

from fastapi import HTTPException

from ..cache import clear_catalog_cache, clear_image_cache, clear_telegraph_cache
from ..config import settings
from ..database import db_rpc, supabase_ready
from . import sync as legacy
from . import crm_v20

MAX_REQUEST_BYTES = 512 * 1024
MAX_RECORDS = 100_000
COLLECTIONS = ("novels", "chapters", "fox")
SHA256 = re.compile(r"[0-9a-f]{64}\Z")
LOG = logging.getLogger("miniapp.sync_transport")
CAPABILITY = dict(protocol_version=1, max_request_bytes=MAX_REQUEST_BYTES,
                  atomic_commit=True, delta=True, validate_only=True)


def fail(status: int, code: str) -> None:
    raise HTTPException(status_code=status, detail=code)


def exact_int(value: Any, minimum=0, maximum=MAX_RECORDS) -> bool:
    return type(value) is int and minimum <= value <= maximum


def valid_text(value: Any, maximum=128) -> bool:
    return isinstance(value, str) and 0 < len(value) <= maximum and "\x00" not in value


def sha(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def encode(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False)


def parse_json(value: str) -> Any:
    def bad_constant(_):
        raise ValueError("nonfinite")
    def unique_pairs(pairs):
        out = {}
        for key, val in pairs:
            if key in out:
                raise ValueError("duplicate key")
            out[key] = val
        return out
    return json.loads(value, parse_constant=bad_constant, object_pairs_hook=unique_pairs)


def validate_counts(counts):
    if (not isinstance(counts, dict) or set(counts) != set(COLLECTIONS)
            or not all(exact_int(v) for v in counts.values())
            or counts["novels"] == 0 or sum(counts.values()) > MAX_RECORDS):
        fail(422, "invalid_counts")
    return counts


def dto_id(collection: str, row: dict) -> str:
    if collection == "novels":
        key = row.get("novel_id")
        if type(key) is int and key > 0:
            return str(key)
        if isinstance(key, str) and re.fullmatch(r"[1-9][0-9]*", key):
            return key
        fail(422, "invalid_novel_id")
    key = row.get({"chapters": "chapter_id", "fox": "name"}[collection])
    if not valid_text(key, 512):
        fail(422, "invalid_record_id")
    return key


def record_shape(collection, row):
    """Early per-row validation; full cross-record validation runs at commit."""
    try:
        if collection == "novels":
            legacy._v20_shape(row, crm_v20.NOVEL_FIELDS)
            normalized = legacy.normalize_novel_row(row)
        elif collection == "chapters":
            legacy._v20_shape(row, crm_v20.CHAPTER_FIELDS, chapter=True)
            normalized = legacy.normalize_chapter_row(row)
        else:
            normalized = legacy.normalize_fox_row(row)
        if collection != "fox" and dto_id(collection, normalized) != dto_id(collection, row):
            fail(422, "record_key_normalization_mismatch")
        if collection == "fox" and (not normalized.get("url") or not normalized.get("name")):
            fail(422, "invalid_fox_record")
    except HTTPException:
        raise
    except Exception:
        fail(422, "invalid_v20_record")


def validate_action(action: str, p: dict) -> None:
    if action == "start":
        if (type(p.get("protocol_version")) is not int or p["protocol_version"] != 1
                or type(p.get("schema_version")) is not int or p["schema_version"] != 20
                or p.get("source") != "Translation CRM" or p.get("full_snapshot") is not True
                or type(p.get("validate_only")) is not bool or p.get("mode") not in ("auto", "full")
                or not valid_text(p.get("client_run_id")) or not valid_text(p.get("generated_at"))):
            fail(422, "invalid_start")
        try:
            d = datetime.fromisoformat(p["generated_at"].replace("Z", "+00:00"))
            if d.tzinfo is None:
                raise ValueError()
        except ValueError:
            fail(422, "invalid_generated_at")
        validate_counts(p.get("counts"))
        return
    try:
        if str(uuid.UUID(p["session_id"])) != p["session_id"]:
            raise ValueError()
    except (ValueError, KeyError, TypeError, AttributeError):
        fail(422, "invalid_session_id")
    if action == "abort":
        return
    if action == "commit":
        if ("base_revision" not in p or (p["base_revision"] is not None and not valid_text(p["base_revision"]))
                or not exact_int(p.get("manifest_pages"), 1)
                or not exact_int(p.get("record_pages"))
                or not exact_int(p.get("uploaded_records"))):
            fail(422, "invalid_commit")
        validate_counts(p.get("counts"))
        return
    if (not exact_int(p.get("page_count"), 1) or not exact_int(p.get("page_index"))
            or p["page_index"] >= p["page_count"] or not isinstance(p.get("entries"), list)
            or not p["entries"] or len(p["entries"]) > MAX_RECORDS):
        fail(422, "invalid_page")
    seen = set()
    for entry in p["entries"]:
        if (not isinstance(entry, dict) or not isinstance(entry.get("collection"), str)
                or entry["collection"] not in COLLECTIONS or not valid_text(entry.get("id"), 512)
                or not isinstance(entry.get("sha256"), str) or not SHA256.fullmatch(entry["sha256"])):
            fail(422, "invalid_entry")
        key = (entry["collection"], entry["id"])
        if key in seen:
            fail(422, "duplicate_entry")
        seen.add(key)
        if action == "records":
            raw = entry.get("json")
            if not isinstance(raw, str):
                fail(422, "record_json_required")
            try:
                if sha(raw) != entry["sha256"]:
                    fail(422, "hash_mismatch")
                row = parse_json(raw)
                if not isinstance(row, dict) or dto_id(entry["collection"], row) != entry["id"]:
                    fail(422, "record_key_mismatch")
                record_shape(entry["collection"], row)
            except HTTPException:
                raise
            except (UnicodeError, ValueError, TypeError, RecursionError):
                fail(422, "invalid_record_json")


def rpc(action, owner, payload):
    if not supabase_ready():
        fail(503, "database_unavailable")
    try:
        result = db_rpc("crm_sync_transport_v1", {"p_action": action, "p_owner": owner, "p_payload": payload})
    except Exception:
        # Never log PostgREST errors: they can contain SQL values/private links.
        fail(503, "transport_database_unavailable")
    if not isinstance(result, dict):
        fail(503, "invalid_database_response")
    if result.get("ok") is not True:
        status = result.get("status_code")
        code = result.get("error")
        fail(status if status in {400,403,404,409,410,413,422,429,500,503} else 500,
             code if isinstance(code,str) and re.fullmatch(r"[a-z0-9_]{1,80}",code) else "transport_database_error")
    return result


def transport_health():
    if not supabase_ready():
        return {}
    try:
        result = db_rpc("crm_sync_transport_status_v1", {})
        if isinstance(result, dict) and result.get("protocol_version") == 1 and result.get("ready") is True:
            return {"sync_transport": CAPABILITY.copy()}
    except Exception:
        pass
    return {}


def _commit(owner: str, p: dict, body_hash: str):
    internal = {**p, "_body_hash": body_hash}
    sealed = rpc("prepare", owner, internal)
    if sealed.get("status") in {"committed", "validated"}:
        if sealed["status"] == "committed":
            clear_catalog_cache(); clear_telegraph_cache(); clear_image_cache()
        return sealed
    sid = p["session_id"]
    snapshot = {"source": "Translation CRM", "schema_version":20, "full_snapshot":True,
                **{c: [] for c in COLLECTIONS}}
    metadata = {}
    offset = 0
    expected = sum(p["counts"].values())
    while offset < expected:
        chunk = rpc("read", owner, {"session_id": sid, "offset": offset, "_body_hash":body_hash})
        rows = chunk.get("entries")
        if not isinstance(rows, list) or not rows or offset + len(rows) > expected:
            fail(503, "incomplete_staging_read")
        for entry in rows:
            collection, key, raw = entry["collection"], entry["id"], entry["json"]
            if collection not in COLLECTIONS or sha(raw) != entry["sha256"]:
                fail(422, "invalid_stored_hash")
            try:
                row = parse_json(raw)
                if not isinstance(row, dict) or dto_id(collection,row) != key:
                    fail(422,"record_key_mismatch")
            except (ValueError,TypeError,UnicodeError, RecursionError):
                fail(422,"invalid_record_json")
            if (collection,key) in metadata:
                fail(422,"duplicate_stored_entry")
            metadata[(collection,key)] = entry.get("normal_hash")
            snapshot[collection].append(row)
        offset += len(rows)
    if {c:len(snapshot[c]) for c in COLLECTIONS} != p["counts"]:
        fail(422, "snapshot_count_mismatch")
    result = legacy.validate_sync_payload(snapshot)
    if not result["ok"]:
        # Validation errors can contain private content. Return only safe codes/count.
        error_codes = sorted({str(i.get("code")) for i in result.get("issues",[]) if i.get("severity")=="error"})
        safe_codes = [c for c in error_codes if re.fullmatch(r"[a-z0-9_]{1,80}",c)]
        LOG.warning("crm_transport_validation_failed session=%s codes=%s errors=%d", sid, safe_codes, len(result["errors"]))
        fail(422, "snapshot_validation_failed:" + ",".join(safe_codes))
    # Persist only normalizations not already confirmed for this exact input.
    batch, size = [], 0
    for collection in COLLECTIONS:
        normalized_rows = result[collection]
        if len(normalized_rows) != p["counts"][collection]:
            fail(422, "normalization_count_mismatch")
        for raw_row, row in zip(snapshot[collection], normalized_rows):
            row = {k:v for k,v in row.items() if not str(k).startswith("__")}
            key = dto_id(collection, raw_row)
            normal_hash = sha(encode(row))
            if metadata[(collection,key)] == normal_hash:
                continue
            entry = {"collection":collection,"id":key,"normal":row,"normal_hash":normal_hash}
            entry_size = len(json.dumps(entry, ensure_ascii=True))
            if batch and size + entry_size > MAX_REQUEST_BYTES-2048:
                rpc("stage_normal", owner, {"session_id":sid,"_body_hash":body_hash,"entries":batch})
                batch, size = [], 0
            batch.append(entry); size += entry_size + 1
    if batch:
        rpc("stage_normal", owner, {"session_id":sid,"_body_hash":body_hash,"entries":batch})
    # The DB again checks base revision, stage completeness and prune protection;
    # revision, catalog and exact input registry are committed together.
    committed = rpc("finish", owner, {"session_id":sid,"_body_hash":body_hash,
                          "prune_limit":max(0.0,min(.95,float(settings.sync_max_prune_ratio or .35)))})
    if committed.get("status") == "committed":
        clear_catalog_cache(); clear_telegraph_cache(); clear_image_cache()
    return committed


def handle(action: str, payload: dict, body_hash: str, owner: str, body_bytes: int, request_id: str):
    started = time.monotonic()
    if action not in {"start", "manifest", "records", "commit", "abort"}:
        fail(404, "unknown_transport_action")
    validate_action(action, payload)
    # Private server keys always come from the server, not from caller payload.
    safe = {k:v for k,v in payload.items() if not k.startswith("_")}
    try:
        if action == "commit":
            try:
                result = _commit(owner, safe, body_hash)
            except HTTPException as error:
                # A concurrent identical retry may have completed publication
                # while this request was reading the sealed snapshot.
                if error.status_code != 409:
                    raise
                result = rpc("prepare", owner, {**safe, "_body_hash":body_hash})
                if result.get("status") not in ("committed", "validated"):
                    raise error
                if result["status"] == "committed":
                    clear_catalog_cache(); clear_telegraph_cache(); clear_image_cache()
        else:
            result = rpc(action, owner, {**safe, "_body_hash":body_hash})
    except HTTPException as error:
        LOG.warning("crm_transport action=%s session=%s status=error http=%s bytes=%s ms=%s request_id=%s",
                    action, safe.get("session_id",""), error.status_code, body_bytes,
                    round((time.monotonic()-started)*1000), request_id)
        raise
    LOG.info("crm_transport action=%s session=%s mode=%s status=%s accepted=%s uploaded=%s counts=%s bytes=%s ms=%s request_id=%s",
             action, result.get("session_id", safe.get("session_id","")), result.get("mode",""),
             result.get("status",""), result.get("accepted",0), safe.get("uploaded_records",0),
             result.get("counts",safe.get("counts",{})), body_bytes,
             round((time.monotonic()-started)*1000), request_id)
    return result
