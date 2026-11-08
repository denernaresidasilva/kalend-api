import type { Prisma } from '@prisma/client';
import { SecretVault } from '../billing/secret-vault.js';

type EventScope = {
  businessKey: string;
  companyId: string | null;
  userId: string | null;
};
const field = '__confirmationLinkEncrypted';
const scope = (event: EventScope) =>
  JSON.stringify([
    'outbox-confirmation-v1',
    event.companyId,
    event.userId,
    event.businessKey,
  ]);
function record(
  value: Prisma.JsonValue | Prisma.InputJsonObject,
): Record<string, Prisma.JsonValue> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return { ...value } as Record<string, Prisma.JsonValue>;
}
/** Persist only an authenticated envelope. Routing/consent metadata remains available to workers. */
export function protectConfirmationLink(
  value: Prisma.InputJsonObject,
  event: EventScope,
  vault = new SecretVault(),
): Prisma.InputJsonObject {
  const result = record(value);
  if (typeof result.url_confirmacao === 'string') {
    result[field] = vault.encrypt(result.url_confirmacao, scope(event));
    delete result.url_confirmacao;
  }
  return result;
}
/** The clear capability exists only within expansion and the separately encrypted delivery payload. */
export function revealConfirmationLink(
  value: Prisma.JsonValue | Prisma.InputJsonObject,
  event: EventScope,
  vault = new SecretVault(),
): Prisma.JsonValue {
  const result = record(value);
  if (typeof result[field] === 'string') {
    result.url_confirmacao = vault.decrypt(result[field], scope(event));
    delete result[field];
  }
  return result;
}
export function removeConfirmationLink(
  value: Prisma.JsonValue | Prisma.InputJsonObject,
): Prisma.InputJsonObject {
  const result = record(value);
  delete result.url_confirmacao;
  delete result[field];
  return result;
}
