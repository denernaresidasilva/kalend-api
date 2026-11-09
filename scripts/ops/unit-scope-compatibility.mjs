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
