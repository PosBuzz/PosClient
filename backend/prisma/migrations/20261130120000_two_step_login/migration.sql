-- Two-step login by email code (docs/online-store/PLAN.md section 21.2, Step 2b). Additive. Defaults: ON for shop users whose role is
-- an Admin role, OFF for everyone else; super-admins are always on. Nobody is challenged until they confirm their email
-- (email_confirmed_at stays NULL for every existing account), so the release locks nobody out.
-- AlterTable
ALTER TABLE "users" ADD COLUMN "two_factor_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "email_confirmed_at" TIMESTAMP(3);
ALTER TABLE "super_admins" ADD COLUMN "email_confirmed_at" TIMESTAMP(3);

UPDATE "users" SET "two_factor_enabled" = true WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "is_admin" = true);

-- CreateEnum
CREATE TYPE "AuthSubjectType" AS ENUM ('SUPER_ADMIN', 'USER');
CREATE TYPE "AuthChallengePurpose" AS ENUM ('LOGIN', 'CONFIRM_EMAIL', 'TOGGLE_TWO_FACTOR');

-- CreateTable
CREATE TABLE "auth_challenges" (
    "id" TEXT NOT NULL,
    "subject_type" "AuthSubjectType" NOT NULL,
    "subject_id" INTEGER NOT NULL,
    "purpose" "AuthChallengePurpose" NOT NULL,
    "code_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumed_at" TIMESTAMP(3),
    "send_count" INTEGER NOT NULL DEFAULT 1,
    "first_sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "auth_challenges_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "auth_challenges_subject_type_subject_id_created_at_idx" ON "auth_challenges"("subject_type", "subject_id", "created_at");

CREATE TABLE "security_audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "action" TEXT NOT NULL,
    "actor_type" TEXT NOT NULL,
    "actor_id" INTEGER,
    "target_type" TEXT,
    "target_id" INTEGER,
    "shop_id" INTEGER,
    "ip" TEXT,
    "detail" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "security_audit_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "security_audit_logs_target_type_target_id_created_at_idx" ON "security_audit_logs"("target_type", "target_id", "created_at");
CREATE INDEX "security_audit_logs_created_at_idx" ON "security_audit_logs"("created_at");

CREATE TABLE "security_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "force_admin_two_factor" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "security_settings_pkey" PRIMARY KEY ("id")
);
INSERT INTO "security_settings" ("id", "force_admin_two_factor") VALUES (1, true);
