import 'dotenv/config';
import {
  lstatSync,
  readFileSync,
  createReadStream,
  realpathSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { hostname, userInfo } from 'node:os';
import { readLedger } from './dev-ledger.mjs';

import {
  app,
  enforceBackup,
  validateEvidence,
  digest,
} from './dev-backup-policy.mjs';

const [path, sha, ref, kind] = process.argv.slice(2);
if (path !== app + '/.dev-backup-verified.json' || !/^[a-f0-9]{40}$/.test(sha))
  throw Error('DEV_BACKUP_CONTEXT_REQUIRED');
async function readEvidence() {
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
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(e.dumpPath)) hash.update(chunk);
  return { e, dumpDigest: hash.digest('hex') };
}

const git = (...args) =>
  execFileSync('git', ['-C', app, ...args], { encoding: 'utf8' }).trim();
const policy = JSON.parse(
  git('show', sha + ':scripts/ops/dev-backup-policy.json'),
);
const { rows, files, identity } = await readLedger();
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
    ledgerDigest: digest(rows),
    filesDigest: digest(files),
  },
  readEvidence,
);
console.log(decision, sha, 'pending=' + (files.length - rows.length));
