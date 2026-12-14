import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const digest = (rows) => sha256(JSON.stringify(rows));
export const app = '/home/kalend-api-dev/htdocs/api-dev.kalend.tech/app';

export function migrationFiles(dir) {
  const entries = readdirSync(dir, { withFileTypes: true });
  if (
    entries.some(
      (e) =>
        e.isSymbolicLink() ||
        (e.isDirectory() &&
          !lstatSync(join(dir, e.name, 'migration.sql')).isFile()),
    )
  )
    throw Error('DEV_MIGRATION_TREE_INVALID');
  return entries
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .sort()
    .map((migration_name) => ({
      migration_name,
      checksum: sha256(
        readFileSync(join(dir, migration_name, 'migration.sql')),
      ),
    }));
}

export function validateLedger(rows, files, unfinished) {
  if (
    unfinished !== false ||
    !rows.length ||
    rows.length > files.length ||
    rows.some(
      ({ migration_name, checksum }, i) =>
        migration_name !== files[i].migration_name ||
        checksum !== files[i].checksum,
    )
  )
    throw Error('DEV_MIGRATION_LEDGER_INCOMPATIBLE');
}

export function automaticBackupAuthorized(rows, files) {
  const transitions = {
    63: [
      '6b2672b955d676a9f2bb161a88730937edd3346a7202852bbeee5e52b7d2f55c',
      '3247e4f64d86938426e4f3f634881550be23329bafabae729f00c38557c03404',
    ],
    64: [
      '3247e4f64d86938426e4f3f634881550be23329bafabae729f00c38557c03404',
      'e5030c0c9163408b1bdb891d56fe7fee00926c91336c685461d34b6fb923921e',
    ],
    65: [
      'e5030c0c9163408b1bdb891d56fe7fee00926c91336c685461d34b6fb923921e',
      '86c81a77fcef87f3a57d5fbdc7872a0e9c7525633b277a36252b797f98d769d1',
    ],
    66: [
      '86c81a77fcef87f3a57d5fbdc7872a0e9c7525633b277a36252b797f98d769d1',
      '0ec8f52ca575d98ab1d7d6622045e4c1050d4fef2ec4d8cf0623e20247b639bc',
      71,
    ],
    71: [
      '0ec8f52ca575d98ab1d7d6622045e4c1050d4fef2ec4d8cf0623e20247b639bc',
      'f5eb278fe5c06e11df94fac3e27630fbe8f775686f190084f5161c6079ecfbbe',
    ],
  };
  const authorized = transitions[rows.length];
  return (
    !!authorized &&
    files.length === (authorized[2] ?? rows.length + 1) &&
    digest(rows) === authorized[0] &&
    digest(files) === authorized[1]
  );
}

export function verifyIntegrity(e, dumpDigest, ledgerDigest) {
  if (dumpDigest !== e.dumpSha256) throw Error('BACKUP_CONTENT_CHANGED');
  if (ledgerDigest !== e.ledgerSha256)
    throw Error('BACKUP_SCHEMA_NO_LONGER_CURRENT');
}

export function validateEvidence(e, now) {
  const age = now - Date.parse(e.verifiedAt);
  if (
    e.database !== 'kalend_dev' ||
    e.restoreVerified !== true ||
    typeof e.verifiedAt !== 'string' ||
    !Number.isFinite(age) ||
    age < 0 ||
    typeof e.restoreDirectory !== 'string' ||
    !e.restoreDirectory.startsWith('/tmp/kalend-') ||
    typeof e.dumpPath !== 'string' ||
    !e.dumpPath ||
    !/^[a-f0-9]{64}$/.test(e.ledgerSha256) ||
    !/^[a-f0-9]{64}$/.test(e.dumpSha256)
  )
    throw Error('DEV_RESTORE_EVIDENCE_INVALID');
  return age;
}

export async function enforceBackup(
  policy,
  ctx,
  readEvidence,
  clock = () => ctx.now,
) {
  if (
    ctx.host !== 'srv1119527' ||
    ctx.account !== 'kalend-api-dev' ||
    !Number.isInteger(ctx.uid) ||
    ctx.uid <= 0 ||
    ctx.kind !== 'api' ||
    ctx.ref !== 'refs/heads/develop' ||
    ctx.branch !== 'develop' ||
    ctx.database !== 'kalend_dev' ||
    ctx.role !== 'kalend_dev_runtime' ||
    ctx.app !== app ||
    !/^[a-f0-9]{40}$/.test(ctx.sha) ||
    ctx.sha !== ctx.tip
  )
    throw Error('DEV_BACKUP_CONTEXT_REQUIRED');
  const waiver = policy?.exception;
  if (
    policy?.version === 1 &&
    waiver?.id === 'KALEND-API-DEV-20261212' &&
    waiver.mode === 'waive-restored-backup' &&
    waiver.scope === 'kalend-api-dev/develop/kalend_dev' &&
    waiver.expiresAt === '2027-01-12T03:00:00Z' &&
    ctx.now >= Date.parse('2026-12-12T00:00:00Z') &&
    ctx.now < Date.parse(waiver.expiresAt) &&
    ctx.filesDigest === waiver.target &&
    (ctx.ledgerDigest === waiver.baseline || ctx.ledgerDigest === waiver.target)
  )
    return (
      'DEV_RESTORED_BACKUP_WAIVED ' +
      waiver.id +
      ' NO_RECENT_BACKUP_VERIFIED TEST_DATA_RECOVERY_NOT_GUARANTEED'
    );
  const { e, dumpDigest } = await readEvidence();
  if (validateEvidence(e, clock()) > 21600000)
    throw Error('FRESH_RESTORED_DEV_BACKUP_REQUIRED');
  verifyIntegrity(e, dumpDigest, ctx.ledgerDigest);
  return 'DEV_BACKUP_RESTORE_EVIDENCE_VERIFIED';
}
