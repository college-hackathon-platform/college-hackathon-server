-- CreateTable
CREATE TABLE "PracticeQuestionView" (
    "userId" UUID NOT NULL,
    "questionId" UUID NOT NULL,
    "firstViewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastViewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PracticeQuestionView_pkey" PRIMARY KEY ("userId", "questionId")
);

-- CreateIndex
CREATE INDEX "PracticeQuestionView_userId_lastViewedAt_idx" ON "PracticeQuestionView"("userId", "lastViewedAt");

-- CreateIndex
CREATE INDEX "PracticeQuestionView_questionId_idx" ON "PracticeQuestionView"("questionId");

-- AddForeignKey
ALTER TABLE "PracticeQuestionView" ADD CONSTRAINT "PracticeQuestionView_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PracticeQuestionView" ADD CONSTRAINT "PracticeQuestionView_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "CodingQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;