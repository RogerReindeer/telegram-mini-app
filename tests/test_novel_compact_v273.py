from tests.test_shared_chapter_v272 import shared_reader, soup

def test_compact_markup_preserves_single_read_action(shared_reader):
    page = soup(shared_reader.client.get('/novel/test-book'))
    assert len(page.select('#novelReadButton')) == 1
    assert page.select_one('#novelReadButton')['href'] == '/chapter/1-1'
    assert page.select_one('[data-compact-read-hint]').has_attr('hidden')
    assert page.select_one('.novel-compact-toc-link')['href'] == '#chapterListStart'
    assert page.select_one('[data-novel-page]').has_attr('data-total-chapters')
    assert page.select_one('link[href*="novel-compact.css"]')
