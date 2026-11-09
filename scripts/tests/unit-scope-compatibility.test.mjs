import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assertUnitArtifactCompatibility} from '../ops/unit-scope-compatibility.mjs';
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
