BEGIN;

-- CreateEnum
CREATE TYPE "SaasAmendmentKind" AS ENUM ('ADDON', 'UPGRADE', 'NEXT_PLAN');

-- CreateEnum
CREATE TYPE "SaasAddonResource" AS ENUM ('PROFESSIONALS', 'UNITS', 'CLIENTS', 'FEATURE');

-- CreateTable
CREATE TABLE "SaasAddonOffer" (
    "id" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "resource" "SaasAddonResource" NOT NULL,
    "featureCode" TEXT,
    "billingInterval" "BillingInterval" NOT NULL,
    "unitPriceCents" INTEGER NOT NULL,
    "maxQuantity" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SaasAddonOffer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SaasAmendment" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "offerId" UUID,
    "targetPlanId" UUID,
    "kind" "SaasAmendmentKind" NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "resource" "SaasAddonResource",
    "featureCode" TEXT,
    "quantity" INTEGER NOT NULL,
    "creditCents" INTEGER NOT NULL,
    "debitCents" INTEGER NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "activatedAt" TIMESTAMP(3),
    "cancellationRequestedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SaasAmendment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SaasAddonOffer_planId_code_billingInterval_key" ON "SaasAddonOffer"("planId", "code", "billingInterval");

-- CreateIndex
CREATE UNIQUE INDEX "SaasAmendment_paymentId_key" ON "SaasAmendment"("paymentId");

-- CreateIndex
CREATE INDEX "SaasAmendment_subscriptionId_endsAt_idx" ON "SaasAmendment"("subscriptionId", "endsAt");

-- CreateIndex
CREATE INDEX "SaasAmendment_companyId_createdAt_idx" ON "SaasAmendment"("companyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SaasAmendment_paymentId_companyId_key" ON "SaasAmendment"("paymentId", "companyId");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_id_companyId_key" ON "Subscription"("id", "companyId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_id_companyId_key" ON "Payment"("id", "companyId");

-- AddForeignKey
ALTER TABLE "SaasAddonOffer" ADD CONSTRAINT "SaasAddonOffer_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaasAmendment" ADD CONSTRAINT "SaasAmendment_subscriptionId_companyId_fkey" FOREIGN KEY ("subscriptionId", "companyId") REFERENCES "Subscription"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaasAmendment" ADD CONSTRAINT "SaasAmendment_paymentId_companyId_fkey" FOREIGN KEY ("paymentId", "companyId") REFERENCES "Payment"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SaasAmendment" ADD CONSTRAINT "SaasAmendment_targetPlanId_fkey" FOREIGN KEY ("targetPlanId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "SaasAddonOffer" ADD CONSTRAINT saas_addon_offer_terms CHECK (
  "unitPriceCents" > 0 AND "maxQuantity" BETWEEN 1 AND 100
  AND ("resource" = 'FEATURE') = ("featureCode" IS NOT NULL)
  AND ("resource" <> 'FEATURE' OR "maxQuantity" = 1)
);

ALTER TABLE "SaasAmendment" ADD CONSTRAINT saas_amendment_terms CHECK (
  "startsAt" < "endsAt" AND "quantity" BETWEEN 1 AND 100
  AND "creditCents" >= 0 AND "debitCents" > "creditCents"
  AND ("kind" = 'ADDON') = ("resource" IS NOT NULL)
  AND ("kind" = 'ADDON') = ("targetPlanId" IS NULL)
  AND ("kind" = 'ADDON') = ("offerId" IS NOT NULL)
  AND ("resource" IS NOT DISTINCT FROM 'FEATURE'::"SaasAddonResource") = ("featureCode" IS NOT NULL)
  AND ("kind" = 'ADDON' OR "quantity" = 1)
);

CREATE FUNCTION kalend_saas_amendment_terms_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR
    (to_jsonb(NEW) - ARRAY['activatedAt', 'cancellationRequestedAt'] IS DISTINCT FROM
     to_jsonb(OLD) - ARRAY['activatedAt', 'cancellationRequestedAt']) OR
    (OLD."activatedAt" IS NOT NULL AND NEW."activatedAt" IS DISTINCT FROM OLD."activatedAt") OR
    (OLD."cancellationRequestedAt" IS NOT NULL AND NEW."cancellationRequestedAt" IS DISTINCT FROM OLD."cancellationRequestedAt")
  THEN
    RAISE EXCEPTION 'SaaS amendment terms are immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER saas_amendment_terms_guard BEFORE UPDATE OR DELETE ON "SaasAmendment"
FOR EACH ROW EXECUTE FUNCTION kalend_saas_amendment_terms_guard();

-- Keep the promised limits and features available during the purchased term.
CREATE FUNCTION kalend_saas_target_capacity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target UUID;
BEGIN
  IF TG_TABLE_NAME = 'Plan' THEN
    IF (NEW."maxProfessionals", NEW."maxClients", NEW."maxUnits", NEW."maxMessages")
      IS NOT DISTINCT FROM (OLD."maxProfessionals", OLD."maxClients", OLD."maxUnits", OLD."maxMessages")
    THEN RETURN NEW; END IF;
    target := OLD.id;
  ELSE
    IF TG_OP = 'UPDATE' AND
      (NEW."planId", NEW.code, NEW.enabled) IS NOT DISTINCT FROM (OLD."planId", OLD.code, OLD.enabled)
    THEN RETURN NEW; END IF;
    target := OLD."planId";
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."SaasAmendment" a
    JOIN public."Payment" p ON (p.id,p."companyId") = (a."paymentId",a."companyId")
    WHERE a."targetPlanId" = target AND a."endsAt" > CURRENT_TIMESTAMP
      AND p.status IN ('PENDING','APPROVED')
  ) THEN
    RAISE EXCEPTION 'SaaS target plan has purchased or pending periods';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER saas_target_plan_capacity_guard BEFORE UPDATE ON "Plan"
FOR EACH ROW EXECUTE FUNCTION kalend_saas_target_capacity_guard();
CREATE TRIGGER saas_target_plan_feature_guard BEFORE UPDATE OR DELETE ON "PlanFeature"
FOR EACH ROW EXECUTE FUNCTION kalend_saas_target_capacity_guard();

COMMIT;
