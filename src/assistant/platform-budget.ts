import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';

export const OPENAI_PRICING = Object.freeze({
  model: 'gpt-5.4-mini-2026-03-17',
  version: '2026-12-13',
  inputMicroUsd: 0.75,
  cachedMicroUsd: 0.075,
  outputMicroUsd: 4.5,
  transcriptionModel: 'whisper-1',
  transcriptionUsdMinute: 0.006,
});

export function startOfUtcMonth() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export async function platformBudgetLock(
  tx: Prisma.TransactionClient,
  mode: 'READ' | 'WRITE' = 'WRITE',
) {
  if (mode === 'READ')
    await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('kalend-assistant-platform', 0))::text`;
  else
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('kalend-assistant-platform', 0))::text`;
}

export async function platformAccount(
  tx: Prisma.TransactionClient,
  companyId: string,
) {
  const [platform, account] = await Promise.all([
    tx.aiPlatformSettings.findUnique({ where: { key: 'GLOBAL' } }),
    tx.aiCompanyBudget.findUnique({ where: { companyId } }),
  ]);
  if (!platform?.enabled || !account)
    throw new ServiceUnavailableException('AI_PLATFORM_CONFIGURATION_REQUIRED');
  if (account.blocked) throw new ForbiddenException('AI_COMPANY_BLOCKED');
  return { platform, account };
}

export async function reservePlatformBudget(
  tx: Prisma.TransactionClient,
  scope: { companyId: string; planId: string },
  requested: { cents: number; tokens: number },
) {
  await platformBudgetLock(tx);
  const { platform, account } = await platformAccount(tx, scope.companyId);
  const window = {
    createdAt: { gte: startOfUtcMonth() },
    provider: { startsWith: 'OPENAI:' },
  } as const;
  const [global, company, plan] = await Promise.all([
    tx.aiToolAudit.aggregate({ where: window, _sum: { reservedCents: true } }),
    tx.aiToolAudit.aggregate({
      where: { ...window, companyId: scope.companyId },
      _sum: { reservedCents: true, reservedTokens: true },
    }),
    tx.aiPlanQuota.findUnique({ where: { planId: scope.planId } }),
  ]);
  if (
    (global._sum.reservedCents ?? 0) + requested.cents >
      platform.maxCostCents ||
    (company._sum.reservedCents ?? 0) + requested.cents >
      account.maxCostCents ||
    (company._sum.reservedTokens ?? 0) + requested.tokens >
      (plan?.maxTokens ?? platform.companyDefaultTokens)
  )
    throw new ForbiddenException('AI_PLATFORM_LIMIT_REACHED');
}
