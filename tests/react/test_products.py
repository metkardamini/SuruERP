"""React app slice 3 (10 Dec; second pass 12 Dec): Product master — register, product hub (a new product needs its drawing), BOM (Admin / PPC only), routing versions, drawings, stock. Real React build + real Node API on the in-memory database.
Usage: python3 tests/react/test_products.py"""
import base64, json, os, subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
results = []
def check(n, cond, detail=''):
    results.append((n, bool(cond))); print(('PASS ' if cond else 'FAIL ') + n + (' — ' + str(detail) if detail else ''))
def jwt(sub):
    b = lambda o: base64.urlsafe_b64encode(json.dumps(o).encode()).decode().rstrip('=')
    return b({'alg': 'HS256', 'typ': 'JWT'}) + '.' + b({'sub': sub, 'role': 'authenticated', 'exp': int(time.time()) + 3600, 'aud': 'authenticated'}) + '.sig'
PINS = {'st-001': '1111', 'st-003': '3333', 'st-004': '4444', 'st-010': '5555', 'st-020': '2020'}

subprocess.run(['pkill', '-f', 'serve-fake'], check=False); subprocess.run(['pkill', '-f', 'vite preview'], check=False); time.sleep(1)  # leftovers from an earlier run
env = dict(os.environ, ALLOWED_ORIGINS='http://localhost:4173', PORT='8787', FAKE_PM='1')
api = subprocess.Popen(['npx', 'tsx', 'test/serve-fake.ts'], cwd=os.path.join(ROOT, 'api'), env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, start_new_session=True)
subprocess.run(['npx', 'vite', 'build'], cwd=os.path.join(ROOT, 'app'), env=dict(os.environ, VITE_API_URL='http://localhost:8787'), check=True, capture_output=True)
web = subprocess.Popen(['npx', 'vite', 'preview', '--port', '4173', '--strictPort'], cwd=os.path.join(ROOT, 'app'), stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, start_new_session=True)
time.sleep(3)
errors = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(); ctx = b.new_context()
        def auth(route):
            req = route.request
            if '/auth/v1/token' in req.url:
                body = json.loads(req.post_data or '{}'); who = (body.get('email') or '').split('@')[0]
                if PINS.get(who) and body.get('password') == 'Suru#' + PINS[who]:
                    sid = who.upper(); tok = jwt(sid)
                    return route.fulfill(status=200, content_type='application/json', body=json.dumps({'access_token': tok, 'token_type': 'bearer', 'expires_in': 3600, 'expires_at': int(time.time()) + 3600, 'refresh_token': 'r-' + sid, 'user': {'id': sid, 'aud': 'authenticated', 'role': 'authenticated', 'email': body['email']}}))
                return route.fulfill(status=400, content_type='application/json', body=json.dumps({'error': 'invalid_grant', 'error_description': 'Invalid login credentials', 'msg': 'Invalid login credentials', 'code': 'invalid_credentials'}))
            if '/auth/v1/logout' in req.url: return route.fulfill(status=204, body='')
            if '/auth/v1/user' in req.url: return route.fulfill(status=200, content_type='application/json', body=json.dumps({'id': 'x'}))
            return route.abort()
        ctx.route('https://hjqgqevhqabpljbapzdw.supabase.co/**', auth)
        pg = ctx.new_page()
        pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        pg.on('pageerror', lambda e: errors.append('PAGEERR ' + str(e)))
        pg.on('dialog', lambda d: d.accept())
        def toast(expect=''):
            # Waits for the toast that carries `expect` (an earlier toast can still be on screen).
            return pg.wait_for_selector(f'.toast.show:has-text("{expect}")' if expect else '.toast.show').inner_text()
        def login(group, sid, pin):
            pg.goto('http://localhost:4173/'); pg.wait_for_selector('select[aria-label=User] option:nth-child(2)', state='attached')
            pg.click(f'text={group}'); pg.select_option('select[aria-label=User]', sid); pg.fill('input[aria-label=PIN]', pin); pg.click('button:has-text("Log in")'); pg.wait_for_selector('.sb')
        login('Admin / Office', 'ST-001', '1111')
        pg.click('.sb-grp-h:has-text("Masters")'); pg.click('.nav:has-text("Product master")'); pg.wait_for_selector('#pm-table >> text=DEMO-PRD-001')
        tiles = pg.eval_on_selector_all('.tile .tv', 'n=>n.map(x=>x.textContent)')
        check('P1 list + tiles (2 products, 2 single, 0 assemblies, 1 missing drawing)', tiles == ['2', '2', '0', '1'], tiles)

        pg.click('text=Add product'); pg.wait_for_selector('[role=dialog]')
        check('P2 BOM / Routing / Stock tabs locked until the product is saved', 'Save the product on this tab first' in pg.inner_text('[role=dialog]'))
        pg.fill('[aria-label="Product code"]', 'demo prd 001'); pg.fill('[aria-label="Product name"]', 'Pump shaft'); pg.click('button:has-text("Save product")'); pg.wait_for_selector('[role=dialog] [role=alert]')
        check('P3a a new product without its drawing is refused (BR-PROD-004), drawing section highlighted', 'Drawing upload is mandatory' in pg.inner_text('[role=dialog] [role=alert]') and pg.is_visible('.fg.bad >> text=Upload the drawing'))
        open('/tmp/KSB-DWG-1.pdf', 'wb').write(b'%PDF-1.4 drawing')
        pg.set_input_files('[role=dialog] input[aria-label="Upload the drawing (PDF, image or CAD)"]', '/tmp/KSB-DWG-1.pdf'); pg.wait_for_selector('[role=dialog] .file-row:has-text("KSB-DWG-1.pdf")')
        pg.fill('[aria-label="New drawing no"]', 'KSB-DWG-1'); pg.fill('[aria-label="New drawing revision"]', 'A')
        pg.click('button:has-text("Save product")'); pg.wait_for_selector('[role=dialog] [role=alert]:has-text("already exists")')
        check('P3 duplicate Product Code refused however it is typed (file sent straight to storage first)', 'already exists (DEMO-PRD-001)' in pg.inner_text('[role=dialog] [role=alert]') and pg.is_visible('.fg.bad [aria-label="Product code"]'))
        pg.fill('[aria-label="Product code"]', 'IN003910'); pg.fill('[aria-label="HSN code"]', '84139120'); pg.fill('[aria-label="Weight (kg)"]', '2.5'); pg.fill('[aria-label="OD (mm)"]', '50')
        pg.click('button:has-text("Assembly")'); pg.click('button:has-text("Single part")')
        pg.click('[role=dialog] button:has-text("Add")'); pg.select_option('[aria-label="Alias 1 customer"]', 'CUS-001'); pg.fill('[aria-label="Alias 1 name"]', 'Shaft A')
        pg.click('button:has-text("Save product")'); t = toast(); pg.wait_for_selector('.mt:has-text("IN003910")')
        check('P4 product saved with a server ID; the window stays open on the new product', 'saved as PT-' in t and pg.is_visible('[role=tab]:has-text("Bill of material")'), t)
        pg.click('[role=tab]:has-text("Drawings")'); pg.wait_for_selector('#drawings-table >> text=KSB-DWG-1.pdf')
        check('P4b the drawing went into the Drawing register with the product (rev A, customer drawing no.)', 'KSB-DWG-1' in pg.inner_text('#drawings-table') and pg.input_value('[aria-label="Customer drawing no."]') == 'KSB-DWG-1')

        pg.click('[role=tab]:has-text("Bill of material")'); pg.wait_for_selector('[aria-label="Raw material stock item"]')
        pg.click('button:has-text("Save BOM entry")'); pg.wait_for_selector('[role=dialog] [role=alert]')
        check('P5 BOM without raw material refused', 'raw material' in pg.inner_text('[role=dialog] [role=alert]'))
        pg.select_option('[aria-label="Raw material stock item"]', 'STK-0001'); pg.fill('[aria-label="Qty per piece"]', '800'); pg.select_option('[aria-label="Material unit"]', 'grams'); pg.click('button:has-text("Add to BOM")')
        pg.fill('[aria-label="Wastage %"]', '15')
        check('P6 issued quantity with wastage shown', '920 grams issued with 15% wastage' in pg.inner_text('[role=dialog]'))
        pg.fill('[aria-label="Consumable name"]', 'Coolant'); pg.fill('[aria-label="Consumable qty"]', '0.1'); pg.fill('[aria-label="Consumable unit"]', 'L'); pg.click('[role=dialog] button:text-is("Add")')
        pg.click('button:has-text("Save BOM entry")'); t = toast(); pg.wait_for_selector('text=Current revision')
        check('P7 BOM saved; grams converted to kg; REV.01', 'REV.01' in pg.inner_text('[role=dialog]') and '0.8 kg' in pg.inner_text('[role=dialog]'), t)
        pg.fill('[aria-label="Wastage %"]', '10'); pg.click('button:has-text("Save BOM entry")'); t = toast('REV.02')
        pg.wait_for_selector('text=REV.02'); pg.click('button:has-text("View history")')
        check('P8 editing the BOM makes REV.02 and keeps REV.01 in history', pg.is_visible('text=replaced') and 'saved as REV.02' in t, t)
        pg.fill('[aria-label="Where used"]', 'ss316'); pg.wait_for_selector('text=2 parts use this material')  # IN003910 and the demo product's BOM (SS316)
        pg.screenshot(path='/tmp/shot_bom.png', full_page=False)
        check('P9 where used finds this product by its raw material', 'IN003910' in pg.inner_text('[role=dialog]'))

        pg.click('[role=tab]:has-text("Routing")'); pg.wait_for_selector('[aria-label="Add stage"]')
        pg.select_option('[aria-label="Add stage"]', 'STG-002'); pg.click('button:has-text("Add stage")')
        pg.select_option('[aria-label="Add stage"]', 'STG-003'); pg.click('button:has-text("Add stage")')
        pg.select_option('[aria-label="CNC machining type"]', 'outsourced'); pg.click('button:has-text("Save routing")'); pg.wait_for_selector('[role=dialog] [role=alert]')
        check('P10 outsourced stage without vendor refused', 'vendor' in pg.inner_text('[role=dialog] [role=alert]'))
        pg.select_option('[aria-label="CNC machining vendor"]', 'SUP-001'); pg.fill('[aria-label="CNC machining days"]', '3'); pg.check('[aria-label="CNC machining QC after"]')
        pg.click('[aria-label="Move CNC machining up"]'); pg.click('button:has-text("Save routing")'); t = toast('Routing V1'); pg.wait_for_selector('text=Version history')
        names = pg.eval_on_selector_all('.rtg-stage span:nth-child(3)', 'n=>n.map(x=>x.textContent)')
        check('P11 routing V1 saved in the chosen order', 'V1 saved' in t and names == ['CNC machining', 'Cutting'], (t, names))
        pg.click('button:has-text("Lock")'); t = toast('locked'); pg.wait_for_selector('text=Locked')
        check('P12 lock: the next save is a new version', 'V1 locked' in t and 'New version V2' in pg.inner_text('[role=dialog]'), t)
        pg.click('button:has-text("Save routing")'); t = toast('V2'); pg.wait_for_selector('text=V2')
        check('P13 V2 saved, V1 stays locked in history', 'V2 saved' in t and pg.locator('text=Locked').count() >= 1, t)

        pg.click('[role=tab]:has-text("Drawings")'); pg.fill('[aria-label="Suru internal drawing no."]', 'SI-2026-001'); pg.click('button:has-text("Save product")'); toast('Product updated')
        pg.click('[role=tab]:has-text("Stock")')
        check('P14 stock tab answers for a product without stock', 'No stock record' in pg.inner_text('[role=dialog]'))
        pg.screenshot(path='/tmp/shot_product_hub.png')
        pg.click('.xb'); pg.wait_for_selector('#pm-table tr:has-text("IN003910")')
        row = pg.inner_text('#pm-table tr:has-text("IN003910")')
        tiles = pg.eval_on_selector_all('.tile .tv', 'n=>n.map(x=>x.textContent)')
        check('P15 list shows the new product with both drawings, BOM + routing ticks and 1 customer alias', row.count('✓') == 4 and '1' in row and tiles == ['3', '3', '0', '1'], (row, tiles))
        pg.fill('input[placeholder^="Search product code"]', 'shaft a')
        check('P16 search finds a product by its customer alias', pg.locator('#pm-table tbody tr').count() == 1)
        pg.screenshot(path='/tmp/shot_products.png')
        pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")')
        login('Admin / Office', 'ST-020', '2020')
        pg.goto('http://localhost:4173/products'); pg.wait_for_selector('#pm-table tr:has-text("IN003910")'); pg.click('#pm-table tr:has-text("IN003910")')
        pg.click('[role=tab]:has-text("Bill of material")'); pg.wait_for_selector('.ro-note')
        check('P18 Production Manager sees the BOM read-only (BR-BOM-001: Admin / PPC only)', 'Only Admin and PPC' in pg.inner_text('.ro-note') and pg.locator('button:has-text("Save BOM entry")').count() == 0 and '0.8 kg' in pg.inner_text('[role=dialog]'))
        pg.click('[role=tab]:has-text("Routing")'); pg.wait_for_selector('text=Version history')
        check('P19 Production Manager can still keep routings (Save routing offered)', pg.locator('button:has-text("Save routing")').count() == 1)
        pg.click('.xb')
        pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")')
        login('Production Staff', 'ST-003', '3333')
        pg.goto('http://localhost:4173/products'); pg.wait_for_selector('.content-wrap')
        check('P17 production staff cannot open Product master', 'Not available' in pg.inner_text('.content-wrap'))
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
env = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]  # font/icon CDNs blocked on the test machine only
errors = [e for e in errors if e not in env]
expected = [e for e in errors if 'status of 400' in e or 'status of 409' in e]
check('ZERO console errors (besides the 2 refusals the test causes on purpose)', len(expected) == 2 and len(errors) == 2, errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
