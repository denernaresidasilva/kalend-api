import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { EvolutionService } from '../communication/evolution.js';
import { EvolutionFailure } from '../communication/evolution-client.js';
import { WhatsAppTranscription } from './whatsapp-transcription.js';
import { AssistantService } from './assistant.service.js';
import { assistantWhatsAppQa, WhatsAppInbox } from './whatsapp-inbox.js';

@Injectable()
export class WhatsAppWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('AI_WHATSAPP');
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;

  constructor(
    @Inject(WhatsAppInbox) private readonly inbox: WhatsAppInbox,
    @Inject(AssistantService) private readonly assistant: AssistantService,
    @Inject(EvolutionService) private readonly evolution: EvolutionService,
    @Inject(WhatsAppTranscription)
    private readonly transcription?: WhatsAppTranscription,
  ) {}

  onModuleInit() {
    if (!assistantWhatsAppQa()) return;
    this.timer = setInterval(() => {
      this.running ??= this.processNext()
        .catch(() => {
          this.logger.warn('AI_WHATSAPP_QUEUE_UNAVAILABLE');
        })
        .finally(() => {
          this.running = undefined;
        });
    }, 1000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  async processNext() {
    const job = await this.inbox.claim(new Date());
    if (!job) return;
    let status: Parameters<WhatsAppInbox['finish']>[1] = 'SUPPRESSED';
    try {
      if (job.bookingNoticeId) {
        const notice = await this.inbox.bookingNotice(job);
        if (!notice || !assistantWhatsAppQa(job.companyId, notice.phone))
          return;
        await this.evolution.sendAssistantReply(
          job.companyId,
          job.connectionId,
          notice.phone,
          notice.text,
          async (send) => {
            if (!(await this.inbox.canNotifyBooking(job, notice.phone)))
              throw new EvolutionFailure('AI_REPLY_SUPPRESSED');
            return send();
          },
        );
        status = 'REPLIED';
        return;
      }
      const inbound = this.inbox.read(job);
      const { phone } = inbound;
      if (
        !assistantWhatsAppQa(job.companyId, phone) ||
        !(await this.inbox.canSend(job))
      )
        return;
      const text =
        inbound.kind === 'TEXT'
          ? inbound.text
          : await this.transcription?.run(job, phone, inbound.audioId);
      if (!text) return;
      const reply = /^CONFIRMO\b/iu.test(text)
        ? inbound.kind === 'AUDIO'
          ? 'Para registrar a solicitação, confirme por texto usando o código e o seu nome.'
          : await this.inbox.confirmBooking(job, () =>
              this.assistant.confirmWhatsApp(job, phone, text),
            )
        : await this.assistant.interpretWhatsApp(job, text);
      await this.evolution.sendAssistantReply(
        job.companyId,
        job.connectionId,
        phone,
        reply,
        (send) =>
          this.inbox.dispatch(
            job,
            (tx) => this.assistant.assertWhatsAppActive(job, tx),
            send,
          ),
      );
      status = 'REPLIED';
    } catch (error) {
      if (error instanceof EvolutionFailure && error.uncertain)
        status = 'UNCERTAIN';
      else if (
        error instanceof EvolutionFailure &&
        error.code === 'AI_REPLY_SUPPRESSED'
      )
        status = 'SUPPRESSED';
      else if (!(error instanceof HttpException) || error.getStatus() >= 500)
        status = 'FAILED';
    } finally {
      await this.inbox.finish(job, status);
    }
  }
}
