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

export function publicWebOrigin(env: NodeJS.ProcessEnv = process.env) {
  if (env.BILLING_PUBLIC_WEB_URL !== undefined)
    return publicOrigin(env.BILLING_PUBLIC_WEB_URL);

  const devWeb = 'https://dev.kalend.tech';
  const devApi = 'https://api-dev.kalend.tech';
  const trustedOrigins = env.AUTH_ALLOWED_ORIGINS?.split(',').map((origin) => origin.trim());
  if (
    publicOrigin(env.BILLING_PUBLIC_API_URL) === devApi &&
    trustedOrigins?.includes(devWeb)
  ) return devWeb;

  throw new ServiceUnavailableException('Endereço público indisponível.');
}
