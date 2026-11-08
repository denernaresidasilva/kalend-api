CREATE TABLE "IntakeForm" (
 id UUID PRIMARY KEY,"companyId" UUID NOT NULL REFERENCES "Company"(id) ON DELETE RESTRICT,
 name TEXT NOT NULL CHECK(char_length(name) BETWEEN 1 AND 120),active BOOLEAN NOT NULL DEFAULT FALSE,
 "currentVersion" INTEGER NOT NULL DEFAULT 1 CHECK("currentVersion">0),"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(id,"companyId")
);
CREATE TABLE "IntakeRevision" (
 id UUID PRIMARY KEY,"companyId" UUID NOT NULL,"formId" UUID NOT NULL,version INTEGER NOT NULL CHECK(version>0),
 definition JSONB NOT NULL,"definitionDigest" TEXT NOT NULL CHECK("definitionDigest"~'^[a-f0-9]{64}$'),
 "actorId" UUID NOT NULL,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(id,"companyId"),UNIQUE("formId","companyId",version),
 FOREIGN KEY("formId","companyId") REFERENCES "IntakeForm"(id,"companyId") ON DELETE RESTRICT
);
-- Deferred so a new form and its initial immutable revision can be created atomically.
ALTER TABLE "IntakeForm" ADD CONSTRAINT intake_current_revision_fk FOREIGN KEY(id,"companyId","currentVersion") REFERENCES "IntakeRevision"("formId","companyId",version) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE "IntakeAssignment" (
 id UUID PRIMARY KEY,"companyId" UUID NOT NULL,"requestId" UUID NOT NULL,"customerId" UUID NOT NULL,"revisionId" UUID NOT NULL,
 "actorId" UUID NOT NULL,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(id,"companyId"),UNIQUE("requestId","revisionId","companyId"),
 FOREIGN KEY("requestId","companyId") REFERENCES "BookingRequest"(id,"companyId") ON DELETE RESTRICT,
 FOREIGN KEY("customerId","companyId") REFERENCES "CustomerProfile"(id,"companyId") ON DELETE RESTRICT,
 FOREIGN KEY("revisionId","companyId") REFERENCES "IntakeRevision"(id,"companyId") ON DELETE RESTRICT
);
CREATE TABLE "IntakeResponse" (
 id UUID PRIMARY KEY,"companyId" UUID NOT NULL,"assignmentId" UUID NOT NULL,"actorId" UUID NOT NULL,
 "contentDigest" TEXT NOT NULL CHECK("contentDigest"~'^[a-f0-9]{64}$'),
 "consentMethod" TEXT NOT NULL CHECK("consentMethod"='AUTHENTICATED_CHECKBOX'),
 "shareWithProfessional" BOOLEAN NOT NULL DEFAULT FALSE,"acceptedAt" TIMESTAMP(3) NOT NULL,"expiresAt" TIMESTAMP(3) NOT NULL,
 CHECK("expiresAt">"acceptedAt"),UNIQUE(id,"companyId"),UNIQUE("assignmentId","companyId"),
 FOREIGN KEY("assignmentId","companyId") REFERENCES "IntakeAssignment"(id,"companyId") ON DELETE RESTRICT
);
CREATE TABLE "IntakeResponsePayload" (
 "responseId" UUID PRIMARY KEY,"companyId" UUID NOT NULL,ciphertext TEXT NOT NULL CHECK(char_length(ciphertext) BETWEEN 1 AND 150000),
 UNIQUE("responseId","companyId"),FOREIGN KEY("responseId","companyId") REFERENCES "IntakeResponse"(id,"companyId") ON DELETE RESTRICT
);
CREATE INDEX "IntakeForm_companyId_createdAt_idx" ON "IntakeForm"("companyId","createdAt");
CREATE INDEX "IntakeAssignment_companyId_customerId_createdAt_idx" ON "IntakeAssignment"("companyId","customerId","createdAt");
CREATE INDEX "IntakeResponse_expiresAt_idx" ON "IntakeResponse"("expiresAt");
CREATE TRIGGER intake_revision_immutable BEFORE UPDATE OR DELETE ON "IntakeRevision" FOR EACH ROW EXECUTE FUNCTION kalend_package_immutable();
CREATE TRIGGER intake_assignment_immutable BEFORE UPDATE OR DELETE ON "IntakeAssignment" FOR EACH ROW EXECUTE FUNCTION kalend_package_immutable();
CREATE TRIGGER intake_response_immutable BEFORE UPDATE OR DELETE ON "IntakeResponse" FOR EACH ROW EXECUTE FUNCTION kalend_package_immutable();
ALTER TABLE "Membership" DROP CONSTRAINT "membership_restrictions_known";
ALTER TABLE "Membership" ADD CONSTRAINT "membership_restrictions_known" CHECK("restrictedCapabilities" <@ ARRAY['pos','cash_manage','refunds','reports','inventory','expenses','sensitive_data']::TEXT[]);
CREATE TABLE "IntakeResponseAccess" (
 "responseId" UUID PRIMARY KEY,"companyId" UUID NOT NULL,"professionalConsent" BOOLEAN NOT NULL DEFAULT FALSE,"professionalMembershipIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[] CHECK(cardinality("professionalMembershipIds")<=8),"updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE("responseId","companyId"),FOREIGN KEY("responseId","companyId") REFERENCES "IntakeResponse"(id,"companyId") ON DELETE RESTRICT
);
CREATE FUNCTION kalend_intake_payload_retention() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'intake payload is immutable'; END IF;
 IF EXISTS(SELECT 1 FROM "IntakeResponse" r WHERE r.id=OLD."responseId" AND r."companyId"=OLD."companyId" AND r."expiresAt">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')) THEN RAISE EXCEPTION 'intake payload retention not expired'; END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER intake_payload_retention BEFORE UPDATE OR DELETE ON "IntakeResponsePayload" FOR EACH ROW EXECUTE FUNCTION kalend_intake_payload_retention();
