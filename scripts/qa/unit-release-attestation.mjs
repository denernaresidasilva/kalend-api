import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { isolatedQa } from '../../dist/common/qa-isolation.js';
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
 const manifest = {environment:'EXCLUSIVE_LOCAL_QA',officialHomologation:false,apiRevision:apiIdentity.revision,webRevision:webIdentity.revision,
  processes:[{role:'API',pid:apiProcess.pid},{role:'WEB',pid:webProcess.pid}],health,
  executableIdentities, verifiedAt:new Date().toISOString()};
 const manifestSha256 = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
 await db.unitScopeRelease.create({data:{revision:apiIdentity.revision,webRevision:webIdentity.revision,protocol:1,manifestSha256}});
 const attestedHealth = await fetch('http://127.0.0.1:'+apiPort+'/health',{signal:AbortSignal.timeout(5000),redirect:'error'});
 const attested = await attestedHealth.json();
 if (!attestedHealth.ok || attested.revision !== apiIdentity.revision || attested.additionalUnitHistory !== false || attested.unitScopeRequired !== true)
  throw Error('UNIT_ATTESTATION_COMPATIBILITY_FLOOR_NOT_OBSERVED');
 writeFileSync(root+'/unit-release-attestation.json',JSON.stringify({...manifest,manifestSha256},null,2),{mode:0o600});
 return manifest;
}
