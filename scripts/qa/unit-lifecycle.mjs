import {qaBrowserState} from './browser-auth.mjs';
import {readFileSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {isolatedQa} from '../../dist/common/qa-isolation.js';
const {chromium,expect}=createRequire(new URL('../../../kalend-web/package.json',import.meta.url))('@playwright/test');
export async function runUnitLifecycleSmoke(root){
 const runtime=JSON.parse(readFileSync(root+'/runtime.private.json')),identity=JSON.parse(readFileSync(root+'/identities.private.json'));
 if(!isolatedQa(runtime)||[identity.web,identity.api].some(v=>new URL(v).hostname!=='localhost'))throw Error('LOCAL_ISOLATED_QA_REQUIRED');
 const state=qaBrowserState(root,'A_OWNER');if(!state)throw Error('LIFECYCLE_QA_WEB_LOGIN_REQUIRED');
 const browser=await chromium.launch({headless:true,executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--ignore-certificate-errors']}),context=await browser.newContext({storageState:state,ignoreHTTPSErrors:true,viewport:{width:390,height:844},extraHTTPHeaders:{Origin:identity.web}});
 await context.tracing.start({screenshots:true,snapshots:true,sources:true});await context.route('**/*',r=>[identity.web,identity.api].includes(new URL(r.request().url()).origin)?r.continue():r.abort());
 const results=[],failures=[];let foreignContext;
 async function call(method,path,data,unit='main',expected=method==='GET'?200:201){const response=await context.request.fetch(identity.api+path,{method,...(data===undefined?{}:{data}),headers:{'X-Kalend-Unit':unit}});if(response.status()!==expected)throw Error('LIFECYCLE_HTTP_'+method+'_'+path.split('?')[0]+'_'+response.status());return response.json();}
 try{
  const page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',()=>failures.push('LIFECYCLE_PAGE_ERROR'));
  await page.addLocatorHandler(page.locator('.k-push-prompt'),()=>page.locator('.k-push-prompt').getByRole('button',{name:'Agora não',exact:true}).click());
  const account=identity.accounts.find(a=>a.label==='A_OWNER'),before=await call('GET','/auth/me');if(before.user.id!==account.userId)throw Error('LIFECYCLE_REAL_WEB_IDENTITY_REQUIRED');
  const list=await call('GET','/units'),main=list.units.find(u=>u.isDefault);if(!list.additionalOperationalUnitsReady)throw Error('LIFECYCLE_ATTESTED_RELEASE_REQUIRED');
  await page.goto(identity.web+'/conta/configuracoes/unidades');
  const name='Filial operação fictícia QA '+randomUUID().slice(0,6);
  await page.getByLabel('Nome da nova unidade',{exact:true}).fill(name);await page.getByLabel('Código da nova unidade',{exact:true}).fill('operation-qa-'+randomUUID().slice(0,8));
  await page.getByRole('button',{name:'Cadastrar unidade em preparação',exact:true}).click();await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();
  const article=page.locator('article').filter({has:page.getByRole('heading',{name,exact:true})});
  async function changeState(verb){await article.getByText(verb+' operação de '+name,{exact:true}).click();const form=article.locator('form').filter({has:page.getByRole('button',{name:verb+' unidade '+name,exact:true,includeHidden:true})});await form.getByLabel('Motivo da alteração',{exact:true}).fill('Conferência da operação fictícia QA');await form.getByRole('checkbox').check();const response=page.waitForResponse(r=>r.url().endsWith('/state')&&r.request().method()==='POST');await form.getByRole('button',{name:verb+' unidade '+name,exact:true}).click();if((await response).status()!==201)throw Error('LIFECYCLE_REAL_STATE_FORM_FAILED');}
  await changeState('Ativar');
  const active=(await call('GET','/units')).units.find(u=>u.name===name);if(!active?.active||!active.activatedAt)throw Error('LIFECYCLE_ACTIVATION_NOT_PERSISTED');
  results.push({case:'OWNER_REAL_ACTIVATION_FORM_AFTER_LOCAL_PROCESS_ATTESTATION',status:'PASS'});
  async function switchUnit(id){await page.goto(identity.web+'/painel/proprietario');const region=page.getByRole('region',{name:'Unidade de trabalho',exact:true});await region.locator('summary').click();await region.getByLabel('Unidade autorizada',{exact:true}).selectOption(id);const selected=page.waitForResponse(r=>r.url()===identity.api+'/auth/unit'&&r.request().method()==='POST');await region.getByRole('button',{name:'Usar unidade',exact:true}).click();if((await selected).status()!==200)throw Error('LIFECYCLE_REAL_UNIT_SELECTION_FAILED');await expect.poll(async()=>(await call('GET','/auth/me')).selectedUnitId).toBe(id===main.id?null:id);}
  await switchUnit(active.id);
  await call('GET','/operations/inventory',undefined,'main',409);

  const campaignName = 'Campanha filial QA ' + randomUUID().slice(0,6);
  await call('POST','/campaigns',{
   idempotencyKey:randomUUID(),name:campaignName,utmSource:'newsletter',
   utmMedium:'email',utmCampaign:'conferencia',
  },active.id);
  await page.goto(identity.web+'/conta/campanhas');
  const campaignLink = page.locator('article')
   .filter({has:page.getByRole('heading',{name:campaignName,exact:true})})
   .getByRole('link',{name:'Abrir agendamento da campanha',exact:true});
  await expect(campaignLink).toBeVisible();
  const bookingUrl = new URL(await campaignLink.getAttribute('href'));
  if(bookingUrl.origin!==identity.web||bookingUrl.searchParams.get('unit')!==active.slug)throw Error('LIFECYCLE_CAMPAIGN_LINK_WRONG_UNIT');
  await page.goto(bookingUrl.toString());
  await expect(page.getByLabel('Unidade para agendamento',{exact:true})).toHaveValue(active.slug);

  const roomName = 'Sala filial QA ' + randomUUID().slice(0,6);
  await page.goto(identity.web+'/conta/configuracoes/recursos');
  await page.getByText('Novo recurso',{exact:true}).click();
  await page.getByLabel('Nome do recurso',{exact:true}).fill(roomName);
  const created = page.waitForResponse(r=>r.url()===identity.api+'/resources'&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Cadastrar recurso',exact:true}).click();
  if((await created).status()!==201)throw Error('LIFECYCLE_BRANCH_RESOURCE_FORM_FAILED');
  await expect(page.getByRole('heading',{name:roomName,exact:true})).toBeVisible();
  await switchUnit(main.id);
  await page.goto(identity.web+'/conta/configuracoes/recursos');
  await expect(page.getByText('Novo recurso',{exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:roomName,exact:true})).toHaveCount(0);
  if((await call('GET','/resources')).resources.some(room=>room.name===roomName))throw Error('LIFECYCLE_BRANCH_RESOURCE_VISIBLE_IN_MAIN');
  results.push({case:'BRANCH_CAMPAIGN_PUBLIC_LINK_AND_RESOURCE_FORM_ISOLATED_FROM_MAIN',status:'PASS'});
  await page.goto(identity.web+'/painel/proprietario');
  const management = await call('GET','/booking/catalog/management');
  const professional = management.professionals.find(item=>item.active&&item.unitPublished);
  if(!professional)throw Error('LIFECYCLE_MAIN_PROFESSIONAL_FIXTURE_REQUIRED');
  await page.getByText('Gerenciar serviços e profissionais',{exact:true}).click();
  const professionalSummary=page.getByText(professional.displayName+' · Ativo',{exact:true});
  await professionalSummary.click();
  await page.getByText('Bloqueios de agenda',{exact:true}).click();
  const blockRegion=page.getByRole('region',{name:'Bloqueios desta unidade',exact:true});
  const blockDay=new Date(Date.now()+5*86400000).toISOString().slice(0,10);
  const blockReason='Bloqueio fictício de agenda QA';
  await blockRegion.getByLabel('Início do bloqueio',{exact:true}).fill(blockDay+'T13:00');
  await blockRegion.getByLabel('Fim do bloqueio',{exact:true}).fill(blockDay+'T14:00');
  await blockRegion.getByLabel('Motivo do bloqueio',{exact:true}).fill(blockReason);
  const schedulePath='/booking/professionals/'+professional.id+'/schedule-blocks';
  const submitted=page.waitForResponse(r=>r.url()===identity.api+schedulePath&&r.request().method()==='POST');
  await blockRegion.getByRole('button',{name:'Bloquear agenda',exact:true}).click();
  if((await submitted).status()!==201)throw Error('LIFECYCLE_SCHEDULE_BLOCK_CREATE_FAILED');
  const blockRow=blockRegion.getByRole('listitem').filter({hasText:blockReason});
  await expect(blockRow).toBeVisible();
  const cancelled=page.waitForResponse(r=>r.url().startsWith(identity.api+schedulePath+'/')&&r.url().endsWith('/cancel')&&r.request().method()==='POST');
  await blockRow.getByRole('button',{name:'Cancelar bloqueio',exact:true}).click();
  if((await cancelled).status()!==201)throw Error('LIFECYCLE_SCHEDULE_BLOCK_CANCEL_FAILED');
  await expect(blockRow).toHaveCount(0);
  results.push({case:'REAL_SCHEDULE_BLOCK_CREATE_AND_CANCEL_FORM',status:'PASS'});

  const product=await call('POST','/operations/products',{name:'Material entre filiais fictício QA',priceCents:100});
  await call('POST','/operations/inventory/products/'+product.id,{stockManaged:true,minimumMilli:0,costCents:37,priceCents:100,unit:'ML',reason:'Controle físico fictício QA'});
  await call('POST','/operations/inventory/movements',{productId:product.id,type:'ENTRY',quantityMilli:3000,unitCostCents:37,reason:'Entrada física fictícia QA',idempotencyKey:randomUUID()});
  await page.reload();await page.getByText('Estoque e materiais',{exact:true}).first().click();await page.getByText('Transferências entre unidades',{exact:true}).click();
  const transferForm=page.locator('form').filter({has:page.getByRole('button',{name:'Registrar transferência',exact:true})});
  await transferForm.getByLabel('Produto',{exact:true}).selectOption(product.id);await transferForm.getByLabel('Destino',{exact:true}).selectOption(active.id);
  await transferForm.getByLabel('Quantidade',{exact:true}).fill('1.001');await transferForm.getByLabel('Motivo',{exact:true}).fill('Conferência entre unidades fictícias QA');await transferForm.getByRole('checkbox').check();
  const transferred=page.waitForResponse(r=>r.url()===identity.api+'/operations/inventory/transfers'&&r.request().method()==='POST');await transferForm.getByRole('button',{name:'Registrar transferência',exact:true}).click();if((await transferred).status()!==201)throw Error('LIFECYCLE_REAL_TRANSFER_FORM_FAILED');
  await expect(page.getByText('Transferência registrada nas duas unidades.',{exact:true})).toBeVisible();
  const mainStock=await call('GET','/operations/inventory');if(mainStock.products.find(p=>p.id===product.id)?.stockMilli!==1999)throw Error('LIFECYCLE_SOURCE_STOCK_MISMATCH');
  await switchUnit(active.id);const branchStock=await call('GET','/operations/inventory',undefined,active.id);if(branchStock.products.find(p=>p.id===product.id)?.stockMilli!==1001)throw Error('LIFECYCLE_TARGET_STOCK_MISMATCH');
  const branchHistory=await call('GET','/operations/inventory/transfers',undefined,active.id);if(branchHistory.items.length!==1||branchHistory.items[0].outgoing)throw Error('LIFECYCLE_TARGET_HISTORY_MISSING');
  results.push({case:'REAL_SELECTOR_CONTEXT_MISMATCH_AND_BALANCED_TRANSFER_FORM_BOTH_UNITS',status:'PASS'});
  const cash=await call('POST','/operations/cash/open',{openingCents:0},active.id);
  const conflict=await call('POST','/units/'+active.id+'/state',{active:false,expectedActive:true,expectedActivatedAt:active.activatedAt,reason:'Inativação fictícia QA'},active.id,409);if(conflict.code!=='UNIT_PENDING_WORK')throw Error('LIFECYCLE_OPEN_CASH_NOT_BLOCKED');
  await call('POST','/operations/cash/'+cash.id+'/close',{countedCents:0},active.id);
  await page.goto(identity.web+'/conta/configuracoes/unidades');await changeState('Inativar');
  let saved=(await call('GET','/units')).units.find(u=>u.id===active.id);if(saved.active||saved.activatedAt!==active.activatedAt)throw Error('LIFECYCLE_HISTORY_NOT_PRESERVED');
  const oldHistory=await call('GET','/operations/inventory/transfers',undefined,active.id);if(oldHistory.items.length!==1)throw Error('LIFECYCLE_INACTIVE_HISTORY_UNAVAILABLE');
  await changeState('Reativar');saved=(await call('GET','/units')).units.find(u=>u.id===active.id);if(!saved.active||saved.activatedAt!==active.activatedAt)throw Error('LIFECYCLE_REACTIVATION_DUPLICATED_IDENTITY');
  const foreignMain=identity.companies.find(c=>c.label==='B');if(!foreignMain)throw Error('LIFECYCLE_TENANT_B_FIXTURE_REQUIRED');
  const ownerB=identity.accounts.find(a=>a.label==='B_OWNER');if(!ownerB||ownerB.userId===account.userId)throw Error('LIFECYCLE_FOREIGN_ACCOUNT_REQUIRED');
  // Foreign business-unit UUID is not inferred from the company ID.
  await call('POST','/units/'+main.id+'/state',{active:false,expectedActive:true,expectedActivatedAt:main.activatedAt,reason:'Principal QA'},active.id,409);
  results.push({case:'OPEN_CASH_BLOCKS_INACTIVATION_AND_REAL_REACTIVATION_PRESERVES_HISTORY',status:'PASS'});
  await switchUnit(main.id);await page.goto(identity.web+'/conta/inteligencia');await page.getByText('Comparar unidades autorizadas',{exact:true}).click();await expect(page.getByRole('heading',{name:'Consolidado das 2 unidades autorizadas',exact:true})).toBeVisible();
  const combined=await call('GET','/business-intelligence/consolidated');if(combined.units.length!==2||!combined.units.some(u=>u.id===active.id))throw Error('LIFECYCLE_CONSOLIDATION_MISSING_UNIT');
  for(const width of [320,360,375,390,430,768,1024,1366]){await page.setViewportSize({width,height:900});if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error('LIFECYCLE_LAYOUT_OVERFLOW_'+width);}
  await page.screenshot({path:root+'/artifacts/unit-lifecycle.png',fullPage:true});results.push({case:'TWO_REAL_ACTIVE_UNITS_CONSOLIDATION_AND_EIGHT_WIDTHS',status:'PASS'});
  const foreignState=qaBrowserState(root,'B_OWNER');foreignContext=await browser.newContext({...(foreignState?{storageState:foreignState}:{}),ignoreHTTPSErrors:true,extraHTTPHeaders:{Origin:identity.web}});
  await foreignContext.tracing.start({screenshots:true,snapshots:true,sources:true});
  await foreignContext.route('**/*',r=>[identity.web,identity.api].includes(new URL(r.request().url()).origin)?r.continue():r.abort());
  const foreignPage=await foreignContext.newPage();foreignPage.setDefaultTimeout(20000);
  if(!foreignState){await foreignPage.goto(identity.web);await foreignPage.getByLabel('E-mail',{exact:true}).fill(ownerB.email);await foreignPage.getByLabel('Senha',{exact:true}).fill(ownerB.password);await Promise.all([foreignPage.waitForURL(identity.web+'/painel/proprietario'),foreignPage.getByRole('button',{name:'Entrar',exact:true}).click()]);}
  const foreignMe=await foreignContext.request.get(identity.api+'/auth/me');if(!foreignMe.ok()||(await foreignMe.json()).user.id!==ownerB.userId)throw Error('LIFECYCLE_REAL_TENANT_B_WEB_IDENTITY_REQUIRED');
  const foreignUnits=await foreignContext.request.get(identity.api+'/units');if(!foreignUnits.ok())throw Error('LIFECYCLE_TENANT_B_UNITS_REQUIRED');
  const bUnits=await foreignUnits.json();if(bUnits.units.some(unit=>unit.companyId!==foreignMain.id))throw Error('LIFECYCLE_FOREIGN_UNIT_LIST_LEAK');
  const foreignTarget=bUnits.units.find(unit=>unit.isDefault);
  const foreignTransfer=await context.request.post(identity.api+'/operations/inventory/transfers',{data:{targetUnitId:foreignTarget.id,productId:product.id,quantityMilli:1,reason:'IDOR fictício QA',confirmed:true,idempotencyKey:randomUUID()},headers:{'X-Kalend-Unit':'main'}});
  if(foreignTransfer.status()!==404)throw Error('LIFECYCLE_CROSS_COMPANY_TRANSFER_ALLOWED');
  const forbiddenState=await foreignContext.request.post(identity.api+'/units/'+active.id+'/state',{data:{active:false,expectedActive:true,expectedActivatedAt:active.activatedAt,reason:'IDOR fictício QA'}});
  if(forbiddenState.status()!==404)throw Error('LIFECYCLE_FOREIGN_UNIT_STATE_ALLOWED');
  const foreignStock=await foreignContext.request.get(identity.api+'/operations/inventory');if(!foreignStock.ok()||(await foreignStock.json()).products.some(row=>row.id===product.id))throw Error('LIFECYCLE_FOREIGN_STOCK_LEAK');
  results.push({case:'TENANT_B_REAL_WEB_SESSION_REFUSES_FOREIGN_UNIT_STATE_TRANSFER_AND_STOCK',status:'PASS'});
  writeFileSync(root+'/unit-lifecycle-fixture.private.json',JSON.stringify({companyId:before.selectedCompanyId,unitId:active.id,mainId:main.id,productId:product.id,activatedAt:active.activatedAt}),{mode:0o600});
  if(failures.length)throw Error('LIFECYCLE_PAGE_ERRORS');
 }catch(error){results.push({case:'UNIT_LIFECYCLE_SMOKE',status:'FAIL',code:error.message});throw error;}
 finally{if(foreignContext){await foreignContext.tracing.stop({path:root+'/artifacts/unit-lifecycle-foreign.trace.private.zip'}).catch(()=>{});await foreignContext.close();}await context.tracing.stop({path:root+'/artifacts/unit-lifecycle.trace.private.zip'}).catch(()=>{});await context.close();await browser.close();writeFileSync(root+'/unit-lifecycle-smoke.json',JSON.stringify({environment:'EXCLUSIVE_LOCAL_QA',officialHomologation:false,results,failures},null,2));}
 return results;
}
