CREATE TABLE "AiUnitAssistantSettings" (
  "unitId" UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "name" TEXT NOT NULL,
  "welcome" TEXT NOT NULL,
  "tone" TEXT NOT NULL,
  "businessInfo" TEXT NOT NULL,
  "schedule" JSONB NOT NULL,
  "humanHandoff" BOOLEAN NOT NULL DEFAULT true,
  "historyEnabled" BOOLEAN NOT NULL DEFAULT false,
  "retentionDays" INTEGER NOT NULL DEFAULT 7,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AiUnitAssistantSettings_pkey" PRIMARY KEY ("unitId"),
  CONSTRAINT "AiUnitAssistantSettings_unitId_companyId_fkey" FOREIGN KEY ("unitId","companyId")
    REFERENCES "BusinessUnit"("id","companyId") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "AiUnitAssistantSettings_retention_check" CHECK ("retentionDays" BETWEEN 1 AND 90)
);
CREATE TABLE "AiWhatsAppRoute" (
  "companyId" UUID NOT NULL,
  "unitId" UUID NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AiWhatsAppRoute_pkey" PRIMARY KEY ("companyId"),
  CONSTRAINT "AiWhatsAppRoute_unitId_companyId_fkey" FOREIGN KEY ("unitId","companyId")
    REFERENCES "BusinessUnit"("id","companyId") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE TABLE "AiWhatsAppContact" (
  "companyId" UUID NOT NULL,
  "unitId" UUID NOT NULL,
  "contactKey" TEXT NOT NULL,
  "phoneEncrypted" TEXT NOT NULL,
  "excluded" BOOLEAN NOT NULL DEFAULT false,
  "human" BOOLEAN NOT NULL DEFAULT false,
  "assigneeId" UUID,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AiWhatsAppContact_pkey" PRIMARY KEY ("unitId","contactKey"),
  CONSTRAINT "AiWhatsAppContact_unitId_companyId_fkey" FOREIGN KEY ("unitId","companyId")
    REFERENCES "BusinessUnit"("id","companyId") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "AiWhatsAppContact_assignment_check" CHECK ("human" OR "assigneeId" IS NULL)
);
CREATE INDEX "AiWhatsAppContact_unitId_updatedAt_idx" ON "AiWhatsAppContact"("unitId","updatedAt");
