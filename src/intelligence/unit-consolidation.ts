import { Prisma } from '@prisma/client';
import { exactInteger } from '../common/exact-integer.js';
export type ConsolidatedUnit = { id: string; name: string; isDefault: boolean; active: boolean };
export async function unitCashSummary(tx: Prisma.TransactionClient, companyId: string, units: ConsolidatedUnit[], start: Date, end: Date) {
  if (!units.length) return [];
  const rows = await tx.$queryRaw<Array<{ id: string; kind: string; amount: bigint }>>(Prisma.sql`
  WITH authorized(id,scope) AS (VALUES ${Prisma.join(units.map(unit => Prisma.sql`(${unit.id}::uuid,${unit.isDefault ? null : unit.id}::uuid)`))}),
  facts AS (
    SELECT a.id,p."createdAt" at,'RECEIPT' kind,p."amountCents"::bigint amount FROM "PosReceipt" p
      JOIN "PosSale" s ON s.id=p."saleId" AND s."companyId"=p."companyId" JOIN authorized a ON s."unitId" IS NOT DISTINCT FROM a.scope
      WHERE p."companyId"=${companyId}::uuid AND p.method<>'GIFT_CARD'
    UNION ALL SELECT a.id,r."createdAt",'REFUND',r."amountCents"::bigint FROM "PosRefund" r
      JOIN "PosReceipt" p ON p.id=r."receiptId" AND p."companyId"=r."companyId"
      JOIN "PosSale" s ON s.id=r."saleId" AND s."companyId"=r."companyId" JOIN authorized a ON s."unitId" IS NOT DISTINCT FROM a.scope
      WHERE r."companyId"=${companyId}::uuid AND p.method<>'GIFT_CARD'
    UNION ALL SELECT a.id,p."createdAt",'PAYOUT',p."amountCents"::bigint FROM "PosCommissionPayout" p
      JOIN "PosCommission" c ON c.id=p."commissionId" AND c."companyId"=p."companyId"
      JOIN "PosSale" s ON s.id=c."saleId" AND s."companyId"=c."companyId" JOIN authorized a ON s."unitId" IS NOT DISTINCT FROM a.scope
      WHERE p."companyId"=${companyId}::uuid
    UNION ALL SELECT a.id,e."paidAt",'EXPENSE',e."amountCents"::bigint FROM "BusinessExpense" e JOIN authorized a ON e."unitId" IS NOT DISTINCT FROM a.scope
      WHERE e."companyId"=${companyId}::uuid
  ) SELECT id,kind,sum(amount)::bigint amount FROM facts WHERE at>=${start} AND at<${end} GROUP BY id,kind`);
  return units.map(unit => {
    const sum = (kind: string) => rows.find(row => row.id === unit.id && row.kind === kind)?.amount ?? 0n;
    return { unitId: unit.id, receivedCents: exactInteger(sum('RECEIPT')), refundedCents: exactInteger(sum('REFUND')),
      commissionPaidCents: exactInteger(sum('PAYOUT')), expensesPaidCents: exactInteger(sum('EXPENSE')),
      netCashFlowCents: exactInteger(sum('RECEIPT') - sum('REFUND') - sum('PAYOUT') - sum('EXPENSE')) };
  });
}
