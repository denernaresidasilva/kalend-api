import { StripeAdapter } from '../src/billing/adapters/stripe.adapter.js';
import { SaasAmendmentsService } from '../src/billing/saas-amendments.service.js';
import { PaymentsService } from '../src/billing/payments.service.js';
import { EntitlementsService } from '../src/billing/entitlements.service.js';
import { nativeTarget } from './support/native-postgres.js';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { assertCheckoutCapacity } from '../src/billing/plan-capacity.js';
import { LifecycleService } from '../src/billing/lifecycle.service.js';
import { WebhookProcessor } from '../src/billing/webhook-processor.service.js';
import { createAdminGrant } from '../src/billing/admin-grant.js';
import { entitledWhere } from '../src/billing/commercial-policy.js';
import { nextPeriod } from '../src/common/period.js';
import { CommunicationEngine } from '../src/communication/engine.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import { SecretVault } from '../src/billing/secret-vault.js';

const { connectionString: url, directory } = nativeTarget();
const pool = new Pool({ connectionString: url, max: 6 });
const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: url, max: 6 }),
});
const processor = new WebhookProcessor(db as never, {} as never, {} as never);
let companyId: string, planId: string, adminId: string;
const start = new Date(Date.now() - 1000);
const end = nextPeriod(start, 'MONTHLY');
async function payment(subscriptionId?: string, from = start) {
  const sub = subscriptionId
    ? { id: subscriptionId }
    : await db.subscription.create({
        data: {
          companyId,
          planId,
          gateway: 'STRIPE',
          environment: 'SANDBOX',
          status: 'PENDING',
        },
      });
  return db.payment.create({
    data: {
      companyId,
      planId,
      subscriptionId: sub.id,
      gateway: 'STRIPE',
      environment: 'SANDBOX',
      status: 'PENDING',
      amountCents: 199,
      periodStart: from,
      periodEnd: nextPeriod(from, 'MONTHLY'),
      externalPaymentId: randomUUID(),
      creationState: 'CREATED',
    },
  });
}
type Payment = Awaited<ReturnType<typeof payment>>;
function event(
  p: Payment,
  status: 'APPROVED' | 'REFUNDED' | 'OVERDUE' | 'FAILED',
  id = `${p.id}:${status}`,
  refundedAmountCents?: number,
) {
  return processor.processVerified('STRIPE', {
    eventId: id,
    type: status,
    status,
    externalPaymentId: p.externalPaymentId!,
    externalReference: p.id,
    environment: 'SANDBOX',
    amountCents: 199,
    currency: 'BRL',
    ...(refundedAmountCents === undefined
      ? {}
      : { refundedAmountCents, externalRefundId: id }),
  });
}
const access = () =>
  db.subscription.count({ where: entitledWhere(companyId, new Date()) });
beforeAll(async () => {
  const { rows } = await pool.query('SHOW data_directory');
  if (rows[0].data_directory !== directory) throw Error('WRONG_CLUSTER');
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const version = await pool.query('SELECT version()');
  console.log('NATIVE_VERSION', version.rows[0].version);
  for (const name of (await readdir('prisma/migrations')).sort())
    if (name !== 'migration_lock.toml')
      await pool.query(
        await readFile(`prisma/migrations/${name}/migration.sql`, 'utf8'),
      );
}, 120000);
beforeEach(async () => {
  await pool.query('TRUNCATE "Company", "User", "Plan" CASCADE');
  companyId = (
    await db.company.create({
      data: { name: 'Native QA', slug: randomUUID(), status: 'ACTIVE' },
    })
  ).id;
  planId = (
    await db.plan.create({
      data: { name: 'QA', code: randomUUID(), monthlyPriceCents: 199 },
    })
  ).id;
  adminId = (
    await db.user.create({
      data: {
        name: 'QA',
        email: `${randomUUID()}@example.test`,
        passwordHash: 'unused',
        isSuperAdmin: true,
      },
    })
  ).id;
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw Error('EXTERNAL_NETWORK_FORBIDDEN');
    }),
  );
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await db.$disconnect();
  await pool.end();
});

it('proves independent native backends and an overlapping FOR UPDATE lock wait', async () => {
  const p = await payment();
  const a = await pool.connect();
  const b = await pool.connect();
  try {
    const pa = (await a.query('SELECT pg_backend_pid() pid')).rows[0].pid;
    const pb = (await b.query('SELECT pg_backend_pid() pid')).rows[0].pid;
    expect(pa).not.toBe(pb);
    await a.query('BEGIN');
    await b.query('BEGIN');
    await a.query('SELECT id FROM "Subscription" WHERE id=$1 FOR UPDATE', [
      p.subscriptionId,
    ]);
    const waiting = b.query(
      'SELECT id FROM "Subscription" WHERE id=$1 FOR UPDATE',
      [p.subscriptionId],
    );
    let blocked = false;
    for (let i = 0; i < 100; i++) {
      const state = await pool.query('SELECT pg_blocking_pids($1) blockers', [
        pb,
      ]);
      if (state.rows[0].blockers.includes(pa)) {
        blocked = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(blocked).toBe(true);
    await writeFile(`${directory}/lock-evidence.json`, JSON.stringify({ backendPids: [pa, pb], blocked, poolMax: 6 }));
    console.log('LOCK_BACKENDS', { pa, pb, blocked });
    await a.query('COMMIT');
    await waiting;
    await b.query('COMMIT');
  } finally {
    await a.query('ROLLBACK');
    await b.query('ROLLBACK');
    a.release();
    b.release();
  }
});
it('duplicate concurrent webhook claims commit one payment proof and one communication event', async () => {
  const p = await payment();
  await Promise.all([event(p, 'APPROVED'), event(p, 'APPROVED')]);
  expect(await db.webhookEvent.count({ where: { status: 'PROCESSED' } })).toBe(
    1,
  );
  expect(await db.paymentEvidence.count()).toBe(1);
  expect(await db.subscriptionEntitlement.count()).toBe(1);
  expect(
    await db.globalCommunicationOutbox.count({
      where: { event: 'PAYMENT_APPROVED' },
    }),
  ).toBe(1);
});
it('different simultaneous approvals for the same payment remain idempotent', async () => {
  const p = await payment();
  await Promise.all([event(p, 'APPROVED', 'a'), event(p, 'APPROVED', 'b')]);
  expect(await db.paymentEvidence.count()).toBe(1);
  expect(await db.subscriptionEntitlement.count()).toBe(1);
});
it('two paid proofs of the same interval never multiply access periods', async () => {
  const p = await payment();
  const q = await payment(p.subscriptionId!);
  await Promise.all([event(p, 'APPROVED'), event(q, 'APPROVED')]);
  expect(await db.subscriptionEntitlement.count()).toBe(1);
  expect(await db.paymentEvidence.count()).toBe(2);
  expect(
    await db.paymentEvidence.count({
      where: { financialReviewRequired: true },
    }),
  ).toBeGreaterThan(0);
  expect(
    (
      await db.subscription.findUniqueOrThrow({
        where: { id: p.subscriptionId! },
      })
    ).currentPeriodEnd,
  ).toEqual(end);
});
it('concurrent adjacent renewals preserve the furthest legitimate boundary', async () => {
  const p = await payment();
  const q = await payment(p.subscriptionId!, end);
  await Promise.all([event(p, 'APPROVED'), event(q, 'APPROVED')]);
  expect(await db.subscriptionEntitlement.count()).toBe(2);
  expect(
    (
      await db.subscription.findUniqueOrThrow({
        where: { id: p.subscriptionId! },
      })
    ).currentPeriodEnd,
  ).toEqual(q.periodEnd);
});
it('overlapping payments retain union coverage and flag finance review', async () => {
  const p = await payment();
  const q = await payment(
    p.subscriptionId!,
    new Date(start.getTime() + 86400000),
  );
  await Promise.all([event(p, 'APPROVED'), event(q, 'APPROVED')]);
  expect(await access()).toBe(1);
  expect(
    await db.paymentEvidence.count({
      where: { financialReviewRequired: true },
    }),
  ).toBeGreaterThan(0);
});
it('concurrent refunds of alternative proofs remove paid access without deleting history', async () => {
  const p = await payment();
  const q = await payment(p.subscriptionId!);
  await event(p, 'APPROVED');
  await event(q, 'APPROVED');
  await Promise.all([event(p, 'REFUNDED'), event(q, 'REFUNDED')]);
  expect(await access()).toBe(0);
  expect(await db.payment.count()).toBe(2);
});
it('partial refund concurrent with a second approval preserves only valid coverage', async () => {
  const p = await payment();
  const q = await payment(p.subscriptionId!);
  await event(p, 'APPROVED');
  await Promise.all([
    event(p, 'REFUNDED', 'partial', 50),
    event(q, 'APPROVED'),
  ]);
  expect(await access()).toBe(1);
  expect(
    await db.paymentEvidence.count({
      where: { financialReviewRequired: true },
    }),
  ).toBeGreaterThan(0);
});
it.each(['FAILED', 'OVERDUE'] as const)(
  'never-paid %s does not gain grace',
  async (status) => {
    const p = await payment();
    await event(p, status);
    expect(await access()).toBe(0);
    expect(await db.subscriptionEntitlement.count()).toBe(0);
  },
);
it('administrative grant creation and payment reversal retain only the explicit grant', async () => {
  const p = await payment();
  await event(p, 'APPROVED');
  const [grant] = await Promise.all([
    db.$transaction((tx) =>
      createAdminGrant(tx, adminId, p.subscriptionId!, start, end),
    ),
    event(p, 'REFUNDED'),
  ]);
  expect(await access()).toBe(1);
  await db.subscriptionEntitlement.update({
    where: { id: grant.id },
    data: { revokedAt: new Date(), revokedById: adminId },
  });
  expect(await access()).toBe(0);
});
it('replayed approval after chargeback cannot create a second entitlement', async () => {
  const p = await payment();
  await event(p, 'APPROVED');
  await event(p, 'REFUNDED');
  await event(p, 'APPROVED');
  expect(await access()).toBe(0);
  expect(await db.subscriptionEntitlement.count()).toBe(1);
});
it('duplicate concurrent grant revocations remain successful and preserve the actor', async () => {
  const p = await payment();
  const grant = await db.$transaction((tx) =>
    createAdminGrant(tx, adminId, p.subscriptionId!, start, end),
  );
  const { CompaniesService } =
    await import('../src/companies/companies.service.js');
  const companies = new CompaniesService(db as never);
  await Promise.all([
    companies.revokeAdministrativeGrant(companyId, grant.id, adminId),
    companies.revokeAdministrativeGrant(companyId, grant.id, adminId),
  ]);
  const revoked = await db.subscriptionEntitlement.findUniqueOrThrow({
    where: { id: grant.id },
  });
  expect(revoked.revokedById).toBe(adminId);
  expect(revoked.revokedAt).not.toBeNull();
  expect(await access()).toBe(0);
});
it('grant revocation racing a legitimate approval preserves the paid right', async () => {
  const p = await payment();
  const grant = await db.$transaction((tx) =>
    createAdminGrant(tx, adminId, p.subscriptionId!, start, end),
  );
  const { CompaniesService } =
    await import('../src/companies/companies.service.js');
  await Promise.all([
    new CompaniesService(db as never).revokeAdministrativeGrant(
      companyId,
      grant.id,
      adminId,
    ),
    event(p, 'APPROVED'),
  ]);
  expect(await access()).toBe(1);
  expect(await db.paymentEvidence.count({ where: { status: 'APPLIED' } })).toBe(
    1,
  );
});
it('a new payment after full refund recovers the same right without duplicating periods', async () => {
  const p = await payment();
  await event(p, 'APPROVED');
  await event(p, 'REFUNDED');
  expect(await access()).toBe(0);
  const q = await payment(p.subscriptionId!);
  await Promise.all([
    event(q, 'APPROVED', 'recovery-a'),
    event(q, 'APPROVED', 'recovery-b'),
  ]);
  expect(await access()).toBe(1);
  expect(await db.subscriptionEntitlement.count()).toBe(1);
  expect(await db.paymentEvidence.count()).toBe(2);
});
it('approval racing full refund of the same payment cannot resurrect refunded access', async () => {
  const p = await payment();
  await event(p, 'APPROVED');
  await Promise.all([
    event(p, 'APPROVED', 'late-approval'),
    event(p, 'REFUNDED'),
  ]);
  expect(await access()).toBe(0);
  expect(
    (await db.payment.findUniqueOrThrow({ where: { id: p.id } })).status,
  ).toBe('REFUNDED');
});
it('chargeback racing an alternative refund revokes every affected paid proof', async () => {
  const p = await payment();
  const q = await payment(p.subscriptionId!);
  await event(p, 'APPROVED');
  await event(q, 'APPROVED');
  await Promise.all([
    processor.processVerified('STRIPE', {
      eventId: 'chargeback', type: 'CHARGEBACK', status: 'FAILED',
      externalPaymentId: p.externalPaymentId!, externalReference: p.id,
      environment: 'SANDBOX', amountCents: 199, currency: 'BRL',
    }),
    event(q, 'REFUNDED'),
  ]);
  expect(await access()).toBe(0);
  expect(await db.paymentEvidence.count({ where: { status: 'REVOKED' } })).toBe(2);
  expect(await db.payment.count()).toBe(2);
});

it('delivers a concurrent SaaS approval once through the scoped worker and honors subsequent company opt-out', async () => {
  vi.stubEnv('GATEWAY_ENCRYPTION_KEY', randomBytes(32).toString('hex'));
  const owner = await db.user.create({ data: {
    name: 'Owner Fixture', email: 'owner-billing@example.test', passwordHash: 'unused',
  } });
  await db.membership.create({ data: { companyId, userId: owner.id, role: 'OWNER' } });
  const cfg = await db.globalCommunicationProvider.create({ data: {
    provider: 'SMTP', environment: 'SANDBOX', enabled: true, config: {},
  } });
  await db.globalCommunicationTemplate.create({ data: {
    channel: 'EMAIL', event: 'PAYMENT_APPROVED', provider: 'SMTP', enabled: true,
    content: { subject: 'Pagamento recebido', text: 'Olá {{nome}}, recebemos {{valor}}.' },
  } });
  const send = vi.fn().mockResolvedValue('local-transport-receipt');
  const engine = new CommunicationEngine(db as never, new SecretVault(), {
    resolveProvider: async () => 'SMTP',
    deliveryEnvironment: async () => cfg.environment,
    context: async () => ({ row: cfg, deliveryEnvironment: cfg.environment, config: {}, secret: {} }),
  } as never, { get: () => ({ send }) } as never);
  const notifications = new NotificationsService(db as never);
  const scope = { companyIds: [companyId] };
  const first = await payment();
  await Promise.all([event(first, 'APPROVED', 'approval-a'), event(first, 'APPROVED', 'approval-b')]);
  await notifications.ingest(scope);
  await engine.expand(scope);
  await Promise.all([engine.processOne(scope), engine.processOne(scope)]);
  expect(send).toHaveBeenCalledExactlyOnceWith({}, {}, expect.objectContaining({
    to: owner.email, subject: 'Pagamento recebido',
  }));
  expect(await db.notification.count({ where: { companyId, userId: owner.id, title: 'Pagamento recebido' } })).toBe(1);
  const accepted = await db.globalCommunicationDelivery.findFirstOrThrow({ where: {
    outbox: { companyId, businessKey: `PAYMENT_APPROVED:${first.id}` },
  } });
  expect(accepted).toMatchObject({ status: 'ACCEPTED', attempts: 1, providerMessageId: 'local-transport-receipt', payloadEncrypted: null });

  const second = await payment(first.subscriptionId!);
  await event(second, 'APPROVED');
  await notifications.ingest(scope);
  await engine.expand(scope);
  await db.companyCommunicationTemplate.create({ data: {
    companyId, channel: 'EMAIL', event: 'PAYMENT_APPROVED', enabled: false, content: {},
  } });
  await expect(engine.processOne(scope)).resolves.toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  expect(await db.globalCommunicationDelivery.findFirstOrThrow({ where: {
    outbox: { companyId, businessKey: `PAYMENT_APPROVED:${second.id}` },
  } })).toMatchObject({ status: 'SKIPPED', lastError: 'AUTHORIZATION_OR_CONFIGURATION_CHANGED', payloadEncrypted: null });
});


it('reconciles a recurring SaaS contract once and recovers the independent one-off payment', async () => {
  const checkout = await payment();
  const contract = await db.subscription.update({
    where: { id: checkout.subscriptionId! },
    data: { externalSubscriptionId: 'sub_native', expectedAmountCents: 199 },
  });
  await db.payment.update({
    where: { id: checkout.id },
    data: { recurring: true, createdAt: new Date(0), externalCheckoutId: 'checkout_native' },
  });
  const invoice = await payment(contract.id, end);
  await db.payment.update({ where: { id: invoice.id }, data: { recurring: true } });
  const oneOff = await payment(contract.id);
  const wrongEnvironment = await payment(contract.id);
  await db.payment.update({
    where: { id: wrongEnvironment.id },
    data: { environment: 'PRODUCTION' },
  });

  const recovered = {
    eventId: 'recovered',
    status: 'APPROVED' as const,
    type: 'payment',
    externalPaymentId: oneOff.externalPaymentId!,
    externalReference: oneOff.id,
    environment: 'SANDBOX' as const,
    amountCents: 199,
    currency: 'BRL',
  };
  const reconcile = vi.fn().mockImplementation(({ paymentId }) =>
    paymentId === checkout.id
      ? [{ ...recovered, eventId: 'foreign-reference', externalPaymentId: 'unbound',
          externalReference: undefined }, { ...recovered, eventId: 'sandbox-mismatch',
          environment: 'PRODUCTION' }, recovered]
      : [recovered],
  );
  const lifecycle = new LifecycleService(
    db as never,
    { get: () => ({ reconcile }) } as never,
    { context: async () => ({ environment: 'SANDBOX' }) } as never,
    processor,
  );

  expect(await lifecycle.reconcile()).toMatchObject({
    paymentsChecked: 1, paymentsFailed: 2, eventsFailed: 2,
  });
  expect(reconcile).toHaveBeenCalledTimes(2);
  expect(reconcile.mock.calls.map(([input]) => input)).toEqual(expect.arrayContaining([
    { paymentId: checkout.id, externalPaymentId: null,
      externalCheckoutId: 'checkout_native', externalSubscriptionId: 'sub_native' },
    { paymentId: oneOff.id, externalPaymentId: oneOff.externalPaymentId,
      externalCheckoutId: null, externalSubscriptionId: null },
  ]));
  expect(await access()).toBe(1);
  expect(await db.webhookEvent.count({ where: { externalEventId: 'recovered' } })).toBe(1);
  expect(await db.webhookEvent.count({ where: { externalEventId: 'sandbox-mismatch' } })).toBe(0);
  expect(await db.paymentEvidence.count({ where: { paymentId: oneOff.id } })).toBe(1);
});


it('checks destination quotas against current tenant resources without deactivating them', async () => {
  const other = await db.company.create({ data: { name: 'Independent QA', slug: randomUUID() } });
  const professional = await db.user.create({
    data: { name: 'Professional', email: randomUUID() + '@example.test', passwordHash: 'unused' },
  });
  const seat = await db.membership.create({
    data: { companyId, userId: professional.id, role: 'PROFESSIONAL' },
  });
  await db.membership.create({
    data: { companyId: other.id, userId: professional.id, role: 'PROFESSIONAL' },
  });
  await db.membership.create({
    data: { companyId, userId: adminId, role: 'PROFESSIONAL', isActive: false },
  });

  const plan = { maxProfessionals: 1, maxClients: null, maxUnits: 1, features: [] };
  await expect(assertCheckoutCapacity(db, companyId, plan)).resolves.toBeUndefined();
  await expect(assertCheckoutCapacity(db, companyId, { ...plan, maxProfessionals: 0 }))
    .rejects.toMatchObject({
      response: { code: 'CHECKOUT_PLAN_CAPACITY_EXCEEDED',
        limits: [{ feature: 'professionals', current: 1, limit: 0 }] },
    });
  expect((await db.membership.findUnique({ where: { id: seat.id } }))?.isActive).toBe(true);
  expect(await db.payment.count()).toBe(0);
});


it('retains the paid term after scheduled SaaS cancellation and grants no grace beyond it', async () => {
  const p = await payment();
  await event(p, 'APPROVED');
  const id = p.subscriptionId!;
  await db.subscription.update({ where: { id }, data: { cancelAtPeriodEnd: true } });
  expect(await access()).toBe(1);

  const deadline = p.periodEnd!;
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date(deadline.getTime() + 1));
    const lifecycle = new LifecycleService(db as never, {} as never, {} as never, processor);
    const result = await lifecycle.reconcile();
    expect(result.expired).toBe(1);
    expect(await db.subscription.findUnique({ where: { id } })).toMatchObject({
      status: 'CANCELED', canceledAt: deadline, graceEndsAt: null,
    });
    expect(await access()).toBe(0);
    expect((await db.company.findUnique({ where: { id: companyId } }))?.status).toBe('SUSPENDED');
  } finally {
    vi.useRealTimers();
  }
});


async function amendmentFixture() {
  const base = await payment();
  await event(base, 'APPROVED');
  await db.membership.create({ data: { companyId, userId: adminId, role: 'OWNER' } });
  const config = await db.gatewayConfiguration.upsert({
    where: { gateway: 'STRIPE' }, update: {},
    create: { gateway: 'STRIPE', environment: 'SANDBOX', status: 'CONNECTED', enabled: true },
  });
  const provider = { createCharge: vi.fn(async ({ paymentId }: { paymentId: string }) => ({
    externalPaymentId: 'pi_' + paymentId, externalCheckoutId: 'cs_' + paymentId,
    checkoutUrl: 'https://checkout.stripe.com/test',
  })) };
  const registry = { get: () => provider } as never;
  const gateways = {
    context: async () => ({ environment: 'SANDBOX', configurationVersion: config.updatedAt, webhookSecret: 'fixture-only' }),
    get: async () => ({ enabled: true, configured: true, webhookConfigured: true, capabilities: { checkout: true }, status: 'CONNECTED', environment: 'SANDBOX' }),
  } as never;
  const service = new SaasAmendmentsService(db as never, gateways, registry,
    new PaymentsService(db as never, registry, gateways));
  const rights = new EntitlementsService(db as never);
  return { service, provider, rights, base };
}

async function applyAmendment(p: { id: string; amountCents: number; externalPaymentId: string | null },
  status: 'APPROVED' | 'FAILED' | 'REFUNDED' | 'CANCELED') {
  return processor.processVerified('STRIPE', {
    eventId: `${p.id}:${status}`, type: 'payment_intent', environment: 'SANDBOX',
    externalPaymentId: p.externalPaymentId!, externalReference: p.id,
    amountCents: p.amountCents, currency: 'BRL', status,
  });
}

async function approveAmendmentThroughSignedWebhook(p: { id: string; amountCents: number; externalPaymentId: string | null }) {
  const adapter = new StripeAdapter();
  const event = {
    id: 'evt_amendment', type: 'payment_intent.succeeded', livemode: false,
    data: { object: { id: p.externalPaymentId } },
  };
  const raw = Buffer.from(JSON.stringify(event));
  const secret = 'isolated-test-webhook-secret';
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex');
  vi.spyOn(adapter, 'getPayment').mockResolvedValue({
    eventId: 'verified-fixture', type: 'payment_intent', environment: 'SANDBOX',
    externalPaymentId: p.externalPaymentId!, externalReference: p.id,
    amountCents: p.amountCents, currency: 'BRL', status: 'APPROVED',
  });
  const webhook = new WebhookProcessor(db as never, { get: () => adapter } as never,
    { context: async () => ({ environment: 'SANDBOX', webhookSecret: secret }) } as never);
  const headers = { 'stripe-signature': `t=${timestamp},v1=${digest}` };
  await expect(webhook.receive('STRIPE', Buffer.from(raw + '\n'), headers)).rejects.toThrow();
  await webhook.receive('STRIPE', raw, headers);
  await webhook.receive('STRIPE', raw, headers);
}

it('funds SaaS addon capacity only once, isolates failures and revokes a fully refunded addon', async () => {
  vi.stubEnv('SAAS_AMENDMENTS_SANDBOX', 'true');
  try {
    const { service, provider, rights, base } = await amendmentFixture();
    await db.plan.update({ where: { id: planId }, data: { maxProfessionals: 1 } });
    const offer = await service.saveOffer(adminId, planId, {
      code: 'extra_pro', name: 'Profissional adicional', resource: 'PROFESSIONALS',
      billingInterval: 'MONTHLY', unitPriceCents: 1500, maxQuantity: 4,
    });
    const selection = { kind: 'ADDON', offerId: offer.id, quantity: 2 };
    const quote = await service.quote(companyId, selection);
    expect(quote.endsAt).toEqual(base.periodEnd);
    const input = { ...selection, idempotencyKey: 'same-order', expectedAmountCents: quote.amountCents };
    const purchase = await service.checkout(companyId, input);
    expect((await service.checkout(companyId, input)).id).toBe(purchase.id);
    expect(provider.createCharge).toHaveBeenCalledOnce();
    expect((await rights.current(companyId)).plan.maxProfessionals).toBe(1);
    await applyAmendment(purchase, 'FAILED');
    await expect(service.checkout(companyId, { ...input, idempotencyKey: 'another-order' }))
      .rejects.toThrow('CHECKOUT_ALREADY_PENDING');
    expect((await rights.current(companyId)).plan.maxProfessionals).toBe(1);
    await approveAmendmentThroughSignedWebhook(purchase);
    expect((await rights.current(companyId)).plan.maxProfessionals).toBe(3);
    expect(await db.paymentEvidence.count({ where: { subscriptionId: base.subscriptionId! } })).toBe(1);
    const row = await db.saasAmendment.findUniqueOrThrow({ where: { paymentId: purchase.id } });
    await service.cancel(companyId, row.id);
    expect((await rights.current(companyId)).plan.maxProfessionals).toBe(3);
    await applyAmendment(purchase, 'REFUNDED');
    expect((await rights.current(companyId)).plan.maxProfessionals).toBe(1);
    expect(await access()).toBe(1);
  } finally { vi.unstubAllEnvs(); }
});

it('preserves the purchased plan during a prorated upgrade and a prepaid next-period change', async () => {
  vi.stubEnv('SAAS_AMENDMENTS_SANDBOX', 'true');
  try {
    const { service, rights, base } = await amendmentFixture();
    await db.plan.update({ where: { id: planId }, data: { maxProfessionals: 2 } });
    const target = await db.plan.create({ data: { code: randomUUID(), name: 'New offer',
      monthlyPriceCents: 399, maxProfessionals: 3 } });
    const selection = { kind: 'UPGRADE', targetPlanId: target.id };
    const quote = await service.quote(companyId, selection);
    expect(quote.creditCents).toBeGreaterThan(0);
    expect(quote.amountCents).toBe(quote.debitCents - quote.creditCents);
    const upgrade = await service.checkout(companyId, { ...selection,
      idempotencyKey: 'upgrade', expectedAmountCents: quote.amountCents });
    expect((await rights.current(companyId)).plan.id).toBe(planId);
    await applyAmendment(upgrade, 'APPROVED');
    expect((await rights.current(companyId)).plan.id).toBe(target.id);
    await expect(db.plan.update({ where: { id: target.id }, data: { maxProfessionals: 1 } }))
      .rejects.toThrow('SaaS target plan');
    const lower = await db.plan.create({ data: { code: randomUUID(), name: 'Next offer', monthlyPriceCents: 150, maxProfessionals: 1 } });
    const next = { kind: 'NEXT_PLAN', targetPlanId: lower.id };
    const nextQuote = await service.quote(companyId, next);
    expect(nextQuote.startsAt).toEqual(base.periodEnd);
    expect(nextQuote.amountCents).toBe(150);
    const future = await service.checkout(companyId, { ...next,
      idempotencyKey: 'next-plan', expectedAmountCents: nextQuote.amountCents });
    await applyAmendment(future, 'APPROVED');
    await expect(rights.assertLimit(db, companyId, 'professionals', 1)).rejects.toMatchObject({
      response: { code: 'PLAN_LIMIT_REACHED', limit: 1 },
    });
    expect((await rights.current(companyId)).plan.id).toBe(target.id);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(base.periodEnd!);
    expect((await rights.current(companyId)).plan.id).toBe(lower.id);
  } finally { vi.useRealTimers(); vi.unstubAllEnvs(); }
});
