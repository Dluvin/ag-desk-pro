# MidSouth sheet → Ag Desk Pro sync

Keep [AMERICAN IRRIGATION TENNESSEE SERVICE CALL LIST](https://docs.google.com/spreadsheets/d/1HWfIjPqARGR8UqUEtKlO5YZ_9_QyE6vjcSU4P4Fd3rM/edit?gid=0#gid=0) (**Irrigation Sheet**, gid=0) mirrored into the **Midsouth American Irrigation** dealership (Tennessee store).

## Cadence
- Every **2 hours** during regular business hours: **Monday–Friday, 8:00am–6:00pm America/Chicago** (MidSouth / West Tennessee).
- Cron (UTC, CST = UTC−6): `0 14,16,18,20,22 * * 1-5`
- During CDT (UTC−5) the same wall-clock hours are `0 13,15,17,19,21 * * 1-5` — prefer America/Chicago wall times when configuring timers.

## What syncs
Customers, sites/assets, work orders, technicians, invoice #, invoiced amount, open/closed status — via `scripts/import-midsouth-wo.cjs`.

## Agent / operator steps
1. Pull `'Irrigation Sheet'!A:K` with Composio Google Sheets (`spreadsheet_id=1HWfIjPqARGR8UqUEtKlO5YZ_9_QyE6vjcSU4P4Fd3rM`, account with sheet access).
2. Save `{ "values": [...] }` to `tmp/service-log-sync/raw-midsouth.json`.
3. Build CSV:
   ```bash
   node scripts/build-midsouth-wo-csv.cjs tmp/service-log-sync/raw-midsouth.json --out=data/midsouth-wo.csv
   # also:
   node scripts/build-service-log-csvs.cjs   # writes midsouth-wo-live.csv when raw-midsouth.json exists
   ```
4. If `data/midsouth-wo.csv` changed, commit and push to **master** so Render boot re-runs the MidSouth import against the dealership DB.
5. Re-arm the business-hours timer if it expired.

## Config
See `data/service-log-sources.json` → store **Tennessee**.
