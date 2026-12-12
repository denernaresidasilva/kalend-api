import type { PrismaService } from '../prisma/prisma.service.js';

// An earlier API still writes manual PDV sales and refunds during a rollout or
// rollback. Rebuild their settlement projection before serving the new API.
export function reconcileLegacyClubSettlements(
  db: Pick<PrismaService, '$executeRaw'>,
) {
  return db.$executeRaw`
    INSERT INTO public."ClientCyclePayment" (
      id, "companyId", "cycleId", channel, reference, "amountCents", status,
      "paidAt", "createdAt", "updatedAt"
    )
    SELECT gen_random_uuid(), c."companyId", c.id, 'PDV', w."sourceLineId"::text,
      w."originalCents", CASE c.status WHEN 'PAID' THEN 'APPROVED' ELSE 'REFUND_REVIEW' END,
      c."paidAt", c."paidAt", CURRENT_TIMESTAMP
    FROM public."PosClientSubscriptionCycle" c
    JOIN public."PosPackageWallet" w
      ON (w.id, w."companyId") = (c."sourceWalletId", c."companyId")
    LEFT JOIN public."ClientCyclePayment" existing
      ON existing.channel = 'PDV' AND existing.reference = w."sourceLineId"::text
    WHERE w."sourceLineId" IS NOT NULL AND c.status IN ('PAID', 'REFUND_REVIEW')
      AND (existing.id IS NULL OR (existing.status = 'APPROVED' AND c.status = 'REFUND_REVIEW'))
    ON CONFLICT (channel, reference) DO UPDATE
    SET status = EXCLUDED.status, "updatedAt" = EXCLUDED."updatedAt"
    WHERE "ClientCyclePayment".status = 'APPROVED' AND EXCLUDED.status = 'REFUND_REVIEW'
      AND "ClientCyclePayment"."cycleId" = EXCLUDED."cycleId"
      AND "ClientCyclePayment"."companyId" = EXCLUDED."companyId"
      AND "ClientCyclePayment"."amountCents" = EXCLUDED."amountCents"
  `;
}
