# Suru ERP rebuild log

Running log of the React + Node rebuild: what was built each day, choices made on Damini's behalf, and open questions.
Newest entry first.

## 17 Dec 2026 — Security and release hardening (migration 026)

Came out of comparing the ERP with Odoo and Zoho. **Order of going live: migration 026 first, then push `main`.** Between the two, nobody can sign in.

| Gap | Fix |
|---|---|
| 4-digit PINs could be tried one by one straight at Supabase | Each login now has a long random password nobody sees. `staff_login()` checks the PIN, and every 5th wrong try locks that person (15, 30, then 60 minutes). Sign-in goes through `POST /api/public/login`. PINs stay the same. Admin unlocks by setting a new PIN, which also ends that person's open sessions |
| Some roles could write straight into orders, stock and dispatch tables | 22 transaction tables are written only by the business functions. Six steps the API used to write directly became functions (PO contact, PO file, RM order edit / cancel, dispatch details, delete draft dispatch). RM item, tool and staff screens can save only their own columns |
| Lists stop at 1,000 rows without saying so | `api/src/lib/paging.ts` reads every list to the end |
| No request limits | Per person: 600 calls a minute, 30 PO readings in 10 minutes. Per address: 40 logins a minute |
| Faults were invisible | One log line per request with a request ID; database faults no longer show technical text to users; a crashed screen shows a message and reports itself |
| Nothing ran the tests before release | GitHub "Release checks": code rules (ESLint), types, API tests, database checks on a real Postgres, all browser suites. Render deploys `main` only when they pass |

Database checks 004, 007, 008, 011 and 012 had gone stale (they tested rules from before migrations 020 and 025); updated to the current rules. New: `supabase/tests/013_security_hardening_checks.sql`.

**Consequence:** the old single-file ERP (`web/`) and the frozen Netlify site can no longer sign in to this database.

**Not done:** staging copy, background job queue (comes with email/SMS), splitting the app bundle (894 kB), firewall on an own domain, one copy per customer.

## 17 Dec 2026 — Damini's answers to the six open questions (migration 025)

| # | Decision | Where |
|---|---|---|
| 1 | No production until the bill of material is declared | `start_production` refuses `NO_BOM` (assemblies and vendor-supplied RM excepted); `_has_bom()` |
| 2 | PO number unique per customer, not across customers | `po_duplicate_of(po_no, customer_id)`; `create_purchase_order`; PO reading flags a duplicate only for the matched customer |
| 3 | Dispatch documents needed to confirm a dispatch | `confirm_dispatch` refuses `NO_DOCUMENTS`; shipment window says so; Confirm asks to save unsaved documents first |
| 4 | Orders waiting on RM (and orders with no BOM) stay in the Production queue, Start greyed out with the reason | `GET /api/production-queue` adds `startBlock`; `codes_without_bom()` (callable by signed-in users) |
| 5 | Rework orders take raw material from the BOM (BR-RWK-004) | `decide_rework` leaves `rm_issued` false, so the first stage start runs the normal RM check / shortfall choices |
| 6 | Operator optional when a planner starts a stage | Start stage window only (the database already allowed it) |

Live DB: 025 applied 17 Dec after approval; checks: functions present, rights (helpers private), PO duplicate per customer verified on live data, no open order currently lacks a BOM.
Tests: API 218/218; browser suites all green incl. new `tests/react/test_decisions_15dec.py` (8/8). Fake DB now seeds BOMs for the two demo products.

## 15 Dec 2026 — Upload a customer PO, read automatically (moved up: needed for go-live)

**What works**
- Sale Orders → **Upload PO**: drop a PDF or a photo of the customer's PO. Claude reads the customer, PO number, PO date, due date,
  plant, buyer contact and every line (item code, description, qty, unit, unit price, delivery date, drawing ref), using the same
  instructions as the original ERP (KSB layout, day-first dates, every page).
- The PO form then opens **filled in for checking**. Nothing is saved until the person presses Add. It shows:
  the customer matched to the customer master (exact, near match to confirm, or several to pick from; "Ltd / Pvt / India" ignored);
  item codes matched to Product Codes (leading zeros and customer codes in product aliases map to our code); "New Product Code" for
  unknown items; when each item was last ordered (PO, date, qty, price); and a note when the PO number is already in the inbox.
- Saving an uploaded PO whose number exists marks it **Re-received** (compare with the earlier copy), as the original. Typing a
  duplicate by hand is still refused.
- The customer's original file is kept with the PO ("Customer's PO" on the PO detail screen).
- If reading fails (bad scan) or isn't set up, the form opens empty with the file attached, so work never stops.
- Reading runs on the server; the key never reaches the browser (the original ERP sent it from the browser).

**Needs Damini:** add `ANTHROPIC_API_KEY` in Render → suru-erp-api → Environment. Model: `claude-sonnet-5-5` (setting `ANTHROPIC_MODEL`).

**Tests:** API 214/214 (new `poread.test.ts`, 5 tests). Browser: all 17 suites pass, new `test_po_upload.py` 8/8 (reading is a
stand-in in tests). Not yet tried on real customer PDFs — please upload a KSB, Sulzer and a scanned PO once the key is set.

## For 15 Dec — start here

Every scheduled day (9–14 Dec) is on `main`, tested, and its database changes are live on Supabase (migrations up to 024).
Sign in with the demo PINs. Suggested first try for each day:

| Day | Module | Try this first |
| --- | --- | --- |
| 9 Dec | Login, menu by role, Customer master | Sign in as Admin, add a customer with a wrong GST number (refused with the original message), then a correct one. Sign in as Demo Staff 3: the menu shows only Home and Production. |
| 10 Dec | Database business functions + first pass of every screen | Accept a PO line in-house and take it all the way: stages → QC → final inspection → dispatch → freeze. Each step is one all-or-nothing database step. |
| 11 Dec | Admin masters | As Purchase, try to add a vendor (refused, Admin only) and edit one with bank details. In Operation Master rename "Cutting": Demo Staff 3 still sees Cutting work. |
| 12 Dec | Product data | Add a product without a drawing (refused), then with one: it appears in the Drawing register. Edit a BOM as Production Manager (read-only) and as Admin (new revision, history kept). |
| 13 Dec | Sale Orders | Add a PO by hand with a PO number that already exists, written differently ("45-00001" vs "4500001"): refused. Discard a line and Undo it. Accept a line as an assembly and press "Check component stock". |
| 14 Dec | Production | As Admin open the Production queue: move an order up, press Start (you must pick the operator). Then sign in as Demo Staff 3 in another browser: they see only Cutting work in your order and start it without picking anyone. On the dashboard, click the highlight buttons (At risk, On hold, Waiting on RM, Vendor late, Waiting for QC). |

**Every open question from the week, in one list**
1. **Plan sheet, 10 Dec row** still says Blocked. Its functions (migration 016) are live and every later day runs on them: please change it to Done when you have checked (13 Dec).
2. **No production without a BOM?** BR-BOM-006 / TC-BOM-002 say planning needs a BOM; today an order with no BOM can start and is marked "record RM by hand" (10 Dec, 12 Dec).
3. **Dispatch documents:** should confirming a dispatch need the uploaded documents (TC-DSP-003), or only freezing it, as today (10 Dec)?
4. **Rework and raw material (BR-RWK-004):** should a rework order issue raw material from the BOM like a new order? Today it uses none (10 Dec).
5. **BR-MFG-017** (stage-level quantity override after "Start partial") is still an unconfirmed assumption and is not built. Keep it out (10 Dec, 14 Dec)?
6. **Purchase adding vendors:** BR-PROC-004 says Admin only, so Purchase can edit but not add. Is that right (11 Dec)?
7. **Staff Master:** do you want "edit stages / change role" for an existing person? The original has none. Today you add a new person instead (11 Dec).
8. **Logo upload** on Organization Profile is still waiting, as agreed (11 Dec).
9. **BOM editing by Production Manager:** BR-BOM-001 says Admin / PPC only, so Production Manager can't. Is that right (12 Dec)?
10. **No PPC person in the live database yet.** Until one is added, only Admin can edit BOMs (12 Dec).
11. **PO numbers:** unique across all customers (today) or only per customer (13 Dec)?
12. **Undo an accepted PO line from the inbox?** Today you cancel the order from the order window instead (13 Dec).
13. **Operator when a planner starts a stage** (14 Dec): picking the operator is required whenever production staff exist. OK, or should it be optional?
14. **Orders waiting on raw material are left out of the Production queue** (BR-MFG-016, SCN-036). They show on the dashboard. Your v39 file showed them in the queue with Start greyed out. Which do you want (14 Dec)?
15. **Skipping a stage with a reason** (original "Reason for skipping") is not rebuilt, because BR-WF-001 says stages can't be bypassed and the database refuses it. Do you still need it, e.g. Admin-only with a reason (14 Dec)?
16. **Produce+** (planning more than the PO quantity from the queue) is not rebuilt. Extra pieces go into finished goods with a reason, as decided on 10 Dec. Needed (14 Dec)?
17. **Assembly components grouped in the queue** (original: one row per assembly with its parts) is not rebuilt. Each component order is its own row. Needed (14 Dec)?
18. **Only one production staff member on live** (Demo Staff 3: Cutting, CNC machining). Add real shop-floor staff and their stages before UAT (14 Dec).

## 14 Dec 2026 — Production (dashboard and queue), second pass

**Where it started:** both screens were built on 10 Dec. Today was a second pass against the original ERP (renderOrders,
renderProdQueue, openStage / subStage), the business rules and the build rules.

**What works now**
- **Production queue, per stage.** Filter buttons for each stage, with counts. Production staff see only their own stages.
  Planners (Admin, Production Manager, PPC) see every stage, with up / down arrows to set the order the shop floor works in. The order is
  saved and everyone sees it. New orders slot in by express first, then due date, as in the original. Express rows are highlighted.
  Due dates are coloured: late is red, within 14 days amber.
- **Held orders stay in the queue** with their reason, and a planner can Resume them right there (as the original). Production staff see
  "PPC must resume it".
- **Orders waiting on raw material are not in the queue** until procurement confirms the RM (BR-MFG-016, SCN-036). They are on the
  dashboard's "Partial / Waiting on RM" tab.
- **Operator.** When production staff start a stage, they are its operator. When a planner starts it, they pick the operator from the staff
  assigned to that stage, or from all production staff if nobody is assigned to it (as the original). The operator shows on the queue
  row, the order's stages and the activity log.
- **Two people at once.** Every start, complete, send and receive carries the version the person loaded. If someone else moved the stage on
  meanwhile, the save is refused with "Someone else changed this stage at the same time. Reload and make your change again." The window
  stays open so the message can be read; closing it reloads the list. The queue no longer refreshes in the background while a window is
  open, so the row can't vanish under the person typing.
- **Forms mark the field in error:** good quantity when the numbers don't add up, reason when there are rejected pieces, challan number,
  return date, quantity received back, operator.
- **Production dashboard:**
  - **Progress bar per order**: stages done out of total, from the database.
  - **"Next action" column** (BR-WF-003, BR-DB-002): what holds the order up, who must act, and what to do next. For example
    "Waiting for QC after CNC machining · QC · Inspect CNC machining", "Vendor late: … was due back … · Procurement · Chase the vendor",
    "On hold: … · PPC · Resume the order".
  - **"At risk"** uses the original rule: 3 days or less left and under 80 % done, or 1 day or less and not finished.
  - **Days at the current stage.**
  - **Highlight buttons** (BR-DB-003/004): At risk, On hold, Waiting on RM, Vendor late, Waiting for QC / rework, each with its count.
    Click one to see exactly those orders.
  - The order window shows the same "Blocked / Next" line.
- **Send to vendor** is now offered to Procurement too, and **Receive back** to stores / inward, if they can open the screen. The database
  already allowed them. Production staff can do neither.
- Database: migrations 023 and 024 applied to Supabase (add / replace only). 024 fixes a gap found by today's own tests: a planner could
  name themselves as operator. Details in `docs/database.md` → "Production, second pass".

**Tests:**
- Database: 20/20 PASS on live (`012_production_2_checks.sql`).
- API: 209/209. New `production.test.ts`, 11 tests: happy path, every validation, refused roles, stale 409, dashboard and queue. The old
  stage tests moved into it from `orders.test.ts`. `qc.test.ts` and `jobwork.test.ts` now send the version.
- Browser: 229/229 across all 16 browser tests. `test_production.py` was rewritten: 29/29, zero console errors besides the 1 refusal it
  causes on purpose (the stale save). `test_qc.py` now picks the operator.
- Typecheck: clean.
- Security check: nothing new beyond the usual "callable by signed-in users" note on today's 5 functions (they check roles inside). The
  internal helper can't be called directly.

**Scenario workbooks for this module**
| Scenario | Covered by |
| --- | --- |
| SCN-002 new single part in-house (stages) | API PR1, database S3–S6 / P2, browser PQ7–PQ14 |
| SCN-003 / TC-MFG-005 RM shortage at start | API OR3 (refused, then Hold / Partial / Override), database 008 A6/A12–A22; the choice window from the order window (10 Dec) |
| SCN-004 outsourced stage, vendor return, QC | API PR2/PR4, database P3–P6 |
| SCN-014 / TC-ALT-002 vendor delay | API PD2 ("Vendor late" next action), dashboard highlight; no e-mail / SMS alert yet |
| SCN-020 / TC-PO-005 / TC-PO-006 hold with reason, progress blocked | API OR4/PR6, browser PD3–PD5, PQ1 |
| TC-WF-003 resume returns to the same state | API OR4, browser PQ1 (resume from the queue) |
| TC-WF-001 skip a workflow step | API PR2 (`previous_stage_open`), database 008 |
| SCN-036 linked "waiting on RM" order not in the queue | API PD3 |
| SCN-033 / 034 / 035 Hold / Start partial / Override | API OR3, database 008 (unchanged today) |
| TC-PO-004 production before acceptance | Orders exist only after acceptance; the queue lists only accepted orders (API PQ1) |
| BR-WF-003, BR-DB-002/003/004 blocking reason, highlights, drill-down | API PD1/PD2/PR6, browser PD1/PD2/PD5/PD6 |
| TC-MFG-004 / SCN-015 surplus | Not on these screens: a stage can't report more than came in (API PR2); extra pieces go to FG with a reason (10 Dec) |
| TC-MFG-001 / TC-MFG-002 process order with / without routing | PO acceptance (13 Dec tests) |

**Choices made on your behalf**
1. **The queue is per stage**, as today's brief says, not the original's "release to production" list. Starting the first stage issues
   the raw material: same rule as the original's Start, done in the database.
2. **Waiting-on-RM orders are left out of the queue** (BR-MFG-016 and SCN-036), unlike your v39 file. See question 14.
3. **Up / down arrows instead of drag-and-drop** for the queue order. It's the same idea and also works on a tablet. Only planners can do it,
   as the original.
4. **Operator is required when a planner starts a stage** and production staff exist. If there are no production staff at all, the stage is
   recorded under the planner.
5. **"Vendor late"** means the expected return date has passed and the work isn't back.
6. **Stage skipping** and **Produce+** are not rebuilt (questions 15–16).
7. Every stage action now needs the version the person loaded; anything calling the old way is refused with a plain message.

**Questions for you:** 13–18 in the list above.

## 13 Dec 2026 — Sale Orders (PO inbox), second pass

**Where it started:** the PO inbox, Add PO and Accept screens were built on 10 Dec. Today was a second pass against the original
ERP (renderInbox, checkPODuplicate, subManual, the Accept window) and the build rules.

**What works now**
- **Inbox in sections, as the original:** *New POs — waiting for review* (New / Pending / Discussing lines), *Accepted — in process*
  (with the order and its production status), and a separate, collapsible *Re-received POs* section for copies of a PO number that
  arrive again, each with "compare". A line on a PO nobody has opened yet shows **New**; once someone opens the PO it shows **Pending**.
  Tiles, search, Export and Discarded (PO history) work as before; clicking a PO number opens the PO.
- **PO detail screen (new):** PO header (dates, plant, how it was entered, value of open lines, contact with edit), every line including
  discarded ones (line no., price, value, drawing ref, partial dispatch, discussion note, discard reason and who/when, FG override reason,
  order and its status) and the same actions as the inbox. Re-received copies link to the earlier copy and the comparison.
- **Add PO manually:** the PO and all its lines are now saved together by the database (before: one save per line from the API, so a
  failure half-way left a PO with some lines). Line number, partial-dispatch tick and contact email added. The original checks and words:
  "Select customer, enter PO number and due date.", "Item code is required for line items: 10, 30." (the item-code box is marked red),
  "Add at least one line item.". Empty rows are ignored.
- **Duplicate PO number refused** (BR-PO-001/003, TC-PO-002), in any spelling ("45-00001" = "4500001") and for any customer, with the
  original advice to upload the revised PDF instead. **Before today the API accepted it and silently made it a "re-received" PO.**
  The number becomes free again if every line of the earlier PO was discarded (as the original).
- **Discard and Undo** (with reason, who and when); Undo brings the line back to Pending.
- **Acceptance:** FG-only, in-house with stages (any stage can go to a vendor), outsourced (vendor, expected return date, who supplies RM),
  express, acceptance notes, and now **Single part / Assembly**: for an assembly you list the components (pre-filled from the BOM) and
  "Check component stock" shows, per component, free finished goods, what is needed and what is short, and how many assemblies can be
  built now (SCN-005/006). The FG override reason and the acceptance are saved together (before: two separate saves). Checks show one at
  a time with the original words ("Select a vendor.", "Enter expected return date.", …) and mark the field.
- **Two people at once:** every line action and the contact edit carry the version the user loaded; if someone else changed the line
  meanwhile, the save is refused with "Someone else changed this PO line at the same time. Reload and make your change again."
- Fixed on the way: an empty price was saved as ₹0 (line value ₹0); it now stays empty.
- Database: migrations 021 and 022 applied to Supabase (add / replace only). Details in `docs/database.md` → "Sale Orders, second pass".

**Tests:** database 29/29 PASS on live (`011_sale_orders_2_checks.sql`); API 203/203 (`sales.test.ts` rewritten, 40 tests); browser
215/215 across all 16 browser tests (new `test_sale_orders.py` 24/24, zero console errors besides the 2 refusals it causes on purpose —
duplicate PO number and stale save; `test_sales.py` 20/20 updated for the duplicate rule and Undo); typecheck clean. Security check: one
new finding from today's own migration (two internal helpers callable by any signed-in user) — fixed by migration 022 and covered by checks
H1–H2. Nothing else new.

**Scenario workbooks for this module**
| Scenario | Covered by |
| --- | --- |
| TC-PO-001 accept valid PO | API SL3/SL4, database A4, browser O12/O16/O18 |
| TC-PO-002 duplicate PO | API SO3/SO3a, database D1/D4, browser O6, test_sales S19 |
| TC-PO-003 PO revision received | Re-received copy + line-by-line compare: API SO3b, database D2/D3, browser O2/O3. A revision can only arrive by upload, which comes on 19 Dec |
| TC-PO-004 production before acceptance blocked | Orders exist only after acceptance (database 008, 10 Dec); production screens tomorrow |
| SCN-022 PO revision → difference report | API SO3b, browser O3 |
| SCN-001 existing FG available | API SL3, browser O12 |
| SCN-002 new single part in-house | API SL9, database A4, browser test_sales S11 |
| SCN-004 outsourced product | API SL8, database A6, browser O17/O18 |
| SCN-005 / SCN-006 assembly, all / part of components available | API SL10/SL11, browser O14/O15 (acceptance check only; building assemblies is the order window, 10 Dec) |
| SCN-007 historical routing reused | Accept window pre-fills the active routing (10 Dec); API SL9 |
| SCN-054 RM not deducted at acceptance | database 008 (10 Dec), unchanged |
| TC-PO-005 / 006 hold (with reason) | Order window (database 008, 10 Dec); not part of the inbox |

**Choices made on your behalf**
1. **Duplicate PO number is checked across all customers**, as the original and BR-PO-001 ("every PO must have a unique PO number"),
   ignoring capitals, spaces, dashes and leading zeros. If two customers can really use the same PO number, tell me and I'll make it per customer.
2. **Manual entry never creates a "re-received" PO** (as the original): a revised copy comes in through PDF upload (19 Dec), which the
   database already handles. Until then there is no screen that creates a re-received PO.
3. **Discard is available on Pending lines too** (the original only offered it after "Discuss"). The database allowed it already and the
   duplicate-PO rule needs it (discard every line of a mistaken PO to free its number).
4. **"New" means nobody has opened the PO yet** (opening the PO detail marks it for everyone), not per person. POs entered before today
   count as opened.
5. Acceptance defaults to **Single part**, or Assembly when the BOM says so (the original made you pick each time).
6. Assembly acceptance only lists the components and checks their stock; component orders are planned from the order afterwards, as in
   the existing order window (the original's per-component declaration screen is not rebuilt).
7. Line numbers default to 10, 20, 30 … (SAP style, as the 10 Dec build) and can be typed; the Process Order ID uses them
   (e.g. `4500001-10-DEMOPRD001`).

**Questions for you**
1. Choice 1: is a PO number unique across all customers, or only per customer?
2. Should an accepted line be undoable from the inbox (the original removed the order)? Today an accepted line is cancelled from the order
   window (cancel order), which puts the line back to Pending with the impact shown.
3. The 10 Dec "Database business functions" row in the plan sheet is still "Blocked"; its functions are live and today's work runs on them.
   Change it to Done when you have checked.

## 12 Dec 2026 — Product data (Product master, BOM, Routing, Drawing register)

**Where it started:** these screens were already built on 10 Dec (no log entry that day). Today was a second pass against the
business rules and the build rules, fixing the gaps below.

**What works now**
- **New product needs its drawing (BR-PROD-004/005).** The Add product window has a Drawing section (type, number, revision, file).
  Saving without a drawing file is refused with the original ERP message. The product and its drawing are saved together, and the
  drawing appears in the Drawing register straight away (rev A / 01, current).
- **Product Code is unique in any spelling** — spaces, dashes, capitals and leading zeros ("058221" = "58221"). The message names the
  existing product. HSN message now matches the original ("should be 4 to 8 digits, numbers only").
- **BOM: only Admin and PPC can create or change it (BR-BOM-001).** Production Manager and others see the BOM read-only with a note.
  Each save is one step: first save REV.01, every later save the next revision with the old one kept in history (who / when / what /
  which order had it locked). 800 grams is stored as 0.8 kg; mm for a kg item is refused. A BOM in use by an order in production asks
  for confirmation and then makes a new revision; earlier revisions can't be changed or deleted, even directly in the database.
- **Routing:** a routing locked by an order (at PO acceptance) now shows as **Locked** and can't be edited — before, the screen only knew
  about locks made by hand, so an order-locked routing could still be edited. Saving after a lock makes the next version; the old one
  stays in history as Locked. Routing versions can't be deleted. Vendors on outsourced stages must exist in Vendor management.
- **Drawing register:** a new revision now needs its file; registering it, superseding the old revision and updating the product's
  drawing number happen together.
- **File uploads (all screens):** the API checks the file and gives the browser a short-lived signed upload link; the file goes straight
  to the private bucket, only its path is kept. (Before, files passed through the API server.)
- Database: migration 020 applied to Supabase (add / replace only). Details in `docs/database.md` → "Product data".

**Tests:** database 39/39 PASS on live (`010_product_data_checks.sql`); API 182/182 (`products.test.ts` rewritten, 32 tests; 2 new
signed-upload tests in `files.test.ts`); browser 191/191 across all 15 browser tests (`test_products.py` 22/22, zero console errors
besides the 2 refusals it causes on purpose); typecheck clean. Security advisors: nothing new (the six new functions show the usual
"callable by signed-in users" note; they check roles inside).

**Scenario workbooks for this module**
| Scenario | Covered by |
| --- | --- |
| TC-PROD-001 create product with drawing | API PM2, database P4, browser P4/P4b |
| TC-PROD-002 product without drawing blocked | API PM4, database P2, browser P3a |
| TC-PROD-003 upload large attachment | API FL4/FL5 (up to 20 MB accepted, larger refused); product documents in browser test_files |
| TC-BOM-001 PPC creates BOM | API BM1/BM8 (PPC allowed, Production Manager refused), database B4/B14, browser P7/P18 |
| TC-BOM-003 edit locked BOM | API BM6, database B7–B9 (needs confirmation → new revision; direct edit refused) |
| TC-BOM-004 zero RM quantity | API BM5, database B1 |
| SCN-028 BOM unit mismatch / conversion | API BM1/BM4, database B2/B4, browser P7 |
| SCN-007 / TC-MFG-003 reuse historical routing | browser P12–P13 (new version starts from the previous stages); PO acceptance re-uses the active routing (10 Dec, 008 A5) |
| SCN-008 modify historical routing → new version | API RT3/RT4, database R7/R8, browser P13 |
| SCN-057 HSN 4–8 digits | API PM5 (product side) |
| TC-BOM-002 planning without BOM blocked | **Not built** — see question 2 of 10 Dec (orders can still start without a BOM) |

**Choices made on your behalf**
1. **BR-BOM-001 is followed strictly:** Admin and PPC create / change BOMs. Production Manager has the Product data area but now sees BOMs
   read-only. Routings and products stay open to anyone with Product data (or Sale Order) access, as before.
2. A new product's drawing number defaults to the customer / Suru drawing number typed on the form, else the Product Code; revision
   defaults to "01".
3. Registering a drawing revision now needs the file (BR-PROD-005). Before, a revision could be registered without one.
4. A routing locked by hand stays the product's current routing (so the next PO acceptance still uses it). This also avoids a database
   error that would have happened when accepting a PO for a product whose only routing had been locked by hand.
5. Routing versions and BOMs can't be deleted (history must stay, BR-BOM-012 / BR-RTG-008).
6. Units the conversion table doesn't know are refused (the original ERP stored them as typed). Same table as PO acceptance uses.

**Questions for you**
1. Should Production Manager also be able to create / change BOMs? BR-BOM-001 says Admin / PPC only, so today they can't.
2. There is no PPC person in the live database yet, so on live only Admin can edit BOMs until a PPC staff member is added.
3. TC-BOM-002 / BR-BOM-006 (no production without a BOM) is still open from 10 Dec.

## 11 Dec 2026 — Admin masters (Suppliers, Organization Profile, Operation Master, Roles & Permissions, Staff)

**Where it started:** these five screens were already built on 9 Dec (commit 3598dbb). Today was a second pass against the
business rules and the build rules, fixing the gaps below. Note: the rest of the app (Products, Sale Orders, Production, QC, RM,
FG / Dispatch, Tools, History, Job work) was also built on 10 Dec in commits that have no entry in this log.

**What works now**
- **Vendors:** Admin adds vendors; Admin and Purchase edit them. A vendor and its bank details are saved together — either both
  are saved or neither. Bank details are visible only to Admin and Purchase (other roles don't see the fields). Clearing all bank
  fields removes them. Vendor code must be unique (ignoring capitals and spaces) and the Code field is highlighted. GST / PAN /
  IFSC / email / phone checks use the original ERP messages. If someone else saved the vendor first, the save is refused with
  "reload and try again". Purchase now has **Vendor management** in the Masters menu (they could not open it before).
- **Operation Master:** renaming a stage keeps the production staff assigned to it (before, a rename silently took the stage
  away from them, so they could no longer work on new orders at that stage). Moving a stage up / down is saved in one step.
  Duplicate names, blank names and stale saves are refused with clear messages.
- **Roles & Permissions:** Admin only, in the menu, the Admin hub and the database. Before, anyone given the "Admin hub" area could
  open it and give themselves every area.
- **Organization Profile, Staff** (add with role + stages, set / reset PIN, deactivate): unchanged and re-tested.
- Admin hub: the Drawing register tile now opens the Drawing register (it said "coming soon").
- Database: migrations 018 and 019 applied to Supabase (add / replace only). Details in `docs/database.md` → "Admin masters".

**Tests:** database 22/22 PASS on live (`009_admin_masters_checks.sql`); API 170/170 (new `admin_masters.test.ts`, 25 tests);
browser 187/187 across all 15 browser tests (new `test_admin_masters.py` 15/15, zero console errors besides the 5 refusals it
causes on purpose); typecheck clean. Security advisors: nothing new (the three new functions show the usual "callable by
signed-in users" note; they check roles inside).

**Scenario workbooks for this module:** TC-PROC-003 (Procurement adding a vendor is blocked) — covered (API M1b, database P1–P2,
browser M1b). SCN-043 / TC-PROC-002 (vendor suggested from its materials list) — covered by the 10 Dec functions (008 A15), not a
screen today. The workbooks have no other Admin-master scenarios; BR-VAL-001 (shared GST / PAN / IFSC / email / phone checks) is
covered by API M2 and browser M2–M3.

**Choices made on your behalf**
1. **BR-PROC-004 "Vendor creation is Admin-only"** is followed: Purchase can edit vendors and their bank details but cannot add
   one. Today's brief said bank details are for Admin and Purchase; that stays true.
2. Purchase reaches Vendors from the Masters menu; Admin still opens it from the Admin hub tile, as in the original.
3. Renaming a stage moves staff assignments to the new name; existing orders keep the old name (they were planned with it).
4. Roles & Permissions is Admin-only even if Admin ticks "Admin hub" for another role.
5. Vendor code uniqueness ignores capitals and spaces ("SUP-01" and " sup-01 " are the same vendor).

**Status of the 10 Dec database work:** the 016 business functions are live on Supabase (the security advisor lists them and
`batch_counters` exists) even though 016 is not in Supabase's migration list — it looks like it was pasted into the SQL editor.
Nothing to do unless you want the migration list tidy.

**Questions for you**
1. Should Purchase also be able to **add** vendors? BR-PROC-004 says Admin only, so today they can't.
2. Staff Master has no "edit stages / change role" for an existing person (the original ERP doesn't either). Do you want it?
3. Logo upload on Organization Profile is still waiting (as agreed for today).

## 10 Dec 2026 — Database redesign, part 2: business functions + full SQL test suite

**Built**
- Migration `016_business_functions_2.sql`: the remaining business steps as all-or-nothing database functions
  (full guide in `docs/database.md` → "Business functions, part 2"):
  - Sale Orders: `accept_po_line` (re-done: FG check + override, batch ID, Process Order ID, in-house stages that may be outsourced,
    product + routing auto-created and locked, routing history, RM shortfall flag), `set_fg_override`, `discuss_po_line`,
    `hold_order` / `resume_order`, `order_cancel_impact`, `cancel_order` (re-done: partial dispatch, linked orders, draft RM orders).
  - Production: `start_production` (RM issue + Hold / Start partial / Override), `start_stage`, `complete_stage` (rework waits for a decision),
    `send_outsourced`, `receive_outsourced`.
  - QC: `record_inspection` (every checkpoint, scrap / rework / replacement), `release_fg_for_dispatch`, `decide_rework`;
    `inspect_stage` and `final_inspection` kept for existing callers.
  - RM: `raise_rm_order`, `place_rm_order`, `record_tc`, `confirm_rm_for_waiting_order`, `issue_rm_to_order`, `return_rm`, `adjust_rm_stock`.
  - FG: `add_fg`, `allocate_fg`, `deallocate_fg`, `adjust_fg_stock`, `build_assembly`.
  - Dispatch: `create_dispatch`, `confirm_dispatch` (re-done), `reverse_dispatch`.
  - Tools: `tool_issue`, `tool_return`, `record_calibration`, view `tool_balance`.
  - A trigger that refuses any stock ledger row taking stock below zero (BR-INV-001), batch numbers per Product Code (BR-BATCH-001..003),
    13 missing foreign-key indexes from 013.
- Tests `supabase/tests/008_business_functions_2_checks.sql`: 107 checks (happy path, every refusal, roles refused, two end-to-end chains).
- `docs/database.md`: one section per function and the E2E scenario coverage table.

**Not done: 016 is not applied to Supabase yet.** The Supabase connector stops and asks for approval before applying a migration
(it flagged the first version, which re-created three functions with `DROP`), and nobody was there to answer, so the apply timed out and
nothing changed. The connector says not to retry in the same run. I then removed every `DROP` from 016 (see choices 2–5) so it is a pure
"add / replace" migration, and tested it instead on a local copy of the database:
- Local copy = all migrations 001–016 replayed on Postgres with the Supabase pieces stubbed. Before 016, its tables, columns, constraints,
  security rules and triggers have the **same fingerprint as live Supabase**; the only differences are one customer you added (CUS-003)
  and whitespace in one function.
- Results with 016 in place: 008 **107/107 PASS**, 007 36/36, 006 17/17, 005 10/10, 003 12/12, 001 13/13. 002 (11/11) and 004 (10/10)
  need real logins / file storage and were run on live: PASS.
- API tests 51/51 pass, `npm run typecheck` passes. Advisors (live): nothing new; the 13 "unindexed foreign key" notes are fixed by 016.

**To finish 016 (one step):** apply `supabase/migrations/20261210060000_016_business_functions_2.sql` — either reply in this session
("apply 016") or paste it into the Supabase SQL editor and then record it as migration `016_business_functions_2`. Then run tests 001–008
on live (all should PASS) and the advisors. Expect two intended advisor notes: `batch_counters` has no policies (only functions write it,
same as `id_counters`), and the new business functions are callable by signed-in users (they check roles inside, same as 014/015).

**Choices made on your behalf**
1. Functions run with owner rights (as decided in 015), because one step touches tables the caller cannot change directly; every function
   checks the role itself, and helpers (`_…`) cannot be called by users.
2. No `DROP` anywhere, so existing functions keep their inputs. Because of that, the FG override reason is recorded with
   `set_fg_override` before accepting, instead of as an extra input to `accept_po_line`.
3. Surplus pieces (BR-MFG-008..011) are taken into FG with `add_fg` (source in-house + order + reason) and go through FG QC, rather than
   by entering more than came in at a stage. Final inspection also puts anything beyond the order's need into free FG and logs it.
4. `place_rm_order` keeps one input: procurement fills vendor, rate and expected date on the draft, then places it.
5. Components used by an assembly and dispatch reversals are FG `adjustment` ledger rows marked `assembly_out` / `dispatch_reversal`
   (changing the allowed ledger types would have needed a `DROP CONSTRAINT`).
6. BR-FG-007 ("final inspection mandatory even for FG"): FG reserved from stock must be released by QC (`release_fg_for_dispatch`)
   before it can ship. An FG-only order shows "ready for dispatch" but cannot be put on a shipment until QC releases it.
7. Linked orders (RM-shortfall remainder, rework, replacement) carry their own quantity and batch; the parent's quantity goes down by the
   same amount, so each order can reach "dispatched".
8. Confirming RM for an order waiting on raw material (BR-PROC-007) issues the RM to it straight away (that is the reservation).
   A manual RM issue no longer clears "waiting on RM" (it did in 014) — only this confirmation does.
9. An order with no BOM can still start (as the current ERP does); it is marked "record RM consumption by hand".
10. A BOM error (unknown RM item, units that can't convert) does not block PO acceptance; it is shown on the order and blocks production start.
11. Outsourced work where Suru supplies the material now deducts RM when the work is sent (this was open gap 2 in Addendum v3).
12. A PO line whose order is cancelled after part was dispatched becomes `short_closed`, with the cancelled balance recorded.
13. Batch IDs use the normalised Product Code in capitals (e.g. `TST8SHAFT-B1-10Dec2026`) and India time for the date.
14. A tool whose last calibration is overdue or failed cannot be issued.
15. A vendor's materials list is used to suggest a vendor when the item has never been ordered before; otherwise the last vendor is suggested.

**Questions for you**
1. Please approve applying 016 (see above). Later scheduled runs that add migrations will hit the same approval step; if you want them to
   apply migrations unattended, the Supabase connector's approval setting for this task needs to allow it.
2. BR-BOM-006 says manufacturing planning requires a BOM, but today's ERP lets an order start without one (choice 9). Should production
   start be refused until a BOM exists?
3. TC-DSP-003 says dispatch without documents is blocked. Today: confirming a dispatch needs the invoice number; LR / certificates are
   needed only to freeze. Should confirming also need the uploaded documents?
4. BR-RWK-004 (rework recalculates RM) is still open: rework orders use no new RM. Should rework issue RM from the BOM like a new order?
5. BR-MFG-017 (stage-level quantity override after Start partial) is still an assumption from Addendum v2 and is not built. Keep it out?

## 30 Dec 2026 — PO email (branch `po-email`, migration 027)
Built: Gmail label reading, document sorting (PO / challan / invoice / quotation / certificate / drawing / other), Sale Orders →
"Received by email" with To check / Needs attention / Done, new-customer and first-sender warnings, drawings kept with the PO,
Home reminder. All checks pass: database 001–014, API 248, browser suites incl. the new email suite (16/16), zero console errors.
Not yet live: needs migration 027 applied (approval) and the Gmail app password entered in Render.
Open for Damini: rules for a corrected PO with the same PO number; linking RFQ drawings to PO lines.
