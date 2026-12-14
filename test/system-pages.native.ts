import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { AuthRateLimit } from '../src/auth/auth-rate-limit.service.js';
import { ACCESS_COOKIE } from '../src/auth/auth.config.js';
import { nativeTarget } from './support/native-postgres.js';
import { entitledWhere } from '../src/billing/commercial-policy.js';
import { WebhookProcessor } from '../src/billing/webhook-processor.service.js';
import { nextPeriod } from '../src/common/period.js';

const target = nativeTarget();
const pool = new Pool({ connectionString: target.connectionString });
const db = new PrismaClient({ adapter: new PrismaPg(pool) });
const origin = 'https://dev.kalend.tech';
const password = 'Native-Only-Segura-2026!';
let app: INestApplication;
let admin: string;
let planId: string;

async function login(email: string) {
  const response = await request(app.getHttpServer())
    .post('/auth/login')
    .set('Origin', origin)
    .send({ email, password })
    .expect(200);
  const cookies = response.headers['set-cookie'] as unknown as string[];
  return cookies
    .find((value) => value.startsWith(ACCESS_COOKIE + '='))!
    .split(';')[0];
}

beforeAll(async () => {
  if (
    (await pool.query('SHOW data_directory')).rows[0].data_directory !==
    target.directory
  )
    throw Error('WRONG_CLUSTER');
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  for (const migration of (await readdir('prisma/migrations')).sort())
    if (migration !== 'migration_lock.toml')
      await pool.query(
        await readFile(
          'prisma/migrations/' + migration + '/migration.sql',
          'utf8',
        ),
      );
  vi.stubEnv('AUTH_JWT_SECRET', randomBytes(32).toString('hex'));
  vi.stubEnv('AUTH_ALLOWED_ORIGINS', origin);
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw Error('EXTERNAL_NETWORK_FORBIDDEN');
    }),
  );
  await db.user.create({
    data: {
      name: 'Admin QA',
      email: 'page-admin@example.test',
      passwordHash: await bcrypt.hash(password, 12),
      isSuperAdmin: true,
    },
  });
  ({ id: planId } = await db.plan.create({
    data: {
      name: 'Plano real do catálogo',
      code: 'page-native',
      monthlyPriceCents: 1990,
      trialDays: 7,
    },
  }));
  app = (
    await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(db)
      .overrideProvider(AuthRateLimit)
      .useValue({ consume: async () => undefined })
      .compile()
  ).createNestApplication({ rawBody: true });
  await app.init();
  admin = await login('page-admin@example.test');
}, 120000);

afterAll(async () => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await app?.close();
  await db.$disconnect();
  await pool.end();
});

const get = (path: string, cookie?: string) =>
  request(app.getHttpServer())
    .get(path)
    .set('Cookie', cookie ?? '');
const write = (
  method: 'put' | 'post' | 'patch',
  path: string,
  body: string | object | undefined,
  cookie = '',
) =>
  request(app.getHttpServer())
    [method](path)
    .set('Origin', origin)
    .set('Cookie', cookie)
    .send(body);

const content = {
  title: 'Venda Kalend',
  subtitle: 'O seu negócio',
  description: 'Gestão e agenda',
  seoTitle: 'Kalend · Gestão',
  seoDescription: 'Conheça os planos',
  ctaLabel: 'Planos',
  ctaTarget: '#planos',
  image: null,
  video: null,
  benefits: [],
  features: [],
  testimonials: [],
  faq: [],
  hiddenSections: [],
};

function newSignup(patch: Record<string, unknown> = {}) {
  return {
    requestId: randomUUID(),
    companyName: 'Empresa QA',
    ownerName: 'Proprietária QA',
    email: randomUUID() + '@example.test',
    whatsapp: '+5511999999999',
    password,
    confirmPassword: password,
    planId,
    acceptTerms: true,
    marketingConsent: false,
    website: '',
    ...patch,
  };
}

it('protects writes, publishes validated content, separates drafts, restores history and correlates admin audit', async () => {
  await get('/system-pages').expect(401);
  await write('put', '/system-pages/sales', { version: 0, content }).expect(
    401,
  );
  await write(
    'put',
    '/system-pages/sales',
    { version: 0, content: { ...content, title: '<script>alert(1)</script>' } },
    admin,
  ).expect(400);
  await write(
    'put',
    '/system-pages/sales',
    { version: 0, content: { ...content, ctaTarget: '//external.test' } },
    admin,
  ).expect(400);
  await write(
    'put',
    '/system-pages/sales',
    { version: 0, content: { ...content, hiddenSections: ['pricing'] } },
    admin,
  ).expect(200);
  await write(
    'post',
    '/system-pages/sales/versions',
    { version: 1, action: 'PUBLISH' },
    admin,
  ).expect(400);
  await write(
    'put',
    '/system-pages/sales',
    { version: 1, content },
    admin,
  ).expect(200);
  expect(
    (await get('/public/system-pages/sales').expect(200)).body.content,
  ).toBeNull();
  await write(
    'post',
    '/system-pages/sales/versions',
    { version: 2, action: 'PUBLISH' },
    admin,
  ).expect(201);
  await write(
    'put',
    '/system-pages/sales',
    { version: 2, content },
    admin,
  ).expect(409);
  await write(
    'put',
    '/system-pages/sales',
    { version: 3, content: { ...content, title: 'Rascunho privado' } },
    admin,
  ).expect(200);
  expect(
    (await get('/public/system-pages/sales').expect(200)).body.content.title,
  ).toBe(content.title);
  const page = (await get('/system-pages/sales', admin).expect(200)).body.page;
  expect(page.revisions).toHaveLength(1);
  await write(
    'post',
    '/system-pages/sales/versions',
    { version: 4, action: 'UNPUBLISH' },
    admin,
  ).expect(201);
  expect((await get('/public/system-pages/sales').expect(200)).body).toEqual({
    visible: false,
    content: null,
  });
  await write(
    'post',
    '/system-pages/sales/versions',
    { version: 5, action: 'RESTORE_DRAFT', revisionId: page.revisions[0].id },
    admin,
  ).expect(201);
  const audit = (
    await get('/administrative-audit?correlationId=' + page.id, admin).expect(
      200,
    )
  ).body.entries;
  expect(audit).toHaveLength(6);
  expect(
    audit.every(
      (row: { actorId: string }) => row.actorId === page.revisions[0].actorId,
    ),
  ).toBe(true);

  const summaries = (
    await get(
      '/administrative-audit?summary=true&module=PAGES&correlationId=' +
        page.id,
      admin,
    ).expect(200)
  ).body.entries;
  expect(summaries).toHaveLength(6);
  for (const row of summaries as Array<Record<string, unknown>>) {
    expect(row.entityType).toBe('SYSTEM_PAGE');
    expect(Object.keys(row).sort()).toEqual([
      'action',
      'actorId',
      'companyId',
      'createdAt',
      'entityId',
      'entityType',
      'id',
    ]);
  }

  const owner = newSignup({ mode: 'PAID' });
  const created = (await write('post', '/auth/trial-signup', owner).expect(201))
    .body;
  expect(created.subscription).toBeNull();
  const ownerCookie = await login(owner.email);
  await get('/system-pages/logs', ownerCookie).expect(403);
  await write('post', '/system-pages/offers', {}, ownerCookie).expect(403);
  await write(
    'put',
    '/system-pages/sales',
    { version: 6, content },
    ownerCookie,
  ).expect(403);
  await write(
    'patch',
    '/plans/' + planId,
    { monthlyPriceCents: 1 },
    ownerCookie,
  ).expect(403);
  expect(
    await db.subscription.count({ where: { companyId: created.company.id } }),
  ).toBe(0);
});

it('applies the offer terms, enforces its cap with concurrency, blocks legacy bypass and expires access', async () => {
  const settings = {
    planId,
    name: 'Oferta QA',
    days: 14,
    startsAt: new Date(Date.now() - 10000).toISOString(),
    endsAt: new Date(Date.now() + 86400000).toISOString(),
    enabled: true,
    maxActivations: 1,
    endAction: 'OFFER_CHECKOUT',
    checkoutTarget: '/conta/regularizar',
  };
  await write(
    'post',
    '/system-pages/offers',
    { ...settings, requiresCard: true },
    admin,
  ).expect(400);
  const { id: offerId } = (
    await write('post', '/system-pages/offers', settings, admin).expect(201)
  ).body;
  const row = (await get('/plans/public').expect(200)).body.find(
    (value: { id: string }) => value.id === planId,
  );
  expect(row).toMatchObject({
    monthlyPriceCents: 1990,
    trialDays: 14,
    trialOffer: { id: offerId },
  });
  await write('post', '/auth/trial-signup', newSignup()).expect(403);
  const signup = newSignup({ offerId });
  const alternative = newSignup({ offerId });
  const [first, replay, competitor] = await Promise.all([
    write('post', '/auth/trial-signup', signup),
    write('post', '/auth/trial-signup', signup),
    write('post', '/auth/trial-signup', alternative),
  ]);
  const trialWon = first.status === 201 || replay.status === 201;
  const winner = trialWon ? signup : alternative;
  const result = [first, replay, competitor].find(
    (response) => response.status === 201,
  )!.body;
  expect(
    [first.status, replay.status, competitor.status].sort((a, b) => a - b),
  ).toEqual(trialWon ? [201, 201, 403] : [201, 403, 403]);
  expect(
    (await write('post', '/auth/trial-signup', winner).expect(201)).body.company
      .id,
  ).toBe(result.company.id);
  expect(
    await db.trialOffer.findUnique({ where: { id: offerId } }),
  ).toMatchObject({ activations: 1 });
  expect(
    +new Date(result.subscription.trialEndsAt) -
      +new Date(result.subscription.trialStartedAt),
  ).toBe(14 * 86400000);
  expect(
    await db.subscription.count({ where: entitledWhere(result.company.id) }),
  ).toBe(1);
  expect(
    (await get('/plans/public').expect(200)).body.find(
      (value: { id: string }) => value.id === planId,
    ).trialEnabled,
  ).toBe(false);
  const now = new Date();
  await db.subscription.update({
    where: { id: result.subscription.id },
    data: {
      trialStartedAt: new Date(+now - 86400000),
      trialEndsAt: new Date(+now - 1),
    },
  });
  expect(
    await db.subscription.count({ where: entitledWhere(result.company.id) }),
  ).toBe(0);
  const owner = await login(winner.email);
  await write(
    'post',
    '/auth/tenant',
    { companyId: result.company.id },
    owner,
  ).expect(200);
  expect(
    (await get('/billing/regularization', owner).expect(200)).body,
  ).toMatchObject({
    accessAllowed: false,
    trialExpired: true,
    checkoutTarget: '/conta/regularizar',
  });

  const start = new Date(Date.now() - 1000);
  const payment = await db.payment.create({
    data: {
      gateway: 'STRIPE',
      environment: 'SANDBOX',
      companyId: result.company.id,
      subscriptionId: result.subscription.id,
      planId,
      amountCents: 1990,
      periodStart: start,
      periodEnd: nextPeriod(start, 'MONTHLY'),
      externalPaymentId: randomUUID(),
      status: 'PENDING',
      creationState: 'CREATED',
      checkoutUrl: 'https://checkout.stripe.com/pay/fixture',
    },
  });
  const settlement = {
    eventId: randomUUID(),
    type: 'payment',
    status: 'APPROVED' as const,
    externalPaymentId: payment.externalPaymentId!,
    environment: 'SANDBOX' as const,
    amountCents: 1990,
    currency: 'BRL',
  };
  const processor = app.get(WebhookProcessor);
  await processor.processVerified('STRIPE', settlement);
  await processor.processVerified('STRIPE', settlement);
  await processor.processVerified('STRIPE', {
    ...settlement,
    eventId: randomUUID(),
  });
  expect(
    await db.subscription.count({ where: entitledWhere(result.company.id) }),
  ).toBe(1);
  const events = (
    await get(
      '/system-pages/logs?correlationId=' + winner.requestId,
      admin,
    ).expect(200)
  ).body.entries;
  expect(events.map((row: { kind: string }) => row.kind).sort()).toEqual([
    'CHECKOUT_STARTED',
    'COMPANY_CREATED',
    'PAYMENT_CONFIRMED',
    'SIGNUP_COMPLETED',
    'SUBSCRIPTION_ACTIVATED',
    'TRIAL_ACTIVATED',
    'TRIAL_CONVERTED',
  ]);
  const billing = (
    await get(
      '/system-pages/logs?module=BILLING&companyId=' + result.company.id,
      admin,
    ).expect(200)
  ).body.entries;
  expect(billing.map((row: { kind: string }) => row.kind).sort()).toEqual([
    'CHECKOUT_STARTED',
    'PAYMENT_CONFIRMED',
    'SUBSCRIPTION_ACTIVATED',
    'TRIAL_CONVERTED',
  ]);
  for (const row of billing as Array<Record<string, unknown>>) {
    expect(row.companyId).toBe(result.company.id);
    expect(Object.keys(row).sort()).toEqual([
      'companyId',
      'correlationId',
      'createdAt',
      'environment',
      'id',
      'kind',
    ]);
  }
  const otherCompany = (
    await get('/system-pages/logs?companyId=' + randomUUID(), admin).expect(200)
  ).body.entries;
  expect(otherCompany).toEqual([]);
  await get('/system-pages/logs?module=UNKNOWN', admin).expect(400);
});

it('preserves a paused offer across older code rollback', async () => {
  const offer = await db.trialOffer.findFirstOrThrow({ where: { planId } });
  const changes = {
    planId,
    name: offer.name,
    days: offer.days,
    startsAt: offer.startsAt.toISOString(),
    endsAt: offer.endsAt?.toISOString(),
    enabled: false,
    maxActivations: 1,
    endAction: offer.endAction,
    checkoutTarget: offer.checkoutTarget,
  };
  await write('put', '/system-pages/offers/' + offer.id, changes, admin).expect(
    200,
  );
  await write(
    'post',
    '/auth/trial-signup',
    newSignup({ offerId: offer.id }),
  ).expect(403);
  // Simulate the former API's writes during an artifact rollback.
  const oldCompany = randomUUID();
  const actor = await db.user.findFirstOrThrow({
    where: { isSuperAdmin: true },
  });
  await expect(
    db.$transaction(async (tx) => {
      await tx.company.create({
        data: {
          id: oldCompany,
          name: 'Legacy QA',
          slug: randomUUID(),
          status: 'TRIAL',
        },
      });
      const now = new Date();
      await tx.subscription.create({
        data: {
          companyId: oldCompany,
          planId,
          status: 'TRIALING',
          gateway: 'MANUAL',
          trialStartedAt: now,
          trialEndsAt: new Date(+now + 86400000),
        },
      });
      await tx.publicSignupConsent.create({
        data: {
          userId: actor.id,
          companyId: oldCompany,
          termsVersion: 'fixture',
          privacyVersion: 'fixture',
        },
      });
    }),
  ).rejects.toThrow();
  expect(await db.company.count({ where: { id: oldCompany } })).toBe(0);
});

it('counts only consented browser observations and deduplicates repeated submissions', async () => {
  const id = randomUUID();
  await write('post', '/public/system-pages/events', {
    kind: 'VISIT',
    id,
  }).expect(400);
  await write('post', '/public/system-pages/events', {
    kind: 'PAYMENT_CONFIRMED',
    id,
    consented: true,
  }).expect(400);
  await write('post', '/public/system-pages/events', {
    kind: 'VISIT',
    id,
    consented: true,
  }).expect(204);
  await write('post', '/public/system-pages/events', {
    kind: 'VISIT',
    id,
    consented: true,
  }).expect(204);
  const funnel = (await get('/system-pages/funnel', admin).expect(200)).body;
  expect(
    funnel.events.find((row: { kind: string }) => row.kind === 'VISIT').counts,
  ).toEqual([{ environment: null, count: 1 }]);
});

async function isolatedIdentitySignup() {
  const plan = await db.plan.create({
    data: { name: 'Plano QA da exclusão', code: randomUUID(), monthlyPriceCents: 1990, trialDays: 7 },
  });
  return {
    plan,
    signup: (patch: Record<string, unknown> = {}) => newSignup({ ...patch, planId: plan.id }),
  };
}

it('retires a global identity, reuses its normalized email and keeps its former access and trial closed', async () => {
  const { plan: planBefore, signup } = await isolatedIdentitySignup();
  const input = signup();
  const first = (await write('post', '/auth/trial-signup', input).expect(201)).body;
  const oldLogin = await request(app.getHttpServer()).post('/auth/login')
    .set('Origin', origin).send({ email: input.email, password }).expect(200);
  const oldCookies = (oldLogin.headers['set-cookie'] as unknown as string[]).map(cookie => cookie.split(';')[0]).join('; ');
  const secondCompany = await db.company.create({ data: { slug: randomUUID(), name: 'Outro vínculo QA', status: 'TRIAL' } });
  await db.membership.create({ data: { companyId: secondCompany.id, userId: first.user.id, role: 'CLIENT' } });
  const oldCustomer = await db.customerProfile.create({
    data: { companyId: secondCompany.id, userId: first.user.id, name: 'Histórico QA', email: input.email, phone: input.whatsapp },
  });
  const pendingOtherCustomer = await db.customerProfile.create({
    data: { companyId: first.company.id, name: 'Convite anterior', email: input.email },
  });
  const adminUser = await db.user.findUniqueOrThrow({ where: { email: 'page-admin@example.test' } });
  const issuingMembership = await db.membership.findFirstOrThrow({ where: { companyId: first.company.id, userId: first.user.id } });
  const oldInvite = await db.teamInvitation.create({
    data: { companyId: first.company.id, createdByMembershipId: issuingMembership.id, email: input.email,
      role: 'PROFESSIONAL', tokenHash: randomBytes(32).toString('hex'), tokenEncrypted: 'fixture', origin,
      expiresAt: new Date(Date.now() + 3600000) },
  });
  const capability = await db.customerActivation.create({
    data: { customerId: pendingOtherCustomer.id, companyId: first.company.id, createdById: adminUser.id,
      tokenHash: randomBytes(32).toString('hex'), expiresAt: new Date(Date.now() + 3600000) },
  });
  const recovery = await db.passwordRecovery.create({
    data: { userId: first.user.id, tokenHash: randomBytes(32).toString('hex'), credentialHash: 'test',
      tokenEncrypted: 'fixture', origin, expiresAt: new Date(Date.now() + 3600000) },
  });
  await write('post', '/auth/trial-signup', signup({ email: input.email.toUpperCase(), mode: 'PAID' })).expect(403);
  await request(app.getHttpServer()).delete('/users/' + first.user.id).set('Origin', origin).set('Cookie', admin)
    .send({ confirmationEmail: input.email.toUpperCase() }).expect(200);
  await get('/auth/me', oldCookies).expect(403);
  await request(app.getHttpServer()).post('/auth/refresh').set('Origin', origin).set('Cookie', oldCookies).expect(403);
  await request(app.getHttpServer()).post('/auth/login').set('Origin', origin).send({ email: input.email, password }).expect(401);

  const retired = await db.user.findUniqueOrThrow({ where: { id: first.user.id }, include: { memberships: true } });
  expect(retired.accountDeletedAt).toBeInstanceOf(Date);
  expect(retired.email).not.toBe(input.email);
  expect(retired.memberships).toHaveLength(2);
  expect(retired.memberships.every(row => !row.isActive)).toBe(true);
  expect(await db.customerProfile.findUniqueOrThrow({ where: { id: oldCustomer.id } }))
    .toMatchObject({ userId: first.user.id, email: null, phone: null });
  expect((await db.customerActivation.findUniqueOrThrow({ where: { id: capability.id } })).expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
  expect(await db.passwordRecovery.findUniqueOrThrow({ where: { id: recovery.id } }))
    .toMatchObject({ tokenEncrypted: null, deliveryStatus: 'CANCELLED' });
  expect(await db.teamInvitation.findUniqueOrThrow({ where: { id: oldInvite.id } }))
    .toMatchObject({ revokedAt: expect.any(Date), tokenEncrypted: null, deliveryStatus: 'CANCELLED' });
  await expect(db.user.update({ where: { id: first.user.id }, data: { isActive: true } })).rejects.toThrow();
  const restoredLogins = await db.authSession.findMany({ where: { userId: first.user.id } });
  expect(restoredLogins.every(row => !!row.revokedAt)).toBe(true);

  await write('post', '/auth/trial-signup', signup({ email: input.email })).expect(403);
  const second = (await write('post', '/auth/trial-signup', signup({ email: '  ' + input.email.toUpperCase() + ' ', mode: 'PAID' }))
    .expect(201)).body;
  expect(second.user.email).toBe(input.email);
  expect(second.user.id).not.toBe(first.user.id);
  expect(second.company.id).not.toBe(first.company.id);
  expect(second.subscription).toBeNull();
  expect(await db.membership.findMany({ where: { userId: second.user.id } }))
    .toMatchObject([{ companyId: second.company.id, role: 'OWNER' }]);
  expect(await db.subscription.findUnique({ where: { id: first.subscription.id } })).toMatchObject({ companyId: first.company.id });
  expect(await db.publicSignupConsent.count({ where: { userId: first.user.id } })).toBe(1);
  expect(await db.administrativeAudit.count({ where: { entityId: first.user.id, action: 'USER_DELETED' } })).toBe(1);
  await db.subscription.create({ data: { companyId: secondCompany.id, planId: planBefore.id, gateway: 'MANUAL',
    status: 'TRIALING', trialEndsAt: new Date(Date.now() + 86400000) } });
  const newProfile = await db.customerProfile.create({
    data: { companyId: secondCompany.id, name: 'Nova ficha QA', email: input.email, phone: input.whatsapp },
  });
  const newCapability = randomBytes(32).toString('hex');
  await db.customerActivation.create({ data: { companyId: secondCompany.id, customerId: newProfile.id,
    createdById: adminUser.id, tokenHash: createHash('sha256').update(newCapability).digest('hex'),
    expiresAt: new Date(Date.now() + 3600000) } });
  await write('post', '/public/booking/activate', { token: newCapability, email: input.email, password, termsAccepted: true }).expect(201);
  expect(await db.customerProfile.findUniqueOrThrow({ where: { id: newProfile.id } })).toMatchObject({ userId: second.user.id });
  expect(await db.customerProfile.findUniqueOrThrow({ where: { id: oldCustomer.id } })).toMatchObject({ userId: first.user.id });
  expect(await db.plan.findUniqueOrThrow({ where: { id: planBefore.id } })).toEqual(planBefore);
});

it('only releases the owner after deletion of the last company and retains trial usage across that deletion', async () => {
  const { signup } = await isolatedIdentitySignup();
  const former = signup({ companyName: 'Última Empresa QA' });
  const initial = (await write('post', '/auth/trial-signup', former).expect(201)).body;
  const extraCompany = await db.company.create({ data: { slug: randomUUID(), name: 'Segunda Empresa QA', status: 'TRIAL' } });
  await db.membership.create({ data: { companyId: extraCompany.id, userId: initial.user.id, role: 'OWNER' } });
  const oldCookie = await login(former.email);
  const deleteCompany = (id: string, name: string) => request(app.getHttpServer())
    .delete('/companies/' + id).set('Origin', origin).set('Cookie', admin).send({ confirmationName: name });

  await deleteCompany(extraCompany.id, extraCompany.name).expect(200);
  await get('/auth/me', oldCookie).expect(200);
  await write('post', '/auth/trial-signup', signup({ email: former.email, mode: 'PAID' })).expect(403);
  await deleteCompany(initial.company.id, initial.company.name).expect(200);
  await get('/auth/me', oldCookie).expect(403);
  await write('post', '/auth/trial-signup', signup({ email: former.email })).expect(403);
  const renewed = (await write('post', '/auth/trial-signup', signup({ email: former.email, mode: 'PAID' })).expect(201)).body;
  expect(renewed.user.id).not.toBe(initial.user.id);
  expect(renewed.subscription).toBeNull();
});
