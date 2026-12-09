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

Still to add as functions: outsourced send/receive with vendor challan, RM shortfall auto-order at acceptance, RM return/scrap, tool issue/return/calibration.
