import { unitScope } from '../units/unit-domain.js';
import { reportPeriod } from '../common/report-period.js';
import { Prisma } from '@prisma/client';
import {
  decodeReportCursor,
  encodeReportCursor,
} from '../common/report-cursor.js';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Operator } from './operations.service.js';
@Injectable()
export class FinancialReportService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}
  private async range(actor: Operator, query: Record<string, string>) {
    if (!['OWNER', 'ADMIN', 'ACCOUNTANT'].includes(actor.role))
      throw new ForbiddenException('Relatório financeiro não autorizado.');
    return reportPeriod(this.db, actor.companyId, query);
  }
  async report(actor: Operator, query: Record<string, string> = {}) {
    const { company, from, to, start, end } = await this.range(actor, query);
    return this.db.$transaction(
      async (tx) => {
        const where = {
          companyId: actor.companyId,
          sale: unitScope(actor),
          createdAt: { gte: start, lt: end },
        };
        const payoutWhere = {
          companyId: actor.companyId,
          createdAt: { gte: start, lt: end },
          commission: { sale: unitScope(actor) },
        };
        const [
          received,
          returned,
          paid,
          receipts,
          refunds,
          payouts,
          drawer,
          giftRedeemed,
          giftRestored,
        ] = await Promise.all([
          tx.posReceipt.aggregate({
            where: { ...where, method: { not: 'GIFT_CARD' } },
            _sum: { amountCents: true },
            _count: true,
          }),
          tx.posRefund.aggregate({
            where: { ...where, receipt: { method: { not: 'GIFT_CARD' } } },
            _sum: { amountCents: true },
            _count: true,
          }),
          tx.posCommissionPayout.aggregate({
            where: payoutWhere,
            _sum: { amountCents: true },
            _count: true,
          }),
          tx.posReceipt.findMany({
            where,
            select: {
              id: true,
              saleId: true,
              createdAt: true,
              method: true,
              amountCents: true,
              reference: true,
            },
            orderBy: { createdAt: 'desc' },
            take: 200,
          }),
          tx.posRefund.findMany({
            where,
            select: {
              id: true,
              saleId: true,
              createdAt: true,
              amountCents: true,
              reason: true,
              receipt: { select: { method: true } },
            },
            orderBy: { createdAt: 'desc' },
            take: 200,
          }),
          tx.posCommissionPayout.findMany({
            where: payoutWhere,
            select: {
              id: true,
              commissionId: true,
              createdAt: true,
              amountCents: true,
              method: true,
              reference: true,
            },
            orderBy: { createdAt: 'desc' },
            take: 200,
          }),
          tx.posCashSession.findMany({
            where: {
              companyId: actor.companyId,
              ...unitScope(actor),
              openedAt: { gte: start, lt: end },
            },
            select: {
              id: true,
              openedAt: true,
              closedAt: true,
              openingCents: true,
              expectedCents: true,
              countedCents: true,
              differenceCents: true,
            },
            orderBy: { openedAt: 'desc' },
            take: 200,
          }),
          tx.posReceipt.aggregate({
            where: { ...where, method: 'GIFT_CARD' },
            _sum: { amountCents: true },
            _count: true,
          }),
          tx.posRefund.aggregate({
            where: { ...where, receipt: { method: 'GIFT_CARD' } },
            _sum: { amountCents: true },
            _count: true,
          }),
        ]);
        return {
          period: { from, to, timezone: company.timezone },
          totals: {
            giftCardRedeemedCents: giftRedeemed._sum.amountCents ?? 0,
            giftCardRestoredCents: giftRestored._sum.amountCents ?? 0,
            receivedCents: received._sum.amountCents ?? 0,
            refundedCents: returned._sum.amountCents ?? 0,
            commissionPaidCents: paid._sum.amountCents ?? 0,
            netReceivedCents:
              (received._sum.amountCents ?? 0) -
              (returned._sum.amountCents ?? 0),
          },
          receipts,
          refunds,
          payouts,
          cashSessions: drawer,
          truncated:
            received._count + giftRedeemed._count > 200 ||
            returned._count + giftRestored._count > 200 ||
            paid._count > 200,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  async entries(actor: Operator, query: Record<string, string> = {}) {
    if (Object.keys(query).some((k) => !['from', 'to', 'cursor'].includes(k)))
      throw new BadRequestException('Filtro inválido.');
    const { from, to, start, end, company } = await this.range(
      actor,
      Object.fromEntries(Object.entries(query).filter(([k]) => k !== 'cursor')),
    );
    const previous = query.cursor
      ? decodeReportCursor(query.cursor, {
          companyId: actor.companyId,
          unitId: actor.unitId ?? null,
          from,
          to,
        })
      : null;
    const asOf = previous?.asOf ?? new Date().toISOString();
    const cursor = previous
      ? Prisma.sql`AND (e.at,e.kind,e.id)>(${new Date(previous.at)}::timestamp,${previous.kind}::text,${previous.id}::uuid)`
      : Prisma.empty;
    const rows = await this.db.$queryRaw<
      Array<{
        id: string;
        kind: string;
        at: Date;
        amountCents: number;
        reference: string | null;
      }>
    >`
    SELECT * FROM (
     SELECT id,CASE WHEN method='GIFT_CARD' THEN 'resgate_cartao_presente' ELSE 'recebimento' END AS kind,"createdAt" AS at,"amountCents",reference FROM "PosReceipt" p WHERE p."companyId"=${actor.companyId}::uuid AND EXISTS(SELECT 1 FROM "PosSale" s WHERE s.id=p."saleId" AND s."companyId"=p."companyId" AND s."unitId" IS NOT DISTINCT FROM ${actor.unitId ?? null}::uuid)
     UNION ALL
     SELECT r.id,CASE WHEN p.method='GIFT_CARD' THEN 'saldo_cartao_restaurado' ELSE 'estorno' END AS kind,r."createdAt" AS at,r."amountCents",r.reason AS reference FROM "PosRefund" r JOIN "PosReceipt" p ON p.id=r."receiptId" AND p."companyId"=r."companyId" WHERE r."companyId"=${actor.companyId}::uuid AND EXISTS(SELECT 1 FROM "PosSale" s WHERE s.id=r."saleId" AND s."companyId"=r."companyId" AND s."unitId" IS NOT DISTINCT FROM ${actor.unitId ?? null}::uuid)
     UNION ALL
     SELECT id,'comissao_paga' AS kind,"createdAt" AS at,"amountCents",reference FROM "PosCommissionPayout" p WHERE p."companyId"=${actor.companyId}::uuid AND EXISTS(SELECT 1 FROM "PosCommission" c JOIN "PosSale" s ON s.id=c."saleId" AND s."companyId"=c."companyId" WHERE c.id=p."commissionId" AND c."companyId"=p."companyId" AND s."unitId" IS NOT DISTINCT FROM ${actor.unitId ?? null}::uuid)
     UNION ALL
     SELECT id,CASE WHEN "amountCents">0 THEN 'despesa_paga' ELSE 'despesa_devolvida' END AS kind,"paidAt" AS at,abs("amountCents") AS "amountCents",reference FROM "BusinessExpense" WHERE "companyId"=${actor.companyId}::uuid AND "unitId" IS NOT DISTINCT FROM ${actor.unitId ?? null}::uuid AND "createdAt"<=${new Date(asOf)}::timestamp
    ) e WHERE e.at>=${start}::timestamp AND e.at<${end}::timestamp AND e.at<=${new Date(asOf)}::timestamp ${cursor}
    ORDER BY e.at,e.kind,e.id LIMIT 201`;
    const hasMore = rows.length > 200,
      entries = rows.slice(0, 200),
      last = entries.at(-1);
    return {
      period: { from, to, timezone: company.timezone },
      asOf,
      entries,
      nextCursor:
        hasMore && last
          ? encodeReportCursor({
              companyId: actor.companyId,
              unitId: actor.unitId ?? null,
              from,
              to,
              asOf,
              at: last.at.toISOString(),
              kind: last.kind,
              id: last.id,
            })
          : null,
    };
  }
}
