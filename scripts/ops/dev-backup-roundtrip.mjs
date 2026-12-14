import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  createReadStream,
  existsSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { digest } from './dev-backup-policy.mjs';
import {
  checkpoints,
  checkStructure,
  readStructure,
} from './release-schema.mjs';

const exec = promisify(execFile);
const bootstrapRole = 'kalend_restore_bootstrap';
const restoreRole = 'kalend_restore_reader';
const restoreDatabase = 'kalend_restore_verified';
const restorePort = '55432'; // Private socket directory per attempt, with TCP disabled.
const restoredConstraintDigests = new Map([
  ['0ec8f52ca575d98ab1d7d6622045e4c1050d4fef2ec4d8cf0623e20247b639bc',
    'b2830f6533f51dc882bed430742e407ae6dba2a0fcb7b92c0d018786265f6736'],
  ['86c81a77fcef87f3a57d5fbdc7872a0e9c7525633b277a36252b797f98d769d1',
    'ed637aa589ca610fadd6dd1d06f8c0d1b2d174bba487186fe3a07fbf57fddbbb'],
  ['6b2672b955d676a9f2bb161a88730937edd3346a7202852bbeee5e52b7d2f55c',
    '13297d51a1555ce5ec7e0e4c3c6ac0d23e7805114ac1f0c27233c98c24231554'],
  ['3247e4f64d86938426e4f3f634881550be23329bafabae729f00c38557c03404',
    '77fee40aa079aac44484f3c2fe50badfcea4f8cb9ecb929109deab3161064da1'],
  ['e5030c0c9163408b1bdb891d56fe7fee00926c91336c685461d34b6fb923921e',
    '6a12f2c411fa36c202f16cab8db13f80612956120cb33e6c31d54e9c1510aa18'],
]);

export async function hashDump(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function fingerprint(client, expectedLedger, restored = false) {
  await client.query("SET LOCAL TIME ZONE 'UTC'");
  await client.query("SET LOCAL statement_timeout = '45s'");
  await client.query("SET LOCAL lock_timeout = '3s'");
  await client.query('SET LOCAL row_security = off');
  const structure = await readStructure(client);
  if (restored) {
    // PostgreSQL reparses CHECK expressions with differently grouped ANDs.
    // Accept only the exact restored catalog reviewed for the source ledger.
    const constraintDigest = restoredConstraintDigests.get(expectedLedger);
    if (
      !constraintDigest || structure.constraint?.digest !== constraintDigest ||
      structure.constraint.count !==
        checkpoints[expectedLedger]?.constraint.count
    )
      throw Error('DEV_BACKUP_RESTORED_CONSTRAINTS_CHANGED');
    checkStructure(expectedLedger, {
      ...structure,
      constraint: checkpoints[expectedLedger].constraint,
    });
  } else {
    checkStructure(expectedLedger, structure);
  }
  const { rows: ledger } = await client.query(`SELECT migration_name, checksum
    FROM public."_prisma_migrations"
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`);
  if (digest(ledger) !== expectedLedger)
    throw Error('DEV_BACKUP_LEDGER_CHANGED');
  const {
    rows: [{ unsupported }],
  } = await client.query(`SELECT
    EXISTS (SELECT 1 FROM pg_namespace WHERE nspname NOT IN ('public','information_schema')
      AND left(nspname, 3) <> 'pg_')
    OR EXISTS (SELECT 1 FROM pg_extension WHERE extname <> 'plpgsql')
    OR EXISTS (SELECT 1 FROM pg_largeobject_metadata)
    OR EXISTS (SELECT 1 FROM pg_foreign_table) AS unsupported`);
  if (unsupported) throw Error('DEV_BACKUP_SCHEMA_OUTSIDE_REVIEWED_SCOPE');
  const { rows: tables } =
    await client.query(`SELECT format('%I.%I', schemaname, tablename) AS name
    FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename COLLATE "C"`);
  const contents = [];
  for (const { name } of tables) {
    const {
      rows: [row],
    } = await client.query(`SELECT count(*)::text AS count,
      md5(coalesce(string_agg(rowhash, '' ORDER BY rowhash COLLATE "C"), '')) AS fingerprint
      FROM (SELECT md5(to_jsonb(t)::text) AS rowhash FROM ${name} t) hashes`);
    contents.push({ name, ...row });
  }
  return {
    schema: digest(structure),
    contents: digest(contents),
    tables: contents.length,
  };
}

// The source must be the already checked, open, repeatable-read transaction used
// by the ledger gate. pg_dump imports that transaction's snapshot.
export async function createVerifiedBackup({
  source,
  sourceConnection,
  artifact,
  bin,
  ledgerDigest,
}) {
  const scratch = mkdtempSync('/tmp/kalend-restore-dev-');
  const data = join(scratch, 'data');
  const archive = join(artifact, 'kalend_dev.dump');
  const passwordFile = join(scratch, 'source.pgpass');
  const baseEnv = {
    PATH: '/usr/bin:/bin',
    LANG: 'C.UTF-8',
    PGTZ: 'UTC',
    PGCONNECT_TIMEOUT: '5',
  };
  const restoreConnection = {
    host: scratch,
    port: Number(restorePort),
    database: restoreDatabase,
    ssl: false,
    user: restoreRole,
    password: '',
    connectionTimeoutMillis: 5000,
  };
  const run = async (tool, args, options = {}) => {
    try {
      return await exec(join(bin, tool), args, {
        env: baseEnv,
        timeout: 120000,
        maxBuffer: 512 * 1024,
        ...options,
      });
    } catch {
      // PostgreSQL diagnostics may contain data. Log only the failed operation.
      throw Error(`DEV_BACKUP_${tool.toUpperCase()}_FAILED`);
    }
  };
  let startAttempted = false;
  let verified;
  try {
    const { stdout: version } = await run('postgres', ['--version']);
    if (!version.startsWith('postgres (PostgreSQL) 16.'))
      throw Error('DEV_BACKUP_POSTGRES_16_REQUIRED');
    const {
      rows: [{ snapshot }],
    } = await source.query('SELECT pg_export_snapshot() AS snapshot');
    if (!/^[0-9A-F]+-[0-9A-F]+-\d+$/.test(snapshot))
      throw Error('DEV_BACKUP_SNAPSHOT_INVALID');
    const expected = await fingerprint(source, ledgerDigest);
    const { host, port, database, user, password } = sourceConnection;
    const escape = (field) => String(field).replace(/[\\:]/g, '\\$&');
    if (/\r|\n/.test(password ?? ''))
      throw Error('DEV_BACKUP_PASSWORD_FORMAT_INVALID');
    writeFileSync(
      passwordFile,
      [host, port, database, user, password ?? ''].map(escape).join(':') + '\n',
      { mode: 0o600, flag: 'wx' },
    );
    await run(
      'pg_dump',
      [
        '-h',
        host,
        '-p',
        String(port),
        '-U',
        user,
        '-d',
        database,
        '--no-password',
        '--format=custom',
        '--lock-wait-timeout=3s',
        `--snapshot=${snapshot}`,
        '--file',
        archive + '.partial',
      ],
      {
        env: {
          ...baseEnv,
          PGPASSFILE: passwordFile,
          PGOPTIONS: '-c default_transaction_read_only=on',
        },
      },
    );
    rmSync(passwordFile);
    if (!statSync(archive + '.partial').size)
      throw Error('DEV_BACKUP_DUMP_EMPTY');
    chmodSync(archive + '.partial', 0o600);
    renameSync(archive + '.partial', archive);
    const archiveDigest = await hashDump(archive);

    await run('initdb', [
      '-D',
      data,
      '-U',
      bootstrapRole,
      '--auth-local=trust',
      '--auth-host=reject',
      '--no-locale',
      '--encoding=UTF8',
    ]);
    startAttempted = true;
    await run('pg_ctl', [
      '-D',
      data,
      '-l',
      join(artifact, 'restore-server.log'),
      '-w',
      '-t',
      '15',
      '-o',
      `-c listen_addresses='' -k ${scratch} -p ${restorePort}`,
      'start',
    ]);
    const bootstrap = new Client({
      ...restoreConnection,
      database: 'postgres',
      user: bootstrapRole,
    });
    await bootstrap.connect();
    try {
      await bootstrap.query(`CREATE ROLE ${restoreRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
        NOREPLICATION NOBYPASSRLS; GRANT pg_read_all_settings TO ${restoreRole}`);
      await bootstrap.query(
        `CREATE DATABASE ${restoreDatabase} OWNER ${restoreRole} TEMPLATE template0`,
      );
    } finally {
      await bootstrap.end();
    }
    const restore = new Client(restoreConnection);
    await restore.connect();
    try {
      const {
        rows: [identity],
      } = await restore.query(`SELECT current_database() AS database,
        current_user AS role, current_setting('data_directory') AS directory,
        current_setting('listen_addresses') AS listen, rolsuper
        FROM pg_roles WHERE rolname = current_user`);
      if (
        identity?.database !== restoreDatabase ||
        identity.role !== restoreRole ||
        identity.directory !== data ||
        identity.listen !== '' ||
        identity.rolsuper !== false
      )
        throw Error('DEV_BACKUP_RESTORE_TARGET_INVALID');
      await run(
        'pg_restore',
        [
          '-h',
          scratch,
          '-p',
          restorePort,
          '-U',
          restoreRole,
          '-d',
          restoreDatabase,
          '--no-password',
          '--no-owner',
          '--no-acl',
          '--single-transaction',
          '--exit-on-error',
          archive,
        ],
        { env: { ...baseEnv, PGPASSFILE: '/dev/null' } },
      );
      await restore.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const observed = await fingerprint(restore, ledgerDigest, true);
      if (
        observed.contents !== expected.contents ||
        observed.tables !== expected.tables
      )
        throw Error('DEV_BACKUP_RESTORE_CONTENT_MISMATCH');
      await restore.query('ROLLBACK');
      const dumpDigest = await hashDump(archive);
      if (dumpDigest !== archiveDigest) throw Error('BACKUP_CONTENT_CHANGED');
      verified = {
        e: {
          database: database,
          restoreDirectory: scratch,
          restoreVerified: true,
          verifiedAt: new Date().toISOString(),
          dumpPath: archive,
          dumpSha256: archiveDigest,
          ledgerSha256: ledgerDigest,
          sourceSchema: expected.schema,
          ...observed,
        },
        dumpDigest,
      };
    } finally {
      await restore.end();
    }
  } finally {
    rmSync(passwordFile, { force: true });
    if (startAttempted && existsSync(join(data, 'postmaster.pid'))) {
      try {
        execFileSync(
          join(bin, 'pg_ctl'),
          ['-D', data, '-m', 'fast', '-w', '-t', '15', 'stop'],
          { env: baseEnv, stdio: 'ignore', timeout: 20000 },
        );
      } catch {
        throw Error('DEV_BACKUP_RESTORE_STOP_FAILED');
      }
    }
    rmSync(scratch, { recursive: true, force: true });
  }
  writeFileSync(
    join(artifact, 'verified.json'),
    JSON.stringify(verified.e, null, 2) + '\n',
    { mode: 0o600, flag: 'wx' },
  );
  return verified;
}
