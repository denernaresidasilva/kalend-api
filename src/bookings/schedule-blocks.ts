import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

export function scheduleBlockWindow(companyId: string, unitId: string | null, startsAt: Date, endsAt: Date) {
  return {
    companyId,
    unitId,
    cancelledAt: null,
    startsAt: { lt: endsAt },
    endsAt: { gt: startsAt },
  };
}

export async function assertNoScheduleBlock(
  db: Pick<Prisma.TransactionClient, 'professionalScheduleBlock'>,
  companyId: string,
  unitId: string | null,
  item: { professionalId: string; startsAt: Date; endsAt: Date },
) {
  if (await db.professionalScheduleBlock.findFirst({
    where: {
      ...scheduleBlockWindow(companyId, unitId, item.startsAt, item.endsAt),
      professionalId: item.professionalId,
    },
    select: { id: true },
  })) {
    throw new ConflictException('O profissional possui um bloqueio de agenda nesse horário.');
  }
}
