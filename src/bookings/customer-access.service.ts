import { resourceLock } from '../resources/resource-domain.js';
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { withBillingConflictRetry } from '../billing/transaction-conflict.js';
import type { Prisma } from '@prisma/client';
import { hasControlCharacters } from '../common/control-text.js';
import { administrativeAudit } from '../common/administrative-audit.js';
import type { Operator } from '../operations/operations.service.js';
import { assertUnitAccess } from '../units/unit-domain.js';
import { normalizePhone } from './bookings.service.js';
import { object, string, uuid } from '../common/validation.js';
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const directoryFields = { id:true, name:true, email:true, phone:true, userId:true, updatedAt:true } as const;
const invalid = () => new BadRequestException('Não foi possível ativar o acesso. Confira o convite, o e-mail e a senha.');

@Injectable()
export class CustomerAccessService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
  ) {}
  async issue(companyId: string, customerId: string, actorId: string) {
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 24 * 3600000);
    return withBillingConflictRetry(() => this.db.$transaction(async tx => {
      const customer = await tx.customerProfile.findFirst({ where: { id: customerId, companyId }, include: { mergedInto: true } });
      if (!customer) throw new NotFoundException('Cliente não encontrado.');
      if (customer.mergedInto) throw new ConflictException('Emita o convite pelo cadastro principal.');
      if (!customer.email) throw new BadRequestException('O cliente precisa informar um e-mail para ativar o acesso.');
      if (customer.userId) throw new ConflictException('O cliente já possui acesso ativado.');
      await tx.customerActivation.upsert({
        where: { customerId_companyId: { customerId, companyId } },
        create: { customerId, companyId, createdById: actorId, tokenHash: hash(token), expiresAt },
        update: { createdById: actorId, tokenHash: hash(token), expiresAt, usedAt: null, createdAt: new Date() },
      });
      return { token, expiresAt };
    }, { isolationLevel: 'Serializable' }));
  }

  async activate(input: unknown) {
    const body = object(input, ['token', 'email', 'password', 'termsAccepted']);
    if (body.termsAccepted !== true) throw new BadRequestException('Aceite os termos e a política de privacidade.');
    const token = string(body.token, 'token', 64);
    if (!/^[0-9a-f]{64}$/.test(token)) throw invalid();
    const email = string(body.email, 'email', 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof body.password !== 'string' || body.password.length < 8 || Buffer.byteLength(body.password) > 72) throw invalid();
    const tokenHash = hash(token);
    // Validate the capability before expensive bcrypt work; no account lookup by arbitrary email.
    const invitation = await this.db.customerActivation.findUnique({ where: { tokenHash }, include: { customer: { include: { mergedInto: true } } } });
    if (!invitation || invitation.usedAt || invitation.expiresAt <= new Date() || invitation.customer.userId || invitation.customer.mergedInto || invitation.customer.email !== email) throw invalid();
    const existing = await this.db.user.findUnique({ where: { email } });
    if (existing && (!existing.isActive || existing.isSuperAdmin || !await bcrypt.compare(body.password, existing.passwordHash))) throw invalid();
    const passwordHash = existing?.passwordHash ?? await bcrypt.hash(body.password, 12);
    return withBillingConflictRetry(() => this.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "CustomerActivation" WHERE "tokenHash" = ${tokenHash} FOR UPDATE`;
      const current = await tx.customerActivation.findUnique({ where: { tokenHash }, include: { customer: { include: { mergedInto: true } } } });
      if (!current || current.usedAt || current.expiresAt <= new Date() || current.customer.userId || current.customer.mergedInto || current.customer.email !== email) throw invalid();
      const company = await tx.company.findUniqueOrThrow({ where: { id: current.companyId } });
      if (!company.isActive || !['ACTIVE', 'TRIAL'].includes(company.status)) throw invalid();
      await this.entitlements.current(current.companyId, tx);
      let user = await tx.user.findUnique({ where: { email } });
      // A concurrent signup/password change never lets an invitation overwrite another identity.
      if (existing) {
        if (!user || user.id !== existing.id || user.passwordHash !== existing.passwordHash || !user.isActive || user.isSuperAdmin) throw invalid();
      } else {
        if (user) throw invalid();
        user = await tx.user.create({ data: { email, name: current.customer.name, passwordHash, isSuperAdmin: false } });
      }
      const membership = await tx.membership.findUnique({ where: { userId_companyId: { userId: user!.id, companyId: current.companyId } } });
      if (membership && !membership.isActive) throw invalid();
      if (!membership) await tx.membership.create({ data: { userId: user!.id, companyId: current.companyId, role: 'CLIENT' } });
      await tx.customerProfile.update({ where: { id: current.customerId }, data: { userId: user!.id } });
      await tx.customerActivation.update({ where: { id: current.id }, data: { usedAt: new Date() } });
      await tx.publicSignupConsent.upsert({ where: { userId_companyId: { userId: user!.id, companyId: current.companyId } }, create: { userId: user!.id, companyId: current.companyId, termsVersion: '2026-11-02', privacyVersion: '2026-11-02', source: 'CUSTOMER_ACTIVATION' }, update: {} });
      return { activated: true };
    }, { isolationLevel: 'Serializable', maxWait: 5000, timeout: 10000 }));
  }

  async customers(companyId: string) {
    return this.db.customerProfile.findMany({ where: { companyId }, select: { id: true, name: true, email: true, phone: true, userId: true }, orderBy: { createdAt: 'desc' }, take: 100 });
  }
  private async directoryMember(tx: Prisma.TransactionClient, actor: Operator) {
    const member = await tx.membership.findFirst({
      where: {
        id: actor.membershipId, companyId: actor.companyId, userId: actor.userId, role: actor.role as never,
        isActive: true, user: { isActive: true }, company: { isActive: true, administrativeStatus: 'ACTIVE' },
      },
    });
    if (!member || !['OWNER', 'ADMIN', 'RECEPTIONIST'].includes(member.role)) throw new ForbiddenException();
    await assertUnitAccess(tx, actor, member);
    await this.entitlements.current(actor.companyId, tx);
    return member.role === 'OWNER' || (member.role === 'ADMIN' && member.unitAccessMode === 'ALL');
  }

  private directoryFilter(companyId: string, search: string): Prisma.CustomerProfileWhereInput {
    const digits = search.replace(/\D/g, '');
    return {
      companyId,
      ...(search ? { OR: [
        { name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        ...(digits.length >= 4 ? [{ phone: { contains: digits } }] : []),
      ] } : {}),
    };
  }

  async directory(actor: Operator, input: unknown) {
    const body = object(input, ['search', 'cursor']);
    const search = body.search === '' || body.search === undefined ? '' : string(body.search, 'busca', 120);
    const cursor = body.cursor === undefined ? null : uuid(body.cursor);
    const { companyId } = actor;
    const filter = this.directoryFilter(companyId, search);
    return this.db.$transaction(async tx => {
      const canEdit = await this.directoryMember(tx, actor);
      if (cursor && !await tx.customerProfile.findFirst({ where: { companyId, id: cursor }, select: { id: true } }))
        throw new BadRequestException('Cursor inválido.');
      const rows = await tx.customerProfile.findMany({
        where: {
          companyId, mergedInto: null, ...(cursor ? { id: { gt: cursor } } : {}),
          ...(filter.OR ? { OR: [...filter.OR, { mergedProfiles: { some: { secondary: filter } } }] } : {}),
        },
        select: {
          ...directoryFields, _count: { select: { mergedProfiles: true } },
          mergedProfiles: { orderBy: { createdAt: 'desc' }, take: 30, select: { secondary: { select: directoryFields } } },
        },
        orderBy: { id: 'asc' }, take: 31,
      });
      return { customers: rows.slice(0, 30), nextCursor: rows.length > 30 ? rows[29].id : null, canEdit };
    }, { isolationLevel: 'RepeatableRead' });
  }

  private async mergePair(tx: Prisma.TransactionClient, companyId: string, primaryId: string, secondaryId: string) {
    if (primaryId === secondaryId) throw new BadRequestException('Selecione dois cadastros diferentes.');
    const customers = await tx.customerProfile.findMany({
      where: { companyId, id: { in: [primaryId, secondaryId] } },
      select: { ...directoryFields, mergedInto: { select: { primaryId: true } }, _count: { select: { mergedProfiles: true, requests: true, posSales: true } } },
    });
    const primary = customers.find(customer => customer.id === primaryId);
    const secondary = customers.find(customer => customer.id === secondaryId);
    if (!primary || !secondary) throw new NotFoundException('Cadastro de cliente não encontrado.');
    return { primary, secondary };
  }

  async mergeCustomers(actor: Operator, input: unknown, confirm: boolean) {
    const body = object(input, confirm ? ['primaryId', 'secondaryId', 'previewVersion'] : ['primaryId', 'secondaryId']);
    const primaryId = uuid(body.primaryId);
    const secondaryId = uuid(body.secondaryId);
    const previewVersion = confirm ? string(body.previewVersion, 'versão da prévia', 64) : null;
    const { companyId } = actor;
    return withBillingConflictRetry(() => this.db.$transaction(async tx => {
      if (confirm) await resourceLock(tx, companyId);
      if (!await this.directoryMember(tx, actor)) throw new ForbiddenException('A mesclagem exige gestão de todas as unidades.');
      if (confirm) {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${companyId + ':customer-merge'}, 0))::text`;
        await tx.$queryRaw`SELECT id FROM "CustomerActivation" WHERE "companyId" = ${companyId}::uuid AND "customerId" = ${secondaryId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "CustomerProfile" WHERE "companyId" = ${companyId}::uuid AND id IN (${primaryId}::uuid, ${secondaryId}::uuid) ORDER BY id FOR UPDATE`;
      }
      const { primary, secondary } = await this.mergePair(tx, companyId, primaryId, secondaryId);
      const invitation = await tx.customerActivation.findUnique({
        where: { customerId_companyId: { customerId: secondaryId, companyId } },
        select: { createdAt: true, usedAt: true, expiresAt: true },
      });
      if (primary.mergedInto || secondary._count.mergedProfiles > 0)
        throw new ConflictException('Use um cadastro principal para reunir cadastros avulsos.');
      if (secondary.mergedInto && secondary.mergedInto.primaryId !== primaryId)
        throw new ConflictException('O cadastro secundário já pertence a outro grupo.');
      if (secondary.userId && !secondary.mergedInto)
        throw new ConflictException('O cadastro secundário tem uma conta vinculada. Preserve a conta como cadastro principal.');
      const version = createHash('sha256').update(JSON.stringify([companyId, primaryId, secondaryId,
        primary.updatedAt, secondary.updatedAt, primary.userId, secondary.userId, primary._count, secondary._count, invitation])).digest('hex');
      if (!confirm) return { primary, secondary, previewVersion: version, alreadyMerged: !!secondary.mergedInto, hasPendingInvitation: !!invitation && !invitation.usedAt && invitation.expiresAt > new Date() };
      if (secondary.mergedInto) return { primaryId, secondaryId, merged: true };
      if (previewVersion !== version) throw new ConflictException('Os cadastros mudaram. Gere uma nova prévia.');
      const confirmedAt = new Date();
      const revokedInvitation = await tx.customerActivation.updateMany({
        where: { companyId, customerId: secondaryId, usedAt: null, expiresAt: { gt: confirmedAt } },
        data: { expiresAt: confirmedAt },
      });
      await tx.customerProfileMerge.create({ data: { companyId, primaryId, secondaryId, actorId: actor.userId } });
      await administrativeAudit(tx, actor.userId, 'CUSTOMER_PROFILE', primaryId, 'CUSTOMER_PROFILES_MERGED', {
        secondaryId, mode: 'ADMINISTRATIVE_GROUP', revokedInvitation: revokedInvitation.count > 0,
      }, companyId);
      return { primaryId, secondaryId, merged: true };
    }, { isolationLevel: confirm ? 'Serializable' : 'RepeatableRead' }));
  }

  async exportContacts(actor: Operator, input: unknown) {
    const body = object(input, ['search']);
    const search = body.search === '' || body.search === undefined ? '' : string(body.search, 'busca', 120);
    const { companyId } = actor;
    return this.db.$transaction(async tx => {
      if (!await this.directoryMember(tx, actor)) throw new ForbiddenException('A exportação exige gestão de todas as unidades.');
      const customers = await tx.customerProfile.findMany({
        where: this.directoryFilter(companyId, search),
        select: { name: true, email: true, phone: true },
        orderBy: { id: 'asc' }, take: 10_001,
      });
      if (customers.length > 10_000) throw new BadRequestException('A busca excede 10 mil contatos. Restrinja a busca para exportar todos os resultados.');
      await administrativeAudit(tx, actor.userId, 'COMPANY', companyId, 'CUSTOMER_DIRECTORY_EXPORTED', {
        count: customers.length, filtered: search.length > 0,
      }, companyId);
      return { customers };
    }, { isolationLevel: 'RepeatableRead' });
  }

  async updateContact(actor: Operator, id: string, input: unknown) {
    const body = object(input, ['name', 'email', 'phone', 'expectedUpdatedAt']);
    const name = string(body.name, 'nome', 160);
    const email = body.email === null ? null : string(body.email, 'e-mail', 254).toLowerCase();
    const phone = body.phone === null ? null : normalizePhone(string(body.phone, 'telefone', 32));
    const expectedUpdatedAt = string(body.expectedUpdatedAt, 'versão', 24);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('E-mail inválido.');
    if (hasControlCharacters(name)) throw new BadRequestException('Nome inválido.');
    const { companyId } = actor;
    return withBillingConflictRetry(() => this.db.$transaction(async tx => {
      if (!await this.directoryMember(tx, actor)) throw new ForbiddenException('A edição exige gestão de todas as unidades.');
      const customer = await tx.customerProfile.findFirst({ where: { companyId, id }, select: directoryFields });
      if (!customer) throw new NotFoundException('Cliente não encontrado.');
      if (customer.updatedAt.toISOString() !== expectedUpdatedAt)
        throw new ConflictException('O cadastro mudou. Consulte a versão atual antes de editar.');
      const emailChanged = customer.email !== email;
      const phoneChanged = customer.phone !== phone;
      if (customer.userId && emailChanged) throw new ConflictException('O e-mail de um cliente com acesso ativado depende da conta do cliente.');
      if (!emailChanged && !phoneChanged && customer.name === name) return customer;
      const contacts = [...(emailChanged && email ? [{ email }] : []), ...(phoneChanged && phone ? [{ phone }] : [])];
      if (contacts.length && await tx.customerProfile.findFirst({
        where: { companyId, id: { not: id }, OR: contacts }, select: { id: true },
      })) throw new ConflictException('Já existe outro cliente com o e-mail ou telefone informado.');
      const updated = await tx.customerProfile.update({
        where: { id_companyId: { id, companyId } },
        data: { name, email, phone, updatedAt: new Date(Math.max(Date.now(), +customer.updatedAt + 1)) },
        select: directoryFields,
      });
      if (emailChanged) await tx.customerActivation.updateMany({
        where: { companyId, customerId: id, usedAt: null, expiresAt: { gt: new Date() } },
        data: { expiresAt: new Date() },
      });
      if (emailChanged || phoneChanged) await tx.posMessageConsent.updateMany({
        where: { companyId, customerId: id },
        data: {
          ...(emailChanged ? { email: false, emailSnapshot: null } : {}),
          ...(phoneChanged ? { whatsapp: false, phoneSnapshot: null } : {}),
        },
      });
      await administrativeAudit(tx, actor.userId, 'CUSTOMER_PROFILE', id, 'CUSTOMER_CONTACT_UPDATED', {
        nameChanged: customer.name !== name, emailChanged, phoneChanged,
      }, companyId);
      return updated;
    }, { isolationLevel: 'Serializable' }));
  }

  async mine(companyId: string, userId: string) {
    const company = await this.db.company.findUniqueOrThrow({ where: { id: companyId }, select: { timezone: true } });
    const requests = await this.db.bookingRequest.findMany({ where: { companyId, customer: { userId } }, select: { id: true, status: true, createdAt: true, items: { select: { id: true, serviceName: true, priceCents: true, startsAt: true, endsAt: true, professional: { select: { displayName: true } } }, orderBy: { startsAt: 'asc' } } }, orderBy: { createdAt: 'desc' }, take: 100 });
    return { timezone: company.timezone, requests };
  }
}
