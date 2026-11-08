import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { nativeTarget } from './support/native-postgres.js';
import { UnitsService } from '../src/units/units.service.js';
import { OperationsService } from '../src/operations/operations.service.js';
import { EntitlementsService } from '../src/billing/entitlements.service.js';
const { connectionString, directory } = nativeTarget(),
  pool = new Pool({ connectionString }),
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) }),
  rights = new EntitlementsService(db as never),
  units = new UnitsService(db as never, rights),
  ops = new OperationsService(db as never, rights);
const migration = '20261108130000_unit_foundation';
let a: Awaited<ReturnType<typeof fixture>>,
  b: Awaited<ReturnType<typeof fixture>>,
  legacy: Awaited<ReturnType<typeof fixture>>,
  legacySaleId: string,
  legacyBefore: string;
async function fixture() {
  const company = await db.company.create({
      data: {
        name: 'Unidade fictícia QA',
        slug: randomUUID(),
        status: 'ACTIVE',
      },
    }),
    plan = await db.plan.create({
      data: {
        name: 'Unidades QA',
        code: randomUUID(),
        monthlyPriceCents: 100,
        maxUnits: 2,
        features: {
          create: { code: 'multi_units', name: 'Unidades QA', enabled: true },
        },
      },
    }),
    user = await db.user.create({
      data: {
        email: randomUUID() + '@qa.invalid',
        name: 'Proprietário fictício QA',
        passwordHash: 'not-a-login',
      },
    }),
    member = await db.membership.create({
      data: { companyId: company.id, userId: user.id, role: 'OWNER' },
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
    plan,
    actor: {
      companyId: company.id,
      userId: user.id,
      membershipId: member.id,
      role: 'OWNER' as const,
    },
  };
}
async function financialSnapshot() {
  return JSON.stringify(
    await db.posSale.findUniqueOrThrow({
      where: { id: legacySaleId },
      include: {
        lines: true,
        payments: true,
        refunds: true,
        commissions: true,
        audit: true,
      },
    }),
  );
}
beforeAll(async () => {
  if (
    (await pool.query('SHOW data_directory')).rows[0].data_directory !==
    directory
  )
    throw Error('WRONG_CLUSTER');
  await pool.query('DROP SCHEMA public CASCADE;CREATE SCHEMA public');
  for (const name of (await readdir('prisma/migrations')).sort())
    if (name !== 'migration_lock.toml' && name !== migration)
      await pool.query(
        await readFile('prisma/migrations/' + name + '/migration.sql', 'utf8'),
      );
  legacy = await fixture();
  const product = await ops.createProduct(legacy.actor, {
      name: 'Produto fictício histórico',
      priceCents: 100,
    }),
    sale = await ops.openSale(legacy.actor, { idempotencyKey: randomUUID() });
  legacySaleId = sale.id;
  await ops.addLine(legacy.actor, sale.id, { productId: product.id });
  await ops.cashOpen(legacy.actor, { openingCents: 0 });
  await ops.receive(legacy.actor, sale.id, {
    idempotencyKey: randomUUID(),
    amountCents: 100,
    method: 'CASH',
    confirmed: true,
  });
  await ops.finalize(legacy.actor, sale.id);
  legacyBefore = await financialSnapshot();
  await pool.query(
    await readFile('prisma/migrations/' + migration + '/migration.sql', 'utf8'),
  );
}, 120000);
beforeEach(async () => {
  a = await fixture();
  b = await fixture();
});
afterAll(async () => {
  await db.$disconnect();
  await pool.end();
});
test('migration creates canonical main units without changing an existing actually recorded financial history', async () => {
  expect(await financialSnapshot()).toBe(legacyBefore);
  for (const f of [legacy, a, b]) {
    const rows = await db.businessUnit.findMany({
      where: { companyId: f.company.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      isDefault: true,
      active: true,
      slug: 'principal',
      archivedAt: null,
    });
  }
  const main = await db.businessUnit.findFirstOrThrow({
    where: { companyId: a.company.id, isDefault: true },
  });
  await expect(
    pool.query('DELETE FROM "BusinessUnit" WHERE id=$1', [main.id]),
  ).rejects.toThrow();
  await expect(
    pool.query('UPDATE "BusinessUnit" SET "isDefault"=FALSE WHERE id=$1', [
      main.id,
    ]),
  ).rejects.toThrow();
  const empty = await db.company.create({
    data: { name: 'Sem histórico QA', slug: randomUUID() },
  });
  await db.company.delete({ where: { id: empty.id } });
  expect(await db.businessUnit.count({ where: { companyId: empty.id } })).toBe(
    0,
  );
});
test('concurrent draft creation counts the main unit, respects plan and cannot enable unscoped operations', async () => {
  const out = await Promise.allSettled(
    [1, 2].map((n) =>
      units.createDraft(a.actor, {
        id: randomUUID(),
        name: 'Unidade ' + n,
        slug: 'filial-' + n,
      }),
    ),
  );
  expect(out.filter((v) => v.status === 'fulfilled')).toHaveLength(1);
  const list = await units.list(a.actor);
  expect(list.units).toHaveLength(2);
  expect(list.additionalOperationalUnitsReady).toBe(false);
  const draft = list.units.find((u) => !u.isDefault)!;
  expect(draft.active).toBe(false);
  await expect(
    pool.query(
      'UPDATE "BusinessUnit" SET active=TRUE,"activatedAt"=CURRENT_TIMESTAMP WHERE id=$1',
      [draft.id],
    ),
  ).rejects.toThrow();
  expect(await financialSnapshot()).toBe(legacyBefore);
});
test('tenant ownership, role, feature and payload checks prevent IDOR or rights escalation', async () => {
  const input = { id: randomUUID(), name: 'Unidade centro', slug: 'centro' },
    draft = await units.createDraft(a.actor, input);
  expect(await units.createDraft(a.actor, input)).toEqual(draft);
  await expect(
    units.createDraft(a.actor, { ...input, name: 'Outro nome' }),
  ).rejects.toThrow();
  await expect(
    units.rename(b.actor, draft.id, {
      name: 'Nome forjado',
      expectedName: draft.name,
    }),
  ).rejects.toThrow();
  await expect(units.archiveDraft(b.actor, draft.id, {})).rejects.toThrow();
  await expect(
    units.list({ ...a.actor, role: 'ADMIN' } as never),
  ).rejects.toThrow();
  await expect(
    units.createDraft(a.actor, {
      ...input,
      id: randomUUID(),
      companyId: b.company.id,
    }),
  ).rejects.toThrow();
  await db.planFeature.updateMany({
    where: { planId: b.plan.id, code: 'multi_units' },
    data: { enabled: false },
  });
  await expect(
    units.createDraft(b.actor, {
      id: randomUUID(),
      name: 'Negada',
      slug: 'negada',
    }),
  ).rejects.toThrow();
  expect((await units.list(b.actor)).units).toHaveLength(1);
});
test('rename and archival preserve identity and audit, main unit cannot be archived', async () => {
  const draft = await units.createDraft(a.actor, {
      id: randomUUID(),
      name: 'Filial QA',
      slug: 'filial',
    }),
    renamed = await units.rename(a.actor, draft.id, {
      name: 'Centro QA',
      expectedName: draft.name,
    });
  expect(renamed.slug).toBe(draft.slug);
  await expect(
    units.rename(a.actor, draft.id, {
      name: 'Sobrescrita',
      expectedName: draft.name,
    }),
  ).rejects.toThrow();
  await expect(
    pool.query('UPDATE "BusinessUnit" SET slug=\'outro\' WHERE id=$1', [
      draft.id,
    ]),
  ).rejects.toThrow();
  await units.archiveDraft(a.actor, draft.id, {});
  await units.archiveDraft(a.actor, draft.id, {});
  expect(
    await db.administrativeAudit.count({ where: { entityId: draft.id } }),
  ).toBe(3);
  expect((await units.list(a.actor, { archived: 'true' })).units).toHaveLength(
    1,
  );
  const main = (await units.list(a.actor)).units[0];
  await expect(units.archiveDraft(a.actor, main.id, {})).rejects.toThrow();
  await units.createDraft(a.actor, {
    id: randomUUID(),
    name: 'Nova filial QA',
    slug: 'nova-filial',
  });
  expect(await financialSnapshot()).toBe(legacyBefore);
});
test('audit persistence failure rolls draft creation back atomically', async () => {
  await pool.query(
    `CREATE FUNCTION qa_unit_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='UNIT_DRAFT_CREATED' THEN RAISE EXCEPTION 'QA_FAIL'; END IF; RETURN NEW; END $$;CREATE TRIGGER qa_unit_audit_fail BEFORE INSERT ON "AdministrativeAudit" FOR EACH ROW EXECUTE FUNCTION qa_unit_audit_fail()`,
  );
  try {
    await expect(
      units.createDraft(a.actor, {
        id: randomUUID(),
        name: 'Rollback QA',
        slug: 'rollback',
      }),
    ).rejects.toThrow();
    expect(
      await db.businessUnit.count({ where: { companyId: a.company.id } }),
    ).toBe(1);
  } finally {
    await pool.query(
      'DROP TRIGGER qa_unit_audit_fail ON "AdministrativeAudit";DROP FUNCTION qa_unit_audit_fail()',
    );
  }
});
test('metadata pagination traverses more than fifty scoped units without dropping archived rows into active list', async () => {
  await db.businessUnit.createMany({
    data: Array.from({ length: 55 }, (_, n) => ({
      companyId: a.company.id,
      name: 'Massa fictícia ' + n,
      slug: 'massa-' + n,
    })),
  });
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await units.list(a.actor, cursor ? { cursor } : {});
    for (const row of page.units) {
      expect(row.companyId).toBe(a.company.id);
      expect(seen.has(row.id)).toBe(false);
      seen.add(row.id);
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(seen.size).toBe(56);
});
