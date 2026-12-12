import {qaBrowserState} from './browser-auth.mjs';
import {readFileSync,writeFileSync} from 'node:fs';
import {randomInt,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {isolatedQa} from '../../dist/common/qa-isolation.js';
const {chromium,expect}=createRequire(new URL('../../../kalend-web/package.json',import.meta.url))('@playwright/test');
function expectResponse(page, predicate) {
 const response = page.waitForResponse(predicate);
 response.catch(() => {});
 return response;
}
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
  async function changeState(verb){await article.getByText(verb+' operação de '+name,{exact:true}).click();const form=article.locator('form').filter({has:page.getByRole('button',{name:verb+' unidade '+name,exact:true,includeHidden:true})});await form.getByLabel('Motivo da alteração',{exact:true}).fill('Conferência da operação fictícia QA');await form.getByRole('checkbox').check();const response=expectResponse(page,r=>r.url().endsWith('/state')&&r.request().method()==='POST');await form.getByRole('button',{name:verb+' unidade '+name,exact:true}).click();if((await response).status()!==201)throw Error('LIFECYCLE_REAL_STATE_FORM_FAILED');}
  await changeState('Ativar');
  const active=(await call('GET','/units')).units.find(u=>u.name===name);if(!active?.active||!active.activatedAt)throw Error('LIFECYCLE_ACTIVATION_NOT_PERSISTED');
  results.push({case:'OWNER_REAL_ACTIVATION_FORM_AFTER_LOCAL_PROCESS_ATTESTATION',status:'PASS'});
  async function switchUnit(id){await page.goto(identity.web+'/painel/proprietario');const region=page.getByRole('region',{name:'Unidade de trabalho',exact:true});await region.locator('summary').click();await region.getByLabel('Unidade autorizada',{exact:true}).selectOption(id);const selected=expectResponse(page,r=>r.url()===identity.api+'/auth/unit'&&r.request().method()==='POST');await region.getByRole('button',{name:'Usar unidade',exact:true}).click();if((await selected).status()!==200)throw Error('LIFECYCLE_REAL_UNIT_SELECTION_FAILED');await expect.poll(async()=>(await call('GET','/auth/me')).selectedUnitId).toBe(id===main.id?null:id);}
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
  const created = expectResponse(page,r=>r.url()===identity.api+'/resources'&&r.request().method()==='POST');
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
  await professionalSummary.locator('..').getByText('Bloqueios de agenda',{exact:true}).click();
  const blockRegion=page.getByRole('region',{name:'Bloqueios desta unidade',exact:true});
  const blockDay=new Date(Date.now()+5*86400000).toISOString().slice(0,10);
  const blockReason='Bloqueio fictício de agenda QA';
  await blockRegion.getByLabel('Início do bloqueio',{exact:true}).fill(blockDay+'T13:00');
  await blockRegion.getByLabel('Fim do bloqueio',{exact:true}).fill(blockDay+'T14:00');
  await blockRegion.getByLabel('Motivo do bloqueio',{exact:true}).fill(blockReason);
  const schedulePath='/booking/professionals/'+professional.id+'/schedule-blocks';
  const submitted=expectResponse(page,r=>r.url()===identity.api+schedulePath&&r.request().method()==='POST');
  await blockRegion.getByRole('button',{name:'Bloquear agenda',exact:true}).click();
  if((await submitted).status()!==201)throw Error('LIFECYCLE_SCHEDULE_BLOCK_CREATE_FAILED');
  const blockRow=blockRegion.getByRole('listitem').filter({hasText:blockReason});
  await expect(blockRow).toBeVisible();
  const cancelled=expectResponse(page,r=>r.url().startsWith(identity.api+schedulePath+'/')&&r.url().endsWith('/cancel')&&r.request().method()==='POST');
  await blockRow.getByRole('button',{name:'Cancelar bloqueio',exact:true}).click();
  if((await cancelled).status()!==201)throw Error('LIFECYCLE_SCHEDULE_BLOCK_CANCEL_FAILED');
  await expect(blockRow).toHaveCount(0);
  results.push({case:'REAL_SCHEDULE_BLOCK_CREATE_AND_CANCEL_FORM',status:'PASS'});

  const company=identity.companies.find(item=>item.label==='A');
  const catalog=await call('GET','/public/booking/'+company.slug+'/catalog');
  const bookableService=catalog.services.find(service=>service.professionals.length);
  const clientAccount=identity.accounts.find(item=>item.label==='A_CLIENT');
  const customer=(await call('GET','/booking/customers')).find(item=>item.userId===clientAccount?.userId);
  if(!bookableService||!customer)throw Error('LIFECYCLE_INTERNAL_BOOKING_FIXTURE_REQUIRED');
  const date=new Date(Date.now()+6*86400000).toISOString().slice(0,10);
  const availability=await call('GET','/public/booking/'+company.slug+'/availability?'+new URLSearchParams({serviceId:bookableService.id,date}));
  const bookablePro=availability.professionals.find(item=>item.slots.length);
  if(!bookablePro)throw Error('LIFECYCLE_BOOKABLE_SLOT_REQUIRED');
  const localParts=new Intl.DateTimeFormat('en-CA',{
   timeZone:catalog.timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
  }).formatToParts(new Date(bookablePro.slots[0]));
  const parts=Object.fromEntries(localParts.map(item=>[item.type,item.value]));
  const localStart=parts.year+'-'+parts.month+'-'+parts.day+'T'+parts.hour+':'+parts.minute;
  await page.getByText('Registrar agendamento',{exact:true}).click();
  await page.getByLabel('Cliente cadastrado',{exact:true}).selectOption(customer.id);
  await page.getByLabel('Serviço do agendamento',{exact:true}).selectOption(bookableService.id);
  await page.getByLabel('Profissional do agendamento',{exact:true}).selectOption(bookablePro.id);
  await page.getByLabel('Início do agendamento',{exact:true}).fill(localStart);
  const bookingForm = page.locator('form').filter({has:page.getByRole('button',{name:'Confirmar agendamento interno',exact:true})});
  await bookingForm.getByRole('checkbox', {
    name: 'O cliente concordou com o agendamento e recebeu as informações sobre os termos e a privacidade.',
    exact: true,
  }).check();
  const confirmed=expectResponse(page,r=>r.url()===identity.api+'/booking/requests/internal'&&r.request().method()==='POST');
  await bookingForm.getByRole('button',{name:'Confirmar agendamento interno',exact:true}).click();
  const confirmedResponse=await confirmed;
  if(confirmedResponse.status()!==201)throw Error('LIFECYCLE_INTERNAL_BOOKING_FORM_FAILED_'+confirmedResponse.status());
  const booking=await confirmedResponse.json();
  await expect(page.getByText('Agendamento confirmado.',{exact:true})).toBeVisible();
  const agenda=await call('GET','/booking/agenda?date='+date);
  if(booking.status!=='CONFIRMED'||!agenda.items.some(item=>item.request.id===booking.id))throw Error('LIFECYCLE_INTERNAL_BOOKING_MISSING_FROM_AGENDA');
  results.push({case:'STAFF_BOOKING_FORM_CONFIRMS_AND_APPEARS_IN_AGENDA',status:'PASS'});

  await page.goto(identity.web+'/conta/clientes');
  await page.getByLabel('Nome, e-mail ou telefone',{exact:true}).fill(customer.email??customer.name);
  await page.getByRole('button',{name:'Buscar clientes',exact:true}).click();
  const customerCard=page.locator('article').filter({has:page.getByRole('heading',{name:customer.name,exact:true})});
  await customerCard.getByRole('button',{name:'Editar cadastro de '+customer.name,exact:true}).click();
  const updatedName='Cliente fictício atualizado QA '+randomUUID().slice(0,6);
  await customerCard.getByLabel('Nome do cliente',{exact:true}).fill(updatedName);
  const edited=expectResponse(page,r=>r.url()===identity.api+'/booking/customers/'+customer.id&&r.request().method()==='PATCH');
  await customerCard.getByRole('button',{name:'Salvar cadastro',exact:true}).click();
  if((await edited).status()!==200)throw Error('LIFECYCLE_CRM_EDIT_FORM_FAILED');
  await expect(page.getByRole('heading',{name:updatedName,exact:true})).toBeVisible();
  const downloadPromise=page.waitForEvent('download');
  await page.getByRole('button',{name:'Exportar resultados em CSV',exact:true}).click();
  const download=await downloadPromise;
  if(download.suggestedFilename()!=='kalend-clientes.csv'||!readFileSync(await download.path(),'utf8').includes(updatedName))throw Error('LIFECYCLE_CRM_EXPORT_FILE_INVALID');
  results.push({case:'CRM_SEARCH_AUDITED_CONTACT_EDIT_AND_CSV_EXPORT',status:'PASS'});

  const couponCode='QA'+randomUUID().replaceAll('-','').slice(0,10).toUpperCase();
  await call('POST','/operations/coupons',{code:couponCode,percentBps:1000,maxUses:1,publicBooking:true});
  const couponDate=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
  const couponAvailability=await call('GET','/public/booking/'+company.slug+'/availability?'+new URLSearchParams({serviceId:bookableService.id,date:couponDate}));
  const couponPro=couponAvailability.professionals.find(item=>item.slots.length);
  if(!couponPro)throw Error('LIFECYCLE_COUPON_SLOT_REQUIRED');
  const checkout=new URL('/agendar/'+company.slug,identity.web);
  checkout.search=new URLSearchParams({serviceId:bookableService.id,professionalId:couponPro.id,startsAt:couponPro.slots[0]}).toString();
  await page.goto(checkout.toString());
  await page.getByRole('button',{name:'Solicitar agendamento',exact:true}).click();
  await page.getByLabel('Cupom de desconto',{exact:true}).fill(couponCode);
  const quoteResponse=expectResponse(page,r=>r.url().endsWith('/coupon-quote')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Calcular desconto',exact:true}).click();
  const quote=await quoteResponse;
  if(quote.status()!==201)throw Error('LIFECYCLE_COUPON_QUOTE_FORM_FAILED_'+quote.status());
  const quoted=await quote.json();
  await expect(page.getByText(/^Desconto do cupom:/)).toBeVisible();
  await page.getByLabel('Nome completo',{exact:true}).fill('Cliente fictício cupom QA');
  const couponCustomerEmail='qa-coupon+'+randomUUID()+'@qa.invalid';
  await page.getByLabel('E-mail',{exact:true}).fill(couponCustomerEmail);
  await page.getByLabel('WhatsApp',{exact:true}).fill('+55119'+String(randomInt(10000000,99999999)));
  await page.locator('input[name=terms]').check();
  const submittedCoupon=expectResponse(page,r=>r.url().endsWith('/requests')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Enviar solicitação',exact:true}).click();
  const requestWithCoupon=await submittedCoupon;
  if(requestWithCoupon.status()!==201)throw Error('LIFECYCLE_COUPON_BOOKING_FORM_FAILED_'+requestWithCoupon.status());
  const discountedBooking=await requestWithCoupon.json();
  await expect(page.getByRole('heading',{name:'Solicitação enviada com sucesso!',exact:true})).toBeVisible();
  await expect(page.getByText(/^Desconto aplicado:/)).toBeVisible();
  await call('POST','/booking/requests/'+discountedBooking.id+'/accept',{});
  const discountedSale=await call('POST','/operations/sales',{bookingRequestId:discountedBooking.id,idempotencyKey:randomUUID()});
  if(discountedSale.totalCents!==quoted.totalCents||discountedBooking.couponDiscountCents!==quoted.discountCents)throw Error('LIFECYCLE_COUPON_PRICE_NOT_PRESERVED');
  results.push({case:'PUBLIC_COUPON_QUOTE_REQUEST_AND_POS_KEEP_THE_SAME_PRICE',status:'PASS'});
  const couponCustomer=(await call('POST','/booking/customers/directory',{search:couponCustomerEmail})).customers[0];
  if(couponCustomer?.email!==couponCustomerEmail)throw Error('LIFECYCLE_MERGE_SECONDARY_REQUIRED');
  await call('POST','/booking/customers/'+couponCustomer.id+'/invitation',{});
  await page.goto(identity.web+'/conta/clientes');
  await page.getByRole('button',{name:'Buscar possíveis duplicados de '+updatedName,exact:true}).click();
  await page.getByLabel('Nome, e-mail ou telefone',{exact:true}).fill('Cliente fictício cupom QA');
  await page.getByRole('button',{name:'Buscar clientes',exact:true}).click();
  await page.getByRole('button',{name:'Usar Cliente fictício cupom QA como secundário',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Prévia da mesclagem',exact:true})).toBeVisible();
  await expect(page.getByText('O convite de acesso pendente do cadastro secundário será revogado.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Confirmar mesclagem',exact:true}).click();
  await expect(page.getByText('Cadastros reunidos no CRM.',{exact:true})).toBeVisible();
  await page.getByText('Cadastros reunidos (1)',{exact:true}).click();
  const secondaryContact=page.getByRole('listitem').filter({hasText:'Cliente fictício cupom QA'});
  await expect(secondaryContact).toBeVisible();
  await secondaryContact.getByRole('button',{name:'Editar cadastro de Cliente fictício cupom QA',exact:true}).click();
  await secondaryContact.getByLabel('Nome do cliente',{exact:true}).fill('Contato secundário fictício atualizado QA');
  await secondaryContact.getByRole('button',{name:'Salvar cadastro',exact:true}).click();
  await expect(page.getByRole('listitem').filter({hasText:'Contato secundário fictício atualizado QA'})).toBeVisible();
  results.push({case:'CRM_DUPLICATE_PREVIEW_CONFIRMATION_AND_CANONICAL_SEARCH',status:'PASS'});
  await call('POST','/booking/customers/'+couponCustomer.id+'/invitation',{},'main',409);
  results.push({case:'CRM_MERGE_DISCLOSES_AND_DISALLOWS_SECONDARY_INVITATIONS',status:'PASS'});
  await page.goto(identity.web+'/conta/configuracoes/agenda');
  await page.getByText('Agenda · Confirmações e comparecimento',{exact:true}).click();
  await page.getByLabel('Cliente do histórico',{exact:true}).selectOption(customer.id);
  const originBooking=page.locator('article').filter({has:page.getByRole('heading',{
   name:'Agendamento '+discountedBooking.id.slice(0,8).toUpperCase(),exact:true,
  })});
  await expect(originBooking.getByText('Cadastro de origem · Contato secundário fictício atualizado QA',{exact:true})).toBeVisible();
  results.push({case:'CRM_MERGED_BOOKING_HISTORY_DISPLAYS_ORIGINAL_PROFILE',status:'PASS'});



  const rewardSale=await call('POST','/operations/sales',{customerId:customer.id,idempotencyKey:randomUUID()});
  await call('POST','/operations/sales/'+rewardSale.id+'/lines',{serviceId:bookableService.id,professionalId:bookablePro.id});
  const rewardBoard=await call('GET','/operations/board');
  if(!rewardBoard.cash)await call('POST','/operations/cash/open',{openingCents:0});
  const fundedSale=rewardBoard.sales.find(row=>row.id===rewardSale.id);
  const fundedLine=fundedSale?.lines[0];
  if(!fundedLine)throw Error('LIFECYCLE_LOYALTY_SERVICE_LINE_REQUIRED');
  await call('POST','/operations/lines/'+fundedLine.id+'/start',{});
  await call('POST','/operations/lines/'+fundedLine.id+'/complete',{});
  await call('POST','/operations/sales/'+rewardSale.id+'/payments',{
   idempotencyKey:randomUUID(),amountCents:fundedSale.totalCents,method:'CASH',confirmed:true,
   reference:'Recebimento fictício para fidelidade QA',
  });
  await call('POST','/operations/sales/'+rewardSale.id+'/finalize',{});
  await page.goto(identity.web+'/painel/proprietario');
  const rewardName='Recompensa fictícia QA '+randomUUID().slice(0,6);
  await page.getByText('Gerenciar recompensas',{exact:true}).click();
  await page.getByLabel('Nome da recompensa',{exact:true}).fill(rewardName);
  await page.getByLabel('Descrição da recompensa',{exact:true}).fill('Retirada fictícia no balcão');
  await page.getByLabel('Pontos exigidos',{exact:true}).fill('1');
  await page.getByLabel('Limite de resgates',{exact:true}).fill('1');
  const rewardCreated=expectResponse(page,r=>r.url().endsWith('/loyalty/rewards')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Cadastrar recompensa',exact:true}).click();
  if((await rewardCreated).status()!==201)throw Error('LIFECYCLE_LOYALTY_REWARD_FORM_FAILED');
  const clientState=qaBrowserState(root,'A_CLIENT');
  if(!clientState)throw Error('LIFECYCLE_CLIENT_WEB_SESSION_REQUIRED');
  const clientContext=await browser.newContext({storageState:clientState,ignoreHTTPSErrors:true,viewport:{width:390,height:844}});
  try {
   await clientContext.tracing.start({screenshots:true,snapshots:true,sources:true});
   await clientContext.route('**/*',r=>[identity.web,identity.api].includes(new URL(r.request().url()).origin)?r.continue():r.abort());
   const clientPage=await clientContext.newPage();
   await clientPage.addLocatorHandler(clientPage.locator('.k-push-prompt'),()=>clientPage.locator('.k-push-prompt').getByRole('button',{name:'Agora não',exact:true}).click());
   await clientPage.goto(identity.web+'/painel/cliente');
   const deniedMerge=await clientContext.request.post(identity.api+'/booking/customers/merge/preview',{
    headers:{Origin:identity.web,'X-Kalend-Unit':'main'},data:{primaryId:customer.id,secondaryId:randomUUID()},
   });
   if(deniedMerge.status()!==403)throw Error('LIFECYCLE_CLIENT_CRM_MERGE_ROLE_REQUIRED');
   results.push({case:'CRM_MERGE_PREVIEW_DENIES_CUSTOMER_ROLE',status:'PASS'});
   const wallet=await clientContext.request.get(identity.api+'/operations/loyalty/card',{headers:{'X-Kalend-Unit':'main'}});
   const earned=wallet.ok()?(await wallet.json()).points:null;
   if(!Number.isSafeInteger(earned)||earned<1)throw Error('LIFECYCLE_CLIENT_MUST_EARN_REAL_LOYALTY_POINTS');
   const redeemButton=clientPage.getByRole('button',{name:'Resgatar '+rewardName,exact:true});
   await expect(redeemButton).toBeEnabled();
   const [redeem]=await Promise.all([
    expectResponse(clientPage,r=>r.url().endsWith('/loyalty/rewards/redeem')&&r.request().method()==='POST'),
    redeemButton.click(),
   ]);
   if(redeem.status()!==201)throw Error('LIFECYCLE_LOYALTY_REDEMPTION_FAILED');
   const pickup=await clientPage.getByLabel('Código de retirada',{exact:true}).inputValue();
   await page.getByText('Entregar recompensa',{exact:true}).click();
   const deliveryForm=page.locator('form').filter({has:page.getByRole('button',{name:'Registrar entrega',exact:true})});
   await deliveryForm.getByLabel('Código de retirada',{exact:true}).fill(pickup);
   await deliveryForm.getByRole('checkbox').check();
   const [delivered]=await Promise.all([
    expectResponse(page,r=>r.url().endsWith('/loyalty/rewards/fulfill')&&r.request().method()==='POST'),
    deliveryForm.getByRole('button',{name:'Registrar entrega',exact:true}).click(),
   ]);
   if(delivered.status()!==201)throw Error('LIFECYCLE_LOYALTY_DELIVERY_FAILED');
   await clientPage.reload();
   await expect(clientPage.getByRole('region',{name:'Meus resgates',exact:true}).getByText('Entregue',{exact:true})).toBeVisible();
   await expect(clientPage.getByRole('button',{name:'Resgates esgotados',exact:true})).toBeDisabled();
   results.push({case:'LOYALTY_CATALOG_CLIENT_REDEMPTION_AND_STAFF_DELIVERY_FORM',status:'PASS'});
  } finally {
   await clientContext.tracing.stop({path:root+'/artifacts/unit-lifecycle-client.trace.private.zip'}).catch(()=>{});
   await clientContext.close();
  }
  await page.goto(identity.web+'/painel/proprietario');

  const product=await call('POST','/operations/products',{name:'Material entre filiais fictício QA',priceCents:100});
  await call('POST','/operations/inventory/products/'+product.id,{stockManaged:true,minimumMilli:0,costCents:37,priceCents:100,unit:'ML',reason:'Controle físico fictício QA'});
  await call('POST','/operations/inventory/movements',{productId:product.id,type:'ENTRY',quantityMilli:3000,unitCostCents:37,reason:'Entrada física fictícia QA',idempotencyKey:randomUUID()});
  await page.reload();await page.getByText('Estoque e materiais',{exact:true}).first().click();await page.getByText('Transferências entre unidades',{exact:true}).click();
  const transferForm=page.locator('form').filter({has:page.getByRole('button',{name:'Registrar transferência',exact:true})});
  await transferForm.getByLabel('Produto',{exact:true}).selectOption(product.id);await transferForm.getByLabel('Destino',{exact:true}).selectOption(active.id);
  await transferForm.getByLabel('Quantidade',{exact:true}).fill('1.001');await transferForm.getByLabel('Motivo',{exact:true}).fill('Conferência entre unidades fictícias QA');await transferForm.getByRole('checkbox').check();
  const transferred=expectResponse(page,r=>r.url()===identity.api+'/operations/inventory/transfers'&&r.request().method()==='POST');await transferForm.getByRole('button',{name:'Registrar transferência',exact:true}).click();if((await transferred).status()!==201)throw Error('LIFECYCLE_REAL_TRANSFER_FORM_FAILED');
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
  const foreignMerge=await foreignContext.request.post(identity.api+'/booking/customers/merge/preview',{
   headers:{'X-Kalend-Unit':'main'},data:{primaryId:customer.id,secondaryId:randomUUID()},
  });
  if(foreignMerge.status()!==404)throw Error('LIFECYCLE_CROSS_COMPANY_CRM_MERGE_ALLOWED');
  results.push({case:'CRM_MERGE_PREVIEW_DENIES_FOREIGN_COMPANY_PROFILE',status:'PASS'});
  results.push({case:'TENANT_B_REAL_WEB_SESSION_REFUSES_FOREIGN_UNIT_STATE_TRANSFER_AND_STOCK',status:'PASS'});
  writeFileSync(root+'/unit-lifecycle-fixture.private.json',JSON.stringify({companyId:before.selectedCompanyId,unitId:active.id,mainId:main.id,productId:product.id,activatedAt:active.activatedAt}),{mode:0o600});
  if(failures.length)throw Error('LIFECYCLE_PAGE_ERRORS');
 }catch(error){results.push({case:'UNIT_LIFECYCLE_SMOKE',status:'FAIL',code:error.message});throw error;}
 finally{if(foreignContext){await foreignContext.tracing.stop({path:root+'/artifacts/unit-lifecycle-foreign.trace.private.zip'}).catch(()=>{});await foreignContext.close();}await context.tracing.stop({path:root+'/artifacts/unit-lifecycle.trace.private.zip'}).catch(()=>{});await context.close();await browser.close();writeFileSync(root+'/unit-lifecycle-smoke.json',JSON.stringify({environment:'EXCLUSIVE_LOCAL_QA',officialHomologation:false,results,failures},null,2));}
 return results;
}
