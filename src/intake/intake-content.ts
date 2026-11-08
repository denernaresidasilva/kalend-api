import { GoneException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { SecretVault } from '../billing/secret-vault.js';
import { object } from '../common/validation.js';
import { storedIntakeDefinition, intakeAnswers } from './intake-definition.js';
type Stored = {
  id: string;
  companyId: string;
  assignmentId: string;
  contentDigest: string;
  acceptedAt: Date;
  expiresAt: Date;
  consentMethod: string;
  payload: { ciphertext: string } | null;
  assignment: {
    revision: { definition: Prisma.JsonValue; definitionDigest: string };
  };
};
/** Never expose plaintext before authorization; callers commit access audit before returning this result. */
export function openIntakeContent(r: Stored, vault: SecretVault) {
  if (r.expiresAt <= new Date() || !r.payload)
    throw new GoneException('Conteúdo indisponível após o prazo de retenção.');
  try {
    if (
      createHash('sha256').update(r.payload.ciphertext).digest('hex') !==
      r.contentDigest
    )
      throw Error();
    const raw = object(
        JSON.parse(
          vault.decrypt(
            r.payload.ciphertext,
            `${r.companyId}:intake:${r.assignmentId}:${r.id}`,
          ),
        ),
        [
          'schemaVersion',
          'definitionDigest',
          'answers',
          'shareWithProfessional',
        ],
      ),
      d = storedIntakeDefinition(
        r.assignment.revision.definition,
        r.assignment.revision.definitionDigest,
      );
    if (
      raw.schemaVersion !== 1 ||
      raw.definitionDigest !== r.assignment.revision.definitionDigest
    )
      throw Error();
    return {
      id: r.id,
      definition: d,
      answers: intakeAnswers(d, raw.answers),
      acceptedAt: r.acceptedAt,
      expiresAt: r.expiresAt,
      signatureMethod: r.consentMethod,
    };
  } catch {
    throw new ServiceUnavailableException(
      'Integridade do conteúdo indisponível.',
    );
  }
}
