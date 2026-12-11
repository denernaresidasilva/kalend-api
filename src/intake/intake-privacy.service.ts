import { storedIntakeDefinition } from './intake-definition.js';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { SecretVault } from '../billing/secret-vault.js';
import { administrativeAudit } from '../common/administrative-audit.js';
import { uuid } from '../common/validation.js';
import { withBillingConflictRetry } from '../billing/transaction-conflict.js';
import { openIntakeContent } from './intake-content.js';
import { openIntakeAttachment } from './intake-attachment.js';
import { intakeSignatureEvidence } from './intake-signature.js';
@Injectable()
export class IntakePrivacyService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(SecretVault) private readonly vault: SecretVault,
  ) {}
  private async user(tx: Prisma.TransactionClient, userId: string) {
    uuid(userId);
    if (!(await tx.user.findFirst({ where: { id: userId, isActive: true } })))
      throw new ForbiddenException();
  }
  async list(userId: string, query: Record<string, string> = {}) {
    if (Object.keys(query).some((k) => k !== 'cursor'))
      throw new BadRequestException();
    const cursor = query.cursor ? uuid(query.cursor) : null;
    return this.db.$transaction(
      async (tx) => {
        await this.user(tx, userId);
        const where = { assignment: { customer: { userId } } },
          previous = cursor
            ? await tx.intakeResponse.findFirst({
                where: { ...where, id: cursor },
                select: { id: true, acceptedAt: true },
              })
            : null;
        if (cursor && !previous) throw new NotFoundException();
        const rows = await tx.intakeResponse.findMany({
            where: {
              ...where,
              ...(previous
                ? {
                    OR: [
                      { acceptedAt: { lt: previous.acceptedAt } },
                      {
                        acceptedAt: previous.acceptedAt,
                        id: { lt: previous.id },
                      },
                    ],
                  }
                : {}),
            },
            orderBy: [{ acceptedAt: 'desc' }, { id: 'desc' }],
            take: 51,
            select: {
              id: true,
              acceptedAt: true,
              expiresAt: true,
              access: { select: { professionalConsent: true } },
              assignment: {
                select: {
                  revision: {
                    select: {
                      version: true,
                      definition: true,
                      definitionDigest: true,
                      form: {
                        select: {
                          name: true,
                          company: { select: { name: true, timezone: true } },
                        },
                      },
                    },
                  },
                },
              },
            },
          }),
          entries = rows
            .slice(0, 50)
            .map((r) => ({
              ...r,
              assignment: {
                revision: {
                  version: r.assignment.revision.version,
                  form: {
                    name: storedIntakeDefinition(
                      r.assignment.revision.definition,
                      r.assignment.revision.definitionDigest,
                    ).title,
                    company: r.assignment.revision.form.company,
                  },
                },
              },
            }));
        return {
          entries,
          nextCursor: rows.length > 50 ? entries.at(-1)!.id : null,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  async revoke(userId: string, id: string) {
    uuid(id);
    return withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await this.user(tx, userId);
          const r = await tx.intakeResponse.findFirst({
            where: { id, assignment: { customer: { userId } } },
            select: { id: true, companyId: true },
          });
          if (!r) throw new NotFoundException();
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${r.companyId + ':operations'},0))::text`;
          const changed = await tx.intakeResponseAccess.updateMany({
            where: { responseId: id, professionalConsent: true },
            data: { professionalConsent: false, professionalMembershipIds: [] },
          });
          if (changed.count)
            await administrativeAudit(
              tx,
              userId,
              'INTAKE_RESPONSE',
              id,
              'INTAKE_PROFESSIONAL_CONSENT_WITHDRAWN',
              { professionalConsent: false },
              r.companyId,
            );
          return { professionalConsent: false };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }
  async exportOwn(userId: string, id: string) {
    uuid(id);
    return this.db.$transaction(
      async (tx) => {
        await this.user(tx, userId);
        const r = await tx.intakeResponse.findFirst({
          where: { id, assignment: { customer: { userId } } },
          include: {
            payload: { include: { attachment: true } },
            assignment: { include: { revision: true } },
          },
        });
        if (!r) throw new NotFoundException();
        const content = openIntakeContent(r, this.vault);
        const attachment = r.payload?.attachment
          ? openIntakeAttachment(r.payload.attachment, r.companyId, id, this.vault)
          : undefined;
        await administrativeAudit(
          tx,
          userId,
          'INTAKE_RESPONSE',
          id,
          'INTAKE_RESPONSE_EXPORTED',
          { scope: 'SELF' },
          r.companyId,
        );
        return {
          ...content,
          ...(attachment ? { attachment } : {}),
          signatureEvidence: await intakeSignatureEvidence(tx, r),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
