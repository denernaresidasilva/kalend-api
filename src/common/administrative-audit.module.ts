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
import { object, uuid } from './validation.js';
@Controller('administrative-audit')
@UseGuards(AdminGuard)
export class AdministrativeAuditController {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}
  @Get() async list(@Query() input: Record<string, string>) {
    const q = object(input, ['companyId', 'cursor', 'correlationId']);
    const companyId = q.companyId === undefined ? undefined : uuid(q.companyId);
    const correlationId = q.correlationId === undefined ? undefined : uuid(q.correlationId);
    const cursor =
      q.cursor === undefined
        ? null
        : await this.db.administrativeAudit.findUnique({
            where: { id: uuid(q.cursor) },
          });
    if (q.cursor && (!cursor || (companyId && cursor.companyId !== companyId) ||
      (correlationId && cursor.entityId !== correlationId)))
      throw new BadRequestException('Cursor inválido.');
    const entries = await this.db.administrativeAudit.findMany({
      where: {
        ...(companyId ? { companyId } : {}),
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
