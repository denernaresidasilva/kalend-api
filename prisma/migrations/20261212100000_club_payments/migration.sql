-- AlterTable
ALTER TABLE "PosPackageWallet" ADD COLUMN     "paymentId" UUID,
ALTER COLUMN "sourceLineId" DROP NOT NULL,
ALTER COLUMN "sourceSaleId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "ClientCyclePayment" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "cycleId" UUID NOT NULL,
    "channel" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BRL',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientCyclePayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClientCyclePayment_companyId_cycleId_idx" ON "ClientCyclePayment"("companyId", "cycleId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientCyclePayment_id_companyId_key" ON "ClientCyclePayment"("id", "companyId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientCyclePayment_channel_reference_key" ON "ClientCyclePayment"("channel", "reference");

-- CreateIndex
CREATE UNIQUE INDEX "PosPackageWallet_paymentId_companyId_key" ON "PosPackageWallet"("paymentId", "companyId");

-- AddForeignKey
ALTER TABLE "PosPackageWallet" ADD CONSTRAINT "PosPackageWallet_paymentId_companyId_fkey" FOREIGN KEY ("paymentId", "companyId") REFERENCES "ClientCyclePayment"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientCyclePayment" ADD CONSTRAINT "ClientCyclePayment_cycleId_companyId_fkey" FOREIGN KEY ("cycleId", "companyId") REFERENCES "PosClientSubscriptionCycle"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PosPackageWallet" ADD CONSTRAINT wallet_funding_source CHECK (
 ("paymentId" IS NULL AND "sourceSaleId" IS NOT NULL AND "sourceLineId" IS NOT NULL)
 OR ("paymentId" IS NOT NULL AND "sourceSaleId" IS NULL AND "sourceLineId" IS NULL));
ALTER TABLE "ClientCyclePayment" ADD CONSTRAINT club_payment_valid CHECK (
 channel IN ('PDV','MERCADO_PAGO') AND currency='BRL' AND "amountCents">0
 AND status IN ('PENDING','PROCESSING','APPROVED','DECLINED','CANCELLED','REFUNDED','REFUND_REVIEW')
 AND ("paidAt" IS NOT NULL) = (status IN ('APPROVED','REFUNDED','REFUND_REVIEW')));
CREATE UNIQUE INDEX club_one_settlement ON "ClientCyclePayment" ("cycleId") WHERE "paidAt" IS NOT NULL;
INSERT INTO "ClientCyclePayment" (id,"companyId","cycleId",channel,reference,"amountCents",status,"paidAt","createdAt","updatedAt")
SELECT gen_random_uuid(), c."companyId", c.id, 'PDV', w."sourceLineId"::text,w."originalCents",
 CASE WHEN c.status='PAID' THEN 'APPROVED' ELSE 'REFUND_REVIEW' END,c."paidAt",c."paidAt",CURRENT_TIMESTAMP
FROM "PosClientSubscriptionCycle" c JOIN "PosPackageWallet" w ON w.id=c."sourceWalletId" AND w."companyId"=c."companyId";
