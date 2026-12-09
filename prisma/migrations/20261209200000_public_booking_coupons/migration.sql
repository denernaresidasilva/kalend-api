ALTER TABLE "PosCoupon" ADD COLUMN "publicBooking" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "BookingRequest"
  ADD COLUMN "couponId" UUID,
  ADD COLUMN "couponDiscountCents" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "BookingRequest_public_coupon_fkey" FOREIGN KEY ("couponId", "companyId")
    REFERENCES "PosCoupon" ("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "BookingRequest_public_coupon_amount_check"
    CHECK (("couponId" IS NULL AND "couponDiscountCents" = 0)
        OR ("couponId" IS NOT NULL AND "couponDiscountCents" > 0));

CREATE INDEX "BookingRequest_public_coupon_uses_idx"
  ON "BookingRequest" ("companyId", "couponId", "status", "holdExpiresAt");

-- Older operational artifacts may still apply a POS coupon during recovery.
-- Protect the shared quota and prevent a second coupon on a discounted booking.
CREATE FUNCTION kalend_public_coupon_use_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    coupon_code TEXT;
    use_limit INTEGER;
    public_booking BOOLEAN;
    active_uses BIGINT;
BEGIN
    IF NEW."couponId" IS NULL THEN RETURN NEW; END IF;

    SELECT "code", "maxUses", "publicBooking" INTO coupon_code, use_limit, public_booking
      FROM "PosCoupon" WHERE "companyId" = NEW."companyId" AND "id" = NEW."couponId";

    IF TG_TABLE_NAME = 'BookingRequest' THEN
        IF NEW."status" <> 'CONFIRMED' AND NOT
          (NEW."status" = 'REQUESTED' AND NEW."holdExpiresAt" > now()) THEN RETURN NEW; END IF;
        IF NOT public_booking THEN
            RAISE EXCEPTION 'Coupon unavailable for public booking' USING ERRCODE = '23514';
        END IF;
    ELSE
        IF NEW."status" = 'CANCELLED' THEN RETURN NEW; END IF;
        IF NEW."bookingRequestId" IS NOT NULL AND EXISTS (
          SELECT 1 FROM "BookingRequest" b
          WHERE b."companyId" = NEW."companyId" AND b."id" = NEW."bookingRequestId" AND b."couponId" IS NOT NULL
        ) THEN
            RAISE EXCEPTION 'Booking already applies a public coupon' USING ERRCODE = '23514';
        END IF;
    END IF;

    IF use_limit IS NULL THEN RETURN NEW; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW."companyId"::text || ':coupon:' || coupon_code, 0));
    SELECT
      (SELECT count(*) FROM "PosSale" s
        WHERE s."companyId" = NEW."companyId" AND s."couponId" = NEW."couponId"
          AND (TG_TABLE_NAME <> 'PosSale' OR s."id" <> NEW."id") AND s."status" <> 'CANCELLED')
      + (SELECT count(*) FROM "BookingRequest" b
        WHERE b."companyId" = NEW."companyId" AND b."couponId" = NEW."couponId"
          AND (TG_TABLE_NAME <> 'BookingRequest' OR b."id" <> NEW."id")
          AND (b."status" = 'CONFIRMED' OR (b."status" = 'REQUESTED' AND b."holdExpiresAt" > now())))
      INTO active_uses;
    IF active_uses >= use_limit THEN
        RAISE EXCEPTION 'Coupon use limit exceeded' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER booking_public_coupon_guard
  BEFORE INSERT OR UPDATE OF "couponId", "status", "holdExpiresAt" ON "BookingRequest"
  FOR EACH ROW EXECUTE FUNCTION kalend_public_coupon_use_guard();

CREATE TRIGGER sale_public_coupon_guard
  BEFORE INSERT OR UPDATE OF "couponId", "status", "bookingRequestId" ON "PosSale"
  FOR EACH ROW EXECUTE FUNCTION kalend_public_coupon_use_guard();
