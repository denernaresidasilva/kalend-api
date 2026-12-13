import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Injectable,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard } from '../common/admin.guard.js';
import type { AuthRequest } from '../auth/auth.types.js';
import { integer, object, string, uuid } from '../common/validation.js';
import { administrativeAudit } from '../common/administrative-audit.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BookingsService } from '../bookings/bookings.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import {
  OPENAI_PRICING,
  platformBudgetLock,
  startOfUtcMonth,
} from './platform-budget.js';
import { assistantPolicyLock, routedUnit } from './whatsapp-policy.js';
import { OpenAiProvider } from './openai-provider.js';

const usage = {
  inputTokens: true,
  outputTokens: true,
  cachedInputTokens: true,
  audioSeconds: true,
  estimatedCostCents: true,
  reservedCents: true,
  reservedTokens: true,
} as const;

function positive(value: unknown, name: string, max: number) {
  integer(value, name, 1, max);
  return Number(value);
}

@Injectable()
export class AssistantAdminService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(EntitlementsService) private readonly rights: EntitlementsService,
    @Inject(BookingsService) private readonly bookings: BookingsService,
    @Inject(OpenAiProvider) private readonly provider: OpenAiProvider,
  ) {}

  async summary(query?: string) {
    const companyId = query ? uuid(query) : undefined;
    const period = startOfUtcMonth();
    const paid = {
      createdAt: { gte: period },
      provider: { startsWith: 'OPENAI:' },
    };
    const [platform, global, plans, companies] = await Promise.all([
      this.db.aiPlatformSettings.findUnique({ where: { key: 'GLOBAL' } }),
      this.db.aiToolAudit.aggregate({ where: paid, _sum: usage, _count: true }),
      this.db.plan.findMany({
        where: { features: { some: { code: 'ai_assistant', enabled: true } } },
        take: 100,
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          aiPlanQuota: { select: { maxTokens: true } },
        },
      }),
      this.db.company.findMany({
        where: companyId
          ? { id: companyId }
          : {
              OR: [
                { aiCompanyBudget: { isNot: null } },
                { aiToolAudits: { some: paid } },
              ],
            },
        take: 50,
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          aiCompanyBudget: { select: { maxCostCents: true, blocked: true } },
        },
      }),
    ]);
    const ids = companies.map((company) => company.id);
    const [rows, defaults, units, bookings] = await Promise.all([
      this.db.aiToolAudit.groupBy({
        by: ['companyId', 'unitId', 'provider'],
        where: { ...paid, companyId: { in: ids } },
        _sum: usage,
        _count: true,
      }),
      this.db.aiAssistantSettings.findMany({
        where: { companyId: { in: ids }, enabled: true },
        select: { companyId: true },
      }),
      this.db.aiUnitAssistantSettings.groupBy({
        by: ['companyId'],
        where: {
          companyId: { in: ids },
          enabled: true,
          unit: { active: true, archivedAt: null },
        },
        _count: true,
      }),
      this.db.bookingRequest.groupBy({
        by: ['companyId', 'status'],
        where: {
          aiRequested: true,
          createdAt: { gte: period },
          companyId: { in: ids },
        },
        _count: true,
      }),
    ]);
    const companyUsage = await Promise.all(
      companies.map(async (company) => {
        const subscription = await this.rights
          .current(company.id)
          .catch((error) => {
            if (error.getStatus?.() === 403) return null;
            throw error;
          });
        const planQuota = plans.find(
          (plan) => plan.id === subscription?.plan.id,
        )?.aiPlanQuota?.maxTokens;
        const quota = planQuota ?? platform?.companyDefaultTokens ?? null;
        const totals = rows.filter((row) => row.companyId === company.id);
        const sum = (key: keyof typeof usage) =>
          totals.reduce((value, row) => value + (row._sum[key] ?? 0), 0);
        const cost = totals.some((row) => row._sum.estimatedCostCents !== null)
          ? sum('estimatedCostCents')
          : null;
        const planRevenue = subscription?.plan.monthlyPriceCents ?? null;
        const budget = company.aiCompanyBudget?.maxCostCents;
        const reserves = sum('reservedCents');
        return {
          ...company,
          plan: subscription?.plan.name ?? null,
          entitled: !!subscription?.plan.features.some(
            (item) => item.enabled && item.code === 'ai_assistant',
          ),
          configuredUnits:
            Number(defaults.some((row) => row.companyId === company.id)) +
            (units.find((row) => row.companyId === company.id)?._count ?? 0),
          routedUnit: (await routedUnit(this.db, company.id))?.slug ?? null,
          tokenQuota: quota,
          tokensRemaining:
            quota === null ? null : Math.max(0, quota - sum('reservedTokens')),
          nearLimit:
            (!!budget && reserves >= budget * 0.8) ||
            (quota !== null && sum('reservedTokens') >= quota * 0.8),
          estimatedCostCents: cost,
          reservedCents: reserves,
          monthlyPlanPriceCents: planRevenue,
          estimatedMarginCents:
            planRevenue === null || cost === null ? null : planRevenue - cost,
          usage: totals,
          bookings: bookings.filter((row) => row.companyId === company.id),
        };
      }),
    );
    return {
      period,
      platform,
      pricing: OPENAI_PRICING,
      providerConfigured: this.provider.available(),
      global,
      plans,
      companies: companyUsage,
    };
  }

  async savePlatform(userId: string, input: unknown) {
    const body = object(input, [
      'enabled',
      'maxCostCents',
      'companyDefaultTokens',
    ]);
    if (typeof body.enabled !== 'boolean')
      throw new BadRequestException('Estado inválido.');
    const data = {
      enabled: body.enabled,
      maxCostCents: positive(body.maxCostCents, 'maxCostCents', 100_000_000),
      companyDefaultTokens: positive(
        body.companyDefaultTokens,
        'companyDefaultTokens',
        1_000_000_000,
      ),
    };
    if (data.enabled && !this.provider.available())
      throw new BadRequestException('Provedor indisponível no backend.');
    return this.db.$transaction(async (tx) => {
      await platformBudgetLock(tx);
      const row = await tx.aiPlatformSettings.upsert({
        where: { key: 'GLOBAL' },
        create: data,
        update: data,
      });
      await administrativeAudit(
        tx,
        userId,
        'AI_PLATFORM',
        'GLOBAL',
        'AI_PLATFORM_UPDATED',
        data,
      );
      return row;
    });
  }

  async saveCompany(userId: string, companyId: string, input: unknown) {
    const body = object(input, ['maxCostCents', 'blocked']);
    if (typeof body.blocked !== 'boolean')
      throw new BadRequestException('Estado inválido.');
    const data = {
      maxCostCents: positive(body.maxCostCents, 'maxCostCents', 100_000_000),
      blocked: body.blocked,
    };
    return this.db.$transaction(async (tx) => {
      await assistantPolicyLock(tx, companyId);
      await tx.company.findUniqueOrThrow({
        where: { id: companyId },
        select: { id: true },
      });
      const row = await tx.aiCompanyBudget.upsert({
        where: { companyId },
        create: { companyId, ...data },
        update: data,
      });
      await administrativeAudit(
        tx,
        userId,
        'AI_COMPANY_BUDGET',
        companyId,
        'AI_COMPANY_BUDGET_UPDATED',
        data,
        companyId,
      );
      return row;
    });
  }

  async savePlan(userId: string, planId: string, input: unknown) {
    const body = object(input, ['maxTokens']);
    const data = {
      maxTokens: positive(body.maxTokens, 'maxTokens', 1_000_000_000),
    };
    return this.db.$transaction(async (tx) => {
      await platformBudgetLock(tx);
      await tx.plan.findUniqueOrThrow({
        where: { id: planId },
        select: { id: true },
      });
      const row = await tx.aiPlanQuota.upsert({
        where: { planId },
        create: { planId, ...data },
        update: data,
      });
      await administrativeAudit(
        tx,
        userId,
        'AI_PLAN_QUOTA',
        planId,
        'AI_PLAN_QUOTA_UPDATED',
        data,
      );
      return row;
    });
  }

  async events(query: { companyId?: string; correlationId?: string }) {
    const companyId = query.companyId ? uuid(query.companyId) : undefined;
    const id = query.correlationId ? uuid(query.correlationId) : undefined;
    const [messages, calls, changes, approvals] = await Promise.all([
      this.db.aiWhatsAppInbound.findMany({
        where: { companyId, id },
        take: 75,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          companyId: true,
          unitId: true,
          status: true,
          createdAt: true,
          processedAt: true,
        },
      }),
      this.db.aiToolAudit.findMany({
        where: {
          companyId,
          ...(id ? { OR: [{ id }, { actorId: id }, { requestKey: id }] } : {}),
        },
        take: 75,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          actorId: true,
          companyId: true,
          unitId: true,
          status: true,
          provider: true,
          tool: true,
          createdAt: true,
        },
      }),
      this.db.posAudit.findMany({
        where: {
          companyId,
          action: { startsWith: 'AI_' },
          ...(id ? { OR: [{ id }, { actorId: id }] } : {}),
        },
        take: 50,
        orderBy: { createdAt: 'desc' },
        select: { id: true, companyId: true, action: true, createdAt: true },
      }),
      this.db.administrativeAudit.findMany({
        where: {
          companyId,
          action: { startsWith: 'AI_' },
          ...(id ? { OR: [{ id }, { entityId: id }] } : {}),
        },
        take: 50,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          entityId: true,
          companyId: true,
          action: true,
          createdAt: true,
        },
      }),
    ]);
    const entries = [
      ...messages.flatMap((row) => [
        {
          id: row.id + '-in',
          kind: 'WHATSAPP_RECEIVED',
          correlationId: row.id,
          companyId: row.companyId,
          createdAt: row.createdAt,
        },
        ...(row.processedAt
          ? [
              {
                id: row.id + '-out',
                kind: 'WHATSAPP_' + row.status,
                correlationId: row.id,
                companyId: row.companyId,
                createdAt: row.processedAt,
              },
            ]
          : []),
      ]),
      ...calls.map((row) => ({
        id: row.id,
        kind: [row.provider, row.tool, row.status].join(' · '),
        correlationId: row.provider === 'TOOL_PROBE' ? row.id : row.actorId,
        companyId: row.companyId,
        createdAt: row.createdAt,
      })),
      ...changes.map((row) => ({
        id: row.id,
        kind: row.action,
        correlationId: row.id,
        companyId: row.companyId,
        createdAt: row.createdAt,
      })),
      ...approvals.map((row) => ({
        id: row.id,
        kind: row.action,
        correlationId: /^[a-f0-9-]{36}$/i.test(row.entityId)
          ? row.entityId
          : row.id,
        companyId: row.companyId,
        createdAt: row.createdAt,
      })),
    ];
    return {
      entries: entries
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, 150),
    };
  }

  async simulate(input: unknown) {
    const body = object(input, ['companyId', 'serviceId', 'date']);
    const unit = await routedUnit(this.db, uuid(body.companyId));
    if (!unit)
      throw new BadRequestException('Unidade de atendimento indisponível.');
    await this.rights.assertFeature(uuid(body.companyId), 'ai_assistant');
    const catalog = await this.bookings.catalog(
      unit.company.slug,
      unit.isDefault ? undefined : unit.slug,
    );
    if (body.serviceId === undefined)
      return { unit: unit.slug, services: catalog.services };
    const date = string(body.date, 'date', 10);
    const result = await this.bookings.availability(
      unit.company.slug,
      uuid(body.serviceId),
      date,
      undefined,
      unit.isDefault ? null : unit.id,
    );
    return { unit: unit.slug, ...result };
  }
}

@Controller('assistant-admin')
@UseGuards(AdminGuard)
export class AssistantAdminController {
  constructor(
    @Inject(AssistantAdminService)
    private readonly admin: AssistantAdminService,
  ) {}
  @Get() summary(@Query('companyId') id?: string) {
    return this.admin.summary(id);
  }
  @Get('events') events(
    @Query() query: { companyId?: string; correlationId?: string },
  ) {
    return this.admin.events(query);
  }
  @Put('platform') platform(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.admin.savePlatform(req.auth.user.id, body);
  }
  @Put('companies/:id') company(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.admin.saveCompany(req.auth.user.id, uuid(id), body);
  }
  @Put('plans/:id') plan(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.admin.savePlan(req.auth.user.id, uuid(id), body);
  }
  @Post('simulate') simulate(@Body() body: unknown) {
    return this.admin.simulate(body);
  }
}
