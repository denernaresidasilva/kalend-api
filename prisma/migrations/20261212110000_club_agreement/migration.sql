-- CreateTable
CREATE TABLE "ClubAgreement" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "externalId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'CREATING',
    "checkoutUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubAgreement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClubAgreement_externalId_key" ON "ClubAgreement"("externalId");

-- CreateIndex
CREATE INDEX "ClubAgreement_companyId_subscriptionId_idx" ON "ClubAgreement"("companyId", "subscriptionId");

-- AddForeignKey
ALTER TABLE "ClubAgreement" ADD CONSTRAINT "ClubAgreement_subscriptionId_companyId_fkey" FOREIGN KEY ("subscriptionId", "companyId") REFERENCES "PosClientSubscription"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PosClientSubscription" DROP CONSTRAINT client_subscription_manual_only,
 ADD CONSTRAINT club_renewal_mode CHECK(status IN ('ACTIVE','SUSPENDED','CANCELLED') AND "renewalMode" IN ('MANUAL_PDV','CARD') AND "fundedCycles">=0);
CREATE UNIQUE INDEX club_active_agreement ON "ClubAgreement" ("subscriptionId") WHERE status <> 'CANCELLED';
ALTER TABLE "ClubAgreement" ADD CONSTRAINT agreement_valid CHECK ("amountCents">0 AND status IN ('CREATING','PENDING','ACTIVE','SUSPENDED','CANCELLED'));
