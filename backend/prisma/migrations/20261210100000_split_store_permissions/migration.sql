-- D-110: viewing and managing are separate permissions (docs/SYSTEM.md D-110). Additive and idempotent: nothing is removed,
-- and nobody loses access, because every plan and every role that holds an old permission receives the new ones that keep
-- its behaviour (the exact before/after matrix is in D-110 and tested by BE-MIG-010 to BE-MIG-016).
-- Kept in step with backend/src/common/features/permission-catalog.ts by permission-catalog.spec.ts (BE-PGRP-009).

-- 1. The new permission rows, and the new wording of two old ones (online_store.orders is now "manage", online_store.payments
--    is now "manage", online_store.seo is now "edit")
INSERT INTO "permissions" ("action", "module", "label", "description", "feature_key")
VALUES
  ('promotions.view', 'POS', 'View promotions', 'See the list of promotions, their rules and the sales that used them. Applying a promotion at the counter needs only Sales.', NULL),
  ('promotions.manage', 'POS', 'Manage promotions', 'Create, change, switch off and delete promotions. A promotion that applies on the website also needs Web offers.', NULL),
  ('online_store.seo', 'ONLINE_STORE', 'Edit SEO & Google', 'Change the SEO and Google settings. Seeing the SEO screen needs only View Online Store.', 'online_store'),
  ('online_store.offers', 'ONLINE_STORE', 'Web offers', 'Create, change or delete a promotion that applies on the website (an automatic promotion on all branches or on the Online branch). It is needed in addition to Manage promotions.', 'online_store'),
  ('online_store.orders', 'ONLINE_STORE', 'Manage web orders', 'Change the status of web orders, verify send-money payments, ask the gateway again about a payment and block phone numbers. Needs View web orders (and Sales on the Online Orders screen).', 'online_store'),
  ('online_store.orders.view', 'ONLINE_STORE', 'View web orders', 'See web orders on the Online Orders screen and the list of blocked phone numbers. Without it a person sees only the online orders staff entered by hand.', 'online_store'),
  ('online_store.payments', 'ONLINE_STORE', 'Manage online payments', 'Turn payment gateways and send-money methods on and off, rename them and run the connection test. Keys need Gateway keys. Needs View online payments.', 'online_store'),
  ('online_store.payments.view', 'ONLINE_STORE', 'View online payments', 'Open the Payments screen (read-only) and the payment window of a web order: attempts, checks and refunds.', 'online_store'),
  ('online_store.payments.refund', 'ONLINE_STORE', 'Refund online payments', 'Refund an online payment to the customer, or send a refund again. Needs View online payments.', 'online_store'),
  ('online_store.messages.sms', 'ONLINE_STORE', 'Order SMS switches', 'Switch the automatic order-placed SMS and payment-received SMS of the website on or off. They cost SMS credit.', 'messaging.sms'),
  ('online_store.messages.email', 'ONLINE_STORE', 'Order email switches', 'Switch the automatic order-placed email and payment-received email of the website on or off.', 'messaging.email'),
  ('campaigns.send', 'CAMPAIGNS', 'Send campaigns', 'Send or schedule an SMS campaign. There is no separate approval step.', 'campaigns'),
  ('campaigns.send_email', 'CAMPAIGNS', 'Send email campaigns', 'Send or schedule an email campaign. The shop also needs the email feature.', 'campaigns')
ON CONFLICT ("action") DO UPDATE
SET "module" = EXCLUDED."module",
    "label" = EXCLUDED."label",
    "description" = EXCLUDED."description",
    "feature_key" = EXCLUDED."feature_key";

-- 2. Plans: a plan that includes an old permission includes the new ones that keep what it allowed. A plan only gets a
--    permission whose feature it has (promotions have none).
--      sales                -> promotions.view, promotions.manage, online_store.orders.view (sales staff saw web orders)
--      online_store.orders  -> online_store.orders.view, online_store.payments.view (the order's payment window)
--      online_store.payments-> online_store.payments.view, online_store.payments.refund
INSERT INTO "plan_permissions" ("plan_id", "permission_id")
SELECT DISTINCT pp."plan_id", np."id"
FROM "plan_permissions" pp
JOIN "permissions" op ON op."id" = pp."permission_id"
JOIN (VALUES
  ('sales', 'promotions.view'),
  ('sales', 'promotions.manage'),
  ('sales', 'online_store.orders.view'),
  ('online_store.orders', 'online_store.orders.view'),
  ('online_store.orders', 'online_store.payments.view'),
  ('online_store.payments', 'online_store.payments.view'),
  ('online_store.payments', 'online_store.payments.refund')
) AS m("old_action", "new_action") ON m."old_action" = op."action"
JOIN "permissions" np ON np."action" = m."new_action"
WHERE np."feature_key" IS NULL
   OR EXISTS (
     SELECT 1 FROM "plan_features" pf
     WHERE pf."plan_id" = pp."plan_id"
       AND pf."feature_key" = ANY (ARRAY[np."feature_key"] || COALESCE(np."alt_feature_keys", ARRAY[]::TEXT[]))
   )
ON CONFLICT ("plan_id", "permission_id") DO NOTHING;

-- 3. The Enterprise plan gets every new permission, as it got every permission of the new groups (20261129220000)
INSERT INTO "plan_permissions" ("plan_id", "permission_id")
SELECT p."id", perm."id"
FROM "plans" p
CROSS JOIN "permissions" perm
WHERE p."name" = 'Enterprise'
  AND perm."action" IN (
    'promotions.view', 'promotions.manage', 'online_store.orders.view', 'online_store.payments.view',
    'online_store.payments.refund', 'online_store.messages.sms', 'online_store.messages.email', 'campaigns.send_email'
  )
ON CONFLICT ("plan_id", "permission_id") DO NOTHING;

-- 4. Roles: a role that holds an old permission receives the matching new ones, when its shop's plan includes them and the
--    shop's effective features allow them (the rule INV-23 checks: an unexpired override beats the plan's own row)
WITH eff AS (
  SELECT c."id" AS "consumer_id", f."feature_key"
  FROM "consumers" c
  JOIN "plan_features" f ON f."plan_id" = c."plan_id"
  WHERE NOT EXISTS (
    SELECT 1 FROM "consumer_feature_overrides" o
    WHERE o."consumer_id" = c."id" AND o."feature_key" = f."feature_key"
      AND (o."expires_at" IS NULL OR o."expires_at" > now()))
  UNION
  SELECT o."consumer_id", o."feature_key" FROM "consumer_feature_overrides" o
  WHERE o."enabled" AND (o."expires_at" IS NULL OR o."expires_at" > now())
)
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT DISTINCT rp."role_id", np."id"
FROM "role_permissions" rp
JOIN "roles" r ON r."id" = rp."role_id"
JOIN "consumers" c ON c."id" = r."consumer_id"
JOIN "permissions" op ON op."id" = rp."permission_id"
JOIN (VALUES
  ('sales', 'promotions.view'),
  ('sales', 'promotions.manage'),
  ('sales', 'online_store.orders.view'),
  ('online_store.orders', 'online_store.orders.view'),
  ('online_store.orders', 'online_store.payments.view'),
  ('online_store.payments', 'online_store.payments.view'),
  ('online_store.payments', 'online_store.payments.refund')
) AS m("old_action", "new_action") ON m."old_action" = op."action"
JOIN "permissions" np ON np."action" = m."new_action"
WHERE EXISTS (
    SELECT 1 FROM "plan_permissions" pp
    WHERE pp."plan_id" = c."plan_id" AND pp."permission_id" = np."id")
  AND (np."feature_key" IS NULL OR EXISTS (
    SELECT 1 FROM eff
    WHERE eff."consumer_id" = c."id"
      AND eff."feature_key" = ANY (ARRAY[np."feature_key"] || COALESCE(np."alt_feature_keys", ARRAY[]::TEXT[]))))
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

-- 5. Admin roles hold every permission their plan includes (the app does this on a plan change)
WITH eff AS (
  SELECT c."id" AS "consumer_id", f."feature_key"
  FROM "consumers" c
  JOIN "plan_features" f ON f."plan_id" = c."plan_id"
  WHERE NOT EXISTS (
    SELECT 1 FROM "consumer_feature_overrides" o
    WHERE o."consumer_id" = c."id" AND o."feature_key" = f."feature_key"
      AND (o."expires_at" IS NULL OR o."expires_at" > now()))
  UNION
  SELECT o."consumer_id", o."feature_key" FROM "consumer_feature_overrides" o
  WHERE o."enabled" AND (o."expires_at" IS NULL OR o."expires_at" > now())
)
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", np."id"
FROM "roles" r
JOIN "consumers" c ON c."id" = r."consumer_id"
JOIN "plan_permissions" pp ON pp."plan_id" = c."plan_id"
JOIN "permissions" np ON np."id" = pp."permission_id"
WHERE r."is_admin"
  AND np."action" IN (
    'promotions.view', 'promotions.manage', 'online_store.orders.view', 'online_store.payments.view',
    'online_store.payments.refund', 'online_store.messages.sms', 'online_store.messages.email', 'campaigns.send_email'
  )
  AND (np."feature_key" IS NULL OR EXISTS (
    SELECT 1 FROM eff
    WHERE eff."consumer_id" = c."id"
      AND eff."feature_key" = ANY (ARRAY[np."feature_key"] || COALESCE(np."alt_feature_keys", ARRAY[]::TEXT[]))))
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
