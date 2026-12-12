import 'dotenv/config';
import { Client } from 'pg';
import { devRuntimeUrl } from './unit-scope-compatibility.mjs';
import {
  validateLedger,
  migrationFiles,
  digest,
} from './dev-backup-policy.mjs';
export async function readLedger(inspect) {
  const files = migrationFiles('prisma/migrations');
  const c = new Client({
    connectionString: devRuntimeUrl(process.env.DATABASE_URL),
    connectionTimeoutMillis: 5000,
  });
  await c.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const [identity] = (
      await c.query(
        'SELECT current_database() AS database,current_user AS role',
      )
    ).rows;
    if (
      identity?.database !== 'kalend_dev' ||
      identity.role !== 'kalend_dev_runtime'
    )
      throw Error('DEV_RUNTIME_TARGET_REQUIRED');
    const [{ unfinished }] = (
      await c.query(
        'SELECT EXISTS(SELECT 1 FROM public."_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS unfinished',
      )
    ).rows;
    const rows = (
      await c.query(
        'SELECT migration_name,checksum FROM public."_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name',
      )
    ).rows;

    validateLedger(rows, files, unfinished);
    await inspect?.(c, rows, files);
    await c.query('ROLLBACK');
    return { rows, files, identity };
  } finally {
    await c.end();
  }
}
export function verifyComplete(rows, files) {
  if (rows.length !== files.length) throw Error('DEV_INCOMPLETE_LEDGER');
  validateLedger(rows, files, false);
  return digest(rows);
}
