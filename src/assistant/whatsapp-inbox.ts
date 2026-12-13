import { publicWebOrigin } from '../common/public-origin.js';
import { platformBudgetLock } from './platform-budget.js';
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { AiWhatsAppInbound, Prisma } from '@prisma/client';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { SecretVault } from '../billing/secret-vault.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  assistantPolicyLock,
  contactKey,
  contactScope,
  currentAssistantSettings,
  routedUnit,
} from './whatsapp-policy.js';
import { EvolutionFailure, record } from '../communication/evolution-client.js';
import { normalizeBrazilianPhone } from '../communication/recipient.js';
import {
  isOpusMime,
  MAX_VOICE_BYTES,
  MAX_VOICE_SECONDS,
} from './voice-note.js';
import { assistantWhatsAppQa } from '../communication/qa-policy.js';
export { assistantWhatsAppQa };

const MESSAGE_MAX_AGE_MS = 10 * 60 * 1000;
const LEASE_MS = 90 * 1000;
type Terminal = 'REPLIED' | 'SUPPRESSED' | 'FAILED' | 'UNCERTAIN' | 'EXPIRED';

function sender(body: unknown, now: Date) {
  const data = record(body);
  const key = record(data.key);
  const message = record(data.message);
  const jid =
    typeof key.remoteJid === 'string' &&
    /^(\d{8,15})@s\.whatsapp\.net$/.exec(key.remoteJid);
  if (
    key.fromMe !== false ||
    (key.participant !== undefined &&
      key.participant !== null &&
      key.participant !== '') ||
    !jid ||
    typeof key.id !== 'string' ||
    !/^[A-Za-z0-9_-]{1,200}$/.test(key.id)
  )
    return null;
  const phone = normalizeBrazilianPhone('+' + jid[1]);
  const sent =
    typeof data.messageTimestamp === 'number'
      ? data.messageTimestamp * 1000
      : NaN;
  if (
    !phone ||
    !Number.isSafeInteger(sent) ||
    sent < now.getTime() - MESSAGE_MAX_AGE_MS ||
    sent > now.getTime() + 120_000
  )
    return null;
  return { phone, messageId: key.id, data, message };
}

export function evolutionInboundText(body: unknown, now: Date) {
  const source = sender(body, now);
  if (!source) return null;
  const { data, message, phone, messageId } = source;
  const text =
    data.messageType === 'conversation'
      ? message.conversation
      : data.messageType === 'extendedTextMessage'
        ? record(message.extendedTextMessage).text
        : undefined;
  if (typeof text !== 'string' || !text.trim() || text.length > 2000)
    return null;
  return { messageId, phone, text: text.trim() };
}

function evolutionInboundAudio(body: unknown, now: Date) {
  const source = sender(body, now);
  if (!source || source.data.messageType !== 'audioMessage') return null;
  const audio = record(source.message.audioMessage);
  if (
    !isOpusMime(audio.mimetype) ||
    typeof audio.seconds !== 'number' ||
    !Number.isInteger(audio.seconds) ||
    audio.seconds < 1 ||
    audio.seconds > MAX_VOICE_SECONDS
  )
    return null;
  const length = record(audio.fileLength);
  const bytes =
    typeof audio.fileLength === 'number'
      ? audio.fileLength
      : typeof audio.fileLength === 'string' &&
          /^\d{1,6}$/.test(audio.fileLength)
        ? Number(audio.fileLength)
        : length.high === 0
          ? length.low
          : undefined;
  if (
    typeof bytes !== 'number' ||
    !Number.isSafeInteger(bytes) ||
    bytes < 48 ||
    bytes > MAX_VOICE_BYTES
  )
    return null;
  return {
    messageId: source.messageId,
    phone: source.phone,
    audioId: source.messageId,
  };
}

@Injectable()
export class WhatsAppInbox {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(SecretVault) private readonly vault: SecretVault,
    @Inject(EntitlementsService)
    private readonly entitlements: EntitlementsService,
  ) {}

  async receive(
    companyId: string,
    connectionId: string,
    body: unknown,
    now: Date,
  ) {
    const inbound =
      evolutionInboundText(body, now) ||
      (process.env.KALEND_AI_WHATSAPP_AUDIO_ENABLED === 'true'
        ? evolutionInboundAudio(body, now)
        : null);
    if (!inbound || !assistantWhatsAppQa(companyId, inbound.phone)) return;
    await this.db.$transaction(async (tx) => {
      const target = await tx.evolutionConnection.findFirst({
        where: {
          id: connectionId,
          companyId,
          prepared: true,
          status: 'CONNECTED',
          environment: 'DEV',
        },
        select: { companyId: true },
      });
      if (!target) return;
      const unit = await routedUnit(tx, companyId);
      if (!unit) return;
      const settings = await currentAssistantSettings(
        tx,
        companyId,
        unit.isDefault ? null : unit.id,
      );
      if (!settings?.enabled) return;
      const key = contactKey(companyId, unit.id, inbound.phone);
      const contact = await tx.aiWhatsAppContact.findUnique({
        where: { unitId_contactKey: { unitId: unit.id, contactKey: key } },
      });
      if (contact?.excluded || contact?.human) return;
      try {
        await this.entitlements.assertFeature(companyId, 'ai_assistant', tx);
        if (!unit.isDefault)
          await this.entitlements.assertFeature(companyId, 'multi_units', tx);
      } catch (error) {
        if (error instanceof ForbiddenException) return;
        throw error;
      }
      const id = randomUUID();
      const scope = `ai-inbox:${companyId}:${unit.id}:${id}`;
      const payloadEncrypted = this.vault.encrypt(
        JSON.stringify(
          'text' in inbound
            ? { phone: inbound.phone, text: inbound.text }
            : { phone: inbound.phone, audioId: inbound.audioId },
        ),
        scope,
      );
      await tx.aiWhatsAppContact.createMany({
        data: {
          companyId,
          unitId: unit.id,
          contactKey: key,
          phoneEncrypted: this.vault.encrypt(
            inbound.phone,
            contactScope(companyId, unit.id, key),
          ),
        },
        skipDuplicates: true,
      });
      await tx.aiWhatsAppInbound.createMany({
        data: {
          id,
          companyId,
          unitId: unit.id,
          connectionId,
          messageKey: createHash('sha256')
            .update(inbound.messageId)
            .digest('hex'),
          contactKey: key,
          payloadEncrypted,
          expiresAt: new Date(now.getTime() + MESSAGE_MAX_AGE_MS),
        },
        skipDuplicates: true,
      });
    });
  }

  read(job: AiWhatsAppInbound) {
    const scope = `ai-inbox:${job.companyId}:${job.unitId}:${job.id}`;
    const payload = record(
      JSON.parse(this.vault.decrypt(job.payloadEncrypted!, scope)),
    );
    if (typeof payload.phone !== 'string') throw new Error('AI_INBOX_PAYLOAD');
    if (typeof payload.text === 'string')
      return {
        kind: 'TEXT' as const,
        phone: payload.phone,
        text: payload.text,
      };
    if (typeof payload.audioId === 'string')
      return {
        kind: 'AUDIO' as const,
        phone: payload.phone,
        audioId: payload.audioId,
      };
    throw new Error('AI_INBOX_PAYLOAD');
  }

  async claim(now: Date) {
    await this.db.$executeRaw`
      WITH expired AS (
        SELECT id FROM "AiWhatsAppInbound"
        WHERE ("status" = 'PROCESSING' AND "leaseUntil" <= ${now})
          OR ("status" = 'PENDING' AND "expiresAt" <= ${now})
        LIMIT 100 FOR UPDATE SKIP LOCKED
      )
      UPDATE "AiWhatsAppInbound" job SET "status" = CASE WHEN job."status" = 'PROCESSING' THEN 'UNCERTAIN' ELSE 'EXPIRED' END,
        "leaseUntil" = NULL, "payloadEncrypted" = NULL, "processedAt" = ${now}
      FROM expired WHERE job.id = expired.id`;
    const [job] = await this.db.$queryRaw<AiWhatsAppInbound[]>`
      WITH next AS (
        SELECT j.id FROM "AiWhatsAppInbound" j
        WHERE j."status" = 'PENDING' AND j."expiresAt" > ${now} AND NOT EXISTS (
          SELECT 1 FROM "AiWhatsAppInbound" p
          WHERE p."companyId" = j."companyId" AND p."unitId" = j."unitId" AND p."contactKey" = j."contactKey"
            AND (p."status" = 'PROCESSING' OR (p."status" = 'PENDING' AND (p."createdAt",p.id) < (j."createdAt",j.id)))
        )
        ORDER BY j."createdAt",j.id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE "AiWhatsAppInbound" j SET "status" = 'PROCESSING', "leaseUntil" = ${new Date(now.getTime() + LEASE_MS)}
      FROM next WHERE j.id = next.id RETURNING j.*`;
    return job;
  }

  async canSend(
    job: AiWhatsAppInbound,
    tx: Prisma.TransactionClient = this.db,
  ) {
    const valid = await tx.aiWhatsAppInbound.findFirst({
      where: {
        id: job.id,
        status: 'PROCESSING',
        leaseUntil: { gt: new Date() },
        expiresAt: { gt: new Date() },
        unit: {
          active: true,
          archivedAt: null,
          activatedAt: { not: null },
          company: { isActive: true, administrativeStatus: 'ACTIVE' },
        },
      },
      select: { id: true },
    });
    if (!valid) return false;
    const unit = await routedUnit(tx, job.companyId);
    const contact = await tx.aiWhatsAppContact.findUnique({
      where: {
        unitId_contactKey: { unitId: job.unitId, contactKey: job.contactKey },
      },
    });
    return (
      unit?.id === job.unitId &&
      !!contact &&
      !contact.excluded &&
      !contact.human
    );
  }

  async bookingNotice(job: AiWhatsAppInbound) {
    if (!job.bookingNoticeId) return null;
    const [request, contact] = await Promise.all([
      this.db.bookingRequest.findFirst({
        where: {
          id: job.bookingNoticeId,
          companyId: job.companyId,
          aiRequested: true,
          status: { in: ['CONFIRMED', 'REJECTED'] },
          company: { isActive: true, administrativeStatus: 'ACTIVE' },
        },
        select: {
          status: true,
          aiDelivery: true,
          company: { select: { slug: true } },
        },
      }),
      this.db.aiWhatsAppContact.findFirst({
        where: {
          companyId: job.companyId,
          unitId: job.unitId,
          contactKey: job.contactKey,
          unit: { active: true, archivedAt: null, activatedAt: { not: null } },
        },
        select: {
          phoneEncrypted: true,
          unit: { select: { slug: true, isDefault: true } },
        },
      }),
    ]);
    const delivery = record(request?.aiDelivery);
    if (
      !request ||
      !contact ||
      delivery.consentVersion !== '2026-12-13.1' ||
      delivery.unitId !== job.unitId ||
      delivery.connectionId !== job.connectionId ||
      delivery.contactKey !== job.contactKey
    )
      return null;
    const phone = this.vault.decrypt(
      contact.phoneEncrypted,
      contactScope(job.companyId, job.unitId, job.contactKey),
    );
    const url = new URL(
      '/agendar/' + encodeURIComponent(request.company.slug),
      publicWebOrigin(),
    );
    if (!contact.unit.isDefault)
      url.searchParams.set('unit', contact.unit.slug);
    const text =
      request.status === 'CONFIRMED'
        ? 'A equipe confirmou o seu agendamento.'
        : 'A equipe recusou a solicitação. Consulte outros horários disponíveis em ' +
          url.href +
          '.';
    return { phone, text };
  }

  async canNotifyBooking(job: AiWhatsAppInbound, expectedPhone: string) {
    const live = await this.db.aiWhatsAppInbound.findFirst({
      where: {
        id: job.id,
        status: 'PROCESSING',
        expiresAt: { gt: new Date() },
        leaseUntil: { gt: new Date() },
      },
      select: { id: true },
    });
    return !!live && (await this.bookingNotice(job))?.phone === expectedPhone;
  }

  async confirmBooking<T>(job: AiWhatsAppInbound, action: () => Promise<T>) {
    return this.db.$transaction(
      async (tx) => {
        await platformBudgetLock(tx, 'READ');
        await assistantPolicyLock(tx, job.companyId);
        if (!(await this.canSend(job, tx)))
          throw new EvolutionFailure('AI_REPLY_SUPPRESSED');
        return action();
      },
      { maxWait: 5000, timeout: 30000 },
    );
  }

  async dispatch<T>(
    job: AiWhatsAppInbound,
    authorize: (
      tx: Prisma.TransactionClient,
    ) => Promise<{ settings: { humanHandoff: boolean } }>,
    send: () => Promise<T>,
  ) {
    return this.db.$transaction(
      async (tx) => {
        await platformBudgetLock(tx, 'READ');
        await assistantPolicyLock(tx, job.companyId);
        if (!(await this.canSend(job, tx)))
          throw new EvolutionFailure('AI_REPLY_SUPPRESSED');
        const { settings } = await authorize(tx).catch(() => {
          throw new EvolutionFailure('AI_REPLY_SUPPRESSED');
        });
        const decision = await tx.aiToolAudit.findUnique({
          where: {
            companyId_requestKey: {
              companyId: job.companyId,
              requestKey: job.id,
            },
          },
          select: { tool: true, status: true },
        });
        const result = await send();
        if (
          settings.humanHandoff &&
          decision?.tool === 'handoff' &&
          decision.status === 'OK'
        ) {
          await tx.aiWhatsAppContact.update({
            where: {
              unitId_contactKey: {
                unitId: job.unitId,
                contactKey: job.contactKey,
              },
            },
            data: { human: true },
          });
          await tx.posAudit.create({
            data: {
              companyId: job.companyId,
              actorId: job.id,
              action: 'AI_HANDOFF_REQUESTED',
              detail: { unitId: job.unitId, conversation: job.contactKey },
            },
          });
        }
        return result;
      },
      { maxWait: 5000, timeout: 30000 },
    );
  }

  async finish(job: AiWhatsAppInbound, status: Terminal) {
    await this.db.aiWhatsAppInbound.updateMany({
      where: { id: job.id, status: 'PROCESSING' },
      data: {
        status,
        processedAt: new Date(),
        leaseUntil: null,
        payloadEncrypted: null,
      },
    });
  }
}
