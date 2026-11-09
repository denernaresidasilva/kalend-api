import { ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/** Company settings affect every branch, so a branch-limited administrator cannot mutate them. */
export async function assertCompanySettingsAccess(
  tx: Pick<Prisma.TransactionClient, 'membership'>,
  companyId: string,
  userId: string,
) {
  const member = await tx.membership.findFirst({
    where: {
      companyId, userId, isActive: true,
      role: { in: ['OWNER', 'ADMIN'] },
      user: { isActive: true },
      company: { isActive: true, administrativeStatus: 'ACTIVE' },
    },
    select: { role: true, unitAccessMode: true },
  });
  if (!member || (member.role !== 'OWNER' && member.unitAccessMode !== 'ALL'))
    throw new ForbiddenException({
      code: 'COMPANY_SETTINGS_ACCESS_REQUIRED',
      message: 'Configuração compartilhada exige gestão autorizada de todas as unidades.',
    });
}
