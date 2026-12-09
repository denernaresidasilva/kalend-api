import {assertCompanySettingsAccess} from '../units/company-settings-access.js';
import { assertUnitAccess } from '../units/unit-domain.js';
import { hasControlCharacters } from '../common/control-text.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import {
  OperationsService,
  type Operator,
} from '../operations/operations.service.js';
import { assertCapabilities } from '../auth/capabilities.js';
import { administrativeAudit } from '../common/administrative-audit.js';
import { reportPeriod } from '../common/report-period.js';
import { exactInteger } from '../common/exact-integer.js';
import { publicOrigin } from '../common/public-origin.js';
import { object, string, uuid } from '../common/validation.js';
import { CAMPAIGN_FEATURE, tag } from './attribution.js';
@Injectable()
export class CampaignsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(EntitlementsService)
    private readonly entitlements: EntitlementsService,
    @Inject(OperationsService) private readonly ops: OperationsService,
  ) {}
  private async reader(tx: Prisma.TransactionClient, actor: Operator) {
    if (!['OWNER', 'ADMIN', 'ACCOUNTANT'].includes(actor.role))
      throw new ForbiddenException();
    const member = await tx.membership.findFirst({
      where: {
        id: actor.membershipId,
        userId: actor.userId,
        companyId: actor.companyId,
        role: actor.role as never,
        isActive: true,
        user: { isActive: true },
        company: { isActive: true, administrativeStatus: 'ACTIVE' },
      },
    });
    if (!member) throw new ForbiddenException();
    assertCapabilities(member, ['reports']);
    await assertUnitAccess(tx, actor, member);
    await this.entitlements.current(actor.companyId, tx);
  }
  async create(actor: Operator, input: unknown) {
    const d = object(input, [
      'idempotencyKey',
      'name',
      'utmSource',
      'utmMedium',
      'utmCampaign',
    ]);
    const idempotencyKey = uuid(d.idempotencyKey),
      data = {
        name: string(d.name, 'name', 120),
        utmSource: tag(d.utmSource, 'utmSource'),
        utmMedium: tag(d.utmMedium, 'utmMedium'),
        utmCampaign: tag(d.utmCampaign, 'utmCampaign'),
      },
      requestHash = createHash('sha256')
        .update(JSON.stringify(data))
        .digest('hex');
    if (hasControlCharacters(data.name))
      throw new BadRequestException('Nome inválido.');
    return this.ops.change(
      { ...actor, requiredCapabilities: ['reports'] },
      ['OWNER', 'ADMIN'],
      async (tx) => {
        await assertCompanySettingsAccess(tx,actor.companyId,actor.userId);
        await this.entitlements.assertFeature(
          actor.companyId,
          CAMPAIGN_FEATURE,
          tx,
        );
        const old = await tx.campaign.findUnique({
          where: {
            companyId_idempotencyKey: {
              companyId: actor.companyId,
              idempotencyKey,
            },
          },
        });
        if (old) {
          if (old.requestHash !== requestHash)
            throw new ConflictException('Chave já usada para outra campanha.');
          return { id: old.id };
        }
        const row = await tx.campaign.create({
          data: {
            companyId: actor.companyId,
            idempotencyKey,
            requestHash,
            code: randomBytes(16).toString('hex'),
            ...data,
          },
        });
        await administrativeAudit(
          tx,
          actor.userId,
          'CAMPAIGN',
          row.id,
          'CAMPAIGN_CREATED',
          { active: true },
          actor.companyId,
        );
        return { id: row.id };
      },
    );
  }
  async state(actor: Operator, id: string, input: unknown) {
    uuid(id);
    const d = object(input, ['active']);
    if (typeof d.active !== 'boolean')
      throw new BadRequestException('Ativação inválida.');
    const active = d.active;
    return this.ops.change(
      { ...actor, requiredCapabilities: ['reports'] },
      ['OWNER', 'ADMIN'],
      async (tx) => {
        await assertCompanySettingsAccess(tx,actor.companyId,actor.userId);
        await this.entitlements.assertFeature(
          actor.companyId,
          CAMPAIGN_FEATURE,
          tx,
        );
        const current = await tx.campaign.findFirst({
          where: { id, companyId: actor.companyId },
        });
        if (!current) throw new NotFoundException('Campanha não encontrada.');
        if (current.active !== active) {
          await tx.campaign.update({ where: { id }, data: { active } });
          await administrativeAudit(
            tx,
            actor.userId,
            'CAMPAIGN',
            id,
            'CAMPAIGN_STATE_CHANGED',
            { before: current.active, after: active },
            actor.companyId,
          );
        }
        return { id, active };
      },
    );
  }
  async list(actor: Operator, input: unknown = {}) {
    const q = object(input, ['from', 'to', 'cursor']);
    const cursor = q.cursor === undefined ? undefined : uuid(q.cursor);
    for (const key of ['from', 'to'])
      if (q[key] !== undefined && typeof q[key] !== 'string')
        throw new BadRequestException('Período inválido.');
    return this.db.$transaction(
      async (tx) => {
        await this.reader(tx, actor);
        const range = await reportPeriod(tx, actor.companyId, {
          ...(q.from !== undefined ? { from: q.from as string } : {}),
          ...(q.to !== undefined ? { to: q.to as string } : {}),
        });
        const period = {
          from: range.from,
          to: range.to,
          timezone: range.company.timezone,
        };
        try {
          await this.entitlements.assertFeature(
            actor.companyId,
            CAMPAIGN_FEATURE,
            tx,
          );
        } catch (e) {
          if (
            e instanceof ForbiddenException &&
            (e.getResponse() as { code?: string }).code ===
              'PLAN_FEATURE_UNAVAILABLE'
          )
            return { entitled: false, period, campaigns: [], nextCursor: null };
          throw e;
        }
        if (
          cursor &&
          !(await tx.campaign.findFirst({
            where: { id: cursor, companyId: actor.companyId },
            select: { id: true },
          }))
        )
          throw new BadRequestException('Cursor inválido.');
        const found = await tx.campaign.findMany({
            where: {
              companyId: actor.companyId,
              ...(cursor ? { id: { gt: cursor } } : {}),
            },
            orderBy: { id: 'asc' },
            take: 51,
            select: {
              id: true,
              code: true,
              name: true,
              active: true,
              utmSource: true,
              utmMedium: true,
              utmCampaign: true,
            },
          }),
          rows = found.slice(0, 50);
        const company = await tx.company.findUniqueOrThrow({
          where: { id: actor.companyId },
          select: { slug: true },
        });
        if (!rows.length)
          return { entitled: true, period, campaigns: [], nextCursor: null };
        const ids = Prisma.join(rows.map((r) => Prisma.sql`${r.id}::uuid`));
        const counts = await tx.$queryRaw<
          Array<{
            campaignId: string;
            requests: string;
            confirmed: string;
            completed: string;
          }>
        >(Prisma.sql`
    SELECT a."campaignId",count(*) FILTER(WHERE r."createdAt">=${range.start} AND r."createdAt"<${range.end})::text AS requests,
    count(*) FILTER(WHERE r."createdAt">=${range.start} AND r."createdAt"<${range.end} AND r.status='CONFIRMED')::text AS confirmed,
    count(s.id) FILTER(WHERE s."finalizedAt">=${range.start} AND s."finalizedAt"<${range.end})::text AS completed
    FROM "BookingAttribution" a JOIN "BookingRequest" r ON r.id=a."requestId" AND r."companyId"=a."companyId"
    LEFT JOIN "PosSale" s ON s."bookingRequestId"=r.id AND s."companyId"=r."companyId"
    WHERE a."companyId"=${actor.companyId}::uuid AND r."unitId" IS NOT DISTINCT FROM ${actor.unitId ?? null}::uuid AND a."campaignId" IN (${ids}) GROUP BY a."campaignId"`);
        const money = await tx.$queryRaw<
          Array<{
            campaignId: string;
            received: string;
            refunded: string;
            giftRedeemed: string;
            giftRestored: string;
          }>
        >(Prisma.sql`
    WITH facts AS (
     SELECT a."campaignId",p."amountCents"::bigint AS amount,p.method='GIFT_CARD' AS gift,FALSE AS refund FROM "PosReceipt" p JOIN "PosSale" s ON s.id=p."saleId" AND s."companyId"=p."companyId" JOIN "BookingAttribution" a ON a."requestId"=s."bookingRequestId" AND a."companyId"=s."companyId" WHERE p."companyId"=${actor.companyId}::uuid AND s."unitId" IS NOT DISTINCT FROM ${actor.unitId ?? null}::uuid AND a."campaignId" IN (${ids}) AND p."createdAt">=${range.start} AND p."createdAt"<${range.end}
     UNION ALL
     SELECT a."campaignId",f."amountCents"::bigint,p.method='GIFT_CARD',TRUE FROM "PosRefund" f JOIN "PosReceipt" p ON p.id=f."receiptId" AND p."companyId"=f."companyId" JOIN "PosSale" s ON s.id=f."saleId" AND s."companyId"=f."companyId" JOIN "BookingAttribution" a ON a."requestId"=s."bookingRequestId" AND a."companyId"=s."companyId" WHERE f."companyId"=${actor.companyId}::uuid AND s."unitId" IS NOT DISTINCT FROM ${actor.unitId ?? null}::uuid AND a."campaignId" IN (${ids}) AND f."createdAt">=${range.start} AND f."createdAt"<${range.end}
    ) SELECT "campaignId",coalesce(sum(amount) FILTER(WHERE NOT gift AND NOT refund),0)::text AS received,coalesce(sum(amount) FILTER(WHERE NOT gift AND refund),0)::text AS refunded,coalesce(sum(amount) FILTER(WHERE gift AND NOT refund),0)::text AS "giftRedeemed",coalesce(sum(amount) FILTER(WHERE gift AND refund),0)::text AS "giftRestored" FROM facts GROUP BY "campaignId"`);
        const unit = actor.unitId
          ? await tx.businessUnit.findFirstOrThrow({
              where: { id: actor.unitId, companyId: actor.companyId },
              select: { slug: true },
            })
          : null;
        const origin = publicOrigin(process.env.BILLING_PUBLIC_WEB_URL);
        return {
          entitled: true,
          period,
          campaigns: rows.map((row) => {
            const c = counts.find((c) => c.campaignId === row.id),
              m = money.find((m) => m.campaignId === row.id),
              received = exactInteger(m?.received ?? '0'),
              refunded = exactInteger(m?.refunded ?? '0');
            const url = new URL('/agendar/' + company.slug, origin);
            url.search = new URLSearchParams({
              campaign: row.code,
              utm_source: row.utmSource,
              utm_medium: row.utmMedium,
              utm_campaign: row.utmCampaign,
              ...(unit ? { unit: unit.slug } : {}),
            }).toString();
            return {
              ...row,
              bookingUrl: url.toString(),
              requests: exactInteger(c?.requests ?? '0'),
              confirmed: exactInteger(c?.confirmed ?? '0'),
              completed: exactInteger(c?.completed ?? '0'),
              manualReceivedCents: received,
              manualRefundedCents: refunded,
              netManualCents: received - refunded,
              giftRedeemedCents: exactInteger(m?.giftRedeemed ?? '0'),
              giftRestoredCents: exactInteger(m?.giftRestored ?? '0'),
            };
          }),
          nextCursor: found.length > 50 ? rows[49].id : null,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
}
