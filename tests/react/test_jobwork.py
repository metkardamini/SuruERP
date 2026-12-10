"""React app slice 13 (10 Dec): Job work procurement — rate, job work PO (printable), send, acknowledge, challan, vendor invoice; RM PO and GRN print. Real React build + real Node API on the in-memory database.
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
        def logout():
            pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")')
        login('Admin / Office', 'ST-001', '1111')
        pg.goto('http://localhost:4173/sale-orders'); pg.wait_for_selector('#inbox-table >> text=DEMO-PRD-002')
        pg.click('tr:has-text("DEMO-PRD-002") >> button:text-is("Accept")'); pg.wait_for_selector('text=Free in FG stock')
        pg.select_option('[aria-label="Add stage"]', 'STG-002'); pg.click('[role=dialog] button:text-is("Add")')
        pg.select_option('[aria-label="Add stage"]', 'STG-003'); pg.click('[role=dialog] button:text-is("Add")')
        pg.select_option('[aria-label="CNC machining type"]', 'outsourced'); pg.select_option('[aria-label="CNC machining vendor"]', 'SUP-001')
        pg.click('button:has-text("Accept and create order")'); toast('ORD-00001')
        logout(); login('Admin / Office', 'ST-004', '4444')
        pg.goto('http://localhost:4173/procurement'); pg.click('.ord-pill:text-is("Job work")'); pg.wait_for_selector('#jw-table >> text=ORD-00001')
        row = lambda: pg.eval_on_selector('#jw-table tr:has-text("ORD-00001")', 'e=>e.textContent')
        check('J1 outsourced stage appears for Purchase as a job, rate pending', 'Rate pending' in row() and 'CNC machining' in row(), row())
        pg.click('#jw-table tr:has-text("ORD-00001") >> button:has-text("Set rate")'); pg.fill('[aria-label="JW rate"]', '25'); pg.click('[role=dialog] button:has-text("Save rate")'); toast('Rate saved')
        pg.wait_for_selector('#jw-table tr:has-text("ORD-00001") >> text=PO ready')
        with ctx.expect_page() as pi: pg.click('#jw-table tr:has-text("ORD-00001") >> button:has-text("Generate PO")')
        doc = pi.value; doc.wait_for_selector('text=JOB WORK ORDER'); body = doc.inner_text('body')
        check('J2 job work PO opens as a printable document with number, vendor, rate and total', 'JWPO-001' in body and 'Demo Supplier 1' in body and '₹25.00' in body, body[:300])
        doc.screenshot(path='/tmp/shot_jwpo.png'); doc.close()
        pg.click('#jw-table tr:has-text("ORD-00001") >> button:has-text("Send to vendor")'); pg.fill('[aria-label="JW send to"]', 'jobs@vendor.in'); pg.click('button:has-text("Mark as sent")'); toast('marked as sent')
        pg.wait_for_selector('#jw-table tr:has-text("ORD-00001") >> text=awaiting acknowledgement')
        pg.click('#jw-table tr:has-text("ORD-00001") >> button:text-is("Acknowledged")'); toast('acknowledged')
        with ctx.expect_page() as pi: pg.click('#jw-table tr:has-text("ORD-00001") >> button:has-text("Make challan")')
        doc = pi.value; doc.wait_for_selector('text=DELIVERY CHALLAN'); check('J3 delivery challan numbered and linked to the PO', 'JWC-001' in doc.inner_text('body') and 'JWPO-001' in doc.inner_text('body')); doc.close()
        pg.click('#jw-table tr:has-text("ORD-00001") >> button:has-text("Record invoice")'); pg.fill('[aria-label="JW invoice no"]', 'VI-88'); pg.fill('[aria-label="JW invoice amount"]', '999')
        check('J4 invoice amount different from the PO value is flagged', pg.is_visible('text=differs from the PO value'))
        pg.click('button:has-text("Save invoice")'); toast('VI-88')
        check('J5 row shows PO, challan and invoice', all(x in row() for x in ['JWPO-001', 'challan JWC-001', 'invoice VI-88']), row())
        pg.click('.ord-pill:text-is("Raw material")'); pg.wait_for_selector('#rmo-table')
        pg.screenshot(path='/tmp/shot_jw.png')
        logout(); login('Staff', 'ST-003', '3333')
        r = pg.evaluate("async()=>{const t=JSON.parse(localStorage.getItem('suru_erp_auth')).access_token;return (await fetch('http://localhost:8787/api/job-work',{headers:{Authorization:'Bearer '+t}})).status}")
        check('J6 production staff cannot see job work (vendor rates)', r == 403, r)
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
env = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]
errors = [e for e in errors if e not in env]
expected = [e for e in errors if 'status of 400' in e or 'status of 409' in e]
check('ZERO console errors (besides the 1 refusal (staff 403) the test causes on purpose)', len(errors) <= 1, errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
