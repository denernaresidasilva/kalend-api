// Metadata only. The input is an explicit provenance manifest supplied by the operator.
import { readFileSync, writeFileSync } from 'node:fs';
import { readLedger } from '../ops/dev-ledger.mjs';
import { digest } from '../ops/dev-backup-policy.mjs';
import { qaCompanyIdsForCommercialIsolation } from '../../dist/communication/qa-policy.js';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const quote = (identifier) => '"' + identifier.replaceAll('"', '""') + '"';
const [source, destination] = process.argv.slice(2);
if (!source || !destination || process.argv.length !== 4)
  throw Error('Usage: inventory-dev-cleanup.mjs <private provenance JSON> <new private report JSON>');

const manifest = JSON.parse(readFileSync(source, 'utf8'));
const selection = Object.fromEntries(['companies', 'users', 'plans', 'offers'].map((kind) => {
  if (!Array.isArray(manifest[kind]) || manifest[kind].length > 500 ||
      manifest[kind].some(row => !uuid.test(row.id ?? '') || typeof row.evidence !== 'string' || !row.evidence.trim()))
    throw Error('QA_PROVENANCE_REQUIRED: ' + kind);
  const rows = manifest[kind].map(row => [row.id.toLowerCase(), row.evidence]);
  if (new Set(rows.map(([id]) => id)).size !== rows.length) throw Error('QA_DUPLICATE_ID: ' + kind);
  return [kind, Object.fromEntries(rows)];
}));
const companyIds = Object.keys(selection.companies);
if (!companyIds.length) throw Error('QA_COMPANY_SELECTION_REQUIRED');
const allowed = new Set(qaCompanyIdsForCommercialIsolation().map(id => id.toLowerCase()));
if (companyIds.some(id => !allowed.has(id))) throw Error('QA_COMPANY_NOT_IN_RUNTIME_ALLOWLIST');

const report = { generatedAt: new Date().toISOString(), operation: 'READ_ONLY_INVENTORY', selection };
await readLedger(async (db, ledger) => {
  await db.query("SET LOCAL statement_timeout = '10s'");
  await db.query("SET LOCAL lock_timeout = '2s'");
  report.ledger = { count: ledger.length, sha256: digest(ledger) };
  const rows = async (query, args = []) => (await db.query(query, args)).rows;
  report.companies = await rows(`
    SELECT id, slug, status, "administrativeStatus", "isActive"
    FROM public."Company" WHERE id = ANY($1::uuid[]) ORDER BY id`, [companyIds]);
  if (report.companies.length !== companyIds.length) throw Error('QA_COMPANY_MISSING: recheck provenance');
  report.users = await rows(`
    SELECT u.id, u."isSuperAdmin", u."isActive",
      EXISTS (SELECT 1 FROM public."Membership" m WHERE m."userId"=u.id AND NOT m."companyId"=ANY($1::uuid[])) AS "externalMembership",
      EXISTS (SELECT 1 FROM public."CustomerProfile" c WHERE c."userId"=u.id AND NOT c."companyId"=ANY($1::uuid[])) AS "externalCustomerLink",
      u.id=ANY($2::uuid[]) AS "explicitProvenance"
    FROM public."User" u
    WHERE u.id=ANY($2::uuid[]) OR EXISTS (SELECT 1 FROM public."Membership" m WHERE m."userId"=u.id AND m."companyId"=ANY($1::uuid[]))
      OR EXISTS (SELECT 1 FROM public."CustomerProfile" c WHERE c."userId"=u.id AND c."companyId"=ANY($1::uuid[])) ORDER BY u.id`,
    [companyIds, Object.keys(selection.users)]);
  report.plans = await rows(`
    SELECT p.id, p."isPublic", p."isActive", p.id=ANY($2::uuid[]) AS "explicitProvenance",
      EXISTS (SELECT 1 FROM public."Subscription" s WHERE s."planId"=p.id AND NOT s."companyId"=ANY($1::uuid[])) AS "externalSubscription"
    FROM public."Plan" p WHERE p.id=ANY($2::uuid[])
      OR EXISTS (SELECT 1 FROM public."Subscription" s WHERE s."planId"=p.id AND s."companyId"=ANY($1::uuid[]))
    ORDER BY p.id`, [companyIds, Object.keys(selection.plans)]);
  report.offers = await rows(`
    SELECT o.id, o."planId", o.enabled, o.id=ANY($2::uuid[]) AS "explicitProvenance",
      EXISTS (SELECT 1 FROM public."PublicSignupConsent" c WHERE c."offerId"=o.id AND NOT c."companyId"=ANY($1::uuid[])) AS "externalSignup"
    FROM public."TrialOffer" o WHERE o.id=ANY($2::uuid[])
      OR EXISTS (SELECT 1 FROM public."PublicSignupConsent" c WHERE c."offerId"=o.id AND c."companyId"=ANY($1::uuid[]))
    ORDER BY o.id`, [companyIds, Object.keys(selection.offers)]);
  report.preservedCommercialPlans = await rows(`
    SELECT p.id, p."isPublic", p."isActive"
    FROM public."Plan" p WHERE NOT p.id=ANY($1::uuid[]) ORDER BY p.id`,
    [Object.keys(selection.plans)]);
  report.provenanceAudit = await rows(`
    SELECT id, "entityType", "entityId", "companyId", action, "createdAt" FROM public."AdministrativeAudit"
    WHERE "entityId"=ANY($1::uuid[]) OR "companyId"=ANY($2::uuid[]) ORDER BY "createdAt",id`,
    [Object.values(selection).flatMap(Object.keys), companyIds]);
  report.dependencies = await rows(`
    SELECT conrelid::regclass::text AS source, confrelid::regclass::text AS target,
      conname AS "constraint", confdeltype AS "deleteAction"
    FROM pg_constraint WHERE contype='f' AND connamespace='public'::regnamespace
    ORDER BY source, "constraint"`);
  const tables = await rows(`
    SELECT c.table_name AS name, array_agg(c.column_name::text ORDER BY c.ordinal_position)
      FILTER (WHERE c.data_type='uuid') AS "uuidFields"
    FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.table_schema='public' AND t.table_type='BASE TABLE'
    GROUP BY c.table_name
    HAVING bool_or(c.column_name='companyId' AND c.data_type='uuid')
    ORDER BY c.table_name`);
  report.companyScopedRecords = {};
  for (const { name, uuidFields } of tables) {
    const fields = uuidFields.map(quote).join(',');
    report.companyScopedRecords[name] = await rows(
      `SELECT ${fields} FROM public.${quote(name)} WHERE "companyId"=ANY($1::uuid[]) ORDER BY ${fields}`,
      [companyIds],
    );
  }
  report.indirectRecords = {};
  const children = [
    ['GlobalCommunicationDelivery', 'outboxId', 'GlobalCommunicationOutbox'],
    ['GlobalCommunicationLog', 'outboxId', 'GlobalCommunicationOutbox'],
    ['SubscriptionEntitlement', 'subscriptionId', 'Subscription'],
    ['BookingRequestItem', 'requestId', 'BookingRequest'],
  ];
  for (const [child, key, parent] of children) {
    if (report.companyScopedRecords[child]) continue;
    report.indirectRecords[child] = await rows(
      `SELECT c.id, p."companyId" FROM public.${quote(child)} c JOIN public.${quote(parent)} p
        ON p.id=c.${quote(key)} WHERE p."companyId"=ANY($1::uuid[]) ORDER BY c.id`, [companyIds]);
  }
});
report.counts = {
  companies: report.companies.length, linkedUsers: report.users.length,
  plans: report.plans.length, offers: report.offers.length,
  ...Object.fromEntries(Object.entries({ ...report.companyScopedRecords, ...report.indirectRecords }).map(([name, rows]) => [name, rows.length])),
};
writeFileSync(destination, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
