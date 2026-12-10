"""React app slice 2 (9 Dec): Admin masters — hub, Staff Master, Vendors, Operation Master, Organization
Profile, Roles & Permissions. Real React build + real Node API on the in-memory database.
Usage: python3 tests/react/test_admin.py"""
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
            return pg.wait_for_selector(f'.toast.show:has-text("{expect}")' if expect else '.toast.show').inner_text()
        def login(group, sid, pin):
            pg.goto('http://localhost:4173/'); pg.wait_for_selector('select[aria-label=User] option:nth-child(2)', state='attached')
            pg.click(f'text={group}'); pg.select_option('select[aria-label=User]', sid); pg.fill('input[aria-label=PIN]', pin); pg.click('button:has-text("Log in")'); pg.wait_for_selector('.sb')
        login('Admin / Office', 'ST-001', '1111')
        pg.click('.sb-grp-h:has-text("Admin")'); pg.click('.nav:has-text("Admin")'); pg.wait_for_selector('text=Staff Master')
        tiles = pg.eval_on_selector_all('.content-wrap .panel', 'n=>n.map(x=>x.innerText.replace(/\\s+/g," ").trim())')
        check('A1 Admin hub shows the tiles with live counts', any('Staff Master 4 staff members' in t for t in tiles) and any('Vendor management 1 vendors' in t for t in tiles), tiles)
        pg.screenshot(path='/tmp/shot_adminhub.png')

        pg.click('[aria-label="Staff Master"]'); pg.wait_for_selector('.tbl >> text=ST-003')
        pg.click('text=Add staff'); pg.fill('[aria-label="Full name"]', 'Ravi Patil'); pg.fill('[aria-label=PIN]', '12'); pg.click('.modal button:has-text("Add staff")')
        check('A2 short PIN refused before saving', 'PIN must be 4 digits' in pg.inner_text('.modal [role=alert]'))
        pg.check('.modal label:has-text("Cutting") input'); pg.fill('[aria-label=PIN]', '5555'); pg.click('.modal button:has-text("Add staff")')
        t = toast(); pg.wait_for_selector('.tbl >> text=Ravi Patil')
        check('A3 new staff saved with a server ID and their stage', 'added as ST-010' in t and pg.is_visible('.tbl tr:has-text("Ravi Patil") >> text=Cutting'), t)
        pg.click('.tbl tr:has-text("Demo Staff 3") >> text=Deactivate'); t = toast('can no longer log in')
        pg.wait_for_selector('.tbl tr:has-text("Demo Staff 3") >> button:text-is("Activate")')
        check('A4 deactivate staff', 'can no longer log in' in t, t)
        check('A5 Admin cannot deactivate themselves (no button on own row)', pg.locator('.tbl tr:has-text("Demo Staff 1") >> text=Deactivate').count() == 0)
        pg.click('.tbl tr:has-text("Demo Staff 4") >> text=Reset PIN'); pg.fill('[aria-label="New PIN"]', '4321'); pg.click('.modal button:has-text("Set PIN")')
        check('A6 reset PIN', 'PIN updated for Demo Staff 4' in toast('PIN updated'))
        pg.screenshot(path='/tmp/shot_staff.png')

        pg.goto('http://localhost:4173/vendors'); pg.wait_for_selector('.cus-card:has-text("Demo Supplier 1")')
        pg.click('text=Add new vendor')
        for k, v in {'Vendor name': 'Bharat Forge', 'Code': 'BF-01', 'Phone': '9822011111', 'GST': '27AAACB1234A1Z5', 'City': 'Pune', 'IFSC': 'BAD1'}.items(): pg.fill(f'.modal [aria-label="{k}"]', v)
        pg.click('button:has-text("Save vendor")'); pg.wait_for_selector('.modal [role=alert]')
        check('A7 bad IFSC refused, field highlighted', 'IFSC' in pg.inner_text('.modal [role=alert]') and pg.is_visible('.fg.bad'))
        pg.fill('.modal [aria-label="IFSC"]', 'HDFC0001234'); pg.click('button:has-text("Save vendor")'); t = toast()
        pg.wait_for_selector('.cus-card:has-text("Bharat Forge")')
        check('A8 vendor saved with a server ID', 'SUP-002' in t, t)
        pg.click('.cus-card:has-text("Bharat Forge") >> text=Edit')
        check('A9 edit form shows saved bank details', pg.input_value('.modal [aria-label="IFSC"]') == 'HDFC0001234')
        pg.fill('.modal [aria-label="Lead time (days)"]', '12'); pg.click('button:has-text("Save vendor")'); toast()
        pg.click('.cus-card:has-text("Bharat Forge") >> text=Deactivate'); toast(); pg.wait_for_selector('.cus-card:has-text("Bharat Forge") >> button:text-is("Activate")')
        tiles = pg.eval_on_selector_all('.tile .tv', 'n=>n.map(x=>x.textContent)')
        check('A10 deactivate vendor; counts update (2 total, 1 active, 1 inactive)', tiles == ['2', '1', '1'], tiles)
        pg.screenshot(path='/tmp/shot_vendors.png')

        pg.click('.nav:has-text("Operation Master")'); pg.wait_for_selector('.stage-row:has-text("CNC machining")')
        pg.click('text=Add stage'); pg.fill('[aria-label="Stage name"]', 'Heat treatment'); pg.select_option('[aria-label=Category]', 'outsource'); pg.click('.modal button:has-text("Save")')
        toast(); pg.wait_for_selector('.stage-row:has-text("Heat treatment")')
        names = pg.eval_on_selector_all('.stage-row span:nth-child(3)', 'n=>n.map(x=>x.textContent)')
        check('A11 new stage added at the end', names[-1] == 'Heat treatment', names)
        pg.click('text=Add stage'); pg.fill('[aria-label="Stage name"]', 'cutting'); pg.click('.modal button:has-text("Save")'); pg.wait_for_selector('.modal [role=alert]')
        check('A12 duplicate stage name refused', 'already exists' in pg.inner_text('.modal [role=alert]')); pg.click('.modal .xb')
        pg.click('[aria-label="Move Heat treatment up"]'); pg.wait_for_timeout(400); pg.reload(); pg.wait_for_selector('.stage-row:has-text("Heat treatment")')
        names = pg.eval_on_selector_all('.stage-row span:nth-child(3)', 'n=>n.map(x=>x.textContent)')
        check('A13 move up is saved (survives a refresh)', names.index('Heat treatment') == len(names) - 2, names)
        pg.click('[aria-label="Delete CNC machining"]'); t = toast()
        check('A14 a stage used by orders cannot be deleted', 'Rename it instead' in t, t)
        pg.click('[aria-label="Delete Heat treatment"]'); toast(); pg.wait_for_timeout(300)
        check('A15 unused stage deleted', pg.locator('.stage-row:has-text("Heat treatment")').count() == 0)
        pg.screenshot(path='/tmp/shot_operations.png')

        pg.click('.nav:has-text("Organization Profile")'); pg.wait_for_selector('[aria-label="Company name"]')
        before = pg.eval_on_selector('.sb-lm', 'e=>getComputedStyle(e).backgroundColor')
        pg.fill('[aria-label="GST number"]', '27BAD'); pg.click('button:has-text("Save settings")'); pg.wait_for_selector('[role=alert]')
        check('A16 bad GST refused', 'GST' in pg.inner_text('[role=alert]'))
        pg.fill('[aria-label="GST number"]', '27AAACS1234A1Z5'); pg.fill('[aria-label="Tagline"]', 'Precision Engineering'); pg.fill('[aria-label="Brand color"]', '#0C9488')
        pg.click('button:has-text("Save settings")'); toast(); pg.wait_for_timeout(500)
        after = pg.eval_on_selector('.sb-lm', 'e=>getComputedStyle(e).backgroundColor')
        check('A17 saving the brand colour re-colours the app and the sidebar tagline updates', before != after and after == 'rgb(12, 148, 136)' and 'Precision Engineering' in pg.inner_text('.sb-logo'), (before, after))
        pg.screenshot(path='/tmp/shot_org.png')

        pg.click('.nav:has-text("Roles & Permissions")'); pg.wait_for_selector('[aria-label="Production — QC Dashboard & Rework"]')
        check('A18 Admin row is locked on', pg.is_disabled('[aria-label="Admin — Sale Orders"]') and pg.is_checked('[aria-label="Admin — Sale Orders"]'))
        pg.check('[aria-label="Production — QC Dashboard & Rework"]'); pg.click('button:has-text("Save Changes")')
        check('A19 permissions saved', pg.wait_for_selector('.toast.show:has-text("next login")', timeout=5000) is not None)
        pg.screenshot(path='/tmp/shot_roles.png')
        pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")')
        login('Production Staff', 'ST-010', '5555')
        items = pg.eval_on_selector_all('.nav', 'n=>n.map(x=>x.textContent.replace("soon","").trim())')
        check('A20 the new production staff member signs in and now sees QC Dashboard', 'QC Dashboard' in items and 'Admin' not in items, items)
        pg.goto('http://localhost:4173/staff'); pg.wait_for_selector('.content-wrap')
        check('A21 Staff Master address is blocked for production staff', 'Not available' in pg.inner_text('.content-wrap'))
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
env = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]  # font/icon CDNs blocked on the test machine only
errors = [e for e in errors if e not in env]
expected = [e for e in errors if 'status of 400' in e or 'status of 409' in e]
check('ZERO console errors (besides the 4 refusals the test causes on purpose)', len(expected) == 4 and len(errors) == 4, errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
