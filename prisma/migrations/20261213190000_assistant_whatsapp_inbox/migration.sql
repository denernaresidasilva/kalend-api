CREATE TABLE "AiWhatsAppInbound" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "unitId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "messageKey" TEXT NOT NULL,
    "contactKey" TEXT NOT NULL,
    "payloadEncrypted" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "leaseUntil" TIMESTAMP(3),
    "processedAt" TIMESTAMP(3),
    CONSTRAINT "AiWhatsAppInbound_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AiWhatsAppInbound_unitId_companyId_fkey" FOREIGN KEY ("unitId","companyId")
      REFERENCES "BusinessUnit"("id","companyId") ON DELETE CASCADE ON UPDATE NO ACTION,
    CONSTRAINT "AiWhatsAppInbound_processing_check" CHECK (
      ("status" = 'PENDING' AND "leaseUntil" IS NULL AND "processedAt" IS NULL AND "payloadEncrypted" IS NOT NULL)
      OR ("status" = 'PROCESSING' AND "leaseUntil" IS NOT NULL AND "processedAt" IS NULL AND "payloadEncrypted" IS NOT NULL)
      OR ("status" IN ('REPLIED','SUPPRESSED','FAILED','UNCERTAIN','EXPIRED')
        AND "leaseUntil" IS NULL AND "processedAt" IS NOT NULL AND "payloadEncrypted" IS NULL)
    )
);
CREATE UNIQUE INDEX "AiWhatsAppInbound_connectionId_messageKey_key" ON "AiWhatsAppInbound"("connectionId","messageKey");
CREATE INDEX "AiWhatsAppInbound_status_createdAt_id_idx" ON "AiWhatsAppInbound"("status","createdAt","id");
CREATE INDEX "AiWhatsAppInbound_companyId_unitId_contactKey_createdAt_id_idx" ON "AiWhatsAppInbound"("companyId","unitId","contactKey","createdAt","id");
CREATE UNIQUE INDEX "AiWhatsAppInbound_single_claim" ON "AiWhatsAppInbound"("companyId","unitId","contactKey") WHERE "status" = 'PROCESSING';
