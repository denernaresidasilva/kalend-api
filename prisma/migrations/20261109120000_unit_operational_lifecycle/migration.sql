-- No additional unit is activated by this migration. Empty release attestations fail closed.
CREATE TABLE "UnitScopeRelease" (
 revision char(40) PRIMARY KEY CHECK(revision ~ '^[a-f0-9]{40}$'),
 "webRevision" char(40) NOT NULL CHECK("webRevision" ~ '^[a-f0-9]{40}$'),
 protocol integer NOT NULL CHECK(protocol=1),
 "manifestSha256" char(64) NOT NULL CHECK("manifestSha256" ~ '^[a-f0-9]{64}$'),
 "verifiedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "BusinessUnit_operated_additional" ON "BusinessUnit"(id) WHERE NOT "isDefault" AND "activatedAt" IS NOT NULL;
CREATE TRIGGER unit_scope_release_immutable BEFORE UPDATE OR DELETE ON "UnitScopeRelease" FOR EACH ROW EXECUTE FUNCTION kalend_package_immutable();
CREATE OR REPLACE FUNCTION kalend_unit_definition_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE audit "AdministrativeAudit"%ROWTYPE;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF ROW(NEW.id,NEW."companyId",NEW.slug,NEW."isDefault",NEW."createdAt") IS DISTINCT FROM ROW(OLD.id,OLD."companyId",OLD.slug,OLD."isDefault",OLD."createdAt") THEN RAISE EXCEPTION 'Immutable unit identity'; END IF;
  IF OLD."archivedAt" IS NOT NULL AND NEW."archivedAt" IS DISTINCT FROM OLD."archivedAt" THEN RAISE EXCEPTION 'Immutable unit archive'; END IF;
  IF OLD."activatedAt" IS NOT NULL AND NEW."activatedAt" IS DISTINCT FROM OLD."activatedAt" THEN RAISE EXCEPTION 'Immutable first unit activation'; END IF;
 END IF;
 IF NOT NEW."isDefault" THEN
  IF TG_OP='INSERT' THEN
   IF NEW.active OR NEW."activatedAt" IS NOT NULL THEN RAISE EXCEPTION 'Additional operational unit scope not ready: audited activation required'; END IF;
  ELSIF NEW.active IS DISTINCT FROM OLD.active OR NEW."activatedAt" IS DISTINCT FROM OLD."activatedAt" THEN
   SELECT * INTO audit FROM "AdministrativeAudit" WHERE id::text=current_setting('kalend.unit_transition_audit',true) AND xmin::text::bigint=(txid_current()%4294967296)
    AND "companyId"=NEW."companyId" AND "entityType"='BUSINESS_UNIT' AND "entityId"=NEW.id
    AND action=CASE WHEN NEW.active THEN 'UNIT_ACTIVATED' ELSE 'UNIT_DEACTIVATED' END;
   IF audit.id IS NULL OR (audit.detail->'before'->>'active')::boolean IS DISTINCT FROM OLD.active OR
      (audit.detail->'after'->>'active')::boolean IS DISTINCT FROM NEW.active OR
      NOT EXISTS(SELECT 1 FROM "Membership" m JOIN "User" u ON u.id=m."userId" JOIN "Company" c ON c.id=m."companyId"
       WHERE m."companyId"=NEW."companyId" AND m."userId"=audit."actorId" AND m.role='OWNER' AND m."isActive" AND u."isActive" AND c."isActive" AND c."administrativeStatus"='ACTIVE')
    THEN RAISE EXCEPTION 'Unit transition requires current owner and matching administrative audit'; END IF;
   IF NEW.active AND NOT EXISTS(SELECT 1 FROM "UnitScopeRelease" WHERE revision=current_setting('kalend.unit_scope_revision',true) AND protocol=1)
    THEN RAISE EXCEPTION 'Additional operational unit scope not ready: release attestation required'; END IF;
   IF NOT NEW.active AND OLD."activatedAt" IS NULL THEN RAISE EXCEPTION 'Archive a draft instead of deactivating it'; END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;
