import { hasControlCharacters } from '../common/control-text.js';
import type { Prisma } from '@prisma/client';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
/** Strict relative destination shared by inbox rendering and operational links. */
export function safeWaitlistPath(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    value.length > 512 ||
    !/^\/agendar\/[a-z0-9-]{1,100}\?/.test(value) ||
    hasControlCharacters(value) ||
    /[\s\\]/.test(value)
  )
    return null;
  try {
    const url = new URL(value, 'https://kalend.invalid');
    if (url.hash || !/^\/agendar\/[a-z0-9-]{1,100}$/.test(url.pathname))
      return null;
    const id = url.searchParams.get('opportunity'),
      unit = url.searchParams.get('unit');
    if (
      !id ||
      !uuid.test(id) ||
      url.searchParams.getAll('opportunity').length !== 1 ||
      url.searchParams.getAll('unit').length > 1 ||
      [...url.searchParams.keys()].some(
        (k) => !['opportunity', 'unit'].includes(k),
      ) ||
      (unit !== null && !/^[a-z0-9][a-z0-9-]{0,79}$/.test(unit))
    )
      return null;
    return (
      url.pathname +
      '?' +
      new URLSearchParams({
        opportunity: id,
        ...(unit === null ? {} : { unit }),
      })
    );
  } catch {
    return null;
  }
}
export function waitlistLink(variables: Prisma.JsonValue): string | null {
  if (
    !variables ||
    typeof variables !== 'object' ||
    Array.isArray(variables) ||
    typeof variables.url_agenda !== 'string' ||
    variables.url_agenda.length > 2048
  )
    return null;
  try {
    const url = new URL(variables.url_agenda),
      id = url.searchParams.get('opportunity'),
      unit = url.searchParams.get('unit');
    if (
      url.protocol !== 'https:' ||
      variables.url_agenda.match(/^https:\/\/[^/?#]+(\/[^?#]*)/)?.[1] !==
        url.pathname ||
      url.hash ||
      id !== variables.__opportunityId ||
      (unit ?? undefined) !== variables.__unitSlug
    )
      return null;
    return safeWaitlistPath(url.pathname + url.search);
  } catch {
    return null;
  }
}
