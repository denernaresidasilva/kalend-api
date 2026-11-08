import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CAPABILITIES } from '../auth/capabilities.js';
import { object, string, uuid } from '../common/validation.js';
import type { Operator } from '../operations/operations.service.js';
import { withBillingConflictRetry } from '../billing/transaction-conflict.js';
@Injectable()
export class TeamService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}
  async list(actor: Operator, input: unknown = {}) {
    const query = object(input, ['cursor']);
    const cursor = query.cursor === undefined ? undefined : uuid(query.cursor);
    const owner = await this.db.membership.findFirst({
      where: {
        id: actor.membershipId,
        userId: actor.userId,
        companyId: actor.companyId,
        role: 'OWNER',
        isActive: true,
        user: { isActive: true },
      },
    });
    if (actor.role !== 'OWNER' || !owner) throw new ForbiddenException();
    const members = await this.db.membership.findMany({
      where: {
        companyId: actor.companyId,
        role: { not: 'CLIENT' },
        user: { isSuperAdmin: false },
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      select: {
        id: true,
        role: true,
        isActive: true,
        restrictedCapabilities: true,
        user: { select: { id: true, name: true, email: true } },
      },
      orderBy: { id: 'asc' },
      take: 51,
    });
    return {
      capabilities: CAPABILITIES,
      members: members.slice(0, 50),
      nextCursor: members.length > 50 ? members[49].id : null,
    };
  }
  async restrictions(actor: Operator, id: string, input: unknown) {
    uuid(id);
    const data = object(input, ['restrictedCapabilities', 'reason']);
    const reason = string(data.reason, 'reason', 40);
    if (
      ![
        'ACCESS_REVIEW',
        'STAFF_RESPONSIBILITY_CHANGE',
        'SECURITY_INCIDENT',
        'CORRECTION',
      ].includes(reason)
    )
      throw new BadRequestException('Motivo inválido.');
    const values = data.restrictedCapabilities;
    if (
      !Array.isArray(values) ||
      values.length > Object.keys(CAPABILITIES).length ||
      values.some((v) => typeof v !== 'string' || !Object.hasOwn(CAPABILITIES,v)) ||
      new Set(values).size !== values.length
    )
      throw new BadRequestException('Permissões inválidas.');
    // Structured reason codes make the decision reviewable without retaining sensitive free text.
    if (reason.length < 5)
      throw new BadRequestException('Informe o motivo da alteração.');
    return withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${actor.companyId}:operations`},0))::text`;
          const owner = await tx.membership.findFirst({
            where: {
              id: actor.membershipId,
              userId: actor.userId,
              companyId: actor.companyId,
              role: 'OWNER',
              isActive: true,
              user: { isActive: true },
              company: { isActive: true, administrativeStatus: 'ACTIVE' },
            },
          });
          if (!owner || actor.role !== 'OWNER') throw new ForbiddenException();
          const member = await tx.membership.findFirst({
            where: {
              id,
              companyId: actor.companyId,
              user: { isSuperAdmin: false },
            },
          });
          if (!member) throw new NotFoundException('Vínculo não encontrado.');
          if (['OWNER', 'CLIENT'].includes(member.role))
            throw new ForbiddenException(
              'Este vínculo não aceita restrições de equipe.',
            );
          const restrictions = (values as string[])
            .slice()
            .sort((a, b) => a.localeCompare(b));
          await tx.membership.update({
            where: { id },
            data: { restrictedCapabilities: restrictions },
          });
          await tx.administrativeAudit.create({
            data: {
              actorId: actor.userId,
              companyId: actor.companyId,
              entityType: 'MEMBERSHIP',
              entityId: id,
              action: 'TEAM_RESTRICTIONS_CHANGED',
              detail: {
                before: member.restrictedCapabilities,
                after: restrictions,
                reasonCode: reason,
              },
            },
          });
          return { id, restrictedCapabilities: restrictions };
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }
}
