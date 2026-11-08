-- Additive; old idempotency records intentionally cannot be replayed without an equivalent hash.
ALTER TABLE "BookingRequest" ADD COLUMN "requestHash" TEXT;

CREATE TABLE "PasswordRecovery" (
 "id" UUID PRIMARY KEY, "userId" UUID NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
 "tokenHash" TEXT NOT NULL UNIQUE, "credentialHash" TEXT NOT NULL, "tokenEncrypted" TEXT,
 "origin" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL, "usedAt" TIMESTAMP(3),
 "deliveryStatus" TEXT NOT NULL DEFAULT 'PENDING', "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "password_recovery_status" CHECK ("deliveryStatus" IN ('PENDING','SENDING','ACCEPTED','UNCERTAIN','CANCELLED'))
);
CREATE INDEX "PasswordRecovery_deliveryStatus_expiresAt_idx" ON "PasswordRecovery"("deliveryStatus","expiresAt");
CREATE INDEX "PasswordRecovery_userId_idx" ON "PasswordRecovery"("userId");
CREATE TABLE "SecurityEvent" (
 "id" UUID PRIMARY KEY, "userId" UUID NOT NULL, "actorId" UUID NOT NULL, "event" TEXT NOT NULL,
 "detail" JSONB NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "SecurityEvent_userId_createdAt_idx" ON "SecurityEvent"("userId","createdAt");
CREATE TRIGGER "security_event_immutable" BEFORE UPDATE OR DELETE ON "SecurityEvent" FOR EACH ROW EXECUTE FUNCTION kalend_package_immutable();
