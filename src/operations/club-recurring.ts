import {
  BadRequestException,
  ConflictException,
  Controller,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  ServiceUnavailableException,
  type RawBodyRequest,
} from '@nestjs/common';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service.js';
import { GatewayRegistry } from '../billing/gateway.provider.js';
import { checkoutUrl, id, request } from '../billing/adapters/http.js';
import { ClientServiceGatewayService } from './client-service-gateway.service.js';
import { OperationsService, type Operator } from './operations.service.js';
import { entitledWhere } from '../billing/commercial-policy.js';
import { object } from '../common/validation.js';
import { addCycleMonths } from './client-subscription-domain.js';
import { recordSettlement, type Settlement } from './cycle-payment.js';
import { assertCompanySettingsAccess } from '../units/company-settings-access.js';
import type {
  GatewayContext,
  ProviderEvent,
} from '../billing/gateway.types.js';
import { queueCustomerEvent } from './operational-messages.js';

function returnAddress() {
  try {
    const u = new URL(process.env.CLUB_RETURN_URL ?? '');
    if (u.protocol === 'https:' && !u.username && !u.password && !u.hash)
      return u.toString();
  } catch {
    /* missing sandbox URL */
  }
  throw new ServiceUnavailableException('CLUB_RETURN_URL_REQUIRED');
}
@Injectable()
export class ClubRecurring {
  constructor(
    @Inject(PrismaService) private db: PrismaService,
    @Inject(OperationsService) private ops: OperationsService,
    @Inject(ClientServiceGatewayService)
    private merchant: ClientServiceGatewayService,
    @Inject(GatewayRegistry) private registry: GatewayRegistry,
  ) {}
  async offers(actor: Operator) {
    await this.ops.assertRead(actor, ['CLIENT']);
    const { companyId } = actor;
    if (
      process.env.CLUB_SANDBOX_CHECKOUT !== 'true' ||
      !process.env.CLUB_RETURN_URL ||
      !(await this.db.clientServiceGatewayConfiguration.findFirst({
        where: {
          companyId,
          environment: 'SANDBOX',
          lastValidatedAt: { not: null },
        },
      }))
    )
      return [];
    return this.db.posPackageDefinition.findMany({
      where: {
        companyId,
        kind: 'CLUB',
        active: true,
        cycleMonths: 1,
        product: { active: true },
      },
      select: {
        id: true,
        name: true,
        terms: true,
        description: true,
        product: { select: { priceCents: true } },
      },
      take: 200,
    });
  }
  async checkout(
    actor: Operator,
    targetId: string,
    input: unknown,
    enroll = false,
  ) {
    const body = object(input, ['accepted', 'amountCents']);
    if (body.accepted !== true)
      throw new BadRequestException('Confirme a renovação mensal.');
    const { companyId } = actor;
    await this.ops.assertRead(actor, ['CLIENT']);
    const context = await this.merchant.context(companyId, true);
    const back_url = returnAddress();
    const reserved = await this.ops.change(actor, ['CLIENT'], async (tx) => {
      if (
        !(await tx.subscription.findFirst({
          where: {
            ...entitledWhere(companyId),
            plan: { features: { some: { code: 'packages', enabled: true } } },
          },
        }))
      )
        throw new ConflictException('Clubes indisponíveis.');
      let subscriptionId = targetId;
      if (enroll) {
        const customer = await tx.customerProfile.findFirst({
          where: { companyId, userId: actor.userId },
        });
        const definition = await tx.posPackageDefinition.findFirst({
          where: { companyId, id: targetId, kind: 'CLUB', active: true },
        });
        if (!customer || !definition)
          throw new NotFoundException(
            'Cadastro de cliente ou clube indisponível.',
          );
        const key = {
          companyId,
          customerId: customer.id,
          definitionId: targetId,
        };
        const sub = await tx.posClientSubscription.upsert({
          where: { companyId_customerId_definitionId: key },
          create: {
            ...key,
            nextRenewalAt: new Date(),
            status: 'SUSPENDED',
            suspensionReason: 'AWAITING_PAYMENT',
          },
          update: {},
        });
        subscriptionId = sub.id;
      }
      const sub = await tx.posClientSubscription.findFirst({
        where: {
          companyId,
          id: subscriptionId,
          customer: { userId: actor.userId },
        },
        include: {
          customer: true,
          definition: { include: { product: true } },
          agreements: { where: { status: { not: 'CANCELLED' } } },
        },
      });
      if (!sub) throw new NotFoundException();
      const { definition: d } = sub;
      if (
        !d.active ||
        !d.product.active ||
        d.kind !== 'CLUB' ||
        d.cycleMonths !== 1 ||
        !sub.customer.email ||
        sub.status === 'CANCELLED' ||
        sub.suspensionReason === 'MANUAL' ||
        body.amountCents !== d.product.priceCents
      )
        throw new ConflictException('Oferta indisponível ou preço alterado.');
      if (
        await tx.posSale.findFirst({
          where: {
            companyId,
            customerId: sub.customerId,
            status: { in: ['OPEN', 'IN_PROGRESS', 'AWAITING_PAYMENT'] },
            lines: { some: { voidedAt: null, productId: d.productId } },
          },
          select: { id: true },
        })
      )
        throw new ConflictException('Já há uma comanda deste clube no PDV.');
      const current = sub.agreements[0];
      if (current) {
        if (current.status === 'PENDING' && current.checkoutUrl)
          return { checkoutUrl: current.checkoutUrl };
        throw new ConflictException(
          'Renovação já solicitada. Aguarde a conciliação.',
        );
      }
      await tx.clientServiceGatewayConfiguration.findFirstOrThrow({
        where: { companyId, updatedAt: context.configurationVersion },
      });
      const startsAt = new Date(
        Math.max(Date.now() + 300000, +sub.nextRenewalAt),
      );
      const agreement = await tx.clubAgreement.create({
        data: {
          companyId,
          subscriptionId,
          startsAt,
          amountCents: d.product.priceCents,
        },
      });
      await tx.posClientSubscription.update({
        where: { id: subscriptionId },
        data: { renewalMode: 'CARD' },
      });
      return { agreement, email: sub.customer.email, name: d.name };
    });
    if (!reserved.agreement) return reserved;
    const { agreement } = reserved;
    // The provider does not guarantee idempotency on creation. Never issue a second
    // POST after an ambiguous timeout. A signed preapproval can recover the binding.
    const result = await request(
      'https://api.mercadopago.com/preapproval',
      { Authorization: 'Bearer ' + context.credentials },
      'POST',
      {
        reason: reserved.name,
        external_reference: agreement.id,
        payer_email: reserved.email,
        back_url,
        status: 'pending',
        auto_recurring: {
          frequency: 1,
          frequency_type: 'months',
          start_date: agreement.startsAt.toISOString(),
          transaction_amount: agreement.amountCents / 100,
          currency_id: 'BRL',
        },
      },
    );
    const url = checkoutUrl(result.init_point, [
      'mercadopago.com.br',
      'mercadopago.com',
    ]);
    if (!url || result.external_reference !== agreement.id)
      throw new ConflictException('Checkout não confirmado.');
    await this.db.clubAgreement.updateMany({
      where: { companyId, id: agreement.id, status: 'CREATING' },
      data: { status: 'PENDING', externalId: id(result.id), checkoutUrl: url },
    });
    return { checkoutUrl: url };
  }
  private async ownedAgreement(actor: Operator, subscriptionId: string) {
    const { companyId } = actor;
    await this.ops.assertRead(actor, ['CLIENT', 'ADMIN', 'OWNER']);
    if (actor.role !== 'CLIENT')
      await assertCompanySettingsAccess(this.db, companyId, actor.userId);
    const a = await this.db.clubAgreement.findFirst({
      where: {
        companyId,
        subscriptionId,
        status: { not: 'CANCELLED' },
        subscription:
          actor.role === 'CLIENT' ? { customer: { userId: actor.userId } } : {},
      },
    });
    if (!a) throw new NotFoundException('Autorização não localizada.');
    return a;
  }
  // Recover a missed notification by reading only the selected merchant's resources.
  async sync(actor: Operator, subscriptionId: string) {
    const a = await this.ownedAgreement(actor, subscriptionId);
    const { companyId } = actor;
    const c = await this.merchant.context(companyId);
    const provider = this.registry.get('MERCADO_PAGO');
    let externalId = a.externalId;
    if (!externalId) {
      const found = await request(
        'https://api.mercadopago.com/preapproval/search?external_reference=' +
          a.id,
        { Authorization: 'Bearer ' + c.credentials },
      );
      const matches = Array.isArray(found.results)
        ? found.results.filter(
            (r: { external_reference?: string }) =>
              r.external_reference === a.id,
          )
        : [];
      if (matches.length !== 1 || found.paging?.total > 1)
        throw new ConflictException(
          'Autorização ainda não confirmada. Não repita a contratação.',
        );
      externalId = id(matches[0].id);
    }
    if (!/^[a-zA-Z0-9_-]+$/.test(externalId))
      throw new ConflictException('Identificador de contrato inválido.');
    const current = await provider.getSubscription!(externalId, c);
    if (
      current.externalReference !== a.id ||
      current.externalSubscriptionId !== externalId
    )
      throw new ConflictException('Contrato divergente.');
    await this.apply(companyId, c, current);
    if (current.status !== 'ACTIVE') return { checked: 0 };
    const response = await request(
      'https://api.mercadopago.com/authorized_payments/search?preapproval_id=' +
        externalId +
        '&limit=100',
      { Authorization: 'Bearer ' + c.credentials },
    );
    if (
      !Array.isArray(response.results) ||
      response.paging?.total > 100 ||
      response.results.length > 100
    )
      throw new ConflictException('Histórico de faturas incompleto.');
    type Invoice = {
      preapproval_id: string;
      payment?: { id?: string };
      debit_date: string;
    };
    const rows: Invoice[] = response.results;
    let checked = 0;
    for (const row of rows.sort(
      (x, y) => Date.parse(x.debit_date) - Date.parse(y.debit_date),
    )) {
      if (row.preapproval_id !== externalId)
        throw new ConflictException('Fatura de outro contrato.');
      if (!row.payment?.id) continue;
      const paymentId = id(row.payment.id);
      const event = await provider.getPayment(paymentId, c);
      if (
        event.externalPaymentId !== paymentId ||
        event.externalReference !== a.id
      )
        throw new ConflictException('Pagamento divergente.');
      await this.apply(companyId, c, {
        ...event,
        externalSubscriptionId: externalId,
        type: 'subscription_authorized_payment',
        periodStart: row.debit_date,
      });
      checked++;
    }
    return { checked };
  }
  async stop(actor: Operator, subscriptionId: string) {
    const { companyId } = actor;
    const a = await this.ownedAgreement(actor, subscriptionId);
    if (!a.externalId)
      throw new ConflictException('Consulte a autorização antes de cancelar.');
    const c = await this.merchant.context(companyId);
    const provider = this.registry.get('MERCADO_PAGO');
    const before = await provider.getSubscription!(a.externalId, c);
    if (
      before.externalReference !== a.id ||
      before.externalSubscriptionId !== a.externalId
    )
      throw new ConflictException('Contrato divergente.');
    if (before.status !== 'CANCELED')
      await provider.cancelSubscription!(a.externalId, c, false);
    const event = await provider.getSubscription!(a.externalId, c);
    if (event.status !== 'CANCELED')
      throw new ConflictException('Cancelamento pendente.');
    await this.apply(companyId, c, event);
    return { cancelled: true };
  }
  async webhook(companyId: string, r: RawBodyRequest<Request>) {
    const c = await this.merchant.context(companyId);
    if (!r.rawBody) throw new BadRequestException();
    const events = await this.registry
      .get('MERCADO_PAGO')
      .verifyWebhook(r.rawBody, r.headers, c, r.query);
    for (const event of events) await this.apply(companyId, c, event);
    return { received: true };
  }
  async apply(companyId: string, c: GatewayContext, e: ProviderEvent) {
    if (e.environment !== c.environment || !e.externalSubscriptionId)
      throw new BadRequestException('Contrato ausente.');
    const externalId = e.externalSubscriptionId;
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${companyId + ':operations'},0))::text`;
      if (
        !(await tx.clientServiceGatewayConfiguration.findFirst({
          where: { companyId, updatedAt: c.configurationVersion },
        }))
      )
        throw new ConflictException('Configuração alterada.');
      if ('kind' in e) {
        const a = await tx.clubAgreement.findFirst({
          where: { companyId, externalId },
        });
        const row =
          a ??
          (await tx.clubAgreement.findFirst({
            where: {
              companyId,
              externalId: null,
              status: 'CREATING',
              id: e.externalReference ?? '',
            },
          }));
        if (!row || row.id !== e.externalReference)
          throw new ConflictException('Contrato divergente.');
        if (
          row.status === 'CANCELLED' ||
          (e.status === 'PENDING' && row.status === 'ACTIVE')
        )
          return;
        const cancelled = e.status === 'CANCELED';
        await tx.clubAgreement.update({
          where: { id: row.id },
          data: {
            externalId,
            status: cancelled ? 'CANCELLED' : e.status,
            checkoutUrl: e.status === 'PENDING' ? undefined : null,
          },
        });
        if (cancelled)
          await tx.posClientSubscription.update({
            where: { id: row.subscriptionId },
            data: { renewalMode: 'MANUAL_PDV' },
          });
        return;
      }
      const a = await tx.clubAgreement.findFirst({
        where: { companyId, externalId },
        include: {
          subscription: {
            include: {
              company: { select: { timezone: true } },
              customer: true,
              definition: true,
            },
          },
        },
      });
      if (
        !a ||
        a.id !== e.externalReference ||
        e.amountCents !== a.amountCents ||
        e.currency !== 'BRL'
      )
        throw new ConflictException('Cobrança divergente.');
      const sub = a.subscription;
      const reference = c.environment + ':' + e.externalPaymentId;
      const old = await tx.clientCyclePayment.findFirst({
        where: {
          companyId,
          channel: 'MERCADO_PAGO',
          reference,
          cycle: { subscriptionId: sub.id },
        },
      });
      if (
        !old &&
        (e.status === 'APPROVED' || e.status === 'PENDING') &&
        sub.renewalMode !== 'CARD'
      )
        throw new ConflictException(
          'Cobrança após cancelamento requer revisão.',
        );
      if (
        old &&
        !old.paidAt &&
        e.status === 'APPROVED' &&
        (a.status !== 'ACTIVE' || sub.renewalMode !== 'CARD')
      )
        throw new ConflictException('A autorização foi encerrada.');
      let cycleId = old?.cycleId;
      if (!cycleId && e.type !== 'subscription_authorized_payment')
        throw new ConflictException('Aguardando fatura verificada.');
      if (!cycleId) {
        const debit = new Date(e.periodStart ?? '');
        const start = new Date(Math.max(+a.startsAt, +sub.nextRenewalAt));
        if (
          a.status !== 'ACTIVE' ||
          !Number.isFinite(+debit) ||
          Math.abs(+debit - +start) > 3 * 86400000 ||
          +debit > Date.now() + 86400000
        )
          throw new ConflictException('Competência não confirmada.');
        const ordinal = sub.fundedCycles + 1;
        const dates = {
          startsAt: start,
          endsAt: addCycleMonths(start, 1, sub.company.timezone),
        };
        const cycle = await tx.posClientSubscriptionCycle.upsert({
          where: {
            subscriptionId_ordinal: { subscriptionId: sub.id, ordinal },
          },
          create: { companyId, subscriptionId: sub.id, ordinal, ...dates },
          update: { ...dates },
        });
        cycleId = cycle.id;
      }
      const owner = await tx.membership.findFirstOrThrow({
        where: { companyId, isActive: true, role: 'OWNER' },
      });
      if (
        ![
          'REFUNDED',
          'FAILED',
          'OVERDUE',
          'CANCELED',
          'PENDING',
          'APPROVED',
        ].includes(e.status)
      )
        throw new ConflictException('Estado desconhecido.');
      if (
        e.status === 'REFUNDED' &&
        (!e.refundedAmountCents || e.refundedAmountCents > e.amountCents)
      )
        throw new ConflictException('Valor estornado inválido.');
      const status: Settlement['status'] =
        e.status === 'REFUNDED'
          ? (e.refundedAmountCents ?? 0) >= e.amountCents
            ? 'REFUNDED'
            : 'REFUND_REVIEW'
          : e.status === 'FAILED' || e.status === 'OVERDUE'
            ? 'DECLINED'
            : e.status === 'CANCELED'
              ? 'CANCELLED'
              : e.status === 'PENDING'
                ? e.processing
                  ? 'PROCESSING'
                  : 'PENDING'
                : 'APPROVED';
      const p = await recordSettlement(
        tx,
        {
          companyId,
          userId: owner.userId,
          membershipId: owner.id,
          role: owner.role,
        },
        cycleId,
        {
          reference,
          amountCents: e.amountCents,
          currency: e.currency,
          status,
          refundedCents: e.refundedAmountCents,
        },
      );
      if (p.status === 'DECLINED' && sub.customer.userId) {
        await tx.notification.createMany({
          data: [
            {
              companyId,
              userId: sub.customer.userId,
              sourceKey: 'declined:' + p.id,
              type: 'CLIENT_SUBSCRIPTION_RENEWAL',
              title: 'Pagamento recusado',
              message:
                'Confira o cartão e a renovação do clube ' +
                sub.definition.name +
                '.',
              actionUrl: '/painel/cliente',
              actionLabel: 'Ver clube',
            },
          ],
          skipDuplicates: true,
        });
        await queueCustomerEvent(
          tx,
          companyId,
          sub.customerId,
          'OP_CLIENT_SUBSCRIPTION_DECLINED',
          p.id,
          { __clientCycleId: cycleId, servico: sub.definition.name },
        );
      }
    });
  }
}
@Controller('webhooks/client-services')
export class ClubWebhookController {
  constructor(@Inject(ClubRecurring) private recurring: ClubRecurring) {}
  @Post(':companyId') receive(
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
    @Req() r: RawBodyRequest<Request>,
  ) {
    return this.recurring.webhook(companyId, r);
  }
}
