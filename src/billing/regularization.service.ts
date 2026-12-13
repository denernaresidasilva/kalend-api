import { assertAdministrativeAccess } from './company-policy.js';
import { recoverySubscription } from './recovery-policy.js';
import type { MembershipRole } from '@prisma/client';
import type {
  CommercialTrial,
  CommercialFinancial,
  CommercialContext,
} from './regularization.types.js';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { object, boolean } from '../common/validation.js';
import { PlansService } from '../plans/plans.service.js';
import { GatewaysService } from './gateways.service.js';
import { GatewayRegistry, gatewayName } from './gateway.provider.js';
import {
  entitledWhere,
  suspendIfUnentitled,
  effectiveAccessStatus,
} from './commercial-policy.js';
@Injectable()
export class RegularizationService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PlansService) private readonly plans: PlansService,
    @Inject(GatewaysService) private readonly gateways: GatewaysService,
    @Inject(GatewayRegistry) private readonly registry: GatewayRegistry,
  ) {}
  withoutCompany(systemRole: 'SUPER_ADMIN' | 'USER') {
    return {
      serverNow: new Date().toISOString(),
      context: {
        systemRole,
        role: null,
        commercialApplicable: false,
      } satisfies CommercialContext,
      companyId: null,
      accessAllowed: false,
      status: 'NOT_APPLICABLE',
      accessStatus: 'NOT_APPLICABLE',
      revalidateAfterMs: 15000,
      reason: null,
      trialExpired: false,
      trial: {
        active: false,
        endsAt: null,
        expired: false,
        remainingDays: 0,
      } satisfies CommercialTrial,
      financial: {
        requiresAction: false,
        status: null,
        paymentStatus: null,
      } satisfies CommercialFinancial,
      subscription: null,
      plans: [],
      gateways: [],
      pendingCheckout: null,
    };
  }
  async get(companyId: string, role: MembershipRole = 'OWNER',
    managesBilling = ['OWNER', 'ADMIN'].includes(role),
  ) {
    assertAdministrativeAccess(await this.prisma.company.findUnique({ where: { id: companyId } }));
    const now = new Date();
    const current = await this.prisma.subscription.findFirst({
      where: entitledWhere(companyId, now),
      include: { plan: true },
      orderBy: { createdAt: 'desc' },
    });
    const last =
      current ??
      (await this.prisma.subscription.findFirst({
        where: { companyId, status: { not: 'PENDING' } },
        include: { plan: true },
        orderBy: { createdAt: 'desc' },
      }));
    const trialExpired =
      !!last?.trialEndsAt &&
      last.trialEndsAt <= now &&
      ['TRIALING', 'EXPIRED'].includes(last.status);
    const trialActive =
      last?.status === 'TRIALING' &&
      !!last.trialEndsAt &&
      last.trialEndsAt > now;
    const deadline =
      current?.status === 'TRIALING'
        ? current.trialEndsAt
        : current?.status === 'ACTIVE'
          ? current.currentPeriodEnd
          : current?.status === 'PAST_DUE'
            ? current.graceEndsAt
            : null;
    const recovery = managesBilling ? await recoverySubscription(this.prisma, companyId) : null;
    const recoveryGateway = recovery?.environment && recovery.gateway !== 'MANUAL' && recovery.gateway !== 'QA_SIMULATION'
      ? { provider: recovery.gateway, environment: recovery.environment } : null;
    const latestPayment = last
      ? await this.prisma.payment.findFirst({
          where: { companyId, subscriptionId: last.id, OR: [
            { amendment: null }, { amendment: { kind: 'NEXT_PLAN' } },
          ] },
          select: { status: true },
          orderBy: { createdAt: 'desc' },
        })
      : null;
    const configured = managesBilling ? await this.gateways.list() : [];
    const available = configured.filter((g) => g.enabled && g.status === 'CONNECTED');
    const canCancelAtPeriodEnd = managesBilling && last?.status === 'ACTIVE' &&
      !!last.currentPeriodEnd && last.currentPeriodEnd > now && !last.cancelAtPeriodEnd &&
      (!last.externalSubscriptionId || configured.some(g =>
        g.gateway === last.gateway && g.environment === last.environment &&
        g.configured && g.capabilities.cancelAtPeriodEnd,
      ));
    const pending = managesBilling
      ? await this.prisma.payment.findFirst({
          where: { companyId, status: 'PENDING', gateway: { not: 'QA_SIMULATION' } },
          select: {
            id: true,
            planId: true,
            gateway: true,
            billingInterval: true,
            checkoutUrl: true,
            creationState: true,
          },
          orderBy: { createdAt: 'desc' },
        })
      : null;
    const enrollment = managesBilling && (!last || trialExpired)
      ? await this.prisma.publicSignupConsent.findFirst({
          where: { companyId, signupPlanId: { not: null } },
          select: { signupPlanId: true, trialEndAction: true, checkoutTarget: true },
        })
      : null;
    return {
      serverNow: now.toISOString(),
      context: {
        systemRole: 'USER',
        role,
        commercialApplicable: true,
      } satisfies CommercialContext,
      trial: {
        active: trialActive,
        endsAt: last?.trialEndsAt ?? null,
        expired: trialExpired,
        remainingDays: trialActive
          ? Math.ceil((last!.trialEndsAt!.getTime() - now.getTime()) / 86400000)
          : 0,
      } satisfies CommercialTrial,
      financial: {
        requiresAction: !current && !trialExpired,
        status: last?.status ?? null,
        paymentStatus: latestPayment?.status ?? null,
      } satisfies CommercialFinancial,
      companyId,
      billingManagementAllowed: managesBilling,
      accessAllowed: !!current,
      accessStatus: effectiveAccessStatus(current, last, now),
      // Browser timers only request a new authoritative decision; they never grant access.
      revalidateAfterMs: deadline
        ? Math.max(1, Math.min(15000, deadline.getTime() - now.getTime()))
        : 5000,
      status: trialExpired
        ? 'TRIAL_EXPIRED'
        : (last?.status ?? 'NO_SUBSCRIPTION'),
      reason: current
        ? null
        : trialExpired
          ? 'TRIAL_EXPIRED'
          : 'PAYMENT_REQUIRED',
      trialExpired,
      ...(enrollment ? { recommendedPlanId: enrollment.signupPlanId, trialEndAction: enrollment.trialEndAction, checkoutTarget: enrollment.checkoutTarget } : {}),
      recoverySubscriptionId: recovery?.id ?? null,
      recoveryQuote: recovery && recoveryGateway && recovery.expectedAmountCents !== null
        ? { ...recoveryGateway, planId: recovery.planId,
            planName: last?.id === recovery.id ? last.plan.name : null,
            billingInterval: recovery.billingInterval,
            amountCents: recovery.expectedAmountCents }
        : null,
      subscription: last
        ? {
            id: last.id,
            status: last.status,
            planId: last.planId,
            planName: last.plan.name,
            billingInterval: last.billingInterval,
            trialStartedAt: last.trialStartedAt,
            trialEndsAt: last.trialEndsAt,
            currentPeriodEnd: last.currentPeriodEnd,
            graceEndsAt: last.graceEndsAt,
            cancelAtPeriodEnd: last.cancelAtPeriodEnd,
            canCancelAtPeriodEnd,
          }
        : null,
      plans: managesBilling ? await this.plans.findPublic() : [],
      gateways: available.map((g) => ({
        provider: g.gateway,
        environment: g.environment,
        capabilities: g.capabilities,
      })),
      pendingCheckout: pending,
    };
  }
  async cancel(companyId: string, subscriptionId: string, input: unknown) {
    const d = object(input, ['atPeriodEnd']);
    boolean(d.atPeriodEnd, 'atPeriodEnd');
    const atPeriodEnd = d.atPeriodEnd === true;
    const sub = await this.prisma.subscription.findFirst({
      where: { id: subscriptionId, companyId },
    });
    if (!sub) throw new NotFoundException('Assinatura não encontrada.');
    if (sub.status === 'CANCELED') return { id: sub.id, status: sub.status };
    if (atPeriodEnd && sub.cancelAtPeriodEnd)
      return { id: sub.id, status: sub.status, cancelAtPeriodEnd: true, currentPeriodEnd: sub.currentPeriodEnd };
    if (
      atPeriodEnd &&
      (sub.status !== 'ACTIVE' || !sub.currentPeriodEnd || sub.currentPeriodEnd <= new Date())
    )
      throw new BadRequestException('SUBSCRIPTION_HAS_NO_CURRENT_PERIOD');
    if (!atPeriodEnd && sub.currentPeriodEnd && sub.currentPeriodEnd > new Date() &&
      await this.prisma.saasAmendment.count({ where: {
        companyId, subscriptionId: sub.id, endsAt: { gt: new Date() },
        payment: { status: { in: ['PENDING', 'APPROVED'] } },
      } }))
      throw new BadRequestException('SAAS_AMENDMENT_PERIOD_IN_PROGRESS');
    if (sub.externalSubscriptionId) {
      const gateway = gatewayName(sub.gateway),
        provider = this.registry.get(gateway),
        context = await this.gateways.context(gateway, false);
      if (context.environment !== sub.environment)
        throw new BadRequestException('GATEWAY_ENVIRONMENT_MISMATCH');
      if (
        !provider.cancelSubscription ||
        (atPeriodEnd && !provider.capabilities.cancelAtPeriodEnd)
      )
        throw new BadRequestException('GATEWAY_CAPABILITY_UNAVAILABLE');
      await this.prisma.subscription.update({
        where: { id: sub.id },
        data: { cancellationRequestedAt: new Date() },
      });
      await provider.cancelSubscription(
        sub.externalSubscriptionId,
        context,
        atPeriodEnd,
      );
    }
    return this.prisma.$transaction(
      async (tx) => {
        const now = new Date();
        const updated = await tx.subscription.update({
          where: { id: sub.id },
          data: {
            cancellationRequestedAt: now,
            cancelAtPeriodEnd: atPeriodEnd,
            ...(atPeriodEnd
              ? {}
              : { status: 'CANCELED', canceledAt: now, endedAt: now }),
          },
          select: {
            id: true,
            status: true,
            cancelAtPeriodEnd: true,
            currentPeriodEnd: true,
          },
        });
        if (!atPeriodEnd) await suspendIfUnentitled(tx, companyId, now);
        return updated;
      },
      { isolationLevel: 'Serializable' },
    );
  }
}
