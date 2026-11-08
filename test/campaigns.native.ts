import { readFile, readdir } from 'node:fs/promises';
import { randomUUID, randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { nativeTarget } from './support/native-postgres.js';
import { CampaignsService } from '../src/campaigns/campaigns.service.js';
import { BookingsService } from '../src/bookings/bookings.service.js';
import { OperationsService } from '../src/operations/operations.service.js';
import { EntitlementsService } from '../src/billing/entitlements.service.js';
import { GiftCardsService } from '../src/operations/gift-cards.service.js';
import { SecretVault } from '../src/billing/secret-vault.js';
import { CompaniesService } from '../src/companies/companies.service.js';
const { connectionString, directory } = nativeTarget(),
  pool = new Pool({ connectionString, max: 6 }),
  db = new PrismaClient({
    adapter: new PrismaPg({ connectionString, max: 6 }),
  }),
  ents = new EntitlementsService(db as never),
  ops = new OperationsService(db as never, ents),
  bookings = new BookingsService(db as never, ents),
  campaigns = new CampaignsService(db as never, ents, ops),
  gifts = new GiftCardsService(db as never, ops, ents, new SecretVault());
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
            { code: 'advanced_campaigns', name: 'Campaign QA', enabled: true },
            { code: 'gift_cards', name: 'Gift QA', enabled: true },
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
function payload(offset = 0) {
  const startsAt = new Date(Date.now() + 2 * 86400000);
  startsAt.setUTCHours(15 + offset, 0, 0, 0);
  return {
    idempotencyKey: randomUUID(),
    termsAccepted: true,
    customer: {
      name: 'QA Client',
      email: 'qa-client@example.invalid',
      phone: '+5511999999999',
    },
    items: [
      {
        serviceId: a.service.id,
        professionalId: a.professional.id,
        startsAt: startsAt.toISOString(),
      },
    ],
  };
}
async function campaign(tenant = a) {
  const input = {
    idempotencyKey: randomUUID(),
    name: 'QA Campaign',
    utmSource: 'instagram',
    utmMedium: 'social',
    utmCampaign: 'novembro',
  };
  const row = await campaigns.create(tenant.actor, input);
  return {
    row: await db.campaign.findUniqueOrThrow({ where: { id: row.id } }),
    input,
  };
}
async function attributed() {
  const c = await campaign();
  const request = await bookings.request(a.company.slug, {
    ...payload(),
    attribution: {
      consent: true,
      code: c.row.code,
      utmSource: 'google',
      utmContent: 'mobile',
    },
  });
  await bookings.decide(a.company.id, request.id, 'CONFIRMED');
  return { c, request };
}
async function finish(sale: Awaited<ReturnType<typeof ops.openSale>>) {
  for (const line of sale.lines) {
    await ops.lineAction(a.actor, line.id, 'start');
    await ops.lineAction(a.actor, line.id, 'complete');
  }
  await ops.finalize(a.actor, sale.id);
  await ops.finalize(a.actor, sale.id);
}
const payment = (amountCents: number) => ({
  idempotencyKey: randomUUID(),
  amountCents,
  method: 'CASH',
  confirmed: true,
});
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
    'TRUNCATE "Company","User","Plan","AdministrativeAudit","BookingAttribution" CASCADE',
  );
  a = await fixture();
  b = await fixture();
});
afterAll(async () => {
  await db.$disconnect();
  await pool.end();
  vi.unstubAllEnvs();
});
it('captures consented attribution once, rejects divergent idempotency and never imports another tenant campaign', async () => {
  const c = await campaign(),
    input = {
      ...payload(),
      attribution: { consent: true, code: c.row.code, utmSource: 'google' },
    };
  const r = await bookings.request(a.company.slug, input);
  expect((await bookings.request(a.company.slug, input)).id).toBe(r.id);
  await expect(
    bookings.request(a.company.slug, {
      ...input,
      attribution: { ...input.attribution, utmSource: 'changed' },
    }),
  ).rejects.toThrow('Chave');
  expect(await db.bookingAttribution.count()).toBe(1);
  expect(
    (
      await db.bookingAttribution.findUniqueOrThrow({
        where: { requestId: r.id },
      })
    ).utmSource,
  ).toBe('google');
  const other = await campaign(b),
    unattributed = await bookings.request(a.company.slug, {
      ...payload(1),
      attribution: { consent: true, code: other.row.code },
    });
  expect(
    await db.bookingAttribution.count({
      where: { requestId: unattributed.id },
    }),
  ).toBe(0);
  await expect(
    db.bookingAttribution.create({
      data: {
        requestId: unattributed.id,
        companyId: a.company.id,
        campaignId: other.row.id,
        utmSource: 'qa',
        utmMedium: 'qa',
        utmCampaign: 'qa',
        consentVersion: 'qa',
      },
    }),
  ).rejects.toThrow();
  await expect(
    campaigns.state(a.actor, other.row.id, { active: false }),
  ).rejects.toThrow('não encontrada');
  await expect(
    db.bookingAttribution.updateMany({ data: { utmSource: 'tampered' } }),
  ).rejects.toThrow('immutable');
});
it('leaves ordinary booking hashes unchanged without consent and stops new attribution when the feature is revoked', async () => {
  const c = await campaign(),
    base = payload(),
    first = await bookings.request(a.company.slug, {
      ...base,
      attribution: { consent: false, code: c.row.code },
    });
  expect((await bookings.request(a.company.slug, base)).id).toBe(first.id);
  expect(await db.bookingAttribution.count()).toBe(0);
  await db.planFeature.updateMany({
    where: { planId: a.plan.id, code: 'advanced_campaigns' },
    data: { enabled: false },
  });
  const next = await bookings.request(a.company.slug, {
    ...payload(1),
    attribution: { consent: true, code: c.row.code },
  });
  expect(next.status).toBe('REQUESTED');
  expect(await db.bookingAttribution.count()).toBe(0);
  expect((await campaigns.list(a.actor)).entitled).toBe(false);
  await expect(
    campaigns.create(a.actor, { ...c.input, idempotencyKey: randomUUID() }),
  ).rejects.toThrow();
});
it('follows request, confirmation, attendance and concurrent receipts/refunds without duplicating attributed cash', async () => {
  const { c, request } = await attributed();
  expect((await campaigns.create(a.actor, c.input)).id).toBe(c.row.id);
  await ops.cashOpen(a.actor, { openingCents: 0 });
  const sale = await ops.openSale(a.actor, {
      idempotencyKey: randomUUID(),
      bookingRequestId: request.id,
    }),
    input = payment(3000);
  await Promise.all([
    ops.receive(a.actor, sale.id, input),
    ops.receive(a.actor, sale.id, input),
  ]);
  await finish(sale);
  let report = await campaigns.list(a.actor),
    row = report.campaigns.find((x) => x.id === c.row.id)!;
  expect(row).toMatchObject({
    requests: 1,
    confirmed: 1,
    completed: 1,
    manualReceivedCents: 3000,
    netManualCents: 3000,
  });
  const receipt = await db.posReceipt.findFirstOrThrow({
      where: { saleId: sale.id },
    }),
    refund = {
      idempotencyKey: randomUUID(),
      amountCents: 1000,
      confirmed: true,
      reason: 'QA partial refund',
    };
  await Promise.all([
    ops.refund(a.actor, receipt.id, refund),
    ops.refund(a.actor, receipt.id, refund),
  ]);
  report = await campaigns.list(a.actor);
  row = report.campaigns.find((x) => x.id === c.row.id)!;
  expect(row).toMatchObject({
    manualReceivedCents: 3000,
    manualRefundedCents: 1000,
    netManualCents: 2000,
  });
  expect(await db.posReceipt.count({ where: { saleId: sale.id } })).toBe(1);
  expect(await db.posRefund.count({ where: { saleId: sale.id } })).toBe(1);
  await ops.refund(a.actor, receipt.id, {
    ...refund,
    idempotencyKey: randomUUID(),
    amountCents: 2000,
  });
  expect(
    (await campaigns.list(a.actor)).campaigns.find((x) => x.id === c.row.id)
      ?.netManualCents,
  ).toBe(0);
});
it('does not treat prepaid Gift Card funding or internal redemption as new campaign cash', async () => {
  const { c, request } = await attributed(),
    customer = await db.customerProfile.findFirstOrThrow({
      where: { companyId: a.company.id },
    });
  await ops.cashOpen(a.actor, { openingCents: 0 });
  const funding = await gifts.sell(a.actor, {
    customerId: customer.id,
    recipientId: customer.id,
    amountCents: 3000,
    validityDays: 365,
    idempotencyKey: randomUUID(),
  });
  await ops.receive(a.actor, funding.id, payment(3000));
  await ops.finalize(a.actor, funding.id);
  const card = await db.posGiftCard.findFirstOrThrow({
      where: { companyId: a.company.id },
    }),
    { code } = await gifts.code(a.actor, card.id),
    sale = await ops.openSale(a.actor, {
      idempotencyKey: randomUUID(),
      bookingRequestId: request.id,
    });
  await gifts.redeem(a.actor, sale.id, {
    code,
    amountCents: 1000,
    idempotencyKey: randomUUID(),
  });
  await ops.receive(a.actor, sale.id, payment(2000));
  await finish(sale);
  let row = (await campaigns.list(a.actor)).campaigns.find(
    (x) => x.id === c.row.id,
  )!;
  expect(row).toMatchObject({
    manualReceivedCents: 2000,
    giftRedeemedCents: 1000,
    netManualCents: 2000,
  });
  const redemption = await db.posReceipt.findFirstOrThrow({
    where: { saleId: sale.id, method: 'GIFT_CARD' },
  });
  await ops.refund(a.actor, redemption.id, {
    idempotencyKey: randomUUID(),
    amountCents: 500,
    confirmed: true,
    reason: 'QA return to gift balance',
  });
  row = (await campaigns.list(a.actor)).campaigns.find(
    (x) => x.id === c.row.id,
  )!;
  expect(row).toMatchObject({
    netManualCents: 2000,
    giftRedeemedCents: 1000,
    giftRestoredCents: 500,
  });
});
it('supports accountant read-only, checks member scope, preserves attribution history and paginates all campaigns', async () => {
  const c = await campaign(),
    user = await db.user.create({
      data: {
        name: 'QA accountant',
        email: randomUUID() + '@qa.invalid',
        passwordHash: 'not-login',
      },
    }),
    member = await db.membership.create({
      data: { companyId: a.company.id, userId: user.id, role: 'ACCOUNTANT' },
    }),
    accountant = {
      companyId: a.company.id,
      userId: user.id,
      membershipId: member.id,
      role: 'ACCOUNTANT',
    };
  expect((await campaigns.list(accountant)).entitled).toBe(true);
  await expect(
    campaigns.create(accountant, { ...c.input, idempotencyKey: randomUUID() }),
  ).rejects.toThrow();
  await expect(
    campaigns.list({ ...a.actor, companyId: b.company.id }),
  ).rejects.toThrow();
  const keys = Array.from({ length: 52 }, () => randomUUID());
  await db.campaign.createMany({
    data: keys.map((id) => ({
      id,
      companyId: a.company.id,
      code: randomBytes(16).toString('hex'),
      name: 'QA paged',
      idempotencyKey: randomUUID(),
      requestHash: 'qa',
      utmSource: 'qa',
      utmMedium: 'qa',
      utmCampaign: 'qa',
    })),
  });
  const first = await campaigns.list(a.actor),
    second = await campaigns.list(a.actor, { cursor: first.nextCursor });
  expect(first.campaigns).toHaveLength(50);
  expect(second.campaigns).toHaveLength(3);
  expect(
    new Set([...first.campaigns, ...second.campaigns].map((x) => x.id)).size,
  ).toBe(53);
  const request = await bookings.request(a.company.slug, {
      ...payload(),
      attribution: { consent: true, code: c.row.code },
    }),
    admin = await db.user.create({
      data: {
        name: 'QA admin',
        email: randomUUID() + '@qa.invalid',
        passwordHash: 'not-login',
        isSuperAdmin: true,
      },
    });
  await expect(
    new CompaniesService(db as never).remove(
      a.company.id,
      { confirmationName: a.company.name },
      admin.id,
    ),
  ).rejects.toThrow('COMPANY_FINANCIAL_HISTORY_PRESERVED');
  expect(
    await db.bookingAttribution.count({ where: { requestId: request.id } }),
  ).toBe(1);
});
