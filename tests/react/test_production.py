"""React app slice 5 (10 Dec): Production — dashboard, order window, production queue, start / update stage, hold / resume / cancel. Real React build + real Node API on the in-memory database.
Usage: python3 tests/react/test_production.py"""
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
            # Waits for the toast that carries `expect` (an earlier toast can still be on screen).
            return pg.wait_for_selector(f'.toast.show:has-text("{expect}")' if expect else '.toast.show').inner_text()
        def login(group, sid, pin):
            pg.goto('http://localhost:4173/'); pg.wait_for_selector('select[aria-label=User] option:nth-child(2)', state='attached')
            pg.click(f'text={group}'); pg.select_option('select[aria-label=User]', sid); pg.fill('input[aria-label=PIN]', pin); pg.click('button:has-text("Log in")'); pg.wait_for_selector('.sb')
        login('Admin / Office', 'ST-001', '1111')
        pg.click('.nav:has-text("Sale Order Management")'); pg.wait_for_selector('#inbox-table >> text=DEMO-PRD-002')
        pg.click('tr:has-text("DEMO-PRD-002") >> button:text-is("Accept")'); pg.wait_for_selector('text=Free in FG stock')
        pg.select_option('[aria-label="Add stage"]', 'STG-002'); pg.click('[role=dialog] button:text-is("Add")')
        pg.select_option('[aria-label="Add stage"]', 'STG-003'); pg.click('[role=dialog] button:text-is("Add")'); pg.check('[aria-label="CNC machining QC after"]')
        pg.click('button:has-text("Accept and create order")'); toast('ORD-00001')
        pg.click('.sb-grp-h:has-text("Production Management")'); pg.click('.nav:has-text("Production dashboard")'); pg.wait_for_selector('#orders-table >> text=ORD-00001')
        pg.wait_for_timeout(300); pg.screenshot(path='/tmp/shot_dash.png'); row = pg.eval_on_selector('#orders-table tbody tr', 'e=>e.textContent')
        check('PD1 dashboard: order in the In-house track at stage 1/2 Cutting, not started', '1/2 · Cutting' in row and 'Not started' in row, row)
        pg.click('#orders-table tr:has-text("ORD-00001")'); pg.wait_for_selector('[role=dialog] >> text=Activity')
        check('PD2 order window shows both stages and the acceptance in the activity', pg.locator('.ord-stage').count() == 2 and 'accepted' in pg.inner_text('[role=dialog]'))
        pg.click('button:has-text("Hold")'); pg.click('button:has-text("Put on hold")')
        check('PD3 hold needs a reason', 'reason' in pg.wait_for_selector('[aria-label="Hold order"] [role=alert]').inner_text())
        pg.fill('[aria-label="Hold order"] [aria-label=Reason]', 'Customer asked to wait'); pg.click('button:has-text("Put on hold")'); toast('on hold')
        pg.wait_for_selector('[role=dialog] >> text=On hold: Customer asked to wait')
        check('PD4 on hold: stage buttons blocked', pg.locator('.ord-stage button:has-text("Start")').count() == 0)
        pg.click('button:has-text("Resume")'); toast('resumed'); pg.wait_for_selector('.ord-stage button:has-text("Start")')
        check('PD5 resume brings the Start button back', True)
        pg.screenshot(path='/tmp/shot_order.png')
        pg.click('[role=dialog] .xb')
        pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")')

        login('Production Staff', 'ST-003', '3333')
        pg.goto('http://localhost:4173/production-queue'); pg.wait_for_selector('#prodq-table >> text=ORD-00001')
        check('PQ1 staff see their stage (Cutting) in the queue', 'Cutting' in pg.inner_text('#prodq-table') and 'Your stages: Cutting' in pg.inner_text('.content-wrap'))
        pg.click('#prodq-table button:has-text("Start")'); toast('Cutting started')
        pg.wait_for_selector('#prodq-table button:has-text("Update")')
        pg.click('#prodq-table button:has-text("Update")'); pg.fill('[aria-label="Good qty"]', '3'); pg.fill('[aria-label="Rejected qty"]', '1'); pg.click('button:has-text("Mark completed")')
        check('PQ2 quantities must add up to what reached the stage', 'must equal the 5' in pg.wait_for_selector('[role=dialog] [role=alert]').inner_text())
        pg.fill('[aria-label="Good qty"]', '4'); pg.click('button:has-text("Mark completed")')
        check('PQ3 rejected quantity needs a reason', 'reason' in pg.wait_for_selector('[role=dialog] [role=alert]').inner_text())
        pg.fill('[aria-label=Reason]', 'Burr on face'); pg.click('button:has-text("Mark completed")'); t = toast('completed')
        check('PQ4 stage completed: 4 good, 1 rejected', '4 good, 1 rejected' in t, t)
        pg.wait_for_timeout(500)
        check('PQ5 the next stage (CNC) is not this staff member\'s, so the queue is empty', 'Nothing queued' in pg.inner_text('#prodq-table'))
        pg.screenshot(path='/tmp/shot_queue.png')
        pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")')

        login('Admin / Office', 'ST-001', '1111')
        pg.goto('http://localhost:4173/production-queue'); pg.wait_for_selector('#prodq-table >> text=CNC machining')
        check('PQ6 planner sees CNC machining with the 4 good pieces', '4 Nos' in pg.inner_text('#prodq-table'))
        pg.click('#prodq-table button:has-text("Start")'); toast('CNC machining started'); pg.click('#prodq-table button:has-text("Update")'); pg.click('button:has-text("Mark completed")'); toast('completed')
        pg.wait_for_timeout(500)
        pg.goto('http://localhost:4173/production'); pg.wait_for_selector('#orders-table >> text=ORD-00001')
        check('PD6 after the last stage the order waits for QC', 'Waiting for QC' in pg.inner_text('#orders-table tr:has-text("ORD-00001")'))
        pg.click('#orders-table tr:has-text("ORD-00001")'); pg.wait_for_selector('[role=dialog] >> text=Activity')
        pg.click('button:has-text("Cancel order")'); pg.wait_for_selector('text=This will:')
        check('PD7 cancel shows what it will touch', 'PO line goes back to Pending' in pg.inner_text('[aria-label="Cancel order"]'))
        pg.fill('[aria-label="Cancel order"] [aria-label=Reason]', 'PO withdrawn'); pg.click('[aria-label="Cancel order"] button:has-text("Cancel order")'); toast('cancelled')
        pg.click('[role=dialog] .xb')
        pg.select_option('[aria-label="Status filter"]', ''); pg.wait_for_timeout(300)
        check('PD8 cancelled order leaves the in-house track', pg.locator('#orders-table tr:has-text("ORD-00001")').count() == 0)
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
env = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]  # font/icon CDNs blocked on the test machine only
errors = [e for e in errors if e not in env]
check('ZERO console errors', len(errors) == 0, errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
