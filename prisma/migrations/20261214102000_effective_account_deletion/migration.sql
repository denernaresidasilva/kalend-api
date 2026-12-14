ALTER TABLE "User" ADD COLUMN "accountDeletedAt" TIMESTAMP(3);

ALTER TABLE "User" ADD CONSTRAINT "User_account_deletion_identity_check" CHECK (
  ("accountDeletedAt" IS NULL AND lower(btrim(email)) NOT LIKE '%@retired.identity.kalend.invalid')
  OR ("accountDeletedAt" IS NOT NULL AND NOT "isActive" AND NOT "isSuperAdmin"
    AND email = id::text || '@retired.identity.kalend.invalid')
);

CREATE TABLE "PublicTrialEmailClaim" (
  "emailDigest" TEXT NOT NULL,
  "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PublicTrialEmailClaim_pkey" PRIMARY KEY ("emailDigest"),
  CONSTRAINT "PublicTrialEmailClaim_digest_check" CHECK ("emailDigest" ~ '^[a-f0-9]{64}$')
);

-- A trial claim survives removal of the company and never points at an account.
INSERT INTO "PublicTrialEmailClaim" ("emailDigest", "claimedAt")
SELECT encode(sha256(convert_to(lower(btrim(u.email)), 'UTF8')), 'hex'), min(c."acceptedAt")
FROM "PublicSignupConsent" c JOIN "User" u ON u.id = c."userId"
WHERE c.source = 'PUBLIC_LP'
GROUP BY lower(btrim(u.email))
ON CONFLICT DO NOTHING;

-- Keep enforcement in PostgreSQL so an older API cannot issue a second trial.
CREATE FUNCTION kalend_claim_public_trial_email() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public."PublicTrialEmailClaim" ("emailDigest", "claimedAt")
  SELECT encode(sha256(convert_to(lower(btrim(u.email)), 'UTF8')), 'hex'), NEW."acceptedAt"
  FROM public."User" u WHERE u.id = NEW."userId";
  RETURN NEW;
END;
$$;

CREATE TRIGGER "PublicSignupConsent_trial_email_claim" BEFORE INSERT ON "PublicSignupConsent"
  FOR EACH ROW WHEN (NEW.source = 'PUBLIC_LP')
  EXECUTE FUNCTION kalend_claim_public_trial_email();

CREATE FUNCTION kalend_retire_user_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD."accountDeletedAt" IS NOT NULL THEN
    IF NEW."accountDeletedAt" IS DISTINCT FROM OLD."accountDeletedAt"
      OR NEW.email IS DISTINCT FROM OLD.email
      OR NEW."passwordHash" IS DISTINCT FROM OLD."passwordHash"
      OR NEW.phone IS DISTINCT FROM OLD.phone
      OR NEW."isActive" OR NEW."isSuperAdmin" THEN
      RAISE EXCEPTION 'Retired identity cannot be reactivated';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."accountDeletedAt" IS NULL THEN RETURN NEW; END IF;
  IF OLD."isSuperAdmin" OR NEW."isSuperAdmin" THEN
    RAISE EXCEPTION 'Super Admin identity cannot be retired';
  END IF;

  NEW."isActive" := false;
  NEW.email := OLD.id::text || '@retired.identity.kalend.invalid';
  NEW."passwordHash" := '!retired';
  NEW.phone := NULL;

  UPDATE public."Membership" SET "isActive" = false, "updatedAt" = NEW."accountDeletedAt"
    WHERE "userId" = OLD.id AND "isActive";
  UPDATE public."AuthSession" SET "revokedAt" = NEW."accountDeletedAt"
    WHERE "userId" = OLD.id AND "revokedAt" IS NULL;
  UPDATE public."GlobalPushSubscription" SET active = false,
    "revokedAt" = COALESCE("revokedAt", NEW."accountDeletedAt"),
    "credentialsEncrypted" = NULL, "updatedAt" = NEW."accountDeletedAt"
    WHERE "userId" = OLD.id;
  UPDATE public."PasswordRecovery" SET "tokenEncrypted" = NULL,
    "expiresAt" = LEAST("expiresAt", NEW."accountDeletedAt"),
    "deliveryStatus" = CASE WHEN "deliveryStatus" IN ('PENDING','SENDING') THEN 'CANCELLED' ELSE "deliveryStatus" END
    WHERE "userId" = OLD.id AND "usedAt" IS NULL;
  UPDATE public."TeamInvitation" i SET "revokedAt" = NEW."accountDeletedAt",
    "tokenEncrypted" = NULL, "deliveryStatus" = 'CANCELLED'
    WHERE i."acceptedAt" IS NULL AND i."revokedAt" IS NULL
      AND (lower(btrim(i.email)) = lower(btrim(OLD.email))
        OR EXISTS (SELECT 1 FROM public."Membership" m WHERE m.id = i."createdByMembershipId" AND m."userId" = OLD.id));
  UPDATE public."CustomerActivation" a SET "expiresAt" = LEAST(a."expiresAt", NEW."accountDeletedAt")
    FROM public."CustomerProfile" c
    WHERE a."customerId" = c.id AND a."companyId" = c."companyId" AND a."usedAt" IS NULL
      AND (c."userId" = OLD.id OR lower(btrim(c.email)) = lower(btrim(OLD.email)) OR a."createdById" = OLD.id);
  -- Preserve the historical profile and linkage, while freeing contact lookups for a new profile.
  UPDATE public."CustomerProfile" SET email = NULL, phone = NULL, "updatedAt" = NEW."accountDeletedAt"
    WHERE "userId" = OLD.id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "User_retire_identity" BEFORE UPDATE ON "User"
  FOR EACH ROW WHEN (OLD."accountDeletedAt" IS NOT NULL OR NEW."accountDeletedAt" IS NOT NULL)
  EXECUTE FUNCTION kalend_retire_user_identity();
