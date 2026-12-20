# Why this migration changes column types

`20270103100000_decimal_quantities` changes eleven quantity columns from `integer` to `numeric(12,3)` (stock batches, transfer items,
adjustments, audit logs, sale items and their batch legs, return items and exchanges) so a unit that allows decimals can be sold in
fractions such as 1.5 kg (D-147 in `docs/SYSTEM.md`).

- **No data is lost or rounded:** every existing quantity is a whole number, and an integer widened to `numeric(12,3)` keeps its exact value
  (5 becomes 5.000). Nothing is dropped. The check that reserved stock never passes the stock on hand keeps working (it compares the same
  columns), and every index on these columns is kept.
- **Locks:** each `ALTER COLUMN ... TYPE` rewrites its table under a short exclusive lock; the largest are `inventory_audit_logs` and
  `sale_items`, which are small for one VPS and finish in seconds. The deploy takes a `pg_dump` first and rolls back on a failed health check.
- **Recovery:** restore the pre-deploy dump (`/opt/posbuzz/predeploy/` for production, last 5; nightly encrypted backups go to R2, see
  `docs/OPERATIONS.md`). To go back to integers only after every fractional quantity is gone: `ALTER COLUMN ... TYPE integer USING
  ROUND("column")` per column, which would round any fraction.
