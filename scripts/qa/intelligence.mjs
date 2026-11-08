import { readFileSync, writeFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID, randomInt } from 'node:crypto';
import { isolatedQa } from '../../dist/common/qa-isolation.js';
const { chromium, expect } = createRequire(
  new URL('../../../kalend-web/package.json', import.meta.url),
)('@playwright/test');
export async function runIntelligenceSmoke(root) {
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
    page.on('pageerror', () => failures.push('INTELLIGENCE_PAGE_ERROR'));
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
      throw Error('INTELLIGENCE_WEB_AUTH_FAILED');
    return t;
  }
  async function call(c, method, path, data, status = 201) {
    const r = await c.request[method](identity.api + path, {
      ...(data === undefined ? {} : { data }),
    });
    if (r.status() !== status)
      throw Error('QA_INTELLIGENCE_HTTP_' + method + '_' + path + '_' + r.status());
    return r.json();
  }
  try {
    const owner=await login('A_OWNER');
    await owner.page.goto(identity.web+'/conta/inteligencia');
    await owner.page.getByRole('heading',{level:1,name:'Inteligência do negócio',exact:true}).waitFor();
    await owner.page.getByText('Registrar despesa paga',{exact:true}).click();
    const name='Despesa QA '+randomUUID().slice(0,8),today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo'}).format(new Date());
    await owner.page.getByLabel('Descrição',{exact:true}).fill(name);
    await owner.page.getByLabel('Valor em centavos',{exact:true}).fill('1234');
    await owner.page.getByLabel('Competência',{exact:true}).fill(today);
    await owner.page.getByLabel('Data do pagamento conferido',{exact:true}).fill(today);
    await owner.page.getByLabel('Referência da operação',{exact:true}).fill('qa-bank-reference');
    await owner.page.getByRole('checkbox',{name:/Conferi o pagamento/}).check();
    const response=owner.page.waitForResponse(r=>r.url().endsWith('/business-intelligence/expenses')&&r.request().method()==='POST');
    await owner.page.getByRole('button',{name:'Registrar despesa',exact:true}).click();
    const created=await response;if(created.status()!==201)throw Error('EXPENSE_FORM_FAILED');const entry=await created.json();
    await owner.page.getByRole('heading',{name,exact:true}).waitFor();
    let report=await call(owner.c,'get','/business-intelligence',undefined,200);
    if(report.totals.expensesPaidCents!==1234)throw Error('EXPENSE_TOTAL_FAILED');
    results.push({case:'OWNER_REAL_FORM_AND_CASH_FLOW',status:'PASS'});
    await owner.page.getByRole('button',{name:'Registrar devolução de '+name,exact:true}).click();
    await owner.page.getByLabel('Motivo',{exact:true}).fill('QA refund received');
    await owner.page.getByLabel('Referência da operação',{exact:true}).fill('qa-bank-return');
    await owner.page.getByRole('checkbox',{name:/Conferi a devolução/}).check();
    const returned=owner.page.waitForResponse(r=>r.url().endsWith('/reverse')&&r.request().method()==='POST');
    await owner.page.getByRole('button',{name:'Confirmar reversão',exact:true}).click();if((await returned).status()!==201)throw Error('EXPENSE_REVERSE_FORM_FAILED');
    await owner.page.getByText('Despesa revertida integralmente',{exact:true}).waitFor();
    report=await call(owner.c,'get','/business-intelligence',undefined,200);if(report.totals.expensesPaidCents!==0||report.expenses.length!==2)throw Error('EXPENSE_REVERSE_TOTAL_FAILED');
    const exported=await call(owner.c,'get','/operations/financial-report/entries',undefined,200);if(!exported.entries.some(e=>e.id===entry.id&&e.kind==='despesa_paga'))throw Error('EXPENSE_EXPORT_MISSING');
    results.push({case:'IMMUTABLE_REVERSAL_AND_COMPLETE_FINANCIAL_EXPORT',status:'PASS'});
    const accountant=await login('A_ACCOUNTANT');await accountant.page.goto(identity.web+'/conta/inteligencia');await accountant.page.getByRole('heading',{name,exact:true}).waitFor();
    await expect(accountant.page.getByText('Registrar despesa paga',{exact:true})).toHaveCount(0);
    await call(accountant.c,'post','/business-intelligence/expenses',{idempotencyKey:randomUUID()},403);
    const foreign=await login('B_OWNER');await call(foreign.c,'post','/business-intelligence/expenses/'+entry.id+'/reverse',{idempotencyKey:randomUUID(),reason:'QA',reference:'QA',confirmed:true},404);
    for(const width of [320,360,375,390,430,768,1024,1366]){await owner.page.setViewportSize({width,height:900});if(await owner.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('INTELLIGENCE_OVERFLOW_'+width);}
    await owner.page.screenshot({path:root+'/artifacts/intelligence-owner.png',fullPage:true});await accountant.page.screenshot({path:root+'/artifacts/intelligence-accountant.png',fullPage:true});
    results.push({case:'ACCOUNTANT_READ_ONLY_TENANT_SCOPE_AND_EIGHT_WIDTHS',status:'PASS'});
    if(failures.length)throw Error('INTELLIGENCE_BROWSER_ERRORS');
  } catch (error) {
    results.push({
      case: 'INTELLIGENCE_SMOKE',
      status: 'FAIL',
      code: error.message,
    });
    throw error;
  } finally {
    for (let i = 0; i < contexts.length; i++) {
      await contexts[i].tracing.stop({
        path: root + `/artifacts/intelligence-${i}.trace.private.zip`,
      });
      await contexts[i].close();
    }
    await browser.close();
    writeFileSync(
      root + '/intelligence-smoke.json',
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
