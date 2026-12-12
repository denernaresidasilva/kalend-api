import { ConflictException } from '@nestjs/common';
import type { Plan, PlanFeature, Prisma } from '@prisma/client';

type EffectivePlan = Plan & { features: PlanFeature[] };

export function proratedCents(
  amount: number,
  startsAt: Date,
  endsAt: Date,
  now: Date,
) {
  const duration = BigInt(endsAt.getTime() - startsAt.getTime());
  const remaining = BigInt(endsAt.getTime() - now.getTime());
  if (
    duration <= 0n ||
    remaining <= 0n ||
    remaining > duration ||
    !Number.isSafeInteger(amount) ||
    amount < 0
  )
    throw new ConflictException('SAAS_PAID_PERIOD_REQUIRED');
  return Number((BigInt(amount) * remaining + duration - 1n) / duration);
}

export function preservesPlanBenefits(
  current: EffectivePlan,
  target: EffectivePlan,
) {
  const quotas = [
    'maxProfessionals',
    'maxClients',
    'maxUnits',
    'maxMessages',
  ] as const;
  return (
    quotas.every(
      (key) =>
        target[key] === null ||
        (current[key] !== null && target[key] >= current[key]),
    ) &&
    current.features.every(
      (feature) =>
        !feature.enabled ||
        target.features.some(
          (next) => next.code === feature.code && next.enabled,
        ),
    )
  );
}

export async function effectiveSaasPlan(
  tx: Prisma.TransactionClient,
  subscription: { id: string; companyId: string; plan: EffectivePlan },
  now: Date,
): Promise<EffectivePlan> {
  const orders = await tx.saasAmendment.findMany({
    where: {
      companyId: subscription.companyId,
      subscriptionId: subscription.id,
      kind: { in: ['ADDON', 'UPGRADE'] },
      startsAt: { lte: now },
      endsAt: { gt: now },
      activatedAt: { lte: now },
      payment: { status: 'APPROVED', paidAt: { not: null } },
    },
    include: { targetPlan: { include: { features: true } } },
    orderBy: { createdAt: 'desc' },
  });
  const parent =
    orders.find((order) => order.kind === 'UPGRADE')?.targetPlan ??
    subscription.plan;
  if (!orders.length) return parent;
  const plan = { ...parent, features: [...parent.features] };
  for (const key of [
    'maxProfessionals',
    'maxClients',
    'maxUnits',
    'maxMessages',
  ] as const) {
    const original = subscription.plan[key];
    const upgrade = plan[key];
    plan[key] =
      original === null || upgrade === null
        ? null
        : Math.max(original, upgrade);
  }
  for (const feature of subscription.plan.features.filter((f) => f.enabled)) {
    if (plan.features.some((f) => f.code === feature.code && f.enabled))
      continue;
    plan.features = plan.features.filter((f) => f.code !== feature.code);
    plan.features.push(feature);
  }
  const quota = {
    PROFESSIONALS: 'maxProfessionals',
    CLIENTS: 'maxClients',
    UNITS: 'maxUnits',
  } as const;
  if (
    orders.some((order) => order.resource === 'UNITS') &&
    !plan.features.some(
      (feature) => feature.code === 'multi_units' && feature.enabled,
    )
  )
    plan.maxUnits = Math.min(plan.maxUnits ?? 1, 1);
  for (const order of orders) {
    if (order.kind !== 'ADDON' || !order.resource) continue;
    if (order.resource !== 'FEATURE') {
      const key = quota[order.resource];
      if (plan[key] !== null) plan[key] += order.quantity;
    }
    const code = order.resource === 'UNITS' ? 'multi_units' : order.featureCode;
    if (
      code &&
      !plan.features.some((feature) => feature.code === code && feature.enabled)
    ) {
      plan.features = plan.features.filter((feature) => feature.code !== code);
      plan.features.push({
        id: order.id,
        planId: plan.id,
        code,
        name: order.name,
        enabled: true,
        createdAt: order.createdAt,
        updatedAt: order.createdAt,
      });
    }
  }
  return plan;
}

export async function nextSaasQuota(
  tx: Prisma.TransactionClient,
  companyId: string,
  feature: 'professionals' | 'clients' | 'units' | 'messages',
  now = new Date(),
) {
  const next = await tx.saasAmendment.findFirst({
    where: {
      companyId,
      kind: 'NEXT_PLAN',
      startsAt: { gt: now },
      cancellationRequestedAt: null,
      payment: { status: { in: ['PENDING', 'APPROVED', 'FAILED', 'OVERDUE'] } },
    },
    include: { targetPlan: { include: { features: true } } },
    orderBy: { startsAt: 'asc' },
  });
  const plan = next?.targetPlan;
  if (!plan) return null;
  if (
    feature === 'units' &&
    !plan.features.some((f) => f.code === 'multi_units' && f.enabled)
  )
    return Math.min(plan.maxUnits ?? 1, 1);
  return plan[
    {
      professionals: 'maxProfessionals',
      clients: 'maxClients',
      units: 'maxUnits',
      messages: 'maxMessages',
    }[feature] as 'maxProfessionals' | 'maxClients' | 'maxUnits' | 'maxMessages'
  ];
}
