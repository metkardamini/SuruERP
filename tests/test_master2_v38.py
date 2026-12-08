"""Master data 2 regression for build v38: products, BOM, routings, drawings, files in Storage, ID pools.
Headless Chromium; Supabase replaced by tests/mock_supabase.js (same rules as the real database).
Usage: python3 tests/test_master2_v38.py web/index.html"""
import os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright

html = os.path.abspath(sys.argv[1]); root, name = os.path.dirname(html), os.path.basename(html)
mock = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'mock_supabase.js'), encoding='utf-8').read()
src = open(html, encoding='utf-8').read()
PAGES = sorted(set(re.findall(r"onclick=\"showPage\('([a-z0-9_-]+)'\)\"", src)))
PDF = 'data:application/pdf;base64,JVBERi0xLjQKJcfsj6IKMSAwIG9iago8PC9UeXBlL0NhdGFsb2c+PgplbmRvYmoKdHJhaWxlcgo8PC9Sb290IDEgMCBSPj4KJSVFT0YK'
results = []
def check(n, cond, detail=''):
    results.append((n, bool(cond))); print(('PASS ' if cond else 'FAIL ') + n + (' — ' + str(detail) if detail else ''))

srv = subprocess.Popen(['python3', '-m', 'http.server', '8094'], cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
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
        pg.goto(f'http://localhost:8094/{name}'); pg.wait_for_timeout(1200)
        DB = lambda js: pg.evaluate("(()=>{var d=JSON.parse(localStorage.getItem('__mock_sb_db'));" + js + "})()")
        def login(sid, pin, tab='admin'):
            pg.evaluate(f"lsSetTab('{tab}')")
            sel, pe = ('#ls-user', '#ls-pin') if tab == 'admin' else ('#ls-prod-user', '#ls-prod-pin')
            pg.select_option(sel, sid); pg.fill(pe, pin); pg.evaluate('doLogin()'); pg.wait_for_timeout(1000)
        def toasts(): return pg.evaluate("Array.from(document.querySelectorAll('[class*=toast]')).map(e=>e.textContent).join(' | ')")
        def settle(ms=1000): pg.wait_for_timeout(ms)

        login('ST-001', '1111')
        check('P1 products loaded from server (3 demo, no old seed)', [x['partNo'] for x in pg.evaluate('partMaster')] == ['DEMO-PRD-001', 'DEMO-PRD-002', 'DEMO-PRD-003'] or pg.evaluate('partMaster.length') == 3, pg.evaluate('partMaster.map(p=>p.partNo)'))
        check('P1b ID pools filled from the server', all(len(pg.evaluate(f"SB_ID_POOL['{x}']")) == 20 for x in ['PT', 'BOM', 'RTG', 'DWG']))

        # Add a product through Product Master, with its mandatory drawing
        pg.evaluate("showPage('partmaster')"); settle(500)
        pg.evaluate("openProductHub()"); settle(300)
        pg.fill('#pm-code', 'DEMO-PRD-004'); pg.fill('#pm-name', 'Demo Product 4'); pg.fill('#pm-mat', 'SS316'); pg.fill('#pm-weight', '1.25')
        pg.evaluate(f"pmModalState.drawing={{dataUrl:'{PDF}',fileName:'demo 4 drawing.pdf',fileType:'application/pdf'}}")
        pg.evaluate('subProduct()'); settle(1500)
        row = DB("return d.products.find(p=>p.code_norm==='demoprd004')")
        check('P2 new product saved with a server ID', row and row['id'] == 'PT-0004', row and row['id'])
        check('P2b weight stored as a number', row and row['weight'] == 1.25, row and row['weight'])
        dwg = row and row['extra'].get('drawing')
        check('P3 drawing uploaded to Storage; database row keeps only its path', dwg and dwg.get('path', '').startswith('products/PT-0004/') and 'dataUrl' not in dwg, dwg)
        check('P3b file is in Storage', dwg and DB(f"return !!d.files['{dwg['path']}']"))

        # Duplicate Product Code from a screen that skips the local check (e.g. auto-created at PO acceptance)
        pg.evaluate("partMaster.unshift({id:takeId('PT'),partNo:'demo prd 001',name:'Dup',hasDwg:false,hasBOM:false});save()"); settle(1500)
        check('P4 database refuses a duplicate Product Code (different spelling)', not DB("return d.products.some(p=>p.name==='Dup')") and 'already exists' in toasts(), toasts()[-120:])
        check('P4b screen restored to the server list', not pg.evaluate("partMaster.some(p=>p.name==='Dup')"))

        # Edit
        pg.evaluate("var p=partMaster.find(x=>normCode(x.partNo)==='demoprd004');p.name='Demo Product 4A';p.hsn='7307';save()"); settle()
        row = DB("return d.products.find(p=>p.code_norm==='demoprd004')")
        check('P5 product edit saved (version 2)', row['name'] == 'Demo Product 4A' and row['hsn'] == '7307' and row['version'] == 2, (row['name'], row['version']))

        # BOM with a drawing file
        pg.evaluate(f"""bomEntries.push({{id:takeId('BOM'),partNo:'DEMO-PRD-004',name:'Demo Product 4A',desc:'Demo BOM',partType:'single',baseMat:'SS316',
            wastagePct:5,rate:'',route:'inhouse',vendor:'',rmSupply:'',materials:[{{stockItemId:'RM-1',partNo:'RM-SS316-RND-32',qtyPerPiece:0.4,unit:'kg'}}],components:[],consumables:[],
            dimensions:'',finishedSpec:{{weight:'1.25',weightUnit:'kg'}},drawing:{{dataUrl:'{PDF}',fileName:'bom.pdf',fileType:'application/pdf'}},revision:'REV.01',revisionHistory:[]}});save()""")
        settle(1500)
        brow = DB("return d.bom_entries[0]")
        check('P6 BOM saved with a server ID', brow and brow['id'] == 'BOM-001' and brow['wastage_pct'] == 5 and brow['materials'][0]['qtyPerPiece'] == 0.4, brow and brow['id'])
        check('P6b BOM drawing in Storage, finished spec kept', brow and brow['extra']['drawing'].get('path', '').startswith('bom_entries/') and brow['extra']['finishedSpec']['weight'] == '1.25')

        # Routing through the routing screen
        pg.evaluate("openAddRouting('DEMO-PRD-004')"); settle(300)
        pg.evaluate("rtgModalState.stages=[{stageId:'STG-002',stageName:'Cutting',type:'inhouse',hasQCAfter:false},{stageId:'STG-003',stageName:'CNC machining',type:'inhouse',hasQCAfter:true}];subRouting()")
        settle(1500)
        rrow = DB("return d.routings[0]")
        check('P7 routing saved (route version 1, server ID)', rrow and rrow['id'] == 'RTG-0001' and rrow['route_version'] == 1 and len(rrow['stages']) == 2, (rrow and (rrow['id'], rrow.get('route_version')), pg.evaluate("qid('rtg-err').textContent"), pg.evaluate("routings.map(r=>r.id+' '+r.productCode)"), toasts()[-200:]))
        check('P7b product linked to its routing', DB("return d.products.find(p=>p.code_norm==='demoprd004').routing_id") == 'RTG-0001')

        # Drawing register
        pg.evaluate("showPage('drawings')"); settle(400)
        pg.evaluate("openM('m-dwg')"); settle(200)
        pg.evaluate("setVal('di','DEMO-PRD-004');setVal('dc','CUST-DWG-9');setVal('ds','SURU-DWG-9');subDwg();save()"); settle()
        check('P8 drawing register entry saved', DB("return d.drawings.some(x=>x.id==='DWG-001'&&x.customer_ref==='CUST-DWG-9')"))

        # ID pool: IDs come from the server, and the pool refills itself in the background
        ids = pg.evaluate("Array.from({length:12},()=>takeId('PT'))"); settle(1000)
        pool = pg.evaluate("SB_ID_POOL['PT'].length")
        check('P9 12 product IDs at once: unique, server-issued, pool refilled', len(set(ids)) == 12 and all(re.match(r'^PT-\d{4}$', i) for i in ids) and pool >= 20, (ids[0], ids[-1], pool))
        fb = pg.evaluate("(()=>{var keep=SB_ID_POOL['PT'];SB_ID_POOL['PT']=[];SB_ID_POOL['PT']._filling=true;var a=[takeId('PT'),takeId('PT')];SB_ID_POOL['PT']=keep;return a;})()")
        check('P9b if the pool is ever empty, fallback IDs are still unique', fb[0] != fb[1] and fb[0].startswith('PT-L'), fb)

        # Browser storage
        pg.evaluate('save()'); stored = pg.evaluate("localStorage.getItem('suru_erp_v1')")
        check('P10 products/BOM/routings/drawings no longer stored in the browser', all(f'"{k}"' not in stored for k in ['partMaster', 'bomEntries', 'routings', 'drawings']))

        before = len(app_errors); broken = []
        for pid in PAGES:
            try: pg.evaluate(f"showPage('{pid}')"); pg.wait_for_timeout(150)
            except Exception as e: broken.append(f'{pid}: {e}')
        check(f'P11 all {len(PAGES)} pages open as Admin without errors', not broken and len(app_errors) == before, broken or app_errors[before:])

        # Reload: files come back as signed links
        pg.reload(); settle(1800)
        u = pg.evaluate("(partMaster.find(p=>normCode(p.partNo)==='demoprd004').drawing||{}).dataUrl||''")
        check('P12 after refresh, drawing opens via a signed Storage link', u.startswith('https://signed.example/'), u[:60])
        check('P12b signed links never written back to the database', 'signed.example' not in DB("return JSON.stringify(d.products)"))
        pg.evaluate('doLogout()'); settle(500)

        # Production staff cannot change products
        login('ST-003', '3333', 'prod')
        pg.evaluate("var p=partMaster.find(x=>normCode(x.partNo)==='demoprd004');if(p){p.name='Hacked';}save()"); settle(1500)
        check('P13 production staff cannot change products (refused, restored)', DB("return d.products.find(p=>p.code_norm==='demoprd004').name") == 'Demo Product 4A' and pg.evaluate("(partMaster.find(x=>normCode(x.partNo)==='demoprd004')||{}).name") == 'Demo Product 4A')
        pg.evaluate('doLogout()'); settle(400)
        b.close()
finally:
    srv.terminate()
check('ZERO app console errors', not app_errors, app_errors[:5])
print(f'\nEnvironment-only errors (blocked CDNs on test machine): {len(env_errors)}')
failed = [r for r in results if not r[1]]
print(f'RESULT: {len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
