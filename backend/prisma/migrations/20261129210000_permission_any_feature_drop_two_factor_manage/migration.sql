-- A permission may need ANY of several features: it is usable when the shop has `feature_key` OR one of
-- `alt_feature_keys` (docs/online-store/PLAN.md 27.4: messaging works with SMS or email). Additive: one new column
-- with an empty default, so every existing permission keeps its single-feature rule.
-- AlterTable
ALTER TABLE "permissions" ADD COLUMN     "alt_feature_keys" TEXT[] DEFAULT ARRAY[]::TEXT[];

UPDATE "permissions" SET "alt_feature_keys" = ARRAY['messaging.email']
WHERE "action" IN ('messaging.view', 'messaging.send', 'messaging.templates', 'messaging.settings', 'messaging.billing');


-- Owner decision (29 Nov): every user switches their own two-step login and admins control staff through the existing
-- `users` permission, so `security.two_factor.manage` is not needed. Removed only when no role holds it (it was never on a
-- deployed plan; a plan that lists it loses the link first). A role that does hold it keeps it, harmlessly, and an
-- operator can remove it by hand.
DELETE FROM "plan_permissions" WHERE "permission_id" IN (
  SELECT p."id" FROM "permissions" p
  WHERE p."action" = 'security.two_factor.manage'
    AND NOT EXISTS (SELECT 1 FROM "role_permissions" rp WHERE rp."permission_id" = p."id")
);
DELETE FROM "permissions" p
WHERE p."action" = 'security.two_factor.manage'
  AND NOT EXISTS (SELECT 1 FROM "role_permissions" rp WHERE rp."permission_id" = p."id");
