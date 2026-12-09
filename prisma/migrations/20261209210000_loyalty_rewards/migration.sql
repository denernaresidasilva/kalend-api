CREATE TABLE "PosLoyaltyReward" (
    "id" UUID PRIMARY KEY,
    "companyId" UUID NOT NULL REFERENCES "Company" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "points" INTEGER NOT NULL CHECK ("points" > 0),
    "maxRedemptions" INTEGER NOT NULL CHECK ("maxRedemptions" > 0),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE ("id", "companyId")
);
CREATE INDEX "PosLoyaltyReward_company_active_idx" ON "PosLoyaltyReward" ("companyId", "active");

CREATE TABLE "PosLoyaltyRedemption" (
    "id" UUID PRIMARY KEY,
    "companyId" UUID NOT NULL,
    "cardId" UUID NOT NULL,
    "rewardId" UUID NOT NULL,
    "rewardName" TEXT NOT NULL,
    "points" INTEGER NOT NULL CHECK ("points" > 0),
    "idempotencyKey" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE ("id", "companyId"),
    UNIQUE ("companyId", "idempotencyKey"),
    FOREIGN KEY ("cardId", "companyId") REFERENCES "PosLoyaltyCard" ("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
    FOREIGN KEY ("rewardId", "companyId") REFERENCES "PosLoyaltyReward" ("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "PosLoyaltyRedemption_reward_idx" ON "PosLoyaltyRedemption" ("companyId", "rewardId");
CREATE INDEX "PosLoyaltyRedemption_card_idx" ON "PosLoyaltyRedemption" ("companyId", "cardId", "createdAt");
CREATE TRIGGER loyalty_redemption_immutable BEFORE UPDATE OR DELETE ON "PosLoyaltyRedemption"
  FOR EACH ROW EXECUTE FUNCTION kalend_loyalty_immutable();

CREATE TABLE "PosLoyaltyRewardDelivery" (
    "redemptionId" UUID PRIMARY KEY,
    "companyId" UUID NOT NULL,
    "unitId" UUID,
    "actorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE ("redemptionId", "companyId"),
    FOREIGN KEY ("redemptionId", "companyId") REFERENCES "PosLoyaltyRedemption" ("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
    FOREIGN KEY ("unitId", "companyId") REFERENCES "BusinessUnit" ("id", "companyId") ON DELETE NO ACTION ON UPDATE NO ACTION
);
CREATE TRIGGER loyalty_reward_delivery_immutable BEFORE UPDATE OR DELETE ON "PosLoyaltyRewardDelivery"
  FOR EACH ROW EXECUTE FUNCTION kalend_loyalty_immutable();
