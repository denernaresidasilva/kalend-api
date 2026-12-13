import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { AiWhatsAppInbound, Prisma } from '@prisma/client';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { SecretVault } from '../billing/secret-vault.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { record } from '../communication/evolution-client.js';
import { normalizeBrazilianPhone } from '../communication/recipient.js';
import {
  qaRuntimeEnvironment,
  quarantinedQaCompanyIds,
  requireQaCommunicationAllowlist,
} from '../communication/qa-policy.js';

const MESSAGE_MAX_AGE_MS = 10 * 60 * 1000;
const LEASE_MS = 90 * 1000;
type Terminal = 'REPLIED' | 'SUPPRESSED' | 'FAILED' | 'UNCERTAIN' | 'EXPIRED';

export function assistantWhatsAppQa(
  companyId?: string,
  phone?: string,
  env = process.env,
) {
  if (
    env.KALEND_AI_WHATSAPP_QA_ENABLED !== 'true' ||
    qaRuntimeEnvironment(env) !== 'DEV'
  )
    return false;
  try {
    const scope = requireQaCommunicationAllowlist(env);
    const companies = quarantinedQaCompanyIds(env);
    return (
      scope.phones.length > 0 &&
      companies.length > 0 &&
      (!companyId || companies.includes(companyId)) &&
      (!phone || scope.phones.includes(phone))
    );
  } catch {
    return false;
  }
}

export function evolutionInboundText(body: unknown, now: Date) {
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
  const text =
    data.messageType === 'conversation'
      ? message.conversation
      : data.messageType === 'extendedTextMessage'
        ? record(message.extendedTextMessage).text
        : undefined;
  if (typeof text !== 'string' || !text.trim() || text.length > 2000)
    return null;
  return { messageId: key.id, phone, text: text.trim() };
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
    const inbound = evolutionInboundText(body, now);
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
      const unit = await tx.businessUnit.findFirst({
        where: {
          companyId,
          active: true,
          isDefault: true,
          activatedAt: { not: null },
          archivedAt: null,
          company: { isActive: true, administrativeStatus: 'ACTIVE' },
        },
        select: { id: true },
      });
      const settings = await tx.aiAssistantSettings.findUnique({
        where: { companyId },
        select: { enabled: true },
      });
      if (!unit || !settings?.enabled) return;
      try {
        await this.entitlements.assertFeature(companyId, 'ai_assistant', tx);
      } catch (error) {
        if (error instanceof ForbiddenException) return;
        throw error;
      }
      const id = randomUUID();
      const scope = `ai-inbox:${companyId}:${unit.id}:${id}`;
      const payloadEncrypted = this.vault.encrypt(
        JSON.stringify({ phone: inbound.phone, text: inbound.text }),
        scope,
      );
      await tx.aiWhatsAppInbound.createMany({
        data: {
          id,
          companyId,
          unitId: unit.id,
          connectionId,
          messageKey: createHash('sha256')
            .update(inbound.messageId)
            .digest('hex'),
          contactKey: createHmac('sha256', process.env.GATEWAY_ENCRYPTION_KEY!)
            .update(`${companyId}:${unit.id}:${inbound.phone}`)
            .digest('hex'),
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
    if (typeof payload.phone !== 'string' || typeof payload.text !== 'string')
      throw new Error('AI_INBOX_PAYLOAD');
    return { phone: payload.phone, text: payload.text };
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
          isDefault: true,
          archivedAt: null,
          activatedAt: { not: null },
          company: { isActive: true, administrativeStatus: 'ACTIVE' },
        },
      },
      select: { id: true },
    });
    return !!valid;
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
