from datetime import date
from collections import Counter
import pytest
from app.services import analytics, auth, catalog
from app.services.reader import library_crm_metadata, subscription_catalog_benefits, prepare_novel_for_template
from tests.test_crm_v20 import novel, chapter
from app.routers import catalog as routes

def book(nid, model="gradual", main=4, limits=(4,4,4), **kw):
    return dict(novel(model,main,limits),novel_id=nid,code=f"book-{nid}",status="completed",**kw)

def row(nid,no,flags,**kw):
    return dict(chapter(no,flags,**kw),novel_id=nid,chapter_id=f"{nid}-{no}")

def test_activity_first_completion_moscow_no_invented_dates(monkeypatch):
    progress=[{"novel_id":1,"chapter_id":"1-1","completed":True,"last_read_at":"2026-12-10T12:00:00Z"},
              {"novel_id":1,"chapter_id":"1-2","progress_percent":.95,"last_read_at":"2026-12-14T12:00:00Z"},
              {"novel_id":2,"chapter_id":"2-1","progress_percent":.3,"last_read_at":"2026-12-13T12:00:00Z"}]
    states=[{"novel_id":1,"is_reading":True,"is_finished":False,"last_read_at":"2099-01-01"},
            {"novel_id":3,"is_finished":True,"updated_at":"2099-01-01"}]
    events=[{"chapter_id":"1-1","created_at":"2026-11-30T21:05:00Z"},
            {"chapter_id":"1-1","created_at":"2026-12-15T00:00:00Z"},
            {"chapter_id":"1-3","created_at":"2026-12-01T04:00:00Z"}]
    from datetime import datetime
    class Fixed(datetime):
        @classmethod
        def now(cls,tz=None):return cls(2026,12,15,12,tzinfo=tz)
    monkeypatch.setattr(analytics,"datetime",Fixed)
    def select(table,**kw):
        assert kw["filters"]["telegram_user_id"]=="eq.42"
        if table=="analytics_events": assert kw["filters"]["event_name"]=="eq.chapter_complete"
        return {"user_chapter_progress":progress,"user_novel_state":states,"analytics_events":events}[table]
    monkeypatch.setattr(analytics,"db_select",select)
    result=analytics.personal_reading_stats(42)
    assert result["chapters_read"]==2 and result["novels_started"]==3
    assert result["currently_reading"]==1 and result["novels_completed"]==1
    assert result["last_read_at"]=="2026-12-14T12:00:00Z"
    assert result["month_chapters_read"]==2 and result["personal_record_chapters"]==2
    assert result["personal_record_date"]=="2026-12-01"
    days={r["date"]:r["chapters_read"] for r in result["reading_calendar"]}
    assert days["2026-12-01"]==2 and days["2026-12-15"]==0 and days["2026-12-14"]==0
    assert len(result["reading_calendar"])==79
    assert len(result["month_daily_reading"])==31

def test_empty_stats_do_not_query_data(monkeypatch):
    monkeypatch.setattr(analytics,"db_select",lambda *a,**kw:pytest.fail("anonymous stats queried DB"))
    result=analytics.personal_reading_stats(0)
    assert result["chapters_read"]==result["month_chapters_read"]==result["novels_awaiting_updates"]==0
    assert not result["last_read_at"] and result["reading_calendar"]

@pytest.mark.parametrize("role,expected",[
    ("guest",(0,0,1)),("traveler",(1,1,1)),("keeper",(2,1,1))
])
def test_tails_and_waits_use_actual_current_role(monkeypatch,role,expected):
    a=book(1,main=3,limits=(3,4,4))
    b=book(2,main=3,limits=(3,3,3))
    c=book(3,"locked",main=4,limits=(1,1,1))
    d=book(4,main=2,limits=(2,2,2),miniapp_visible=False)
    data=[row(1,1,(True,True,True),main_date="2026-12-01",early_date="2026-11-30"),
          row(1,2,(False,False,True),main_date="2099-01-01",early_date="2026-12-02"),
          row(1,4,(False,True,True),extra=True,main_date="2026-12-03"),
          row(2,1,(True,True,True)),
          row(2,2,(False,False,False),main_date="2099-01-01"),
          row(3,1,(True,True,True)),
          row(3,2,(False,False,False),main_date="2099-01-01"),
          row(4,1,(True,True,True))]
    # Previous/archived revision must never count.
    data += [dict(row(1,3,(True,True,True)),crm_snapshot_id=0),dict(row(1,3,(True,True,True)),crm_active=False)]
    monkeypatch.setattr(catalog,"get_all_novels",lambda:[a,b,c,d])
    monkeypatch.setattr(catalog,"get_chapters_for_novel_ids",lambda ids:data)
    monkeypatch.setattr(auth,"viewer_fast_access_profile",lambda viewer,novel_id=None:{"role":role,"app_access":True})
    releases,tails,tail_novels,waiting=analytics._current_catalog_activity({1,2,3,4},{"1-1","2-1","3-1"},{"user_id":42,"authenticated":True},date(2026,12,15))
    # guest waits for both book 1's future main release & book 2; keeper and traveler have tails in book 1.
    expected_wait=2 if role=="guest" else expected[2]
    assert (tails,tail_novels,waiting)==(expected[0],expected[1],expected_wait)
    assert releases[date(2026,12,1)]==int(role!="keeper")
    assert releases[date(2026,11,30)]==int(role=="keeper")
    assert releases[date(2026,12,2)]==int(role=="keeper")
    assert releases[date(2026,12,3)]==int(role!="guest")

def test_extras_and_subscription_bonuses_deduplicate_and_exclude_gift():
    mini=book(1,main=2,limits=(2,5,5),access_model="🧲 Mini")
    gift=book(2,"gift",main=2,limits=(0,3,3))
    locked=book(3,"locked",main=3,limits=(1,1,2))
    rows=[row(1,1,(True,True,True)),row(1,3,(True,True,True),extra=True),
          row(1,4,(False,True,True),extra=True),row(1,5,(False,False,False),extra=True),
          row(2,1,(False,True,True)),row(2,3,(False,True,True),extra=True),
          row(3,2,(False,False,True)),row(3,4,(False,False,False),extra=True)]
    metadata=library_crm_metadata(mini,rows[:4]+[rows[2]],{"role":"guest","app_access":True})
    assert metadata["library_access_label"]=="🧲 Мини-новелла"
    assert metadata["free_extras_count"]==2 and metadata["free_extras_available_count"]==1
    assert metadata["subscription_extras_count"]==1 and metadata["subscription_extras_available_count"]==0
    assert metadata["unclassified_extras_count"]==0
    assert metadata["library_extra_labels"]==["Экстры · 1 из 2", "🎁 Экстры · 🌱 1 из 1 · 📜 1 из 1"]
    assert library_crm_metadata(locked,[rows[-1]],{"role":"keeper"})["restricted_extras_count"]==1
    bonus=subscription_catalog_benefits([mini,gift,locked],rows+[rows[4],rows[2]])
    assert bonus["traveler"]=={"novels":1,"extras":1,"early_chapters":0}
    assert bonus["keeper"]=={"novels":1,"extras":1,"early_chapters":1}

def test_russian_secondary_title_only():
    sample={"novel_id":1,"title":"Помощник босса","full_title":"Помощник властного босса отказывается от работы","title_en":"English"}
    result=prepare_novel_for_template(sample)
    assert result["library_secondary_title"]=="Помощник властного босса отказывается от работы"
    assert "English" not in result["library_secondary_title"]

def test_share_link_and_route_access(monkeypatch):
    from app.main import app
    from fastapi.testclient import TestClient
    from types import SimpleNamespace
    monkeypatch.setattr(routes,"settings",SimpleNamespace(**{**{k:getattr(routes.settings,k) for k in ("main_group_invite_url","boosty_traveler_url","boosty_keeper_url","normalized_traveler_chat_id","normalized_keeper_chat_id")},"miniapp_telegram_link":"https://t.me/reader_miniapp_bot/reader"}))
    assert routes.chapter_share_link("1-2-1")=="https://t.me/reader_miniapp_bot/reader?startapp=chapter_1-2-1"
    assert not routes.chapter_share_link("https://telegra.ph/secret")
    b=book(1,main=3,limits=(3,3,3))
    ch=row(1,2,(False,False,True))
    monkeypatch.setattr(routes,"get_chapter_by_id",lambda *_a,**kw:ch)
    monkeypatch.setattr(routes,"get_novel_by_id",lambda *_a,**kw:b)
    monkeypatch.setattr(routes,"get_novel_chapters",lambda *_a,**kw:[ch])
    monkeypatch.setattr(routes,"get_fox",lambda:{})
    viewer={"authenticated":True,"user_id":42,"role":"guest","app_access":True}
    monkeypatch.setattr(routes,"viewer_from_request",lambda req:viewer)
    monkeypatch.setattr(routes,"viewer_fast_access_profile",lambda v,*_a:dict(v))
    monkeypatch.setattr(routes,"fetch_chapter_content",lambda *_a:pytest.fail("locked text fetched"))
    client=TestClient(app)
    launched=client.get("/?startapp=chapter_1-2",follow_redirects=False)
    assert launched.status_code==307 and launched.headers["location"]=="/chapter/1-2?shared=1"
    invalid=client.get("/?startapp=chapter_0-2",follow_redirects=False)
    assert invalid.headers["location"]=="/library"
    response=client.get("/chapter/1-2?shared=1",follow_redirects=False)
    assert response.status_code==200 and 'data-is-locked="true"' in response.text
    assert "data-paywall-unlock-open" in response.text
    assert "data-chapter-missing-notice" not in response.text
    viewer["app_access"]=False
    assert "data-gate-view" in client.get("/chapter/1-2?shared=1").text
    viewer.update(role="keeper",app_access=True)
    monkeypatch.setattr(routes,"fetch_chapter_content",lambda *_a:({"content_html":"<p>protected content</p>"},""))
    result=client.get("/chapter/1-2?shared=1")
    assert result.status_code==200 and "protected content" in result.text
    assert "startapp=chapter_1-2" in result.text

    monkeypatch.setattr(routes,"get_chapter_by_id",lambda *_a,**kw:None)
    removed=client.get("/chapter/1-9?shared=1",follow_redirects=False)
    assert removed.status_code==303 and removed.headers["location"]=="/novel/book-1?notice=chapter-not-found"


def test_stats_cached_profile_does_not_refresh_telegram(monkeypatch):
    viewer={"authenticated":True,"user_id":42,"app_access":True,"role":"traveler"}
    monkeypatch.setattr(auth,"resolve_access_profile",lambda *a,**kw:pytest.fail("unexpected membership refresh"))
    monkeypatch.setattr(auth,"viewer_fast_access_profile",lambda v,nid=None:dict(v,novel_id=nid))
    assert auth.viewer_access_profile(viewer,cached_only=True)["role"]=="traveler"
    assert not auth.viewer_access_profile({"authenticated":False},cached_only=True)["app_access"]

def test_no_wait_for_already_read_chapters_after_access_change(monkeypatch):
    b=book(1,main=2,limits=(2,2,2))
    data=[row(1,1,(True,True,True)),row(1,2,(False,False,True),main_date="2099-01-01")]
    monkeypatch.setattr(catalog,"get_all_novels",lambda:[b])
    monkeypatch.setattr(catalog,"get_chapters_for_novel_ids",lambda ids:data)
    monkeypatch.setattr(auth,"viewer_fast_access_profile",lambda viewer,nid=None:{"role":"traveler","app_access":True})
    _,tails,tail_novels,waiting=analytics._current_catalog_activity({1},{"1-1","1-2"},{"authenticated":True,"user_id":42},date(2026,12,15))
    assert (tails,tail_novels,waiting)==(0,0,0)

def test_stats_future_plan_uses_same_policy_with_supplied_date():
    from app.services import crm_v20
    b=book(1,main=2,limits=(2,2,2))
    ch=row(1,2,(False,False,False),main_date="2026-12-20",early_date="2026-12-18")
    assert crm_v20.future_plan(ch,b,"keeper",today="2026-12-15")=="2026-12-18"
    assert crm_v20.future_plan(ch,b,"traveler",today="2026-12-15")=="2026-12-20"
