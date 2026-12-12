import { readFileSync } from 'node:fs';
import { digest } from './dev-backup-policy.mjs';

const catalogQuery = readFileSync(
  new URL('./release-schema.sql', import.meta.url),
  'utf8',
);
export const checkpoints = JSON.parse(
  readFileSync(new URL('./release-schema.json', import.meta.url), 'utf8'),
);

export async function readCatalog(client) {
  await client.query('SET LOCAL search_path = pg_catalog');
  return (await client.query(catalogQuery)).rows;
}

export function summarizeCatalog(rows) {
  const groups = Object.groupBy(rows, ({ kind }) => kind);
  return Object.fromEntries(
    Object.entries(groups).map(([kind, objects]) => [
      kind,
      { count: objects.length, digest: digest(objects) },
    ]),
  );
}

export function checkStructure(ledger, structure) {
  const checkpoint = checkpoints[ledger];
  if (!checkpoint) throw Error('RELEASE_SCHEMA_LEDGER_UNREVIEWED');
  const kinds = new Set([
    ...Object.keys(checkpoint),
    ...Object.keys(structure),
  ]);
  const changed = [...kinds].filter(
    (kind) =>
      checkpoint[kind]?.digest !== structure[kind]?.digest ||
      checkpoint[kind]?.count !== structure[kind]?.count,
  );
  if (changed.length)
    throw Error(`RELEASE_SCHEMA_DRIFT: ${changed.join(', ')}`);
}

export async function readStructure(client) {
  return summarizeCatalog(await readCatalog(client));
}
