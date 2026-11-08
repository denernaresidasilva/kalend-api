import {qaBrowserState} from './browser-auth.mjs';
import {readFileSync,writeFileSync,realpathSync,statSync} from 'node:fs';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {isolatedQa} from '../../dist/common/qa-isolation.js';
const {chromium,expect}=createRequire(new URL('../../../kalend-web/package.json',import.meta.url))('@playwright/test');
export async function runPwaUpdateSmoke(root){
 const state=qaBrowserState(root,'SUPER_ADMIN');
 if(!state||!isolatedQa(JSON.parse(readFileSync(root+'/runtime.private.json'))))throw Error('ISOLATED_QA_REQUIRED');
 const identity=JSON.parse(readFileSync(root+'/identities.private.json'));
 if([identity.web,identity.api].some(v=>new URL(v).hostname!=='localhost'))throw Error('LOCAL_QA_REQUIRED');
 const sw=root+'/web/public/sw.js';
 if(realpathSync(sw)!==sw||statSync(sw).uid!==process.getuid())throw Error('PRIVATE_WEB_COPY_REQUIRED');
 const original=readFileSync(sw,'utf8'),results=[],failures=[];
 const browser=await chromium.launch({headless:true,executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--ignore-certificate-errors']});
 let context,releaseWrite;
 try{
  context=await browser.newContext({storageState:state,ignoreHTTPSErrors:true,viewport:{width:390,height:844},extraHTTPHeaders:{Origin:identity.web}});
  await context.tracing.start({screenshots:true,snapshots:true,sources:true});
  await context.route('**/*',r=>[identity.web,identity.api].includes(new URL(r.request().url()).origin)?r.continue():r.abort());
  const page=await context.newPage();page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(20000);
  page.on('pageerror',()=>failures.push('PWA_PAGE_ERROR'));
  await page.goto(identity.web+'/super-admin/planos/novo');
  await expect(page.getByLabel('Nome do plano *',{exact:true})).toBeVisible();
  const me=await context.request.get(identity.api+'/auth/me');
  if(!me.ok()||(await me.json()).user.id!==identity.accounts.find(a=>a.label==='SUPER_ADMIN').userId)throw Error('WEB_AUTH_REQUIRED');
  await page.evaluate(async()=>{await navigator.serviceWorker.ready;});
  await expect.poll(()=>page.evaluate(()=>!!navigator.serviceWorker.controller)).toBe(true);
  // Only the isolated build copy changes: repository sw.js is never touched.
  writeFileSync(sw,original+'\n/* isolated QA update '+randomUUID()+' */\n');
  await page.evaluate(async()=>{const reg=await navigator.serviceWorker.getRegistration();await reg.update();});
  const update=page.getByRole('button',{name:'Atualizar aplicativo',exact:true});
  await expect(update).toBeVisible();
  const draft='Rascunho fictício '+randomUUID().slice(0,8);
  await page.getByLabel('Nome do plano *',{exact:true}).fill(draft);
  page.once('dialog',async d=>{if(d.type()!=='confirm')failures.push('PWA_WRONG_DIALOG');await d.dismiss();});
  await update.click();
  await expect(page.getByLabel('Nome do plano *',{exact:true})).toHaveValue(draft);
  await expect(update).toBeEnabled();
  if(!await page.evaluate(async()=>!!(await navigator.serviceWorker.getRegistration()).waiting))throw Error('WORKER_ACTIVATED_WITHOUT_CONSENT');
  results.push({case:'REAL_WORKER_WAITING_AND_CANCELLED_DIRTY_FORM_UPDATE',status:'PASS'});
  const second=await context.newPage();second.setDefaultTimeout(20000);
  await second.goto(identity.web+'/super-admin/planos/novo');
  const savedName='Plano fictício atualização QA '+randomUUID().slice(0,8);
  await second.getByLabel('Nome do plano *',{exact:true}).fill(savedName);await second.getByLabel(/Valor mensal/).fill('29,90');
  let intercepted;
  const writeStarted=new Promise(resolve=>{intercepted=resolve;});
  await second.route(identity.api+'/plans',async route=>{
   if(route.request().method()!=='POST')return route.continue();
   await new Promise(resolve=>{releaseWrite=resolve;intercepted();});
   await route.continue();
  });
  const saved=second.waitForResponse(r=>r.url()===identity.api+'/plans'&&r.request().method()==='POST');
  // Observe both promises immediately so failure always reaches finally cleanup.
  const submitted=Promise.all([saved,second.getByRole('button',{name:'Criar plano',exact:true}).first().click()]);
  submitted.catch(()=>{});
  await writeStarted;
  await update.click();
  await expect(page.getByRole('status').filter({hasText:'Conclua as gravações'})).toBeVisible();
  await expect(page.getByLabel('Nome do plano *',{exact:true})).toHaveValue(draft);
  releaseWrite();releaseWrite=null;
  const [response]=await submitted;if(response.status()!==201)throw Error('REAL_PLAN_WRITE_FAILED');
  await second.waitForURL('**/super-admin/planos');
  const plans=await (await context.request.get(identity.api+'/plans')).json();
  if(!plans.some(p=>p.name===savedName))throw Error('REAL_WRITE_NOT_PERSISTED');
  results.push({case:'CROSS_TAB_REAL_WRITE_BLOCKS_UPDATE_AND_PERSISTS_AFTER_RELEASE',status:'PASS'});
  page.once('dialog',d=>d.accept());
  const [navigation]=await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),update.click()]);
  if(!navigation?.ok())throw Error('UPDATE_RELOAD_FAILED');
  await expect(page.getByLabel('Nome do plano *',{exact:true})).toHaveValue('');
  await expect.poll(()=>page.evaluate(async()=>!(await navigator.serviceWorker.getRegistration()).waiting)).toBe(true);
  await second.close();
  const cache=await page.evaluate(async()=>{const urls=[];for(const key of await caches.keys())for(const r of await (await caches.open(key)).keys())urls.push(new URL(r.url).pathname);return urls;});
  if(cache.some(v=>!['/offline.html','/icons/kalend-192.png'].includes(v)))throw Error('PRIVATE_CONTENT_CACHED');
  await context.setOffline(true);
  await page.goto(identity.web+'/conta/configuracoes');
  await expect(page.getByText('Você está sem conexão',{exact:true})).toBeVisible();
  await context.setOffline(false);
  results.push({case:'EXPLICIT_UPDATE_RELOAD_AND_PUBLIC_OFFLINE_FALLBACK_WITHOUT_PRIVATE_CACHE',status:'PASS'});
  await page.screenshot({path:root+'/artifacts/pwa-update.png',fullPage:true});
  if(failures.length)throw Error('PWA_BROWSER_ERRORS');
 }catch(error){results.push({case:'PWA_UPDATE_SMOKE',status:'FAIL',code:error.message});throw error;}
 finally{
  releaseWrite?.();writeFileSync(sw,original);
  if(context){await context.setOffline(false).catch(()=>{});await context.tracing.stop({path:root+'/artifacts/pwa-update.trace.private.zip'}).catch(()=>{});await context.close();}
  await browser.close();writeFileSync(root+'/pwa-update-smoke.json',JSON.stringify({environment:'EXCLUSIVE_LOCAL_QA',officialHomologation:false,results,failures},null,2));
 }
 return results;
}
