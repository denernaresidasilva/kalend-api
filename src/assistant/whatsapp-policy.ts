import { ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createHmac } from 'node:crypto';

export async function assistantPolicyLock(
  tx: Prisma.TransactionClient,
  companyId: string,
) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${companyId + ':ai-whatsapp-policy'}, 0))::text`;
}

export function contactKey(companyId: string, unitId: string, phone: string) {
  const key = process.env.GATEWAY_ENCRYPTION_KEY;
  if (!key || !/^[a-f0-9]{64}$/i.test(key))
    throw new ServiceUnavailableException('AI_CONTACT_KEY_REQUIRED');
  return createHmac('sha256', Buffer.from(key, 'hex'))
    .update(`ai-contact-v1:${companyId}:${unitId}:${phone}`)
    .digest('hex');
}

export function contactScope(companyId: string, unitId: string, key: string) {
  return `ai-contact-v1:${companyId}:${unitId}:${key}`;
}

export async function routedUnit(
  tx: Prisma.TransactionClient,
  companyId: string,
) {
  const assigned = await tx.aiWhatsAppRoute.findUnique({
    where: { companyId },
  });
  return tx.businessUnit.findFirst({
    where: {
      companyId,
      active: true,
      archivedAt: null,
      activatedAt: { not: null },
      ...(assigned ? { id: assigned.unitId } : { isDefault: true }),
      company: { isActive: true, administrativeStatus: 'ACTIVE' },
    },
    select: {
      id: true,
      isDefault: true,
      company: { select: { slug: true, name: true, timezone: true } },
      slug: true,
    },
  });
}

export async function currentAssistantSettings(
  tx: Prisma.TransactionClient,
  companyId: string,
  unitId: string | null,
) {
  const company = await tx.aiAssistantSettings.findUnique({
    where: { companyId },
  });
  if (!company || !unitId) return company;
  const unit = await tx.aiUnitAssistantSettings.findUnique({
    where: { unitId, companyId },
  });
  return unit ? { ...company, ...unit } : { ...company, enabled: false };
}
