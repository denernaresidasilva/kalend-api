import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// Old artifacts can read cross-unit data with legacy company-only queries.
// Inactivation does not erase the compatibility floor: historical branches count.
export function assertUnitArtifactCompatibility(target,kind,required) {
 if(!['api','web'].includes(kind)||typeof required!=='boolean')throw Error('UNIT_SCOPE_REQUIREMENT_MUST_BE_VERIFIED');
 if(!required)return;
 let identity;
 try{identity=JSON.parse(readFileSync(join(target,kind==='api'?'dist/release.json':'.next/kalend-release.json'),'utf8'));}
 catch{throw Error('UNIT_SCOPE_COMPATIBLE_ARTIFACT_REQUIRED');}
 if(identity.unitScopeVersion!==1||!/^[a-f0-9]{40}$/.test(identity.revision??''))throw Error('UNIT_SCOPE_COMPATIBLE_ARTIFACT_REQUIRED');
}
export function devRuntimeUrl(value) {
 const fail = () => Error('EXCLUSIVE_DEV_RUNTIME_TARGET_REQUIRED');
 let url;
 try { url = new URL(value); } catch { throw fail(); }
 if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
     !['127.0.0.1', 'localhost'].includes(url.hostname) ||
     (url.port && url.port !== '5432') || url.hash ||
     url.pathname !== '/kalend_dev' || url.username !== 'kalend_dev_runtime') {
  throw fail();
 }
 const keys = new Set();
 for (const [key, value] of url.searchParams) {
  const valid = key === 'schema' && value === 'public' ||
    key === 'host' && ['/var/run/postgresql', '/run/postgresql'].includes(value);
  if (!valid || keys.has(key)) throw fail();
  keys.add(key);
 }
 return url.href;
}
export async function readUnitScopeRequirement(client) {
 const flags=(await client.query(`SELECT to_regclass('public."BusinessUnit"') IS NOT NULL AS units,to_regclass('public."UnitScopeRelease"') IS NOT NULL AS proofs`)).rows[0];
 if(typeof flags?.units!=='boolean'||typeof flags?.proofs!=='boolean')throw Error('UNIT_SCOPE_SCHEMA_CHECK_FAILED');
 let required=false;
 if(flags.units){const value=(await client.query(`SELECT EXISTS(SELECT 1 FROM "BusinessUnit" WHERE NOT "isDefault" AND "activatedAt" IS NOT NULL) AS required`)).rows[0]?.required;if(typeof value!=='boolean')throw Error('UNIT_SCOPE_HISTORY_CHECK_FAILED');required=value;}
 if(flags.proofs){const value=(await client.query(`SELECT EXISTS(SELECT 1 FROM "UnitScopeRelease") AS required`)).rows[0]?.required;if(typeof value!=='boolean')throw Error('UNIT_SCOPE_ATTESTATION_CHECK_FAILED');required ||= value;}
 return required;
}
