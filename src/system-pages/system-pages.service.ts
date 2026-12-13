import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { assertGrantActor } from '../billing/admin-grant.js';
import { withBillingConflictRetry } from '../billing/transaction-conflict.js';
import { administrativeAudit } from '../common/administrative-audit.js';
import { integer, object, uuid } from '../common/validation.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { browserEvents, funnelEvents } from './commercial-events.js';
import {
  choice,
  salesContent,
  systemRoutes,
  validateSalesMedia,
} from './page-content.js';
import { trialOfferInput, validateOfferChange } from './trial-offers.js';

@Injectable()
export class SystemPagesService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  async publicSales() {
    const row = await this.db.systemPage.findUnique({
      where: { key: 'sales' },
    });
    return {
      visible: row?.visible ?? true,
      content: row?.visible ? row.published : null,
    };
  }

  async list() {
    const row = await this.db.systemPage.findUnique({
      where: { key: 'sales' },
    });
    return systemRoutes.map((route) => ({
      ...route,
      status:
        route.editable && row?.visible === false ? 'UNPUBLISHED' : 'PUBLISHED',
      updatedAt: route.editable ? (row?.updatedAt ?? null) : null,
      publishedAt: route.editable ? (row?.publishedAt ?? null) : null,
    }));
  }

  async editor() {
    const page = await this.db.systemPage.findUnique({
      where: { key: 'sales' },
      include: {
        revisions: {
          orderBy: { number: 'desc' },
          take: 50,
          select: { id: true, number: true, actorId: true, createdAt: true },
        },
      },
    });
    return { page };
  }

  async save(actorId: string, input: unknown) {
    const row = object(input, ['version', 'content']);
    integer(row.version, 'versão');
    const content = salesContent(row.content);
    return this.edit(actorId, row.version as number, async (tx, page) => {
      const saved = page
        ? await tx.systemPage.update({
            where: { id: page.id },
            data: { draft: content, version: { increment: 1 } },
          })
        : await tx.systemPage.create({
            data: { key: 'sales', draft: content },
          });
      await administrativeAudit(
        tx,
        actorId,
        'SYSTEM_PAGE',
        saved.id,
        'PAGE_DRAFT_SAVED',
        { correlationId: saved.id, version: saved.version },
      );
      return saved;
    });
  }

  async publish(actorId: string, input: unknown) {
    const row = object(input, ['version', 'action', 'revisionId']);
    integer(row.version, 'versão');
    const action = choice(row.action, [
      'PUBLISH',
      'UNPUBLISH',
      'RESTORE_DRAFT',
    ]);
    const revisionId =
      action === 'RESTORE_DRAFT' ? uuid(row.revisionId) : undefined;
    return this.edit(actorId, row.version as number, async (tx, page) => {
      if (!page) throw new NotFoundException('PAGE_DRAFT_REQUIRED');
      const number = page.version + 1;
      const update: Prisma.SystemPageUpdateInput = { version: number };
      if (action === 'UNPUBLISH') update.visible = false;
      if (action === 'RESTORE_DRAFT') {
        const revision = await tx.systemPageRevision.findFirst({
          where: { id: revisionId, pageId: page.id },
        });
        if (!revision) throw new NotFoundException('PAGE_VERSION_NOT_FOUND');
        update.draft = salesContent(revision.content);
      }
      if (action === 'PUBLISH') {
        const content = salesContent(page.draft);
        validateSalesMedia(content);
        const anchors = {
          '#planos': 'pricing',
          '#faq': 'faq',
          '#funcionalidades': 'features',
        } as const;
        const section = anchors[content.ctaTarget as keyof typeof anchors];
        if (section && content.hiddenSections.includes(section))
          throw new BadRequestException('PAGE_TARGET_HIDDEN');
        update.published = content;
        update.visible = true;
        update.publishedAt = new Date();
        await tx.systemPageRevision.create({
          data: { pageId: page.id, number, actorId, content },
        });
      }
      const saved = await tx.systemPage.update({
        where: { id: page.id },
        data: update,
      });
      await administrativeAudit(
        tx,
        actorId,
        'SYSTEM_PAGE',
        page.id,
        'PAGE_' + action,
        {
          correlationId: page.id,
          version: number,
          ...(revisionId ? { revisionId } : {}),
        },
      );
      return saved;
    });
  }

  private edit<T>(
    actorId: string,
    version: number,
    mutate: (
      tx: Prisma.TransactionClient,
      page: Awaited<ReturnType<PrismaService['systemPage']['findUnique']>>,
    ) => Promise<T>,
  ) {
    return withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await assertGrantActor(tx, actorId);
          const page = await tx.systemPage.findUnique({
            where: { key: 'sales' },
          });
          if ((page?.version ?? 0) !== version)
            throw new ConflictException('PAGE_VERSION_CHANGED');
          return mutate(tx, page);
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }

  offers() {
    return this.db.trialOffer.findMany({
      include: {
        plan: {
          select: {
            name: true,
            isActive: true,
            isPublic: true,
            trialEnabled: true,
          },
        },
      },
      orderBy: { startsAt: 'desc' },
      take: 100,
    });
  }

  async saveOffer(actorId: string, input: unknown, id?: string) {
    const data = trialOfferInput(input);
    return withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await assertGrantActor(tx, actorId);
          const plan = await tx.plan.findUnique({ where: { id: data.planId } });
          if (
            !plan ||
            (data.enabled &&
              (!plan.isActive || !plan.isPublic || !plan.trialEnabled))
          )
            throw new BadRequestException('TRIAL_OFFER_PLAN_UNAVAILABLE');
          const previous = id
            ? await tx.trialOffer.findUnique({ where: { id } })
            : null;
          if (id && !previous)
            throw new NotFoundException('TRIAL_OFFER_NOT_FOUND');
          if (previous)
            validateOfferChange(previous, data.planId, data.maxActivations);
          const offer = previous
            ? await tx.trialOffer.update({ where: { id }, data })
            : await tx.trialOffer.create({ data });
          await administrativeAudit(
            tx,
            actorId,
            'TRIAL_OFFER',
            offer.id,
            'TRIAL_OFFER_SAVED',
            {
              correlationId: offer.id,
              planId: offer.planId,
              enabled: offer.enabled,
              days: offer.days,
            },
          );
          return offer;
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }

  async recordBrowserEvent(input: unknown) {
    const row = object(input, ['kind', 'id', 'correlationId', 'consented']);
    if (row.consented !== true)
      throw new BadRequestException('FUNNEL_CONSENT_REQUIRED');
    const kind = choice(row.kind, browserEvents);
    const subjectId = uuid(row.id);
    const correlationId = row.correlationId
      ? uuid(row.correlationId)
      : subjectId;
    await this.db.commercialEvent.createMany({
      data: [{ kind, subjectId, correlationId }],
      skipDuplicates: true,
    });
  }

  async funnel() {
    const since = new Date(Date.now() - 30 * 86400000);
    const counts = await this.db.commercialEvent.groupBy({
      by: ['kind', 'environment'],
      where: { createdAt: { gte: since } },
      _count: true,
    });
    const abandoned = await this.db.$queryRaw<{ count: bigint }[]>`
      SELECT count(DISTINCT started."correlationId") FROM "CommercialEvent" started
      WHERE started.kind = 'SIGNUP_STARTED' AND started."createdAt" >= ${since}
        AND started."createdAt" < now() - interval '24 hours'
        AND NOT EXISTS (SELECT 1 FROM "CommercialEvent" completed
          WHERE completed."correlationId" = started."correlationId" AND completed.kind = 'SIGNUP_COMPLETED')
    `;
    return {
      since,
      events: funnelEvents.map((kind) => ({
        kind,
        counts: counts
          .filter((row) => row.kind === kind)
          .map((row) => ({ environment: row.environment, count: row._count })),
      })),
      startedWithoutCompletionAfter24h: Number(abandoned[0]?.count ?? 0),
    };
  }

  async logs(correlationId?: string, errorsOnly = false, cursorId?: string) {
    const correlation = correlationId ? uuid(correlationId) : undefined;
    const cursor = cursorId
      ? await this.db.commercialEvent.findUnique({
          where: { id: uuid(cursorId) },
          select: { id: true, correlationId: true, createdAt: true },
        })
      : null;
    if (
      cursorId &&
      (!cursor || (correlation && correlation !== cursor.correlationId))
    )
      throw new BadRequestException('FUNNEL_CURSOR_INVALID');
    const events = await this.db.commercialEvent.findMany({
      where: {
        ...(correlation ? { correlationId: correlation } : {}),
        ...(errorsOnly
          ? {
              kind: {
                in: [
                  'SIGNUP_ERROR',
                  'CHECKOUT_ERROR',
                  'PAYMENT_FAILED',
                  'ACTIVATION_REVIEW',
                ],
              },
            }
          : {}),
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 101,
      select: {
        id: true,
        kind: true,
        correlationId: true,
        environment: true,
        createdAt: true,
      },
    });
    return {
      entries: events.slice(0, 100),
      nextCursor: events.length > 100 ? events[99].id : null,
    };
  }
}
