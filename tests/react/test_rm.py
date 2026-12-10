"""React app slice 7 (10 Dec): Raw material — RM inventory, procurement, inward & GRN, through QC into stock. Real React build + real Node API on the in-memory database.
Usage: python3 tests/react/test_rm.py"""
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
        pg.goto('http://localhost:4173/raw-material'); pg.wait_for_selector('#rm-table >> text=RM-SS316-RND-40')
        tiles = pg.eval_on_selector_all('.tile .tv', 'n=>n.map(x=>x.textContent)')
        check('RM1 2 items, 1 below minimum (EN8 at 0), 1 out of stock', tiles == ['2', '1', '1'], tiles)
        pg.click('button:has-text("Add RM item")'); pg.fill('[aria-label="RM code"]', 'RM-EN8-RND-50'); pg.fill('[aria-label=Name]', 'EN8 round 50'); pg.fill('[aria-label=Grade]', 'EN8'); pg.fill('[aria-label=Size]', '50')
        pg.fill('[aria-label="Minimum stock"]', '30'); pg.fill('[aria-label="Maximum stock"]', '10'); pg.click('button:has-text("Add RM item") >> nth=-1')
        check('RM2 maximum below minimum refused', 'Maximum' in pg.wait_for_selector('[role=dialog] [role=alert]').inner_text())
        pg.fill('[aria-label="Maximum stock"]', '300'); pg.fill('[aria-label="Opening stock"]', '75'); pg.click('[role=dialog] button:has-text("Add RM item")'); t = toast('RM item')
        check('RM3 RM item added with opening stock', '75 kg opening stock' in t, t)
        pg.wait_for_selector('#rm-table tr:has-text("RM-EN8-RND-50") >> text=75 kg')
        pg.click('#rm-table tr:has-text("RM-EN8-RND-50") >> button:text-is("Adjust")'); pg.fill('[aria-label="Adjust qty"]', '-5'); pg.click('button:has-text("Record correction")')
        check('RM4 correction needs a reason', 'reason' in pg.wait_for_selector('[role=dialog] [role=alert]').inner_text())
        pg.fill('[aria-label="Adjust reason"]', 'Physical count'); pg.click('button:has-text("Record correction")'); toast('recorded')
        pg.wait_for_selector('#rm-table tr:has-text("RM-EN8-RND-50") >> text=70 kg')
        pg.click('#rm-table tr:has-text("RM-EN8-RND-50") >> button:has-text("Lots")'); pg.wait_for_selector('#rm-ledger >> text=Physical count')
        check('RM5 ledger shows opening +75 and correction −5', '+75' in pg.inner_text('#rm-ledger') and '-5' in pg.inner_text('#rm-ledger'))
        pg.click('[role=dialog] .xb')
        pg.click('#rm-table tr:has-text("RM-EN8-RND-25") >> button:has-text("Raise order")'); pg.fill('[aria-label="RM order qty"]', '100'); pg.click('button:has-text("Raise draft order")'); t = toast('Draft RM order')
        check('RM6 draft RM order raised', 'RM-0001' in t, t)

        pg.goto('http://localhost:4173/procurement'); pg.wait_for_selector('#rmo-table >> text=RM-0001')
        pg.click('#rmo-table tr:has-text("RM-0001") >> button:has-text("Edit")')
        pg.wait_for_selector('[aria-label=Supplier] option[value="SUP-001"]', state='attached'); pg.wait_for_timeout(200)
        check('RM7 suggested supplier is preselected', pg.input_value('[aria-label=Supplier]') == 'SUP-001')
        pg.fill('[aria-label=Rate]', '82.5'); pg.click('button:has-text("Save draft")'); toast('updated')
        pg.click('#rmo-table tr:has-text("RM-0001") >> button:has-text("Place order")'); toast('placed')
        pg.wait_for_selector('#rmo-table tr:has-text("RM-0001") >> text=Ordered')
        check('RM8 placed with the supplier at ₹82.5', '82.5' in pg.eval_on_selector('#rmo-table tr:has-text("RM-0001")', 'e=>e.textContent'))

        pg.goto('http://localhost:4173/inward'); pg.wait_for_selector('#expected-table >> text=RM-0001')
        pg.click('#expected-table tr:has-text("RM-0001") >> button:has-text("Post GRN")'); pg.fill('[aria-label="GRN qty"]', '60'); pg.fill('[aria-label="Heat no"]', 'H-9'); pg.select_option('[aria-label="TC status"]', 'pending')
        pg.click('[role=dialog] button:has-text("Post GRN")'); t = toast('GRN posted')
        check('RM9 GRN posted with TC pending', 'test certificate' in t, t)
        pg.wait_for_selector('#expected-table tr:has-text("RM-0001") >> text=60')
        check('RM10 RM order shows 60 of 100 received and stays expected', pg.locator('#expected-table tr:has-text("RM-0001")').count() == 1)
        pg.click('#lots-table tr:has-text("H-9") >> button:has-text("TC received")'); toast('Test certificate')
        pg.wait_for_selector('#lots-table tr:has-text("H-9") >> text=Waiting for QC')

        pg.goto('http://localhost:4173/qc'); pg.wait_for_selector('#qc-table tr:has-text("RM-EN8-RND-25")')
        pg.click('#qc-table tr:has-text("RM-EN8-RND-25") >> button:has-text("Inspect")'); pg.fill('[aria-label="Passed qty"]', '55'); pg.fill('[aria-label="Failed qty"]', '5'); pg.fill('[aria-label="Failure reason"]', 'Surface cracks'); pg.click('button:has-text("Save result")'); toast('Inward')
        pg.goto('http://localhost:4173/raw-material'); pg.wait_for_selector('#rm-table tr:has-text("RM-EN8-RND-25") >> text=55 kg')
        check('RM11 only the accepted 55 kg became stock', True)
        pg.screenshot(path='/tmp/shot_rm.png')
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except ProcessLookupError: pass
env = [e for e in errors if 'ERR_TUNNEL' in e or 'ERR_FAILED' in e]
errors = [e for e in errors if e not in env]
check('ZERO console errors (besides the 1 refusal the test causes on purpose)', len(errors) == 1 and 'status of 400' in errors[0], errors[:8])
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
