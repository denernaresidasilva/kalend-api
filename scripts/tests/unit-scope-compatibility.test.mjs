import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assertUnitArtifactCompatibility,devRuntimeUrl} from '../ops/unit-scope-compatibility.mjs';
test('historical additional units reject legacy API and Web artifacts even after inactivation',()=>{
 const root=mkdtempSync(join(tmpdir(),'kalend-unit-artifact-'));
 try{
  for(const kind of ['api','web']){
   const folder=join(root,kind==='api'?'dist':'.next');mkdirSync(folder);
   assert.doesNotThrow(()=>assertUnitArtifactCompatibility(root,kind,false));
   assert.throws(()=>assertUnitArtifactCompatibility(root,kind,true),/COMPATIBLE_ARTIFACT/);
   const file=join(folder,kind==='api'?'release.json':'kalend-release.json');
   writeFileSync(file,JSON.stringify({revision:'a'.repeat(40)}));
   assert.throws(()=>assertUnitArtifactCompatibility(root,kind,true),/COMPATIBLE_ARTIFACT/);
   writeFileSync(file,JSON.stringify({revision:'a'.repeat(40),unitScopeVersion:1}));
   assert.doesNotThrow(()=>assertUnitArtifactCompatibility(root,kind,true));
   writeFileSync(file,JSON.stringify({revision:'invalid',unitScopeVersion:1}));
   assert.throws(()=>assertUnitArtifactCompatibility(root,kind,true),/COMPATIBLE_ARTIFACT/);
  }
  assert.throws(()=>assertUnitArtifactCompatibility(root,'api',undefined),/MUST_BE_VERIFIED/);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('DEV compatibility accepts only loopback or the standard local PostgreSQL socket', () => {
 const base = 'postgresql://kalend_dev_runtime@localhost:5432/kalend_dev';
 for (const suffix of ['', '?schema=public', '?host=%2Fvar%2Frun%2Fpostgresql', '?host=%2Frun%2Fpostgresql&schema=public']) {
  assert.equal(devRuntimeUrl(base + suffix), base + suffix);
 }
 for (const value of [
  base + '?host=remote.example', base + '?host=/tmp/postgresql', base + '?options=-c%20search_path=other',
  base + '?host=/run/postgresql&host=/tmp/postgresql', base + '?schema=private', base + '?port=55432',
  base.replace('/kalend_dev', '/kalend_prod'), base.replace('localhost', 'remote.example'),
  base.replace('5432', '55432'), base.replace('kalend_dev_runtime', 'kalend_dev_migrator'),
 ]) assert.throws(() => devRuntimeUrl(value), /EXCLUSIVE_DEV_RUNTIME_TARGET_REQUIRED/);
});
