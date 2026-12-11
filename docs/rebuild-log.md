# Suru ERP rebuild log

Running log of the React + Node rebuild: what was built each day, choices made on Damini's behalf, and open questions.
Newest entry first.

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
