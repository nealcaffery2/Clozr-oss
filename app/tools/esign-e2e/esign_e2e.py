# Word upload -> PDF -> field editor, end to end in a real browser.
#   npx vite --config tools/esign-e2e/vite.config.mjs   (serves :5199)
#   python tools/esign-e2e/esign_e2e.py [shots_dir]
import sys, json
from playwright.sync_api import sync_playwright

FIELD = '.cz-fe-canvas [title*=" · "]'  # field boxes; their resize handles have titles too
shots = sys.argv[1] if len(sys.argv) > 1 else '.'
fails = []
def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info else ''))
    if not ok: fails.append(name)

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={'width': 1440, 'height': 900})
    logs = []
    pg.on('console', lambda m: logs.append(f'{m.type}: {m.text}'))
    pg.on('pageerror', lambda e: logs.append(f'pageerror: {e}'))
    def start(url, shot=None):
        # A document with no fields asks first: Auto-map, or Start blank.
        pg.goto(url)
        pg.wait_for_selector('text=No fields on this document yet', timeout=60000)
        check('no fields placed before the choice', pg.locator(FIELD).count() == 0)
        if shot: pg.screenshot(path=f'{shots}/{shot}')
        pg.click('[role=status] button:has-text("Auto-map")')
        pg.wait_for_selector('text=mapped automatically', timeout=60000)
        pg.wait_for_timeout(800)

    start('http://localhost:5199/index.html', '00-start-choice.png')
    roles = pg.evaluate('window.__roles')
    print('roles:', json.dumps(roles))
    labels = sorted(r['label'] for r in roles)
    check('recipients are Company and Contractor', labels == ['Company', 'Contractor'], labels)
    banner = pg.inner_text('[role=status]')
    print('banner:', banner)
    boxes = pg.eval_on_selector_all(FIELD, 'els => els.map(e => e.getAttribute("title"))')
    print('fields:', json.dumps(boxes, indent=1))
    sig = [t for t in boxes if 'Signature' in t]
    check('a signature for each party', any(t.startswith('Company') for t in sig) and any(t.startswith('Contractor') for t in sig), sig)
    check('signed dates placed', sum('Date signed' in t for t in boxes) >= 2)
    check('initials placed', sum('Initials' in t for t in boxes) >= 2)
    check('blanks to fill placed', sum(' · Text' in t for t in boxes) >= 3)
    pg.locator('.cz-fe-canvas > div').last.scroll_into_view_if_needed()
    pg.wait_for_timeout(1200)
    pg.screenshot(path=f'{shots}/1-automapped-signatures.png')
    pg.locator('.cz-fe-canvas > div').first.scroll_into_view_if_needed()
    pg.wait_for_timeout(1200)
    pg.screenshot(path=f'{shots}/0-automapped-page1.png')

    # By hand: drag a field type onto page 1, move it, delete one, save.
    n0 = len(boxes)
    pg.drag_and_drop('.cz-fe-tile:has-text("Checkbox")', '.cz-fe-canvas > div >> nth=0', target_position={'x': 300, 'y': 500})
    pg.wait_for_timeout(300)
    n1 = pg.locator(FIELD).count()
    check('drag a field onto the page', n1 == n0 + 1, f'{n0} -> {n1}')
    boxes_of = lambda: pg.eval_on_selector_all(FIELD, 'els => els.map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y)]; })')
    before = boxes_of()
    pg.locator('.cz-fe-tile:has-text("Text")').first.click()
    pg.locator('.cz-fe-canvas > div >> nth=0').click(position={'x': 420, 'y': 320})
    pg.wait_for_timeout(200)
    after = boxes_of()
    n2 = len(after)
    new = [i for i, b in enumerate(after) if b not in before]
    check('click a field type, then the spot, to place it', n2 == n1 + 1 and len(new) == 1 and 0 < after[new[0]][1] < 900, f'{n1} -> {n2}, at {after[new[0]] if new else None}')
    bb = pg.locator(FIELD).nth(new[0]).bounding_box()
    pg.mouse.move(bb['x'] + 10, bb['y'] + 5); pg.mouse.down(); pg.mouse.move(bb['x'] + 160, bb['y'] + 90, steps=8); pg.mouse.up()
    bb2 = pg.locator(FIELD).nth(new[0]).bounding_box()
    check('drag a field to move it', abs(bb2['x'] - bb['x'] - 150) < 6 and abs(bb2['y'] - bb['y'] - 85) < 6, f"{bb['x']:.0f},{bb['y']:.0f} -> {bb2['x']:.0f},{bb2['y']:.0f}")
    # Pull the corner to resize.
    pg.mouse.move(bb2['x'] + bb2['width'] + 1, bb2['y'] + bb2['height'] + 1); pg.mouse.down(); pg.mouse.move(bb2['x'] + bb2['width'] + 81, bb2['y'] + bb2['height'] + 11, steps=6); pg.mouse.up()
    bb3 = pg.locator(FIELD).nth(new[0]).bounding_box()
    check('pull the corner to resize', bb3['width'] > bb2['width'] + 60, f"w {bb2['width']:.0f} -> {bb3['width']:.0f}")
    pg.screenshot(path=f'{shots}/2-placed-by-hand.png')
    pg.keyboard.press('Delete')
    n3 = pg.locator(FIELD).count()
    check('Delete removes the selected field', n3 == n2 - 1, f'{n2} -> {n3}')
    pg.click('button:has-text("Save fields")')
    pg.wait_for_function('!!window.__saved')
    saved = pg.evaluate('window.__saved')
    check('Save hands every field over', len(saved) == n3, f'{len(saved)} saved')

    # Save as template: named in a prompt, every field goes with it.
    pg.once('dialog', lambda d: d.accept('Acme Holdings ICA'))
    pg.click('button:has-text("Save as template")')
    pg.wait_for_function('!!window.__tpl')
    tpl = pg.evaluate('window.__tpl')
    check('Save as template keeps the name and every field', tpl['name'] == 'Acme Holdings ICA' and len(tpl['fields']) == n3, f"{tpl['name']}, {len(tpl['fields'])}")

    # Clear a page, then everything.
    pg.locator('.cz-fe-canvas > div').first.scroll_into_view_if_needed()
    pg.wait_for_timeout(600)
    on1 = len([f for f in pg.evaluate('window.__saved') if f['page'] == 1])
    pg.once('dialog', lambda d: d.accept())
    pg.click('button:has-text("Clear page 1")')
    n4 = pg.locator(FIELD).count()
    check('Clear page takes only that page fields', on1 > 0 and n4 == n3 - on1, f'{n3} -> {n4}, page 1 had {on1}')
    pg.once('dialog', lambda d: d.accept())
    pg.click('button:has-text("Clear all")')
    pg.wait_for_timeout(200)
    check('Clear all leaves no fields', pg.locator(FIELD).count() == 0)
    pg.screenshot(path=f'{shots}/3-cleared.png')

    # Start blank: no fields, and the palette ready to place them by hand.
    pg.goto('http://localhost:5199/index.html')
    pg.wait_for_selector('text=No fields on this document yet', timeout=60000)
    pg.click('[role=status] button:has-text("Start blank")')
    pg.wait_for_timeout(1500)
    check('Start blank places nothing and the choice goes away', pg.locator(FIELD).count() == 0 and pg.locator('text=No fields on this document yet').count() == 0)

    # A one-time send: the same document, values typed straight onto the page, then Send.
    start('http://localhost:5199/index.html?mode=prepare')
    box = pg.locator('.cz-fe-canvas input[type=text]').first
    box.scroll_into_view_if_needed(); box.click(); box.fill('Lee Sales LLC')
    pg.wait_for_timeout(300)
    pg.screenshot(path=f'{shots}/4-one-time-send-typed.png')
    check('a one-time send has a Send button and the field palette', pg.locator('button:has-text("Send")').count() >= 1 and pg.locator('.cz-fe-tile').count() >= 10)
    pg.click('button:text-is("Send")')
    pg.wait_for_function('!!window.__sent')
    sent = pg.evaluate('window.__sent')
    check('what was typed on the page goes out with it', any(f.get('value') == 'Lee Sales LLC' for f in sent), f'{len(sent)} fields')

    # Sent one time to one person filed as a seller: the contractor's signature, date and initials are theirs.
    start('http://localhost:5199/index.html?mode=prepare&roles=seller')
    solo = pg.eval_on_selector_all(FIELD, 'els => els.map(e => e.getAttribute("title"))')
    check('one recipient gets the other party\'s signature, date and initials', sum('Signature' in t for t in solo) == 1 and sum('Date signed' in t for t in solo) == 1 and sum('Initials' in t for t in solo) == 1, f'{len(solo)} fields')
    # Fill & download: type on the page, Download PDF hands over a filled PDF; nothing is sent.
    start('http://localhost:5199/index.html?mode=fill')
    box = pg.locator('.cz-fe-canvas input[type=text]').first
    box.scroll_into_view_if_needed(); box.click(); box.fill('Acme Holdings LLC')
    # A signature box takes a real signature, not typed text: the pad opens, and it lands in every signature box.
    sig = pg.locator('.cz-fe-signbox').first
    sig.scroll_into_view_if_needed(); sig.click()
    pg.fill('[aria-label="Type your signature"]', 'Sam Tester')
    pg.click('button:has-text("Use this signature")')
    pg.wait_for_selector('.cz-fe-signbox img')
    check('fill-only signature is an image in the box', pg.locator('.cz-fe-signbox img').first.get_attribute('src').startswith('data:image/png'))
    # The name on top is the file name.
    pg.fill('.cz-fe-name', 'Landershire offer')
    check('fill-only has Download PDF and no Send', pg.locator('button:has-text("Download PDF")').count() == 1 and pg.locator('button:text-is("Send")').count() == 0)
    with pg.expect_download() as dl:
        pg.click('button:has-text("Download PDF")')
    path = dl.value.path()
    data = open(path, 'rb').read()
    check('the download takes the typed name', dl.value.suggested_filename == 'Landershire offer.pdf', dl.value.suggested_filename)
    check('the signature is drawn into the PDF as an image', b'/Subtype /Image' in data or b'/Subtype/Image' in data)
    check('the download is a PDF', data[:5] == b'%PDF-' and len(data) > 1000, f'{dl.value.suggested_filename}, {len(data)} bytes')
    pg.screenshot(path=f'{shots}/5-fill-download.png')
    # What was typed is drawn into the document itself (pypdf reads it back).
    from pypdf import PdfReader
    dl.value.save_as(f'{shots}/filled.pdf')
    rd = PdfReader(f'{shots}/filled.pdf')
    check('the filled PDF keeps its pages', len(rd.pages) == pg.evaluate('window.__pdfPages'), len(rd.pages))
    check('what was typed is in the PDF', any('Acme Holdings LLC' in (pp.extract_text() or '') for pp in rd.pages))
    errs = [l for l in logs if l.startswith(('error', 'pageerror'))]
    check('no console errors', not errs, errs[:3])
    b.close()
print('ALL PASS' if not fails else f'{len(fails)} FAILED')
sys.exit(1 if fails else 0)
