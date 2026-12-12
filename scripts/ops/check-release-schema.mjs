import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from 'pg';
import { nativeTarget } from '../../test/support/native-postgres.ts';
import { migrationFiles } from './dev-backup-policy.mjs';
import { verifyComplete } from './dev-ledger.mjs';
import { createVerifiedBackup } from './dev-backup-roundtrip.mjs';
import {
  checkStructure,
  readCatalog,
  readStructure,
  summarizeCatalog,
} from './release-schema.mjs';

const target = nativeTarget();
const client = new Client({ connectionString: target.connectionString });
const report = process.argv.includes('--report');
const files = migrationFiles('prisma/migrations');
const baselineCount = 63;
const scratch = join(target.directory, 'schema-check');
const env = {
  ...process.env,
  DATABASE_URL: target.connectionString,
  DOTENV_CONFIG_PATH: '/dev/null',
};
function prisma(...args) {
  return execFileSync('node_modules/.bin/prisma', ['migrate', ...args], {
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}
async function snapshot(expected) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const { rows } = await client.query(`SELECT migration_name, checksum
      FROM public."_prisma_migrations"
      WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`);
    const ledger = verifyComplete(rows, expected);
    const catalog = await readCatalog(client);
    const structure = summarizeCatalog(catalog);
    if (report)
      writeFileSync(
        join(scratch, `catalog-${rows.length}.json`),
        JSON.stringify(catalog, null, 2),
      );
    else checkStructure(ledger, structure);
    return [ledger, structure];
  } finally {
    await client.query('ROLLBACK');
  }
}

async function verifyBackupRoundtrip(ledgerDigest) {
  await client.query(`CREATE ROLE kalend_backup_fixture LOGIN NOSUPERUSER NOCREATEDB
    NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    GRANT USAGE ON SCHEMA public TO kalend_backup_fixture;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO kalend_backup_fixture;
    INSERT INTO public."Plan" (id, name, code, "monthlyPriceCents", "updatedAt")
    VALUES (gen_random_uuid(), 'Backup fixture', 'backup_roundtrip', 1000, now());
    REVOKE SELECT ON public."PaymentEvidence" FROM kalend_backup_fixture`);
  const url = new URL(target.connectionString);
  const sourceConnection = {
    host: url.hostname,
    port: Number(url.port),
    database: url.pathname.slice(1),
    user: 'kalend_backup_fixture',
  };
  const source = new Client(sourceConnection);
  await source.connect();
  try {
    const run = async (name) => {
      const artifact = join(scratch, name);
      mkdirSync(artifact, { mode: 0o700 });
      await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      try {
        return await createVerifiedBackup({
          source,
          sourceConnection,
          artifact,
          ledgerDigest,
          bin: process.env.KALEND_PG_BIN,
        });
      } finally {
        await source.query('ROLLBACK');
      }
    };
    await assert.rejects(run('denied'), /permission denied/);
    assert.equal(existsSync(join(scratch, 'denied', 'verified.json')), false);
    await client.query(
      'GRANT SELECT ON public."PaymentEvidence" TO kalend_backup_fixture',
    );
    const { e, dumpDigest } = await run('verified');
    assert.equal(e.dumpSha256, dumpDigest);
    assert.equal(e.ledgerSha256, ledgerDigest);
    assert.ok(e.tables > 100);
    assert.equal(statSync(e.dumpPath).mode & 0o777, 0o600);
    assert.equal(existsSync(e.restoreDirectory), false);
    console.log('DEV_BACKUP_EPHEMERAL_ROUNDTRIP_VERIFIED', e.tables);
  } finally {
    await source.end();
  }
}

await client.connect();
try {
  assert.equal(
    (await client.query('SHOW data_directory')).rows[0].data_directory,
    target.directory,
  );
  assert.equal(
    (
      await client.query(
        "SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace LIMIT 1",
      )
    ).rowCount,
    0,
    'EMPTY_EPHEMERAL_CLUSTER_REQUIRED',
  );
  mkdirSync(join(scratch, 'migrations'), { recursive: true });
  copyFileSync(
    'prisma/migrations/migration_lock.toml',
    join(scratch, 'migrations/migration_lock.toml'),
  );
  for (const { migration_name: name } of files.slice(0, baselineCount)) {
    mkdirSync(join(scratch, 'migrations', name));
    copyFileSync(
      join('prisma/migrations', name, 'migration.sql'),
      join(scratch, 'migrations', name, 'migration.sql'),
    );
  }
  const config = join(scratch, 'prisma.config.mjs');
  const localConfig = resolve('prisma.config.ts');
  writeFileSync(
    config,
    `import base from ${JSON.stringify(localConfig)};
export default { ...base, schema: ${JSON.stringify(resolve('prisma/schema.prisma'))},
  migrations: { path: ${JSON.stringify(join(scratch, 'migrations'))} } };
`,
  );
  prisma('deploy', '--config', config);
  const baseline = await snapshot(files.slice(0, baselineCount));
  if (process.argv.includes('--backup-roundtrip'))
    await verifyBackupRoundtrip(baseline[0]);
  prisma('deploy', '--config', 'prisma.config.ts');
  const candidate = await snapshot(files);
  const modelDiff = prisma(
    'diff',
    '--from-config-datasource',
    '--to-schema',
    'prisma/schema.prisma',
    '--script',
    '--config',
    'prisma.config.ts',
  );

  if (report) {
    console.log(
      JSON.stringify(Object.fromEntries([baseline, candidate]), null, 2),
    );
    console.error(modelDiff);
  } else {
    assert.equal(
      modelDiff,
      readFileSync(
        new URL('./release-prisma-diff.sql', import.meta.url),
        'utf8',
      ).trim(),
      'RELEASE_PRISMA_MODEL_DRIFT',
    );
    await client.query('BEGIN');
    try {
      await client.query(
        'ALTER TABLE public."ClientCyclePayment" DISABLE TRIGGER club_payment_guard',
      );
      const changed = await readStructure(client);
      assert.throws(
        () => checkStructure(candidate[0], changed),
        /RELEASE_SCHEMA_DRIFT: trigger/,
      );
    } finally {
      await client.query('ROLLBACK');
    }
    console.log('RELEASE_SCHEMA_VERIFIED', baselineCount, files.length);
  }
} finally {
  await client.end();
}
