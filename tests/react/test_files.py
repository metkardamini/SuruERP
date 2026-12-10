"""React app slice 12 (10 Dec): File storage — drawing register with revisions, product documents, QC defect photos. Real React build + real Node API on the in-memory database.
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
        open('/tmp/KS-101-revA.pdf','wb').write(b'%PDF-1.4 drawing A'); open('/tmp/KS-101-revB.pdf','wb').write(b'%PDF-1.4 drawing B')
        open('/tmp/spec.pdf','wb').write(b'%PDF-1.4 spec'); open('/tmp/virus.exe','wb').write(b'MZ'); open('/tmp/dent.jpg','wb').write(b'\xff\xd8\xff\xe0 jpg')
        login('Admin / Office', 'ST-001', '1111')
        pg.goto('http://localhost:4173/products'); pg.wait_for_selector('#pm-table >> text=DEMO-PRD-001'); pg.click('#pm-table tr:has-text("DEMO-PRD-001")')
        pg.wait_for_selector('[role=dialog] [role=tab]:has-text("Drawings")'); pg.click('[role=tab]:has-text("Drawings")')
        pg.wait_for_selector('#drawings-table >> text=No drawings registered yet')
        pg.click('button:has-text("Add drawing / new revision")'); pg.wait_for_selector('[aria-label="Register drawing"]')
        pg.fill('[aria-label="Drawing no"]', 'KS-101'); pg.fill('[aria-label="Drawing revision"]', 'A')
        pg.set_input_files('[aria-label="Register drawing"] input[type=file]', '/tmp/KS-101-revA.pdf'); pg.wait_for_selector('[aria-label="Register drawing"] .file-row:has-text("KS-101-revA.pdf")')
        pg.click('[aria-label="Register drawing"] button:text-is("Register")'); t = toast('registered')
        check('FS1 drawing rev A registered with its file', 'KS-101 rev A' in t and pg.is_visible('#drawings-table >> text=KS-101-revA.pdf'), t)
        pg.click('#drawings-table tr:has-text("KS-101") >> button:has-text("New revision")')
        check('FS2 new revision form keeps the drawing number', pg.input_value('[aria-label="Drawing no"]') == 'KS-101')
        pg.fill('[aria-label="Drawing revision"]', 'B'); pg.fill('[aria-label="Drawing notes"]', 'Chamfer 1x45 added')
        pg.set_input_files('[aria-label="Register drawing"] input[type=file]', '/tmp/KS-101-revB.pdf'); pg.wait_for_selector('[aria-label="Register drawing"] .file-row')
        pg.click('[aria-label="Register drawing"] button:text-is("Register")'); toast('rev B')
        pg.wait_for_selector('#drawings-table >> text=KS-101-revB.pdf')
        check('FS3 old revision hidden by default, shown with the toggle', not pg.is_visible('#drawings-table >> text=KS-101-revA.pdf'))
        pg.check('[aria-label="Show old revisions"]'); pg.wait_for_selector('#drawings-table >> text=superseded')
        pg.click('[role=tab]:has-text("Details")')
        pg.set_input_files('[role=dialog] input[aria-label="Upload documents (specs, quality plans, certificates)"]', '/tmp/virus.exe'); t = toast('not accepted')
        check('FS4 unsupported file type is refused with a clear message', '.exe' in t, t)
        pg.set_input_files('[role=dialog] input[aria-label="Upload documents (specs, quality plans, certificates)"]', '/tmp/spec.pdf'); pg.wait_for_selector('[role=dialog] .file-row:has-text("spec.pdf")')
        pg.click('button:has-text("Save product")'); toast('Product updated')
        pg.click('[role=dialog] .xb'); pg.click('#pm-table tr:has-text("DEMO-PRD-001")'); pg.wait_for_selector('[role=dialog] .file-row:has-text("spec.pdf")')
        check('FS5 product document kept after save and reopen', True)
        pg.click('[role=dialog] .xb')
        pg.goto('http://localhost:4173/drawings'); pg.wait_for_selector('#drawings-table >> text=KS-101-revB.pdf')
        check('FS6 drawing register lists the current drawing with product code', 'DEMO-PRD-001' in pg.eval_on_selector('#drawings-table tbody', 'e=>e.textContent'))
        pg.goto('http://localhost:4173/sale-orders'); pg.wait_for_selector('#inbox-table >> text=DEMO-PRD-001')
        pg.click('tr:has-text("DEMO-PRD-001") >> button:text-is("Accept")'); pg.wait_for_selector('text=Free in FG stock'); pg.click('button:has-text("Confirm — fulfil from FG stock")'); toast('ORD-00001')
        pg.goto('http://localhost:4173/qc'); pg.wait_for_selector('#qc-table >> text=FG from stock'); pg.click('#qc-table tr:has-text("FG from stock") >> button:has-text("Inspect")')
        pg.fill('[role=dialog] [aria-label="Failed qty"]', '1'); pg.fill('[role=dialog] [aria-label="Passed qty"]', '19'); pg.fill('[aria-label="Failure reason"]', 'Dent')
        pg.set_input_files('[role=dialog] input[aria-label="Add photos"]', '/tmp/dent.jpg'); pg.wait_for_selector('[role=dialog] .file-row:has-text("dent.jpg")')
        pg.click('button:has-text("Save result")'); toast('passed')
        pg.goto('http://localhost:4173/inspection-history'); pg.wait_for_selector('#insp-history .file-row:has-text("dent.jpg")')
        check('FS7 defect photo saved with the inspection and shown in history', True)
        pg.screenshot(path='/tmp/shot_files.png')
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
env = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]
errors = [e for e in errors if e not in env]
expected = [e for e in errors if 'status of 400' in e or 'status of 409' in e]
check('ZERO console errors (besides the 1 refusal (.exe) the test causes on purpose)', len(errors) == 1 and len(expected) == 1, errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
