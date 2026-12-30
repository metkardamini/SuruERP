"""React app slice 1 (9 Dec): login, menu by role, Customers. Real React build + real Node API;
the database is the API's in-memory test stand-in and Supabase sign-in is answered by the test.
Usage: python3 tests/react/test_shell_customers.py"""
import base64, json, os, subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
results = []
def check(n, cond, detail=''):
    results.append((n, bool(cond))); print(('PASS ' if cond else 'FAIL ') + n + (' — ' + str(detail) if detail else ''))
def jwt(sub):
    b = lambda o: base64.urlsafe_b64encode(json.dumps(o).encode()).decode().rstrip('=')
    return b({'alg': 'HS256', 'typ': 'JWT'}) + '.' + b({'sub': sub, 'role': 'authenticated', 'exp': int(time.time()) + 3600, 'aud': 'authenticated'}) + '.sig'
PINS = {'st-001': '1111', 'st-003': '3333'}

subprocess.run(['pkill', '-f', 'serve-fake'], check=False); subprocess.run(['pkill', '-f', 'vite preview'], check=False); time.sleep(1)  # leftovers from an earlier run
env = dict(os.environ, ALLOWED_ORIGINS='http://localhost:4173', PORT='8787')
api = subprocess.Popen(['npx', 'tsx', 'test/serve-fake.ts'], cwd=os.path.join(ROOT, 'api'), env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, start_new_session=True)
subprocess.run(['npx', 'vite', 'build'], cwd=os.path.join(ROOT, 'app'), env=dict(os.environ, VITE_API_URL='http://localhost:8787'), check=True, capture_output=True)
web = subprocess.Popen(['npx', 'vite', 'preview', '--port', '4173', '--strictPort'], cwd=os.path.join(ROOT, 'app'), stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, start_new_session=True)
time.sleep(3)
errors = []; pin_to_supabase = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(); ctx = b.new_context()
        def auth(route):
            req = route.request
            if '/auth/v1/token' in req.url:
                pin_to_supabase.append(req.url)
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
        pg.goto('http://localhost:4173/'); pg.wait_for_selector('select[aria-label=User] option:nth-child(2)', state='attached')
        pg.screenshot(path='/tmp/shot_login.png')
        office = pg.eval_on_selector_all('select[aria-label=User] option', 'o=>o.map(x=>x.textContent)')
        pg.click('text=Production Staff'); floor = pg.eval_on_selector_all('select[aria-label=User] option', 'o=>o.map(x=>x.textContent)')
        check('R1 login lists office and shop-floor people separately (inactive hidden)', any('Demo Staff 1' in o for o in office) and not any('Demo Staff 3' in o for o in office) and any('Demo Staff 3' in o for o in floor) and not any('Old Staff' in o for o in office + floor), (office, floor))
        pg.click('text=Admin / Office'); pg.select_option('select[aria-label=User]', 'ST-001'); pg.fill('input[aria-label=PIN]', '9999'); pg.click('button:has-text("Log in")')
        pg.wait_for_selector('[role=alert]'); check('R2 wrong PIN refused with a clear message', 'Wrong PIN' in pg.inner_text('[role=alert]'))
        pg.fill('input[aria-label=PIN]', '1111'); pg.click('button:has-text("Log in")'); pg.wait_for_selector('.sb')
        groups = pg.eval_on_selector_all('.sb-grp-label, .sb-sec', 'n=>n.map(x=>x.textContent)')
        check('R3 Admin signs in and sees every menu group', len(groups) == 8 and 'Admin' in groups, groups)
        pg.screenshot(path='/tmp/shot_home.png')
        pg.click('.sb-grp-h:has-text("Masters")'); pg.click('.nav:has-text("Customer master")'); pg.wait_for_selector('text=Demo Customer 1')
        check('R4 Customers page lists customers from the API', pg.is_visible('text=Demo Customer 1'))
        pg.click('text=Add customer')
        for k, v in {'Customer name': 'KSB Limited', 'GST number': '27AAACK1234', 'Phone': '9822000000', 'PAN number': 'aaack1234a'}.items(): pg.fill(f'[aria-label="{k}"]', v)
        pg.fill('[aria-label="Billing address"]', 'Chinchwad, Pune'); pg.click('button:has-text("Save customer")'); pg.wait_for_selector('.modal [role=alert]')
        check('R5 invalid GST refused, field highlighted', 'GST number' in pg.inner_text('.modal [role=alert]') and pg.is_visible('.fg.bad'))
        pg.fill('[aria-label="GST number"]', '27AAACK1234A1Z5'); pg.fill('[aria-label="Credit limit"]', '5,00,000'); pg.click('button:has-text("Save customer")')
        pg.wait_for_selector('.cus-card:has-text("KSB Limited")')
        pg.screenshot(path='/tmp/shot_customers.png')
        check('R6 valid customer saved with a server ID and shown in the list', pg.is_visible('text=CUS-002'))
        pg.click('.cus-card:has-text("KSB Limited") >> text=Edit'); pg.fill('[aria-label="Customer name"]', 'KSB Limited (Pune)'); pg.click('button:has-text("Save customer")')
        pg.wait_for_selector('.cus-card:has-text("KSB Limited (Pune)")'); check('R7 edit saved', pg.is_visible('text=KSB Limited (Pune)'))
        pg.click('text=Add customer'); pg.fill('[aria-label="Country"]', 'United States')
        check('R7a outside India: GST and PAN hidden, optional Tax ID shown', not pg.is_visible('[aria-label="GST number"]') and pg.is_visible('[aria-label="Tax ID"]'))
        for k, v in {'Customer name': 'SPX Flow US, LLC', 'Phone': '+1 704 752 4400', 'Billing address': '13320 Ballantyne Corporate Place, Charlotte, NC 28277'}.items(): pg.fill(f'[aria-label="{k}"]', v)
        pg.click('button:has-text("Save customer")'); card = pg.wait_for_selector('.cus-card:has-text("SPX Flow US")').inner_text()
        check('R7b foreign customer saved without GST; card shows the country', 'United States' in card and 'No GST' not in card, card)
        pg.reload(); pg.wait_for_selector('.sb'); check('R8 still signed in after refresh', pg.is_visible('text=Demo Staff 1'))
        pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")'); check('R9 log out returns to the login screen', pg.is_visible('button:has-text("Log in")'))
        pg.click('text=Production Staff'); pg.select_option('select[aria-label=User]', 'ST-003'); pg.fill('input[aria-label=PIN]', '3333'); pg.click('button:has-text("Log in")'); pg.wait_for_selector('.sb')
        items = pg.eval_on_selector_all('.nav', 'n=>n.map(x=>x.textContent.replace("soon","").trim())')
        check('R10 production staff see only Home and production menus', items == ['Home', 'Production dashboard', 'Production queue'], items)
        pg.goto('http://localhost:4173/customers'); pg.wait_for_selector('.content-wrap')
        check('R11 typing a blocked page address shows "not available"', 'Not available' in pg.inner_text('.content-wrap'))
        # 17 Dec: five wrong PINs lock the login (last, because it locks ST-003 in the stand-in database)
        pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")')
        pg.click('text=Production Staff'); pg.select_option('select[aria-label=User]', 'ST-003'); msgs = []
        for n in range(5):
            pg.fill('input[aria-label=PIN]', '9999')
            with pg.expect_response('**/api/public/login'): pg.click('button:has-text("Log in")')
            pg.wait_for_selector('[role=alert]'); msgs.append(pg.inner_text('[role=alert]'))
        check('R12 the last two tries are announced, then the login locks with a clear message', '2 tries left' in msgs[2] and '1 try left' in msgs[3] and 'locked for 15 minutes' in msgs[4], msgs)
        pg.screenshot(path='/tmp/shot_locked.png')
        pg.fill('input[aria-label=PIN]', '3333')
        with pg.expect_response('**/api/public/login') as r: pg.click('button:has-text("Log in")')
        check('R13 while locked even the right PIN is refused', r.value.status == 429)
        check('R14 the browser never sends a PIN or password to Supabase', not pin_to_supabase, pin_to_supabase)
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
# The browser logs every refused request (the wrong PIN and the bad GST above are refused on purpose).
env = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]  # font/icon CDNs blocked on the test machine only
errors = [e for e in errors if e not in env]
seen = [sum(f'status of {c}' in e for e in errors) for c in (400, 401, 429)]
check('ZERO console errors (besides the refusals the test causes on purpose: 1 bad GST, 5 wrong PINs, 2 locked)', seen == [1, 5, 2] and len(errors) == 8, errors[:5])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
