-- Owner decision (docs/online-store/PLAN.md 27.1, 29 Nov): the Enterprise plan gets every feature. No plan logic is
-- hard-coded in the app; this one-off data migration only brings an existing production Enterprise plan up to date, the
-- way the development seed does. Additive and idempotent (ON CONFLICT DO NOTHING): nothing is updated or removed, a
-- feature row an operator already set up on the plan keeps its own limit, and a database without an 'Enterprise' plan is
-- left exactly as it is. Super-admins add features to other plans from the plan editor.

-- 1. Every feature, unlimited (NULL limit)
INSERT INTO "plan_features" ("plan_id", "feature_key", "limit_value", "updated_at")
SELECT p."id", f."feature_key", NULL, CURRENT_TIMESTAMP
FROM "plans" p
CROSS JOIN (VALUES
  ('online_store'),
  ('online_store.custom_domains'),
  ('online_store.products'),
  ('online_store.payment_gateways'),
  ('messaging.sms'),
  ('messaging.email'),
  ('messaging.monthly_free_credit'),
  ('campaigns'),
  ('security.two_factor')
) AS f("feature_key")
WHERE p."name" = 'Enterprise'
ON CONFLICT ("plan_id", "feature_key") DO NOTHING;

-- 2. Every permission of the new groups (Online Store, Messaging, Campaigns, ...); the POS ones are the plan's own business
INSERT INTO "plan_permissions" ("plan_id", "permission_id")
SELECT p."id", perm."id"
FROM "plans" p
CROSS JOIN "permissions" perm
WHERE p."name" = 'Enterprise' AND perm."module" <> 'POS'
ON CONFLICT ("plan_id", "permission_id") DO NOTHING;

-- 3. The Admin role of every shop on Enterprise receives them (what a plan-permission change does in the app), except a
--    permission whose features this shop has switched off with an unexpired override (it would break INV-23)
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", perm."id"
FROM "plans" p
JOIN "consumers" c ON c."plan_id" = p."id"
JOIN "roles" r ON r."consumer_id" = c."id" AND r."is_admin"
JOIN "plan_permissions" pp ON pp."plan_id" = p."id"
JOIN "permissions" perm ON perm."id" = pp."permission_id"
WHERE p."name" = 'Enterprise'
  AND perm."module" <> 'POS'
  AND (
    perm."feature_key" IS NULL
    OR EXISTS (
      SELECT 1
      FROM unnest(ARRAY[perm."feature_key"] || COALESCE(perm."alt_feature_keys", ARRAY[]::TEXT[])) AS needed("feature_key")
      JOIN "plan_features" pf ON pf."plan_id" = p."id" AND pf."feature_key" = needed."feature_key"
      WHERE NOT EXISTS (
        SELECT 1 FROM "consumer_feature_overrides" o
        WHERE o."consumer_id" = c."id" AND o."feature_key" = needed."feature_key" AND NOT o."enabled"
          AND (o."expires_at" IS NULL OR o."expires_at" > CURRENT_TIMESTAMP)
      )
    )
  )
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
