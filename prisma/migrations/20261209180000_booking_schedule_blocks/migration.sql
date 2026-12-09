CREATE TABLE "ProfessionalScheduleBlock" (
    "id" UUID PRIMARY KEY,
    "companyId" UUID NOT NULL,
    "professionalId" UUID NOT NULL,
    "unitId" UUID,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    CONSTRAINT "ProfessionalScheduleBlock_interval_check" CHECK ("startsAt" < "endsAt"),
    CONSTRAINT "ProfessionalScheduleBlock_professional_fkey" FOREIGN KEY ("professionalId", "companyId")
        REFERENCES "ProfessionalProfile" ("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ProfessionalScheduleBlock_unit_fkey" FOREIGN KEY ("unitId", "companyId")
        REFERENCES "BusinessUnit" ("id", "companyId") ON DELETE NO ACTION ON UPDATE NO ACTION
);
CREATE INDEX "ProfessionalScheduleBlock_calendar_idx"
    ON "ProfessionalScheduleBlock" ("companyId", "unitId", "professionalId", "cancelledAt", "endsAt");
