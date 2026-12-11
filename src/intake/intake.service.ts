import {assertCompanySettingsAccess} from '../units/company-settings-access.js';
import { unitScope, assertUnitAccess } from '../units/unit-domain.js';
import { openIntakeContent } from './intake-content.js';
import { intakeAttachment, intakeAttachmentDigest, openIntakeAttachment } from './intake-attachment.js';
import { intakeSignatureEvidence } from './intake-signature.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  OperationsService,
  type Operator,
} from '../operations/operations.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { SecretVault } from '../billing/secret-vault.js';
import { assertCapabilities } from '../auth/capabilities.js';
import { administrativeAudit } from '../common/administrative-audit.js';
import { object, uuid, integer } from '../common/validation.js';
import {
  intakeDefinition,
  intakeDefinitionDigest,
  storedIntakeDefinition,
  intakeAnswers,
} from './intake-definition.js';
export const INTAKE_FEATURE = 'advanced_intake';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
function definition(r: {
  definition: Prisma.JsonValue;
  definitionDigest: string;
}) {
  return storedIntakeDefinition(r.definition, r.definitionDigest);
}
@Injectable()
export class IntakeService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(OperationsService) private readonly ops: OperationsService,
    @Inject(EntitlementsService) private readonly ents: EntitlementsService,
    @Inject(SecretVault) private readonly vault: SecretVault,
  ) {}
  private async member(
    tx: Prisma.TransactionClient,
    actor: Operator,
    roles = ['OWNER', 'ADMIN', 'PROFESSIONAL', 'CLIENT'],
  ) {
    if (!roles.includes(actor.role)) throw new ForbiddenException();
    const m = await tx.membership.findFirst({
      where: {
        id: actor.membershipId,
        companyId: actor.companyId,
        userId: actor.userId,
        role: actor.role as never,
        isActive: true,
        user: { isActive: true },
        company: { isActive: true, administrativeStatus: 'ACTIVE' },
      },
    });
    if (!m) throw new ForbiddenException();
    assertCapabilities(m, ['sensitive_data']);
    if (actor.role !== 'CLIENT') await assertUnitAccess(tx, actor, m);
  }
  private scope(actor: Operator): Prisma.IntakeAssignmentWhereInput {
    return {
      companyId: actor.companyId,
      ...(actor.role === 'CLIENT'
        ? { customer: { userId: actor.userId } }
        : {
            request: {
              ...unitScope(actor),
              ...(actor.role === 'PROFESSIONAL'
                ? {
                    items: {
                      some: {
                        professional: {
                          membershipId: actor.membershipId,
                          active: true,
                        },
                      },
                    },
                  }
                : {}),
            },
          }),
    };
  }
  private write<T>(
    actor: Operator,
    roles: string[],
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ) {
    return this.ops.change(
      { ...actor, requiredCapabilities: ['sensitive_data'] },
      roles,
      async (tx) => {
        await this.member(tx, actor, roles);
        await this.ents.assertFeature(actor.companyId, INTAKE_FEATURE, tx);
        return work(tx);
      },
    );
  }
  async create(actor: Operator, input: unknown) {
    const b = object(input, ['id', 'definition']),
      id = uuid(b.id),
      d = intakeDefinition(b.definition),
      digest = intakeDefinitionDigest(d);
    return this.write(actor, ['OWNER', 'ADMIN'], async (tx) => {
        await assertCompanySettingsAccess(tx,actor.companyId,actor.userId);
      const old = await tx.intakeForm.findFirst({
        where: { id, companyId: actor.companyId },
        include: {
          revisions: {
            where: { version: 1 },
            select: { definitionDigest: true },
          },
        },
      });
      if (old) {
        if (old.revisions[0]?.definitionDigest !== digest)
          throw new ConflictException(
            'Identificador já usado para outro formulário.',
          );
        return { id: old.id, currentVersion: old.currentVersion };
      }
      if (
        (await tx.intakeForm.count({
          where: { companyId: actor.companyId },
        })) >= 100
      )
        throw new ConflictException('Limite de 100 formulários.');
      const form = await tx.intakeForm.create({
        data: { id, companyId: actor.companyId, name: d.title, active: false },
      });
      await tx.intakeRevision.create({
        data: {
          companyId: actor.companyId,
          formId: id,
          version: 1,
          definition: d as unknown as Prisma.InputJsonValue,
          definitionDigest: digest,
          actorId: actor.userId,
        },
      });
      await administrativeAudit(
        tx,
        actor.userId,
        'INTAKE_FORM',
        id,
        'INTAKE_FORM_CREATED',
        { version: 1, definitionDigest: digest },
        actor.companyId,
      );
      return { id: form.id, currentVersion: 1 };
    });
  }
  async revise(actor: Operator, id: string, input: unknown) {
    uuid(id);
    const b = object(input, ['expectedVersion', 'definition']);
    integer(b.expectedVersion, 'expectedVersion', 1, 1000);
    const d = intakeDefinition(b.definition),
      digest = intakeDefinitionDigest(d);
    return this.write(actor, ['OWNER', 'ADMIN'], async (tx) => {
        await assertCompanySettingsAccess(tx,actor.companyId,actor.userId);
      const form = await tx.intakeForm.findFirst({
        where: { id, companyId: actor.companyId },
      });
      if (!form) throw new NotFoundException();
      if (form.currentVersion !== b.expectedVersion)
        throw new ConflictException(
          'O formulário foi alterado. Recarregue antes de editar.',
        );
      if (form.currentVersion >= 1000)
        throw new ConflictException('Limite de revisões atingido.');
      const version = form.currentVersion + 1;
      await tx.intakeRevision.create({
        data: {
          companyId: actor.companyId,
          formId: id,
          version,
          definition: d as unknown as Prisma.InputJsonValue,
          definitionDigest: digest,
          actorId: actor.userId,
        },
      });
      await tx.intakeForm.update({
        where: { id },
        data: { name: d.title, currentVersion: version },
      });
      await administrativeAudit(
        tx,
        actor.userId,
        'INTAKE_FORM',
        id,
        'INTAKE_FORM_REVISED',
        { version, definitionDigest: digest },
        actor.companyId,
      );
      return { id, currentVersion: version };
    });
  }
  async state(actor: Operator, id: string, input: unknown) {
    uuid(id);
    const b = object(input, ['active']);
    if (typeof b.active !== 'boolean') throw new BadRequestException();
    const active = b.active;
    return this.write(actor, ['OWNER', 'ADMIN'], async (tx) => {
        await assertCompanySettingsAccess(tx,actor.companyId,actor.userId);
      if (
        !(await tx.intakeForm.findFirst({
          where: { id, companyId: actor.companyId },
        }))
      )
        throw new NotFoundException();
      await tx.intakeForm.update({ where: { id }, data: { active } });
      await administrativeAudit(
        tx,
        actor.userId,
        'INTAKE_FORM',
        id,
        'INTAKE_FORM_STATE_CHANGED',
        { active },
        actor.companyId,
      );
      return { id, active };
    });
  }
  async forms(actor: Operator) {
    return this.db.$transaction(
      async (tx) => {
        await this.member(tx, actor, ['OWNER', 'ADMIN', 'PROFESSIONAL']);
        await this.ents.assertFeature(actor.companyId, INTAKE_FEATURE, tx);
        const forms = await tx.intakeForm.findMany({
          where: {
            companyId: actor.companyId,
            ...(actor.role === 'PROFESSIONAL' ? { active: true } : {}),
          },
          orderBy: { createdAt: 'desc' },
          include: { revisions: { orderBy: { version: 'desc' }, take: 1 } },
        });
        return {
          forms: forms.map((f) => ({
            id: f.id,
            name: f.name,
            active: f.active,
            currentVersion: f.currentVersion,
            definition: definition(f.revisions[0]),
            definitionDigest: f.revisions[0].definitionDigest,
          })),
          signatureMethod: 'AUTHENTICATED_CHECKBOX',
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  async assign(actor: Operator, input: unknown) {
    const b = object(input, ['id', 'requestId', 'formId']),
      id = uuid(b.id),
      requestId = uuid(b.requestId),
      formId = uuid(b.formId);
    return this.write(actor, ['OWNER', 'ADMIN', 'PROFESSIONAL'], async (tx) => {
      const request = await tx.bookingRequest.findFirst({
        where: {
          id: requestId,
          companyId: actor.companyId,
          ...unitScope(actor),
          status: 'CONFIRMED',
          customer: { userId: { not: null } },
          ...(actor.role === 'PROFESSIONAL'
            ? {
                items: {
                  some: {
                    professional: {
                      membershipId: actor.membershipId,
                      active: true,
                    },
                  },
                },
              }
            : {}),
        },
        select: { customerId: true },
      });
      if (!request)
        throw new NotFoundException(
          'Agendamento confirmado com cliente ativado não encontrado.',
        );
      const old = await tx.intakeAssignment.findFirst({
        where: { id, companyId: actor.companyId },
        include: { revision: { select: { formId: true } } },
      });
      if (old) {
        if (old.requestId !== requestId || old.revision.formId !== formId)
          throw new ConflictException('Identificador já utilizado.');
        return { id: old.id };
      }
      const form = await tx.intakeForm.findFirst({
        where: { id: formId, companyId: actor.companyId, active: true },
        include: { revisions: { orderBy: { version: 'desc' }, take: 1 } },
      });
      if (!form)
        throw new NotFoundException('Formulário ativo não encontrado.');
      const revision = form.revisions[0];
      if (!revision || revision.version !== form.currentVersion)
        throw new ServiceUnavailableException();
      const same = await tx.intakeAssignment.findUnique({
        where: {
          requestId_revisionId_companyId: {
            requestId,
            revisionId: revision.id,
            companyId: actor.companyId,
          },
        },
      });
      if (same) return { id: same.id };
      await tx.intakeAssignment.create({
        data: {
          id,
          companyId: actor.companyId,
          requestId,
          customerId: request.customerId,
          revisionId: revision.id,
          actorId: actor.userId,
        },
      });
      await administrativeAudit(
        tx,
        actor.userId,
        'INTAKE_ASSIGNMENT',
        id,
        'INTAKE_ASSIGNED',
        { formId, version: revision.version },
        actor.companyId,
      );
      return { id };
    });
  }
  async assignments(actor: Operator, query: Record<string, string> = {}) {
    if (Object.keys(query).some((k) => k !== 'cursor'))
      throw new BadRequestException();
    const cursor = query.cursor ? uuid(query.cursor) : null;
    return this.db.$transaction(
      async (tx) => {
        await this.member(tx, actor);
        const where = this.scope(actor),
          previous = cursor
            ? await tx.intakeAssignment.findFirst({
                where: { ...where, id: cursor },
                select: { id: true, createdAt: true },
              })
            : null;
        if (cursor && !previous) throw new NotFoundException();
        const rows = await tx.intakeAssignment.findMany({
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
              requestId: true,
              createdAt: true,
              revision: {
                select: {
                  version: true,
                  definition: true,
                  definitionDigest: true,
                  form: { select: { active: true } },
                },
              },
              response: {
                select: {
                  id: true,
                  acceptedAt: true,
                  expiresAt: true,
                  access: { select: { professionalConsent: true } },
                },
              },
            },
          }),
          page = rows.slice(0, 50);
        return {
          assignments: page.map((a) => ({
            id: a.id,
            requestId: a.requestId,
            createdAt: a.createdAt,
            title: definition(a.revision).title,
            version: a.revision.version,
            active: a.revision.form.active,
            response: a.response,
          })),
          nextCursor: rows.length > 50 ? page.at(-1)!.id : null,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  async detail(actor: Operator, id: string) {
    uuid(id);
    return this.db.$transaction(
      async (tx) => {
        await this.member(tx, actor);
        const a = await tx.intakeAssignment.findFirst({
          where: { ...this.scope(actor), id },
          include: {
            revision: { include: { form: { select: { active: true } } } },
            response: {
              select: { id: true, acceptedAt: true, expiresAt: true },
            },
          },
        });
        if (!a) throw new NotFoundException();
        return {
          id: a.id,
          version: a.revision.version,
          definition: definition(a.revision),
          definitionDigest: a.revision.definitionDigest,
          active: a.revision.form.active,
          response: a.response,
          signatureMethod: 'AUTHENTICATED_CHECKBOX',
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  async respond(actor: Operator, id: string, input: unknown) {
    uuid(id);
    const b = object(input, [
      'definitionDigest',
      'answers',
      'consentAccepted',
      'shareWithProfessional',
      'attachment',
    ]);
    if (
      b.consentAccepted !== true ||
      typeof b.shareWithProfessional !== 'boolean'
    )
      throw new BadRequestException(
        'O consentimento informado precisa ser confirmado.',
      );
    const shareWithProfessional = b.shareWithProfessional;
    return this.write(actor, ['CLIENT'], async (tx) => {
      const a = await tx.intakeAssignment.findFirst({
        where: { ...this.scope(actor), id },
        include: {
          revision: { include: { form: { select: { active: true } } } },
          request: {
            select: {
              status: true,
              items: {
                select: {
                  professional: {
                    select: { membershipId: true, active: true },
                  },
                },
              },
            },
          },
          response: { include: { payload: { include: { attachment: true } } } },
        },
      });
      if (!a) throw new NotFoundException();
      const attachment = b.attachment === undefined ? undefined : intakeAttachment(b.attachment);
      const d = definition(a.revision);
      if (b.definitionDigest !== a.revision.definitionDigest)
        throw new ConflictException(
          'A versão aceita não corresponde ao formulário atribuído.',
        );
      const answers = intakeAnswers(d, b.answers),
        canonical = JSON.stringify({
          schemaVersion: 1,
          definitionDigest: a.revision.definitionDigest,
          answers,
          shareWithProfessional,
        });
      if (a.response) {
        if (a.response.expiresAt <= new Date() || !a.response.payload)
          throw new GoneException('O prazo de retenção do conteúdo terminou.');
        const old = this.vault.decrypt(
          a.response.payload.ciphertext,
          `${actor.companyId}:intake:${id}:${a.response.id}`,
        );
        const stored = a.response.payload.attachment;
        const oldAttachment = stored
          ? openIntakeAttachment(stored, actor.companyId, a.response.id, this.vault)
          : undefined;
        if (old !== canonical || JSON.stringify(oldAttachment) !== JSON.stringify(attachment))
          throw new ConflictException(
            'Este formulário já possui resposta imutável.',
          );
        return {
          id: a.response.id,
          acceptedAt: a.response.acceptedAt,
          expiresAt: a.response.expiresAt,
          signatureEvidence: await intakeSignatureEvidence(tx, {
            ...a.response,
            assignmentId: a.id,
            assignment: { revision: a.revision },
          }),
        };
      }
      if (!a.revision.form.active || a.request.status !== 'CONFIRMED')
        throw new ConflictException(
          'Este formulário não está disponível para envio.',
        );
      const responseId = randomUUID(),
        acceptedAt = new Date(),
        expiresAt = new Date(acceptedAt.getTime() + d.retentionDays * 86400000),
        ciphertext = this.vault.encrypt(
          canonical,
          `${actor.companyId}:intake:${id}:${responseId}`,
        );
      await tx.intakeResponse.create({
        data: {
          id: responseId,
          companyId: actor.companyId,
          assignmentId: id,
          actorId: actor.userId,
          contentDigest: hash(ciphertext),
          consentMethod: 'AUTHENTICATED_CHECKBOX',
          shareWithProfessional,
          acceptedAt,
          expiresAt,
        },
      });
      await tx.intakeResponsePayload.create({
        data: { responseId, companyId: actor.companyId, ciphertext },
      });
      if (attachment) {
        const encrypted = this.vault.encrypt(
          JSON.stringify(attachment),
          `${actor.companyId}:intake-attachment:${responseId}`,
        );
        await tx.intakeResponseAttachment.create({ data: {
          responseId, companyId: actor.companyId, ciphertext: encrypted,
          contentDigest: intakeAttachmentDigest(encrypted),
        } });
      }
      await tx.intakeResponseAccess.create({
        data: {
          responseId,
          companyId: actor.companyId,
          professionalConsent: shareWithProfessional,
          professionalMembershipIds: shareWithProfessional
            ? [
                ...new Set(
                  a.request.items
                    .filter((i) => i.professional.active)
                    .map((i) => i.professional.membershipId),
                ),
              ]
            : [],
        },
      });
      await administrativeAudit(
        tx,
        actor.userId,
        'INTAKE_RESPONSE',
        responseId,
        'INTAKE_RESPONSE_SUBMITTED',
        {
          version: a.revision.version,
          professionalConsent: shareWithProfessional,
          hasAttachment: !!attachment,
          signatureVersion: 1,
          assignmentId: id,
          actorId: actor.userId,
          acceptedAt: acceptedAt.toISOString(),
          consentMethod: 'AUTHENTICATED_CHECKBOX',
          formVersion: a.revision.version,
          definitionDigest: a.revision.definitionDigest,
          contentDigest: hash(ciphertext),
        },
        actor.companyId,
      );
      return {
        id: responseId,
        acceptedAt,
        expiresAt,
        signatureEvidence: await intakeSignatureEvidence(tx, {
          id: responseId,
          companyId: actor.companyId,
          assignmentId: id,
          actorId: actor.userId,
          contentDigest: hash(ciphertext),
          consentMethod: 'AUTHENTICATED_CHECKBOX',
          acceptedAt,
          assignment: { revision: a.revision },
        }),
      };
    });
  }
  async sharing(actor: Operator, id: string, input: unknown) {
    uuid(id);
    const b = object(input, ['professionalConsent']);
    if (typeof b.professionalConsent !== 'boolean')
      throw new BadRequestException();
    const professionalConsent = b.professionalConsent;
    return this.write(actor, ['CLIENT'], async (tx) => {
      const r = await tx.intakeResponse.findFirst({
        where: { id, assignment: this.scope(actor) },
        include: {
          assignment: {
            include: {
              request: {
                include: {
                  items: {
                    select: {
                      professional: {
                        select: { membershipId: true, active: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      });
      if (!r) throw new NotFoundException();
      if (r.expiresAt <= new Date())
        throw new GoneException('O prazo de retenção terminou.');
      const professionalMembershipIds = professionalConsent
        ? [
            ...new Set(
              r.assignment.request.items
                .filter((i) => i.professional.active)
                .map((i) => i.professional.membershipId),
            ),
          ]
        : [];
      await tx.intakeResponseAccess.update({
        where: { responseId: id },
        data: { professionalConsent, professionalMembershipIds },
      });
      await administrativeAudit(
        tx,
        actor.userId,
        'INTAKE_RESPONSE',
        id,
        'INTAKE_PROFESSIONAL_CONSENT_CHANGED',
        { professionalConsent, professionalMembershipIds },
        actor.companyId,
      );
      return { professionalConsent };
    });
  }
  async view(actor: Operator, id: string) {
    uuid(id);
    return this.db.$transaction(
      async (tx) => {
        await this.member(tx, actor);
        const r = await tx.intakeResponse.findFirst({
          where: { id, assignment: this.scope(actor) },
          include: {
            assignment: { include: { revision: true } },
            payload: { include: { attachment: true } },
            access: true,
          },
        });
        if (!r) throw new NotFoundException();
        if (
          actor.role === 'PROFESSIONAL' &&
          (!r.access?.professionalConsent ||
            !r.access.professionalMembershipIds.includes(actor.membershipId))
        )
          throw new ForbiddenException(
            'O cliente não autorizou o compartilhamento com o profissional.',
          );
        const content = openIntakeContent(r, this.vault);
        const attachment = r.payload?.attachment
          ? openIntakeAttachment(r.payload.attachment, r.companyId, r.id, this.vault)
          : undefined;
        await administrativeAudit(
          tx,
          actor.userId,
          'INTAKE_RESPONSE',
          r.id,
          'INTAKE_RESPONSE_VIEWED',
          { role: actor.role },
          actor.companyId,
        );
        return {
          ...content,
          ...(attachment ? { attachment } : {}),
          professionalConsent: r.access?.professionalConsent ?? false,
          signatureEvidence: await intakeSignatureEvidence(tx, r),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
