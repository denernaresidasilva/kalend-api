import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    globals: true,
    fileParallelism: false,
    include: [
      'test/bookings.native.ts',
      'test/client-service-gateway.native.ts',
      'test/team-security.native.ts',
      'test/team-invitations.native.ts',
      'test/units.native.ts',
      'test/unit-lifecycle.native.ts',
      'test/inventory-transfers.native.ts',
      'test/widget.native.ts',
      'test/campaigns.native.ts',
      'test/intelligence.native.ts',
      'test/reviews.native.ts',
      'test/resources.native.ts',
      'test/intake.native.ts',
      'test/password-security.native.ts',
      'test/operations.native.ts',
      'test/entitlement-native.native.ts',
      'test/system-pages.native.ts',
      'test/release-access.native.ts',
      'test/entitlement-backfill.e2e-spec.ts',
    ],
    testTimeout: 30000,
  },
});
