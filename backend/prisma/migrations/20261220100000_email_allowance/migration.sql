-- D-120: the monthly email allowance is a plan feature (`messaging.monthly_email_allowance`) whose limit is the number of
-- campaign emails a shop may send in a calendar month (Asia/Dhaka). A plan without the row, or with a blank limit, has no
-- limit, so every existing plan keeps sending exactly as before and nothing is added to them. Only the Enterprise plan gets the
-- row (blank = unlimited), the way it holds every other feature. Additive and idempotent; a row an operator already set keeps
-- its own limit; a database without an 'Enterprise' plan is left as it is.
INSERT INTO "plan_features" ("plan_id", "feature_key", "limit_value", "updated_at")
SELECT p."id", 'messaging.monthly_email_allowance', NULL, CURRENT_TIMESTAMP
FROM "plans" p
WHERE p."name" = 'Enterprise'
ON CONFLICT ("plan_id", "feature_key") DO NOTHING;
