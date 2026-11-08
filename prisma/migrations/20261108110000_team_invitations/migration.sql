CREATE TABLE "TeamInvitation" (
 "id" UUID PRIMARY KEY,
 "companyId" UUID NOT NULL REFERENCES "Company"(id) ON DELETE CASCADE,
 "createdByMembershipId" UUID NOT NULL,
 "email" TEXT NOT NULL CHECK (email=lower(btrim(email)) AND length(email)<=254),
 "role" "MembershipRole" NOT NULL CHECK (role IN ('ADMIN','PROFESSIONAL','RECEPTIONIST','ACCOUNTANT')),
 "restrictedCapabilities" TEXT[] NOT NULL DEFAULT '{}',
 "tokenHash" TEXT NOT NULL UNIQUE CHECK ("tokenHash" ~ '^[a-f0-9]{64}$'),
 "tokenEncrypted" TEXT,
 "origin" TEXT NOT NULL,
 "expiresAt" TIMESTAMP(3) NOT NULL,
 "acceptedAt" TIMESTAMP(3),
 "acceptedMembershipId" UUID,
 "revokedAt" TIMESTAMP(3),
 "deliveryStatus" TEXT NOT NULL DEFAULT 'PENDING' CHECK ("deliveryStatus" IN ('PENDING','SENDING','ACCEPTED','UNCERTAIN','CANCELLED')),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY ("createdByMembershipId","companyId") REFERENCES "Membership"(id,"companyId") ON DELETE CASCADE,
 FOREIGN KEY ("acceptedMembershipId","companyId") REFERENCES "Membership"(id,"companyId"),
 CHECK (("acceptedAt" IS NULL)=("acceptedMembershipId" IS NULL)),
 CHECK ("acceptedAt" IS NULL OR "revokedAt" IS NULL),
 CHECK ("expiresAt">"createdAt"),
 CHECK ("restrictedCapabilities" <@ ARRAY['sensitive_data','expenses','pos','cash_manage','refunds','reports','inventory']::text[] AND cardinality("restrictedCapabilities")<=7)
);
CREATE INDEX "TeamInvitation_companyId_id_idx" ON "TeamInvitation"("companyId",id);
CREATE INDEX "TeamInvitation_deliveryStatus_expiresAt_idx" ON "TeamInvitation"("deliveryStatus","expiresAt");
CREATE INDEX "TeamInvitation_companyId_email_idx" ON "TeamInvitation"("companyId",email);
CREATE FUNCTION kalend_team_invitation_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF ROW(NEW.id,NEW."companyId",NEW."createdByMembershipId",NEW.email,NEW.role,NEW."restrictedCapabilities",NEW."tokenHash",NEW.origin,NEW."expiresAt",NEW."createdAt") IS DISTINCT FROM ROW(OLD.id,OLD."companyId",OLD."createdByMembershipId",OLD.email,OLD.role,OLD."restrictedCapabilities",OLD."tokenHash",OLD.origin,OLD."expiresAt",OLD."createdAt") THEN RAISE EXCEPTION 'Immutable invitation definition'; END IF;
 IF OLD."acceptedAt" IS NOT NULL AND ROW(NEW."acceptedAt",NEW."acceptedMembershipId") IS DISTINCT FROM ROW(OLD."acceptedAt",OLD."acceptedMembershipId") THEN RAISE EXCEPTION 'Immutable invitation acceptance'; END IF;
 IF OLD."revokedAt" IS NOT NULL AND NEW."revokedAt" IS DISTINCT FROM OLD."revokedAt" THEN RAISE EXCEPTION 'Immutable invitation revocation'; END IF;
 IF OLD."tokenEncrypted" IS NULL AND NEW."tokenEncrypted" IS NOT NULL THEN RAISE EXCEPTION 'Retired invitation capability'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "TeamInvitation_immutable" BEFORE UPDATE ON "TeamInvitation" FOR EACH ROW EXECUTE FUNCTION kalend_team_invitation_immutable();
