import { readLedger, verifyComplete } from './dev-ledger.mjs';
const { rows, files } = await readLedger();
console.log(
  'DEV_MIGRATION_LEDGER_VERIFIED',
  rows.length,
  verifyComplete(rows, files),
);
