import { mayTransition } from './cycle-payment.js';
it('protects settled payments from delayed events', () => {
  expect(mayTransition('PROCESSING', 'PENDING')).toBe(false);
  expect(mayTransition('APPROVED', 'DECLINED')).toBe(false);
  expect(mayTransition('APPROVED', 'APPROVED')).toBe(false);
  expect(mayTransition('APPROVED', 'REFUNDED')).toBe(true);
  expect(mayTransition('REFUNDED', 'APPROVED')).toBe(false);
  expect(mayTransition('DECLINED', 'APPROVED')).toBe(true);
});
