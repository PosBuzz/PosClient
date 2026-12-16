-- D-136 (owner decision): own web addresses (custom domains) are not offered at launch, so no plan has the feature by default.
-- The only plan that got it is Enterprise (migration 20261129220000, "every feature"). Data only, no schema change: it takes
-- the 'online_store.custom_domains' row off a plan named 'Enterprise', except when a shop on that plan already has an own
-- address (kind CUSTOM), so no live shop loses a working address. A super-admin can add the feature to any plan again from
-- the plan editor, or give it to one shop as an override. Idempotent; a database without an 'Enterprise' plan is left as it is.
DELETE FROM "plan_features" pf
USING "plans" p
WHERE pf."plan_id" = p."id"
  AND p."name" = 'Enterprise'
  AND pf."feature_key" = 'online_store.custom_domains'
  AND NOT EXISTS (
    SELECT 1
    FROM "store_domains" d
    JOIN "consumers" c ON c."id" = d."consumer_id"
    WHERE c."plan_id" = p."id" AND d."kind" = 'CUSTOM'
  );
