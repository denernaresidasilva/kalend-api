CREATE TABLE "Campaign" (
 id UUID PRIMARY KEY, "companyId" UUID NOT NULL REFERENCES "Company"(id) ON DELETE CASCADE,
 code TEXT NOT NULL, name TEXT NOT NULL, active BOOLEAN NOT NULL DEFAULT TRUE,
 "idempotencyKey" TEXT NOT NULL, "requestHash" TEXT NOT NULL,
 "utmSource" TEXT NOT NULL, "utmMedium" TEXT NOT NULL, "utmCampaign" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "campaign_lengths" CHECK (char_length(name) BETWEEN 1 AND 120 AND char_length("utmSource") BETWEEN 1 AND 100 AND char_length("utmMedium") BETWEEN 1 AND 100 AND char_length("utmCampaign") BETWEEN 1 AND 100),
 UNIQUE(id,"companyId"), UNIQUE("companyId",code), UNIQUE("companyId","idempotencyKey")
);
CREATE INDEX "Campaign_companyId_id_idx" ON "Campaign"("companyId",id);
CREATE TABLE "BookingAttribution" (
 "requestId" UUID PRIMARY KEY, "companyId" UUID NOT NULL, "campaignId" UUID NOT NULL,
 "utmSource" TEXT NOT NULL, "utmMedium" TEXT NOT NULL, "utmCampaign" TEXT NOT NULL,
 "utmContent" TEXT, "utmTerm" TEXT, "consentedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "consentVersion" TEXT NOT NULL,
 UNIQUE("requestId","companyId"),
 FOREIGN KEY("requestId","companyId") REFERENCES "BookingRequest"(id,"companyId") ON DELETE RESTRICT,
 FOREIGN KEY("campaignId","companyId") REFERENCES "Campaign"(id,"companyId") ON DELETE RESTRICT,
 CONSTRAINT "attribution_lengths" CHECK (char_length("utmSource") BETWEEN 1 AND 100 AND char_length("utmMedium") BETWEEN 1 AND 100 AND char_length("utmCampaign") BETWEEN 1 AND 100 AND coalesce(char_length("utmContent"),0)<=100 AND coalesce(char_length("utmTerm"),0)<=100)
);
CREATE INDEX "BookingAttribution_companyId_campaignId_idx" ON "BookingAttribution"("companyId","campaignId");
CREATE TRIGGER "booking_attribution_immutable" BEFORE UPDATE OR DELETE ON "BookingAttribution" FOR EACH ROW EXECUTE FUNCTION kalend_package_immutable();
