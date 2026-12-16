-- New super-admin permission `messaging` (docs/online-store/PLAN.md section 22): the SMS price table, crediting a shop, and
-- the SMS kill switches. Every super-admin role that already holds `billing` (the people who handle shop money today)
-- receives it, so nobody who could do these jobs by role loses the ability. Idempotent.
INSERT INTO "super_admin_permissions" ("action") VALUES ('messaging') ON CONFLICT ("action") DO NOTHING;

INSERT INTO "super_admin_role_permissions" ("role_id", "permission_id")
SELECT rp."role_id", msg."id"
FROM "super_admin_role_permissions" rp
JOIN "super_admin_permissions" billing_perm ON billing_perm."id" = rp."permission_id" AND billing_perm."action" = 'billing'
CROSS JOIN (SELECT "id" FROM "super_admin_permissions" WHERE "action" = 'messaging') msg
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
