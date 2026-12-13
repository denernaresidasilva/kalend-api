ALTER TABLE "Service" ADD COLUMN "aiKnowledge" JSONB;
ALTER TABLE "PosProduct" ADD COLUMN "aiKnowledge" JSONB;

CREATE TABLE "AiAssistantTraining" (
  "unitId" UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "version" TEXT NOT NULL,
  "preferences" JSONB NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AiAssistantTraining_pkey" PRIMARY KEY ("unitId"),
  CONSTRAINT "AiAssistantTraining_unitId_companyId_fkey" FOREIGN KEY ("unitId","companyId")
    REFERENCES "BusinessUnit"("id","companyId") ON DELETE CASCADE ON UPDATE NO ACTION
);
