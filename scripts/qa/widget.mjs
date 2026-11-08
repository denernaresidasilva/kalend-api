import { readFileSync, writeFileSync, statSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isolatedQa } from '../../dist/common/qa-isolation.js';
const { chromium, expect } = createRequire(
  new URL('../../../kalend-web/package.json', import.meta.url),
)('@playwright/test');
export async function runWidgetSmoke(root) {
  if (
    !/^\/tmp\/kalend-qa-integrated-[A-Za-z0-9]+$/.test(root) ||
    realpathSync(root) !== root ||
    statSync(root).uid !== process.getuid()
  )
    throw Error('PRIVATE_QA_REQUIRED');
  const runtime = JSON.parse(readFileSync(root + '/runtime.private.json'));
  if (!isolatedQa(runtime)) throw Error('EPHEMERAL_QA_REQUIRED');
  const identity = JSON.parse(readFileSync(root + '/identities.private.json'));
  for (const x of [identity.api, identity.web])
    if (new URL(x).hostname !== 'localhost') throw Error('LOCAL_QA_REQUIRED');
  const browser = await chromium.launch({
      headless: true,
      executablePath: '/usr/bin/google-chrome',
      args: ['--no-sandbox','--ignore-certificate-errors'],
    }),
    contexts = [],
    results = [],
    failures = [];
  let owner;
  async function login(label) {
    const account = identity.accounts.find((a) => a.label === label),
      c = await browser.newContext({
        ignoreHTTPSErrors: true,
        extraHTTPHeaders: { Origin: identity.web },
        viewport: { width: 390, height: 844 },
      });
    contexts.push(c);
    await c.tracing.start({
      screenshots: true,
      snapshots: true,
      sources: true,
    });
    const page = await c.newPage();
    page.on('pageerror', () => failures.push('WIDGET_PAGE_ERROR'));
    await page.addLocatorHandler(page.locator('.k-push-prompt'), async () =>
      page
        .locator('.k-push-prompt')
        .getByRole('button', { name: 'Agora não', exact: true })
        .click(),
    );
    await page.goto(identity.web);
    await page.getByLabel('E-mail', { exact: true }).fill(account.email);
    await page.getByLabel('Senha', { exact: true }).fill(account.password);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await page.waitForURL('**/painel/proprietario');
    const me = await c.request.get(identity.api + '/auth/me');
    if (!me.ok() || (await me.json()).user.id !== account.userId)
      throw Error('WIDGET_AUTH_FAILED');
    return { c, page, account };
  }
  try {
    owner = await login('A_OWNER');
    await owner.page.goto(identity.web + '/conta/configuracoes/widget');
    await owner.page
      .getByRole('heading', {
        name: 'Widget de agendamento',
        level: 1,
        exact: true,
      })
      .waitFor();
    await owner.page
      .getByLabel('Ativar botão incorporável e QR Code', { exact: true })
      .check();
    const label = 'Agendar QA <b>novo</b>';
    await owner.page.getByLabel('Texto do botão', { exact: true }).fill(label);
    await owner.page
      .getByLabel('Posição', { exact: true })
      .selectOption('LEFT');
    const response = owner.page.waitForResponse(
      (r) =>
        r.url().endsWith('/booking-widget') && r.request().method() === 'POST',
    );
    await owner.page
      .getByRole('button', { name: 'Salvar widget', exact: true })
      .click();
    if ((await response).status() !== 201) throw Error('WIDGET_SAVE_FAILED');
    const qr = owner.page.getByRole('img', {
      name: 'QR Code para abrir a agenda pública',
      exact: true,
    });
    await qr.waitFor();
    await expect
      .poll(() => qr.evaluate((img) => img.complete && img.naturalWidth > 0))
      .toBe(true);
    const config = await (
      await owner.c.request.get(identity.api + '/booking-widget')
    ).json();
    results.push({
      case: 'REAL_WIDGET_SETTINGS_AND_QR_RENDER',
      status: 'PASS',
    });
    const hostContext = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 320, height: 800 },
    });
    contexts.push(hostContext);
    await hostContext.tracing.start({
      screenshots: true,
      snapshots: true,
      sources: true,
    });
    const host = await hostContext.newPage();
    host.on('pageerror', () => failures.push('HOST_WIDGET_ERROR'));
    await host.setContent(
      '<!doctype html><html lang="pt-BR"><body><main><h1>Site fictício QA</h1></main></body></html>',
    );
    await host.addScriptTag({ url: config.scriptUrl });
    const button = host.getByRole('link', {
      name: label + ' — abre o agendamento em nova aba',
      exact: true,
    });
    await expect(button).toHaveText(label);
    await expect(button.locator('b')).toHaveCount(0);
    await expect(button).toHaveAttribute('href', config.bookingUrl);
    const popup = host.waitForEvent('popup');
    await button.click();
    const booking = await popup;
    await booking.waitForURL(config.bookingUrl);
    await booking
      .getByText('Serviço fictício QA A', { exact: true })
      .first()
      .waitFor();
    results.push({
      case: 'EXTERNAL_HOST_TEXT_SAFETY_AND_REAL_PUBLIC_BOOKING',
      status: 'PASS',
    });
    const other = await login('B_OWNER');
    const otherConfig = await (
      await other.c.request.get(identity.api + '/booking-widget')
    ).json();
    if (otherConfig.settings.enabled) throw Error('WIDGET_CROSS_TENANT_LEAK');
    if (
      (
        await owner.c.request.post(identity.api + '/booking-widget', {
          data: { ...config.settings, companyId: other.account.companyId },
        })
      ).status() !== 400
    )
      throw Error('WIDGET_TENANT_SPOOF_ACCEPTED');
    for (const width of [320, 390, 768, 1366]) {
      await owner.page.setViewportSize({ width, height: 900 });
      if (
        !(await owner.page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ))
      )
        throw Error('WIDGET_OVERFLOW_' + width);
    }
    await owner.page.screenshot({
      path: root + '/artifacts/widget-owner.png',
      fullPage: true,
    });
    await host.screenshot({
      path: root + '/artifacts/widget-external-host.png',
      fullPage: true,
    });
    await owner.page
      .getByLabel('Ativar botão incorporável e QR Code', { exact: true })
      .uncheck();
    const disabled = owner.page.waitForResponse(
      (r) =>
        r.url().endsWith('/booking-widget') && r.request().method() === 'POST',
    );
    await owner.page
      .getByRole('button', { name: 'Salvar widget', exact: true })
      .click();
    if (
      (await disabled).status() !== 201 ||
      (await owner.c.request.get(config.scriptUrl)).status() !== 404
    )
      throw Error('WIDGET_NOT_DISABLED');
    results.push({
      case: 'TENANT_ISOLATION_LAYOUT_AND_DEACTIVATION',
      status: 'PASS',
    });
    if (failures.length) throw Error('WIDGET_BROWSER_ERRORS');
  } catch (error) {
    results.push({ case: 'WIDGET_SMOKE', status: 'FAIL', code: error.message });
    throw error;
  } finally {
    if (owner)
      await owner.c.request
        .post(identity.api + '/booking-widget', {
          data: {
            enabled: false,
            label: 'Agendar horário',
            color: '#2563eb',
            position: 'RIGHT',
          },
        })
        .catch(() => {});
    for (let i = 0; i < contexts.length; i++) {
      await contexts[i].tracing.stop({
        path: root + `/artifacts/widget-${i}.trace.private.zip`,
      });
      await contexts[i].close();
    }
    await browser.close();
    writeFileSync(
      root + '/widget-smoke.json',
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
