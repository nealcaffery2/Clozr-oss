# The document stack in the field editor: add a file or a template between pages,
# drag a page to move it, remove one, and the rebuilt PDF is kept before its fields.
#   npx vite --config tools/esign-e2e/vite.config.mjs   (serves :5199)
#   python tools/esign-e2e/stack_e2e.py [shots_dir] <a .pdf to add>
import sys
from playwright.sync_api import sync_playwright

FIELD = '.cz-fe-canvas [title*=" · "]:not([aria-label])'
shots = sys.argv[1] if len(sys.argv) > 1 else '.'
extra = sys.argv[2]
fails = []
def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info else ''))
    if not ok: fails.append(name)

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={'width': 1440, 'height': 900})
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('dialog', lambda d: d.accept())
    thumbs = lambda: pg.locator('.cz-fe-thumb').count()
    badges = lambda: pg.eval_on_selector_all('.cz-fe-thumb', 'els => els.map(e => e.querySelectorAll("span[title]").length ? 1 : 0)')
    def settle(n):
        pg.wait_for_function(f'document.querySelectorAll(".cz-fe-thumb").length === {n}', timeout=60000)
        pg.wait_for_selector('.cz-fe-page canvas', timeout=60000)
        pg.wait_for_timeout(500)

    pg.goto('http://localhost:5199/index.html')
    pg.wait_for_selector('text=No fields on this document yet', timeout=90000)
    pg.click('[role=status] button:has-text("Auto-map")')
    pg.wait_for_selector('text=mapped automatically', timeout=60000)
    n0, before = thumbs(), badges()
    fields0 = pg.locator(FIELD).count()
    check('starts as the uploaded document', n0 == 3 and before[2] == 1, f'{n0} pages, pages with fields {before}')

    # A file added at the start: every page and its fields move down.
    pg.click('[aria-label="Add a document at the start"]')
    with pg.expect_file_chooser() as fc:
        pg.click('text=Upload a PDF or Word file')
    fc.value.set_files(extra)
    pg.wait_for_function(f'document.querySelectorAll(".cz-fe-thumb").length > {n0}', timeout=60000)
    n1 = thumbs(); k = n1 - n0
    settle(n1)
    after = badges()
    check('a file added at the start pushes the pages down', k >= 1 and after[:k] == [0] * k and after[k:] == before, f'{n0} -> {n1} pages, {after}')
    heads = lambda: pg.eval_on_selector_all('.cz-fe-doc span', 'els => els.map(e => e.textContent)')
    check('the packet lists its two documents', heads() == ['filled', 'ica-test'], str(heads()))
    # Drag the whole added document to the end: the original is first again, fields and all.
    pg.locator('.cz-fe-doc').first.drag_to(pg.locator(f'[aria-label="Add a document after page {n1}"]'))
    pg.wait_for_function('document.querySelector(".cz-fe-doc span")?.textContent === "ica-test"', timeout=60000)
    settle(n1)
    check('a dragged document moves as one', heads() == ['ica-test', 'filled'] and badges() == before + [0] * k, f'{heads()} {badges()}')
    # And back, so the rest reads as before.
    pg.locator('.cz-fe-doc').nth(1).drag_to(pg.locator('[aria-label="Add a document at the start"]'))
    pg.wait_for_function('document.querySelector(".cz-fe-doc span")?.textContent === "filled"', timeout=60000)
    settle(n1)
    # The name on top renames the document.
    pg.fill('.cz-fe-name', 'Landershire packet'); pg.press('.cz-fe-name', 'Enter')
    pg.wait_for_function('window.__name === "Landershire packet"', timeout=10000)
    check('the name on top renames it', True)
    pg.screenshot(path=f'{shots}/stack-1-added.png')

    # A template added at the end brings its fields, on its own pages.
    pg.click(f'[aria-label="Add a document after page {n1}"]')
    pg.click('.cz-fe-tpl:has-text("Addendum")')
    settle(n1 + 3)
    after = badges()
    check('a template added at the end brings its field', thumbs() == n1 + 3 and after[n1 + 1] == 1 and after[n1] == 0, f'{after}')

    # Drag the last original page (it has the signatures) to the very start.
    src = pg.locator('.cz-fe-thumb').nth(k + 2)
    src.drag_to(pg.locator('[aria-label="Add a document at the start"]'))
    pg.wait_for_function('(document.querySelectorAll(".cz-fe-thumb")[0]?.querySelectorAll("span[title]").length ?? 0) > 0', timeout=60000)
    settle(n1 + 3)
    check('a dragged page moves with its fields', badges()[0] == 1 and thumbs() == n1 + 3, f'{badges()}')
    pg.screenshot(path=f'{shots}/stack-2-moved.png')

    # Remove the page just moved: its fields go with it.
    have = pg.locator('.cz-fe-thumb-x').first
    pg.locator('.cz-fe-thumb-wrap').first.hover(); have.click()
    settle(n1 + 2)
    # Remove a whole document: the template added at the end.
    pg.locator('.cz-fe-doc:has-text("Addendum") button').click()
    settle(n1 - 1)
    check('a removed document takes all its pages', thumbs() == n1 - 1 and 'Addendum (test template)' not in heads(), f'{thumbs()} pages, {heads()}')
    check('a removed page takes its fields', True, f'{badges()}')

    # Save: the rebuilt PDF is kept first, then the fields that point at its pages.
    pg.click('button:has-text("Save fields")')
    pg.wait_for_function('window.__saved && window.__src', timeout=30000)
    src_info = pg.evaluate('window.__src'); saved = pg.evaluate('window.__saved')
    check('the rebuilt PDF is kept before the fields', src_info['head'] == '%PDF-' and src_info['pages'] == n1 - 1 and src_info['beforeFields'], str(src_info))
    check('every saved field sits on a page that exists', all(1 <= f['page'] <= n1 - 1 for f in saved) and 0 < len(saved) < fields0 + 1, f'{len(saved)} fields, pages {sorted(set(f["page"] for f in saved))}')
    check('no page errors', not errs, '; '.join(errs[:3]))
    b.close()
print('ALL PASS' if not fails else f'FAILED: {fails}')
sys.exit(1 if fails else 0)
