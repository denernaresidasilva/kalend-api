import { isolatedQa } from './qa-isolation.js';
it.each(['kalend_dev', 'kalend_prod', 'kalend', 'kalend_staging'])(
  'never reclassifies an existing database %s with a QA flag',
  (db) => {
    expect(
      isolatedQa({
        KALEND_QA_ISOLATED: 'true',
        DATABASE_URL: `postgresql://kalend_audit@127.0.0.1:5555/${db}`,
        KALEND_NATIVE_PG_DATA: '/tmp/kalend-native-pg-invalid',
      }),
    ).toBe(false);
  },
);
it('does not accept a remote host or a flag without an owned ephemeral cluster marker', () => {
  expect(
    isolatedQa({
      KALEND_QA_ISOLATED: 'true',
      DATABASE_URL:
        'postgresql://kalend_audit@remote.invalid:5555/kalend_audit_ephemeral_test',
    }),
  ).toBe(false);
  expect(isolatedQa({ KALEND_QA_ISOLATED: 'true' })).toBe(false);
});
