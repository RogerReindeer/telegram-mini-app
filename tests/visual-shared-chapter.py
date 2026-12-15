"""Optional Chromium end-to-end rendering check with local mock catalog.
Run from the release root: python tests/visual-shared-chapter.py.
No external Telegram, Supabase or Boosty network calls are made.
"""
import json
import os
from pathlib import Path
import sys
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
from tests.test_shared_chapter_v272 import shared_reader


def run():
    with pytest.MonkeyPatch.context() as monkeypatch:
        fixture = shared_reader.__wrapped__(monkeypatch)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE") or None, args=["--no-sandbox"])
            for width, dark in ((320, False), (390, True), (1280, False)):
                context = browser.new_context(viewport={"width": width, "height": 844}, color_scheme="dark" if dark else "light")
                # Simulate the persistent Telegram launch parameter after a server
                # redirect. The library must not launch this missing chapter again.
                context.add_init_script("""
                  const launch = new URLSearchParams(location.hash.slice(1)).get('mock_start');
                  if (launch) sessionStorage.setItem('test_tg_launch',launch);
                  window.Telegram={WebApp:{
                    platform:'tdesktop', colorScheme:%s, initData:'',
                    initDataUnsafe:{start_param:sessionStorage.getItem('test_tg_launch'),auth_date:1},
                    ready(){},onEvent(){}
                  }};
                """ % json.dumps("dark" if dark else "light"))
                def handle(route):
                    u = urlsplit(route.request.url)
                    if u.netloc != "reader.test":
                        return route.fulfill(status=200, content_type="text/javascript", body="")
                    if u.path.startswith("/api/"):
                        return route.fulfill(status=200, content_type="application/json", body="{}")
                    response = fixture.client.get(u.path + ("?" + u.query if u.query else ""), follow_redirects=False)
                    headers = {k:v for k,v in response.headers.items() if k in {"location","content-type","cache-control"}}
                    route.fulfill(status=response.status_code, headers=headers, body=response.content)
                context.route("**/*", handle)
                page = context.new_page()
                for chapter_id, target in (("1-254", "/novel/test-book"), ("999-254", "/library")):
                    redirect = fixture.client.get("/chapter/" + chapter_id + "?shared=1", follow_redirects=False)
                    assert redirect.status_code == 303
                    # Playwright's mocked routing only intercepts the first URL of
                    # a redirect chain; visit the real server-produced Location.
                    page.goto("https://reader.test" + redirect.headers["location"] + "#mock_start=chapter_" + chapter_id)
                    toast = page.locator("[data-chapter-missing-notice]")
                    toast.wait_for()
                    page.wait_for_function("getComputedStyle(document.querySelector('[data-chapter-missing-notice]')).opacity === '1'")
                    assert urlsplit(page.url).path == target and "notice=" not in page.url
                    rect = toast.bounding_box()
                    assert abs(rect["x"]+rect["width"]/2-width/2) < 2
                    assert abs(rect["y"]+rect["height"]/2-844/2) < 2
                    assert rect["width"] <= width - 32 + 1
                    assert toast.evaluate("e=>getComputedStyle(e).pointerEvents") == "none"
                    assert toast.inner_text() == "Такой главы не существует"
                    if os.environ.get("VISUAL_SMOKE_SCREENSHOTS"):
                        page.screenshot(path=f"/tmp/v272-{width}-{chapter_id}-toast.png")
                    toast.wait_for(state="detached", timeout=5000)
                    page.reload()
                    assert urlsplit(page.url).path == target
                    assert toast.count() == 0
                page.goto("https://reader.test/chapter/1-3?shared=1#mock_start=chapter_1-3")
                assert page.locator('[data-chapter-page][data-is-locked="true"]').is_visible()
                assert page.locator("[data-paywall-unlock-open]").is_visible()
                page.locator("[data-paywall-unlock-open]").click()
                assert page.locator("[data-paywall-unlock-panel]").is_visible()
                assert page.locator(".chapter-access-purchase-keeper").is_visible()
                assert page.locator(".chapter-access-purchase-traveler").count() == 0
                context.close()
                print(f"{width}px {'dark' if dark else 'light'}: center toast, fade, clean URL, no relaunch, Keeper paywall OK",flush=True)
            browser.close()


if __name__ == "__main__":
    run()
