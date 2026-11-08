import { readFile, readdir } from 'node:fs/promises';
import { randomUUID, randomBytes } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { nativeTarget } from './support/native-postgres.js';
import { TeamService } from '../src/team/team.service.js';
import { OperationsService } from '../src/operations/operations.service.js';
import { CommissionsService } from '../src/operations/commissions.service.js';
import { TeamMembershipService } from '../src/team/team-membership.service.js';
import { TeamInvitationsService } from '../src/team/team-invitations.service.js';
import { AuthConfig } from '../src/auth/auth.config.js';
import { AuthRateLimit } from '../src/auth/auth-rate-limit.service.js';
import { SecretVault } from '../src/billing/secret-vault.js';
import { EntitlementsService } from '../src/billing/entitlements.service.js';
import { maintain } from '../src/communication/maintenance.js';
const { connectionString, directory } = nativeTarget(),
  pool = new Pool({ connectionString }),
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
const config = new AuthConfig(),
  vault = new SecretVault(),
  rights = new EntitlementsService(db as never),
  sent: Array<{ to: string; text: string }> = [];
const service = new TeamInvitationsService(
  db as never,
  new AuthRateLimit(db as never, config),
  config,
  vault,
  {
    send: async (_scope: unknown, message: { to: string; text: string }) => {
      sent.push(message);
    },
  } as never,
  rights,
);
const origin = 'https://invitation.qa.invalid',
  password = 'Fictional!Staff2026',
  previous = { ...process.env };
let a: Awaited<ReturnType<typeof fixture>>,
  b: Awaited<ReturnType<typeof fixture>>;
async function fixture() {
  const company = await db.company.create({
      data: {
        name: 'Equipe fictícia QA',
        slug: randomUUID(),
        status: 'ACTIVE',
      },
    }),
    user = await db.user.create({
      data: {
        name: 'Proprietário fictício',
        email: randomUUID() + '@qa.invalid',
        passwordHash: await bcrypt.hash(password, 12),
      },
    }),
    membership = await db.membership.create({
      data: { companyId: company.id, userId: user.id, role: 'OWNER' },
    }),
    plan = await db.plan.create({
      data: {
        code: randomUUID(),
        name: 'Plano QA',
        monthlyPriceCents: 100,
        maxProfessionals: 1,
      },
    });
  await db.subscription.create({
    data: {
      companyId: company.id,
      planId: plan.id,
      gateway: 'MANUAL',
      status: 'TRIALING',
      trialEndsAt: new Date(Date.now() + 86400000),
    },
  });
  return {
    company,
    user,
    plan,
    actor: {
      companyId: company.id,
      userId: user.id,
      membershipId: membership.id,
      role: 'OWNER' as const,
    },
  };
}
async function invite(
  email = randomUUID() + '@qa.invalid',
  role = 'PROFESSIONAL',
  actor = a.actor,
) {
  const input = {
      id: randomUUID(),
      email,
      role,
      restrictedCapabilities: ['refunds'],
    },
    row = await service.create(actor, input, origin),
    privateRow = await db.teamInvitation.findUniqueOrThrow({
      where: { id: row.id },
    }),
    token = vault.decrypt(
      privateRow.tokenEncrypted!,
      'team-invitation:' + actor.companyId + ':' + row.id,
    );
  return { row, token, input };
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
        await readFile('prisma/migrations/' + name + '/migration.sql', 'utf8'),
      );
  process.env.AUTH_ALLOWED_ORIGINS = origin;
  process.env.AUTH_JWT_SECRET = randomBytes(32).toString('hex');
  process.env.GATEWAY_ENCRYPTION_KEY = randomBytes(32).toString('hex');
}, 120000);
beforeEach(async () => {
  await pool.query(
    'TRUNCATE "User","Company","Plan","AdministrativeAudit","SecurityEvent","AuthRateLimit" CASCADE',
  );
  a = await fixture();
  b = await fixture();
  sent.length = 0;
});
afterAll(async () => {
  for (const key of [
    'AUTH_ALLOWED_ORIGINS',
    'AUTH_JWT_SECRET',
    'GATEWAY_ENCRYPTION_KEY',
  ]) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
  await db.$disconnect();
  await pool.end();
});
test('new member requires private one-time email capability, preserves role limits and immutable audit', async () => {
  const x = await invite();
  expect(JSON.stringify(x.row)).not.toContain(x.token);
  expect('tokenHash' in x.row).toBe(false);
  expect((await service.preview({ token: x.token }, 'preview')).role).toBe(
    'PROFESSIONAL',
  );
  expect(await service.create(a.actor, x.input, origin)).toEqual(x.row);
  await expect(
    service.create(a.actor, { ...x.input, role: 'ADMIN' }, origin),
  ).rejects.toThrow();
  await expect(
    service.accept(
      {
        token: x.token,
        mode: 'NEW',
        name: 'Pessoa fictícia',
        password: 'weak',
      },
      'accept',
    ),
  ).rejects.toThrow();
  await service.accept(
    { token: x.token, mode: 'NEW', name: 'Pessoa fictícia', password },
    'accept',
  );
  const user = await db.user.findUniqueOrThrow({
      where: { email: x.input.email },
    }),
    member = await db.membership.findUniqueOrThrow({
      where: { userId_companyId: { userId: user.id, companyId: a.company.id } },
    });
  expect(await bcrypt.compare(password, user.passwordHash)).toBe(true);
  expect(member.role).toBe('PROFESSIONAL');
  expect(member.restrictedCapabilities).toEqual(['refunds']);
  expect(
    await db.professionalProfile.count({ where: { membershipId: member.id } }),
  ).toBe(1);
  await expect(
    service.accept({ token: x.token, mode: 'EXISTING', password }, 'accept'),
  ).rejects.toThrow();
  const audit = await db.administrativeAudit.findMany();
  expect(audit).toHaveLength(2);
  expect(JSON.stringify(audit)).not.toContain(x.token);
  expect(JSON.stringify(audit)).not.toContain(x.input.email);
  expect(JSON.stringify(audit)).not.toContain(password);
  await expect(
    pool.query('UPDATE "TeamInvitation" SET role=\'ADMIN\' WHERE id=$1', [
      x.row.id,
    ]),
  ).rejects.toThrow();
});
test('existing account proves current password, adds only new tenant and never replaces credentials', async () => {
  const x = await invite(b.user.email, 'ACCOUNTANT'),
    original = b.user.passwordHash;
  await expect(
    service.accept(
      { token: x.token, mode: 'NEW', name: 'Other', password },
      'accept',
    ),
  ).rejects.toThrow();
  await expect(
    service.accept(
      { token: x.token, mode: 'EXISTING', password: 'Wrong!Password2026' },
      'accept',
    ),
  ).rejects.toThrow();
  await service.accept(
    { token: x.token, mode: 'EXISTING', password },
    'accept',
  );
  expect(
    (await db.user.findUniqueOrThrow({ where: { id: b.user.id } }))
      .passwordHash,
  ).toBe(original);
  const members = await db.membership.findMany({
    where: { userId: b.user.id },
  });
  expect(members).toHaveLength(2);
  expect(members.find((m) => m.companyId === a.company.id)?.role).toBe(
    'ACCOUNTANT',
  );
  expect(members.find((m) => m.companyId === b.company.id)?.role).toBe('OWNER');
});
test('tenant/role forgery, owner revocation and cancellation deny access without granting rights', async () => {
  const x = await invite();
  await expect(service.revoke(b.actor, x.row.id, {})).rejects.toThrow();
  await expect(
    service.list({ ...a.actor, role: 'ADMIN' } as never),
  ).rejects.toThrow();
  await expect(
    service.create(
      a.actor,
      { ...x.input, id: randomUUID(), role: 'OWNER' },
      origin,
    ),
  ).rejects.toThrow();
  await service.revoke(a.actor, x.row.id, {});
  await service.revoke(a.actor, x.row.id, {});
  expect(
    await db.administrativeAudit.count({
      where: { action: 'TEAM_INVITATION_REVOKED' },
    }),
  ).toBe(1);
  await expect(
    service.accept(
      { token: x.token, mode: 'NEW', name: 'Fictício', password },
      'accept',
    ),
  ).rejects.toThrow();
  const y = await invite();
  await db.membership.update({
    where: { id: a.actor.membershipId },
    data: { isActive: false },
  });
  await expect(
    service.preview({ token: y.token }, 'preview'),
  ).rejects.toThrow();
  await expect(
    service.accept(
      { token: y.token, mode: 'NEW', name: 'Fictício', password },
      'accept',
    ),
  ).rejects.toThrow();
  expect(
    await db.user.count({
      where: { email: { in: [x.input.email, y.input.email] } },
    }),
  ).toBe(0);
});
test('concurrent professional acceptance honors one remaining plan slot; audit failure rolls back whole operation', async () => {
  const x = await invite(),
    y = await invite();
  const outcomes = await Promise.allSettled(
    [x, y].map((v) =>
      service.accept(
        { token: v.token, mode: 'NEW', name: 'Fictício', password },
        'race',
      ),
    ),
  );
  expect(outcomes.filter((v) => v.status === 'fulfilled')).toHaveLength(1);
  expect(
    await db.membership.count({
      where: { companyId: a.company.id, role: 'PROFESSIONAL' },
    }),
  ).toBe(1);
  const z = await invite(undefined, 'RECEPTIONIST');
  await pool.query(
    `CREATE FUNCTION qa_fail_invite_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='TEAM_INVITATION_ACCEPTED' THEN RAISE EXCEPTION 'QA_FAIL'; END IF; RETURN NEW; END $$;CREATE TRIGGER qa_fail_invite_audit BEFORE INSERT ON "AdministrativeAudit" FOR EACH ROW EXECUTE FUNCTION qa_fail_invite_audit()`,
  );
  try {
    await expect(
      service.accept(
        { token: z.token, mode: 'NEW', name: 'Fictício', password },
        'rollback',
      ),
    ).rejects.toThrow();
    expect(await db.user.count({ where: { email: z.input.email } })).toBe(0);
    expect(
      (await db.teamInvitation.findUniqueOrThrow({ where: { id: z.row.id } }))
        .acceptedAt,
    ).toBeNull();
  } finally {
    await pool.query(
      'DROP TRIGGER qa_fail_invite_audit ON "AdministrativeAudit";DROP FUNCTION qa_fail_invite_audit()',
    );
  }
});
test('bounded concurrent dispatch claims once and retires ciphertext, revoked invitation is never sent', async () => {
  const x = await invite(),
    y = await invite(undefined, 'RECEPTIONIST');
  await service.revoke(a.actor, y.row.id, {});
  const dispatched = await Promise.all([
    service.dispatch(),
    service.dispatch(),
  ]);
  expect(dispatched.reduce((n, r) => n + r.accepted, 0)).toBe(1);
  expect(sent).toHaveLength(1);
  expect(sent[0].text).toContain('#token=' + x.token);
  const row = await db.teamInvitation.findUniqueOrThrow({
    where: { id: x.row.id },
  });
  expect(row.deliveryStatus).toBe('ACCEPTED');
  expect(row.tokenEncrypted).toBeNull();
  await expect(
    pool.query(
      'UPDATE "TeamInvitation" SET "tokenEncrypted"=\'again\' WHERE id=$1',
      [x.row.id],
    ),
  ).rejects.toThrow();
  expect(
    (await service.list(a.actor)).invitations.every(
      (r) => !('tokenEncrypted' in r),
    ),
  ).toBe(true);
  await maintain(db as never);
  expect(await db.teamInvitation.count()).toBe(2);
});

test('expiry and retention retire only invitation capabilities while preserving membership and audit', async () => {
  const x = await invite(undefined, 'ACCOUNTANT');
  const future = Date.now() + 49 * 3600000;
  try {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(future);
    await expect(
      service.preview({ token: x.token }, 'expiry'),
    ).rejects.toThrow();
    await expect(
      service.accept(
        { token: x.token, mode: 'NEW', name: 'Fictício', password },
        'expiry',
      ),
    ).rejects.toThrow();
  } finally {
    vi.useRealTimers();
  }
  const row = await db.teamInvitation.findUniqueOrThrow({
      where: { id: x.row.id },
    }),
    pastId = randomUUID();
  await db.teamInvitation.create({
    data: {
      ...row,
      id: pastId,
      tokenHash: randomBytes(32).toString('hex'),
      tokenEncrypted: vault.encrypt(
        'retired-fixture',
        'team-invitation:' + a.company.id + ':' + pastId,
      ),
      createdAt: new Date(Date.now() - 100 * 86400000),
      expiresAt: new Date(Date.now() - 98 * 86400000),
    },
  });
  const oldAudits = await db.administrativeAudit.count();
  await maintain(db as never);
  expect(await db.teamInvitation.count({ where: { id: pastId } })).toBe(0);
  expect(await db.administrativeAudit.count()).toBe(oldAudits);
  expect(await db.membership.count()).toBe(2);
});
test('uncertain SMTP result is distinct from delivery and is not blindly retried', async () => {
  const x = await invite(undefined, 'ACCOUNTANT');
  let attempts = 0;
  const uncertain = new TeamInvitationsService(
    db as never,
    new AuthRateLimit(db as never, config),
    config,
    vault,
    {
      send: async () => {
        attempts++;
        throw Error('transport timeout');
      },
    } as never,
    rights,
  );
  expect(await uncertain.dispatch()).toEqual({ claimed: 1, accepted: 0 });
  expect(await uncertain.dispatch()).toEqual({ claimed: 0, accepted: 0 });
  expect(attempts).toBe(1);
  const row = await db.teamInvitation.findUniqueOrThrow({
    where: { id: x.row.id },
  });
  expect(row.deliveryStatus).toBe('UNCERTAIN');
  expect(row.tokenEncrypted).toBeNull();
  await service.revoke(a.actor, x.row.id, {});
  await expect(
    service.preview({ token: x.token }, 'revoked'),
  ).rejects.toThrow();
});

async function linkedProfessional() {
  const x = await invite(b.user.email, 'PROFESSIONAL');
  await service.accept(
    { token: x.token, mode: 'EXISTING', password },
    'state-setup',
  );
  return db.membership.findUniqueOrThrow({
    where: { userId_companyId: { userId: b.user.id, companyId: a.company.id } },
    include: { professionalProfile: true },
  });
}
const membershipState = new TeamMembershipService(db as never, rights);
test('team deactivation is tenant-scoped, revokes only selected-tenant sessions/push and preserves user/profile/rights', async () => {
  const target = await linkedProfessional(),
    future = new Date(Date.now() + 86400000);
  const sessions = await Promise.all(
    [a, b].map((scope) =>
      db.authSession.create({
        data: {
          userId: b.user.id,
          selectedCompanyId: scope.company.id,
          credentialHash: '0'.repeat(64),
          expiresAt: future,
          refreshExpiresAt: future,
        },
      }),
    ),
  );
  const device = await db.globalPushSubscription.create({
    data: {
      userId: b.user.id,
      endpointHash: randomBytes(32).toString('hex'),
      vapidPublicKey: Buffer.alloc(65, 4).toString('base64url'),
    },
  });
  await db.globalPushAuthorization.createMany({
    data: [a, b].map((scope) => ({
      subscriptionId: device.id,
      userId: b.user.id,
      companyId: scope.company.id,
    })),
  });
  await expect(
    membershipState.state(b.actor, target.id, {
      active: false,
      expectedActive: true,
      reasonCode: 'SECURITY_INCIDENT',
    }),
  ).rejects.toThrow();
  await expect(
    membershipState.state(a.actor, a.actor.membershipId, {
      active: false,
      expectedActive: true,
      reasonCode: 'SECURITY_INCIDENT',
    }),
  ).rejects.toThrow();
  await Promise.all(
    [0, 1].map(() =>
      membershipState.state(a.actor, target.id, {
        active: false,
        expectedActive: true,
        reasonCode: 'STAFF_DEPARTURE',
      }),
    ),
  );
  expect(
    (await db.membership.findUniqueOrThrow({ where: { id: target.id } }))
      .isActive,
  ).toBe(false);
  expect(
    (
      await db.membership.findUniqueOrThrow({
        where: { id: b.actor.membershipId },
      })
    ).isActive,
  ).toBe(true);
  expect(
    (await db.user.findUniqueOrThrow({ where: { id: b.user.id } })).isActive,
  ).toBe(true);
  expect(
    (await db.user.findUniqueOrThrow({ where: { id: b.user.id } }))
      .passwordHash,
  ).toBe(b.user.passwordHash);
  expect(
    (
      await db.professionalProfile.findUniqueOrThrow({
        where: { id: target.professionalProfile!.id },
      })
    ).active,
  ).toBe(true);
  expect(
    (await db.authSession.findUniqueOrThrow({ where: { id: sessions[0].id } }))
      .revokedAt,
  ).not.toBeNull();
  expect(
    (await db.authSession.findUniqueOrThrow({ where: { id: sessions[1].id } }))
      .revokedAt,
  ).toBeNull();
  expect(
    (
      await db.globalPushAuthorization.findUniqueOrThrow({
        where: {
          subscriptionId_companyId: {
            subscriptionId: device.id,
            companyId: a.company.id,
          },
        },
      })
    ).active,
  ).toBe(false);
  expect(
    (
      await db.globalPushAuthorization.findUniqueOrThrow({
        where: {
          subscriptionId_companyId: {
            subscriptionId: device.id,
            companyId: b.company.id,
          },
        },
      })
    ).active,
  ).toBe(true);
  expect(
    await db.administrativeAudit.count({
      where: { action: 'TEAM_MEMBERSHIP_STATE_CHANGED' },
    }),
  ).toBe(1);
  await membershipState.state(a.actor, target.id, {
    active: true,
    expectedActive: false,
    reasonCode: 'STAFF_RETURN',
  });
  expect(
    (await db.membership.findUniqueOrThrow({ where: { id: target.id } }))
      .restrictedCapabilities,
  ).toEqual(['refunds']);
  expect(
    (
      await db.globalPushAuthorization.findUniqueOrThrow({
        where: {
          subscriptionId_companyId: {
            subscriptionId: device.id,
            companyId: a.company.id,
          },
        },
      })
    ).active,
  ).toBe(false);
  expect(
    (await db.authSession.findUniqueOrThrow({ where: { id: sessions[0].id } }))
      .revokedAt,
  ).not.toBeNull();
  expect(
    await db.administrativeAudit.count({
      where: { action: 'TEAM_MEMBERSHIP_STATE_CHANGED' },
    }),
  ).toBe(2);
});
test('professional open work requires explicit acknowledgement and is never auto-cancelled by offboarding', async () => {
  const target = await linkedProfessional(),
    proId = target.professionalProfile!.id,
    companyId = a.company.id;
  const svc = await db.service.create({
      data: {
        companyId,
        name: 'Serviço fictício',
        durationMinutes: 30,
        priceCents: 100,
      },
    }),
    customer = await db.customerProfile.create({
      data: { companyId, name: 'Cliente fictício' },
    }),
    start = new Date(Date.now() + 86400000),
    end = new Date(start.getTime() + 1800000);
  const booking = await db.bookingRequest.create({
    data: {
      companyId,
      customerId: customer.id,
      status: 'CONFIRMED',
      idempotencyKey: randomUUID(),
      holdExpiresAt: new Date(start.getTime() + 3600000),
      termsVersion: 'qa',
      privacyVersion: 'qa',
      items: {
        create: {
          serviceId: svc.id,
          professionalId: proId,
          serviceName: svc.name,
          priceCents: 100,
          durationMinutes: 30,
          startsAt: start,
          endsAt: end,
        },
      },
    },
  });
  const sale = await db.posSale.create({
    data: {
      companyId,
      idempotencyKey: randomUUID(),
      requestHash: '0'.repeat(64),
      openedById: a.user.id,
      status: 'IN_PROGRESS',
      subtotalCents: 100,
      totalCents: 100,
      lines: {
        create: {
          serviceId: svc.id,
          professionalId: proId,
          name: svc.name,
          unitPriceCents: 100,
          quantity: 1,
          startedAt: new Date(),
        },
      },
    },
  });
  expect(await membershipState.preview(a.actor, target.id)).toMatchObject({
    scheduledItems: 1,
    openSaleLines: 1,
  });
  await expect(
    membershipState.state(a.actor, target.id, {
      active: false,
      expectedActive: true,
      reasonCode: 'STAFF_DEPARTURE',
    }),
  ).rejects.toThrow();
  expect(
    (await db.membership.findUniqueOrThrow({ where: { id: target.id } }))
      .isActive,
  ).toBe(true);
  await membershipState.state(a.actor, target.id, {
    active: false,
    expectedActive: true,
    reasonCode: 'SECURITY_INCIDENT',
    acknowledgeOpenWork: true,
  });
  expect(
    (await db.bookingRequest.findUniqueOrThrow({ where: { id: booking.id } }))
      .status,
  ).toBe('CONFIRMED');
  expect(
    (await db.posSale.findUniqueOrThrow({ where: { id: sale.id } })).status,
  ).toBe('IN_PROGRESS');
  expect(await db.posCommission.count()).toBe(0);
});
test('reactivation respects plan/disabled accounts and failed state audit rolls back membership and sessions', async () => {
  const target = await linkedProfessional();
  const future = new Date(Date.now() + 86400000),
    session = await db.authSession.create({
      data: {
        userId: b.user.id,
        selectedCompanyId: a.company.id,
        credentialHash: '0'.repeat(64),
        expiresAt: future,
        refreshExpiresAt: future,
      },
    });
  await pool.query(
    `CREATE FUNCTION qa_fail_state_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='TEAM_MEMBERSHIP_STATE_CHANGED' THEN RAISE EXCEPTION 'QA_FAIL'; END IF; RETURN NEW; END $$;CREATE TRIGGER qa_fail_state_audit BEFORE INSERT ON "AdministrativeAudit" FOR EACH ROW EXECUTE FUNCTION qa_fail_state_audit()`,
  );
  try {
    await expect(
      membershipState.state(a.actor, target.id, {
        active: false,
        expectedActive: true,
        reasonCode: 'SECURITY_INCIDENT',
      }),
    ).rejects.toThrow();
    expect(
      (await db.membership.findUniqueOrThrow({ where: { id: target.id } }))
        .isActive,
    ).toBe(true);
    expect(
      (await db.authSession.findUniqueOrThrow({ where: { id: session.id } }))
        .revokedAt,
    ).toBeNull();
  } finally {
    await pool.query(
      'DROP TRIGGER qa_fail_state_audit ON "AdministrativeAudit";DROP FUNCTION qa_fail_state_audit()',
    );
  }
  await membershipState.state(a.actor, target.id, {
    active: false,
    expectedActive: true,
    reasonCode: 'STAFF_DEPARTURE',
  });
  const other = await invite();
  await service.accept(
    { token: other.token, mode: 'NEW', name: 'Fictício', password },
    'state-quota',
  );
  await expect(
    membershipState.state(a.actor, target.id, {
      active: true,
      expectedActive: false,
      reasonCode: 'STAFF_RETURN',
    }),
  ).rejects.toThrow();
  expect(
    (await db.membership.findUniqueOrThrow({ where: { id: target.id } }))
      .isActive,
  ).toBe(false);
  await db.user.update({ where: { id: b.user.id }, data: { isActive: false } });
  await expect(
    membershipState.state(a.actor, target.id, {
      active: true,
      expectedActive: false,
      reasonCode: 'CORRECTION',
    }),
  ).rejects.toThrow();
});

test('deactivation and reactivation preserve an actually performed paid sale, commission and complete financial history', async () => {
  const target = await linkedProfessional(),
    proId = target.professionalProfile!.id,
    companyId = a.company.id,
    ops = new OperationsService(db as never, rights),
    commissions = new CommissionsService(db as never, ops);
  const svc = await db.service.create({
    data: {
      companyId,
      name: 'Atendimento fictício histórico',
      priceCents: 10000,
      durationMinutes: 30,
      professionalLinks: { create: { professionalId: proId } },
    },
  });
  await commissions.rules(a.actor, {
    professionalId: proId,
    serviceId: svc.id,
    percentBps: 2000,
  });
  const sale = await ops.openSale(a.actor, { idempotencyKey: randomUUID() });
  await ops.addLine(a.actor, sale.id, {
    serviceId: svc.id,
    professionalId: proId,
  });
  const line = await db.posSaleLine.findFirstOrThrow({
    where: { saleId: sale.id },
  });
  await ops.lineAction(a.actor, line.id, 'start');
  await ops.lineAction(a.actor, line.id, 'complete');
  await ops.cashOpen(a.actor, { openingCents: 0 });
  await ops.receive(a.actor, sale.id, {
    idempotencyKey: randomUUID(),
    amountCents: 10000,
    method: 'CASH',
    confirmed: true,
  });
  await ops.finalize(a.actor, sale.id);
  const actor = {
    companyId,
    userId: b.user.id,
    membershipId: target.id,
    role: 'PROFESSIONAL' as const,
  };
  expect((await commissions.list(actor)).commissions[0].amountCents).toBe(2000);
  async function financialSnapshot() {
    return {
      sale: await db.posSale.findUniqueOrThrow({
        where: { id: sale.id },
        include: {
          lines: true,
          payments: true,
          refunds: true,
          commissions: { include: { adjustments: true, payouts: true } },
          audit: true,
        },
      }),
      cash: await db.posCashSession.findMany({
        where: { companyId },
        orderBy: { id: 'asc' },
      }),
    };
  }
  const before = await financialSnapshot(),
    userCount = await db.user.count(),
    profileCount = await db.professionalProfile.count();
  await membershipState.state(a.actor, target.id, {
    active: false,
    expectedActive: true,
    reasonCode: 'STAFF_DEPARTURE',
  });
  await expect(commissions.list(actor)).rejects.toThrow();
  await expect(ops.board(actor)).rejects.toThrow();
  expect(await financialSnapshot()).toEqual(before);
  await new TeamService(db as never).restrictions(a.actor, target.id, {
    restrictedCapabilities: ['pos', 'refunds', 'reports'],
    reason: 'ACCESS_REVIEW',
  });
  await membershipState.state(a.actor, target.id, {
    active: true,
    expectedActive: false,
    reasonCode: 'STAFF_RETURN',
  });
  expect(await financialSnapshot()).toEqual(before);
  await expect(commissions.list(actor)).rejects.toThrow();
  await expect(ops.board(actor)).rejects.toThrow();
  expect((await commissions.list(a.actor)).commissions[0].amountCents).toBe(
    2000,
  );
  expect(await db.user.count()).toBe(userCount);
  expect(await db.professionalProfile.count()).toBe(profileCount);
  expect(
    (await db.membership.findUniqueOrThrow({ where: { id: target.id } }))
      .restrictedCapabilities,
  ).toEqual(['pos', 'refunds', 'reports']);
  expect(
    await db.administrativeAudit.count({
      where: { action: 'TEAM_MEMBERSHIP_STATE_CHANGED', entityId: target.id },
    }),
  ).toBe(2);
});
