import { assertBookingIntervalFree, canonicalBookingCustomer } from './booking-conflicts.js';
import { assertCouponUses, couponCode, couponDiscount, lockCoupon } from '../operations/coupon-domain.js';
import {bindCreatedService,bindCreatedProfessional} from '../units/created-catalog.js';
import {assertCompanySettingsAccess} from '../units/company-settings-access.js';
import {assertUnitAccess} from '../units/unit-domain.js';
import {administrativeAudit} from '../common/administrative-audit.js';
import type {Operator} from '../operations/operations.service.js';
import {catalogScope,professionalUnitScope} from '../units/unit-catalog.js';
import {assertNewUnitOperation} from '../units/unit-domain.js';
import {resourceLock,resourceIds,resourceCalendar,assertResources,reserveResources} from '../resources/resource-domain.js';
import {parseAttribution,recordAttribution} from '../campaigns/attribution.js';
import { createHash } from 'node:crypto';
import { clientBenefits, requireClubRenewal } from '../operations/client-subscription-domain.js';
import { allocateNet, proportionFloor } from '../operations/pos-domain.js';
import { cancelBookingInTx } from './booking-cancellation.js';
import { validateWaitlistConversion, completeWaitlistConversion } from './waitlist-conversion.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { queueCustomerEvent } from '../operations/operational-messages.js';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { retryableBillingConflict, withBillingConflictRetry } from '../billing/transaction-conflict.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { assertAvailability, assertItemsDoNotOverlap, assertNoScheduleOverlap, localMinuteToUtc, parseInstant, wallClock } from './booking-domain.js';
import { companyLocalInstant } from '../common/company-local-time.js';
import { assertNoScheduleBlock, scheduleBlockWindow } from './schedule-blocks.js';
import { integer, object, string, uuid } from '../common/validation.js';

const requestSelect = {
  aiRequested: true,
  renewalRequired:true,
  id: true, status: true, createdAt: true, holdExpiresAt: true,
  customer: { select: { id: true, name: true, email: true, phone: true, userId: true } },
  items: { select: { id: true, serviceName: true, priceCents: true, durationMinutes: true, startsAt: true, endsAt: true, professional: { select: { displayName: true } } }, orderBy: { startsAt: 'asc' as const } },
} as const;
const publicRequestSelect = {
  renewalRequired:true,
  id: true, status: true, createdAt: true, couponDiscountCents: true,
  items: { select: { serviceName: true, priceCents: true, durationMinutes: true, startsAt: true, professional: { select: { displayName: true } } }, orderBy: { startsAt: 'asc' as const } },
} as const;
type AssistantRequest = { companyId: string; phone: string; unitId: string | null; priceCents: number; durationMinutes: number;
  physicalUnitId: string; connectionId: string; contactKey: string; correlationId: string };
type PublicBookingRequest = Prisma.BookingRequestGetPayload<{ select: typeof publicRequestSelect }>;

type RequestedItem = { subscriptionDiscountCents?:number;clientSubscriptionId?:string|null; serviceId: string; professionalId: string; startsAt: Date; endsAt: Date; serviceName: string; durationMinutes: number; priceCents: number };

@Injectable()
export class BookingsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
  ) {}

  private async catalogActor(tx:Prisma.TransactionClient,companyId:string,actor:Operator|undefined,shared=true){
    if(!actor)return;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${companyId+':operations'},0))::text`;
    const member=await tx.membership.findFirst({where:{id:actor.membershipId,companyId,userId:actor.userId,role:actor.role as never,isActive:true,user:{isActive:true},company:{isActive:true,administrativeStatus:'ACTIVE'}}});
    if(actor.companyId!==companyId||!member||!['OWNER','ADMIN'].includes(member.role))throw new ForbiddenException();
    await assertUnitAccess(tx,actor,member);await this.entitlements.current(companyId,tx);
    if(shared)await assertCompanySettingsAccess(tx,companyId,actor.userId);
  }

  private async publicCompany(slug: string) {
    const company = await this.prisma.company.findUnique({ where: { slug }, select: { id: true, name: true, slug: true, timezone: true, isActive: true, administrativeStatus: true } });
    if (!company || !company.isActive || company.administrativeStatus !== 'ACTIVE') throw new NotFoundException('Estabelecimento não encontrado.');
    const subscription=await this.entitlements.current(company.id);
    return {...company,subscription};
  }

  private async resolvePublicUnit(companyId:string,value:unknown){
    if(value===undefined)return null;
    if(typeof value!=='string'||! /^[a-z0-9][a-z0-9-]{0,79}$/.test(value))throw new BadRequestException('Unidade inválida.');
    const unit=await this.prisma.businessUnit.findFirst({where:{companyId,slug:value,active:true,activatedAt:{not:null},archivedAt:null},select:{id:true,isDefault:true}});
    if(!unit)throw new NotFoundException('Unidade indisponível.');
    const unitId=unit.isDefault?null:unit.id;
    if(unitId)await assertNewUnitOperation(this.prisma,{companyId,unitId},this.entitlements);
    return unitId;
  }
  async publicUnitId(slug:string,value:unknown){const company=await this.publicCompany(slug);return this.resolvePublicUnit(company.id,value);}
  async catalog(slug: string,unitSlug?:unknown) {
    const company = await this.publicCompany(slug),unitId=await this.resolvePublicUnit(company.id,unitSlug);
    const services = await this.prisma.service.findMany({
      where: { companyId: company.id,...catalogScope(unitId), active: true, public: true, professionalLinks: { some: { professional: { active: true,...professionalUnitScope(unitId) } } } },
      select: { id: true, name: true, description: true, category: true, durationMinutes: true, priceCents: true, professionalLinks: { where: { professional: { active: true,...professionalUnitScope(unitId) } }, select: { professional: { select: { id: true, displayName: true } } } } },
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
    });
    const waitlist=await this.prisma.waitlistSettings.findUnique({where:{companyId:company.id}});
    const units=await this.prisma.businessUnit.findMany({where:{companyId:company.id,active:true,activatedAt:{not:null},archivedAt:null,...(company.subscription.plan.features.some(f=>f.code==='multi_units'&&f.enabled)?{}:{isDefault:true})},select:{id:true,name:true,slug:true,isDefault:true},orderBy:[{isDefault:'desc'},{name:'asc'},{id:'asc'}],take:100});
    return { unitId,units,company: { name: company.name, slug: company.slug }, waitlistEnabled:waitlist?.enabled??false, timezone: company.timezone, services: services.map(({ professionalLinks, ...service }) => ({ ...service, professionals: professionalLinks.map(({ professional }) => ({ id: professional.id, name: professional.displayName })) })) };
  }

  async availability(slug: string, serviceIdValue: unknown, dateValue: unknown, professionalIdValue?: unknown,unitId:string|null=null) {
    const company = await this.publicCompany(slug);
    if(unitId)await assertNewUnitOperation(this.prisma,{companyId:company.id,unitId},this.entitlements);
    const serviceId = uuid(serviceIdValue);
    if (typeof dateValue !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) throw new BadRequestException('Informe uma data válida.');
    const day = new Date(`${dateValue}T12:00:00.000Z`);
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== dateValue) throw new BadRequestException('Informe uma data válida.');
    const weekday = day.getUTCDay();
    const service = await this.prisma.service.findFirst({ where: { id: serviceId, companyId: company.id,...catalogScope(unitId), active: true, public: true }, select: { id: true, durationMinutes: true, professionalLinks: { where: { professional: { active: true,...professionalUnitScope(unitId) }, ...(professionalIdValue ? { professionalId: uuid(professionalIdValue) } : {}) }, select: { professional: { select: { id: true, displayName: true, availability: { where: { weekday,unitId, active: true }, select: { startMinute: true, endMinute: true } } } } } } } });
    if (!service) throw new NotFoundException('Serviço não encontrado.');
    const startBound = new Date(`${dateValue}T00:00:00.000Z`);
    startBound.setUTCHours(startBound.getUTCHours() - 15);
    const endBound = new Date(`${dateValue}T23:59:59.999Z`);
    endBound.setUTCHours(endBound.getUTCHours() + 15);
    const occupied = await this.prisma.bookingRequestItem.findMany({ where: { companyId: company.id, startsAt: { lt: endBound }, endsAt: { gt: startBound }, request: { OR: [{ status: 'CONFIRMED' }, { status: 'REQUESTED', holdExpiresAt: { gt: new Date() } }] } }, select: { professionalId: true, startsAt: true, endsAt: true } });
    const blocks = await this.prisma.professionalScheduleBlock.findMany({
      where: {
        ...scheduleBlockWindow(company.id, unitId, startBound, endBound),
        professionalId: { in: service.professionalLinks.map(({ professional }) => professional.id) },
      },
      select: { professionalId: true, startsAt: true, endsAt: true },
    });
    const unavailable = [...occupied, ...blocks];
    const resourceIdsForService=await resourceIds(this.prisma,company.id,serviceId,undefined,unitId),resources=await resourceCalendar(this.prisma,company.id,resourceIdsForService,startBound,endBound,[],unitId);
    return { date: dateValue, timezone: company.timezone, professionals: service.professionalLinks.map(({ professional }) => {
      const slots: string[] = [];
      for (const window of professional.availability) {
        for (let minute = window.startMinute; minute + service.durationMinutes <= window.endMinute; minute += 30) {
          let candidate: Date;
          try { candidate = localMinuteToUtc(dateValue, minute, company.timezone); }
          catch (error) { if (error instanceof ConflictException) continue; throw error; }
          if (candidate <= new Date()) continue;
          try { assertAvailability(candidate, service.durationMinutes, company.timezone, [{ weekday, startMinute: window.startMinute, endMinute: window.endMinute }]); }
          catch (error) { if (error instanceof ConflictException) continue; throw error; }
          const end = new Date(candidate.getTime() + service.durationMinutes * 60_000);
          const local = wallClock(candidate, company.timezone);
          if (local.weekday !== weekday || unavailable.some((item) => item.professionalId === professional.id && candidate < item.endsAt && end > item.startsAt)) continue;
          if(resources.unavailable||resources.intervals.some(i=>candidate<i.endsAt&&end>i.startsAt))continue;
          slots.push(candidate.toISOString());
        }
      }
      return { id: professional.id, name: professional.displayName, slots: [...new Set(slots)].sort() };
    }) };
  }

  async request(slug: string, input: unknown, retry = 0, authenticatedUserId?: string, assistant?: AssistantRequest): Promise<PublicBookingRequest> {
    const company = await this.publicCompany(slug);
    const body = object(input, ['idempotencyKey', 'customer', 'items', 'termsAccepted', 'marketingOptIn', 'waitlistOpportunityId', 'attribution','unitSlug','couponCode','couponTotalCents','renewAtCounter']);
    const unitId=await this.resolvePublicUnit(company.id,body.unitSlug);
    const idempotencyKey = string(body.idempotencyKey, 'idempotencyKey', 80);
    if (!/^[0-9a-f-]{36}$/i.test(idempotencyKey)) throw new BadRequestException('Chave de solicitação inválida.');
    if (body.termsAccepted !== true) throw new BadRequestException('Aceite os termos e o aviso de privacidade para continuar.');
    const opportunityId=body.waitlistOpportunityId===undefined?null:uuid(body.waitlistOpportunityId);
    if(opportunityId&&!authenticatedUserId)throw new ForbiddenException('Entre na sua conta para usar a oportunidade.');
    const marketingOptIn = body.marketingOptIn === true;
    if (body.marketingOptIn !== undefined && typeof body.marketingOptIn !== 'boolean') throw new BadRequestException('Consentimento inválido.');
    const customerInput = object(body.customer, ['name', 'email', 'phone']);
    const name = string(customerInput.name, 'name', 160);
    const email = customerInput.email === undefined || customerInput.email === '' ? null : string(customerInput.email, 'email', 254).trim().toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('E-mail inválido.');
    const phone = normalizePhone(string(customerInput.phone, 'phone', 32));
    const requested = this.parseScheduledItems(body.items);
    if (assistant && (assistant.companyId !== company.id || assistant.unitId !== unitId ||
      normalizePhone(assistant.phone) !== phone || email || requested.length !== 1 || marketingOptIn ||
      opportunityId || body.couponCode !== undefined || body.attribution !== undefined))
      throw new ForbiddenException('Solicitação da Secretária IA fora do escopo autorizado.');
    const promotion = body.couponCode === undefined ? null : couponCode(body.couponCode);
    if (promotion) integer(body.couponTotalCents, 'couponTotalCents', 0, 800_000_000);
    else if (body.couponTotalCents !== undefined) throw new BadRequestException('Informe o cupom cotado.');
    const attribution=parseAttribution(body.attribution);
    const requestHash = createHash('sha256').update(JSON.stringify({ ...(unitId?{unitId}:{}),...(attribution?{attribution}:{}), ...(promotion ? { promotion, couponTotalCents: body.couponTotalCents } : {}), ...(body.renewAtCounter===true?{renewAtCounter:true}:{}),...(assistant?{source:"ASSISTANT"}:{}),name, email, phone, marketingOptIn, opportunityId, authenticatedUserId: authenticatedUserId ?? null, items: requested.map(i => ({ ...i, startsAt: i.startsAt.toISOString() })) })).digest('hex');
    const replaySelect = { ...publicRequestSelect, requestHash: true,unitId:true } as const;
    const replay = (row: Prisma.BookingRequestGetPayload<{ select: typeof replaySelect }>): PublicBookingRequest => {
      if (row.unitId !== unitId || row.requestHash !== requestHash) throw new ConflictException('Chave de solicitação já utilizada com dados diferentes. Envie uma nova solicitação.');
      const { requestHash: _hash, unitId:_unitId, ...result } = row;
      return result;
    };
    const existing = await this.prisma.bookingRequest.findUnique({ where: { companyId_idempotencyKey: { companyId: company.id, idempotencyKey } }, select: replaySelect });
    if (existing) return replay(existing);

    try {
      return await this.prisma.$transaction(async (tx) => {
        await resourceLock(tx,company.id);
        if(unitId)await assertNewUnitOperation(tx,{companyId:company.id,unitId},this.entitlements);
        const profiles = await this.prepareScheduledItems(tx, company, unitId, requested, true);
        if (assistant && (profiles[0].priceCents !== assistant.priceCents || profiles[0].durationMinutes !== assistant.durationMinutes))
          throw new ConflictException('O preço ou a duração mudou. Consulte o serviço novamente.');
        let customer = email ? await tx.customerProfile.findUnique({ where: { companyId_email: { companyId: company.id, email } } }) : null;
        if (!customer) customer = await tx.customerProfile.findFirst({ where: { companyId: company.id, phone } });
        if (customer?.userId && customer.userId !== authenticatedUserId) throw new ForbiddenException({ code: 'CUSTOMER_LOGIN_REQUIRED', message: 'Entre na conta do cliente para solicitar este agendamento.' });
        if (!customer) {
          const customerCount = await tx.customerProfile.count({ where: { companyId: company.id } });
          await this.entitlements.assertLimit(tx, company.id, 'clients', customerCount);
          customer = await tx.customerProfile.create({ data: { companyId: company.id, name, email, phone } });
        }
        const renewalSubscriptionIds=await requireClubRenewal(tx,company.id,customer.id,body.renewAtCounter);const renewalRequired=renewalSubscriptionIds.length>0;
        if(!renewalRequired&&authenticatedUserId&&customer.userId===authenticatedUserId)for(const item of profiles){const benefit=await clientBenefits(tx,company.id,customer.id,item.startsAt);item.subscriptionDiscountCents=proportionFloor(item.priceCents,benefit.discountBps,10000);item.clientSubscriptionId=benefit.discountSubscriptionId;item.priceCents-=item.subscriptionDiscountCents;}
        await this.assertBookingConflicts(tx, company.id, unitId, customer.id, profiles);
        let appliedCoupon: { couponId: string; couponDiscountCents: number } | undefined;
        if (promotion) {
          if (profiles.some(item => (item.subscriptionDiscountCents ?? 0) > 0))
            throw new ConflictException('O cupom não acumula com o desconto do clube. Remova o cupom para manter o benefício.');
          await lockCoupon(tx, company.id, promotion);
          const quote = await this.calculateBookingCoupon(tx, company.id, promotion, profiles);
          if (quote.totalCents !== body.couponTotalCents)
            throw new ConflictException('O valor do cupom mudou. Consulte o desconto novamente.');
          const net = allocateNet(profiles.map((item, index) => ({ id: String(index), gross: item.priceCents })), quote.discountCents);
          profiles.forEach((item, index) => { item.priceCents = net.get(String(index))!; });
          appliedCoupon = { couponId: quote.couponId, couponDiscountCents: quote.discountCents };
        }
        const opportunity=opportunityId?await validateWaitlistConversion(tx,company.id,customer.id,opportunityId,profiles,unitId):null;
        const consentedAt = new Date();
        const created = await tx.bookingRequest.create({ data: { companyId: company.id,unitId, aiRequested: !!assistant,
          ...(assistant ? { aiDelivery: { unitId: assistant.physicalUnitId, connectionId: assistant.connectionId,
            contactKey: assistant.contactKey, consentVersion: '2026-12-13.1' } } : {}), customerId: customer.id, renewalRequired,renewalSubscriptionIds,idempotencyKey, requestHash, ...appliedCoupon, holdExpiresAt: new Date(Date.now() + 10 * 60_000), termsAcceptedAt: consentedAt, termsVersion: '2026-10-28', privacyVersion: '2026-10-28', marketingOptIn, marketingConsentedAt: marketingOptIn ? consentedAt : null, items: { create: profiles.map((item) => ({ serviceId: item.serviceId, professionalId: item.professionalId, serviceName: item.serviceName, durationMinutes: item.durationMinutes, priceCents: item.priceCents,subscriptionDiscountCents:item.subscriptionDiscountCents??0,clientSubscriptionId:item.clientSubscriptionId??null, startsAt: item.startsAt, endsAt: item.endsAt })) } }, select: publicRequestSelect });
        await reserveResources(tx,company.id,created.id);
        await recordAttribution(tx,this.entitlements,company.id,created.id,attribution);
        if(opportunity)await tx.waitlistOpportunity.update({where:{id:opportunity.id},data:{status:'REQUESTED',requestId:created.id}});
        const allowProfessional = assistant && (await tx.aiAssistantSettings.findUnique({
          where: { companyId: company.id }, select: { professionalApproval: true },
        }))?.professionalApproval;
        const prof = allowProfessional ? await tx.professionalProfile.findFirst({
          where: { companyId: company.id, id: profiles[0].professionalId, active: true },
          select: { membershipId: true },
        }) : null;
        const authorizedStaff = ['OWNER', 'ADMIN', 'RECEPTIONIST'] as const;
        const operationalUnitId = assistant ? unitId ?? (await tx.businessUnit.findFirst({
          where: { companyId: company.id, isDefault: true }, select: { id: true },
        }))?.id : null;
        const recipients = await tx.membership.findMany({
          where: { companyId: company.id, isActive: true, user: { isActive: true },
            ...(assistant ? { AND: [
              { OR: [{ role: 'OWNER' }, { unitAccessMode: 'ALL' },
                ...(operationalUnitId ? [{ unitAccess: { some: { unitId: operationalUnitId } } }] : [])] },
              { OR: [{ role: { in: [...authorizedStaff] } },
                ...(prof ? [{ id: prof.membershipId, role: 'PROFESSIONAL' as const }] : [])] },
            ] } : { role: { in: [...authorizedStaff] } }) },
          select: { userId: true, role: true },
        });
        if (recipients.length) await tx.notification.createMany({ data: recipients.map(({ userId, role }) => ({
          userId, companyId: company.id, sourceKey: `booking-request:${created.id}`,
          type: 'BOOKING_REQUESTED', title: 'Nova solicitação de agendamento',
          message: 'Uma nova solicitação de agendamento aguarda análise.',
          actionUrl: role === 'RECEPTIONIST' ? '/painel/recepcionista' : role === 'PROFESSIONAL' ? '/painel/profissional' : '/painel/proprietario',
          actionLabel: 'Ver solicitação',
        })), skipDuplicates: true });
        await tx.$queryRaw`SELECT pg_notify('kalend_booking_events', ${JSON.stringify({ companyId: company.id, professionalIds: [...new Set(profiles.map(item => item.professionalId))] })})::text`;
        if (assistant) await administrativeAudit(tx, assistant.correlationId, 'BOOKING_REQUEST', created.id, 'AI_BOOKING_REQUESTED',
          { unitId, correlationId: assistant.correlationId, staffNotified: recipients.length > 0 }, company.id);
        await queueCustomerEvent(tx,company.id,customer.id,'OP_BOOKING_REQUESTED',created.id,{__bookingId:created.id,servico:profiles.map(p=>p.serviceName).join(', ').slice(0,500)});
        return created;
      }, { isolationLevel: 'Serializable', maxWait: 5000, timeout: 10000 });
    } catch (error) {
      if (isUniqueConflict(error)) {
        const duplicate = await this.prisma.bookingRequest.findUnique({ where: { companyId_idempotencyKey: { companyId: company.id, idempotencyKey } }, select: replaySelect });
        if (duplicate) return replay(duplicate);
        if (retry < 2) return this.request(slug, input, retry + 1, authenticatedUserId, assistant);
      }
      if (isSerializationConflict(error) && retry < 2) return this.request(slug, input, retry + 1, authenticatedUserId, assistant);
      throw error;
    }
  }

  private parseScheduledItems(input: unknown) {
    if (!Array.isArray(input) || input.length < 1 || input.length > 8) throw new BadRequestException('Selecione de um a oito serviços.');

    return input.map((raw) => {
      const item = object(raw, ['serviceId', 'professionalId', 'startsAt']);
      return { serviceId: uuid(item.serviceId), professionalId: uuid(item.professionalId), startsAt: parseInstant(item.startsAt) };
    });
  }

  private async calculateBookingCoupon(tx: Prisma.TransactionClient, companyId: string, code: string, profiles: RequestedItem[]) {
    const coupon = await tx.posCoupon.findUnique({ where: { companyId_code: { companyId, code } } });
    const subtotalCents = profiles.reduce((total, item) => total + item.priceCents, 0);
    if (!coupon?.active || !coupon.publicBooking || (coupon.expiresAt && coupon.expiresAt <= new Date()) || subtotalCents < coupon.minSubtotalCents)
      throw new ConflictException('Cupom indisponível para este agendamento.');
    await assertCouponUses(tx, companyId, coupon);
    const discountCents = couponDiscount(coupon, subtotalCents);
    if (!discountCents) throw new ConflictException('Cupom indisponível para este agendamento.');
    return { couponId: coupon.id, subtotalCents, discountCents, totalCents: subtotalCents - discountCents };
  }

  async quoteCoupon(slug: string, input: unknown) {
    const body = object(input, ['couponCode', 'items', 'unitSlug']);
    const code = couponCode(body.couponCode);
    const company = await this.publicCompany(slug);
    const unitId = await this.resolvePublicUnit(company.id, body.unitSlug);
    const items = this.parseScheduledItems(body.items);
    return this.prisma.$transaction(async tx => {
      if (unitId) await assertNewUnitOperation(tx, { companyId: company.id, unitId }, this.entitlements);
      const profiles = await this.prepareScheduledItems(tx, company, unitId, items, true);
      const { couponId: _id, ...quote } = await this.calculateBookingCoupon(tx, company.id, code, profiles);
      return quote;
    }, { isolationLevel: 'RepeatableRead' });
  }

  private async prepareScheduledItems(
    tx: Prisma.TransactionClient,
    company: { id: string; timezone: string },
    unitId: string | null,
    requested: Array<{ serviceId: string; professionalId: string; startsAt: Date }>,
    publicOnly: boolean,
  ) {
    const profiles: RequestedItem[] = [];
    for (const item of requested) {
      const service = await tx.service.findFirst({ where: { id: item.serviceId, companyId: company.id,...catalogScope(unitId), active: true, ...(publicOnly ? { public: true } : {}), professionalLinks: { some: { professionalId: item.professionalId, professional: { active: true,...professionalUnitScope(unitId) } } } }, select: { id: true, name: true, durationMinutes: true, priceCents: true } });
      if (!service) throw new BadRequestException('Um dos serviços ou profissionais não está disponível.');
      if (item.startsAt <= new Date()) throw new ConflictException('Escolha um horário futuro.');
      const end = new Date(item.startsAt.getTime() + service.durationMinutes * 60_000);
      assertAvailability(item.startsAt, service.durationMinutes, company.timezone, await tx.professionalAvailability.findMany({ where: { companyId: company.id,unitId, professionalId: item.professionalId, active: true }, select: { weekday: true, startMinute: true, endMinute: true } }));
      await assertNoScheduleBlock(tx, company.id, unitId, { ...item, endsAt: end });
      profiles.push({ ...item, endsAt: end, serviceName: service.name, durationMinutes: service.durationMinutes, priceCents: service.priceCents });
    }
    assertItemsDoNotOverlap(profiles);
    return profiles;
  }

  private async assertBookingConflicts(
    tx: Prisma.TransactionClient,
    companyId: string,
    unitId: string | null,
    customerId: string,
    profiles: RequestedItem[],
  ) {
    const canonicalId = await canonicalBookingCustomer(tx, companyId, customerId);
    const lockKeys = [
      ...new Set(profiles.map((item) => `${companyId}:professional:${item.professionalId}`)),
      `${companyId}:customer:${canonicalId}`,
    ].sort();
    for (const lockKey of lockKeys) await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
    for (const item of profiles) {
      await assertResources(tx,companyId,item,[],unitId);
      await assertBookingIntervalFree(tx, companyId, canonicalId, item);
    }
  }

  async requestInternal(actor: Operator, input: unknown): Promise<PublicBookingRequest> {
    const body = object(input, ['idempotencyKey', 'customerId', 'serviceId', 'professionalId', 'startsLocal', 'customerAgreed','renewAtCounter']);
    const idempotencyKey = uuid(body.idempotencyKey);
    const customerId = uuid(body.customerId);
    const serviceId = uuid(body.serviceId);
    const professionalId = uuid(body.professionalId);
    const startsLocal = string(body.startsLocal, 'início', 16);
    if (body.customerAgreed !== true) throw new BadRequestException('Confirme que o cliente concordou com o agendamento e foi informado sobre os termos e a privacidade.');
    const { companyId, unitId = null } = actor;
    const requestHash = createHash('sha256').update(JSON.stringify({
      source: 'STAFF', ...(body.renewAtCounter===true?{renewAtCounter:true}:{}),companyId, unitId, actorId: actor.userId, customerId, serviceId, professionalId, startsLocal,
    })).digest('hex');

    return withBillingConflictRetry(() => this.prisma.$transaction(async tx => {
      await resourceLock(tx, companyId);
      const member = await tx.membership.findFirst({
        where: {
          id: actor.membershipId, userId: actor.userId, companyId, role: actor.role as never,
          isActive: true, user: { isActive: true }, company: { isActive: true, administrativeStatus: 'ACTIVE' },
        },
      });
      if (!member || !['OWNER', 'ADMIN', 'RECEPTIONIST'].includes(member.role)) throw new ForbiddenException();
      await assertUnitAccess(tx, actor, member);
      await this.entitlements.current(companyId, tx);
      const existing = await tx.bookingRequest.findUnique({
        where: { companyId_idempotencyKey: { companyId, idempotencyKey } },
        select: { ...publicRequestSelect, unitId: true, requestHash: true },
      });
      if (existing) {
        if (existing.unitId !== unitId || existing.requestHash !== requestHash)
          throw new ConflictException('Chave de solicitação já utilizada com dados diferentes.');
        const { unitId: _unit, requestHash: _hash, ...booking } = existing;
        return booking;
      }

      await assertNewUnitOperation(tx, actor, this.entitlements);
      const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { id: true, timezone: true } });
      const customer = await tx.customerProfile.findFirst({ where: { id: customerId, companyId }, select: { id: true, userId: true } });
      if (!customer) throw new NotFoundException('Cliente não encontrado.');
      const startsAt = companyLocalInstant(startsLocal, company.timezone);
      const profiles = await this.prepareScheduledItems(tx, company, unitId, [{ serviceId, professionalId, startsAt }], false);
      const item = profiles[0];
      const renewalSubscriptionIds=await requireClubRenewal(tx,companyId,customerId,body.renewAtCounter);const renewalRequired=renewalSubscriptionIds.length>0;
      if (!renewalRequired&&customer.userId) {
        const benefit = await clientBenefits(tx, companyId, customerId, startsAt);
        item.subscriptionDiscountCents = proportionFloor(item.priceCents, benefit.discountBps, 10000);
        item.clientSubscriptionId = benefit.discountSubscriptionId;
        item.priceCents -= item.subscriptionDiscountCents;
      }
      await this.assertBookingConflicts(tx, companyId, unitId, customerId, profiles);
      const now = new Date();
      const booking = await tx.bookingRequest.create({
        data: {
          companyId, unitId, customerId, renewalRequired,renewalSubscriptionIds,idempotencyKey, requestHash, status: 'CONFIRMED',
          holdExpiresAt: now, termsAcceptedAt: now, termsVersion: '2026-10-28', privacyVersion: '2026-10-28',
          items: { create: item },
        },
        select: publicRequestSelect,
      });
      await reserveResources(tx, companyId, booking.id);
      await administrativeAudit(tx, actor.userId, 'BOOKING_REQUEST', booking.id, 'BOOKING_STAFF_CONFIRMED', {
        unitId, customerAgreementReportedByStaff: true,
      }, companyId);
      await tx.$queryRaw`SELECT pg_notify('kalend_booking_events', ${JSON.stringify({ companyId, professionalIds: [professionalId] })})::text`;
      await queueCustomerEvent(tx, companyId, customerId, 'OP_BOOKING_CONFIRMED', booking.id, {
        __bookingId: booking.id, servico: item.serviceName,
      });
      return booking;
    }, { isolationLevel: 'Serializable', maxWait: 5000, timeout: 10000 }));
  }

  async listRequests(companyId: string, role: string, membershipId: string, unitId:string|null=null) {
    const requests = await this.prisma.bookingRequest.findMany({ where: { companyId, unitId, ...(role === 'PROFESSIONAL' ? { items: { some: { professional: { membershipId } } } } : {}) }, select: { ...requestSelect, items: { ...requestSelect.items, ...(role === 'PROFESSIONAL' ? { where: { professional: { membershipId } } } : {}) } }, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], take: 100 });
    const { timezone } = await this.prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { timezone: true } });
    if (role !== 'PROFESSIONAL') return requests.map(request => ({ ...request, timezone }));
    const policy = requests.some(request => request.aiRequested) ? await this.prisma.aiAssistantSettings.findUnique({
      where: { companyId }, select: { professionalApproval: true },
    }) : null;
    const eligible = policy?.professionalApproval ? new Set((await this.prisma.bookingRequest.findMany({
      where: { companyId, unitId, id: { in: requests.map(request => request.id) }, aiRequested: true,
        items: { every: { professional: { membershipId, active: true } } } },
      select: { id: true },
    })).map(row => row.id)) : new Set<string>();
    return requests.map(({ customer, ...request }) => ({
      ...request, timezone, customer: { name: customer.name }, canDecideAi: eligible.has(request.id),
    }));
  }

  async decide(companyId: string, requestId: string, decision: 'CONFIRMED' | 'REJECTED', unitId:string|null=null, actor?: Operator) {
    return withBillingConflictRetry(() => this.prisma.$transaction(async (tx) => {
      await resourceLock(tx,companyId);
      const request = await tx.bookingRequest.findFirst({ where: { id: requestId, companyId,unitId }, include: { items: true, coupon: { select: { id: true, code: true, maxUses: true } } } });
      if (!request) throw new NotFoundException('Solicitação não encontrada.');
      if (actor?.role === 'PROFESSIONAL') {
        const policy = await tx.aiAssistantSettings.findUnique({ where: { companyId }, select: { professionalApproval: true } });
        const professional = await tx.professionalProfile.findFirst({
          where: { companyId, membershipId: actor.membershipId, active: true, ...professionalUnitScope(unitId),
            membership: { userId: actor.userId, isActive: true, user: { isActive: true }, role: 'PROFESSIONAL' } },
          select: { id: true },
        });
        if (!policy?.professionalApproval || !request.aiRequested || !professional ||
          !request.items.length || request.items.some(item => item.professionalId !== professional.id))
          throw new ForbiddenException('Decisão não autorizada para esta profissional.');
      }
      if (request.status !== 'REQUESTED') throw new ConflictException('A solicitação já foi processada.');
      if (decision === 'CONFIRMED') {
        if (request.coupon) {
          await lockCoupon(tx, companyId, request.coupon.code);
          if (request.holdExpiresAt <= new Date())
            throw new ConflictException('A reserva do cupom expirou. Solicite um novo agendamento.');
          await assertCouponUses(tx, companyId, request.coupon, { bookingId: request.id });
        }
        const canonicalId = await canonicalBookingCustomer(tx, companyId, request.customerId);
        const lockKeys = [
          ...new Set(request.items.map((item) => `${companyId}:professional:${item.professionalId}`)),
          `${companyId}:customer:${canonicalId}`,
        ].sort();
        for (const lockKey of lockKeys) await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
        for (const item of request.items) {
          await assertNoScheduleBlock(tx, companyId, unitId, item);
          await assertResources(tx,companyId,item,request.items.map(i=>i.id),unitId);
          if (item.startsAt <= new Date()) throw new ConflictException('Não é possível confirmar um horário passado.');
          const professional = await tx.professionalProfile.findFirst({ where: { id: item.professionalId, companyId, active: true,...professionalUnitScope(unitId) }, select: { id: true } });
          if (!professional) throw new ConflictException('O profissional não está mais disponível.');
          const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timezone: true } });
          assertAvailability(item.startsAt, item.durationMinutes, company.timezone, await tx.professionalAvailability.findMany({ where: { companyId,unitId, professionalId: item.professionalId, active: true }, select: { weekday: true, startMinute: true, endMinute: true } }));
          await assertBookingIntervalFree(tx, companyId, canonicalId, item, request.id);
        }
      }
      if(decision==='CONFIRMED')await reserveResources(tx,companyId,requestId);
      await completeWaitlistConversion(tx,companyId,requestId,request.customerId,decision,request.items);
      const result = await tx.bookingRequest.updateMany({ where: { id: requestId, companyId, status: 'REQUESTED' }, data: { status: decision } });
      if (result.count !== 1) throw new ConflictException('A solicitação foi processada por outra pessoa.');
      if (actor && request.aiRequested) await administrativeAudit(tx, actor.userId, 'BOOKING_REQUEST', requestId,
        decision === 'CONFIRMED' ? 'AI_BOOKING_APPROVED' : 'AI_BOOKING_REJECTED', { unitId }, companyId);
      await tx.$queryRaw`SELECT pg_notify('kalend_booking_events', ${JSON.stringify({ companyId, professionalIds: [...new Set(request.items.map(item => item.professionalId))] })})::text`;
      const delivery = request.aiDelivery as { unitId: string; connectionId: string; contactKey: string; consentVersion: string } | null;
      const notice = request.aiRequested && delivery?.consentVersion === '2026-12-13.1' && delivery;
      if (notice) {
        const contact = await tx.aiWhatsAppContact.findFirst({ where: { companyId, unitId: notice.unitId, contactKey: notice.contactKey,
          unit: { active: true, archivedAt: null } }, select: { contactKey: true } });
        if (contact) {
          await tx.aiWhatsAppInbound.createMany({ data: {
            companyId, unitId: notice.unitId, connectionId: notice.connectionId, contactKey: notice.contactKey,
            bookingNoticeId: request.id, messageKey: 'booking:' + request.id, expiresAt: new Date(Date.now() + 3600000),
          }, skipDuplicates: true });
        }
      }
      await queueCustomerEvent(tx,companyId,request.customerId,decision==='CONFIRMED'?'OP_BOOKING_CONFIRMED':'OP_BOOKING_REJECTED',request.id,
        { __bookingId:request.id,servico:request.items.map(i=>i.serviceName).join(', ').slice(0,500),
          ...(notice ? { __allowedChannels: ['EMAIL','PUSH'] } : {}) });
      return tx.bookingRequest.findFirstOrThrow({ where: { id: requestId, companyId }, select: requestSelect });
    }, { isolationLevel: 'Serializable', maxWait: 5000, timeout: 10000 }));
  }

  async cancel(companyId:string,requestId:string,actorId:string,reason:string,unitId:string|null=null){return withBillingConflictRetry(()=>this.prisma.$transaction(async tx=>{
 return cancelBookingInTx(tx,companyId,requestId,actorId,reason,unitId);
 },{isolationLevel:'Serializable',timeout:10000}));}

  async agenda(companyId: string, role: string, membershipId: string, dateValue: unknown,unitId:string|null=null) {
    const company = await this.prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { timezone: true } });
    if (dateValue === undefined || dateValue === '') dateValue = new Intl.DateTimeFormat('en-CA', { timeZone: company.timezone }).format(new Date());
    if (typeof dateValue !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) throw new BadRequestException('Informe uma data válida.');
    const date = new Date(`${dateValue}T12:00:00.000Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== dateValue) throw new BadRequestException('Informe uma data válida.');
    const nextDay = new Date(date); nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const from = localMinuteToUtc(dateValue, 0, company.timezone);
    const to = localMinuteToUtc(nextDay.toISOString().slice(0, 10), 0, company.timezone);
    const items = await this.prisma.bookingRequestItem.findMany({
      where: { companyId, startsAt: { lt: to }, endsAt: { gt: from }, request: { status: 'CONFIRMED',unitId }, ...(role === 'PROFESSIONAL' ? { professional: { membershipId } } : {}) },
      select: { id: true, serviceName: true, startsAt: true, endsAt: true, durationMinutes: true, priceCents: true, professional: { select: { id: true, displayName: true } }, request: { select: { id: true, customer: { select: { name: true } } } } },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      take: 1000,
    });
    return { date: dateValue, timezone: company.timezone, items };
  }

  async listServices(companyId: string,unitId:string|null=null) {
    return this.prisma.service.findMany({ where: { companyId,...catalogScope(unitId) }, include: { professionalLinks: { select: { professionalId: true } } }, orderBy: { createdAt: 'desc' } });
  }

  async createService(companyId: string, input: unknown,unitId:string|null=null,actor?:Operator) {
    const body = object(input, ['name', 'description', 'category', 'durationMinutes', 'priceCents', 'public', 'professionalIds']);
    const durationMinutes = body.durationMinutes; const priceCents = body.priceCents;
    integer(durationMinutes, 'durationMinutes', 1, 1440); integer(priceCents, 'priceCents', 0, 100_000_000);
    if (body.public !== undefined && typeof body.public !== 'boolean') throw new BadRequestException('Campo inválido: public.');
    if (body.professionalIds !== undefined && (!Array.isArray(body.professionalIds) || body.professionalIds.length > 100)) throw new BadRequestException('Lista de profissionais inválida.');
    const ids = [...new Set(((body.professionalIds ?? []) as unknown[]).map(uuid))];
    return withBillingConflictRetry(()=>this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${companyId+':operations'},0))::text`;
      if(actor){if(actor.companyId!==companyId)throw new ForbiddenException();await assertCompanySettingsAccess(tx,companyId,actor.userId);}
      const unit=await assertNewUnitOperation(tx,{companyId,unitId},this.entitlements);
      const count = await tx.professionalProfile.count({ where: { id: { in: ids }, companyId, active: true, ...professionalUnitScope(unitId) } });
      if (count !== ids.length) throw new BadRequestException('Profissionais não disponíveis nesta empresa.');
      const service=await tx.service.create({ data: { companyId, name: string(body.name, 'name', 120), description: body.description === undefined ? null : string(body.description, 'description', 2000), category: body.category === undefined ? null : string(body.category, 'category', 100), durationMinutes: durationMinutes as number, priceCents: priceCents as number, public: body.public as boolean | undefined, professionalLinks: { create: ids.map(professionalId => ({ professionalId })) } } });
      await bindCreatedService(tx,companyId,unit,service.id);
      if(actor)await administrativeAudit(tx,actor.userId,'SERVICE',service.id,'SERVICE_CREATED',{unitId:unit.isDefault?null:unit.id},companyId);
      return service;
    },{isolationLevel:'Serializable'}));
  }

  async setupFirstService(companyId: string, input: unknown,unitId:string|null=null,actor?:Operator) {
    const body = object(input, ['service', 'professional', 'availability']);
    const serviceInput = object(body.service, ['name', 'description', 'category', 'durationMinutes', 'priceCents']);
    const professionalInput = object(body.professional, ['membershipId', 'displayName']);
    const durationMinutes = serviceInput.durationMinutes; const priceCents = serviceInput.priceCents;
    integer(durationMinutes, 'durationMinutes', 1, 1440); integer(priceCents, 'priceCents', 0, 100_000_000);
    const membershipId = uuid(professionalInput.membershipId);
    if (!Array.isArray(body.availability) || body.availability.length < 1 || body.availability.length > 70) throw new BadRequestException('Configure ao menos um horário de disponibilidade.');
    const windows = body.availability.map((value) => {
      const entry = object(value, ['weekday', 'startMinute', 'endMinute']);
      integer(entry.weekday, 'weekday', 0, 6); integer(entry.startMinute, 'startMinute', 0, 1439); integer(entry.endMinute, 'endMinute', 1, 1440);
      if ((entry.startMinute as number) >= (entry.endMinute as number)) throw new BadRequestException('Intervalo de disponibilidade inválido.');
      return { weekday: entry.weekday as number, startMinute: entry.startMinute as number, endMinute: entry.endMinute as number };
    });
    assertNoScheduleOverlap(windows);
    return withBillingConflictRetry(()=>this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${companyId+':operations'},0))::text`;
      if(actor){if(actor.companyId!==companyId)throw new ForbiddenException();await assertCompanySettingsAccess(tx,companyId,actor.userId);}
      const unit=await assertNewUnitOperation(tx,{companyId,unitId},this.entitlements),canonical=unit.isDefault?null:unit.id;
      const member = await tx.membership.findFirst({ where: { id: membershipId, companyId, isActive: true,user:{isActive:true}, role: { in: ['PROFESSIONAL', 'OWNER', 'ADMIN'] } } });
      if (!member) throw new ForbiddenException('Vínculo profissional não autorizado para esta empresa.');
      await assertUnitAccess(tx,{companyId,unitId:canonical,userId:member.userId,membershipId:member.id,role:member.role},member);
      const existing=await tx.professionalProfile.findFirst({where:{companyId,membershipId},include:{availability:{where:{unitId:canonical}}}});
      if(existing&&!existing.active)throw new ConflictException('Reative o profissional existente antes de vinculá-lo.');
      if(!existing){const current=await tx.professionalProfile.count({where:{companyId,active:true}});await this.entitlements.assertLimit(tx,companyId,'professionals',current);}
      const service = await tx.service.create({ data: { companyId, name: string(serviceInput.name, 'name', 120), description: serviceInput.description === undefined ? null : string(serviceInput.description, 'description', 2000), category: serviceInput.category === undefined ? null : string(serviceInput.category, 'category', 100), durationMinutes: durationMinutes as number, priceCents: priceCents as number } });
      const displayName=string(professionalInput.displayName,'displayName',120);
      const newWindows=windows.map(w=>({...w,unitId:canonical}));
      const professional=existing
        ? await tx.professionalProfile.update({where:{id:existing.id},data:{services:{create:{serviceId:service.id}},...(!existing.availability.length?{availability:{create:newWindows}}:{})},include:{availability:{where:{unitId:canonical}},services:true}})
        : await tx.professionalProfile.create({data:{companyId,membershipId,displayName,availability:{create:newWindows},services:{create:{serviceId:service.id}}},include:{availability:{where:{unitId:canonical}},services:true}});
      await bindCreatedService(tx,companyId,unit,service.id);
      await bindCreatedProfessional(tx,companyId,unit,professional.id,!existing);
      if(actor)await administrativeAudit(tx,actor.userId,'SERVICE',service.id,'FIRST_SERVICE_CONFIGURED',{unitId:canonical,professionalId:professional.id,reusedProfessional:!!existing},companyId);
      return { service, professional, professionalReused:!!existing, availabilityPreserved:!!existing?.availability.length };
    }, { isolationLevel: 'Serializable', maxWait: 5000, timeout: 10000 }));
  }

  async managementCatalog(actor:Operator){
    return this.prisma.$transaction(async tx=>{
      const member=await tx.membership.findFirst({where:{id:actor.membershipId,companyId:actor.companyId,userId:actor.userId,role:actor.role as never,isActive:true,user:{isActive:true},company:{isActive:true,administrativeStatus:'ACTIVE'}}});
      if(!member||!['OWNER','ADMIN'].includes(member.role))throw new ForbiddenException();
      await assertUnitAccess(tx,actor,member);await this.entitlements.current(actor.companyId,tx);
      const sharedAllowed=member.role==='OWNER'||member.unitAccessMode==='ALL',unitId=actor.unitId??null;
      const [services,professionals,members]=await Promise.all([
        sharedAllowed?tx.service.findMany({where:{companyId:actor.companyId},include:{professionalLinks:{select:{professionalId:true}}},orderBy:{createdAt:'desc'}}):Promise.resolve([]),
        tx.professionalProfile.findMany({where:{companyId:actor.companyId,...(sharedAllowed?{}:catalogScope(unitId))},select:{id:true,membershipId:true,displayName:true,active:true,availability:{where:{unitId},select:{weekday:true,startMinute:true,endMinute:true,active:true}},unitLinks:{where:{unit:unitId?{id:unitId}:{isDefault:true}},select:{unitId:true}}},orderBy:{displayName:'asc'}}),
        sharedAllowed?tx.membership.findMany({where:{companyId:actor.companyId,isActive:true,user:{isActive:true,isSuperAdmin:false},role:{in:['OWNER','ADMIN','PROFESSIONAL']}},select:{id:true,role:true,user:{select:{name:true}}},orderBy:{createdAt:'asc'}}):Promise.resolve([]),
      ]);
      return {sharedAllowed,services,professionals:professionals.map(({unitLinks,...p})=>({...p,unitPublished:unitLinks.length>0})),members};
    });
  }

  async members(companyId: string) {
    return this.prisma.membership.findMany({ where: { companyId, isActive: true, role: { in: ['OWNER', 'ADMIN', 'PROFESSIONAL'] } }, select: { id: true, role: true, user: { select: { name: true } } }, orderBy: { createdAt: 'asc' } });
  }

  async professionals(companyId: string,unitId:string|null=null) {
    return this.prisma.professionalProfile.findMany({ where: { companyId,...catalogScope(unitId) }, select: { id: true, membershipId: true, displayName: true, active: true, availability: {where:{unitId}, select: { weekday: true, startMinute: true, endMinute: true, active: true } }, services: { select: { serviceId: true } } }, orderBy: { displayName: 'asc' } });
  }

  async createProfessional(companyId: string, input: unknown,unitId:string|null=null,actor?:Operator) {
    const body = object(input, ['membershipId', 'displayName']);
    const membershipId = uuid(body.membershipId);
    return withBillingConflictRetry(() => this.prisma.$transaction(async tx => {
      const member = await tx.membership.findFirst({ where: { id: membershipId, companyId, isActive: true,user:{isActive:true}, role: { in: ['PROFESSIONAL', 'OWNER', 'ADMIN'] } } });
      if (!member) throw new ForbiddenException('Vínculo profissional não autorizado para esta empresa.');
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${companyId+':operations'},0))::text`;
      if(actor){if(actor.companyId!==companyId)throw new ForbiddenException();await assertCompanySettingsAccess(tx,companyId,actor.userId);}
      const unit=await assertNewUnitOperation(tx,{companyId,unitId},this.entitlements);
      await assertUnitAccess(tx,{companyId,unitId:unit.isDefault?null:unit.id,userId:member.userId,membershipId:member.id,role:member.role},member);
      if (await tx.professionalProfile.findFirst({ where: { companyId, membershipId } })) throw new ConflictException('Profissional já cadastrado. Vincule o cadastro existente à unidade.');
      const count = await tx.professionalProfile.count({ where: { companyId, active: true } });
      await this.entitlements.assertLimit(tx, companyId, 'professionals', count);
      const professional=await tx.professionalProfile.create({ data: { companyId, membershipId, displayName: string(body.displayName, 'displayName', 120) } });
      await bindCreatedProfessional(tx,companyId,unit,professional.id,true);
      if(actor)await administrativeAudit(tx,actor.userId,'PROFESSIONAL_PROFILE',professional.id,'PROFESSIONAL_CREATED',{unitId:unit.isDefault?null:unit.id},companyId);
      return professional;
    }, { isolationLevel: 'Serializable' }));
  }

  async updateService(companyId: string, id: string, input: unknown,actor?:Operator) {
    const body = object(input, ['name', 'description', 'category', 'durationMinutes', 'priceCents', 'active', 'public', 'professionalIds']);
    const data: Prisma.ServiceUpdateManyMutationInput = {};
    if (body.name !== undefined) data.name = string(body.name, 'name', 120);
    for (const key of ['description', 'category'] as const) if (body[key] !== undefined) data[key] = body[key] === null ? null : string(body[key], key, key === 'description' ? 2000 : 100);
    for (const key of ['active', 'public'] as const) if (body[key] !== undefined) { if (typeof body[key] !== 'boolean') throw new BadRequestException('Status inválido.'); data[key] = body[key]; }
    if (body.durationMinutes !== undefined) { integer(body.durationMinutes, 'durationMinutes', 1, 1440); data.durationMinutes = body.durationMinutes as number; }
    if (body.priceCents !== undefined) { integer(body.priceCents, 'priceCents', 0, 100_000_000); data.priceCents = body.priceCents as number; }
    if (!Object.keys(data).length) throw new BadRequestException('Informe uma alteração.');
    if (body.professionalIds !== undefined && (!Array.isArray(body.professionalIds) || body.professionalIds.length > 100)) throw new BadRequestException('Lista de profissionais inválida.');
    const ids = body.professionalIds === undefined ? undefined : [...new Set((body.professionalIds as unknown[]).map(uuid))];
    return withBillingConflictRetry(()=>this.prisma.$transaction(async tx => {
      await this.catalogActor(tx,companyId,actor,true);
      if (ids && await tx.professionalProfile.count({ where: { companyId, id: { in: ids }, OR:[{active:true,membership:{isActive:true,role:{in:['OWNER','ADMIN','PROFESSIONAL']}}},{services:{some:{serviceId:id}}}] } }) !== ids.length) throw new BadRequestException('Profissionais não disponíveis nesta empresa.');
      const result = await tx.service.updateMany({ where: { id, companyId }, data });
      if (!result.count) throw new NotFoundException('Serviço não encontrado.');
      if (ids) {
        await tx.serviceProfessional.deleteMany({ where: { companyId, serviceId: id } });
        if (ids.length) await tx.serviceProfessional.createMany({ data: ids.map(professionalId => ({ companyId, serviceId: id, professionalId })) });
      }
      if(actor)await administrativeAudit(tx,actor.userId,'SERVICE',id,'SERVICE_UPDATED',{fields:Object.keys(data),professionalSelectionChanged:ids!==undefined},companyId);
      return tx.service.findFirstOrThrow({ where: { id, companyId } });
    },{isolationLevel:'Serializable'}));
  }

  async updateProfessional(companyId: string, id: string, input: unknown,actor?:Operator) {
    const body = object(input, ['displayName', 'active']);
    if (body.active !== undefined && typeof body.active !== 'boolean') throw new BadRequestException('Status inválido.');
    const displayName = body.displayName === undefined ? undefined : string(body.displayName, 'displayName', 120);
    if (displayName === undefined && body.active === undefined) throw new BadRequestException('Informe uma alteração.');
    return withBillingConflictRetry(() => this.prisma.$transaction(async tx => {
      await this.catalogActor(tx,companyId,actor,true);
      const current = await tx.professionalProfile.findFirst({ where: { id, companyId }, include: { membership: true } });
      if (!current) throw new NotFoundException('Profissional não encontrado.');
      if (body.active === true) {
        if (!current.membership.isActive || !['OWNER', 'ADMIN', 'PROFESSIONAL'].includes(current.membership.role)) throw new ForbiddenException('Vínculo profissional inativo.');
        if (!current.active) await this.entitlements.assertLimit(tx, companyId, 'professionals', await tx.professionalProfile.count({ where: { companyId, active: true } }));
      }
      if(actor)await administrativeAudit(tx,actor.userId,'PROFESSIONAL_PROFILE',id,'PROFESSIONAL_UPDATED',{nameChanged:displayName!==undefined,activeChanged:body.active!==undefined},companyId);
      return tx.professionalProfile.update({ where: { id }, data: { displayName, active: body.active as boolean | undefined } });
    }, { isolationLevel: 'Serializable' }));
  }

  async setAvailability(companyId: string, professionalId: string, input: unknown,unitId:string|null=null,actor?:Operator) {
    const body = object(input, ['windows']);
    if (!Array.isArray(body.windows) || body.windows.length > 70) throw new BadRequestException('Informe uma grade de horários válida.');
    const windows = body.windows.map((value) => {
      const entry = object(value, ['weekday', 'startMinute', 'endMinute']);
      integer(entry.weekday, 'weekday', 0, 6); integer(entry.startMinute, 'startMinute', 0, 1439); integer(entry.endMinute, 'endMinute', 1, 1440);
      if ((entry.startMinute as number) >= (entry.endMinute as number)) throw new BadRequestException('Intervalo de disponibilidade inválido.');
      return { companyId,unitId, professionalId, weekday: entry.weekday as number, startMinute: entry.startMinute as number, endMinute: entry.endMinute as number };
    });
    assertNoScheduleOverlap(windows);
    return withBillingConflictRetry(()=>this.prisma.$transaction(async (tx) => {
      await this.catalogActor(tx,companyId,actor,false);
      if(actor&&(actor.unitId??null)!==unitId)throw new ForbiddenException();
      if (!(await tx.professionalProfile.findFirst({ where: { id: professionalId, companyId,...catalogScope(unitId) } }))) throw new NotFoundException('Profissional não encontrado nesta unidade.');
      await tx.professionalAvailability.deleteMany({ where: { companyId,unitId, professionalId } });
      if (windows.length) await tx.professionalAvailability.createMany({ data: windows });
      if(actor)await administrativeAudit(tx,actor.userId,'PROFESSIONAL_PROFILE',professionalId,'PROFESSIONAL_AVAILABILITY_CHANGED',{unitId,windowsCount:windows.length},companyId);
      return tx.professionalAvailability.findMany({ where: { companyId,unitId, professionalId }, orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }] });
    },{isolationLevel:'Serializable'}));
  }

  async scheduleBlocks(actor: Operator, professionalId: string) {
    const { companyId, unitId = null } = actor;
    return this.prisma.$transaction(async tx => {
      await this.catalogActor(tx, companyId, actor, false);
      const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timezone: true } });
      const blocks = await tx.professionalScheduleBlock.findMany({
        where: { companyId, unitId, professionalId, cancelledAt: null, endsAt: { gt: new Date() } },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      });
      return { timezone: company.timezone, blocks };
    });
  }

  async createScheduleBlock(actor: Operator, professionalId: string, input: unknown) {
    const body = object(input, ['id', 'startsLocal', 'endsLocal', 'reason']);
    const id = uuid(body.id);
    const reason = string(body.reason, 'motivo', 300);
    const { companyId, unitId = null } = actor;
    return withBillingConflictRetry(() => this.prisma.$transaction(async tx => {
      await this.catalogActor(tx, companyId, actor, false);
      await resourceLock(tx, companyId);
      if (unitId) await assertNewUnitOperation(tx, { companyId, unitId }, this.entitlements);
      const professional = await tx.professionalProfile.findFirst({
        where: { id: professionalId, companyId, active: true, ...professionalUnitScope(unitId) },
        select: { id: true },
      });
      if (!professional) throw new NotFoundException('Profissional não encontrado nesta unidade.');
      const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timezone: true } });
      const startsAt = companyLocalInstant(body.startsLocal, company.timezone);
      const endsAt = companyLocalInstant(body.endsLocal, company.timezone);
      const old = await tx.professionalScheduleBlock.findFirst({ where: { id, companyId, unitId, professionalId } });
      if (old) {
        if (old.reason !== reason || +old.startsAt !== +startsAt || +old.endsAt !== +endsAt)
          throw new ConflictException('Identificador já utilizado em outro bloqueio.');
        return old;
      }
      if (startsAt <= new Date() || endsAt <= startsAt || +endsAt - +startsAt > 366 * 86400000)
        throw new BadRequestException('Informe um período futuro de até 366 dias.');
      if (await tx.bookingRequestItem.findFirst({
        where: {
          companyId, professionalId, startsAt: { lt: endsAt }, endsAt: { gt: startsAt },
          request: {
            companyId, unitId,
            OR: [{ status: 'CONFIRMED' }, { status: 'REQUESTED', holdExpiresAt: { gt: new Date() } }],
          },
        },
        select: { id: true },
      })) throw new ConflictException('Resolva os agendamentos deste período antes de bloquear a agenda.');
      if (await tx.professionalScheduleBlock.count({
        where: { companyId, unitId, professionalId, cancelledAt: null, endsAt: { gt: new Date() } },
      }) >= 100) throw new ConflictException('Limite de 100 bloqueios ativos por profissional nesta unidade.');
      const block = await tx.professionalScheduleBlock.create({
        data: { id, companyId, unitId, professionalId, startsAt, endsAt, reason },
      });
      await administrativeAudit(tx, actor.userId, 'PROFESSIONAL_PROFILE', professionalId, 'PROFESSIONAL_SCHEDULE_BLOCK_CREATED', { blockId: id, unitId }, companyId);
      return block;
    }, { isolationLevel: 'Serializable' }));
  }

  async cancelScheduleBlock(actor: Operator, professionalId: string, id: string) {
    const { companyId, unitId = null } = actor;
    return withBillingConflictRetry(() => this.prisma.$transaction(async tx => {
      await this.catalogActor(tx, companyId, actor, false);
      await resourceLock(tx, companyId);
      const block = await tx.professionalScheduleBlock.findFirst({ where: { id, companyId, unitId, professionalId } });
      if (!block) throw new NotFoundException('Bloqueio de agenda não encontrado.');
      if (!block.cancelledAt) {
        await tx.professionalScheduleBlock.update({ where: { id }, data: { cancelledAt: new Date() } });
        await administrativeAudit(tx, actor.userId, 'PROFESSIONAL_PROFILE', professionalId, 'PROFESSIONAL_SCHEDULE_BLOCK_CANCELLED', { blockId: id, unitId }, companyId);
      }
      return { id, cancelled: true };
    }, { isolationLevel: 'Serializable' }));
  }

  async linkProfessionalServices(companyId: string, serviceId: string, input: unknown,actor?:Operator) {
    const body = object(input, ['professionalIds']);
    if (!Array.isArray(body.professionalIds) || body.professionalIds.length > 100) throw new BadRequestException('Lista de profissionais inválida.');
    const ids = [...new Set(body.professionalIds.map(uuid))];
    return withBillingConflictRetry(()=>this.prisma.$transaction(async (tx) => {
      await this.catalogActor(tx,companyId,actor,true);
      if (!(await tx.service.findFirst({ where: { id: serviceId, companyId } }))) throw new NotFoundException('Serviço não encontrado.');
      const profiles = await tx.professionalProfile.findMany({ where: { companyId, id: { in: ids }, OR:[{active:true,membership:{isActive:true,role:{in:['OWNER','ADMIN','PROFESSIONAL']}}},{services:{some:{serviceId}}}] }, select: { id: true } });
      if (profiles.length !== ids.length) throw new BadRequestException('Um ou mais profissionais não pertencem à empresa.');
      const before=actor?await tx.serviceProfessional.findMany({where:{companyId,serviceId},select:{professionalId:true}}):[];
      await tx.serviceProfessional.deleteMany({ where: { companyId, serviceId } });
      if (ids.length) await tx.serviceProfessional.createMany({ data: ids.map((professionalId) => ({ companyId, serviceId, professionalId })) });
      if(actor)await administrativeAudit(tx,actor.userId,'SERVICE',serviceId,'PROFESSIONAL_SERVICE_LINKS_CHANGED',{before:before.map(p=>p.professionalId),after:ids},companyId);
      return tx.service.findFirstOrThrow({ where: { id: serviceId, companyId }, include: { professionalLinks: { include: { professional: true } } } });
    },{isolationLevel:'Serializable'}));
  }
}

export function normalizePhone(value: string) {
  const digits = value.replace(/\D/g, '');
  const international = value.trim().startsWith('+') ? digits : digits.length >= 10 && digits.length <= 11 ? `55${digits}` : digits;
  if (!/^\d{10,15}$/.test(international)) throw new BadRequestException('Informe um telefone com DDI.');
  return `+${international}`;
}

function isUniqueConflict(error: unknown): error is { code: string } {
  return !!error && typeof error === 'object' && 'code' in error && (error as { code: string }).code === 'P2002';
}

function isSerializationConflict(error: unknown): error is { code: string } {
  return retryableBillingConflict(error);
}
