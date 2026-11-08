import { readFileSync, realpathSync, statSync } from 'node:fs';
/** A local QA flag alone can never reclassify a shared DEV/PROD database. */
export function isolatedQa(env: NodeJS.ProcessEnv = process.env) {
  if (env.KALEND_QA_ISOLATED !== 'true') return false;
  try {
    const u = new URL(env.DATABASE_URL ?? ''),
      path = env.KALEND_NATIVE_PG_DATA ?? '';
    return (
      ['postgres:', 'postgresql:'].includes(u.protocol) &&
      u.hostname === '127.0.0.1' &&
      u.username === 'kalend_audit' &&
      Number(u.port) > 1024 &&
      /^\/kalend_audit_ephemeral_[a-z0-9]+$/.test(u.pathname) &&
      /^\/tmp\/kalend-native-pg-[A-Za-z0-9]+$/.test(path) &&
      realpathSync(path) === path &&
      statSync(path).uid === process.getuid?.() &&
      readFileSync(path + '/KALEND_AUDIT_EPHEMERAL', 'utf8') ===
        u.pathname.slice(1)
    );
  } catch {
    return false;
  }
}
