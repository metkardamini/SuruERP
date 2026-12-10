# Suru ERP rebuild log

Running log of the React + Node rebuild: what was built each day, choices made on Damini's behalf, and open questions.
Newest entry first.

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
