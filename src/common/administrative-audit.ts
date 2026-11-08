import type { Prisma } from '@prisma/client';
/** Only structured metadata chosen by the caller; never request bodies, credentials or contact snapshots. */
export async function administrativeAudit(
  tx: Prisma.TransactionClient,
  actorId: string,
  entityType: string,
  entityId: string,
  action: string,
  detail: Prisma.InputJsonObject,
  companyId?: string,
) {
  return tx.administrativeAudit.create({
    data: { actorId, entityType, entityId, action, detail, companyId },
  });
}
