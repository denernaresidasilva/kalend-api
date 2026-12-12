-- DropForeignKey
ALTER TABLE "IntakeForm" DROP CONSTRAINT "intake_current_revision_fk";

-- DropIndex
DROP INDEX "AiToolAudit_company_unit_created";

-- DropIndex
DROP INDEX "BookingRequest_unit_status_created";

-- DropIndex
DROP INDEX "BusinessExpense_unit_paid";

-- DropIndex
DROP INDEX "Outbox_company_unit_created";

-- DropIndex
DROP INDEX "PosCashSession_unit_opened";

-- DropIndex
DROP INDEX "PosInventoryLot_unit_product_expiry";

-- DropIndex
DROP INDEX "PosInventoryOperation_unit_created";

-- DropIndex
DROP INDEX "PosSale_unit_status_created";

-- DropIndex
DROP INDEX "ProfessionalAvailability_unit_weekday";

-- DropIndex
DROP INDEX "SharedResource_unit_name";

-- DropIndex
DROP INDEX "WaitlistEntry_unit_status_created";
