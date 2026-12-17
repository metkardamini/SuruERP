"""15 Dec decisions in the browser: Production queue shows orders waiting on raw material and orders without a BOM with Start greyed out
and the reason; a planner starts a stage without naming an operator (optional). Usage: python3 tests/react/test_decisions_15dec.py"""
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
env = dict(os.environ, ALLOWED_ORIGINS='http://localhost:4173', PORT='8787', FAKE_QUEUE_BLOCKS='1')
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
            try: return pg.wait_for_selector(f'.toast.show:has-text("{expect}")' if expect else '.toast.show').inner_text()
            except Exception: pg.screenshot(path='/tmp/shot_fail.png'); raise
        def login(group, sid, pin):
            pg.goto('http://localhost:4173/'); pg.wait_for_selector('select[aria-label=User] option:nth-child(2)', state='attached')
            pg.click(f'text={group}'); pg.select_option('select[aria-label=User]', sid); pg.fill('input[aria-label=PIN]', pin); pg.click('button:has-text("Log in")'); pg.wait_for_selector('.sb')
        def watch(page):
            page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
            page.on('pageerror', lambda e: errors.append('PAGEERR ' + str(e)))
        def logout():
            pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")')
        def queue_ids():
            return pg.eval_on_selector_all('#prodq-table tbody tr a.mono', 'n=>n.map(x=>x.textContent)')
        login('Admin / Office', 'ST-001', '1111')
        pg.goto('http://localhost:4173/production-queue'); pg.wait_for_selector('#prodq-table >> text=ORD-00003')
        ids = queue_ids()
        check('D1 queue lists the order waiting on RM and the order without a BOM', set(ids) == {'ORD-00001', 'ORD-00002', 'ORD-00003'}, ids)
        r3 = pg.locator('#prodq-table tbody tr', has_text='ORD-00003').first
        check('D2 waiting on RM: Start greyed out with the reason', r3.locator('button:has-text("Start")').is_disabled() and 'Waiting for raw material — Procurement must confirm the RM first.' in r3.inner_text(), r3.inner_text())
        r1 = pg.locator('#prodq-table tbody tr', has_text='ORD-00001').first
        check('D3 no BOM: Start greyed out, reason names the Product Code, link to Product data', r1.locator('button:has-text("Start")').is_disabled()
              and 'No bill of material for DEMO-PRD-002 — PPC must add the BOM before production can start.' in r1.inner_text() and r1.locator('text=Open Product data').count() == 1, r1.inner_text())
        r2 = pg.locator('#prodq-table tbody tr', has_text='ORD-00002').first
        check('D4 the started order can go on: Start enabled', not r2.locator('button:has-text("Start")').is_disabled())
        r2.locator('button:has-text("Start")').click(); pg.wait_for_selector('[aria-label="Start stage"]')
        check('D5 operator marked optional, defaults to "Not specified"', '(optional)' in pg.inner_text('[aria-label="Start stage"]') and pg.input_value('[aria-label=Operator]') == '')
        pg.click('[aria-label="Start stage"] button:has-text("Start")'); t = toast('started')
        check('D6 planner starts the stage with no operator named', 'Cutting started for ORD-00002' in t, t)
        r1.locator('text=Open Product data').click(); pg.wait_for_url('**/products')
        check('D7 the link opens Product data', '/products' in pg.url)
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
errors = [e for e in errors if not ('ERR_TUNNEL' in e or 'ERR_FAILED' in e)]  # font/icon CDNs blocked on the test machine only
check('ZERO console errors', len(errors) == 0, errors[:8])
print(f"RESULT: {sum(1 for _, ok in results if ok)}/{len(results)} passed")
sys.exit(0 if all(ok for _, ok in results) else 1)
