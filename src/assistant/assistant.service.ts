import { assistantWhatsAppQa } from '../communication/qa-policy.js';
import {
  unitScope,
  unitHashInput,
  assertNewUnitOperation,
} from '../units/unit-domain.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  knowledgeText,
  PROFESSIONAL_TRAINING,
  trainingPreferences,
} from './training.js';
import {
  assistantPolicyLock,
  currentAssistantSettings,
  routedUnit,
} from './whatsapp-policy.js';
import {
  platformAccount,
  reservePlatformBudget,
  startOfUtcMonth,
} from './platform-budget.js';
import { publicWebOrigin } from '../common/public-origin.js';
import { withBillingConflictRetry } from '../billing/transaction-conflict.js';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import {
  OperationsService,
  type Operator,
} from '../operations/operations.service.js';
import { wallClock } from '../bookings/booking-domain.js';
import { BookingsService } from '../bookings/bookings.service.js';
import { integer, object, string, uuid } from '../common/validation.js';
import {
  AI_POLICY,
  AI_PROVIDER,
  AI_TOOLS,
  boundedAiDecision,
  type AiProvider,
  type AiToolName,
} from './provider.js';
@Injectable()
export class AssistantService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(OperationsService) private readonly ops: OperationsService,
    @Inject(EntitlementsService)
    private readonly entitlements: EntitlementsService,
    @Inject(BookingsService) private readonly bookings: BookingsService,
    @Inject(AI_PROVIDER) private readonly provider: AiProvider,
  ) {}
  async settings(actor: Operator, input?: unknown) {
    if (input === undefined) {
      await this.ops.assertRead(actor, ['OWNER', 'ADMIN']);
      const sub = await this.entitlements.current(actor.companyId);
      const settings = await currentAssistantSettings(
        this.db,
        actor.companyId,
        actor.unitId ?? null,
      );
      const {
        maxEstimatedCostCents: _internalCost,
        professionalApproval: _globalApproval,
        ...visible
      } = settings ?? {};
      return {
        settings: settings ? visible : null,
        channelStatus: await this.channelStatus(actor, settings, sub.plan.id),
        provider: {
          id: this.provider.id,
          configured: this.provider.available(),
          status: this.provider.available()
            ? 'CONFIGURED_UNVERIFIED'
            : 'DEPENDENCIA_EXTERNA',
        },
        entitled: sub.plan.features.some(
          (f) => f.code === 'ai_assistant' && f.enabled,
        ),
        remoteHomologated: false,
      };
    }
    const b = object(input, [
      'enabled',
      'name',
      'welcome',
      'tone',
      'businessInfo',
      'schedule',
      'humanHandoff',
      'maxMessagesPerDay',
      'maxInputTokens',
      'maxOutputTokens',
      'maxEstimatedCostCents',
      'historyEnabled',
      'retentionDays',
    ]);
    for (const k of ['enabled', 'humanHandoff', 'historyEnabled'])
      if (typeof b[k] !== 'boolean')
        throw new BadRequestException('Preferência inválida.');
    if (!['NEUTRAL', 'FRIENDLY', 'FORMAL'].includes(String(b.tone)))
      throw new BadRequestException('Tom inválido.');
    const name = string(b.name, 'name', 80),
      welcome = string(b.welcome, 'welcome', 1000),
      businessInfo =
        b.businessInfo === ''
          ? ''
          : string(b.businessInfo, 'businessInfo', 3000);
    integer(b.maxMessagesPerDay, 'maxMessagesPerDay', 1, 10000);
    integer(b.maxInputTokens, 'maxInputTokens', 100, 8000);
    integer(b.maxOutputTokens, 'maxOutputTokens', 50, 1000);
    if (b.maxEstimatedCostCents !== undefined)
      integer(b.maxEstimatedCostCents, 'maxEstimatedCostCents', 1, 1000000);
    integer(b.retentionDays, 'retentionDays', 1, 90);
    if (!Array.isArray(b.schedule) || b.schedule.length > 14)
      throw new BadRequestException('Horário inválido.');
    const schedule = b.schedule.map((raw) => {
      const w = object(raw, ['weekday', 'startMinute', 'endMinute']);
      integer(w.weekday, 'weekday', 0, 6);
      integer(w.startMinute, 'startMinute', 0, 1439);
      integer(w.endMinute, 'endMinute', 1, 1440);
      if (Number(w.startMinute) >= Number(w.endMinute))
        throw new BadRequestException('Horário inválido.');
      return {
        weekday: w.weekday as number,
        startMinute: w.startMinute as number,
        endMinute: w.endMinute as number,
      };
    });
    return this.ops.change(actor, ['OWNER', 'ADMIN'], async (tx) => {
      await assistantPolicyLock(tx, actor.companyId);
      const member = await tx.membership.findUniqueOrThrow({
        where: { id: actor.membershipId },
        select: { unitAccessMode: true },
      });
      if (
        !actor.unitId &&
        actor.role !== 'OWNER' &&
        member.unitAccessMode !== 'ALL'
      )
        throw new ForbiddenException(
          'A configuração global exige acesso a toda a empresa.',
        );
      await this.entitlements.assertFeature(
        actor.companyId,
        'ai_assistant',
        tx,
      );
      if (b.enabled && !this.provider.available())
        throw new ServiceUnavailableException('AI_PROVIDER_NOT_CONFIGURED');
      const data = {
        enabled: b.enabled as boolean,
        name,
        welcome,
        tone: b.tone as string,
        businessInfo,
        schedule,
        humanHandoff: b.humanHandoff as boolean,
        historyEnabled: b.historyEnabled as boolean,
        retentionDays: b.retentionDays as number,
      };
      const quotas = {
        maxMessagesPerDay: b.maxMessagesPerDay as number,
        maxInputTokens: b.maxInputTokens as number,
        maxOutputTokens: b.maxOutputTokens as number,
        maxEstimatedCostCents: this.provider.id.startsWith('OPENAI:')
          ? ((
              await tx.aiAssistantSettings.findUnique({
                where: { companyId: actor.companyId },
                select: { maxEstimatedCostCents: true },
              })
            )?.maxEstimatedCostCents ?? 1000)
          : ((b.maxEstimatedCostCents as number | undefined) ?? 1000),
      };
      let row;
      if (actor.unitId) {
        await assertNewUnitOperation(tx, actor, this.entitlements);
        const base = await tx.aiAssistantSettings.findUnique({
          where: { companyId: actor.companyId },
        });
        if (!base)
          throw new ConflictException(
            'Configure primeiro os limites na unidade principal.',
          );
        const unit = await tx.aiUnitAssistantSettings.upsert({
          where: { unitId: actor.unitId },
          create: { unitId: actor.unitId, companyId: actor.companyId, ...data },
          update: data,
        });
        row = { ...base, ...unit };
      } else {
        row = await tx.aiAssistantSettings.upsert({
          where: { companyId: actor.companyId },
          create: { companyId: actor.companyId, ...data, ...quotas },
          update: { ...data, ...quotas },
        });
      }
      await tx.posAudit.create({
        data: {
          companyId: actor.companyId,
          actorId: actor.userId,
          action: 'AI_SETTINGS_SAVED',
          detail: {
            enabled: row.enabled,
            unitId: actor.unitId ?? null,
            provider: this.provider.id,
            historyEnabled: row.historyEnabled,
          },
        },
      });
      const {
        maxEstimatedCostCents: _internalCost,
        professionalApproval: _globalApproval,
        ...visible
      } = row;
      return visible;
    });
  }

  private async channelStatus(
    actor: Operator,
    settings: Awaited<ReturnType<typeof currentAssistantSettings>>,
    planId: string,
  ) {
    if (!this.provider.available() || !assistantWhatsAppQa(actor.companyId))
      return 'PENDING_CONFIGURATION';
    let budget;
    try {
      budget = await platformAccount(this.db, actor.companyId);
    } catch {
      return 'PENDING_CONFIGURATION';
    }
    if (!settings?.enabled) return 'DISABLED';
    const route = await routedUnit(this.db, actor.companyId);
    const connection = await this.db.evolutionConnection.findUnique({
      where: { companyId: actor.companyId },
      select: { status: true, prepared: true },
    });
    if (
      !route ||
      (route.isDefault ? null : route.id) !== (actor.unitId ?? null) ||
      !connection?.prepared ||
      connection.status !== 'CONNECTED'
    )
      return 'DISCONNECTED';
    const period = {
      createdAt: { gte: startOfUtcMonth() },
      provider: { startsWith: 'OPENAI:' },
    };
    const [company, global, quota] = await Promise.all([
      this.db.aiToolAudit.aggregate({
        where: { ...period, companyId: actor.companyId },
        _sum: { reservedCents: true, reservedTokens: true },
      }),
      this.db.aiToolAudit.aggregate({
        where: period,
        _sum: { reservedCents: true },
      }),
      this.db.aiPlanQuota.findUnique({ where: { planId } }),
    ]);
    if (
      (company._sum.reservedCents ?? 0) >= budget.account.maxCostCents ||
      (global._sum.reservedCents ?? 0) >= budget.platform.maxCostCents ||
      (company._sum.reservedTokens ?? 0) >=
        (quota?.maxTokens ?? budget.platform.companyDefaultTokens)
    )
      return 'LIMIT_REACHED';
    return 'ACTIVE';
  }

  async dashboard(actor: Operator) {
    await this.ops.assertRead(actor, ['OWNER', 'ADMIN']);
    const rows = await this.db.aiToolAudit.groupBy({
      by: ['provider', 'status', 'tool'],
      where: { companyId: actor.companyId, ...unitScope(actor) },
      _count: true,
      _sum: {
        inputTokens: true,
        outputTokens: true,
        cachedInputTokens: true,
      },
    });
    const unit = await this.db.businessUnit.findFirst({
      where: {
        companyId: actor.companyId,
        ...(actor.unitId ? { id: actor.unitId } : { isDefault: true }),
      },
      select: { id: true },
    });
    const scopedJobs = unit
      ? { companyId: actor.companyId, unitId: unit.id }
      : null;
    const [inbound, transfers, pending, confirmed] = await Promise.all([
      scopedJobs
        ? this.db.aiWhatsAppInbound
            .groupBy({ by: ['contactKey'], where: scopedJobs })
            .then((result) => result.length)
        : null,
      scopedJobs
        ? this.db.aiWhatsAppContact.count({
            where: { ...scopedJobs, human: true },
          })
        : null,
      this.db.bookingRequest.count({
        where: {
          companyId: actor.companyId,
          ...unitScope(actor),
          aiRequested: true,
        },
      }),
      this.db.bookingRequest.count({
        where: {
          companyId: actor.companyId,
          ...unitScope(actor),
          aiRequested: true,
          status: 'CONFIRMED',
        },
      }),
    ]);
    return {
      provider: this.provider.id,
      remoteStatus: 'DEPENDENCIA_EXTERNA',
      conversationsStarted: inbound || null,
      conversationsTransferred: transfers || null,
      bookingsConfirmed: pending ? confirmed : null,
      requestsGenerated: pending || null,
      usage: rows,
      notice:
        'Verificações de ferramentas são registradas separadamente das conversas no WhatsApp.',
    };
  }
  private validateTool(
    input: unknown,
    allowed: readonly AiToolName[] = AI_TOOLS,
  ) {
    const b = object(input, ['tool', 'arguments']);
    if (!allowed.includes(b.tool as AiToolName))
      throw new BadRequestException('Ferramenta não permitida.');
    return { tool: b.tool as AiToolName, args: b.arguments ?? {} };
  }
  async tools(actor: Operator, input: unknown, probe = true) {
    const { tool, args } = this.validateTool(input);
    return this.ops.change(actor, ['OWNER', 'ADMIN', 'CLIENT'], async (tx) => {
      await this.entitlements.assertFeature(
        actor.companyId,
        'ai_assistant',
        tx,
      );
      const company = await tx.company.findUniqueOrThrow({
        where: { id: actor.companyId },
        select: { slug: true, name: true, timezone: true },
      });
      const unit = await tx.businessUnit.findFirstOrThrow({
        where: {
          companyId: actor.companyId,
          ...(actor.unitId ? { id: actor.unitId } : { isDefault: true }),
          archivedAt: null,
          activatedAt: { not: null },
        },
        select: { slug: true, name: true },
      });
      let result: unknown;
      if (tool === 'catalog') {
        object(args, []);
        result = await this.bookings.catalog(
          company.slug,
          actor.unitId ? unit.slug : undefined,
        );
      } else if (tool === 'availability') {
        const b = object(args, ['serviceId', 'professionalId', 'date']);
        result = await this.bookings.availability(
          company.slug,
          uuid(b.serviceId),
          b.date,
          b.professionalId ? uuid(b.professionalId) : undefined,
          actor.unitId ?? null,
        );
      } else if (tool === 'business_info') {
        object(args, []);
        const settings = await tx.aiAssistantSettings.findUnique({
          where: { companyId: actor.companyId },
        });
        result = {
          name: company.name,
          unit: { name: unit.name, slug: unit.slug },
          timezone: company.timezone,
          information: settings?.businessInfo ?? '',
          schedule: settings?.schedule ?? [],
          source: 'ESTABLISHMENT_CONFIGURATION',
        };
      } else if (tool === 'prepare_request') {
        const b = object(args, [
            'serviceId',
            'professionalId',
            'date',
            'startsAt',
          ]),
          serviceId = uuid(b.serviceId),
          professionalId = uuid(b.professionalId),
          startsAt = string(b.startsAt, 'startsAt', 40);
        const available = await this.bookings.availability(
          company.slug,
          serviceId,
          b.date,
          professionalId,
          actor.unitId ?? null,
        );
        if (
          !available.professionals.some(
            (p) => p.id === professionalId && p.slots.includes(startsAt),
          )
        )
          throw new ConflictException('Horário não disponível.');
        const catalog = await this.bookings.catalog(
            company.slug,
            actor.unitId ? unit.slug : undefined,
          ),
          service = catalog.services.find((s) => s.id === serviceId);
        if (!service) throw new NotFoundException();
        result = {
          serviceId,
          professionalId,
          startsAt,
          serviceName: service.name,
          priceCents: service.priceCents,
          durationMinutes: service.durationMinutes,
          status: 'DRAFT_REQUIRES_CUSTOMER_SUBMISSION',
          bookingUrl:
            '/agendar/' +
            encodeURIComponent(company.slug) +
            '?' +
            new URLSearchParams({
              serviceId,
              professionalId,
              startsAt,
              ...(actor.unitId ? { unit: unit.slug } : {}),
            }),
          financialConfirmation: false,
        };
      } else if (tool === 'own_requests') {
        object(args, []);
        if (actor.role !== 'CLIENT')
          throw new ForbiddenException(
            'Autenticação própria de cliente obrigatória.',
          );
        const customer = await tx.customerProfile.findFirst({
          where: { companyId: actor.companyId, userId: actor.userId },
        });
        if (!customer) throw new ForbiddenException();
        result = {
          requests: await tx.bookingRequest.findMany({
            where: {
              companyId: actor.companyId,
              ...unitScope(actor),
              customerId: customer.id,
            },
            select: {
              id: true,
              status: true,
              items: {
                select: {
                  serviceName: true,
                  startsAt: true,
                  professional: { select: { displayName: true } },
                },
              },
            },
            orderBy: { createdAt: 'desc' },
            take: 10,
          }),
        };
      } else {
        object(args, []);
        result = {
          status: 'HUMAN_REQUIRED',
          message: 'Entre em contato com a equipe do estabelecimento.',
          bookingUrl:
            '/agendar/' +
            encodeURIComponent(company.slug) +
            (actor.unitId ? '?unit=' + encodeURIComponent(unit.slug) : ''),
        };
      }
      if (probe)
        await tx.aiToolAudit.create({
          data: {
            companyId: actor.companyId,
            ...unitScope(actor),
            actorId: actor.userId,
            tool,
            status: 'OK',
            provider: 'TOOL_PROBE',
          },
        });
      return result;
    });
  }
  async interpret(actor: Operator, input: unknown) {
    const b = object(input, ['idempotencyKey', 'message']),
      key = uuid(b.idempotencyKey),
      message = string(b.message, 'message', 2000);
    if (!this.provider.available())
      throw new ServiceUnavailableException('AI_PROVIDER_NOT_CONFIGURED');
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify(
          unitHashInput(actor, { actorId: actor.userId, message }),
        ),
      )
      .digest('hex');
    return this.classify(
      {
        companyId: actor.companyId,
        unitId: actor.unitId ?? null,
        auditActorId: actor.userId,
      },
      key,
      message,
      requestHash,
      AI_TOOLS,
      (work) =>
        this.ops.change(actor, ['OWNER', 'ADMIN', 'CLIENT'], async (tx) => {
          if (actor.unitId)
            await assertNewUnitOperation(tx, actor, this.entitlements);
          return work(tx);
        }),
      (tool) => this.tools(actor, tool, false),
    );
  }

  async interpretWhatsApp(
    scope: {
      companyId: string;
      unitId: string;
      id: string;
      contactKey?: string;
    },
    raw: string,
  ) {
    if (!this.provider.available())
      throw new ServiceUnavailableException('AI_PROVIDER_NOT_CONFIGURED');
    const message = string(raw, 'message', 2000);
    const { unit } = await this.assertWhatsAppActive(scope);
    const canonicalUnit = unit.isDefault ? null : unit.id;
    const training = await this.db.aiAssistantTraining.findUnique({
      where: { unitId: scope.unitId, companyId: scope.companyId },
    });
    const preferences = trainingPreferences(training?.preferences);
    const context = {
      today: new Intl.DateTimeFormat('en-CA', {
        timeZone: unit.company.timezone,
      }).format(new Date()),
      preferences: training ? preferences : undefined,
      previousService: undefined as string | undefined,
    };
    if (scope.contactKey) {
      const contact = await this.db.aiWhatsAppContact.findUnique({
        where: {
          unitId_contactKey: {
            unitId: scope.unitId,
            contactKey: scope.contactKey,
          },
        },
        select: { bookingOffer: true },
      });
      const previous = contact?.bookingOffer as
        { serviceId?: string; expiresAt?: number } | null | undefined;
      if (
        previous?.serviceId &&
        previous.expiresAt &&
        previous.expiresAt > Date.now()
      ) {
        const service = await this.db.service.findFirst({
          where: {
            id: previous.serviceId,
            companyId: scope.companyId,
            active: true,
            public: true,
          },
          select: { name: true },
        });
        context.previousService = service?.name;
      }
    }
    return this.classify(
      {
        companyId: scope.companyId,
        unitId: canonicalUnit,
        auditActorId: scope.id,
      },
      scope.id,
      message,
      createHash('sha256').update(scope.id).digest('hex'),
      [
        'greeting',
        'catalog',
        'knowledge',
        'business_info',
        'availability',
        'handoff',
      ],
      (work) =>
        withBillingConflictRetry(() =>
          this.db.$transaction(
            async (tx) => {
              await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope.companyId + ':operations'}, 0))::text`;
              await this.assertWhatsAppActive(scope, tx);
              return work(tx);
            },
            { isolationLevel: 'Serializable', timeout: 10000 },
          ),
        ),
      (decision) => this.whatsAppReply(scope, decision),
      'WHATSAPP',
      JSON.stringify(context),
    );
  }

  async assertWhatsAppActive(
    scope: { companyId: string; unitId: string },
    tx: Prisma.TransactionClient = this.db,
  ) {
    if (!this.provider.available())
      throw new ServiceUnavailableException('AI_PROVIDER_NOT_CONFIGURED');
    await this.entitlements.assertFeature(scope.companyId, 'ai_assistant', tx);
    if (this.provider.id.startsWith('OPENAI:'))
      await platformAccount(tx, scope.companyId);
    const unit = await routedUnit(tx, scope.companyId);
    if (!unit || unit.id !== scope.unitId)
      throw new ForbiddenException('AI_WHATSAPP_ROUTE_CHANGED');
    if (!unit.isDefault)
      await assertNewUnitOperation(
        tx,
        { companyId: scope.companyId, unitId: unit.id },
        this.entitlements,
      );
    const settings = await currentAssistantSettings(
      tx,
      scope.companyId,
      unit.isDefault ? null : unit.id,
    );
    if (!settings?.enabled)
      throw new ForbiddenException('AI_WHATSAPP_INACTIVE');
    this.assertHours(settings.schedule, unit.company.timezone);
    return { company: unit.company, settings, unit };
  }

  private assertHours(schedule: Prisma.JsonValue, timezone: string) {
    const clock = wallClock(new Date(), timezone);
    const windows = schedule as Array<{
      weekday: number;
      startMinute: number;
      endMinute: number;
    }>;
    if (
      windows.length &&
      !windows.some(
        (window) =>
          window.weekday === clock.weekday &&
          window.startMinute <= clock.minute &&
          clock.minute < window.endMinute,
      )
    )
      throw new ServiceUnavailableException('AI_OUTSIDE_BUSINESS_HOURS');
  }

  async confirmWhatsApp(
    scope: {
      companyId: string;
      unitId: string;
      contactKey: string;
      connectionId: string;
      id: string;
    },
    phone: string,
    message: string,
  ) {
    const confirmation =
      /^CONFIRMO\s+([a-f0-9]{12})-([1-9]|1[0-5])\s*\|\s*(.{2,100})$/iu.exec(
        message.trim(),
      );
    if (!confirmation)
      return 'Para solicitar, siga o formato de confirmação que acompanha a lista de horários.';
    const { company, unit } = await this.assertWhatsAppActive(scope);
    const record = await this.db.aiWhatsAppContact.findUnique({
      where: {
        unitId_contactKey: {
          unitId: scope.unitId,
          contactKey: scope.contactKey,
        },
      },
      select: { bookingOffer: true },
    });
    const offer = record?.bookingOffer as
      | {
          id: string;
          code: string;
          expiresAt: number;
          serviceId: string;
          priceCents: number;
          durationMinutes: number;
          slots: { professionalId: string; startsAt: string }[];
        }
      | undefined;
    if (
      !offer ||
      offer.code !== confirmation[1].toLowerCase() ||
      offer.expiresAt <= Date.now()
    )
      return 'Essas opções expiraram. Informe o serviço e a data para uma nova consulta.';
    const selected = offer.slots[Number(confirmation[2]) - 1];
    if (!selected) return 'Escolha um dos números da lista de horários.';
    const canonical = unit.isDefault ? null : unit.id;
    try {
      const request = await this.bookings.request(
        company.slug,
        {
          idempotencyKey: offer.id,
          unitSlug: unit.isDefault ? undefined : unit.slug,
          termsAccepted: true,
          customer: { name: confirmation[3], phone },
          items: [{ serviceId: offer.serviceId, ...selected }],
        },
        0,
        undefined,
        {
          companyId: scope.companyId,
          unitId: canonical,
          phone,
          priceCents: offer.priceCents,
          durationMinutes: offer.durationMinutes,
          physicalUnitId: scope.unitId,
          connectionId: scope.connectionId,
          contactKey: scope.contactKey,
          correlationId: scope.id,
        },
      );
      if (request.status === 'CONFIRMED')
        return 'A equipe já confirmou a sua solicitação.';
      if (request.status !== 'REQUESTED')
        return 'Essa solicitação foi encerrada. Posso consultar outros horários.';
      return 'Recebemos sua solicitação. O agendamento aguarda a confirmação da equipe.';
    } catch (error) {
      if (error instanceof ForbiddenException)
        return (
          'Para concluir com sua conta, use ' +
          this.bookingLink(
            company.slug,
            unit.isDefault ? undefined : unit.slug,
          ) +
          '.'
        );
      if (
        error instanceof ConflictException ||
        error instanceof BadRequestException
      )
        return 'A opção informada já não está disponível com os mesmos dados. Peça uma nova consulta de horários.';
      throw error;
    }
  }

  private bookingLink(slug: string, unitSlug?: string) {
    const url = new URL(
      '/agendar/' + encodeURIComponent(slug),
      publicWebOrigin(),
    );
    if (unitSlug) url.searchParams.set('unit', unitSlug);
    return url.href;
  }

  private async whatsAppReply(
    scope: { companyId: string; unitId: string; contactKey?: string },
    decision: { tool: AiToolName; arguments: unknown },
  ) {
    const { company, settings, unit } = await this.assertWhatsAppActive(scope);
    if (decision.tool === 'greeting') {
      object(decision.arguments, []);
      const saved = await this.db.aiAssistantTraining.findUnique({
        where: { unitId: scope.unitId, companyId: scope.companyId },
      });
      const training = trainingPreferences(saved?.preferences);
      return [
        training.emojis ? '👋' : '',
        training.welcome,
        `Sou ${training.name}, assistente de ${company.name}.`,
      ]
        .filter(Boolean)
        .join(' ');
    }
    if (decision.tool === 'handoff') {
      object(decision.arguments, []);
      return 'Para continuar, peça ajuda à equipe do estabelecimento por este WhatsApp.';
    }
    if (decision.tool === 'business_info') {
      object(decision.arguments, []);
      return (
        settings.businessInfo ||
        'A equipe pode informar as políticas e os detalhes do estabelecimento.'
      );
    }
    const catalog = await this.bookings.catalog(
      company.slug,
      unit.isDefault ? undefined : unit.slug,
    );
    const hidden = new Set(
      (
        await this.db.service.findMany({
          where: {
            companyId: scope.companyId,
            aiKnowledge: { path: ['visible'], equals: false },
          },
          select: { id: true },
        })
      ).map((item) => item.id),
    );
    catalog.services = catalog.services.filter((item) => !hidden.has(item.id));
    const bookingUrl = () =>
      this.bookingLink(company.slug, unit.isDefault ? undefined : unit.slug);
    if (decision.tool === 'knowledge') {
      const args = object(decision.arguments, ['itemName', 'question']);
      const name = string(args.itemName, 'itemName', 180);
      const question =
        args.question === '' ? '' : string(args.question, 'question', 240);
      const where = {
        companyId: scope.companyId,
        active: true,
        name: { equals: name, mode: 'insensitive' as const },
        aiKnowledge: { path: ['visible'], equals: true },
      };
      const selection = {
        name: true,
        aiKnowledge: true,
        priceCents: true,
      } as const;
      const [services, products] = await Promise.all([
        this.db.service.findMany({
          where: {
            ...where,
            public: true,
            id: { in: catalog.services.map((service) => service.id) },
          },
          select: selection,
          take: 2,
        }),
        this.db.posProduct.findMany({ where, select: selection, take: 2 }),
      ]);
      const matches = [...services, ...products];
      if (matches.length !== 1)
        return 'Pode confirmar o nome do serviço ou produto para eu consultar as informações certas?';
      const item = matches[0];
      const price = new Intl.NumberFormat('pt-BR', {
        style: 'currency',
        currency: 'BRL',
      }).format(item.priceCents / 100);
      return [
        knowledgeText(item.name, item.aiKnowledge, question),
        `Preço atual: ${price}.`,
      ]
        .join('\n')
        .slice(0, 4000);
    }
    if (decision.tool === 'catalog') {
      object(decision.arguments, []);
      const currency = new Intl.NumberFormat('pt-BR', {
        style: 'currency',
        currency: 'BRL',
      });
      const rows = catalog.services
        .slice(0, 10)
        .map(
          (service) =>
            `• ${service.name} — ${currency.format(service.priceCents / 100)} (${service.durationMinutes} min)`,
        );
      return rows.length
        ? [settings.welcome, ...rows, 'Qual serviço e data você prefere?'].join(
            '\n',
          )
        : 'A equipe pode informar quais serviços estão disponíveis no momento.';
    }
    if (decision.tool !== 'availability')
      throw new ForbiddenException('AI_WHATSAPP_TOOL_FORBIDDEN');
    const args = object(decision.arguments, ['serviceName', 'date']);
    const serviceName = string(
      args.serviceName,
      'serviceName',
      160,
    ).toLocaleLowerCase('pt-BR');
    const service = catalog.services.filter(
      (row) => row.name.toLocaleLowerCase('pt-BR') === serviceName,
    );
    if (service.length !== 1)
      return 'Qual é o nome do serviço? Assim posso consultar os horários certos.';
    const date = string(args.date, 'date', 10);
    const { professionals } = await this.bookings.availability(
      company.slug,
      service[0].id,
      date,
      undefined,
      unit.isDefault ? null : unit.id,
    );
    const time = new Intl.DateTimeFormat('pt-BR', {
      timeZone: company.timezone,
      hour: '2-digit',
      minute: '2-digit',
    });
    const slots = professionals
      .flatMap((person) =>
        person.slots.slice(0, 3).map((startsAt) => ({
          professionalId: person.id,
          name: person.name,
          startsAt,
        })),
      )
      .slice(0, 15);
    if (!slots.length)
      return 'Não encontrei horários para esse serviço nessa data. Tem outro dia de preferência?';
    const heading = `Horários para ${service[0].name} em ${date.split('-').reverse().join('/')}:`;
    const rows = slots.map(
      (slot, i) =>
        `${i + 1}. ${slot.name} — ${time.format(new Date(slot.startsAt))}`,
    );
    if (!scope.contactKey)
      return [
        heading,
        ...rows,
        'Consulte e envie sua solicitação em ' + bookingUrl() + '.',
      ].join('\n');
    const code = randomBytes(6).toString('hex');
    const offer = {
      id: randomUUID(),
      code,
      expiresAt: Date.now() + 10 * 60000,
      serviceId: service[0].id,
      priceCents: service[0].priceCents,
      durationMinutes: service[0].durationMinutes,
      slots: slots.map(({ professionalId, startsAt }) => ({
        professionalId,
        startsAt,
      })),
    };
    await this.db.aiWhatsAppContact.updateMany({
      where: {
        companyId: scope.companyId,
        unitId: scope.unitId,
        contactKey: scope.contactKey,
        excluded: false,
        human: false,
      },
      data: { bookingOffer: offer },
    });
    const terms = new URL('/termos', publicWebOrigin()).href;
    const privacy = new URL('/privacidade', publicWebOrigin()).href;
    const price = new Intl.NumberFormat('pt-BR', {
      style: 'currency',
      currency: 'BRL',
    }).format(service[0].priceCents / 100);
    return [
      heading,
      ...rows,
      `${price} · ${service[0].durationMinutes} min.`,
      `Após ler ${terms} e ${privacy}, responda por texto CONFIRMO ${code}-1 | Seu nome, trocando 1 pelo horário desejado.`,
      'As opções expiram em 10 minutos. Ao confirmar, você autoriza receber o resultado deste pedido neste WhatsApp. A solicitação aguarda aprovação da equipe.',
    ].join('\n');
  }

  private async classify<T>(
    scope: { companyId: string; unitId: string | null; auditActorId: string },
    key: string,
    message: string,
    requestHash: string,
    allowedTools: readonly AiToolName[],
    transaction: <U>(
      work: (tx: Prisma.TransactionClient) => Promise<U>,
    ) => Promise<U>,
    execute: (decision: { tool: AiToolName; arguments: unknown }) => Promise<T>,
    channel?: 'WHATSAPP',
    untrustedContext?: string,
  ) {
    const reserved = await transaction(async (tx) => {
      await this.entitlements.assertFeature(
        scope.companyId,
        'ai_assistant',
        tx,
      );
      const settings = await currentAssistantSettings(
        tx,
        scope.companyId,
        scope.unitId,
      );
      if (!settings?.enabled)
        throw new ForbiddenException('Assistente desativado.');
      const company = await tx.company.findUniqueOrThrow({
        where: { id: scope.companyId },
        select: { timezone: true },
      });
      this.assertHours(settings.schedule, company.timezone);
      const old = await tx.aiToolAudit.findUnique({
        where: {
          companyId_requestKey: {
            companyId: scope.companyId,
            requestKey: key,
          },
        },
      });
      if (old) {
        if (old.unitId !== scope.unitId || old.requestHash !== requestHash)
          throw new ConflictException('Chave já utilizada.');
        return { row: old, settings, existing: true };
      }
      const upper = this.provider.upperBoundCostCents();
      if (upper === null || !Number.isSafeInteger(upper) || upper < 0)
        throw new ServiceUnavailableException('AI_COST_BOUND_REQUIRED');
      const from = new Date(Date.now() - 86400000),
        month = new Date();
      month.setUTCDate(1);
      month.setUTCHours(0, 0, 0, 0);
      const daily = await tx.aiToolAudit.count({
        where: {
          companyId: scope.companyId,
          provider: { not: 'TOOL_PROBE' },
          tool: { not: 'TRANSCRIBE' },
          createdAt: { gte: from },
        },
      });
      if (daily >= settings.maxMessagesPerDay)
        throw new ForbiddenException('AI_MESSAGE_LIMIT');
      const aggregate = await tx.aiToolAudit.aggregate({
        where: {
          companyId: scope.companyId,
          provider: { not: 'TOOL_PROBE' },
          createdAt: { gte: month },
        },
        _sum: { reservedCents: true },
      });
      if (
        !this.provider.id.startsWith('OPENAI:') &&
        (aggregate._sum.reservedCents ?? 0) + upper >
          settings.maxEstimatedCostCents
      )
        throw new ForbiddenException('AI_COST_LIMIT');
      const count = await tx.aiToolAudit.count({
        where: {
          companyId: scope.companyId,
          provider: { not: 'TOOL_PROBE' },
          tool: { not: 'TRANSCRIBE' },
          createdAt: { gte: month },
        },
      });
      const sends = await tx.globalCommunicationDelivery.count({
        where: {
          outbox: { companyId: scope.companyId },
          createdAt: { gte: month },
        },
      });
      await this.entitlements.assertLimit(
        tx,
        scope.companyId,
        'messages',
        count + sends,
      );
      const reservedTokens = settings.maxInputTokens + settings.maxOutputTokens;
      if (this.provider.id.startsWith('OPENAI:')) {
        const subscription = await this.entitlements.current(
          scope.companyId,
          tx,
        );
        await reservePlatformBudget(
          tx,
          { companyId: scope.companyId, planId: subscription.plan.id },
          {
            cents: upper,
            tokens: reservedTokens,
          },
        );
      }
      const row = await tx.aiToolAudit.create({
        data: {
          companyId: scope.companyId,
          unitId: scope.unitId,
          actorId: scope.auditActorId,
          tool: 'CLASSIFY',
          status: 'RESERVED',
          provider: this.provider.id,
          requestKey: key,
          requestHash,
          reservedCents: upper,
          reservedTokens,
        },
      });
      return { row, settings, existing: false };
    });
    if (reserved.existing) {
      if (reserved.row.status !== 'OK' || !reserved.row.decision)
        throw new ConflictException(
          'Processamento pendente ou incerto; não repetido para evitar custo duplicado.',
        );
      const decision = this.validateTool(reserved.row.decision, allowedTools);
      if (!allowedTools.includes(decision.tool)) throw new ForbiddenException();
      return execute({ tool: decision.tool, arguments: decision.args });
    }
    try {
      const decision = await boundedAiDecision(this.provider, {
        instructions:
          channel === 'WHATSAPP'
            ? AI_POLICY +
              ' ' +
              PROFESSIONAL_TRAINING +
              ' Use greeting para saudações. Use availability apenas quando puder identificar o serviço e a data sem ambiguidade. Use AAAA-MM-DD. Para knowledge, preserve a pergunta da pessoa quando houver.'
            : AI_POLICY,
        untrustedMessage: message,
        maxInputTokens: reserved.settings.maxInputTokens,
        maxOutputTokens: reserved.settings.maxOutputTokens,
        timeoutMs: 12000,
        allowedTools,
        channel,
        untrustedContext,
      });
      this.validateTool(
        { tool: decision.tool, arguments: decision.arguments },
        allowedTools,
      );
      if (!allowedTools.includes(decision.tool)) throw new ForbiddenException();
      integer(
        decision.usage.inputTokens,
        'inputTokens',
        0,
        reserved.settings.maxInputTokens,
      );
      integer(
        decision.usage.outputTokens,
        'outputTokens',
        0,
        reserved.settings.maxOutputTokens,
      );
      if (decision.usage.cachedInputTokens !== undefined)
        integer(
          decision.usage.cachedInputTokens,
          'cachedInputTokens',
          0,
          decision.usage.inputTokens,
        );
      if (decision.usage.estimatedCostCents !== null)
        integer(
          decision.usage.estimatedCostCents,
          'estimatedCostCents',
          0,
          reserved.row.reservedCents,
        );
      const safe = {
        tool: decision.tool,
        arguments: decision.arguments,
      } as Prisma.InputJsonObject;
      const result = await execute({
        tool: decision.tool,
        arguments: decision.arguments,
      });
      await this.db.aiToolAudit.update({
        where: { id: reserved.row.id },
        data: {
          status: 'OK',
          tool: decision.tool,
          inputTokens: decision.usage.inputTokens,
          outputTokens: decision.usage.outputTokens,
          estimatedCostCents: decision.usage.estimatedCostCents,
          cachedInputTokens: decision.usage.cachedInputTokens,
          pricingVersion: decision.usage.pricingVersion,
          reservedTokens:
            decision.usage.inputTokens + decision.usage.outputTokens,
          ...(decision.usage.estimatedCostCents === null
            ? {}
            : { reservedCents: decision.usage.estimatedCostCents }),
          decision: safe,
        },
      });
      return result;
    } catch {
      await this.db.aiToolAudit.update({
        where: { id: reserved.row.id },
        data: { status: 'FAILED' },
      });
      throw new ServiceUnavailableException(
        'AI_PROVIDER_FAILED_HANDOFF_REQUIRED',
      );
    }
  }
}
