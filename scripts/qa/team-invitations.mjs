import {qaBrowserState} from './browser-auth.mjs';
import {readFileSync,readdirSync,writeFileSync,openSync,closeSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {isolatedQa} from '../../dist/common/qa-isolation.js';
const {chromium,expect}=createRequire(new URL('../../../kalend-web/package.json',import.meta.url))('@playwright/test');
export async function runTeamInvitationsSmoke(root){
 const state=qaBrowserState(root,'A_OWNER'),runtime=JSON.parse(readFileSync(root+'/runtime.private.json')),identity=JSON.parse(readFileSync(root+'/identities.private.json'));
 if(!state||!isolatedQa(runtime)||[identity.web,identity.api].some(v=>new URL(v).hostname!=='localhost'))throw Error('LOCAL_ISOLATED_QA_REQUIRED');
 const browser=await chromium.launch({headless:true,executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--ignore-certificate-errors']}),contexts=[],results=[],failures=[];
 async function context(storageState){const c=await browser.newContext({...(storageState?{storageState}:{}),ignoreHTTPSErrors:true,viewport:{width:390,height:844},extraHTTPHeaders:{Origin:identity.web}});contexts.push(c);await c.tracing.start({snapshots:true,screenshots:true,sources:true});await c.route('**/*',r=>[identity.web,identity.api].includes(new URL(r.request().url()).origin)?r.continue():r.abort());const page=await c.newPage();page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(20000);page.on('pageerror',()=>failures.push('TEAM_INVITATION_PAGE_ERROR'));await page.addLocatorHandler(page.locator('.k-push-prompt'),()=>page.locator('.k-push-prompt').getByRole('button',{name:'Agora não',exact:true}).click());return{c,page};}
 function dispatch(){const fd=openSync(root+'/logs/invitation-dispatch.log','a',0o600);try{const r=spawnSync(process.execPath,[fileURLToPath(new URL('./dispatch-invitations.mjs',import.meta.url))],{cwd:fileURLToPath(new URL('../../',import.meta.url)),env:{...runtime,PATH:process.env.PATH},stdio:['ignore',fd,fd],timeout:60000});if(r.status!==0)throw Error('QA_INVITATION_DISPATCH_FAILED');}finally{closeSync(fd);}}
 function link(address){const matches=readdirSync(root+'/smtp').filter(n=>n.endsWith('.eml')).map(n=>readFileSync(root+'/smtp/'+n,'utf8').replace(/=\r?\n/g,'').replace(/=([A-F0-9]{2})/g,(_,c)=>String.fromCharCode(parseInt(c,16)))).filter(text=>text.includes(address)&&text.includes('/convite-equipe#token='));if(matches.length!==1)throw Error('QA_INVITATION_SMTP_CAPTURE_COUNT');const value=matches[0].match(/https:\/\/localhost:\d+\/convite-equipe#token=[A-Za-z0-9_-]{43}/)?.[0];if(!value?.startsWith(identity.web+'/'))throw Error('QA_INVITATION_LINK_MISSING');return value;}
 try{
  const owner=await context(state);await owner.page.goto(identity.web+'/conta/configuracoes/equipe');await expect(owner.page.getByRole('heading',{name:'Permissões da equipe',exact:true})).toBeVisible();
  const me=await owner.c.request.get(identity.api+'/auth/me');if(!me.ok()||(await me.json()).user.id!==identity.accounts.find(a=>a.label==='A_OWNER').userId)throw Error('OWNER_WEB_AUTH_REQUIRED');
  const box=owner.page.getByRole('region',{name:'Convites de equipe'});
  async function create(address,role){await box.getByLabel('E-mail do convidado',{exact:true}).fill(address);await box.getByLabel('Função do convidado',{exact:true}).selectOption(role);const [r]=await Promise.all([owner.page.waitForResponse(r=>r.url()===identity.api+'/team/invitations'&&r.request().method()==='POST'),box.getByRole('button',{name:'Registrar convite',exact:true}).click()]);if(r.status()!==201)throw Error('INVITATION_FORM_CREATE_FAILED');await expect(box.getByLabel('E-mail do convidado',{exact:true})).toHaveValue('');return r.request().postDataJSON().id;}
  const newId=await create(identity.invitedNewEmail,'PROFESSIONAL');dispatch();
  const newLink=link(identity.invitedNewEmail),guest=await context();await guest.page.goto(newLink);await guest.page.getByRole('button',{name:'Conferir convite',exact:true}).click();await expect(guest.page.getByRole('heading',{level:2})).toBeVisible();if(new URL(guest.page.url()).hash)throw Error('INVITATION_CAPABILITY_LEFT_IN_URL');
  await guest.page.getByLabel('Como deseja entrar?',{exact:true}).selectOption('NEW');
  const password='Qa!2026'+randomBytes(18).toString('hex');
  await guest.page.getByLabel('Seu nome',{exact:true}).fill('Pessoa fictícia convidada QA');await guest.page.getByLabel('Criar senha',{exact:true}).fill(password);await guest.page.getByLabel('Confirmar senha',{exact:true}).fill(password);await guest.page.getByRole('button',{name:'Aceitar convite',exact:true}).click();await expect(guest.page.getByRole('status')).toContainText('Convite aceito');
  await guest.page.getByRole('link',{name:'Ir para o login',exact:true}).click();await guest.page.getByLabel('E-mail',{exact:true}).fill(identity.invitedNewEmail);await guest.page.getByLabel('Senha',{exact:true}).fill(password);await Promise.all([guest.page.waitForURL('**/painel/profissional'),guest.page.getByRole('button',{name:'Entrar',exact:true}).click()]);await guest.page.getByRole('heading',{level:1}).first().waitFor();
  const profile=await (await guest.c.request.get(identity.api+'/auth/me')).json();if(profile.memberships.find(m=>m.company.id===profile.selectedCompanyId)?.role!=='PROFESSIONAL')throw Error('INVITED_PROFILE_ROLE_MISMATCH');
  const row=(await (await owner.c.request.get(identity.api+'/team/invitations')).json()).invitations.find(i=>i.id===newId);if(!row?.acceptedAt||row.deliveryStatus!=='ACCEPTED'||JSON.stringify(row).includes('#token='))throw Error('INVITATION_STATE_NOT_PERSISTED');
  results.push({case:'REAL_OWNER_INVITE_SMTP_CAPTURE_NEW_ACCOUNT_AND_PROFESSIONAL_WEB_LOGIN',status:'PASS'});
  const existing=identity.accounts.find(a=>a.label==='B_ACCOUNTANT'),existingId=await create(existing.email,'RECEPTIONIST');dispatch();const existingLink=link(existing.email),existingGuest=await context();await existingGuest.page.goto(existingLink);await existingGuest.page.getByRole('button',{name:'Conferir convite',exact:true}).click();await expect(existingGuest.page.getByLabel('Senha da conta destinatária',{exact:true})).toBeVisible();await existingGuest.page.getByLabel('Senha da conta destinatária',{exact:true}).fill(existing.password);await existingGuest.page.getByRole('button',{name:'Aceitar convite',exact:true}).click();await expect(existingGuest.page.getByRole('status')).toContainText('Convite aceito');
  await existingGuest.page.getByRole('link',{name:'Ir para o login',exact:true}).click();await existingGuest.page.getByLabel('E-mail',{exact:true}).fill(existing.email);await existingGuest.page.getByLabel('Senha',{exact:true}).fill(existing.password);await existingGuest.page.getByRole('button',{name:'Entrar',exact:true}).click();await expect(existingGuest.page.getByRole('heading',{name:'Selecionar empresa',exact:true})).toBeVisible({timeout:20000});
  const companies=identity.companies,aId=companies[0].id,bId=companies[1].id;
  await existingGuest.page.getByLabel('Empresa',{exact:true}).selectOption(aId);await existingGuest.page.getByRole('button',{name:'Continuar',exact:true}).click();await existingGuest.page.waitForURL('**/painel/recepcionista');await existingGuest.page.getByRole('heading',{level:1}).first().waitFor();
  const joined=await (await existingGuest.c.request.get(identity.api+'/auth/me')).json();if(joined.selectedCompanyId!==aId||joined.memberships.find(m=>m.company.id===bId)?.role!=='ACCOUNTANT')throw Error('MULTI_COMPANY_INVITATION_SCOPE_FAILED');
  if((await existingGuest.c.request.get(identity.api+'/team/invitations')).status()!==403)throw Error('INVITED_ROLE_ESCALATION');
  const replay=await existingGuest.c.request.post(identity.api+'/team-invitations/accept',{data:{token:new URL(existingLink).hash.slice(7),mode:'EXISTING',password:existing.password}});if(replay.status()!==400)throw Error('INVITATION_REPLAY_ACCEPTED');
  results.push({case:'EXISTING_PASSWORD_PRESERVED_TWO_COMPANY_ROLE_SELECTION_AND_REPLAY_DENIED',status:'PASS'});
  const duplicate=await owner.c.request.post(identity.api+'/team/invitations',{data:{id:randomUUID(),email:identity.accounts.find(a=>a.label==='A_CLIENT').email,role:'RECEPTIONIST',restrictedCapabilities:[]}});
  if(duplicate.status()!==409)throw Error('EXISTING_MEMBERSHIP_OVERWRITTEN');
  const revokeEmail=identity.accounts.find(a=>a.label==='B_CLIENT').email,revokedId=await create(revokeEmail,'RECEPTIONIST');
  await box.getByRole('button',{name:'Revogar convite de '+revokeEmail,exact:true}).click();
  await expect(box.getByRole('status').filter({hasText:'Convite revogado.'})).toBeVisible();
  const revoked=(await (await owner.c.request.get(identity.api+'/team/invitations')).json()).invitations.find(i=>i.id===revokedId);
  if(!revoked?.revokedAt)throw Error('INVITATION_REVOCATION_NOT_PERSISTED');
  await owner.page.reload();await expect(box.getByRole('heading',{name:existing.email,exact:true})).toBeVisible();
  for(const width of [320,360,375,390,430,768,1024,1366]){await owner.page.setViewportSize({width,height:900});if(await owner.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error('INVITATION_LAYOUT_OVERFLOW_'+width);}
  await owner.page.screenshot({path:root+'/artifacts/team-invitations.png',fullPage:true});
  if((await owner.c.request.post(identity.api+'/team/invitations/'+existingId+'/revoke',{data:{}})).status()!==409)throw Error('ACCEPTED_INVITATION_REVOCABLE');
  results.push({case:'EXISTING_MEMBERSHIP_PROTECTED_ACCEPTED_LINK_STATE_AND_EIGHT_WIDTHS',status:'PASS'});
  if(failures.length)throw Error('INVITATION_PAGE_ERRORS');
 }catch(error){for(let i=0;i<contexts.length;i++)for(const p of contexts[i].pages()){
 const diagnostic=await p.evaluate(async()=>({path:location.pathname,headings:[...document.querySelectorAll('h1,h2,h3')].map(n=>n.textContent),alerts:[...document.querySelectorAll('[role=alert]')].map(n=>n.textContent),locks:navigator.locks?await navigator.locks.query():null,readyState:document.readyState,fibers:(()=>{const node=document.querySelector('main');let f=node?.[Object.keys(node).find(k=>k.startsWith('__reactFiber$'))];const out=[];for(let i=0;f&&i<25;i++,f=f.return){const states=[];let h=f.memoizedState;for(let n=0;h&&n<15;n++,h=h.next){const v=h.memoizedState;states.push(v&&Array.isArray(v.memberships)?{profileMemberships:v.memberships.length}:v===null?'null':typeof v==='boolean'?v:typeof v);}out.push({type:typeof f.type==='function'?f.type.name:typeof f.type==='string'?f.type:typeof f.type,states});}return out;})()})).catch(()=>null);
 if(diagnostic)writeFileSync(root+'/team-invitations-diagnostic-'+i+'.json',JSON.stringify(diagnostic,null,2));
 await p.screenshot({path:root+'/artifacts/team-invitations-failure-'+i+'.png',fullPage:true}).catch(()=>{});
 }results.push({case:'TEAM_INVITATIONS_SMOKE',status:'FAIL',code:error.message});throw error;}
 finally{for(let i=0;i<contexts.length;i++){await contexts[i].tracing.stop({path:root+'/artifacts/team-invitations-'+i+'.trace.private.zip'}).catch(()=>{});await contexts[i].close();}await browser.close();writeFileSync(root+'/team-invitations-smoke.json',JSON.stringify({environment:'EXCLUSIVE_LOCAL_QA',officialHomologation:false,results,failures},null,2));}
 return results;
}
