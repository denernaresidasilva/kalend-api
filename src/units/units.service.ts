import { UnitReleaseRuntime } from './unit-release-runtime.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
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
    @Optional() @Inject(UnitReleaseRuntime) private readonly runtime: UnitReleaseRuntime = new UnitReleaseRuntime(),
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
      additionalOperationalUnitsReady: Boolean(await this.runtime.confirmed(this.db)),
    };
  }
  async state(actor: Operator, id: string, input: unknown) {
    uuid(id);
    const body = object(input, ['active', 'expectedActive', 'expectedActivatedAt', 'reason']);
    if (typeof body.active !== 'boolean' || typeof body.expectedActive !== 'boolean' ||
        !(body.expectedActivatedAt === null || (typeof body.expectedActivatedAt === 'string' &&
          Number.isFinite(Date.parse(body.expectedActivatedAt)) && new Date(body.expectedActivatedAt).toISOString() === body.expectedActivatedAt)))
      throw new BadRequestException('Estado esperado da unidade inválido.');
    const reason = string(body.reason, 'reason', 500), active = body.active;
    return withBillingConflictRetry(() => this.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${actor.companyId + ':operations'},0))::text`;
      await this.owner(tx, actor);
      const unit = await tx.businessUnit.findFirst({ where: { id, companyId: actor.companyId, archivedAt: null } });
      if (!unit) throw new NotFoundException('Unidade não encontrada.');
      if (unit.isDefault) throw new ConflictException('A unidade principal permanece operacional.');
      if (unit.active === active && unit.activatedAt) return unit;
      if (unit.active !== body.expectedActive || (unit.activatedAt?.toISOString() ?? null) !== body.expectedActivatedAt)
        throw new ConflictException({ code: 'UNIT_STATE_CHANGED', message: 'Estado da unidade mudou. Atualize antes de continuar.' });
      let revision: string | null = null;
      if (active) {
        revision = await this.runtime.confirmed(tx);
        if (!revision) throw new ConflictException({ code: 'UNIT_RELEASE_REQUIRED', message: 'Ativação indisponível até concluir a verificação operacional da versão.' });
        await this.rights.assertFeature(actor.companyId, 'multi_units', tx);
        const sub = await this.rights.current(actor.companyId, tx),
          count = await tx.businessUnit.count({ where: { companyId: actor.companyId, active: true, archivedAt: null } });
        if (sub.plan.maxUnits !== null && count >= sub.plan.maxUnits)
          throw new ForbiddenException({ code: 'PLAN_LIMIT_REACHED', feature: 'units', current: count, limit: sub.plan.maxUnits, upgradeRequired: true });
      } else {
        if (!unit.activatedAt) throw new ConflictException('Arquive o cadastro em preparação.');
        const scope = { companyId: actor.companyId, unitId: unit.id };
        const pending = await tx.bookingRequest.count({ where: { ...scope, items: { some: { endsAt: { gt: new Date() } } },
          OR: [{ status: 'CONFIRMED' }, { status: 'REQUESTED', holdExpiresAt: { gt: new Date() } }] } });
        const sales = await tx.posSale.count({ where: { ...scope, status: { notIn: ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CANCELLED'] } } });
        const cash = await tx.posCashSession.count({ where: { ...scope, closedAt: null } });
        const uses = await tx.resourceUse.count({ where: { companyId: actor.companyId, endedAt: null, resource: { unitId: unit.id } } });
        if (pending || sales || cash || uses) throw new ConflictException({ code: 'UNIT_PENDING_WORK',
          message: 'Resolva agendamentos futuros, atendimentos e caixas abertos antes de inativar a unidade.' });
      }
      const audit = await tx.administrativeAudit.create({ data: { companyId: actor.companyId, actorId: actor.userId,
        entityType: 'BUSINESS_UNIT', entityId: unit.id, action: active ? 'UNIT_ACTIVATED' : 'UNIT_DEACTIVATED',
        detail: { before: { active: unit.active }, after: { active: active }, reason,
          transition: active ? unit.activatedAt ? 'REACTIVATED' : 'FIRST_ACTIVATION' : 'DEACTIVATED', revision } } });
      await tx.$queryRaw`SELECT set_config('kalend.unit_transition_audit',${audit.id},true),set_config('kalend.unit_scope_revision',${revision ?? ''},true)`;
      const updated = await tx.businessUnit.update({ where: { id: unit.id }, data: { active: active,
        ...(active && !unit.activatedAt ? { activatedAt: new Date() } : {}) } });
      await tx.$queryRaw`SELECT pg_notify('kalend_booking_events',${JSON.stringify({ companyId: actor.companyId, professionalIds: [] })})::text`;
      return updated;
    }, { isolationLevel: 'Serializable' }));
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
  async catalog(actor: Operator, unitId: string, input: unknown = {}) {
    uuid(unitId);
    const q = object(input, ['kind', 'cursor']);
    if (q.kind !== 'SERVICE' && q.kind !== 'PROFESSIONAL')
      throw new BadRequestException('Tipo de vínculo inválido.');
    const cursor = q.cursor === undefined ? undefined : uuid(q.cursor);
    return this.db.$transaction(
      async (tx) => {
        await this.owner(tx, actor);
        await this.rights.current(actor.companyId, tx);
        const unit = await tx.businessUnit.findFirst({
          where: { id: unitId, companyId: actor.companyId, archivedAt: null },
        });
        if (!unit) throw new NotFoundException();
        const where = {
          companyId: actor.companyId,
          ...(cursor ? { id: { gt: cursor } } : {}),
        };
        const rows =
          q.kind === 'SERVICE'
            ? (
                await tx.service.findMany({
                  where,
                  orderBy: { id: 'asc' },
                  take: 51,
                  select: {
                    id: true,
                    name: true,
                    active: true,
                    unitLinks: { where: { unitId }, select: { unitId: true } },
                  },
                })
              ).map((r) => ({
                id: r.id,
                name: r.name,
                active: r.active,
                assigned: r.unitLinks.length > 0,
              }))
            : (
                await tx.professionalProfile.findMany({
                  where,
                  orderBy: { id: 'asc' },
                  take: 51,
                  select: {
                    id: true,
                    displayName: true,
                    active: true,
                    membership: { select: { isActive: true } },
                    unitLinks: { where: { unitId }, select: { unitId: true } },
                  },
                })
              ).map((r) => ({
                id: r.id,
                name: r.displayName,
                active: r.active && r.membership.isActive,
                assigned: r.unitLinks.length > 0,
              }));
        return {
          unit: {
            id: unit.id,
            name: unit.name,
            isDefault: unit.isDefault,
            active: unit.active,
          },
          kind: q.kind,
          records: rows.slice(0, 50),
          nextCursor: rows.length > 50 ? rows[49].id : null,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  async setCatalog(actor: Operator, unitId: string, input: unknown) {
    uuid(unitId);
    const b = object(input, [
        'kind',
        'recordId',
        'enabled',
        'expectedAssigned',
      ]),
      id = uuid(b.recordId);
    if (
      !['SERVICE', 'PROFESSIONAL'].includes(String(b.kind)) ||
      typeof b.enabled !== 'boolean' ||
      typeof b.expectedAssigned !== 'boolean'
    )
      throw new BadRequestException('Vínculo inválido.');
    const enabled = b.enabled,
      professional = b.kind === 'PROFESSIONAL';
    return withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${actor.companyId + ':operations'},0))::text`;
          await this.owner(tx, actor);
          await this.rights.current(actor.companyId, tx);
          const unit = await tx.businessUnit.findFirst({
            where: { id: unitId, companyId: actor.companyId, archivedAt: null },
          });
          if (!unit) throw new NotFoundException();
          const record = professional
            ? await tx.professionalProfile.findFirst({
                where: { id, companyId: actor.companyId },
                select: { id: true },
              })
            : await tx.service.findFirst({
                where: { id, companyId: actor.companyId },
                select: { id: true },
              });
          if (!record) throw new NotFoundException();
          const current = professional
            ? await tx.unitProfessional.findUnique({
                where: {
                  unitId_professionalId: { unitId, professionalId: id },
                },
              })
            : await tx.unitService.findUnique({
                where: { unitId_serviceId: { unitId, serviceId: id } },
              });
          if (Boolean(current) === enabled)
            return { recordId: id, assigned: enabled };
          if (Boolean(current) !== b.expectedAssigned)
            throw new ConflictException('O vínculo mudou. Atualize a lista.');
          if (enabled) {
            if (!unit.isDefault)
              await this.rights.assertFeature(
                actor.companyId,
                'multi_units',
                tx,
              );
            if (professional)
              await tx.unitProfessional.create({
                data: {
                  companyId: actor.companyId,
                  unitId,
                  professionalId: id,
                },
              });
            else
              await tx.unitService.create({
                data: { companyId: actor.companyId, unitId, serviceId: id },
              });
          } else {
            const scope = {
                companyId: actor.companyId,
                ...(professional ? { professionalId: id } : { serviceId: id }),
              },
              operationUnit = unit.isDefault ? null : unit.id;
            if (
              (await tx.bookingRequestItem.count({
                where: {
                  ...scope,
                  endsAt: { gt: new Date() },
                  request: {
                    unitId: operationUnit,
                    OR: [
                      { status: 'CONFIRMED' },
                      {
                        status: 'REQUESTED',
                        holdExpiresAt: { gt: new Date() },
                      },
                    ],
                  },
                },
              })) ||
              (await tx.posSaleLine.count({
                where: {
                  ...scope,
                  voidedAt: null,
                  completedAt: null,
                  sale: {
                    unitId: operationUnit,
                    status: {
                      notIn: [
                        'PAID',
                        'PARTIALLY_REFUNDED',
                        'REFUNDED',
                        'CANCELLED',
                      ],
                    },
                  },
                },
              }))
            )
              throw new ConflictException(
                'Há agendamentos ou atendimentos em aberto neste vínculo.',
              );
            if (professional)
              await tx.unitProfessional.delete({
                where: {
                  unitId_professionalId: { unitId, professionalId: id },
                },
              });
            else
              await tx.unitService.delete({
                where: { unitId_serviceId: { unitId, serviceId: id } },
              });
          }
          await tx.administrativeAudit.create({
            data: {
              actorId: actor.userId,
              companyId: actor.companyId,
              entityType: 'BUSINESS_UNIT',
              entityId: unitId,
              action: 'UNIT_CATALOG_CHANGED',
              detail: {
                kind: String(b.kind),
                recordId: id,
                before: !enabled,
                after: enabled,
              },
            },
          });
          return { recordId: id, assigned: enabled };
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }
}
