import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
export type ResourceDb = Pick<
  Prisma.TransactionClient,
  | 'sharedResource'
  | 'serviceResourceLink'
  | 'bookingResourceReservation'
  | 'resourceBlock'
  | 'resourceUse'
>;
export const liveResourceBooking = () => ({
  OR: [
    { status: 'CONFIRMED' as const },
    { status: 'REQUESTED' as const, holdExpiresAt: { gt: new Date() } },
  ],
});
export async function resourceLock(
  tx: Prisma.TransactionClient,
  companyId: string,
) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${companyId + ':resources'},0))::text`;
}
export async function resourceIds(
  db: ResourceDb,
  companyId: string,
  serviceId: string,
  itemId?: string,
  unitId: string | null = null,
) {
  if (itemId) {
    const old = await db.bookingResourceReservation.findMany({
      where: { companyId, itemId, resource: { unitId } },
      select: { resourceId: true },
    });
    if (old.length) return old.map((r) => r.resourceId);
  }
  return (
    await db.serviceResourceLink.findMany({
      where: { companyId, serviceId, resource: { unitId } },
      select: { resourceId: true },
    })
  ).map((r) => r.resourceId);
}
export async function resourceCalendar(
  db: ResourceDb,
  companyId: string,
  ids: string[],
  start: Date,
  end: Date,
  excludeItems: string[] = [],
  unitId: string | null = null,
) {
  if (!ids.length)
    return {
      unavailable: false,
      intervals: [] as Array<{ startsAt: Date; endsAt: Date }>,
    };
  const resources = await db.sharedResource.count({
    where: { companyId, unitId, id: { in: ids }, active: true },
  });
  if (resources !== ids.length)
    return {
      unavailable: true,
      intervals: [] as Array<{ startsAt: Date; endsAt: Date }>,
    };
  const blocks = await db.resourceBlock.findMany({
    where: {
      companyId,
      resourceId: { in: ids },
      active: true,
      startsAt: { lt: end },
      endsAt: { gt: start },
    },
    select: { startsAt: true, endsAt: true },
  });
  const reservations = await db.bookingResourceReservation.findMany({
    where: {
      companyId,
      resourceId: { in: ids },
      itemId: { notIn: excludeItems },
      item: {
        startsAt: { lt: end },
        endsAt: { gt: start },
        request: liveResourceBooking(),
      },
    },
    select: { item: { select: { startsAt: true, endsAt: true } } },
  });
  const uses = await db.resourceUse.findMany({
    where: {
      companyId,
      resourceId: { in: ids },
      endedAt: null,
      startsAt: { lt: end },
    },
    select: { startsAt: true, expectedEndsAt: true },
  });
  const now = new Date(Date.now() + 1);
  return {
    unavailable: false,
    intervals: [
      ...blocks,
      ...reservations.map((r) => r.item),
      ...uses.map((u) => ({
        startsAt: u.startsAt,
        endsAt: u.expectedEndsAt > now ? u.expectedEndsAt : now,
      })),
    ].filter((i) => i.endsAt > start),
  };
}
export async function assertResources(
  db: ResourceDb,
  companyId: string,
  item: {
    serviceId: string;
    startsAt: Date;
    endsAt: Date;
    id?: string;
    unitId?: string | null;
  },
  excludeItems: string[] = [],
  unitId: string | null = item.unitId ?? null,
) {
  const ids = await resourceIds(db, companyId, item.serviceId, item.id, unitId),
    calendar = await resourceCalendar(
      db,
      companyId,
      ids,
      item.startsAt,
      item.endsAt,
      excludeItems,
      unitId,
    );
  if (
    calendar.unavailable ||
    calendar.intervals.some(
      (i) => item.startsAt < i.endsAt && item.endsAt > i.startsAt,
    )
  )
    throw new ConflictException(
      'Sala ou equipamento indisponível neste horário.',
    );
}
export async function reserveResources(
  tx: Prisma.TransactionClient,
  companyId: string,
  requestId: string,
) {
  const request = await tx.bookingRequest.findFirstOrThrow({
    where: { id: requestId, companyId },
    select: { unitId: true },
  });
  const items = await tx.bookingRequestItem.findMany({
    where: { companyId, requestId },
    select: {
      id: true,
      serviceId: true,
      resourceReservations: { select: { resourceId: true } },
    },
  });
  for (const item of items) {
    if (item.resourceReservations.length) continue;
    const ids = await resourceIds(
      tx,
      companyId,
      item.serviceId,
      undefined,
      request.unitId,
    );
    if (ids.length)
      await tx.bookingResourceReservation.createMany({
        data: ids.map((resourceId) => ({
          companyId,
          itemId: item.id,
          resourceId,
        })),
        skipDuplicates: true,
      });
  }
}

/** Physical exclusivity is independent of the estimated end or financial settlement. */
export async function startResourceUse(
  tx: Prisma.TransactionClient,
  companyId: string,
  lineId: string,
) {
  const line = await tx.posSaleLine.findFirstOrThrow({
    where: { id: lineId, companyId },
    include: {
      service: { select: { durationMinutes: true } },
      sale: { select: { unitId: true } },
    },
  });
  if (!line.service) return;
  const ids = await resourceIds(
    tx,
    companyId,
    line.serviceId!,
    line.bookingItemId ?? undefined,
    line.sale.unitId,
  );
  if (!ids.length) return;
  await resourceLock(tx, companyId);
  const startsAt = new Date(),
    expectedEndsAt = new Date(
      startsAt.getTime() + line.service.durationMinutes * line.quantity * 60000,
    ),
    calendar = await resourceCalendar(
      tx,
      companyId,
      ids,
      startsAt,
      expectedEndsAt,
      line.bookingItemId ? [line.bookingItemId] : [],
      line.sale.unitId,
    );
  if (
    calendar.unavailable ||
    calendar.intervals.some(
      (i) => startsAt < i.endsAt && expectedEndsAt > i.startsAt,
    ) ||
    (await tx.resourceUse.count({
      where: { companyId, resourceId: { in: ids }, endedAt: null },
    }))
  )
    throw new ConflictException(
      'Sala ou equipamento reservado ou ainda em uso por outro atendimento.',
    );
  await tx.resourceUse.createMany({
    data: ids.map((resourceId) => ({
      companyId,
      lineId,
      resourceId,
      startsAt,
      expectedEndsAt,
    })),
  });
}
export async function finishResourceUse(
  tx: Prisma.TransactionClient,
  companyId: string,
  lineIds: string[],
) {
  if (
    !(await tx.resourceUse.count({
      where: { companyId, lineId: { in: lineIds }, endedAt: null },
    }))
  )
    return;
  await resourceLock(tx, companyId);
  await tx.resourceUse.updateMany({
    where: { companyId, lineId: { in: lineIds }, endedAt: null },
    data: { endedAt: new Date() },
  });
}
