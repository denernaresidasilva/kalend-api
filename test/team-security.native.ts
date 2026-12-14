import { PlansService } from '../src/plans/plans.service.js';
import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { nativeTarget } from './support/native-postgres.js';
import { CompaniesService } from '../src/companies/companies.service.js';
import { AdministrativeAuditController } from '../src/common/administrative-audit.module.js';
import { TeamService } from '../src/team/team.service.js';
import { UsersService } from '../src/users/users.service.js';
import { OperationsService } from '../src/operations/operations.service.js';
import { assertCapabilities } from '../src/auth/capabilities.js';
const { connectionString, directory } = nativeTarget();
const pool = new Pool({ connectionString }),
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
const team = new TeamService(db as never),
  users = new UsersService(db as never);
const ops = new OperationsService(
  db as never,
  { current: async () => ({}) } as never,
);
let owner: Awaited<ReturnType<typeof actor>>,
  staff: Awaited<ReturnType<typeof actor>>,
  foreign: Awaited<ReturnType<typeof actor>>,
  adminId: string;
async function actor(companyId: string, role: 'OWNER' | 'RECEPTIONIST') {
  const user = await db.user.create({
    data: {
      name: 'QA Fictício',
      email: randomUUID() + '@qa.invalid',
      passwordHash: 'not-a-login',
    },
  });
  const member = await db.membership.create({
    data: { companyId, userId: user.id, role },
  });
  return { companyId, userId: user.id, membershipId: member.id, role };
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
}, 120000);
beforeEach(async () => {
  await pool.query('TRUNCATE "User","Company","AdministrativeAudit" CASCADE');
  const a = await db.company.create({
      data: {
        name: 'QA A',
        slug: randomUUID(),
        status: 'ACTIVE',
        isActive: true,
      },
    }),
    b = await db.company.create({
      data: {
        name: 'QA B',
        slug: randomUUID(),
        status: 'ACTIVE',
        isActive: true,
      },
    });
  owner = await actor(a.id, 'OWNER');
  staff = await actor(a.id, 'RECEPTIONIST');
  foreign = await actor(b.id, 'OWNER');
  adminId = (
    await db.user.create({
      data: {
        name: 'Admin QA',
        email: randomUUID() + '@qa.invalid',
        passwordHash: 'not-a-login',
        isSuperAdmin: true,
      },
    })
  ).id;
});
afterAll(async () => {
  await db.$disconnect();
  await pool.end();
});
it('allows only a live owner of the same company to restrict staff, never owners, clients or global admins', async () => {
  const client = await db.user.create({
    data: {
      name: 'QA Client',
      email: randomUUID() + '@qa.invalid',
      passwordHash: 'not-a-login',
    },
  });
  const clientMember = await db.membership.create({
    data: { companyId: owner.companyId, userId: client.id, role: 'CLIENT' },
  });
  const globalMember = await db.membership.create({
    data: { companyId: owner.companyId, userId: adminId, role: 'ADMIN' },
  });
  const input = {
    restrictedCapabilities: ['cash_manage', 'refunds'],
    reason: 'ACCESS_REVIEW',
  };
  await expect(
    team.restrictions(staff, staff.membershipId, input),
  ).rejects.toThrow();
  await expect(
    team.restrictions(foreign, staff.membershipId, input),
  ).rejects.toThrow();
  await expect(
    team.restrictions(owner, owner.membershipId, input),
  ).rejects.toThrow();
  await expect(
    team.restrictions(owner, clientMember.id, input),
  ).rejects.toThrow();
  await expect(
    team.restrictions(owner, globalMember.id, input),
  ).rejects.toThrow();
  await team.restrictions(owner, staff.membershipId, input);
  const member = await db.membership.findUniqueOrThrow({
    where: { id: staff.membershipId },
  });
  expect(member.restrictedCapabilities).toEqual(['cash_manage', 'refunds']);
  expect(() => assertCapabilities(member, ['pos'])).not.toThrow();
  expect(() => assertCapabilities(member, ['cash_manage'])).toThrow();
  const audit = await db.administrativeAudit.findFirstOrThrow();
  expect(audit.actorId).toBe(owner.userId);
  expect(audit.companyId).toBe(owner.companyId);
  expect(JSON.stringify(audit.detail)).not.toContain('@');
  await expect(
    db.administrativeAudit.updateMany({ data: { action: 'HACK' } }),
  ).rejects.toThrow('immutable');
});
it('rejects invalid capabilities, actor spoofing and inactive owners without writing policy or audit', async () => {
  for (const data of [
    { restrictedCapabilities: ['super_admin'], reason: 'ACCESS_REVIEW' },
    {
      restrictedCapabilities: ['pos'],
      reason: 'ACCESS_REVIEW',
      actorId: owner.userId,
    },
  ])
    await expect(
      team.restrictions(owner, staff.membershipId, data),
    ).rejects.toThrow();
  await db.membership.update({
    where: { id: owner.membershipId },
    data: { isActive: false },
  });
  await expect(
    team.restrictions(owner, staff.membershipId, {
      restrictedCapabilities: [],
      reason: 'CORRECTION',
    }),
  ).rejects.toThrow();
  expect(await db.administrativeAudit.count()).toBe(0);
});
it('rechecks a stale financial actor against current restrictions inside the transaction', async () => {
  await team.restrictions(owner, staff.membershipId, {
    restrictedCapabilities: ['refunds'],
    reason: 'SECURITY_INCIDENT',
  });
  const stale = {
    ...staff,
    requiredCapabilities: ['pos', 'refunds'] as ('pos' | 'refunds')[],
  };
  await expect(
    ops.change(stale, ['RECEPTIONIST'], async () => {
      throw Error('MUST_NOT_RUN');
    }),
  ).rejects.toThrow('Permissão individual');
  await team.restrictions(owner, staff.membershipId, {
    restrictedCapabilities: [],
    reason: 'CORRECTION',
  });
  expect(await ops.change(stale, ['RECEPTIONIST'], async () => 42)).toBe(42);
});
it('commits global user changes with their authenticated actor and rolls both back on audit failure', async () => {
  await users.update(staff.userId, { name: 'Atualizado QA' }, adminId);
  expect(
    await db.administrativeAudit.count({
      where: {
        actorId: adminId,
        entityId: staff.userId,
        action: 'USER_UPDATED',
      },
    }),
  ).toBe(1);
  await expect(
    users.update(staff.userId, { name: 'Intruso' }, owner.userId),
  ).rejects.toThrow('ADMIN_GRANT_FORBIDDEN');
  const broken = new UsersService(
    new Proxy(db, {
      get(target, key) {
        if (key === '$transaction')
          return (work: Function) =>
            target.$transaction((tx) =>
              work(
                new Proxy(tx, {
                  get(t, k) {
                    if (k === 'administrativeAudit')
                      return {
                        create: async () => {
                          throw Error('AUDIT_UNAVAILABLE');
                        },
                      };
                    return Reflect.get(t, k);
                  },
                }),
              ),
            );
        return Reflect.get(target, key);
      },
    }) as never,
  );
  await expect(
    broken.update(staff.userId, { name: 'Must rollback' }, adminId),
  ).rejects.toThrow('AUDIT_UNAVAILABLE');
  expect(
    (await db.user.findUniqueOrThrow({ where: { id: staff.userId } })).name,
  ).toBe('Atualizado QA');
  expect(await db.administrativeAudit.count()).toBe(1);
});
it('paginates the team without returning another tenant or client accounts', async () => {
  const first = await team.list(owner);
  expect(first.members.map((m) => m.id)).toContain(staff.membershipId);
  expect(first.members.map((m) => m.id)).not.toContain(foreign.membershipId);
  await expect(team.list({ ...staff, role: 'OWNER' })).rejects.toThrow();
});

it('retains the authenticated company change/deletion trail after the company is removed', async () => {
  const companies = new CompaniesService(db as never);
  await companies.update(owner.companyId, { name: 'QA Updated A' }, adminId);
  await companies.remove(
    foreign.companyId,
    { confirmationName: 'QA B' },
    adminId,
  );
  expect(await db.company.count({ where: { id: foreign.companyId } })).toBe(0);
  const entries = await db.administrativeAudit.findMany({
    orderBy: { createdAt: 'asc' },
  });
  expect(entries.map((e) => e.action)).toEqual([
    'COMPANY_UPDATED',
    'COMPANY_DELETED',
    'COMPANY_ORPHAN_IDENTITIES_RETIRED',
  ]);
  expect(entries.every((e) => e.actorId === adminId)).toBe(true);
  const reader = new AdministrativeAuditController(db as never);
  const scoped = await reader.list({ companyId: owner.companyId });
  expect(scoped.entries).toHaveLength(1);
  await expect(
    reader.list({ companyId: owner.companyId, cursor: entries[1].id }),
  ).rejects.toThrow('Cursor');
});
it('walks more than fifty staff members without duplicates or tenant crossover', async () => {
  const ids = Array.from({ length: 60 }, () => randomUUID());
  await db.user.createMany({
    data: ids.map((id) => ({
      id,
      name: 'QA Paged',
      email: id + '@qa.invalid',
      passwordHash: 'not-a-login',
    })),
  });
  await db.membership.createMany({
    data: ids.map((userId) => ({
      userId,
      companyId: owner.companyId,
      role: 'RECEPTIONIST' as const,
    })),
  });
  const first = await team.list(owner);
  expect(first.members).toHaveLength(50);
  expect(first.nextCursor).not.toBeNull();
  const next = await team.list(owner, { cursor: first.nextCursor });
  expect(next.members).toHaveLength(12);
  expect(next.nextCursor).toBeNull();
  expect(
    new Set([...first.members, ...next.members].map((m) => m.id)).size,
  ).toBe(62);
});

it('audits global plan prices and feature rights atomically and rechecks a live Super Admin', async () => {
  const plans = new PlansService(db as never),
    data = {
      name: 'QA plan audit',
      code: randomUUID(),
      monthlyPriceCents: 1000,
      features: [
        { code: 'shared_resources', name: 'QA resources', enabled: true },
      ],
    };
  await expect(plans.create(data, owner.userId)).rejects.toThrow('ADMIN_GRANT');
  const plan = await plans.create(data, adminId);
  await plans.update(
    plan.id,
    {
      monthlyPriceCents: 2000,
      features: [
        { code: 'shared_resources', name: 'QA resources', enabled: false },
      ],
    },
    adminId,
  );
  await plans.deactivate(plan.id, adminId);
  const rows = await db.administrativeAudit.findMany({
    where: { entityType: 'PLAN', entityId: plan.id },
    orderBy: { createdAt: 'asc' },
  });
  expect(rows).toHaveLength(3);
  expect(rows.every((r) => r.actorId === adminId)).toBe(true);
  expect(rows[1].detail).toMatchObject({
    before: { monthlyPriceCents: 1000 },
    after: { monthlyPriceCents: 2000 },
  });
  await db.user.update({
    where: { id: adminId },
    data: { isSuperAdmin: false },
  });
  await expect(
    plans.update(plan.id, { isActive: true }, adminId),
  ).rejects.toThrow('ADMIN_GRANT');
  expect(
    (await db.plan.findUniqueOrThrow({ where: { id: plan.id } })).isActive,
  ).toBe(false);
});
it('rolls back global plan creation when its administrative audit cannot be persisted', async () => {
  const plans = new PlansService(db as never),
    code = randomUUID();
  await pool.query(
    `CREATE FUNCTION qa_fail_plan_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."entityType"='PLAN' THEN RAISE EXCEPTION 'QA_AUDIT_WRITE_FAILED'; END IF; RETURN NEW; END $$; CREATE TRIGGER qa_plan_audit_fail BEFORE INSERT ON "AdministrativeAudit" FOR EACH ROW EXECUTE FUNCTION qa_fail_plan_audit()`,
  );
  try {
    await expect(
      plans.create(
        { name: 'QA rollback', code, monthlyPriceCents: 100 },
        adminId,
      ),
    ).rejects.toThrow('QA_AUDIT_WRITE_FAILED');
    expect(await db.plan.findUnique({ where: { code } })).toBeNull();
  } finally {
    await pool.query(
      'DROP TRIGGER qa_plan_audit_fail ON "AdministrativeAudit";DROP FUNCTION qa_fail_plan_audit()',
    );
  }
});
it('records global provider changes without credentials and rolls back configuration after administrative privilege revocation', async () => {
  const { CommunicationConfiguration } =
      await import('../src/communication/configuration.js'),
    { SecretVault } = await import('../src/billing/secret-vault.js'),
    { default: webpush } = await import('web-push'),
    { randomBytes } = await import('node:crypto');
  vi.stubEnv('GATEWAY_ENCRYPTION_KEY', randomBytes(32).toString('hex'));
  try {
    const keys = webpush.generateVAPIDKeys(),
      service = new CommunicationConfiguration(db as never, new SecretVault(), {
        available: () => true,
      } as never);
    await service.patch(
      'PUSH_PENDING',
      {
        config: { publicKey: keys.publicKey, subject: 'mailto:qa@qa.invalid' },
        secrets: { privateKey: keys.privateKey },
      },
      adminId,
    );
    const events = await db.administrativeAudit.findMany({
      where: { entityType: 'COMMUNICATION_PROVIDER', actorId: adminId },
    });
    expect(events).toHaveLength(1);
    expect(events[0].detail).toMatchObject({
      provider: 'PUSH_PENDING',
      secretFieldsChanged: ['privateKey'],
    });
    expect(JSON.stringify(events)).not.toContain(keys.privateKey);
    const original = await db.globalCommunicationProvider.findUniqueOrThrow({
      where: { provider: 'PUSH_PENDING' },
    });
    await db.user.update({
      where: { id: adminId },
      data: { isSuperAdmin: false },
    });
    await expect(
      service.patch('PUSH_PENDING', { enabled: false }, adminId),
    ).rejects.toThrow('ADMIN_GRANT');
    const after = await db.globalCommunicationProvider.findUniqueOrThrow({
      where: { provider: 'PUSH_PENDING' },
    });
    expect(after.revision).toBe(original.revision);
    expect(after.credentialsEncrypted).toBe(original.credentialsEncrypted);
  } finally {
    vi.unstubAllEnvs();
  }
});
it('audits gateway configuration without secrets and rolls back both credentials and flags if audit persistence fails', async () => {
  const { GatewaysService } =
      await import('../src/billing/gateways.service.js'),
    { SecretVault } = await import('../src/billing/secret-vault.js'),
    { GatewayRegistry } = await import('../src/billing/gateway.provider.js'),
    { randomBytes } = await import('node:crypto');
  vi.stubEnv('GATEWAY_ENCRYPTION_KEY', randomBytes(32).toString('hex'));
  try {
    const service = new GatewaysService(
        db as never,
        new SecretVault(),
        new GatewayRegistry(),
      ),
      input = {
        environment: 'SANDBOX',
        credentials: 'qa-only-credential-fixture',
        webhookSecret: 'qa-only-hook-fixture',
      };
    await service.update('STRIPE', input, adminId);
    let row = await db.gatewayConfiguration.findUniqueOrThrow({
      where: { gateway: 'STRIPE' },
    });
    expect(row.enabled).toBe(false);
    expect(row.credentialsEncrypted).not.toContain(input.credentials);
    const events = await db.administrativeAudit.findMany({
      where: { entityType: 'PAYMENT_GATEWAY', actorId: adminId },
    });
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain(input.credentials);
    expect(JSON.stringify(events)).not.toContain(input.webhookSecret);
    await pool.query(
      `CREATE FUNCTION qa_fail_gateway_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."entityType"='PAYMENT_GATEWAY' THEN RAISE EXCEPTION 'QA_GATEWAY_AUDIT_FAILED'; END IF; RETURN NEW; END $$; CREATE TRIGGER qa_gateway_audit_fail BEFORE INSERT ON "AdministrativeAudit" FOR EACH ROW EXECUTE FUNCTION qa_fail_gateway_audit()`,
    );
    try {
      await expect(
        service.update(
          'STRIPE',
          { credentials: 'qa-only-new-fixture' },
          adminId,
        ),
      ).rejects.toThrow('QA_GATEWAY_AUDIT_FAILED');
      const after = await db.gatewayConfiguration.findUniqueOrThrow({
        where: { gateway: 'STRIPE' },
      });
      expect(after.credentialsEncrypted).toBe(row.credentialsEncrypted);
      expect(after.updatedAt).toEqual(row.updatedAt);
    } finally {
      await pool.query(
        'DROP TRIGGER qa_gateway_audit_fail ON "AdministrativeAudit";DROP FUNCTION qa_fail_gateway_audit()',
      );
    }
    await db.user.update({
      where: { id: adminId },
      data: { isSuperAdmin: false },
    });
    await expect(
      service.update('STRIPE', { enabled: false }, adminId),
    ).rejects.toThrow('ADMIN_GRANT');
    row = await db.gatewayConfiguration.findUniqueOrThrow({
      where: { gateway: 'STRIPE' },
    });
    expect(row.enabled).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
});
