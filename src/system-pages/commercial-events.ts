import type { Prisma } from '@prisma/client';

export const browserEvents = [
  'VISIT',
  'BUY_CLICK',
  'TRIAL_CLICK',
  'SIGNUP_STARTED',
] as const;
export const funnelEvents = [
  ...browserEvents,
  'SIGNUP_COMPLETED',
  'COMPANY_CREATED',
  'TRIAL_ACTIVATED',
  'CHECKOUT_STARTED',
  'PAYMENT_CONFIRMED',
  'SUBSCRIPTION_ACTIVATED',
  'TRIAL_CONVERTED',
  'SIGNUP_ERROR',
  'CHECKOUT_ERROR',
  'PAYMENT_FAILED',
  'ACTIVATION_REVIEW',
] as const;

export async function signupEvents(
  tx: Prisma.TransactionClient,
  correlationId: string,
  trial: boolean,
) {
  await tx.commercialEvent.createMany({
    data: [
      'SIGNUP_COMPLETED',
      'COMPANY_CREATED',
      ...(trial ? ['TRIAL_ACTIVATED'] : []),
    ].map((kind) => ({ kind, subjectId: correlationId, correlationId })),
    skipDuplicates: true,
  });
}

export const commercialLogModules = ['ACQUISITION', 'BILLING'] as const;
export const commercialLogKinds = {
  ACQUISITION: [
    ...browserEvents,
    'SIGNUP_COMPLETED',
    'COMPANY_CREATED',
    'TRIAL_ACTIVATED',
    'SIGNUP_ERROR',
  ],
  BILLING: [
    'CHECKOUT_STARTED',
    'PAYMENT_CONFIRMED',
    'SUBSCRIPTION_ACTIVATED',
    'TRIAL_CONVERTED',
    'CHECKOUT_ERROR',
    'PAYMENT_FAILED',
    'ACTIVATION_REVIEW',
  ],
};
export const commercialFailures = [
  'SIGNUP_ERROR',
  'CHECKOUT_ERROR',
  'PAYMENT_FAILED',
  'ACTIVATION_REVIEW',
];
