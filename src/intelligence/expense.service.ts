import { unitScope, unitHashInput } from '../units/unit-domain.js';
import { hasControlCharacters } from '../common/control-text.js';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { cashBalance } from '../operations/commission-domain.js';
import { assertCapabilities } from '../auth/capabilities.js';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import {
  OperationsService,
  type Operator,
} from '../operations/operations.service.js';
import { object, string, uuid, integer } from '../common/validation.js';
import { administrativeAudit } from '../common/administrative-audit.js';
import { reportPeriod, dayStart } from '../common/report-period.js';
export const BI_FEATURE = 'business_intelligence';
export const EXPENSE_CATEGORIES = {
  RENT: 'Aluguel',
  UTILITIES: 'Água, energia e serviços',
  PAYROLL: 'Salários fixos',
  TAXES: 'Tributos',
  SUPPLIES: 'Compra de materiais e mercadorias',
  OTHER: 'Outras despesas',
};
function text(value: unknown, field: string, max: number) {
  const result = string(value, field, max);
  if (hasControlCharacters(result))
    throw new BadRequestException('Texto inválido.');
  return result;
}
const hash = (data: unknown) =>
  createHash('sha256').update(JSON.stringify(data)).digest('hex');
@Injectable()
export class ExpenseService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(EntitlementsService)
    private readonly entitlements: EntitlementsService,
    @Inject(OperationsService) private readonly ops: OperationsService,
  ) {}
  private async cash(
    tx: Prisma.TransactionClient,
    actor: Operator,
    method: string,
  ) {
    if (method !== 'CASH') return null;
    const cash = await tx.posCashSession.findFirst({
      where: {
        companyId: actor.companyId,
        ...unitScope(actor),
        closedAt: null,
      },
    });
    if (!cash)
      throw new ConflictException(
        'Abra o caixa antes de registrar a despesa ou devolução em dinheiro.',
      );
    return cash.id;
  }
  async record(actor: Operator, input: unknown) {
    const d = object(input, [
      'idempotencyKey',
      'amountCents',
      'category',
      'description',
      'method',
      'reference',
      'incurredOn',
      'paidOn',
      'confirmed',
    ]);
    const idempotencyKey = uuid(d.idempotencyKey);
    integer(d.amountCents, 'amountCents', 1, 1000000000);
    const category = text(d.category, 'category', 30),
      description = text(d.description, 'description', 240),
      method = text(d.method, 'method', 20),
      incurredOn = text(d.incurredOn, 'incurredOn', 10),
      paidOn = d.paidOn === undefined ? null : text(d.paidOn, 'paidOn', 10),
      reference =
        d.reference === undefined || d.reference === ''
          ? null
          : text(d.reference, 'reference', 160);
    if (
      !Object.hasOwn(EXPENSE_CATEGORIES, category) ||
      ![
        'CASH',
        'PIX',
        'TRANSFER',
        'DEBIT_CARD',
        'CREDIT_CARD',
        'OTHER',
      ].includes(method) ||
      d.confirmed !== true
    )
      throw new BadRequestException(
        'Confira a despesa, a categoria e o pagamento.',
      );
    if (method === 'CASH' && paidOn)
      throw new BadRequestException(
        'Pagamentos em dinheiro usam a data real do caixa.',
      );
    if (method !== 'CASH' && (!reference || !paidOn))
      throw new BadRequestException(
        'Informe a data e a referência do pagamento conferido.',
      );
    const requestHash = hash(
      unitHashInput(actor, {
        amountCents: d.amountCents,
        category,
        description,
        method,
        incurredOn,
        paidOn,
        reference,
      }),
    );
    return this.ops.change(
      {
        ...actor,
        requiredCapabilities: [
          'reports',
          'expenses',
          ...(method === 'CASH' ? ['cash_manage' as const] : []),
        ],
      },
      ['OWNER', 'ADMIN'],
      async (tx) => {
        await this.entitlements.assertFeature(actor.companyId, BI_FEATURE, tx);
        const old = await tx.businessExpense.findUnique({
          where: {
            companyId_idempotencyKey: {
              companyId: actor.companyId,
              idempotencyKey,
            },
          },
        });
        if (old) {
          if (
            old.unitId !== (actor.unitId ?? null) ||
            old.requestHash !== requestHash
          )
            throw new ConflictException('Chave já usada para outra despesa.');
          return old;
        }
        const range = await reportPeriod(tx, actor.companyId, {
            from: incurredOn,
            to: incurredOn,
          }),
          today = new Intl.DateTimeFormat('en-CA', {
            timeZone: range.company.timezone,
          }).format(new Date());
        if (incurredOn > today)
          throw new BadRequestException(
            'A competência não pode estar no futuro.',
          );
        if (paidOn)
          await reportPeriod(tx, actor.companyId, { from: paidOn, to: paidOn });
        if (paidOn && paidOn > today)
          throw new BadRequestException(
            'Não registre pagamento futuro como confirmado.',
          );
        const cashSessionId = await this.cash(tx, actor, method),
          paidAt =
            method === 'CASH'
              ? new Date()
              : dayStart(paidOn!, range.company.timezone);
        if (cashSessionId) {
          const cash = await tx.posCashSession.findUniqueOrThrow({
            where: { id: cashSessionId },
          });
          if (
            (await cashBalance(tx, actor.companyId, cash)) <
            (d.amountCents as number)
          )
            throw new ConflictException('Saldo em dinheiro insuficiente.');
        }
        const expense = await tx.businessExpense.create({
          data: {
            companyId: actor.companyId,
            ...unitScope(actor),
            idempotencyKey,
            requestHash,
            amountCents: d.amountCents as number,
            category,
            description,
            method: method as never,
            reference,
            incurredOn: new Date(incurredOn + 'T00:00:00Z'),
            paidAt,
            cashSessionId,
            actorId: actor.userId,
          },
        });
        await administrativeAudit(
          tx,
          actor.userId,
          'EXPENSE',
          expense.id,
          'EXPENSE_RECORDED',
          { amountCents: expense.amountCents, method },
          actor.companyId,
        );
        return expense;
      },
    );
  }
  async reverse(actor: Operator, id: string, input: unknown) {
    uuid(id);
    const d = object(input, [
        'idempotencyKey',
        'reason',
        'reference',
        'confirmed',
      ]),
      idempotencyKey = uuid(d.idempotencyKey),
      reason = text(d.reason, 'reason', 500),
      reference =
        d.reference === undefined || d.reference === ''
          ? null
          : text(d.reference, 'reference', 160);
    if (d.confirmed !== true)
      throw new BadRequestException(
        'Confira a devolução antes de reverter a despesa.',
      );
    const requestHash = hash(
      unitHashInput(actor, { reverseOfId: id, reason, reference }),
    );
    return this.ops.change(
      { ...actor, requiredCapabilities: ['reports', 'expenses', 'refunds'] },
      ['OWNER', 'ADMIN'],
      async (tx) => {
        await this.entitlements.assertFeature(actor.companyId, BI_FEATURE, tx);
        const old = await tx.businessExpense.findUnique({
          where: {
            companyId_idempotencyKey: {
              companyId: actor.companyId,
              idempotencyKey,
            },
          },
        });
        if (old) {
          if (
            old.unitId !== (actor.unitId ?? null) ||
            old.requestHash !== requestHash
          )
            throw new ConflictException('Chave já usada para outra devolução.');
          return old;
        }
        const source = await tx.businessExpense.findFirst({
          where: { id, companyId: actor.companyId, ...unitScope(actor) },
          include: { reversedBy: true },
        });
        if (!source) throw new NotFoundException('Despesa não encontrada.');
        if (source.reverseOfId || source.reversedBy)
          throw new ConflictException('Despesa já revertida.');
        if (source.method !== 'CASH' && !reference)
          throw new BadRequestException(
            'Informe a referência da devolução conferida.',
          );
        if (source.method === 'CASH') {
          const member = await tx.membership.findUniqueOrThrow({
            where: { id: actor.membershipId },
          });
          assertCapabilities(member, ['cash_manage']);
        }
        const cashSessionId = await this.cash(tx, actor, source.method),
          row = await tx.businessExpense.create({
            data: {
              companyId: actor.companyId,
              ...unitScope(actor),
              idempotencyKey,
              requestHash,
              amountCents: -source.amountCents,
              category: source.category,
              description: 'Reversão de despesa',
              method: source.method,
              reference,
              note: reason,
              incurredOn: source.incurredOn,
              paidAt: new Date(),
              cashSessionId,
              reverseOfId: source.id,
              actorId: actor.userId,
            },
          });
        await administrativeAudit(
          tx,
          actor.userId,
          'EXPENSE',
          row.id,
          'EXPENSE_REVERSED',
          { originalId: id, amountCents: row.amountCents, method: row.method },
          actor.companyId,
        );
        return row;
      },
    );
  }
}
