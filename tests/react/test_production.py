"""Production (10 Dec, second pass 14 Dec): dashboard (progress, next action, highlights), order window, production queue per stage (planners' order, operator, held orders), start / update stage, stale save, hold / resume / cancel. Real React build + real Node API on the in-memory database.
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
            try: return pg.wait_for_selector(f'.toast.show:has-text("{expect}")' if expect else '.toast.show').inner_text()
            except Exception: pg.screenshot(path='/tmp/shot_fail.png'); raise
        def login(group, sid, pin):
            pg.goto('http://localhost:4173/'); pg.wait_for_selector('select[aria-label=User] option:nth-child(2)', state='attached')
            pg.click(f'text={group}'); pg.select_option('select[aria-label=User]', sid); pg.fill('input[aria-label=PIN]', pin); pg.click('button:has-text("Log in")'); pg.wait_for_selector('.sb')
        def watch(page):
            page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
            page.on('pageerror', lambda e: errors.append('PAGEERR ' + str(e)))
        def logout():
            pg.click('.tb-av'); pg.click('text=Log out'); pg.wait_for_selector('button:has-text("Log in")')
        def queue_ids():
            return pg.eval_on_selector_all('#prodq-table tbody tr a.mono', 'n=>n.map(x=>x.textContent)')
        login('Admin / Office', 'ST-001', '1111')
        pg.click('.nav:has-text("Sale Order Management")'); pg.wait_for_selector('#inbox-table >> text=DEMO-PRD-002')
        pg.click('tr:has-text("DEMO-PRD-002") >> button:text-is("Accept")'); pg.wait_for_selector('text=Free in FG stock')
        pg.select_option('[aria-label="Add stage"]', 'STG-002'); pg.click('[role=dialog] button:text-is("Add")')
        pg.select_option('[aria-label="Add stage"]', 'STG-003'); pg.click('[role=dialog] button:text-is("Add")'); pg.check('[aria-label="CNC machining QC after"]')
        pg.click('button:has-text("Accept and create order")'); toast('ORD-00001')
        # second order: DEMO-PRD-001 × 20, made fresh instead of using FG, Cutting only, express
        pg.click('tr:has-text("DEMO-PRD-001") >> button:text-is("Accept")'); pg.wait_for_selector('text=Free in FG stock')
        pg.check('[aria-label="Manufacture instead of using FG"]'); pg.fill('[aria-label="FG override reason"]', 'Customer wants a fresh batch')
        pg.select_option('[aria-label="Add stage"]', 'STG-002'); pg.click('[role=dialog] button:text-is("Add")'); pg.check('[aria-label="Express order"]')
        pg.click('button:has-text("Accept and create order")'); toast('ORD-00002')

        pg.click('.sb-grp-h:has-text("Production Management")'); pg.click('.nav:has-text("Production dashboard")'); pg.wait_for_selector('#orders-table >> text=ORD-00001')
        pg.wait_for_timeout(300); pg.screenshot(path='/tmp/shot_dash.png')
        rowtext = lambda oid: pg.locator('#orders-table tbody tr', has_text=oid).first.text_content()
        row = rowtext('ORD-00001')
        check('PD1 dashboard: stage 1/2 Cutting, not started, progress 0 of 2, next action Production · Start Cutting',
              '1/2 · Cutting' in row and 'Not started' in row and 'Production · Start Cutting' in row and pg.locator('#orders-table tr:has-text("ORD-00001") [aria-label="Progress 0 of 2"]').count() == 1, row)
        check('PD1b express order shows its Express badge and due date', 'Express' in rowtext('ORD-00002') and 'Due 31 Dec' in rowtext('ORD-00002'), rowtext('ORD-00002'))
        pg.click('#orders-table tr:has-text("ORD-00001")'); pg.wait_for_selector('[role=dialog] >> text=Activity')
        check('PD2 order window: both stages, acceptance in the activity, next action banner', pg.locator('.ord-stage').count() == 2 and 'accepted' in pg.inner_text('[role=dialog]')
              and 'Next action: Start Cutting' in pg.inner_text('[role=dialog] [role=note]'))
        pg.click('[aria-label="Order detail"] button:has-text("Hold")'); pg.click('button:has-text("Put on hold")')
        check('PD3 hold needs a reason', 'reason' in pg.wait_for_selector('[aria-label="Hold order"] [role=alert]').inner_text())
        pg.fill('[aria-label="Hold order"] [aria-label=Reason]', 'Customer asked to wait'); pg.click('button:has-text("Put on hold")'); toast('on hold')
        pg.wait_for_selector('[role=dialog] >> text=On hold: Customer asked to wait')
        check('PD4 on hold: stage buttons blocked', pg.locator('.ord-stage button:has-text("Start")').count() == 0)
        pg.click('[role=dialog] .xb')
        pg.click('[aria-label=Highlights] button:has-text("On hold")'); pg.wait_for_timeout(300)
        held = pg.inner_text('#orders-table tbody')
        check('PD5 highlight "1 On hold" drills down to the held order, who must act and the next action', 'ORD-00001' in held and 'ORD-00002' not in held and 'PPC · Resume the order' in held
              and pg.inner_text('[aria-label=Highlights] button:has-text("On hold")').startswith('1'), held[:200])
        pg.click('[aria-label=Highlights] button:has-text("On hold")')

        pg.goto('http://localhost:4173/production-queue'); pg.wait_for_selector('#prodq-table >> text=ORD-00002')
        check('PQ1 planner queue: express ORD-00002 first; held ORD-00001 listed with its reason and Resume', queue_ids() == ['ORD-00002', 'ORD-00001']
              and 'On hold — Customer asked to wait' in pg.inner_text('#prodq-table tr:has-text("ORD-00001")') and pg.locator('#prodq-table tr:has-text("ORD-00001") button:has-text("Resume")').count() == 1, queue_ids())
        check('PQ2 stage filter chips show each stage with its count', 'Cutting (2)' in pg.inner_text('[aria-label="Stage filter"]'))
        pg.click('#prodq-table tr:has-text("ORD-00001") button:has-text("Resume")'); toast('resumed')
        pg.wait_for_selector('#prodq-table tr:has-text("ORD-00001") button:has-text("Start")')
        pg.click('[aria-label="Move ORD-00001 up"]'); toast('Queue order saved'); pg.wait_for_timeout(400)
        check('PQ3 planner moves ORD-00001 above the express order; the order is kept', queue_ids() == ['ORD-00001', 'ORD-00002'], queue_ids())
        pg.reload(); pg.wait_for_selector('#prodq-table >> text=ORD-00002')
        check('PQ3b the queue order survives a reload', queue_ids() == ['ORD-00001', 'ORD-00002'], queue_ids())
        pg.click('#prodq-table tr:has-text("ORD-00002") button:has-text("Start")'); pg.wait_for_selector('[aria-label="Start stage"]')
        check('PQ4 operator is optional for a planner (15 Dec decision)', '(optional)' in pg.inner_text('[aria-label="Start stage"]') and pg.input_value('[aria-label=Operator]') == '')
        try: pg.wait_for_selector('[aria-label="Start stage"] >> text=1 staff qualified for this stage', timeout=8000)  # the staff list loads after the dialog opens
        except Exception: pass
        check('PQ4b operator list: production staff assigned to Cutting', '1 staff qualified for this stage' in pg.inner_text('[aria-label="Start stage"]'))
        pg.select_option('[aria-label=Operator]', 'ST-003'); pg.click('[aria-label="Start stage"] button:has-text("Start")'); toast('Cutting started for ORD-00002')
        pg.wait_for_selector('#prodq-table tr:has-text("ORD-00002") >> text=Operator: Demo Staff 3')
        check('PQ5 operator shown on the queue row', True)
        # Two people at once: this tab opens Update, another tab completes the stage first.
        pg.click('#prodq-table tr:has-text("ORD-00002") button:has-text("Update")'); pg.wait_for_selector('[aria-label="Update stage"]')
        pg2 = ctx.new_page(); watch(pg2)
        pg2.goto('http://localhost:4173/production-queue'); pg2.wait_for_selector('#prodq-table tr:has-text("ORD-00002") button:has-text("Update")')
        pg2.click('#prodq-table tr:has-text("ORD-00002") button:has-text("Update")'); pg2.click('button:has-text("Mark completed")'); pg2.wait_for_selector('.toast.show:has-text("completed")'); pg2.close()
        pg.click('[aria-label="Update stage"] button:has-text("Mark completed")')
        stale = pg.wait_for_selector('[aria-label="Update stage"] [role=alert]').inner_text()
        check('PQ6 stale save refused: someone else completed the stage first (1 refusal on purpose)', 'Someone else changed this stage at the same time' in stale, stale)
        pg.click('[aria-label="Update stage"] .xb'); pg.wait_for_timeout(500)
        check('PQ6b after the refusal the queue reloads: ORD-00002 has left it', 'ORD-00002' not in pg.inner_text('#prodq-table'))
        logout()

        login('Production Staff', 'ST-003', '3333')
        pg.goto('http://localhost:4173/production-queue'); pg.wait_for_selector('#prodq-table >> text=ORD-00001')
        check('PQ7 staff see their stage (Cutting) in the queue, no reorder arrows', 'Cutting' in pg.inner_text('#prodq-table') and 'Your stages: Cutting' in pg.inner_text('.content-wrap')
              and pg.locator('[aria-label="Move ORD-00001 up"]').count() == 0)
        pg.click('#prodq-table button:has-text("Start")'); toast('Cutting started')
        pg.wait_for_selector('#prodq-table button:has-text("Update")')
        check('PQ8 staff are recorded as the operator themselves (no operator window)', 'Operator: Demo Staff 3' in pg.inner_text('#prodq-table'))
        pg.click('#prodq-table button:has-text("Update")'); pg.fill('[aria-label="Good qty"]', '3'); pg.fill('[aria-label="Rejected qty"]', '1'); pg.click('button:has-text("Mark completed")')
        check('PQ9 quantities must add up to what reached the stage (Good marked)', 'must equal the 5' in pg.wait_for_selector('[role=dialog] [role=alert]').inner_text()
              and pg.locator('[aria-label="Update stage"] .fg.bad [aria-label="Good qty"]').count() == 1)
        pg.fill('[aria-label="Good qty"]', '4'); pg.click('button:has-text("Mark completed")')
        check('PQ10 rejected quantity needs a reason (Reason marked)', 'reason' in pg.wait_for_selector('[role=dialog] [role=alert]').inner_text()
              and pg.locator('[aria-label="Update stage"] .fg.bad [aria-label=Reason]').count() == 1)
        pg.fill('[aria-label=Reason]', 'Burr on face'); pg.click('button:has-text("Mark completed")'); t = toast('completed')
        check('PQ11 stage completed: 4 good, 1 rejected', '4 good, 1 rejected' in t, t)
        pg.wait_for_timeout(500)
        check('PQ12 the next stage (CNC) is not this staff member\'s, so the queue is empty', 'Nothing queued' in pg.inner_text('#prodq-table'))
        pg.screenshot(path='/tmp/shot_queue.png')
        logout()

        login('Admin / Office', 'ST-001', '1111')
        pg.goto('http://localhost:4173/production-queue'); pg.wait_for_selector('#prodq-table >> text=CNC machining')
        check('PQ13 planner sees CNC machining with the 4 good pieces', '4 Nos' in pg.inner_text('#prodq-table'))
        pg.click('#prodq-table button:has-text("Start")'); pg.wait_for_selector('[aria-label="Start stage"] >> text=No staff specifically tagged')
        check('PQ14 nobody is tagged for CNC: all production staff are offered', pg.locator('[aria-label=Operator] option').count() == 2)
        pg.select_option('[aria-label=Operator]', 'ST-003'); pg.click('[aria-label="Start stage"] button:has-text("Start")'); toast('CNC machining started')
        pg.click('#prodq-table button:has-text("Update")'); pg.click('button:has-text("Mark completed")'); toast('completed')
        pg.wait_for_timeout(500)
        pg.goto('http://localhost:4173/production'); pg.wait_for_selector('#orders-table >> text=ORD-00001')
        r1 = rowtext('ORD-00001')
        check('PD6 after the last stage the order waits for QC: blocked, QC must inspect', 'Waiting for QC' in r1 and 'QC · Inspect CNC machining' in r1
              and pg.locator('#orders-table tr:has-text("ORD-00001") [aria-label="Progress 2 of 2"]').count() == 1, r1)
        pg.click('#orders-table tr:has-text("ORD-00001")'); pg.wait_for_selector('[role=dialog] >> text=Activity')
        check('PD6b order window shows each stage\'s operator', 'operator Demo Staff 3' in pg.inner_text('[role=dialog]'))
        pg.screenshot(path='/tmp/shot_order.png')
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
# Refusals this test causes on purpose: the stale save (409).
expected = [e for e in errors if 'status of 409' in e]
check('expected refusals: exactly 1 (stale save)', len(expected) == 1, expected)
errors = [e for e in errors if e not in expected]
check('ZERO other console errors', len(errors) == 0, errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
