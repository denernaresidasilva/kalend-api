ALTER TABLE "BookingRequest" ADD COLUMN "aiRequested" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AiAssistantSettings" ADD COLUMN "professionalApproval" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AiWhatsAppContact" ADD COLUMN "bookingOffer" JSONB;
CREATE INDEX "BookingRequest_aiRequested_companyId_createdAt_idx"
  ON "BookingRequest"("aiRequested","companyId","createdAt");

ALTER TABLE "BookingRequest" ADD COLUMN "aiDelivery" JSONB;
ALTER TABLE "AiWhatsAppInbound" ADD COLUMN "bookingNoticeId" UUID;
CREATE UNIQUE INDEX "AiWhatsAppInbound_bookingNoticeId_key" ON "AiWhatsAppInbound"("bookingNoticeId");
ALTER TABLE "AiWhatsAppInbound" DROP CONSTRAINT "AiWhatsAppInbound_processing_check";
ALTER TABLE "AiWhatsAppInbound" ADD CONSTRAINT "AiWhatsAppInbound_processing_check" CHECK (
  ("status" = 'PENDING' AND "leaseUntil" IS NULL AND "processedAt" IS NULL
    AND (("payloadEncrypted" IS NOT NULL) <> ("bookingNoticeId" IS NOT NULL)))
  OR ("status" = 'PROCESSING' AND "leaseUntil" IS NOT NULL AND "processedAt" IS NULL
    AND (("payloadEncrypted" IS NOT NULL) <> ("bookingNoticeId" IS NOT NULL)))
  OR ("status" IN ('REPLIED','SUPPRESSED','FAILED','UNCERTAIN','EXPIRED')
    AND "leaseUntil" IS NULL AND "processedAt" IS NOT NULL AND "payloadEncrypted" IS NULL)
);
