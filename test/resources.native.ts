import { readFile, readdir } from 'node:fs/promises';
import { randomUUID, randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { nativeTarget } from './support/native-postgres.js';
import { BookingsService } from '../src/bookings/bookings.service.js';
import { OperationsService } from '../src/operations/operations.service.js';
import { EntitlementsService } from '../src/billing/entitlements.service.js';
import { ResourcesService } from '../src/resources/resources.service.js';
import { ReschedulingService } from '../src/bookings/rescheduling.service.js';
const { connectionString, directory } = nativeTarget(),
  pool = new Pool({ connectionString, max: 6 }),
  db = new PrismaClient({
    adapter: new PrismaPg({ connectionString, max: 6 }),
  }),
  ents = new EntitlementsService(db as never),
  ops = new OperationsService(db as never, ents),
  bookings = new BookingsService(db as never, ents),
  resources = new ResourcesService(db as never, ops, ents),
  rescheduling = new ReschedulingService(db as never, ops);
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
            { code: 'shared_resources', name: 'Campaign QA', enabled: true },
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

async function resource() {
  const room = await resources.create(a.actor, {
    id: randomUUID(),
    name: 'QA Room',
    kind: 'ROOM',
  });
  await resources.assign(a.actor, a.service.id, { resourceIds: [room.id] });
  return room;
}
async function second() {
  const user = await db.user.create({
      data: {
        name: 'QA second',
        email: randomUUID() + '@qa.invalid',
        passwordHash: 'unused',
      },
    }),
    member = await db.membership.create({
      data: { companyId: a.company.id, userId: user.id, role: 'PROFESSIONAL' },
    }),
    pro = await db.professionalProfile.create({
      data: {
        companyId: a.company.id,
        membershipId: member.id,
        displayName: 'QA second',
        availability: {
          create: Array.from({ length: 7 }, (_, weekday) => ({
            weekday,
            startMinute: 0,
            endMinute: 1440,
          })),
        },
      },
    });
  await db.service.update({
    where: { id: a.service.id },
    data: { professionalLinks: { create: { professionalId: pro.id } } },
  });
  return pro;
}
function otherPayload(proId: string, offset = 0) {
  const p = payload(offset);
  p.items[0].professionalId = proId;
  p.customer.email = randomUUID() + '@qa.invalid';
  p.customer.phone =
    '+5511' + String(Math.floor(Math.random() * 1e9)).padStart(9, '0');
  return p;
}
it('allows only one simultaneous request for a shared room across different professionals and clients', async () => {
  const room = await resource(),
    pro = await second(),
    p = payload(),
    other = otherPayload(pro.id),
    r = await Promise.allSettled([
      bookings.request(a.company.slug, p),
      bookings.request(a.company.slug, other),
    ]);
  expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
  expect(
    await db.bookingResourceReservation.count({
      where: { resourceId: room.id },
    }),
  ).toBe(1);
  const success = r.find(
    (x) => x.status === 'fulfilled',
  ) as PromiseFulfilledResult<Awaited<ReturnType<typeof bookings.request>>>;
  await bookings.decide(a.company.id, success.value.id, 'CONFIRMED');
  await expect(
    resources.state(a.actor, room.id, { active: false }),
  ).rejects.toThrow('agendamentos');
  await expect(
    resources.assign(a.actor, a.service.id, { resourceIds: [] }),
  ).rejects.toThrow('agendamentos');
  const date = p.items[0].startsAt.slice(0, 10),
    availability = await bookings.availability(
      a.company.slug,
      a.service.id,
      date,
      pro.id,
    );
  expect(availability.professionals[0].slots).not.toContain(
    p.items[0].startsAt,
  );
  await bookings.cancel(
    a.company.id,
    success.value.id,
    a.actor.userId,
    'QA canceled',
  );
  const next = await bookings.request(a.company.slug, otherPayload(pro.id));
  expect(next.id).toBeTruthy();
});
it('applies resource blocks to public slots, requests, approval and rescheduling without changing the booking on failure', async () => {
  const room = await resource(),
    p = payload(),
    start = p.items[0].startsAt,
    end = new Date(Date.parse(start) + 1800000).toISOString(),
    input = {
      id: randomUUID(),
      startsAt: start,
      endsAt: end,
      reason: 'QA maintenance',
    };
  await resources.block(a.actor, room.id, input);
  await expect(bookings.request(a.company.slug, p)).rejects.toThrow(
    'equipamento',
  );
  await resources.unblock(a.actor, input.id);
  const r = await bookings.request(a.company.slug, p);
  await bookings.decide(a.company.id, r.id, 'CONFIRMED');
  const item = await db.bookingRequestItem.findFirstOrThrow({
      where: { requestId: r.id },
    }),
    future = payload(1).items[0].startsAt;
  await resources.block(a.actor, room.id, {
    id: randomUUID(),
    startsAt: future,
    endsAt: new Date(Date.parse(future) + 1800000).toISOString(),
    reason: 'QA maintenance',
  });
  await expect(
    rescheduling.move(a.actor, r.id, {
      idempotencyKey: randomUUID(),
      reason: 'QA',
      items: [
        {
          itemId: item.id,
          professionalId: item.professionalId,
          startsAt: future,
        },
      ],
    }),
  ).rejects.toThrow('equipamento');
  expect(
    (
      await db.bookingRequestItem.findUniqueOrThrow({ where: { id: item.id } })
    ).startsAt.toISOString(),
  ).toBe(start);
  await expect(
    resources.block(a.actor, room.id, { ...input, id: randomUUID() }),
  ).rejects.toThrow('conflita');
});
it('rechecks an expired hold on approval and preserves immutable tenant scoped resource snapshots', async () => {
  const room = await resource(),
    p = payload(),
    r = await bookings.request(a.company.slug, p);
  await db.bookingRequest.update({
    where: { id: r.id },
    data: { holdExpiresAt: new Date(0) },
  });
  await resources.block(a.actor, room.id, {
    id: randomUUID(),
    startsAt: p.items[0].startsAt,
    endsAt: new Date(Date.parse(p.items[0].startsAt) + 1800000).toISOString(),
    reason: 'QA',
  });
  await expect(
    bookings.decide(a.company.id, r.id, 'CONFIRMED'),
  ).rejects.toThrow('equipamento');
  await expect(
    db.bookingResourceReservation.updateMany({
      where: { companyId: a.company.id },
      data: { companyId: b.company.id },
    }),
  ).rejects.toThrow();
  await expect(
    resources.assign(b.actor, b.service.id, { resourceIds: [room.id] }),
  ).rejects.toThrow();
  await expect(
    resources.state(b.actor, room.id, { active: false }),
  ).rejects.toThrow();
  await expect(
    resources.list({ ...a.actor, role: 'ACCOUNTANT' }),
  ).rejects.toThrow();
});
async function walkin(proId = a.professional.id) {
  const sale = await ops.openSale(a.actor, { idempotencyKey: randomUUID() }),
    fresh = await ops.addLine(a.actor, sale.id, {
      serviceId: a.service.id,
      professionalId: proId,
    });
  return { sale, line: fresh.lines[0] };
}
it('integrates physical occupancy with POS start, completion and cancellation while keeping prior uses immutable', async () => {
  const room = await resource(),
    pro = await second(),
    one = await walkin(),
    two = await walkin(pro.id);
  const starts = await Promise.allSettled([
    ops.lineAction(a.actor, one.line.id, 'start'),
    ops.lineAction(a.actor, two.line.id, 'start'),
  ]);
  expect(starts.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const active = await db.resourceUse.findFirstOrThrow({
      where: { companyId: a.company.id, endedAt: null },
    }),
    winner = active.lineId === one.line.id ? one : two,
    loser = active.lineId === one.line.id ? two : one;
  await expect(
    resources.state(a.actor, room.id, { active: false }),
  ).rejects.toThrow('em uso');
  await expect(
    resources.assign(a.actor, a.service.id, { resourceIds: [] }),
  ).rejects.toThrow('em uso');
  await ops.lineAction(a.actor, winner.line.id, 'complete');
  await ops.lineAction(a.actor, winner.line.id, 'complete');
  await ops.lineAction(a.actor, loser.line.id, 'start');
  expect(
    await db.resourceUse.count({
      where: { companyId: a.company.id, endedAt: null },
    }),
  ).toBe(1);
  await ops.cancel(a.actor, loser.sale.id, { reason: 'QA cancel attendance' });
  expect(
    await db.resourceUse.count({
      where: { companyId: a.company.id, endedAt: null },
    }),
  ).toBe(0);
  expect(
    await db.resourceUse.count({ where: { companyId: a.company.id } }),
  ).toBe(2);
  await expect(
    db.resourceUse.updateMany({
      where: { companyId: a.company.id },
      data: { endedAt: new Date() },
    }),
  ).rejects.toThrow('closing');
  await expect(
    db.resourceUse.deleteMany({ where: { companyId: a.company.id } }),
  ).rejects.toThrow('immutable');
});
it('prevents physical double use even after an estimate expires and enforces the active uniqueness in PostgreSQL', async () => {
  const room = await resource(),
    pro = await second(),
    one = await walkin(),
    two = await walkin(pro.id),
    now = new Date();
  await db.posSaleLine.update({
    where: { id: one.line.id },
    data: { startedAt: new Date(now.getTime() - 7200000) },
  });
  await db.resourceUse.create({
    data: {
      companyId: a.company.id,
      lineId: one.line.id,
      resourceId: room.id,
      startsAt: new Date(now.getTime() - 7200000),
      expectedEndsAt: new Date(now.getTime() - 3600000),
    },
  });
  await expect(ops.lineAction(a.actor, two.line.id, 'start')).rejects.toThrow(
    'em uso',
  );
  await expect(
    db.resourceUse.create({
      data: {
        companyId: a.company.id,
        lineId: two.line.id,
        resourceId: room.id,
        startsAt: now,
        expectedEndsAt: new Date(now.getTime() + 1800000),
      },
    }),
  ).rejects.toThrow();
  await ops.lineAction(a.actor, one.line.id, 'complete');
  await ops.lineAction(a.actor, two.line.id, 'start');
  expect(await db.resourceUse.count({ where: { endedAt: null } })).toBe(1);
});
it('accounts for walk-in occupancy in public booking requests and respects resource maintenance before POS starts', async () => {
  const room = await resource(),
    pro = await second(),
    one = await walkin(),
    now = new Date(),
    block = await resources.block(a.actor, room.id, {
      id: randomUUID(),
      startsAt: new Date(now.getTime() - 1000).toISOString(),
      endsAt: new Date(now.getTime() + 1800000).toISOString(),
      reason: 'QA maintenance',
    });
  await expect(ops.lineAction(a.actor, one.line.id, 'start')).rejects.toThrow(
    'reservado',
  );
  await resources.unblock(a.actor, block.id);
  await ops.lineAction(a.actor, one.line.id, 'start');
  const request = otherPayload(pro.id);
  request.items[0].startsAt = new Date(Date.now() + 300000).toISOString();
  await expect(bookings.request(a.company.slug, request)).rejects.toThrow(
    'equipamento',
  );
  await ops.lineAction(a.actor, one.line.id, 'complete');
  expect((await bookings.request(a.company.slug, request)).id).toBeTruthy();
});
