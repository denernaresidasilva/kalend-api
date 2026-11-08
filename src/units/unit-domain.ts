import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Operator } from '../operations/operations.service.js';
import type { EntitlementsService } from '../billing/entitlements.service.js';
// Undefined is legacy main, never an omitted Prisma filter.
export function unitScope(actor: Pick<Operator, 'unitId'>) {
  return { unitId: actor.unitId ?? null };
}
export function unitHashInput<T extends Record<string, unknown>>(
  actor: Pick<Operator, 'unitId'>,
  input: T,
) {
  return actor.unitId ? { ...input, unitId: actor.unitId } : input;
}
export async function assertUnitAccess(
  tx: Prisma.TransactionClient,
  actor: Operator,
  member: { id: string; role: string; unitAccessMode: string },
) {
  const unit = await tx.businessUnit.findFirst({
    where: {
      companyId: actor.companyId,
      archivedAt: null,
      activatedAt: { not: null },
      ...(actor.unitId ? { id: actor.unitId } : { isDefault: true }),
    },
  });
  if (!unit)
    throw new ForbiddenException({
      code: 'UNIT_ACCESS_REQUIRED',
      message: 'Unidade não autorizada.',
    });
  if (unit.isDefault && actor.unitId)
    throw new BadRequestException(
      'Use o contexto canônico da unidade principal.',
    );
  if (
    member.role !== 'OWNER' &&
    member.unitAccessMode !== 'ALL' &&
    !(await tx.membershipUnitAccess.findUnique({
      where: {
        membershipId_unitId: { membershipId: member.id, unitId: unit.id },
      },
    }))
  )
    throw new ForbiddenException({
      code: 'UNIT_ACCESS_REQUIRED',
      message: 'Acesso à unidade revogado.',
    });
  return unit;
}
export async function assertNewUnitOperation(
  tx: Prisma.TransactionClient,
  actor: Pick<Operator,'companyId'|'unitId'>,
  rights: EntitlementsService,
) {
  const unit = await tx.businessUnit.findFirst({
    where: {
      companyId: actor.companyId,
      archivedAt: null,
      ...(actor.unitId ? { id: actor.unitId } : { isDefault: true }),
    },
  });
  if (!unit?.active || !unit.activatedAt)
    throw new ConflictException('Unidade indisponível para novas operações.');
  if (!unit.isDefault) {
    await rights.assertFeature(actor.companyId, 'multi_units', tx);
    const sub = await rights.current(actor.companyId, tx),
      current = await tx.businessUnit.count({
        where: { companyId: actor.companyId, active: true, archivedAt: null },
      });
    if (sub.plan.maxUnits !== null && current > sub.plan.maxUnits)
      throw new ForbiddenException({
        code: 'PLAN_LIMIT_REACHED',
        feature: 'units',
        current,
        limit: sub.plan.maxUnits,
        upgradeRequired: true,
      });
  }
  return unit;
}
