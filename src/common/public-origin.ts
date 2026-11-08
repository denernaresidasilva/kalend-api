import { ServiceUnavailableException } from '@nestjs/common';
export function publicOrigin(value: string | undefined) {
  try {
    const url = new URL(value ?? '');
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/'
    )
      throw Error();
    return url.origin;
  } catch {
    throw new ServiceUnavailableException('Endereço público indisponível.');
  }
}
