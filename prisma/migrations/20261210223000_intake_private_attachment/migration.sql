CREATE TABLE "IntakeResponseAttachment" (
  "responseId" UUID PRIMARY KEY,
  "companyId" UUID NOT NULL,
  "ciphertext" TEXT NOT NULL CHECK (length("ciphertext") <= 90000),
  "contentDigest" TEXT NOT NULL CHECK ("contentDigest" ~ '^[a-f0-9]{64}$'),
  UNIQUE ("responseId", "companyId"),
  FOREIGN KEY ("responseId", "companyId")
    REFERENCES "IntakeResponsePayload" ("responseId", "companyId")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TRIGGER intake_attachment_retention
  BEFORE UPDATE OR DELETE ON "IntakeResponseAttachment"
  FOR EACH ROW EXECUTE FUNCTION kalend_intake_payload_retention();
