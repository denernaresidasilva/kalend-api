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
@Injectable()
export class TeamMembershipService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(EntitlementsService) private readonly rights: EntitlementsService,
  ) {}
  private async target(
    tx: Prisma.TransactionClient,
    actor: Operator,
    id: string,
  ) {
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
    const member = await tx.membership.findFirst({
      where: { id, companyId: actor.companyId, user: { isSuperAdmin: false } },
      include: {
        user: { select: { isActive: true } },
        professionalProfile: { select: { id: true } },
      },
    });
    if (!member) throw new NotFoundException();
    if (['OWNER', 'CLIENT'].includes(member.role))
      throw new ForbiddenException(
        'Este vínculo não pode ser alterado pela gestão de equipe.',
      );
    return member;
  }
  private async work(
    tx: Prisma.TransactionClient,
    companyId: string,
    professionalId: string | undefined,
  ) {
    if (!professionalId) return { scheduledItems: 0, openSaleLines: 0 };
    const now = new Date();
    const scheduledItems = await tx.bookingRequestItem.count({
      where: {
        companyId,
        professionalId,
        endsAt: { gt: now },
        request: {
          OR: [
            { status: 'CONFIRMED' },
            { status: 'REQUESTED', holdExpiresAt: { gt: now } },
          ],
        },
      },
    });
    const openSaleLines = await tx.posSaleLine.count({
      where: {
        companyId,
        professionalId,
        voidedAt: null,
        completedAt: null,
        sale: { status: { in: ['OPEN', 'IN_PROGRESS', 'AWAITING_PAYMENT'] } },
      },
    });
    return { scheduledItems, openSaleLines };
  }
  async preview(actor: Operator, id: string, input: unknown = {}) {
    uuid(id);
    object(input, []);
    const member = await this.target(this.db, actor, id);
    return {
      id: member.id,
      isActive: member.isActive,
      ...(await this.work(
        this.db,
        actor.companyId,
        member.professionalProfile?.id,
      )),
    };
  }
  async state(actor: Operator, id: string, input: unknown) {
    uuid(id);
    const b = object(input, [
        'active',
        'expectedActive',
        'reasonCode',
        'acknowledgeOpenWork',
      ]),
      reason = string(b.reasonCode, 'reasonCode', 40);
    if (
      typeof b.active !== 'boolean' ||
      typeof b.expectedActive !== 'boolean' ||
      (b.acknowledgeOpenWork !== undefined &&
        typeof b.acknowledgeOpenWork !== 'boolean') ||
      ![
        'STAFF_DEPARTURE',
        'STAFF_RETURN',
        'SECURITY_INCIDENT',
        'CORRECTION',
      ].includes(reason)
    )
      throw new BadRequestException('Estado ou motivo inválido.');
    const active = b.active,
      expectedActive = b.expectedActive;
    return withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${actor.companyId + ':operations'},0))::text`;
          const member = await this.target(tx, actor, id);
          await this.rights.current(actor.companyId, tx);
          if (member.isActive === active) return { id, isActive: active };
          if (member.isActive !== expectedActive)
            throw new ConflictException(
              'O estado do vínculo mudou. Atualize antes de continuar.',
            );
          const pending = await this.work(
            tx,
            actor.companyId,
            member.professionalProfile?.id,
          );
          if (
            !active &&
            (pending.scheduledItems || pending.openSaleLines) &&
            b.acknowledgeOpenWork !== true
          )
            throw new ConflictException(
              'Existem compromissos ou atendimentos abertos. Confirme que o proprietário fará o acompanhamento.',
            );
          if (active) {
            if (!member.user.isActive)
              throw new ForbiddenException('A conta global está desativada.');
            if (member.role === 'PROFESSIONAL')
              await this.rights.assertMembershipLimit(
                tx,
                actor.companyId,
                'PROFESSIONAL',
              );
          }
          await tx.membership.update({
            where: { id },
            data: { isActive: active },
          });
          if (!active) {
            const now = new Date();
            await tx.authSession.updateMany({
              where: {
                userId: member.userId,
                selectedCompanyId: actor.companyId,
                revokedAt: null,
              },
              data: { revokedAt: now },
            });
            await tx.globalPushAuthorization.updateMany({
              where: {
                userId: member.userId,
                companyId: actor.companyId,
                active: true,
              },
              data: { active: false, revokedAt: now },
            });
          }
          await tx.administrativeAudit.create({
            data: {
              actorId: actor.userId,
              companyId: actor.companyId,
              entityType: 'MEMBERSHIP',
              entityId: id,
              action: 'TEAM_MEMBERSHIP_STATE_CHANGED',
              detail: {
                before: member.isActive,
                after: active,
                reasonCode: reason,
                openWork: pending,
                acknowledged: b.acknowledgeOpenWork === true,
              },
            },
          });
          return { id, isActive: active };
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }
}
