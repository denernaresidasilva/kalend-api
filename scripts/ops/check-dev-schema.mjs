import { digest } from './dev-backup-policy.mjs';
import { readLedger, verifyComplete } from './dev-ledger.mjs';
import { checkStructure, readStructure } from './release-schema.mjs';

const phase = process.argv[2];
if (phase !== 'before' && phase !== 'after')
  throw Error('DEV_SCHEMA_PHASE_REQUIRED');
await readLedger(async (client, rows, files) => {
  const ledger = phase === 'after' ? verifyComplete(rows, files) : digest(rows);
  checkStructure(ledger, await readStructure(client));
  console.log('DEV_SCHEMA_VERIFIED', phase, rows.length, ledger);
});
