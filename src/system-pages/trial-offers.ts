import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import type { Prisma, TrialOffer } from '@prisma/client';
import {
  boolean,
  integer,
  object,
  string,
  uuid,
} from '../common/validation.js';
import { checkoutTargets, choice } from './page-content.js';

const endActions = ['EXPIRE', 'OFFER_CHECKOUT'] as const;

function date(value: unknown, name: string) {
  const input = string(value, name, 40);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(input))
    throw new BadRequestException('TRIAL_OFFER_DATE_INVALID');
  const time = new Date(input);
  if (
    !Number.isFinite(+time) ||
    time.toISOString().replace('.000Z', 'Z') !== input.replace('.000Z', 'Z')
  )
    throw new BadRequestException('TRIAL_OFFER_DATE_INVALID');
  return time;
}

export function trialOfferInput(input: unknown) {
  const row = object(input, [
    'planId',
    'name',
    'days',
    'startsAt',
    'endsAt',
    'enabled',
    'maxActivations',
    'endAction',
    'checkoutTarget',
    'requiresCard',
    'eligibility',
  ]);
  integer(row.days, 'dias', 1, 365);
  const startsAt = date(row.startsAt, 'início');
  const endsAt = row.endsAt == null ? null : date(row.endsAt, 'fim');
  if (endsAt && endsAt <= startsAt)
    throw new BadRequestException('TRIAL_OFFER_DATE_INVALID');
  if (row.maxActivations != null) integer(row.maxActivations, 'limite', 1);
  boolean(row.enabled, 'status');
  boolean(row.requiresCard, 'cartão');
  if (row.requiresCard === true)
    throw new BadRequestException('TRIAL_CARD_MANDATE_UNAVAILABLE');
  if (row.eligibility !== undefined) choice(row.eligibility, ['NEW_EMAIL']);
  return {
    planId: uuid(row.planId),
    name: string(row.name, 'nome', 100),
    days: row.days as number,
    startsAt,
    endsAt,
    enabled: row.enabled === true,
    maxActivations:
      row.maxActivations == null ? null : (row.maxActivations as number),
    endAction: choice(row.endAction, endActions),
    checkoutTarget: choice(row.checkoutTarget, checkoutTargets),
  };
}

type OfferAvailability = Pick<
  TrialOffer,
  | 'id'
  | 'name'
  | 'days'
  | 'enabled'
  | 'startsAt'
  | 'endsAt'
  | 'activations'
  | 'maxActivations'
>;
export function availableOffer(offer: OfferAvailability, now: Date) {
  return (
    offer.enabled &&
    offer.startsAt <= now &&
    (!offer.endsAt || now < offer.endsAt) &&
    (offer.maxActivations === null || offer.activations < offer.maxActivations)
  );
}

export async function reserveOffer(
  tx: Prisma.TransactionClient,
  planId: string,
  offerId: string | undefined,
  now: Date,
) {
  if (!offerId) {
    // Once a plan is managed by campaigns, its legacy offer cannot bypass a pause or cap.
    if (await tx.trialOffer.count({ where: { planId } }))
      throw new ForbiddenException('TRIAL_OFFER_UNAVAILABLE');
    return null;
  }
  await tx.$queryRaw`SELECT id FROM "TrialOffer" WHERE id = ${offerId}::uuid FOR UPDATE`;
  const offer = await tx.trialOffer.findFirst({
    where: { id: offerId, planId },
  });
  if (!offer || !availableOffer(offer, now))
    throw new ForbiddenException('TRIAL_OFFER_UNAVAILABLE');
  await tx.trialOffer.update({
    where: { id: offer.id },
    data: { activations: { increment: 1 }, updatedAt: offer.updatedAt },
  });
  return offer;
}

export function validateOfferChange(
  previous: TrialOffer,
  planId: string,
  maximum: number | null,
) {
  if (
    (previous.activations && previous.planId !== planId) ||
    (maximum !== null && maximum < previous.activations)
  )
    throw new ConflictException('TRIAL_OFFER_ACTIVATIONS_CONFLICT');
}
