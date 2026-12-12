import { ConflictException } from '@nestjs/common';
import { localMinuteToUtc } from '../bookings/booking-domain.js';
import type { Prisma } from '@prisma/client';
import type { Operator } from './operations.service.js';
import { entitledWhere } from '../billing/commercial-policy.js';
import { netReceived, proportionFloor } from './pos-domain.js';
export function addCycleMonths(start: Date, months: number, timezone = 'UTC') {
  const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(start),
    part = (key: string) => Number(parts.find((p) => p.type === key)!.value);
  const target = new Date(
    Date.UTC(part('year'), part('month') - 1 + months, 1),
  );
  const max = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(part('day'), max));
  const date = target.toISOString().slice(0, 10),
    minute = part('hour') * 60 + part('minute');
  return new Date(
    localMinuteToUtc(date, minute, timezone).getTime() +
      start.getUTCSeconds() * 1000 +
      start.getUTCMilliseconds(),
  );
}

export async function prepareClientCycle(
  tx: Prisma.TransactionClient,
  actor: Operator,
  definition: { id: string; cycleMonths: number | null },
  customerId: string,
) {
  let subscription = await tx.posClientSubscription.findUnique({
    where: {
      companyId_customerId_definitionId: {
        companyId: actor.companyId,
        customerId,
        definitionId: definition.id,
      },
    },
  });
  const now = new Date();
  if (!subscription)
    subscription = await tx.posClientSubscription.create({
      data: {
        companyId: actor.companyId,
        customerId,
        definitionId: definition.id,
        nextRenewalAt: now,
      },
    });
  const startsAt =
      subscription.nextRenewalAt > now ? subscription.nextRenewalAt : now,
    endsAt = addCycleMonths(
      startsAt,
      definition.cycleMonths ?? 1,
      (
        await tx.company.findUniqueOrThrow({
          where: { id: actor.companyId },
          select: { timezone: true },
        })
      ).timezone,
    ),
    ordinal = subscription.fundedCycles + 1;
  return { subscription, startsAt, endsAt, ordinal };
}
export async function fundClientCycle(
  tx: Prisma.TransactionClient,
  actor: Operator,
  prepared: Awaited<ReturnType<typeof prepareClientCycle>>,
  walletId: string,
  external = false,
) {
  const { subscription, startsAt, endsAt, ordinal } = prepared;
  if (
    subscription.companyId !== actor.companyId ||
    (!external && subscription.renewalMode !== 'MANUAL_PDV')
  )
    throw new ConflictException('Ciclo reservado para renovação automática.');
  const cycle = await tx.posClientSubscriptionCycle.upsert({
    where: {
      subscriptionId_ordinal: { subscriptionId: subscription.id, ordinal },
    },
    create: {
      companyId: actor.companyId,
      subscriptionId: subscription.id,
      ordinal,
      startsAt,
      endsAt,
      status: 'PAID',
      sourceWalletId: walletId,
      paidAt: new Date(),
    },
    update: {
      startsAt,
      endsAt,
      status: 'PAID',
      sourceWalletId: walletId,
      paidAt: new Date(),
    },
  });
  if (!external) {
    const wallet = await tx.posPackageWallet.findFirstOrThrow({
      where: {
        id: walletId,
        companyId: actor.companyId,
        customerId: subscription.customerId,
        definitionId: subscription.definitionId,
      },
    });
    await tx.clientCyclePayment.create({
      data: {
        companyId: actor.companyId,
        cycleId: cycle.id,
        channel: 'PDV',
        reference: wallet.sourceLineId!,
        amountCents: wallet.originalCents,
        status: 'APPROVED',
        paidAt: cycle.paidAt,
      },
    });
  }
  const keepSuspended =
    subscription.status === 'SUSPENDED' &&
    subscription.suspensionReason === 'MANUAL';
  await tx.posClientSubscription.update({
    where: { id: subscription.id },
    data: {
      status: keepSuspended ? 'SUSPENDED' : 'ACTIVE',
      suspensionReason: keepSuspended ? 'MANUAL' : null,
      cancelledAt: null,
      nextRenewalAt: endsAt,
      fundedCycles: ordinal,
    },
  });
  await tx.posClientSubscriptionEvent.create({
    data: {
      companyId: actor.companyId,
      subscriptionId: subscription.id,
      sourceKey: 'FUND:' + walletId,
      type: external ? 'CARD_RENEWAL_PAID' : 'MANUAL_RENEWAL_PAID',
      actorId: actor.userId,
      reason: external
        ? 'Pagamento confirmado pelo gateway.'
        : 'Ciclo liberado por comanda paga e finalizada. Sem cobrança externa automática.',
    },
  });
  return cycle;
}
export async function clientBenefits(
  tx: Prisma.TransactionClient,
  companyId: string,
  customerId: string | null,
  at = new Date(),
) {
  const none = {
    discountBps: 0,
    discountSubscriptionId: null as string | null,
    bonusPoints: 0,
    bonusCycleId: null as string | null,
  };
  if (!customerId) return none;
  const cycles = await tx.posClientSubscriptionCycle.findMany({
    where: {
      companyId,
      status: 'PAID',
      startsAt: { lte: at },
      endsAt: { gt: at },
      subscription: { customerId, status: { in: ['ACTIVE', 'CANCELLED'] } },
      sourceWallet: {
        status: 'ACTIVE',
        OR: [
          { sourceSale: { status: 'PAID' } },
          { payment: { status: 'APPROVED' } },
        ],
      },
    },
    include: { subscription: { include: { definition: true } } },
    take: 500,
  });
  if (
    !cycles.length ||
    !(await tx.subscription.findFirst({
      where: {
        ...entitledWhere(companyId),
        plan: { features: { some: { code: 'packages', enabled: true } } },
      },
      select: { id: true },
    }))
  )
    return none;
  for (const c of cycles) {
    if (c.subscription.definition.discountBps > none.discountBps) {
      none.discountBps = c.subscription.definition.discountBps;
      none.discountSubscriptionId = c.subscriptionId;
    }
    if (c.subscription.definition.loyaltyBonusPoints > none.bonusPoints) {
      none.bonusPoints = c.subscription.definition.loyaltyBonusPoints;
      none.bonusCycleId = c.id;
    }
  }
  return none;
}
export async function subscriptionBonusRatio(
  tx: Prisma.TransactionClient,
  companyId: string,
  cycleId: string,
  points: number,
) {
  const cycle = await tx.posClientSubscriptionCycle.findFirst({
    where: { id: cycleId, companyId },
    include: {
      sourceWallet: {
        include: {
          payment: true,
          sourceSale: { include: { payments: true, refunds: true } },
        },
      },
    },
  });
  const source = cycle?.sourceWallet?.sourceSale;
  const card = cycle?.sourceWallet?.payment;
  if (card)
    return proportionFloor(
      points,
      card.amountCents - card.refundedCents,
      card.amountCents,
    );
  if (!source || !source.totalCents) return 0;
  return proportionFloor(
    points,
    Math.max(
      0,
      Math.min(source.totalCents, netReceived(source.payments, source.refunds)),
    ),
    source.totalCents,
  );
}

// New or abandoned checkouts have no paid membership to renew.
export async function requireClubRenewal(
  tx: Prisma.TransactionClient,
  companyId: string,
  customerId: string,
  accepted: unknown,
) {
  const due = await tx.posClientSubscription.findMany({
    where: {
      companyId,
      customerId,
      fundedCycles: { gt: 0 },
      status: { not: 'CANCELLED' },
      nextRenewalAt: { lte: new Date() },
      definition: { kind: 'CLUB', cycleMonths: 1 },
    },
    select: { id: true },
  });
  if (!due.length) return [];
  if (accepted !== true)
    throw new ConflictException(
      'Mensalidade vencida. Renove o clube ou confirme o compromisso de renovação no balcão antes do atendimento.',
    );
  return due.map((s) => s.id);
}


export async function assertBookingClubSettlement(
  tx: Prisma.TransactionClient,
  booking: { companyId: string; customerId: string; renewalRequired: boolean; renewalSubscriptionIds: string[] },
) {
  if (!booking.renewalRequired) return;
  const now = new Date();
  const paid = await tx.posClientSubscription.count({
    where: {
      companyId: booking.companyId,
      customerId: booking.customerId,
      id: { in: booking.renewalSubscriptionIds },
      cycles: { some: {
        status: 'PAID', startsAt: { lte: now }, endsAt: { gt: now },
        sourceWallet: { status: 'ACTIVE' },
      } },
    },
  });
  if (!paid || paid !== booking.renewalSubscriptionIds.length)
    throw new ConflictException('Renove o clube no balcão em uma comanda separada antes do atendimento.');
}
