-- AlterTable
ALTER TABLE "PublicSignupConsent" ADD COLUMN     "checkoutTarget" TEXT,
ADD COLUMN     "offerId" UUID,
ADD COLUMN     "requestId" UUID,
ADD COLUMN     "signupPlanId" UUID,
ADD COLUMN     "trialEndAction" TEXT,
ADD COLUMN     "trialSubscriptionId" UUID;

-- CreateTable
CREATE TABLE "SystemPage" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "draft" JSONB NOT NULL,
    "published" JSONB,
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "publishedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SystemPage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SystemPageRevision" (
    "id" UUID NOT NULL,
    "pageId" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "content" JSONB NOT NULL,
    "actorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SystemPageRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrialOffer" (
    "id" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "days" INTEGER NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "maxActivations" INTEGER,
    "activations" INTEGER NOT NULL DEFAULT 0,
    "endAction" TEXT NOT NULL,
    "checkoutTarget" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrialOffer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommercialEvent" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "subjectId" UUID NOT NULL,
    "correlationId" UUID NOT NULL,
    "environment" "GatewayEnvironment",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommercialEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SystemPage_key_key" ON "SystemPage"("key");

-- CreateIndex
CREATE UNIQUE INDEX "SystemPageRevision_pageId_number_key" ON "SystemPageRevision"("pageId", "number");

-- CreateIndex
CREATE INDEX "TrialOffer_planId_startsAt_idx" ON "TrialOffer"("planId", "startsAt");

-- CreateIndex
CREATE INDEX "CommercialEvent_correlationId_createdAt_idx" ON "CommercialEvent"("correlationId", "createdAt");

-- CreateIndex
CREATE INDEX "CommercialEvent_createdAt_idx" ON "CommercialEvent"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CommercialEvent_kind_subjectId_key" ON "CommercialEvent"("kind", "subjectId");

-- CreateIndex
CREATE UNIQUE INDEX "PublicSignupConsent_requestId_key" ON "PublicSignupConsent"("requestId");

-- AddForeignKey
ALTER TABLE "PublicSignupConsent" ADD CONSTRAINT "PublicSignupConsent_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "TrialOffer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SystemPageRevision" ADD CONSTRAINT "SystemPageRevision_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "SystemPage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrialOffer" ADD CONSTRAINT "TrialOffer_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "TrialOffer" ADD CONSTRAINT "TrialOffer_policy_check" CHECK (
  days BETWEEN 1 AND 365 AND ("endsAt" IS NULL OR "endsAt" > "startsAt")
  AND ("maxActivations" IS NULL OR "maxActivations" >= activations)
  AND activations >= 0 AND "endAction" IN ('EXPIRE', 'OFFER_CHECKOUT')
  AND "checkoutTarget" IN ('/conta/planos', '/conta/regularizar')
);

CREATE FUNCTION kalend_sales_financial_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  origin_id uuid;
  fact text;
BEGIN
  IF TG_TABLE_NAME = 'Payment' THEN
    SELECT "requestId" INTO origin_id FROM public."PublicSignupConsent"
      WHERE "companyId" = NEW."companyId" AND "requestId" IS NOT NULL LIMIT 1;
    IF origin_id IS NULL THEN RETURN NEW; END IF;
    IF NEW."creationState" = 'CREATED' AND NEW."checkoutUrl" IS NOT NULL THEN
      INSERT INTO public."CommercialEvent" (id, kind, "subjectId", "correlationId", environment)
        VALUES (gen_random_uuid(), 'CHECKOUT_STARTED', NEW.id, origin_id, NEW.environment)
        ON CONFLICT (kind, "subjectId") DO NOTHING;
    END IF;
    fact := CASE
      WHEN NEW."creationState" = 'UNCERTAIN' THEN 'CHECKOUT_ERROR'
      WHEN NEW.status = 'FAILED' THEN 'PAYMENT_FAILED'
      ELSE NULL END;
    IF fact IS NOT NULL THEN
      INSERT INTO public."CommercialEvent" (id, kind, "subjectId", "correlationId", environment)
        VALUES (gen_random_uuid(), fact, NEW.id, origin_id, NEW.environment)
        ON CONFLICT (kind, "subjectId") DO NOTHING;
    END IF;
    RETURN NEW;
  END IF;

  SELECT "requestId" INTO origin_id FROM public."PublicSignupConsent"
    WHERE "companyId" = NEW."companyId" AND "requestId" IS NOT NULL LIMIT 1;
  IF origin_id IS NULL THEN RETURN NEW; END IF;
  IF NEW.status = 'REVIEW' THEN
    INSERT INTO public."CommercialEvent" (id, kind, "subjectId", "correlationId", environment)
      SELECT gen_random_uuid(), 'ACTIVATION_REVIEW', NEW."paymentId", origin_id, p.environment
        FROM public."Payment" p WHERE p.id = NEW."paymentId"
      ON CONFLICT (kind, "subjectId") DO NOTHING;
  ELSIF NEW.status = 'APPLIED' THEN
    INSERT INTO public."CommercialEvent" (id, kind, "subjectId", "correlationId", environment)
      SELECT gen_random_uuid(), 'PAYMENT_CONFIRMED', p.id, origin_id, p.environment
        FROM public."Payment" p WHERE p.id = NEW."paymentId" AND p.status = 'APPROVED' AND p."paidAt" IS NOT NULL
      ON CONFLICT (kind, "subjectId") DO NOTHING;
    INSERT INTO public."CommercialEvent" (id, kind, "subjectId", "correlationId", environment)
      SELECT gen_random_uuid(), 'SUBSCRIPTION_ACTIVATED', NEW."subscriptionId", origin_id, p.environment
        FROM public."Payment" p WHERE p.id = NEW."paymentId" AND p.status = 'APPROVED' AND p."paidAt" IS NOT NULL
      ON CONFLICT (kind, "subjectId") DO NOTHING;
    INSERT INTO public."CommercialEvent" (id, kind, "subjectId", "correlationId", environment)
      SELECT gen_random_uuid(), 'TRIAL_CONVERTED', NEW."companyId", origin_id, p.environment
        FROM public."Payment" p
        WHERE p.id = NEW."paymentId" AND p.status = 'APPROVED' AND p."paidAt" IS NOT NULL
          AND EXISTS (SELECT 1 FROM public."PublicSignupConsent" s
            WHERE s."requestId" = origin_id AND s.source = 'PUBLIC_LP' AND s."trialSubscriptionId" IS NOT NULL)
      ON CONFLICT (kind, "subjectId") DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "sales_payment_events" AFTER INSERT OR UPDATE OF "creationState", "status", "checkoutUrl"
  ON "Payment" FOR EACH ROW EXECUTE FUNCTION kalend_sales_financial_event();
CREATE TRIGGER "sales_payment_evidence_events" AFTER INSERT OR UPDATE OF status
  ON "PaymentEvidence" FOR EACH ROW EXECUTE FUNCTION kalend_sales_financial_event();

-- A rollback can bring up an older API that still accepts legacy trial payloads.
-- Prevent those payloads from bypassing a managed offer's dates, cap or pause.
CREATE FUNCTION kalend_sales_managed_trial_required() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source = 'PUBLIC_LP' AND NEW."offerId" IS NULL AND EXISTS (
    SELECT 1 FROM public."Subscription" s
    JOIN public."TrialOffer" o ON o."planId" = s."planId"
    WHERE s."companyId" = NEW."companyId" AND s.status = 'TRIALING'
  ) THEN
    RAISE EXCEPTION 'TRIAL_OFFER_REQUIRED' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER "sales_managed_trial_required"
  AFTER INSERT ON "PublicSignupConsent" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION kalend_sales_managed_trial_required();
