-- Additive delivery context, without rewriting events or financial history.
-- Legacy unbound operational events are accepted only for main after fact revalidation.
ALTER TABLE "GlobalCommunicationOutbox" ADD COLUMN "unitId" uuid;
ALTER TABLE "GlobalCommunicationOutbox" ADD COLUMN "unitBound" boolean NOT NULL DEFAULT false;
ALTER TABLE "GlobalCommunicationOutbox" ADD CONSTRAINT "Outbox_unit_company_fk"
 FOREIGN KEY("unitId","companyId") REFERENCES "BusinessUnit"(id,"companyId");
ALTER TABLE "GlobalCommunicationOutbox" ADD CONSTRAINT "Outbox_unit_binding_shape"
 CHECK (("unitBound" AND scope='COMPANY' AND "companyId" IS NOT NULL) OR (NOT "unitBound" AND "unitId" IS NULL));
CREATE TRIGGER "00_unit_parent_scope" BEFORE INSERT OR UPDATE ON "GlobalCommunicationOutbox"
 FOR EACH ROW EXECUTE FUNCTION kalend_operational_unit_identity();
CREATE FUNCTION kalend_outbox_binding_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW."unitBound" IS DISTINCT FROM OLD."unitBound" OR
    (OLD."unitBound" AND (NEW."companyId" IS DISTINCT FROM OLD."companyId" OR NEW.scope IS DISTINCT FROM OLD.scope))
 THEN RAISE EXCEPTION 'Immutable outbox unit binding'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "01_outbox_unit_binding" BEFORE UPDATE ON "GlobalCommunicationOutbox"
 FOR EACH ROW EXECUTE FUNCTION kalend_outbox_binding_identity();
CREATE INDEX "Outbox_company_unit_created" ON "GlobalCommunicationOutbox"("companyId","unitId","createdAt");
