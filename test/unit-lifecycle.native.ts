import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { nativeTarget } from './support/native-postgres.js';
import { UnitsService } from '../src/units/units.service.js';
import { UnitReleaseRuntime } from '../src/units/unit-release-runtime.js';
import { EntitlementsService } from '../src/billing/entitlements.service.js';
import { OperationsService } from '../src/operations/operations.service.js';
import { InventoryTransfersService } from '../src/operations/inventory-transfers.service.js';
import { InventoryService } from '../src/operations/inventory.service.js';
const { connectionString, directory } = nativeTarget();
const pool = new Pool({ connectionString }), db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
const rights = new EntitlementsService(db as never), ops = new OperationsService(db as never, rights);
// Only replace filesystem artifact identity. The real DB attestation, actor,
// SQL transition guard, limits, audit and transactions remain mandatory.
class FixtureRuntime extends UnitReleaseRuntime { protected artifactRevision() { return 'd'.repeat(40); } }
const units = new UnitsService(db as never, rights, new FixtureRuntime());
const transfers = new InventoryTransfersService(db as never, ops, rights), inventory = new InventoryService(db as never, ops, rights);
async function fixture() {
 const company = await db.company.create({ data: { name: 'Lifecycle fictício QA', slug: randomUUID() } });
 const user = await db.user.create({ data: { name: 'QA', email: randomUUID()+'@qa.invalid', passwordHash: 'unused' } });
 const member = await db.membership.create({ data: { companyId: company.id, userId: user.id, role: 'OWNER' } });
 const plan = await db.plan.create({ data: { name: 'QA', code: randomUUID(), monthlyPriceCents: 100, maxUnits: 2,
  features: { create: ['multi_units','inventory'].map(code => ({ code, name: code, enabled: true })) } } });
 await db.subscription.create({ data: { companyId: company.id, planId: plan.id, gateway: 'MANUAL', status: 'TRIALING', trialEndsAt: new Date(Date.now()+86400000) } });
 const draft = await db.businessUnit.create({ data: { companyId: company.id, name: 'Filial fictícia QA', slug: randomUUID() } });
 return { company, user, member, plan, draft, actor: { companyId: company.id, userId: user.id, membershipId: member.id, role: 'OWNER' } };
}
let f: Awaited<ReturnType<typeof fixture>>;
const state = (active = true, expectedActive = false, expectedActivatedAt: string | null = null) => ({ active, expectedActive, expectedActivatedAt, reason: 'Conferência operacional fictícia QA' });
async function attest() {
 await db.unitScopeRelease.upsert({ where: { revision: 'd'.repeat(40) }, update: {},
  create: { revision: 'd'.repeat(40), webRevision: 'e'.repeat(40), manifestSha256: 'f'.repeat(64), protocol: 1 } });
}
beforeAll(async () => {
 if ((await pool.query('SHOW data_directory')).rows[0].data_directory !== directory) throw Error('WRONG_CLUSTER');
 await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
 for (const name of (await readdir('prisma/migrations')).sort()) if (name !== 'migration_lock.toml') await pool.query(await readFile(`prisma/migrations/${name}/migration.sql`, 'utf8'));
}, 120000);
beforeEach(async () => { f = await fixture(); });
afterAll(async () => { await db.$disconnect(); await pool.end(); });
it('fails closed with no confirmed release and raw SQL cannot activate a draft', async () => {
 expect((await units.list(f.actor)).additionalOperationalUnitsReady).toBe(false);
 await expect(units.state(f.actor,f.draft.id,state())).rejects.toThrow('Ativação indisponível');
 await expect(db.businessUnit.update({ where: { id: f.draft.id }, data: { active: true, activatedAt: new Date() } })).rejects.toThrow('matching administrative audit');
 expect(await db.administrativeAudit.count({ where: { companyId: f.company.id, action: 'UNIT_ACTIVATED' } })).toBe(0);
});
it('activates, deactivates and reactivates the same identity preserving first activation and audit', async () => {
 await attest(); const active = await units.state(f.actor,f.draft.id,state());
 expect(active.active).toBe(true); expect(active.activatedAt).toBeInstanceOf(Date);
 const inactive = await units.state(f.actor,f.draft.id,state(false,true,active.activatedAt!.toISOString()));
 expect(inactive.active).toBe(false); expect(inactive.activatedAt).toEqual(active.activatedAt);
 const again = await units.state(f.actor,f.draft.id,state(true,false,active.activatedAt!.toISOString()));
 expect(again.id).toBe(active.id); expect(again.activatedAt).toEqual(active.activatedAt);
 const trail = await db.administrativeAudit.findMany({ where: { companyId: f.company.id, entityId: active.id }, orderBy: { createdAt:'asc' } });
 expect(trail.map(row=>row.action)).toEqual(['UNIT_ACTIVATED','UNIT_DEACTIVATED','UNIT_ACTIVATED']);
 expect((trail[2].detail as {transition:string}).transition).toBe('REACTIVATED');
});
it('concurrent duplicate activation writes only one transition and enforces shared plan limit', async () => {
 await attest(); const rows = await Promise.all([units.state(f.actor,f.draft.id,state()),units.state(f.actor,f.draft.id,state())]);
 expect(rows[0].id).toBe(rows[1].id);
 expect(await db.administrativeAudit.count({ where: { companyId:f.company.id,action:'UNIT_ACTIVATED' } })).toBe(1);
 const second = await db.businessUnit.create({ data: { companyId:f.company.id,name:'Outra QA',slug:randomUUID() } });
 await expect(units.state(f.actor,second.id,state())).rejects.toThrow();
 expect((await db.businessUnit.findUniqueOrThrow({where:{id:second.id}})).active).toBe(false);
});
it('refuses forged tenant, owner role changes, principal mutation and stale expected history', async () => {
 await attest(); const other = await fixture();
 await expect(units.state(f.actor,other.draft.id,state())).rejects.toThrow('não encontrada');
 const main = await db.businessUnit.findFirstOrThrow({where:{companyId:f.company.id,isDefault:true}});
 await expect(units.state(f.actor,main.id,state(false,true,main.activatedAt!.toISOString()))).rejects.toThrow('principal');
 const active = await units.state(f.actor,f.draft.id,state());
 await expect(units.state(f.actor,f.draft.id,state(false,true,null))).rejects.toThrow('Estado da unidade mudou');
 await db.membership.update({where:{id:f.member.id},data:{role:'ADMIN'}});
 await expect(units.state(f.actor,f.draft.id,state(false,true,active.activatedAt!.toISOString()))).rejects.toThrow();
});
it('refuses inactivation while cash or open sales exist without deleting history', async () => {
 await attest(); const active = await units.state(f.actor,f.draft.id,state()), actor = {...f.actor,unitId:active.id};
 await ops.cashOpen(actor,{openingCents:0});
 await expect(units.state(f.actor,active.id,state(false,true,active.activatedAt!.toISOString()))).rejects.toThrow('Resolva');
 expect((await db.businessUnit.findUniqueOrThrow({where:{id:active.id}})).active).toBe(true);
 expect(await db.posCashSession.count({where:{companyId:f.company.id,unitId:active.id}})).toBe(1);
});
it('executes authorized paired stock transfer between lifecycle-activated units with idempotency and reverse movement', async () => {
 await attest(); const active = await units.state(f.actor,f.draft.id,state());
 const product = await db.posProduct.create({data:{companyId:f.company.id,name:'Material QA',stockManaged:true,priceCents:100,costCents:37}});
 await inventory.move(f.actor,{productId:product.id,type:'ENTRY',quantityMilli:3000,unitCostCents:37,reason:'Entrada QA',idempotencyKey:randomUUID()});
 const body = {targetUnitId:active.id,productId:product.id,quantityMilli:1000,reason:'Transferência conferida QA',confirmed:true,idempotencyKey:randomUUID()};
 const first = await transfers.create(f.actor,body); expect((await transfers.create(f.actor,body)).id).toBe(first.id);
 const branchActor = {...f.actor,unitId:active.id};
 expect((await inventory.dashboard(branchActor)).products.find(p=>p.id===product.id)?.stockMilli).toBe(1000);
 expect((await inventory.dashboard(f.actor)).products.find(p=>p.id===product.id)?.stockMilli).toBe(2000);
 const main = await db.businessUnit.findFirstOrThrow({where:{companyId:f.company.id,isDefault:true}});
 await transfers.create(branchActor,{...body,targetUnitId:main.id,idempotencyKey:randomUUID(),quantityMilli:500});
 expect((await inventory.dashboard(f.actor)).products.find(p=>p.id===product.id)?.stockMilli).toBe(2500);
 expect((await db.posProduct.findUniqueOrThrow({where:{id:product.id}})).stockMilli).toBe(3000);
 expect(await db.posReceipt.count({where:{companyId:f.company.id}})).toBe(0);
});
