import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { object, string } from '../common/validation.js';
import { normalizeBrazilianPhone } from '../communication/recipient.js';
import {
  OperationsService,
  type Operator,
} from '../operations/operations.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertNewUnitOperation } from '../units/unit-domain.js';
import { SecretVault } from '../billing/secret-vault.js';
import {
  assistantPolicyLock,
  contactKey,
  contactScope,
  routedUnit,
} from './whatsapp-policy.js';

@Injectable()
export class WhatsAppControls {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(OperationsService) private readonly ops: OperationsService,
    @Inject(EntitlementsService) private readonly rights: EntitlementsService,
    @Inject(SecretVault) private readonly vault: SecretVault,
  ) {}

  async list(actor: Operator, query: string) {
    await this.ops.assertRead(actor, ['OWNER', 'ADMIN']);
    await this.rights.assertFeature(actor.companyId, 'ai_assistant');
    const unit = await assertNewUnitOperation(this.db, actor, this.rights);
    const route = await routedUnit(this.db, actor.companyId);
    const settings = await this.db.aiAssistantSettings.findUnique({
      where: { companyId: actor.companyId },
      select: { professionalApproval: true },
    });
    const phone = query ? this.phone(query) : undefined;
    const contacts = await this.db.aiWhatsAppContact.findMany({
      where: {
        companyId: actor.companyId,
        unitId: unit.id,
        ...(phone
          ? { contactKey: contactKey(actor.companyId, unit.id, phone) }
          : {}),
      },
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });
    return {
      routed: route?.id === unit.id,
      professionalApproval: settings?.professionalApproval ?? false,
      routedUnit: route?.slug ?? null,
      contacts: contacts.map((row) => ({
        id: row.contactKey,
        excluded: row.excluded,
        human: row.human,
        assigneeId: row.assigneeId,
        phone: this.vault.decrypt(
          row.phoneEncrypted,
          contactScope(actor.companyId, unit.id, row.contactKey),
        ),
      })),
    };
  }

  async setProfessionalApproval(actor: Operator, input: unknown) {
    const enabled = object(input, ['enabled']).enabled;
    if (typeof enabled !== 'boolean')
      throw new BadRequestException('Permissão inválida.');
    return this.ops.change(actor, ['OWNER'], async (tx) => {
      await this.rights.assertFeature(actor.companyId, 'ai_assistant', tx);
      const changed = await tx.aiAssistantSettings.updateMany({
        where: { companyId: actor.companyId },
        data: { professionalApproval: enabled },
      });
      if (!changed.count)
        throw new BadRequestException('Configure a Secretária IA primeiro.');
      await tx.posAudit.create({
        data: {
          companyId: actor.companyId,
          actorId: actor.userId,
          action: 'AI_PROFESSIONAL_APPROVAL_POLICY',
          detail: { enabled },
        },
      });
      return { professionalApproval: enabled };
    });
  }

  async assignRoute(actor: Operator) {
    return this.ops.change(actor, ['OWNER'], async (tx) => {
      await assistantPolicyLock(tx, actor.companyId);
      await this.rights.assertFeature(actor.companyId, 'ai_assistant', tx);
      const unit = await assertNewUnitOperation(tx, actor, this.rights);
      await tx.aiWhatsAppRoute.upsert({
        where: { companyId: actor.companyId },
        create: { companyId: actor.companyId, unitId: unit.id },
        update: { unitId: unit.id },
      });
      await tx.posAudit.create({
        data: {
          companyId: actor.companyId,
          actorId: actor.userId,
          action: 'AI_WHATSAPP_ROUTE_CHANGED',
          detail: { unitId: unit.id },
        },
      });
      return { routed: true };
    });
  }

  private phone(raw: unknown) {
    const value = string(raw, 'phone', 40);
    const phone =
      /^[+\d().\s-]+$/.test(value) && normalizeBrazilianPhone(value);
    if (!phone) throw new BadRequestException('Telefone inválido.');
    return phone;
  }

  async updateContact(actor: Operator, input: unknown) {
    const data = object(input, ['phone', 'action']);
    const phone = this.phone(data.phone);
    const action = String(data.action);
    if (!['EXCLUDE', 'ALLOW', 'TAKE_OVER', 'RESUME'].includes(action))
      throw new BadRequestException('Ação inválida.');
    return this.ops.change(actor, ['OWNER', 'ADMIN'], async (tx) => {
      await assistantPolicyLock(tx, actor.companyId);
      await this.rights.assertFeature(actor.companyId, 'ai_assistant', tx);
      const unit = await assertNewUnitOperation(tx, actor, this.rights);
      const key = contactKey(actor.companyId, unit.id, phone);
      const where = { unitId_contactKey: { unitId: unit.id, contactKey: key } };
      const update =
        action === 'EXCLUDE'
          ? { excluded: true }
          : action === 'ALLOW'
            ? { excluded: false }
            : {
                human: action === 'TAKE_OVER',
                assigneeId: action === 'TAKE_OVER' ? actor.userId : null,
              };
      if (action === 'RESUME' || action === 'ALLOW') {
        await tx.aiWhatsAppContact.updateMany({
          where: {
            unitId: unit.id,
            companyId: actor.companyId,
            contactKey: key,
          },
          data: update,
        });
      } else {
        await tx.aiWhatsAppContact.upsert({
          where,
          update,
          create: {
            ...update,
            companyId: actor.companyId,
            unitId: unit.id,
            contactKey: key,
            phoneEncrypted: this.vault.encrypt(
              phone,
              contactScope(actor.companyId, unit.id, key),
            ),
          },
        });
      }
      await tx.posAudit.create({
        data: {
          companyId: actor.companyId,
          actorId: actor.userId,
          action: 'AI_CONTACT_' + action,
          detail: { unitId: unit.id, contactKey: key },
        },
      });
      return { ok: true };
    });
  }
}
