import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { object, string, uuid } from '../common/validation.js';
import {
  OperationsService,
  type Operator,
} from '../operations/operations.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

export const TRAINING_VERSION = '2026-12-13.1';
export const DEFAULT_TRAINING = {
  name: 'Secretária Kalend',
  welcome:
    'Olá! Posso ajudar com serviços, produtos e horários. Como posso ajudar?',
  formality: 'ACOLHEDORA',
  style: 'OBJETIVO',
  emojis: false,
  preferences: '',
  instructions: '',
};
export const PROFESSIONAL_TRAINING = [
  'Atenda cordialmente em português e identifique a necessidade da pessoa.',
  'Use o catálogo e as perguntas frequentes do estabelecimento. Consulte preços oficiais e a agenda.',
  'Confirme informações ambíguas antes de conduzir a pessoa a uma solicitação sujeita a aprovação humana.',
  'Encaminhe à equipe a pedido da pessoa ou em caso de dúvida, orientações clínicas ou dados indisponíveis.',
  'Respeite a privacidade e responda somente por texto com fatos fornecidos pelas ferramentas.',
].join(' ');

const textFields = [
  'description',
  'benefits',
  'characteristics',
  'care',
  'restrictions',
  'important',
] as const;
type Knowledge = Record<(typeof textFields)[number], string> & {
  visible: boolean;
  faqs: { question: string; answer: string }[];
};
const normalized = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

function optionalText(value: unknown, field: string, limit: number) {
  if (value === '') return '';
  return string(value, field, limit);
}

function parseKnowledge(input: unknown): Knowledge {
  const body = object(input, [...textFields, 'visible', 'faqs']);
  if (
    typeof body.visible !== 'boolean' ||
    !Array.isArray(body.faqs) ||
    body.faqs.length > 12
  )
    throw new BadRequestException('Conhecimento inválido.');
  const faqs = body.faqs.map((value) => {
    const row = object(value, ['question', 'answer']);
    return {
      question: string(row.question, 'question', 240),
      answer: string(row.answer, 'answer', 800),
    };
  });
  if (new Set(faqs.map((faq) => normalized(faq.question))).size !== faqs.length)
    throw new BadRequestException('Pergunta duplicada.');
  return {
    description: optionalText(body.description, 'description', 1200),
    benefits: optionalText(body.benefits, 'benefits', 800),
    characteristics: optionalText(body.characteristics, 'characteristics', 800),
    care: optionalText(body.care, 'care', 800),
    restrictions: optionalText(body.restrictions, 'restrictions', 800),
    important: optionalText(body.important, 'important', 800),
    visible: body.visible,
    faqs,
  };
}

export function knowledgeText(
  name: string,
  value: Prisma.JsonValue,
  question: string,
) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value.visible !== true
  )
    return null;
  const knowledge = parseKnowledge(value);
  if (question) {
    const answer = knowledge.faqs.find(
      (faq) => normalized(faq.question) === normalized(question),
    );
    if (answer) return `${name}: ${answer.answer}`;
  }
  const labels = {
    description: 'Descrição',
    benefits: 'Benefícios',
    characteristics: 'Características',
    care: 'Cuidados',
    restrictions: 'Restrições',
    important: 'Informações',
  };
  return [
    name,
    ...textFields
      .filter((field) => knowledge[field])
      .map((field) => `${labels[field]}: ${knowledge[field]}`),
    ...knowledge.faqs
      .slice(0, 3)
      .map((faq) => `${faq.question} — ${faq.answer}`),
  ].join('\n');
}

export function trainingPreferences(
  value: Prisma.JsonValue | null | undefined,
) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? ({ ...DEFAULT_TRAINING, ...value } as typeof DEFAULT_TRAINING)
    : DEFAULT_TRAINING;
}

@Injectable()
export class AssistantTrainingService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(OperationsService) private readonly ops: OperationsService,
    @Inject(EntitlementsService) private readonly rights: EntitlementsService,
  ) {}

  private async unit(actor: Operator, tx: Prisma.TransactionClient) {
    await this.rights.assertFeature(actor.companyId, 'ai_assistant', tx);
    return tx.businessUnit.findFirstOrThrow({
      where: {
        companyId: actor.companyId,
        active: true,
        archivedAt: null,
        ...(actor.unitId ? { id: actor.unitId } : { isDefault: true }),
      },
      select: { id: true },
    });
  }

  async get(actor: Operator) {
    await this.ops.assertRead(actor, ['OWNER', 'ADMIN']);
    const unit = await this.unit(actor, this.db);
    const saved = await this.db.aiAssistantTraining.findUnique({
      where: { unitId: unit.id },
    });
    return {
      version: TRAINING_VERSION,
      standard: PROFESSIONAL_TRAINING,
      customized: !!saved,
      preferences: trainingPreferences(saved?.preferences),
    };
  }

  async save(actor: Operator, input: unknown) {
    const body = object(input, ['restore', ...Object.keys(DEFAULT_TRAINING)]);
    await this.ops.change(actor, ['OWNER'], async (tx) => {
      const unit = await this.unit(actor, tx);
      if (body.restore === true) {
        await tx.aiAssistantTraining.deleteMany({
          where: { unitId: unit.id, companyId: actor.companyId },
        });
      } else {
        if (
          !['ACOLHEDORA', 'FORMAL', 'NEUTRA'].includes(
            String(body.formality),
          ) ||
          !['OBJETIVO', 'DETALHADO'].includes(String(body.style)) ||
          typeof body.emojis !== 'boolean'
        )
          throw new BadRequestException(
            'Preferências de treinamento inválidas.',
          );
        const preferences = {
          name: string(body.name, 'name', 80),
          welcome: string(body.welcome, 'welcome', 1000),
          formality: String(body.formality),
          style: String(body.style),
          emojis: body.emojis,
          preferences: optionalText(body.preferences, 'preferences', 500),
          instructions: optionalText(body.instructions, 'instructions', 700),
        };
        await tx.aiAssistantTraining.upsert({
          where: { unitId: unit.id },
          create: {
            unitId: unit.id,
            companyId: actor.companyId,
            version: TRAINING_VERSION,
            preferences,
          },
          update: { version: TRAINING_VERSION, preferences },
        });
      }
      await tx.posAudit.create({
        data: {
          companyId: actor.companyId,
          actorId: actor.userId,
          action:
            body.restore === true
              ? 'AI_TRAINING_RESTORED'
              : 'AI_TRAINING_SAVED',
          detail: { unitId: unit.id, version: TRAINING_VERSION },
        },
      });
    });
    return this.get(actor);
  }

  async catalog(actor: Operator, query: string) {
    await this.ops.assertRead(actor, ['OWNER', 'ADMIN']);
    await this.unit(actor, this.db);
    const where = {
      companyId: actor.companyId,
      active: true,
      ...(query
        ? {
            name: {
              contains: string(query, 'query', 80),
              mode: 'insensitive' as const,
            },
          }
        : {}),
    };
    const select = { id: true, name: true, aiKnowledge: true } as const;
    const [services, products] = await Promise.all([
      this.db.service.findMany({
        where: {
          ...where,
          ...(actor.unitId
            ? { unitLinks: { some: { unitId: actor.unitId } } }
            : {}),
        },
        select,
        orderBy: { name: 'asc' },
        take: 100,
      }),
      this.db.posProduct.findMany({
        where,
        select,
        orderBy: { name: 'asc' },
        take: 100,
      }),
    ]);
    return {
      services,
      products,
      canEdit: actor.role === 'OWNER' && !actor.unitId,
    };
  }

  async updateKnowledge(
    actor: Operator,
    kind: string,
    idValue: string,
    input: unknown,
  ) {
    const id = uuid(idValue);
    if (kind !== 'service' && kind !== 'product') throw new NotFoundException();
    if (actor.unitId)
      throw new ForbiddenException(
        'Edite o catálogo compartilhado no contexto da unidade principal.',
      );
    const data = { aiKnowledge: parseKnowledge(input) };
    return this.ops.change(actor, ['OWNER'], async (tx) => {
      await this.unit(actor, tx);
      const where = { id, companyId: actor.companyId, active: true };
      const result =
        kind === 'service'
          ? await tx.service.updateMany({ where, data })
          : await tx.posProduct.updateMany({ where, data });
      if (result.count !== 1) throw new NotFoundException();
      await tx.posAudit.create({
        data: {
          companyId: actor.companyId,
          actorId: actor.userId,
          action: 'AI_KNOWLEDGE_SAVED',
          detail: { kind, id, visible: data.aiKnowledge.visible },
        },
      });
      return { id, ...data };
    });
  }
}
