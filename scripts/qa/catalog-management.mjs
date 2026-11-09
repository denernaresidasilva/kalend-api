import {qaBrowserState} from './browser-auth.mjs';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {isolatedQa} from '../../dist/common/qa-isolation.js';
const {chromium,expect}=createRequire(new URL('../../../kalend-web/package.json',import.meta.url))('@playwright/test');
export async function runCatalogManagementSmoke(root){
 const runtime=JSON.parse(readFileSync(root+'/runtime.private.json')),identity=JSON.parse(readFileSync(root+'/identities.private.json'));
 if(!isolatedQa(runtime)||[identity.web,identity.api].some(v=>new URL(v).hostname!=='localhost'))throw Error('LOCAL_ISOLATED_QA_REQUIRED');
 const state=qaBrowserState(root,'A_OWNER');if(!state)throw Error('CATALOG_QA_WEB_LOGIN_REQUIRED');
 const browser=await chromium.launch({headless:true,executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--ignore-certificate-errors']}),context=await browser.newContext({storageState:state,ignoreHTTPSErrors:true,viewport:{width:390,height:844},extraHTTPHeaders:{Origin:identity.web}});
 await context.tracing.start({screenshots:true,snapshots:true,sources:true});await context.route('**/*',r=>[identity.web,identity.api].includes(new URL(r.request().url()).origin)?r.continue():r.abort());
 let changedProfessional,originalService,extraProfessional,draft;
 async function change(path,data,method='POST'){const response=await context.request.fetch(identity.api+path,{method,data});if(!response.ok())throw Error('CATALOG_QA_REQUEST_'+response.status());return response.json();}
 try{
  const catalogResponse=await context.request.get(identity.api+'/booking/catalog/management');if(catalogResponse.status()!==200)throw Error('CATALOG_MANAGEMENT_HTTP_UNAVAILABLE');
  const catalog=await catalogResponse.json(),owner=identity.accounts.find(a=>a.label==='A_OWNER'),professional=identity.accounts.find(a=>a.label==='A_PROFESSIONAL');
  if(!catalog.sharedAllowed)throw Error('CATALOG_OWNER_SHARED_RIGHTS_MISSING');
  const pro=catalog.professionals.find(p=>p.membershipId===professional.membershipId),service=catalog.services.find(s=>s.professionalLinks.some(l=>l.professionalId===pro?.id));
  if(!pro||!service)throw Error('CATALOG_QA_SEEDED_SERVICE_REQUIRED');
  originalService=service;
  extraProfessional=await change('/booking/professionals',{membershipId:owner.membershipId,displayName:'Profissional cadastro compartilhado fictício QA'});
  const main=(await(await context.request.get(identity.api+'/units')).json()).units.find(u=>u.isDefault),draftId=randomUUID();
  draft=await change('/units/drafts',{id:draftId,name:'Preparação catálogo fictício QA',slug:'catalog-qa-'+draftId.slice(0,8)});
  await change('/units/'+draft.id+'/catalog',{kind:'PROFESSIONAL',recordId:extraProfessional.id,enabled:true,expectedAssigned:false});
  await change('/units/'+main.id+'/catalog',{kind:'PROFESSIONAL',recordId:extraProfessional.id,enabled:false,expectedAssigned:true});
  const linked=[...new Set([...service.professionalLinks.map(p=>p.professionalId),extraProfessional.id])];
  await change('/booking/services/'+service.id+'/professionals',{professionalIds:linked});
  await change('/booking/professionals/'+pro.id,{active:false},'PATCH');changedProfessional=pro.id;
  const page=await context.newPage();page.setDefaultTimeout(20000);await page.addLocatorHandler(page.locator('.k-push-prompt'),()=>page.locator('.k-push-prompt').getByRole('button',{name:'Agora não',exact:true}).click());
  await page.goto(identity.web+'/painel/proprietario');await expect(page.getByRole('heading',{name:'Painel do proprietário',exact:true})).toBeVisible();
  const management=page.getByRole('region',{name:'Gestão de serviços e profissionais',exact:true});await management.getByText('Gerenciar serviços e profissionais',{exact:true}).click();await expect(management.getByRole('heading',{name:'Novo serviço',exact:true})).toBeVisible();
  const editors=management.locator('form').filter({has:page.getByRole('button',{name:'Salvar serviço',exact:true,includeHidden:true})});
  let editor;
  for(let i=0;i<await editors.count();i++)if(await editors.nth(i).locator('input[name=name]').inputValue()===service.name){editor=editors.nth(i);break;}
  if(!editor)throw Error('CATALOG_REAL_SERVICE_FORM_REQUIRED');
  await editor.locator('..').locator('summary').click();
  for(const id of linked)await expect(editor.locator('input[name=professionalId][value="'+id+'"]').first()).toBeChecked();
  await editor.locator('input[name=price]').fill(String((service.priceCents+1)/100));
  const [saved]=await Promise.all([page.waitForResponse(r=>r.url()===identity.api+'/booking/services/'+service.id&&r.request().method()==='PATCH'),editor.getByRole('button',{name:'Salvar serviço',exact:true}).click()]);
  if(saved.status()!==200)throw Error('CATALOG_REAL_PRICE_UPDATE_FAILED');
  const sent=saved.request().postDataJSON().professionalIds;
  if(linked.some(id=>!sent.includes(id)))throw Error('CATALOG_UI_DROPPED_UNAVAILABLE_OR_OTHER_UNIT_ASSOCIATION');
  const updated=(await(await context.request.get(identity.api+'/booking/catalog/management')).json()).services.find(s=>s.id===service.id);
  if(updated.priceCents!==service.priceCents+1||linked.some(id=>!updated.professionalLinks.some(p=>p.professionalId===id)))throw Error('CATALOG_ASSOCIATION_NOT_PERSISTED');
  for(const width of [320,360,375,390,430,768,1024,1366]){await page.setViewportSize({width,height:900});if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error('CATALOG_MANAGEMENT_OVERFLOW_'+width);}
  await page.screenshot({path:root+'/artifacts/catalog-management.png',fullPage:true});
  return {case:'REAL_SHARED_CATALOG_PRICE_EDIT_PRESERVES_INACTIVE_AND_OTHER_UNIT_ELIGIBILITY_WITH_EIGHT_WIDTHS',status:'PASS'};
 }finally{
  const cleanup=[];
  if(changedProfessional)await change('/booking/professionals/'+changedProfessional,{active:true},'PATCH').catch(()=>cleanup.push('PROFESSIONAL_RESTORE'));
  if(originalService)await change('/booking/services/'+originalService.id,{priceCents:originalService.priceCents,professionalIds:originalService.professionalLinks.map(p=>p.professionalId)},'PATCH').catch(()=>cleanup.push('SERVICE_RESTORE'));
  if(draft)await change('/units/'+draft.id+'/archive-draft',{}).catch(()=>cleanup.push('DRAFT_ARCHIVE'));
  await context.tracing.stop({path:root+'/artifacts/catalog-management.trace.private.zip'}).catch(()=>{});await context.close();await browser.close();if(cleanup.length)throw Error('CATALOG_QA_CLEANUP_FAILED_'+cleanup.join('_'));
 }
}
