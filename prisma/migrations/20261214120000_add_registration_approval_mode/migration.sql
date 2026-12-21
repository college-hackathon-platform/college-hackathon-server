-- Add per-event / per-contest registration approval mode.
-- MANUAL preserves the historical behaviour (registrations stay pending
-- until an Admin confirms them). Existing rows therefore default to MANUAL
-- for events, and existing pending registrations are NOT auto-approved.
-- For coding contests the historical default was automatic approval
-- (requiresApproval=false), so the new column defaults to AUTOMATIC and is
-- backfilled from requiresApproval to keep behaviour unchanged.

CREATE TYPE "RegistrationApprovalMode" AS ENUM ('MANUAL', 'AUTOMATIC');

ALTER TABLE "Event"
  ADD COLUMN "registrationApprovalMode" "RegistrationApprovalMode" NOT NULL DEFAULT 'MANUAL';

ALTER TABLE "CodingContest"
  ADD COLUMN "registrationApprovalMode" "RegistrationApprovalMode" NOT NULL DEFAULT 'AUTOMATIC';

UPDATE "CodingContest"
SET "registrationApprovalMode" = CASE
  WHEN "requiresApproval" THEN 'MANUAL'::"RegistrationApprovalMode"
  ELSE 'AUTOMATIC'::"RegistrationApprovalMode"
END;
