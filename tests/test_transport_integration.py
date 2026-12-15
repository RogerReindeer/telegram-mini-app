"""Opt-in real Postgres engine test (PGlite), through FastAPI and the actual SQL RPC."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import uuid
from copy import deepcopy

import pytest
from fastapi.testclient import TestClient
from app.services import sync_transport as transport, sync
from app import security, middleware
from app.main import app
from tests.test_crm_v20 import novel, chapter, payload

ROOT = Path(__file__).resolve().parents[1]
def wire(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",",":")).encode()
def digest(body):
    return hashlib.sha256(body).hexdigest()

@pytest.fixture
def pg(monkeypatch):
    if not os.environ.get("TEST_TRANSPORT_PG"):
        pytest.skip("Set TEST_TRANSPORT_PG=1 and install @electric-sql/pglite")
    child = subprocess.Popen(["node", str(ROOT/"tests/transport-pg-bridge.cjs"),str(ROOT)],
                             stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding="utf-8")
    assert child.stdout.readline().strip()=="READY"
    def rpc(f,p):
        child.stdin.write(json.dumps({"f":f,"p":p},ensure_ascii=False)+"\n")
        child.stdin.flush()
        result=json.loads(child.stdout.readline())
        if "error" in result: raise RuntimeError(result["error"])
        return result["ret"]
    monkeypatch.setattr(transport,"db_rpc",rpc)
    monkeypatch.setattr(sync,"db_rpc",rpc)
    monkeypatch.setattr(transport,"supabase_ready",lambda:True)
    monkeypatch.setattr(sync,"supabase_ready",lambda:True)
    from dataclasses import replace
    monkeypatch.setattr(security,"settings",replace(security.settings,sync_token="transport-test"))
    monkeypatch.setattr(middleware,"settings",replace(middleware.settings,rate_limit_enabled=False))
    try:
        yield rpc
    finally:
        child.stdin.close()
        child.wait(timeout=15)

def test_transport_full_pipeline(pg, monkeypatch):
    api=TestClient(app)
    auth={"X-Sync-Token":"transport-test","Content-Type":"application/json"}
    def post(action,obj,code=200,headers=auth):
        res=api.post("/api/sync/session/"+action,content=wire(obj),headers=headers)
        assert res.status_code==code,(action,res.status_code,res.text[:500])
        out=res.json()
        assert out["ok"]==(code==200),out
        if code!=200: assert out["request_id"]
        return out
    def sql(q):
        return pg("sql",{"sql":q})
    assert api.get("/health").json()["sync_transport"]==transport.CAPABILITY
    assert api.post("/api/sync/session/start",json={}).status_code==403
    assert api.post("/api/sync/session/start",content=b"x"*(transport.MAX_REQUEST_BYTES+1),headers=auth).status_code==413
    # More than the old 2 MiB limit, including genuine Unicode and emoji.
    book=novel("gradual",32,(32,32,32))
    book["title_ru"]="Тестовая новелла 🦊"
    rows=[chapter(i,(True,True,True)) for i in range(1,33)]
    for row in rows:
        row["chapter_title"]+=" — "+("a"*69000)+" Лисья история 🎁"
    data=payload(book,rows)
    data["fox"]=[{"name":"fox_peek.png","url":"https://example.com/fox.png"}]
    assert len(wire(data))>2*1024*1024
    def prepare(data,mode="auto",validate=False):
        counts={c:len(data[c]) for c in transport.COLLECTIONS}
        start=dict(protocol_version=1,schema_version=20,source="Translation CRM",full_snapshot=True,
                   generated_at="2026-12-14T20:00:00+03:00",validate_only=validate,mode=mode,
                   client_run_id=str(uuid.uuid4()),counts=counts)
        session=post("start",start)
        assert post("start",start)==session
        sid=session["session_id"]
        entries=[]
        for c in transport.COLLECTIONS:
            for row in data[c]:
                b=wire(row)
                entries.append(dict(collection=c,id=transport.dto_id(c,row),sha256=digest(b),json=b.decode()))
        def pages(seq,include_json):
            result=[];batch=[]
            for e in seq:
                e=e if include_json else {k:v for k,v in e.items() if k!="json"}
                if batch and len(wire(batch+[e]))>420000:
                    result.append(batch);batch=[]
                batch.append(e)
            if batch:result.append(batch)
            return result
        mp=pages(entries,False); needed=[]; offset=0
        for i,b in enumerate(mp):
            msg=dict(session_id=sid,page_index=i,page_count=len(mp),entries=b)
            response=post("manifest",msg)
            assert post("manifest",msg)==response
            if i==0:
                wrong=deepcopy(msg);wrong["entries"][0]["sha256"]="0"*64
                post("manifest",wrong,409)
            needed.extend(entries[offset+j] for j in response["need_indices"]);offset+=len(b)
        rp=pages(needed,True)
        commit=dict(session_id=sid,base_revision=session["base_revision"],manifest_pages=len(mp),record_pages=len(rp),uploaded_records=len(needed),counts=counts)
        if rp:
            post("commit",commit,422)
            wrong=dict(session_id=sid,page_index=0,page_count=len(rp),entries=deepcopy(rp[0]))
            wrong["entries"][0]["json"]+=" "
            post("records",wrong,422)
        for i,b in enumerate(rp):
            msg=dict(session_id=sid,page_index=i,page_count=len(rp),entries=b)
            response=post("records",msg)
            assert post("records",msg)==response
        return session,commit,len(needed)
    # First full, no partial writes.
    s,c,n=prepare(data)
    assert s["mode"]=="full" and n==34
    assert sql("select count(*)::int as n from public.novels")[0]["n"]==0
    committed=post("commit",c)
    assert committed["status"]=="committed"
    assert post("commit",c)==committed
    assert sql("select count(*)::int as n from public.chapters where crm_active")[0]["n"]==32
    assert sql("select title_ru from public.novels")[0]["title_ru"]==book["title_ru"]
    # Preserve user history and admin visibility.
    sql("update public.novels set miniapp_visible=false where novel_id=1 returning novel_id")
    sql("insert into public.user_novel_state(telegram_user_id,novel_id,is_favorite,last_chapter_id) values(42,1,true,'1-2') returning novel_id")
    sql("insert into public.user_chapter_progress(telegram_user_id,chapter_id,novel_id,completed) values(42,'1-2',1,true) returning chapter_id")
    version=sql("select crm_snapshot_id from public.novels")[0]
    s,c,n=prepare(data)
    assert s["mode"]=="delta" and n==0
    post("commit",c)
    assert sql("select crm_snapshot_id from public.novels")[0]==version
    assert sql("select miniapp_visible from public.novels")[0]["miniapp_visible"] is False
    # One DTO changes only (title), followed by rights close/open and an absent chapter.
    data["chapters"][0]["chapter_title"]="Изменено 🎁"
    s,c,n=prepare(data); assert n==1
    post("commit",c)
    assert sql("select chapter_title from public.chapters where chapter_id='1-1'")[0]["chapter_title"]=="Изменено 🎁"
    for row in data["chapters"][1:]: row["chapter_title"]="Глава "+str(row["chapter_no"])
    for flag in ("free_access","traveler_access","keeper_access"):data["chapters"][0][flag]=False
    data["chapters"][0]["traveler_access_source"]=None;data["chapters"][0]["keeper_access_source"]=None
    data=payload(book,data["chapters"])
    before=sql("select * from crm_transport.state")
    s,c,n=prepare(data,validate=True)
    assert post("commit",c)["status"]=="validated"
    assert sql("select * from crm_transport.state")==before
    assert sql("select free_access from public.chapters where chapter_id='1-1'")[0]["free_access"] is True
    s,c,n=prepare(data)
    # Inject a failure after the catalog update. The transaction must roll back.
    sql("""create function public.fail_transport() returns trigger language plpgsql as $$begin raise exception 'test failure';end;$$""")
    sql("create trigger fail_transport before update on crm_transport.state for each row execute function public.fail_transport()")
    post("commit",c,500)
    assert sql("select * from crm_transport.state")==before
    assert sql("select free_access from public.chapters where chapter_id='1-1'")[0]["free_access"] is True
    sql("drop trigger fail_transport on crm_transport.state")
    post("commit",c)
    assert sql("select free_access from public.chapters where chapter_id='1-1'")[0]["free_access"] is False
    data["chapters"][0]=chapter(1,(True,True,True))
    data["chapters"].pop(1)
    data=payload(book,data["chapters"])
    stale,stale_commit,_=prepare(data)
    s,c,n=prepare(data)
    post("commit",c)
    assert sql("select free_access from public.chapters where chapter_id='1-1'")[0]["free_access"] is True
    assert sql("select crm_active,free_access from public.chapters where chapter_id='1-2'")[0]=={"crm_active":False,"free_access":False}
    assert sql("select completed from public.user_chapter_progress where chapter_id='1-2'")[0]["completed"] is True
    assert sql("select is_favorite,last_chapter_id from public.user_novel_state")[0]=={"is_favorite":True,"last_chapter_id":"1-2"}
    post("commit",stale_commit,409)
    # Interrupted staging and abort (including duplicate); full recovery after hash loss.
    s,c,n=prepare(data,mode="full"); assert s["mode"]=="full"
    post("abort",{"session_id":s["session_id"]});post("abort",{"session_id":s["session_id"]})
    post("commit",c,409)
    sql("delete from crm_transport.registry where collection='chapters' and id='1-1'")
    s,c,n=prepare(data);assert s["mode"]=="full" and n==32
    post("commit",c)

def test_transport_session_conflict_and_legacy(pg):
    api=TestClient(app)
    headers={"X-Sync-Token":"transport-test","Content-Type":"application/json"}
    def post(a,p,code=200):
        res=api.post("/api/sync/session/"+a,content=wire(p),headers=headers)
        assert res.status_code==code,(a,res.status_code,res.text)
        return res.json()
    data=payload(novel(),[chapter(1,(True,True,True))])
    data["novels"][0]["miniapp_visible"]=True
    pg("sql",{"sql":"insert into public.novels(novel_id,code,miniapp_visible) values(1,'old',false) returning novel_id"})
    rows=[]
    for c in transport.COLLECTIONS:
        for record in data[c]:
            raw=wire(record)
            rows.append({"collection":c,"id":transport.dto_id(c,record),"sha256":digest(raw),"json":raw.decode()})
    counts={"novels":1,"chapters":1,"fox":0}
    start=dict(protocol_version=1,schema_version=20,source="Translation CRM",full_snapshot=True,
               generated_at="2026-12-14T20:00:00+03:00",validate_only=False,mode="auto",client_run_id=str(uuid.uuid4()),counts=counts)
    s=post("start",start);sid=s["session_id"]
    # DB ownership boundary independent of the HTTP's single configured token.
    denied=pg("crm_sync_transport_v1",{"p_action":"abort","p_owner":"a"*64,"p_payload":{"session_id":sid}})
    assert denied["status_code"]==404
    def manifest(i,e):
        return {"session_id":sid,"page_index":i,"page_count":2,"entries":[{k:v for k,v in e.items() if k!="json"}]}
    post("manifest",manifest(1,rows[1]))
    commit={"session_id":sid,"base_revision":s["base_revision"],"manifest_pages":2,"record_pages":1,"uploaded_records":2,"counts":counts}
    post("commit",commit,422)
    post("manifest",manifest(0,rows[1]),422)
    post("manifest",manifest(0,rows[0]))
    post("records",{"session_id":sid,"page_index":0,"page_count":1,"entries":rows})
    post("commit",commit)
    assert pg("sql",{"sql":"select miniapp_visible from public.novels"})==[{"miniapp_visible":False}]
    normal=sync.validate_sync_payload(data)
    pg("apply_catalog_snapshot_v20",{"p_novels":normal["novels"],"p_chapters":normal["chapters"],"p_fox":normal["fox"]})
    start["client_run_id"]=str(uuid.uuid4())
    assert post("start",start)["mode"]=="full"
