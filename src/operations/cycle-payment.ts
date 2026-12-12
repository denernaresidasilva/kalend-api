import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Operator } from './operations.service.js';
import { fundClientCycle } from './client-subscription-domain.js';
import { packageAllocation, suspendWallets } from './package-domain.js';

export type Settlement = {
  reference: string;
  refundedCents?: number;
  amountCents: number;
  currency: string;
  status:
    | 'PENDING'
    | 'PROCESSING'
    | 'APPROVED'
    | 'DECLINED'
    | 'CANCELLED'
    | 'REFUNDED'
    | 'REFUND_REVIEW';
};
export function mayTransition(from: string, to: Settlement['status']) {
  if (from === to || from === 'REFUNDED' || from === 'CANCELLED') return false;
  if (from === 'REFUND_REVIEW') return to === 'REFUNDED';
  if (from === 'APPROVED') return to === 'REFUNDED' || to === 'REFUND_REVIEW';
  if (from === 'DECLINED')
    return to === 'APPROVED' || to === 'CANCELLED' || to === 'REFUNDED' || to === 'REFUND_REVIEW';
  return !(from === 'PROCESSING' && to === 'PENDING');
}
// Internal only. The caller supplies the gateway read-back, never an HTTP body.
export async function recordSettlement(
  tx: Prisma.TransactionClient,
  actor: Operator,
  cycleId: string,
  e: Settlement,
) {
  const { companyId } = actor;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${companyId + ':operations'},0))::text`;
  const cycle = await tx.posClientSubscriptionCycle.findFirstOrThrow({
    where: { companyId, id: cycleId },
    include: {
      subscription: {
        include: {
          definition: {
            include: {
              product: true,
              services: {
                include: { professionals: true },
                orderBy: { id: 'asc' },
              },
            },
          },
        },
      },
    },
  });
  const { subscription: sub } = cycle,
    { definition } = sub;
  const channel = 'MERCADO_PAGO',
    reference = e.reference;
  const previous = await tx.clientCyclePayment.findUnique({
    where: { channel_reference: { channel, reference } },
  });
  if (
    !reference ||
    e.currency !== 'BRL' ||
    e.amountCents <= 0 ||
    e.amountCents !==
      (previous?.amountCents ?? definition.product.priceCents) ||
    (previous &&
      (previous.companyId !== companyId || previous.cycleId !== cycleId))
  )
    throw new ConflictException('Pagamento incompatível com o ciclo.');
  const refundedCents =
    e.status === 'REFUNDED' ? e.amountCents : (e.refundedCents ?? 0);
  if (
    !Number.isInteger(refundedCents) ||
    refundedCents < 0 ||
    refundedCents > e.amountCents ||
    (e.status === 'REFUND_REVIEW' &&
      (!refundedCents || refundedCents === e.amountCents))
  )
    throw new ConflictException('Estorno divergente.');
  const increased =
    previous?.status === 'REFUND_REVIEW' &&
    e.status === 'REFUND_REVIEW' &&
    refundedCents > previous.refundedCents;
  if (previous && !increased && !mayTransition(previous.status, e.status))
    return previous;
  const refund = e.status === 'REFUNDED' || e.status === 'REFUND_REVIEW';
  // A verified reversal may arrive before the approval webhook. Record it
  // without a local settlement or wallet so a delayed approval cannot fund it.
  if (
    !refund &&
    (cycle.status !== 'DUE' ||
      sub.status === 'CANCELLED' ||
      cycle.ordinal !== sub.fundedCycles + 1 ||
      definition.kind !== 'CLUB' ||
      definition.cycleMonths !== 1)
  )
    throw new ConflictException('Ciclo indisponível.');
  const data = {
    status: e.status,
    refundedCents,
    paidAt: previous?.paidAt ?? (e.status === 'APPROVED' ? new Date() : null),
  };
  const payment = previous
    ? await tx.clientCyclePayment.update({ where: { id: previous.id }, data })
    : await tx.clientCyclePayment.create({
        data: {
          companyId,
          cycleId,
          channel,
          reference,
          amountCents: e.amountCents,
          ...data,
        },
      });
  await tx.posClientSubscriptionEvent.create({
    data: {
      companyId,
      subscriptionId: sub.id,
      actorId: actor.userId,
      sourceKey: 'PAYMENT:' + payment.id + ':' + e.status + ':' + refundedCents,
      type: 'PAYMENT_' + e.status,
      reason:
        'Mercado Pago · ' +
        e.status +
        (refund ? ' · estorno acumulado em centavos ' + refundedCents : ''),
    },
  });
  if (refund && previous?.paidAt) {
    const wallet = await tx.posPackageWallet.findFirstOrThrow({
      where: { companyId, paymentId: payment.id, id: cycle.sourceWalletId! },
    });
    await suspendWallets(tx, actor, [wallet], payment.id + ':' + refundedCents);
  }
  if (e.status !== 'APPROVED') return payment;
  const { units, values } = packageAllocation(definition, e.amountCents);
  const wallet = await tx.posPackageWallet.create({
    data: {
      companyId,
      customerId: sub.customerId,
      definitionId: sub.definitionId,
      paymentId: payment.id,
      originalCents: e.amountCents,
      validFrom: cycle.startsAt,
      expiresAt: cycle.endsAt,
    },
  });
  await fundClientCycle(
    tx,
    actor,
    {
      subscription: sub,
      ordinal: cycle.ordinal,
      startsAt: cycle.startsAt,
      endsAt: cycle.endsAt,
    },
    wallet.id,
    true,
  );
  if (units.length)
    await tx.posPackageSession.createMany({
      data: units.map((u, i) => ({
        companyId,
        walletId: wallet.id,
        serviceId: u.serviceId,
        ordinal: i + 1,
        valueCents: values[i],
        eligibleProfessionalIds: u.eligibleProfessionalIds,
      })),
    });
  await tx.posPackageMovement.create({
    data: {
      companyId,
      walletId: wallet.id,
      type: 'GRANT',
      sourceKey: 'CARD:' + cycle.id,
      units: units.length,
      actorId: actor.userId,
      reason: 'Ciclo pago pelo Mercado Pago.',
    },
  });
  return payment;
}
