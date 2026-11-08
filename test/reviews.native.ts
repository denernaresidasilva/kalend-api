import { readFile, readdir } from 'node:fs/promises';
import { randomUUID, randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { nativeTarget } from './support/native-postgres.js';
import { ReviewsService } from '../src/reviews/reviews.service.js';

import { OperationsService } from '../src/operations/operations.service.js';
import { EntitlementsService } from '../src/billing/entitlements.service.js';
const { connectionString, directory } = nativeTarget(),
  pool = new Pool({ connectionString, max: 6 }),
  db = new PrismaClient({
    adapter: new PrismaPg({ connectionString, max: 6 }),
  }),
  ents = new EntitlementsService(db as never),
  ops = new OperationsService(db as never, ents),
  reviews = new ReviewsService(db as never, ents, ops);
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
              code: 'verified_reviews',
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

async function client(tenant = a) {
  const user = await db.user.create({
      data: {
        name: 'QA review client',
        email: randomUUID() + '@qa.invalid',
        passwordHash: 'unused',
      },
    }),
    member = await db.membership.create({
      data: { companyId: tenant.company.id, userId: user.id, role: 'CLIENT' },
    }),
    customer = await db.customerProfile.create({
      data: { companyId: tenant.company.id, userId: user.id, name: user.name },
    });
  return {
    customer,
    actor: {
      companyId: tenant.company.id,
      userId: user.id,
      membershipId: member.id,
      role: 'CLIENT',
    },
  };
}
async function performed(c: Awaited<ReturnType<typeof client>>) {
  const sale = await ops.openSale(a.actor, {
      idempotencyKey: randomUUID(),
      customerId: c.customer.id,
    }),
    fresh = await ops.addLine(a.actor, sale.id, {
      serviceId: a.service.id,
      professionalId: a.professional.id,
    });
  await ops.lineAction(a.actor, fresh.lines[0].id, 'start');
  await ops.lineAction(a.actor, fresh.lines[0].id, 'complete');
  await ops.receive(a.actor, sale.id, {
    idempotencyKey: randomUUID(),
    amountCents: 3000,
    method: 'CASH',
    confirmed: true,
  });
  return ops.finalize(a.actor, sale.id);
}
const review = (saleId: string, extra = {}) => ({
  idempotencyKey: randomUUID(),
  saleId,
  rating: 1,
  comment: 'QA honest feedback',
  publicConsent: false,
  ...extra,
});
it('accepts a verified review once under concurrency, keeps content immutable and rejects divergent replay', async () => {
  const c = await client();
  await ops.cashOpen(a.actor, { openingCents: 0 });
  const sale = await performed(c),
    input = review(sale.id),
    [one, two] = await Promise.all([
      reviews.submit(c.actor, input),
      reviews.submit(c.actor, input),
    ]);
  expect(one.id).toBe(two.id);
  expect(await db.verifiedReview.count()).toBe(1);
  await expect(
    reviews.submit(c.actor, { ...input, rating: 5 }),
  ).rejects.toThrow('Chave');
  await expect(reviews.submit(c.actor, review(sale.id))).rejects.toThrow(
    'já avaliado',
  );
  await expect(
    db.verifiedReview.update({ where: { id: one.id }, data: { rating: 5 } }),
  ).rejects.toThrow();
  expect((await reviews.list(c.actor)).statistics).toEqual({
    count: 1,
    average: 1,
  });
});
it('keeps publication off by default, requires customer consent and never removes a moderated low rating from reputation', async () => {
  const c = await client();
  await ops.cashOpen(a.actor, { openingCents: 0 });
  const sale = await performed(c),
    one = await reviews.submit(c.actor, review(sale.id));
  await expect(reviews.reputation(a.company.slug)).rejects.toThrow();
  await reviews.configure(a.actor, { publicEnabled: true });
  expect((await reviews.reputation(a.company.slug)).count).toBe(0);
  await reviews.visibility(c.actor, one.id, { publicConsent: true });
  let publicView = await reviews.reputation(a.company.slug);
  expect(publicView).toMatchObject({ count: 1, average: 1 });
  expect(JSON.stringify(publicView)).not.toContain(c.customer.id);
  expect(JSON.stringify(publicView)).not.toContain(c.actor.userId);
  await reviews.moderate(a.actor, one.id, {
    textHidden: true,
    reason: 'QA personal data in comment',
  });
  publicView = await reviews.reputation(a.company.slug);
  expect(publicView).toMatchObject({ count: 1, average: 1 });
  expect(publicView.reviews[0]).toMatchObject({
    comment: '',
    rating: 1,
    textHidden: true,
  });
  await reviews.visibility(c.actor, one.id, { publicConsent: false });
  expect((await reviews.reputation(a.company.slug)).count).toBe(0);
});
it('rejects unfinished, other customer and cross-company sales and prevents privileged forged reviews', async () => {
  const c = await client(),
    other = await client(),
    foreign = await client(b);
  await ops.cashOpen(a.actor, { openingCents: 0 });
  const pending = await ops.openSale(a.actor, {
    idempotencyKey: randomUUID(),
    customerId: c.customer.id,
  });
  await expect(reviews.submit(c.actor, review(pending.id))).rejects.toThrow(
    'concluído',
  );
  const sale = await performed(c);
  await expect(reviews.submit(other.actor, review(sale.id))).rejects.toThrow();
  await expect(
    reviews.submit(foreign.actor, review(sale.id)),
  ).rejects.toThrow();
  await expect(reviews.submit(a.actor, review(sale.id))).rejects.toThrow();
  const row = await reviews.submit(c.actor, review(sale.id));
  await expect(
    reviews.visibility(other.actor, row.id, { publicConsent: true }),
  ).rejects.toThrow();
  await expect(
    reviews.moderate(b.actor, row.id, { textHidden: true, reason: 'QA' }),
  ).rejects.toThrow();
  expect((await reviews.list(other.actor)).sales).toHaveLength(0);
  await expect(
    reviews.list({ ...a.actor, role: 'ACCOUNTANT' }),
  ).rejects.toThrow();
});
it('revokes public availability with plan entitlement and rejects hostile payload fields', async () => {
  const c = await client();
  await ops.cashOpen(a.actor, { openingCents: 0 });
  const sale = await performed(c);
  await expect(
    reviews.submit(c.actor, review(sale.id, { rating: 6 })),
  ).rejects.toThrow();
  await expect(
    reviews.submit(c.actor, review(sale.id, { companyId: b.company.id })),
  ).rejects.toThrow();
  await reviews.configure(a.actor, { publicEnabled: true });
  await db.planFeature.updateMany({
    where: { planId: a.plan.id, code: 'verified_reviews' },
    data: { enabled: false },
  });
  await expect(reviews.reputation(a.company.slug)).rejects.toThrow();
  await expect(reviews.submit(c.actor, review(sale.id))).rejects.toThrow();
});
it('paginates complete chronological private and public history without duplicates when timestamps coincide', async () => {
  const c = await client(),
    at = new Date(),
    sales = Array.from({ length: 55 }, () => ({
      id: randomUUID(),
      companyId: a.company.id,
      customerId: c.customer.id,
      idempotencyKey: randomUUID(),
      requestHash: 'QA',
      openedById: a.actor.userId,
      finalizedAt: at,
      status: 'PAID' as const,
    }));
  await db.posSale.createMany({ data: sales });
  await db.posSaleLine.createMany({
    data: sales.map((s) => ({
      companyId: a.company.id,
      saleId: s.id,
      serviceId: a.service.id,
      professionalId: a.professional.id,
      name: 'QA performed',
      unitPriceCents: 0,
      startedAt: at,
      completedAt: at,
    })),
  });
  const rows = sales.map((s) => ({
    id: randomUUID(),
    companyId: a.company.id,
    saleId: s.id,
    customerId: c.customer.id,
    actorId: c.actor.userId,
    idempotencyKey: randomUUID(),
    requestHash: 'QA',
    rating: 3,
    comment: 'QA',
    createdAt: at,
  }));
  await db.verifiedReview.createMany({ data: rows });
  await db.reviewVisibility.createMany({
    data: rows.map((r) => ({
      reviewId: r.id,
      companyId: a.company.id,
      publicConsent: true,
    })),
  });
  await reviews.configure(a.actor, { publicEnabled: true });
  const first = await reviews.list(c.actor),
    second = await reviews.list(c.actor, { cursor: first.nextCursor! });
  expect(first.sales).toHaveLength(50);
  expect(second.sales).toHaveLength(5);
  expect(new Set([...first.sales, ...second.sales].map((s) => s.id)).size).toBe(
    55,
  );
  expect(second.nextCursor).toBeNull();
  const one = await reviews.reputation(a.company.slug),
    two = await reviews.reputation(a.company.slug, { cursor: one.nextCursor! }),
    three = await reviews.reputation(a.company.slug, {
      cursor: two.nextCursor!,
    });
  expect(one.count).toBe(55);
  expect(one.average).toBe(3);
  expect(
    new Set([...one.reviews, ...two.reviews, ...three.reviews].map((r) => r.id))
      .size,
  ).toBe(55);
  expect(three.nextCursor).toBeNull();
});
it('permits only the review owner to withdraw public consent when the paid feature is disabled without granting business access', async () => {
  const c = await client(),
    other = await client();
  await ops.cashOpen(a.actor, { openingCents: 0 });
  const sale = await performed(c),
    row = await reviews.submit(
      c.actor,
      review(sale.id, { publicConsent: true }),
    );
  await reviews.configure(a.actor, { publicEnabled: true });
  await db.planFeature.updateMany({
    where: { planId: a.plan.id, code: 'verified_reviews' },
    data: { enabled: false },
  });
  expect(
    (await reviews.personal(c.actor.userId)).entries.map((r) => r.id),
  ).toEqual([row.id]);
  expect((await reviews.personal(other.actor.userId)).entries).toHaveLength(0);
  await expect(reviews.withdraw(other.actor.userId, row.id)).rejects.toThrow();
  await reviews.withdraw(c.actor.userId, row.id);
  await reviews.withdraw(c.actor.userId, row.id);
  expect(
    (
      await db.reviewVisibility.findUniqueOrThrow({
        where: { reviewId: row.id },
      })
    ).publicConsent,
  ).toBe(false);
  expect(
    await db.administrativeAudit.count({
      where: { entityId: row.id, action: 'REVIEW_CONSENT_WITHDRAWN' },
    }),
  ).toBe(1);
  await expect(reviews.list(c.actor)).rejects.toThrow();
});
