import {
  ForbiddenException,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { AiWhatsAppInbound } from '@prisma/client';
import { EvolutionService } from '../communication/evolution.js';
import { record } from '../communication/evolution-client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { OPENAI_PRICING, reservePlatformBudget } from './platform-budget.js';
import { AssistantService } from './assistant.service.js';
import { OpenAiProvider } from './openai-provider.js';
import {
  boundedVoiceNote,
  isOpusMime,
  MAX_VOICE_BYTES,
  MAX_VOICE_SECONDS,
} from './voice-note.js';
import { WhatsAppInbox } from './whatsapp-inbox.js';
import { withBillingConflictRetry } from '../billing/transaction-conflict.js';

@Injectable()
export class WhatsAppTranscription {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(OpenAiProvider) private readonly provider: OpenAiProvider,
    @Inject(AssistantService) private readonly assistant: AssistantService,
    @Inject(EvolutionService) private readonly evolution: EvolutionService,
    @Inject(WhatsAppInbox) private readonly inbox: WhatsAppInbox,
    @Inject(EntitlementsService) private readonly rights: EntitlementsService,
  ) {}

  async run(job: AiWhatsAppInbound, phone: string, audioId: string) {
    await this.assistant.assertWhatsAppActive(job);
    const reserve = this.provider.transcriptionCost(MAX_VOICE_SECONDS + 1);
    const media = record(
      await this.evolution.fetchAssistantAudio(
        job.companyId,
        job.connectionId,
        phone,
        audioId,
        Math.ceil((MAX_VOICE_BYTES * 4) / 3) + 8192,
      ),
    );
    if (
      media.mediaType !== 'audioMessage' ||
      !isOpusMime(media.mimetype) ||
      typeof media.base64 !== 'string' ||
      media.base64.length > Math.ceil((MAX_VOICE_BYTES * 4) / 3) + 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(media.base64)
    )
      throw new ServiceUnavailableException('AI_AUDIO_INVALID');
    const audio = Buffer.from(media.base64, 'base64');
    boundedVoiceNote(audio);
    const audit = await withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${job.companyId + ':operations'}, 0))::text`;
          const { settings, unit } = await this.assistant.assertWhatsAppActive(
            job,
            tx,
          );
          if (!(await this.inbox.canSend(job, tx)))
            throw new ForbiddenException('AI_AUDIO_SUPPRESSED');
          const prior = await tx.aiToolAudit.findFirst({
            where: {
              companyId: job.companyId,
              actorId: job.id,
              tool: 'TRANSCRIBE',
            },
          });
          if (prior) throw new ForbiddenException('AI_AUDIO_ALREADY_PROCESSED');
          const daily = await tx.aiToolAudit.count({
            where: {
              companyId: job.companyId,
              tool: 'TRANSCRIBE',
              createdAt: { gte: new Date(Date.now() - 86400000) },
            },
          });
          if (daily >= settings.maxMessagesPerDay)
            throw new ForbiddenException('AI_AUDIO_LIMIT');
          const subscription = await this.rights.current(job.companyId, tx);
          await reservePlatformBudget(
            tx,
            { companyId: job.companyId, planId: subscription.plan.id },
            { cents: reserve, tokens: 0 },
          );
          return tx.aiToolAudit.create({
            data: {
              companyId: job.companyId,
              unitId: unit.isDefault ? null : unit.id,
              actorId: job.id,
              tool: 'TRANSCRIBE',
              status: 'RESERVED',
              provider: 'OPENAI:' + OPENAI_PRICING.transcriptionModel,
              pricingVersion: OPENAI_PRICING.version,
              reservedCents: reserve,
            },
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    );
    try {
      const result = await this.provider.transcribe(audio);
      const measured =
        result.duration === undefined
          ? null
          : this.provider.transcriptionCost(result.duration);
      if (measured !== null && measured > reserve)
        throw new ServiceUnavailableException('AI_AUDIO_COST_INVALID');
      await this.db.aiToolAudit.update({
        where: { id: audit.id },
        data: {
          status: 'OK',
          estimatedCostCents: measured,
          audioSeconds: result.duration,
          ...(measured !== null ? { reservedCents: measured } : {}),
        },
      });
      return result.text;
    } catch (error) {
      await this.db.aiToolAudit.update({
        where: { id: audit.id },
        data: { status: 'FAILED' },
      });
      throw error;
    } finally {
      audio.fill(0);
    }
  }
}
