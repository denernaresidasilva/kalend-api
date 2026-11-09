import { WaitlistService } from '../src/bookings/waitlist.service.js';
import {
  completeWaitlistConversion,
  validateWaitlistConversion,
} from '../src/bookings/waitlist-conversion.js';
import { ReschedulingService } from '../src/bookings/rescheduling.service.js';
import { ConfirmationsService } from '../src/bookings/confirmations.service.js';
import { BookingsService } from '../src/bookings/bookings.service.js';
import { ResourcesService } from '../src/resources/resources.service.js';
import { IntelligenceService } from '../src/intelligence/intelligence.service.js';
import { ExpenseService } from '../src/intelligence/expense.service.js';
import { FinancialReportService } from '../src/operations/financial-report.service.js';
import {
  encodeReportCursor,
  decodeReportCursor,
} from '../src/common/report-cursor.js';
import { InventoryService } from '../src/operations/inventory.service.js';
import { OperationsService } from '../src/operations/operations.service.js';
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

// Storage-only fixtures below exercise cross-unit constraints. The additional
// unit stays DRAFT and cannot be selected/activated through the application.
async function parentScopeFixture() {
  const companyId = a.company.id,
    main = await db.businessUnit.findFirstOrThrow({
      where: { companyId, isDefault: true },
    }),
    draft = await units.createDraft(a.actor, {
      id: randomUUID(),
      name: 'Escopo schema QA',
      slug: 'schema-qa',
    });
  const product = await db.posProduct.create({
      data: { companyId, name: 'Produto schema QA', priceCents: 100 },
    }),
    sale = await db.posSale.create({
      data: {
        companyId,
        unitId: main.id,
        idempotencyKey: randomUUID(),
        requestHash: '0'.repeat(64),
        openedById: a.actor.userId,
        subtotalCents: 100,
        totalCents: 100,
      },
    }),
    line = await db.posSaleLine.create({
      data: {
        companyId,
        saleId: sale.id,
        productId: product.id,
        name: product.name,
        unitPriceCents: 100,
        quantity: 1,
      },
    }),
    cash = await db.posCashSession.create({
      data: {
        companyId,
        unitId: main.id,
        openingCents: 0,
        openedById: a.actor.userId,
      },
    }),
    otherCash = await db.posCashSession.create({
      data: {
        companyId,
        unitId: draft.id,
        openingCents: 0,
        openedById: a.actor.userId,
      },
    });
  return { companyId, main, draft, product, sale, line, cash, otherCash };
}
test('parent unit is canonical and immutable; receipt and expense cannot use another unit cash drawer', async () => {
  const f = await parentScopeFixture();
  expect(f.sale.unitId).toBeNull();
  expect(f.cash.unitId).toBeNull();
  await expect(
    db.posCashSession.create({
      data: {
        companyId: f.companyId,
        unitId: f.main.id,
        openingCents: 0,
        openedById: a.actor.userId,
      },
    }),
  ).rejects.toThrow();
  await expect(
    db.posCashSession.update({
      where: { id: f.cash.id },
      data: { unitId: f.draft.id },
    }),
  ).rejects.toThrow('Immutable operational unit');
  await expect(
    db.posSale.update({
      where: { id: f.sale.id },
      data: { unitId: f.draft.id },
    }),
  ).rejects.toThrow('Immutable operational unit');
  const receipt = {
    companyId: f.companyId,
    saleId: f.sale.id,
    idempotencyKey: randomUUID(),
    amountCents: 100,
    method: 'CASH' as const,
    recordedById: a.actor.userId,
  };
  await expect(
    db.posReceipt.create({
      data: { ...receipt, cashSessionId: f.otherCash.id },
    }),
  ).rejects.toThrow('Sale and cash unit mismatch');
  await db.posReceipt.create({
    data: { ...receipt, cashSessionId: f.cash.id },
  });
  const expense = {
    companyId: f.companyId,
    idempotencyKey: randomUUID(),
    requestHash: '0'.repeat(64),
    amountCents: 100,
    category: 'OTHER',
    description: 'Despesa fictícia schema',
    method: 'CASH' as const,
    incurredOn: new Date(),
    paidAt: new Date(),
    actorId: a.actor.userId,
  };
  await expect(
    db.businessExpense.create({
      data: { ...expense, cashSessionId: f.otherCash.id },
    }),
  ).rejects.toThrow('Expense and cash unit mismatch');
  await db.businessExpense.create({
    data: { ...expense, cashSessionId: f.cash.id },
  });
  const foreign = await db.businessUnit.findFirstOrThrow({
    where: { companyId: b.company.id, isDefault: true },
  });
  await expect(
    db.posSale.create({
      data: {
        companyId: f.companyId,
        unitId: foreign.id,
        idempotencyKey: randomUUID(),
        requestHash: '0'.repeat(64),
        openedById: a.actor.userId,
      },
    }),
  ).rejects.toThrow();
  await expect(
    unitSession.select(await identity(a.actor), {
      companyId: f.companyId,
      unitId: f.draft.id,
    }),
  ).rejects.toThrow();
  expect(await financialSnapshot()).toBe(legacyBefore);
});
test('inventory operations cannot reference lots or service lines from another unit', async () => {
  const f = await parentScopeFixture(),
    lot = await db.posInventoryLot.create({
      data: {
        companyId: f.companyId,
        unitId: f.main.id,
        productId: f.product.id,
        code: 'Lote schema QA',
        quantityMilli: 1000,
        unitCostCents: 100,
      },
    }),
    mainOp = await db.posInventoryOperation.create({
      data: {
        companyId: f.companyId,
        unitId: f.main.id,
        sourceKey: randomUUID(),
        requestHash: '0'.repeat(64),
        type: 'RECEIPT',
        actorId: a.actor.userId,
        reason: 'Fixture schema QA',
      },
    }),
    otherOp = await db.posInventoryOperation.create({
      data: {
        companyId: f.companyId,
        unitId: f.draft.id,
        sourceKey: randomUUID(),
        requestHash: '0'.repeat(64),
        type: 'RECEIPT',
        actorId: a.actor.userId,
        reason: 'Fixture schema QA',
      },
    });
  expect(lot.unitId).toBeNull();
  const movement = {
    companyId: f.companyId,
    lotId: lot.id,
    quantityMilli: 1000,
    costMilliCents: 100000n,
  };
  await expect(
    db.posInventoryMovement.create({
      data: { ...movement, operationId: otherOp.id },
    }),
  ).rejects.toThrow('Inventory operation and lot unit mismatch');
  await db.posInventoryMovement.create({
    data: { ...movement, operationId: mainOp.id },
  });
  const otherSale = await db.posSale.create({
      data: {
        companyId: f.companyId,
        unitId: f.draft.id,
        idempotencyKey: randomUUID(),
        requestHash: '0'.repeat(64),
        openedById: a.actor.userId,
      },
    }),
    otherLine = await db.posSaleLine.create({
      data: {
        companyId: f.companyId,
        saleId: otherSale.id,
        productId: f.product.id,
        name: 'Linha schema QA',
        unitPriceCents: 100,
        quantity: 1,
      },
    });
  await expect(
    db.posInventoryMovement.create({
      data: { ...movement, operationId: mainOp.id, lineId: otherLine.id },
    }),
  ).rejects.toThrow('Inventory consumption and sale unit mismatch');
  await expect(
    db.posInventoryLot.update({
      where: { id: lot.id },
      data: { unitId: f.draft.id },
    }),
  ).rejects.toThrow('Immutable operational unit');
  expect(await financialSnapshot()).toBe(legacyBefore);
});
test('resource reservations and physical use cannot attach a room from a different unit', async () => {
  const f = await parentScopeFixture(),
    resource = await db.sharedResource.create({
      data: {
        companyId: f.companyId,
        unitId: f.draft.id,
        name: 'Sala schema QA',
        kind: 'ROOM',
      },
    }),
    profile = await db.professionalProfile.create({
      data: {
        companyId: f.companyId,
        membershipId: a.actor.membershipId,
        displayName: 'Profissional schema QA',
      },
    }),
    service = await db.service.create({
      data: {
        companyId: f.companyId,
        name: 'Serviço schema QA',
        durationMinutes: 30,
        priceCents: 100,
      },
    }),
    customer = await db.customerProfile.create({
      data: { companyId: f.companyId, name: 'Cliente schema QA' },
    }),
    start = new Date(Date.now() + 86400000),
    end = new Date(start.getTime() + 1800000);
  const request = await db.bookingRequest.create({
    data: {
      companyId: f.companyId,
      unitId: f.main.id,
      customerId: customer.id,
      status: 'CONFIRMED',
      idempotencyKey: randomUUID(),
      holdExpiresAt: end,
      termsVersion: 'qa',
      privacyVersion: 'qa',
      items: {
        create: {
          serviceId: service.id,
          professionalId: profile.id,
          serviceName: service.name,
          priceCents: 100,
          durationMinutes: 30,
          startsAt: start,
          endsAt: end,
        },
      },
    },
    include: { items: true },
  });
  await expect(
    db.bookingResourceReservation.create({
      data: {
        companyId: f.companyId,
        itemId: request.items[0].id,
        resourceId: resource.id,
      },
    }),
  ).rejects.toThrow('Booking and resource unit mismatch');
  await expect(
    db.resourceUse.create({
      data: {
        companyId: f.companyId,
        lineId: f.line.id,
        resourceId: resource.id,
        startsAt: new Date(),
        expectedEndsAt: end,
      },
    }),
  ).rejects.toThrow('Physical use and resource unit mismatch');
  await expect(
    db.posSale.create({
      data: {
        companyId: f.companyId,
        unitId: f.draft.id,
        bookingRequestId: request.id,
        idempotencyKey: randomUUID(),
        requestHash: '0'.repeat(64),
        openedById: a.actor.userId,
      },
    }),
  ).rejects.toThrow('Sale and booking unit mismatch');
  expect(await financialSnapshot()).toBe(legacyBefore);
});

test('main PDV does not read or mutate stored draft-unit rows, even through idempotent receipt or refund keys', async () => {
  const f = await parentScopeFixture(),
    ops = new OperationsService(db as never, rights),
    otherSale = await db.posSale.create({
      data: {
        companyId: f.companyId,
        unitId: f.draft.id,
        idempotencyKey: randomUUID(),
        requestHash: '0'.repeat(64),
        openedById: a.actor.userId,
        subtotalCents: 100,
        totalCents: 100,
      },
    });
  await db.posSaleLine.create({
    data: {
      companyId: f.companyId,
      saleId: otherSale.id,
      productId: f.product.id,
      name: 'Item schema outra unidade',
      unitPriceCents: 100,
      quantity: 1,
    },
  });
  const otherReceipt = await db.posReceipt.create({
      data: {
        companyId: f.companyId,
        saleId: otherSale.id,
        cashSessionId: f.otherCash.id,
        idempotencyKey: randomUUID(),
        amountCents: 100,
        method: 'CASH',
        recordedById: a.actor.userId,
      },
    }),
    otherRefund = await db.posRefund.create({
      data: {
        companyId: f.companyId,
        saleId: otherSale.id,
        receiptId: otherReceipt.id,
        cashSessionId: f.otherCash.id,
        idempotencyKey: randomUUID(),
        amountCents: 50,
        reason: 'Fixture schema',
        recordedById: a.actor.userId,
      },
    });
  const before = await db.posSale.findUniqueOrThrow({
      where: { id: otherSale.id },
      include: { payments: true, refunds: true },
    }),
    board = await ops.board(a.actor);
  expect(board.sales.map((s) => s.id)).toEqual([f.sale.id]);
  expect(board.cash?.id).toBe(f.cash.id);
  await expect(
    ops.openSale(a.actor, { idempotencyKey: otherSale.idempotencyKey }),
  ).rejects.toThrow('outra unidade');
  await expect(
    ops.receive(a.actor, otherSale.id, {
      idempotencyKey: otherReceipt.idempotencyKey,
      amountCents: 100,
      method: 'CASH',
      confirmed: true,
    }),
  ).rejects.toThrow();
  await expect(
    ops.refund(a.actor, otherReceipt.id, {
      idempotencyKey: otherRefund.idempotencyKey,
      amountCents: 50,
      reason: otherRefund.reason,
      confirmed: true,
    }),
  ).rejects.toThrow();
  await expect(
    ops.cancel(a.actor, otherSale.id, { reason: 'Tentativa indevida QA' }),
  ).rejects.toThrow();
  const receipt = await ops.receive(a.actor, f.sale.id, {
    idempotencyKey: randomUUID(),
    amountCents: 100,
    method: 'CASH',
    confirmed: true,
  });
  expect(receipt.cashSessionId).toBe(f.cash.id);
  const refund = await ops.refund(a.actor, receipt.id, {
    idempotencyKey: randomUUID(),
    amountCents: 100,
    reason: 'Devolução manual fictícia QA',
    confirmed: true,
  });
  expect(refund.cashSessionId).toBe(f.cash.id);
  expect(
    await db.posSale.findUniqueOrThrow({
      where: { id: otherSale.id },
      include: { payments: true, refunds: true },
    }),
  ).toEqual(before);
  await expect(ops.board({ ...a.actor, unitId: f.draft.id })).rejects.toThrow();
  expect(await financialSnapshot()).toBe(legacyBefore);
});

test('operational context requires the expected canonical unit and revalidates live grants', async () => {
  const auth = await identity(a.actor);
  const main = await db.businessUnit.findFirstOrThrow({
    where: { companyId: a.company.id, isDefault: true },
  });
  for (const header of [undefined, 'main', main.id])
    expect((await unitSession.operation(auth, header)).unitId).toBeNull();
  for (const header of [randomUUID(), 'invalid', ['main']])
    await expect(unitSession.operation(auth, header)).rejects.toThrow();
  const user = await db.user.create({
    data: {
      name: 'Unidade QA',
      email: randomUUID() + '@qa.invalid',
      passwordHash: 'not-a-login',
    },
  });
  const member = await db.membership.create({
    data: {
      companyId: a.company.id,
      userId: user.id,
      role: 'RECEPTIONIST',
      unitAccessMode: 'SELECTED',
    },
  });
  const staff = await identity({ userId: user.id, companyId: a.company.id });
  await expect(unitSession.operation(staff, 'main')).rejects.toThrow();
  await db.membershipUnitAccess.create({
    data: { companyId: a.company.id, membershipId: member.id, unitId: main.id },
  });
  expect((await unitSession.operation(staff, 'main')).role).toBe(
    'RECEPTIONIST',
  );
  await db.membership.update({
    where: { id: member.id },
    data: { restrictedCapabilities: ['pos'] },
  });
  expect(
    (await unitSession.operation(staff, 'main')).restrictedCapabilities,
  ).toEqual(['pos']);
  await db.membershipUnitAccess.deleteMany({
    where: { membershipId: member.id },
  });
  await expect(unitSession.operation(staff, 'main')).rejects.toThrow();
  const draft = await db.businessUnit.create({
    data: {
      companyId: a.company.id,
      name: 'Contexto draft',
      slug: 'contexto-draft',
    },
  });
  await db.authSession.update({
    where: { id: auth.session.id },
    data: { selectedUnitId: draft.id },
  });
  await expect(unitSession.operation(auth, draft.id)).rejects.toThrow();
});

test('inventory counts and consumes only main lots, preserving aggregate and draft-unit balances', async () => {
  const ops = new OperationsService(db as never, rights),
    inventory = new InventoryService(db as never, ops, rights);
  await db.planFeature.create({
    data: {
      planId: a.plan.id,
      code: 'inventory',
      name: 'Estoque QA',
      enabled: true,
    },
  });
  const draft = await db.businessUnit.create({
    data: {
      companyId: a.company.id,
      name: 'Lotes QA draft',
      slug: 'lotes-qa-draft',
    },
  });
  const product = await db.posProduct.create({
    data: {
      companyId: a.company.id,
      name: 'Material multiunidade QA',
      priceCents: 100,
      stockManaged: true,
      stockMilli: 5000,
    },
  });
  const foreign = await db.posInventoryLot.create({
    data: {
      companyId: a.company.id,
      unitId: draft.id,
      productId: product.id,
      code: 'draft',
      quantityMilli: 5000,
      unitCostCents: 20,
    },
  });
  const move = (type: string, extra: Record<string, unknown>) =>
    inventory.move(a.actor, {
      productId: product.id,
      type,
      reason: 'Contagem fictícia QA',
      idempotencyKey: randomUUID(),
      ...extra,
    });
  await move('INVENTORY', { countedMilli: 2000 });
  expect(
    (await db.posProduct.findUniqueOrThrow({ where: { id: product.id } }))
      .stockMilli,
  ).toBe(7000);
  expect(
    (await inventory.dashboard(a.actor)).products.find(
      (p) => p.id === product.id,
    )?.stockMilli,
  ).toBe(2000);
  expect(
    (await inventory.dashboard(a.actor)).lots.some((l) => l.id === foreign.id),
  ).toBe(false);
  await move('INTERNAL', { quantityMilli: 1000 });
  await expect(move('INTERNAL', { quantityMilli: 2000 })).rejects.toThrow(
    'insuficiente',
  );
  expect(
    (await db.posInventoryLot.findUniqueOrThrow({ where: { id: foreign.id } }))
      .quantityMilli,
  ).toBe(5000);
  expect(
    (await db.posProduct.findUniqueOrThrow({ where: { id: product.id } }))
      .stockMilli,
  ).toBe(6000);
  const outgoing = await db.posInventoryMovement.findFirstOrThrow({
    where: {
      companyId: a.company.id,
      lot: { productId: product.id, unitId: null },
      quantityMilli: { lt: 0 },
    },
  });
  await inventory.restore(a.actor, outgoing.id, {
    quantityMilli: 500,
    reason: 'Devolução física QA',
    idempotencyKey: randomUUID(),
  });
  const returned = await inventory.dashboard(a.actor);
  expect(returned.products.find((p) => p.id === product.id)?.stockMilli).toBe(
    1500,
  );
  expect(
    (await db.posProduct.findUniqueOrThrow({ where: { id: product.id } }))
      .stockMilli,
  ).toBe(6500);
  const foreignOp = await db.posInventoryOperation.create({
    data: {
      companyId: a.company.id,
      unitId: draft.id,
      sourceKey: randomUUID(),
      requestHash: 'fixture',
      type: 'ENTRY',
      actorId: a.actor.userId,
      reason: 'Fixture draft',
    },
  });
  await expect(
    inventory.move(a.actor, {
      productId: product.id,
      type: 'ENTRY',
      quantityMilli: 1000,
      reason: 'Tentativa replay QA',
      idempotencyKey: foreignOp.sourceKey,
    }),
  ).rejects.toThrow('Chave');
});

test('financial summaries and paginated export exclude stored draft-unit receipts and bind cursors to unit', async () => {
  const f = await parentScopeFixture(),
    report = new FinancialReportService(db as never);
  const foreignSale = await db.posSale.create({
    data: {
      companyId: f.companyId,
      unitId: f.draft.id,
      idempotencyKey: randomUUID(),
      requestHash: 'fixture',
      openedById: a.actor.userId,
    },
  });
  for (const [saleId, cashSessionId, amountCents] of [
    [f.sale.id, f.cash.id, 100],
    [foreignSale.id, f.otherCash.id, 999],
  ] as const) {
    await db.posReceipt.create({
      data: {
        companyId: f.companyId,
        saleId,
        cashSessionId,
        amountCents,
        idempotencyKey: randomUUID(),
        method: 'CASH',
        recordedById: a.actor.userId,
      },
    });
  }
  const main = await report.report(a.actor),
    entries = await report.entries(a.actor);
  expect(main.totals.receivedCents).toBe(100);
  expect(main.cashSessions.map((c) => c.id)).toEqual([f.cash.id]);
  expect(entries.entries.map((e) => e.amountCents)).toEqual([100]);
  const period = {
    companyId: f.companyId,
    from: entries.period.from,
    to: entries.period.to,
  };
  vi.stubEnv('AUTH_JWT_SECRET', '2'.repeat(64));
  try {
    const cursor = encodeReportCursor({
      ...period,
      unitId: f.draft.id,
      asOf: entries.asOf,
      at: entries.entries[0].at.toISOString(),
      kind: 'recebimento',
      id: entries.entries[0].id,
    });
    await expect(report.entries(a.actor, { cursor })).rejects.toThrow('Cursor');
    const legacy = encodeReportCursor({
      ...period,
      asOf: entries.asOf,
      at: entries.entries[0].at.toISOString(),
      kind: 'recebimento',
      id: entries.entries[0].id,
    });
    expect(decodeReportCursor(legacy, { ...period, unitId: null }).id).toBe(
      entries.entries[0].id,
    );
    expect(() =>
      decodeReportCursor(legacy, { ...period, unitId: f.draft.id }),
    ).toThrow('Cursor');
  } finally {
    vi.unstubAllEnvs();
  }
});

test('business intelligence scopes cash flow and expenses, rejects foreign expense reversal and cursor', async () => {
  const f = await parentScopeFixture();
  await db.planFeature.create({
    data: {
      planId: a.plan.id,
      code: 'business_intelligence',
      name: 'BI QA',
      enabled: true,
    },
  });
  const ops = new OperationsService(db as never, rights),
    expenses = new ExpenseService(db as never, rights, ops),
    bi = new IntelligenceService(db as never, rights);
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
  }).format(new Date());
  const foreign = await db.businessExpense.create({
    data: {
      companyId: a.company.id,
      unitId: f.draft.id,
      idempotencyKey: randomUUID(),
      requestHash: 'fixture',
      amountCents: 900,
      category: 'OTHER',
      description: 'Fixture draft QA',
      method: 'PIX',
      reference: 'sem liquidação externa',
      incurredOn: new Date(today + 'T00:00:00Z'),
      paidAt: new Date(),
      actorId: a.actor.userId,
    },
  });
  const body = {
    idempotencyKey: randomUUID(),
    amountCents: 100,
    category: 'OTHER',
    description: 'Despesa QA principal',
    method: 'PIX',
    reference: 'registro manual fictício',
    incurredOn: today,
    paidOn: today,
    confirmed: true,
  };
  const main = await expenses.record(a.actor, body);
  expect(main.unitId).toBeNull();
  const report = await bi.report(a.actor, {});
  expect(report.totals.expensesPaidCents).toBe(100);
  expect(report.expenses.map((e) => e.id)).toEqual([main.id]);
  await expect(bi.expenses(a.actor, { cursor: foreign.id })).rejects.toThrow(
    'Cursor',
  );
  await expect(
    expenses.reverse(a.actor, foreign.id, {
      idempotencyKey: randomUUID(),
      reason: 'Tentativa QA',
      reference: 'QA',
      confirmed: true,
    }),
  ).rejects.toThrow('não encontrada');
  await expect(
    expenses.record(a.actor, {
      ...body,
      idempotencyKey: foreign.idempotencyKey,
    }),
  ).rejects.toThrow('Chave');
  await expenses.reverse(a.actor, main.id, {
    idempotencyKey: randomUUID(),
    reason: 'Devolução fictícia QA',
    reference: 'QA manual',
    confirmed: true,
  });
  expect((await bi.report(a.actor, {})).totals.expensesPaidCents).toBe(0);
  expect(
    (await db.businessExpense.findUniqueOrThrow({ where: { id: foreign.id } }))
      .amountCents,
  ).toBe(900);
});

test('resource management cannot expose or remove another unit room, block or service assignment', async () => {
  const f = await parentScopeFixture(),
    ops = new OperationsService(db as never, rights),
    resources = new ResourcesService(db as never, ops, rights);
  await db.planFeature.create({
    data: {
      planId: a.plan.id,
      code: 'shared_resources',
      name: 'Recursos QA',
      enabled: true,
    },
  });
  const service = await db.service.create({
    data: {
      companyId: a.company.id,
      name: 'Serviço salas QA',
      durationMinutes: 30,
      priceCents: 100,
    },
  });
  const foreign = await db.sharedResource.create({
    data: {
      companyId: a.company.id,
      unitId: f.draft.id,
      name: 'Sala draft QA',
      kind: 'ROOM',
    },
  });
  await db.serviceResourceLink.create({
    data: {
      companyId: a.company.id,
      serviceId: service.id,
      resourceId: foreign.id,
    },
  });
  const main = await resources.create(a.actor, {
    id: randomUUID(),
    name: 'Sala principal QA',
    kind: 'ROOM',
  });
  await resources.assign(a.actor, service.id, { resourceIds: [main.id] });
  expect(
    await db.serviceResourceLink.count({ where: { serviceId: service.id } }),
  ).toBe(2);
  const listed = await resources.list(a.actor);
  expect(listed.resources.map((r) => r.id)).toEqual([main.id]);
  expect(
    listed.services
      .find((s) => s.id === service.id)
      ?.resourceLinks.map((r) => r.resourceId),
  ).toEqual([main.id]);
  await expect(
    resources.state(a.actor, foreign.id, { active: false }),
  ).rejects.toThrow();
  await expect(
    resources.create(a.actor, {
      id: foreign.id,
      name: foreign.name,
      kind: foreign.kind,
    }),
  ).rejects.toThrow('Identificador');
  await expect(
    resources.assign(a.actor, service.id, { resourceIds: [foreign.id] }),
  ).rejects.toThrow();
  await resources.assign(a.actor, service.id, { resourceIds: [] });
  expect(
    (
      await db.serviceResourceLink.findMany({
        where: { serviceId: service.id },
      })
    ).map((r) => r.resourceId),
  ).toEqual([foreign.id]);
  const block = await db.resourceBlock.create({
    data: {
      id: randomUUID(),
      companyId: a.company.id,
      resourceId: foreign.id,
      startsAt: new Date(),
      endsAt: new Date(Date.now() + 3600000),
      reason: 'Bloqueio schema QA',
      actorId: a.actor.userId,
    },
  });
  await expect(resources.unblock(a.actor, block.id)).rejects.toThrow();
  await expect(
    resources.block(a.actor, foreign.id, {
      id: block.id,
      startsAt: block.startsAt.toISOString(),
      endsAt: block.endsAt.toISOString(),
      reason: block.reason,
    }),
  ).rejects.toThrow();
  expect(
    (await db.resourceBlock.findUniqueOrThrow({ where: { id: block.id } }))
      .active,
  ).toBe(true);
});

test('agenda lists and decisions stay in main and replacing availability preserves the draft schedule', async () => {
  const f = await parentScopeFixture(),
    bookings = new BookingsService(db as never, rights);
  const professional = await db.professionalProfile.create({
    data: {
      companyId: a.company.id,
      membershipId: a.actor.membershipId,
      displayName: 'Profissional agenda QA',
    },
  });
  const service = await db.service.create({
    data: {
      companyId: a.company.id,
      name: 'Agenda QA',
      durationMinutes: 30,
      priceCents: 100,
    },
  });
  const customer = await db.customerProfile.create({
    data: {
      companyId: a.company.id,
      name: 'Cliente fictício agenda QA',
      phone: '+5511999990011',
    },
  });
  const start = new Date(Date.now() + 86400000),
    end = new Date(start.getTime() + 1800000);
  const requests: Array<{ id: string }> = [];
  for (const unitId of [null, f.draft.id])
    requests.push(
      await db.bookingRequest.create({
        data: {
          companyId: a.company.id,
          unitId,
          customerId: customer.id,
          idempotencyKey: randomUUID(),
          requestHash: 'fixture',
          termsVersion: 'QA-schema',
          privacyVersion: 'QA-schema',
          status: 'CONFIRMED',
          holdExpiresAt: new Date(Date.now() + 600000),
          items: {
            create: {
              serviceId: service.id,
              professionalId: professional.id,
              serviceName: service.name,
              durationMinutes: 30,
              priceCents: 100,
              startsAt: start,
              endsAt: end,
            },
          },
        },
      }),
    );
  expect(
    (
      await bookings.listRequests(a.company.id, 'OWNER', a.actor.membershipId)
    ).map((r) => r.id),
  ).toEqual([requests[0].id]);
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
  }).format(start);
  expect(
    (
      await bookings.agenda(a.company.id, 'OWNER', a.actor.membershipId, date)
    ).items.map((i) => i.request.id),
  ).toEqual([requests[0].id]);
  await expect(
    bookings.decide(a.company.id, requests[1].id, 'REJECTED'),
  ).rejects.toThrow('não encontrada');
  const ops = new OperationsService(db as never, rights),
    reschedule = new ReschedulingService(db as never, ops),
    confirmations = new ConfirmationsService(db as never, ops, rights);
  expect(
    (await confirmations.history(a.actor, customer.id)).requests.map(
      (r) => r.id,
    ),
  ).toEqual([requests[0].id]);
  await expect(
    confirmations.review(a.actor, requests[1].id, {
      type: 'NO_SHOW',
      reason: 'Tentativa outra unidade QA',
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toThrow();
  await expect(
    bookings.cancel(
      a.company.id,
      requests[1].id,
      a.actor.userId,
      'Tentativa outra unidade QA',
    ),
  ).rejects.toThrow();
  const foreignItem = await db.bookingRequestItem.findFirstOrThrow({
    where: { requestId: requests[1].id },
  });
  await expect(
    reschedule.move(a.actor, requests[1].id, {
      idempotencyKey: randomUUID(),
      reason: 'Tentativa outra unidade QA',
      items: [
        {
          itemId: foreignItem.id,
          professionalId: professional.id,
          startsAt: new Date(start.getTime() + 3600000).toISOString(),
        },
      ],
    }),
  ).rejects.toThrow();
  expect(
    (
      await db.bookingRequest.findUniqueOrThrow({
        where: { id: requests[1].id },
      })
    ).status,
  ).toBe('CONFIRMED');
  const waitlist = new WaitlistService(db as never, rights, bookings, ops);
  await db.waitlistSettings.create({
    data: {
      companyId: a.company.id,
      enabled: true,
      cancelOnConfirmation: true,
    },
  });
  const clientUser = await db.user.create({
    data: {
      name: 'Cliente espera QA',
      email: randomUUID() + '@qa.invalid',
      passwordHash: 'not-a-login',
    },
  });
  await db.customerProfile.update({
    where: { id: customer.id },
    data: { userId: clientUser.id },
  });
  const entries = [];
  for (const unitId of [null, f.draft.id])
    entries.push(
      await db.waitlistEntry.create({
        data: {
          companyId: a.company.id,
          unitId,
          customerId: customer.id,
          serviceId: service.id,
          professionalId: professional.id,
          fromDate: date,
          toDate: date,
          weekdays: [start.getUTCDay()],
          startMinute: 0,
          endMinute: 1440,
          idempotencyKey: randomUUID(),
          requestHash: 'QA-fixture',
          consentedAt: new Date(),
        },
      }),
    );
  const opportunity = await db.waitlistOpportunity.create({
    data: {
      companyId: a.company.id,
      entryId: entries[1].id,
      professionalId: professional.id,
      startsAt: start,
      expiresAt: new Date(Date.now() + 600000),
    },
  });
  const waitBoard = await waitlist.board(a.actor);
  expect(waitBoard.entries.map((e) => e.id)).toEqual([entries[0].id]);
  expect(waitBoard.opportunities).toHaveLength(0);
  await expect(
    db.$transaction((tx) =>
      validateWaitlistConversion(
        tx,
        a.company.id,
        customer.id,
        opportunity.id,
        [
          {
            serviceId: service.id,
            professionalId: professional.id,
            startsAt: start,
          },
        ],
      ),
    ),
  ).rejects.toThrow('Oportunidade');
  await db.$transaction((tx) =>
    completeWaitlistConversion(
      tx,
      a.company.id,
      requests[0].id,
      customer.id,
      'CONFIRMED',
      [{ serviceId: service.id, professionalId: professional.id }],
    ),
  );
  expect(
    (await db.waitlistEntry.findUniqueOrThrow({ where: { id: entries[0].id } }))
      .status,
  ).toBe('FULFILLED');
  expect(
    (await db.waitlistEntry.findUniqueOrThrow({ where: { id: entries[1].id } }))
      .status,
  ).toBe('WAITING');
  expect(
    (
      await db.waitlistOpportunity.findUniqueOrThrow({
        where: { id: opportunity.id },
      })
    ).status,
  ).toBe('OFFERED');
  const foreign = await db.professionalAvailability.create({
    data: {
      companyId: a.company.id,
      unitId: f.draft.id,
      professionalId: professional.id,
      weekday: 1,
      startMinute: 600,
      endMinute: 660,
    },
  });
  await bookings.setAvailability(a.company.id, professional.id, {
    windows: [{ weekday: 2, startMinute: 600, endMinute: 660 }],
  });
  expect(
    await db.professionalAvailability.count({
      where: { professionalId: professional.id },
    }),
  ).toBe(2);
  expect(
    (
      await db.professionalAvailability.findUniqueOrThrow({
        where: { id: foreign.id },
      })
    ).unitId,
  ).toBe(f.draft.id);
});

test('unit catalog bootstraps only main, audits concurrent assignment and scopes public and POS catalogs', async () => {
  const main = await db.businessUnit.findFirstOrThrow({
    where: { companyId: a.company.id, isDefault: true },
  });
  const service = await db.service.create({
    data: {
      companyId: a.company.id,
      name: 'Catálogo por unidade QA',
      durationMinutes: 30,
      priceCents: 100,
    },
  });
  const pro = await db.professionalProfile.create({
    data: {
      companyId: a.company.id,
      membershipId: a.actor.membershipId,
      displayName: 'Profissional catálogo QA',
    },
  });
  await db.serviceProfessional.create({
    data: {
      companyId: a.company.id,
      serviceId: service.id,
      professionalId: pro.id,
    },
  });
  const draft = await units.createDraft(a.actor, {
    id: randomUUID(),
    name: 'Catálogo filial QA',
    slug: 'catalogo-filial',
  });
  expect(await db.unitService.count({ where: { serviceId: service.id } })).toBe(
    1,
  );
  expect(
    await db.unitProfessional.count({ where: { professionalId: pro.id } }),
  ).toBe(1);
  expect(
    (await units.catalog(a.actor, draft.id, { kind: 'SERVICE' })).records[0]
      .assigned,
  ).toBe(false);
  const assign = {
    kind: 'SERVICE',
    recordId: service.id,
    enabled: true,
    expectedAssigned: false,
  };
  await Promise.all([
    units.setCatalog(a.actor, draft.id, assign),
    units.setCatalog(a.actor, draft.id, assign),
  ]);
  expect(
    await db.administrativeAudit.count({
      where: { entityId: draft.id, action: 'UNIT_CATALOG_CHANGED' },
    }),
  ).toBe(1);
  await units.setCatalog(a.actor, draft.id, {
    kind: 'PROFESSIONAL',
    recordId: pro.id,
    enabled: true,
    expectedAssigned: false,
  });
  await expect(
    units.catalog(b.actor, main.id, { kind: 'SERVICE' }),
  ).rejects.toThrow();
  await expect(
    units.setCatalog({ ...a.actor, role: 'PROFESSIONAL' }, draft.id, assign),
  ).rejects.toThrow();
  await expect(
    db.unitService.create({
      data: {
        companyId: b.company.id,
        unitId: draft.id,
        serviceId: service.id,
      },
    }),
  ).rejects.toThrow();
  const bookings = new BookingsService(db as never, rights),
    ops = new OperationsService(db as never, rights);
  expect(
    (await bookings.catalog(a.company.slug)).services.map((s) => s.id),
  ).toEqual([service.id]);
  await units.setCatalog(a.actor, main.id, {
    ...assign,
    enabled: false,
    expectedAssigned: true,
  });
  expect((await bookings.catalog(a.company.slug)).services).toHaveLength(0);
  expect((await ops.catalog(a.actor)).services).toHaveLength(0);
  const sale = await ops.openSale(a.actor, { idempotencyKey: randomUUID() });
  await expect(
    ops.addLine(a.actor, sale.id, {
      serviceId: service.id,
      professionalId: pro.id,
    }),
  ).rejects.toThrow('indisponível');
  expect(
    await db.unitService.count({
      where: { serviceId: service.id, unitId: draft.id },
    }),
  ).toBe(1);
  expect(
    await db.professionalProfile.count({
      where: { membershipId: a.actor.membershipId },
    }),
  ).toBe(1);
});

test('unit catalog removal preserves future obligations and audit failure rolls assignment back', async () => {
  const main = await db.businessUnit.findFirstOrThrow({
    where: { companyId: a.company.id, isDefault: true },
  });
  const service = await db.service.create({
    data: {
      companyId: a.company.id,
      name: 'Vínculo com compromisso QA',
      durationMinutes: 30,
      priceCents: 100,
    },
  });
  const pro = await db.professionalProfile.create({
    data: {
      companyId: a.company.id,
      membershipId: a.actor.membershipId,
      displayName: 'Equipe QA',
    },
  });
  const customer = await db.customerProfile.create({
    data: { companyId: a.company.id, name: 'Cliente fictício QA' },
  });
  await db.bookingRequest.create({
    data: {
      companyId: a.company.id,
      customerId: customer.id,
      idempotencyKey: randomUUID(),
      requestHash: 'fixture',
      termsVersion: 'QA-schema',
      privacyVersion: 'QA-schema',
      status: 'CONFIRMED',
      holdExpiresAt: new Date(),
      items: {
        create: {
          serviceId: service.id,
          professionalId: pro.id,
          serviceName: service.name,
          durationMinutes: 30,
          priceCents: 100,
          startsAt: new Date(Date.now() + 86400000),
          endsAt: new Date(Date.now() + 88200000),
        },
      },
    },
  });
  for (const [kind, recordId] of [
    ['SERVICE', service.id],
    ['PROFESSIONAL', pro.id],
  ])
    await expect(
      units.setCatalog(a.actor, main.id, {
        kind,
        recordId,
        enabled: false,
        expectedAssigned: true,
      }),
    ).rejects.toThrow('aberto');
  const draft = await units.createDraft(a.actor, {
    id: randomUUID(),
    name: 'Rollback catálogo QA',
    slug: 'rollback-catalogo',
  });
  await pool.query(
    `CREATE FUNCTION qa_catalog_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='UNIT_CATALOG_CHANGED' THEN RAISE EXCEPTION 'QA_FAIL'; END IF; RETURN NEW; END $$;CREATE TRIGGER qa_catalog_audit_fail BEFORE INSERT ON "AdministrativeAudit" FOR EACH ROW EXECUTE FUNCTION qa_catalog_audit_fail()`,
  );
  try {
    await expect(
      units.setCatalog(a.actor, draft.id, {
        kind: 'SERVICE',
        recordId: service.id,
        enabled: true,
        expectedAssigned: false,
      }),
    ).rejects.toThrow('QA_FAIL');
    expect(
      await db.unitService.count({
        where: { unitId: draft.id, serviceId: service.id },
      }),
    ).toBe(0);
  } finally {
    await pool.query(
      'DROP TRIGGER qa_catalog_audit_fail ON "AdministrativeAudit"; DROP FUNCTION qa_catalog_audit_fail()',
    );
  }
  expect(await financialSnapshot()).toBe(legacyBefore);
});

test('public main aliases preserve request idempotency and never expose or accept draft unit selection', async () => {
  const bookings = new BookingsService(db as never, rights);
  const service = await db.service.create({
    data: {
      companyId: a.company.id,
      name: 'Agenda pública unidade QA',
      durationMinutes: 30,
      priceCents: 100,
    },
  });
  const professional = await db.professionalProfile.create({
    data: {
      companyId: a.company.id,
      membershipId: a.actor.membershipId,
      displayName: 'Equipe pública QA',
    },
  });
  await db.serviceProfessional.create({
    data: {
      companyId: a.company.id,
      serviceId: service.id,
      professionalId: professional.id,
    },
  });
  await bookings.setAvailability(a.company.id, professional.id, {
    windows: Array.from({ length: 7 }, (_, weekday) => ({
      weekday,
      startMinute: 0,
      endMinute: 1440,
    })),
  });
  const draft = await units.createDraft(a.actor, {
    id: randomUUID(),
    name: 'Oculta do público QA',
    slug: 'oculta-publico',
  });
  const catalog = await bookings.catalog(a.company.slug, 'principal');
  expect(catalog.unitId).toBeNull();
  expect(catalog.units).toHaveLength(1);
  expect(catalog.units[0].isDefault).toBe(true);
  expect(await bookings.publicUnitId(a.company.slug, 'principal')).toBeNull();
  for (const value of [draft.slug, 'inexistente', randomUUID(), ['principal']])
    await expect(bookings.catalog(a.company.slug, value)).rejects.toThrow();
  const body = {
    unitSlug: 'principal',
    idempotencyKey: randomUUID(),
    termsAccepted: true,
    customer: {
      name: 'Cliente público fictício QA',
      email: randomUUID() + '@qa.invalid',
      phone: '+5511999990022',
    },
    items: [
      {
        serviceId: service.id,
        professionalId: professional.id,
        startsAt: new Date(Date.now() + 86400000).toISOString(),
      },
    ],
  };
  const first = await bookings.request(a.company.slug, body);
  const { unitSlug: _unit, ...legacy } = body;
  expect((await bookings.request(a.company.slug, legacy)).id).toBe(first.id);
  expect(
    (await db.bookingRequest.findUniqueOrThrow({ where: { id: first.id } }))
      .unitId,
  ).toBeNull();
  await expect(
    bookings.request(a.company.slug, {
      ...body,
      idempotencyKey: randomUUID(),
      unitSlug: draft.slug,
    }),
  ).rejects.toThrow('indisponível');
});

test('staff intake assignments are unit scoped while client ownership spans units and revoked grants deny access', async () => {
  const { IntakeService } = await import('../src/intake/intake.service.js'),
    { SecretVault } = await import('../src/billing/secret-vault.js');
  const f = await parentScopeFixture(),
    ops = new OperationsService(db as never, rights),
    intake = new IntakeService(db as never, ops, rights, new SecretVault());
  await db.planFeature.create({
    data: {
      planId: a.plan.id,
      code: 'advanced_intake',
      name: 'Anamnese QA',
      enabled: true,
    },
  });
  const user = await db.user.create({
      data: {
        name: 'Cliente anamnese fictício QA',
        email: randomUUID() + '@qa.invalid',
        passwordHash: 'not-a-login',
      },
    }),
    membership = await db.membership.create({
      data: { companyId: a.company.id, userId: user.id, role: 'CLIENT' },
    }),
    customer = await db.customerProfile.create({
      data: { companyId: a.company.id, userId: user.id, name: user.name },
    }),
    client = {
      companyId: a.company.id,
      userId: user.id,
      membershipId: membership.id,
      role: 'CLIENT',
    };
  const staffUser = await db.user.create({
      data: {
        name: 'Profissional clínico fictício QA',
        email: randomUUID() + '@qa.invalid',
        passwordHash: 'not-a-login',
      },
    }),
    staffMember = await db.membership.create({
      data: {
        companyId: a.company.id,
        userId: staffUser.id,
        role: 'PROFESSIONAL',
        unitAccessMode: 'SELECTED',
      },
    }),
    professional = await db.professionalProfile.create({
      data: {
        companyId: a.company.id,
        membershipId: staffMember.id,
        displayName: staffUser.name,
      },
    }),
    staff = {
      companyId: a.company.id,
      userId: staffUser.id,
      membershipId: staffMember.id,
      role: 'PROFESSIONAL',
    };
  await db.membershipUnitAccess.create({
    data: {
      companyId: a.company.id,
      membershipId: staffMember.id,
      unitId: f.main.id,
    },
  });
  const service = await db.service.create({
      data: {
        companyId: a.company.id,
        name: 'Consulta clínica QA',
        durationMinutes: 30,
        priceCents: 100,
      },
    }),
    form = await intake.create(a.actor, {
      id: randomUUID(),
      definition: {
        title: 'Ficha fictícia QA',
        retentionDays: 30,
        consentText: 'Consentimento de teste fictício QA, sem conteúdo real.',
        fields: [
          {
            id: 'note',
            label: 'Observação fictícia',
            type: 'TEXT',
            required: true,
          },
        ],
      },
    });
  await intake.state(a.actor, form.id, { active: true });
  const revision = await db.intakeRevision.findFirstOrThrow({
      where: { formId: form.id },
    }),
    assignments = [];
  for (const unitId of [null, f.draft.id]) {
    const request = await db.bookingRequest.create({
      data: {
        companyId: a.company.id,
        unitId,
        customerId: customer.id,
        idempotencyKey: randomUUID(),
        requestHash: 'QA-storage',
        termsVersion: 'QA-schema',
        privacyVersion: 'QA-schema',
        status: 'CONFIRMED',
        holdExpiresAt: new Date(),
        items: {
          create: {
            serviceId: service.id,
            professionalId: professional.id,
            serviceName: service.name,
            durationMinutes: 30,
            priceCents: 100,
            startsAt: new Date(Date.now() + 86400000),
            endsAt: new Date(Date.now() + 88200000),
          },
        },
      },
    });
    if (unitId === null)
      assignments.push(
        await intake.assign(a.actor, {
          id: randomUUID(),
          requestId: request.id,
          formId: form.id,
        }),
      );
    else {
      await expect(
        intake.assign(a.actor, {
          id: randomUUID(),
          requestId: request.id,
          formId: form.id,
        }),
      ).rejects.toThrow();
      assignments.push(
        await db.intakeAssignment.create({
          data: {
            companyId: a.company.id,
            requestId: request.id,
            customerId: customer.id,
            revisionId: revision.id,
            actorId: a.actor.userId,
          },
        }),
      );
    }
  }
  expect(
    (await intake.assignments(a.actor)).assignments.map((r) => r.id),
  ).toEqual([assignments[0].id]);
  expect(
    (await intake.assignments(staff)).assignments.map((r) => r.id),
  ).toEqual([assignments[0].id]);
  await expect(intake.detail(staff, assignments[1].id)).rejects.toThrow();
  expect((await intake.assignments(client)).assignments).toHaveLength(2);
  expect((await intake.detail(client, assignments[1].id)).id).toBe(
    assignments[1].id,
  );
  await db.membershipUnitAccess.deleteMany({
    where: { membershipId: staffMember.id },
  });
  await expect(intake.assignments(staff)).rejects.toMatchObject({
    status: 403,
    response: expect.objectContaining({ code: 'UNIT_ACCESS_REQUIRED' }),
  });
  expect((await intake.assignments(client)).assignments).toHaveLength(2);
});

test('unit review statistics and moderation exclude stored foreign-unit history while personal rights remain available', async () => {
  const { ReviewsService } = await import('../src/reviews/reviews.service.js');
  const f = await parentScopeFixture(),
    ops = new OperationsService(db as never, rights),
    reviews = new ReviewsService(db as never, rights, ops);
  await db.planFeature.create({
    data: {
      planId: a.plan.id,
      code: 'verified_reviews',
      name: 'Avaliações QA',
      enabled: true,
    },
  });
  const user = await db.user.create({
      data: {
        name: 'Cliente reputação fictício QA',
        email: randomUUID() + '@qa.invalid',
        passwordHash: 'not-a-login',
      },
    }),
    member = await db.membership.create({
      data: { companyId: a.company.id, userId: user.id, role: 'CLIENT' },
    }),
    customer = await db.customerProfile.create({
      data: { companyId: a.company.id, userId: user.id, name: user.name },
    }),
    client = {
      companyId: a.company.id,
      userId: user.id,
      membershipId: member.id,
      role: 'CLIENT',
    };
  const service = await db.service.create({
      data: {
        companyId: a.company.id,
        name: 'Atendimento para avaliação QA',
        durationMinutes: 30,
        priceCents: 100,
      },
    }),
    pro = await db.professionalProfile.create({
      data: {
        companyId: a.company.id,
        membershipId: a.actor.membershipId,
        displayName: 'Profissional QA',
      },
    });
  await db.serviceProfessional.create({
    data: {
      companyId: a.company.id,
      serviceId: service.id,
      professionalId: pro.id,
    },
  });
  const sale = await ops.openSale(a.actor, {
    customerId: customer.id,
    idempotencyKey: randomUUID(),
  });
  await ops.addLine(a.actor, sale.id, {
    serviceId: service.id,
    professionalId: pro.id,
  });
  const line = await db.posSaleLine.findFirstOrThrow({
    where: { saleId: sale.id },
  });
  await ops.lineAction(a.actor, line.id, 'start');
  await ops.lineAction(a.actor, line.id, 'complete');
  await ops.receive(a.actor, sale.id, {
    method: 'CASH',
    amountCents: 100,
    idempotencyKey: randomUUID(),
    confirmed: true,
  });
  await ops.finalize(a.actor, sale.id);
  await reviews.submit(client, {
    saleId: sale.id,
    idempotencyKey: randomUUID(),
    rating: 5,
    comment: 'Comentário fictício QA',
    publicConsent: false,
  });
  // Storage fixture only: this additional unit stays DRAFT; it is not a completed or externally paid service.
  const foreignSale = await db.posSale.create({
    data: {
      companyId: a.company.id,
      unitId: f.draft.id,
      customerId: customer.id,
      idempotencyKey: randomUUID(),
      requestHash: 'QA-storage',
      openedById: a.actor.userId,
    },
  });
  const foreign = await db.verifiedReview.create({
    data: {
      companyId: a.company.id,
      saleId: foreignSale.id,
      customerId: customer.id,
      actorId: user.id,
      idempotencyKey: randomUUID(),
      requestHash: 'QA-storage',
      rating: 1,
      comment: 'Histórico fictício de escopo QA',
      visibility: { create: { publicConsent: false } },
    },
  });
  const report = await reviews.list(a.actor);
  expect(report.statistics).toEqual({ count: 1, average: 5 });
  await expect(
    reviews.moderate(a.actor, foreign.id, {
      textHidden: true,
      reason: 'Tentativa de outra unidade QA',
    }),
  ).rejects.toThrow();
  expect((await reviews.personal(user.id)).entries).toHaveLength(2);
  await reviews.withdraw(user.id, foreign.id);
  expect(
    (
      await db.reviewVisibility.findUniqueOrThrow({
        where: { reviewId: foreign.id },
      })
    ).publicConsent,
  ).toBe(false);
});

test('AI tools and usage stay in the authorized unit without allowing model arguments to switch context', async () => {
  const { AssistantService } =
      await import('../src/assistant/assistant.service.js'),
    { UnconfiguredAiProvider } = await import('../src/assistant/provider.js');
  const f = await parentScopeFixture(),
    ops = new OperationsService(db as never, rights),
    bookings = new BookingsService(db as never, rights),
    assistant = new AssistantService(
      db as never,
      ops,
      rights,
      bookings,
      new UnconfiguredAiProvider(),
    );
  await db.planFeature.create({
    data: {
      planId: a.plan.id,
      code: 'ai_assistant',
      name: 'IA contrato QA',
      enabled: true,
    },
  });
  const service = await db.service.create({
      data: {
        companyId: a.company.id,
        name: 'Preço canônico IA QA',
        durationMinutes: 30,
        priceCents: 1234,
      },
    }),
    pro = await db.professionalProfile.create({
      data: {
        companyId: a.company.id,
        membershipId: a.actor.membershipId,
        displayName: 'Profissional IA QA',
      },
    });
  await db.serviceProfessional.create({
    data: {
      companyId: a.company.id,
      serviceId: service.id,
      professionalId: pro.id,
    },
  });
  const catalog = (await assistant.tools(a.actor, {
    tool: 'catalog',
    arguments: {},
  })) as { services: Array<{ id: string; priceCents: number }> };
  expect(catalog.services).toContainEqual(
    expect.objectContaining({ id: service.id, priceCents: 1234 }),
  );
  expect(
    (
      await db.aiToolAudit.findFirstOrThrow({
        where: { companyId: a.company.id },
      })
    ).unitId,
  ).toBeNull();
  const foreign = await db.aiToolAudit.create({
    data: {
      companyId: a.company.id,
      unitId: f.draft.id,
      actorId: a.actor.userId,
      tool: 'catalog',
      status: 'OK',
      provider: 'QA_STORAGE_ONLY',
      reservedCents: 3,
      inputTokens: 999,
    },
  });
  const dashboard = await assistant.dashboard(a.actor);
  expect(dashboard.usage).toHaveLength(1);
  expect(dashboard.usage[0].provider).toBe('TOOL_PROBE');
  expect(dashboard.conversationsStarted).toBeNull();
  await expect(
    assistant.tools(a.actor, {
      tool: 'catalog',
      arguments: { unitId: f.draft.id },
    }),
  ).rejects.toThrow();
  await expect(
    assistant.tools(
      { ...a.actor, unitId: f.draft.id },
      { tool: 'business_info', arguments: {} },
    ),
  ).rejects.toThrow('Unidade');
  await expect(
    db.aiToolAudit.update({
      where: { id: foreign.id },
      data: { unitId: null },
    }),
  ).rejects.toThrow('Immutable operational unit');
  const otherMain = await db.businessUnit.findFirstOrThrow({
    where: { companyId: b.company.id, isDefault: true },
  });
  await expect(
    db.aiToolAudit.create({
      data: {
        companyId: a.company.id,
        unitId: otherMain.id,
        actorId: a.actor.userId,
        tool: 'catalog',
        status: 'OK',
        provider: 'QA_STORAGE_ONLY',
      },
    }),
  ).rejects.toThrow();
  expect(
    await db.posReceipt.count({ where: { companyId: a.company.id } }),
  ).toBe(0);
});

test('AI replay is unit bound but cost and message budgets remain company wide', async () => {
  const { AssistantService } =
      await import('../src/assistant/assistant.service.js'),
    { createHash } = await import('node:crypto');
  const f = await parentScopeFixture(),
    ops = new OperationsService(db as never, rights),
    bookings = new BookingsService(db as never, rights);
  let calls = 0;
  const provider = {
    id: 'LOCAL_QA_CONTRACT',
    available: () => true,
    upperBoundCostCents: () => 3,
    decide: async () => {
      calls++;
      return {
        tool: 'catalog' as const,
        arguments: {},
        usage: { inputTokens: 1, outputTokens: 1, estimatedCostCents: 1 },
      };
    },
  };
  const assistant = new AssistantService(
    db as never,
    ops,
    rights,
    bookings,
    provider,
  );
  await db.planFeature.create({
    data: {
      planId: a.plan.id,
      code: 'ai_assistant',
      name: 'IA contrato QA',
      enabled: true,
    },
  });
  const settings = {
    enabled: true,
    name: 'Contrato QA',
    welcome: 'Assistente de teste QA',
    tone: 'NEUTRAL',
    businessInfo: 'Somente dados fictícios QA',
    schedule: [],
    humanHandoff: true,
    maxMessagesPerDay: 1,
    maxInputTokens: 2000,
    maxOutputTokens: 300,
    maxEstimatedCostCents: 100,
    historyEnabled: false,
    retentionDays: 7,
  };
  await assistant.settings(a.actor, settings);
  const requestKey = randomUUID(),
    message = 'Mensagem fictícia QA para verificar escopo';
  const requestHash = createHash('sha256')
    .update(JSON.stringify({ actorId: a.actor.userId, message }))
    .digest('hex');
  await db.aiToolAudit.create({
    data: {
      companyId: a.company.id,
      unitId: f.draft.id,
      actorId: a.actor.userId,
      tool: 'catalog',
      status: 'OK',
      provider: provider.id,
      requestKey,
      requestHash,
      decision: { tool: 'catalog', arguments: {} },
      reservedCents: 3,
    },
  });
  await expect(
    assistant.interpret(a.actor, { idempotencyKey: requestKey, message }),
  ).rejects.toThrow('Chave');
  await expect(
    assistant.interpret(a.actor, { idempotencyKey: randomUUID(), message }),
  ).rejects.toThrow('AI_MESSAGE_LIMIT');
  expect(calls).toBe(0);
  const user = await db.user.create({
      data: {
        name: 'Gestor unidade QA',
        email: randomUUID() + '@qa.invalid',
        passwordHash: 'not-a-login',
      },
    }),
    member = await db.membership.create({
      data: {
        companyId: a.company.id,
        userId: user.id,
        role: 'ADMIN',
        unitAccessMode: 'SELECTED',
      },
    });
  await db.membershipUnitAccess.create({
    data: {
      companyId: a.company.id,
      membershipId: member.id,
      unitId: f.main.id,
    },
  });
  await expect(
    assistant.settings(
      {
        companyId: a.company.id,
        userId: user.id,
        membershipId: member.id,
        role: 'ADMIN',
      },
      settings,
    ),
  ).rejects.toThrow('global');
  expect(
    (
      await db.aiAssistantSettings.findUniqueOrThrow({
        where: { companyId: a.company.id },
      })
    ).maxMessagesPerDay,
  ).toBe(1);
});

import {UnitAccessService} from '../src/units/unit-access.service.js';
const unitAccess=new UnitAccessService(db as never);
async function accessMember(role:'ADMIN'|'PROFESSIONAL'='ADMIN'){
 const user=await db.user.create({data:{email:randomUUID()+'@qa.invalid',name:'Equipe unidades QA',passwordHash:'not-a-login'}});
 const member=await db.membership.create({data:{companyId:a.company.id,userId:user.id,role}});
 return {user,member,actor:{companyId:a.company.id,userId:user.id,membershipId:member.id,role}};
}
test('owner unit grants revoke only that company context without revoking other-company sessions or history',async()=>{
 const target=await accessMember();
 await db.membership.create({data:{companyId:b.company.id,userId:target.user.id,role:'ADMIN'}});
 const authA=await identity(target.actor),authB=await identity({companyId:b.company.id,userId:target.user.id});
 expect((await unitSession.operation(authA,undefined)).companyId).toBe(a.company.id);
 const before=await financialSnapshot();
 await unitAccess.save(a.actor,target.member.id,{expected:{mode:'ALL',unitIds:[]},policy:{mode:'SELECTED',unitIds:[]},reason:'ACCESS_REVIEW'});
 await expect(unitSession.operation(authA,undefined)).rejects.toThrow();
 expect((await unitSession.operation(authB,undefined)).companyId).toBe(b.company.id);
 const main=await db.businessUnit.findFirstOrThrow({where:{companyId:a.company.id,isDefault:true}});
 await unitAccess.save(a.actor,target.member.id,{expected:{mode:'SELECTED',unitIds:[]},policy:{mode:'SELECTED',unitIds:[main.id]},reason:'CORRECTION'});
 expect((await unitSession.operation(authA,undefined)).unitId).toBeNull();
 expect((await unitSession.operation(authB,undefined)).companyId).toBe(b.company.id);
 expect(await db.authSession.count({where:{userId:target.user.id,revokedAt:null}})).toBe(2);
 expect(await db.membership.count({where:{userId:target.user.id}})).toBe(2);
 expect(await financialSnapshot()).toBe(before);
});
test('unit access writes are owner-only, tenant-safe, optimistic and concurrently idempotent',async()=>{
 const target=await accessMember(),main=await db.businessUnit.findFirstOrThrow({where:{companyId:a.company.id,isDefault:true}}),foreign=await db.businessUnit.findFirstOrThrow({where:{companyId:b.company.id,isDefault:true}});
 const input={expected:{mode:'ALL',unitIds:[]},policy:{mode:'SELECTED',unitIds:[main.id]},reason:'ACCESS_REVIEW'};
 await Promise.all([unitAccess.save(a.actor,target.member.id,input),unitAccess.save(a.actor,target.member.id,input)]);
 expect(await db.administrativeAudit.count({where:{entityId:target.member.id,action:'TEAM_UNIT_ACCESS_CHANGED'}})).toBe(1);
 await expect(unitAccess.save(a.actor,target.member.id,{...input,policy:{mode:'SELECTED',unitIds:[]}})).rejects.toMatchObject({response:{code:'UNIT_ACCESS_CHANGED'}});
 const current=await unitAccess.get(a.actor,target.member.id);
 await expect(unitAccess.save(a.actor,target.member.id,{...input,expected:current,policy:{mode:'SELECTED',unitIds:[foreign.id]}})).rejects.toThrow('Unidade');
 await expect(unitAccess.get(b.actor,target.member.id)).rejects.toThrow('Vínculo');
 await expect(unitAccess.save(target.actor,target.member.id,input)).rejects.toThrow();
 await expect(unitAccess.save(a.actor,a.actor.membershipId,input)).rejects.toThrow();
 await expect(unitAccess.save(a.actor,target.member.id,{...input,expected:current,policy:{mode:'ALL',unitIds:[main.id]}})).rejects.toThrow();
});
test('limiting professional units refuses upcoming commitments and open work without deleting their history',async()=>{
 const target=await accessMember('PROFESSIONAL');
 const profile=await db.professionalProfile.create({data:{companyId:a.company.id,membershipId:target.member.id,displayName:'QA profissional unidades'}});
 const service=await db.service.create({data:{companyId:a.company.id,name:'QA serviço',durationMinutes:30,priceCents:100,professionalLinks:{create:{professionalId:profile.id}}}});
 const customer=await db.customerProfile.create({data:{companyId:a.company.id,name:'QA cliente',phone:'+5511990000000'}});
 const startsAt=new Date(Date.now()+86400000),endsAt=new Date(startsAt.getTime()+1800000);
 const request=await db.bookingRequest.create({data:{companyId:a.company.id,customerId:customer.id,status:'CONFIRMED',idempotencyKey:randomUUID(),holdExpiresAt:endsAt,termsVersion:'QA',privacyVersion:'QA',items:{create:{serviceId:service.id,professionalId:profile.id,serviceName:service.name,priceCents:100,durationMinutes:30,startsAt,endsAt}}}});
 const ops=new OperationsService(db as never,rights),sale=await ops.openSale(a.actor,{customerId:customer.id,idempotencyKey:randomUUID()});
 await ops.addLine(a.actor,sale.id,{serviceId:service.id,professionalId:profile.id});
 const main=await db.businessUnit.findFirstOrThrow({where:{companyId:a.company.id,isDefault:true}});
 const preserved={mode:'SELECTED',unitIds:[main.id]};
 await unitAccess.save(a.actor,target.member.id,{expected:{mode:'ALL',unitIds:[]},policy:preserved,reason:'ACCESS_REVIEW'});
 const input={expected:preserved,policy:{mode:'SELECTED',unitIds:[]},reason:'STAFF_RESPONSIBILITY_CHANGE'};
 await expect(unitAccess.save(a.actor,target.member.id,input)).rejects.toMatchObject({response:{code:'UNIT_ACCESS_PENDING_WORK',upcomingItems:1,openItems:1}});
 expect(await unitAccess.get(a.actor,target.member.id)).toEqual(preserved);
 await new BookingsService(db as never,rights).cancel(a.company.id,request.id,a.actor.userId,'QA acompanhar compromisso');
 await ops.cancel(a.actor,sale.id,{reason:'QA encerrar comanda'});
 await unitAccess.save(a.actor,target.member.id,input);
 expect(await db.bookingRequestItem.count({where:{requestId:request.id}})).toBe(1);
 expect(await db.posSaleLine.count({where:{saleId:sale.id}})).toBe(1);
 expect(await db.professionalProfile.count({where:{membershipId:target.member.id}})).toBe(1);
});
test('unit access audit failure rolls mode and grants back atomically',async()=>{
 const target=await accessMember(),main=await db.businessUnit.findFirstOrThrow({where:{companyId:a.company.id,isDefault:true}});
 await pool.query(`CREATE FUNCTION qa_unit_access_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='TEAM_UNIT_ACCESS_CHANGED' THEN RAISE EXCEPTION 'QA_AUDIT_FAIL'; END IF; RETURN NEW; END $$; CREATE TRIGGER qa_unit_access_audit_fail BEFORE INSERT ON "AdministrativeAudit" FOR EACH ROW EXECUTE FUNCTION qa_unit_access_audit_fail()`);
 try{
  await expect(unitAccess.save(a.actor,target.member.id,{expected:{mode:'ALL',unitIds:[]},policy:{mode:'SELECTED',unitIds:[main.id]},reason:'ACCESS_REVIEW'})).rejects.toThrow('QA_AUDIT_FAIL');
  expect(await unitAccess.get(a.actor,target.member.id)).toEqual({mode:'ALL',unitIds:[]});
  expect(await db.membershipUnitAccess.count({where:{membershipId:target.member.id}})).toBe(0);
 }finally{await pool.query('DROP TRIGGER qa_unit_access_audit_fail ON "AdministrativeAudit";DROP FUNCTION qa_unit_access_audit_fail()');}
});
test('branch-limited admins can move authorized stock but cannot mutate company-wide commercial and clinical settings',async()=>{
 const {LoyaltyService}=await import('../src/operations/loyalty.service.js'),{ReviewsService}=await import('../src/reviews/reviews.service.js'),{CampaignsService}=await import('../src/campaigns/campaigns.service.js'),{IntakeService}=await import('../src/intake/intake.service.js'),{SecretVault}=await import('../src/billing/secret-vault.js'),{WidgetService}=await import('../src/widget/widget.service.js'),{DepositPoliciesService}=await import('../src/bookings/deposit-contract.js');
 const ops=new OperationsService(db as never,rights),inventory=new InventoryService(db as never,ops,rights),loyalty=new LoyaltyService(db as never,ops),reviews=new ReviewsService(db as never,rights,ops),campaigns=new CampaignsService(db as never,rights,ops),intake=new IntakeService(db as never,ops,rights,new SecretVault()),widget=new WidgetService(db as never,rights),deposit=new DepositPoliciesService(db as never,ops);
 for(const code of ['inventory','advanced_intake','advanced_campaigns','booking_widget','verified_reviews'])await db.planFeature.create({data:{planId:a.plan.id,code,name:'Configuração QA',enabled:true}});
 const target=await accessMember(),main=await db.businessUnit.findFirstOrThrow({where:{companyId:a.company.id,isDefault:true}});
 const product=await ops.createProduct(a.actor,{name:'SKU global QA',priceCents:100}),service=await db.service.create({data:{companyId:a.company.id,name:'Serviço global QA',durationMinutes:30,priceCents:100}});
 const config={stockManaged:true,minimumMilli:0,costCents:10,priceCents:100,unit:'UN',reason:'QA configuração'};
 await inventory.configure(a.actor,product.id,config);
 const definition={title:'Ficha global QA',retentionDays:30,consentText:'Consentimento fictício para teste de configuração.',fields:[{id:'note',label:'Observação QA',type:'TEXT',required:true}]};
 const form=await intake.create(a.actor,{id:randomUUID(),definition});
 const campaign=await campaigns.create(a.actor,{idempotencyKey:randomUUID(),name:'Campanha global QA',utmSource:'qa',utmMedium:'test',utmCampaign:'global'});
 await unitAccess.save(a.actor,target.member.id,{expected:{mode:'ALL',unitIds:[]},policy:{mode:'SELECTED',unitIds:[main.id]},reason:'ACCESS_REVIEW'});
 const manager=target.actor;
 const denied=[
  ()=>ops.createProduct(manager,{name:'Proibido QA',priceCents:1}),
  ()=>ops.createCoupon(manager,{code:'QA_GLOBAL',fixedCents:1}),
  ()=>inventory.reference(manager,{type:'CATEGORY',name:'Proibida QA'}),
  ()=>inventory.configure(manager,product.id,{...config,priceCents:200}),
  ()=>inventory.recipe(manager,service.id,{reason:'QA alteração de receita global',materials:[{productId:product.id,quantityMilli:1000}]}),
  ()=>loyalty.configure(manager,{enabled:true,spendCents:100,points:1,minPaidCents:1,referralPoints:0}),
  ()=>reviews.configure(manager,{publicEnabled:true}),
  ()=>campaigns.create(manager,{idempotencyKey:randomUUID(),name:'Proibida QA',utmSource:'qa',utmMedium:'test',utmCampaign:'denied'}),
  ()=>campaigns.state(manager,campaign.id,{active:false}),
  ()=>intake.create(manager,{id:randomUUID(),definition}),
  ()=>intake.revise(manager,form.id,{expectedVersion:1,definition:{...definition,title:'Alteração proibida QA'}}),
  ()=>intake.state(manager,form.id,{active:true}),
  ()=>widget.save(manager,{enabled:true,label:'Agendar QA',color:'#2563eb',position:'RIGHT'}),
  ()=>deposit.draft(manager,{serviceId:service.id,enabled:false,fixedCents:10}),
 ];
 for(const [index,action] of denied.entries())await expect(action(),'Configuração global '+index).rejects.toMatchObject({response:{code:'COMPANY_SETTINGS_ACCESS_REQUIRED'}});
 expect((await db.posProduct.findUniqueOrThrow({where:{id:product.id}})).priceCents).toBe(100);
 expect((await db.campaign.findUniqueOrThrow({where:{id:campaign.id}})).active).toBe(true);
 expect((await db.intakeForm.findUniqueOrThrow({where:{id:form.id}})).currentVersion).toBe(1);
 expect(await db.posCoupon.count({where:{companyId:a.company.id}})).toBe(0);
 expect(await db.posLoyaltySettings.count({where:{companyId:a.company.id}})).toBe(0);
 await inventory.move(manager,{productId:product.id,type:'ENTRY',quantityMilli:1000,unitCostCents:10,lotCode:'QA autorizado',reason:'Entrada fictícia na unidade autorizada',idempotencyKey:randomUUID()});
 expect((await inventory.dashboard(manager)).products.find(p=>p.id===product.id)?.stockMilli).toBe(1000);
 expect(await db.posReceipt.count({where:{companyId:a.company.id}})).toBe(0);
 await unitAccess.save(a.actor,target.member.id,{expected:{mode:'SELECTED',unitIds:[main.id]},policy:{mode:'ALL',unitIds:[]},reason:'CORRECTION'});
 await ops.createProduct(manager,{name:'SKU autorizado QA',priceCents:1});
 await reviews.configure(manager,{publicEnabled:true});
});

import {bindCreatedService,bindCreatedProfessional} from '../src/units/created-catalog.js';
test('bootstrap reuses professional identity and existing schedule without consuming another professional allowance',async()=>{
 const target=await accessMember('PROFESSIONAL');
 const prior=await db.professionalProfile.create({data:{companyId:a.company.id,membershipId:target.member.id,displayName:'Nome profissional preservado QA',availability:{create:{weekday:1,startMinute:600,endMinute:900}}},include:{availability:true}});
 await db.plan.update({where:{id:a.plan.id},data:{maxProfessionals:1}});
 const bookings=new BookingsService(db as never,rights);
 const result=await bookings.setupFirstService(a.company.id,{service:{name:'Novo serviço QA',durationMinutes:30,priceCents:100},professional:{membershipId:target.member.id,displayName:'Outro nome digitado QA'},availability:[{weekday:2,startMinute:720,endMinute:780}]},null,a.actor);
 expect(result.professional.id).toBe(prior.id);expect(result.professional.displayName).toBe(prior.displayName);
 expect(result.professionalReused).toBe(true);expect(result.availabilityPreserved).toBe(true);
 expect(await db.professionalAvailability.findMany({where:{professionalId:prior.id}})).toEqual(prior.availability);
 expect(await db.professionalProfile.count({where:{companyId:a.company.id}})).toBe(1);
 expect(await db.administrativeAudit.count({where:{entityId:result.service.id,action:'FIRST_SERVICE_CONFIGURED'}})).toBe(1);
});
test('concurrent first-service setup creates one professional and refuses draft operations without partial catalog writes',async()=>{
 const target=await accessMember('PROFESSIONAL'),bookings=new BookingsService(db as never,rights);
 await db.plan.update({where:{id:a.plan.id},data:{maxProfessionals:1}});
 const body={service:{name:'Serviço inicial QA',durationMinutes:30,priceCents:100},professional:{membershipId:target.member.id,displayName:'Profissional único QA'},availability:[{weekday:1,startMinute:600,endMinute:900}]};
 const results=await Promise.all([bookings.setupFirstService(a.company.id,body,null,a.actor),bookings.setupFirstService(a.company.id,{...body,service:{...body.service,name:'Outro serviço intencional QA'}},null,a.actor)]);
 expect(results[0].professional.id).toBe(results[1].professional.id);
 expect(results.filter(r=>r.professionalReused)).toHaveLength(1);
 expect(await db.professionalProfile.count({where:{companyId:a.company.id}})).toBe(1);
 const draft=await db.businessUnit.create({data:{companyId:a.company.id,name:'Cadastro QA draft',slug:'catalog-draft'}});
 const serviceCount=await db.service.count({where:{companyId:a.company.id}});
 await expect(bookings.setupFirstService(a.company.id,body,draft.id,a.actor)).rejects.toThrow('indisponível');
 await expect(bookings.createService(a.company.id,{name:'Recusado QA',durationMinutes:30,priceCents:100},draft.id,a.actor)).rejects.toThrow('indisponível');
 const another=await accessMember('PROFESSIONAL');
 await expect(bookings.createProfessional(a.company.id,{membershipId:another.member.id,displayName:'Recusado QA'},draft.id,a.actor)).rejects.toThrow('indisponível');
 expect(await db.service.count({where:{companyId:a.company.id}})).toBe(serviceCount);
 expect(await db.professionalProfile.count({where:{companyId:a.company.id}})).toBe(1);
});
test('new-identity unit binding removes only its bootstrap main link and preserves reused professional publication',async()=>{
 const draft=await db.businessUnit.create({data:{companyId:a.company.id,name:'Metadados QA draft',slug:'metadata-draft'}}),target=await accessMember('PROFESSIONAL');
 const created=await db.$transaction(async tx=>{
  const service=await tx.service.create({data:{companyId:a.company.id,name:'Preparação QA',durationMinutes:30,priceCents:100}});
  const professional=await tx.professionalProfile.create({data:{companyId:a.company.id,membershipId:target.member.id,displayName:'Preparação QA'}});
  await bindCreatedService(tx,a.company.id,draft,service.id);await bindCreatedProfessional(tx,a.company.id,draft,professional.id,true);
  return {service,professional};
 });
 expect(await db.unitService.count({where:{serviceId:created.service.id,unit:{isDefault:true}}})).toBe(0);
 expect(await db.unitProfessional.count({where:{professionalId:created.professional.id,unit:{isDefault:true}}})).toBe(0);
 expect(await db.unitService.count({where:{serviceId:created.service.id,unitId:draft.id}})).toBe(1);
 expect((await new BookingsService(db as never,rights).listServices(a.company.id)).some(s=>s.id===created.service.id)).toBe(false);
 const main=await db.businessUnit.findFirstOrThrow({where:{companyId:a.company.id,isDefault:true}});
 await db.$transaction(tx=>bindCreatedProfessional(tx,a.company.id,main,created.professional.id,false));
 expect(await db.unitProfessional.count({where:{professionalId:created.professional.id}})).toBe(2);
 expect((await db.businessUnit.findUniqueOrThrow({where:{id:draft.id}})).activatedAt).toBeNull();
});
test('catalog creation rechecks limited administrator authority and rolls bootstrap back if audit persistence fails',async()=>{
 const target=await accessMember('PROFESSIONAL'),manager=await accessMember(),main=await db.businessUnit.findFirstOrThrow({where:{companyId:a.company.id,isDefault:true}}),bookings=new BookingsService(db as never,rights);
 await unitAccess.save(a.actor,manager.member.id,{expected:{mode:'ALL',unitIds:[]},policy:{mode:'SELECTED',unitIds:[main.id]},reason:'ACCESS_REVIEW'});
 const body={service:{name:'Bootstrap transacional QA',durationMinutes:30,priceCents:100},professional:{membershipId:target.member.id,displayName:'Identidade preservada QA'},availability:[{weekday:1,startMinute:600,endMinute:900}]};
 await expect(bookings.createService(a.company.id,body.service,null,manager.actor)).rejects.toMatchObject({response:{code:'COMPANY_SETTINGS_ACCESS_REQUIRED'}});
 await expect(bookings.setupFirstService(a.company.id,body,null,manager.actor)).rejects.toMatchObject({response:{code:'COMPANY_SETTINGS_ACCESS_REQUIRED'}});
 await pool.query(`CREATE FUNCTION qa_catalog_bootstrap_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='FIRST_SERVICE_CONFIGURED' THEN RAISE EXCEPTION 'QA_BOOTSTRAP_AUDIT_FAIL'; END IF; RETURN NEW; END $$; CREATE TRIGGER qa_catalog_bootstrap_fail BEFORE INSERT ON "AdministrativeAudit" FOR EACH ROW EXECUTE FUNCTION qa_catalog_bootstrap_fail()`);
 try{
  await expect(bookings.setupFirstService(a.company.id,body,null,a.actor)).rejects.toThrow('QA_BOOTSTRAP_AUDIT_FAIL');
  expect(await db.service.count({where:{companyId:a.company.id}})).toBe(0);
  expect(await db.professionalProfile.count({where:{companyId:a.company.id}})).toBe(0);
  expect(await db.professionalAvailability.count({where:{companyId:a.company.id}})).toBe(0);
  expect(await db.unitService.count({where:{companyId:a.company.id}})).toBe(0);
  expect(await db.unitProfessional.count({where:{companyId:a.company.id}})).toBe(0);
 }finally{await pool.query('DROP TRIGGER qa_catalog_bootstrap_fail ON "AdministrativeAudit";DROP FUNCTION qa_catalog_bootstrap_fail()');}
 const result=await bookings.setupFirstService(a.company.id,body,null,a.actor);
 expect(result.professionalReused).toBe(false);
 expect(await db.professionalProfile.count({where:{companyId:a.company.id}})).toBe(1);
});
test('management catalog preserves global associations while a limited manager sees only unit availability',async()=>{
 const bookings=new BookingsService(db as never,rights),first=await accessMember('PROFESSIONAL'),second=await accessMember('PROFESSIONAL');
 const main=await db.businessUnit.findFirstOrThrow({where:{companyId:a.company.id,isDefault:true}}),draft=await db.businessUnit.create({data:{companyId:a.company.id,name:'Elegibilidade QA draft',slug:'eligibility-draft'}});
 const p=await db.professionalProfile.create({data:{companyId:a.company.id,membershipId:first.member.id,displayName:'Profissional A QA',availability:{create:{weekday:1,startMinute:600,endMinute:900}}}});
 const other=await db.professionalProfile.create({data:{companyId:a.company.id,membershipId:second.member.id,displayName:'Profissional B QA',availability:{create:{unitId:draft.id,weekday:2,startMinute:700,endMinute:900}}}});
 await db.$transaction(tx=>bindCreatedProfessional(tx,a.company.id,draft,other.id,true));
 const service=await bookings.createService(a.company.id,{name:'Serviço compartilhado QA',priceCents:100,durationMinutes:30,professionalIds:[p.id]},null,a.actor);
 await bookings.linkProfessionalServices(a.company.id,service.id,{professionalIds:[p.id,other.id]},a.actor);
 await bookings.updateProfessional(a.company.id,p.id,{active:false},a.actor);
 const all=await bookings.managementCatalog(a.actor);
 expect(all.sharedAllowed).toBe(true);expect(all.professionals.find(x=>x.id===other.id)?.unitPublished).toBe(false);
 expect(all.professionals.find(x=>x.id===other.id)?.availability).toHaveLength(0);
 expect(all.services.find(x=>x.id===service.id)?.professionalLinks).toHaveLength(2);
 await bookings.updateService(a.company.id,service.id,{priceCents:200,professionalIds:[p.id,other.id]},a.actor);
 expect(await db.serviceProfessional.count({where:{serviceId:service.id}})).toBe(2);
 const inactiveMember=await accessMember('PROFESSIONAL'),unassigned=await db.professionalProfile.create({data:{companyId:a.company.id,membershipId:inactiveMember.member.id,displayName:'Inativo sem vínculo QA',active:false}});
 await expect(bookings.linkProfessionalServices(a.company.id,service.id,{professionalIds:[p.id,unassigned.id]},a.actor)).rejects.toThrow();
 expect(await db.serviceProfessional.count({where:{serviceId:service.id}})).toBe(2);
 const manager=await accessMember();
 await unitAccess.save(a.actor,manager.member.id,{expected:{mode:'ALL',unitIds:[]},policy:{mode:'SELECTED',unitIds:[main.id]},reason:'ACCESS_REVIEW'});
 const restricted=await bookings.managementCatalog(manager.actor);
 expect(restricted.sharedAllowed).toBe(false);expect(restricted.services).toEqual([]);expect(restricted.members).toEqual([]);
 expect(restricted.professionals.some(x=>x.id===other.id)).toBe(false);
 await bookings.setAvailability(a.company.id,p.id,{windows:[{weekday:3,startMinute:800,endMinute:900}]},null,manager.actor);
 await expect(bookings.setAvailability(a.company.id,other.id,{windows:[]},null,manager.actor)).rejects.toThrow('nesta unidade');
 await expect(bookings.updateService(a.company.id,service.id,{priceCents:999},manager.actor)).rejects.toMatchObject({response:{code:'COMPANY_SETTINGS_ACCESS_REQUIRED'}});
 await expect(bookings.updateProfessional(a.company.id,p.id,{active:true},manager.actor)).rejects.toMatchObject({response:{code:'COMPANY_SETTINGS_ACCESS_REQUIRED'}});
 await expect(bookings.linkProfessionalServices(a.company.id,service.id,{professionalIds:[]},manager.actor)).rejects.toMatchObject({response:{code:'COMPANY_SETTINGS_ACCESS_REQUIRED'}});
 await unitAccess.save(a.actor,manager.member.id,{expected:{mode:'SELECTED',unitIds:[main.id]},policy:{mode:'SELECTED',unitIds:[]},reason:'ACCESS_REVIEW'});
 await expect(bookings.setAvailability(a.company.id,p.id,{windows:[]},null,manager.actor)).rejects.toThrow();
 expect((await db.professionalAvailability.findFirstOrThrow({where:{professionalId:p.id}})).weekday).toBe(3);
 expect((await bookings.managementCatalog(b.actor)).professionals).toEqual([]);
});
