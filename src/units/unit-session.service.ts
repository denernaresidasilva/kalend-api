import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthIdentity } from '../auth/auth.types.js';
import { credentialHash } from '../auth/auth.tokens.js';
import { object, uuid } from '../common/validation.js';
import { withBillingConflictRetry } from '../billing/transaction-conflict.js';
@Injectable()
export class UnitSessionService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}
  private async current(tx: Prisma.TransactionClient, identity: AuthIdentity) {
    const session = await tx.authSession.findFirst({
      where: {
        id: identity.session.id,
        userId: identity.user.id,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        refreshExpiresAt: { gt: new Date() },
        user: { isActive: true },
      },
      include: { user: { select: { passwordHash: true } } },
    });
    if (
      !session ||
      session.credentialHash !== credentialHash(session.user.passwordHash)
    )
      throw new UnauthorizedException('Sessão inválida.');
    const companyId = session.selectedCompanyId;
    if (!companyId || companyId !== identity.session.selectedCompanyId)
      throw new ForbiddenException({
        code: 'TENANT_ACCESS_REQUIRED',
        message: 'Selecione uma empresa autorizada.',
      });
    const member = await tx.membership.findFirst({
      where: {
        companyId,
        userId: identity.user.id,
        isActive: true,
        company: { administrativeStatus: 'ACTIVE' },
      },
    });
    if (!member)
      throw new ForbiddenException({
        code: 'TENANT_ACCESS_REQUIRED',
        message: 'Vínculo não autorizado.',
      });
    return { session, member, companyId };
  }
  private available(
    tx: Prisma.TransactionClient,
    member: {
      id: string;
      companyId: string;
      role: string;
      unitAccessMode: string;
    },
  ) {
    return tx.businessUnit.findMany({
      where: {
        companyId: member.companyId,
        archivedAt: null,
        activatedAt: { not: null },
        ...(member.role === 'CLIENT'
          ? { isDefault: true }
          : member.role === 'OWNER' || member.unitAccessMode === 'ALL'
            ? {}
            : {
                authorizedMemberships: {
                  some: {
                    membershipId: member.id,
                    companyId: member.companyId,
                  },
                },
              }),
      },
      select: {
        id: true,
        name: true,
        slug: true,
        isDefault: true,
        active: true,
      },
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }, { id: 'asc' }],
      take: 100,
    });
  }
  async context(identity: AuthIdentity, input: unknown = {}) {
    object(input, []);
    return this.db.$transaction(async (tx) => {
      const { session, member, companyId } = await this.current(tx, identity),
        availableUnits = await this.available(tx, member),
        selectedUnit =
          availableUnits.find((u) =>
            session.selectedUnitId
              ? u.id === session.selectedUnitId
              : u.isDefault,
          ) ?? null;
      return { companyId, selectedUnit, availableUnits };
    });
  }
  async select(identity: AuthIdentity, input: unknown) {
    const b = object(input, ['companyId', 'unitId']),
      companyId = uuid(b.companyId),
      unitId = uuid(b.unitId);
    return withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM "AuthSession" WHERE id=${identity.session.id}::uuid AND "userId"=${identity.user.id}::uuid FOR UPDATE`;
          const current = await this.current(tx, identity);
          if (current.companyId !== companyId)
            throw new ForbiddenException({
              code: 'TENANT_ACCESS_REQUIRED',
              message: 'A empresa selecionada mudou.',
            });
          const availableUnits = await this.available(tx, current.member),
            selectedUnit = availableUnits.find((u) => u.id === unitId);
          if (!selectedUnit)
            throw new NotFoundException('Unidade não autorizada.');
          const selectedUnitId = selectedUnit.isDefault
            ? null
            : selectedUnit.id;
          if (current.session.selectedUnitId !== selectedUnitId) {
            await tx.authSession.update({
              where: { id: current.session.id },
              data: { selectedUnitId },
            });
            await tx.securityEvent.create({
              data: {
                userId: identity.user.id,
                actorId: identity.user.id,
                event: 'UNIT_SELECTED',
                detail: { companyId, unitId: selectedUnit.id },
              },
            });
          }
          return { companyId, selectedUnit, availableUnits };
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }
}
