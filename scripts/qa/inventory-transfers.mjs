import {qaBrowserState} from './browser-auth.mjs';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {isolatedQa} from '../../dist/common/qa-isolation.js';
const {chromium,expect}=createRequire(new URL('../../../kalend-web/package.json',import.meta.url))('@playwright/test');
export async function runInventoryTransfersSmoke(root){
 const runtime=JSON.parse(readFileSync(root+'/runtime.private.json')),identity=JSON.parse(readFileSync(root+'/identities.private.json'));
 if(!isolatedQa(runtime)||[identity.web,identity.api].some(v=>new URL(v).hostname!=='localhost'))throw Error('LOCAL_ISOLATED_QA_REQUIRED');
 const state=qaBrowserState(root,'A_OWNER');if(!state)throw Error('TRANSFER_QA_WEB_LOGIN_REQUIRED');
 const browser=await chromium.launch({headless:true,executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--ignore-certificate-errors']}),context=await browser.newContext({storageState:state,ignoreHTTPSErrors:true,viewport:{width:390,height:844},extraHTTPHeaders:{Origin:identity.web}});
 await context.tracing.start({screenshots:true,snapshots:true,sources:true});await context.route('**/*',r=>[identity.web,identity.api].includes(new URL(r.request().url()).origin)?r.continue():r.abort());
 const failures=[];
 try{
  const page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',()=>failures.push('TRANSFER_PAGE_ERROR'));
  await page.addLocatorHandler(page.locator('.k-push-prompt'),()=>page.locator('.k-push-prompt').getByRole('button',{name:'Agora não',exact:true}).click());
  await page.goto(identity.web+'/painel/proprietario');
  const me=await context.request.get(identity.api+'/auth/me');if(!me.ok()||(await me.json()).user.id!==identity.accounts.find(a=>a.label==='A_OWNER').userId)throw Error('TRANSFER_REAL_WEB_IDENTITY_REQUIRED');
  await page.getByText('Estoque e materiais',{exact:true}).first().click();await page.getByText('Transferências entre unidades',{exact:true}).click();
  await expect(page.getByText('Não há outra unidade operacional autorizada para receber estoque.',{exact:true})).toBeVisible();
  await expect(page.getByText('Nenhuma transferência registrada nesta unidade.',{exact:true})).toBeVisible();
  if(await page.getByRole('button',{name:'Registrar transferência',exact:true}).count())throw Error('TRANSFER_UNAVAILABLE_TARGET_FORM_EXPOSED');
  const targets=await context.request.get(identity.api+'/operations/inventory/transfer-units'),history=await context.request.get(identity.api+'/operations/inventory/transfers');
  if(!targets.ok()||!history.ok()||(await targets.json()).units.length||(await history.json()).items.length)throw Error('TRANSFER_MAIN_SCOPE_INVALID');
  for(const width of [320,360,375,390,430,768,1024,1366]){await page.setViewportSize({width,height:900});if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error('TRANSFER_LAYOUT_OVERFLOW_'+width);}
  await page.screenshot({path:root+'/artifacts/inventory-transfers.png',fullPage:true});
  if(failures.length)throw Error('TRANSFER_PAGE_ERRORS');
  return{case:'REAL_STOCK_TRANSFER_HISTORY_AND_DRAFT_UNAVAILABLE_EIGHT_WIDTHS',status:'PASS',positiveOperationalTransferVerified:false};
 }finally{await context.tracing.stop({path:root+'/artifacts/inventory-transfers.trace.private.zip'}).catch(()=>{});await context.close();await browser.close();}
}
