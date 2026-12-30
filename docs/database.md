# Suru ERP database (Supabase Postgres)

Plain-language guide to the tables, views and functions. Migrations in `supabase/migrations/` are the source of truth;
checks in `supabase/tests/` (each rolls back everything it touches).

## Conventions
- IDs are text from the server (`next_id` / `reserve_ids`); new tables fill them automatically (e.g. `OST-00001`).
- Every editable row has `version`: saving with an old version is refused ("someone else changed this", code 40001).
- Product Code is the unique identity: rows that point at a product carry `code_norm` (spelling-proof key from `norm_code()`).
- Stock is a **ledger**: receipts, issues, returns and corrections are new rows; ledger rows are never edited or deleted.
- Row-level security is on for every table; the API runs as the signed-in user, so these rules always apply.

## Tables added 9 Dec 2026 (migration 013)

| Table | Holds | Who can change |
| --- | --- | --- |
| `order_stages` | One row per manufacturing stage of an order, in sequence: in-house/outsourced, vendor, status (Pending / In Progress / Completed / Skipped), good / rejected / rework qty, QC-after flag and QC status, who started/finished and when, outsourced sent/return dates | Planners (Admin, Production Manager, PPC) add and remove; production staff update **only stages assigned to them**; QC updates QC status |
| `rm_lots` | One row per GRN lot: RM item, RM order, supplier, heat no, TC status, qty received / accepted / rejected, inspection status | Inward / store post; QC passes or fails |
| `rm_movements` | RM stock ledger: opening, receipt, issue to an order, return, scrap, adjustment (signed qty) | Stores, inward, production add; nobody edits or deletes |
| `fg_batches` | Finished-goods batches: item, source (in-house, job work, purchase, opening, return, rework), order, heat no, qty, QC status, bin | FG/tools and production add; QC updates QC status |
| `fg_movements` | FG ledger: opening, production in, customer return, dispatch out, scrap, adjustment; `allocate` / `deallocate` reserve stock for an order | FG/tools, sale orders, production, dispatch add; nobody edits or deletes |
| `qc_inspections` | Every inspection: RM lot, RM test, order stage, outsourced return, FG batch, final; qty inspected = passed + failed; result; inspector | QC only; never deleted |
| `dispatches`, `dispatch_lines` | Shipments (invoice, vehicle, LR, documents) and their lines (order, PO line, FG batch, qty). A frozen dispatch can't be changed; lines change only while draft | Dispatch team and Admin |
| `tool_movements`, `tool_calibrations` | Tool issue/return history (ledger) and calibration records with due dates | FG/tools (calibrations also QC) |

`rejected_items` gained `qc_inspection_id` (the inspection that rejected it).

Old list columns kept but no longer written (marked DEPRECATED): `orders.stages`, `fg_inventory.batches/movements/allocated/opening_stock`,
`rm_stock.batches/movements/allocated`, `tools.holders/history`. All transaction tables were empty when the new tables were added, so no data had to be moved.

## Views
- `rm_stock_balance`: on-hand per RM item from the ledger, and whether it is below its minimum.
- `rm_lot_balance`: on-hand per GRN lot (heat number traceability).
- `fg_stock_balance`: on-hand, allocated and available per FG item.
- `order_progress`: stages total/done, current stage, waiting for QC.

## Security rules tightened (migration 013)
- Only Sale Order roles create POs, PO lines and orders; only planners delete them.
- QC no longer edits orders directly: results go to `qc_inspections` and `order_stages`.
- Helpers: `is_planner()` (Admin / Production Manager / PPC), `my_stages()` (stages assigned to the signed-in production staff member).

## Checks
`supabase/tests/006_core_tables_checks.sql`: 17 checks, all PASS on 9 Dec 2026: server IDs, duplicate step refused, unknown status refused, RM and FG balances from the ledgers, ledger rows can't be edited or deleted, wrong-sign movements refused, Product Code key on FG batches, order progress, stale save refused, production staff limited to their own stage and barred from QC results, QC inspector records inspections but can't post GRN lots, passed + failed must equal inspected, logged-out visitors see nothing.

## Business functions (migrations 014 + 015, 9 Dec 2026)
Each business step is one all-or-nothing database function. It checks who is calling and the state rules, writes the activity log, and refuses with `CODE: plain message`.

| Function | Who | What it does |
|---|---|---|
| `accept_po_line` | Sale Order roles | Creates the order and its stages (in-house / outsourced), or reserves finished goods (FG-only or part FG); marks the PO line accepted; remembers the route for the Product Code |
| `discard_po_line`, `restore_po_line` | Sale Order roles | Discard a pending line with a reason; bring it back |
| `cancel_order` | Admin, Production Manager, PPC | Stops open stages, releases FG reservations, PO line back to pending |
| `start_stage`, `complete_stage` | Staff assigned to the stage, or planners | Previous stage (and its QC) must be done; good + rejected + rework = quantity in; rejections need a reason and go to Rejected items; good quantity moves on, or waits for QC |
| `inspect_stage` | QC | Passed moves to the next stage; failed is rejected |
| `final_inspection` | QC | Passed quantity becomes an FG batch, enters FG stock and is reserved for the order; order ready for dispatch |
| `place_rm_order` | Procurement | Draft → ordered |
| `post_grn` | Stores / inward | Creates a lot waiting for inspection (not usable stock yet); updates the RM order |
| `inspect_rm_lot` | QC | Accepted quantity enters RM stock; rejected goes back to the supplier; refuses acceptance while the test certificate is pending |
| `issue_rm_to_order` | RM inventory / production | Issues oldest lots first; refuses more than is in stock |
| `confirm_dispatch` | Admin, Dispatch | Needs an invoice number; refuses more than is in FG or left on the order; reduces FG, releases reservation, updates order and PO line |
| `freeze_dispatch` | Admin, Dispatch | Needs documents; locks the dispatch and closes fully dispatched orders |

The functions run with owner rights (015) because one step touches tables the caller can't write directly (for example QC moves the order on). The role checks inside each function are the guard. Users cannot write log lines directly.

Checks: `supabase/tests/007_business_functions_checks.sql`, 36 checks, all PASS on 9 Dec 2026 (full flow PO line → stages → QC → final inspection → dispatch → freeze, FG acceptance + cancel, RM order → GRN → inspection → issue, and every refusal).

Migration 016 (10 Dec) adds the rest and re-creates several of these with more rules — see the next section. The function guide there replaces this table.

## Business functions, part 2 (migration 016, 10 Dec 2026)

> **Status on 10 Dec:** migration 016 is in the repo and fully tested on an exact local copy of the database, but it is
> **not yet applied to Supabase**: the Supabase connector stopped to ask for approval and nobody was there to give it.
> Until it is applied, the live database still has the 014/015 versions. See `docs/rebuild-log.md`.

### How every function behaves
- **All or nothing.** If any check fails, nothing is saved.
- **Refusals** come back as `CODE: plain message` (for example `RM_SHORTFALL: Raw material supports only 6 of 10 …`).
  The code before the colon is stable, so the screens can react to it; the message can be shown as it is.
  Common codes: `NOT_ALLOWED` (wrong role), `NOT_FOUND`, `BAD_STATE` (wrong step for the current status), `ON_HOLD`,
  `QTY_MISMATCH`, `NO_REASON` (a reason is mandatory), `INVALID`.
- **Who may call it** is checked inside the function (Roles & Permissions areas, roles, planner = Admin / Production Manager / PPC,
  production staff = only their assigned stages).
- **Activity log**: every step writes a line (who, when, order, stage, what happened). Users cannot write log lines themselves.
- **Owner rights**: the functions run with owner rights because one step touches tables the caller cannot change directly
  (for example QC passing a stage moves the order on). Helpers whose names start with `_` cannot be called by anyone.
- **Nothing was dropped**: functions that already existed keep exactly the same inputs.

### Order statuses
`accepted` → (`awaiting_rm` for an order waiting on raw material) → `in_production` → `awaiting_final_qc` → `ready_for_dispatch`
→ `partially_dispatched` → `dispatched` → `closed` (when the dispatch is frozen). At any point before dispatch: `on_hold`
(comes back to the status it had) or `cancelled`.
PO line statuses: `pending`, `discussing`, `accepted`, `discarded`, `dispatched`, `short_closed` (cancelled after part was dispatched).

### Stock rules that apply everywhere
- **Never below zero** (BR-INV-001): a database trigger refuses any RM or FG ledger row that would take an item or a lot below zero,
  or reserve more FG than is free — even if someone bypasses the functions (`NEGATIVE_STOCK`).
- **Batch IDs** (BR-BATCH-001/002/003): every order gets `PRODUCTCODE-B{n}-{10Dec2026}`; `n` runs per Product Code for all time;
  stock that was not made in the ERP gets `PRODUCTCODE-B{n}-FG`. Linked orders (shortfall, rework, replacement) get their own batch.
- **Process Order ID** (BR-MFG-012): `{PO number}-{line}-{PRODUCTCODE}`, e.g. `T8-4500-10-TST8SHAFT`.
- **Units**: BOM quantities are converted to the stock unit (g ↔ kg ↔ ton, mm ↔ m, Nos ↔ pcs). Units that cannot be converted are refused (`UNIT_MISMATCH`).

### Sale Orders
**`accept_po_line(po line, type, stages, fg qty, vendor, return date, rm supply, express, components, criteria)`** — Admin, PPC, Production Manager.
Checks finished goods first by Product Code (any customer, first come first served), reserves what is used, creates the order
(Process Order ID, batch ID), its stages (in-house stages may also be outsourced to a vendor; vendor work always gets QC on return),
the product (if the Product Code is new), the product's routing (if it has none; the routing is then locked) and routing history.
Flags an RM shortfall from the BOM on the order and in the log — nothing is deducted yet (that happens at production start).
A BOM error (unknown RM, unit mismatch) is recorded on the order and stops production until fixed.
Refuses: line not pending/discussing, no item code, FG more than free (`FG_SHORT`), using less FG than is free without an override
reason (`FG_OVERRIDE_REASON`), in-house without stages (`NO_STAGES`; assemblies need none), outsourced without vendor / return date /
RM supply choice, an outsourced stage without vendor.

**`set_fg_override(po line, reason)`** — Sale Order roles. Records why free finished goods are not used for this line (BR-FG-004/005);
needed before accepting with less FG than is free. Refuses without a reason.

**`discuss_po_line(po line, note)`** — Sale Order roles. Pending → discussing; the line can later be accepted or discarded. Refuses without a note.

**`discard_po_line` / `restore_po_line`** — Sale Order roles (unchanged from 014).

**`hold_order(order, reason)`** / **`resume_order(order, note)`** — planners. Hold stops every production, QC and dispatch step on the order
(`ON_HOLD`); resume puts it back to the status it had. Refuses: no reason, order already held / cancelled / dispatched / closed.

**`order_cancel_impact(order)`** — planners. Shows what cancelling touches: FG reserved, work in progress, RM issued, vendor (RM) orders,
work out with vendors, linked orders (BR-CAN-002/003). Changes nothing.

**`cancel_order(order, reason)`** — planners. Stops open stages, releases FG reservations, cancels draft RM orders raised for it, cancels its
open linked orders. If nothing was dispatched the PO line goes back to pending; if part was dispatched the line becomes `short_closed`
with the cancelled balance recorded. Refuses: no reason, already cancelled / dispatched / closed.

### Production
**`start_production(order, mode, reason)`** — planners and production. Issues the BOM's raw material for the order, oldest lot first
(includes BOM wastage %). Normally called automatically when the first stage is started (or the work is sent to a vendor). When stock is short
it refuses with `RM_SHORTFALL` and the person chooses:
- `hold` — the whole order goes on hold with the reason; nothing starts (BR-MFG-014/018);
- `partial` — the order is cut to what stock supports, a linked order is created for the rest (waiting on RM, own batch, not startable),
  and a draft RM order is raised for its material (BR-MFG-015/016/019);
- `override` — commits the full quantity with a mandatory reason; draft RM orders are raised for the gap (BR-MFG-014).
Also locks the product's BOM (BR-BOM-009). Assemblies and vendor-supplied outsourced work need no RM. Orders with no BOM start and are
marked "record RM by hand". Refuses: order held / waiting on RM / already started, no reason for hold or override, partial when stock supports nothing.

**`start_stage(stage)`** — the staff member assigned to that stage, or planners. Earlier stages (and their QC) must be finished.
Refuses: not your stage, outsourced stage (`OUTSOURCED_STAGE`), held (`ON_HOLD`) or waiting order (`WAITING_ON_RM`), earlier stage open,
nothing has reached the stage, RM shortfall on the first start.

**`complete_stage(stage, good, rejected, rework, reason, notes)`** — assigned staff or planners. Good + rejected + rework must equal what came in.
Rejected is scrapped into Rejected items with the RM lots/heat numbers it was made from. Rework waits for a rework decision.
Good goes to the next stage, or waits for QC if the stage has QC after it; after the last stage the order waits for final inspection.
Extra pieces (surplus) are not entered here: they go into FG with `add_fg`. Refuses: not started, quantities don't add up, rejection without reason, order held.

**`send_outsourced(stage, challan no, expected return, notes)`** — planners, procurement. Sends the quantity to the vendor with the job-work challan;
issues Suru's RM first if Suru supplies it. Refuses: no challan, no return date, earlier stage open, order held / waiting.

**`receive_outsourced(stage, qty, return challan, notes)`** — stores / inward, planners. Records what came back; it waits for vendor QC.
Anything not returned is noted. Refuses: more than was sent, stage not out with a vendor.

### QC
**`record_inspection(checkpoint, subject, passed, failed, reason, notes, disposition, replace, photos, bin)`** — QC. One entry point for every QC point (BR-QC-001):
- `stage` / `outsourced_return` (subject = stage): passed moves on; failed is scrapped or sent to rework.
- `final` (subject = order): passed goes into FG with the order's batch ID and RM heat numbers, is reserved for the order and cleared for dispatch;
  more than the order needs stays as free FG (surplus).
- `fg_release` (subject = order): final inspection of FG taken from stock (see below).
- `fg_batch` (subject = FG batch): FG taken in by `add_fg` or `build_assembly`; passed enters stock (and is reserved for its order if it has one).
- `rm_lot` (subject = GRN lot): inward inspection (as `inspect_rm_lot`).
`disposition` for failed production quantity is `scrap` (default) or `rework`; `replace = true` creates a replacement order for scrapped pieces.
100% failure is logged as `critical_qc_failure` (BR-QC-008). Refuses: not QC, not waiting for QC, passed + failed ≠ quantity, failure without reason,
unknown disposition.

**`inspect_stage` / `final_inspection`** — kept for the existing callers; same as `record_inspection` with disposition `scrap`.

**`release_fg_for_dispatch(order, passed, failed, reason, notes)`** — QC. FG reserved from stock must pass final inspection before it ships (BR-FG-007).
Passed is cleared for dispatch; failed is scrapped out of stock. Refuses: nothing waiting, more than the order holds, failure without reason.

**`decide_rework(order, qty, action, stages, vendor, return date, reason)`** — QC or planners. For quantity waiting on a rework decision:
`rework` creates a linked rework order (own batch, in-house stages or a vendor, QC after the last step — BR-RWK-001/003/005); the parent's quantity
goes down by the same amount. `scrap` moves it to Rejected items. Refuses: more than is waiting, rework without stages or vendor, scrap without reason.

### Raw material
**`raise_rm_order(rm item, qty, linked order, supplier, expected date, note)`** — procurement, production, RM inventory. Draft RM order
("order raw material now"); suggests a vendor (last supplier of that item, else one whose materials list mentions the grade).

**`place_rm_order(rm order)`** — procurement. Draft → ordered. Procurement fills vendor, rate and expected date on the draft first. Refuses: not draft, no vendor.

**`post_grn(...)`** — stores / inward (014, unchanged). The lot waits for inspection; it is not usable stock yet. Partial deliveries keep the RM order open.

**`record_tc(lot, note)`** — inward or QC. Test certificate received: a lot that was waiting for it can now be inspected.

**`inspect_rm_lot(...)`** — QC (014, unchanged). Accepted quantity enters stock; rejected goes back to the supplier.

**`confirm_rm_for_waiting_order(order)`** — procurement, planners. BR-PROC-007: RM for an order waiting on raw material is never allocated automatically.
Confirming issues the RM to it and makes it startable. Refuses: not waiting, still short (`RM_STILL_SHORT`).

**`issue_rm_to_order(rm item, order, qty, lot)`** — RM inventory, production. Manual issue, oldest lot first. Refuses more than in stock / in the lot.
(Change from 014: a manual issue no longer clears "waiting on RM" — that now needs the explicit confirmation above.)

**`return_rm(rm item, order, qty, reason)`** — RM inventory, production. Unused RM back to stock, into the lots it came from. Refuses more than the order holds.

**`adjust_rm_stock(rm item, qty ±, reason, lot, scrap)`** — stores, purchase, planners. Stock correction or scrap with mandatory reason; logs before → after.
Refuses below zero.

### Finished goods
**`add_fg(product code, qty, source, order, heat no, vendor/operator, bin, reason, made on)`** — FG/tools, production.
`opening` (pre-ERP stock) enters stock immediately with a `-FG` batch ID and needs a reason. Job work, purchase, customer return, rework and
surplus from an order (source `in_house` + order + reason) wait for FG QC. Refuses: no reason where needed, order for another Product Code.

**`allocate_fg(order, qty, reason)`** / **`deallocate_fg(order, qty, reason)`** — Sale Order roles, FG/tools. Manual reservation and release with a reason
(BR-INV-006). Reserved stock still needs QC release before dispatch. Refuses: more than free or than the order needs; releasing stock already cleared for dispatch.

**`adjust_fg_stock(fg item, qty ±, reason, batch, scrap)`** — FG/tools. Correction or scrap with reason; cannot go below zero or below what is reserved.

**`build_assembly(order, qty, notes)`** — production, planners. Assemblable quantity = the smallest component availability (BR-ASM-002); partial
assembly allowed (status Partial / Complete / Awaiting Components). Uses up the components and creates an FG batch that waits for QC.
Refuses: not an assembly, components short (`COMPONENTS_SHORT`).

### Dispatch
**`create_dispatch(lines, ship to, invoice no, invoice date, vehicle, transporter, LR, queue)`** — dispatch team, Admin. One shipment for one customer,
any number of orders / POs (BR-DSP-002). Each line must be cleared for dispatch and not already on another draft shipment.
Refuses: `NOT_RELEASED`, `MIXED_CUSTOMERS`, order not ready or held.

**`confirm_dispatch(dispatch)`** — dispatch team, Admin. Stock leaves FG, reservations are released, orders and PO lines are updated
(partial dispatch keeps the balance). Refuses: no invoice number, more than left on the order, more than in FG, more than cleared by final inspection.

**`reverse_dispatch(dispatch, reason)`** — dispatch team, Admin. Before freezing only (BR-DSP-008): stock comes back and is reserved again,
orders and PO lines go back, the shipment returns to draft. Refuses: frozen (`FROZEN`), no reason.

**`freeze_dispatch(dispatch)`** — dispatch team, Admin (014, unchanged). Needs documents; makes the shipment read-only and closes fully dispatched orders.

### Tools
**`tool_issue(tool, qty, staff, holder name, note)`** / **`tool_return(...)`** — FG/tools. Refuses issuing a tool whose calibration is overdue or failed,
more than is free, or returning more than the person holds. View **`tool_balance`**: total, issued out, available, next calibration due.

**`record_calibration(tool, calibrated on, due on, certificate no, agency, result, certificate)`** — FG/tools or QC. Refuses a due date before the calibration date.

### Also in 016
- `batch_counters` table (batch number per Product Code; only the functions write it).
- New columns: `fg_batches.batch_no`, `order_stages.challan_no`, `order_stages.return_challan_no`.
- Components used by an assembly and dispatch reversals are FG `adjustment` rows marked `extra.kind = assembly_out / dispatch_reversal`.
- Indexes for 13 foreign keys from 013 that had none (performance advisor).

### Checks
`supabase/tests/008_business_functions_2_checks.sql` — 107 checks. On 10 Dec all 107 PASS on a local copy built from migrations 001–016
(the local copy matches live Supabase table-for-table, constraint-for-constraint, policy-for-policy; checked by fingerprint).
Earlier checks with 016 in place: 001 13/13, 003 12/12, 005 10/10, 006 17/17, 007 36/36 PASS; 002 11/11 and 004 10/10 PASS on live.
**Run 001–008 on live again right after 016 is applied.**

### Which E2E scenarios the SQL checks cover
| Scenario | Covered by |
|---|---|
| SCN-001 Existing FG available | 007 C1, 008 F1–F3 (FG-only order needs QC release, then ships) |
| SCN-002 New single part in-house | 007 B–D (whole flow), 008 A |
| SCN-003 Single part RM shortage | 008 A6, A12–A22 |
| SCN-004 Outsourced product | 008 C1–C7 |
| SCN-005 / 006 Assembly all / partial components | 008 D1–D7 |
| SCN-007 / 008 Routing reuse / new routing version | 008 A5 (routing auto-saved, locked, history kept); reuse and versioning are screen + 004 R4 |
| SCN-009 QC failure rework in-house | 008 A23–A32 |
| SCN-010 QC failure rework outsourced | 008 C6b |
| SCN-011 QC failure scrap and restart | 008 S3–S4 |
| SCN-012 100% QC failure | 008 S5 (logged as critical; the alert itself is a screen) |
| SCN-013 / 045 RM QC failure, return to vendor | 007 R3, 008 A21 |
| SCN-014 Vendor delay | not a function: due dates are stored (`expected_date`, `expected_return`); alerts come with the dashboard |
| SCN-015 Surplus production | 008 C8–C9 |
| SCN-016 Partial dispatch | 007 D3–D4, 008 B9 |
| SCN-017 Multi-PO dispatch | 008 A35 (three orders, one shipment), F2 (one customer per shipment) |
| SCN-018 Dispatch freeze | 007 D5–D6, 008 A36–A37 |
| SCN-019 Dispatch reversal | 008 B10–B11 |
| SCN-020 / 021 Order hold / resume | 008 A8–A11, E3–E5 |
| SCN-022 PO revision | not a database function (comparison is done by the API / screen) |
| SCN-023 Workflow gate validation | 007 P1–P2, 008 A6, A16, A31, B5, E5 |
| SCN-024 / 048 Below minimum stock | 006 T4 (`rm_stock_balance.below_min`); alert is a screen |
| SCN-025 Order cancellation | 007 C2–C3, 008 B12, E6–E8 |
| SCN-026 / 056 Manual inventory override / adjustment | 008 G3, G7–G9 |
| SCN-027 Workflow blocked alert | every refusal names the reason and who must act; dashboard is a screen |
| SCN-028 RM unit mismatch (g vs kg) | 008 A3 |
| SCN-029 Incompatible units | 008 S6 |
| SCN-030 RM exactly matches | 008 S1–S2 |
| SCN-031 / 032 Shortfall at BOM declare / production start | 008 A3 (flag at acceptance), A6 |
| SCN-033 / 034 / 035 Hold / Start partial / Override | 008 A9, A12–A15, S4 |
| SCN-036 Linked order not startable | 008 A16 |
| SCN-037 / 038 Multi-component / nested assembly RM pop-ups | screen behaviour (not covered here) |
| SCN-039 Assembly parent excluded from RM check | 008 D1–D3 (no RM check or issue for the assembly order) |
| SCN-040 / 041 Order RM now / complete draft RM order | 008 A15, A18, E5 |
| SCN-042 RM fulfilment confirmation gate | 008 A20–A22 |
| SCN-043 Vendor suggestion | 008 A15 |
| SCN-044 Partial RM delivery | 008 A19 |
| SCN-046 / 055 / 057 Duplicate grade warning, search, HSN format | master-data screens (not business functions) |
| SCN-047 Negative inventory prevented | 007 R4, 008 G8, G10 |
| SCN-049 FIFO across lots | 008 A14 |
| SCN-050 Heat number traceability | 008 A30 |
| SCN-051 Wastage buffer | 008 S1 |
| SCN-052 RM release on cancellation | 008 E8 (draft RM orders cancelled); RM already issued is returned with `return_rm` (G12–G13) |
| SCN-053 Reservation release / reassignment | 008 G6 |
| SCN-054 RM not deducted at acceptance | 008 A4 |

## Admin masters (migrations 018, 019 — 11 Dec 2026)

Both are pure add / replace (no `DROP`, no data removed) and were applied to Supabase on 11 Dec.

| Function / rule | Who | What it does |
| --- | --- | --- |
| `save_supplier(id, version, data)` | Admin adds; Admin and Purchase edit | Saves the vendor and its bank details together (all or nothing). New vendor ID from the server. Vendor code must be unique, ignoring case and spaces (`DUPLICATE_CODE`). Name, code, phone and GST required (`INVALID`; format checks are in the API with the original ERP messages). Clearing every bank field removes the bank row. Stale version refused (40001). Purchase adding a vendor is refused (`NOT_ALLOWED`, BR-PROC-004). |
| `update_stage(id, version, name, category, qc_after)` | anyone with Product data (Admin, Production Manager, PPC) | Edits an Operation Master stage. A rename is carried to production staff assignments (`staff.stages`), so they keep working on the renamed stage; existing orders keep the stage name they were planned with. Duplicate name (`DUPLICATE_NAME`), blank name, stale version refused. |
| `reorder_stages(ids)` | same | Saves the whole new order in one step; refuses a list that doesn't contain every stage exactly once (someone added or deleted a stage meanwhile). |
| `role_permissions` security rule | Admin only | Was "anyone with the Admin hub area", who could then give themselves every area. |
| `suppliers` add rule | Admin only | BR-PROC-004 / TC-PROC-003. Edits stay Admin + Purchase; bank details stay readable by Admin + Purchase only. |

Checks: `supabase/tests/009_admin_masters_checks.sql`, 22 checks, all PASS on live 11 Dec 2026.

## Product data (migration 020 — 12 Dec 2026)

Pure add / replace (no `DROP`, no data removed); applied to Supabase on 12 Dec. Each save on the Product master, BOM, Routing and
Drawing register screens is now one database step.

| Function / rule | Who | What it does |
| --- | --- | --- |
| `create_product(data, drawing)` | Product data or Sale Order areas | New product **and** its first drawing in the Drawing register, together. A new product without an uploaded drawing is refused (`NO_DRAWING`, BR-PROD-004/005). Product Code unique by its key in any spelling, incl. leading zeros (`DUPLICATE_CODE`, BR-PROD-001 / BR-CODE-001). Name required, HSN 4–8 digits (BR-PROD-010), weight ≥ 0. Drawing number defaults to the product's customer / Suru drawing number, else the Product Code; revision defaults to `01`. |
| `register_drawing(data)` | same | New drawing revision: the current one of the same type (customer / Suru) is marked superseded, the product shows the new number. Refuses unknown product (`NO_PRODUCT`), missing number / revision / file (`NO_NUMBER`, `NO_REVISION`, `NO_FILE`), a revision already registered (`DUPLICATE_REVISION`). |
| `save_bom(product, version, data, confirm)` | **Admin and PPC only** (BR-BOM-001) | First save = `REV.01`; later saves = next revision with the previous one kept in `revision_history` (who, when, materials, wastage, the order that had it locked). Quantities are converted to the RM item's stock unit (800 grams → 0.8 kg); units that can't convert are refused (`UNIT_MISMATCH`). Single part needs RM lines (`NO_MATERIAL`), qty > 0; assembly needs components that exist in the Product master, are not itself, whole numbers (`NO_COMPONENT`). Wastage 0–100 % (`BAD_WASTAGE`). Outsourced route needs who supplies RM (`NO_RM_SUPPLY`). A BOM locked by an order in production (`extra.lockedByOrder`, set by `start_production`) needs `confirm = true` (`BOM_LOCKED`, BR-BOM-009/010). Sets `products.has_bom`. |
| `save_routing_version(product, stages, notes)` | Product data or Sale Order areas | New version, numbered per Product Code. The version it replaces becomes `locked` if it had been locked (by hand or by an order), otherwise `superseded` (BR-RTG-002/008). Links the product to the new version. Stages: at least one, a name each, outsourced needs a vendor that exists (`NO_VENDOR`). |
| `update_routing(id, version, stages, notes)` | same | Edits the current version only while it is unlocked (`LOCKED`, BR-RTG-007). |
| `lock_routing(id, version)` | same | Locks the current version. It stays the product's current routing (status `active`, `locked_at` set), exactly like the lock that PO acceptance puts on it (BR-RTG-006), so the next acceptance still finds it. |
| Guard on `routings` | everyone, incl. direct table writes | A locked or old version cannot be edited, unlocked or made active again; routing versions cannot be deleted (BR-RTG-008); a clashing version number is moved to the next free one. |
| Guard on `bom_entries` | everyone | Changing materials / components / wastage / type needs a new revision (`REVISION_REQUIRED`, BR-BOM-011); revision history can't shrink and BOMs can't be deleted (BR-BOM-012). |
| `bom_entries` security rules | Admin and PPC (`_bom_editor()`) | Was "Product data or Sale Order areas". Everyone signed in can still read BOMs. |

"Locked" for a routing means `locked_at` is set; the API shows such a version with status `locked`.

Files: the API now hands the browser a short-lived **signed upload link** (`POST /api/files/upload-url`); the file goes straight
to the private `erp-files` bucket and rows keep only the path. Downloads stay as 10-minute signed links.

Checks: `supabase/tests/010_product_data_checks.sql`, 39 checks, all PASS on live 12 Dec 2026.

## Sale Orders, second pass (migrations 021, 022 — 13 Dec 2026)

The PO inbox steps that touch several rows now each run as one database function. The 016 functions (`accept_po_line`,
`discuss_po_line`, `discard_po_line`, `restore_po_line`, `set_fg_override`) are unchanged; the new ones wrap them.

| Function | Who | What it does |
| --- | --- | --- |
| `create_purchase_order(p)` | Sale Order roles (Admin, PPC, Production Manager) | A PO **and all its lines** in one step (server IDs `PO-` / `POI-`). Refuses: missing customer / PO number / due date ("Select customer, enter PO number and due date."), unknown or inactive customer, due date before PO date, no lines, lines without item code (message lists the line numbers), quantity ≤ 0, a line number or Product Code used twice on the PO. **Duplicate PO number** (BR-PO-001/003): compared by its key (`norm_code`: capitals, spaces, dashes, leading zeros ignored) against every PO of every customer that is not itself a re-received copy; a PO whose every line was discarded does not count. Manual entry of a duplicate is refused (`DUPLICATE_PO`, original ERP message); a copy with `source = 'uploaded'` (PDF reading, 19 Dec) is kept as re-received and linked to the earlier PO. Two people entering the same number at once cannot both get through (lock on the number). Logs `po_added` / `po_re_received`. |
| `decide_po_line(line, version, action, text)` | Sale Order roles | `discuss` / `discard` (reason required) / `restore` (Undo). Refused with 40001 if the line changed since the user loaded it (`version`; `null` skips the check). |
| `accept_po_line_checked(line, version, fg_override_reason, …accept_po_line inputs)` | Sale Order roles | Version check, FG override reason (if any) and `accept_po_line` in one step — a refused acceptance leaves no override reason behind. |
| `mark_po_viewed(po)` | Sale Order roles | First opening of a PO (detail screen): stores `extra.viewedAt/viewedBy` once. A pending line on a PO nobody has opened shows as **New** in the inbox (original `poItemDisplayStatus`). POs that existed before 13 Dec were marked as opened. |
| `_po_line_version`, `po_duplicate_of` | internal only (022) | Helpers for the functions above; signed-in users cannot call them directly. |

Checks: `supabase/tests/011_sale_orders_2_checks.sql`, 29 checks, all PASS on live 13 Dec 2026.

## Production, second pass (migrations 023, 024 — 14 Dec 2026)

Pure add / replace (no `DROP`, no data removed); applied to Supabase on 14 Dec. The 016 stage functions (`start_stage`,
`complete_stage`, `send_outsourced`, `receive_outsourced`) are unchanged and still apply every State Transition Matrix rule;
the new ones wrap them so the screens can't overwrite each other.

| Function | Who | What it does |
| --- | --- | --- |
| `start_stage_checked(stage, version, operator)` | Staff assigned to the stage, or planners | Refused with 40001 if the stage changed since the user loaded it (`version`). Records the **operator** in `order_stages.assigned_staff_id`: production staff are their own operator (naming someone else is `NOT_ALLOWED`); a planner may name an active production staff member, who must be assigned to that stage when anyone is (`BAD_OPERATOR`; original "Select operator…" pool). The operator is logged. 024 closed a gap where a planner could name themselves. |
| `complete_stage_checked(stage, version, good, rejected, rework, reason, notes)` | Staff assigned to the stage, or planners | Version check + `complete_stage`. |
| `send_outsourced_checked(stage, version, challan, expected return, notes)` | Planners, procurement | Version check + `send_outsourced`. |
| `receive_outsourced_checked(stage, version, qty, return challan, notes)` | Planners, stores / inward | Version check + `receive_outsourced`. |
| `set_queue_priority(order ids)` | **Planners only** (Admin, Production Manager, PPC) | The planners' own order of the production queue (original drag-to-reorder), stored as `orders.extra.queue_rank`. Orders left out lose their place; the API slots new orders in by express, then due date. Refuses a repeated or unknown order. |
| `_stage_version` | internal only | Helper; signed-in users cannot call it. |

Dashboard progress comes from the `order_progress` view (stages done / total). Blocking reason, who must act and next action
(BR-WF-003, BR-DB-002), "at risk" (original `isOrderAtRisk`) and days at the current stage are worked out by the API from the
order and its stages — no new tables.

Checks: `supabase/tests/012_production_2_checks.sql`, 20 checks, all PASS on live 14 Dec 2026.

## Login and write protection (migration 026, 17 Dec 2026)

- `private.staff_logins` holds the PIN hash, wrong-try counter, lock and hidden login password. Nobody signed in can read it.
- `staff_login(staff id, pin)`: the only way to turn a PIN into a sign-in; callable before signing in. Returns `ok`, `wrong_pin` (with tries left) or `locked` (with minutes). Locks are written to the activity log.
- Signed-in users have no direct insert / update / delete on transaction tables, whatever the row rules say. **A new transaction table needs the same `revoke`, and its writes need a function.**

| Function | Who | What it does |
|---|---|---|
| `set_po_contact`, `attach_po_file` | PO inbox | Contact person / original file on a PO |
| `edit_rm_order`, `cancel_rm_order` | Procurement, inward, production queue, QC | Draft only / draft or ordered with nothing received (needs a reason, logged) |
| `save_dispatch_details`, `delete_draft_dispatch` | Admin, Dispatch | Draft or dispatched only / draft only |

Run every check on a throw-away Postgres: `supabase/local/run.sh` (needs `PGHOST`, `PGPORT`, `PGUSER` of a superuser).

## PO email (migration 027, 30 Dec 2026)
Customer POs emailed to suru.s.industries@gmail.com. A Gmail filter puts them under the label `ERP-PO`; the API reads only that label
every 3 minutes over IMAP (Google app password) and moves each processed email to `ERP-Done`. Nothing else in the inbox is read.

- `private.mailbox` — the mailbox login (a separate Supabase user, not a staff member) and its last check / last error.
- `public.email_intake` (`EML-xxxxx`) — one row per document: `to_check` (a readable PO), `needs_attention` (not a PO, unsure,
  unreadable, nothing attached), `added` (became a PO in the inbox; `po_id`), `discarded` (reason required). Nobody writes the table
  directly; only these functions:
  - `connect_mailbox(secret)` — Admin; sets up the mailbox login. Only mail arriving after this is read.
  - `email_intake_record(...)` / `mailbox_heartbeat(...)` — the mailbox login only; the same email is never recorded twice.
  - `email_intake_discard(id, reason)`, `email_intake_mark_added(id, po_id)` — PO inbox permission; only while still open.
- The PO keeps a link to its email in `purchase_orders.extra.email`, including CAD drawings that came with it (`otherFiles`).
- A PO from an unknown sender opens with "Add as new customer"; Add stays blocked until a customer is chosen. Decisions on lines
  (accept / defer / discuss) are made only after it is in the PO inbox, as before.
- Home shows a reminder for documents waiting; it turns red after 1 working day (Sundays not counted).
- Checks: `supabase/tests/014_po_email_checks.sql` (19), API `test/email.test.ts` (EM1–EM12), browser `tests/react/test_email.py` (16).
