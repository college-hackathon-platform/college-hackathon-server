ALTER TYPE "ProblemDifficulty" ADD VALUE 'UNRATED';

CREATE TYPE "CodingQuestionOrigin" AS ENUM ('MANUAL', 'IMPORTED');
CREATE TYPE "CodingQuestionReviewStatus" AS ENUM ('PENDING_REVIEW', 'APPROVED', 'REJECTED');

ALTER TABLE "CodingQuestion"
  ADD COLUMN "datasetExternalId" VARCHAR(255),
  ADD COLUMN "questionOrigin" "CodingQuestionOrigin" NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN "datasetName" VARCHAR(120),
  ADD COLUMN "originalFileName" VARCHAR(255),
  ADD COLUMN "originalRowIndex" INTEGER,
  ADD COLUMN "sourcePlatform" VARCHAR(120),
  ADD COLUMN "originalSourceId" INTEGER,
  ADD COLUMN "originalDifficulty" INTEGER,
  ADD COLUMN "originalRating" INTEGER,
  ADD COLUMN "cfContestId" BIGINT,
  ADD COLUMN "cfIndex" VARCHAR(20),
  ADD COLUMN "inputFile" VARCHAR(255),
  ADD COLUMN "outputFile" VARCHAR(255),
  ADD COLUMN "contentHash" VARCHAR(64),
  ADD COLUMN "importBatchId" UUID,
  ADD COLUMN "referenceSolutionMetadata" JSONB,
  ADD COLUMN "reviewStatus" "CodingQuestionReviewStatus" NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN "validationStatus" VARCHAR(40) NOT NULL DEFAULT 'PASSED',
  ADD COLUMN "rightsReviewStatus" VARCHAR(40) NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN "reviewWarnings" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "reviewNote" TEXT,
  ADD COLUMN "reviewedById" UUID;

CREATE UNIQUE INDEX "CodingQuestion_datasetExternalId_key"
  ON "CodingQuestion"("datasetExternalId");
CREATE INDEX "CodingQuestion_questionOrigin_status_idx"
  ON "CodingQuestion"("questionOrigin", "status");
CREATE INDEX "CodingQuestion_reviewStatus_status_idx"
  ON "CodingQuestion"("reviewStatus", "status");
CREATE INDEX "CodingQuestion_rightsReviewStatus_idx"
  ON "CodingQuestion"("rightsReviewStatus");
CREATE INDEX "CodingQuestion_datasetName_originalFileName_originalRowIndex_idx"
  ON "CodingQuestion"("datasetName", "originalFileName", "originalRowIndex");
CREATE INDEX "CodingQuestion_sourcePlatform_idx"
  ON "CodingQuestion"("sourcePlatform");
CREATE INDEX "CodingQuestion_originalRating_idx"
  ON "CodingQuestion"("originalRating");
CREATE INDEX "CodingQuestion_contentHash_idx"
  ON "CodingQuestion"("contentHash");

ALTER TABLE "CodingQuestion"
  ADD CONSTRAINT "CodingQuestion_importBatchId_fkey"
  FOREIGN KEY ("importBatchId") REFERENCES "CodingImportJob"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CodingQuestion"
  ADD CONSTRAINT "CodingQuestion_reviewedById_fkey"
  FOREIGN KEY ("reviewedById") REFERENCES "User"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
