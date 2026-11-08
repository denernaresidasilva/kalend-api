import { readFileSync, writeFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID, randomInt } from 'node:crypto';
import { isolatedQa } from '../../dist/common/qa-isolation.js';
const { chromium, expect } = createRequire(
  new URL('../../../kalend-web/package.json', import.meta.url),
)('@playwright/test');
export async function runReviewSmoke(root) {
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
    page.on('pageerror', () => failures.push('REVIEW_PAGE_ERROR'));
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
      '**/painel/' + (a.role === 'ACCOUNTANT' ? 'contador' : a.role === 'CLIENT' ? 'cliente' : 'proprietario'),
    );
    const me = await t.c.request.get(identity.api + '/auth/me');
    if (!me.ok() || (await me.json()).user.id !== a.userId)
      throw Error('REVIEW_WEB_AUTH_FAILED');
    return t;
  }
  async function call(c, method, path, data, status = 201) {
    const r = await c.request[method](identity.api + path, {
      ...(data === undefined ? {} : { data }),
    });
    if (r.status() !== status)
      throw Error('QA_REVIEW_HTTP_' + method + '_' + path + '_' + r.status());
    return r.json();
  }
  try {
   const owner=await login('A_OWNER'),client=await login('A_CLIENT'),mine=await call(client.c,'get','/booking/my-requests',undefined,200),request=mine.requests.find(r=>r.status==='CONFIRMED');if(!request)throw Error('QA_CONFIRMED_CLIENT_BOOKING_REQUIRED');
   const sale=await call(owner.c,'post','/operations/sales',{idempotencyKey:randomUUID(),bookingRequestId:request.id});
   for(const line of sale.lines){await call(owner.c,'post',`/operations/lines/${line.id}/start`,{});await call(owner.c,'post',`/operations/lines/${line.id}/complete`,{});}
   await call(owner.c,'post',`/operations/sales/${sale.id}/payments`,{idempotencyKey:randomUUID(),amountCents:sale.totalCents,method:'CASH',confirmed:true});await call(owner.c,'post',`/operations/sales/${sale.id}/finalize`,{});
   await client.page.goto(identity.web+'/conta/avaliacoes');const card=client.page.getByRole('article').filter({has:client.page.getByRole('heading',{name:'Atendimento '+sale.id.slice(0,8),exact:true})});
   await card.getByLabel('Nota do atendimento',{exact:true}).selectOption('1');await card.getByLabel('Comentário opcional',{exact:true}).fill('Avaliação fictícia QA <script>text only</script>');await card.getByRole('checkbox',{name:/Autorizo publicar/}).check();const created=client.page.waitForResponse(r=>r.url().endsWith('/reviews')&&r.request().method()==='POST');await card.getByRole('button',{name:'Enviar avaliação',exact:true}).click();const response=await created;if(response.status()!==201)throw Error('REVIEW_SUBMIT_FORM_FAILED');const review=await response.json();await card.getByText('Nota 1 / 5',{exact:true}).waitFor();
   results.push({case:'CLIENT_PERFORMED_SERVICE_AND_REAL_REVIEW_FORM',status:'PASS'});
   await owner.page.goto(identity.web+'/conta/avaliacoes');await owner.page.getByRole('button',{name:'Ativar página pública de avaliações',exact:true}).click();await owner.page.getByRole('link',{name:'Abrir reputação pública',exact:true}).waitFor();
   const ownerCard=owner.page.getByRole('article').filter({has:owner.page.getByRole('heading',{name:'Atendimento '+sale.id.slice(0,8),exact:true})});await ownerCard.getByLabel('Motivo da moderação',{exact:true}).fill('QA texto moderado');await ownerCard.getByRole('button',{name:'Ocultar comentário preservando a nota',exact:true}).click();await ownerCard.getByText(/Comentário moderado; nota preservada/).waitFor();
   const publicLink=await owner.page.getByRole('link',{name:'Abrir reputação pública',exact:true}).getAttribute('href'),publicContext=await context();await publicContext.page.goto(identity.web+publicLink);await publicContext.page.getByRole('heading',{name:'Nota 1 / 5',exact:true}).waitFor();await publicContext.page.getByText('Comentário indisponível por moderação. Nota preservada.',{exact:true}).waitFor();
   results.push({case:'EXPLICIT_PUBLIC_CONSENT_AND_MODERATION_PRESERVES_LOW_RATING',status:'PASS'});
   await client.page.getByRole('button',{name:'Retirar publicação desta avaliação',exact:true}).click();await client.page.getByText(/^Avaliação privada/).waitFor();await publicContext.page.reload();await publicContext.page.getByText(/0 avaliações publicadas/).waitFor();
   const foreign=await login('B_OWNER');await call(foreign.c,'post',`/reviews/${review.id}/moderation`,{textHidden:true,reason:'QA'},404);await call(owner.c,'post','/reviews',{idempotencyKey:randomUUID(),saleId:sale.id,rating:5,publicConsent:true},403);
   for(const width of [320,360,375,390,430,768,1024,1366]){await client.page.setViewportSize({width,height:900});if(await client.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('REVIEW_OVERFLOW_'+width);}
   await client.page.screenshot({path:root+'/artifacts/review-client.png',fullPage:true});await publicContext.page.screenshot({path:root+'/artifacts/review-public.png',fullPage:true});results.push({case:'CONSENT_REVOCATION_TENANT_SCOPE_AND_EIGHT_WIDTHS',status:'PASS'});await call(client.c,'post',`/reviews/${review.id}/consent`,{publicConsent:true});await client.page.goto(identity.web+'/conta/privacidade/avaliacoes');await client.page.getByRole('button',{name:/^Retirar autorização de publicação de /}).click();await client.page.getByText('Publicação não autorizada',{exact:true}).waitFor();const ownPrivacy=await call(client.c,'get','/review-privacy',undefined,200);if(ownPrivacy.entries.find(e=>e.id===review.id)?.visibility?.publicConsent!==false)throw Error('REVIEW_PRIVACY_WITHDRAW_NOT_PERSISTED');await call(owner.c,'post',`/review-privacy/${review.id}/withdraw`,{},404);await call(publicContext.c,'get','/review-privacy',undefined,401);results.push({case:'PERSONAL_PUBLICATION_WITHDRAWAL_REQUIRES_AUTHENTICATED_OWNER',status:'PASS'});if(failures.length)throw Error('REVIEW_BROWSER_ERRORS');
  } catch (error) {
    results.push({
      case: 'REVIEW_SMOKE',
      status: 'FAIL',
      code: error.message,
    });
    throw error;
  } finally {
    for (let i = 0; i < contexts.length; i++) {
      await contexts[i].tracing.stop({
        path: root + `/artifacts/review-${i}.trace.private.zip`,
      });
      await contexts[i].close();
    }
    await browser.close();
    writeFileSync(
      root + '/review-smoke.json',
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
