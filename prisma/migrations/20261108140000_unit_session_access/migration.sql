-- Identity only: do not enable additional units or rewrite operational/financial history.
ALTER TABLE "Membership" ADD COLUMN "unitAccessMode" TEXT NOT NULL DEFAULT 'ALL';
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_unit_access_mode_check" CHECK ("unitAccessMode" IN ('ALL','SELECTED'));
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_owner_client_unit_access_check" CHECK (role NOT IN ('OWNER','CLIENT') OR "unitAccessMode"='ALL');
CREATE TABLE "MembershipUnitAccess" (
 "membershipId" UUID NOT NULL,
 "companyId" UUID NOT NULL,
 "unitId" UUID NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY("membershipId","unitId"),
 FOREIGN KEY("membershipId","companyId") REFERENCES "Membership"(id,"companyId") ON DELETE CASCADE,
 FOREIGN KEY("unitId","companyId") REFERENCES "BusinessUnit"(id,"companyId") ON DELETE CASCADE
);
CREATE INDEX "MembershipUnitAccess_companyId_unitId_idx" ON "MembershipUnitAccess"("companyId","unitId");
ALTER TABLE "AuthSession" ADD COLUMN "selectedUnitId" UUID;
ALTER TABLE "AuthSession" ADD CONSTRAINT "AuthSession_unit_company_fk" FOREIGN KEY("selectedUnitId","selectedCompanyId") REFERENCES "BusinessUnit"(id,"companyId") ON DELETE SET NULL;
