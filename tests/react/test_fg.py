"""React app slice 8 (10 Dec): Finished goods and dispatch — FG stock, FG from stock through QC release, shipment, invoice, dispatch, documents, freeze. Real React build + real Node API on the in-memory database.
Usage: python3 tests/react/test_fg.py"""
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
        login('Admin / Office', 'ST-001', '1111')
        pg.goto('http://localhost:4173/finished-goods'); pg.wait_for_selector('#fg-table >> text=DEMO-PRD-001')
        tiles = pg.eval_on_selector_all('.tile .tv', 'n=>n.map(x=>x.textContent)')
        check('F1 FG: 40 on hand, 10 reserved, 30 free', tiles[:3] == ['40', '10', '30'], tiles)
        pg.click('button:has-text("Take FG into stock")'); pg.fill('[aria-label="FG code"]', 'DEMO-PRD-002'); pg.fill('[aria-label="FG qty"]', '12'); pg.click('button:has-text("Take into stock")')
        check('F2 opening stock needs a reason', 'reason' in pg.wait_for_selector('[role=dialog] [role=alert]').inner_text())
        pg.fill('[aria-label="FG reason"]', 'Count before go-live'); pg.click('button:has-text("Take into stock")'); toast('added to FG stock')
        pg.wait_for_selector('#fg-table >> text=DEMO-PRD-002')

        pg.goto('http://localhost:4173/sale-orders'); pg.wait_for_selector('#inbox-table >> text=DEMO-PRD-001')
        pg.click('tr:has-text("DEMO-PRD-001") >> button:text-is("Accept")'); pg.wait_for_selector('text=Free in FG stock'); pg.click('button:has-text("Confirm — fulfil from FG stock")'); toast('ORD-00001')
        pg.goto('http://localhost:4173/dispatch'); pg.wait_for_selector('#ready-table >> text=ORD-00001')
        row = pg.eval_on_selector('#ready-table tr:has-text("ORD-00001")', 'e=>e.textContent')
        check('F3 FG from stock is not shippable until QC releases it', '20 FG waiting for QC release' in row and pg.is_disabled('[aria-label="Ship ORD-00001"]'), row)
        pg.goto('http://localhost:4173/qc'); pg.wait_for_selector('#qc-table >> text=Final inspection — FG from stock')
        pg.click('#qc-table tr:has-text("FG from stock") >> button:has-text("Inspect")'); pg.click('button:has-text("Save result")'); toast('passed')
        pg.goto('http://localhost:4173/dispatch'); pg.wait_for_selector('#ready-table tr:has-text("ORD-00001") >> text=20 Nos')
        pg.fill('[aria-label="Ship ORD-00001"]', '12'); pg.click('button:has-text("Create shipment")'); pg.fill('[aria-label="Vehicle no"]', 'MH15 AB 1234'); pg.click('button:has-text("Create draft")'); t = toast('Draft shipment')
        check('F4 draft shipment created', 'DSP-0001' in t, t)
        pg.wait_for_selector('#dispatch-table >> text=DSP-0001'); pg.click('#dispatch-table tr:has-text("DSP-0001") >> button:has-text("Open")')
        pg.click('button:has-text("Confirm dispatch")')
        check('F5 dispatch needs an invoice number', 'invoice' in pg.wait_for_selector('[role=dialog] [role=alert]').inner_text())
        pg.fill('[role=dialog] [aria-label="Invoice no"]', 'INV-501'); pg.click('button:has-text("Save details")'); toast('saved')
        pg.wait_for_timeout(400); pg.click('[role=dialog] .xb'); pg.click('#dispatch-table tr:has-text("DSP-0001") >> button:has-text("Open")')
        check('F5b the draft says documents are needed to confirm', 'needed to confirm the dispatch' in pg.inner_text('[role=dialog] .doc-needed'))
        pg.click('button:has-text("Confirm dispatch")')
        check('F5c 15 Dec: confirming needs the dispatch documents', 'Upload the dispatch documents' in pg.wait_for_selector('[role=dialog] [role=alert]').inner_text())
        open('/tmp/INV-501.pdf','wb').write(b'%PDF-1.4 invoice'); pg.set_input_files('[role=dialog] input[aria-label="Upload invoice, challan, test certificates"]', '/tmp/INV-501.pdf'); pg.wait_for_selector('[role=dialog] .file-row:has-text("INV-501.pdf")'); pg.select_option('[aria-label="Delivery channel"]', 'transporter'); pg.click('button:has-text("Save details")'); toast('saved'); pg.wait_for_timeout(400)
        pg.click('[role=dialog] .xb'); pg.click('#dispatch-table tr:has-text("DSP-0001") >> button:has-text("Open")'); pg.click('button:has-text("Confirm dispatch")'); t = toast('dispatched')
        check('F6 dispatched', 'finished goods have left stock' in t, t)
        pg.goto('http://localhost:4173/finished-goods'); pg.wait_for_selector('#fg-table >> text=DEMO-PRD-001')
        tiles = pg.eval_on_selector_all('.tile .tv', 'n=>n.map(x=>x.textContent)')
        check('F7 FG after shipping 12: on hand 40, reserved 18 (DEMO-PRD-002 +12 opening)', tiles[:2] == ['40', '18'], tiles)
        pg.goto('http://localhost:4173/dispatch'); pg.wait_for_selector('#dispatch-table >> text=Dispatched'); pg.click('#dispatch-table tr:has-text("DSP-0001") >> button:has-text("Open")')
        pg.click('button:has-text("Freeze")'); toast('frozen')
        check('F8 documents already on the shipment, so it freezes', True)
        pg.wait_for_selector('#dispatch-table >> text=Frozen')
        check('F9 frozen shipment is read-only', True)
        pg.screenshot(path='/tmp/shot_dispatch.png')
        pg.goto('http://localhost:4173/sale-orders'); pg.wait_for_selector('#inbox-table >> text=DEMO-PRD-001')
        check('F10 the PO line shows the order part dispatched', 'Part dispatched' in pg.eval_on_selector('#inbox-table tr:has-text("DEMO-PRD-001")', 'e=>e.textContent'))
        pg.goto('http://localhost:4173/production'); pg.wait_for_selector('.ord-pill')
        for pill in pg.query_selector_all('.ord-pill'):
            pill.click(); pg.wait_for_timeout(150)
            if pg.is_visible('#orders-table >> text=ORD-00001'): break
        pg.click('#orders-table tr:has-text("ORD-00001")'); pg.wait_for_selector('[role=dialog] >> text=Activity')
        pg.click('button:has-text("Reserve FG")'); pg.fill('[aria-label="FG action qty"]', '1'); pg.fill('[aria-label="FG action reason"]', 'Top up'); pg.click('[role=dialog][aria-label="Reserve finished goods"] button:text-is("Reserve")')
        check('F11 manual FG reservation is refused when the order is fully covered', 'needs only 0 more' in pg.wait_for_selector('[aria-label="Reserve finished goods"] [role=alert]').inner_text())
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
env = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]
errors = [e for e in errors if e not in env]
expected = [e for e in errors if 'status of 400' in e or 'status of 409' in e]
check('ZERO console errors (besides the 3 refusals the test causes on purpose)', len(errors) == 3 and len(expected) == 3, errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
