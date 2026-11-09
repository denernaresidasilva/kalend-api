import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { OperationsService, type Operator } from './operations.service.js';
import { assertUnitAccess, assertNewUnitOperation } from '../units/unit-domain.js';
import { object, uuid, integer, string } from '../common/validation.js';
import { transferInventory } from './inventory-transfer-domain.js';
const readers = ['OWNER', 'ADMIN', 'RECEPTIONIST', 'ACCOUNTANT'];
@Injectable()
export class InventoryTransfersService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService,
    @Inject(OperationsService) private readonly ops: OperationsService,
    @Inject(EntitlementsService) private readonly rights: EntitlementsService) {}
  async create(actor: Operator, input: unknown) {
    const body = object(input, ['targetUnitId', 'productId', 'quantityMilli', 'reason', 'idempotencyKey', 'confirmed']);
    const targetId = uuid(body.targetUnitId), productId = uuid(body.productId),
      idempotencyKey = uuid(body.idempotencyKey), reason = string(body.reason, 'reason', 1000);
    integer(body.quantityMilli, 'quantityMilli', 1, 1000000000);
    if (body.confirmed !== true) throw new BadRequestException('Confirme a transferência física.');
    return this.ops.change({ ...actor, requiredCapabilities: [...(actor.requiredCapabilities ?? []), 'inventory'] }, ['OWNER', 'ADMIN'], async tx => {
      await this.rights.assertFeature(actor.companyId, 'inventory', tx);
      const member = await tx.membership.findFirstOrThrow({ where: { id: actor.membershipId, companyId: actor.companyId } });
      const target = await tx.businessUnit.findFirst({ where: { id: targetId, companyId: actor.companyId, archivedAt: null } });
      if (!target) throw new NotFoundException('Unidade de destino não encontrada.');
      const destination = { ...actor, unitId: target.isDefault ? null : target.id };
      await assertUnitAccess(tx, destination, member);
      const normalized = { companyId: actor.companyId, sourceUnitId: actor.unitId ?? null,
        targetUnitId: destination.unitId, productId, quantityMilli: body.quantityMilli as number,
        actorId: actor.userId, reason, idempotencyKey };
      const requestHash = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
      const previous = await tx.posInventoryTransfer.findUnique({ where: { companyId_idempotencyKey: { companyId: actor.companyId, idempotencyKey } } });
      // A replay still needs current access to both units, but creates no new stock.
      if (!previous) {
        await assertNewUnitOperation(tx, actor, this.rights);
        await assertNewUnitOperation(tx, destination, this.rights);
      }
      const row = await transferInventory(tx, { ...normalized, requestHash });
      if (!previous) {
        await tx.posAudit.create({ data: { companyId: actor.companyId, actorId: actor.userId,
          action: 'INVENTORY_TRANSFERRED', detail: { transferId: row.id, sourceUnitId: row.sourceUnitId,
            targetUnitId: row.targetUnitId, productId, quantityMilli: row.quantityMilli, reason } } });
        await this.ops.notify(tx, actor.companyId);
      }
      return { id: row.id, quantityMilli: row.quantityMilli, costMilliCents: row.costMilliCents.toString() };
    });
  }
  async targets(actor: Operator) {
    await this.ops.assertRead(actor, ['OWNER', 'ADMIN'], ['inventory']);
    const member = await this.db.membership.findFirstOrThrow({ where: { id: actor.membershipId, companyId: actor.companyId } });
    const rows = await this.db.businessUnit.findMany({ where: { companyId: actor.companyId,
      archivedAt: null, active: true, activatedAt: { not: null },
      ...(actor.unitId ? { id: { not: actor.unitId } } : { isDefault: false }),
      ...(member.role !== 'OWNER' && member.unitAccessMode !== 'ALL'
        ? { authorizedMemberships: { some: { membershipId: member.id } } } : {}),
    }, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 200 });
    return { units: rows };
  }
  async history(actor: Operator, input: unknown) {
    const query = object(input, ['cursor']), cursor = query.cursor ? uuid(query.cursor) : undefined;
    await this.ops.assertRead(actor, readers, ['inventory']);
    return this.db.$transaction(async tx => {
      const where = { companyId: actor.companyId, sealed: true,
        OR: [{ sourceUnitId: actor.unitId ?? null }, { targetUnitId: actor.unitId ?? null }] };
      if (cursor && !await tx.posInventoryTransfer.findFirst({ where: { ...where, id: cursor }, select: { id: true } }))
        throw new NotFoundException('Página não encontrada.');
      const rows = await tx.posInventoryTransfer.findMany({ where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 51,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        include: { product: { select: { name: true, unit: true } },
          sourceUnit: { select: { name: true } }, targetUnit: { select: { name: true } } },
      });
      const main = await tx.businessUnit.findFirstOrThrow({ where: { companyId: actor.companyId, isDefault: true }, select: { name: true } });
      return { items: rows.slice(0, 50).map(row => ({ id: row.id, product: row.product,
        sourceName: row.sourceUnit?.name ?? main.name, targetName: row.targetUnit?.name ?? main.name,
        outgoing: row.sourceUnitId === (actor.unitId ?? null), quantityMilli: row.quantityMilli,
        costMilliCents: row.costMilliCents.toString(), reason: row.reason, createdAt: row.createdAt })),
        nextCursor: rows.length > 50 ? rows[49].id : null };
    }, { isolationLevel: 'RepeatableRead' });
  }
}
