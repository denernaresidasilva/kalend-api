ALTER TABLE "ClientCyclePayment" ADD COLUMN "refundedCents" INTEGER NOT NULL DEFAULT 0;
UPDATE "ClientCyclePayment" SET "refundedCents"="amountCents" WHERE status='REFUNDED';
ALTER TABLE "ClientCyclePayment" ADD CONSTRAINT club_refund_bounds CHECK (
 "refundedCents" BETWEEN 0 AND "amountCents" AND
 (status IN ('REFUNDED','REFUND_REVIEW') OR "refundedCents"=0) AND
 (status <> 'REFUNDED' OR "refundedCents"="amountCents")
);
CREATE FUNCTION kalend_club_payment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR NEW."companyId"<>OLD."companyId" OR NEW."cycleId"<>OLD."cycleId"
 OR NEW.id<>OLD.id OR NEW.channel<>OLD.channel OR NEW.reference<>OLD.reference
 OR NEW."amountCents"<>OLD."amountCents" OR NEW."refundedCents"<OLD."refundedCents"
 OR (OLD."paidAt" IS NOT NULL AND NEW."paidAt" IS DISTINCT FROM OLD."paidAt")
 OR (OLD.status='REFUNDED' AND NEW.status<>OLD.status)
 THEN RAISE EXCEPTION 'immutable club settlement'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER club_payment_guard BEFORE UPDATE OR DELETE ON "ClientCyclePayment"
 FOR EACH ROW EXECUTE FUNCTION kalend_club_payment_guard();
