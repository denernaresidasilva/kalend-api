CREATE TABLE "ResourceUse" (
 "lineId" UUID NOT NULL,"resourceId" UUID NOT NULL,"companyId" UUID NOT NULL,
 "startsAt" TIMESTAMP(3) NOT NULL,"expectedEndsAt" TIMESTAMP(3) NOT NULL,"endedAt" TIMESTAMP(3),
 PRIMARY KEY("lineId","resourceId","companyId"),
 FOREIGN KEY("lineId","companyId") REFERENCES "PosSaleLine"(id,"companyId") ON DELETE RESTRICT,
 FOREIGN KEY("resourceId","companyId") REFERENCES "SharedResource"(id,"companyId") ON DELETE RESTRICT,
 CHECK("expectedEndsAt">"startsAt" AND ("endedAt" IS NULL OR "endedAt">="startsAt"))
);
CREATE UNIQUE INDEX "resource_one_active_use" ON "ResourceUse"("resourceId","companyId") WHERE "endedAt" IS NULL;
CREATE INDEX "ResourceUse_companyId_resourceId_startsAt_idx" ON "ResourceUse"("companyId","resourceId","startsAt");
CREATE FUNCTION kalend_resource_use_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'resource use is immutable'; END IF;
 IF OLD."endedAt" IS NOT NULL OR NEW."endedAt" IS NULL OR (to_jsonb(NEW)-'endedAt') IS DISTINCT FROM (to_jsonb(OLD)-'endedAt') THEN RAISE EXCEPTION 'resource use only permits one closing instant'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "resource_use_immutable" BEFORE UPDATE OR DELETE ON "ResourceUse" FOR EACH ROW EXECUTE FUNCTION kalend_resource_use_immutable();
