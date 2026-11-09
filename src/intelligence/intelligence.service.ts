import { unitCashSummary } from './unit-consolidation.js';
import { unitScope, assertUnitAccess } from '../units/unit-domain.js';
import { uuid } from '../common/validation.js';
import { contribution } from './contribution.js';
import {
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import type { Operator } from '../operations/operations.service.js';
import { assertCapabilities } from '../auth/capabilities.js';
import { reportPeriod } from '../common/report-period.js';
import { exactInteger } from '../common/exact-integer.js';
import { BI_FEATURE, EXPENSE_CATEGORIES } from './expense.service.js';
@Injectable()
export class IntelligenceService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(EntitlementsService)
    private readonly entitlements: EntitlementsService,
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
    await this.entitlements.assertFeature(actor.companyId, BI_FEATURE, tx);
  }
  async consolidated(actor: Operator, query: Record<string, string>) {
    return this.db.$transaction(async tx => {
      await this.reader(tx, actor);
      await this.entitlements.assertFeature(actor.companyId, 'multi_units', tx);
      const member = await tx.membership.findFirstOrThrow({ where: { id: actor.membershipId, companyId: actor.companyId } });
      const units = await tx.businessUnit.findMany({ where: { companyId: actor.companyId,
        archivedAt: null, activatedAt: { not: null },
        ...(member.role !== 'OWNER' && member.unitAccessMode !== 'ALL'
          ? { authorizedMemberships: { some: { membershipId: member.id } } } : {}),
      }, select: { id: true, name: true, isDefault: true, active: true }, orderBy: [{ isDefault: 'desc' }, { id: 'asc' }], take: 201 });
      if (units.length > 200) throw new BadRequestException('Consolidação limitada a 200 unidades autorizadas.');
      const { company, from, to, start, end } = await reportPeriod(tx, actor.companyId, query);
      const financial = await unitCashSummary(tx, actor.companyId, units, start, end);
      const operational = await contribution(tx, actor.companyId, start, end, units.map(unit => unit.isDefault ? null : unit.id));
      const totals = { receivedCents: 0n, refundedCents: 0n, commissionPaidCents: 0n, expensesPaidCents: 0n, netCashFlowCents: 0n };
      for (const row of financial) for (const key of Object.keys(totals) as Array<keyof typeof totals>) totals[key] += BigInt(row[key]);
      return { from, to, timezone: company.timezone, scope: 'CURRENT_AUTHORIZED_UNITS',
        units: units.map(unit => ({ ...unit, financial: financial.find(row => row.unitId === unit.id),
          operational: operational.units.find(row => row.id === (unit.isDefault ? 'main' : unit.id)) ?? null })),
        totals: Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, exactInteger(value)])),
        operational: { ...operational, units: undefined },
        limitations: [
          'Inclui somente unidades operacionais autorizadas atualmente, inclusive inativas; rascunhos e arquivadas ficam excluídos.',
          'Recebimentos manuais não comprovam liquidação externa. Fluxo de caixa e contribuição têm bases diferentes.',
          'Contribuição não representa lucro líquido; custos desconhecidos e despesas fixas não são presumidos.',
          'Transferências físicas de estoque não geram receita. O resgate de créditos não duplica o recebimento original.',
        ] };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }
  async expenses(actor: Operator, query: Record<string, string>) {
    if (Object.keys(query).some((k) => !['from', 'to', 'cursor'].includes(k)))
      throw new BadRequestException('Filtro inválido.');
    const cursor = query.cursor ? uuid(query.cursor) : null;
    return this.db.$transaction(
      async (tx) => {
        await this.reader(tx, actor);
        const { from, to, start, end } = await reportPeriod(
          tx,
          actor.companyId,
          Object.fromEntries(
            Object.entries(query).filter(([k]) => k !== 'cursor'),
          ),
        );
        return {
          from,
          to,
          ...(await this.expensePage(tx, actor, start, end, cursor)),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  private async expensePage(
    tx: Prisma.TransactionClient,
    actor: Operator,
    start: Date,
    end: Date,
    cursor: string | null = null,
  ) {
    const where = {
        companyId: actor.companyId,
        ...unitScope(actor),
        paidAt: { gte: start, lt: end },
      },
      previous = cursor
        ? await tx.businessExpense.findFirst({
            where: { ...where, id: cursor },
            select: { id: true, paidAt: true },
          })
        : null;
    if (cursor && !previous)
      throw new NotFoundException('Cursor não encontrado neste período.');
    const rows = await tx.businessExpense.findMany({
      where: {
        ...where,
        ...(previous
          ? {
              OR: [
                { paidAt: { lt: previous.paidAt } },
                { paidAt: previous.paidAt, id: { lt: previous.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
      take: 101,
      select: {
        id: true,
        amountCents: true,
        category: true,
        description: true,
        method: true,
        incurredOn: true,
        paidAt: true,
        reverseOfId: true,
        reversedBy: { select: { id: true } },
      },
    });
    const expenses = rows.slice(0, 100);
    return {
      expenses,
      nextExpenseCursor: rows.length > 100 ? expenses.at(-1)!.id : null,
    };
  }
  async report(actor: Operator, query: Record<string, string>) {
    return this.db.$transaction(
      async (tx) => {
        await this.reader(tx, actor);
        const { company, from, to, start, end } = await reportPeriod(
          tx,
          actor.companyId,
          query,
        );
        const rows = await tx.$queryRaw<
          Array<{ day: string; kind: string; amount: bigint }>
        >(Prisma.sql`
   WITH facts AS (
    SELECT p."createdAt" AS at,'RECEIPT' AS kind,p."amountCents"::bigint AS amount FROM "PosReceipt" p WHERE p."companyId"=${actor.companyId}::uuid AND p.method<>'GIFT_CARD' AND EXISTS(SELECT 1 FROM "PosSale" s WHERE s.id=p."saleId" AND s."companyId"=p."companyId" AND s."unitId" IS NOT DISTINCT FROM ${actor.unitId ?? null}::uuid)
    UNION ALL SELECT r."createdAt",'REFUND',r."amountCents"::bigint FROM "PosRefund" r JOIN "PosReceipt" p ON p.id=r."receiptId" AND p."companyId"=r."companyId" WHERE r."companyId"=${actor.companyId}::uuid AND p.method<>'GIFT_CARD' AND EXISTS(SELECT 1 FROM "PosSale" s WHERE s.id=r."saleId" AND s."companyId"=r."companyId" AND s."unitId" IS NOT DISTINCT FROM ${actor.unitId ?? null}::uuid)
    UNION ALL SELECT p."createdAt",'PAYOUT',p."amountCents"::bigint FROM "PosCommissionPayout" p WHERE p."companyId"=${actor.companyId}::uuid AND EXISTS(SELECT 1 FROM "PosCommission" c JOIN "PosSale" s ON s.id=c."saleId" AND s."companyId"=c."companyId" WHERE c.id=p."commissionId" AND c."companyId"=p."companyId" AND s."unitId" IS NOT DISTINCT FROM ${actor.unitId ?? null}::uuid)
    UNION ALL SELECT e."paidAt",'EXPENSE',e."amountCents"::bigint FROM "BusinessExpense" e WHERE e."companyId"=${actor.companyId}::uuid AND e."unitId" IS NOT DISTINCT FROM ${actor.unitId ?? null}::uuid
   ) SELECT to_char(at AT TIME ZONE 'UTC' AT TIME ZONE ${company.timezone},'YYYY-MM-DD') AS day,kind,sum(amount)::bigint AS amount FROM facts WHERE at>=${start} AND at<${end} GROUP BY day,kind ORDER BY day,kind`);
        const totals = {
            receivedCents: 0,
            refundedCents: 0,
            commissionPaidCents: 0,
            expensesPaidCents: 0,
            netCashFlowCents: 0,
          },
          days = new Map<string, typeof totals>();
        const keys = {
          RECEIPT: 'receivedCents',
          REFUND: 'refundedCents',
          PAYOUT: 'commissionPaidCents',
          EXPENSE: 'expensesPaidCents',
        } as const;
        const sums = { RECEIPT: 0n, REFUND: 0n, PAYOUT: 0n, EXPENSE: 0n };
        for (const r of rows) {
          const kind = r.kind as keyof typeof keys;
          sums[kind] += r.amount;
          const day = days.get(r.day) ?? { ...totals };
          day[keys[kind]] = exactInteger(r.amount);
          days.set(r.day, day);
        }
        for (const kind of Object.keys(keys) as Array<keyof typeof keys>)
          totals[keys[kind]] = exactInteger(sums[kind]);
        totals.netCashFlowCents = exactInteger(
          sums.RECEIPT - sums.REFUND - sums.PAYOUT - sums.EXPENSE,
        );
        for (const day of days.values())
          day.netCashFlowCents = exactInteger(
            BigInt(day.receivedCents) -
              BigInt(day.refundedCents) -
              BigInt(day.commissionPaidCents) -
              BigInt(day.expensesPaidCents),
          );
        const { expenses, nextExpenseCursor } = await this.expensePage(
          tx,
          actor,
          start,
          end,
        );
        const expenseCount = await tx.businessExpense.count({
          where: {
            companyId: actor.companyId,
            ...unitScope(actor),
            paidAt: { gte: start, lt: end },
          },
        });
        const operational = await contribution(
          tx,
          actor.companyId,
          start,
          end,
          actor.unitId ?? null,
        );
        return {
          operational,
          from,
          to,
          timezone: company.timezone,
          categories: EXPENSE_CATEGORIES,
          totals,
          daily: [...days].map(([date, v]) => ({ date, ...v })),
          expenses,
          expenseCount,
          nextExpenseCursor,
          expensesTruncated: expenseCount > expenses.length,
          basis: 'MANUAL_RECORDED_CASH_FLOW',
          limitations: [
            'Registros manuais não comprovam liquidação externa.',
            'Gift Cards são considerados no recebimento original; o resgate interno não gera nova entrada.',
            'Este fluxo não representa lucro: não inclui contas ainda não pagas, depreciação nem custos não registrados.',
            'Despesas em dinheiro usam o caixa aberto e a data real da operação. Devoluções são registradas na data da reversão.',
          ],
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
