#!/usr/bin/env bash
# Builds an empty database from every migration and runs every SQL check on it. Needs PGHOST/PGPORT/PGUSER (a superuser).
# Each check file ends with RAISE EXCEPTION on purpose: its report is the error message, and everything is rolled back.
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=${1:-suru_test}
dropdb --if-exists "$DB"; createdb "$DB"
psql -qX -v ON_ERROR_STOP=1 -d "$DB" -f supabase/local/supabase_shim.sql
for f in supabase/migrations/*.sql; do
  psql -qX -1 -v ON_ERROR_STOP=1 -d "$DB" -f "$f" >/dev/null 2>/tmp/mig.err || { echo "MIGRATION FAILED: $f"; cat /tmp/mig.err; exit 1; }
done
echo "Migrations: all applied"
psql -qX -v ON_ERROR_STOP=1 -d "$DB" -f supabase/local/seed_logins.sql
bad=0
for f in supabase/tests/*.sql; do
  out=$(psql -qX -d "$DB" -f "$f" 2>&1 || true)
  pass=$(grep -c 'PASS' <<<"$out" || true); fail=$(grep -cE 'FAIL' <<<"$out" || true)
  if [ "$fail" -gt 0 ] || [ "$pass" -eq 0 ]; then bad=1; echo "NOT OK  $(basename "$f")  pass=$pass fail=$fail"; grep -E 'FAIL|ERROR' <<<"$out" | head -15; else echo "ok      $(basename "$f")  pass=$pass"; fi
done
exit $bad
