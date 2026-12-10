"""React app slice 14 (10 Dec): RM import (checked before anything is created), RM month view, CSV exports. Real React build + real Node API on the in-memory database.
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
        b = p.chromium.launch(); ctx = b.new_context(accept_downloads=True)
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
        open('/tmp/rm-bad.csv','w').write('code,name,uom,openingQty\nEN8-RD-40,EN8 round 40,kg,250\nen8 rd 40,dup,kg,1\nX9,,kg,\n')
        open('/tmp/rm-good.csv','w').write('code,name,uom,grade,openingQty\nEN8-RD-40,"EN8 round bar, 40 mm",kg,EN8,250\nSS304-SH-2,SS304 sheet 2 mm,Nos,SS304,12\n')
        login('Admin / Office', 'ST-001', '1111')
        pg.goto('http://localhost:4173/raw-material'); pg.wait_for_selector('#rm-table')
        pg.click('button:has-text("Import")'); pg.set_input_files('[aria-label="RM import file"]', '/tmp/rm-bad.csv'); pg.wait_for_selector('text=rm-bad.csv · 3 rows')
        pg.click('button:has-text("Check file")'); pg.wait_for_selector('#import-errors')
        et = pg.eval_on_selector('#import-errors', 'e=>e.textContent')
        check('X1 bad rows listed with row numbers; import button stays off', 'twice' in et and 'name is required' in et and pg.is_disabled('button:has-text("Import 1 items")'), et)
        pg.set_input_files('[aria-label="RM import file"]', '/tmp/rm-good.csv'); pg.wait_for_selector('text=rm-good.csv · 2 rows')
        pg.click('button:has-text("Check file")'); pg.wait_for_selector('text=All 2 rows are valid')
        pg.click('button:has-text("Import 2 items")'); t = toast('imported')
        pg.wait_for_selector('#rm-table >> text=EN8-RD-40')
        check('X2 RM imported with opening stock (comma inside quotes kept)', '2 RM items imported' in t and '250' in pg.eval_on_selector('#rm-table tr:has-text("EN8-RD-40")', 'e=>e.textContent'), t)
        pg.click('button:has-text("Month view")'); pg.wait_for_selector('#rm-month >> text=EN8-RD-40')
        mt = pg.eval_on_selector('#rm-month tr:has-text("EN8-RD-40")', 'e=>e.textContent')
        check('X3 month view: receipts 250 → closing 250', '+250' in mt and '250 kg' in mt, mt)
        with pg.expect_download() as dl: pg.click('[role=dialog] button:has-text("Export")')
        check('X4 month view exports a CSV', dl.value.suggested_filename.startswith('rm-month-'))
        pg.click('[role=dialog] .xb')
        with pg.expect_download() as dl: pg.click('button:has-text("Export")')
        p = dl.value.path(); txt = open(p, encoding='utf-8-sig').read()
        check('X5 RM stock export opens as CSV with the imported items', 'RM code,Name' in txt and 'EN8-RD-40' in txt and '"EN8 round bar, 40 mm"' in txt, txt[:120])
        pg.goto('http://localhost:4173/sale-orders'); pg.wait_for_selector('#inbox-table')
        with pg.expect_download() as dl: pg.click('button:has-text("Export")')
        check('X6 PO lines export', 'DEMO-PRD-001' in open(dl.value.path(), encoding='utf-8-sig').read())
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
