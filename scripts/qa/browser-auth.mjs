import {readFileSync,realpathSync,statSync,lstatSync} from 'node:fs';
import {isolatedQa} from '../../dist/common/qa-isolation.js';
/** Reuses only private sessions produced by this run's real Web login fixture. */
export function qaBrowserState(root,label){
 if(!/^\/tmp\/kalend-qa-integrated-[A-Za-z0-9]+$/.test(root)||realpathSync(root)!==root||statSync(root).uid!==process.getuid())throw Error('PRIVATE_QA_REQUIRED');
 const runtime=JSON.parse(readFileSync(root+'/runtime.private.json'));if(!isolatedQa(runtime))throw Error('EPHEMERAL_QA_REQUIRED');
 if(!/^(?:[AB]_(?:OWNER|ADMIN|PROFESSIONAL|RECEPTIONIST|ACCOUNTANT|CLIENT)|SUPER_ADMIN)$/.test(label))throw Error('UNKNOWN_QA_PROFILE');
 const path=root+'/artifacts/'+label+'.state.private.json';let s;try{s=lstatSync(path);}catch(e){if(e.code==='ENOENT')return null;throw e;}if(s.isSymbolicLink())throw Error('PRIVATE_QA_SESSION_REQUIRED');if(realpathSync(path)!==path||s.uid!==process.getuid()||(s.mode&0o077)!==0)throw Error('PRIVATE_QA_SESSION_REQUIRED');return path;
}

export async function saveQaBrowserState(context,root,label){qaBrowserState(root,label);const path=root+'/artifacts/'+label+'.state.private.json';await context.storageState({path});if(!qaBrowserState(root,label))throw Error('QA_SESSION_NOT_SAVED');}
