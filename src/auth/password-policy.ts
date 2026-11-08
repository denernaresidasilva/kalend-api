import { BadRequestException } from '@nestjs/common';
export function newPassword(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length < 12 ||
    Buffer.byteLength(value) > 72 ||
    !/[a-z]/.test(value) ||
    !/[A-Z]/.test(value) ||
    !/\d/.test(value) ||
    !/[^A-Za-z0-9]/.test(value)
  )
    throw new BadRequestException(
      'Use entre 12 caracteres e 72 bytes, incluindo maiúscula, minúscula, número e símbolo.',
    );
  return value;
}
