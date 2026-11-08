import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { withBillingConflictRetry } from '../billing/transaction-conflict.js';
import { object, string, uuid } from '../common/validation.js';
import type { Operator } from '../operations/operations.service.js';
function name(value: unknown) {
  const text = string(value, 'name', 100);
  if (
    Array.from(text).some(
      (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
    )
  )
    throw new BadRequestException('Nome da unidade inválido.');
  return text;
}
function slug(value: unknown) {
  const text = string(value, 'slug', 80);
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(text) || text === 'principal')
    throw new BadRequestException('Identificador da unidade inválido.');
  return text;
}
@Injectable()
export class UnitsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(EntitlementsService) private readonly rights: EntitlementsService,
  ) {}
  private async owner(tx: Prisma.TransactionClient, actor: Operator) {
    if (
      actor.role !== 'OWNER' ||
      !(await tx.membership.findFirst({
        where: {
          id: actor.membershipId,
          companyId: actor.companyId,
          userId: actor.userId,
          role: 'OWNER',
          isActive: true,
          user: { isActive: true },
          company: { isActive: true, administrativeStatus: 'ACTIVE' },
        },
      }))
    )
      throw new ForbiddenException();
  }
  async list(actor: Operator, input: unknown = {}) {
    const b = object(input, ['cursor', 'archived']),
      cursor = b.cursor === undefined ? undefined : uuid(b.cursor);
    if (
      b.archived !== undefined &&
      !['true', 'false'].includes(b.archived as string)
    )
      throw new BadRequestException('Filtro inválido.');
    await this.owner(this.db, actor);
    const sub = await this.rights.current(actor.companyId);
    const units = await this.db.businessUnit.findMany({
      where: {
        companyId: actor.companyId,
        ...(b.archived === 'true'
          ? { archivedAt: { not: null } }
          : { archivedAt: null }),
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      orderBy: { id: 'asc' },
      take: 51,
    });
    return {
      units: units.slice(0, 50),
      nextCursor: units.length > 50 ? units[49].id : null,
      limit: sub.plan.maxUnits,
      current: await this.db.businessUnit.count({
        where: { companyId: actor.companyId, archivedAt: null },
      }),
      additionalOperationalUnitsReady: false,
    };
  }
  async createDraft(actor: Operator, input: unknown) {
    const b = object(input, ['id', 'name', 'slug']),
      id = uuid(b.id),
      title = name(b.name),
      code = slug(b.slug);
    return withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${actor.companyId + ':operations'},0))::text`;
          await this.owner(tx, actor);
          await this.rights.assertFeature(actor.companyId, 'multi_units', tx);
          const old = await tx.businessUnit.findUnique({ where: { id } });
          if (old) {
            if (
              old.companyId !== actor.companyId ||
              old.name !== title ||
              old.slug !== code ||
              old.isDefault
            )
              throw new ConflictException('Identificador já utilizado.');
            return old;
          }
          if (
            await tx.businessUnit.findUnique({
              where: {
                companyId_slug: { companyId: actor.companyId, slug: code },
              },
            })
          )
            throw new ConflictException(
              'Identificador da unidade já utilizado.',
            );
          const count = await tx.businessUnit.count({
            where: { companyId: actor.companyId, archivedAt: null },
          });
          if (count >= 100)
            throw new ConflictException(
              'Limite operacional de unidades atingido.',
            );
          await this.rights.assertLimit(tx, actor.companyId, 'units', count);
          const unit = await tx.businessUnit.create({
            data: { id, companyId: actor.companyId, name: title, slug: code },
          });
          await tx.administrativeAudit.create({
            data: {
              companyId: actor.companyId,
              actorId: actor.userId,
              entityType: 'BUSINESS_UNIT',
              entityId: id,
              action: 'UNIT_DRAFT_CREATED',
              detail: { name: title, slug: code },
            },
          });
          return unit;
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }
  async rename(actor: Operator, id: string, input: unknown) {
    uuid(id);
    const b = object(input, ['name', 'expectedName']),
      title = name(b.name),
      expected = name(b.expectedName);
    return withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${actor.companyId + ':operations'},0))::text`;
          await this.owner(tx, actor);
          await this.rights.current(actor.companyId, tx);
          const unit = await tx.businessUnit.findFirst({
            where: { id, companyId: actor.companyId },
          });
          if (!unit) throw new NotFoundException();
          if (unit.archivedAt)
            throw new ConflictException('Unidade arquivada.');
          if (unit.name === title) return unit;
          if (unit.name !== expected)
            throw new ConflictException(
              'Os dados da unidade mudaram. Atualize antes de salvar.',
            );
          const updated = await tx.businessUnit.update({
            where: { id },
            data: { name: title },
          });
          await tx.administrativeAudit.create({
            data: {
              companyId: actor.companyId,
              actorId: actor.userId,
              entityType: 'BUSINESS_UNIT',
              entityId: id,
              action: 'UNIT_RENAMED',
              detail: { before: unit.name, after: title },
            },
          });
          return updated;
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }
  async archiveDraft(actor: Operator, id: string, input: unknown) {
    uuid(id);
    object(input, []);
    return withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${actor.companyId + ':operations'},0))::text`;
          await this.owner(tx, actor);
          await this.rights.current(actor.companyId, tx);
          const unit = await tx.businessUnit.findFirst({
            where: { id, companyId: actor.companyId },
          });
          if (!unit) throw new NotFoundException();
          if (unit.isDefault || unit.active || unit.activatedAt)
            throw new ConflictException(
              'Somente uma unidade em preparação pode ser arquivada por este fluxo.',
            );
          if (unit.archivedAt) return unit;
          const updated = await tx.businessUnit.update({
            where: { id },
            data: { archivedAt: new Date() },
          });
          await tx.administrativeAudit.create({
            data: {
              companyId: actor.companyId,
              actorId: actor.userId,
              entityType: 'BUSINESS_UNIT',
              entityId: id,
              action: 'UNIT_DRAFT_ARCHIVED',
              detail: {},
            },
          });
          return updated;
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }
}
