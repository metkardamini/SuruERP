"""React app slice 6 (10 Dec): QC — inspection queue, stage / final / inward inspections, history, rework decision. Real React build + real Node API on the in-memory database.
Usage: python3 tests/react/test_qc.py"""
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
        pg.click('.nav:has-text("Sale Order Management")'); pg.wait_for_selector('#inbox-table >> text=DEMO-PRD-002')
        pg.click('tr:has-text("DEMO-PRD-002") >> button:text-is("Accept")'); pg.wait_for_selector('text=Free in FG stock')
        pg.select_option('[aria-label="Add stage"]', 'STG-002'); pg.click('[role=dialog] button:text-is("Add")'); pg.check('[aria-label="Cutting QC after"]')
        pg.click('button:has-text("Accept and create order")'); toast('ORD-00001')
        pg.goto('http://localhost:4173/production-queue'); pg.wait_for_selector('#prodq-table button:has-text("Start")')
        pg.click('#prodq-table button:has-text("Start")'); pg.select_option('[aria-label=Operator]', 'ST-003'); pg.click('[aria-label="Start stage"] button:has-text("Start")')
        toast('started'); pg.click('#prodq-table button:has-text("Update")'); pg.click('button:has-text("Mark completed")'); toast('completed')
        pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")')

        login('Admin / Office', 'ST-005', '5005')
        items = pg.eval_on_selector_all('.nav', 'n=>n.map(x=>x.textContent.replace("soon","").trim())')
        check('Q1 QC engineer sees QC Dashboard and Rework', 'QC Dashboard' in items and 'Rework' in items, items)
        pg.goto('http://localhost:4173/qc'); pg.wait_for_selector('#qc-table >> text=After Cutting')
        tiles = pg.eval_on_selector_all('.tile .tv', 'n=>n.map(x=>x.textContent)')
        check('Q2 queue: 1 stage checkpoint + 1 inward RM lot', tiles == ['1', '0', '1', '0'], tiles)
        pg.click('#qc-table tr:has-text("After Cutting") >> button:has-text("Inspect")')
        pg.fill('[aria-label="Passed qty"]', '4'); pg.fill('[aria-label="Failed qty"]', '1'); pg.click('button:has-text("Save result")')
        check('Q3 failed quantity needs a reason', 'reason' in pg.wait_for_selector('[role=dialog] [role=alert]').inner_text())
        pg.fill('[aria-label="Failure reason"]', 'Burr on face'); pg.click('[role=radio]:has-text("Rework")'); pg.click('button:has-text("Save result")'); t = toast('passed')
        check('Q4 4 passed, 1 to rework', '4 passed, 1 to rework' in t, t)
        pg.wait_for_selector('#qc-table >> text=Final inspection')
        pg.click('#qc-table tr:has-text("Final inspection") >> button:has-text("Inspect")')
        check('Q5 final inspection expects the 4 that passed', pg.input_value('[aria-label="Passed qty"]') == '4')
        pg.fill('[aria-label=Bin]', 'R1-B2'); pg.click('button:has-text("Save result")'); toast('Final inspection')
        pg.click('#qc-table tr:has-text("Inward inspection") >> button:has-text("Inspect")')
        pg.fill('[aria-label="Passed qty"]', '90'); pg.fill('[aria-label="Failed qty"]', '5'); pg.click('button:has-text("Save result")')
        check('Q6 inward: accepted + rejected must equal the 100 received', 'must equal the 100' in pg.wait_for_selector('[role=dialog] [role=alert]').inner_text())
        pg.fill('[aria-label="Failed qty"]', '10'); pg.fill('[aria-label="Failure reason"]', 'Cracks'); pg.click('button:has-text("Save result")'); toast('Inward')
        pg.wait_for_timeout(400)
        check('Q7 queue empty after the three inspections', 'Nothing waiting' in pg.inner_text('#qc-table'))
        pg.click('button:has-text("Inspection history")'); pg.wait_for_selector('#qc-history >> text=Final inspection')
        check('Q8 history lists 3 inspections with the inspector', pg.locator('#qc-history tbody tr').count() == 3 and 'Demo QC 5' in pg.inner_text('#qc-history'))
        pg.screenshot(path='/tmp/shot_qc.png')
        pg.goto('http://localhost:4173/rework'); pg.wait_for_selector('#rework-table >> text=ORD-00001')
        pg.click('button:has-text("Decide")'); pg.click('button:has-text("Create rework order")')
        check('Q9 in-house rework needs stages', 'stages' in pg.wait_for_selector('[role=dialog] [role=alert]').inner_text())
        pg.select_option('[aria-label="Rework stage"]', 'STG-002'); pg.click('[role=dialog] button:text-is("Add")'); pg.click('button:has-text("Create rework order")'); t = toast('Rework order')
        check('Q10 rework order created; Rework list empties', 'ORD-00002' in t, t)
        pg.wait_for_selector('#rework-table >> text=Nothing waiting')
        pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")')
        login('Admin / Office', 'ST-001', '1111')
        pg.goto('http://localhost:4173/production'); pg.click('button:has-text("Dispatch Ready")'); pg.wait_for_selector('#orders-table >> text=ORD-00001')
        pg.wait_for_timeout(300); row = pg.eval_on_selector('#orders-table tr:has-text("ORD-00001")', 'e=>e.textContent'); check('Q11 order is ready to dispatch after final inspection', 'Ready to dispatch' in row, row)
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
env = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]
errors = [e for e in errors if e not in env]
check('ZERO console errors', len(errors) == 0, errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
