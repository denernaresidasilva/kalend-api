import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { SecretVault } from '../billing/secret-vault.js';
import { object } from '../common/validation.js';

const maxBytes = 48 * 1024;
const pdfHeader = Buffer.from('%PDF-');

export function intakeAttachment(input: unknown) {
  const { name, base64 } = object(input, ['name', 'base64']);
  if (
    typeof name !== 'string' ||
    !/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,75}\.pdf$/iu.test(name) ||
    typeof base64 !== 'string' ||
    base64.length > Math.ceil(maxBytes / 3) * 4
  ) throw new BadRequestException('Selecione um PDF de até 48 KiB com nome válido.');

  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > maxBytes ||
    bytes.toString('base64') !== base64 ||
    !bytes.subarray(0, pdfHeader.length).equals(pdfHeader)) {
    throw new BadRequestException('O anexo deve ser um PDF de até 48 KiB.');
  }
  return { name, base64 };
}

type StoredAttachment = { ciphertext: string; contentDigest: string };

export function intakeAttachmentDigest(ciphertext: string) {
  return createHash('sha256').update(ciphertext).digest('hex');
}

export function openIntakeAttachment(
  stored: StoredAttachment,
  companyId: string,
  responseId: string,
  vault: SecretVault,
) {
  try {
    if (intakeAttachmentDigest(stored.ciphertext) !== stored.contentDigest)
      throw Error();
    return intakeAttachment(JSON.parse(vault.decrypt(
      stored.ciphertext, `${companyId}:intake-attachment:${responseId}`,
    )));
  } catch {
    throw new ServiceUnavailableException('Integridade do anexo indisponível.');
  }
}
