import { hasControlCharacters } from '../common/control-text.js';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { object, string } from '../common/validation.js';
import type { EntitlementsService } from '../billing/entitlements.service.js';
export const CAMPAIGN_FEATURE = 'advanced_campaigns';
export function tag(value: unknown, field: string) {
  const result = string(value, field, 100);
  if (hasControlCharacters(result))
    throw new BadRequestException('UTM inválida.');
  return result;
}
export function parseAttribution(value: unknown) {
  if (value === undefined) return null;
  const d = object(value, [
    'consent',
    'code',
    'utmSource',
    'utmMedium',
    'utmCampaign',
    'utmContent',
    'utmTerm',
  ]);
  if (typeof d.consent !== 'boolean')
    throw new BadRequestException('Consentimento de atribuição inválido.');
  if (!d.consent) return null;
  const code = string(d.code, 'code', 32);
  if (!/^[a-f0-9]{32}$/.test(code))
    throw new BadRequestException('Código de campanha inválido.');
  return {
    code,
    utmSource: d.utmSource === undefined ? null : tag(d.utmSource, 'utmSource'),
    utmMedium: d.utmMedium === undefined ? null : tag(d.utmMedium, 'utmMedium'),
    utmCampaign:
      d.utmCampaign === undefined ? null : tag(d.utmCampaign, 'utmCampaign'),
    utmContent:
      d.utmContent === undefined ? null : tag(d.utmContent, 'utmContent'),
    utmTerm: d.utmTerm === undefined ? null : tag(d.utmTerm, 'utmTerm'),
  };
}
export async function recordAttribution(
  tx: Prisma.TransactionClient,
  entitlements: EntitlementsService,
  companyId: string,
  requestId: string,
  attribution: ReturnType<typeof parseAttribution>,
) {
  if (!attribution) return;
  try {
    await entitlements.assertFeature(companyId, CAMPAIGN_FEATURE, tx);
  } catch (e) {
    if (e instanceof ForbiddenException) return;
    throw e;
  }
  const campaign = await tx.campaign.findFirst({
    where: { companyId, code: attribution.code, active: true },
  });
  if (!campaign) return;
  await tx.bookingAttribution.create({
    data: {
      requestId,
      companyId,
      campaignId: campaign.id,
      utmSource: attribution.utmSource ?? campaign.utmSource,
      utmMedium: attribution.utmMedium ?? campaign.utmMedium,
      utmCampaign: attribution.utmCampaign ?? campaign.utmCampaign,
      utmContent: attribution.utmContent,
      utmTerm: attribution.utmTerm,
      consentVersion: '2026-11-07',
    },
  });
}
