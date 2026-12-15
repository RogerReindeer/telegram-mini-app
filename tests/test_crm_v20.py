"""Contract regression coverage for Translation CRM schema 20."""
from copy import deepcopy
import time

import pytest
from app.services import crm_v20, sync, auth
from app.services.access import decide_chapter_access, apply_novel_status_access_boundaries, access_paywall_copy
from app.services.catalog import adapt_novel_from_db, adapt_chapter_from_db
from app.services.reader import get_chapter_index_info_for_access, prepare_chapter_for_access_template, prepare_library_novels_for_access

ROLES = ("guest", "traveler", "keeper")
def novel(model="locked", main=84, limits=(30,30,40), **kw):
    return dict(novel_id=1, code="test", title_ru="Test", publication_model=model,
                main_chapters=main, free_limit=limits[0], traveler_limit=limits[1], keeper_limit=limits[2],
                total_chapters=main, translated_chapters=0, translated_original_chapters=0,
                free_access_through="0", traveler_access_through="0", keeper_access_through="0",
                free_chapters=0, subscriber_chapters=0, keeper_chapters=0, early_access_chapters=0,
                miniapp_visible=True, crm_snapshot_id=10, **kw)

def chapter(no, flags, *, row=None, part=None, extra=False, main_date="2025-01-01", early_date=None, source=True):
    return dict(novel_id=1, chapter_id=f"1-{no}" + (f"-{part}" if part else ""),
                chapter_no=row or no, source_chapter_no=no, part_no=str(part) if part else None,
                chapter_title=f"Chapter {no}", translation_date="2025-01-01",
                free_access=flags[0], traveler_access=flags[1], keeper_access=flags[2], is_extra=extra,
                traveler_access_source="crm_actual" if flags[1] else None,
                keeper_access_source="crm_actual" if flags[2] else None,
                main_release_date=main_date, early_access_release_date=early_date,
                free_release_date=main_date, premium_release_date=early_date,
                telegraph_free_url="https://telegra.ph/Test-01-01" if source else None,
                telegraph_premium_url="https://teletype.in/@test/example" if source else None,
                is_visible=source, crm_snapshot_id=10)

def decisions(ch, book):
    return tuple(decide_chapter_access(ch, book, {"role":role,"app_access":True}).allowed for role in ROLES)

def payload(book, rows):
    book = deepcopy(book)
    book.update(zip(crm_v20.COUNTERS, [sum(ch[key] for ch in rows) for key in crm_v20.FLAGS]))
    book["early_access_chapters"] = book["keeper_chapters"]-book["subscriber_chapters"]
    return dict(schema_version=20, full_snapshot=True, source="Translation CRM", novels=[book], chapters=deepcopy(rows), fox=[])

@pytest.mark.parametrize("ch,expected",[
    (chapter(30,(True,True,True),part=1), (True,True,True)),
    (chapter(30,(False,False,True),part=2), (False,False,True)),
    (chapter(31,(False,False,True)), (False,False,True)),
    (chapter(40,(False,False,True)), (False,False,True)),
    (chapter(41,(False,False,False)), (False,False,False)),
    (chapter(41,(False,False,True)), (False,False,False)),
    (chapter(85,(False,False,False),extra=True), (False,False,False)),
    (chapter(30,(False,False,False)), (False,False,False)),
])
def test_locked_split_and_final(ch,expected):
    assert decisions(ch,novel()) == expected

@pytest.mark.parametrize("model,limits,extra,flags,expected,mini", [
    ("gradual",(10,13,13),False,(True,True,True),(True,True,True),False),
    ("gradual",(10,13,13),True,(False,True,True),(False,True,True),False),
    ("gift",(0,13,13),True,(False,True,True),(False,True,True),False),
    ("gift",(0,13,13),False,(False,False,True),(False,False,True),False),
    ("gift",(0,13,13),False,(True,True,True),(False,False,False),False),
    ("gradual",(10,10,10),False,(True,True,True),(True,True,True),True),
    ("gradual",(10,13,13),True,(True,True,True),(True,True,True),True),
])
def test_publication_models(model,limits,extra,flags,expected,mini):
    book=novel(model,10,limits,access_model="🧲 Mini" if mini else None, post_icons="🎁" if model!="gift" else "🌱")
    assert decisions(chapter(11 if extra else 10,flags,extra=extra),book)==expected

def test_plans_never_grant_access_and_permanent_lock_has_no_date():
    book=novel()
    unreleased=chapter(30,(False,False,False),main_date="2099-01-01")
    decision=decide_chapter_access(unreleased,book,{"role":"guest"})
    assert not decision.allowed and decision.release_date=="2099-01-01"
    locked=decide_chapter_access(chapter(41,(False,False,False),main_date="2099-01-01"),book,{"role":"keeper","has_full_book_access":True})
    assert locked.status=="crm_permanent_locked" and not locked.release_date
    assert not access_paywall_copy(locked,book,{"role":"keeper"})["show_subscription_choices"]

def test_unknown_policy_missing_source_mismatched_snapshot_and_no_base():
    ch=chapter(30,(True,True,True))
    assert decisions(dict(ch,crm_snapshot_id=9),novel())==(False,False,False)
    assert decisions(dict(ch,telegraph_free_url=None,telegraph_premium_url=None),novel())==(False,False,False)
    assert decisions(ch,novel(limits=(None,30,40)))==(False,False,False)
    assert not decide_chapter_access(ch,novel(),{"role":"keeper","app_access":False}).allowed
    assert not decide_chapter_access(ch,novel(),{"role":"unknown"}).allowed
    assert decisions(adapt_chapter_from_db(dict(ch,crm_snapshot_id=0)),adapt_novel_from_db(dict(novel(),crm_snapshot_id=0)))==(False,False,False)

def test_actual_flags_beyond_boundary_and_no_reconstruction():
    book=novel()
    book["free_access_through"]="1"
    rows=[chapter(30,(True,True,True)),chapter(29,(False,False,False))]
    assert apply_novel_status_access_boundaries(rows,book)==rows
    assert decisions(rows[0],book)==(True,True,True)
    assert decisions(rows[1],book)==(False,False,False)

def test_validate_full_payload_and_legacy_downgrade(monkeypatch):
    book=novel()
    rows=[chapter(30,(True,True,True),part=1), chapter(30,(False,False,True),row=31,part=2),chapter(41,(False,False,False),row=42)]
    wire=payload(book,rows)
    def forbid(*a,**kw): raise AssertionError("Validation must not touch database")
    for name in ("db_rpc","db_insert","db_update","db_upsert","db_delete","db_select"):
        monkeypatch.setattr(sync,name,forbid)
    result=sync.validate_sync_payload(wire)
    assert result["ok"], result["errors"]
    assert result["chapters"][0]["free_access"] is True
    assert result["chapters"][2]["free_access"] is False
    assert result["chapters"][0]["main_release_date"]=="2025-01-01"
    assert not sync.validate_sync_payload(dict(wire,schema_version=19))["ok"]
    assert not sync.validate_sync_payload(dict(wire,full_snapshot=False))["ok"]
    wire["chapters"][1]["keeper_access"]=False
    assert not sync.validate_sync_payload(wire)["ok"]

def test_validate_null_and_zero_distinct_and_invalid_flags():
    b=novel(None,10,(None,None,None))
    closed=payload(b,[chapter(1,(False,False,False))])
    result=sync.validate_sync_payload(closed)
    assert result["ok"] and result["novels"][0]["free_limit"] is None and result["warnings"]
    assert not sync.validate_sync_payload(payload(b,[chapter(1,(True,True,True))]))["ok"]
    b=novel("gift",10,(0,10,10))
    assert sync.validate_sync_payload(payload(b,[chapter(1,(False,True,True))]))["novels"][0]["free_limit"]==0
    assert not sync.validate_sync_payload(payload(b,[chapter(1,(False,True,True),source=False)]))["ok"]

def test_render_metadata_counts_parts_and_never_exposes_locked_url():
    b=novel()
    rows=[chapter(30,(True,True,True),part=1), chapter(30,(True,True,True),row=31,part=2),
          chapter(31,(False,False,True),row=32)]
    profile={"role":"guest","app_access":True}
    item=prepare_chapter_for_access_template(rows[2],b,profile)
    assert not item["url"] and not any(k.startswith("telegraph_") for k in item)
    assert get_chapter_index_info_for_access(rows,"1-30-2",b,profile)=={"chapter_index":2,"available_chapters":2}
    items=prepare_library_novels_for_access([adapt_novel_from_db(b)],rows,{"__fast_access_profile":profile},complete_chapter_snapshot=True)
    assert items[0]["available_chapters_count"]==2 and items[0]["keeper_chapters_count"]==3
    assert items[0]["crm_v20"] and items[0]["library_access_label"] == "🔒 Ознакомительный доступ — до 30 главы"

def test_health_only_advertises_after_migration(monkeypatch):
    monkeypatch.setattr(sync,"supabase_ready",lambda:True)
    def missing(*a): raise RuntimeError("RPC missing")
    monkeypatch.setattr(sync,"db_rpc",missing)
    assert sync.crm_v20_health()["supported_sync_schema_versions"]==[]
    monkeypatch.setattr(sync,"db_rpc",lambda *a:{"schema_version":20,"snapshot_ready":False})
    assert sync.crm_v20_health()=={"supported_sync_schema_versions":[20],"crm_snapshot_ready":False}

def test_known_subscription_expiry_caps_session(monkeypatch):
    monkeypatch.setattr(auth,"APP_ENV","test")
    now=int(time.time())
    token=auth.make_session_token({"user_id":1,"role":"keeper","app_access":True,"access_valid_until":now+2})
    assert auth.parse_session_token(token)["role"]=="keeper"
    monkeypatch.setattr(auth.time,"time",lambda:now+2)
    assert auth.parse_session_token(token) is None

def test_direct_route_does_not_fetch_closed_urls_and_rechecks_snapshot(monkeypatch):
    from fastapi.testclient import TestClient
    from app.application import app
    from app.routers import catalog
    book=adapt_novel_from_db(novel())
    row=adapt_chapter_from_db(chapter(30,(False,False,True)))
    current={"row":row,"role":"guest"}
    viewer=lambda request: {"authenticated":True,"user_id":123,"role":current["role"],"app_access":True,"auth_version":5}
    monkeypatch.setattr(catalog,"viewer_from_request",viewer)
    monkeypatch.setattr(catalog,"viewer_fast_access_profile",lambda viewer, novel_id=None: dict(viewer))
    monkeypatch.setattr(catalog,"get_chapter_by_id",lambda id, *, fresh: current["row"] if fresh else None)
    monkeypatch.setattr(catalog,"get_novel_by_id",lambda id, *, fresh: book if fresh else None)
    monkeypatch.setattr(catalog,"get_novel_chapters",lambda id, *, fresh: [current["row"]] if fresh else [])
    monkeypatch.setattr(catalog,"get_fox",lambda:{})
    calls=[]
    def fetch(url):
        calls.append(url)
        return ({"content_html":"<p>PRIVATE_CHAPTER_TEXT</p>","html":"<p>PRIVATE_CHAPTER_TEXT</p>"},"")
    monkeypatch.setattr(catalog,"fetch_chapter_content",fetch)
    client=TestClient(app)
    r=client.get("/chapter/1-30")
    assert r.status_code==200 and r.headers["cache-control"]=="no-store"
    assert not calls and "PRIVATE_CHAPTER_TEXT" not in r.text and "telegra.ph/Test-01-01" not in r.text and 'data-is-locked="true"' in r.text
    current["role"]="keeper"
    r=client.get("/chapter/1-30")
    assert r.status_code==200 and len(calls)==1 and 'data-is-locked="false"' in r.text
    current["row"]=adapt_chapter_from_db(chapter(30,(False,False,False)))
    r=client.get("/chapter/1-30")
    assert r.status_code==200 and len(calls)==1 and 'data-is-locked="true"' in r.text
