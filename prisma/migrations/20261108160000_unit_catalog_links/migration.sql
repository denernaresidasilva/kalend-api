-- Additive catalog metadata only. Operational activation remains blocked.
CREATE TABLE "UnitService" (
 "companyId" uuid NOT NULL,
 "unitId" uuid NOT NULL,
 "serviceId" uuid NOT NULL,
 "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY ("unitId","serviceId"),
 FOREIGN KEY ("unitId","companyId") REFERENCES "BusinessUnit"(id,"companyId") ON DELETE CASCADE,
 FOREIGN KEY ("serviceId","companyId") REFERENCES "Service"(id,"companyId") ON DELETE CASCADE
);
CREATE INDEX "UnitService_companyId_serviceId_idx" ON "UnitService"("companyId","serviceId");
CREATE TABLE "UnitProfessional" (
 "companyId" uuid NOT NULL,
 "unitId" uuid NOT NULL,
 "professionalId" uuid NOT NULL,
 "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY ("unitId","professionalId"),
 FOREIGN KEY ("unitId","companyId") REFERENCES "BusinessUnit"(id,"companyId") ON DELETE CASCADE,
 FOREIGN KEY ("professionalId","companyId") REFERENCES "ProfessionalProfile"(id,"companyId") ON DELETE CASCADE
);
CREATE INDEX "UnitProfessional_companyId_professionalId_idx" ON "UnitProfessional"("companyId","professionalId");
-- Existing catalog belongs to main. Never UPDATE financial or attendance history.
INSERT INTO "UnitService"("companyId","unitId","serviceId")
 SELECT s."companyId",u.id,s.id FROM "Service" s JOIN "BusinessUnit" u ON u."companyId"=s."companyId" AND u."isDefault";
INSERT INTO "UnitProfessional"("companyId","unitId","professionalId")
 SELECT p."companyId",u.id,p.id FROM "ProfessionalProfile" p JOIN "BusinessUnit" u ON u."companyId"=p."companyId" AND u."isDefault";
-- Legacy catalog creation stays explicitly in main until an owner configures another unit.
CREATE FUNCTION kalend_unit_catalog_main() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE main_id uuid;
BEGIN
 SELECT id INTO STRICT main_id FROM "BusinessUnit" WHERE "companyId"=NEW."companyId" AND "isDefault";
 IF TG_TABLE_NAME='Service' THEN
  INSERT INTO "UnitService"("companyId","unitId","serviceId") VALUES(NEW."companyId",main_id,NEW.id);
 ELSE
  INSERT INTO "UnitProfessional"("companyId","unitId","professionalId") VALUES(NEW."companyId",main_id,NEW.id);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER unit_service_main AFTER INSERT ON "Service" FOR EACH ROW EXECUTE FUNCTION kalend_unit_catalog_main();
CREATE TRIGGER unit_professional_main AFTER INSERT ON "ProfessionalProfile" FOR EACH ROW EXECUTE FUNCTION kalend_unit_catalog_main();
