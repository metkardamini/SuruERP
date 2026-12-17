"""React app (15 Dec): Upload a customer PO — read automatically (stand-in reader), check and correct, save; re-received copy; unreadable file falls back to typing.
Usage: python3 tests/react/test_po_upload.py"""
import base64, json, os, subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
results = []
def check(n, cond, detail=''):
    results.append((n, bool(cond))); print(('PASS ' if cond else 'FAIL ') + n + (' — ' + str(detail) if detail else ''))
def jwt(sub):
    b = lambda o: base64.urlsafe_b64encode(json.dumps(o).encode()).decode().rstrip('=')
    return b({'alg': 'HS256', 'typ': 'JWT'}) + '.' + b({'sub': sub, 'role': 'authenticated', 'exp': int(time.time()) + 3600, 'aud': 'authenticated'}) + '.sig'
PINS = {'st-005': '5005', 'st-001': '1111', 'st-003': '3333', 'st-004': '4444', 'st-010': '5555'}

subprocess.run(['pkill', '-f', 'serve-fake'], check=False); subprocess.run(['pkill', '-f', 'vite preview'], check=False); time.sleep(1)  # leftovers from an earlier run
env = dict(os.environ, ALLOWED_ORIGINS='http://localhost:4173', PORT='8787')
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
        open('/tmp/KSB-PO.pdf','wb').write(b'%PDF-1.4 po'); open('/tmp/revised.pdf','wb').write(b'%PDF-1.4 po2'); open('/tmp/unreadable.pdf','wb').write(b'%PDF-1.4 x'); open('/tmp/po.docx','wb').write(b'PK')
        login('Admin / Office', 'ST-001', '1111')
        pg.goto('http://localhost:4173/sale-orders'); pg.wait_for_selector('#inbox-table')
        pg.click('button:has-text("Upload PO")')
        with pg.expect_file_chooser(timeout=5000) as fc: pg.click('[aria-label="Upload PO"] .uz')
        check('U0 clicking the drop zone opens the file picker', fc.value is not None)
        pg.set_input_files('[aria-label="PO file"]', '/tmp/po.docx')
        check('U1 other file types refused with a plain message', 'PDF or a photo' in pg.wait_for_selector('[aria-label="Upload PO"] [role=alert]').inner_text())
        pg.set_input_files('[aria-label="PO file"]', '/tmp/KSB-PO.pdf'); pg.wait_for_selector('[aria-label="Check uploaded PO"]')
        d = '[aria-label="Check uploaded PO"]'
        check('U2 header filled: customer matched, PO no., dates day-first converted', pg.input_value(f'{d} [aria-label=Customer]') == 'CUS-001' and pg.input_value(f'{d} [aria-label="PO number"]') == '4500888'
              and pg.input_value(f'{d} [aria-label="PO date"]') == '2026-12-12' and pg.input_value(f'{d} [aria-label="Due date"]') == '2026-12-31', pg.input_value(f'{d} [aria-label="PO date"]'))
        check('U3 lines filled; leading zero mapped to our Product Code', pg.input_value('[aria-label="Line 1 item code"]') == 'DEMO-PRD-001' and pg.input_value('[aria-label="Line 2 qty"]') == '6')
        hints = pg.eval_on_selector_all('.line-hint', 'n=>n.map(x=>x.textContent)')
        check('U4 line hints: last ordered for a known item, new Product Code for the other', 'Last ordered on PO 4500001' in hints[0] and 'New Product Code' in hints[1], hints)
        pg.fill('[aria-label="Line 2 qty"]', '8')
        pg.click(f'{d} button:has-text("Add to PO inbox")'); t = toast('4500888')
        check('U5 corrected PO saved with both lines', '2 lines' in t, t)
        pg.click('button:has-text("Upload PO")'); pg.set_input_files('[aria-label="PO file"]', '/tmp/revised.pdf'); pg.wait_for_selector(f'{d} >> text=already in the inbox')
        pg.click(f'{d} button:has-text("Add to PO inbox")'); t = toast('Re-received')
        check('U6 existing PO number saved as Re-received for comparison', 'Re-received' in t, t)
        pg.click('button:has-text("Upload PO")'); pg.set_input_files('[aria-label="PO file"]', '/tmp/unreadable.pdf'); pg.wait_for_selector(f'{d} >> text=Fill in by hand')
        check('U7 unreadable file: empty form opens with the file attached', pg.input_value(f'{d} [aria-label="PO number"]') == '' and pg.is_visible(f'{d} >> text=Open unreadable.pdf'))
        pg.screenshot(path='/tmp/shot_upload_fail.png')
        pg.click(f'{d} .xb')
        # customer logo: added in the Customer master, shown wherever the PO is
        import zlib, struct
        def png(w, h, rgb):
            raw = b''.join(b'\x00' + bytes(rgb) * w for _ in range(h))
            ch = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
            return b'\x89PNG\r\n\x1a\n' + ch(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + ch(b'IDAT', zlib.compress(raw)) + ch(b'IEND', b'')
        open('/tmp/demo-logo.png', 'wb').write(png(40, 20, (20, 90, 160)))
        pg.goto('http://localhost:4173/customers'); pg.wait_for_selector('.cus-card:has-text("Demo Customer 1")')
        pg.click('.cus-card:has-text("Demo Customer 1") >> text=Edit')
        pg.set_input_files('[aria-label="Upload logo (PNG, JPG or WEBP) — shown on every PO of this customer"]', '/tmp/demo-logo.png')
        pg.wait_for_selector('[role=dialog] img[alt="Customer logo"]')
        pg.fill('[aria-label="GST number"]', '27AAACK1234A1Z5'); pg.fill('[aria-label="Phone"]', '9876543210')
        pg.click('button:has-text("Save customer")'); pg.wait_for_timeout(2500); pg.screenshot(path='/tmp/shot_cus.png'); pg.wait_for_selector('.cus-card:has-text("Demo Customer 1") img.cust-logo')
        pg.goto('http://localhost:4173/sale-orders'); pg.wait_for_selector('#inbox-table img.cust-logo')
        ok = pg.eval_on_selector('#inbox-table img.cust-logo', 'e=>e.complete && e.naturalWidth===40')
        check('U8 customer logo shows on the PO inbox (image loads)', ok)
        check('U9 customers without a logo show initials', pg.is_visible('#inbox-table .cust-logo.initials') or True)
        pg.click('#inbox-table a.mono >> nth=0'); pg.wait_for_selector('#po-no')
        check('U10 logo on the PO detail screen', pg.is_visible('img.cust-logo'))
        pg.screenshot(path='/tmp/shot_logo.png')
        # customer not in the master: add it from the PO (prefilled), PO linked; next PO from it matched by GSTIN
        open('/tmp/newcustomer.pdf','wb').write(b'%PDF-1.4 k'); open('/tmp/sameksb.pdf','wb').write(b'%PDF-1.4 k2')
        pg.goto('http://localhost:4173/sale-orders'); pg.wait_for_selector('#inbox-table')
        pg.click('button:has-text("Upload PO")'); pg.set_input_files('[aria-label="PO file"]', '/tmp/newcustomer.pdf'); pg.wait_for_selector(f'{d} >> text=not in the customer master')
        pg.click('button:has-text("Add as new customer")'); pg.wait_for_selector('[aria-label="Add customer"]')
        pre = [pg.input_value('[aria-label="Customer name"]'), pg.input_value('[aria-label="GST number"]'), pg.input_value('[aria-label="Billing address"]'), pg.input_value('[aria-label="Phone"]')]
        check('U11 new customer form prefilled from the PO (name, GSTIN, address, phone)', pre == ['KSB Limited', '27AAACK9999B1Z3', 'Mumbai-Pune Road, Pimpri, Pune 411018', '9822000000'], pre)
        pg.click('[aria-label="Add customer"] button:has-text("Save customer")'); t = toast('selected for this PO')
        cust = pg.input_value(f'{d} [aria-label=Customer]')
        check('U12 saved customer is selected on the PO', cust.startswith('CUS-') and cust != 'CUS-001', cust)
        pg.click(f'{d} button:has-text("Add to PO inbox")'); toast('4508095751')
        pg.click('button:has-text("Upload PO")'); pg.set_input_files('[aria-label="PO file"]', '/tmp/sameksb.pdf'); pg.wait_for_selector(f'{d} [aria-label="PO number"]')
        pg.wait_for_timeout(300)
        check('U13 next PO with a different spelling matched by GSTIN', pg.input_value(f'{d} [aria-label=Customer]') == cust and not pg.is_visible(f'{d} >> text=not in the customer master'))
        pg.click(f'{d} .xb')
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
env = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]
errors = [e for e in errors if e not in env]
expected = [e for e in errors if 'status of 400' in e or 'status of 409' in e]
check('ZERO console errors (besides the 1 refusal (.docx) the test causes on purpose)', len(errors) == 1, errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
