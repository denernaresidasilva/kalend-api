import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

export async function canonicalBookingCustomer(
  tx: Prisma.TransactionClient,
  companyId: string,
  customerId: string,
) {
  const merge = await tx.customerProfileMerge.findUnique({
    where: { companyId_secondaryId: { companyId, secondaryId: customerId } },
    select: { primaryId: true },
  });
  return merge?.primaryId ?? customerId;
}

export function bookingCustomerGroup(companyId: string, canonicalId: string): Prisma.BookingRequestWhereInput[] {
  return [
    { customerId: canonicalId },
    { customer: { mergedInto: { companyId, primaryId: canonicalId } } },
  ];
}

// A group affects availability only. Callers keep using the original profile
// for permissions, benefits, contacts and persisted booking ownership.
export async function assertBookingIntervalFree(
  tx: Prisma.TransactionClient,
  companyId: string,
  canonicalId: string,
  item: { professionalId: string; startsAt: Date; endsAt: Date },
  excludingRequestId?: string,
) {
  const conflict = await tx.bookingRequestItem.findFirst({
    where: {
      companyId,
      ...(excludingRequestId && { requestId: { not: excludingRequestId } }),
      startsAt: { lt: item.endsAt },
      endsAt: { gt: item.startsAt },
      request: {
        OR: [
          { status: 'CONFIRMED' },
          { status: 'REQUESTED', holdExpiresAt: { gt: new Date() } },
        ],
      },
      OR: [
        { professionalId: item.professionalId },
        { request: { OR: bookingCustomerGroup(companyId, canonicalId) } },
      ],
    },
    select: { id: true },
  });
  if (conflict) throw new ConflictException('Este horário acabou de ficar indisponível. Escolha outro.');
}
