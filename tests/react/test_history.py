"""React app slice 10 (10 Dec): History — Sale Order History (POs, deliveries, completed, cancelled/discarded), Inspection History, Failure Insights. Real React build + real Node API on the in-memory database.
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
        pg.goto('http://localhost:4173/history'); pg.wait_for_selector('#ap-table >> text=4500001')
        check('H1 PO listed with 2 pending lines', '2 pending' in pg.eval_on_selector('#ap-table tr:has-text("4500001")', 'e=>e.textContent'))
        # discard line 2, fulfil line 1 from FG stock, release, ship
        pg.goto('http://localhost:4173/sale-orders'); pg.wait_for_selector('#inbox-table >> text=DEMO-PRD-002')
        pg.click('tr:has-text("DEMO-PRD-002") >> button:text-is("Discard")'); pg.fill('[aria-label=Reason]', 'Customer revised'); pg.click('[role=dialog] .btn.danger, [role=dialog] button.primary'); toast('iscard')
        pg.click('tr:has-text("DEMO-PRD-001") >> button:text-is("Accept")'); pg.wait_for_selector('text=Free in FG stock'); pg.click('button:has-text("Confirm — fulfil from FG stock")'); toast('ORD-00001')
        pg.goto('http://localhost:4173/qc'); pg.wait_for_selector('#qc-table >> text=FG from stock')
        pg.click('#qc-table tr:has-text("FG from stock") >> button:has-text("Inspect")')
        pg.fill('[role=dialog] [aria-label="Failed qty"]', '2'); pg.fill('[role=dialog] [aria-label="Passed qty"]', '18')
        pg.fill('[role=dialog] [aria-label="Failure reason"]', 'Dent on face'); pg.click('button:has-text("Save result")'); toast('')
        pg.goto('http://localhost:4173/dispatch'); pg.wait_for_selector('#ready-table tr:has-text("ORD-00001") >> text=18 Nos')
        pg.fill('[aria-label="Ship ORD-00001"]', '18'); pg.click('button:has-text("Create shipment")'); pg.fill('[aria-label="Invoice no"]', 'INV-77'); pg.click('button:has-text("Create draft")'); toast('Draft shipment')
        pg.click('#dispatch-table tr:has-text("DSP-0001") >> button:has-text("Open")')
        open('/tmp/INV-77.pdf','wb').write(b'%PDF-1.4 invoice'); pg.set_input_files('[role=dialog] input[aria-label="Upload invoice, challan, test certificates"]', '/tmp/INV-77.pdf'); pg.wait_for_selector('[role=dialog] .file-row:has-text("INV-77.pdf")')
        pg.click('button:has-text("Save details")'); toast('saved'); pg.wait_for_timeout(400)
        pg.click('[role=dialog] .xb'); pg.click('#dispatch-table tr:has-text("DSP-0001") >> button:has-text("Open")'); pg.click('button:has-text("Confirm dispatch")'); toast('dispatched')
        pg.goto('http://localhost:4173/history'); pg.wait_for_selector('#ap-table >> text=4500001')
        row = pg.eval_on_selector('#ap-table tr:has-text("4500001")', 'e=>e.textContent')
        check('H2 PO shows part dispatched (2 scrapped) + discarded', '1 part dispatched' in row and '1 discarded' in row, row)
        pg.wait_for_selector('[data-month] >> text=1 shipment')
        check('H3 delivery listed in the current month (open)', 'INV-77' in pg.eval_on_selector('[data-month]', 'e=>e.textContent'))
        check('H4 discarded line with reason', 'Customer revised' in pg.eval_on_selector('#cancelled-table', 'e=>e.textContent'))
        pg.screenshot(path='/tmp/shot_sohistory.png', full_page=True)
        pg.goto('http://localhost:4173/inspection-history'); pg.wait_for_selector('#insp-history >> text=DEMO-PRD-001')
        row = pg.eval_on_selector('#insp-history tbody tr', 'e=>e.textContent')
        check('H5 inspection history: part, customer, split result, reason', all(x in row for x in ['Demo Customer 1', '18 ok / 2 failed', 'Dent on face']), row)
        pg.click('.vt:text-is("Passed)") ') if False else pg.click('.vt:text-is("Passed")')
        check('H6 Passed filter hides the part-failed inspection', 'No inspections match' in pg.eval_on_selector('#insp-history', 'e=>e.textContent'))
        pg.goto('http://localhost:4173/failure-insights'); pg.wait_for_selector('[data-month] >> text=1 failure')
        body = pg.eval_on_selector('[data-month]', 'e=>e.textContent')
        check('H7 failure insights: month, reason share, detail row', 'Dent on face' in body and '2 pcs (100%)' in body, body[:200])
        pg.screenshot(path='/tmp/shot_failures.png')
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
env = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]
errors = [e for e in errors if e not in env]
expected = [e for e in errors if 'status of 400' in e or 'status of 409' in e]
check('ZERO console errors (besides the 0 refusals the test causes on purpose)', len(errors) == 0, errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
