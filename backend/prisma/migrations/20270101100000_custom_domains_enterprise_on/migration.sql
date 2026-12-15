-- D-143 (owner decision, 2026-12-16): the Enterprise plan gets every feature again, custom domains included. This reverses the
-- data migration of D-136 (20261230110000_custom_domains_off_by_default), which took the feature off Enterprise. Data only, no
-- schema change. Additive and idempotent (ON CONFLICT DO NOTHING): a row an operator already set up keeps its own limit, no
-- other plan is touched, and a database without an 'Enterprise' plan is left exactly as it is. A super-admin can still take the
-- feature off a plan, or off one shop with an override. NULL limit: the app's own cap (5 addresses a shop) applies.
INSERT INTO "plan_features" ("plan_id", "feature_key", "limit_value", "updated_at")
SELECT p."id", 'online_store.custom_domains', NULL, CURRENT_TIMESTAMP
FROM "plans" p
WHERE p."name" = 'Enterprise'
ON CONFLICT ("plan_id", "feature_key") DO NOTHING;
