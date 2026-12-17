"""React app slice 4 (10 Dec): Sale Orders — PO inbox, add PO, accept (FG / in-house / outsourced), discuss, discard, restore. Real React build + real Node API on the in-memory database.
Usage: python3 tests/react/test_sales.py"""
import base64, json, os, subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
results = []
def check(n, cond, detail=''):
    results.append((n, bool(cond))); print(('PASS ' if cond else 'FAIL ') + n + (' — ' + str(detail) if detail else ''))
def jwt(sub):
    b = lambda o: base64.urlsafe_b64encode(json.dumps(o).encode()).decode().rstrip('=')
    return b({'alg': 'HS256', 'typ': 'JWT'}) + '.' + b({'sub': sub, 'role': 'authenticated', 'exp': int(time.time()) + 3600, 'aud': 'authenticated'}) + '.sig'
PINS = {'st-001': '1111', 'st-003': '3333', 'st-004': '4444', 'st-010': '5555'}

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
        pg.click('.nav:has-text("Sale Order Management")'); pg.wait_for_selector('#inbox-table >> text=4500001')
        tiles = pg.eval_on_selector_all('.tile .tv', 'n=>n.map(x=>x.textContent)')
        check('S1 inbox: 1 PO, 2 pending lines grouped under it', tiles == ['1', '2', '0', '0'] and pg.locator('#inbox-table tr[data-line]').count() == 2, tiles)

        pg.click('text=Add manually'); pg.select_option('[aria-label=Customer]', 'CUS-001'); pg.fill('[aria-label="PO number"]', '4500777')
        pg.fill('[aria-label="Due date"]', '2027-01-10'); pg.fill('[aria-label="PO date"]', '2027-02-01')
        pg.fill('[aria-label="Line 1 item code"]', 'DEMO-PRD-002'); pg.fill('[aria-label="Line 1 qty"]', '12')
        check('S2 known Product Code fills the description', pg.input_value('[aria-label="Line 1 description"]') == 'Demo Product 2')
        pg.click('button:has-text("Add to PO inbox")'); pg.wait_for_selector('[role=dialog] [role=alert]')
        check('S3 due date before PO date refused', 'Due date' in pg.inner_text('[role=dialog] [role=alert]'))
        pg.fill('[aria-label="PO date"]', '2026-12-10'); pg.click('text=Add line item'); pg.fill('[aria-label="Line 2 item code"]', 'NEW-CODE-9'); pg.fill('[aria-label="Line 2 qty"]', '4'); pg.fill('[aria-label="Line 2 price"]', '250')
        pg.click('button:has-text("Add to PO inbox")'); t = toast('4500777')
        check('S4 PO added with 2 lines', 'with 2 lines' in t, t)
        pg.wait_for_selector('#inbox-table >> text=4500777')

        pg.click('tr:has-text("DEMO-PRD-001") >> button:text-is("Accept")'); pg.wait_for_selector('text=Free in FG stock')
        txt = pg.inner_text('[role=dialog]')
        check('S5 accept window shows FG free (30) and nothing to manufacture for 20', 'nothing to manufacture' in txt and '30' in txt, txt[:300])
        pg.check('[aria-label="Manufacture instead of using FG"]'); pg.click('button:has-text("Accept and create order")'); pg.wait_for_selector('[role=dialog] [role=alert]')
        check('S6 manufacturing while FG is free needs a reason', 'reason' in pg.inner_text('[role=dialog] [role=alert]'))
        pg.uncheck('[aria-label="Manufacture instead of using FG"]'); pg.click('button:has-text("Confirm — fulfil from FG stock")'); t = toast('accepted')
        check('S7 accepted from FG: order created, ready for dispatch', 'ORD-00001' in t and 'ready for dispatch' in t, t)
        pg.wait_for_selector('tr:has-text("DEMO-PRD-001") >> text=Ready for dispatch')

        pg.click('tr:has-text("NEW-CODE-9") >> button:text-is("Accept")'); pg.wait_for_selector('text=Free in FG stock')
        check('S8 new Product Code is flagged; no routing → stages become routing V1', 'New Product Code' in pg.inner_text('[role=dialog]') and 'No routing on file' in pg.inner_text('[role=dialog]'))
        pg.click('button:has-text("Accept and create order")'); pg.wait_for_selector('[role=dialog] [role=alert]')
        check('S9 in-house without stages refused', 'stage' in pg.inner_text('[role=dialog] [role=alert]'))
        pg.select_option('[aria-label="Add stage"]', 'STG-002'); pg.click('[role=dialog] button:text-is("Add")')
        pg.select_option('[aria-label="Add stage"]', 'STG-003'); pg.click('[role=dialog] button:text-is("Add")')
        pg.select_option('[aria-label="CNC machining type"]', 'outsourced'); pg.click('button:has-text("Accept and create order")'); pg.wait_for_selector('[role=dialog] [role=alert]')
        check('S10 outsourced stage needs a vendor', 'vendor' in pg.inner_text('[role=dialog] [role=alert]'))
        pg.select_option('[aria-label="CNC machining vendor"]', 'SUP-001'); pg.check('[aria-label="Express order"]')
        pg.screenshot(path='/tmp/shot_accept.png')
        pg.click('button:has-text("Accept and create order")'); t = toast('ORD-00002')
        check('S11 accepted in-house with an outsourced stage', 'ORD-00002 created' in t, t)

        pg.click('tr:has-text("DEMO-PRD-002"):has-text("4500777") >> button:text-is("Discuss")'); pg.click('button:has-text("Mark for discussion")')
        check('S12 discussion needs a note', 'discussed' in pg.wait_for_selector('[role=dialog] [role=alert]').inner_text())
        pg.fill('[aria-label=Reason]', 'Price differs from quotation'); pg.click('button:has-text("Mark for discussion")'); toast('discussion')
        pg.wait_for_selector('text=Price differs from quotation')
        tiles = pg.eval_on_selector_all('.tile .tv', 'n=>n.map(x=>x.textContent)')
        check('S13 tiles: 2 POs, 1 pending, 2 accepted, 1 discussing', tiles == ['2', '1', '2', '1'], tiles)
        pg.click('[aria-label="Discussing tile"]')
        check('S14 tile filters the list', pg.locator('#inbox-table tr[data-line]').count() == 1 and 'Showing only: Discussing' in pg.inner_text('.content-wrap'))
        pg.click('button:has-text("Show all")')
        pg.click('tr:has-text("DEMO-PRD-002"):has-text("4500001") >> button:text-is("Discard")'); pg.fill('[aria-label=Reason]', 'Duplicate line'); pg.click('[role=dialog] button:has-text("Discard line")'); toast('discarded')
        pg.wait_for_timeout(300)
        check('S15 discarded line leaves the inbox', pg.locator('#inbox-table tr[data-line]:has-text("4500001")').count() == 1)
        pg.click('button:has-text("Discarded (1)")'); pg.wait_for_selector('text=Discarded: Duplicate line')
        pg.click('button:has-text("Undo")'); toast('restored')
        pg.click('button:has-text("Back to inbox")'); pg.wait_for_timeout(300)
        check('S16 undo brings it back as Pending', pg.locator('#inbox-table tr[data-line]:has-text("4500001")').count() == 2)
        pg.click('tr:has-text("4500777") >> a:has-text("Add contact")'); pg.fill('[aria-label="Contact name"]', 'Ms Iyer'); pg.click('button:has-text("Save contact")'); toast('Contact saved')
        check('S17 PO contact edited', pg.is_visible('text=Ms Iyer'))
        pg.screenshot(path='/tmp/shot_inbox.png')
        # 13 Dec: the same PO number typed in again is refused (BR-PO-001/003); revised copies come in as uploads (Re-received).
        pg.click('text=Add manually'); pg.select_option('[aria-label=Customer]', 'CUS-001'); pg.fill('[aria-label="PO number"]', '4500777')
        pg.fill('[aria-label="Due date"]', '2027-01-10'); pg.fill('[aria-label="PO date"]', '2026-12-12')
        pg.fill('[aria-label="Line 1 item code"]', 'DEMO-PRD-002'); pg.fill('[aria-label="Line 1 qty"]', '15')
        pg.click('button:has-text("Add to PO inbox")'); a = pg.wait_for_selector('[role=dialog] [role=alert]:has-text("already exists")').inner_text()
        check('S19 the same PO number entered again is refused', 'PO 4500777 already exists for Demo Customer 1' in a, a)
        pg.click('[aria-label="Add PO manually"] .xb')
        pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")')
        login('Production Staff', 'ST-003', '3333')
        pg.goto('http://localhost:4173/sale-orders'); pg.wait_for_selector('.content-wrap')
        check('S18 production staff cannot open Sale Orders', 'Not available' in pg.inner_text('.content-wrap'))
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
env = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]  # font/icon CDNs blocked on the test machine only
errors = [e for e in errors if e not in env]
expected = [e for e in errors if 'status of 400' in e or 'status of 409' in e]
check('ZERO console errors (besides the 2 refusals the test causes on purpose: due date before PO date, duplicate PO number)', len(expected) == 2 and len(errors) == 2, errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
