-- Add only unit metadata. Never rewrite existing receipts, sales, commissions or inventory ledgers.
CREATE TABLE "BusinessUnit" (
 id UUID PRIMARY KEY,
 "companyId" UUID NOT NULL REFERENCES "Company"(id) ON DELETE CASCADE,
 name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
 slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
 "isDefault" BOOLEAN NOT NULL DEFAULT FALSE,
 active BOOLEAN NOT NULL DEFAULT FALSE,
 "activatedAt" TIMESTAMP(3),
 "archivedAt" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(id,"companyId"), UNIQUE("companyId",slug),
 CHECK (NOT active OR "activatedAt" IS NOT NULL),
 CHECK (NOT "isDefault" OR (active AND "archivedAt" IS NULL)),
 CHECK ("archivedAt" IS NULL OR NOT active)
);
CREATE INDEX "BusinessUnit_companyId_archivedAt_id_idx" ON "BusinessUnit"("companyId","archivedAt",id);
CREATE UNIQUE INDEX "BusinessUnit_one_default_per_company" ON "BusinessUnit"("companyId") WHERE "isDefault";
CREATE FUNCTION kalend_company_default_unit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO "BusinessUnit"(id,"companyId",name,slug,"isDefault",active,"activatedAt") VALUES(gen_random_uuid(),NEW.id,'Principal','principal',TRUE,TRUE,CURRENT_TIMESTAMP);
 RETURN NEW;
END $$;
CREATE TRIGGER "Company_default_unit" AFTER INSERT ON "Company" FOR EACH ROW EXECUTE FUNCTION kalend_company_default_unit();
INSERT INTO "BusinessUnit"(id,"companyId",name,slug,"isDefault",active,"activatedAt") SELECT gen_random_uuid(),id,'Principal','principal',TRUE,TRUE,CURRENT_TIMESTAMP FROM "Company";
CREATE FUNCTION kalend_unit_definition_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF ROW(NEW.id,NEW."companyId",NEW.slug,NEW."isDefault",NEW."createdAt") IS DISTINCT FROM ROW(OLD.id,OLD."companyId",OLD.slug,OLD."isDefault",OLD."createdAt") THEN RAISE EXCEPTION 'Immutable unit identity'; END IF;
  IF OLD."archivedAt" IS NOT NULL AND NEW."archivedAt" IS DISTINCT FROM OLD."archivedAt" THEN RAISE EXCEPTION 'Immutable unit archive'; END IF;
 END IF;
 -- Removed only by the subsequent operational-scope migration once every domain is scoped.
 IF NOT NEW."isDefault" AND (NEW.active OR NEW."activatedAt" IS NOT NULL) THEN RAISE EXCEPTION 'Additional operational unit scope not ready'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "BusinessUnit_definition_guard" BEFORE INSERT OR UPDATE ON "BusinessUnit" FOR EACH ROW EXECUTE FUNCTION kalend_unit_definition_guard();
CREATE FUNCTION kalend_unit_default_required() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tenant UUID;
BEGIN
 IF TG_OP='DELETE' THEN tenant=OLD."companyId"; ELSE tenant=NEW."companyId"; END IF;
 IF EXISTS(SELECT 1 FROM "Company" WHERE id=tenant) AND NOT EXISTS(SELECT 1 FROM "BusinessUnit" WHERE "companyId"=tenant AND "isDefault") THEN RAISE EXCEPTION 'Company default unit required'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "BusinessUnit_default_required" AFTER INSERT OR UPDATE OR DELETE ON "BusinessUnit" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION kalend_unit_default_required();
