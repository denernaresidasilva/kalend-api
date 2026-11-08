import { readFileSync, writeFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID, randomInt } from 'node:crypto';
import { isolatedQa } from '../../dist/common/qa-isolation.js';
const { chromium, expect } = createRequire(
  new URL('../../../kalend-web/package.json', import.meta.url),
)('@playwright/test');
export async function runPlanModulesSmoke(root) {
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
      args: ['--no-sandbox'],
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
    page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(20000);
    page.on('pageerror', () => failures.push('PLAN_MODULES_PAGE_ERROR'));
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
    await t.page.waitForURL(a.role==='SUPER_ADMIN'?'**/super-admin':'**/painel/proprietario');
    const me = await t.c.request.get(identity.api + '/auth/me');
    if (!me.ok() || (await me.json()).user.id !== a.userId)
      throw Error('PLAN_MODULES_WEB_AUTH_FAILED');
    return t;
  }
  async function call(c, method, path, data, status = 201) {
    const r = await c.request[method](identity.api + path, {
      ...(data === undefined ? {} : { data }),
    });
    if (r.status() !== status)
      throw Error('QA_PLAN_MODULES_HTTP_' + method + '_' + path + '_' + r.status());
    return r.json();
  }
  try {
   const admin=await login('SUPER_ADMIN');await admin.page.goto(identity.web+'/super-admin/planos/novo');const name='Plano fictício módulos QA '+randomUUID().slice(0,7);await admin.page.getByLabel('Nome do plano *',{exact:true}).fill(name);await admin.page.getByLabel(/Valor mensal/).fill('29,90');
   const modules=[['booking_widget','Widget de agendamento'],['advanced_campaigns','Campanhas com atribuição'],['business_intelligence','Inteligência do negócio'],['verified_reviews','Avaliações verificadas'],['shared_resources','Salas e equipamentos']];for(const [,label] of modules)await admin.page.getByRole('button',{name:'Incluir: '+label,exact:true}).click();
   const created=admin.page.waitForResponse(r=>r.url().endsWith('/plans')&&r.request().method()==='POST');await admin.page.getByRole('button',{name:'Criar plano',exact:true}).first().click();const response=await created;if(response.status()!==201)throw Error('PLAN_MODULES_CREATE_FORM_FAILED');const payload=response.request().postDataJSON(),allPlans=await call(admin.c,'get','/plans',undefined,200),plan=allPlans.find(p=>p.code===payload.code);if(!plan)throw Error('PLAN_MODULES_CREATED_PLAN_NOT_FOUND');for(const [code] of modules)if(!plan.features.some(f=>f.code===code&&f.enabled))throw Error('PLAN_MODULE_CODE_NOT_PERSISTED');await admin.page.waitForURL('**/super-admin/planos',{timeout:20000});
   results.push({case:'SUPER_ADMIN_FORM_PERSISTS_REAL_MODULE_ENTITLEMENT_CODES',status:'PASS'});
   await admin.page.goto(identity.web+'/super-admin/planos/'+plan.id);await admin.page.getByRole('button',{name:'Incluir recurso Widget de agendamento',exact:true}).click();const saved=admin.page.waitForResponse(r=>r.url().endsWith('/plans/'+plan.id)&&r.request().method()==='PATCH');await admin.page.getByRole('button',{name:'Salvar alterações',exact:true}).first().click();if((await saved).status()!==200)throw Error('PLAN_MODULES_EDIT_FORM_FAILED');const persisted=await call(admin.c,'get','/plans/'+plan.id,undefined,200);if(persisted.features.find(f=>f.code==='booking_widget')?.enabled!==false)throw Error('PLAN_MODULES_DISABLE_NOT_PERSISTED');
   const audit=await call(admin.c,'get','/administrative-audit',undefined,200);if(!audit.entries.some(e=>e.entityType==='PLAN'&&e.entityId===plan.id&&e.action==='PLAN_UPDATED'))throw Error('PLAN_MODULES_AUDIT_MISSING');
   const owner=await login('A_OWNER');await call(owner.c,'patch','/plans/'+plan.id,{monthlyPriceCents:1},403);
   await admin.page.goto(identity.web+'/super-admin/planos/'+plan.id);for(const width of [320,390,768,1366]){await admin.page.setViewportSize({width,height:900});if(await admin.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('PLAN_MODULES_OVERFLOW_'+width);}
   await admin.page.screenshot({path:root+'/artifacts/plan-modules-admin.png',fullPage:true});results.push({case:'REAL_EDIT_DENIES_OWNER_AND_PRESERVES_ADMINISTRATIVE_AUDIT',status:'PASS'});if(failures.length)throw Error('PLAN_MODULES_BROWSER_ERRORS');
  } catch (error) {
    results.push({
      case: 'PLAN_MODULES_SMOKE',
      status: 'FAIL',
      code: error.message,
    });
    throw error;
  } finally {
    for (let i = 0; i < contexts.length; i++) {
      await contexts[i].tracing.stop({
        path: root + `/artifacts/plan-modules-${i}.trace.private.zip`,
      });
      await contexts[i].close();
    }
    await browser.close();
    writeFileSync(
      root + '/plan-modules-smoke.json',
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
