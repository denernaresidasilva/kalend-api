import { describe, it, expect } from 'vitest';
import { assertCapabilities, requiredCapabilities } from './capabilities.js';
describe('individual restrictions reduce existing RBAC rights', () => {
  it.each([
    '/operations/board',
    '/OPERATIONS/SALES',
    '/operations/sales/a/payments/',
    '/operations/packages/sales',
    '/operations/gift-cards/sales/a/redeem',
  ])('requires POS for %s', (path) =>
    expect(requiredCapabilities('POST', path)).toContain('pos'),
  );
  it('requires separate cash and refund permissions', () => {
    expect(requiredCapabilities('POST', '/operations/cash/a/close')).toEqual([
      'pos',
      'cash_manage',
    ]);
    expect(
      requiredCapabilities('POST', '/operations/receipts/a/refund'),
    ).toEqual(['pos', 'refunds']);
    expect(requiredCapabilities('GET', '/operations/inventory')).toEqual([
      'inventory',
    ]);
    expect(
      requiredCapabilities('GET', '/operations/financial-report/entries'),
    ).toEqual(['reports']);
  });
  it('denies a restricted staff action while allowing unrelated work and protecting owner recovery', () => {
    const member = {
      role: 'RECEPTIONIST',
      restrictedCapabilities: ['cash_manage'],
    };
    expect(() => assertCapabilities(member, ['cash_manage'])).toThrow();
    expect(() => assertCapabilities(member, ['pos'])).not.toThrow();
    expect(() =>
      assertCapabilities({ ...member, role: 'OWNER' }, ['cash_manage']),
    ).not.toThrow();
  });
});
