ALTER TABLE "AiToolAudit"
 ADD COLUMN "cachedInputTokens" INTEGER,
 ADD COLUMN "audioSeconds" DOUBLE PRECISION,
 ADD COLUMN "pricingVersion" TEXT,
 ADD COLUMN "reservedTokens" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AiToolAudit" ADD CONSTRAINT "AiToolAudit_platform_usage_check" CHECK (
 "reservedTokens" >= 0 AND
 ("cachedInputTokens" IS NULL OR "cachedInputTokens" BETWEEN 0 AND "inputTokens") AND
 ("audioSeconds" IS NULL OR ("audioSeconds" > 0 AND "audioSeconds" <= 61))
);
CREATE INDEX "AiToolAudit_createdAt_provider_idx" ON "AiToolAudit"("createdAt","provider");

CREATE TABLE "AiPlatformSettings" (
 "key" TEXT NOT NULL DEFAULT 'GLOBAL',
 "enabled" BOOLEAN NOT NULL DEFAULT false,
 "maxCostCents" INTEGER NOT NULL,
 "companyDefaultTokens" INTEGER NOT NULL,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "AiPlatformSettings_pkey" PRIMARY KEY ("key"),
 CONSTRAINT "AiPlatformSettings_limits_check" CHECK ("key"='GLOBAL' AND "maxCostCents">0 AND "companyDefaultTokens">0)
);
CREATE TABLE "AiCompanyBudget" (
 "companyId" UUID NOT NULL,
 "maxCostCents" INTEGER NOT NULL,
 "blocked" BOOLEAN NOT NULL DEFAULT false,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "AiCompanyBudget_pkey" PRIMARY KEY ("companyId"),
 CONSTRAINT "AiCompanyBudget_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 CONSTRAINT "AiCompanyBudget_limits_check" CHECK ("maxCostCents">0)
);
CREATE TABLE "AiPlanQuota" (
 "planId" UUID NOT NULL,
 "maxTokens" INTEGER NOT NULL,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "AiPlanQuota_pkey" PRIMARY KEY ("planId"),
 CONSTRAINT "AiPlanQuota_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 CONSTRAINT "AiPlanQuota_limits_check" CHECK ("maxTokens">0)
);
