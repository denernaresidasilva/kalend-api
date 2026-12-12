import { spawnSync } from 'node:child_process';
import { Client } from 'pg';
import { nativeTarget } from '../../test/support/native-postgres.ts';

const target = nativeTarget();
const client = new Client({ connectionString: target.connectionString });
await client.connect();
try {
  if (
    (await client.query('SHOW data_directory')).rows[0].data_directory !==
      target.directory ||
    (
      await client.query(
        "SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace LIMIT 1",
      )
    ).rowCount !== 0
  )
    throw Error('EMPTY_EPHEMERAL_CLUSTER_REQUIRED');
} finally {
  await client.end();
}
for (const args of [
  ['deploy'],
  [
    'diff',
    '--from-config-datasource',
    '--to-schema',
    'prisma/schema.prisma',
    '--exit-code',
  ],
]) {
  const child = spawnSync(
    'node_modules/.bin/prisma',
    ['migrate', ...args, '--config', 'prisma.config.ts'],
    {
      env: {
        ...process.env,
        DATABASE_URL: target.connectionString,
        DOTENV_CONFIG_PATH: '/dev/null',
      },
      stdio: 'inherit',
    },
  );
  if (child.status !== 0) {
    console.error(
      child.status === 2
        ? 'RELEASE_SCHEMA_DRIFT'
        : 'RELEASE_SCHEMA_VALIDATION_FAILED',
    );
    process.exitCode = child.status ?? 1;
    break;
  }
}
