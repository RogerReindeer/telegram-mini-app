"""Optional visual smoke test: install Playwright + Chromium, then run
python tests/visual-smoke.py from the extracted release. All data is local
fixture data; no real user, Telegram, or Supabase requests are made.
Set CHROMIUM_EXECUTABLE for an existing Chromium binary.
"""
import os,sys,pathlib,re,json,mimetypes
from jinja2 import Environment,FileSystemLoader,select_autoescape
from playwright.sync_api import sync_playwright
base=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else pathlib.Path(__file__).resolve().parents[1]).resolve(); sys.path.insert(0,str(base))
from app.services.reader import prepare_novel_for_template,finalize_novel_access_summary
def make(id,title,status,chapters,available,cover,tags,secondary=""):
    n=prepare_novel_for_template(dict(id=str(id),novel_id=id,slug=f"book-{id}",title=title,title_en=secondary,translation_status=status,total_chapters=chapters,translated_chapters=available+1,available_chapters_count=available,free_chapters_count=available,traveler_chapters_count=available,keeper_chapters_count=available+1,cover_url=cover,library_tags=tags,tags=tags,description="В тихой библиотеке появился таинственный свиток. Герой отправился в путешествие, чтобы найти его владельца.\n\nНовая история о доверии и неожиданной встрече.",age_rating="18+"))
    n["available_chapters_count"]=available
    return finalize_novel_access_summary(n)
novels=[make(1,"Лотосинка","completed",82,82,"/static/cover-lotus.svg","Слэш\nСянься/Уся\nРомантика\nДворцы/Интриги","The Lotus"),make(2,"Повелитель дворца: длинное название истории о загадочном мастере","in_progress",135,69,"/static/cover-master.svg","Слэш\nДворцы/Интриги\nРомантика","Palace Master"),make(3,"Невеста босса-змея","paused",7,0,"/static/cover-snake.svg","Гет\nМистика\nРомантика"),make(4,"Помощник босса","in_progress",19,12,"","Джен\nСянься/Уся","Помощник властного босса отказывается от работы")]
novels[0].update(crm_v20=True, library_extra_labels=["🎁 Экстры · 🌱 1 из 3 · 📜 3 из 3"], crm_original_count=82)
novels[1].update(crm_v20=True, library_extra_labels=["Экстры · 2","🎁 Экстры · 🌱 1 из 3 · 📜 3 из 3","🔒 Экстры · 2"], crm_original_count=69)
novels[3].update(crm_v20=True, library_access_label="🔒 Ознакомительный доступ — до 12 главы", crm_original_count=13)
chapters=[dict(chapter_id=f"2-{i}",display_title=f"Глава {i}. "+("Тайна древнего павильона" if i%2 else "Неожиданная встреча в саду"),is_available=i<5,is_extra=i==7,extra_marker="🎁" if i==7 else "",is_subscription_chapter=i>=5,is_boosty_chapter=i>=5,toc_date_label="21.12.2026",toc_date_class="is-scheduled",toc_date_icon="🔒",sort_value=i,source_chapter_no=i,volume_no=1,access_label="Открыта") for i in range(1,8)]
env=Environment(loader=FileSystemLoader(base/'templates'),autoescape=select_autoescape(['html']))
env.globals['static_url']=lambda name:'/static/'+name
viewer=dict(authenticated=True,user_id=17,role="keeper")
ctx=dict(app_title="Зефиркины баоцзы",fox={"fox_pic":"/static/fox.svg"},viewer=viewer,novels=novels,novel=novels[1] | {"top_description": "Заботливый актив", "bottom_description": "Милый пассив"},chapters=chapters,chapter=chapters[2],chapter_index=2,available_chapters=4,previous_chapter=chapters[1],next_chapter=chapters[3],is_locked=False,telegraph_content={"content_html":"".join("<p>Вечернее солнце скрылось за стенами дворца. Он неспешно закрыл книгу, улыбнулся и повернулся к собеседнику.</p><p>— Ты опять не спал? — тихо спросил он.</p>" for _ in range(10))},access_paywall={},access_copy={},chapter_share_url="https://t.me/reader_miniapp_bot?startapp=chapter_2-3")
def render(name,**kwargs): return env.get_template(name+'.html').render(**(ctx|kwargs))
pages={'/library':render('library'),'/novel/book-2':render('novel', chapters=chapters+[dict(chapters[3],chapter_id=f'2-{i}',display_title=f'Глава {i}',sort_value=i,source_chapter_no=i) for i in range(8,38)]),'/chapter/2-3':render('chapter'),'/locked':render('chapter',is_locked=True,access_paywall=dict(title="Эта глава пока закрыта",description="Глава доступна Хранителям свитков.",severity="subscription",show_subscription_choices=True,unlock_button_label="Получить доступ",show_keeper_purchase=True,panel_title="Доступ к главе",panel_description="Выберите уровень поддержки.",keeper_option_title="Хранитель свитков",keeper_option_description="Ранний доступ"),boosty_keeper_url="https://boosty.to/example")}
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE') or None,args=['--no-sandbox'])
    sizes=[(390,844),(320,740),(768,1024),(1280,900),(844,390)]
    for size in (sizes[:2] if os.environ.get("VISUAL_SMOKE_MOBILE_ONLY") else sizes):
      for dark in (False,True):
        context=browser.new_context(viewport=dict(width=size[0],height=size[1]),device_scale_factor=1,color_scheme="dark" if dark else "light", is_mobile=size[0]<500,has_touch=size[0]<500)
        if size[0] == 390:
            context.add_init_script("""(() => {
              const callbacks = {};
              const tg = window.Telegram = {WebApp: {
                platform: 'ios', version: '8.0', colorScheme: '%s',
                initData: '', isExpanded: false, isFullscreen: false,
                safeAreaInset: {top: 47, bottom: 34, left: 0, right: 0},
                contentSafeAreaInset: {top: 40, bottom: 0, left: 0, right: 0},
                isVersionAtLeast: () => true, ready: () => {},
                expand() { this.isExpanded = true; },
                requestFullscreen() { this.isFullscreen = true; window.fullscreenRequests = (window.fullscreenRequests || 0) + 1; (callbacks.fullscreenChanged || []).forEach(fn => fn()); },
                onEvent(name, fn) { (callbacks[name] ||= []).push(fn); }
              }};
              localStorage.setItem('zefirki_reader_settings', JSON.stringify({siteTheme:'system', readerTheme:'cream'}));
            })()""" % ("dark" if dark else "light"))
        def handle(route):
            from urllib.parse import urlparse
            u=urlparse(route.request.url); path=u.path
            if u.netloc=='reader.test' and path in pages: route.fulfill(status=200,content_type='text/html',body=pages[path]);return
            if u.netloc=='reader.test' and path.startswith('/static/'):
                file=base/path.lstrip('/')
                if file.exists(): route.fulfill(path=file,content_type=mimetypes.guess_type(file)[0] or 'application/octet-stream');return
            if path=='/api/user/state':
                from datetime import datetime,timezone
                history=[dict(novel_id=i,chapter_id=f"{i}-1",chapter_title="Глава 1. Тайна",chapter_index=0,available_chapters=20,scroll_position=.37,book_progress_percent=10,updated_at=datetime.now(timezone.utc).isoformat(),read_chapter_ids=[f"{i}-1"]) for i in (1,2,4)]
                route.fulfill(status=200,content_type='application/json',body=json.dumps(dict(history=history,progress=history,library=[])));return
            if path=='/api/auth/subscription':
                data=dict(active=True,role="keeper",label="📜 Хранитель свитков",membership_based=True,provider_label="Telegram-группа",catalog_benefits={"traveler":{"novels":3,"extras":12,"early_chapters":0},"keeper":{"novels":3,"extras":15,"early_chapters":148}},support={})
                if size[0]==320 and dark: data["admin_preview"]=True
                route.fulfill(status=200,content_type='application/json',body=json.dumps(data));return
            if path=='/api/user/stats':
                from datetime import date,timedelta
                start=date(2026,9,28)
                days=[dict(date=(start+timedelta(days=i)).isoformat(),chapters_read=(i%7 if i%11==0 else 0),released_chapters_count=int(i%9==0)) for i in range(79)]
                stats=dict(chapters_read=84,novels_started=8,currently_reading=5,novels_completed=3,reading_calendar=days,personal_record_chapters=6,personal_record_date="2026-12-01",month_chapters_read=12,month_daily_reading=days[-15:],unread_available_chapters=12,novels_with_unread_chapters=3,novels_awaiting_updates=5,last_read_at="2026-12-15T10:00:00Z")
                route.fulfill(status=200,content_type='application/json',body=json.dumps(stats));return
            if path.startswith('/api/'): route.fulfill(status=200,content_type='application/json',body='{}');return
            route.fulfill(status=200,body='',content_type='text/javascript')
        context.route('**/*',handle)
        for path in pages:
          page=context.new_page()
          errors=[];page.on('pageerror',lambda e: errors.append(str(e)))
          page.goto('https://reader.test'+path)
          page.wait_for_timeout(300)
          if size[0] == 390:
            assert page.evaluate("window.fullscreenRequests === 1 && document.documentElement.classList.contains('tg-app-fullscreen')")
            assert page.evaluate("parseFloat(getComputedStyle(document.body).paddingTop) >= 87")
          if path.startswith('/chapter'):
            assert page.locator("body").get_attribute("data-reader-theme") == ("dark" if dark else "cream")
            assert page.locator(".chapter-content").first.evaluate("(e) => getComputedStyle(e).borderTopWidth") == "0px"
            assert page.locator(".chapter-content p").first.evaluate("(e) => getComputedStyle(e).color") == ("rgb(245, 233, 221)" if dark else "rgb(39, 29, 23)")
          if path.startswith('/novel'):
            assert page.locator(".novel-project-brand,.novel-hero-blur").count() == 0
            assert page.locator(".novel-back-button").is_visible()
            assert page.locator(".novel-toc-hero").evaluate("""e => ['::before','::after'].every(p => getComputedStyle(e,p).display === 'none') && getComputedStyle(e).backgroundImage === 'none'""")
            assert page.locator(".chapter-row-icon").count() == 0
            for selector in ("[data-description-toggle]", "[data-chapter-jump=end]", "[data-chapter-jump=start]"):
                button=page.locator(selector)
                assert button.is_visible()
                assert button.evaluate("""e => {const s=getComputedStyle(e);return s.backgroundColor==='rgba(0, 0, 0, 0)'&&s.backgroundImage==='none'&&s.borderTopWidth==='0px'&&s.boxShadow==='none'&&e.getBoundingClientRect().height>=44;}"""), selector
            page.locator("[data-chapter-jump=end]").click()
            page.wait_for_function("""() => {const r=document.querySelector('#chapterListEnd').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight+2;}""")
            page.locator("[data-chapter-jump=start]").click()
            page.wait_for_function("""() => document.querySelector('#chapterListStart').getBoundingClientRect().top < innerHeight""")
            assert page.locator(".chapter-extra-marker").count() == 1
            assert page.locator(".novel-toc-counter-extra").count() == 3
            assert page.locator(".novel-toc-extras").evaluate("""e => {const a=[...e.children].map(c=>c.getBoundingClientRect()); return a.every((r,i)=>i===0||r.top>=a[i-1].bottom-1) && a.every(r=>r.right<=innerWidth+1);}""")
            assert not page.locator("[data-description-extra]").is_visible()
            page.locator("[data-description-toggle]").click()
            assert page.locator("[data-description-extra]").is_visible()
            page.locator("[data-description-toggle]").click()
          if os.environ.get('VISUAL_SMOKE_SCREENSHOTS') and size[0] in (390,320):
            page.screenshot(path=f'/tmp/{base.name}-{size[0]}-{int(dark)}-{path.split("/")[1]}.png')
          info=page.evaluate("({w:document.documentElement.scrollWidth,v:innerWidth,visible:document.querySelectorAll('[data-library-section]:not([hidden])').length,cards:document.querySelectorAll('[data-library-novel-card]').length,content:document.querySelector('.chapter-content')?.getBoundingClientRect().width})")
          print(size,dark,path,info,'errors:',errors,flush=True)
          assert info['w']<=info['v']+2,(path,size,info)
          if path=='/library':
            assert info['visible']>0
            page.locator("#libraryContinuePanel").wait_for()
            assert page.locator(".library-continue-card").count()==3
            assert page.locator(".library-continue-card").first.evaluate("""e => {const s=getComputedStyle(e);return s.backgroundColor==='rgba(0, 0, 0, 0)'&&s.backgroundImage==='none'&&s.borderTopWidth==='0px';}""")
            assert page.locator('[data-novel-id="1"] .library-access-extra').first.is_visible()
            assert page.locator('[data-novel-id="1"] .library-access-translated').count()==0
            assert page.locator('[data-novel-id="2"] .library-access-translated').first.is_visible()
            assert page.locator('[data-novel-id="2"] .library-access-extra').count()==3
            assert page.locator('[data-novel-id="2"] .library-card-extras').evaluate("""e => {const a=[...e.children].map(c=>c.getBoundingClientRect()); return a.every((r,i)=>i===0||r.top>=a[i-1].bottom-1) && a.every(r=>r.right<=innerWidth+1);}""")
            assert page.locator('[data-novel-id="4"] .library-book-subtitle').first.inner_text()=="Помощник властного босса отказывается от работы"
            assert page.locator('[data-novel-id="4"] .library-book-subtitle').first.is_visible()
            assert page.locator('[data-novel-id="4"] .library-card-tags').first.is_visible()
            if size[0] == 1280:
                fullscreen = page.locator("[data-app-size-toggle]")
                assert fullscreen.is_visible()
                assert fullscreen.locator("svg path").get_attribute("d").startswith("M9 4H4v5")
                fullscreen.click()
                page.wait_for_function("document.fullscreenElement === document.documentElement")
                assert fullscreen.get_attribute("aria-pressed") == "true"
                fullscreen.click()
                page.wait_for_function("!document.fullscreenElement")
                assert fullscreen.get_attribute("aria-pressed") == "false"
            if os.environ.get("VISUAL_SMOKE_SCREENSHOTS") and size[0] in (320,390):
                page.locator('[data-novel-id="2"]').screenshot(path=f'/tmp/{base.name}-{size[0]}-{int(dark)}-extras-card.png')

            if os.environ.get('VISUAL_SMOKE_SCREENSHOTS'): page.screenshot(path=f'/tmp/{base.name}-{size[0]}-{int(dark)}-history.png')

            page.locator('#librarySearchToggle').click()
            page.locator('#librarySearchInput').fill('Лотосинка')
            page.wait_for_timeout(180)
            assert '1 новелла' in page.locator('#libraryResultSummary').inner_text()
            page.locator('#libraryFilterToggle').click()
            assert page.locator('#libraryFilterSheet').is_visible()
            page.wait_for_timeout(350)
            if os.environ.get('VISUAL_SMOKE_SCREENSHOTS') and size[0]==390: page.screenshot(path=f'/tmp/{base.name}-{size[0]}-{int(dark)}-filter.png')
          if path.startswith('/chapter') or path=='/locked':
            assert page.evaluate('''() => [...document.querySelectorAll('.chapter-subtitle .meta-pill')].every(e=>e.scrollWidth<=e.clientWidth+2 && e.getBoundingClientRect().right<=innerWidth+1)'''), 'chapter metadata overflow'
          if path.startswith('/novel/'):
            assert page.evaluate("""() => {const e=document.querySelector('.novel-description-v2-content'); const c=getComputedStyle(e); return parseFloat(c.maxHeight)>=2.9*parseFloat(c.lineHeight)&&c.webkitLineClamp==='none';}"""), "description preview has at least three lines"
          if path.startswith('/chapter'):
            assert page.evaluate('''() => {let text=document.querySelector('.chapter-content').getBoundingClientRect(),rail=document.querySelector('.reader-floating-controls').getBoundingClientRect();return rail.bottom<=text.top+1 && Math.abs(rail.width-text.width)<5;}'''), 'reader toolbar geometry'
          if path.startswith('/chapter'):
            assert page.locator('.reader-top-toolbar > .reader-floating-button').count() == 5
            assert page.locator('[data-scroll-up], [data-scroll-down]').count() == 0
            if size[0] in (320,390):
                page.locator("[data-zb-reader-settings]").click()
                assert page.locator("[data-zb-settings-overlay]").is_visible()
                preview=page.locator("[data-zb-reader-preview]")
                assert preview.is_visible() and preview.locator("p").count()==2
                page.locator('[data-zb-select-setting="paragraphSpacing"]').select_option("24")
                assert preview.locator("p").nth(1).evaluate("e => getComputedStyle(e).marginTop")=="24px"
                assert page.locator(".zb-compact-setting-row").first.evaluate("""e => {const s=getComputedStyle(e);return s.backgroundColor==='rgba(0, 0, 0, 0)'&&s.borderTopWidth==='0px';}""")
                if os.environ.get('VISUAL_SMOKE_SCREENSHOTS'): page.screenshot(path=f'/tmp/{base.name}-{size[0]}-{int(dark)}-settings.png')
                page.locator('[data-zb-tab="access"]').click()
                page.locator(".zb-subscription-level").first.wait_for()
                assert "148 глав" in page.locator(".zb-subscription-level").nth(1).inner_text()
                assert page.locator(".zb-subscription-status-active").is_visible()
                assert page.locator(".zb-access-box-user").evaluate("""e => getComputedStyle(e).backgroundColor==='rgba(0, 0, 0, 0)'""")
                assert page.locator(".zb-subscription-level").first.evaluate("""e => getComputedStyle(e).backgroundColor==='rgba(0, 0, 0, 0)'""")
                if os.environ.get('VISUAL_SMOKE_SCREENSHOTS'): page.screenshot(path=f'/tmp/{base.name}-{size[0]}-{int(dark)}-access.png')
                assert page.evaluate("""() => {const tabs=[...document.querySelectorAll(".zb-settings-tab")].map(e=>e.getBoundingClientRect()); return tabs.length===5&&tabs.every(t=>Math.abs(t.top-tabs[0].top)<1)&&tabs[4].right<=innerWidth;}"""), "five settings tabs on one row"
                page.locator('[data-zb-tab="stats"]').click()
                page.locator(".zb-calendar-day").first.wait_for()
                assert page.locator(".zb-calendar-day").count()==79
                assert page.locator(".zb-calendar-month-edge-left").count()>0
                assert page.locator(".zb-calendar-month-edge-top").count()==3
                assert page.locator(".zb-calendar-month-edge-left").first.evaluate("e => getComputedStyle(e).borderLeftWidth")=="1px"
                assert page.locator(".zb-calendar-month-edge-top").first.evaluate("e => getComputedStyle(e).borderTopWidth")=="1px"
                assert page.locator(".zb-stats-hero strong").inner_text()=="84"
                assert page.locator(".zb-stats-line").last.is_visible()
                assert page.locator(".zb-personal-stats-box a").count()==0

                page.locator(".zb-calendar-day").first.click()
                assert page.locator(".zb-calendar-day").first.get_attribute("aria-pressed")=="true"
                if os.environ.get('VISUAL_SMOKE_SCREENSHOTS'): page.screenshot(path=f'/tmp/{base.name}-{size[0]}-{int(dark)}-stats.png')
                page.locator('[data-zb-tab="reader"]').click()
                select = page.locator('[data-zb-select-setting="readerTheme"]')
                select.select_option("white")
                assert page.locator("body").get_attribute("data-reader-theme") == "white"
                select.select_option("auto")
                assert page.locator("body").get_attribute("data-reader-theme") == ("dark" if dark else "cream")
                page.locator("[data-zb-settings-close]").click()
                assert page.locator("[data-chapter-share] .reader-share-icon").is_visible()
                page.locator("[data-chapter-share]").click()
                assert page.locator("[data-share-url]").input_value().endswith("chapter_2-3")
                assert page.locator("[data-share-telegram]").count()==0
                page.evaluate("""() => { Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text => {window.copiedShareUrl=text;}}}); }""")
                page.locator("[data-share-copy]").click()
                assert page.locator("[data-share-status]").inner_text()=="Ссылка скопирована"
                assert page.evaluate("window.copiedShareUrl").endswith("chapter_2-3")
                page.evaluate("""() => { Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async () => {throw Error('Clipboard blocked');}}}); document.execCommand=cmd => {window.fallbackCopy=cmd==='copy'; return true;}; }""")
                page.locator("[data-share-copy]").click()
                assert page.evaluate("window.fallbackCopy")
                assert page.locator("[data-share-status]").inner_text()=="Ссылка скопирована"
                page.evaluate("document.execCommand=() => false")
                page.locator("[data-share-copy]").click()
                assert page.locator("[data-share-status]").inner_text()=="Скопируйте выделенную ссылку вручную."
                assert page.locator("[data-share-url]").evaluate("e => e.selectionStart===0 && e.selectionEnd===e.value.length")
                page.locator("[data-share-close]").click()
                page.evaluate("window.scrollTo(0,400)")
                page.wait_for_timeout(120)
                if size[0]==390: assert page.evaluate("document.querySelector('.reader-top-toolbar').getBoundingClientRect().top >= 86")
          if path=='/locked':
            assert page.locator('[data-paywall-unlock-open]').is_visible()
            page.locator('[data-paywall-unlock-open]').click()
            assert page.locator('[data-paywall-unlock-panel]').is_visible()
          assert not errors, errors
          page.close()
        context.close()
    browser.close()
