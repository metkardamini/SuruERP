"""Sale Orders (PO Inbox) regression for build v39: purchase_orders + po_items on Supabase.
Headless Chromium; Supabase replaced by tests/mock_supabase.js (same rules as the real database).
Usage: python3 tests/test_sale_orders_v39.py web/index.html"""
import os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright

html = os.path.abspath(sys.argv[1]); root, name = os.path.dirname(html), os.path.basename(html)
mock = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'mock_supabase.js'), encoding='utf-8').read()
src = open(html, encoding='utf-8').read()
PAGES = sorted(set(re.findall(r"onclick=\"showPage\('([a-z0-9_-]+)'\)\"", src)))
results = []
def check(n, cond, detail=''):
    results.append((n, bool(cond))); print(('PASS ' if cond else 'FAIL ') + n + (' — ' + str(detail) if detail else ''))

srv = subprocess.Popen(['python3', '-m', 'http.server', '8095'], cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
app_errors, env_errors = [], []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(); ctx = b.new_context()
        def route(r):
            u = r.request.url
            if 'supabase-js' in u: return r.fulfill(status=200, content_type='application/javascript', body=mock)
            if 'localhost' in u: return r.continue_()
            return r.abort()
        ctx.route('**/*', route)
        pg = ctx.new_page()
        pg.on('console', lambda m: (env_errors if 'Failed to load resource' in m.text else app_errors).append(m.text) if m.type == 'error' else None)
        pg.on('pageerror', lambda e: app_errors.append('PAGEERR ' + str(e)))
        pg.goto(f'http://localhost:8095/{name}'); pg.wait_for_timeout(1200)
        DB = lambda js: pg.evaluate("(()=>{var d=JSON.parse(localStorage.getItem('__mock_sb_db'));" + js + "})()")
        def login(sid, pin, tab='admin'):
            pg.evaluate(f"lsSetTab('{tab}')")
            sel, pe = ('#ls-user', '#ls-pin') if tab == 'admin' else ('#ls-prod-user', '#ls-prod-pin')
            pg.select_option(sel, sid); pg.fill(pe, pin); pg.evaluate('doLogin()'); pg.wait_for_timeout(1000)
        def toasts(): return pg.evaluate("Array.from(document.querySelectorAll('[class*=toast]')).map(e=>e.textContent).join(' | ')")
        def settle(ms=1200): pg.wait_for_timeout(ms)

        # Old browser data holding a local-only PO must not survive: the server is the source.
        pg.evaluate("localStorage.setItem('suru_erp_v1',JSON.stringify({buildVersion:'v38',POS:[{id:'po123',poNo:'OLD-LOCAL',customer:'X',items:[]}]}))")
        pg.reload(); settle(1000)
        login('ST-001', '1111')
        pos = pg.evaluate("POS.map(p=>p.poNo+':'+p.items.length)")
        check('S1 POs loaded from the server, newest first, with their lines', pos == ['DEMO-PO-002:1', 'DEMO-PO-001:2'], pos)
        check('S1b old browser-only PO not shown', 'OLD-LOCAL' not in str(pos))
        it = pg.evaluate("POS[1].items[0]")
        check('S1c line fields restored (code, qty, unit, status, delivery, dispatched)', it['itemCode'] == 'DEMO-PRD-001' and it['qty'] == 10 and it['unit'] == 'Nos' and it['st'] == 'pending' and it['delivDate'] == '2026-12-15' and it['dispatched'] == 0, it)
        check('S1d due date shown', pg.evaluate("POS[0].dueFmt") == '2026-12-31')
        check('S1e ID pools for PO and lines filled', pg.evaluate("SB_ID_POOL['PO'].length") == 20 and pg.evaluate("SB_ID_POOL['POI'].length") == 20)
        pg.evaluate("showPage('inbox')"); settle(500)
        check('S2 inbox lists the server POs', pg.evaluate("document.body.innerText.includes('DEMO-PO-001')&&document.body.innerText.includes('DEMO-PO-002')"))

        # Add a PO manually through the screen
        pg.evaluate("openManual()"); settle(300)
        pg.select_option('#mc', 'CUS-001'); pg.fill('#mp', 'DEMO-PO-003'); pg.fill('#md', '2026-12-09'); pg.fill('#mdue', '2027-01-10')
        pg.fill('#mn-ic-0', 'DEMO-PRD-002'); pg.fill('#mn-d-0', 'Demo Product 2'); pg.fill('#mn-q-0', '25'); pg.fill('#mn-pr-0', '120')
        pg.evaluate("addManItem()"); settle(200)
        pg.fill('#mn-ic-1', 'DEMO-PRD-003'); pg.fill('#mn-d-1', 'Demo Product 3'); pg.fill('#mn-q-1', '8')
        pg.evaluate("subManual()"); pg.evaluate("save()"); settle(1500)
        po = DB("return d.purchase_orders.find(p=>p.po_no==='DEMO-PO-003')")
        check('S3 new PO saved on the server with a server ID', po and po['id'] == 'PO-0003' and po['customer_id'] == 'CUS-001' and po['due_date'] == '2027-01-10', po and (po['id'], po['customer_id']))
        lines = DB("return d.po_items.filter(i=>i.po_id==='PO-0003').map(i=>[i.id,i.line_no,i.item_code,i.qty,i.value,i.extra.price])")
        check('S3b both lines saved with server IDs, qty, value and price', len(lines) == 2 and lines[0][0] == 'POI-0004' and lines[0][3] == 25 and lines[0][4] == 3000 and lines[0][5] == 120 and lines[1][2] == 'DEMO-PRD-003', lines)
        check('S3c lines carry the product code key (code_norm)', DB("return d.po_items.find(i=>i.id==='POI-0005').code_norm") == 'demoprd003')

        # Duplicate PO number is still blocked by the screen
        pg.evaluate("openManual()"); settle(200)
        pg.select_option('#mc', 'CUS-002'); pg.fill('#mp', 'DEMO-PO-003'); pg.fill('#mdue', '2027-01-10'); pg.fill('#mn-ic-0', 'X'); pg.fill('#mn-d-0', 'X')
        pg.evaluate("subManual()"); settle(300)
        check('S4 duplicate PO number refused on screen', 'already exists' in pg.evaluate("qid('man-err').textContent") and DB("return d.purchase_orders.filter(p=>p.po_no==='DEMO-PO-003').length") == 1)
        pg.evaluate("closeM('m-manual')")

        # Discard a line, then undo
        pg.evaluate("discardItem('PO-0003','POI-0005');save()"); settle()
        r = DB("return d.po_items.find(i=>i.id==='POI-0005')")
        check('S5 discarding a line is saved (status + who/when)', r['status'] == 'discarded' and r['extra'].get('discardedBy') and r['version'] == 2, (r['status'], r['version']))
        pg.evaluate("undoItem('PO-0003','POI-0005');save()"); settle()
        check('S5b undo is saved', DB("return d.po_items.find(i=>i.id==='POI-0005').status") == 'pending')

        # Accept a line from stock path -> line accepted with its order id
        pg.evaluate("accModalState={poId:'PO-0001',itemId:'POI-0001'};accConfirmDirect();save()"); settle(1500)
        r = DB("return d.po_items.find(i=>i.id==='POI-0001')")
        check('S6 accepting a line is saved (status accepted, order id kept)', r['status'] == 'accepted' and r['extra'].get('oid'), (r['status'], r['extra'].get('oid')))
        check('S6b the order itself is created (still local until the Orders module)', pg.evaluate(f"orders.some(o=>o.id==='{r['extra'].get('oid')}')"))

        # Two people edit the same line: the second save is refused and the screen reloads
        DB("var x=d.po_items.find(i=>i.id==='POI-0003');x.qty=99;x.version+=1;localStorage.setItem('__mock_sb_db',JSON.stringify(d));")
        pg.evaluate("POS.find(p=>p.id==='PO-0002').items[0].qty=21;save()"); settle(1800)
        check('S7 stale edit refused; screen shows the other person\'s change', 'at the same time' in toasts() and pg.evaluate("POS.find(p=>p.id==='PO-0002').items[0].qty") == 99, toasts()[-150:])

        # Refresh: everything comes back from the server
        pg.reload(); settle(1800)
        pos2 = pg.evaluate("POS.map(p=>p.poNo+':'+p.items.length)")
        check('S8 after refresh the inbox matches the server', pos2 == ['DEMO-PO-003:2', 'DEMO-PO-002:1', 'DEMO-PO-001:2'], pos2)
        n0 = DB("return d.calls.length"); pg.evaluate("showPage('inbox')"); settle(500); pg.evaluate("save()"); settle(4500)
        sent = DB(f"return d.calls.slice({n0}).filter(x=>x.op==='update'||x.op==='insert')")
        check('S8b nothing re-sent after refresh (inbox opened, autosave ran)', len(sent) == 0, sent)
        before = len(app_errors); broken = []
        for pid in PAGES:
            try: pg.evaluate(f"showPage('{pid}')"); pg.wait_for_timeout(150)
            except Exception as e: broken.append(f'{pid}: {e}')
        check(f'S9 all {len(PAGES)} pages open as Admin without errors', not broken and len(app_errors) == before, broken or app_errors[before:])
        pg.evaluate('doLogout()'); settle(500)

        # Quality inspector: no access to sale orders
        login('ST-004', '4444')
        check('S10 Quality inspector sees no sale orders', pg.evaluate("POS.length") == 0)
        pg.evaluate("POS.push({id:'PO-X',poNo:'HACK',customerId:'CUS-001',customer:'Demo Customer 1',items:[]});save()"); settle(1500)
        check('S10b and cannot create one (refused by the server)', DB("return d.purchase_orders.some(p=>p.po_no==='HACK')") is False)
        pg.evaluate('doLogout()'); settle(400)

        # Production manager: can see and update
        login('ST-002', '2222')
        check('S11 Production manager sees all 3 POs', pg.evaluate("POS.length") == 3)
        pg.evaluate("discardItem('PO-0002','POI-0003');save()"); settle()
        check('S11b and can update a line', DB("return d.po_items.find(i=>i.id==='POI-0003').status") == 'discarded')
        pg.evaluate('save()'); stored = pg.evaluate("localStorage.getItem('suru_erp_v1')")
        pg.evaluate('doLogout()'); settle(400)
        b.close()
finally:
    srv.terminate()
check('ZERO app console errors', not app_errors, app_errors[:5])
print(f'\nEnvironment-only errors (blocked CDNs on test machine): {len(env_errors)}')
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
