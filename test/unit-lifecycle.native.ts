import { ConfirmationsService } from "../src/bookings/confirmations.service.js";
import { CustomerAccessService } from '../src/bookings/customer-access.service.js';
import { CampaignsService } from '../src/campaigns/campaigns.service.js';
import { ResourcesService } from '../src/resources/resources.service.js';
import { AppController } from '../src/app.controller.js';
import { assertUnitArtifactCompatibility, readUnitScopeRequirement } from '../scripts/ops/unit-scope-compatibility.mjs';
import { PackagesService } from '../src/operations/packages.service.js';
import { GiftCardsService } from '../src/operations/gift-cards.service.js';
import { SecretVault } from '../src/billing/secret-vault.js';
import { BookingsService } from '../src/bookings/bookings.service.js';
import { CommissionsService } from '../src/operations/commissions.service.js';
import { LoyaltyService } from '../src/operations/loyalty.service.js';
import { OperationalAutomations } from '../src/operations/automations.service.js';
import { IntelligenceService } from '../src/intelligence/intelligence.service.js';
import { UnitSessionService } from '../src/units/unit-session.service.js';
import { credentialHash } from '../src/auth/auth.tokens.js';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID, randomBytes } from 'node:crypto';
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
 const health=new AppController({} as never,db as never);
 const before = await health.health();
 const beforeRequirement = await readUnitScopeRequirement(pool);
 expect(before).toMatchObject({ additionalUnitHistory: false, unitScopeRequired: false });
 expect(beforeRequirement).toBe(false);
 expect(() => assertUnitArtifactCompatibility(directory, 'api', beforeRequirement)).not.toThrow();
 expect(() => assertUnitArtifactCompatibility(directory, 'web', before.unitScopeRequired)).not.toThrow();

 await attest();
 const after = await health.health();
 const afterRequirement = await readUnitScopeRequirement(pool);
 expect(after).toMatchObject({ additionalUnitHistory: false, unitScopeRequired: true });
 expect(afterRequirement).toBe(true);
 expect(() => assertUnitArtifactCompatibility(directory, 'api', afterRequirement)).toThrow('UNIT_SCOPE_COMPATIBLE_ARTIFACT_REQUIRED');
 expect(() => assertUnitArtifactCompatibility(directory, 'web', after.unitScopeRequired)).toThrow('UNIT_SCOPE_COMPATIBLE_ARTIFACT_REQUIRED');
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
it('isolates resources and campaign metrics through shared booking, branch settlement and refund', async () => {
 await attest(); const active = await units.state(f.actor,f.draft.id,state()), branch = {...f.actor,unitId:active.id};
 await db.planFeature.createMany({data:['agenda','business_intelligence','advanced_campaigns','shared_resources'].map(code=>({planId:f.plan.id,code,name:code,enabled:true}))});
 const bookings = new BookingsService(db as never,rights), commissions = new CommissionsService(db as never,ops),
  loyalty = new LoyaltyService(db as never,ops), automations = new OperationalAutomations(db as never,ops), intelligence = new IntelligenceService(db as never,rights);
 const campaigns = new CampaignsService(db as never, rights, ops);
 const resources = new ResourcesService(db as never, ops, rights);
 vi.stubEnv('BILLING_PUBLIC_WEB_URL', 'https://web.qa.invalid');
 onTestFinished(() => { vi.unstubAllEnvs(); });
 const { id: campaignId } = await campaigns.create(f.actor, {
  idempotencyKey:randomUUID(), name:'Campanha fictícia QA', utmSource:'newsletter',
  utmMedium:'email', utmCampaign:'conferencia',
 });
 const campaignReport = async (actor: typeof f.actor) =>
  (await campaigns.list(actor)).campaigns.find(row => row.id === campaignId)!;
 const branchLink = new URL((await campaignReport(branch)).bookingUrl);
 expect(branchLink.searchParams.get('unit')).toBe(active.slug);
 expect(new URL((await campaignReport(f.actor)).bookingUrl).searchParams.has('unit')).toBe(false);
 const windows=Array.from({length:7},(_,weekday)=>({weekday,startMinute:0,endMinute:1440}));
 const professional=await db.professionalProfile.create({data:{companyId:f.company.id,membershipId:f.member.id,displayName:'Profissional compartilhado QA',availability:{create:windows}}});
 const service=await db.service.create({data:{companyId:f.company.id,name:'Atendimento fictício QA',priceCents:3000,durationMinutes:30,professionalLinks:{create:{professionalId:professional.id}}}});
 await units.setCatalog(f.actor,active.id,{kind:'SERVICE',recordId:service.id,enabled:true,expectedAssigned:false});
 await units.setCatalog(f.actor,active.id,{kind:'PROFESSIONAL',recordId:professional.id,enabled:true,expectedAssigned:false});
 await bookings.setAvailability(f.company.id,professional.id,{windows},active.id,branch);
 const mainRoom = await resources.create(f.actor, {id:randomUUID(),name:'Sala principal QA',kind:'ROOM'});
 const branchRoom = await resources.create(branch, {id:randomUUID(),name:'Sala filial QA',kind:'ROOM'});
 await expect(resources.assign(branch,service.id,{resourceIds:[mainRoom.id]})).rejects.toThrow('Recurso ativo não encontrado');
 await resources.assign(f.actor,service.id,{resourceIds:[mainRoom.id]});
 await resources.assign(branch,service.id,{resourceIds:[branchRoom.id]});
 expect((await resources.list(f.actor)).resources.map(room=>room.id)).toEqual([mainRoom.id]);
 expect((await resources.list(branch)).resources.map(room=>room.id)).toEqual([branchRoom.id]);
 const client=await db.user.create({data:{name:'Cliente fictício QA',email:randomUUID()+'@qa.invalid',passwordHash:'unused'}});
 await db.membership.create({data:{companyId:f.company.id,userId:client.id,role:'CLIENT'}});
 const phone='+55119'+String(Math.floor(Math.random()*1e8)).padStart(8,'0');
 await db.customerProfile.create({data:{companyId:f.company.id,userId:client.id,name:client.name,email:client.email,phone}});
 const starts=new Date(Date.now()+3*86400000);starts.setUTCHours(15,0,0,0);
 const payload=(unitSlug?:string,offset=0)=>({idempotencyKey:randomUUID(),termsAccepted:true,...(unitSlug?{unitSlug}:{}),customer:{name:client.name,email:client.email,phone},items:[{serviceId:service.id,professionalId:professional.id,startsAt:new Date(starts.getTime()+offset*60000).toISOString()}]});
 const blockId = randomUUID();
 const day = starts.toISOString().slice(0,10);
 const blockInput = { id:blockId, startsLocal:day+'T15:00', endsLocal:day+'T16:00', reason:'Ausência fictícia QA' };
 const block = await bookings.createScheduleBlock(branch,professional.id,blockInput);
 expect((await bookings.createScheduleBlock(branch,professional.id,blockInput)).id).toBe(blockId);
 expect((await bookings.scheduleBlocks(f.actor,professional.id)).blocks).toHaveLength(0);
 expect((await bookings.scheduleBlocks(branch,professional.id)).blocks.map(row=>row.id)).toEqual([blockId]);
 await expect(bookings.cancelScheduleBlock(f.actor,professional.id,blockId)).rejects.toThrow('Bloqueio de agenda não encontrado');
 const branchSlots = async () => (await bookings.availability(f.company.slug,service.id,day,professional.id,active.id)).professionals[0].slots;
 expect(await branchSlots()).not.toContain(block.startsAt.toISOString());
 expect((await bookings.availability(f.company.slug,service.id,day,professional.id)).professionals[0].slots).toContain(block.startsAt.toISOString());
 const blockOffset = (+block.startsAt - +starts) / 60000;
 await expect(bookings.request(f.company.slug,payload(active.slug,blockOffset),0,client.id)).rejects.toThrow('bloqueio de agenda');
 await bookings.cancelScheduleBlock(branch,professional.id,blockId);
 await bookings.cancelScheduleBlock(branch,professional.id,blockId);
 expect(await branchSlots()).toContain(block.startsAt.toISOString());
 expect(await db.administrativeAudit.count({where:{companyId:f.company.id,action:{in:['PROFESSIONAL_SCHEDULE_BLOCK_CREATED','PROFESSIONAL_SCHEDULE_BLOCK_CANCELLED']}}})).toBe(2);
 await bookings.request(f.company.slug,payload(),0,client.id);
 await expect(bookings.request(f.company.slug,payload(active.slug),0,client.id)).rejects.toThrow();
 const branchStart = new Date(starts.getTime()+60*60000);
 await resources.block(branch,branchRoom.id,{
  id:randomUUID(), startsAt:branchStart.toISOString(),
  endsAt:new Date(branchStart.getTime()+30*60000).toISOString(), reason:'Manutenção fictícia QA',
 });
 await expect(bookings.request(f.company.slug,payload(active.slug,60),0,client.id)).rejects.toThrow();
 await bookings.request(f.company.slug,payload(undefined,60),0,client.id);
 const request=await bookings.request(f.company.slug,{
  ...payload(branchLink.searchParams.get('unit')!,120),
  attribution:{ consent:true, code:branchLink.searchParams.get('campaign')! },
 },0,client.id);
 await expect(bookings.decide(f.company.id,request.id,'CONFIRMED',null)).rejects.toThrow();
 await bookings.decide(f.company.id,request.id,'CONFIRMED',active.id);
 await expect(bookings.createScheduleBlock(branch,professional.id,{
  id:randomUUID(),startsLocal:day+'T14:00',endsLocal:day+'T14:30',reason:'Conflito de agenda fictício QA',
 })).rejects.toThrow('Resolva os agendamentos');
 const racingBlockId = randomUUID();
 const racingPayload = payload(active.slug, 300);
 const concurrent = await Promise.allSettled([
  bookings.createScheduleBlock(branch,professional.id,{
   id:racingBlockId,startsLocal:day+'T17:00',endsLocal:day+'T17:30',reason:'Concorrência de agenda QA',
  }),
  bookings.request(f.company.slug,racingPayload,0,client.id),
 ]);
 expect(concurrent.filter(result=>result.status==='fulfilled')).toHaveLength(1);
 const persistedRace = await db.bookingRequest.findUnique({
  where:{companyId_idempotencyKey:{companyId:f.company.id,idempotencyKey:racingPayload.idempotencyKey}},
 });
 if (persistedRace) await bookings.decide(f.company.id,persistedRace.id,'REJECTED',active.id);
 else await bookings.cancelScheduleBlock(branch,professional.id,racingBlockId);
 await expect(units.state(f.actor,active.id,state(false,true,active.activatedAt!.toISOString()))).rejects.toThrow('Resolva');
 const sale=await ops.openSale(branch,{bookingRequestId:request.id,idempotencyKey:randomUUID()});
 await expect(ops.openSale(f.actor,{bookingRequestId:request.id,idempotencyKey:randomUUID()})).rejects.toThrow();
 await commissions.rules(f.actor,{professionalId:professional.id,serviceId:service.id,percentBps:1000});
 await loyalty.configure(f.actor,{enabled:true,spendCents:1000,points:1,minPaidCents:1,referralPoints:0});
 await automations.followup(f.actor,{serviceId:service.id,delayMinutes:1,enabled:true});
 const material=await db.posProduct.create({data:{companyId:f.company.id,name:'Material fictício QA',stockManaged:true,priceCents:100}});
 await inventory.move(branch,{productId:material.id,type:'ENTRY',quantityMilli:1000,unitCostCents:37,reason:'Entrada fictícia na filial QA',idempotencyKey:randomUUID()});
 await inventory.recipe(f.actor,service.id,{materials:[{productId:material.id,quantityMilli:250}],reason:'Receita fictícia QA'});
 await ops.lineAction(branch,sale.lines[0].id,'start');await ops.lineAction(branch,sale.lines[0].id,'complete');
 await ops.cashOpen(branch,{openingCents:0});
 const payment={idempotencyKey:randomUUID(),amountCents:3000,method:'CASH',confirmed:true};
 const receipt=await ops.receive(branch,sale.id,payment);await ops.receive(branch,sale.id,payment);
 await ops.finalize(branch,sale.id);await ops.finalize(branch,sale.id);
 expect(await db.posReceipt.count({where:{companyId:f.company.id}})).toBe(1);
 expect((await inventory.dashboard(branch)).products.find(row=>row.id===material.id)?.stockMilli).toBe(750);
 expect((await inventory.dashboard(f.actor)).products.find(row=>row.id===material.id)?.stockMilli).toBe(0);
 expect((await commissions.list(branch)).commissions[0].amountCents).toBe(300);
 expect((await commissions.list(f.actor)).commissions).toHaveLength(0);
 expect((await automations.settings(branch)).jobs).toHaveLength(1);expect((await automations.settings(f.actor)).jobs).toHaveLength(0);
 expect((await db.posLoyaltyEntry.aggregate({where:{companyId:f.company.id,saleId:sale.id},_sum:{delta:true}}))._sum.delta).toBe(3);
 const refund={idempotencyKey:randomUUID(),amountCents:1500,reason:'Estorno manual fictício QA',confirmed:true};
 await ops.refund(branch,receipt.id,refund);await ops.refund(branch,receipt.id,refund);
 expect(await db.posRefund.count({where:{companyId:f.company.id}})).toBe(1);
 expect(await campaignReport(branch)).toMatchObject({
  requests:1, confirmed:1, completed:1, manualReceivedCents:3000,
  manualRefundedCents:1500, netManualCents:1500,
 });
 expect(await campaignReport(f.actor)).toMatchObject({
  requests:0, manualReceivedCents:0, manualRefundedCents:0, netManualCents:0,
 });
 expect((await inventory.dashboard(branch)).products.find(row=>row.id===material.id)?.stockMilli).toBe(750);
 expect((await commissions.list(branch)).commissions[0].amountCents).toBe(150);
 expect((await db.posLoyaltyEntry.aggregate({where:{companyId:f.company.id,saleId:sale.id},_sum:{delta:true}}))._sum.delta).toBe(1);
 const consumed=await db.posInventoryMovement.findFirstOrThrow({where:{companyId:f.company.id,lineId:sale.lines[0].id,quantityMilli:{lt:0}}});
 const restore={quantityMilli:250,reason:'Material não utilizado devolvido fisicamente QA',idempotencyKey:randomUUID()};
 await inventory.restore(branch,consumed.id,restore);await inventory.restore(branch,consumed.id,restore);
 expect((await db.posProduct.findUniqueOrThrow({where:{id:material.id}})).stockMilli).toBe(1000);
 const report=await intelligence.consolidated(f.actor,{});expect(report.units).toHaveLength(2);expect(report.totals.netCashFlowCents).toBe(1500);expect(report.operational.total.contributionCents).toBe(1350);
 expect(await db.payment.count({where:{companyId:f.company.id}})).toBe(0);
 const customer = await db.customerProfile.findFirstOrThrow({where:{companyId:f.company.id,userId:client.id}});
 const tenantB = await fixture();
 const foreignCustomer = await db.customerProfile.create({data:{companyId:tenantB.company.id,name:'Outro cliente fictício QA'}});
 const receptionist = await db.membership.create({data:{companyId:f.company.id,userId:tenantB.user.id,role:'RECEPTIONIST'}});
 const receptionistActor = {companyId:f.company.id,userId:tenantB.user.id,membershipId:receptionist.id,role:'RECEPTIONIST',unitId:active.id};
 const internal = {
  idempotencyKey:randomUUID(), customerId:customer.id, serviceId:service.id,
  professionalId:professional.id, startsLocal:day+'T19:00', customerAgreed:true,
 };
 await expect(bookings.requestInternal(receptionistActor,{...internal,customerAgreed:false})).rejects.toThrow('Confirme que o cliente');
 await expect(bookings.requestInternal(receptionistActor,{...internal,customerId:foreignCustomer.id})).rejects.toThrow('Cliente não encontrado');
 await db.service.update({where:{id:service.id},data:{public:false}});
 const [staffBooking, replay] = await Promise.all([
  bookings.requestInternal(receptionistActor,internal),
  bookings.requestInternal(receptionistActor,internal),
 ]);
 expect(staffBooking.status).toBe('CONFIRMED');
 expect(replay.id).toBe(staffBooking.id);
 await expect(bookings.requestInternal(receptionistActor,{...internal,startsLocal:day+'T19:30'})).rejects.toThrow('dados diferentes');
 expect(await db.administrativeAudit.count({where:{companyId:f.company.id,entityId:staffBooking.id,action:'BOOKING_STAFF_CONFIRMED',actorId:tenantB.user.id}})).toBe(1);
 expect(await db.bookingRequest.findUniqueOrThrow({where:{id:staffBooking.id}})).toMatchObject({unitId:active.id,marketingOptIn:false});
 expect(await db.posReceipt.count({where:{companyId:f.company.id}})).toBe(1);
 const clientMember = await db.membership.findUniqueOrThrow({where:{userId_companyId:{userId:client.id,companyId:f.company.id}}});
 const clientActor = {companyId:f.company.id,userId:client.id,membershipId:clientMember.id,role:'CLIENT'};
 const reward = await loyalty.createReward(f.actor,{id:randomUUID(),name:'Cortesia fictícia QA',description:'Retirada no balcão',points:1,maxRedemptions:1});
 expect((await loyalty.mine(clientActor)).points).toBe(1);
 const redemptionRequests = [randomUUID(),randomUUID()].map(idempotencyKey=>({rewardId:reward.id,expectedPoints:1,idempotencyKey}));
 const redemptionRace = await Promise.allSettled(redemptionRequests.map(input=>loyalty.redeem(clientActor,input)));
 expect(redemptionRace.filter(result=>result.status==='fulfilled')).toHaveLength(1);
 const redemption = await db.posLoyaltyRedemption.findFirstOrThrow({where:{companyId:f.company.id,rewardId:reward.id}});
 const again = await loyalty.redeem(clientActor,redemptionRequests.find(row=>row.idempotencyKey===redemption.idempotencyKey));
 expect(again.id).toBe(redemption.id);
 expect((await loyalty.mine(clientActor)).points).toBe(0);
 await expect(loyalty.fulfill(tenantB.actor,{code:redemption.id})).rejects.toThrow('Resgate não encontrado');
 const delivered = await loyalty.fulfill(branch,{code:redemption.id});
 expect((await loyalty.fulfill(branch,{code:redemption.id})).deliveredAt).toEqual(delivered.deliveredAt);
 await expect(loyalty.fulfill(f.actor,{code:redemption.id})).rejects.toThrow('já entregue');
 await expect(db.posLoyaltyRedemption.update({where:{id:redemption.id},data:{points:99}})).rejects.toThrow('ledger is immutable');
 await ops.refund(branch,receipt.id,{...refund,idempotencyKey:randomUUID()});
 const finalWallet = await loyalty.mine(clientActor);
 expect(finalWallet).toMatchObject({points:0,pointsToOffset:1});
 expect(finalWallet.redemptions[0].delivery?.createdAt).toEqual(delivered.deliveredAt);
 await expect(loyalty.redeem(clientActor,{rewardId:reward.id,expectedPoints:1,idempotencyKey:randomUUID()})).rejects.toThrow('Limite de resgates');
 const anotherReward = await loyalty.createReward(f.actor,{id:randomUUID(),name:'Outra cortesia fictícia QA',description:'Retirada no balcão',points:1,maxRedemptions:3});
 await expect(loyalty.redeem(clientActor,{rewardId:anotherReward.id,expectedPoints:1,idempotencyKey:randomUUID()})).rejects.toThrow('Saldo de pontos insuficiente');
 expect(await db.posReceipt.count({where:{companyId:f.company.id}})).toBe(1);
});
it('keeps other-company sessions usable while branch access is revoked and restored', async () => {
 await attest();const active=await units.state(f.actor,f.draft.id,state()),other=await fixture();
 const member=await db.membership.create({data:{companyId:other.company.id,userId:f.user.id,role:'ADMIN'}});
 const sessionService=new UnitSessionService(db as never);
 async function identity(companyId:string){const future=new Date(Date.now()+86400000),session=await db.authSession.create({data:{userId:f.user.id,selectedCompanyId:companyId,credentialHash:credentialHash(f.user.passwordHash),expiresAt:future,refreshExpiresAt:future}});return{user:{id:f.user.id,name:f.user.name,email:f.user.email,isActive:true,isSuperAdmin:false},session:{id:session.id,selectedCompanyId:companyId,selectedUnitId:null,expiresAt:future,refreshExpiresAt:future}};}
 const own=await identity(f.company.id),foreign=await identity(other.company.id);
 await sessionService.select(own,{companyId:f.company.id,unitId:active.id});
 expect((await sessionService.operation(own,active.id)).unitId).toBe(active.id);
 await db.membership.update({where:{id:f.member.id},data:{role:'ADMIN',unitAccessMode:'SELECTED'}});
 const main=await db.businessUnit.findFirstOrThrow({where:{companyId:f.company.id,isDefault:true}});
 await db.membershipUnitAccess.create({data:{membershipId:f.member.id,companyId:f.company.id,unitId:main.id}});
 await expect(sessionService.operation(own,active.id)).rejects.toThrow();
 expect((await sessionService.operation(foreign,'main')).membershipId).toBe(member.id);
 await db.membershipUnitAccess.create({data:{membershipId:f.member.id,companyId:f.company.id,unitId:active.id}});
 expect((await sessionService.operation(own,active.id)).unitId).toBe(active.id);
 expect((await db.authSession.findUniqueOrThrow({where:{id:foreign.session.id}})).revokedAt).toBeNull();
});
it('keeps package and gift funding in main while branch use and source refund preserve shared benefits without duplicate revenue', async () => {
 await attest(); const active=await units.state(f.actor,f.draft.id,state()),branch={...f.actor,unitId:active.id};
 await db.planFeature.createMany({data:['packages','gift_cards','business_intelligence'].map(code=>({planId:f.plan.id,code,name:code,enabled:true}))});
 const packages=new PackagesService(db as never,ops,rights),gifts=new GiftCardsService(db as never,ops,rights,new SecretVault()),commissions=new CommissionsService(db as never,ops),intelligence=new IntelligenceService(db as never,rights);
 const professional=await db.professionalProfile.create({data:{companyId:f.company.id,membershipId:f.member.id,displayName:'Profissional benefícios QA'}});
 const service=await db.service.create({data:{companyId:f.company.id,name:'Sessão fictícia QA',priceCents:3000,durationMinutes:30,professionalLinks:{create:{professionalId:professional.id}}}});
 for(const [kind,recordId]of[['SERVICE',service.id],['PROFESSIONAL',professional.id]])await units.setCatalog(f.actor,active.id,{kind,recordId,enabled:true,expectedAssigned:false});
 const user=await db.user.create({data:{name:'Cliente benefícios QA',email:randomUUID()+'@qa.invalid',passwordHash:'unused'}}),member=await db.membership.create({data:{companyId:f.company.id,userId:user.id,role:'CLIENT'}}),customer=await db.customerProfile.create({data:{companyId:f.company.id,userId:user.id,name:user.name,email:user.email,phone:'+55119'+String(Math.floor(Math.random()*1e8)).padStart(8,'0')}}),client={companyId:f.company.id,userId:user.id,membershipId:member.id,role:'CLIENT'};
 await ops.cashOpen(f.actor,{openingCents:0});await ops.cashOpen(branch,{openingCents:0});
 const definition=await packages.create(f.actor,{name:'Pacote fictício QA',description:'Duas sessões QA',priceCents:6000,validityDays:30,terms:'Consumo após atendimento; estorno suspende saldo.',services:[{serviceId:service.id,sessions:2,professionalIds:[professional.id]}]});
 const funding=await packages.sell(f.actor,{definitionId:definition.id,customerId:customer.id,idempotencyKey:randomUUID()});
 const sourceReceipt=await ops.receive(f.actor,funding.id,{idempotencyKey:randomUUID(),amountCents:6000,method:'CASH',confirmed:true});await ops.finalize(f.actor,funding.id);
 const wallet=await db.posPackageWallet.findFirstOrThrow({where:{sourceSaleId:funding.id},include:{sessions:true}});
 expect((await packages.wallets(branch))).toHaveLength(0);expect((await packages.wallets(branch,false,customer.id))[0]).not.toHaveProperty('sourceSale');
 await commissions.rules(f.actor,{professionalId:professional.id,serviceId:service.id,percentBps:1000});
 const usage=await ops.openSale(branch,{customerId:customer.id,idempotencyKey:randomUUID()});await ops.addLine(branch,usage.id,{serviceId:service.id,professionalId:professional.id});
 const line=await db.posSaleLine.findFirstOrThrow({where:{saleId:usage.id}}),reserve={sessionId:wallet.sessions[0].id,idempotencyKey:randomUUID()};
 await packages.reserve(branch,line.id,reserve);await packages.reserve(branch,line.id,reserve);await ops.lineAction(branch,line.id,'start');await ops.lineAction(branch,line.id,'complete');await ops.finalize(branch,usage.id);await ops.finalize(branch,usage.id);
 expect((await db.posPackageSession.findUniqueOrThrow({where:{id:wallet.sessions[0].id}})).state).toBe('CONSUMED');
 const oldKey=process.env.GATEWAY_ENCRYPTION_KEY;process.env.GATEWAY_ENCRYPTION_KEY=randomBytes(32).toString('hex');
 try{
  const giftSale=await gifts.sell(f.actor,{customerId:customer.id,recipientId:customer.id,amountCents:5000,validityDays:365,message:'Presente fictício QA',idempotencyKey:randomUUID()});
  await ops.receive(f.actor,giftSale.id,{idempotencyKey:randomUUID(),amountCents:5000,method:'CASH',confirmed:true});await ops.finalize(f.actor,giftSale.id);
  const card=await db.posGiftCard.findFirstOrThrow({where:{sourceSaleId:giftSale.id}}),{code}=await gifts.code(client,card.id);
  expect(await gifts.list(branch)).toHaveLength(0);
  const sale=await ops.openSale(branch,{customerId:customer.id,idempotencyKey:randomUUID()});await ops.addLine(branch,sale.id,{serviceId:service.id,professionalId:professional.id});
  const giftLine=await db.posSaleLine.findFirstOrThrow({where:{saleId:sale.id}}),redeem={code,amountCents:3000,idempotencyKey:randomUUID()};
  const receipt=await gifts.redeem(branch,sale.id,redeem);await gifts.redeem(branch,sale.id,redeem);
  const branchCash=await db.posCashSession.findFirstOrThrow({where:{companyId:f.company.id,unitId:active.id,closedAt:null}});expect((await db.posReceipt.findUniqueOrThrow({where:{id:receipt.receiptId!}})).cashSessionId).toBe(branchCash.id);
  await ops.lineAction(branch,giftLine.id,'start');await ops.lineAction(branch,giftLine.id,'complete');await ops.finalize(branch,sale.id);
  expect((await db.posGiftCard.findUniqueOrThrow({where:{id:card.id}})).balanceCents).toBe(2000);
  expect((await intelligence.consolidated(f.actor,{})).totals.receivedCents).toBe(11000);
  await ops.refund(f.actor,sourceReceipt.id,{idempotencyKey:randomUUID(),amountCents:3000,reason:'Estorno parcial do financiamento QA',confirmed:true});
  expect((await db.posPackageWallet.findUniqueOrThrow({where:{id:wallet.id}})).status).toBe('SUSPENDED');
  expect((await db.posCommission.findFirstOrThrow({where:{saleId:usage.id}})).amountCents).toBe(150);
  const report=await intelligence.consolidated(f.actor,{});expect(report.totals.netCashFlowCents).toBe(8000);expect(report.operational.total.valueCents).toBe(4500);expect(report.operational.total.contributionCents).toBe(4050);
  expect(await db.payment.count({where:{companyId:f.company.id}})).toBe(0);
  const loyalty=new LoyaltyService(db as never,ops);
  await loyalty.configure(f.actor,{enabled:true,spendCents:100,points:1,minPaidCents:100,referralPoints:0});
  const club = await packages.create(f.actor,{
   name:'Clube preservado QA',description:'Assinatura preservada na mesclagem',terms:'Sem cobrança externa',
   kind:'CLUB',cycleMonths:1,discountBps:1000,loyaltyBonusPoints:10,priceCents:5000,validityDays:30,services:[],
  });
  const clubSale=await packages.sell(f.actor,{definitionId:club.id,customerId:customer.id,idempotencyKey:randomUUID()});
  await ops.receive(f.actor,clubSale.id,{idempotencyKey:randomUUID(),amountCents:5000,method:'CASH',confirmed:true});
  await ops.finalize(f.actor,clubSale.id);
  const crm=new CustomerAccessService(db as never,rights);
  const alias=await db.customerProfile.create({data:{companyId:f.company.id,name:customer.name}});
  const balances=async()=>({
   package:await db.posPackageWallet.findUnique({where:{id:wallet.id},include:{sessions:true}}),
   gift:await db.posGiftCard.findUnique({where:{id:card.id}}),
   clubs:await db.posClientSubscription.findMany({where:{companyId:f.company.id,customerId:customer.id},include:{cycles:true}}),
   loyalty:await loyalty.mine(client),
   commission:await db.posCommission.findFirst({where:{saleId:usage.id}}),
   cash:(await intelligence.consolidated(f.actor,{})).totals,
  });
  const before=await balances();
  expect(before.clubs).toHaveLength(1);
  const pair={primaryId:customer.id,secondaryId:alias.id};
  const preview=await crm.mergeCustomers(f.actor,pair,false);
  if(!('previewVersion' in preview))throw Error('Expected merge preview');
  await crm.mergeCustomers(f.actor,{...pair,previewVersion:preview.previewVersion},true);
  expect(await balances()).toEqual(before);
 }finally{if(oldKey===undefined)delete process.env.GATEWAY_ENCRYPTION_KEY;else process.env.GATEWAY_ENCRYPTION_KEY=oldKey;}
});
it('does not reuse old administrative audit as authorization for another SQL transition', async () => {
 await attest();const active=await units.state(f.actor,f.draft.id,state());
 const original=await db.administrativeAudit.findFirstOrThrow({where:{companyId:f.company.id,entityId:active.id,action:'UNIT_ACTIVATED'}});
 await units.state(f.actor,active.id,state(false,true,active.activatedAt!.toISOString()));
 await expect(db.$transaction(async tx=>{
  await tx.$queryRaw`SELECT set_config('kalend.unit_transition_audit',${original.id},true),set_config('kalend.unit_scope_revision',${'d'.repeat(40)},true)`;
  await tx.businessUnit.update({where:{id:active.id},data:{active:true}});
 })).rejects.toThrow('matching administrative audit');
 expect((await db.businessUnit.findUniqueOrThrow({where:{id:active.id}})).active).toBe(false);
 expect(await db.administrativeAudit.count({where:{companyId:f.company.id,entityId:active.id}})).toBe(2);
});
it('rolls back administrative audit and unit mutation on a post-update database failure', async () => {
 await attest();
 await pool.query(`CREATE FUNCTION kalend_qa_unit_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."companyId"='${f.company.id}'::uuid THEN RAISE EXCEPTION 'QA_UNIT_WRITE_FAILURE'; END IF; RETURN NEW; END $$; CREATE TRIGGER qa_unit_fault AFTER UPDATE ON "BusinessUnit" FOR EACH ROW EXECUTE FUNCTION kalend_qa_unit_fault()`);
 try{
  await expect(units.state(f.actor,f.draft.id,state())).rejects.toThrow('QA_UNIT_WRITE_FAILURE');
  expect((await db.businessUnit.findUniqueOrThrow({where:{id:f.draft.id}})).active).toBe(false);
  expect(await db.administrativeAudit.count({where:{companyId:f.company.id,entityId:f.draft.id}})).toBe(0);
 }finally{await pool.query('DROP TRIGGER qa_unit_fault ON "BusinessUnit"; DROP FUNCTION kalend_qa_unit_fault()');}
});

it('applies merged customer occupancy across active units without exposing or moving the origin booking', async () => {
 await attest();
 const active = await units.state(f.actor, f.draft.id, state());
 const branch = { ...f.actor, unitId: active.id };
 const bookingService = new BookingsService(db as never, rights);
 const crm = new CustomerAccessService(db as never, rights);
 const anotherUser = await db.user.create({ data: { name: 'QA', email: randomUUID()+'@qa.invalid', passwordHash: 'unused' } });
 const anotherMember = await db.membership.create({ data: { companyId: f.company.id, userId: anotherUser.id, role: 'PROFESSIONAL' } });
 const windows = Array.from({ length: 7 }, (_, weekday) => ({ weekday, startMinute: 0, endMinute: 1440 }));
 const [mainProfessional, branchProfessional] = await Promise.all([f.member, anotherMember].map(member =>
  db.professionalProfile.create({ data: {
   companyId: f.company.id, membershipId: member.id, displayName: 'Profissional QA', availability: { create: windows },
  } }),
 ));
 const service = await db.service.create({ data: {
  companyId: f.company.id, name: 'Agendamento QA', priceCents: 1000, durationMinutes: 30,
  professionalLinks: { create: [mainProfessional, branchProfessional].map(row => ({ professionalId: row.id })) },
 } });
 await units.setCatalog(f.actor, active.id, { kind: 'SERVICE', recordId: service.id, enabled: true, expectedAssigned: false });
 await units.setCatalog(f.actor, active.id, { kind: 'PROFESSIONAL', recordId: branchProfessional.id, enabled: true, expectedAssigned: false });
 await bookingService.setAvailability(f.company.id, branchProfessional.id, { windows }, active.id, branch);
 const [primary, secondary] = await Promise.all(['Principal QA', 'Secundário QA'].map(name =>
  db.customerProfile.create({ data: { companyId: f.company.id, name, email: randomUUID()+'@qa.invalid' } }),
 ));
 const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
 const internal = {
  idempotencyKey: randomUUID(), customerId: primary.id, serviceId: service.id,
  professionalId: mainProfessional.id, startsLocal: day+'T12:00', customerAgreed: true,
 };
 const reserved = await bookingService.requestInternal(f.actor, internal);
 const pair = { primaryId: primary.id, secondaryId: secondary.id };
 const preview = await crm.mergeCustomers(f.actor, pair, false);
 if (!('previewVersion' in preview)) throw Error('Expected merge preview');
 await crm.mergeCustomers(f.actor, { ...pair, previewVersion: preview.previewVersion }, true);
 await expect(bookingService.requestInternal(branch, {
  ...internal, idempotencyKey: randomUUID(), customerId: secondary.id,
  professionalId: branchProfessional.id, startsLocal: day+'T12:15',
 })).rejects.toThrow('indisponível');
 await expect(bookingService.cancel(f.company.id, reserved.id, f.actor.userId, 'Cancelamento QA', active.id)).rejects.toMatchObject({ status: 404 });
 const branchBooking = await bookingService.requestInternal(branch, {
  ...internal, idempotencyKey: randomUUID(), customerId: secondary.id,
  professionalId: branchProfessional.id, startsLocal: day+'T12:30',
 });
 const history = new ConfirmationsService(db as never, ops, rights);
 const mainView = await history.history(f.actor, secondary.id);
 expect(mainView.requests.map(row => ({ id: row.id, origin: row.customer.id }))).toEqual([
  { id: reserved.id, origin: primary.id },
 ]);
 const branchView = await history.history(branch, primary.id);
 expect(branchView.requests.map(row => ({ id: row.id, origin: row.customer.id }))).toEqual([
  { id: branchBooking.id, origin: secondary.id },
 ]);
 const foreign = await fixture();
 await expect(history.history(foreign.actor, primary.id)).rejects.toMatchObject({ status: 404 });
 await expect(history.history({
  companyId: f.company.id, userId: anotherUser.id, membershipId: anotherMember.id, role: 'PROFESSIONAL',
 }, primary.id)).rejects.toMatchObject({ status: 403 });
 expect(await db.bookingRequest.findUniqueOrThrow({ where: { id: reserved.id } })).toMatchObject({
  unitId: null, customerId: primary.id, status: 'CONFIRMED',
 });
});
