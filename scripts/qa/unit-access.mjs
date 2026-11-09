import {qaBrowserState} from './browser-auth.mjs';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {isolatedQa} from '../../dist/common/qa-isolation.js';
const {chromium,expect}=createRequire(new URL('../../../kalend-web/package.json',import.meta.url))('@playwright/test');
export async function runUnitAccessSmoke(root){
 const runtime=JSON.parse(readFileSync(root+'/runtime.private.json')),identity=JSON.parse(readFileSync(root+'/identities.private.json'));
 if(!isolatedQa(runtime)||[identity.web,identity.api].some(v=>new URL(v).hostname!=='localhost'))throw Error('LOCAL_ISOLATED_QA_REQUIRED');
 const browser=await chromium.launch({headless:true,executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--ignore-certificate-errors']}),contexts=[],failures=[];
 async function context(label){const state=qaBrowserState(root,label);if(!state)throw Error('UNIT_ACCESS_WEB_LOGIN_REQUIRED');const c=await browser.newContext({storageState:state,ignoreHTTPSErrors:true,viewport:{width:390,height:844},extraHTTPHeaders:{Origin:identity.web}});contexts.push(c);await c.tracing.start({screenshots:true,snapshots:true,sources:true});await c.route('**/*',r=>[identity.web,identity.api].includes(new URL(r.request().url()).origin)?r.continue():r.abort());return c;}
 try{
  const owner=await context('A_OWNER'),page=await owner.newPage();page.setDefaultTimeout(20000);page.on('pageerror',()=>failures.push('UNIT_ACCESS_PAGE_ERROR'));
  await page.addLocatorHandler(page.locator('.k-push-prompt'),()=>page.locator('.k-push-prompt').getByRole('button',{name:'Agora não',exact:true}).click());
  await page.goto(identity.web+'/painel/proprietario');
  const selector=page.getByRole('region',{name:'Unidade de trabalho',exact:true});await selector.locator('summary').click();await expect(selector.getByLabel('Unidade autorizada',{exact:true})).toBeVisible();await expect(selector.getByRole('option',{name:'Principal',exact:true})).toHaveCount(1);await expect(selector.getByRole('button',{name:'Usar unidade',exact:true})).toBeDisabled();
  await page.goto(identity.web+'/conta/configuracoes/equipe');await expect(page.getByRole('heading',{name:'Permissões da equipe',exact:true})).toBeVisible();
  const staff=identity.accounts.find(a=>a.label==='A_RECEPTIONIST'),team=await(await owner.request.get(identity.api+'/team')).json(),member=team.members.find(m=>m.user.id===staff.userId);
  if(!member)throw Error('UNIT_ACCESS_QA_STAFF_REQUIRED');
  const area=page.getByRole('region',{name:'Unidades de '+member.user.name,exact:true});
  await area.getByRole('button',{name:'Gerenciar unidades de '+member.user.name,exact:true}).click();
  await area.getByLabel('Permissão de unidades de '+member.user.name,{exact:true}).selectOption('SELECTED');
  await area.getByLabel('Principal',{exact:true}).check();
  async function save(){const [response]=await Promise.all([page.waitForResponse(r=>r.url()===identity.api+'/units/access/'+member.id&&r.request().method()==='POST'),area.getByRole('button',{name:'Salvar unidades de '+member.user.name,exact:true}).click()]);if(response.status()!==201)throw Error('UNIT_ACCESS_SAVE_FAILED');await expect(area.getByRole('status')).toHaveText('Acesso às unidades salvo e registrado na auditoria.');}
  await save();const main=(await(await owner.request.get(identity.api+'/units')).json()).units.find(u=>u.isDefault);
  const current=await(await owner.request.get(identity.api+'/units/access/'+member.id)).json();if(current.mode!=='SELECTED'||current.unitIds.join()!==main.id)throw Error('UNIT_ACCESS_NOT_PERSISTED');
  const stale=await owner.request.post(identity.api+'/units/access/'+member.id,{data:{expected:{mode:'ALL',unitIds:[]},policy:{mode:'ALL',unitIds:[]},reason:'ACCESS_REVIEW'}});
  if(stale.status()!==409)throw Error('UNIT_ACCESS_STALE_OVERWRITE_ALLOWED');
  await area.getByLabel('Principal',{exact:true}).uncheck();await area.getByLabel('Confirmo que este vínculo ficará sem acesso operacional a unidades.',{exact:true}).check();await save();
  const staffContext=await context('A_RECEPTIONIST'),blocked=await staffContext.request.get(identity.api+'/operations/board');if(blocked.status()!==403||(await blocked.json()).code!=='UNIT_ACCESS_REQUIRED')throw Error('UNIT_ACCESS_REVOCATION_NOT_ENFORCED');
  const staffPage=await staffContext.newPage();staffPage.setDefaultTimeout(20000);await staffPage.goto(identity.web+'/painel/recepcionista');const staffSelector=staffPage.getByRole('region',{name:'Unidade de trabalho',exact:true});await staffSelector.locator('summary').click();await expect(staffSelector.getByText('Nenhuma unidade operacional autorizada.',{exact:false})).toBeVisible();
  const me=await staffContext.request.get(identity.api+'/auth/me');if(me.status()!==200||(await me.json()).user.id!==staff.userId)throw Error('UNIT_ACCESS_REVOKED_PERSONAL_IDENTITY');
  await area.getByLabel('Permissão de unidades de '+member.user.name,{exact:true}).selectOption('ALL');await save();
  if((await staffContext.request.get(identity.api+'/operations/board')).status()!==200)throw Error('UNIT_ACCESS_RESTORATION_NOT_ENFORCED');
  await staffSelector.getByRole('button',{name:'Atualizar unidades autorizadas',exact:true}).click();await expect(staffSelector.getByLabel('Unidade autorizada',{exact:true})).toHaveValue(main.id);
  for(const width of [320,360,375,390,430,768,1024,1366]){await page.setViewportSize({width,height:900});if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error('UNIT_ACCESS_LAYOUT_OVERFLOW_'+width);}
  await page.screenshot({path:root+'/artifacts/unit-access.png',fullPage:true});if(failures.length)throw Error('UNIT_ACCESS_PAGE_ERRORS');
  return {case:'REAL_TEAM_UNIT_POLICY_REVOKES_RESTORES_CURRENT_SESSION_WITH_OPTIMISTIC_CONFLICT_AND_EIGHT_WIDTHS',status:'PASS'};
 }finally{for(let i=0;i<contexts.length;i++){await contexts[i].tracing.stop({path:root+'/artifacts/unit-access-'+i+'.trace.private.zip'}).catch(()=>{});await contexts[i].close();}await browser.close();}
}
