CREATE TABLE "ReviewSettings" (
 "companyId" UUID PRIMARY KEY REFERENCES "Company"(id) ON DELETE CASCADE,
 "publicEnabled" BOOLEAN NOT NULL DEFAULT FALSE,
 "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "VerifiedReview" (
 id UUID PRIMARY KEY, "companyId" UUID NOT NULL REFERENCES "Company"(id) ON DELETE RESTRICT,
 "saleId" UUID NOT NULL, "customerId" UUID NOT NULL, "actorId" UUID NOT NULL,
 "idempotencyKey" TEXT NOT NULL, "requestHash" TEXT NOT NULL,
 rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5), comment TEXT NOT NULL DEFAULT '' CHECK(char_length(comment)<=1000),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(id,"companyId"), UNIQUE("saleId","companyId"), UNIQUE("companyId","idempotencyKey"),
 FOREIGN KEY("saleId","companyId") REFERENCES "PosSale"(id,"companyId") ON DELETE RESTRICT,
 FOREIGN KEY("customerId","companyId") REFERENCES "CustomerProfile"(id,"companyId") ON DELETE RESTRICT
);
CREATE TABLE "ReviewVisibility" (
 "reviewId" UUID PRIMARY KEY,"companyId" UUID NOT NULL, UNIQUE("reviewId","companyId"),
 "publicConsent" BOOLEAN NOT NULL DEFAULT FALSE,
 "textHidden" BOOLEAN NOT NULL DEFAULT FALSE,
 "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY("reviewId","companyId") REFERENCES "VerifiedReview"(id,"companyId") ON DELETE RESTRICT
);
CREATE INDEX "VerifiedReview_companyId_createdAt_id_idx" ON "VerifiedReview"("companyId","createdAt",id);
CREATE TRIGGER verified_review_immutable BEFORE UPDATE OR DELETE ON "VerifiedReview" FOR EACH ROW EXECUTE FUNCTION kalend_package_immutable();
