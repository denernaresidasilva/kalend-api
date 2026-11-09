import {assertCompanySettingsAccess} from '../units/company-settings-access.js';
import { unitScope, assertUnitAccess } from '../units/unit-domain.js';
import { withBillingConflictRetry } from '../billing/transaction-conflict.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import {
  OperationsService,
  type Operator,
} from '../operations/operations.service.js';
import { object, string, integer, uuid } from '../common/validation.js';
import { hasControlCharacters } from '../common/control-text.js';
import { administrativeAudit } from '../common/administrative-audit.js';
export const REVIEW_FEATURE = 'verified_reviews';
@Injectable()
export class ReviewsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(EntitlementsService)
    private readonly entitlements: EntitlementsService,
    @Inject(OperationsService) private readonly ops: OperationsService,
  ) {}
  private async reader(
    tx: Prisma.TransactionClient,
    actor: Operator,
    roles = ['OWNER', 'ADMIN', 'CLIENT'],
  ) {
    if (!roles.includes(actor.role)) throw new ForbiddenException();
    const member = await tx.membership.findFirst({
      where: {
        id: actor.membershipId,
        userId: actor.userId,
        companyId: actor.companyId,
        role: actor.role as never,
        isActive: true,
        user: { isActive: true },
        company: { isActive: true, administrativeStatus: 'ACTIVE' },
      },
    });
    if (!member) throw new ForbiddenException();
    if (actor.role !== 'CLIENT') await assertUnitAccess(tx, actor, member);
    await this.entitlements.assertFeature(actor.companyId, REVIEW_FEATURE, tx);
  }
  private async customer(tx: Prisma.TransactionClient, actor: Operator) {
    const c = await tx.customerProfile.findFirst({
      where: { companyId: actor.companyId, userId: actor.userId },
    });
    if (!c) throw new ForbiddenException();
    return c;
  }
  async submit(actor: Operator, input: unknown) {
    const d = object(input, [
        'idempotencyKey',
        'saleId',
        'rating',
        'comment',
        'publicConsent',
      ]),
      idempotencyKey = uuid(d.idempotencyKey),
      saleId = uuid(d.saleId);
    integer(d.rating, 'rating', 1, 5);
    const comment =
      d.comment === undefined || d.comment === ''
        ? ''
        : string(d.comment, 'comment', 1000);
    if (hasControlCharacters(comment) || typeof d.publicConsent !== 'boolean')
      throw new BadRequestException('Avaliação inválida.');
    const rating = d.rating as number,
      publicConsent = d.publicConsent,
      requestHash = createHash('sha256')
        .update(JSON.stringify({ saleId, rating, comment, publicConsent }))
        .digest('hex');
    return this.ops.change(
      { ...actor, requiredCapabilities: [] },
      ['CLIENT'],
      async (tx) => {
        await this.reader(tx, actor, ['CLIENT']);
        const customer = await this.customer(tx, actor);
        const old = await tx.verifiedReview.findUnique({
          where: {
            companyId_idempotencyKey: {
              companyId: actor.companyId,
              idempotencyKey,
            },
          },
        });
        if (old) {
          if (old.customerId !== customer.id || old.requestHash !== requestHash)
            throw new ConflictException('Chave já usada para outra avaliação.');
          return { id: old.id };
        }
        const sale = await tx.posSale.findFirst({
          where: {
            id: saleId,
            companyId: actor.companyId,
            customerId: customer.id,
            finalizedAt: { not: null },
            lines: {
              some: {
                serviceId: { not: null },
                completedAt: { not: null },
                voidedAt: null,
              },
            },
          },
        });
        if (!sale)
          throw new NotFoundException('Atendimento concluído não encontrado.');
        if (
          await tx.verifiedReview.findUnique({
            where: { saleId_companyId: { saleId, companyId: actor.companyId } },
          })
        )
          throw new ConflictException('Atendimento já avaliado.');
        const row = await tx.verifiedReview.create({
          data: {
            companyId: actor.companyId,
            customerId: customer.id,
            actorId: actor.userId,
            saleId,
            idempotencyKey,
            requestHash,
            rating,
            comment,
            visibility: {
              create: { publicConsent },
            },
          },
        });
        await administrativeAudit(
          tx,
          actor.userId,
          'REVIEW',
          row.id,
          'REVIEW_SUBMITTED',
          { publicConsent },
          actor.companyId,
        );
        return { id: row.id };
      },
    );
  }
  async visibility(actor: Operator, id: string, input: unknown) {
    uuid(id);
    const d = object(input, ['publicConsent']);
    if (typeof d.publicConsent !== 'boolean')
      throw new BadRequestException('Consentimento inválido.');
    const publicConsent = d.publicConsent;
    return this.ops.change(
      { ...actor, requiredCapabilities: [] },
      ['CLIENT'],
      async (tx) => {
        await this.reader(tx, actor, ['CLIENT']);
        const customer = await this.customer(tx, actor),
          row = await tx.verifiedReview.findFirst({
            where: { id, companyId: actor.companyId, customerId: customer.id },
          });
        if (!row) throw new NotFoundException();
        const result = await tx.reviewVisibility.update({
          where: { reviewId: id },
          data: { publicConsent },
        });
        await administrativeAudit(
          tx,
          actor.userId,
          'REVIEW',
          id,
          'REVIEW_CONSENT_CHANGED',
          { publicConsent },
          actor.companyId,
        );
        return { publicConsent: result.publicConsent };
      },
    );
  }
  async configure(actor: Operator, input: unknown) {
    const d = object(input, ['publicEnabled']);
    if (typeof d.publicEnabled !== 'boolean') throw new BadRequestException();
    const publicEnabled = d.publicEnabled;
    return this.ops.change(
      { ...actor, requiredCapabilities: [] },
      ['OWNER', 'ADMIN'],
      async (tx) => {
        await assertCompanySettingsAccess(tx,actor.companyId,actor.userId);
        await this.reader(tx, actor, ['OWNER', 'ADMIN']);
        const row = await tx.reviewSettings.upsert({
          where: { companyId: actor.companyId },
          create: { companyId: actor.companyId, publicEnabled },
          update: { publicEnabled },
        });
        await administrativeAudit(
          tx,
          actor.userId,
          'REVIEW_SETTINGS',
          actor.companyId,
          'REVIEW_PUBLICATION_CHANGED',
          { publicEnabled },
          actor.companyId,
        );
        return row;
      },
    );
  }
  async moderate(actor: Operator, id: string, input: unknown) {
    uuid(id);
    const d = object(input, ['textHidden', 'reason']);
    if (typeof d.textHidden !== 'boolean') throw new BadRequestException();
    const textHidden = d.textHidden,
      reason = string(d.reason, 'reason', 300);
    if (hasControlCharacters(reason)) throw new BadRequestException();
    return this.ops.change(
      { ...actor, requiredCapabilities: [] },
      ['OWNER', 'ADMIN'],
      async (tx) => {
        await this.reader(tx, actor, ['OWNER', 'ADMIN']);
        if (
          !(await tx.verifiedReview.findFirst({
            where: { id, companyId: actor.companyId, sale: unitScope(actor) },
          }))
        )
          throw new NotFoundException();
        await tx.reviewVisibility.update({
          where: { reviewId: id },
          data: { textHidden },
        });
        await administrativeAudit(
          tx,
          actor.userId,
          'REVIEW',
          id,
          'REVIEW_TEXT_MODERATED',
          { textHidden, reason },
          actor.companyId,
        );
        return { textHidden };
      },
    );
  }
  async list(actor: Operator, query: Record<string, string> = {}) {
    if (Object.keys(query).some((k) => k !== 'cursor'))
      throw new BadRequestException();
    const cursor = query.cursor ? uuid(query.cursor) : null;
    return this.db.$transaction(
      async (tx) => {
        await this.reader(tx, actor);
        const customer =
            actor.role === 'CLIENT' ? await this.customer(tx, actor) : null,
          where = {
            companyId: actor.companyId,
            ...(customer ? { customerId: customer.id } : unitScope(actor)),
          };
        const previous = cursor
          ? await tx.posSale.findFirst({
              where: { ...where, id: cursor, finalizedAt: { not: null } },
              select: { id: true, finalizedAt: true },
            })
          : null;
        if (cursor && !previous)
          throw new NotFoundException('Cursor inválido.');
        const sales = await tx.posSale.findMany({
            where: {
              ...where,
              finalizedAt: { not: null },
              lines: {
                some: {
                  serviceId: { not: null },
                  completedAt: { not: null },
                  voidedAt: null,
                },
              },
              ...(previous
                ? {
                    OR: [
                      { finalizedAt: { lt: previous.finalizedAt! } },
                      {
                        finalizedAt: previous.finalizedAt,
                        id: { lt: previous.id },
                      },
                    ],
                  }
                : {}),
            },
            orderBy: [{ finalizedAt: 'desc' }, { id: 'desc' }],
            take: 51,
            select: {
              id: true,
              finalizedAt: true,
              verifiedReview: {
                select: {
                  id: true,
                  rating: true,
                  comment: true,
                  createdAt: true,
                  visibility: {
                    select: { publicConsent: true, textHidden: true },
                  },
                },
              },
            },
          }),
          settings = await tx.reviewSettings.findUnique({
            where: { companyId: actor.companyId },
          });
        const statistics = await tx.verifiedReview.aggregate({
            where: {
              companyId: actor.companyId,
              ...(customer
                ? { customerId: customer.id }
                : { sale: unitScope(actor) }),
            },
            _count: true,
            _avg: { rating: true },
          }),
          page = sales.slice(0, 50);
        return {
          publicEnabled: settings?.publicEnabled ?? false,
          statistics: {
            count: statistics._count,
            average: statistics._avg.rating,
          },
          sales: page,
          nextCursor: sales.length > 50 ? page.at(-1)!.id : null,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  /** Personal publication controls never grant access to business data or paid features. */
  async personal(userId: string, query: Record<string, string> = {}) {
    uuid(userId);
    if (Object.keys(query).some((k) => k !== 'cursor'))
      throw new BadRequestException();
    const cursor = query.cursor ? uuid(query.cursor) : null;
    return this.db.$transaction(
      async (tx) => {
        if (
          !(await tx.user.findFirst({ where: { id: userId, isActive: true } }))
        )
          throw new ForbiddenException();
        const where = { customer: { userId } },
          previous = cursor
            ? await tx.verifiedReview.findFirst({
                where: { ...where, id: cursor },
                select: { id: true, createdAt: true },
              })
            : null;
        if (cursor && !previous) throw new NotFoundException();
        const rows = await tx.verifiedReview.findMany({
            where: {
              ...where,
              ...(previous
                ? {
                    OR: [
                      { createdAt: { lt: previous.createdAt } },
                      {
                        createdAt: previous.createdAt,
                        id: { lt: previous.id },
                      },
                    ],
                  }
                : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 51,
            select: {
              id: true,
              rating: true,
              createdAt: true,
              company: { select: { name: true } },
              visibility: { select: { publicConsent: true } },
            },
          }),
          entries = rows.slice(0, 50);
        return {
          entries,
          nextCursor: rows.length > 50 ? entries.at(-1)!.id : null,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  async withdraw(userId: string, id: string) {
    uuid(userId);
    uuid(id);
    return withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          if (
            !(await tx.user.findFirst({
              where: { id: userId, isActive: true },
            }))
          )
            throw new ForbiddenException();
          const review = await tx.verifiedReview.findFirst({
            where: { id, customer: { userId } },
            select: { id: true, companyId: true },
          });
          if (!review) throw new NotFoundException();
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${review.companyId + ':operations'},0))::text`;
          const changed = await tx.reviewVisibility.updateMany({
            where: { reviewId: id, publicConsent: true },
            data: { publicConsent: false },
          });
          if (changed.count)
            await administrativeAudit(
              tx,
              userId,
              'REVIEW',
              id,
              'REVIEW_CONSENT_WITHDRAWN',
              { publicConsent: false },
              review.companyId,
            );
          return { publicConsent: false };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }
  async reputation(slug: string, query: Record<string, string> = {}) {
    if (Object.keys(query).some((k) => k !== 'cursor'))
      throw new BadRequestException();
    const cursor = query.cursor ? uuid(query.cursor) : null;
    return this.db.$transaction(
      async (tx) => {
        const company = await tx.company.findFirst({
          where: {
            slug,
            isActive: true,
            administrativeStatus: 'ACTIVE',
            reviewSettings: { publicEnabled: true },
          },
          select: { id: true, name: true },
        });
        if (!company) throw new NotFoundException();
        try {
          await this.entitlements.assertFeature(company.id, REVIEW_FEATURE, tx);
        } catch (e) {
          if (e instanceof ForbiddenException) throw new NotFoundException();
          throw e;
        }
        const where = {
          companyId: company.id,
          visibility: { publicConsent: true },
        };
        const previous = cursor
          ? await tx.verifiedReview.findFirst({
              where: { ...where, id: cursor },
              select: { id: true, createdAt: true },
            })
          : null;
        if (cursor && !previous)
          throw new NotFoundException('Cursor inválido.');
        const stats = await tx.verifiedReview.aggregate({
            where,
            _count: true,
            _avg: { rating: true },
          }),
          rows = await tx.verifiedReview.findMany({
            where: {
              ...where,
              ...(previous
                ? {
                    OR: [
                      { createdAt: { lt: previous.createdAt } },
                      {
                        createdAt: previous.createdAt,
                        id: { lt: previous.id },
                      },
                    ],
                  }
                : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 21,
            select: {
              id: true,
              rating: true,
              comment: true,
              createdAt: true,
              visibility: { select: { textHidden: true } },
            },
          }),
          page = rows.slice(0, 20);
        return {
          name: company.name,
          count: stats._count,
          average: stats._avg.rating,
          reviews: page.map((r) => ({
            id: r.id,
            rating: r.rating,
            comment: r.visibility?.textHidden ? '' : r.comment,
            textHidden: r.visibility?.textHidden ?? false,
            month: r.createdAt.toISOString().slice(0, 7),
          })),
          nextCursor: rows.length > 20 ? page.at(-1)!.id : null,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
