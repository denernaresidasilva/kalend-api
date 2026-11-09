import {qaBrowserState,saveQaBrowserState} from './browser-auth.mjs';
import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {isolatedQa} from '../../dist/common/qa-isolation.js';
const {chromium,expect}=createRequire(new URL('../../../kalend-web/package.json',import.meta.url))('@playwright/test');
export async function runUnitFoundationSmoke(root){
 qaBrowserState(root,'A_OWNER');const runtime=JSON.parse(readFileSync(root+'/runtime.private.json')),identity=JSON.parse(readFileSync(root+'/identities.private.json'));
 if(!isolatedQa(runtime)||[identity.web,identity.api].some(v=>new URL(v).hostname!=='localhost'))throw Error('LOCAL_ISOLATED_QA_REQUIRED');
 const browser=await chromium.launch({headless:true,executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--ignore-certificate-errors']}),contexts=[],results=[],failures=[];
 async function login(label){const state=qaBrowserState(root,label),account=identity.accounts.find(a=>a.label===label),c=await browser.newContext({...(state?{storageState:state}:{}),ignoreHTTPSErrors:true,viewport:{width:390,height:844},extraHTTPHeaders:{Origin:identity.web}});contexts.push(c);await c.tracing.start({screenshots:true,snapshots:true,sources:true});await c.route('**/*',r=>[identity.web,identity.api].includes(new URL(r.request().url()).origin)?r.continue():r.abort());const page=await c.newPage();page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(20000);page.on('pageerror',()=>failures.push('UNIT_FOUNDATION_PAGE_ERROR'));await page.addLocatorHandler(page.locator('.k-push-prompt'),()=>page.locator('.k-push-prompt').getByRole('button',{name:'Agora não',exact:true}).click());const path='/painel/'+(account.role==='OWNER'?'proprietario':'profissional');if(state)await page.goto(identity.web+path);else{await page.goto(identity.web);await page.getByLabel('E-mail',{exact:true}).fill(account.email);await page.getByLabel('Senha',{exact:true}).fill(account.password);await Promise.all([page.waitForURL(identity.web+path),page.getByRole('button',{name:'Entrar',exact:true}).click()]);}await page.getByRole('heading',{level:1}).first().waitFor();if(new URL(page.url()).pathname!==path)throw Error('UNIT_WEB_AUTH_REQUIRED');const me=await c.request.get(identity.api+'/auth/me');if(!me.ok()||(await me.json()).user.id!==account.userId)throw Error('UNIT_WEB_IDENTITY_MISMATCH');await saveQaBrowserState(c,root,label);return{c,page};}
 try{
  const owner=await login('A_OWNER');await owner.page.goto(identity.web+'/conta/configuracoes/unidades');await expect(owner.page.getByRole('heading',{name:'Unidades',exact:true})).toBeVisible();
  await expect(owner.page.getByRole('heading',{name:'Principal',exact:true})).toBeVisible();const sessionContext=await owner.c.request.get(identity.api+'/auth/unit');if(sessionContext.status()!==200)throw Error('UNIT_SESSION_CONTEXT_FAILED');const selected=await sessionContext.json();if(selected.availableUnits.length!==1||!selected.selectedUnit?.isDefault)throw Error('UNIT_SESSION_MAIN_CONTEXT_INVALID');const selectedResponse=await owner.c.request.post(identity.api+'/auth/unit',{data:{companyId:identity.companies.find(c=>c.label==='A').id,unitId:selected.selectedUnit.id}});if(selectedResponse.status()!==200)throw Error('UNIT_SESSION_MAIN_SELECTION_FAILED');const name='Filial fictícia QA '+randomUUID().slice(0,7),slug='qa-'+randomUUID().slice(0,8);
  await owner.page.getByLabel('Nome da nova unidade',{exact:true}).fill(name);await owner.page.getByLabel('Código da nova unidade',{exact:true}).fill(slug);
  const [created]=await Promise.all([owner.page.waitForResponse(r=>r.url()===identity.api+'/units/drafts'&&r.request().method()==='POST'),owner.page.getByRole('button',{name:'Cadastrar unidade em preparação',exact:true}).click()]);if(created.status()!==201)throw Error('UNIT_FORM_CREATE_FAILED');await expect(owner.page.getByLabel('Nome da nova unidade',{exact:true})).toHaveValue('');
  const id=created.request().postDataJSON().id,list=await(await owner.c.request.get(identity.api+'/units')).json(),unit=list.units.find(u=>u.id===id);if(!unit||unit.active||unit.isDefault||unit.activatedAt||list.current!==2||list.additionalOperationalUnitsReady!==false)throw Error('UNIT_DRAFT_NOT_PERSISTED');
  if((await owner.c.request.post(identity.api+'/auth/unit',{data:{companyId:list.units[0].companyId,unitId:id}})).status()!==404)throw Error('DRAFT_SELECTED_AS_OPERATIONAL_UNIT');
  results.push({case:'OWNER_REAL_FORM_DEFAULT_UNIT_AND_PLAN_COUNT_WITH_INACTIVE_DRAFT',status:'PASS'});
  await owner.page.getByText('Gerenciar vínculos de '+name,{exact:true}).click();
  const catalogRegion=owner.page.getByRole('region',{name:'Vínculos de '+name,exact:true});
  for(const kind of ['SERVICE','PROFESSIONAL']){
    await owner.page.getByLabel('Tipo de vínculo de '+name,{exact:true}).selectOption(kind);
    const catalogResponse=await owner.c.request.get(identity.api+'/units/'+id+'/catalog?kind='+kind);
    if(catalogResponse.status()!==200)throw Error('UNIT_CATALOG_READ_FAILED');
    const catalog=await catalogResponse.json(),record=catalog.records.find(r=>r.active);
    if(!record||record.assigned)throw Error('DRAFT_CATALOG_NOT_EMPTY');
    const checkbox=catalogRegion.getByLabel(record.name,{exact:true});
    await expect(checkbox).toBeVisible();
    const [assigned]=await Promise.all([owner.page.waitForResponse(r=>r.url()===identity.api+'/units/'+id+'/catalog'&&r.request().method()==='POST'),checkbox.check()]);
    if(assigned.status()!==201)throw Error('UNIT_CATALOG_ASSIGN_FAILED');
    await expect(checkbox).toBeChecked();
    if(!(await(await owner.c.request.get(identity.api+'/units/'+id+'/catalog?kind='+kind)).json()).records.find(r=>r.id===record.id)?.assigned)throw Error('UNIT_CATALOG_NOT_PERSISTED');
  }
  if((await owner.c.request.post(identity.api+'/auth/unit',{data:{companyId:identity.companies.find(c=>c.label==='A').id,unitId:id}})).status()!==404)throw Error('CATALOG_CONFIGURATION_ACTIVATED_DRAFT');
  for(const width of [320,360,375,390,430,768,1024,1366]){await owner.page.setViewportSize({width,height:900});if(await owner.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error('UNIT_CATALOG_OVERFLOW_'+width);}
  results.push({case:'REAL_UNIT_CATALOG_ASSIGNMENT_SERVICE_PROFESSIONAL_PRESERVES_DRAFT_AND_MOBILE',status:'PASS'});
  const mePublic=await(await owner.c.request.get(identity.api+'/auth/me')).json(),publicSlug=mePublic.memberships.find(m=>m.company.id===mePublic.selectedCompanyId).company.slug;
  const publicCatalog=await(await owner.c.request.get(identity.api+'/public/booking/'+encodeURIComponent(publicSlug)+'/catalog?unit=principal')).json(),publicService=publicCatalog.services[0],publicPro=publicService?.professionals[0];
  if(!publicService||!publicPro||publicCatalog.units.some(u=>!u.isDefault))throw Error('PUBLIC_MAIN_CATALOG_INVALID');
  const publicDate=new Date(Date.now()+2*86400000).toISOString().slice(0,10),publicSlots=await(await owner.c.request.get(identity.api+'/public/booking/'+encodeURIComponent(publicSlug)+'/availability?'+new URLSearchParams({unit:'principal',serviceId:publicService.id,professionalId:publicPro.id,date:publicDate}))).json(),publicSlot=publicSlots.professionals.find(p=>p.id===publicPro.id)?.slots[0];
  if(!publicSlot)throw Error('PUBLIC_UNIT_QA_SLOT_REQUIRED');
  const publicContext=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844}});contexts.push(publicContext);await publicContext.tracing.start({screenshots:true,snapshots:true,sources:true});await publicContext.route('**/*',r=>[identity.web,identity.api].includes(new URL(r.request().url()).origin)?r.continue():r.abort());const publicPage=await publicContext.newPage();publicPage.setDefaultTimeout(20000);publicPage.on('pageerror',()=>failures.push('PUBLIC_UNIT_PAGE_ERROR'));
  const publicUrl=new URL('/agendar/'+encodeURIComponent(publicSlug),identity.web);publicUrl.search=new URLSearchParams({unit:'principal',serviceId:publicService.id,professionalId:publicPro.id,startsAt:publicSlot}).toString();
  await publicPage.goto(publicUrl.toString());await publicPage.getByRole('button',{name:'Solicitar agendamento',exact:true}).click();await publicPage.getByLabel('Nome completo',{exact:true}).fill('Cliente público unidade fictício QA');await publicPage.getByLabel('E-mail',{exact:true}).fill('qa-unit-public+'+randomUUID()+'@qa.invalid');await publicPage.getByLabel('WhatsApp',{exact:true}).fill('+5511999990033');await publicPage.locator('input[name=terms]').check();
  const [publicRequested]=await Promise.all([publicPage.waitForResponse(r=>r.url().endsWith('/requests')&&r.request().method()==='POST'),publicPage.getByRole('button',{name:'Enviar solicitação',exact:true}).click()]);
  if(publicRequested.status()!==201||publicRequested.request().postDataJSON().unitSlug!=='principal')throw Error('PUBLIC_UNIT_REQUEST_CONTEXT_MISSING');
  const publicBooking=await publicRequested.json();await expect(publicPage.getByRole('heading',{name:'Solicitação enviada com sucesso!',exact:true})).toBeVisible();
  if(!(await(await owner.c.request.get(identity.api+'/booking/requests')).json()).some(r=>r.id===publicBooking.id))throw Error('PUBLIC_UNIT_REQUEST_NOT_IN_MAIN');
  await publicPage.goto(identity.web+'/agendar/'+encodeURIComponent(publicSlug)+'?unit='+encodeURIComponent(slug));await expect(publicPage.getByRole('alert').filter({hasText:'não está disponível'})).toBeVisible();if(await publicPage.getByRole('button',{name:'Solicitar agendamento',exact:true}).isVisible())throw Error('DRAFT_PUBLIC_BOOKING_VISIBLE');
  results.push({case:'PUBLIC_REAL_MAIN_UNIT_LINK_CART_REQUEST_AND_DRAFT_REJECTION',status:'PASS'});
  const renamed='Centro fictício QA <teste>';await owner.page.getByLabel('Novo nome de '+name,{exact:true}).fill(renamed);const [saved]=await Promise.all([owner.page.waitForResponse(r=>r.url()===identity.api+'/units/'+id+'/name'&&r.request().method()==='POST'),owner.page.getByRole('button',{name:'Salvar nome de '+name,exact:true}).click()]);if(saved.status()!==201)throw Error('UNIT_RENAME_FAILED');await expect(owner.page.getByRole('heading',{name:renamed,exact:true})).toBeVisible();
  owner.page.once('dialog',d=>d.accept());await owner.page.getByRole('button',{name:'Arquivar preparação de '+renamed,exact:true}).click();await expect(owner.page.getByRole('status').filter({hasText:'Preparação arquivada'})).toBeVisible();await owner.page.getByLabel('Mostrar preparações arquivadas',{exact:true}).check();await expect(owner.page.getByRole('heading',{name:renamed,exact:true})).toBeVisible();
  for(const width of [320,360,375,390,430,768,1024,1366]){await owner.page.setViewportSize({width,height:900});if(await owner.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error('UNIT_LAYOUT_OVERFLOW_'+width);}
  await owner.page.screenshot({path:root+'/artifacts/unit-foundation.png',fullPage:true});
  const archived=await(await owner.c.request.get(identity.api+'/units?archived=true')).json();if(!archived.units.find(u=>u.id===id)?.archivedAt||archived.current!==1)throw Error('UNIT_ARCHIVE_NOT_PERSISTED');
  results.push({case:'REAL_RENAME_ARCHIVE_HISTORY_LITERAL_TEXT_AND_EIGHT_WIDTHS',status:'PASS'});
  const foreign=await login('B_OWNER'),foreignList=await(await foreign.c.request.get(identity.api+'/units')).json(),foreignId=foreignList.units[0].id;
  if((await owner.c.request.post(identity.api+'/auth/unit',{data:{companyId:identity.companies.find(c=>c.label==='A').id,unitId:foreignId}})).status()!==404)throw Error('FOREIGN_UNIT_SESSION_SELECTION_ALLOWED');
  if((await owner.c.request.post(identity.api+'/units/'+foreignId+'/name',{data:{name:'IDOR QA',expectedName:'Principal'}})).status()!==404)throw Error('CROSS_TENANT_UNIT_RENAME_ALLOWED');
  if((await owner.c.request.post(identity.api+'/units/drafts',{data:{id:randomUUID(),name:'Forjada QA',slug:'forjada',companyId:identity.companies.find(c=>c.label==='B').id}})).status()!==400)throw Error('UNIT_COMPANY_ID_ACCEPTED');
  const pro=await login('A_PROFESSIONAL');await pro.page.goto(identity.web+'/conta/configuracoes/unidades');await expect(pro.page.getByText('Somente o proprietário pode gerenciar as unidades.',{exact:true})).toBeVisible();if((await pro.c.request.get(identity.api+'/units')).status()!==403)throw Error('PROFESSIONAL_UNIT_ACCESS_ALLOWED');
  if((await owner.c.request.post(identity.api+'/units/'+id+'/activate',{data:{}})).status()!==404)throw Error('UNSCOPED_UNIT_ACTIVATION_ROUTE_AVAILABLE');
  results.push({case:'TENANT_ROLE_BODY_SCOPE_AND_ADDITIONAL_OPERATIONAL_ACTIVATION_UNAVAILABLE',status:'PASS'});
  const {runUnitAccessSmoke}=await import('./unit-access.mjs');results.push(await runUnitAccessSmoke(root));
  const {runCatalogManagementSmoke}=await import('./catalog-management.mjs');results.push(await runCatalogManagementSmoke(root));
  const {runInventoryTransfersSmoke}=await import('./inventory-transfers.mjs');results.push(await runInventoryTransfersSmoke(root));
  const {runUnitConsolidationSmoke}=await import('./unit-consolidation.mjs');results.push(await runUnitConsolidationSmoke(root));
  if(failures.length)throw Error('UNIT_PAGE_ERRORS');
 }catch(error){for(let i=0;i<contexts.length;i++)for(const p of contexts[i].pages())await p.screenshot({path:root+'/artifacts/unit-foundation-failure-'+i+'.png',fullPage:true}).catch(()=>{});results.push({case:'UNIT_FOUNDATION_SMOKE',status:'FAIL',code:error.message});throw error;}
 finally{for(let i=0;i<contexts.length;i++){await contexts[i].tracing.stop({path:root+'/artifacts/unit-foundation-'+i+'.trace.private.zip'}).catch(()=>{});await contexts[i].close();}await browser.close();writeFileSync(root+'/unit-foundation-smoke.json',JSON.stringify({environment:'EXCLUSIVE_LOCAL_QA',officialHomologation:false,operationalMultiUnitModuleComplete:false,results,failures},null,2));}
 return results;
}
