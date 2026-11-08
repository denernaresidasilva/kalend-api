import { existsSync, lstatSync, mkdirSync, readlinkSync, renameSync, symlinkSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
const allowed = new Set(['dist','node_modules','.next']);
export function prepareLayout(app,legacy,keys) {
 if(process.getuid?.()===0||statSync(app).uid!==process.getuid?.()||keys.some(k=>!allowed.has(k)))throw Error('OWNED_NONROOT_RELEASE_REQUIRED');
 mkdirSync(legacy,{recursive:true,mode:0o700});
 const current=join(app,'.release-current');
 if(!existsSync(current))symlinkSync(resolve(legacy),current,'dir');
 if(!lstatSync(current).isSymbolicLink())throw Error('CURRENT_POINTER_MUST_BE_SYMLINK');
 const base=readlinkSync(current);
 for(const key of keys) {
  const active=join(app,key),old=join(base,key);
  if(existsSync(active)&&lstatSync(active).isSymbolicLink()) {
   if(readlinkSync(active)!==join(current,key))throw Error('UNEXPECTED_ACTIVE_SYMLINK');
   continue;
  }
  if(existsSync(active)) {if(existsSync(old))throw Error('LEGACY_PATH_ALREADY_OCCUPIED');renameSync(active,old);}
  if(!existsSync(old))throw Error('EXISTING_ARTIFACT_REQUIRED:'+key);
  // Interruption between rename/link is recoverable on the next invocation; nothing is deleted.
  symlinkSync(join(current,key),active,'dir');
 }
 return readlinkSync(current);
}
export function switchRelease(app,target) {
 if(process.getuid?.()===0||statSync(app).uid!==process.getuid?.()||statSync(target).uid!==process.getuid?.())throw Error('OWNED_NONROOT_RELEASE_REQUIRED');
 const current=join(app,'.release-current'),temporary=join(app,'.release-next');
 // A pointer must never activate an incomplete build. Validate the exact runtime links prepared above.
 let artifacts=0;
 for(const key of allowed) {
  const active=join(app,key);
  let info;try{info=lstatSync(active);}catch(e){if(e.code==='ENOENT')continue;throw e;}
  if(!info.isSymbolicLink()||readlinkSync(active)!==join(current,key))throw Error('UNEXPECTED_ACTIVE_ARTIFACT');
  const artifact=join(target,key);
  if(!existsSync(artifact)||!statSync(artifact).isDirectory()||statSync(artifact).uid!==process.getuid?.())throw Error('COMPLETE_OWNED_ARTIFACT_REQUIRED:'+key);
  artifacts++;
 }
 if(artifacts<2)throw Error('COMPLETE_RUNTIME_LAYOUT_REQUIRED');
 if(existsSync(temporary))throw Error('INTERRUPTED_SWITCH_REQUIRES_REVIEW');
 const previous=readlinkSync(current);symlinkSync(resolve(target),temporary,'dir');renameSync(temporary,current);return previous;
}
