CREATE TABLE "CustomerProfileMerge" (
    "companyId" UUID NOT NULL,
    "secondaryId" UUID NOT NULL,
    "primaryId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CustomerProfileMerge_pkey" PRIMARY KEY ("companyId", "secondaryId"),
    UNIQUE ("secondaryId", "companyId"),
    CONSTRAINT "CustomerProfileMerge_distinct_check" CHECK ("secondaryId" <> "primaryId"),
    CONSTRAINT "CustomerProfileMerge_secondary_fkey" FOREIGN KEY ("secondaryId", "companyId")
      REFERENCES "CustomerProfile" ("id", "companyId") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "CustomerProfileMerge_primary_fkey" FOREIGN KEY ("primaryId", "companyId")
      REFERENCES "CustomerProfile" ("id", "companyId") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "CustomerProfileMerge_companyId_primaryId_idx" ON "CustomerProfileMerge" ("companyId", "primaryId");
CREATE TRIGGER customer_profile_merge_immutable BEFORE UPDATE OR DELETE ON "CustomerProfileMerge"
  FOR EACH ROW EXECUTE FUNCTION kalend_package_immutable();

CREATE FUNCTION kalend_customer_merge_shape() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW."companyId"::text || ':customer-merge', 0));
  IF EXISTS (
    SELECT 1 FROM "CustomerProfileMerge"
      WHERE "companyId" = NEW."companyId"
        AND ("secondaryId" = NEW."primaryId" OR "primaryId" = NEW."secondaryId")
  ) THEN
    RAISE EXCEPTION 'Customer profile merge chains are not allowed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER customer_profile_merge_shape BEFORE INSERT ON "CustomerProfileMerge"
  FOR EACH ROW EXECUTE FUNCTION kalend_customer_merge_shape();
