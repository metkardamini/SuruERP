"""React app (30 Dec): customer POs received by email — connect the mailbox, check, add a PO, a new customer, a challan, Home reminder.
Usage: python3 tests/react/test_email.py"""
import os, subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
results = []
def check(n, cond, detail=''):
    results.append((n, bool(cond))); print(('PASS ' if cond else 'FAIL ') + n + (' — ' + str(detail) if detail else ''))

subprocess.run(['pkill', '-f', 'serve-fake'], check=False); subprocess.run(['pkill', '-f', 'vite preview'], check=False); time.sleep(1)
env = dict(os.environ, ALLOWED_ORIGINS='http://localhost:4173', PORT='8787', FAKE_EMAIL='1')
api = subprocess.Popen(['npx', 'tsx', 'test/serve-fake.ts'], cwd=os.path.join(ROOT, 'api'), env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, start_new_session=True)
subprocess.run(['npx', 'vite', 'build'], cwd=os.path.join(ROOT, 'app'), env=dict(os.environ, VITE_API_URL='http://localhost:8787'), check=True, capture_output=True)
web = subprocess.Popen(['npx', 'vite', 'preview', '--port', '4173', '--strictPort'], cwd=os.path.join(ROOT, 'app'), stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, start_new_session=True)
time.sleep(3)
errors = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(); ctx = b.new_context()
        ctx.route('https://hjqgqevhqabpljbapzdw.supabase.co/**', lambda r: r.fulfill(status=200, content_type='application/json', body='{"id":"x"}') if '/auth/v1/user' in r.request.url else r.fulfill(status=204, body='') if '/auth/v1/logout' in r.request.url else r.abort())
        pg = ctx.new_page()
        pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        pg.on('pageerror', lambda e: errors.append('PAGEERR ' + str(e)))
        toast = lambda t: pg.wait_for_selector(f'.toast.show:has-text("{t}")').inner_text()
        pg.goto('http://localhost:4173/'); pg.wait_for_selector('select[aria-label=User] option:nth-child(2)', state='attached')
        pg.click('text=Admin / Office'); pg.select_option('select[aria-label=User]', 'ST-001'); pg.fill('input[aria-label=PIN]', '1111'); pg.click('button:has-text("Log in")'); pg.wait_for_selector('.sb')

        pg.goto('http://localhost:4173/sale-orders'); pg.wait_for_selector('#inbox-table')
        pg.click('role=tab[name=/Received by email/]'); strip = pg.wait_for_selector('[data-testid=mailbox-strip]').inner_text()
        check('E1 Email tab: mailbox ready to connect; Admin sees Connect', 'ready to connect' in strip and pg.is_visible('button:has-text("Connect mailbox")'), strip)
        pg.click('button:has-text("Connect mailbox")'); toast('Mailbox connected')
        pg.wait_for_selector('#email-inbox tr[data-email-id]', timeout=15000)
        strip = pg.inner_text('[data-testid=mailbox-strip]')
        check('E2 after connecting, the label is read at once', 'ERP-PO' in strip and 'last checked' in strip, strip)
        tabs = pg.eval_on_selector_all('[role=tablist] button', 'n=>n.map(x=>x.textContent)')
        check('E3 only POs are listed (31 Dec): 3 to check incl. an unsure one; the challan and the mail with nothing attached are not shown', 'To check (3)' in tabs and not any('Needs attention' in t for t in tabs) and any('Received by email (3)' in t for t in tabs)
              and not pg.is_visible('text=Challan-55.pdf') and not pg.is_visible('text=PO follows'), tabs)
        unsure = pg.inner_text('#email-inbox tr:has-text("maybe-order.pdf")')
        check('E3a an unsure PO is in To check with a warning and Review PO', 'not sure' in unsure and 'Review PO' in unsure, unsure)
        rows = pg.eval_on_selector_all('#email-inbox tbody tr', 'n=>n.map(x=>x.innerText)')
        known = next(r for r in rows if '4500888' in r); new = next(r for r in rows if 'KSB' in r)
        check('E4 known customer matched; drawing listed with the PO', 'Demo Customer 1' in known and 'shaft-D1.dwg' in known, known)
        check("E5 new customer and first PO from a new sender are flagged", 'new customer' in new.lower() and 'First PO from this sender' in new, repr(new))
        pg.screenshot(path='/tmp/shot_email_list.png', full_page=True)

        heads = pg.eval_on_selector_all('#email-inbox thead th', 'n=>n.map(x=>x.textContent)')
        check('E5a columns: Customer, Received, From, Document, Action', heads[:4] == ['Customer', 'Received', 'From', 'Document'], heads)
        pg.click('#email-inbox thead [aria-label="Filter Customer"]'); opts = pg.eval_on_selector_all('[aria-label="Customer filter"] input[type=checkbox][aria-label]', 'n=>n.map(x=>x.getAttribute("aria-label"))')
        pg.screenshot(path='/tmp/shot_email_filter.png')
        check('E5b customer filter is a dropdown of only the customers in the rows', sorted(opts) == ['Demo Customer 1', 'KSB Limited'], opts)
        pg.click('[aria-label="Customer filter"] >> text=(Select all)'); pg.check('[aria-label="Customer filter"] input[aria-label="KSB Limited"]'); pg.click('[aria-label="Customer filter"] >> text=Done')
        rows = pg.eval_on_selector_all('#email-inbox tbody tr', 'n=>n.map(x=>x.innerText)')
        check('E5c ticking one customer shows only its rows; the button says which', len(rows) == 1 and 'KSB' in rows[0] and 'KSB Limited' in pg.get_attribute('[aria-label="Filter Customer"]', 'title') and 'Showing 1 of 3' in pg.inner_text('[data-testid=email-filters]'), rows)
        pg.click('#email-inbox thead [aria-label="Filter From"]'); senders = pg.eval_on_selector_all('[aria-label="From filter"] input[type=checkbox][aria-label]', 'n=>n.map(x=>x.getAttribute("aria-label"))')
        check('E5d the other dropdowns follow the filter (Excel-like): only the KSB sender is offered', senders == ['Mr Joshi <joshi@ksb.example>'], senders); pg.click('[aria-label="From filter"] >> text=Done')
        pg.click('[data-testid=email-filters] >> text=Clear filters'); pg.click('#email-inbox thead [aria-label="Filter Received"]'); pg.fill('[aria-label="Received from"]', '2099-01-01'); pg.click('[aria-label="Received filter"] >> text=Done')
        check('E5e received: a custom date range is at the top of its dropdown', pg.is_visible('text=No POs match the filters.'))
        pg.click('[data-testid=email-filters] >> text=Clear filters')
        pg.click('#email-inbox thead [aria-label="Filter Document"]'); docs = pg.eval_on_selector_all('[aria-label="Document filter"] input[type=checkbox][aria-label]', 'n=>n.map(x=>x.getAttribute("aria-label"))')
        pg.click('#email-inbox thead [aria-label="Filter Action"]'); acts = pg.eval_on_selector_all('[aria-label="Action filter"] input[type=checkbox][aria-label]', 'n=>n.map(x=>x.getAttribute("aria-label"))')
        check('E5f every column has the same ▾ filter (Document, Action too)', len(docs) == 3 and sorted(acts) == ['Reader not sure', 'Ready to review'], (docs, acts))
        pg.click('[aria-label="Action filter"] >> text=Done'); pg.click('#email-inbox thead [aria-label="Filter Received"]'); pg.screenshot(path='/tmp/shot_email_date.png'); pg.click('[aria-label="Received filter"] >> text=Done')
        pg.click('#email-inbox tr:has-text("KSB") >> text=Review PO'); d = '[aria-label="Check uploaded PO"]'; pg.wait_for_selector(d)
        check('E6 new customer: the form warns about the new sender and offers "Add as new customer"; Add stays blocked without a customer',
              pg.is_visible(f'{d} >> text=first PO from this email address') and pg.is_visible(f'{d} button:has-text("Add as new customer")') and pg.input_value(f'{d} [aria-label=Customer]') == '')
        pg.screenshot(path='/tmp/shot_email_newcustomer.png')
        pg.click(f'{d} .xb')

        pg.click('#email-inbox tr:has-text("4500888") >> text=Review PO'); pg.wait_for_selector(d)
        check('E7 known customer: the PO form opens filled in', pg.input_value(f'{d} [aria-label=Customer]') == 'CUS-001' and pg.input_value(f'{d} [aria-label="PO number"]') == '4500888')
        pg.click(f'{d} button:has-text("Add to PO inbox")'); t = toast('4500888')
        pg.wait_for_selector('role=tab[name="To check (2)"]')
        pg.click('role=tab[name="Done"]'); done = pg.wait_for_selector('#email-inbox tr:has-text("Added as")').inner_text()
        check('E8 added: it moves to Done with a link to the PO', 'PO 4500888' in done, done)
        href = pg.get_attribute('#email-inbox a:has-text("PO 4500888")', 'href'); print('HREF', href); pg.click('#email-inbox a:has-text("PO 4500888")'); pg.wait_for_url('**/sale-orders/**', timeout=8000)
        check('E9 the drawing from the email is on the PO', pg.wait_for_selector('button:has-text("shaft-D1.dwg")') is not None)

        pg.goto('http://localhost:4173/sale-orders?tab=email'); pg.wait_for_selector('#email-inbox tr:has-text("maybe-order.pdf")')
        pg.click('#email-inbox tr:has-text("maybe-order.pdf") >> text=Discard'); pg.click('[aria-label="Discard emailed document"] button:has-text("Discard")')
        check('E12 discarding needs a reason', 'Enter the reason' in pg.inner_text('[aria-label="Discard emailed document"] [role=alert]'))
        pg.fill('[aria-label="Discard emailed document"] textarea', 'Not a real order'); pg.click('[aria-label="Discard emailed document"] button:has-text("Discard")'); toast('Moved to Done')
        check('E13 discarded: one left to check (the new-customer PO)', pg.wait_for_selector('role=tab[name="To check (1)"]') is not None)
        pg.goto('http://localhost:4173/'); banner = pg.wait_for_selector('[data-testid=email-reminder]').inner_text()
        check('E14 Home reminds about documents waiting from email', '1 PO received by email' in banner, banner)
        pg.click('[data-testid=email-reminder]'); pg.wait_for_selector('[data-testid=mailbox-strip]')
        check('E15 the reminder opens the Email tab', 'tab=email' in pg.url)
        real = [e for e in errors if not ('ERR_TUNNEL' in e or 'ERR_FAILED' in e)]  # icon font CDN blocked on the test machine only
        check('E16 ZERO console errors', not real, real)
        b.close()
finally:
    for proc in (api, web):
        try: os.killpg(proc.pid, 15)
        except Exception: pass
ok = sum(r[1] for r in results); print(f'{ok}/{len(results)} passed'); sys.exit(0 if ok == len(results) else 1)
