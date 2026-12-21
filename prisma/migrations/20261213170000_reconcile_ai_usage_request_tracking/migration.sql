-- Reconcile the existing AI usage table with the current schema.
-- The database was provisioned before migration history was initialized; preserve
-- existing usage rows while assigning stable request identities and sequence numbers.
ALTER TYPE "AIUsageStatus" ADD VALUE IF NOT EXISTS 'RESERVED';

ALTER TABLE "AIGenerationUsage"
  ADD COLUMN IF NOT EXISTS "reservedTokens" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "requestNumber" INTEGER,
  ADD COLUMN IF NOT EXISTS "requestId" VARCHAR(160);

DROP INDEX IF EXISTS "AIGenerationUsage_batchId_attemptNumber_key";

WITH numbered_usage AS (
  SELECT "id",
         ROW_NUMBER() OVER (PARTITION BY "batchId" ORDER BY "createdAt", "id")::INTEGER AS request_number
  FROM "AIGenerationUsage"
)
UPDATE "AIGenerationUsage" AS usage
SET "requestNumber" = numbered_usage.request_number,
    "requestId" = COALESCE(usage."requestId", usage."id"::TEXT)
FROM numbered_usage
WHERE usage."id" = numbered_usage."id";

ALTER TABLE "AIGenerationUsage"
  ALTER COLUMN "requestNumber" SET NOT NULL,
  ALTER COLUMN "requestId" SET NOT NULL;

CREATE INDEX IF NOT EXISTS "AIGenerationUsage_batchId_attemptNumber_requestNumber_idx"
  ON "AIGenerationUsage"("batchId", "attemptNumber", "requestNumber");
CREATE INDEX IF NOT EXISTS "AIGenerationUsage_batchId_createdAt_idx"
  ON "AIGenerationUsage"("batchId", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "AIGenerationUsage_batchId_requestNumber_key"
  ON "AIGenerationUsage"("batchId", "requestNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "AIGenerationUsage_batchId_requestId_key"
  ON "AIGenerationUsage"("batchId", "requestId");
