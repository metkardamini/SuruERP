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

env = dict(os.environ, ALLOWED_ORIGINS='http://localhost:4173', PORT='8787')
api = subprocess.Popen(['npx', 'tsx', 'test/serve-fake.ts'], cwd=os.path.join(ROOT, 'api'), env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
subprocess.run(['npx', 'vite', 'build'], cwd=os.path.join(ROOT, 'app'), env=dict(os.environ, VITE_API_URL='http://localhost:8787'), check=True, capture_output=True)
web = subprocess.Popen(['npx', 'vite', 'preview', '--port', '4173', '--strictPort'], cwd=os.path.join(ROOT, 'app'), stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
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
        pg.goto('http://localhost:4173/'); pg.wait_for_selector('select[aria-label=Name] option:nth-child(2)', state='attached')
        office = pg.eval_on_selector_all('select[aria-label=Name] option', 'o=>o.map(x=>x.textContent)')
        pg.click('text=Shop floor'); floor = pg.eval_on_selector_all('select[aria-label=Name] option', 'o=>o.map(x=>x.textContent)')
        check('R1 login lists office and shop-floor people separately (inactive hidden)', 'Demo Staff 1' in office and 'Demo Staff 3' not in office and 'Demo Staff 3' in floor and 'Old Staff' not in office + floor, (office, floor))
        pg.click('text=Office'); pg.select_option('select[aria-label=Name]', 'ST-001'); pg.fill('input[aria-label=PIN]', '9999'); pg.click('button:has-text("Sign in")')
        pg.wait_for_selector('[role=alert]'); check('R2 wrong PIN refused with a clear message', 'Wrong PIN' in pg.inner_text('[role=alert]'))
        pg.fill('input[aria-label=PIN]', '1111'); pg.click('button:has-text("Sign in")'); pg.wait_for_selector('.sidebar')
        groups = pg.eval_on_selector_all('.nav-title', 'n=>n.map(x=>x.textContent)')
        check('R3 Admin signs in and sees every menu group', len(groups) == 7 and 'Admin' in groups, groups)
        pg.click('.nav-item:has-text("Customers")'); pg.wait_for_selector('text=Demo Customer 1')
        check('R4 Customers page lists customers from the API', pg.is_visible('text=Demo Customer 1'))
        pg.click('text=Add customer')
        for k, v in {'Customer name *': 'KSB Limited', 'GSTIN *': '27AAACK1234', 'Phone *': '9822000000', 'PAN': 'aaack1234a'}.items(): pg.fill(f'[aria-label="{k}"]', v)
        pg.fill('[aria-label="Billing address *"]', 'Chinchwad, Pune'); pg.click('button:has-text("Save")'); pg.wait_for_selector('.modal [role=alert]')
        check('R5 invalid GST refused, field highlighted', 'GST number' in pg.inner_text('.modal [role=alert]') and pg.is_visible('label.bad'))
        pg.fill('[aria-label="GSTIN *"]', '27AAACK1234A1Z5'); pg.fill('[aria-label="Credit limit (₹)"]', '5,00,000'); pg.click('button:has-text("Save")')
        pg.wait_for_selector('td:has-text("KSB Limited")')
        check('R6 valid customer saved with a server ID and shown in the list', pg.is_visible('text=CUS-002'))
        pg.click('tr:has-text("KSB Limited") >> text=Edit'); pg.fill('[aria-label="Customer name *"]', 'KSB Limited (Pune)'); pg.click('button:has-text("Save")')
        pg.wait_for_selector('td:has-text("KSB Limited (Pune)")'); check('R7 edit saved', pg.is_visible('text=KSB Limited (Pune)'))
        pg.reload(); pg.wait_for_selector('.sidebar'); check('R8 still signed in after refresh', pg.is_visible('text=Demo Staff 1'))
        pg.click('text=Sign out'); pg.wait_for_selector('.login-card'); check('R9 sign out returns to the login screen', pg.is_visible('.login-card'))
        pg.click('text=Shop floor'); pg.select_option('select[aria-label=Name]', 'ST-003'); pg.fill('input[aria-label=PIN]', '3333'); pg.click('button:has-text("Sign in")'); pg.wait_for_selector('.sidebar')
        items = pg.eval_on_selector_all('.nav-item', 'n=>n.map(x=>x.textContent.replace("soon",""))')
        check('R10 production staff see only Home and production menus', items == ['Home', 'Production dashboard', 'Production queue'], items)
        pg.goto('http://localhost:4173/customers'); pg.wait_for_selector('h2')
        check('R11 typing a blocked page address shows "not available"', 'Not available' in pg.inner_text('h2'))
        b.close()
finally:
    api.terminate(); web.terminate()
# The browser logs every refused request (the wrong PIN and the bad GST above are refused on purpose).
expected = [e for e in errors if 'status of 400' in e]
check('ZERO console errors (besides the 2 refusals the test causes on purpose)', len(expected) == 2 and len(errors) == 2, errors[:5])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
