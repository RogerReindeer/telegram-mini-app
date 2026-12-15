"""Always-on transport contract checks without external services."""
from dataclasses import replace
from hashlib import sha256
import json
import uuid
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from app import security, middleware
from app.main import app
from app.routers import system
from app.services import sync_transport as t
from tests.test_crm_v20 import chapter

def test_transport_health_requires_both_migrations(monkeypatch):
    monkeypatch.setattr(system, "crm_v20_health",lambda:{"supported_sync_schema_versions":[]})
    monkeypatch.setattr(system, "transport_health",lambda:{"sync_transport":t.CAPABILITY})
    assert "sync_transport" not in json.loads(system.health().body)
    monkeypatch.setattr(system, "crm_v20_health",lambda:{"supported_sync_schema_versions":[20]})
    assert json.loads(system.health().body)["sync_transport"]==t.CAPABILITY

def test_auth_and_utf8_limit(monkeypatch):
    monkeypatch.setattr(security,"settings",replace(security.settings,sync_token="test-secret"))
    monkeypatch.setattr(middleware,"settings",replace(middleware.settings,rate_limit_enabled=False))
    client=TestClient(app)
    path="/api/sync/session/start"
    assert client.post(path,json={}).status_code==403
    response=client.post(path,content=("🎁"*(t.MAX_REQUEST_BYTES//4+1)).encode(),headers={"Authorization":"Bearer test-secret"})
    assert response.status_code==413 and response.json()["ok"] is False
    response=client.post(path,content=b'{"mode":"auto","mode":"full"}',headers={"X-Sync-Token":"test-secret"})
    assert response.status_code==422 and response.json()["request_id"]

def test_record_hash_uses_exact_utf8_not_reencoded():
    row=chapter(1,(True,True,True))
    row["chapter_title"]="Лисья глава 🎁"
    raw=json.dumps(row,ensure_ascii=False,indent=2)
    entry={"collection":"chapters","id":"1-1","sha256":sha256(raw.encode()).hexdigest(),"json":raw}
    page={"session_id":str(uuid.uuid4()),"page_index":0,"page_count":1,"entries":[entry]}
    t.validate_action("records",page)
    entry["json"]=json.dumps(row,ensure_ascii=True)
    with pytest.raises(HTTPException) as exc:t.validate_action("records",page)
    assert exc.value.status_code==422

def test_archive_is_fail_closed():
    from app.services.crm_v20 import snapshot_matches
    from tests.test_crm_v20 import novel
    ch=chapter(1,(True,True,True))
    assert snapshot_matches(ch,novel())
    assert not snapshot_matches(dict(ch,crm_active=False),novel())
    assert not snapshot_matches(ch,dict(novel(),crm_active=False))
