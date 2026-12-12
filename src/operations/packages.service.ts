import {assertCompanySettingsAccess} from '../units/company-settings-access.js';
import {unitScope,unitHashInput,assertNewUnitOperation} from '../units/unit-domain.js';
import {professionalUnitScope} from '../units/unit-catalog.js';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { OperationsService, type Operator } from './operations.service.js';
import { object, integer, string, uuid } from '../common/validation.js';
import { releasePackageUses, assertPackageSaleable } from './package-domain.js';
import { reconcileCommissions } from './commission-domain.js';
import { queueCustomerEvent } from './operational-messages.js';
import { netReceived, proportionFloor } from './pos-domain.js';
import { reverseLoyalty } from './loyalty-domain.js';
@Injectable()
export class PackagesService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(OperationsService) private readonly ops: OperationsService,
    @Inject(EntitlementsService)
    private readonly entitlements: EntitlementsService,
  ) {}
  async status(actor: Operator) {
    await this.ops.assertRead(actor,['OWNER','ADMIN','RECEPTIONIST']);
    const sub = await this.entitlements.current(actor.companyId);
    return {
      entitled: sub.plan.features.some(
        (f) => f.code === 'packages' && f.enabled,
      ),
      recurringExternalStatus: 'DEPENDENCIA_EXTERNA',
    };
  }
  async definitions(actor: Operator) {
    await this.ops.assertRead(actor,['OWNER','ADMIN','RECEPTIONIST']);
    return this.db.posPackageDefinition.findMany({
      where: { companyId: actor.companyId },
      include: {
        product: { select: { id: true, priceCents: true } },
        services: {
          include: {
            service: { select: { name: true } },
            professionals: { select: { professionalId: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }
  async create(actor: Operator, input: unknown) {
    const b = object(input, [
      'name',
      'description',
      'priceCents',
      'validityDays',
      'terms',
      'services',
      'kind',
      'cycleMonths',
      'discountBps',
      'loyaltyBonusPoints',
      'renewalMode',
    ]);
    const kind = b.kind ?? 'PACKAGE';
    if (kind !== 'PACKAGE' && kind !== 'CLUB')
      throw new BadRequestException('Tipo de oferta inválido.');
    if (b.renewalMode !== undefined && b.renewalMode !== 'MANUAL_PDV')
      throw new ServiceUnavailableException(
        'MERCHANT_RECURRING_NOT_HOMOLOGATED',
      );
    if (kind === 'CLUB') {
      integer(b.cycleMonths, 'cycleMonths', 1, 12);
      integer(b.discountBps ?? 0, 'discountBps', 0, 10000);
      integer(b.loyaltyBonusPoints ?? 0, 'loyaltyBonusPoints', 0, 10000);
    } else if (
      b.cycleMonths !== undefined ||
      Number(b.discountBps ?? 0) !== 0 ||
      Number(b.loyaltyBonusPoints ?? 0) !== 0
    )
      throw new BadRequestException('Benefícios recorrentes exigem clube.');
    const name = string(b.name, 'name', 120),
      description = string(b.description, 'description', 2000),
      terms = string(b.terms, 'terms', 2000);
    integer(b.priceCents, 'priceCents', 1, 100000000);
    integer(b.validityDays, 'validityDays', 1, 3650);
    if (
      !Array.isArray(b.services) ||
      (!b.services.length && kind !== 'CLUB') ||
      b.services.length > 20
    )
      throw new BadRequestException('Informe até 20 serviços.');
    if (
      kind === 'CLUB' &&
      !b.services.length &&
      !Number(b.discountBps ?? 0) &&
      !Number(b.loyaltyBonusPoints ?? 0)
    )
      throw new BadRequestException('Clube exige sessões ou benefícios.');
    const items = b.services.map((raw) => {
      const i = object(raw, ['serviceId', 'sessions', 'professionalIds']);
      integer(i.sessions, 'sessions', 1, 100);
      if (!Array.isArray(i.professionalIds) || i.professionalIds.length > 100)
        throw new BadRequestException('Profissionais inválidos.');
      return {
        serviceId: uuid(i.serviceId),
        sessions: i.sessions as number,
        professionalIds: [...new Set(i.professionalIds.map(uuid))],
      };
    });
    if (
      new Set(items.map((i) => i.serviceId)).size !== items.length ||
      items.reduce((n, i) => n + i.sessions, 0) > 100
    )
      throw new BadRequestException(
        'Serviços duplicados ou mais de 100 sessões.',
      );
    return this.ops.change(actor, ['OWNER', 'ADMIN'], async (tx) => {
      await assertCompanySettingsAccess(tx,actor.companyId,actor.userId);
      await this.entitlements.assertFeature(actor.companyId, 'packages', tx);
      if (
        (await tx.posPackageDefinition.count({
          where: { companyId: actor.companyId, active: true },
        })) >= 200
      )
        throw new ConflictException(
          'Limite de 200 definições de pacotes ativas.',
        );
      const snapshots = [];
      for (const i of items) {
        const service = await tx.service.findFirst({
          where: { id: i.serviceId, companyId: actor.companyId, active: true },
        });
        if (!service) throw new NotFoundException('Serviço não encontrado.');
        if (i.professionalIds.length) {
          const eligible = await tx.professionalProfile.count({
            where: {
              companyId: actor.companyId,
              id: { in: i.professionalIds },
              active: true,
              membership: {
                isActive: true,
                role: { in: ['OWNER', 'ADMIN', 'PROFESSIONAL'] },
              },
              services: { some: { serviceId: service.id } },
            },
          });
          if (eligible !== i.professionalIds.length)
            throw new BadRequestException(
              'Profissional não habilitado no serviço.',
            );
        }
        snapshots.push({ ...i, listPriceCents: service.priceCents });
      }
      if (
        kind === 'CLUB' &&
        Number(b.loyaltyBonusPoints ?? 0) > 0 &&
        !(await tx.posLoyaltySettings.findFirst({
          where: { companyId: actor.companyId, enabled: true },
        }))
      )
        throw new ConflictException(
          'Ative a fidelidade antes de oferecer pontos adicionais.',
        );
      const product = await tx.posProduct.create({
        data: {
          companyId: actor.companyId,
          name: (kind === 'CLUB' ? 'Clube: ' : 'Pacote: ') + name,
          priceCents: b.priceCents as number,
        },
      });
      const definition = await tx.posPackageDefinition.create({
        data: {
          companyId: actor.companyId,
          productId: product.id,
          name,
          description,
          validityDays: b.validityDays as number,
          kind,
          cycleMonths: kind === 'CLUB' ? (b.cycleMonths as number) : null,
          discountBps: Number(b.discountBps ?? 0),
          loyaltyBonusPoints: Number(b.loyaltyBonusPoints ?? 0),
          terms,
        },
      });
      for (const i of snapshots) {
        const item = await tx.posPackageService.create({
          data: {
            companyId: actor.companyId,
            definitionId: definition.id,
            serviceId: i.serviceId,
            sessions: i.sessions,
            listPriceCents: i.listPriceCents,
          },
        });
        if (i.professionalIds.length)
          await tx.posPackageProfessional.createMany({
            data: i.professionalIds.map((professionalId) => ({
              companyId: actor.companyId,
              packageServiceId: item.id,
              professionalId,
            })),
          });
      }
      await tx.posAudit.create({
        data: {
          companyId: actor.companyId,
          actorId: actor.userId,
          action: 'PACKAGE_DEFINED',
          detail: { definitionId: definition.id, productId: product.id },
        },
      });
      return { ...definition, productId: product.id };
    });
  }
  async deactivate(actor: Operator, id: string) {
    return this.ops.change(actor, ['OWNER', 'ADMIN'], async (tx) => {
      await assertCompanySettingsAccess(tx,actor.companyId,actor.userId);
      const row = await tx.posPackageDefinition.findFirst({
        where: { id, companyId: actor.companyId },
      });
      if (!row) throw new NotFoundException();
      if(row.kind==='CLUB'&&await tx.posClientSubscription.findFirst({where:{companyId:actor.companyId,definitionId:id,renewalMode:'CARD'}}))throw new ConflictException('Encerre os contratos de cobrança automática antes de desativar o clube.');
      await tx.posProduct.update({
        where: { id: row.productId },
        data: { active: false },
      });
      const result = await tx.posPackageDefinition.update({
        where: { id },
        data: { active: false },
      });
      await tx.posAudit.create({
        data: {
          companyId: actor.companyId,
          actorId: actor.userId,
          action: 'PACKAGE_DEACTIVATED',
          detail: { definitionId: id },
        },
      });
      return result;
    });
  }
  async wallets(actor: Operator, own = false, customerIdValue?: unknown) {
    await this.ops.assertRead(actor,own?['CLIENT']:['OWNER','ADMIN','RECEPTIONIST']);
    const customer = own
      ? await this.db.customerProfile.findFirst({
          where: { companyId: actor.companyId, userId: actor.userId },
        })
      : null;
    if (own && !customer) return [];
    const rows = await this.db.posPackageWallet.findMany({
      where: {
        companyId: actor.companyId,
        ...(own
          ? { customerId: customer!.id }
          : customerIdValue
            ? { customerId: uuid(customerIdValue) }
            : {sourceSale:unitScope(actor)}),
      },
      include: {
        subscriptionCycle: {
          select: {
            status: true,
            startsAt: true,
            endsAt: true,
            subscription: { select: { status: true, suspensionReason: true } },
          },
        },
        payment:{select:{refundedCents:true}},
        sourceSale: {
          select: {
            totalCents: true,
            payments: { select: { amountCents: true } },
            refunds: { select: { amountCents: true } },
          },
        },
        definition: {
          select: {
            name: true,
            terms: true,
            refundPolicy: true,
            kind: true,
            cycleMonths: true,
            discountBps: true,
            loyaltyBonusPoints: true,
          },
        },
        customer: { select: { id: true, name: true } },
        sessions: { include: { service: { select: { name: true } } } },
        movements: {
          select: {
            id: true,
            type: true,
            units: true,
            reason: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'desc' },
          take: 100,
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return rows.map((w) => {
      const {sourceSale: _fundingSource,...visible}=w;
      const now = new Date(),
        cycleUsable =
          !w.subscriptionCycle ||
          (w.subscriptionCycle.status === 'PAID' &&
            w.subscriptionCycle.subscription.status !== 'SUSPENDED'),
        periodActive = !w.validFrom || w.validFrom <= now,
        usable =
          w.status === 'ACTIVE' &&
          w.expiresAt > now &&
          cycleUsable &&
          periodActive;
      const sourceNet = !w.sourceSale ? 0 : Math.max(
          0,
          Math.min(
            w.sourceSale.totalCents,
            netReceived(w.sourceSale.payments, w.sourceSale.refunds),
          ),
        ),
        fundedCents = !w.sourceSale ? (w.payment?w.originalCents-w.payment.refundedCents:0) : w.sourceSale.totalCents
          ? proportionFloor(w.originalCents, sourceNet, w.sourceSale.totalCents)
          : 0,
        consumedValue = w.sessions
          .filter((s) => s.state === 'CONSUMED')
          .reduce((n, s) => n + s.valueCents, 0);
      return {
        ...visible,
        status:
          w.status === 'ACTIVE' && w.expiresAt <= new Date()
            ? 'EXPIRED'
            : w.status === 'ACTIVE' && !periodActive
              ? 'SCHEDULED'
              : w.status === 'ACTIVE' && !cycleUsable
                ? 'PAUSED'
                : w.status,
        fundedCents,
        recoveryCents: Math.max(0, consumedValue - fundedCents),
        usable,
        available: usable
          ? w.sessions.filter((s) => s.state === 'AVAILABLE').length
          : 0,
        reserved: w.sessions.filter((s) => s.state === 'RESERVED').length,
        consumed: w.sessions.filter((s) => s.state === 'CONSUMED').length,
      };
    });
  }
  async sell(actor: Operator, input: unknown) {
    const b = object(input, ['definitionId', 'customerId', 'idempotencyKey']),
      definitionId = uuid(b.definitionId),
      customerId = uuid(b.customerId),
      key = uuid(b.idempotencyKey),
      requestHash = createHash('sha256')
        .update(
          JSON.stringify(unitHashInput(actor,{ purpose: 'PACKAGE', definitionId, customerId })),
        )
        .digest('hex');
    return this.ops.change(
      actor,
      ['OWNER', 'ADMIN', 'RECEPTIONIST'],
      async (tx) => {
        await this.entitlements.assertFeature(actor.companyId, 'packages', tx);
        const old = await tx.posSale.findUnique({
          where: {
            companyId_idempotencyKey: {
              companyId: actor.companyId,
              idempotencyKey: key,
            },
          },
        });
        if (old) {
          if (old.requestHash !== requestHash)
            throw new ConflictException('Chave já utilizada.');
          return this.ops.sale(tx, actor, old.id);
        }
        await assertNewUnitOperation(tx,actor,this.entitlements);
        const definition = await tx.posPackageDefinition.findFirst({
          where: {
            id: definitionId,
            companyId: actor.companyId,
            active: true,
            product: { active: true },
          },
          include: { product: true },
        });
        if (
          !definition ||
          !(await tx.customerProfile.findFirst({
            where: { id: customerId, companyId: actor.companyId },
          }))
        )
          throw new NotFoundException('Pacote ou cliente não encontrado.');
        if(definition.kind==='CLUB'&&await tx.posClientSubscription.findFirst({where:{companyId:actor.companyId,customerId,definitionId,renewalMode:'CARD'}}))throw new ConflictException('Cancele a autorização do cartão antes de renovar no PDV.');
        await assertPackageSaleable(tx, actor.companyId, definition.productId);
        const sale = await tx.posSale.create({
          data: {
            companyId: actor.companyId,
            ...unitScope(actor),
            customerId,
            idempotencyKey: key,
            requestHash,
            openedById: actor.userId,
          },
        });
        await tx.posSaleLine.create({
          data: {
            companyId: actor.companyId,
            saleId: sale.id,
            productId: definition.productId,
            name: definition.product.name,
            unitPriceCents: definition.product.priceCents,
            quantity: 1,
          },
        });
        await this.ops.recalculate(tx, await this.ops.sale(tx, actor, sale.id));
        await tx.posAudit.create({
          data: {
            companyId: actor.companyId,
            saleId: sale.id,
            actorId: actor.userId,
            action: 'PACKAGE_SALE_OPENED',
            detail: { definitionId, customerId },
          },
        });
        await this.ops.notify(tx, actor.companyId);
        return this.ops.sale(tx, actor, sale.id);
      },
    );
  }
  async reserve(actor: Operator, lineId: string, input: unknown) {
    const b = object(input, ['sessionId', 'idempotencyKey']),
      sessionId = uuid(b.sessionId),
      key = uuid(b.idempotencyKey),
      hash = createHash('sha256')
        .update(JSON.stringify(unitHashInput(actor,{ lineId, sessionId })))
        .digest('hex');
    return this.ops.change(
      actor,
      ['OWNER', 'ADMIN', 'RECEPTIONIST'],
      async (tx) => {
        await this.entitlements.assertFeature(actor.companyId, 'packages', tx);
        const old = await tx.posPackageUse.findUnique({
          where: {
            companyId_idempotencyKey: {
              companyId: actor.companyId,
              idempotencyKey: key,
            },
          },
        });
        if (old) {
          if (old.requestHash !== hash)
            throw new ConflictException('Chave já utilizada.');
          await this.ops.sale(tx,actor,old.saleId);
          return old;
        }
        const line = await tx.posSaleLine.findFirst({
          where: { id: lineId, companyId: actor.companyId, sale:unitScope(actor), voidedAt: null },
        });
        if (
          !line ||
          !line.serviceId ||
          !line.professionalId ||
          line.quantity !== 1
        )
          throw new BadRequestException('Use uma sessão por item de serviço.');
        const sale = await this.ops.sale(tx, actor, line.saleId);
        this.ops.assertEditable(sale);
        if (
          !(await tx.professionalProfile.findFirst({
            where: {
              id: line.professionalId,
              companyId: actor.companyId,
              active: true,
              ...professionalUnitScope(actor.unitId??null),
              services: { some: { serviceId: line.serviceId } },
            },
          }))
        )
          throw new ConflictException(
            'Profissional não habilitado para o serviço.',
          );
        const session = await tx.posPackageSession.findFirst({
          where: {
            id: sessionId,
            companyId: actor.companyId,
            state: 'AVAILABLE',
            serviceId: line.serviceId,
            wallet: {
              customerId: sale.customerId ?? '',
              status: 'ACTIVE',
              expiresAt: { gt: new Date() },
              OR: [{sourceSale: { status: 'PAID' }},{payment:{status:'APPROVED'}}],
              AND: [
                {
                  OR: [{ validFrom: null }, { validFrom: { lte: new Date() } }],
                },
                {
                  OR: [
                    { subscriptionCycle: null },
                    {
                      subscriptionCycle: {
                        status: 'PAID',
                        subscription: {
                          status: { in: ['ACTIVE', 'CANCELLED'] },
                        },
                      },
                    },
                  ],
                },
              ],
            },
          },
          include: { wallet: true },
        });
        if (
          !session ||
          (session.eligibleProfessionalIds.length &&
            !session.eligibleProfessionalIds.includes(line.professionalId))
        )
          throw new ConflictException(
            'Sessão não disponível para este cliente, serviço ou profissional.',
          );
        if (
          await tx.posPackageUse.findFirst({
            where: {
              companyId: actor.companyId,
              lineId,
              status: { in: ['RESERVED', 'CONSUMED'] },
            },
          })
        )
          throw new ConflictException('O serviço já possui uma sessão.');
        const active = await tx.posPackageUse.aggregate({
          where: {
            companyId: actor.companyId,
            saleId: sale.id,
            status: { in: ['RESERVED', 'CONSUMED'] },
          },
          _sum: { allocatedCents: true },
        });
        if (
          (active._sum.allocatedCents ?? 0) +
            session.valueCents +
            Math.max(0, sale.totalCents - line.unitPriceCents) >
          1000000000
        )
          throw new BadRequestException(
            'Limite do valor econômico da comanda excedido.',
          );
        const use = await tx.posPackageUse.create({
          data: {
            companyId: actor.companyId,
            sessionId,
            saleId: sale.id,
            lineId,
            originalUnitPriceCents: line.unitPriceCents,
            allocatedCents: session.valueCents,
            idempotencyKey: key,
            requestHash: hash,
          },
        });
        await tx.posPackageSession.update({
          where: { id: sessionId },
          data: { state: 'RESERVED' },
        });
        await tx.posSaleLine.update({
          where: { id: lineId },
          data: { unitPriceCents: 0 },
        });
        await this.ops.recalculate(tx, await this.ops.sale(tx, actor, sale.id));
        await tx.posPackageMovement.create({
          data: {
            companyId: actor.companyId,
            walletId: session.walletId,
            useId: use.id,
            type: 'RESERVE',
            sourceKey: 'RESERVE:' + use.id,
            units: 0,
            actorId: actor.userId,
            reason:
              'Sessão selecionada; consumo somente após atendimento concluído e finalização.',
          },
        });
        await this.ops.notify(tx, actor.companyId, [line.professionalId]);
        return use;
      },
    );
  }
  async release(actor: Operator, useId: string, input: unknown) {
    const b = object(input, ['reason']),
      reason = string(b.reason, 'reason', 1000);
    return this.ops.change(
      actor,
      ['OWNER', 'ADMIN', 'RECEPTIONIST'],
      async (tx) => {
        const use = await tx.posPackageUse.findFirst({
          where: { id: useId, companyId: actor.companyId },
        });
        if (!use) throw new NotFoundException();
        await this.ops.sale(tx,actor,use.saleId);
        if (use.status === 'RELEASED') return use;
        if (use.status !== 'RESERVED')
          throw new ConflictException('A sessão já foi consumida.');
        const sale = await this.ops.sale(tx, actor, use.saleId);
        this.ops.assertEditable(sale);
        await releasePackageUses(tx, actor, sale.id, reason, use.lineId, true);
        await this.ops.recalculate(tx, await this.ops.sale(tx, actor, sale.id));
        await this.ops.notify(
          tx,
          actor.companyId,
          sale.lines.flatMap((l) =>
            l.professionalId ? [l.professionalId] : [],
          ),
        );
        return { ...use, status: 'RELEASED' };
      },
    );
  }
  async restore(actor: Operator, useId: string, input: unknown) {
    const b = object(input, ['reason', 'idempotencyKey']),
      reason = string(b.reason, 'reason', 1000),
      key = uuid(b.idempotencyKey);
    return this.ops.change(actor, ['OWNER', 'ADMIN'], async (tx) => {
      const old = await tx.posPackageMovement.findUnique({
        where: {
          companyId_sourceKey: {
            companyId: actor.companyId,
            sourceKey: 'RESTORE:' + key,
          },
        },
      });
      if (old) {
        if (old.useId !== useId || old.reason !== reason)
          throw new ConflictException('Chave já utilizada.');
        const original=await tx.posPackageUse.findFirst({where:{id:useId,companyId:actor.companyId}});
        if(!original)throw new NotFoundException();
        await this.ops.sale(tx,actor,original.saleId);
        return old;
      }
      const use = await tx.posPackageUse.findFirst({
        where: { id: useId, companyId: actor.companyId, status: 'CONSUMED' },
        include: { session: { include: { wallet: true } } },
      });
      if (
        !use ||
        use.session.wallet.status !== 'ACTIVE' ||
        use.session.wallet.expiresAt <= new Date()
      )
        throw new ConflictException('Sessão não restaurável.');
      const sale = await this.ops.sale(tx, actor, use.saleId);
      if (sale.totalCents !== 0 || sale.payments.length)
        throw new ConflictException(
          'Revisão automática disponível somente para comanda integralmente coberta por pacote, sem recebimento em dinheiro.',
        );
      await tx.posPackageUse.update({
        where: { id: use.id },
        data: { status: 'REVERSED' },
      });
      await tx.posPackageSession.update({
        where: { id: use.sessionId },
        data: { state: 'AVAILABLE' },
      });
      const remaining = await tx.posPackageUse.count({
        where: {
          companyId: actor.companyId,
          saleId: sale.id,
          status: 'CONSUMED',
        },
      });
      await tx.posSale.update({
        where: { id: sale.id },
        data: { status: remaining ? 'PARTIALLY_REFUNDED' : 'REFUNDED' },
      });
      const row = await tx.posPackageMovement.create({
        data: {
          companyId: actor.companyId,
          walletId: use.session.walletId,
          useId: use.id,
          type: 'RESTORE',
          sourceKey: 'RESTORE:' + key,
          units: 1,
          actorId: actor.userId,
          reason,
        },
      });
      await reconcileCommissions(tx, actor, sale, 'PACKAGE_RESTORE:' + key);
      await reverseLoyalty(tx, sale, 'PACKAGE_RESTORE:' + key);
      await tx.posFollowupJob.updateMany({
        where: {
          companyId: actor.companyId,
          saleId: sale.id,
          status: 'PENDING',
        },
        data: { status: 'CANCELLED', result: 'PACKAGE_SESSION_RESTORED' },
      });
      await tx.posAudit.create({
        data: {
          companyId: actor.companyId,
          saleId: sale.id,
          actorId: actor.userId,
          action: 'PACKAGE_SESSION_RESTORED_NO_CASH_REFUND',
          detail: { useId, reason },
        },
      });
      await queueCustomerEvent(
        tx,
        actor.companyId,
        use.session.wallet.customerId,
        'OP_PACKAGE_RESTORED',
        use.id,
        {
          __saleId: sale.id,
          __packageUseId: use.id,
          servico: 'Sessão de pacote restaurada por revisão autorizada',
        },
      );
      await this.ops.notify(
        tx,
        actor.companyId,
        sale.lines.flatMap((l) => (l.professionalId ? [l.professionalId] : [])),
      );
      return row;
    });
  }
}
