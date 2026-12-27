# The field editor's editing tools, in a real browser: copy and paste, duplicate,
# undo, selecting several, copy to every page, matching fields filling together,
# and unsaved fields coming back after a reload.
#   npx vite --config tools/esign-e2e/vite.config.mjs   (serves :5199)
#   python tools/esign-e2e/editing_e2e.py [shots_dir] [doc]     doc: a bare name in public/, or /@fs/<abs path>
import sys
from playwright.sync_api import sync_playwright

FIELD = '.cz-fe-canvas [title*=" · "]:not([aria-label])'  # field boxes, not their handles
shots = sys.argv[1] if len(sys.argv) > 1 else '.'
doc = sys.argv[2] if len(sys.argv) > 2 else 'ica-test.docx'
URL = f'http://localhost:5199/index.html?doc={doc}'
fails = []
def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info else ''))
    if not ok: fails.append(name)

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={'width': 1440, 'height': 900})
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    n = lambda: pg.locator(FIELD).count()
    box = lambda i: pg.locator(FIELD).nth(i).bounding_box()
    page1 = pg.locator('.cz-fe-page').first
    def blank(url):
        pg.goto(url)
        pg.wait_for_selector('text=No fields on this document yet', timeout=90000)
        pg.click('[role=status] button:has-text("Start blank")')
    def place(kind, x, y):
        pg.locator(f'.cz-fe-tile:has-text("{kind}")').first.click()
        page1.click(position={'x': x, 'y': y})

    blank(URL + '&key=e2e-edit')
    pg.evaluate('localStorage.removeItem("clozr:fields-backup:e2e-edit")')
    place('Text', 200, 200)
    check('a field placed by hand', n() == 1)
    a = box(0)
    # Copy, then paste under the pointer.
    pg.locator(FIELD).first.click()
    pg.keyboard.press('Control+c')
    pp = page1.bounding_box()
    pg.mouse.move(pp['x'] + 420, pp['y'] + 360)
    pg.keyboard.press('Control+v')
    check('Ctrl+C then Ctrl+V pastes a copy', n() == 2)
    c = box(1)
    check('the copy lands under the pointer', abs(c['x'] - (pp['x'] + 420)) < 4 and abs(c['y'] - (pp['y'] + 360)) < 4, f"{c['x']:.0f},{c['y']:.0f}")
    check('the copy is the same size', abs(c['width'] - a['width']) < 2 and abs(c['height'] - a['height']) < 2)
    pg.keyboard.press('Control+d')
    check('Ctrl+D duplicates the selected field', n() == 3)
    pg.keyboard.press('Control+z')
    check('Ctrl+Z undoes it', n() == 2)
    pg.keyboard.press('Control+Shift+z')
    check('Ctrl+Shift+Z brings it back', n() == 3)
    # Alt-drag pulls a copy off and leaves the original.
    o = box(0)
    pg.keyboard.down('Alt'); pg.mouse.move(o['x'] + 8, o['y'] + 6); pg.mouse.down(); pg.mouse.move(o['x'] + 8, o['y'] + 126, steps=6); pg.mouse.up(); pg.keyboard.up('Alt')
    check('Alt-drag leaves the original and moves a copy', n() == 4)
    # Shift-click selects several; they move and delete together.
    pg.locator(FIELD).nth(0).click()
    pg.locator(FIELD).nth(1).click(modifiers=['Shift'])
    check('Shift-click selects two', pg.locator('text=2 fields selected').count() == 1)
    b0, b1 = box(0), box(1)
    pg.mouse.move(b0['x'] + 8, b0['y'] + 6); pg.mouse.down(); pg.mouse.move(b0['x'] + 68, b0['y'] + 6, steps=5); pg.mouse.up()
    m0, m1 = box(0), box(1)
    check('dragging one moves both', abs(m0['x'] - b0['x'] - 60) < 4 and abs(m1['x'] - b1['x'] - 60) < 4, f"{m0['x'] - b0['x']:.0f}, {m1['x'] - b1['x']:.0f}")
    pg.screenshot(path=f'{shots}/edit-1-two-selected.png')
    pg.keyboard.press('Delete')
    check('Delete removes both', n() == 2)
    pg.click('button:text-is("Undo")')
    check('the Undo button brings them back', n() == 4)
    # The same box on every other page.
    pages = pg.evaluate('window.__pdfPages')
    pg.locator(FIELD).first.click()
    if pages > 1:
        pg.click('button:has-text("Copy to every page")')
        check('Copy to every page adds one per other page', n() == 4 + pages - 1, f'{pages} pages, {n()} fields')
    total = n()
    pg.screenshot(path=f'{shots}/edit-2-copies.png')
    # Reload without saving: everything comes back.
    pg.once('dialog', lambda d: d.accept())
    pg.reload()
    pg.wait_for_selector('text=Brought back', timeout=90000)
    pg.wait_for_selector(FIELD)
    check('a reload brings back every unsaved field', n() == total, f'{n()} of {total}')
    pg.screenshot(path=f'{shots}/edit-3-restored.png')
    pg.click('button:has-text("Save fields")')
    pg.wait_for_function('!!window.__saved')
    check('saving hands them all over', len(pg.evaluate('window.__saved')) == total)
    pg.wait_for_timeout(300)
    check('once saved, nothing is left behind in the browser', pg.evaluate('localStorage.getItem("clozr:fields-backup:e2e-edit")') is None)

    # Before sending: two boxes with one label fill together.
    blank(URL + '&mode=prepare')
    place('Text', 200, 200)
    pg.locator('.cz-fe-side label:has-text("Label") input').fill('Property address')
    pg.locator(FIELD).first.click(position={'x': 2, 'y': 2})
    pg.click('button:text-is("Duplicate")')
    check('a duplicate keeps the label', n() == 2 and pg.locator('text=1 other field has this label').count() == 1)
    first = pg.locator('.cz-fe-page input[type=text]').first
    first.click(); first.fill('123 Main St, San Antonio, TX 78201')
    vals = pg.eval_on_selector_all('.cz-fe-page input[type=text]', 'els => els.map(e => e.value)')
    check('typing in one fills the other', vals == ['123 Main St, San Antonio, TX 78201'] * 2, vals)
    pg.screenshot(path=f'{shots}/edit-4-fill-together.png')
    pg.uncheck('text=Fill matching fields together')
    first.fill('456 Oak Ave')
    vals = pg.eval_on_selector_all('.cz-fe-page input[type=text]', 'els => els.map(e => e.value)')
    check('with the option off, only that box changes', vals == ['456 Oak Ave', '123 Main St, San Antonio, TX 78201'], vals)
    check('no page errors', not errs, errs[:3])
    b.close()
print('\n' + ('ALL PASS' if not fails else f'{len(fails)} FAILED: ' + '; '.join(fails)))
sys.exit(1 if fails else 0)
