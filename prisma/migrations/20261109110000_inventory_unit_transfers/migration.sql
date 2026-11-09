-- Additive physical inventory transfers. No rewrite of stock or financial history.
CREATE TABLE "PosInventoryTransfer" (
 id uuid PRIMARY KEY,"companyId" uuid NOT NULL,"sourceUnitId" uuid,"targetUnitId" uuid,"productId" uuid NOT NULL,
 "sourceOperationId" uuid NOT NULL,"targetOperationId" uuid NOT NULL,"idempotencyKey" uuid NOT NULL,"requestHash" char(64) NOT NULL,
 "quantityMilli" integer NOT NULL,"costMilliCents" bigint NOT NULL,"actorId" uuid NOT NULL,reason text NOT NULL,sealed boolean NOT NULL DEFAULT false,"createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(id,"companyId"),UNIQUE("companyId","idempotencyKey"),UNIQUE("sourceOperationId","companyId"),UNIQUE("targetOperationId","companyId"),
 FOREIGN KEY("companyId") REFERENCES "Company"(id) ON DELETE RESTRICT,
 FOREIGN KEY("sourceUnitId","companyId") REFERENCES "BusinessUnit"(id,"companyId"),
 FOREIGN KEY("targetUnitId","companyId") REFERENCES "BusinessUnit"(id,"companyId"),
 FOREIGN KEY("productId","companyId") REFERENCES "PosProduct"(id,"companyId") ON DELETE RESTRICT,
 FOREIGN KEY("sourceOperationId","companyId") REFERENCES "PosInventoryOperation"(id,"companyId") ON DELETE RESTRICT,
 FOREIGN KEY("targetOperationId","companyId") REFERENCES "PosInventoryOperation"(id,"companyId") ON DELETE RESTRICT,
 CHECK("sourceUnitId" IS DISTINCT FROM "targetUnitId"),CHECK("sourceOperationId"<>"targetOperationId"),
 CHECK("quantityMilli" BETWEEN 1 AND 1000000000 AND "costMilliCents">=0 AND length(reason) BETWEEN 1 AND 1000)
);
CREATE TABLE "PosInventoryTransferLine" (
 id uuid PRIMARY KEY,"companyId" uuid NOT NULL,"transferId" uuid NOT NULL,"outMovementId" uuid NOT NULL,"inMovementId" uuid NOT NULL,
 "quantityMilli" integer NOT NULL,"unitCostCents" integer NOT NULL,
 UNIQUE(id,"companyId"),UNIQUE("outMovementId","companyId"),UNIQUE("inMovementId","companyId"),
 FOREIGN KEY("transferId","companyId") REFERENCES "PosInventoryTransfer"(id,"companyId") ON DELETE RESTRICT,
 FOREIGN KEY("outMovementId","companyId") REFERENCES "PosInventoryMovement"(id,"companyId") ON DELETE RESTRICT,
 FOREIGN KEY("inMovementId","companyId") REFERENCES "PosInventoryMovement"(id,"companyId") ON DELETE RESTRICT,
 CHECK("quantityMilli" BETWEEN 1 AND 1000000000 AND "unitCostCents" BETWEEN 0 AND 100000000)
);
CREATE INDEX "PosInventoryTransfer_source_history" ON "PosInventoryTransfer"("companyId","sourceUnitId","createdAt",id);
CREATE INDEX "PosInventoryTransfer_target_history" ON "PosInventoryTransfer"("companyId","targetUnitId","createdAt",id);
CREATE INDEX "PosInventoryTransferLine_parent" ON "PosInventoryTransferLine"("companyId","transferId");
CREATE INDEX "PosInventoryLot_unit_fefo" ON "PosInventoryLot"("companyId","unitId","productId","expiresAt","createdAt",id) WHERE "quantityMilli">0;

CREATE FUNCTION kalend_inventory_transfer_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE src "PosInventoryOperation"%ROWTYPE; dst "PosInventoryOperation"%ROWTYPE;
BEGIN
 IF NEW.sealed THEN RAISE EXCEPTION 'A transfer must be sealed after its lines are recorded'; END IF;
 IF EXISTS(SELECT 1 FROM "BusinessUnit" WHERE id=NEW."sourceUnitId" AND "companyId"=NEW."companyId" AND "isDefault") THEN NEW."sourceUnitId":=NULL; END IF;
 IF EXISTS(SELECT 1 FROM "BusinessUnit" WHERE id=NEW."targetUnitId" AND "companyId"=NEW."companyId" AND "isDefault") THEN NEW."targetUnitId":=NULL; END IF;
 SELECT * INTO src FROM "PosInventoryOperation" WHERE id=NEW."sourceOperationId" AND "companyId"=NEW."companyId";
 SELECT * INTO dst FROM "PosInventoryOperation" WHERE id=NEW."targetOperationId" AND "companyId"=NEW."companyId";
 IF src.id IS NULL OR dst.id IS NULL OR src.type<>'TRANSFER_OUT' OR dst.type<>'TRANSFER_IN' OR
    src."unitId" IS DISTINCT FROM NEW."sourceUnitId" OR dst."unitId" IS DISTINCT FROM NEW."targetUnitId" OR
    src."actorId"<>NEW."actorId" OR dst."actorId"<>NEW."actorId" OR src."requestHash"<>NEW."requestHash" OR dst."requestHash"<>NEW."requestHash"
 THEN RAISE EXCEPTION 'Transfer operations must preserve company, units, actor and request'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER transfer_context BEFORE INSERT ON "PosInventoryTransfer" FOR EACH ROW EXECUTE FUNCTION kalend_inventory_transfer_insert();

CREATE FUNCTION kalend_inventory_transfer_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent "PosInventoryTransfer"%ROWTYPE; outgoing "PosInventoryMovement"%ROWTYPE; incoming "PosInventoryMovement"%ROWTYPE; src "PosInventoryLot"%ROWTYPE; dst "PosInventoryLot"%ROWTYPE;
BEGIN
 SELECT * INTO parent FROM "PosInventoryTransfer" WHERE id=NEW."transferId" AND "companyId"=NEW."companyId";
 IF parent.id IS NULL OR parent.sealed THEN RAISE EXCEPTION 'Transfer lines belong to an unsealed transfer'; END IF;
 SELECT * INTO outgoing FROM "PosInventoryMovement" WHERE id=NEW."outMovementId" AND "companyId"=NEW."companyId";
 SELECT * INTO incoming FROM "PosInventoryMovement" WHERE id=NEW."inMovementId" AND "companyId"=NEW."companyId";
 SELECT * INTO src FROM "PosInventoryLot" WHERE id=outgoing."lotId" AND "companyId"=NEW."companyId";
 SELECT * INTO dst FROM "PosInventoryLot" WHERE id=incoming."lotId" AND "companyId"=NEW."companyId";
 IF outgoing.id IS NULL OR incoming.id IS NULL OR src.id IS NULL OR dst.id IS NULL OR
    outgoing."operationId"<>parent."sourceOperationId" OR incoming."operationId"<>parent."targetOperationId" OR
    outgoing."quantityMilli"<>-NEW."quantityMilli" OR incoming."quantityMilli"<>NEW."quantityMilli" OR
    outgoing."costMilliCents"<>-(NEW."quantityMilli"::bigint*NEW."unitCostCents") OR incoming."costMilliCents"<>NEW."quantityMilli"::bigint*NEW."unitCostCents" OR
    outgoing."lineId" IS NOT NULL OR incoming."lineId" IS NOT NULL OR outgoing."restoreOfId" IS NOT NULL OR incoming."restoreOfId" IS NOT NULL OR
    src."productId"<>parent."productId" OR dst."productId"<>parent."productId" OR src."unitId" IS DISTINCT FROM parent."sourceUnitId" OR dst."unitId" IS DISTINCT FROM parent."targetUnitId" OR
    src."unitCostCents"<>NEW."unitCostCents" OR dst."unitCostCents"<>NEW."unitCostCents" OR
    src."expiresAt" IS DISTINCT FROM dst."expiresAt" OR src.code<>dst.code OR src."supplierId" IS DISTINCT FROM dst."supplierId"
 THEN RAISE EXCEPTION 'Transfer lines must balance the same product, lot provenance, cost and expiry'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER transfer_line_context BEFORE INSERT ON "PosInventoryTransferLine" FOR EACH ROW EXECUTE FUNCTION kalend_inventory_transfer_line();
CREATE TRIGGER transfer_line_immutable BEFORE UPDATE OR DELETE ON "PosInventoryTransferLine" FOR EACH ROW EXECUTE FUNCTION kalend_package_immutable();

CREATE FUNCTION kalend_inventory_transfer_seal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE total_qty bigint; total_cost numeric; line_count bigint; out_count bigint; in_count bigint;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Inventory transfer is immutable'; END IF;
 IF OLD.sealed OR NOT NEW.sealed OR (to_jsonb(NEW)-'sealed') IS DISTINCT FROM (to_jsonb(OLD)-'sealed') THEN RAISE EXCEPTION 'Inventory transfer is immutable'; END IF;
 SELECT COALESCE(sum("quantityMilli"),0),COALESCE(sum("quantityMilli"::numeric*"unitCostCents"),0),count(*) INTO total_qty,total_cost,line_count FROM "PosInventoryTransferLine" WHERE "transferId"=NEW.id AND "companyId"=NEW."companyId";
 SELECT count(*) INTO out_count FROM "PosInventoryMovement" WHERE "operationId"=NEW."sourceOperationId" AND "companyId"=NEW."companyId";
 SELECT count(*) INTO in_count FROM "PosInventoryMovement" WHERE "operationId"=NEW."targetOperationId" AND "companyId"=NEW."companyId";
 IF total_qty<>NEW."quantityMilli" OR total_cost<>NEW."costMilliCents" OR line_count=0 OR line_count<>out_count OR line_count<>in_count THEN RAISE EXCEPTION 'Cannot seal an incomplete or unbalanced inventory transfer'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER transfer_seal_immutable BEFORE UPDATE OR DELETE ON "PosInventoryTransfer" FOR EACH ROW EXECUTE FUNCTION kalend_inventory_transfer_seal();
CREATE FUNCTION kalend_inventory_transfer_committed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM "PosInventoryTransfer" WHERE id=NEW.id AND "companyId"=NEW."companyId" AND sealed) THEN RAISE EXCEPTION 'Unsealed inventory transfer cannot commit'; END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER transfer_must_be_sealed AFTER INSERT ON "PosInventoryTransfer" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION kalend_inventory_transfer_committed();
CREATE FUNCTION kalend_inventory_transfer_operation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.type IN ('TRANSFER_OUT','TRANSFER_IN') AND NOT EXISTS(SELECT 1 FROM "PosInventoryTransfer" WHERE "companyId"=NEW."companyId" AND sealed AND ("sourceOperationId"=NEW.id OR "targetOperationId"=NEW.id)) THEN RAISE EXCEPTION 'Orphan inventory transfer operation'; END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER transfer_operation_must_have_parent AFTER INSERT ON "PosInventoryOperation" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION kalend_inventory_transfer_operation();

CREATE FUNCTION kalend_inventory_transfer_movement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE operation_type text;
BEGIN
 SELECT type INTO operation_type FROM "PosInventoryOperation" WHERE id=NEW."operationId" AND "companyId"=NEW."companyId";
 IF operation_type IN ('TRANSFER_OUT','TRANSFER_IN') AND EXISTS(SELECT 1 FROM "PosInventoryTransfer" WHERE "companyId"=NEW."companyId" AND ("sourceOperationId"=NEW."operationId" OR "targetOperationId"=NEW."operationId")) THEN RAISE EXCEPTION 'Inventory transfer movements are closed'; END IF;
 IF NEW."restoreOfId" IS NOT NULL AND EXISTS(SELECT 1 FROM "PosInventoryMovement" m JOIN "PosInventoryOperation" o ON o.id=m."operationId" AND o."companyId"=m."companyId" WHERE m.id=NEW."restoreOfId" AND m."companyId"=NEW."companyId" AND o.type IN ('TRANSFER_OUT','TRANSFER_IN')) THEN RAISE EXCEPTION 'Inventory transfer requires a balanced reverse transfer'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER transfer_movement_closed BEFORE INSERT ON "PosInventoryMovement" FOR EACH ROW EXECUTE FUNCTION kalend_inventory_transfer_movement();
