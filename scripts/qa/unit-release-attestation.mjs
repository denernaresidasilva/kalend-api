import { readFileSync, realpathSync, statSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { isolatedQa } from '../../dist/common/qa-isolation.js';
import { assertUnitArtifactCompatibility } from '../ops/unit-scope-compatibility.mjs';
// The same release/SQL transition is used in QA. Only a newly created, marked
// cluster with the actual launched processes can receive this local attestation.
// This procedure has no DEV/PROD target and cannot be enabled by an HTTP body.
export async function attestLocalUnitRelease({ db, env, root, apiRoot, webCopy, apiPort, webPort, apiProcess, webProcess }) {
 if (!isolatedQa(env) || readFileSync(root+'/KALEND_QA_ONLY','utf8') !== new URL(env.DATABASE_URL).pathname.slice(1)) throw Error('UNIT_ATTESTATION_EXCLUSIVE_QA_REQUIRED');
 const [cluster] = await db.$queryRaw`SHOW data_directory`;
 if (cluster?.data_directory !== env.KALEND_NATIVE_PG_DATA) throw Error('UNIT_ATTESTATION_WRONG_CLUSTER');
 for (const [child,cwd] of [[apiProcess,root],[webProcess,webCopy]]) {
  if (!child?.pid || child.exitCode !== null || statSync('/proc/'+child.pid).uid !== process.getuid() || realpathSync('/proc/'+child.pid+'/cwd') !== realpathSync(cwd)) throw Error('UNIT_ATTESTATION_LIVE_OWNED_PROCESS_REQUIRED');
 }
 const apiIdentity = JSON.parse(readFileSync(apiRoot+'/dist/release.json','utf8')),
  webIdentity = JSON.parse(readFileSync(webCopy+'/.next/kalend-release.json','utf8'));
 for (const identity of [apiIdentity,webIdentity]) if (identity.unitScopeVersion !== 1 || !/^[a-f0-9]{40}$/.test(identity.revision ?? '')) throw Error('UNIT_ATTESTATION_CURRENT_ARTIFACT_REQUIRED');
 // A local attestation must prove that both artifacts satisfy the same
 // compatibility floor enforced by deployment rollback guards.
 assertUnitArtifactCompatibility(apiRoot,'api',true);
 assertUnitArtifactCompatibility(webCopy,'web',true);
 const executableIdentities = [];
 for (const [entry, role] of [['worker','COMMUNICATION_WORKER'],['scheduler','DOMAIN_SCHEDULER']]) {
  const probe = spawnSync(process.execPath,[apiRoot+'/dist/communication/'+entry+'.js','--identity'],{
   cwd:root, encoding:'utf8', timeout:10000,
   env:{DOTENV_CONFIG_PATH:'/dev/null', DATABASE_URL:'postgresql://invalid:invalid@127.0.0.1:1/invalid'},
  });
  if (probe.status !== 0) throw Error('UNIT_ATTESTATION_EXECUTABLE_IDENTITY_FAILED_'+role);
  const identity = JSON.parse(probe.stdout);
  if (identity.role !== role || identity.revision !== apiIdentity.revision || identity.unitScopeVersion !== 1 || identity.pid !== probe.pid)
   throw Error('UNIT_ATTESTATION_EXECUTABLE_IDENTITY_MISMATCH_'+role);
  executableIdentities.push(identity);
 }
 const health = [];
 for (const [port,identity] of [[apiPort,apiIdentity],[webPort,webIdentity]]) {
  const response = await fetch('http://127.0.0.1:'+port+'/health',{ signal: AbortSignal.timeout(5000), redirect:'error' });
  if (!response.ok) throw Error('UNIT_ATTESTATION_HEALTH_REQUIRED');
  const body = await response.json();
  if (body.status !== 'ok' || body.revision !== identity.revision || body.unitScopeVersion !== 1) throw Error('UNIT_ATTESTATION_HEALTH_IDENTITY_MISMATCH');
  if (port === apiPort && (body.additionalUnitHistory !== false || body.unitScopeRequired !== false))
   throw Error('UNIT_ATTESTATION_EXPECTS_FRESH_COMPATIBILITY_FLOOR');
  health.push({revision:body.revision,unitScopeVersion:body.unitScopeVersion});
 }
 const migrationRoot = join(apiRoot,'prisma/migrations');
 const migrationDirectories = readdirSync(migrationRoot,{withFileTypes:true})
  .filter(entry=>entry.isDirectory()).map(entry=>entry.name).sort();
 const migrationRows = await db.$queryRaw`SELECT migration_name, checksum, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY migration_name`;
 const appliedRows = migrationRows.filter(row=>row.finished_at && !row.rolled_back_at);
 if (!migrationDirectories.length || migrationRows.length !== appliedRows.length ||
     appliedRows.length !== migrationDirectories.length ||
     appliedRows.some((row,index)=>row.migration_name !== migrationDirectories[index] ||
      !/^[a-f0-9]{64}$/.test(row.checksum) ||
      createHash('sha256').update(readFileSync(join(migrationRoot,row.migration_name,'migration.sql'))).digest('hex') !== row.checksum))
  throw Error('UNIT_ATTESTATION_MIGRATION_LEDGER_MISMATCH');
 const migrationLedgerSha256 = createHash('sha256').update(JSON.stringify(appliedRows.map(row=>({name:row.migration_name,checksum:row.checksum})))).digest('hex');
 const auditId = randomUUID();
 const admin = await db.user.findFirst({where:{isSuperAdmin:true},select:{id:true}});
 if (!admin) throw Error('UNIT_ATTESTATION_QA_AUDITOR_REQUIRED');
 const manifest = {environment:'EXCLUSIVE_LOCAL_QA',officialHomologation:false,apiRevision:apiIdentity.revision,webRevision:webIdentity.revision,
  processes:[{role:'API',pid:apiProcess.pid},{role:'WEB',pid:webProcess.pid}],health,
  executableIdentities, migrationCount:appliedRows.length,migrationLedgerSha256,
  rollbackCompatibility:{api:true,web:true},auditId, verifiedAt:new Date().toISOString()};
 const manifestSha256 = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
 await db.$transaction(async tx=>{
  await tx.unitScopeRelease.create({data:{revision:apiIdentity.revision,webRevision:webIdentity.revision,protocol:1,manifestSha256}});
  await tx.administrativeAudit.create({data:{id:auditId,actorId:admin.id,entityType:'LocalQAReleaseAttestation',entityId:auditId,action:'LOCAL_QA_ATTESTATION',detail:{environment:'EXCLUSIVE_LOCAL_QA',apiRevision:apiIdentity.revision,webRevision:webIdentity.revision,protocol:1,manifestSha256,migrationLedgerSha256}}});
 });
 const [releaseRow,auditRow] = await Promise.all([
  db.unitScopeRelease.findUnique({where:{revision:apiIdentity.revision}}),
  db.administrativeAudit.findUnique({where:{id:auditId}}),
 ]);
 if (releaseRow?.manifestSha256 !== manifestSha256 || auditRow?.detail?.manifestSha256 !== manifestSha256 || auditRow?.actorId !== admin.id)
  throw Error('UNIT_ATTESTATION_AUDIT_PERSISTENCE_MISMATCH');
 const attestedHealth = await fetch('http://127.0.0.1:'+apiPort+'/health',{signal:AbortSignal.timeout(5000),redirect:'error'});
 const attested = await attestedHealth.json();
 if (!attestedHealth.ok || attested.revision !== apiIdentity.revision || attested.additionalUnitHistory !== false || attested.unitScopeRequired !== true)
  throw Error('UNIT_ATTESTATION_COMPATIBILITY_FLOOR_NOT_OBSERVED');
 writeFileSync(root+'/unit-release-attestation.json',JSON.stringify({...manifest,manifestSha256},null,2),{mode:0o600});
 return manifest;
}
