import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {qaBrowserState,saveQaBrowserState} from './browser-auth.mjs';
import {isolatedQa} from '../../dist/common/qa-isolation.js';
const {chromium,expect}=createRequire(new URL('../../../kalend-web/package.json',import.meta.url))('@playwright/test');
export async function runAssistantSmoke(root){
 qaBrowserState(root,'A_OWNER');
 const runtime=JSON.parse(readFileSync(root+'/runtime.private.json')),identity=JSON.parse(readFileSync(root+'/identities.private.json'));
 if(!isolatedQa(runtime)||[identity.web,identity.api].some(v=>new URL(v).hostname!=='localhost'))throw Error('LOCAL_ISOLATED_QA_REQUIRED');
 const browser=await chromium.launch({headless:true,executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--ignore-certificate-errors']}),contexts=[],results=[],failures=[];
 async function login(label){
  const state=qaBrowserState(root,label),account=identity.accounts.find(a=>a.label===label),c=await browser.newContext({...(state?{storageState:state}:{}),ignoreHTTPSErrors:true,viewport:{width:390,height:844},extraHTTPHeaders:{Origin:identity.web}});contexts.push(c);
  await c.tracing.start({screenshots:true,snapshots:true,sources:true});await c.route('**/*',r=>[identity.web,identity.api].includes(new URL(r.request().url()).origin)?r.continue():r.abort());
  const page=await c.newPage();page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(20000);page.on('pageerror',()=>failures.push('ASSISTANT_PAGE_ERROR'));
  await page.addLocatorHandler(page.locator('.k-push-prompt'),()=>page.locator('.k-push-prompt').getByRole('button',{name:'Agora não',exact:true}).click());
  const path=account.role==='OWNER'?'/painel/proprietario':'/painel/profissional';
  if(state)await page.goto(identity.web+path);else{
   await page.goto(identity.web);await page.getByLabel('E-mail',{exact:true}).fill(account.email);await page.getByLabel('Senha',{exact:true}).fill(account.password);
   await Promise.all([page.waitForURL(identity.web+path),page.getByRole('button',{name:'Entrar',exact:true}).click()]);
  }
  await page.getByRole('heading',{level:1}).first().waitFor();const me=await c.request.get(identity.api+'/auth/me');
  if(new URL(page.url()).pathname!==path||!me.ok()||(await me.json()).user.id!==account.userId)throw Error('ASSISTANT_REAL_WEB_AUTH_REQUIRED');
  await saveQaBrowserState(c,root,label);return {c,page};
 }
 try{
  const owner=await login('A_OWNER');await owner.page.goto(identity.web+'/conta/configuracoes/inteligencia-artificial');
  await expect(owner.page.getByRole('heading',{name:'Atendimento automático',exact:true})).toBeVisible();
  await expect(owner.page.getByRole('checkbox',{name:'Ativar assistente quando o provedor estiver disponível',exact:true})).toBeDisabled();
  await expect(owner.page.getByText(/Integração remota pendente: nenhum provedor de IA está configurado/)).toBeVisible();
  await owner.page.getByLabel('Nome do assistente',{exact:true}).fill('Assistente fictício QA por unidade');
  const [saved]=await Promise.all([owner.page.waitForResponse(r=>r.url()===identity.api+'/assistant/settings'&&r.request().method()==='POST'),owner.page.getByRole('button',{name:'Salvar configuração de IA',exact:true}).click()]);
  if(saved.status()!==201)throw Error('ASSISTANT_CONFIG_UI_FAILED');
  const settings=await(await owner.c.request.get(identity.api+'/assistant/settings')).json();
  if(settings.settings.name!=='Assistente fictício QA por unidade'||settings.provider.configured||settings.remoteHomologated||settings.settings.enabled)throw Error('ASSISTANT_REMOTE_STATUS_MISREPRESENTED');
  const enabled=await owner.c.request.post(identity.api+'/assistant/settings',{data:{...saved.request().postDataJSON(),enabled:true}});
  if(enabled.status()!==503)throw Error('UNCONFIGURED_ASSISTANT_ENABLED');
  results.push({case:'REAL_SETTINGS_FORM_PRESERVES_DISABLED_UNCONFIGURED_REMOTE_PROVIDER',status:'PASS'});
  await owner.page.getByRole('button',{name:'Editar treinamento',exact:true}).click();
  await owner.page.getByLabel('Nome da secretária',{exact:true}).fill('Clara QA');
  await owner.page.getByRole('button',{name:'Salvar treinamento',exact:true}).click();
  await expect(owner.page.getByText('Treinamento salvo.',{exact:true})).toBeVisible();
  const trained=await(await owner.c.request.get(identity.api+'/assistant/training')).json();
  if(!trained.customized||trained.preferences.name!=='Clara QA')throw Error('ASSISTANT_TRAINING_NOT_SAVED');
  await owner.page.getByRole('button',{name:'Editar treinamento',exact:true}).click();
  await owner.page.getByRole('button',{name:'Restaurar padrão',exact:true}).click();
  await expect(owner.page.getByText('Treinamento padrão restaurado.',{exact:true})).toBeVisible();
  const restored=await(await owner.c.request.get(identity.api+'/assistant/training')).json();
  if(restored.customized)throw Error('ASSISTANT_TRAINING_NOT_RESTORED');
  results.push({case:'REAL_TRAINING_EDITOR_AND_RESTORE',status:'PASS'});
  const [probed]=await Promise.all([owner.page.waitForResponse(r=>r.url()===identity.api+'/assistant/tools'&&r.request().method()==='POST'),owner.page.getByRole('button',{name:'Verificar catálogo real pela ferramenta',exact:true}).click()]);
  if(probed.status()!==201)throw Error('ASSISTANT_CATALOG_UI_FAILED');
  const tool=await probed.json(),me=await(await owner.c.request.get(identity.api+'/auth/me')).json(),company=me.memberships.find(m=>m.company.id===me.selectedCompanyId).company;
  const canonical=await(await owner.c.request.get(identity.api+'/public/booking/'+encodeURIComponent(company.slug)+'/catalog')).json();
  if(!tool.services.length||JSON.stringify(tool.services.map(s=>[s.id,s.priceCents]))!==JSON.stringify(canonical.services.map(s=>[s.id,s.priceCents])))throw Error('ASSISTANT_FACTS_NOT_CANONICAL');
  await expect(owner.page.getByText('Verificação local de ferramenta',{exact:false}).filter({hasText:'catalog'})).toBeVisible();
  const dash=await(await owner.c.request.get(identity.api+'/assistant/dashboard')).json();
  if(dash.conversationsStarted!==null||dash.bookingsConfirmed!==null||dash.usage.some(u=>u.provider!=='TOOL_PROBE'||'estimatedCostCents' in u._sum))throw Error('ASSISTANT_PROBE_CLAIMED_EXTERNAL_CONVERSATION_OR_COST');
  for(const width of [320,360,375,390,430,768,1024,1366]){await owner.page.setViewportSize({width,height:900});if(await owner.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error('ASSISTANT_OVERFLOW_'+width);}
  await owner.page.screenshot({path:root+'/artifacts/assistant-settings.png',fullPage:true});
  results.push({case:'REAL_CATALOG_PROBE_CANONICAL_PRICES_NULL_EXTERNAL_METRICS_AND_EIGHT_WIDTHS',status:'PASS'});
  const other=await login('B_OWNER'),otherTools=await other.c.request.post(identity.api+'/assistant/tools',{data:{tool:'catalog',arguments:{}}});
  if(otherTools.status()!==201)throw Error('ASSISTANT_OTHER_COMPANY_TOOLS_FAILED');
  const otherCatalog=await otherTools.json();if(otherCatalog.services.some(s=>tool.services.some(a=>a.id===s.id)))throw Error('ASSISTANT_CROSS_TENANT_CATALOG');
  if((await other.c.request.post(identity.api+'/assistant/tools',{data:{tool:'catalog',arguments:{companyId:company.id}}})).status()!==400)throw Error('ASSISTANT_COMPANY_ARGUMENT_ACCEPTED');
  const professional=await login('A_PROFESSIONAL');
  if((await professional.c.request.get(identity.api+'/assistant/dashboard')).status()!==403||(await professional.c.request.post(identity.api+'/assistant/tools',{data:{tool:'catalog',arguments:{}}})).status()!==403)throw Error('ASSISTANT_ROLE_ESCALATION');
  results.push({case:'REAL_WEB_IDENTITIES_TENANT_ARGUMENT_REJECTION_AND_STAFF_ROLE_DENIAL',status:'PASS'});
  if(failures.length)throw Error('ASSISTANT_BROWSER_ERRORS');
 }catch(error){for(let i=0;i<contexts.length;i++)for(const page of contexts[i].pages())await page.screenshot({path:root+'/artifacts/assistant-failure-'+i+'.png',fullPage:true}).catch(()=>{});results.push({case:'ASSISTANT_SMOKE',status:'FAIL',code:error.message});throw error;}
 finally{for(let i=0;i<contexts.length;i++){await contexts[i].tracing.stop({path:root+'/artifacts/assistant-'+i+'.trace.private.zip'}).catch(()=>{});await contexts[i].close();}await browser.close();writeFileSync(root+'/assistant-smoke.json',JSON.stringify({environment:'EXCLUSIVE_LOCAL_QA',officialHomologation:false,remoteProviderConfigured:false,externalAiHomologated:false,results,failures},null,2));}
 return results;
}
