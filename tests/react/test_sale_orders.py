"""React app, 13 Dec: Sale Orders second pass — inbox sections (New / Accepted / Re-received), Add PO manually with the
original checks (item code required, duplicate PO number refused), PO detail (opening marks it viewed), discard + undo,
acceptance: FG-only, assembly with component stock check, outsourced with vendor + return date, stale save refused.
Real React build + real Node API on the in-memory database.  Usage: python3 tests/react/test_sale_orders.py"""
import base64, json, os, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
results = []
def check(n, cond, detail=''):
    results.append((n, bool(cond))); print(('PASS ' if cond else 'FAIL ') + n + (' — ' + str(detail) if detail else ''))
def jwt(sub):
    b = lambda o: base64.urlsafe_b64encode(json.dumps(o).encode()).decode().rstrip('=')
    return b({'alg': 'HS256', 'typ': 'JWT'}) + '.' + b({'sub': sub, 'role': 'authenticated', 'exp': int(time.time()) + 3600, 'aud': 'authenticated'}) + '.sig'
PINS = {'st-001': '1111', 'st-003': '3333'}
def call(method, path, body=None, who='ST-001'):
    """A second user acting through the API at the same time as the browser."""
    req = urllib.request.Request('http://localhost:8787/api' + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + jwt(who)})
    with urllib.request.urlopen(req) as r: return r.status

subprocess.run(['pkill', '-f', 'serve-fake'], check=False); subprocess.run(['pkill', '-f', 'vite preview'], check=False); time.sleep(1)
env = dict(os.environ, ALLOWED_ORIGINS='http://localhost:4173', PORT='8787', FAKE_RERECEIVED='1')
api = subprocess.Popen(['npx', 'tsx', 'test/serve-fake.ts'], cwd=os.path.join(ROOT, 'api'), env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, start_new_session=True)
subprocess.run(['npx', 'vite', 'build'], cwd=os.path.join(ROOT, 'app'), env=dict(os.environ, VITE_API_URL='http://localhost:8787'), check=True, capture_output=True)
web = subprocess.Popen(['npx', 'vite', 'preview', '--port', '4173', '--strictPort'], cwd=os.path.join(ROOT, 'app'), stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, start_new_session=True)
time.sleep(3)
errors = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(); ctx = b.new_context(viewport={'width': 1440, 'height': 900})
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
        def toast(expect=''):
            return pg.wait_for_selector(f'.toast.show:has-text("{expect}")' if expect else '.toast.show').inner_text()
        def alert(): return pg.wait_for_selector('[role=dialog] [role=alert]').inner_text()
        def login(group, sid, pin):
            pg.goto('http://localhost:4173/'); pg.wait_for_selector('select[aria-label=User] option:nth-child(2)', state='attached')
            pg.click(f'text={group}'); pg.select_option('select[aria-label=User]', sid); pg.fill('input[aria-label=PIN]', pin); pg.click('button:has-text("Log in")'); pg.wait_for_selector('.sb')
        def state(code, table='#inbox-table'):
            return pg.eval_on_selector(f'{table} tr[data-line]:has-text("{code}")', 'tr => { let r = tr; while (r && !r.querySelector("td .badge")) r = r.previousElementSibling; return r ? r.querySelector("td .badge").textContent : "" }')

        login('Admin / Office', 'ST-001', '1111')
        pg.click('.nav:has-text("Sale Order Management")'); pg.wait_for_selector('#inbox-table >> text=4500001')
        new_sec = pg.inner_text('#sec-new')
        check('O1 New section: PO 4500001 not opened yet → its 2 lines show New; Accepted section empty',
              pg.locator('#sec-new tr[data-line]').count() == 2 and state('DEMO-PRD-001') == 'New' and 'No accepted lines yet' in pg.inner_text('#sec-accepted'), new_sec[:200])
        re_txt = pg.inner_text('#rereceived-table')
        check('O2 Re-received section holds the uploaded copy (2 lines), apart from the new POs', pg.locator('#rereceived-table tr[data-line]').count() == 2 and '45-00001' in re_txt and 'NEW-77' in re_txt, re_txt[:200])
        pg.click('#rereceived-table >> text=Re-received · compare'); pg.wait_for_selector('#po-diff')
        dt = pg.eval_on_selector('[aria-label="Compare PO"]', 'e=>e.textContent')
        check('O3 compare: quantity 20 → 25 changed, NEW-77 added, DEMO-PRD-002 removed (SCN-022)', '20 Nos' in dt and '25 Nos' in dt and 'NEW-77' in dt and 'Removed' in dt, dt[:300])
        pg.click('[aria-label="Compare PO"] .xb')

        # ── Add PO manually ──
        pg.click('text=Add manually'); pg.click('button:has-text("Add to PO inbox")')
        check('O4 empty form: original message, Customer field marked', alert() == 'Select customer, enter PO number and due date.' and pg.locator('.fg.bad select[aria-label=Customer]').count() == 1)
        pg.select_option('[aria-label=Customer]', 'CUS-001'); pg.fill('[aria-label="PO number"]', 'PO-TEST-13'); pg.fill('[aria-label="Due date"]', '2027-01-20')
        pg.fill('[aria-label="Line 1 description"]', 'Shaft without code'); pg.fill('[aria-label="Line 1 qty"]', '3')
        pg.click('button:has-text("Add to PO inbox")')
        check('O5 line without item code refused with its line number; the item code box is marked', alert() == 'Item code is required for line item: 10.' and pg.locator('input.bad[aria-label="Line 1 item code"]').count() == 1)
        pg.fill('[aria-label="PO number"]', '45-00001'); pg.fill('[aria-label="Line 1 item code"]', 'ASM-500')
        pg.click('button:has-text("Add to PO inbox")'); pg.wait_for_selector('[role=dialog] [role=alert]:has-text("already exists")')
        a = alert()
        check('O6 duplicate PO number for the same customer refused (TC-PO-002) with the original advice; PO number marked', 'PO 45-00001 already exists for Demo Customer 1' in a and 'upload it as a PDF' in a and pg.locator('.fg.bad input[aria-label="PO number"]').count() == 1, a)
        pg.fill('[aria-label="PO number"]', 'PO-TEST-13'); pg.fill('[aria-label="Line 1 number"]', '1'); pg.fill('[aria-label="Line 1 description"]', 'Pump assembly')
        pg.click('text=Add line item'); pg.fill('[aria-label="Line 2 number"]', '2'); pg.fill('[aria-label="Line 2 item code"]', 'NEW-OUT-7'); pg.fill('[aria-label="Line 2 qty"]', '40')
        pg.fill('[aria-label="Line 2 price"]', '12.5'); pg.check('[aria-label="Line 2 partial dispatch"]')
        pg.click('text=Add line item')  # an empty third row is ignored
        pg.click('button:has-text("Add to PO inbox")'); t = toast('PO-TEST-13')
        check('O7 PO added with its 2 lines (empty row ignored)', 'with 2 lines' in t, t)
        pg.wait_for_selector('#sec-new >> text=PO-TEST-13')
        check('O8 the new PO shows as New in the New section', state('ASM-500') == 'New')

        # ── PO detail ──
        pg.click('#sec-new a:has-text("PO-TEST-13")'); pg.wait_for_selector('#po-lines')
        det = pg.inner_text('.content-wrap')
        v1 = pg.inner_text('#po-lines tr:has-text("ASM-500") td:nth-child(6)')
        check('O9 PO detail: lines 1 and 2, value ₹500 (a line without price has no value), partial dispatch noted', 'PO-TEST-13' in det and '₹500' in det and v1 == '—' and 'Partial dispatch OK' in det and pg.locator('#po-lines tr[data-line]').count() == 2, [v1, det[:300]])
        pg.click('#po-lines tr:has-text("NEW-OUT-7") >> button:text-is("Discard")'); pg.fill('[aria-label=Reason]', 'Customer to confirm'); pg.click('[role=dialog] button:has-text("Discard line")'); toast('discarded')
        pg.wait_for_selector('#po-lines >> text=Discarded: Customer to confirm')
        pg.click('#po-lines tr:has-text("NEW-OUT-7") >> button:has-text("Undo")'); toast('restored')
        pg.wait_for_selector('#po-lines tr:has-text("NEW-OUT-7") >> button:text-is("Accept")')
        check('O10 discard with reason, then Undo brings the line back', 'Discarded:' not in pg.inner_text('#po-lines'))
        pg.click('text=PO inbox'); pg.wait_for_selector('#sec-new >> text=PO-TEST-13')
        check('O11 after opening the PO its lines are Pending, no longer New', state('ASM-500') == 'Pending', state('ASM-500'))

        # ── Acceptance: FG only ──
        pg.click('#sec-new tr:has-text("DEMO-PRD-001") >> button:text-is("Accept")'); pg.wait_for_selector('text=Free in FG stock')
        pg.click('button:has-text("Confirm — fulfil from FG stock")'); t = toast('ORD-00001')
        pg.wait_for_selector('#sec-accepted tr:has-text("DEMO-PRD-001") >> text=Ready for dispatch')
        check('O12 FG-only acceptance (SCN-001): the line moves to Accepted with its order', 'ready for dispatch' in t and state('DEMO-PRD-001') == 'Accepted (In Process)', t)

        # ── Acceptance: assembly ──
        pg.click('#sec-new tr:has-text("ASM-500") >> button:text-is("Accept")'); pg.wait_for_selector('text=Free in FG stock')
        pg.click('[role=dialog] [aria-label=Assembly]'); pg.click('button:has-text("Accept and create order")')
        check('O13 assembly without components refused (original message)', alert() == 'Add at least one component for the assembly.')
        pg.fill('[aria-label="Component 1 code"]', 'demo-prd-001'); pg.fill('[aria-label="Component 1 qty"]', '2')
        pg.click('button:has-text("Check component stock")'); pg.wait_for_selector('#asm-check')
        c1 = pg.inner_text('#asm-check')
        check('O14 component stock: 10 free covers all 3 assemblies (SCN-005)', 'All components in stock — 3 can be assembled' in c1, c1)
        pg.click('button:has-text("Add component")'); pg.fill('[aria-label="Component 2 code"]', 'NEW-COMP-1')
        pg.click('button:has-text("Check component stock")'); pg.wait_for_selector('#asm-check:has-text("Not in Product master")')
        c2 = pg.inner_text('#asm-check')
        check('O15 a component with no stock: none can be assembled yet (SCN-006 partial availability shown per component)', 'cover none of the 3' in c2 and 'Not in Product master yet' in c2, c2)
        pg.check('[aria-label="Express order"]'); pg.fill('[aria-label="Acceptance criteria"]', 'Leak test every assembly')
        pg.click('button:has-text("Accept and create order")'); t = toast('ORD-00002')
        check('O16 assembly accepted: order created', 'ORD-00002 created' in t, t)

        # ── Acceptance: outsourced ──
        pg.click('#sec-new tr:has-text("NEW-OUT-7") >> button:text-is("Accept")'); pg.wait_for_selector('text=Free in FG stock')
        pg.click('[role=dialog] [role=radio]:has-text("Outsourced")'); pg.click('button:has-text("Accept and create order")')
        m1 = alert(); m1ok = m1 == 'Select a vendor.' and pg.locator('.fg.bad select[aria-label=Vendor]').count() == 1
        pg.select_option('[aria-label=Vendor]', 'SUP-001'); pg.click('button:has-text("Accept and create order")'); m2 = alert()
        pg.fill('[aria-label="Expected return date"]', '2027-01-05'); pg.click('button:has-text("Accept and create order")'); m3 = alert()
        check('O17 outsourced checks one at a time, original words (vendor, return date, who supplies RM)',
              m1ok and m2 == 'Enter expected return date.' and m3 == 'Select whether Suru or the vendor supplies the raw material.', [m1, m2, m3])
        pg.click('[role=dialog] [role=radio]:has-text("Suru supplies RM")'); pg.click('button:has-text("Accept and create order")'); t = toast('ORD-00003')
        pg.wait_for_selector('#sec-accepted tr:has-text("NEW-OUT-7")')
        check('O18 outsourced accepted (SCN-004); all PO-TEST-13 lines now in Accepted', pg.locator('#sec-new tr[data-line]:has-text("PO-TEST-13")').count() == 0, t)

        # ── Stale: someone else changes the line while the dialog is open ──
        pg.click('#sec-new tr:has-text("DEMO-PRD-002") >> button:text-is("Discuss")'); pg.fill('[aria-label=Reason]', 'Drawing revision unclear')
        call('POST', '/po-lines/POI-0002/discuss', {'note': 'Price to confirm', 'version': 1})
        pg.click('button:has-text("Mark for discussion")'); s = alert()
        check('O19 a line changed by someone else meanwhile: save refused, told to reload (409)', 'Someone else changed this PO line' in s and 'Reload' in s, s)
        pg.click('[role=dialog] button:text-is("Cancel")')
        pg.reload(); pg.wait_for_selector('#inbox-table >> text=Price to confirm')
        check('O20 after reload the other user\'s change shows (Discussing)', state('DEMO-PRD-002') == 'Discussing')
        tiles = pg.eval_on_selector_all('.tile .tv', 'n=>n.map(x=>x.textContent)')
        check('O21 tiles: 3 POs, 2 pending (re-received copy), 3 accepted, 1 discussing', tiles == ['3', '2', '3', '1'], tiles)
        pg.screenshot(path='/tmp/shot_sale_orders.png', full_page=True)
        pg.set_viewport_size({'width': 390, 'height': 844}); pg.wait_for_timeout(300)
        wide = pg.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1')
        check('O22 phone width: the page itself does not scroll sideways (tables scroll in their panels)', not wide)
        pg.set_viewport_size({'width': 1440, 'height': 900})

        # ── Who may open it ──
        pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")')
        login('Production Staff', 'ST-003', '3333')
        pg.goto('http://localhost:4173/sale-orders/PO-0001'); pg.wait_for_selector('.content-wrap')
        check('O23 production staff cannot open a PO detail page', 'Not available' in pg.inner_text('.content-wrap'))
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
envnoise = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]  # font/icon CDNs blocked on the test machine only
errors = [e for e in errors if e not in envnoise]
expected = [e for e in errors if 'status of 409' in e]
check('ZERO console errors besides the 2 refusals the test causes on purpose (duplicate PO number, stale save)', len(expected) == 2 and len(errors) == 2, errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
