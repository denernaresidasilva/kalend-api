import { ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

type SignatureResponse = {
  id: string;
  companyId: string;
  assignmentId: string;
  actorId: string;
  contentDigest: string;
  consentMethod: string;
  acceptedAt: Date;
  assignment: { revision: { version: number; definitionDigest: string } };
};

/** A receipt exists only when its immutable submission audit binds this response. */
export async function intakeSignatureEvidence(
  tx: Prisma.TransactionClient,
  response: SignatureResponse,
) {
  const audits = await tx.administrativeAudit.findMany({
    where: {
      companyId: response.companyId,
      entityType: 'INTAKE_RESPONSE',
      entityId: response.id,
      action: 'INTAKE_RESPONSE_SUBMITTED',
      actorId: response.actorId,
    },
    select: { detail: true, createdAt: true },
    take: 2,
  });
  if (!audits.length) return null; // Historical responses keep their original status.
  if (audits.length !== 1)
    throw new ServiceUnavailableException('Integridade do aceite indisponível.');
  const [audit] = audits;
  const detail = audit.detail;
  if (!detail || typeof detail !== 'object' || Array.isArray(detail))
    throw new ServiceUnavailableException('Integridade do aceite indisponível.');
  const d = detail as Record<string, unknown>;
  if (
    d.signatureVersion !== 1 ||
    d.assignmentId !== response.assignmentId ||
    d.actorId !== response.actorId ||
    d.acceptedAt !== response.acceptedAt.toISOString() ||
    d.consentMethod !== response.consentMethod ||
    d.formVersion !== response.assignment.revision.version ||
    d.definitionDigest !== response.assignment.revision.definitionDigest ||
    d.contentDigest !== response.contentDigest
  ) throw new ServiceUnavailableException('Integridade do aceite indisponível.');
  return {
    kind: 'KALEND_INTERNAL_E_SIGNATURE',
    version: 1,
    verified: true,
    actorId: response.actorId,
    acceptedAt: response.acceptedAt,
    consentMethod: response.consentMethod,
    formVersion: response.assignment.revision.version,
    definitionDigest: response.assignment.revision.definitionDigest,
    contentDigest: response.contentDigest,
    auditRecordedAt: audit.createdAt,
  } as const;
}
