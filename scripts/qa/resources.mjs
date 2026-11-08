import { readFileSync, writeFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID, randomInt } from 'node:crypto';
import { isolatedQa } from '../../dist/common/qa-isolation.js';
const { chromium, expect } = createRequire(
  new URL('../../../kalend-web/package.json', import.meta.url),
)('@playwright/test');
export async function runResourceSmoke(root) {
  if (
    !/^\/tmp\/kalend-qa-integrated-[A-Za-z0-9]+$/.test(root) ||
    realpathSync(root) !== root ||
    statSync(root).uid !== process.getuid()
  )
    throw Error('PRIVATE_QA_REQUIRED');
  const env = JSON.parse(readFileSync(root + '/runtime.private.json'));
  if (!isolatedQa(env)) throw Error('EPHEMERAL_QA_REQUIRED');
  const identity = JSON.parse(readFileSync(root + '/identities.private.json'));
  for (const origin of [identity.api, identity.web])
    if (new URL(origin).hostname !== 'localhost')
      throw Error('LOCAL_QA_REQUIRED');
  const browser = await chromium.launch({
      headless: true,
      executablePath: '/usr/bin/google-chrome',
      args: ['--no-sandbox','--ignore-certificate-errors'],
    }),
    contexts = [],
    results = [],
    failures = [];
  async function context() {
    const c = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 390, height: 844 },
      extraHTTPHeaders: { Origin: identity.web },
    });
    contexts.push(c);
    await c.tracing.start({
      snapshots: true,
      screenshots: true,
      sources: true,
    });
    await c.route('**/*', async (r) => {
      if (
        [identity.web, identity.api].includes(new URL(r.request().url()).origin)
      )
        await r.continue();
      else {
        failures.push('EXTERNAL_REQUEST_BLOCKED');
        await r.abort();
      }
    });
    const page = await c.newPage();
    page.on('pageerror', () => failures.push('RESOURCE_PAGE_ERROR'));
    await page.addLocatorHandler(page.locator('.k-push-prompt'), async () =>
      page
        .locator('.k-push-prompt')
        .getByRole('button', { name: 'Agora não', exact: true })
        .click(),
    );
    return { c, page };
  }
  async function login(label) {
    const t = await context(),
      a = identity.accounts.find((a) => a.label === label);
    await t.page.goto(identity.web);
    await t.page.getByLabel('E-mail', { exact: true }).fill(a.email);
    await t.page.getByLabel('Senha', { exact: true }).fill(a.password);
    await t.page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await t.page.waitForURL(
      '**/painel/' + (a.role === 'ACCOUNTANT' ? 'contador' : 'proprietario'),
    );
    const me = await t.c.request.get(identity.api + '/auth/me');
    if (!me.ok() || (await me.json()).user.id !== a.userId)
      throw Error('RESOURCE_WEB_AUTH_FAILED');
    return t;
  }
  async function call(c, method, path, data, status = 201) {
    const r = await c.request[method](identity.api + path, {
      ...(data === undefined ? {} : { data }),
    });
    if (r.status() !== status)
      throw Error('QA_RESOURCE_HTTP_' + method + '_' + path + '_' + r.status());
    return r.json();
  }
  try {
   const owner=await login('A_OWNER'),company=identity.companies.find(c=>c.id===identity.accounts.find(a=>a.label==='A_OWNER').companyId),catalog=await call(owner.c,'get',`/public/booking/${company.slug}/catalog`,undefined,200),pro=catalog.services[0].professionals[0],serviceName='Serviço recurso QA '+randomUUID().slice(0,6),service=await call(owner.c,'post','/booking/services',{name:serviceName,durationMinutes:30,priceCents:1000,public:true,professionalIds:[pro.id]});
   await owner.page.goto(identity.web+'/conta/configuracoes/recursos');await owner.page.getByText('Novo recurso',{exact:true}).click();const name='Sala QA '+randomUUID().slice(0,6);await owner.page.getByLabel('Nome do recurso',{exact:true}).fill(name);const created=owner.page.waitForResponse(r=>r.url().endsWith('/resources')&&r.request().method()==='POST');await owner.page.getByRole('button',{name:'Cadastrar recurso',exact:true}).click();const response=await created;if(response.status()!==201)throw Error('RESOURCE_CREATE_FORM_FAILED');const resource=await response.json();
   const group=owner.page.getByRole('group',{name:serviceName,exact:true});await group.getByRole('checkbox',{name,exact:true}).check();const assigned=owner.page.waitForResponse(r=>r.url().endsWith('/resources/services/'+service.id)&&r.request().method()==='POST');await group.locator('..').getByRole('button',{name:'Salvar recursos de '+serviceName,exact:true}).click();if((await assigned).status()!==201)throw Error('RESOURCE_ASSIGN_FORM_FAILED');
   const date=new Date(Date.now()+4*86400000).toISOString().slice(0,10),path=`/public/booking/${company.slug}/availability?${new URLSearchParams({serviceId:service.id,professionalId:pro.id,date})}`,availability=await call(owner.c,'get',path,undefined,200),start=availability.professionals[0].slots[0];if(!start)throw Error('RESOURCE_QA_SLOT_REQUIRED');const end=new Date(Date.parse(start)+1800000).toISOString(),zone='America/Sao_Paulo';function local(iso){const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(iso));const v=t=>parts.find(p=>p.type===t).value;return `${v('year')}-${v('month')}-${v('day')}T${v('hour')}:${v('minute')}`;}
   await owner.page.getByText('Bloquear '+name,{exact:true}).click();await owner.page.getByLabel('Início do bloqueio',{exact:true}).fill(local(start));await owner.page.getByLabel('Fim do bloqueio',{exact:true}).fill(local(end));await owner.page.getByLabel('Motivo do bloqueio',{exact:true}).fill('QA manutenção');const blocked=owner.page.waitForResponse(r=>r.url().endsWith(`/resources/${resource.id}/blocks`)&&r.request().method()==='POST');await owner.page.getByRole('button',{name:'Criar bloqueio',exact:true}).click();const blockResponse=await blocked;if(blockResponse.status()!==201)throw Error('RESOURCE_BLOCK_FORM_FAILED');const block=await blockResponse.json();if(block.startsAt!==start)throw Error('RESOURCE_TIMEZONE_INCONSISTENT');
   const busy=await call(owner.c,'get',path,undefined,200);if(busy.professionals[0].slots.includes(start))throw Error('RESOURCE_PUBLIC_AVAILABILITY_IGNORED_BLOCK');
   await call(owner.c,'post',`/public/booking/${company.slug}/requests`,{idempotencyKey:randomUUID(),termsAccepted:true,customer:{name:'QA resource visitor',email:randomUUID()+'@qa.invalid',phone:'+5511'+String(randomInt(100000000,999999999))},items:[{serviceId:service.id,professionalId:pro.id,startsAt:start}]},409);
   results.push({case:'REAL_RESOURCE_ASSIGNMENT_BLOCK_FORM_AND_COMPANY_TIMEZONE',status:'PASS'});
   await owner.page.getByRole('button',{name:new RegExp('^Cancelar bloqueio de '+name+' em ')}).click();await expect.poll(async()=>{const r=await call(owner.c,'get',path,undefined,200);return r.professionals[0].slots.includes(start);}).toBe(true);
   const walkin=await call(owner.c,'post','/operations/sales',{idempotencyKey:randomUUID()}),walkinWithLine=await call(owner.c,'post',`/operations/sales/${walkin.id}/lines`,{serviceId:service.id,professionalId:pro.id});await call(owner.c,'post',`/operations/lines/${walkinWithLine.lines[0].id}/start`,{});
   await owner.page.reload();await owner.page.getByText(/^Em uso desde /).waitFor();await owner.page.screenshot({path:root+'/artifacts/resource-physical-use.png',fullPage:true});
   const secondSale=await call(owner.c,'post','/operations/sales',{idempotencyKey:randomUUID()}),secondLine=await call(owner.c,'post',`/operations/sales/${secondSale.id}/lines`,{serviceId:service.id,professionalId:pro.id});await call(owner.c,'post',`/operations/lines/${secondLine.lines[0].id}/start`,{},409);
   await call(owner.c,'post',`/operations/lines/${walkinWithLine.lines[0].id}/complete`,{});await call(owner.c,'post',`/operations/lines/${secondLine.lines[0].id}/start`,{});await call(owner.c,'post',`/operations/sales/${secondSale.id}/cancel`,{reason:'QA close physical use'});await owner.page.reload();await expect(owner.page.getByText(/^Em uso desde /)).toHaveCount(0);results.push({case:'POS_PHYSICAL_USE_PREVENTS_OVERLAP_AND_RELEASES_ON_COMPLETION_OR_CANCEL',status:'PASS'});
   const foreign=await login('B_OWNER');await call(foreign.c,'post',`/resources/${resource.id}/state`,{active:false},404);const accountant=await login('A_ACCOUNTANT');await call(accountant.c,'get','/resources',undefined,403);
   for(const width of [320,360,375,390,430,768,1024,1366]){await owner.page.setViewportSize({width,height:900});if(await owner.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('RESOURCE_OVERFLOW_'+width);}
   await owner.page.screenshot({path:root+'/artifacts/resource-owner.png',fullPage:true});results.push({case:'CANCEL_BLOCK_RESTORES_SLOTS_TENANT_ROLES_AND_EIGHT_WIDTHS',status:'PASS'});if(failures.length)throw Error('RESOURCE_BROWSER_ERRORS');
  } catch (error) {
    results.push({
      case: 'RESOURCE_SMOKE',
      status: 'FAIL',
      code: error.message,
    });
    throw error;
  } finally {
    for (let i = 0; i < contexts.length; i++) {
      await contexts[i].tracing.stop({
        path: root + `/artifacts/resource-${i}.trace.private.zip`,
      });
      await contexts[i].close();
    }
    await browser.close();
    writeFileSync(
      root + '/resource-smoke.json',
      JSON.stringify(
        {
          environment: 'EXCLUSIVE_LOCAL_QA',
          officialHomologation: false,
          results,
          failures,
        },
        null,
        2,
      ),
    );
  }
  return results;
}
