import { unitScope, assertUnitAccess } from '../units/unit-domain.js';
import { companyLocalInstant } from '../common/company-local-time.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  OperationsService,
  type Operator,
} from '../operations/operations.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { object, string, uuid } from '../common/validation.js';
import { hasControlCharacters } from '../common/control-text.js';
import { administrativeAudit } from '../common/administrative-audit.js';
import { parseInstant } from '../bookings/booking-domain.js';
import { resourceLock, liveResourceBooking } from './resource-domain.js';
export const RESOURCE_FEATURE = 'shared_resources';
function label(value: unknown, key: string, max: number) {
  const s = string(value, key, max);
  if (hasControlCharacters(s)) throw new BadRequestException();
  return s;
}
@Injectable()
export class ResourcesService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(OperationsService) private readonly ops: OperationsService,
    @Inject(EntitlementsService) private readonly ents: EntitlementsService,
  ) {}
  private async member(tx: Prisma.TransactionClient, actor: Operator) {
    if (!['OWNER', 'ADMIN'].includes(actor.role))
      throw new ForbiddenException();
    const member = await tx.membership.findFirst({
      where: {
        id: actor.membershipId,
        userId: actor.userId,
        companyId: actor.companyId,
        role: actor.role as never,
        isActive: true,
        user: { isActive: true },
        company: { isActive: true, administrativeStatus: 'ACTIVE' },
      },
    });
    if (!member) throw new ForbiddenException();
    await assertUnitAccess(tx, actor, member);
    await this.ents.assertFeature(actor.companyId, RESOURCE_FEATURE, tx);
  }
  private write<T>(
    actor: Operator,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ) {
    return this.ops.change(
      { ...actor, requiredCapabilities: [] },
      ['OWNER', 'ADMIN'],
      async (tx) => {
        await resourceLock(tx, actor.companyId);
        await this.member(tx, actor);
        return work(tx);
      },
    );
  }
  async list(actor: Operator) {
    return this.db.$transaction(
      async (tx) => {
        await this.member(tx, actor);
        return {
          timezone: (
            await tx.company.findUniqueOrThrow({
              where: { id: actor.companyId },
              select: { timezone: true },
            })
          ).timezone,
          resources: await tx.sharedResource.findMany({
            where: { companyId: actor.companyId, ...unitScope(actor) },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            include: {
              uses: {
                where: { endedAt: null },
                select: { lineId: true, startsAt: true, expectedEndsAt: true },
              },
              blocks: {
                where: { active: true, endsAt: { gt: new Date() } },
                orderBy: { startsAt: 'asc' },
                take: 101,
              },
            },
          }),
          services: await tx.service.findMany({
            where: { companyId: actor.companyId, active: true },
            orderBy: { name: 'asc' },
            select: {
              id: true,
              name: true,
              resourceLinks: {
                where: { resource: unitScope(actor) },
                select: { resourceId: true },
              },
            },
          }),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  async create(actor: Operator, input: unknown) {
    const d = object(input, ['id', 'name', 'kind']),
      id = uuid(d.id),
      name = label(d.name, 'name', 120),
      kind = label(d.kind, 'kind', 20);
    if (!['ROOM', 'CHAIR', 'EQUIPMENT'].includes(kind))
      throw new BadRequestException();
    return this.write(actor, async (tx) => {
      const old = await tx.sharedResource.findFirst({ where: { id } });
      if (old) {
        if (
          old.companyId !== actor.companyId ||
          old.unitId !== (actor.unitId ?? null) ||
          old.name !== name ||
          old.kind !== kind
        )
          throw new ConflictException('Identificador já utilizado.');
        return old;
      }
      if (
        (await tx.sharedResource.count({
          where: { companyId: actor.companyId },
        })) >= 100
      )
        throw new ConflictException('Limite de 100 recursos por empresa.');
      const row = await tx.sharedResource.create({
        data: {
          id,
          companyId: actor.companyId,
          ...unitScope(actor),
          name,
          kind,
        },
      });
      await administrativeAudit(
        tx,
        actor.userId,
        'RESOURCE',
        id,
        'RESOURCE_CREATED',
        { kind },
        actor.companyId,
      );
      return row;
    });
  }
  async state(actor: Operator, id: string, input: unknown) {
    uuid(id);
    const d = object(input, ['active']);
    if (typeof d.active !== 'boolean') throw new BadRequestException();
    const active = d.active;
    return this.write(actor, async (tx) => {
      if (
        !(await tx.sharedResource.findFirst({
          where: { id, companyId: actor.companyId, ...unitScope(actor) },
        }))
      )
        throw new NotFoundException();
      if (
        !active &&
        (await tx.resourceUse.count({
          where: { companyId: actor.companyId, resourceId: id, endedAt: null },
        }))
      )
        throw new ConflictException('Recurso em uso por um atendimento.');
      if (
        !active &&
        (await tx.bookingResourceReservation.count({
          where: {
            companyId: actor.companyId,
            resourceId: id,
            item: {
              endsAt: { gt: new Date() },
              request: { ...liveResourceBooking(), ...unitScope(actor) },
            },
          },
        }))
      )
        throw new ConflictException(
          'Há agendamentos futuros ou em andamento usando este recurso.',
        );
      const row = await tx.sharedResource.update({
        where: { id },
        data: { active },
      });
      await administrativeAudit(
        tx,
        actor.userId,
        'RESOURCE',
        id,
        'RESOURCE_STATE_CHANGED',
        { active },
        actor.companyId,
      );
      return row;
    });
  }
  async assign(actor: Operator, serviceId: string, input: unknown) {
    uuid(serviceId);
    const d = object(input, ['resourceIds']);
    if (!Array.isArray(d.resourceIds) || d.resourceIds.length > 20)
      throw new BadRequestException();
    const ids = d.resourceIds.map(uuid);
    if (new Set(ids).size !== ids.length) throw new BadRequestException();
    return this.write(actor, async (tx) => {
      if (
        !(await tx.service.findFirst({
          where: { id: serviceId, companyId: actor.companyId },
        }))
      )
        throw new NotFoundException();
      if (
        (await tx.sharedResource.count({
          where: {
            companyId: actor.companyId,
            ...unitScope(actor),
            id: { in: ids },
            active: true,
          },
        })) !== ids.length
      )
        throw new NotFoundException('Recurso ativo não encontrado.');
      const old = await tx.serviceResourceLink.findMany({
        where: {
          companyId: actor.companyId,
          serviceId,
          resource: unitScope(actor),
        },
        select: { resourceId: true },
      });
      if (
        JSON.stringify(old.map((r) => r.resourceId).sort()) ===
        JSON.stringify([...ids].sort())
      )
        return { resourceIds: ids };
      if (
        await tx.resourceUse.count({
          where: {
            companyId: actor.companyId,
            endedAt: null,
            line: { serviceId, sale: unitScope(actor) },
          },
        })
      )
        throw new ConflictException('Serviço com recurso em uso.');
      if (
        await tx.bookingRequestItem.count({
          where: {
            companyId: actor.companyId,
            serviceId,
            endsAt: { gt: new Date() },
            request: { ...liveResourceBooking(), ...unitScope(actor) },
          },
        })
      )
        throw new ConflictException(
          'Há agendamentos futuros ou em andamento deste serviço. Os recursos acordados devem ser preservados.',
        );
      await tx.serviceResourceLink.deleteMany({
        where: {
          companyId: actor.companyId,
          serviceId,
          resource: unitScope(actor),
        },
      });
      if (ids.length)
        await tx.serviceResourceLink.createMany({
          data: ids.map((resourceId) => ({
            companyId: actor.companyId,
            serviceId,
            resourceId,
          })),
        });
      await administrativeAudit(
        tx,
        actor.userId,
        'SERVICE',
        serviceId,
        'SERVICE_RESOURCES_CHANGED',
        { resourceIds: ids },
        actor.companyId,
      );
      return { resourceIds: ids };
    });
  }
  async block(actor: Operator, resourceId: string, input: unknown) {
    uuid(resourceId);
    const d = object(input, [
        'id',
        'startsAt',
        'endsAt',
        'startsLocal',
        'endsLocal',
        'reason',
      ]),
      id = uuid(d.id),
      reason = label(d.reason, 'reason', 300),
      local = d.startsLocal !== undefined || d.endsLocal !== undefined;
    if (local && (d.startsAt !== undefined || d.endsAt !== undefined))
      throw new BadRequestException(
        'Use datas locais ou instantes UTC, sem misturar.',
      );
    return this.write(actor, async (tx) => {
      const zone = (
        await tx.company.findUniqueOrThrow({
          where: { id: actor.companyId },
          select: { timezone: true },
        })
      ).timezone;
      const startsAt = local
          ? companyLocalInstant(d.startsLocal, zone)
          : parseInstant(d.startsAt),
        endsAt = local
          ? companyLocalInstant(d.endsLocal, zone)
          : parseInstant(d.endsAt);
      if (
        startsAt >= endsAt ||
        endsAt.getTime() - startsAt.getTime() > 366 * 86400000
      )
        throw new BadRequestException('Intervalo inválido.');
      if (
        !(await tx.sharedResource.findFirst({
          where: {
            id: resourceId,
            companyId: actor.companyId,
            ...unitScope(actor),
          },
        }))
      )
        throw new NotFoundException();
      const old = await tx.resourceBlock.findFirst({ where: { id } });
      if (old) {
        if (
          old.companyId !== actor.companyId ||
          old.resourceId !== resourceId ||
          old.startsAt.getTime() !== startsAt.getTime() ||
          old.endsAt.getTime() !== endsAt.getTime() ||
          old.reason !== reason
        )
          throw new ConflictException('Identificador já utilizado.');
        return old;
      }
      if (endsAt <= new Date())
        throw new BadRequestException('O bloqueio deve terminar no futuro.');
      if (
        !(await tx.sharedResource.findFirst({
          where: {
            id: resourceId,
            companyId: actor.companyId,
            ...unitScope(actor),
            active: true,
          },
        }))
      )
        throw new NotFoundException();
      if (
        await tx.resourceUse.count({
          where: {
            companyId: actor.companyId,
            resourceId,
            endedAt: null,
            startsAt: { lt: endsAt },
            OR: [
              { expectedEndsAt: { gt: startsAt } },
              ...(startsAt <= new Date() ? [{}] : []),
            ],
          },
        })
      )
        throw new ConflictException('O recurso está em uso neste intervalo.');
      if (
        await tx.bookingResourceReservation.count({
          where: {
            companyId: actor.companyId,
            resourceId,
            item: {
              startsAt: { lt: endsAt },
              endsAt: { gt: startsAt },
              request: { ...liveResourceBooking(), ...unitScope(actor) },
            },
          },
        })
      )
        throw new ConflictException(
          'O bloqueio conflita com um agendamento existente.',
        );
      if (
        (await tx.resourceBlock.count({
          where: {
            companyId: actor.companyId,
            resourceId,
            active: true,
            endsAt: { gt: new Date() },
          },
        })) >= 100
      )
        throw new ConflictException(
          'Limite de 100 bloqueios ativos por recurso.',
        );
      const row = await tx.resourceBlock.create({
        data: {
          id,
          companyId: actor.companyId,
          resourceId,
          startsAt,
          endsAt,
          reason,
          actorId: actor.userId,
        },
      });
      await administrativeAudit(
        tx,
        actor.userId,
        'RESOURCE_BLOCK',
        id,
        'RESOURCE_BLOCK_CREATED',
        {
          resourceId,
          startsAt: startsAt.toISOString(),
          endsAt: endsAt.toISOString(),
        },
        actor.companyId,
      );
      return row;
    });
  }
  async unblock(actor: Operator, id: string) {
    uuid(id);
    return this.write(actor, async (tx) => {
      if (
        !(await tx.resourceBlock.findFirst({
          where: { id, companyId: actor.companyId, resource: unitScope(actor) },
        }))
      )
        throw new NotFoundException();
      const row = await tx.resourceBlock.update({
        where: { id },
        data: { active: false },
      });
      await administrativeAudit(
        tx,
        actor.userId,
        'RESOURCE_BLOCK',
        id,
        'RESOURCE_BLOCK_CANCELLED',
        {},
        actor.companyId,
      );
      return row;
    });
  }
}
