import {
  fundedUseValue,
  weightedCents,
} from '../operations/package-funding.js';
import { hasControlCharacters } from '../common/control-text.js';
const use = (status = 'CONSUMED') => ({
  status,
  allocatedCents: 1001,
  session: {
    wallet: {
      status: 'EXPIRED',
      expiresAt: new Date('2020-01-01'),
      sourceSale: {
        totalCents: 3000,
        payments: [{ amountCents: 3000 }],
        refunds: [{ amountCents: 1500 }],
      },
    },
  },
});
it('recognizes consumed prepaid value after expiry while reflecting source refunds', () => {
  expect(fundedUseValue(use())).toBe(500);
  expect(fundedUseValue(use('RESERVED'))).toBe(0);
  expect(fundedUseValue(use('REVERSED'))).toBe(0);
});
it('allocates every settled cent deterministically without floating point', () => {
  expect(weightedCents(2, [1, 1, 1])).toEqual([1, 1, 0]);
  expect(weightedCents(1000000000, [1, 2, 3]).reduce((a, b) => a + b, 0)).toBe(
    1000000000,
  );
});
it('rejects control characters without rejecting accented names or emoji', () => {
  expect(hasControlCharacters('ação ✂️')).toBe(false);
  expect(hasControlCharacters('a\n')).toBe(true);
  expect(hasControlCharacters('\u007f')).toBe(true);
});
