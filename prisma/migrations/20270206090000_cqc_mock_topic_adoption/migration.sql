-- A ready-made policy or survey adopted for one mock inspection topic.
CREATE TABLE "quality"."CqcMockTopicAdoption" (
    "id" UUID NOT NULL,
    "topicCode" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "libraryId" UUID NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CqcMockTopicAdoption_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CqcMockTopicAdoption_topicCode_kind_libraryId_key" ON "quality"."CqcMockTopicAdoption"("topicCode", "kind", "libraryId");
CREATE INDEX "CqcMockTopicAdoption_kind_libraryId_idx" ON "quality"."CqcMockTopicAdoption"("kind", "libraryId");
