"""Admin masters, 11 Dec (migration 018): Purchase keeps vendors and their bank details, vendor code unique,
someone else's save is caught (stale), renaming a stage keeps production staff on it, Roles & Permissions
for Admin only. Real React build + real Node API on the in-memory database.
Usage: python3 tests/react/test_admin_masters.py"""
import base64, json, os, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
results = []
def check(n, cond, detail=''):
    results.append((n, bool(cond))); print(('PASS ' if cond else 'FAIL ') + n + (' — ' + str(detail) if detail else ''))
def jwt(sub):
    b = lambda o: base64.urlsafe_b64encode(json.dumps(o).encode()).decode().rstrip('=')
    return b({'alg': 'HS256', 'typ': 'JWT'}) + '.' + b({'sub': sub, 'role': 'authenticated', 'exp': int(time.time()) + 3600, 'aud': 'authenticated'}) + '.sig'
PINS = {'st-001': '1111', 'st-003': '3333', 'st-004': '4444', 'st-005': '5005'}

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
        def api_put(path, body):  # another person saving at the same time (straight to the API as Admin)
            r = urllib.request.Request('http://localhost:8787/api' + path, data=json.dumps(body).encode(), method='PUT', headers={'Content-Type': 'application/json', 'Authorization': 'Bearer tok-admin'})
            return json.loads(urllib.request.urlopen(r).read())
        def logout():
            pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")')
        def items():
            return pg.eval_on_selector_all('.nav', 'n=>n.map(x=>x.textContent.replace("soon","").trim())')

        # ── Admin adds a vendor (vendor creation is Admin-only, BR-PROC-004) ──
        login('Admin / Office', 'ST-001', '1111')
        pg.click('.sb-grp-h:has-text("Admin")'); pg.click('.nav:has-text("Admin")'); pg.click('[aria-label="Vendor management"]'); pg.wait_for_selector('text=Demo Supplier 1')
        pg.click('text=Add new vendor')
        for k, v in {'Vendor name': 'Mahindra Sanyo', 'Code': ' sup-demo-001 ', 'Phone': '9822033333', 'GST': '27AAACM1234A1Z5', 'Bank': 'SBI', 'Account no.': '3300', 'IFSC': 'SBIN0001234'}.items():
            pg.fill(f'.modal [aria-label="{k}"]', v)
        pg.click('button:has-text("Save vendor")'); pg.wait_for_selector('.modal [role=alert]')
        bad = pg.eval_on_selector_all('.modal .fg.bad label', 'n=>n.map(x=>x.textContent)')
        check('M2 a code already used by another vendor (other case / spaces) is refused; Code highlighted', 'already exists' in pg.inner_text('.modal [role=alert]') and any(l.startswith('Code') for l in bad), bad)
        pg.fill('.modal [aria-label="Code"]', 'MS-01'); pg.fill('.modal [aria-label="Email"]', 'sales@'); pg.click('button:has-text("Save vendor")')
        pg.wait_for_selector('.modal [role=alert]:has-text("valid email")')
        check('M3 bad email refused with the original message', pg.is_visible('.modal .fg.bad [aria-label="Email"]'))
        pg.fill('.modal [aria-label="Email"]', 'sales@msl.in'); pg.click('button:has-text("Save vendor")'); t = toast('Supplier added')
        check('M4 Admin adds a vendor with bank details (server ID)', 'SUP-002' in t, t)
        logout()

        # ── Purchase: edits vendors and their bank details ──
        login('Admin / Office', 'ST-004', '4444')
        it = items()
        check('M1 Purchase finds Vendor management in the menu; no Admin hub, no Roles & Permissions', 'Vendor management' in it and 'Admin' not in it and 'Roles & Permissions' not in it, it)
        pg.click('.sb-grp-h:has-text("Masters")'); pg.click('.nav:has-text("Vendor management")'); pg.wait_for_selector('text=Mahindra Sanyo')
        check('M1b Purchase has no "Add new vendor" button (BR-PROC-004)', not pg.is_visible('text=Add new vendor'))
        pg.click('.cus-card:has-text("Mahindra Sanyo") >> text=Edit')
        check('M5 bank details saved by Admin are shown to Purchase', pg.input_value('.modal [aria-label="Account no."]') == '3300' and pg.input_value('.modal [aria-label="IFSC"]') == 'SBIN0001234')
        api_put('/suppliers/SUP-002', {'name': 'Mahindra Sanyo Steel', 'code': 'MS-01', 'phone': '9822033333', 'gst': '27AAACM1234A1Z5', 'email': 'sales@msl.in', 'bank': 'SBI', 'accountNo': '3300', 'ifsc': 'SBIN0001234', 'version': 1})
        pg.fill('.modal [aria-label="City"]', 'Nashik'); pg.click('button:has-text("Save vendor")'); pg.wait_for_selector('.modal [role=alert]')
        check('M6 someone else saved first: the save is refused with a reload message', 'Someone else changed this vendor' in pg.inner_text('.modal [role=alert]'))
        pg.click('.modal .xb'); pg.wait_for_selector('.cus-card:has-text("Mahindra Sanyo Steel")')
        pg.click('.cus-card:has-text("Mahindra Sanyo Steel") >> text=Edit')
        for k in ('Bank', 'Account no.', 'IFSC'): pg.fill(f'.modal [aria-label="{k}"]', '')
        pg.click('button:has-text("Save vendor")'); toast('Supplier updated')
        pg.click('.cus-card:has-text("Mahindra Sanyo Steel") >> text=Edit')
        check('M7 after reloading, the edit saves; cleared bank details stay cleared', pg.input_value('.modal [aria-label="Bank"]') == '' and pg.input_value('.modal [aria-label="Account no."]') == '')
        pg.click('.modal .xb')
        pg.goto('http://localhost:4173/roles'); pg.wait_for_selector('.content-wrap')
        check('M8 Roles & Permissions address is blocked for Purchase', 'Not available' in pg.inner_text('.content-wrap'))
        logout()

        # ── QC cannot open vendors ──
        login('Admin / Office', 'ST-005', '5005')
        pg.goto('http://localhost:4173/vendors'); pg.wait_for_selector('.content-wrap')
        check('M9 QC cannot open Vendor management', 'Not available' in pg.inner_text('.content-wrap'))
        logout()

        # ── Admin: stage rename, permissions ──
        login('Admin / Office', 'ST-001', '1111')
        pg.click('.sb-grp-h:has-text("Admin")'); pg.click('.nav:has-text("Operation Master")'); pg.wait_for_selector('.stage-row:has-text("Cutting")')
        pg.click('[aria-label="Edit Cutting"]'); pg.fill('[aria-label="Stage name"]', 'Saw cutting'); pg.click('.modal button:has-text("Save")'); toast('Stage updated')
        pg.click('.nav:has-text("Admin")'); pg.click('[aria-label="Staff Master"]'); pg.wait_for_selector('.tbl >> text=ST-003')
        row = pg.inner_text('.tbl tr:has-text("Demo Staff 3")')
        check('M10 renaming Cutting keeps Demo Staff 3 assigned (now "Saw cutting")', 'Saw cutting' in row and 'Cutting' not in row.replace('Saw cutting', ''), row)
        pg.click('.nav:has-text("Operation Master")'); pg.wait_for_selector('.stage-row:has-text("Saw cutting")')
        pg.click('[aria-label="Edit Saw cutting"]')
        api_put('/stages/STG-002', {'name': 'Saw cutting', 'category': 'machining', 'canQcAfter': False, 'version': 2})
        pg.fill('[aria-label="Stage name"]', 'Sawing'); pg.click('.modal button:has-text("Save")'); pg.wait_for_selector('.modal [role=alert]')
        check('M11 stale stage save refused with a reload message', 'Someone else changed this stage' in pg.inner_text('.modal [role=alert]'))
        pg.fill('[aria-label="Stage name"]', 'cnc machining'); pg.click('.modal button:has-text("Save")'); pg.wait_for_selector('.modal [role=alert]:has-text("already exists")')
        check('M12 renaming to an existing stage name refused; name highlighted', pg.is_visible('.modal .fg.bad [aria-label="Stage name"]'))
        pg.click('.modal .xb')
        pg.click('.nav:has-text("Roles & Permissions")'); pg.wait_for_selector('[aria-label="Purchase — Admin Hub"]')
        pg.check('[aria-label="Purchase — Admin Hub"]'); pg.click('button:has-text("Save Changes")'); toast('next login')
        logout()
        login('Admin / Office', 'ST-004', '4444')
        pg.click('.sb-grp-h:has-text("Admin")'); pg.click('.nav:has-text("Admin")'); pg.wait_for_selector('text=Staff Master')
        tiles = pg.eval_on_selector_all('.content-wrap .panel', 'n=>n.map(x=>x.innerText.split("\\n")[0].trim())')
        check('M13 Purchase given the Admin hub still cannot see or open Roles & Permissions', 'Roles & Permissions' not in ' '.join(tiles) and 'Roles & Permissions' not in items(), tiles)
        pg.screenshot(path='/tmp/shot_admin_masters.png')
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
env = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]  # font/icon CDNs blocked on the test machine only
errors = [e for e in errors if e not in env]
# Refusals caused on purpose: duplicate code (409), bad email (400), stale vendor (409), stale stage (409), duplicate stage name (409).
expected = [e for e in errors if 'status of 400' in e or 'status of 409' in e]
check('ZERO console errors (besides the 5 refusals the test causes on purpose)', len(expected) == 5 and len(errors) == 5, errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
