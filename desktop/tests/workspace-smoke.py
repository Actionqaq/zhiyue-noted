"""Optional Windows/WebView2 smoke test. All test data and screenshots stay under output/playwright."""

import ctypes
import json
import re
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

exe = Path(sys.argv[1] if len(sys.argv) > 1 else 'desktop/bin/Release/net48/StudyReview.exe').resolve(strict=True)
errors = []
Path('output/playwright').mkdir(exist_ok=True, parents=True)
out = Path(tempfile.mkdtemp(prefix='trial-', dir=Path('output/playwright').resolve()))
print('Test pictures', out, flush=True)
vault = out / 'test-data'
vault.mkdir()

def boot(pw):
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        port = s.getsockname()[1]
    startup = subprocess.STARTUPINFO()
    startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    startup.wShowWindow = 4
    process = subprocess.Popen([str(exe), '--data-dir', str(vault), '--debug-port', str(port)], cwd=exe.parent, startupinfo=startup)
    try:
        url = 'http://127.0.0.1:' + str(port)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for _ in range(110):
            try:
                targets = json.load(opener.open(url + '/json/list', timeout=1))
                if any((t.get('url', '').startswith('https://study.local/') for t in targets)):
                    break
            except OSError:
                pass
            time.sleep(0.1)
        browser = pw.chromium.connect_over_cdp(url)
        page = next((p for c in browser.contexts for p in c.pages if p.url.startswith('https://study.local/')))
        page.set_default_timeout(4000)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.wait_for_load_state('domcontentloaded')
        expect(page.locator('#recover-draft .item-count')).to_have_text(re.compile(r'\d+'))
        return (process, browser, page)
    except Exception:
        process.terminate()
        process.wait(timeout=5)
        raise

def stop(process):
    if process.poll() is None:
        process.terminate()
        process.wait(timeout=5)

def shutdown(process):
    """Send WM_CLOSE only to the synthetic test instance, exercising native draft flushing."""

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_longlong)
    def send_close(hwnd, lp):
        pid = ctypes.c_ulong()
        h = ctypes.c_void_p(hwnd)
        user = ctypes.windll.user32
        user.GetWindowThreadProcessId(h, ctypes.byref(pid))
        if pid.value == process.pid and user.IsWindowVisible(h):
            user.PostMessageW(h, 0x10, 0, 0)
            return False
        return True
    ctypes.windll.user32.EnumWindows(send_close, 0)
    assert process.wait(timeout=6) == 0

with sync_playwright() as pw:
    process, browser, page = boot(pw)
    try:
        q = page.locator

        def snap(name):
            page.screenshot(path=str(out / (name + '.png')))

        def click(name):
            q('#' + name).click()

        def create(title, body, finish=True):
            click('new-note')
            q('#title-input').fill(title)
            q('.ql-editor').first.fill(body)
            click('finish-edit' if finish else 'close-editor')
            expect(q('#editor-dialog')).not_to_be_visible()
        expect(q('#files-view')).to_have_class(re.compile('first-run'))
        snap('empty')
        create('数据库索引为什么有用', 'B+ 树可以减少磁盘访问。')
        expect(q('#note-title')).to_have_text('数据库索引为什么有用')
        # Layout changes must not rewrite note content or lose the current review.
        original = (vault / 'workspace.json').read_bytes()
        click('review-tab')
        click('review-reveal')
        click('appearance-button')
        for field, value in [('size', 19), ('spacing', 2.2), ('width', 600)]:
            q('#reading-' + field).fill(str(value))
        expect(q('#review-answer')).to_have_css('font-size', '19px')
        expect(q('#review-answer')).to_have_css('line-height', '41.8px')
        expect(q('.review-document')).to_have_css('width', '600px')
        click('show-review')
        for tool in ['theme-toggle', 'export-reading-button', 'locate-note', 'delete-note']:
            q('[data-tool="' + tool + '"]').uncheck()
        assert q('.view-tabs').evaluate("el => getComputedStyle(el, '::before').visibility") == 'hidden'
        snap('appearance')
        click('apply-appearance')
        expect(q('#files-view')).to_be_visible()
        expect(q('#review-tab')).to_be_hidden()
        expect(q('#theme-toggle')).to_be_hidden()
        expect(q('#export-reading-button')).to_be_hidden()
        expect(q('#delete-note')).to_be_hidden()
        expect(q('#locate-note')).to_be_hidden()
        expect(q('#note-body')).to_have_css('font-size', '19px')
        expect(q('#note-body')).to_have_css('line-height', '41.8px')
        expect(q('.document-content')).to_have_css('max-width', '600px')
        click('appearance-button')
        click('reset-appearance')
        expect(q('#review-tab')).to_be_visible()
        expect(q('#note-body')).to_have_css('font-size', '15px')
        page.keyboard.press('Escape')
        expect(q('#review-tab')).to_be_hidden()
        expect(q('#note-body')).to_have_css('font-size', '19px')
        click('appearance-button')
        q('[data-tool="delete-note"]').check()
        click('show-review')
        click('apply-appearance')
        click('review-tab')
        expect(q('#review-answer')).to_be_visible()
        click('appearance-button')
        click('show-review')
        click('apply-appearance')
        assert (vault / 'workspace.json').read_bytes() == original
        click('favorite-note')
        create('数学作业', '数列极限的定义')
        expect(q('#note-title')).to_have_text('数学作业')
        create('写一半的作业', '先看例题', False)
        create('下一次实验', '先准备材料', False)
        assert len(list(vault.glob('editor-draft-*.json'))) == 2
        click('recover-draft')
        expect(q('#draft-dialog li')).to_have_count(2)
        snap('drafts')
        click('close-draft')
        page.keyboard.press('Control+p')
        q('#quick-query').fill('磁盘')
        expect(q('#quick-results button')).to_have_count(1)
        snap('quick')
        q('#quick-query').press('Enter')
        expect(q('#note-title')).to_have_text('数据库索引为什么有用')
        snap('reading')
        click('edit-note')
        expect(q('#files-view.editing #editor-dialog')).to_be_visible()
        q('.ql-editor').first.fill('新版本的索引例子。')
        page.wait_for_timeout(2250)
        print(q('#editor-message').inner_text(), flush=True)
        snap('inline')
        expect(q('#editor-save-state')).to_have_text('已保存')
        assert '新版本的索引例子' in (vault / 'workspace.json').read_text(encoding='utf-8-sig')
        q('.ql-editor').first.press('End')
        q('.ql-editor').first.press('A')
        q('.note-button[data-id="2"]').click()
        expect(q('#note-title')).to_have_text('数学作业')
        click('favorites')
        q('.note-button').first.click()
        expect(q('#note-body')).to_contain_text('新版本的索引例子。A')
        click('delete-note')
        expect(q('.undo-trash')).to_be_visible()
        q('.undo-trash').click()
        expect(q('#note-title')).to_have_text('数据库索引为什么有用')
        click('recent')
        expect(q('#note-list li')).to_have_count(2)
        click('new-note')
        q('#title-input').fill('退出时草稿')
        q('.ql-editor').first.fill('在600ms内关闭')
        page.wait_for_timeout(30)
        shutdown(process)
        assert len(list(vault.glob('editor-draft-*.json'))) == 3
    except Exception:
        if process.poll() is None:
            print(q('body').inner_text()[-750:], errors, flush=True)
            snap('failure')
        raise
    finally:
        stop(process)
    process, browser, page = boot(pw)
    try:
        q = page.locator
        expect(q('#favorites-count')).to_have_text('1')
        expect(q('#review-tab')).to_be_hidden()
        expect(q('#theme-toggle')).to_be_hidden()
        expect(q('#locate-note')).to_be_hidden()
        expect(q('#note-body')).to_have_css('font-size', '19px')
        expect(q('#note-body')).to_have_css('line-height', '41.8px')
        expect(q('.document-content')).to_have_css('max-width', '600px')
        click('appearance-button')
        click('reset-appearance')
        click('apply-appearance')
        expect(q('#review-tab')).to_be_visible()
        expect(q('#theme-toggle')).to_be_visible()
        expect(q('#note-body')).to_have_css('font-size', '15px')
        expect(q('.document-content')).to_have_css('max-width', '820px')
        click('recover-draft')
        expect(q('#draft-dialog li')).to_have_count(3)
        q('#draft-dialog li').filter(has_text='退出时草稿').get_by_text('继续编辑').click()
        expect(q('.ql-editor').first).to_contain_text('在600ms内关闭')
        click('finish-edit')
        expect(q('#note-title')).to_have_text('退出时草稿')
        assert len(list(vault.glob('editor-draft-*.json'))) == 2
        click('delete-note')
        expect(q('.undo-trash')).to_be_visible()
        click('open-trash')
        expect(q('#trash-dialog li')).to_have_count(1)
        q('#trash-dialog li').get_by_text('恢复', exact=True).click()
        expect(q('#note-title')).to_have_text('退出时草稿')
        click('all-notes')
        q('.note-button[data-id="1"]').click()
        expect(q('#note-title')).to_have_text('数据库索引为什么有用')
        # Select and edit in the same tick to reproduce stale detail responses.
        q('.note-button[data-id="2"]').evaluate("b => { b.click(); document.getElementById('edit-note').click(); }")
        expect(q('#note-title')).to_have_text('数学作业')
        page.wait_for_timeout(180)
        expect(q('#editor-dialog')).not_to_be_visible()
        page.keyboard.press('Control+e')
        expect(q('#title-input')).to_have_value('数学作业')
        click('toggle-note-list')
        page.wait_for_timeout(330)
        assert q('#editor-heading').bounding_box()['x'] > q('#show-note-list').bounding_box()['x'] + q('#show-note-list').bounding_box()['width']
        snap('list-hidden')
        click('toggle-note-list')
        click('expand-editor')
        expect(q('#editor-dialog')).to_be_visible()
        click('close-editor')
        click('new-note')
        q('#title-input').fill('公式、代码与表格')
        body = q('.ql-editor').first
        body.click()
        page.keyboard.type('# ')
        page.keyboard.insert_text('数列极限')
        expect(body.locator('h1')).to_have_text('数列极限')
        page.keyboard.press('Enter')
        page.keyboard.type('$x^2$ ')
        expect(body.locator('.ql-formula .katex')).to_be_visible()
        page.keyboard.press('Enter')
        page.keyboard.type('return x;')
        click('rich-more-format-toggle')
        q('#rich-more-formats').get_by_text('代码块', exact=True).click()
        expect(body.locator('.ql-code-block')).to_have_count(1)
        q('#rich-more-formats').get_by_text('表格', exact=True).click()
        expect(body.locator('td')).to_have_count(9)
        body.locator('td').first.click()
        page.keyboard.insert_text('列名')
        snap('rich-writing')
        click('finish-edit')
        expect(q('#note-title')).to_have_text('公式、代码与表格')
        expect(q('#note-body .katex')).to_be_visible()
        expect(q('#note-body td')).to_have_count(9)
        expect(q('#note-body')).to_contain_text('return x;')
        expect(q('#note-body')).to_contain_text('列名')
        snap('rich-reading')
        click('edit-note')
        expect(q('#editor-dialog .ql-formula .katex')).to_be_visible()
        expect(body.locator('td')).to_have_count(9)
        click('close-editor')
        create('长文预览', '读完一页，再读下一页。' * 320)
        expect(q('#note-title')).to_have_text('长文预览')
        pane = q('.reading-pane')
        before = pane.evaluate('p => { p.scrollTop = p.scrollHeight; return p.scrollTop; }')
        assert before > 0
        click('appearance-button')
        q('#reading-size').fill('13')
        q('#reading-spacing').fill('1.4')
        q('#reading-width').fill('1240')
        assert pane.evaluate('p => p.scrollTop') < before
        click('cancel-appearance')
        page.wait_for_function("top => document.querySelector('.reading-pane').scrollTop === top", arg=before)
        click('appearance-button')
        for toggle in q('#appearance-dialog [data-tool]').all():
            toggle.uncheck()
        q('#reading-size').fill('26')
        q('#reading-spacing').fill('2.6')
        q('#reading-width').fill('480')
        assert q('#appearance-dialog').evaluate("d => getComputedStyle(d, '::backdrop').backdropFilter") == 'none'
        snap('large-text')
        click('apply-appearance')
        expect(q('#appearance-button')).to_be_visible()
        expect(q('#edit-note')).to_be_visible()
        expect(q('#new-note')).to_be_visible()
        click('graph-tab')
        expect(q('#graph-view')).to_be_visible()
        click('appearance-button')
        click('reset-appearance')
        click('apply-appearance')
        click('files-tab')
        q('.note-button').filter(has_text='公式、代码与表格').first.click()
        expect(q('#note-title')).to_have_text('公式、代码与表格')
        click('theme-toggle')
        page.wait_for_timeout(300)
        snap('dark')
        cdp = page.context.new_cdp_session(page)
        cdp.send('Emulation.setDeviceMetricsOverride', {'width': 800, 'height': 560, 'deviceScaleFactor': 1, 'mobile': False})
        page.wait_for_timeout(280)
        snap('narrow')
        assert page.locator('body').evaluate('b=>b.scrollWidth<=innerWidth')
        click('edit-note')
        snap('narrow-inline')
        click('appearance-button')
        q('#reading-size').fill('26')
        snap('narrow-appearance')
        assert q('#appearance-dialog').evaluate('d=>d.scrollWidth<=d.clientWidth && d.getBoundingClientRect().bottom<=innerHeight')
        page.keyboard.press('Escape')
        expect(q('#editor-dialog')).to_be_visible()
        expect(q('#note-body')).to_have_css('font-size', '15px')
        click('close-editor')
        assert not errors, errors
        print('PASS: appearance, review visibility, onboarding, independent drafts, global search, autosave, navigation, undo, persistence, close and restore, navigation race, rich text, narrow layout, console', flush=True)
    finally:
        stop(process)
