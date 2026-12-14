import { verifyComplete } from '../ops/dev-ledger.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
  statSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  app,
  automaticBackupAuthorized,
  verifyIntegrity,
  enforceBackup,
  validateEvidence,
  validateLedger,
  migrationFiles,
  digest,
} from '../ops/dev-backup-policy.mjs';

const read = (path) => readFileSync(path, 'utf8');
const script = read('scripts/ops/deploy-dev.sh');
const policy = JSON.parse(read('scripts/ops/dev-backup-policy.json'));
const now = Date.parse('2026-12-15T12:00:00Z');
const files = migrationFiles('prisma/migrations');
const baseline = files.slice(0, 58);
const approved = {
  version: 1,
  exception: {
    mode: 'waive-restored-backup',
    id: 'KALEND-API-DEV-20261212',
    scope: 'kalend-api-dev/develop/kalend_dev',
    expiresAt: '2027-01-12T03:00:00Z',
    baseline: digest(baseline),
    target: digest(files.slice(0, 63)),
  },
};
const ctx = {
  now,
  age: 21600001,
  uid: 1022,
  host: 'srv1119527',
  account: 'kalend-api-dev',
  kind: 'api',
  app,
  ref: 'refs/heads/develop',
  branch: 'develop',
  database: 'kalend_dev',
  role: 'kalend_dev_runtime',
  sha: 'a'.repeat(40),
  tip: 'a'.repeat(40),
  filesDigest: approved.exception.target,
  ledgerDigest: digest(baseline),
};

test('waiver does not open evidence even if absent or corrupt, and expires exactly at cutoff', async () => {
  if (policy.exception !== null) assert.deepEqual(policy, approved);
  const absent = () => {
    throw Error('MISSING_EVIDENCE');
  };
  const end = Date.parse(approved.exception.expiresAt);
  for (const ledgerDigest of [ctx.ledgerDigest, ctx.filesDigest]) {
    const result = await enforceBackup(
      approved,
      { ...ctx, ledgerDigest, now: end - 1 },
      absent,
    );
    assert.match(
      result,
      /DEV_RESTORED_BACKUP_WAIVED KALEND-API-DEV-20261212 NO_RECENT_BACKUP_VERIFIED TEST_DATA_RECOVERY_NOT_GUARANTEED/,
    );
  }
  for (const change of [
    { now: end },
    { now: end + 1 },
    { filesDigest: 'changed' },
    { ledgerDigest: 'partial' },
  ])
    await assert.rejects(
      enforceBackup(approved, { ...ctx, ...change }, absent),
      /MISSING_EVIDENCE/,
    );
  for (const exception of [
    null,
    ...[
      { id: 'other' },
      { scope: 'prod' },
      { mode: 'other' },
      { expiresAt: '2030-01-01' },
    ].map((change) => ({ ...approved.exception, ...change })),
  ])
    await assert.rejects(
      enforceBackup({ ...approved, exception }, ctx, absent),
      /MISSING_EVIDENCE/,
    );
});
test('PROD, main and non-DEV identities fail before any backup decision', async () => {
  for (const change of [
    { uid: 0 },
    { account: 'kalend-api' },
    { role: 'kalend_prod_runtime' },
    { ref: 'refs/heads/main' },
    { branch: 'main' },
    { sha: 'b'.repeat(40) },
    { account: 'root' },
    { account: 'kalend-dev' },
    { host: 'other' },
    { database: 'kalend_prod' },
    { kind: 'web' },
    { app: '/srv/prod' },
    { role: 'kalend_dev_migrator' },
  ])
    await assert.rejects(
      enforceBackup(approved, { ...ctx, ...change }, () => assert.fail()),
      /CONTEXT_REQUIRED/,
    );
});
for (const [count, target] of [[63, 64], [64, 65], [65, 66], [66, 71], [71, 72]]) {
  test(`the exact ${count}-to-${target} release requires a freshly restored backup`, async () => {
    const deployed = files.slice(0, count);
    const candidate = files.slice(0, target);
    assert.equal(automaticBackupAuthorized(deployed, candidate), true);
    assert.equal(automaticBackupAuthorized(baseline, candidate), false);
    assert.equal(
      automaticBackupAuthorized(files.slice(0, count - 1), candidate),
      false,
    );
    assert.equal(automaticBackupAuthorized(candidate, candidate), false);
    assert.equal(automaticBackupAuthorized(deployed, deployed), false);
    assert.equal(
      automaticBackupAuthorized(deployed, candidate.map((entry, index) =>
        index === count ? { ...entry, checksum: 'modified' } : entry)),
      false,
    );
    const e = {
      verifiedAt: new Date(now + 2000).toISOString(),
      restoreVerified: true,
      database: 'kalend_dev',
      restoreDirectory: '/tmp/kalend-restore-test',
      dumpPath: '/fixture',
      ledgerSha256: digest(deployed),
      dumpSha256: 'a'.repeat(64),
    };
    const context = {
      ...ctx,
      ledgerDigest: digest(deployed),
      filesDigest: digest(candidate),
    };
    const reader = async () => ({ e, dumpDigest: e.dumpSha256 });
    await assert.rejects(
      enforceBackup(approved, context, reader),
      /EVIDENCE_INVALID/,
    );
    assert.equal(
      await enforceBackup(approved, context, reader, () => now + 2000),
      'DEV_BACKUP_RESTORE_EVIDENCE_VERIFIED',
    );
    await assert.rejects(
      enforceBackup(
        approved,
        context,
        async () => ({
          e: { ...e, ledgerSha256: digest(files.slice(0, count - 1)) },
          dumpDigest: e.dumpSha256,
        }),
        () => now + 2000,
      ),
      /BACKUP_SCHEMA_NO_LONGER_CURRENT/,
    );
  });
}

test('strict restoration after revocation, checksum and ledger gates', async () => {
  const e = {
    verifiedAt: new Date(now - ctx.age).toISOString(),
    restoreVerified: true,
    database: 'kalend_dev',
    restoreDirectory: '/tmp/kalend-qa',
    dumpPath: '/fixture',
    ledgerSha256: ctx.ledgerDigest,
    dumpSha256: 'a'.repeat(64),
  };
  const restored = async () => ({ e, dumpDigest: e.dumpSha256 });
  await assert.rejects(enforceBackup(null, ctx, restored), /FRESH_RESTORED/);
  assert.equal(
    await enforceBackup(null, { ...ctx, now: now - 1 }, restored),
    'DEV_BACKUP_RESTORE_EVIDENCE_VERIFIED',
  );
  assert.throws(() => verifyComplete(baseline, files), /INCOMPLETE/);
  assert.equal(verifyComplete(files, files), digest(files));
  assert.equal(validateEvidence(e, now), ctx.age);
  for (const bad of [
    { database: 'kalend' },
    { restoreVerified: false },
    { dumpPath: null },
    { restoreDirectory: '/tmp/other' },
    { verifiedAt: 'bad' },
    { verifiedAt: new Date(now + 1).toISOString() },
    { ledgerSha256: 'bad' },
    { dumpSha256: '' },
  ])
    assert.throws(
      () => validateEvidence({ ...e, ...bad }, now),
      /EVIDENCE_INVALID/,
    );
  verifyIntegrity(e, e.dumpSha256, e.ledgerSha256);
  assert.throws(
    () => verifyIntegrity(e, 'changed', e.ledgerSha256),
    /BACKUP_CONTENT_CHANGED/,
  );
  assert.throws(
    () => verifyIntegrity(e, e.dumpSha256, 'changed'),
    /BACKUP_SCHEMA_NO_LONGER_CURRENT/,
  );
  validateLedger(baseline, files, false);
  for (const rows of [
    [],
    baseline.slice(1),
    [baseline[0], baseline[0]],
    [{ ...baseline[0], checksum: 'changed' }],
  ])
    assert.throws(
      () => validateLedger(rows, files, false),
      /LEDGER_INCOMPATIBLE/,
    );
  assert.throws(
    () => validateLedger(baseline, files, true),
    /LEDGER_INCOMPATIBLE/,
  );
  const gate = read('scripts/ops/require-dev-backup.mjs');
  assert.ok(gate.includes('PRIVATE_OWNED_BACKUP_EVIDENCE_REQUIRED'));
  assert.match(gate, /await readLedger\(\)[^]*await enforceBackup\(/);
  const ledger = read('scripts/ops/dev-ledger.mjs');
  assert.match(
    ledger,
    /devRuntimeUrl\(process.env.DATABASE_URL\)[^]*DEV_RUNTIME_TARGET_REQUIRED[^]*validateLedger\(rows,/,
  );
});

test('official workflow keeps remote migration, rollback compatibility and exact health checks', () => {
  const y = read('.github/workflows/deploy-dev.yml');
  for (const text of [
    "github.ref == 'refs/heads/develop'",
    "github.repository == 'denernaresidasilva/kalend-api'",
    'needs: quality',
    'node-version: 24.21.0',
    'git rev-parse refs/remotes/origin/develop',
    'npm run test:release',
    '--release-schema',
    'npm run lint',
    'npm run build',
  ])
    assert.ok(y.includes(text), text);
  assert.equal(
    y.match(/actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1/g)
      ?.length,
    2,
  );
  assert.ok(
    y.includes('actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce'),
  );
  const order = [
    'flock -n',
    'git merge-base --is-ancestor',
    'mktemp -d',
    'npm ci',
    'build-identity.mjs',
    'check-dev-migration.mjs',
    'check-unit-scope-compatibility.mjs',
    'check-dev-schema.mjs before',
    'check-unit-scope-compatibility.mjs "$app" "$kind" rollback',
    'require-dev-backup.mjs',
    'prisma migrate deploy',
    'prisma migrate status',
    'verify-dev-ledger.mjs',
    'check-dev-schema.mjs after',
    'check-unit-scope-compatibility.mjs "$app" "$kind" rollback',
    'check-unit-scope-compatibility.mjs "$release"',
    '"$previous" "$kind" rollback',
    'trap rollback_on_exit EXIT',
    'activated=true',
    'pm2 restart',
    'h.revision!==process.argv[1]',
    'git merge --ff-only',
    'verified=true',
  ];
  let pos = -1;
  for (const term of order) {
    pos = script.indexOf(term, pos + 1);
    assert.ok(pos >= 0, term);
  }
  assert.doesNotMatch(script, /migrate (reset|resolve)|rm -rf|pm2 restart all/);
});

test('API retries allocate a private sibling and never touch earlier candidates or runtime pointers', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'kalend-policy-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, '.kalend-releases/api'),
    old = join(root, ctx.sha),
    active = join(root, 'legacy');
  mkdirSync(old, { recursive: true, mode: 0o700 });
  mkdirSync(active);
  writeFileSync(join(old, 'marker'), 'preserve');
  symlinkSync(active, join(home, '.release-current'));
  const block = script
    .split('# BEGIN candidate allocation.')[1]
    .split('\n')
    .slice(1)
    .join('\n')
    .split('# END candidate allocation')[0];
  const allocate = (revision = ctx.sha) =>
    execFileSync('bash', ['-euc', block + '\nprintf %s "$release"'], {
      cwd: home,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        releases: root,
        revision,
      },
      encoding: 'utf8',
      stdio: 'pipe',
    });
  const first = allocate(),
    second = allocate();
  assert.notEqual(first, second);
  assert.notEqual(first, old);
  assert.equal(statSync(first).mode & 0o777, 0o700);
  assert.equal(readFileSync(join(old, 'marker'), 'utf8'), 'preserve');
  assert.equal(readlinkSync(join(home, '.release-current')), active);
  // Even when a previous attempt has been activated without a final health result,
  // a retry must not overwrite the pointer or its active artifact.
  const other = 'c'.repeat(40);
  const isolated = mkdtempSync(join(home, 'active-test-'));
  const activeRoot = join(isolated, '.kalend-releases/api');
  const inUse = join(activeRoot, other + '.12345678');
  mkdirSync(inUse, { recursive: true, mode: 0o700 });
  symlinkSync(inUse, join(isolated, '.release-current'));
  assert.throws(
    () =>
      execFileSync('bash', ['-euc', block], {
        cwd: isolated,
        env: {
          PATH: process.env.PATH,
          HOME: isolated,
          releases: activeRoot,
          revision: other,
        },
        stdio: 'pipe',
      }),
    { status: 69 },
  );
  assert.equal(readlinkSync(join(isolated, '.release-current')), inUse);
  symlinkSync(first, join(home, '.release-next'));
  assert.throws(allocate, { status: 69 });
});
