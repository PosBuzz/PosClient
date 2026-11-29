-- New super-admin permission `security` (docs/online-store/PLAN.md section 21.2): who may see admins whose email bounced, force two-step
-- login on for all shop Admins, and reset another account's two-step login or email. Every super-admin role that already holds
-- `users` (the people who manage accounts today) receives it, so nobody who could do these jobs by role loses the ability.
-- Idempotent: it can be applied to a database that was seeded with the permission already.
INSERT INTO "super_admin_permissions" ("action") VALUES ('security') ON CONFLICT ("action") DO NOTHING;

INSERT INTO "super_admin_role_permissions" ("role_id", "permission_id")
SELECT rp."role_id", sec."id"
FROM "super_admin_role_permissions" rp
JOIN "super_admin_permissions" users_perm ON users_perm."id" = rp."permission_id" AND users_perm."action" = 'users'
CROSS JOIN (SELECT "id" FROM "super_admin_permissions" WHERE "action" = 'security') sec
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
