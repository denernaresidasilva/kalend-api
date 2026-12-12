BEGIN;

ALTER TABLE "ClientCyclePayment" DROP CONSTRAINT club_payment_valid;
ALTER TABLE "ClientCyclePayment" ADD CONSTRAINT club_payment_valid CHECK (
  channel IN ('PDV', 'MERCADO_PAGO') AND currency = 'BRL' AND "amountCents" > 0
  AND (
    (status = 'APPROVED' AND "paidAt" IS NOT NULL)
    OR (status IN ('PENDING', 'PROCESSING', 'DECLINED', 'CANCELLED') AND "paidAt" IS NULL)
    OR (status IN ('REFUNDED', 'REFUND_REVIEW') AND ("paidAt" IS NOT NULL OR channel = 'MERCADO_PAGO'))
  )
);

COMMIT;
