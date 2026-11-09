import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { ConflictException } from '@nestjs/common';
import { takeInventory } from './inventory-domain.js';

// Caller must serialize company operations and validate both unit permissions.
// This ledger helper does not authorize a user or activate a business unit.
export async function transferInventory(tx: Prisma.TransactionClient, input: {
  companyId: string; sourceUnitId: string | null; targetUnitId: string | null;
  productId: string; quantityMilli: number; actorId: string;
  reason: string; idempotencyKey: string; requestHash: string;
}) {
  if (input.sourceUnitId === input.targetUnitId)
    throw new ConflictException('Escolha uma unidade de destino diferente.');
  const previous = await tx.posInventoryTransfer.findUnique({ where: {
    companyId_idempotencyKey: { companyId: input.companyId, idempotencyKey: input.idempotencyKey },
  } });
  if (previous) {
    if (previous.requestHash !== input.requestHash || previous.sourceUnitId !== input.sourceUnitId ||
        previous.targetUnitId !== input.targetUnitId || previous.productId !== input.productId ||
        previous.quantityMilli !== input.quantityMilli || previous.reason !== input.reason || !previous.sealed)
      throw new ConflictException('Chave já utilizada para outra transferência.');
    return previous;
  }
  const id = randomUUID();
  const common = { companyId: input.companyId, actorId: input.actorId,
    requestHash: input.requestHash, reason: input.reason };
  const outgoing = await tx.posInventoryOperation.create({ data: {
    ...common, unitId: input.sourceUnitId, sourceKey: `TRANSFER:${id}:OUT`, type: 'TRANSFER_OUT',
  } });
  const incoming = await tx.posInventoryOperation.create({ data: {
    ...common, unitId: input.targetUnitId, sourceKey: `TRANSFER:${id}:IN`, type: 'TRANSFER_IN',
  } });
  // Expired lots can be physically relocated, but expiry is never renewed.
  await takeInventory(tx, { companyId: input.companyId, unitId: input.sourceUnitId,
    productId: input.productId, quantityMilli: input.quantityMilli,
    operationId: outgoing.id, includeExpired: true });
  const movements = await tx.posInventoryMovement.findMany({ where: {
    companyId: input.companyId, operationId: outgoing.id }, include: { lot: true }, orderBy: { id: 'asc' } });
  const lines: Array<{ outMovementId: string; inMovementId: string; quantityMilli: number; unitCostCents: number }> = [];
  let cost = 0n;
  for (const movement of movements) {
    const quantityMilli = -movement.quantityMilli;
    const lot = await tx.posInventoryLot.create({ data: {
      companyId: input.companyId, unitId: input.targetUnitId, productId: input.productId,
      supplierId: movement.lot.supplierId, code: movement.lot.code,
      expiresAt: movement.lot.expiresAt, unitCostCents: movement.lot.unitCostCents, quantityMilli,
    } });
    const row = await tx.posInventoryMovement.create({ data: {
      companyId: input.companyId, operationId: incoming.id, lotId: lot.id,
      quantityMilli, costMilliCents: -movement.costMilliCents,
    } });
    cost -= movement.costMilliCents;
    lines.push({ outMovementId: movement.id, inMovementId: row.id, quantityMilli,
      unitCostCents: movement.lot.unitCostCents });
  }
  await tx.posProduct.update({ where: { id: input.productId }, data: { stockMilli: { increment: input.quantityMilli } } });
  await tx.posInventoryTransfer.create({ data: {
    ...input, id, sourceOperationId: outgoing.id, targetOperationId: incoming.id, costMilliCents: cost,
  } });
  await tx.posInventoryTransferLine.createMany({ data: lines.map(line => ({
    ...line, companyId: input.companyId, transferId: id,
  })) });
  return tx.posInventoryTransfer.update({ where: { id }, data: { sealed: true } });
}
