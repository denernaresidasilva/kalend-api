import { nativeTarget } from './support/native-postgres.js';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { OperationsService } from '../src/operations/operations.service.js';
import { BookingsService } from '../src/bookings/bookings.service.js';
import { ReschedulingService } from '../src/bookings/rescheduling.service.js';
import { EntitlementsService } from '../src/billing/entitlements.service.js';

const { connectionString, directory } = nativeTarget();
const pool = new Pool({ connectionString, max: 6 });
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString, max: 6 }) });
const bookings = new BookingsService(db as never, new EntitlementsService(db as never));
let a: Awaited<ReturnType<typeof company>>, b: Awaited<ReturnType<typeof company>>;
let startsAt: Date;
async function company() {
  const tenant = await db.company.create({ data: { name: 'Booking QA', slug: randomUUID() } });
  const plan = await db.plan.create({ data: { name: 'QA', code: randomUUID(), monthlyPriceCents: 100 } });
  await db.subscription.create({ data: { companyId: tenant.id, planId: plan.id, gateway: 'MANUAL', environment: 'SANDBOX', status: 'TRIALING', trialEndsAt: new Date(Date.now() + 30 * 86400000) } });
  const profiles = [];
  const members = [];
  for (const role of ['OWNER', 'PROFESSIONAL', 'PROFESSIONAL'] as const) {
    const user = await db.user.create({ data: { name: 'QA', email: `${randomUUID()}@example.test`, passwordHash: 'unused' } });
    const member = await db.membership.create({ data: { companyId: tenant.id, userId: user.id, role } });
    members.push(member);
    if (role === 'PROFESSIONAL') profiles.push(await db.professionalProfile.create({ data: { companyId: tenant.id, membershipId: member.id, displayName: `QA ${profiles.length}`, availability: { create: Array.from({ length: 7 }, (_, weekday) => ({ weekday, startMinute: 0, endMinute: 1440 })) } } }));
  }
  const service = await db.service.create({ data: { companyId: tenant.id, name: 'QA service', durationMinutes: 30, priceCents: 5000, professionalLinks: { create: profiles.map(p => ({ professionalId: p.id })) } } });
  return { ...tenant, service, profiles, members };
}
function payload(tenant = a, professional = tenant.profiles[0], offset = 0) {
  return { idempotencyKey: randomUUID(), termsAccepted: true, customer: { name: 'QA Customer', email: `${randomUUID()}@example.test`, phone: `+5511${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}` }, items: [{ serviceId: tenant.service.id, professionalId: professional.id, startsAt: new Date(startsAt.getTime() + offset * 60000).toISOString() }] };
}
const date = () => startsAt.toISOString().slice(0, 10);
beforeAll(async () => {
  const result = await pool.query('SHOW data_directory');
  if (result.rows[0].data_directory !== directory) throw Error('WRONG_CLUSTER');
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  for (const name of (await readdir('prisma/migrations')).sort()) if (name !== 'migration_lock.toml') await pool.query(await readFile(`prisma/migrations/${name}/migration.sql`, 'utf8'));
}, 120000);
beforeEach(async () => {
  await pool.query('TRUNCATE "Company", "User", "Plan" CASCADE');
  startsAt = new Date(Date.now() + 7 * 86400000); startsAt.setUTCHours(15, 0, 0, 0);
  a = await company(); b = await company();
});
afterAll(async () => { await db.$disconnect(); await pool.end(); });

it('persists public request and notification, then adds confirmed items to the tenant agenda', async () => {
  const request = await bookings.request(a.slug, payload());
  expect((await bookings.agenda(a.id, 'OWNER', a.members[0].id, date())).items).toHaveLength(0);
  expect(await db.notification.count({ where: { companyId: a.id, sourceKey: `booking-request:${request.id}` } })).toBe(1);
  await bookings.decide(a.id, request.id, 'CONFIRMED');
  expect((await bookings.agenda(a.id, 'OWNER', a.members[0].id, date())).items).toHaveLength(1);
  expect((await bookings.agenda(b.id, 'OWNER', b.members[0].id, date())).items).toHaveLength(0);
});
it('filters shared request items and customer contact from the professional inbox and agenda', async () => {
  const input = payload(); input.items.push(payload(a, a.profiles[1], 60).items[0]);
  const request = await bookings.request(a.slug, input);
  const inbox = await bookings.listRequests(a.id, 'PROFESSIONAL', a.profiles[0].membershipId);
  expect(inbox[0].items).toHaveLength(1);
  expect(Object.keys(inbox[0].customer)).toEqual(['name']);
  await bookings.decide(a.id, request.id, 'CONFIRMED');
  expect((await bookings.agenda(a.id, 'PROFESSIONAL', a.profiles[0].membershipId, date())).items).toHaveLength(1);
  expect((await bookings.agenda(a.id, 'PROFESSIONAL', b.profiles[0].membershipId, date())).items).toHaveLength(0);
});
it('rejects cross-company service, professional, decision and composite FK', async () => {
  const input = payload(); input.items[0].serviceId = b.service.id;
  await expect(bookings.request(a.slug, input)).rejects.toThrow('não está disponível');
  const request = await bookings.request(a.slug, payload());
  await expect(bookings.decide(b.id, request.id, 'CONFIRMED')).rejects.toThrow('não encontrada');
  await expect(db.serviceProfessional.create({ data: { companyId: a.id, serviceId: a.service.id, professionalId: b.profiles[0].id } })).rejects.toThrow();
});
it('allows only one of two concurrent requests for the same professional slot', async () => {
  const result = await Promise.allSettled([bookings.request(a.slug, payload()), bookings.request(a.slug, payload())]);
  expect(result.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(await db.bookingRequest.count({ where: { companyId: a.id } })).toBe(1);
});
it('returns one request and one notification for concurrent idempotent retries', async () => {
  const input = payload();
  const result = await Promise.all([bookings.request(a.slug, input), bookings.request(a.slug, input)]);
  expect(result[0].id).toBe(result[1].id);
  expect(await db.bookingRequest.count()).toBe(1);
  expect(await db.notification.count()).toBe(1);
});
it('processes one decision when acceptance and rejection race', async () => {
  const request = await bookings.request(a.slug, payload());
  const result = await Promise.allSettled([bookings.decide(a.id, request.id, 'CONFIRMED'), bookings.decide(a.id, request.id, 'REJECTED')]);
  expect(result.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  const state = await db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } });
  expect((await bookings.agenda(a.id, 'OWNER', a.members[0].id, date())).items).toHaveLength(state.status === 'CONFIRMED' ? 1 : 0);
});
it('revalidates expired holds against a newer reservation', async () => {
  const first = await bookings.request(a.slug, payload());
  await db.bookingRequest.update({ where: { id: first.id }, data: { holdExpiresAt: new Date(0) } });
  const second = await bookings.request(a.slug, payload());
  await expect(bookings.decide(a.id, first.id, 'CONFIRMED')).rejects.toThrow('indisponível');
  await bookings.decide(a.id, second.id, 'CONFIRMED');
});
it('refuses acceptance after professional deactivation', async () => {
  const request = await bookings.request(a.slug, payload());
  await db.professionalProfile.update({ where: { id: a.profiles[0].id }, data: { active: false } });
  await expect(bookings.decide(a.id, request.id, 'CONFIRMED')).rejects.toThrow('não está mais disponível');
});
it('refuses acceptance when availability was removed', async () => {
  const request = await bookings.request(a.slug, payload());
  await db.professionalAvailability.deleteMany({ where: { professionalId: a.profiles[0].id } });
  await expect(bookings.decide(a.id, request.id, 'CONFIRMED')).rejects.toThrow('fora da disponibilidade');
});
it('refuses past items without changing a pending request', async () => {
  const request = await bookings.request(a.slug, payload());
  await db.bookingRequestItem.updateMany({ where: { requestId: request.id }, data: { startsAt: new Date(Date.now() - 3600000), endsAt: new Date(Date.now() - 1800000) } });
  await expect(bookings.decide(a.id, request.id, 'CONFIRMED')).rejects.toThrow('horário passado');
  expect((await db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } })).status).toBe('REQUESTED');
});
it('rejection frees the slot and never adds items to the agenda', async () => {
  const request = await bookings.request(a.slug, payload());
  await bookings.decide(a.id, request.id, 'REJECTED');
  expect((await bookings.agenda(a.id, 'OWNER', a.members[0].id, date())).items).toHaveLength(0);
  await expect(bookings.request(a.slug, payload())).resolves.toHaveProperty('status', 'REQUESTED');
});
it('configures the first service and composite relations atomically', async () => {
  const result = await bookings.setupFirstService(b.id, {
    service: { name: 'New QA service', durationMinutes: 30, priceCents: 2000 },
    professional: { membershipId: b.members[0].id, displayName: 'Owner QA' },
    availability: [{ weekday: 1, startMinute: 540, endMinute: 1020 }],
  });
  expect(result.professional.availability).toHaveLength(1);
  expect(result.professional.services[0].serviceId).toBe(result.service.id);
  const published = (await bookings.catalog(b.slug)).services.find(s => s.id === result.service.id);
  expect(published?.professionals[0].name).toBe('Owner QA');
});
it('allows only one expired competing reservation to be confirmed concurrently', async () => {
  const first = await bookings.request(a.slug, payload());
  await db.bookingRequest.update({ where: { id: first.id }, data: { holdExpiresAt: new Date(0) } });
  const second = await bookings.request(a.slug, payload());
  await db.bookingRequest.update({ where: { id: second.id }, data: { holdExpiresAt: new Date(0) } });
  const result = await Promise.allSettled([bookings.decide(a.id, first.id, 'CONFIRMED'), bookings.decide(a.id, second.id, 'CONFIRMED')]);
  expect(result.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect((await bookings.agenda(a.id, 'OWNER', a.members[0].id, date())).items).toHaveLength(1);
});
it('publishes database notifications for committed requests and decisions without customer data', async () => {
  const listener = await pool.connect();
  await listener.query('LISTEN kalend_booking_events');
  const nextEvent = () => new Promise<{ companyId: string; professionalIds: string[] }>((resolve, reject) => {
    const timeout = setTimeout(() => { listener.off('notification', receive); reject(new Error('BOOKING_EVENT_TIMEOUT')); }, 3000);
    const receive = (event: { payload?: string }) => { clearTimeout(timeout); resolve(JSON.parse(event.payload!)); };
    listener.once('notification', receive);
  });
  try {
    const requested = nextEvent();
    const booking = await bookings.request(a.slug, payload());
    const event = await requested;
    expect(event).toEqual({ companyId: a.id, professionalIds: [a.profiles[0].id] });
    const decided = nextEvent(); await bookings.decide(a.id, booking.id, 'CONFIRMED');
    expect(await decided).toEqual(event);
  } finally { await listener.query('UNLISTEN kalend_booking_events'); listener.release(); }
});

// Client activation reuses the same real, disposable PostgreSQL fixture.
import { CustomerAccessService } from '../src/bookings/customer-access.service.js';
import * as bcrypt from 'bcrypt';
import { createHash } from 'node:crypto';
const clients = new CustomerAccessService(db as never, new EntitlementsService(db as never));
const qaPassword = 'QA-only-password-2026!';
async function activationFixture() {
  const input = payload(); const booking = await bookings.request(a.slug, input);
  const customer = await db.customerProfile.findFirstOrThrow({ where: { companyId: a.id, email: input.customer.email } });
  const invite = await clients.issue(a.id, customer.id, a.members[0].userId);
  const body = { token: invite.token, email: input.customer.email, password: qaPassword, termsAccepted: true };
  return { input, booking, customer, invite, body };
}
it('stores only a token hash and activates a tenant-only client with consent', async () => {
  const { customer, invite, body } = await activationFixture();
  const row = await db.customerActivation.findFirstOrThrow({ where: { customerId: customer.id } });
  expect(row.tokenHash).toBe(createHash('sha256').update(invite.token).digest('hex'));
  expect(JSON.stringify(row)).not.toContain(invite.token);
  await expect(clients.activate(body)).resolves.toEqual({ activated: true });
  const user = await db.user.findUniqueOrThrow({ where: { email: body.email }, include: { memberships: true } });
  expect(user.isSuperAdmin).toBe(false); expect(user.memberships.map(m => [m.companyId, m.role])).toEqual([[a.id, 'CLIENT']]);
  expect(await bcrypt.compare(qaPassword, user.passwordHash)).toBe(true);
  expect(await db.publicSignupConsent.count({ where: { userId: user.id, companyId: a.id, source: 'CUSTOMER_ACTIVATION' } })).toBe(1);
});
it('rejects foreign invitations and client data reads never cross user or tenant', async () => {
  const { customer, body, booking } = await activationFixture();
  await expect(clients.issue(b.id, customer.id, b.members[0].userId)).rejects.toThrow('não encontrado');
  await clients.activate(body);
  const user = await db.user.findUniqueOrThrow({ where: { email: body.email } });
  expect((await clients.mine(a.id, user.id)).requests.map(r => r.id)).toEqual([booking.id]);
  expect((await clients.mine(b.id, user.id)).requests).toHaveLength(0);
  expect((await clients.mine(a.id, b.members[0].userId)).requests).toHaveLength(0);
});
it('blocks anonymous use of an activated client identity but allows its authenticated owner', async () => {
  const { input, body } = await activationFixture(); await clients.activate(body);
  const user = await db.user.findUniqueOrThrow({ where: { email: body.email } });
  input.idempotencyKey = randomUUID(); input.items[0].startsAt = new Date(startsAt.getTime() + 3600000).toISOString();
  await expect(bookings.request(a.slug, input)).rejects.toThrow('Entre na conta');
  await expect(bookings.request(a.slug, input, 0, b.members[0].userId)).rejects.toThrow('Entre na conta');
  await expect(bookings.request(a.slug, input, 0, user.id)).resolves.toHaveProperty('status', 'REQUESTED');
});
it('expires invitations, invalidates regenerated tokens and prevents replay', async () => {
  const { customer, body } = await activationFixture();
  await db.customerActivation.updateMany({ where: { customerId: customer.id }, data: { expiresAt: new Date(0) } });
  await expect(clients.activate(body)).rejects.toThrow('Não foi possível ativar');
  const replacement = await clients.issue(a.id, customer.id, a.members[0].userId);
  await expect(clients.activate(body)).rejects.toThrow('Não foi possível ativar');
  await clients.activate({ ...body, token: replacement.token });
  await expect(clients.activate({ ...body, token: replacement.token })).rejects.toThrow('Não foi possível ativar');
});
it('does not let invitation activation reset or take over an existing identity', async () => {
  const existing = await db.user.findUniqueOrThrow({ where: { id: b.members[0].userId } });
  const passwordHash = await bcrypt.hash(qaPassword, 4);
  await db.user.update({ where: { id: existing.id }, data: { passwordHash } });
  const input = payload(); input.customer.email = existing.email;
  await bookings.request(a.slug, input);
  const customer = await db.customerProfile.findFirstOrThrow({ where: { companyId: a.id, email: existing.email } });
  const invite = await clients.issue(a.id, customer.id, a.members[0].userId);
  const body = { token: invite.token, email: existing.email, termsAccepted: true };
  await expect(clients.activate({ ...body, password: 'WRONG-password!' })).rejects.toThrow('Não foi possível ativar');
  expect((await db.user.findUniqueOrThrow({ where: { id: existing.id } })).passwordHash).toBe(passwordHash);
  await clients.activate({ ...body, password: qaPassword });
  expect((await db.user.findUniqueOrThrow({ where: { id: existing.id } })).passwordHash).toBe(passwordHash);
  expect((await db.membership.findUniqueOrThrow({ where: { userId_companyId: { userId: existing.id, companyId: b.id } } })).role).toBe('OWNER');
});
it('consumes an invitation once under concurrent activation', async () => {
  const { body } = await activationFixture();
  const result = await Promise.allSettled([clients.activate(body), clients.activate(body)]);
  expect(result.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(await db.user.count({ where: { email: body.email } })).toBe(1);
});
it('requires account consent and rejects email substitution without consuming the capability', async () => {
  const { body, customer } = await activationFixture();
  await expect(clients.activate({ ...body, termsAccepted: false })).rejects.toThrow('Aceite os termos');
  await expect(clients.activate({ ...body, email: 'someone-else@example.test' })).rejects.toThrow('Não foi possível ativar');
  expect((await db.customerActivation.findFirstOrThrow({ where: { customerId: customer.id } })).usedAt).toBeNull();
});
it('creates a service and its own professional links atomically, rejecting foreign profiles', async () => {
  const count = await db.service.count({ where: { companyId: a.id } });
  await expect(bookings.createService(a.id, { name: 'Foreign', durationMinutes: 30, priceCents: 100, professionalIds: [b.profiles[0].id] })).rejects.toThrow('não disponíveis');
  expect(await db.service.count({ where: { companyId: a.id } })).toBe(count);
  const created = await bookings.createService(a.id, { name: 'New service', durationMinutes: 30, priceCents: 100, professionalIds: [a.profiles[0].id] });
  expect((await bookings.catalog(a.slug)).services.find(s => s.id === created.id)?.professionals[0].name).toBe('QA 0');
});
it('edits service values without changing existing booking snapshots', async () => {
  const request = await bookings.request(a.slug, payload());
  await bookings.updateService(a.id, a.service.id, { name: 'Updated', durationMinutes: 60, priceCents: 9000 });
  const stored = await db.bookingRequestItem.findFirstOrThrow({ where: { requestId: request.id } });
  expect(stored.serviceName).toBe('QA service'); expect(stored.durationMinutes).toBe(30); expect(stored.priceCents).toBe(5000);
  await expect(bookings.updateService(b.id, a.service.id, { active: false })).rejects.toThrow('não encontrado');
  await expect(bookings.updateProfessional(b.id, a.profiles[0].id, { active: false })).rejects.toThrow('não encontrado');
});
it('enforces the plan limit on professional creation and reactivation', async () => {
  const sub = await db.subscription.findFirstOrThrow({ where: { companyId: a.id } });
  await db.plan.update({ where: { id: sub.planId }, data: { maxProfessionals: 0 } });
  await expect(bookings.createProfessional(a.id, { membershipId: a.members[0].id, displayName: 'Limit QA' })).rejects.toThrow();
  await bookings.updateProfessional(a.id, a.profiles[0].id, { active: false });
  await expect(bookings.updateProfessional(a.id, a.profiles[0].id, { active: true })).rejects.toThrow();
  expect((await db.professionalProfile.findUniqueOrThrow({ where: { id: a.profiles[0].id } })).active).toBe(false);
});
it('rejects all service changes atomically if a linked professional is from another company', async () => {
  await expect(bookings.updateService(a.id, a.service.id, { priceCents: 9000, professionalIds: [b.profiles[0].id] })).rejects.toThrow('não disponíveis');
  expect((await db.service.findUniqueOrThrow({ where: { id: a.service.id } })).priceCents).toBe(5000);
});
it('removes stale professional-role memberships from the public catalog', async () => {
  await db.membership.updateMany({ where: { id: { in: a.profiles.map(p => p.membershipId) } }, data: { role: 'CLIENT' } });
  expect((await bookings.catalog(a.slug)).services).toHaveLength(0);
});
it('rejects duplicate professional registration without changing existing profiles', async () => {
  const count = await db.professionalProfile.count({ where: { companyId: a.id } });
  await expect(bookings.createProfessional(a.id, { membershipId: a.profiles[0].membershipId, displayName: 'Duplicate' })).rejects.toThrow('já cadastrado');
  expect(await db.professionalProfile.count({ where: { companyId: a.id } })).toBe(count);
});

it('rejects idempotency key reuse with changed customer, consent or service intent', async () => {
  const input = payload(), first = await bookings.request(a.slug, input);
  expect((await bookings.request(a.slug, input)).id).toBe(first.id);
  await expect(bookings.request(a.slug, { ...input, customer: { ...input.customer, name: 'Different QA' } })).rejects.toThrow('dados diferentes');
  await expect(bookings.request(a.slug, { ...input, marketingOptIn: true })).rejects.toThrow('dados diferentes');
  await expect(bookings.request(a.slug, { ...input, items: [{ ...input.items[0], startsAt: new Date(startsAt.getTime()+60000).toISOString() }] })).rejects.toThrow('dados diferentes');
  expect(await db.bookingRequest.count({ where: { companyId: a.id } })).toBe(1);
});

it('isolates CRM search and audited edits while expiring old access links and consent', async () => {
  const { customer, booking, body } = await activationFixture();
  const owner = { companyId:a.id, userId:a.members[0].userId, membershipId:a.members[0].id, role:'OWNER' };
  const foreign = { companyId:b.id, userId:b.members[0].userId, membershipId:b.members[0].id, role:'OWNER' };
  const search = { search: 'QA Customer' };
  expect((await clients.directory(owner, search)).customers.map(row => row.id)).toEqual([customer.id]);
  expect((await clients.directory(foreign, search)).customers).toHaveLength(0);
  await expect(clients.directory(foreign, {...search,cursor:customer.id})).rejects.toThrow('Cursor inválido');
  await db.posMessageConsent.create({data:{
    companyId:a.id, customerId:customer.id, actorId:owner.userId, email:true, whatsapp:true,
    marketing:true, emailSnapshot:customer.email, phoneSnapshot:customer.phone,
  }});
  const input = {name:'Cliente atualizado QA',email:randomUUID()+'@qa.invalid',phone:'+5511987654321',expectedUpdatedAt:customer.updatedAt.toISOString()};
  await expect(clients.updateContact(foreign,customer.id,input)).rejects.toThrow('Cliente não encontrado');
  const selected = await db.membership.create({data:{companyId:a.id,userId:foreign.userId,role:'ADMIN',unitAccessMode:'SELECTED'}});
  const main = await db.businessUnit.findFirstOrThrow({where:{companyId:a.id,isDefault:true}});
  await db.membershipUnitAccess.create({data:{companyId:a.id,membershipId:selected.id,unitId:main.id}});
  const limited = {companyId:a.id,userId:foreign.userId,membershipId:selected.id,role:'ADMIN'};
  expect((await clients.directory(limited, search)).canEdit).toBe(false);
  await expect(clients.updateContact(limited,customer.id,input)).rejects.toThrow('gestão de todas as unidades');

  await clients.updateContact(owner,customer.id,input);
  await expect(clients.updateContact(owner,customer.id,input)).rejects.toThrow('O cadastro mudou');
  await expect(clients.activate(body)).rejects.toThrow('Não foi possível ativar');
  const consent = await db.posMessageConsent.findFirstOrThrow({where:{companyId:a.id,customerId:customer.id}});
  expect(consent).toMatchObject({email:false,whatsapp:false,marketing:true,emailSnapshot:null,phoneSnapshot:null});
  expect((await db.bookingRequest.findUniqueOrThrow({where:{id:booking.id}})).customerId).toBe(customer.id);
  const audits = await db.administrativeAudit.findMany({where:{companyId:a.id,entityId:customer.id,action:'CUSTOMER_CONTACT_UPDATED'}});
  expect(audits).toHaveLength(1);
  expect(audits[0].detail).toEqual({nameChanged:true,emailChanged:true,phoneChanged:true});
  expect((await clients.directory(owner,{search:'98765-4321'})).customers[0].id).toBe(customer.id);
  await expect(clients.exportContacts(limited,{search:''})).rejects.toThrow('exportação exige gestão');
  expect((await clients.exportContacts(foreign,{search:'98765-4321'})).customers).toEqual([]);
  expect((await clients.exportContacts(owner,{search:'98765-4321'})).customers).toEqual([{name:input.name,email:input.email,phone:input.phone}]);
  const exportAudit = await db.administrativeAudit.findFirstOrThrow({
    where:{companyId:a.id,action:'CUSTOMER_DIRECTORY_EXPORTED',actorId:owner.userId},
  });
  expect(exportAudit.detail).toEqual({count:1,filtered:true});
});

it('reserves opted-in public coupons once across concurrent booking and POS flows', async () => {
  const actor = {companyId:a.id,userId:a.members[0].userId,membershipId:a.members[0].id,role:'OWNER'};
  const ops = new OperationsService(db as never, new EntitlementsService(db as never));
  await ops.createCoupon(actor,{code:'PRIVATEQA',percentBps:1000,maxUses:1});
  const promo = await ops.createCoupon(actor,{code:'PUBLICQA',fixedCents:333,maxUses:1,publicBooking:true});
  const first = payload();
  first.items.push(payload(a,a.profiles[1],60).items[0]);
  const second = payload(a,a.profiles[0],120);
  const quoteInput = {couponCode:promo.code,items:first.items};
  await expect(bookings.quoteCoupon(a.slug,{...quoteInput,couponCode:'PRIVATEQA'})).rejects.toThrow('indisponível');
  await expect(bookings.quoteCoupon(b.slug,{couponCode:promo.code,items:payload(b).items})).rejects.toThrow('indisponível');
  expect(await bookings.quoteCoupon(a.slug,quoteInput)).toEqual({subtotalCents:10000,discountCents:333,totalCents:9667});
  await expect(bookings.request(a.slug,{...first,couponCode:promo.code,couponTotalCents:9668})).rejects.toThrow('valor do cupom mudou');

  const race = await Promise.allSettled([
    bookings.request(a.slug,{...first,couponCode:promo.code,couponTotalCents:9667}),
    bookings.request(a.slug,{...second,couponCode:promo.code,couponTotalCents:4667}),
  ]);
  expect(race.filter(result=>result.status==='fulfilled')).toHaveLength(1);
  const held = await db.bookingRequest.findFirstOrThrow({where:{companyId:a.id,couponId:promo.id}});
  const booked = held.idempotencyKey === first.idempotencyKey ? first : second;
  const quoteTotal = held.idempotencyKey === first.idempotencyKey ? 9667 : 4667;
  const replay = await bookings.request(a.slug,{...booked,couponCode:promo.code,couponTotalCents:quoteTotal});
  expect(replay.id).toBe(held.id);
  expect(replay.couponDiscountCents).toBe(333);
  expect(replay.items.reduce((sum,item)=>sum+item.priceCents,0)).toBe(quoteTotal);

  const otherSale = await ops.openSale(actor,{idempotencyKey:randomUUID()});
  await ops.addLine(actor,otherSale.id,{serviceId:a.service.id,professionalId:a.profiles[0].id});
  await expect(ops.coupon(actor,otherSale.id,{code:promo.code})).rejects.toThrow('Limite de uso');
  await expect(db.posSale.update({where:{id:otherSale.id},data:{couponId:promo.id}})).rejects.toThrow('Coupon use limit exceeded');
  await db.bookingRequest.update({where:{id:held.id},data:{holdExpiresAt:new Date(Date.now()-1)}});
  await expect(bookings.decide(a.id,held.id,'CONFIRMED')).rejects.toThrow('reserva do cupom expirou');
  expect((await ops.coupon(actor,otherSale.id,{code:promo.code})).totalCents).toBe(4667);
  await expect(bookings.quoteCoupon(a.slug,quoteInput)).rejects.toThrow('Limite de uso');

  const next = await ops.createCoupon(actor,{code:'PUBLICNEXT',percentBps:1000,maxUses:1,publicBooking:true});
  const newRequest = payload(a,a.profiles[0],180);
  const confirmed = await bookings.request(a.slug,{...newRequest,couponCode:next.code,couponTotalCents:4500});
  await bookings.decide(a.id,confirmed.id,'CONFIRMED');
  const sale = await ops.openSale(actor,{idempotencyKey:randomUUID(),bookingRequestId:confirmed.id});
  expect(sale.totalCents).toBe(4500);
  await expect(ops.coupon(actor,sale.id,{code:next.code})).rejects.toThrow('já recebe o desconto');
  await expect(db.posSale.update({where:{id:sale.id},data:{couponId:next.id}})).rejects.toThrow('Booking already applies a public coupon');
  expect(await db.posReceipt.count({where:{companyId:a.id}})).toBe(0);
});

it('groups duplicate CRM identities without modifying historical records, consent or the global account', async () => {
  const owner = { companyId: a.id, userId: a.members[0].userId, membershipId: a.members[0].id, role: 'OWNER' };
  const other = { companyId: b.id, userId: b.members[0].userId, membershipId: b.members[0].id, role: 'OWNER' };
  const primary = await db.customerProfile.create({data:{companyId:a.id,name:'Cliente QA',userId:owner.userId}});
  const foreign = await db.customerProfile.create({data:{companyId:b.id,name:'Cliente QA',userId:owner.userId}});
  const another = await db.customerProfile.create({data:{companyId:a.id,name:'Cadastro alternativo QA'}});
  const request = await bookings.request(a.slug,payload());
  await bookings.decide(a.id,request.id,'CONFIRMED');
  const booking = await db.bookingRequest.findUniqueOrThrow({where:{id:request.id}});
  const secondary = await db.customerProfile.findUniqueOrThrow({where:{id:booking.customerId}});
  const ops = new OperationsService(db as never,new EntitlementsService(db as never));
  const sale = await ops.openSale(owner,{bookingRequestId:booking.id,idempotencyKey:randomUUID()});
  await ops.cashOpen(owner,{openingCents:0});
  await ops.lineAction(owner,sale.lines[0].id,'start');
  await ops.lineAction(owner,sale.lines[0].id,'complete');
  const receipt = await ops.receive(owner,sale.id,{idempotencyKey:randomUUID(),amountCents:sale.totalCents,method:'CASH',confirmed:true});
  await ops.finalize(owner,sale.id);
  await ops.refund(owner,receipt.id,{idempotencyKey:randomUUID(),amountCents:100,reason:'Estorno fictício CRM QA',confirmed:true});
  const financial = async () => ({
    sale:await db.posSale.findUnique({where:{id:sale.id}}),
    receipts:await db.posReceipt.findMany({where:{companyId:a.id,saleId:sale.id},orderBy:{id:'asc'}}),
    refunds:await db.posRefund.findMany({where:{companyId:a.id,saleId:sale.id},orderBy:{id:'asc'}}),
  });
  const originalFinancial = await financial();

  await db.posMessageConsent.createMany({data:[
    {companyId:a.id,customerId:primary.id,actorId:owner.userId,email:false,marketing:false},
    {companyId:a.id,customerId:secondary.id,actorId:owner.userId,email:true,marketing:true,emailSnapshot:secondary.email},
  ]});
  const consents = () => db.posMessageConsent.findMany({where:{companyId:a.id},orderBy:{id:'asc'}});
  const originalConsents = await consents();
  const pair = {primaryId:primary.id,secondaryId:secondary.id};
  const invitation = await clients.issue(a.id,secondary.id,owner.userId);
  const secondaryInvitation = () => db.customerActivation.findUniqueOrThrow({
    where:{customerId_companyId:{customerId:secondary.id,companyId:a.id}},
  });

  await expect(clients.mergeCustomers(other,pair,false)).rejects.toThrow('não encontrado');
  await expect(clients.mergeCustomers(owner,{...pair,secondaryId:foreign.id},false)).rejects.toThrow('não encontrado');
  await expect(clients.mergeCustomers(owner,{primaryId:secondary.id,secondaryId:primary.id},false)).rejects.toThrow('conta vinculada');
  const staff = a.members[1];
  await expect(clients.mergeCustomers({companyId:a.id,userId:staff.userId,membershipId:staff.id,role:staff.role},pair,false)).rejects.toThrow();
  const stale = await clients.mergeCustomers(owner,pair,false);
  if (!('previewVersion' in stale)) throw Error('Expected merge preview');
  await db.customerProfile.update({where:{id:secondary.id},data:{updatedAt:new Date(+secondary.updatedAt+1000)}});
  await expect(clients.mergeCustomers(owner,{...pair,previewVersion:stale.previewVersion},true)).rejects.toThrow('nova prévia');
  const preview = await clients.mergeCustomers(owner,pair,false);
  const competingPair = {...pair,primaryId:another.id};
  const competing = await clients.mergeCustomers(owner,competingPair,false);
  if (!preview.secondary || !('previewVersion' in competing)) throw Error('Expected merge preview');
  expect(preview.hasPendingInvitation).toBe(true);
  expect(preview.secondary._count).toMatchObject({requests:1,posSales:1});
  await pool.query(`CREATE FUNCTION crm_qa_abort_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.action = 'CUSTOMER_PROFILES_MERGED' THEN RAISE EXCEPTION 'CRM_QA_AUDIT_FAILURE'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER crm_qa_abort_audit BEFORE INSERT ON "AdministrativeAudit" FOR EACH ROW EXECUTE FUNCTION crm_qa_abort_audit();`);
  try {
    await expect(clients.mergeCustomers(owner,{...pair,previewVersion:preview.previewVersion},true)).rejects.toThrow('CRM_QA_AUDIT_FAILURE');
    expect(await db.customerProfileMerge.count({where:{companyId:a.id}})).toBe(0);
    expect((await secondaryInvitation()).expiresAt).toEqual(invitation.expiresAt);
  } finally {
    await pool.query('DROP TRIGGER crm_qa_abort_audit ON "AdministrativeAudit"; DROP FUNCTION crm_qa_abort_audit()');
  }
  const outcomes = await Promise.allSettled([
    clients.mergeCustomers(owner,{...pair,previewVersion:preview.previewVersion},true),
    clients.mergeCustomers(owner,{...competingPair,previewVersion:competing.previewVersion},true),
  ]);
  expect(outcomes.filter(result=>result.status==='fulfilled')).toHaveLength(1);
  const winner = await db.customerProfileMerge.findFirstOrThrow({where:{companyId:a.id,secondaryId:secondary.id}});
  const winningInput = winner.primaryId === primary.id ? {...pair,previewVersion:preview.previewVersion} : {...competingPair,previewVersion:competing.previewVersion};
  await expect(clients.mergeCustomers(owner,winningInput,true)).resolves.toMatchObject({merged:true});
  expect((await clients.directory(owner,{search:secondary.email})).customers.map(row=>row.id)).toEqual([winner.primaryId]);
  expect(await consents()).toEqual(originalConsents);
  expect((await secondaryInvitation()).usedAt).toBeNull();
  expect(+(await secondaryInvitation()).expiresAt).toBeLessThan(+invitation.expiresAt);
  await expect(clients.issue(a.id,secondary.id,owner.userId)).rejects.toThrow('cadastro principal');
  await expect(clients.activate({
    token:invitation.token,email:secondary.email,password:qaPassword,termsAccepted:true,
  })).rejects.toThrow('ativar o acesso');
  await expect(db.customerProfile.update({where:{id:secondary.id},data:{userId:owner.userId}})).rejects.toThrow('cannot acquire an account');
  expect(await db.customerProfile.findUniqueOrThrow({where:{id:foreign.id}})).toEqual(foreign);
  expect(await db.bookingRequest.findUniqueOrThrow({where:{id:request.id}})).toEqual(booking);
  expect(await financial()).toEqual(originalFinancial);
  expect(originalFinancial.sale?.customerId).toBe(secondary.id);
  const audits = await db.administrativeAudit.findMany({where:{companyId:a.id,action:'CUSTOMER_PROFILES_MERGED'}});
  expect(audits).toHaveLength(1);
  expect(audits[0]).toMatchObject({actorId:owner.userId,entityId:winner.primaryId,detail:{secondaryId:secondary.id,revokedInvitation:true}});
  await expect(db.customerProfileMerge.delete({where:{companyId_secondaryId:{companyId:a.id,secondaryId:secondary.id}}})).rejects.toThrow();
  await expect(db.customerProfileMerge.create({data:{companyId:a.id,secondaryId:another.id,primaryId:foreign.id,actorId:owner.userId}})).rejects.toThrow();
});

it('allows either customer merge or concurrent activation without binding a merged secondary', async () => {
  const owner = { companyId: a.id, userId: a.members[0].userId, membershipId: a.members[0].id, role: 'OWNER' };
  const { customer, body } = await activationFixture();
  const primary = await db.customerProfile.create({ data: { companyId: a.id, name: 'Cadastro principal QA' } });
  const pair = { primaryId: primary.id, secondaryId: customer.id };
  const preview = await clients.mergeCustomers(owner, pair, false);
  if (!('previewVersion' in preview)) throw Error('Expected merge preview');
  const [merge, activation] = await Promise.allSettled([
    clients.mergeCustomers(owner, { ...pair, previewVersion: preview.previewVersion }, true),
    clients.activate(body),
  ]);
  const stored = await db.customerProfile.findUniqueOrThrow({
    where: { id_companyId: { id: customer.id, companyId: a.id } },
    include: { mergedInto: true },
  });
  expect([merge, activation].filter(result => result.status === 'fulfilled')).toHaveLength(1);
  if (merge.status === 'fulfilled') {
    expect(stored.userId).toBeNull();
    expect(stored.mergedInto?.primaryId).toBe(primary.id);
    expect(await db.user.count({ where: { email: body.email } })).toBe(0);
  } else {
    expect(stored.mergedInto).toBeNull();
    const activatedUser = await db.user.findUniqueOrThrow({ where: { email: body.email } });
    expect(stored.userId).toBe(activatedUser.id);
  }
});

async function mergeForAgenda(primaryId: string, secondaryId: string) {
  const actor = { companyId: a.id, userId: a.members[0].userId, membershipId: a.members[0].id, role: 'OWNER' };
  const pair = { primaryId, secondaryId };
  const preview = await clients.mergeCustomers(actor, pair, false);
  if (!('previewVersion' in preview)) throw Error('Expected merge preview');
  await clients.mergeCustomers(actor, { ...pair, previewVersion: preview.previewVersion }, true);
  return actor;
}

it('blocks overlapping agenda intervals across merged profiles and professionals, then frees cancelled slots', async () => {
  const primaryInput = payload();
  const reserved = await bookings.request(a.slug, primaryInput);
  await bookings.decide(a.id, reserved.id, 'CONFIRMED');
  const primary = await db.bookingRequest.findUniqueOrThrow({ where: { id: reserved.id } });
  const secondaryInput = payload(a, a.profiles[1], 45);
  const later = await bookings.request(a.slug, secondaryInput);
  await bookings.decide(a.id, later.id, 'CONFIRMED');
  const secondary = await db.bookingRequest.findUniqueOrThrow({ where: { id: later.id }, include: { items: true } });
  const owner = await mergeForAgenda(primary.customerId, secondary.customerId);
  const account = await db.user.create({ data: { name: 'Conta QA', email: primaryInput.customer.email, passwordHash: 'unused' } });
  await db.membership.create({ data: { companyId: a.id, userId: account.id, role: 'CLIENT' } });
  await db.customerProfile.update({ where: { id: primary.customerId }, data: { userId: account.id } });
  await expect(bookings.request(a.slug, {
    ...payload(a, a.profiles[0], 90), customer: primaryInput.customer,
  })).rejects.toMatchObject({ status: 403, response: expect.objectContaining({ code: 'CUSTOMER_LOGIN_REQUIRED' }) });
  expect((await clients.mine(a.id, account.id)).requests.map(row => row.id)).toEqual([reserved.id]);


  const overlap = { ...payload(a, a.profiles[1], 15), customer: secondaryInput.customer };
  await expect(bookings.request(a.slug, overlap)).rejects.toThrow('indisponível');
  const startsLocal = new Intl.DateTimeFormat('sv-SE', {
    timeZone: a.timezone, dateStyle: 'short', timeStyle: 'short',
  }).format(new Date(overlap.items[0].startsAt)).replace(' ', 'T');
  const internal = {
    idempotencyKey: randomUUID(), customerId: secondary.customerId, serviceId: a.service.id,
    professionalId: a.profiles[1].id, startsLocal, customerAgreed: true,
  };
  await expect(bookings.requestInternal(owner, internal)).rejects.toThrow('indisponível');
  await expect(bookings.requestInternal({ ...owner, userId: b.members[0].userId }, internal)).rejects.toMatchObject({ status: 403 });

  const move = new ReschedulingService(db as never, new OperationsService(db as never, new EntitlementsService(db as never)));
  const reschedule = { idempotencyKey: randomUUID(), reason: 'Reagendamento QA', items: [{
    itemId: secondary.items[0].id, professionalId: a.profiles[1].id, startsAt: overlap.items[0].startsAt,
  }] };
  await expect(move.move(owner, later.id, reschedule)).rejects.toThrow('indisponível');
  await expect(bookings.request(b.slug, { ...payload(b), customer: secondaryInput.customer })).resolves.toHaveProperty('status', 'REQUESTED');
  await bookings.cancel(a.id, reserved.id, owner.userId, 'Cancelamento QA');
  const changed = await move.move(owner, later.id, reschedule);
  await expect(move.move(owner, later.id, reschedule)).resolves.toEqual(changed);
  expect(await db.bookingRequest.findUniqueOrThrow({ where: { id: later.id } })).toMatchObject({ customerId: secondary.customerId });
  await expect(bookings.request(a.slug, primaryInput)).resolves.toMatchObject({ id: reserved.id, status: 'CANCELLED' });
});

it('allows only one concurrent booking across members of the same identity group', async () => {
  const first = payload();
  const second = payload(a, a.profiles[1], 15);
  const [primary, secondary] = await Promise.all([first, second].map(input => db.customerProfile.create({
    data: { companyId: a.id, ...input.customer },
  })));
  await mergeForAgenda(primary.id, secondary.id);
  const results = await Promise.allSettled([bookings.request(a.slug, first), bookings.request(a.slug, second)]);
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  const rejection = results.find(result => result.status === 'rejected');
  expect(rejection?.reason).toMatchObject({ status: 409 });
  expect(await db.bookingRequest.count({ where: { companyId: a.id } })).toBe(1);
});

it('revalidates pre-merge requests on approval and ignores a finished past interval', async () => {
  const first = await bookings.request(a.slug, payload());
  await bookings.decide(a.id, first.id, 'CONFIRMED');
  const secondInput = payload(a, a.profiles[1], 15);
  const second = await bookings.request(a.slug, secondInput);
  const [primary, secondary] = await Promise.all([first.id, second.id].map(id =>
    db.bookingRequest.findUniqueOrThrow({ where: { id } }),
  ));
  const actor = await mergeForAgenda(primary.customerId, secondary.customerId);
  await expect(bookings.decide(a.id, second.id, 'CONFIRMED')).rejects.toThrow('indisponível');

  // Simulate an elapsed interval without waiting for the fixture date.
  await db.bookingRequestItem.updateMany({
    where: { companyId: a.id, requestId: first.id },
    data: { startsAt: new Date(Date.now() - 3600000), endsAt: new Date(Date.now() - 1800000) },
  });
  const ops = new OperationsService(db as never, new EntitlementsService(db as never));
  const sale = await ops.openSale(actor, { bookingRequestId: first.id, idempotencyKey: randomUUID() });
  await ops.cashOpen(actor, { openingCents: 0 });
  await ops.lineAction(actor, sale.lines[0].id, 'start');
  await ops.lineAction(actor, sale.lines[0].id, 'complete');
  await ops.receive(actor, sale.id, { idempotencyKey: randomUUID(), amountCents: sale.totalCents, method: 'CASH', confirmed: true });
  await ops.finalize(actor, sale.id);
  await expect(bookings.decide(a.id, second.id, 'CONFIRMED')).resolves.toHaveProperty('status', 'CONFIRMED');
  expect(await db.posSale.findUniqueOrThrow({ where: { id: sale.id } })).toMatchObject({ customerId: primary.customerId, status: 'PAID' });
});
