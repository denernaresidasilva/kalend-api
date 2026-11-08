import { ServiceUnavailableException } from '@nestjs/common';
export function exactInteger(value: string | bigint | number) {
  const n = BigInt(value);
  if (
    n > BigInt(Number.MAX_SAFE_INTEGER) ||
    n < BigInt(Number.MIN_SAFE_INTEGER)
  )
    throw new ServiceUnavailableException(
      'Total acima do limite de precisão do relatório.',
    );
  return Number(n);
}
