ALTER TABLE "BookingRequest" ADD COLUMN "renewalRequired" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "BookingRequest" ADD COLUMN "renewalSubscriptionIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
 ADD CONSTRAINT club_booking_renewals CHECK ("renewalRequired" = (cardinality("renewalSubscriptionIds") > 0));
