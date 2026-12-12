import { ConflictException } from '@nestjs/common';
import type { Plan, PlanFeature, Prisma } from '@prisma/client';

type PlanLimits = Pick<Plan, 'maxProfessionals' | 'maxClients' | 'maxUnits'> & {
  features: Pick<PlanFeature, 'code' | 'enabled'>[];
};

/** Evaluate a target plan before creating its first payment intent. */
export async function assertCheckoutCapacity(
  tx: Pick<Prisma.TransactionClient, 'membership' | 'businessUnit'>,
  companyId: string,
  plan: PlanLimits,
) {
  const multiUnits = plan.features.some(
    ({ code, enabled }) => code === 'multi_units' && enabled,
  );
  const unitLimit = multiUnits
    ? plan.maxUnits
    : Math.min(plan.maxUnits ?? 1, 1);
  const [professionals, clients, units] = await Promise.all([
    plan.maxProfessionals === null
      ? 0
      : tx.membership.count({
          where: { companyId, role: 'PROFESSIONAL', isActive: true },
        }),
    plan.maxClients === null
      ? 0
      : tx.membership.count({
          where: { companyId, role: 'CLIENT', isActive: true },
        }),
    unitLimit === null
      ? 0
      : tx.businessUnit.count({
          where: { companyId, active: true, archivedAt: null },
        }),
  ]);
  const limits = [
    {
      feature: 'professionals',
      current: professionals,
      limit: plan.maxProfessionals,
    },
    { feature: 'clients', current: clients, limit: plan.maxClients },
    { feature: 'units', current: units, limit: unitLimit },
  ];
  const exceeded = limits.filter(
    ({ current, limit }) => limit !== null && current > limit,
  );
  if (exceeded.length)
    throw new ConflictException({
      code: 'CHECKOUT_PLAN_CAPACITY_EXCEEDED',
      message:
        'O plano escolhido não comporta todos os profissionais, clientes ou unidades ativos.',
      limits: exceeded,
    });
}
