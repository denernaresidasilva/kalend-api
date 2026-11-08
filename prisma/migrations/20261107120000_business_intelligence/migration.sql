ALTER TABLE "Membership" DROP CONSTRAINT "membership_restrictions_known";
ALTER TABLE "Membership" ADD CONSTRAINT "membership_restrictions_known" CHECK ("restrictedCapabilities" <@ ARRAY['pos','cash_manage','refunds','reports','inventory','expenses']::TEXT[]);
CREATE TABLE "BusinessExpense" (
 id UUID PRIMARY KEY, "companyId" UUID NOT NULL REFERENCES "Company"(id) ON DELETE RESTRICT,
 "idempotencyKey" TEXT NOT NULL, "requestHash" TEXT NOT NULL, "amountCents" INTEGER NOT NULL,
 category TEXT NOT NULL, description TEXT NOT NULL, method "PosPaymentMethod" NOT NULL,
 reference TEXT, note TEXT, "incurredOn" DATE NOT NULL, "paidAt" TIMESTAMP(3) NOT NULL,
 "cashSessionId" UUID, "reverseOfId" UUID, "actorId" UUID NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(id,"companyId"), UNIQUE("companyId","idempotencyKey"), UNIQUE("reverseOfId","companyId"),
 FOREIGN KEY("cashSessionId","companyId") REFERENCES "PosCashSession"(id,"companyId") ON DELETE RESTRICT,
 FOREIGN KEY("reverseOfId","companyId") REFERENCES "BusinessExpense"(id,"companyId") ON DELETE RESTRICT,
 CONSTRAINT "expense_amount" CHECK ("amountCents" BETWEEN -1000000000 AND 1000000000 AND (("reverseOfId" IS NULL AND "amountCents">0) OR ("reverseOfId" IS NOT NULL AND "amountCents"<0))),
 CONSTRAINT "expense_category" CHECK(category IN ('RENT','UTILITIES','PAYROLL','TAXES','SUPPLIES','OTHER')),
 CONSTRAINT "expense_method" CHECK(method<>'GIFT_CARD' AND ((method='CASH')=("cashSessionId" IS NOT NULL))),
 CONSTRAINT "expense_text" CHECK(char_length(description) BETWEEN 1 AND 240 AND coalesce(char_length(reference),0)<=160 AND coalesce(char_length(note),0)<=500)
);
CREATE INDEX "BusinessExpense_companyId_paidAt_idx" ON "BusinessExpense"("companyId","paidAt");
CREATE INDEX "BusinessExpense_companyId_incurredOn_idx" ON "BusinessExpense"("companyId","incurredOn");
CREATE INDEX "BusinessExpense_companyId_cashSessionId_idx" ON "BusinessExpense"("companyId","cashSessionId");
CREATE TRIGGER "business_expense_immutable" BEFORE UPDATE OR DELETE ON "BusinessExpense" FOR EACH ROW EXECUTE FUNCTION kalend_package_immutable();
