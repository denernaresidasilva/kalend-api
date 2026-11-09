import 'dotenv/config';
import pg from 'pg';
import { assertUnitArtifactCompatibility } from './unit-scope-compatibility.mjs';
const [target,kind]=process.argv.slice(2);
let required;
if(kind==='api'){
 let url;try{url=new URL(process.env.DATABASE_URL??'');}catch{throw Error('EXCLUSIVE_DEV_RUNTIME_TARGET_REQUIRED');}
 if(!['postgres:','postgresql:'].includes(url.protocol)||(url.port&&url.port!=='5432')||url.hash||[...url.searchParams].some(([key,value])=>key!=='schema'||value!=='public')||url.pathname!=='/kalend_dev'||url.username!=='kalend_dev_runtime'||!['127.0.0.1','localhost'].includes(url.hostname))throw Error('EXCLUSIVE_DEV_RUNTIME_TARGET_REQUIRED');
 const client=new pg.Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000});
 try{
  await client.connect();await client.query('BEGIN READ ONLY');
  const actual=(await client.query('SELECT current_database() AS name,current_user AS role')).rows[0];
  if(actual?.name!=='kalend_dev'||actual.role!=='kalend_dev_runtime')throw Error('DEV_DATABASE_REQUIRED');
  const exists=(await client.query(`SELECT to_regclass('public."BusinessUnit"') IS NOT NULL AS present`)).rows[0]?.present;
  if(typeof exists!=='boolean')throw Error('UNIT_SCOPE_SCHEMA_CHECK_FAILED');
  required=exists?(await client.query(`SELECT EXISTS(SELECT 1 FROM "BusinessUnit" WHERE NOT "isDefault" AND "activatedAt" IS NOT NULL) AS required`)).rows[0]?.required:false;
  await client.query('ROLLBACK');
 }finally{await client.end();}
}else if(kind==='web'){
 const response=await fetch('https://api-dev.kalend.tech/health',{signal:AbortSignal.timeout(5000),redirect:'error'});
 if(!response.ok)throw Error('DEV_API_COMPATIBILITY_UNAVAILABLE');
 const health=await response.json();
 if(health.status!=='ok'||health.unitScopeVersion!==1||typeof health.additionalUnitHistory!=='boolean')throw Error('DEV_API_COMPATIBILITY_UNVERIFIED');
 required=health.additionalUnitHistory;
}else throw Error('ARTIFACT_KIND_REQUIRED');
assertUnitArtifactCompatibility(target,kind,required);
console.log('DEV_UNIT_SCOPE_ARTIFACT_COMPATIBILITY_VERIFIED');
