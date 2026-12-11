import {qaBrowserState,saveQaBrowserState} from './browser-auth.mjs';
import { readFileSync, writeFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID, randomInt } from 'node:crypto';
import { isolatedQa } from '../../dist/common/qa-isolation.js';
const { chromium, expect } = createRequire(
  new URL('../../../kalend-web/package.json', import.meta.url),
)('@playwright/test');
export async function runIntakeSmoke(root) {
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
  async function context(label) {
    const state=label?qaBrowserState(root,label):null;
    const c = await browser.newContext({
      ignoreHTTPSErrors: true,
      ...(state?{storageState:state}:{}),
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
    page.on('pageerror', () => failures.push('INTAKE_PAGE_ERROR'));
    page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(20000);
    await page.addLocatorHandler(page.locator('.k-push-prompt'), async () =>
      page
        .locator('.k-push-prompt')
        .getByRole('button', { name: 'Agora não', exact: true })
        .click(),
    );
    return { c, page };
  }
  async function login(label) {
    const t = await context(label),
      a = identity.accounts.find((a) => a.label === label);
    const destination='painel/'+(a.role==='CLIENT'?'cliente':a.role==='PROFESSIONAL'?'profissional':a.role==='ACCOUNTANT'?'contador':'proprietario');
    if(qaBrowserState(root,label)){await t.page.goto(identity.web+'/'+destination);}else{await t.page.goto(identity.web);await t.page.getByLabel('E-mail',{exact:true}).fill(a.email);await t.page.getByLabel('Senha',{exact:true}).fill(a.password);await Promise.all([t.page.waitForURL('**/'+destination,{timeout:20000}),t.page.getByRole('button',{name:'Entrar',exact:true}).click()]);}
    await t.page.getByRole('heading',{level:1}).first().waitFor();
    if(new URL(t.page.url()).pathname!=='/'+destination)throw Error('QA_WEB_SESSION_NOT_AUTHENTICATED');
    const me = await t.c.request.get(identity.api + '/auth/me');
    if (!me.ok() || (await me.json()).user.id !== a.userId)
      throw Error('INTAKE_WEB_AUTH_FAILED');
    await saveQaBrowserState(t.c,root,label);
    return t;
  }
  async function call(c, method, path, data, status = 201) {
    const r = await c.request[method](identity.api + path, {
      ...(data === undefined ? {} : { data }),
    });
    if (r.status() !== status)
      throw Error('QA_INTAKE_HTTP_' + method + '_' + path + '_' + r.status());
    return r.json();
  }
  try {
   const owner=await login('A_OWNER'),client=await login('A_CLIENT'),pro=await login('A_PROFESSIONAL'),name='Formulário fictício QA '+randomUUID().slice(0,7),note='CONTEÚDO FICTÍCIO PRIVADO QA';
   await owner.page.goto(identity.web+'/conta/anamnese');await owner.page.getByText('Criar formulário',{exact:true}).click();await owner.page.getByLabel('Título do formulário',{exact:true}).fill(name);await owner.page.getByLabel('Finalidade e texto de consentimento',{exact:true}).fill('Finalidade fictícia QA e aceite autenticado para teste local.');await owner.page.getByLabel('Prazo de disponibilidade do conteúdo em dias',{exact:true}).fill('30');await owner.page.getByRole('button',{name:'Adicionar pergunta',exact:true}).click();await owner.page.getByLabel('Enunciado da pergunta',{exact:true}).fill('Observação fictícia QA');await owner.page.getByRole('button',{name:'Adicionar pergunta',exact:true}).click();await owner.page.getByLabel('Enunciado da pergunta',{exact:true}).nth(1).fill('Resposta booleana fictícia QA');await owner.page.getByLabel('Tipo da pergunta 2',{exact:true}).selectOption('BOOLEAN');await owner.page.getByRole('button',{name:'Adicionar pergunta',exact:true}).click();await owner.page.getByLabel('Enunciado da pergunta',{exact:true}).nth(2).fill('Preferência fictícia QA');await owner.page.getByLabel('Tipo da pergunta 3',{exact:true}).selectOption('CHOICE');await owner.page.getByLabel('Opções, uma por linha',{exact:true}).fill('QA A'+String.fromCharCode(10)+'QA B');await owner.page.getByRole('button',{name:'Adicionar pergunta',exact:true}).click();await owner.page.getByLabel('Enunciado da pergunta',{exact:true}).nth(3).fill('Data fictícia QA');await owner.page.getByLabel('Tipo da pergunta 4',{exact:true}).selectOption('DATE');for(const width of [320,360,375,390,430,768,1024,1366]){await owner.page.setViewportSize({width,height:900});if(await owner.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('INTAKE_EDITOR_OVERFLOW_'+width);}await owner.page.setViewportSize({width:390,height:844});
   const [create]=await Promise.all([owner.page.waitForResponse(r=>r.url().endsWith('/intake/forms')&&r.request().method()==='POST'),owner.page.getByRole('button',{name:'Salvar modelo inativo',exact:true}).click()]);if(create.status()!==201)throw Error('INTAKE_CREATE_FORM_FAILED');const formId=create.request().postDataJSON().id;await owner.page.getByRole('button',{name:'Ativar '+name,exact:true}).waitFor();const [activate]=await Promise.all([owner.page.waitForResponse(r=>r.url().endsWith(`/intake/forms/${formId}/state`)&&r.request().method()==='POST'),owner.page.getByRole('button',{name:'Ativar '+name,exact:true}).click()]);if(activate.status()!==201)throw Error('INTAKE_ACTIVATION_FAILED');
   const mine=await call(client.c,'get','/booking/my-requests',undefined,200),request=mine.requests.find(r=>r.status==='CONFIRMED');await owner.page.getByLabel('Formulário',{exact:true}).selectOption(formId);await owner.page.getByLabel('Agendamento confirmado',{exact:true}).selectOption(request.id);const [assigned]=await Promise.all([owner.page.waitForResponse(r=>r.url().endsWith('/intake/assignments')&&r.request().method()==='POST'),owner.page.getByRole('button',{name:'Atribuir formulário',exact:true}).click()]);if(assigned.status()!==201)throw Error('INTAKE_ASSIGN_FORM_FAILED');
   await client.page.goto(identity.web+'/conta/anamnese');await client.page.getByRole('button',{name:'Preencher '+name,exact:true}).click();const answer=client.page.getByRole('form',{name:'Responder formulário privado',exact:true});await answer.getByLabel('Observação fictícia QA',{exact:true}).fill(note);await answer.getByLabel('Resposta booleana fictícia QA',{exact:true}).selectOption('false');await answer.getByLabel('Preferência fictícia QA',{exact:true}).selectOption('QA B');await answer.getByLabel('Data fictícia QA',{exact:true}).fill('2024-02-29');
   await answer.getByLabel(/Documento PDF opcional/).setInputFiles({
     name:'Exame QA.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\n% QA synthetic\n%%EOF'),
   });
   for(const width of [320,360,375,390,430,768,1024,1366]){await client.page.setViewportSize({width,height:900});if(await client.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('INTAKE_ANSWER_OVERFLOW_'+width);}await client.page.setViewportSize({width:390,height:844});await answer.getByRole('checkbox',{name:/^Li a finalidade/}).check();await answer.getByRole('checkbox',{name:/^Também autorizo/}).check();const [submitted]=await Promise.all([client.page.waitForResponse(r=>r.url().includes('/intake/assignments/')&&r.url().endsWith('/responses')&&r.request().method()==='POST'),answer.getByRole('button',{name:'Enviar respostas privadas',exact:true}).click()]);if(submitted.status()!==201)throw Error('INTAKE_RESPOND_FORM_FAILED');
   const list=await call(client.c,'get','/intake/assignments',undefined,200),entry=list.assignments.find(a=>a.title===name),responseId=entry.response.id;if(JSON.stringify(list).includes(note))throw Error('INTAKE_LIST_LEAKS_PLAINTEXT');await client.page.getByRole('button',{name:'Consultar resposta de '+name,exact:true}).click();const privateResponse=client.page.getByRole('region',{name:'Resposta privada',exact:true});await privateResponse.getByText(note,{exact:true}).waitFor();await privateResponse.getByText(/Aceite eletrônico interno v1 verificado/).waitFor();const [pdfDownload]=await Promise.all([
     client.page.waitForEvent('download'),
     client.page.getByRole('button',{name:'Baixar Exame QA.pdf',exact:true}).click(),
   ]);
   if(pdfDownload.suggestedFilename()!=='Exame QA.pdf'||await pdfDownload.failure())throw Error('INTAKE_PRIVATE_PDF_DOWNLOAD_FAILED');
   await client.page.getByRole('button',{name:'Fechar conteúdo privado',exact:true}).click();
   await pro.page.goto(identity.web+'/conta/anamnese');await pro.page.getByRole('button',{name:'Consultar resposta de '+name,exact:true}).click();await pro.page.getByRole('region',{name:'Resposta privada',exact:true}).getByText(note,{exact:true}).waitFor();await pro.page.getByRole('button',{name:'Fechar conteúdo privado',exact:true}).click();results.push({case:'REAL_VERSIONED_FORM_ASSIGNMENT_FALSE_BOOLEAN_AND_CONSENTED_PROFESSIONAL_VIEW',status:'PASS'});
   await owner.page.getByRole('button',{name:'Criar nova versão de '+name,exact:true}).click();await owner.page.getByLabel('Título do formulário',{exact:true}).fill(name+' versão nova');const [revised]=await Promise.all([owner.page.waitForResponse(r=>r.url().endsWith(`/intake/forms/${formId}/revisions`)&&r.request().method()==='POST'),owner.page.getByRole('button',{name:'Salvar nova versão',exact:true}).click()]);if(revised.status()!==201)throw Error('INTAKE_REVISION_FORM_FAILED');
   await client.page.goto(identity.web+'/conta/privacidade/formularios');const [download]=await Promise.all([client.page.waitForEvent('download'),client.page.getByRole('button',{name:'Baixar meu documento privado de '+name,exact:true}).click()]);const path=root+'/artifacts/intake-document.private.json';await download.saveAs(path);const doc=JSON.parse(readFileSync(path));if(doc.definition.title!==name||!Object.values(doc.answers).includes(false)||!Object.values(doc.answers).includes(note)||!Object.values(doc.answers).includes('2024-02-29')||!Object.values(doc.answers).includes('QA B')||doc.signatureEvidence?.kind!=='KALEND_INTERNAL_E_SIGNATURE'||doc.signatureEvidence?.version!==1||doc.signatureEvidence?.verified!==true)throw Error('INTAKE_DOCUMENT_VERSION_CONTENT_OR_SIGNATURE_WRONG');
   await client.page.getByRole('button',{name:'Retirar autorização dos profissionais para '+name,exact:true}).click();await client.page.getByText('Compartilhamento com profissionais não autorizado.',{exact:true}).waitFor();const [denied]=await Promise.all([pro.page.waitForResponse(r=>r.url().endsWith(`/intake/responses/${responseId}/view`)&&r.request().method()==='POST'),pro.page.getByRole('button',{name:'Consultar resposta de '+name,exact:true}).click()]);if(denied.status()!==403)throw Error('INTAKE_EXISTING_PROFESSIONAL_SESSION_NOT_REVOKED');await expect(pro.page.getByText(note,{exact:true})).toHaveCount(0);results.push({case:'ORIGINAL_VERSION_PRIVATE_DOCUMENT_AND_IMMEDIATE_PROFESSIONAL_CONSENT_WITHDRAWAL',status:'PASS'});
   const foreign=await login('B_OWNER');await call(foreign.c,'post',`/intake/responses/${responseId}/view`,{},404);const accountant=await login('A_ACCOUNTANT');await call(accountant.c,'get','/intake/assignments',undefined,403);await call(owner.c,'post',`/intake-privacy/${responseId}/export`,{},404);
   for(const width of [320,360,375,390,430,768,1024,1366]){await owner.page.setViewportSize({width,height:900});if(await owner.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('INTAKE_OWNER_OVERFLOW_'+width);await client.page.setViewportSize({width,height:900});if(await client.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('INTAKE_CLIENT_OVERFLOW_'+width);}
   await owner.page.screenshot({path:root+'/artifacts/intake-owner.png',fullPage:true});await client.page.screenshot({path:root+'/artifacts/intake-client-documents.png',fullPage:true});results.push({case:'TENANT_ROLES_PERSONAL_EXPORT_SCOPE_AND_EIGHT_WIDTHS',status:'PASS'});await client.page.waitForFunction(()=>navigator.serviceWorker?.controller,undefined,{timeout:15000});const cached=await client.page.evaluate(async()=>{const urls=[];for(const name of await caches.keys())for(const r of await(await caches.open(name)).keys())urls.push(new URL(r.url).pathname);return urls;});if(cached.some(p=>!['/offline.html','/icons/kalend-192.png'].includes(p)))throw Error('INTAKE_PRIVATE_CONTENT_CACHED');results.push({case:'REAL_SERVICE_WORKER_CONTROLS_PAGE_WITHOUT_CACHING_PRIVATE_CONTENT',status:'PASS'});if(failures.length)throw Error('INTAKE_BROWSER_ERRORS');
  } catch (error) {
    results.push({
      case: 'INTAKE_SMOKE',
      status: 'FAIL',
      code: error.message,
    });
    throw error;
  } finally {
    for (let i = 0; i < contexts.length; i++) {
      await contexts[i].tracing.stop({
        path: root + `/artifacts/intake-${i}.trace.private.zip`,
      });
      await contexts[i].close();
    }
    await browser.close();
    writeFileSync(
      root + '/intake-smoke.json',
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
