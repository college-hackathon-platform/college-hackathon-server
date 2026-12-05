-- CreateTable
CREATE TABLE "ManagementAudit" (
    "id" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "resourceType" VARCHAR(40) NOT NULL,
    "resourceId" UUID NOT NULL,
    "action" VARCHAR(60) NOT NULL,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ManagementAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ManagementAudit_resourceType_resourceId_createdAt_idx" ON "ManagementAudit"("resourceType", "resourceId", "createdAt");
