CREATE TABLE "SharedResource" (
 id UUID PRIMARY KEY,"companyId" UUID NOT NULL REFERENCES "Company"(id) ON DELETE RESTRICT,
 name TEXT NOT NULL CHECK(char_length(name) BETWEEN 1 AND 120),kind TEXT NOT NULL CHECK(kind IN ('ROOM','CHAIR','EQUIPMENT')),
 active BOOLEAN NOT NULL DEFAULT TRUE,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(id,"companyId")
);
CREATE TABLE "ServiceResourceLink" (
 "serviceId" UUID NOT NULL,"resourceId" UUID NOT NULL,"companyId" UUID NOT NULL,
 PRIMARY KEY("serviceId","resourceId","companyId"),
 FOREIGN KEY("serviceId","companyId") REFERENCES "Service"(id,"companyId") ON DELETE RESTRICT,
 FOREIGN KEY("resourceId","companyId") REFERENCES "SharedResource"(id,"companyId") ON DELETE RESTRICT
);
CREATE TABLE "BookingResourceReservation" (
 "itemId" UUID NOT NULL,"resourceId" UUID NOT NULL,"companyId" UUID NOT NULL,
 PRIMARY KEY("itemId","resourceId","companyId"),
 FOREIGN KEY("itemId","companyId") REFERENCES "BookingRequestItem"(id,"companyId") ON DELETE RESTRICT,
 FOREIGN KEY("resourceId","companyId") REFERENCES "SharedResource"(id,"companyId") ON DELETE RESTRICT
);
CREATE INDEX "BookingResourceReservation_companyId_resourceId_idx" ON "BookingResourceReservation"("companyId","resourceId");
CREATE TABLE "ResourceBlock" (
 id UUID PRIMARY KEY,"companyId" UUID NOT NULL,"resourceId" UUID NOT NULL,
 "startsAt" TIMESTAMP(3) NOT NULL,"endsAt" TIMESTAMP(3) NOT NULL,active BOOLEAN NOT NULL DEFAULT TRUE,
 reason TEXT NOT NULL CHECK(char_length(reason) BETWEEN 1 AND 300),"actorId" UUID NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK("startsAt"<"endsAt"), UNIQUE(id,"companyId"),
 FOREIGN KEY("resourceId","companyId") REFERENCES "SharedResource"(id,"companyId") ON DELETE RESTRICT
);
CREATE INDEX "ResourceBlock_companyId_resourceId_startsAt_idx" ON "ResourceBlock"("companyId","resourceId","startsAt");
CREATE TRIGGER resource_reservation_immutable BEFORE UPDATE OR DELETE ON "BookingResourceReservation" FOR EACH ROW EXECUTE FUNCTION kalend_package_immutable();

CREATE INDEX "SharedResource_companyId_name_idx" ON "SharedResource"("companyId",name);
