import { UnitSessionService } from '../src/units/unit-session.service.js';
import { AuthService } from '../src/auth/auth.service.js';
import { credentialHash } from '../src/auth/auth.tokens.js';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { nativeTarget } from './support/native-postgres.js';
import { UnitsService } from '../src/units/units.service.js';
import { EntitlementsService } from '../src/billing/entitlements.service.js';
const { connectionString, directory } = nativeTarget(),
  pool = new Pool({ connectionString }),
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) }),
  rights = new EntitlementsService(db as never),
  units = new UnitsService(db as never, rights);
const migration = '20261108130000_unit_foundation';
let a: Awaited<ReturnType<typeof fixture>>,
  b: Awaited<ReturnType<typeof fixture>>,
  legacy: { company: { id: string } },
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
// Freeze only the pre-unit financial representation. New nullable unitId columns
// are checked separately by scope tests; every existing ledger value is compared.
async function financialSnapshot() {
  const result = await pool.query(
    `SELECT jsonb_build_object(
 'sale',to_jsonb(s)-'unitId',
 'lines',(SELECT jsonb_agg(to_jsonb(l)-'unitId' ORDER BY l.id) FROM "PosSaleLine" l WHERE l."saleId"=s.id),
 'receipts',(SELECT jsonb_agg(to_jsonb(r)-'unitId' ORDER BY r.id) FROM "PosReceipt" r WHERE r."saleId"=s.id),
 'commissions',(SELECT jsonb_agg(to_jsonb(c)-'unitId' ORDER BY c.id) FROM "PosCommission" c WHERE c."saleId"=s.id),
 'audit',(SELECT jsonb_agg(to_jsonb(a)-'unitId' ORDER BY a.id) FROM "PosAudit" a WHERE a."saleId"=s.id),
 'cash',(SELECT jsonb_agg(to_jsonb(c)-'unitId' ORDER BY c.id) FROM "PosCashSession" c WHERE c."companyId"=s."companyId")
 ) AS snapshot FROM "PosSale" s WHERE s.id=$1`,
    [legacySaleId],
  );
  return JSON.stringify(result.rows[0].snapshot);
}
async function seedOldSchema() {
  const companyId = randomUUID(),
    userId = randomUUID(),
    productId = randomUUID(),
    cashId = randomUUID();
  legacySaleId = randomUUID();
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      'INSERT INTO "Company"(id,name,slug,status,"updatedAt") VALUES($1,$2,$3,\'ACTIVE\',CURRENT_TIMESTAMP)',
      [companyId, 'Empresa fictícia legada QA', randomUUID()],
    );
    await c.query(
      'INSERT INTO "User"(id,email,"passwordHash",name,"updatedAt") VALUES($1,$2,$3,$4,CURRENT_TIMESTAMP)',
      [
        userId,
        randomUUID() + '@qa.invalid',
        'not-a-login',
        'Pessoa fictícia legada QA',
      ],
    );
    await c.query(
      'INSERT INTO "Membership"(id,"userId","companyId",role,"updatedAt") VALUES($1,$2,$3,\'OWNER\',CURRENT_TIMESTAMP)',
      [randomUUID(), userId, companyId],
    );
    await c.query(
      'INSERT INTO "PosProduct"(id,"companyId",name,"priceCents") VALUES($1,$2,$3,100)',
      [productId, companyId, 'Produto fictício legado QA'],
    );
    await c.query(
      'INSERT INTO "PosCashSession"(id,"companyId","openingCents","openedById") VALUES($1,$2,0,$3)',
      [cashId, companyId, userId],
    );
    await c.query(
      'INSERT INTO "PosSale"(id,"companyId","idempotencyKey","requestHash",status,"subtotalCents","totalCents","openedById","finalizedById","finalizedAt","updatedAt") VALUES($1,$2,$3,$4,\'PAID\',100,100,$5,$5,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)',
      [legacySaleId, companyId, randomUUID(), '0'.repeat(64), userId],
    );
    await c.query(
      'INSERT INTO "PosSaleLine"(id,"companyId","saleId","productId",name,"unitPriceCents",quantity) VALUES($1,$2,$3,$4,$5,100,1)',
      [
        randomUUID(),
        companyId,
        legacySaleId,
        productId,
        'Produto fictício legado QA',
      ],
    );
    await c.query(
      'INSERT INTO "PosReceipt"(id,"companyId","saleId","cashSessionId","idempotencyKey","amountCents",method,"recordedById") VALUES($1,$2,$3,$4,$5,100,\'CASH\',$6)',
      [randomUUID(), companyId, legacySaleId, cashId, randomUUID(), userId],
    );
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
  legacy = { company: { id: companyId } };
}
beforeAll(async () => {
  if (
    (await pool.query('SHOW data_directory')).rows[0].data_directory !==
    directory
  )
    throw Error('WRONG_CLUSTER');
  await pool.query('DROP SCHEMA public CASCADE;CREATE SCHEMA public');
  const names = (await readdir('prisma/migrations'))
    .filter((n) => n !== 'migration_lock.toml')
    .sort();
  for (const name of names.filter((n) => n < migration))
    await pool.query(
      await readFile('prisma/migrations/' + name + '/migration.sql', 'utf8'),
    );
  await seedOldSchema();
  legacyBefore = await financialSnapshot();
  for (const name of names.filter((n) => n >= migration))
    await pool.query(
      await readFile('prisma/migrations/' + name + '/migration.sql', 'utf8'),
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
test('migration creates canonical main units without changing seeded legacy financial rows', async () => {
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

const unitSession = new UnitSessionService(db as never);
async function identity(actor: { userId: string; companyId: string }) {
  const user = await db.user.findUniqueOrThrow({ where: { id: actor.userId } }),
    future = new Date(Date.now() + 86400000),
    session = await db.authSession.create({
      data: {
        userId: user.id,
        selectedCompanyId: actor.companyId,
        credentialHash: credentialHash(user.passwordHash),
        expiresAt: future,
        refreshExpiresAt: future,
      },
    });
  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      isActive: user.isActive,
      isSuperAdmin: user.isSuperAdmin,
    },
    session: {
      id: session.id,
      selectedCompanyId: session.selectedCompanyId,
      selectedUnitId: session.selectedUnitId,
      expiresAt: session.expiresAt,
      refreshExpiresAt: session.refreshExpiresAt,
    },
  };
}
test('unit session resolves legacy main canonically and never selects an inactive draft', async () => {
  const auth = await identity(a.actor),
    context = await unitSession.context(auth),
    main = context.availableUnits[0];
  expect(context.selectedUnit?.id).toBe(main.id);
  expect(main.isDefault).toBe(true);
  await unitSession.select(auth, { companyId: a.company.id, unitId: main.id });
  await unitSession.select(auth, { companyId: a.company.id, unitId: main.id });
  expect(
    (await db.authSession.findUniqueOrThrow({ where: { id: auth.session.id } }))
      .selectedUnitId,
  ).toBeNull();
  expect(
    await db.securityEvent.count({
      where: { userId: a.actor.userId, event: 'UNIT_SELECTED' },
    }),
  ).toBe(0);
  const draft = await units.createDraft(a.actor, {
    id: randomUUID(),
    name: 'Draft oculto',
    slug: 'draft-oculto',
  });
  await expect(
    unitSession.select(auth, { companyId: a.company.id, unitId: draft.id }),
  ).rejects.toThrow();
  expect((await unitSession.context(auth)).availableUnits).toHaveLength(1);
});
test('unit selection validates current session, expected company, actor and composite foreign keys', async () => {
  const auth = await identity(a.actor),
    otherMain = await db.businessUnit.findFirstOrThrow({
      where: { companyId: b.company.id, isDefault: true },
    });
  await expect(
    unitSession.select(auth, { companyId: a.company.id, unitId: otherMain.id }),
  ).rejects.toThrow();
  await expect(
    unitSession.select(auth, { companyId: b.company.id, unitId: otherMain.id }),
  ).rejects.toThrow();
  await expect(
    unitSession.context({
      ...auth,
      user: { ...auth.user, id: b.actor.userId },
    }),
  ).rejects.toThrow();
  await expect(
    unitSession.context({
      ...auth,
      session: { ...auth.session, selectedCompanyId: b.company.id },
    }),
  ).rejects.toThrow();
  await expect(
    db.authSession.update({
      where: { id: auth.session.id },
      data: { selectedUnitId: otherMain.id },
    }),
  ).rejects.toThrow();
});
test('selected-unit rights are re-read, cross-tenant grants fail and owner cannot lose unit access', async () => {
  const user = await db.user.create({
      data: {
        name: 'Equipe fictícia unidade',
        email: randomUUID() + '@qa.invalid',
        passwordHash: 'not-a-login',
      },
    }),
    member = await db.membership.create({
      data: {
        userId: user.id,
        companyId: a.company.id,
        role: 'RECEPTIONIST',
        unitAccessMode: 'SELECTED',
      },
    }),
    auth = await identity({ userId: user.id, companyId: a.company.id }),
    main = await db.businessUnit.findFirstOrThrow({
      where: { companyId: a.company.id, isDefault: true },
    }),
    otherMain = await db.businessUnit.findFirstOrThrow({
      where: { companyId: b.company.id, isDefault: true },
    });
  expect((await unitSession.context(auth)).availableUnits).toHaveLength(0);
  await expect(
    unitSession.select(auth, { companyId: a.company.id, unitId: main.id }),
  ).rejects.toThrow();
  await expect(
    db.membershipUnitAccess.create({
      data: {
        membershipId: member.id,
        companyId: a.company.id,
        unitId: otherMain.id,
      },
    }),
  ).rejects.toThrow();
  await db.membershipUnitAccess.create({
    data: { membershipId: member.id, companyId: a.company.id, unitId: main.id },
  });
  expect((await unitSession.context(auth)).selectedUnit?.id).toBe(main.id);
  await unitSession.select(auth, { companyId: a.company.id, unitId: main.id });
  await db.membershipUnitAccess.deleteMany({
    where: { membershipId: member.id },
  });
  expect((await unitSession.context(auth)).selectedUnit).toBeNull();
  await expect(
    unitSession.select(auth, { companyId: a.company.id, unitId: main.id }),
  ).rejects.toThrow();
  await expect(
    db.membership.update({
      where: { id: a.actor.membershipId },
      data: { unitAccessMode: 'SELECTED' },
    }),
  ).rejects.toThrow();
});
test('real company switching clears unit while leaving another session of that user untouched', async () => {
  await db.membership.create({
    data: {
      userId: a.actor.userId,
      companyId: b.company.id,
      role: 'ACCOUNTANT',
    },
  });
  const auth = await identity(a.actor),
    other = await identity({ userId: a.actor.userId, companyId: b.company.id }),
    mainA = await db.businessUnit.findFirstOrThrow({
      where: { companyId: a.company.id, isDefault: true },
    }),
    mainB = await db.businessUnit.findFirstOrThrow({
      where: { companyId: b.company.id, isDefault: true },
    });
  await db.authSession.update({
    where: { id: auth.session.id },
    data: { selectedUnitId: mainA.id },
  });
  await db.authSession.update({
    where: { id: other.session.id },
    data: { selectedUnitId: mainB.id },
  });
  const before = await db.authSession.findUniqueOrThrow({
      where: { id: other.session.id },
    }),
    authService = new AuthService(db as never, {} as never, {} as never);
  const result = await authService.selectTenant(auth, {
    companyId: b.company.id,
  });
  expect(result.selectedCompanyId).toBe(b.company.id);
  expect(
    (await db.authSession.findUniqueOrThrow({ where: { id: auth.session.id } }))
      .selectedUnitId,
  ).toBeNull();
  expect(
    await db.authSession.findUniqueOrThrow({ where: { id: other.session.id } }),
  ).toEqual(before);
  expect(
    (
      await unitSession.context({
        ...auth,
        session: { ...auth.session, selectedCompanyId: b.company.id },
      })
    ).selectedUnit?.id,
  ).toBe(mainB.id);
});
test('revoked or credential-stale sessions cannot inspect or select unit context', async () => {
  const auth = await identity(a.actor),
    main = await db.businessUnit.findFirstOrThrow({
      where: { companyId: a.company.id, isDefault: true },
    });
  await db.authSession.update({
    where: { id: auth.session.id },
    data: { revokedAt: new Date() },
  });
  await expect(unitSession.context(auth)).rejects.toThrow();
  await expect(
    unitSession.select(auth, { companyId: a.company.id, unitId: main.id }),
  ).rejects.toThrow();
  const stale = await identity(a.actor);
  await db.user.update({
    where: { id: a.actor.userId },
    data: { passwordHash: 'different-not-a-login' },
  });
  await expect(unitSession.context(stale)).rejects.toThrow();
});
test('unit selection races company switch without crossing unit identity or restoring an old tenant', async () => {
  await db.membership.create({
    data: {
      userId: a.actor.userId,
      companyId: b.company.id,
      role: 'ACCOUNTANT',
    },
  });
  const auth = await identity(a.actor),
    mainA = await db.businessUnit.findFirstOrThrow({
      where: { companyId: a.company.id, isDefault: true },
    }),
    authService = new AuthService(db as never, {} as never, {} as never);
  const result = await Promise.allSettled([
    unitSession.select(auth, { companyId: a.company.id, unitId: mainA.id }),
    authService.selectTenant(auth, { companyId: b.company.id }),
  ]);
  expect(result[1].status).toBe('fulfilled');
  const session = await db.authSession.findUniqueOrThrow({
    where: { id: auth.session.id },
  });
  expect(session.selectedCompanyId).toBe(b.company.id);
  expect(session.selectedUnitId).toBeNull();
});
