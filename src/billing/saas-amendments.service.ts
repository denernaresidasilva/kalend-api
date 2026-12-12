import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { administrativeAudit } from '../common/administrative-audit.js';
import {
  boolean,
  integer,
  object,
  string,
  uuid,
} from '../common/validation.js';
import { nextPeriod } from '../common/period.js';
import { assertGrantActor } from './admin-grant.js';
import { entitledWhere } from './commercial-policy.js';
import { GatewaysService } from './gateways.service.js';
import { GatewayRegistry } from './gateway.provider.js';
import { PaymentsService } from './payments.service.js';
import { assertCheckoutCapacity } from './plan-capacity.js';
import {
  preservesPlanBenefits,
  proratedCents,
} from './saas-amendment-policy.js';
import { withBillingConflictRetry } from './transaction-conflict.js';

const minimumStripeBrlCents = 50;

const supportedFeatures = new Set([
  'packages',
  'gift_cards',
  'inventory',
  'booking_widget',
  'advanced_intake',
  'shared_resources',
]);

@Injectable()
export class SaasAmendmentsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(GatewaysService) private readonly gateways: GatewaysService,
    @Inject(GatewayRegistry) private readonly registry: GatewayRegistry,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
  ) {}

  private async paidTerm(
    tx: Prisma.TransactionClient,
    companyId: string,
    now: Date,
  ) {
    const subscription = await tx.subscription.findFirst({
      where: { ...entitledWhere(companyId, now), status: 'ACTIVE' },
      include: { plan: { include: { features: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    if (
      !subscription?.currentPeriodEnd ||
      subscription.currentPeriodEnd <= now ||
      subscription.cancelAtPeriodEnd ||
      subscription.currency !== 'BRL'
    )
      throw new ConflictException('SAAS_PAID_PERIOD_REQUIRED');
    const proof = await tx.paymentEvidence.findFirst({
      where: {
        companyId,
        subscriptionId: subscription.id,
        status: 'APPLIED',
        revokedAt: null,
        startsAt: { lte: now },
        endsAt: subscription.currentPeriodEnd,
        financialReviewRequired: false,
        entitlement: { revokedAt: null },
        payment: {
          status: 'APPROVED',
          paidAt: { not: null },
          refundedAmountCents: 0,
          currency: 'BRL',
        },
      },
      include: { payment: true },
      orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
    });
    if (!proof?.startsAt || !proof.endsAt)
      throw new ConflictException('SAAS_PAID_PERIOD_REQUIRED');
    return {
      subscription,
      start: proof.startsAt,
      end: proof.endsAt,
      basePayment: proof.payment,
    };
  }

  async list(companyId: string) {
    const orders = await this.db.saasAmendment.findMany({
      where: { companyId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
      include: {
        payment: {
          select: {
            status: true,
            checkoutUrl: true,
            creationState: true,
            billingInterval: true,
            refundedAmountCents: true,
          },
        },
      },
    });
    let term;
    try {
      term = await this.paidTerm(this.db, companyId, new Date());
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
    }
    const gateway = await this.gateways.get('STRIPE');
    const canPurchase =
      process.env.SAAS_AMENDMENTS_SANDBOX === 'true' &&
      gateway.configured &&
      gateway.webhookConfigured &&
      gateway.capabilities.checkout &&
      gateway.enabled &&
      gateway.status === 'CONNECTED' &&
      gateway.environment === 'SANDBOX';
    return {
      canPurchase: canPurchase && !!term,
      canChangePlan:
        canPurchase &&
        !!term &&
        !term.subscription.externalSubscriptionId &&
        !term.basePayment.recurring,
      offers: term
        ? await this.db.saasAddonOffer.findMany({
            where: {
              planId: term.subscription.planId,
              billingInterval: term.subscription.billingInterval,
              enabled: true,
            },
            orderBy: { code: 'asc' },
          })
        : [],
      orders,
    };
  }

  async saveOffer(actorId: string, planId: string, input: unknown) {
    const b = object(input, [
      'code',
      'name',
      'resource',
      'featureCode',
      'billingInterval',
      'unitPriceCents',
      'maxQuantity',
      'enabled',
    ]);
    const code = string(b.code, 'code', 64),
      name = string(b.name, 'name', 120);
    if (!/^[a-z][a-z0-9_]*$/.test(code))
      throw new BadRequestException('SAAS_ADDON_CODE_INVALID');
    const resource = b.resource;
    if (
      resource !== 'PROFESSIONALS' &&
      resource !== 'CLIENTS' &&
      resource !== 'UNITS' &&
      resource !== 'FEATURE'
    )
      throw new BadRequestException('SAAS_ADDON_RESOURCE_INVALID');
    const featureCode =
      resource === 'FEATURE' ? string(b.featureCode, 'featureCode') : null;
    if (
      (featureCode && !supportedFeatures.has(featureCode)) ||
      (resource !== 'FEATURE' && b.featureCode != null)
    )
      throw new BadRequestException('SAAS_ADDON_FEATURE_INVALID');
    const billingInterval = b.billingInterval;
    if (billingInterval !== 'MONTHLY' && billingInterval !== 'YEARLY')
      throw new BadRequestException('SAAS_BILLING_INTERVAL_INVALID');
    integer(b.maxQuantity, 'maxQuantity', 1, resource === 'FEATURE' ? 1 : 100);
    integer(b.unitPriceCents, 'unitPriceCents', 1, 10_000_000);
    boolean(b.enabled, 'enabled');
    const terms = {
      name,
      resource,
      featureCode,
      maxQuantity: b.maxQuantity as number,
      unitPriceCents: b.unitPriceCents as number,
      enabled: b.enabled !== false,
    } as const;
    return this.db.$transaction(async (tx) => {
      await assertGrantActor(tx, actorId);
      if (!(await tx.plan.findUnique({ where: { id: planId } })))
        throw new NotFoundException('Plano indisponível.');
      const offer = await tx.saasAddonOffer.upsert({
        where: {
          planId_code_billingInterval: { planId, code, billingInterval },
        },
        create: { ...terms, planId, code, billingInterval },
        update: terms,
      });
      await administrativeAudit(
        tx,
        actorId,
        'PLAN',
        planId,
        'SAAS_ADDON_OFFER_SAVED',
        { code, billingInterval, ...terms },
      );
      return offer;
    });
  }

  private async terms(
    tx: Prisma.TransactionClient,
    companyId: string,
    b: Record<string, unknown>,
    now: Date,
  ) {
    const { subscription, start, end, basePayment } = await this.paidTerm(
      tx,
      companyId,
      now,
    );
    if (+end - +now < 3600000)
      throw new ConflictException('SAAS_TERM_TOO_CLOSE_TO_END');
    const asOf = new Date(Math.max(+start, Math.floor(+now / 60000) * 60000));
    const kind = b.kind;
    if (kind === 'ADDON') {
      const id = uuid(b.offerId);
      const offer = await tx.saasAddonOffer.findFirst({
        where: {
          id,
          planId: subscription.planId,
          billingInterval: subscription.billingInterval,
          enabled: true,
        },
      });
      if (!offer) throw new NotFoundException('Adicional indisponível.');
      integer(b.quantity, 'quantity', 1, offer.maxQuantity);
      const quantity = b.quantity as number;
      const unlimited = {
        PROFESSIONALS: subscription.plan.maxProfessionals === null,
        CLIENTS: subscription.plan.maxClients === null,
        UNITS:
          subscription.plan.maxUnits === null &&
          subscription.plan.features.some(
            (f) => f.code === 'multi_units' && f.enabled,
          ),
        FEATURE: subscription.plan.features.some(
          (f) => f.code === offer.featureCode && f.enabled,
        ),
      };
      if (unlimited[offer.resource])
        throw new ConflictException('SAAS_ADDON_ALREADY_INCLUDED');
      const debitCents = proratedCents(
        offer.unitPriceCents * quantity,
        start,
        end,
        asOf,
      );
      if (debitCents < minimumStripeBrlCents)
        throw new ConflictException('SAAS_AMOUNT_BELOW_GATEWAY_MINIMUM');
      return {
        subscription,
        kind,
        code: offer.code,
        name: offer.name,
        resource: offer.resource,
        featureCode: offer.featureCode,
        quantity,
        startsAt: asOf,
        endsAt: end,
        target: null,
        creditCents: 0,
        debitCents,
      } as const;
    }
    if (kind !== 'UPGRADE' && kind !== 'NEXT_PLAN')
      throw new BadRequestException('SAAS_AMENDMENT_KIND_INVALID');
    if (subscription.externalSubscriptionId || basePayment.recurring)
      throw new ConflictException('SAAS_RECURRING_PLAN_CHANGE_UNAVAILABLE');
    const target = await tx.plan.findFirst({
      where: { id: uuid(b.targetPlanId), isPublic: true, isActive: true },
      include: { features: true },
    });
    if (!target || target.id === subscription.planId)
      throw new NotFoundException('Plano de destino indisponível.');
    const price =
      subscription.billingInterval === 'MONTHLY'
        ? target.monthlyPriceCents
        : target.yearlyPriceCents;
    if (!price || price <= 0)
      throw new ConflictException('SAAS_PLAN_PRICE_UNAVAILABLE');
    if (
      kind === 'UPGRADE' &&
      (price <= basePayment.amountCents ||
        !preservesPlanBenefits(subscription.plan, target))
    )
      throw new ConflictException('SAAS_CHANGE_AT_PERIOD_END_REQUIRED');
    await assertCheckoutCapacity(tx, companyId, target);
    const creditCents =
      kind === 'NEXT_PLAN'
        ? 0
        : proratedCents(basePayment.amountCents, start, end, asOf);
    const debitCents =
      kind === 'NEXT_PLAN' ? price : proratedCents(price, start, end, asOf);
    if (debitCents - creditCents < minimumStripeBrlCents)
      throw new ConflictException('SAAS_AMOUNT_BELOW_GATEWAY_MINIMUM');
    return {
      subscription,
      kind,
      code: target.code,
      name: target.name,
      resource: null,
      featureCode: null,
      quantity: 1,
      startsAt: kind === 'NEXT_PLAN' ? end : asOf,
      endsAt:
        kind === 'NEXT_PLAN'
          ? nextPeriod(end, subscription.billingInterval)
          : end,
      target,
      creditCents,
      debitCents,
    } as const;
  }

  async quote(companyId: string, input: unknown) {
    const b = object(input, ['kind', 'offerId', 'targetPlanId', 'quantity']);
    const { subscription, target, ...quote } = await this.terms(
      this.db,
      companyId,
      b,
      new Date(),
    );
    return {
      ...quote,
      subscriptionId: subscription.id,
      targetPlanId: target?.id ?? null,
      billingInterval: subscription.billingInterval,
      amountCents: quote.debitCents - quote.creditCents,
    };
  }

  async checkout(companyId: string, input: unknown) {
    const b = object(input, [
      'kind',
      'offerId',
      'targetPlanId',
      'quantity',
      'idempotencyKey',
      'expectedAmountCents',
    ]);
    integer(b.expectedAmountCents, 'expectedAmountCents', 1);
    const request = string(b.idempotencyKey, 'idempotencyKey', 128);
    const idempotencyKey = createHash('sha256')
      .update(`${companyId}:saas-amendment:${request}`)
      .digest('hex');
    if (process.env.SAAS_AMENDMENTS_SANDBOX !== 'true')
      throw new ConflictException('SAAS_AMENDMENTS_DISABLED');
    const gateway = await this.gateways.get('STRIPE');
    if (
      !gateway.configured ||
      !gateway.webhookConfigured ||
      !gateway.capabilities.checkout ||
      !gateway.enabled ||
      gateway.status !== 'CONNECTED' ||
      gateway.environment !== 'SANDBOX'
    )
      throw new ConflictException('SAAS_STRIPE_SANDBOX_REQUIRED');
    const context = await this.gateways.context('STRIPE');
    if (context.environment !== 'SANDBOX' || !context.webhookSecret)
      throw new ConflictException('SAAS_STRIPE_SANDBOX_REQUIRED');
    const order = await withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM public."Company" WHERE id = ${companyId}::uuid FOR UPDATE`;
          const prior = await tx.saasAmendment.findFirst({
            where: { companyId, payment: { idempotencyKey } },
            include: {
              payment: true,
              subscription: { select: { planId: true } },
            },
          });
          if (prior) {
            if (
              prior.kind !== b.kind ||
              prior.payment.amountCents !== b.expectedAmountCents ||
              (prior.kind === 'ADDON'
                ? prior.quantity !== b.quantity || prior.offerId !== b.offerId
                : prior.targetPlanId !== b.targetPlanId)
            )
              throw new ConflictException('IDEMPOTENCY_SCOPE_MISMATCH');
            return prior;
          }
          const config = await tx.gatewayConfiguration.findUnique({
            where: { gateway: 'STRIPE' },
          });
          if (
            !config?.enabled ||
            config.environment !== context.environment ||
            config.updatedAt.getTime() !==
              context.configurationVersion?.getTime()
          )
            throw new ConflictException('GATEWAY_CONFIGURATION_CHANGED');
          const { subscription, target, ...terms } = await this.terms(
            tx,
            companyId,
            b,
            new Date(),
          );
          if (terms.debitCents - terms.creditCents !== b.expectedAmountCents)
            throw new ConflictException('CHECKOUT_PRICE_CHANGED');
          if (
            await tx.payment.findFirst({
              where: {
                companyId,
                gateway: { not: 'QA_SIMULATION' },
                OR: [
                  { status: 'PENDING' },
                  {
                    status: { in: ['FAILED', 'OVERDUE'] },
                    amendment: { isNot: null },
                  },
                ],
              },
            })
          )
            throw new ConflictException('CHECKOUT_ALREADY_PENDING');
          if (
            await tx.saasAmendment.findFirst({
              where: {
                subscriptionId: subscription.id,
                endsAt: { gt: new Date() },
                ...(terms.kind === 'ADDON'
                  ? { kind: 'ADDON', code: terms.code }
                  : { kind: terms.kind }),
                payment: { status: 'APPROVED' },
              },
            })
          )
            throw new ConflictException('SAAS_AMENDMENT_ALREADY_PAID');
          const successor =
            terms.kind === 'NEXT_PLAN'
              ? await tx.subscription.create({
                  data: {
                    companyId,
                    planId: target!.id,
                    billingInterval: subscription.billingInterval,
                    expectedAmountCents: terms.debitCents,
                    status: 'PENDING',
                    gateway: 'STRIPE',
                    environment: 'SANDBOX',
                  },
                })
              : null;
          const payment = await tx.payment.create({
            data: {
              companyId,
              subscriptionId: successor?.id ?? subscription.id,
              planId: successor?.planId,
              billingInterval: subscription.billingInterval,
              gateway: 'STRIPE',
              environment: 'SANDBOX',
              amountCents: terms.debitCents - terms.creditCents,
              status: 'PENDING',
              idempotencyKey,
              periodStart: terms.startsAt,
              periodEnd: terms.endsAt,
              description: terms.name,
            },
          });
          return tx.saasAmendment.create({
            data: {
              ...terms,
              companyId,
              subscriptionId: subscription.id,
              paymentId: payment.id,
              targetPlanId: target?.id,
              offerId: terms.kind === 'ADDON' ? uuid(b.offerId) : null,
            },
            include: {
              payment: true,
              subscription: { select: { planId: true } },
            },
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    );
    if (order.payment.status === 'CANCELED')
      throw new ConflictException('CHECKOUT_NO_LONGER_AVAILABLE');
    return this.payments.finishCheckout(
      order.payment,
      this.registry.get('STRIPE'),
      context,
      {
        metadataPlanId: order.payment.planId ?? order.subscription.planId,
        name: order.name,
        expiresAt: new Date(
          Math.min(
            +order.createdAt + 3600000,
            +(order.kind === 'NEXT_PLAN' ? order.startsAt : order.endsAt) -
              60000,
          ),
        ),
      },
    );
  }

  async cancel(companyId: string, id: string) {
    return withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          const order = await tx.saasAmendment.findFirst({
            where: { id, companyId },
            include: { payment: true },
          });
          if (!order) throw new NotFoundException('Alteração não encontrada.');
          if (order.cancellationRequestedAt)
            return { id, endsAt: order.endsAt };
          if (['PENDING', 'FAILED', 'OVERDUE'].includes(order.payment.status)) {
            const result = await tx.payment.updateMany({
              where: {
                id: order.paymentId,
                status: 'PENDING',
                creationState: 'READY',
              },
              data: { status: 'CANCELED' },
            });
            if (!result.count)
              throw new ConflictException('CHECKOUT_RECONCILIATION_REQUIRED');
          }
          if (order.kind === 'NEXT_PLAN' && order.payment.status === 'APPROVED')
            throw new ConflictException('SAAS_PAID_CHANGE_REFUND_REQUIRED');
          await tx.saasAmendment.update({
            where: { id },
            data: { cancellationRequestedAt: new Date() },
          });
          return { id, endsAt: order.endsAt };
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }
}
