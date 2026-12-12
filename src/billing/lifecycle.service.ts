import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { GatewayRegistry, gatewayName } from './gateway.provider.js';
import { GatewaysService } from './gateways.service.js';
import { WebhookProcessor } from './webhook-processor.service.js';
import { BillingDomain } from './billing-domain.js';
import type { Payment } from '@prisma/client';
import { withBillingConflictRetry } from './transaction-conflict.js';

const batchLimit = 100;
type ReconciliationTarget = Pick<
  Payment,
  | 'id'
  | 'gateway'
  | 'environment'
  | 'recurring'
  | 'externalPaymentId'
  | 'externalCheckoutId'
> & { externalSubscriptionId: string | null };

@Injectable()
export class LifecycleService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(GatewayRegistry) private readonly registry: GatewayRegistry,
    @Inject(GatewaysService) private readonly gateways: GatewaysService,
    @Inject(WebhookProcessor) private readonly processor: WebhookProcessor,
  ) {}
  async reconcile() {
    let checked = 0,
      failed = 0;
    // One stable payment per recurring contract. A regularization checkout
    // is a separate collection target even when it belongs to that contract.
    const payments = await this.prisma.$queryRaw<ReconciliationTarget[]>`
      WITH targets AS (
        SELECT p.id, p.gateway, p.environment, p.recurring,
          CASE WHEN p.gateway = 'STRIPE' AND p."externalCheckoutId" IS NOT NULL AND
            EXISTS (SELECT 1 FROM public."SaasAmendment" a WHERE a."paymentId" = p.id)
          THEN NULL ELSE p."externalPaymentId" END AS "externalPaymentId",
          p."externalCheckoutId", p."updatedAt",
          CASE WHEN p.recurring THEN s."externalSubscriptionId" END AS "externalSubscriptionId",
          row_number() OVER (
            PARTITION BY CASE WHEN p.recurring AND s."externalSubscriptionId" IS NOT NULL
              THEN s.id ELSE p.id END, (p.recurring AND s."externalSubscriptionId" IS NOT NULL),
              p.gateway, p.environment
            ORDER BY p."createdAt", p.id
          ) AS priority
        FROM public."Payment" p
        LEFT JOIN public."Subscription" s
          ON (s.id, s."companyId", s.gateway, s.environment) =
             (p."subscriptionId", p."companyId", p.gateway, p.environment)
        WHERE p.gateway NOT IN ('MANUAL', 'QA_SIMULATION') AND p.environment IS NOT NULL
          AND (p.status IN ('PENDING', 'OVERDUE', 'FAILED')
            OR (p.recurring AND s.status <> 'CANCELED'))
      )
      SELECT id, gateway, environment, recurring, "externalPaymentId",
        "externalCheckoutId", "externalSubscriptionId"
      FROM targets WHERE priority = 1
      ORDER BY "updatedAt", id LIMIT ${batchLimit}
    `;
    let eventsFailed = 0;
    for (const p of payments) {
      try {
        const gateway = gatewayName(p.gateway);
        const context = await this.gateways.context(gateway, false);
        if (context.environment !== p.environment)
          throw Error('GATEWAY_ENVIRONMENT_MISMATCH');
        const events = await this.registry.get(gateway).reconcile(
          {
            paymentId: p.id,
            externalPaymentId: p.recurring ? null : p.externalPaymentId,
            externalCheckoutId: p.externalCheckoutId,
            externalSubscriptionId: p.externalSubscriptionId,
          },
          context,
        );
        let complete = true;
        for (const event of events) {
          try {
            if (event.environment !== context.environment)
              throw Error('GATEWAY_ENVIRONMENT_MISMATCH');
            await this.processor.processVerified(gateway, event);
          } catch {
            complete = false;
            eventsFailed++;
          }
        }
        if (complete) checked++;
        else failed++;
      } catch {
        failed++;
      }
      await this.prisma.payment.updateMany({
        where: { id: p.id },
        data: { updatedAt: new Date() },
      });
    }
    const now = new Date();
    const result = await withBillingConflictRetry(() =>
      this.prisma.$transaction(
        async (tx) => {
          const elapsed = await tx.subscription.findMany({
            where: {
              gateway: { not: 'QA_SIMULATION' },
              OR: [
                { status: 'TRIALING', trialEndsAt: { lte: now } },
                { status: 'ACTIVE', currentPeriodEnd: { lte: now } },
                {
                  status: 'PAST_DUE',
                  OR: [{ graceEndsAt: { lte: now } }, { graceEndsAt: null }],
                },
              ],
            },
          });
          for (const sub of elapsed) {
            await new BillingDomain().elapsed(tx, sub, now);
          }
          return { expired: elapsed.length, reconciledAt: now };
        },
        { isolationLevel: 'Serializable' },
      ),
    );
    return {
      ...result,
      paymentsChecked: checked,
      paymentsFailed: failed,
      eventsFailed,
      batchLimit,
    };
  }
}
