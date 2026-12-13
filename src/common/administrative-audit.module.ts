import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  Module,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard } from './admin.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { choice } from '../system-pages/page-content.js';
import { object, uuid } from './validation.js';
@Controller('administrative-audit')
@UseGuards(AdminGuard)
export class AdministrativeAuditController {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}
  @Get() async list(@Query() input: Record<string, string>) {
    const q = object(input, [
      'companyId',
      'cursor',
      'correlationId',
      'module',
      'summary',
    ]);
    const groups = {
      BILLING: ['PLAN', 'SUBSCRIPTION', 'PAYMENT_GATEWAY'],
      PAGES: ['SYSTEM_PAGE'],
      OFFERS: ['TRIAL_OFFER'],
      COMMUNICATION: ['COMMUNICATION_PROVIDER'],
    } as const;
    const module =
      q.module === undefined
        ? null
        : choice(q.module, ['BILLING', 'PAGES', 'OFFERS', 'COMMUNICATION']);
    const summary =
      q.summary !== undefined && choice(q.summary, ['true']) === 'true';
    const companyId = q.companyId === undefined ? undefined : uuid(q.companyId);
    const correlationId =
      q.correlationId === undefined ? undefined : uuid(q.correlationId);
    const cursor =
      q.cursor === undefined
        ? null
        : await this.db.administrativeAudit.findUnique({
            where: { id: uuid(q.cursor) },
          });
    if (
      q.cursor &&
      (!cursor ||
        (companyId && cursor.companyId !== companyId) ||
        (correlationId && cursor.entityId !== correlationId))
    )
      throw new BadRequestException('Cursor inválido.');
    const entries = await this.db.administrativeAudit.findMany({
      where: {
        ...(companyId ? { companyId } : {}),
        ...(module ? { entityType: { in: [...groups[module]] } } : {}),
        ...(correlationId ? { entityId: correlationId } : {}),
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      ...(summary
        ? {
            select: {
              id: true,
              action: true,
              actorId: true,
              entityType: true,
              entityId: true,
              companyId: true,
              createdAt: true,
            },
          }
        : {}),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 101,
    });
    return {
      entries: entries.slice(0, 100),
      nextCursor: entries.length > 100 ? entries[99].id : null,
    };
  }
}
@Module({ controllers: [AdministrativeAuditController] })
export class AdministrativeAuditModule {}
