-- Canonical NULL means the existing main unit. No UPDATE/backfill of financial rows.
ALTER TABLE "BookingRequest" ADD COLUMN "unitId" UUID;
ALTER TABLE "BookingRequest" ADD CONSTRAINT "BookingRequest_unit_company_fk" FOREIGN KEY("unitId","companyId") REFERENCES "BusinessUnit"(id,"companyId");
ALTER TABLE "PosSale" ADD COLUMN "unitId" UUID;
ALTER TABLE "PosSale" ADD CONSTRAINT "PosSale_unit_company_fk" FOREIGN KEY("unitId","companyId") REFERENCES "BusinessUnit"(id,"companyId");
ALTER TABLE "PosCashSession" ADD COLUMN "unitId" UUID;
ALTER TABLE "PosCashSession" ADD CONSTRAINT "PosCashSession_unit_company_fk" FOREIGN KEY("unitId","companyId") REFERENCES "BusinessUnit"(id,"companyId");
ALTER TABLE "PosInventoryLot" ADD COLUMN "unitId" UUID;
ALTER TABLE "PosInventoryLot" ADD CONSTRAINT "PosInventoryLot_unit_company_fk" FOREIGN KEY("unitId","companyId") REFERENCES "BusinessUnit"(id,"companyId");
ALTER TABLE "PosInventoryOperation" ADD COLUMN "unitId" UUID;
ALTER TABLE "PosInventoryOperation" ADD CONSTRAINT "PosInventoryOperation_unit_company_fk" FOREIGN KEY("unitId","companyId") REFERENCES "BusinessUnit"(id,"companyId");
ALTER TABLE "BusinessExpense" ADD COLUMN "unitId" UUID;
ALTER TABLE "BusinessExpense" ADD CONSTRAINT "BusinessExpense_unit_company_fk" FOREIGN KEY("unitId","companyId") REFERENCES "BusinessUnit"(id,"companyId");
ALTER TABLE "SharedResource" ADD COLUMN "unitId" UUID;
ALTER TABLE "SharedResource" ADD CONSTRAINT "SharedResource_unit_company_fk" FOREIGN KEY("unitId","companyId") REFERENCES "BusinessUnit"(id,"companyId");
ALTER TABLE "ProfessionalAvailability" ADD COLUMN "unitId" UUID;
ALTER TABLE "ProfessionalAvailability" ADD CONSTRAINT "ProfessionalAvailability_unit_company_fk" FOREIGN KEY("unitId","companyId") REFERENCES "BusinessUnit"(id,"companyId");
ALTER TABLE "WaitlistEntry" ADD COLUMN "unitId" UUID;
ALTER TABLE "WaitlistEntry" ADD CONSTRAINT "WaitlistEntry_unit_company_fk" FOREIGN KEY("unitId","companyId") REFERENCES "BusinessUnit"(id,"companyId");
CREATE FUNCTION kalend_operational_unit_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW."unitId" IS NOT NULL AND EXISTS(SELECT 1 FROM "BusinessUnit" WHERE id=NEW."unitId" AND "companyId"=NEW."companyId" AND "isDefault") THEN NEW."unitId"=NULL; END IF;
 IF TG_OP='UPDATE' AND NEW."unitId" IS DISTINCT FROM OLD."unitId" THEN RAISE EXCEPTION 'Immutable operational unit'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "00_unit_parent_scope" BEFORE INSERT OR UPDATE ON "BookingRequest" FOR EACH ROW EXECUTE FUNCTION kalend_operational_unit_identity();
CREATE TRIGGER "00_unit_parent_scope" BEFORE INSERT OR UPDATE ON "PosSale" FOR EACH ROW EXECUTE FUNCTION kalend_operational_unit_identity();
CREATE TRIGGER "00_unit_parent_scope" BEFORE INSERT OR UPDATE ON "PosCashSession" FOR EACH ROW EXECUTE FUNCTION kalend_operational_unit_identity();
CREATE TRIGGER "00_unit_parent_scope" BEFORE INSERT OR UPDATE ON "PosInventoryLot" FOR EACH ROW EXECUTE FUNCTION kalend_operational_unit_identity();
CREATE TRIGGER "00_unit_parent_scope" BEFORE INSERT OR UPDATE ON "PosInventoryOperation" FOR EACH ROW EXECUTE FUNCTION kalend_operational_unit_identity();
CREATE TRIGGER "00_unit_parent_scope" BEFORE INSERT OR UPDATE ON "BusinessExpense" FOR EACH ROW EXECUTE FUNCTION kalend_operational_unit_identity();
CREATE TRIGGER "00_unit_parent_scope" BEFORE INSERT OR UPDATE ON "SharedResource" FOR EACH ROW EXECUTE FUNCTION kalend_operational_unit_identity();
CREATE TRIGGER "00_unit_parent_scope" BEFORE INSERT OR UPDATE ON "ProfessionalAvailability" FOR EACH ROW EXECUTE FUNCTION kalend_operational_unit_identity();
CREATE TRIGGER "00_unit_parent_scope" BEFORE INSERT OR UPDATE ON "WaitlistEntry" FOR EACH ROW EXECUTE FUNCTION kalend_operational_unit_identity();
DROP INDEX "PosCashSession_one_open_per_company";
CREATE UNIQUE INDEX "PosCashSession_main_open" ON "PosCashSession"("companyId") WHERE "unitId" IS NULL AND "closedAt" IS NULL;
CREATE UNIQUE INDEX "PosCashSession_additional_open" ON "PosCashSession"("companyId","unitId") WHERE "unitId" IS NOT NULL AND "closedAt" IS NULL;
CREATE INDEX "BookingRequest_unit_status_created" ON "BookingRequest"("companyId","unitId",status,"createdAt");
CREATE INDEX "PosSale_unit_status_created" ON "PosSale"("companyId","unitId",status,"createdAt");
CREATE INDEX "PosCashSession_unit_opened" ON "PosCashSession"("companyId","unitId","openedAt");
CREATE INDEX "PosInventoryLot_unit_product_expiry" ON "PosInventoryLot"("companyId","unitId","productId","expiresAt");
CREATE INDEX "PosInventoryOperation_unit_created" ON "PosInventoryOperation"("companyId","unitId","createdAt");
CREATE INDEX "BusinessExpense_unit_paid" ON "BusinessExpense"("companyId","unitId","paidAt");
CREATE INDEX "SharedResource_unit_name" ON "SharedResource"("companyId","unitId",name);
CREATE INDEX "ProfessionalAvailability_unit_weekday" ON "ProfessionalAvailability"("companyId","unitId","professionalId",weekday,active);
CREATE INDEX "WaitlistEntry_unit_status_created" ON "WaitlistEntry"("companyId","unitId",status,"createdAt");
CREATE FUNCTION kalend_sale_booking_unit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request_unit UUID;
BEGIN
 IF NEW."bookingRequestId" IS NOT NULL THEN
  SELECT "unitId" INTO request_unit FROM "BookingRequest" WHERE id=NEW."bookingRequestId" AND "companyId"=NEW."companyId";
  IF NEW."unitId" IS DISTINCT FROM request_unit THEN RAISE EXCEPTION 'Sale and booking unit mismatch'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "01_unit_sale_booking_scope" BEFORE INSERT OR UPDATE ON "PosSale" FOR EACH ROW EXECUTE FUNCTION kalend_sale_booking_unit();
CREATE FUNCTION kalend_receipt_cash_unit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sale_unit UUID; cash_unit UUID;
BEGIN
 SELECT "unitId" INTO sale_unit FROM "PosSale" WHERE id=NEW."saleId" AND "companyId"=NEW."companyId";
 SELECT "unitId" INTO cash_unit FROM "PosCashSession" WHERE id=NEW."cashSessionId" AND "companyId"=NEW."companyId";
 IF sale_unit IS DISTINCT FROM cash_unit THEN RAISE EXCEPTION 'Sale and cash unit mismatch'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "01_unit_receipt_cash_scope" BEFORE INSERT ON "PosReceipt" FOR EACH ROW EXECUTE FUNCTION kalend_receipt_cash_unit();
CREATE TRIGGER "01_unit_refund_cash_scope" BEFORE INSERT ON "PosRefund" FOR EACH ROW EXECUTE FUNCTION kalend_receipt_cash_unit();
CREATE FUNCTION kalend_commission_cash_unit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sale_unit UUID; cash_unit UUID;
BEGIN
 IF NEW."cashSessionId" IS NOT NULL THEN
  SELECT s."unitId" INTO sale_unit FROM "PosCommission" c JOIN "PosSale" s ON s.id=c."saleId" AND s."companyId"=c."companyId" WHERE c.id=NEW."commissionId" AND c."companyId"=NEW."companyId";
  SELECT "unitId" INTO cash_unit FROM "PosCashSession" WHERE id=NEW."cashSessionId" AND "companyId"=NEW."companyId";
  IF sale_unit IS DISTINCT FROM cash_unit THEN RAISE EXCEPTION 'Commission and cash unit mismatch'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "01_unit_commission_cash_scope" BEFORE INSERT ON "PosCommissionPayout" FOR EACH ROW EXECUTE FUNCTION kalend_commission_cash_unit();
CREATE FUNCTION kalend_inventory_movement_unit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE operation_unit UUID; lot_unit UUID; sale_unit UUID;
BEGIN
 SELECT "unitId" INTO operation_unit FROM "PosInventoryOperation" WHERE id=NEW."operationId" AND "companyId"=NEW."companyId";
 SELECT "unitId" INTO lot_unit FROM "PosInventoryLot" WHERE id=NEW."lotId" AND "companyId"=NEW."companyId";
 IF operation_unit IS DISTINCT FROM lot_unit THEN RAISE EXCEPTION 'Inventory operation and lot unit mismatch'; END IF;
 IF NEW."lineId" IS NOT NULL THEN
  SELECT s."unitId" INTO sale_unit FROM "PosSaleLine" l JOIN "PosSale" s ON s.id=l."saleId" AND s."companyId"=l."companyId" WHERE l.id=NEW."lineId" AND l."companyId"=NEW."companyId";
  IF operation_unit IS DISTINCT FROM sale_unit THEN RAISE EXCEPTION 'Inventory consumption and sale unit mismatch'; END IF;
 END IF;
 IF NEW."restoreOfId" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "PosInventoryMovement" m WHERE m.id=NEW."restoreOfId" AND m."companyId"=NEW."companyId" AND m."lotId"=NEW."lotId") THEN RAISE EXCEPTION 'Physical return must preserve original lot'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "01_unit_inventory_movement_scope" BEFORE INSERT ON "PosInventoryMovement" FOR EACH ROW EXECUTE FUNCTION kalend_inventory_movement_unit();
CREATE FUNCTION kalend_expense_unit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE related_unit UUID;
BEGIN
 IF NEW."cashSessionId" IS NOT NULL THEN
  SELECT "unitId" INTO related_unit FROM "PosCashSession" WHERE id=NEW."cashSessionId" AND "companyId"=NEW."companyId";
  IF NEW."unitId" IS DISTINCT FROM related_unit THEN RAISE EXCEPTION 'Expense and cash unit mismatch'; END IF;
 END IF;
 IF NEW."reverseOfId" IS NOT NULL THEN
  SELECT "unitId" INTO related_unit FROM "BusinessExpense" WHERE id=NEW."reverseOfId" AND "companyId"=NEW."companyId";
  IF NEW."unitId" IS DISTINCT FROM related_unit THEN RAISE EXCEPTION 'Expense reversal unit mismatch'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "01_unit_expense_scope" BEFORE INSERT ON "BusinessExpense" FOR EACH ROW EXECUTE FUNCTION kalend_expense_unit();
CREATE FUNCTION kalend_booking_resource_unit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE booking_unit UUID; resource_unit UUID;
BEGIN
 SELECT r."unitId" INTO booking_unit FROM "BookingRequestItem" i JOIN "BookingRequest" r ON r.id=i."requestId" AND r."companyId"=i."companyId" WHERE i.id=NEW."itemId" AND i."companyId"=NEW."companyId";
 SELECT "unitId" INTO resource_unit FROM "SharedResource" WHERE id=NEW."resourceId" AND "companyId"=NEW."companyId";
 IF booking_unit IS DISTINCT FROM resource_unit THEN RAISE EXCEPTION 'Booking and resource unit mismatch'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "01_unit_booking_resource_scope" BEFORE INSERT ON "BookingResourceReservation" FOR EACH ROW EXECUTE FUNCTION kalend_booking_resource_unit();
CREATE FUNCTION kalend_resource_use_unit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sale_unit UUID; resource_unit UUID;
BEGIN
 SELECT s."unitId" INTO sale_unit FROM "PosSaleLine" l JOIN "PosSale" s ON s.id=l."saleId" AND s."companyId"=l."companyId" WHERE l.id=NEW."lineId" AND l."companyId"=NEW."companyId";
 SELECT "unitId" INTO resource_unit FROM "SharedResource" WHERE id=NEW."resourceId" AND "companyId"=NEW."companyId";
 IF sale_unit IS DISTINCT FROM resource_unit THEN RAISE EXCEPTION 'Physical use and resource unit mismatch'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "01_unit_physical_resource_scope" BEFORE INSERT ON "ResourceUse" FOR EACH ROW EXECUTE FUNCTION kalend_resource_use_unit();

CREATE FUNCTION kalend_opportunity_request_unit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entry_unit UUID; request_unit UUID;
BEGIN
 IF NEW."requestId" IS NOT NULL THEN
  SELECT "unitId" INTO entry_unit FROM "WaitlistEntry" WHERE id=NEW."entryId" AND "companyId"=NEW."companyId";
  SELECT "unitId" INTO request_unit FROM "BookingRequest" WHERE id=NEW."requestId" AND "companyId"=NEW."companyId";
  IF request_unit IS DISTINCT FROM entry_unit THEN RAISE EXCEPTION 'Waitlist conversion unit mismatch'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "01_unit_opportunity_request_scope" BEFORE INSERT OR UPDATE ON "WaitlistOpportunity" FOR EACH ROW EXECUTE FUNCTION kalend_opportunity_request_unit();
CREATE FUNCTION kalend_commission_line_sale() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM "PosSaleLine" l WHERE l.id=NEW."lineId" AND l."companyId"=NEW."companyId" AND l."saleId"=NEW."saleId") THEN RAISE EXCEPTION 'Commission and line sale mismatch'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "01_unit_commission_line_scope" BEFORE INSERT ON "PosCommission" FOR EACH ROW EXECUTE FUNCTION kalend_commission_line_sale();
CREATE FUNCTION kalend_refund_receipt_sale() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM "PosReceipt" r WHERE r.id=NEW."receiptId" AND r."companyId"=NEW."companyId" AND r."saleId"=NEW."saleId") THEN RAISE EXCEPTION 'Refund and receipt sale mismatch'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "01_unit_refund_receipt_scope" BEFORE INSERT ON "PosRefund" FOR EACH ROW EXECUTE FUNCTION kalend_refund_receipt_sale();
