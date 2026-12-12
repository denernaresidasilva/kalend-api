import 'dotenv/config';
import { lstatSync, readFileSync, mkdtempSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createVerifiedBackup, hashDump } from './dev-backup-roundtrip.mjs';
import { devRuntimeUrl } from './unit-scope-compatibility.mjs';
import { execFileSync } from 'node:child_process';
import { hostname, userInfo } from 'node:os';
import { readLedger } from './dev-ledger.mjs';

import {
  app,
  automaticBackupAuthorized,
  enforceBackup,
  validateEvidence,
  digest,
} from './dev-backup-policy.mjs';

const [path, sha, ref, kind] = process.argv.slice(2);
if (path !== app + '/.dev-backup-verified.json' || !/^[a-f0-9]{40}$/.test(sha))
  throw Error('DEV_BACKUP_CONTEXT_REQUIRED');
async function readEvidence() {
  if (automaticBackup) return captureDevBackup();
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    process.getuid?.() === 0 ||
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077
  )
    throw Error('PRIVATE_OWNED_BACKUP_EVIDENCE_REQUIRED');
  const e = JSON.parse(readFileSync(path, 'utf8'));
  validateEvidence(e, Date.now());
  return { e, dumpDigest: await hashDump(e.dumpPath) };
}

const git = (...args) =>
  execFileSync('git', ['-C', app, ...args], { encoding: 'utf8' }).trim();
const policy = JSON.parse(
  git('show', sha + ':scripts/ops/dev-backup-policy.json'),
);
const { rows, files, identity } = await readLedger();
const ledgerDigest = digest(rows);
const filesDigest = digest(files);
// Authorization covers this exact DDL release from the reviewed 63-migration DEV ledger.
const automaticBackup = automaticBackupAuthorized(rows, files);

async function captureDevBackup() {
  const release = realpathSync(process.cwd());
  const root = join(userInfo().homedir, '.kalend-releases', 'api');
  const stat = lstatSync(release);
  if (
    dirname(release) !== root ||
    !basename(release).startsWith(sha + '.') ||
    !stat.isDirectory() ||
    stat.uid !== process.getuid() ||
    stat.mode & 0o077
  )
    throw Error('DEV_BACKUP_RELEASE_DIRECTORY_REQUIRED');
  const url = new URL(devRuntimeUrl(process.env.DATABASE_URL));
  let backup;
  await readLedger(async (source, currentRows, currentFiles) => {
    if (
      digest(currentRows) !== ledgerDigest ||
      digest(currentFiles) !== filesDigest
    )
      throw Error('DEV_BACKUP_LEDGER_CHANGED');
    const {
      rows: [role],
    } = await source.query(`SELECT
      rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
        OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid)
        OR EXISTS (SELECT 1 FROM pg_database WHERE datdba = r.oid) AS privileged,
      current_setting('server_version_num')::int AS version
      FROM pg_roles r WHERE rolname = current_user`);
    if (
      role?.privileged !== false ||
      role.version < 160000 ||
      role.version >= 170000
    )
      throw Error('DEV_BACKUP_SOURCE_ROLE_OR_VERSION_INVALID');
    backup = await createVerifiedBackup({
      source,
      ledgerDigest,
      bin: '/usr/lib/postgresql/16/bin',
      artifact: mkdtempSync(join(release, '.dev-backup-')),
      sourceConnection: {
        host: url.searchParams.get('host') ?? url.hostname,
        port: 5432,
        database: 'kalend_dev',
        user: 'kalend_dev_runtime',
        password: decodeURIComponent(url.password),
      },
    });
  });
  console.error(
    'DEV_BACKUP_SNAPSHOT_RESTORED tables=' + backup.e.tables,
    backup.dumpDigest,
  );
  return backup;
}
const now = Date.now();
const decision = await enforceBackup(
  policy,
  {
    ...identity,
    kind,
    ref,
    sha,
    now,
    uid: process.getuid(),
    app: realpathSync(app),
    host: hostname().split('.')[0],
    account: userInfo().username,
    branch: git('branch', '--show-current'),
    tip: git('rev-parse', 'refs/remotes/origin/develop'),
    ledgerDigest,
    filesDigest,
  },
  readEvidence,
  Date.now,
);
console.log(decision, sha, 'pending=' + (files.length - rows.length));
