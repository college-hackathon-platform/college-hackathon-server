-- CreateEnum
CREATE TYPE "AssessmentEvaluatorInvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED');

-- CreateTable
CREATE TABLE "AssessmentEvaluatorInvitation" (
    "id" UUID NOT NULL,
    "assessmentId" UUID NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "name" VARCHAR(255),
    "tokenHash" VARCHAR(64) NOT NULL,
    "status" "AssessmentEvaluatorInvitationStatus" NOT NULL DEFAULT 'PENDING',
    "emailDeliveryStatus" "EventEvaluatorEmailDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "emailDeliveryError" VARCHAR(500),
    "emailedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "acceptedByUserId" UUID,
    "revokedAt" TIMESTAMP(3),
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssessmentEvaluatorInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AssessmentEvaluatorInvitation_assessmentId_idx" ON "AssessmentEvaluatorInvitation"("assessmentId");

-- CreateIndex
CREATE INDEX "AssessmentEvaluatorInvitation_email_idx" ON "AssessmentEvaluatorInvitation"("email");

-- CreateIndex
CREATE INDEX "AssessmentEvaluatorInvitation_status_idx" ON "AssessmentEvaluatorInvitation"("status");

-- CreateIndex
CREATE INDEX "AssessmentEvaluatorInvitation_expiresAt_idx" ON "AssessmentEvaluatorInvitation"("expiresAt");

-- CreateIndex
CREATE INDEX "AssessmentEvaluatorInvitation_assessmentId_status_idx" ON "AssessmentEvaluatorInvitation"("assessmentId", "status");

-- CreateIndex
CREATE INDEX "AssessmentEvaluatorInvitation_acceptedByUserId_idx" ON "AssessmentEvaluatorInvitation"("acceptedByUserId");

-- AddForeignKey
ALTER TABLE "AssessmentEvaluatorInvitation" ADD CONSTRAINT "AssessmentEvaluatorInvitation_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "Assessment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentEvaluatorInvitation" ADD CONSTRAINT "AssessmentEvaluatorInvitation_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentEvaluatorInvitation" ADD CONSTRAINT "AssessmentEvaluatorInvitation_acceptedByUserId_fkey" FOREIGN KEY ("acceptedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
