-- Additive audit context. NULL remains canonical main; no historical audit UPDATE.
ALTER TABLE "AiToolAudit" ADD COLUMN "unitId" uuid;
ALTER TABLE "AiToolAudit" ADD CONSTRAINT "AiToolAudit_unit_company_fk"
 FOREIGN KEY("unitId","companyId") REFERENCES "BusinessUnit"(id,"companyId");
CREATE TRIGGER "00_unit_parent_scope" BEFORE INSERT OR UPDATE ON "AiToolAudit"
 FOR EACH ROW EXECUTE FUNCTION kalend_operational_unit_identity();
CREATE INDEX "AiToolAudit_company_unit_created" ON "AiToolAudit"("companyId","unitId","createdAt");
-- Cost/message quotas and idempotency keys intentionally remain company-wide.
