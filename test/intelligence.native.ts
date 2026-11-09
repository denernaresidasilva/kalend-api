import { contribution } from '../src/intelligence/contribution.js';
import { unitCashSummary } from '../src/intelligence/unit-consolidation.js';
import { InventoryService } from '../src/operations/inventory.service.js';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID, randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { nativeTarget } from './support/native-postgres.js';
import { ExpenseService } from '../src/intelligence/expense.service.js';
import { IntelligenceService } from '../src/intelligence/intelligence.service.js';
import { OperationsService } from '../src/operations/operations.service.js';
import { EntitlementsService } from '../src/billing/entitlements.service.js';
const { connectionString, directory } = nativeTarget(),
  pool = new Pool({ connectionString, max: 6 }),
  db = new PrismaClient({
    adapter: new PrismaPg({ connectionString, max: 6 }),
  }),
  ents = new EntitlementsService(db as never),
  ops = new OperationsService(db as never, ents),
  expenses = new ExpenseService(db as never, ents, ops),
  reports = new IntelligenceService(db as never, ents);
let a: Awaited<ReturnType<typeof fixture>>,
  b: Awaited<ReturnType<typeof fixture>>;
async function fixture() {
  const company = await db.company.create({
      data: {
        name: 'Campaign QA',
        slug: randomUUID(),
        status: 'ACTIVE',
        timezone: 'America/Sao_Paulo',
      },
    }),
    plan = await db.plan.create({
      data: {
        name: 'Campaign QA',
        code: randomUUID(),
        monthlyPriceCents: 100,
        features: {
          create: [
            {
              code: 'business_intelligence',
              name: 'Campaign QA',
              enabled: true,
            },
            { code: 'gift_cards', name: 'Gift QA', enabled: true },
            { code: 'inventory', name: 'Inventory QA', enabled: true },
          ],
        },
      },
    });
  await db.subscription.create({
    data: {
      companyId: company.id,
      planId: plan.id,
      gateway: 'MANUAL',
      status: 'TRIALING',
      trialEndsAt: new Date(Date.now() + 30 * 86400000),
    },
  });
  const user = await db.user.create({
      data: {
        name: 'QA Owner',
        email: randomUUID() + '@qa.invalid',
        passwordHash: 'not-a-login',
      },
    }),
    member = await db.membership.create({
      data: { companyId: company.id, userId: user.id, role: 'OWNER' },
    }),
    actor = {
      companyId: company.id,
      userId: user.id,
      membershipId: member.id,
      role: 'OWNER',
    };
  const professional = await db.professionalProfile.create({
    data: {
      companyId: company.id,
      membershipId: member.id,
      displayName: 'QA Professional',
      availability: {
        create: Array.from({ length: 7 }, (_, weekday) => ({
          weekday,
          startMinute: 0,
          endMinute: 1440,
        })),
      },
    },
  });
  const service = await db.service.create({
    data: {
      companyId: company.id,
      name: 'QA Service',
      priceCents: 3000,
      durationMinutes: 30,
      professionalLinks: {
        create: { professionalId: professional.id },
      },
    },
  });
  return { company, plan, actor, professional, service };
}
beforeAll(async () => {
  if (
    (await pool.query('SHOW data_directory')).rows[0].data_directory !==
    directory
  )
    throw Error('WRONG_CLUSTER');
  await pool.query('DROP SCHEMA public CASCADE;CREATE SCHEMA public');
  for (const name of (await readdir('prisma/migrations')).sort())
    if (name !== 'migration_lock.toml')
      await pool.query(
        await readFile(`prisma/migrations/${name}/migration.sql`, 'utf8'),
      );
  vi.stubEnv('BILLING_PUBLIC_WEB_URL', 'https://web.qa.invalid');
  vi.stubEnv('GATEWAY_ENCRYPTION_KEY', randomBytes(32).toString('hex'));
}, 120000);
beforeEach(async () => {
  await pool.query(
    'TRUNCATE "Company","User","Plan","AdministrativeAudit","BookingAttribution","BusinessExpense" CASCADE',
  );
  a = await fixture();
  b = await fixture();
});
afterAll(async () => {
  await db.$disconnect();
  await pool.end();
  vi.unstubAllEnvs();
});

const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(
    new Date(),
  );
const expense = (extra = {}) => ({
  idempotencyKey: randomUUID(),
  amountCents: 1000,
  category: 'RENT',
  description: 'Fictitious rent',
  method: 'CASH',
  incurredOn: today(),
  confirmed: true,
  ...extra,
});
it('serializes expense replay, preserves drawer closure and credits a new drawer on reversal once', async () => {
  const cash = await ops.cashOpen(a.actor, { openingCents: 3000 }),
    input = expense();
  const [one, two] = await Promise.all([
    expenses.record(a.actor, input),
    expenses.record(a.actor, input),
  ]);
  expect(one.id).toBe(two.id);
  expect(await db.businessExpense.count()).toBe(1);
  await expect(
    expenses.record(a.actor, { ...input, amountCents: 2 }),
  ).rejects.toThrow('Chave');
  expect(
    (await ops.cashClose(a.actor, cash.id, { countedCents: 2000 }))
      .expectedCents,
  ).toBe(2000);
  await expect(
    expenses.reverse(a.actor, one.id, {
      idempotencyKey: randomUUID(),
      reason: 'QA',
      confirmed: true,
    }),
  ).rejects.toThrow('Abra');
  const next = await ops.cashOpen(a.actor, { openingCents: 2000 }),
    reverse = {
      idempotencyKey: randomUUID(),
      reason: 'QA refunded',
      confirmed: true,
    };
  const results = await Promise.all([
    expenses.reverse(a.actor, one.id, reverse),
    expenses.reverse(a.actor, one.id, reverse),
  ]);
  expect(results[0].id).toBe(results[1].id);
  expect(
    (await ops.cashClose(a.actor, next.id, { countedCents: 3000 }))
      .expectedCents,
  ).toBe(3000);
  await expect(
    expenses.reverse(a.actor, one.id, {
      ...reverse,
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toThrow('já revertida');
  const r = await reports.report(a.actor, {});
  expect(r.totals.expensesPaidCents).toBe(0);
  expect(r.totals.netCashFlowCents).toBe(0);
  expect(r.expenses).toHaveLength(2);
});
it('rejects unfunded cash, false confirmation, future dates, gift cards and immutable ledger changes', async () => {
  await ops.cashOpen(a.actor, { openingCents: 0 });
  await expect(expenses.record(a.actor, expense())).rejects.toThrow('Saldo');
  await expect(
    expenses.record(a.actor, expense({ confirmed: false })),
  ).rejects.toThrow();
  await expect(
    expenses.record(a.actor, expense({ method: 'GIFT_CARD' })),
  ).rejects.toThrow();
  await expect(
    expenses.record(
      a.actor,
      expense({ method: 'PIX', reference: 'QA', paidOn: '2099-01-01' }),
    ),
  ).rejects.toThrow('futuro');
  const row = await expenses.record(
    a.actor,
    expense({ method: 'PIX', reference: 'QA', paidOn: today() }),
  );
  await expect(
    db.businessExpense.update({
      where: { id: row.id },
      data: { amountCents: 1 },
    }),
  ).rejects.toThrow();
  await expect(
    db.businessExpense.delete({ where: { id: row.id } }),
  ).rejects.toThrow();
  const r = await reports.report(a.actor, {});
  expect(r.totals.expensesPaidCents).toBe(1000);
  expect(r.totals.netCashFlowCents).toBe(-1000);
  expect(r.daily[0].netCashFlowCents).toBe(-1000);
});
it('enforces company, active membership, accountant read only and granular denial', async () => {
  const row = await expenses.record(
    a.actor,
    expense({ method: 'PIX', reference: 'QA', paidOn: today() }),
  );
  expect((await reports.report(b.actor, {})).expenses).toHaveLength(0);
  await expect(
    expenses.reverse(b.actor, row.id, {
      idempotencyKey: randomUUID(),
      reason: 'QA',
      reference: 'QA',
      confirmed: true,
    }),
  ).rejects.toThrow('não encontrada');
  await db.membership.update({
    where: { id: a.actor.membershipId },
    data: { role: 'ACCOUNTANT' },
  });
  const accountant = { ...a.actor, role: 'ACCOUNTANT' };
  expect((await reports.report(accountant, {})).expenses).toHaveLength(1);
  await expect(expenses.record(accountant, expense())).rejects.toThrow();
  await db.membership.update({
    where: { id: a.actor.membershipId },
    data: { restrictedCapabilities: ['reports'] },
  });
  await expect(reports.report(accountant, {})).rejects.toThrow('revogada');
});

it('integrates performed service, payment, commission and physical cost without restoring stock on a financial refund', async () => {
  const inventory = new InventoryService(db as never, ops, ents),
    product = await ops.createProduct(a.actor, {
      name: 'QA supply',
      priceCents: 1,
    });
  await inventory.configure(a.actor, product.id, {
    stockManaged: true,
    minimumMilli: 0,
    costCents: 500,
    priceCents: 1,
    unit: 'UN',
    reason: 'QA',
  });
  await inventory.move(a.actor, {
    idempotencyKey: randomUUID(),
    productId: product.id,
    type: 'ENTRY',
    quantityMilli: 5000,
    unitCostCents: 500,
    reason: 'QA purchase',
  });
  await inventory.recipe(a.actor, a.service.id, {
    materials: [{ productId: product.id, quantityMilli: 1000 }],
    reason: 'QA recipe',
  });
  await db.posCommissionRule.create({
    data: {
      companyId: a.company.id,
      serviceId: a.service.id,
      professionalId: a.professional.id,
      percentBps: 1000,
    },
  });
  await ops.cashOpen(a.actor, { openingCents: 0 });
  const sale = await ops.openSale(a.actor, { idempotencyKey: randomUUID() }),
    withLine = await ops.addLine(a.actor, sale.id, {
      serviceId: a.service.id,
      professionalId: a.professional.id,
    });
  const line = withLine.lines[0];
  await ops.lineAction(a.actor, line.id, 'start');
  await ops.lineAction(a.actor, line.id, 'complete');
  const receipt = await ops.receive(a.actor, sale.id, {
    idempotencyKey: randomUUID(),
    amountCents: 3000,
    method: 'CASH',
    confirmed: true,
  });
  await ops.finalize(a.actor, sale.id);
  let r = await reports.report(a.actor, {});
  expect(r.operational.total).toMatchObject({
    valueCents: 3000,
    materialCostCents: 500,
    commissionCents: 300,
    contributionCents: 2200,
    itemsWithoutRecordedCost: 0,
  });
  expect(r.operational.services[0].id).toBe(a.service.id);
  expect(r.operational.professionals[0].id).toBe(a.professional.id);
  expect(r.totals.receivedCents).toBe(3000);
  await ops.refund(a.actor, receipt.id, {
    idempotencyKey: randomUUID(),
    amountCents: 1500,
    reason: 'QA refund',
    confirmed: true,
  });
  r = await reports.report(a.actor, {});
  expect(r.operational.total).toMatchObject({
    valueCents: 1500,
    materialCostCents: 500,
    commissionCents: 150,
    contributionCents: 850,
  });
  expect(r.totals.netCashFlowCents).toBe(1500);
  expect(
    (await db.posProduct.findUniqueOrThrow({ where: { id: product.id } }))
      .stockMilli,
  ).toBe(4000);
});
it('paginates every expense without recomputing operational indicators or importing a foreign cursor', async () => {
  const now = new Date();
  await db.businessExpense.createMany({
    data: Array.from({ length: 103 }, (_, i) => ({
      id: randomUUID(),
      companyId: a.company.id,
      idempotencyKey: randomUUID(),
      requestHash: 'QA',
      amountCents: 1,
      category: 'OTHER',
      description: 'QA ' + i,
      method: 'PIX',
      reference: 'QA',
      incurredOn: new Date(today() + 'T00:00:00Z'),
      paidAt: now,
      actorId: a.actor.userId,
    })),
  });
  const one = await reports.expenses(a.actor, {});
  expect(one.expenses).toHaveLength(100);
  expect(one.nextExpenseCursor).toBeTruthy();
  const two = await reports.expenses(a.actor, {
    cursor: one.nextExpenseCursor!,
  });
  expect(two.expenses).toHaveLength(3);
  expect(
    new Set([...one.expenses, ...two.expenses].map((e) => e.id)).size,
  ).toBe(103);
  expect(two.nextExpenseCursor).toBeNull();
  await expect(
    reports.expenses(b.actor, { cursor: one.nextExpenseCursor! }),
  ).rejects.toThrow('Cursor');
});
async function consolidatedFeature() {
  await db.planFeature.create({ data: { planId: a.plan.id, code: 'multi_units', name: 'Unidades QA', enabled: true } });
}
async function storedUnitReceipt(tenant: typeof a, unitId: string | null, amount: number) {
  // Storage fixtures exercise report grouping; this is not an operational DRAFT booking.
  const cash = await db.posCashSession.create({ data: { companyId: tenant.company.id, unitId, openingCents: 0, openedById: tenant.actor.userId } });
  const sale = await db.posSale.create({ data: { companyId: tenant.company.id, unitId, openedById: tenant.actor.userId,
    idempotencyKey: randomUUID(), requestHash: 'QA', totalCents: amount, subtotalCents: amount,
    status: 'PAID', finalizedAt: new Date(), finalizedById: tenant.actor.userId } });
  const product = await db.posProduct.create({ data: { companyId: tenant.company.id, name: 'Item fictício QA', priceCents: amount } });
  await db.posSaleLine.create({ data: { companyId: tenant.company.id, saleId: sale.id, productId: product.id, name: 'Item fictício QA', unitPriceCents: amount } });
  await db.posReceipt.create({ data: { companyId: tenant.company.id, saleId: sale.id, cashSessionId: cash.id,
    idempotencyKey: randomUUID(), amountCents: amount, method: 'CASH', recordedById: tenant.actor.userId } });
  return { sale, cash };
}
it('consolidates only live authorized operational units, excluding drafts and foreign tenants', async () => {
  await consolidatedFeature();
  const draft = await db.businessUnit.create({ data: { companyId: a.company.id, name: 'DRAFT fictício QA', slug: randomUUID() } });
  await storedUnitReceipt(a, null, 1000); await storedUnitReceipt(a, draft.id, 9000); await storedUnitReceipt(b, null, 8000);
  const report = await reports.consolidated(a.actor, {});
  expect(report.units).toHaveLength(1);
  expect(report.totals.receivedCents).toBe(1000);
  expect(report.operational.total.valueCents).toBe(1000);
  expect(report.operational.completedSales).toBe(1);
  expect(report.units[0].operational?.valueCents).toBe(1000);
  expect(report.scope).toBe('CURRENT_AUTHORIZED_UNITS');
  await expect(reports.consolidated(a.actor, { unitId: draft.id })).rejects.toThrow('Filtro inválido');
});
it('groups allowed unit facts once without double counting; empty contribution scope sees no sales', async () => {
  const draft = await db.businessUnit.create({ data: { companyId: a.company.id, name: 'Storage QA', slug: randomUUID() } });
  await storedUnitReceipt(a, null, 1000); await storedUnitReceipt(a, draft.id, 2000); await storedUnitReceipt(b, null, 9000);
  const main = await db.businessUnit.findFirstOrThrow({ where: { companyId: a.company.id, isDefault: true } });
  const start = new Date(Date.now() - 86400000), end = new Date(Date.now() + 86400000);
  const values = await db.$transaction(tx => unitCashSummary(tx, a.company.id, [main, draft], start, end));
  expect(values.map(row => row.receivedCents).sort((left, right) => left - right)).toEqual([1000, 2000]);
  const grouped = await db.$transaction(tx => contribution(tx, a.company.id, start, end, [null, draft.id]));
  expect(grouped.total.valueCents).toBe(3000); expect(grouped.units).toHaveLength(2);
  expect((await db.$transaction(tx => contribution(tx, a.company.id, start, end, []))).completedSales).toBe(0);
});
it('revalidates consolidated grants, report capability and plan feature without cross-unit totals', async () => {
  await consolidatedFeature();
  const main = await db.businessUnit.findFirstOrThrow({ where: { companyId: a.company.id, isDefault: true } });
  const mainReceipt = await storedUnitReceipt(a, null, 3000);
  await db.posRefund.create({ data: { companyId: a.company.id, saleId: mainReceipt.sale.id,
    receiptId: (await db.posReceipt.findFirstOrThrow({ where: { saleId: mainReceipt.sale.id } })).id,
    cashSessionId: mainReceipt.cash.id, idempotencyKey: randomUUID(), amountCents: 500, reason: 'Estorno QA', recordedById: a.actor.userId } });
  await db.membership.update({ where: { id: a.actor.membershipId }, data: { role: 'ACCOUNTANT', unitAccessMode: 'SELECTED' } });
  await db.membershipUnitAccess.create({ data: { companyId: a.company.id, membershipId: a.actor.membershipId, unitId: main.id } });
  const actor = { ...a.actor, role: 'ACCOUNTANT' };
  const report = await reports.consolidated(actor, {});
  expect(report.totals.receivedCents).toBe(3000); expect(report.totals.refundedCents).toBe(500);
  expect(report.totals.netCashFlowCents).toBe(2500); expect(report.operational.total.valueCents).toBe(2500);
  await db.membershipUnitAccess.deleteMany({ where: { membershipId: actor.membershipId } });
  await expect(reports.consolidated(actor, {})).rejects.toThrow('Acesso à unidade revogado');
  await db.membership.update({ where: { id: actor.membershipId }, data: { unitAccessMode: 'ALL', restrictedCapabilities: ['reports'] } });
  await expect(reports.consolidated(actor, {})).rejects.toThrow();
  await db.membership.update({ where: { id: actor.membershipId }, data: { restrictedCapabilities: [] } });
  await db.planFeature.update({ where: { planId_code: { planId: a.plan.id, code: 'multi_units' } }, data: { enabled: false } });
  await expect(reports.consolidated(actor, {})).rejects.toThrow();
});
