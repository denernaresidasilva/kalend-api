import type { Prisma } from '@prisma/client';
import { allocateNet, netReceived } from '../operations/pos-domain.js';
import {
  fundedUseValue,
  weightedCents,
} from '../operations/package-funding.js';
import { exactInteger } from '../common/exact-integer.js';
type Group = {
  id: string;
  name: string;
  value: bigint;
  cost: bigint;
  commission: bigint;
  items: number;
  withoutCost: number;
  minutes: number;
};
const blank = (id: string, name: string): Group => ({
  id,
  name,
  value: 0n,
  cost: 0n,
  commission: 0n,
  items: 0,
  withoutCost: 0,
  minutes: 0,
});
function result(g: Group) {
  const cost =
      g.cost >= 0n ? (g.cost + 500n) / 1000n : -((-g.cost + 500n) / 1000n),
    value = exactInteger(g.value),
    contribution = exactInteger(g.value - cost - g.commission);
  return {
    id: g.id,
    name: g.name,
    valueCents: value,
    materialCostCents: exactInteger(cost),
    commissionCents: exactInteger(g.commission),
    contributionCents: contribution,
    marginBps: value
      ? exactInteger((BigInt(contribution) * 10000n) / g.value)
      : null,
    items: g.items,
    itemsWithoutRecordedCost: g.withoutCost,
    completedMinutes: g.minutes,
  };
}
export async function contribution(
  tx: Prisma.TransactionClient,
  companyId: string,
  start: Date,
  end: Date,
  unitId: string | null | Array<string | null> = null,
) {
  const total = blank('total', 'Total'),
    services = new Map<string, Group>(),
    professionals = new Map<string, Group>(),
    units = new Map<string, Group & { completedSales: number }>();
  let cursor: string | undefined,
    completedSales = 0;
  for (;;) {
    const sales = await tx.posSale.findMany({
      where: {
        companyId,
        ...(Array.isArray(unitId) ? { OR: unitId.map(id => ({ unitId: id })) } : { unitId }),
        finalizedAt: { gte: start, lt: end },
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      orderBy: { id: 'asc' },
      take: 100,
      include: {
        payments: { select: { amountCents: true } },
        refunds: { select: { amountCents: true } },
        lines: {
          where: { voidedAt: null },
          include: {
            service: {
              select: { id: true, name: true, durationMinutes: true },
            },
            professional: { select: { id: true, displayName: true } },
            product: { select: { giftCard: { select: { id: true } } } },
            fundedPackageWallet: { select: { id: true } },
            inventoryMovements: { select: { costMilliCents: true } },
            commissions: { select: { amountCents: true } },
            packageUses: {
              where: { status: 'CONSUMED' },
              include: {
                session: {
                  include: {
                    wallet: {
                      include: {
                        sourceSale: {
                          include: {
                            payments: { select: { amountCents: true } },
                            refunds: { select: { amountCents: true } },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!sales.length) break;
    for (const sale of sales) {
      completedSales++;
      const unitKey = sale.unitId ?? "main";
      let unit = units.get(unitKey);
      if (!unit) { unit = { ...blank(unitKey, unitKey), completedSales: 0 }; units.set(unitKey, unit); }
      unit.completedSales++;
      const net = allocateNet(
          sale.lines.map((l) => ({
            id: l.id,
            gross: l.unitPriceCents * l.quantity,
          })),
          sale.discountCents,
        ),
        settled = Math.min(
          sale.totalCents,
          Math.max(0, netReceived(sale.payments, sale.refunds)),
        ),
        cashPortions = weightedCents(
          settled,
          sale.lines.map((l) => net.get(l.id) ?? 0),
        );
      for (const [i, line] of sale.lines.entries()) {
        // Funding products create a liability; their consumption is recognized at the service.
        if (line.fundedPackageWallet || line.product?.giftCard) continue;
        const value =
            BigInt(cashPortions[i] ?? 0) +
            line.packageUses.reduce(
              (n, u) => n + BigInt(fundedUseValue(u)),
              0n,
            ),
          cost = -line.inventoryMovements.reduce(
            (n, m) => n + m.costMilliCents,
            0n,
          ),
          commission = line.commissions.reduce(
            (n, c) => n + BigInt(c.amountCents),
            0n,
          ),
          minutes =
            line.service && line.completedAt
              ? line.service.durationMinutes * line.quantity
              : 0;
        const groups = [total, unit];
        if (line.service) {
          let g = services.get(line.service.id);
          if (!g) {
            g = blank(line.service.id, line.service.name);
            services.set(g.id, g);
          }
          groups.push(g);
        }
        if (line.professional) {
          let g = professionals.get(line.professional.id);
          if (!g) {
            g = blank(line.professional.id, line.professional.displayName);
            professionals.set(g.id, g);
          }
          groups.push(g);
        }
        for (const g of groups) {
          g.value += value;
          g.cost += cost;
          g.commission += commission;
          g.items += line.quantity;
          g.withoutCost += line.inventoryMovements.length ? 0 : line.quantity;
          g.minutes += minutes;
        }
      }
    }
    cursor = sales.at(-1)!.id;
  }
  return {
    completedSales,
    units: [...units.values()].map(group => ({ ...result(group), completedSales: group.completedSales })),
    total: result(total),
    services: [...services.values()]
      .map(result)
      .sort(
        (a, b) =>
          b.contributionCents - a.contributionCents || a.id.localeCompare(b.id),
      ),
    professionals: [...professionals.values()]
      .map(result)
      .sort(
        (a, b) =>
          b.contributionCents - a.contributionCents || a.id.localeCompare(b.id),
      ),
    basis: 'FINALIZED_COHORT_CURRENT_REVERSALS',
    limitations: [
      'A contribuição usa comandas finalizadas no período e considera os estornos atuais, inclusive posteriores ao período.',
      'Créditos de pacotes são reconhecidos no consumo pelo valor proporcional ao pagamento original. A venda do crédito não é contada duas vezes.',
      'Custos refletem apenas movimentos de estoque registrados. Estorno financeiro não devolve material físico. Itens sem custo registrado podem ter custo desconhecido.',
      'Comissões geradas são consideradas na contribuição; comissões pagas aparecem separadamente no fluxo financeiro.',
      'Margens são parciais: não incluem despesas fixas, tributos não registrados, depreciação nem custos desconhecidos.',
      'Minutos representam a duração cadastrada atualmente dos serviços concluídos; não constituem ocupação histórica.',
      'Custos de estoque são arredondados por agrupamento; somas de grupos podem diferir em centavos.',
    ],
  };
}
