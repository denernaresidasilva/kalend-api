ALTER TABLE "Membership" ADD COLUMN "restrictedCapabilities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Membership" ADD CONSTRAINT "membership_restrictions_known" CHECK ("restrictedCapabilities" <@ ARRAY['pos','cash_manage','refunds','reports','inventory']::TEXT[]);
CREATE TABLE "AdministrativeAudit" (
 "id" UUID PRIMARY KEY, "actorId" UUID NOT NULL, "companyId" UUID,
 "entityType" TEXT NOT NULL, "entityId" UUID NOT NULL, "action" TEXT NOT NULL,
 "detail" JSONB NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "AdministrativeAudit_companyId_createdAt_id_idx" ON "AdministrativeAudit"("companyId","createdAt",id);
CREATE INDEX "AdministrativeAudit_entityType_entityId_createdAt_idx" ON "AdministrativeAudit"("entityType","entityId","createdAt");
CREATE TRIGGER "administrative_audit_immutable" BEFORE UPDATE OR DELETE ON "AdministrativeAudit" FOR EACH ROW EXECUTE FUNCTION kalend_package_immutable();
