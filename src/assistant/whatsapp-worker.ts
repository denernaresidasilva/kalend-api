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
      const { phone, text } = this.inbox.read(job);
      if (
        !assistantWhatsAppQa(job.companyId, phone) ||
        !(await this.inbox.canSend(job))
      )
        return;
      const reply = await this.assistant.interpretWhatsApp(job, text);
      await this.evolution.sendAssistantReply(
        job.companyId,
        job.connectionId,
        phone,
        reply,
        async () => {
          if (!(await this.inbox.canSend(job))) return false;
          try {
            await this.assistant.assertWhatsAppActive(job);
            return true;
          } catch {
            return false;
          }
        },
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
