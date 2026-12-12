import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { assertUnitArtifactCompatibility, devRuntimeUrl, readUnitScopeRequirement } from './unit-scope-compatibility.mjs';
const [target,kind]=process.argv.slice(2);
let required;
if(kind==='api'){
 const client = new pg.Client({
  connectionString: devRuntimeUrl(process.env.DATABASE_URL),
  connectionTimeoutMillis: 5000,
 });
 try{
  await client.connect();await client.query('BEGIN READ ONLY');
  const actual=(await client.query('SELECT current_database() AS name,current_user AS role')).rows[0];
  if(actual?.name!=='kalend_dev'||actual.role!=='kalend_dev_runtime')throw Error('DEV_DATABASE_REQUIRED');
  required=await readUnitScopeRequirement(client);
  if (process.argv[4] === 'rollback') {
    // Pre-club clients require non-null sale IDs and do not enforce conditional bookings.
    const [{needsClub}]=(await client.query(`SELECT
      EXISTS(SELECT 1 FROM public."PosPackageWallet" WHERE "sourceSaleId" IS NULL) OR
      EXISTS(SELECT 1 FROM public."PosClientSubscription" WHERE "renewalMode"='CARD') OR
      EXISTS(SELECT 1 FROM public."BookingRequest" b WHERE (to_jsonb(b)->>'renewalRequired')::boolean) AS "needsClub"`)).rows;
    if (needsClub !== false) {
      const proof=JSON.parse(readFileSync(join(target,'dist/release.json'),'utf8'));
      if (needsClub !== true || proof.clubFundingVersion !== 1) throw Error('CLUB_COMPATIBLE_ROLLBACK_REQUIRED');
    }
    const [{ amendmentsTable }] = (await client.query(
      `SELECT to_regclass('public."SaasAmendment"') IS NOT NULL AS "amendmentsTable"`
    )).rows;
    if (amendmentsTable) {
      const [{ needsAmendments }] = (await client.query(`SELECT EXISTS (
        SELECT 1 FROM public."SaasAmendment" a
        JOIN public."Payment" p ON p.id = a."paymentId"
        WHERE a."endsAt" > CURRENT_TIMESTAMP AND p.status IN ('PENDING', 'APPROVED', 'FAILED', 'OVERDUE')
      ) AS "needsAmendments"`)).rows;
      if (needsAmendments) {
        const proof = JSON.parse(readFileSync(join(target, 'dist/release.json'), 'utf8'));
        if (proof.saasAmendmentsVersion !== 1) throw Error('SAAS_COMPATIBLE_ROLLBACK_REQUIRED');
      }
    }
  }
  await client.query('ROLLBACK');
 }finally{await client.end();}
}else if(kind==='web'){
 const response=await fetch('https://api-dev.kalend.tech/health',{signal:AbortSignal.timeout(5000),redirect:'error'});
 if(!response.ok)throw Error('DEV_API_COMPATIBILITY_UNAVAILABLE');
 const health=await response.json();
 if(health.status!=='ok'||health.unitScopeVersion!==1||typeof health.unitScopeRequired!=='boolean')throw Error('DEV_API_COMPATIBILITY_UNVERIFIED');
 required=health.unitScopeRequired;
}else throw Error('ARTIFACT_KIND_REQUIRED');
assertUnitArtifactCompatibility(target,kind,required);
console.log('DEV_UNIT_SCOPE_ARTIFACT_COMPATIBILITY_VERIFIED');
