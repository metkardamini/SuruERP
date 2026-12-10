"""React app slice 9 (10 Dec): Tools — add, issue, return, overdue calibration blocks issue, calibration, history. Real React build + real Node API on the in-memory database.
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
        pg.goto('http://localhost:4173/tools'); pg.wait_for_selector('#tools-table >> text=Vernier caliper')
        tiles = pg.eval_on_selector_all('.tile .tv', 'n=>n.map(x=>x.textContent)')
        check('T1 two tools, one overdue', tiles[0] == '2' and tiles[3] == '1', tiles)
        pg.click('#tools-table tr:has-text("Vernier") >> button:text-is("Issue")'); pg.fill('[aria-label="Tool holder"]', 'Ramesh'); pg.fill('[aria-label="Tool hand qty"]', '2'); pg.click('[role=dialog] button:text-is("Issue")'); toast('issued to Ramesh')
        row = pg.wait_for_selector('#tools-table tr:has-text("Ramesh (2)")') and pg.eval_on_selector('#tools-table tr:has-text("Vernier")', 'e=>e.textContent')
        check('T2 holder and availability shown', 'Ramesh (2)' in row, row)
        pg.click('#tools-table tr:has-text("Micrometer") >> button:text-is("Issue")'); pg.fill('[aria-label="Tool holder"]', 'Ramesh'); pg.click('[role=dialog] button:text-is("Issue")')
        check('T3 overdue calibration blocks issue', 'cannot be issued' in pg.wait_for_selector('[role=dialog] .serr.show[role=alert], [role=dialog] [role=alert]:has-text("cannot be issued")').inner_text())
        pg.click('[role=dialog] .xb')
        pg.click('#tools-table tr:has-text("Micrometer") >> button:text-is("Calibration")'); pg.fill('[aria-label="Cal cert"]', 'CAL-77'); pg.click('button:has-text("Record calibration")'); toast('Calibration recorded')
        pg.click('#tools-table tr:has-text("Micrometer") >> button:text-is("Issue")'); pg.fill('[aria-label="Tool holder"]', 'Suresh'); pg.click('[role=dialog] button:text-is("Issue")'); t = toast('issued to Suresh')
        check('T4 after calibration the tool can be issued', 'Micrometer' in t, t)
        pg.click('#tools-table tr:has-text("Vernier") >> button:text-is("Return")'); pg.fill('[aria-label="Tool hand qty"]', '3'); pg.click('button:has-text("Record return")')
        check('T5 cannot return more than held', 'holds only 2' in pg.wait_for_selector('[role=dialog] [role=alert]').inner_text())
        pg.fill('[aria-label="Tool hand qty"]', '2'); pg.click('button:has-text("Record return")'); toast('returned by Ramesh')
        pg.click('button:has-text("Add tool")'); pg.fill('[aria-label="Tool name"]', 'Bore gauge 18-35'); pg.fill('[aria-label="Tool qty"]', '2'); pg.click('[role=dialog] button:text-is("Add tool")'); t = toast('added')
        check('T6 new tool added', 'TL-003' in t, t)
        pg.click('#tools-table tr:has-text("Vernier") >> button:text-is("History")'); pg.wait_for_selector('#tool-moves >> text=Returned')
        check('T7 history lists issue and return', pg.eval_on_selector_all('#tool-moves tbody tr', 'n=>n.length') == 2)
        pg.screenshot(path='/tmp/shot_tools.png'); pg.click('[role=dialog] .xb')
        pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")')
        login('Staff', 'ST-003', '3333')
        check('T8 production staff do not see Tools', not pg.is_visible('.sb >> text=Tools'))
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
env = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]
errors = [e for e in errors if e not in env]
expected = [e for e in errors if 'status of 400' in e or 'status of 409' in e]
check('ZERO console errors (besides the 2 refusals (overdue, return too much) the test causes on purpose)', len(errors) == 2 and len(expected) == 2, errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
