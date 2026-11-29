-- An online order and a delivery-later sale each have their own status and stock hold,
-- so one sale must never be both. Prisma cannot model CHECK constraints (migrate diff
-- ignores them), which is why this lives only in raw SQL.
--
-- NOT VALID: new and updated rows are checked from now on, but rows that already
-- violate the rule do not block the migration. Such a row cannot be updated at all until
-- one of its two flags is cleared. List them per shop with
-- `npm run report:online-delivery-later`, fix them, and once none are left run
-- `ALTER TABLE "sales" VALIDATE CONSTRAINT "sales_not_online_and_delivery_later"`
-- to make the guarantee complete.
ALTER TABLE "sales"
  ADD CONSTRAINT "sales_not_online_and_delivery_later"
  CHECK (NOT ("is_online_order" AND "is_delivery_later")) NOT VALID;
