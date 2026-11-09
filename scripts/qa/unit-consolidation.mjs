import {qaBrowserState} from './browser-auth.mjs';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {isolatedQa} from '../../dist/common/qa-isolation.js';
const {chromium,expect}=createRequire(new URL('../../../kalend-web/package.json',import.meta.url))('@playwright/test');
export async function runUnitConsolidationSmoke(root){
 const runtime=JSON.parse(readFileSync(root+'/runtime.private.json')),identity=JSON.parse(readFileSync(root+'/identities.private.json'));
 if(!isolatedQa(runtime)||[identity.web,identity.api].some(v=>new URL(v).hostname!=='localhost'))throw Error('LOCAL_ISOLATED_QA_REQUIRED');
 const state=qaBrowserState(root,'A_OWNER');if(!state)throw Error('CONSOLIDATION_QA_WEB_LOGIN_REQUIRED');
 const browser=await chromium.launch({headless:true,executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--ignore-certificate-errors']}),context=await browser.newContext({storageState:state,ignoreHTTPSErrors:true,viewport:{width:390,height:844},extraHTTPHeaders:{Origin:identity.web}});
 await context.tracing.start({screenshots:true,snapshots:true,sources:true});await context.route('**/*',r=>[identity.web,identity.api].includes(new URL(r.request().url()).origin)?r.continue():r.abort());
 const failures=[];
 try{
  const page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',()=>failures.push('CONSOLIDATION_PAGE_ERROR'));
  await page.goto(identity.web+'/conta/inteligencia');
  const me=await context.request.get(identity.api+'/auth/me');if(!me.ok()||(await me.json()).user.id!==identity.accounts.find(a=>a.label==='A_OWNER').userId)throw Error('CONSOLIDATION_REAL_WEB_IDENTITY_REQUIRED');
  await page.getByText('Comparar unidades autorizadas',{exact:true}).click();
  await expect(page.getByRole('heading',{name:'Consolidado das 1 unidades autorizadas',exact:true})).toBeVisible();
  const consolidated=await context.request.get(identity.api+'/business-intelligence/consolidated'),single=await context.request.get(identity.api+'/business-intelligence');
  if(!consolidated.ok()||!single.ok())throw Error('CONSOLIDATION_REAL_HTTP_REQUIRED');
  const all=await consolidated.json(),one=await single.json();
  if(all.units.length!==1||!all.units[0].isDefault||JSON.stringify(all.totals)!==JSON.stringify(one.totals)||all.operational.total.valueCents!==one.operational.total.valueCents)throw Error('CONSOLIDATION_MAIN_TOTALS_MISMATCH');
  for(const width of [320,360,375,390,430,768,1024,1366]){await page.setViewportSize({width,height:900});if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error('CONSOLIDATION_LAYOUT_OVERFLOW_'+width);}
  await page.screenshot({path:root+'/artifacts/unit-consolidation.png',fullPage:true});
  if(failures.length)throw Error('CONSOLIDATION_PAGE_ERRORS');
  return{case:'REAL_AUTHORIZED_CONSOLIDATION_MAIN_TOTALS_AND_EIGHT_WIDTHS',status:'PASS',additionalActiveUnitsVerified:false};
 }finally{await context.tracing.stop({path:root+'/artifacts/unit-consolidation.trace.private.zip'}).catch(()=>{});await context.close();await browser.close();}
}
