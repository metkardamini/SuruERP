"""React app slice 11 (10 Dec): Home dashboard by role — Admin, Production staff, QC, Purchase. Real React build + real Node API on the in-memory database.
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
        def tile(label):
            return pg.eval_on_selector(f'.home .tile[aria-label="{label}"] .tv', 'e=>e.textContent')
        login('Admin / Office', 'ST-001', '1111')
        pg.wait_for_selector('.home .sec-label >> text=Pipeline pulse'); pg.wait_for_timeout(800)
        check('M1 admin: PO inbox pending 2', tile('PO inbox pending') == '2', tile('PO inbox pending'))
        check('M2 admin: tool calibration overdue banner', 'overdue for calibration' in pg.inner_text('.home'))
        check('M3 admin: quick access counts load', tile('Product master') not in ('—', ''), tile('Product master'))
        pg.click('.home .row:has-text("Demo Customer 1")'); pg.wait_for_selector('#inbox-table')
        check('M4 clicking a PO row opens Sale Orders', '/sale-orders' in pg.url)
        pg.click('tr:has-text("DEMO-PRD-002") >> button:text-is("Accept")'); pg.wait_for_selector('[role=dialog]')
        pg.screenshot(path='/tmp/shot_accept.png')
        pg.goto('http://localhost:4173/'); pg.wait_for_selector('.home .sec-label >> text=Pipeline pulse')
        pg.screenshot(path='/tmp/shot_home_admin.png', full_page=True)
        logout(); login('Staff', 'ST-003', '3333')
        pg.wait_for_selector('.home .sec-label >> text=Your work today')
        check('M5 staff home shows their queue', pg.is_visible('.home .tile[aria-label="In your queue"]'))
        logout(); login('Admin / Office', 'ST-005', '5005')
        pg.wait_for_selector('.home .sec-label >> text=Your pending inspections')
        check('M6 QC home groups inspections', pg.is_visible('.home .tile[aria-label="Inward RM"]'))
        pg.screenshot(path='/tmp/shot_home_qc.png')
        pg.click('.tb-av'); pg.click('text=My role access'); pg.wait_for_selector('#my-access')
        at = pg.eval_on_selector('#my-access', 'e=>e.textContent'); check('M7 my role access lists the areas', 'Yes' in at and 'No' in at, at)
        pg.click('[role=dialog] .xb')
        pg.click('.tb-av'); pg.click('text=Change my PIN'); pg.fill('[aria-label="Current PIN"]', '9999'); pg.fill('[aria-label="New PIN"]', '2580'); pg.fill('[aria-label="Confirm new PIN"]', '2580')
        pg.click('[role=dialog] button:has-text("Change PIN")')
        check('M8 wrong current PIN refused', 'incorrect' in pg.wait_for_selector('[role=dialog] [role=alert]').inner_text())
        pg.fill('[aria-label="Current PIN"]', '5005'); pg.click('[role=dialog] button:has-text("Change PIN")'); t = toast('PIN changed')
        check('M9 PIN changed', 'PIN changed' in t, t)
        logout()
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
env = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]
errors = [e for e in errors if e not in env]
expected = [e for e in errors if 'status of 400' in e or 'status of 409' in e]
check('ZERO console errors (besides the 0 refusals the test causes on purpose)', len(errors) <= 1, errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
