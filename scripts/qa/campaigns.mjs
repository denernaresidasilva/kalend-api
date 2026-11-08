import { readFileSync, writeFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID, randomInt } from 'node:crypto';
import { isolatedQa } from '../../dist/common/qa-isolation.js';
const { chromium, expect } = createRequire(
  new URL('../../../kalend-web/package.json', import.meta.url),
)('@playwright/test');
export async function runCampaignSmoke(root) {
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
    page.on('pageerror', () => failures.push('CAMPAIGN_PAGE_ERROR'));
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
      throw Error('CAMPAIGN_WEB_AUTH_FAILED');
    return t;
  }
  async function call(c, method, path, data, status = 201) {
    const r = await c.request[method](identity.api + path, {
      ...(data === undefined ? {} : { data }),
    });
    if (r.status() !== status)
      throw Error('QA_CAMPAIGN_HTTP_' + method + '_' + path + '_' + r.status());
    return r.json();
  }
  try {
    const owner = await login('A_OWNER'),
      name = 'Campanha QA ' + randomUUID().slice(0, 8);
    await owner.page.goto(identity.web + '/conta/campanhas');
    await owner.page
      .getByRole('heading', {
        level: 1,
        name: 'Campanhas e atribuição',
        exact: true,
      })
      .waitFor();
    await owner.page.getByText('Nova campanha', { exact: true }).click();
    await owner.page.getByLabel('Nome da campanha', { exact: true }).fill(name);
    await owner.page
      .getByLabel('Origem (UTM source)', { exact: true })
      .fill('instagram');
    await owner.page
      .getByLabel('Meio (UTM medium)', { exact: true })
      .fill('social');
    await owner.page
      .getByLabel('Identificação (UTM campaign)', { exact: true })
      .fill('qa-novembro');
    const create = owner.page.waitForResponse(
      (r) => r.url().endsWith('/campaigns') && r.request().method() === 'POST',
    );
    await owner.page
      .getByRole('button', { name: 'Criar campanha', exact: true })
      .click();
    if ((await create).status() !== 201) throw Error('CAMPAIGN_CREATE_UI');
    const card = owner.page
      .locator('article')
      .filter({
        has: owner.page.getByRole('heading', { level: 2, name, exact: true }),
      });
    const url = new URL(
      await card.getByLabel('Link da campanha', { exact: true }).inputValue(),
    );
    const slug = url.pathname.split('/').at(-1),
      catalog = await call(
        owner.c,
        'get',
        `/public/booking/${slug}/catalog`,
        undefined,
        200,
      ),
      service = catalog.services[0],
      pro = service.professionals[0];
    const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const slots = await call(
        owner.c,
        'get',
        `/public/booking/${slug}/availability?${new URLSearchParams({ serviceId: service.id, professionalId: pro.id, date })}`,
        undefined,
        200,
      ),
      available = slots.professionals.find((p) => p.id === pro.id)?.slots;
    if (!available || available.length < 2)
      throw Error('CAMPAIGN_QA_SLOTS_REQUIRED');
    async function requestBooking(consent, startsAt) {
      const anon = await context(),
        target = new URL(url);
      target.searchParams.set('serviceId', service.id);
      target.searchParams.set('professionalId', pro.id);
      target.searchParams.set('startsAt', startsAt);
      await anon.page.goto(target.toString());
      await anon.page
        .getByRole('button', { name: 'Solicitar agendamento', exact: true })
        .click();
      await anon.page
        .getByLabel('Nome completo', { exact: true })
        .fill('Cliente fictício da campanha QA');
      await anon.page
        .getByLabel('E-mail', { exact: true })
        .fill('qa-campaign+' + randomUUID() + '@qa.invalid');
      await anon.page
        .getByLabel('WhatsApp', { exact: true })
        .fill('+55119' + String(randomInt(10000000, 99999999)));
      await anon.page.locator('input[name=terms]').check();
      if (consent)
        await anon.page.locator('input[name=attributionConsent]').check();
      const response = anon.page.waitForResponse(
        (r) => r.url().endsWith('/requests') && r.request().method() === 'POST',
      );
      await anon.page
        .getByRole('button', { name: 'Enviar solicitação', exact: true })
        .click();
      const r = await response;
      if (r.status() !== 201) throw Error('CAMPAIGN_PUBLIC_BOOKING_FAILED');
      const booking = await r.json();
      await anon.page
        .getByRole('heading', {
          level: 1,
          name: 'Solicitação enviada com sucesso!',
          exact: true,
        })
        .waitFor();
      return booking;
    }
    const booking = await requestBooking(true, available[0]);
    await call(owner.c, 'post', `/booking/requests/${booking.id}/accept`, {});
    const sale = await call(owner.c, 'post', '/operations/sales', {
      bookingRequestId: booking.id,
      idempotencyKey: randomUUID(),
    });
    const receipt = await call(
      owner.c,
      'post',
      `/operations/sales/${sale.id}/payments`,
      {
        idempotencyKey: randomUUID(),
        amountCents: sale.totalCents,
        method: 'CASH',
        confirmed: true,
      },
    );
    for (const line of sale.lines) {
      await call(owner.c, 'post', `/operations/lines/${line.id}/start`, {});
      await call(owner.c, 'post', `/operations/lines/${line.id}/complete`, {});
    }
    await call(owner.c, 'post', `/operations/sales/${sale.id}/finalize`, {});
    await call(owner.c, 'post', `/operations/sales/${sale.id}/finalize`, {});
    let report = await call(owner.c, 'get', '/campaigns', undefined, 200),
      row = report.campaigns.find((c) => c.name === name);
    if (
      !row ||
      row.requests !== 1 ||
      row.confirmed !== 1 ||
      row.completed !== 1 ||
      row.manualReceivedCents !== sale.totalCents
    )
      throw Error('CAMPAIGN_FUNNEL_OR_CASH_MISMATCH');
    results.push({
      case: 'WEB_CAMPAIGN_CONSENT_BOOKING_ATTENDANCE_MANUAL_RECEIPT',
      status: 'PASS',
    });
    const amountCents = Math.floor(sale.totalCents / 3),
      refund = {
        idempotencyKey: randomUUID(),
        amountCents,
        reason: 'QA estorno atribuído sem duplicação',
        confirmed: true,
      };
    await call(
      owner.c,
      'post',
      `/operations/receipts/${receipt.id}/refund`,
      refund,
    );
    await call(
      owner.c,
      'post',
      `/operations/receipts/${receipt.id}/refund`,
      refund,
    );
    await requestBooking(false, available[1]);
    report = await call(owner.c, 'get', '/campaigns', undefined, 200);
    row = report.campaigns.find((c) => c.name === name);
    if (
      row.requests !== 1 ||
      row.manualRefundedCents !== amountCents ||
      row.netManualCents !== sale.totalCents - amountCents
    )
      throw Error('CAMPAIGN_CONSENT_OR_REFUND_MISMATCH');
    await owner.page.reload();
    await owner.page
      .getByRole('heading', { name, level: 2, exact: true })
      .waitFor();
    await expect(
      card.getByText('Líquido manual atribuído', { exact: true }),
    ).toBeVisible();
    results.push({
      case: 'IDEMPOTENT_REFUND_AND_NO_ATTRIBUTION_WITHOUT_CONSENT',
      status: 'PASS',
    });
    const accountant = await login('A_ACCOUNTANT');
    await accountant.page.goto(identity.web + '/conta/campanhas');
    await accountant.page
      .getByRole('heading', { name, level: 2, exact: true })
      .waitFor();
    await expect(
      accountant.page.getByRole('button', {
        name: 'Criar campanha',
        exact: true,
      }),
    ).toHaveCount(0);
    if (
      (
        await accountant.c.request.post(identity.api + '/campaigns', {
          data: {},
        })
      ).status() !== 403
    )
      throw Error('CAMPAIGN_ACCOUNTANT_CAN_WRITE');
    const other = await login('B_OWNER');
    if (
      (
        await other.c.request.post(
          identity.api + `/campaigns/${row.id}/state`,
          { data: { active: false } },
        )
      ).status() !== 404
    )
      throw Error('CAMPAIGN_FOREIGN_WRITE_ALLOWED');
    for (const width of [320, 360, 375, 390, 430, 768, 1024, 1366]) {
      await owner.page.setViewportSize({ width, height: 900 });
      if (
        !(await owner.page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ))
      )
        throw Error('CAMPAIGN_OVERFLOW_' + width);
    }
    await owner.page.screenshot({
      path: root + '/artifacts/campaign-owner.png',
      fullPage: true,
    });
    await accountant.page.screenshot({
      path: root + '/artifacts/campaign-accountant.png',
      fullPage: true,
    });
    results.push({
      case: 'ACCOUNTANT_READ_ONLY_TENANT_SCOPE_AND_EIGHT_WIDTHS',
      status: 'PASS',
    });
    if (failures.length) throw Error('CAMPAIGN_BROWSER_ERRORS');
  } catch (error) {
    results.push({
      case: 'CAMPAIGN_SMOKE',
      status: 'FAIL',
      code: error.message,
    });
    throw error;
  } finally {
    for (let i = 0; i < contexts.length; i++) {
      await contexts[i].tracing.stop({
        path: root + `/artifacts/campaign-${i}.trace.private.zip`,
      });
      await contexts[i].close();
    }
    await browser.close();
    writeFileSync(
      root + '/campaign-smoke.json',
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
