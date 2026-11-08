// Technical stock regression only on an already running exclusive qa:serve cluster.
import { createRequire } from 'node:module';
import { statSync, realpathSync } from 'node:fs';
import { isolatedQa } from '../../dist/common/qa-isolation.js';
const { chromium, expect } = createRequire(
  new URL('../../../kalend-web/package.json', import.meta.url),
)('@playwright/test');
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
process.umask(0o077);
const root = process.env.KALEND_QA_ROOT ?? '';
if (
  !/^\/tmp\/kalend-qa-integrated-[A-Za-z0-9]+$/.test(root) ||
  realpathSync(root) !== root ||
  statSync(root).uid !== process.getuid()
)
  throw Error('PRIVATE_LOCAL_QA_REQUIRED');
const runtime = JSON.parse(readFileSync(root + '/runtime.private.json'));
if (!isolatedQa(runtime)) throw Error('EPHEMERAL_QA_REQUIRED');
const p = JSON.parse(readFileSync(root + '/identities.private.json')),
  A = p.companies.find((c) => c.label === 'A'),
  B = p.companies.find((c) => c.label === 'B');
for (const origin of [p.api, p.web]) {
  const u = new URL(origin);
  if (
    u.protocol !== 'https:' ||
    u.hostname !== 'localhost' ||
    Number(u.port) < 1024
  )
    throw Error('LOCAL_QA_ORIGINS_REQUIRED');
}
const f = {
  companies: p.companies,
  activatedClient: p.accounts.find((a) => a.label === 'A_CLIENT'),
};
const contexts = [],
  results = [];
let browser, ownerCtx;
const must = (v, c) => {
  if (!v) throw Error(c);
};
async function call(c, m, path, data, status) {
  const r = await c[m](p.api + path, data === undefined ? {} : { data });
  must(
    status ? r.status() === status : r.ok(),
    `HTTP_${m}_${path}_${r.status()}`,
  );
  return r.json();
}
const labels = new WeakMap();
async function context(options, label) {
  const c = await browser.newContext({
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { Origin: p.web },
    ...options,
  });
  contexts.push(c);
  labels.set(c, label);
  await c.tracing.start({ screenshots: true, snapshots: true, sources: true });
  await c.route('**/*', async (route) => {
    if ([p.api, p.web].includes(new URL(route.request().url()).origin))
      await route.continue();
    else {
      results.push({ name: 'external_request_blocked', status: 'FAIL' });
      process.exitCode = 1;
      await route.abort();
    }
  });
  c.on('page', (page) =>
    page.on('pageerror', () => {
      results.push({ name: 'browser_page_error_' + label, status: 'FAIL' });
      process.exitCode = 1;
    }),
  );
  return c;
}
async function pageFor(c) {
  const page = await c.newPage();
  await page.addLocatorHandler(page.locator('.k-push-prompt'), async () => {
    await page
      .locator('.k-push-prompt')
      .getByRole('button', { name: 'Agora não', exact: true })
      .click();
  });
  return page;
}
async function openStock(page) {
  const summary = page
    .getByText('Estoque e materiais', { exact: true })
    .first();
  await summary.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await summary.click();
}
async function login(a, company = A) {
  const c = await context(
    {
      ignoreHTTPSErrors: true,
      extraHTTPHeaders: { Origin: p.web },
      viewport: { width: 1280, height: 900 },
    },
    a.label,
  );
  const page = await pageFor(c);
  await page.goto(p.web);
  await page.locator('input[name=email]').fill(a.email);
  await page.locator('input[name=password]').fill(a.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  const destination =
    '/painel/' +
    {
      OWNER: 'proprietario',
      ACCOUNTANT: 'contador',
      PROFESSIONAL: 'profissional',
    }[a.role];
  await page.waitForURL('**' + destination);
  await page
    .getByRole('heading', {
      level: 1,
      name: {
        OWNER: 'Painel do proprietário',
        ACCOUNTANT: 'Financeiro operacional',
        PROFESSIONAL: 'Solicitações de agendamento',
      }[a.role],
      exact: true,
    })
    .waitFor();
  const me = await call(c.request, 'get', '/auth/me');
  must(me.user.id === a.userId, 'WEB_IDENTITY_MISMATCH');
  must(me.selectedCompanyId === company.id, 'WEB_TENANT_MISMATCH');
  await page.close();
  return c.request;
}
try {
  browser = await chromium.launch({
    headless: true,
    executablePath: '/usr/bin/google-chrome',
    args: ['--no-sandbox','--ignore-certificate-errors'],
  });
  const owner = await login(p.accounts.find((a) => a.label === 'A_OWNER')),
    other = await login(
      p.accounts.find((a) => a.label === 'B_OWNER'),
      B,
    ),
    accountant = await login(
      p.accounts.find((a) => a.label === 'A_ACCOUNTANT'),
    ),
    prof = await login(p.accounts.find((a) => a.label === 'A_PROFESSIONAL'));
  ownerCtx = owner;
  must(
    (await call(owner, 'get', '/operations/inventory')).entitled,
    'QA_MODULE_REQUIRED',
  );
  await call(prof, 'get', '/operations/inventory', undefined, 403);
  const product = await call(owner, 'post', '/operations/products', {
    name: 'QA Estoque ' + randomUUID().slice(0, 8),
    priceCents: 1000,
  });
  await call(owner, 'post', `/operations/inventory/products/${product.id}`, {
    stockManaged: true,
    minimumMilli: 1000,
    costCents: 200,
    priceCents: 1000,
    unit: 'ML',
    location: 'QA armário',
    barcode: 'QA' + randomUUID().replaceAll('-', ''),
    reason: 'QA ativação explícita de produto existente',
  });
  const catalog = await call(owner, 'get', '/operations/inventory');
  f.service = catalog.services.find((s) => s.name === 'Serviço fictício QA A');
  f.professional = (await call(owner, 'get', '/booking/professionals')).find(
    (x) => x.displayName,
  );
  must(f.service && f.professional, 'QA_CATALOG_REQUIRED');
  const oc = await context(
      {
        ignoreHTTPSErrors: true,
        storageState: await owner.storageState(),
        viewport: { width: 390, height: 844 },
      },
      'owner-stock-mobile',
    ),
    page = await pageFor(oc);
  page.setDefaultTimeout(20000);
  await page.goto(p.web + '/painel/proprietario');
  await openStock(page);
  await page
    .getByText('Registrar movimentação física', { exact: true })
    .click();
  const form = page.locator('form').filter({
    has: page.getByRole('button', {
      name: 'Registrar movimento de estoque',
      exact: true,
    }),
  });
  await form.locator('select[name=product]').selectOption(product.id);
  await form.locator('input[name=quantity]').fill('10');
  await form.locator('input[name=lot]').fill('QA lote válido');
  await form.locator('input[name=expiry]').fill('2030-01-01');
  await form
    .locator('input[name=reason]')
    .fill('QA entrada física de dez ML pela interface');
  const entered = page.waitForResponse(
    (r) =>
      r.url().endsWith('/inventory/movements') &&
      r.request().method() === 'POST',
  );
  await form
    .getByRole('button', {
      name: 'Registrar movimento de estoque',
      exact: true,
    })
    .click();
  must((await entered).status() === 201, 'STOCK_ENTRY_UI');
  let data = await call(owner, 'get', '/operations/inventory');
  must(
    data.products.find((p) => p.id === product.id).stockMilli === 10000,
    'ENTRY_BALANCE',
  );
  await call(
    accountant,
    'post',
    '/operations/inventory/movements',
    {
      productId: product.id,
      type: 'ENTRY',
      quantityMilli: 1,
      reason: 'QA contador somente leitura',
      idempotencyKey: randomUUID(),
    },
    403,
  );
  must(
    (await call(accountant, 'get', '/operations/inventory')).products.some(
      (p) => p.id === product.id,
    ),
    'ACCOUNTANT_READ',
  );
  must(
    !(await call(other, 'get', '/operations/inventory')).products.some(
      (p) => p.id === product.id,
    ),
    'TENANT_STOCK_LEAK',
  );
  results.push({
    name: 'mobile_lot_entry_existing_product_accountant_read_only_and_tenant_isolation',
    status: 'PASS',
  });
  const materialSummary = page
    .locator('summary')
    .filter({ hasText: 'Materiais utilizados por serviço' })
    .first();
  await materialSummary.click();
  const materialDetails = materialSummary.locator('xpath=..');
  await expect(materialDetails.locator('select')).toBeVisible();
  const inventoryData = await call(owner, 'get', '/operations/inventory');
  must(
    inventoryData.services.some((s) => s.id === f.service.id),
    'SERVICE_NOT_RETURNED_BY_API',
  );
  await materialDetails
    .getByLabel('Serviço a configurar', { exact: true })
    .selectOption(f.service.id);
  await materialDetails
    .getByRole('button', { name: 'Adicionar material ao serviço', exact: true })
    .click();
  await materialDetails
    .getByLabel('Produto do material', { exact: true })
    .last()
    .selectOption(product.id);
  await materialDetails
    .getByLabel('Quantidade por atendimento', { exact: true })
    .last()
    .fill('0.25');
  await materialDetails
    .getByLabel('Motivo da alteração dos materiais', { exact: true })
    .fill('QA receita real de um quarto de ML');
  const recipe = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/inventory/services/${f.service.id}/materials`) &&
      r.request().method() === 'POST',
  );
  await materialDetails
    .getByRole('button', { name: 'Salvar materiais do serviço', exact: true })
    .click();
  must((await recipe).status() === 201, 'RECIPE_UI');
  const customer = (await call(owner, 'get', '/booking/customers')).find(
    (c) => c.email === f.activatedClient.email,
  );
  let board = await call(owner, 'get', '/operations/board');
  if (!board.cash)
    await call(owner, 'post', '/operations/cash/open', { openingCents: 0 });
  const sale = await call(owner, 'post', '/operations/sales', {
    customerId: customer.id,
    idempotencyKey: randomUUID(),
  });
  await call(owner, 'post', `/operations/sales/${sale.id}/lines`, {
    serviceId: f.service.id,
    professionalId: f.professional.id,
  });
  board = await call(owner, 'get', '/operations/board');
  const line = board.sales
    .find((s) => s.id === sale.id)
    .lines.find((l) => l.serviceId === f.service.id);
  const paymentCents = board.sales.find((s) => s.id === sale.id).totalCents;
  must(
    Number.isSafeInteger(paymentCents) && paymentCents > 0,
    'QA_PAYABLE_AMOUNT_REQUIRED',
  );
  // Respect the genuine club benefit already seeded; never overpay the service list price.
  await call(owner, 'post', `/operations/sales/${sale.id}/payments`, {
    idempotencyKey: randomUUID(),
    amountCents: paymentCents,
    method: 'CASH',
    reference: 'QA atendimento e consumo de estoque',
    confirmed: true,
  });
  must(
    (await call(owner, 'get', '/operations/inventory')).products.find(
      (p) => p.id === product.id,
    ).stockMilli === 10000,
    'EARLY_STOCK_CONSUMPTION',
  );
  await call(owner, 'post', `/operations/lines/${line.id}/start`, {});
  await call(owner, 'post', `/operations/lines/${line.id}/complete`, {});
  await call(owner, 'post', `/operations/sales/${sale.id}/finalize`, {});
  await call(owner, 'post', `/operations/sales/${sale.id}/finalize`, {});
  data = await call(owner, 'get', '/operations/inventory');
  must(
    data.products.find((p) => p.id === product.id).stockMilli === 9750,
    'STOCK_RECIPE_CONSUMPTION',
  );
  must(
    data.movements.filter(
      (m) => m.lot.productId === product.id && m.quantityMilli < 0,
    ).length === 1,
    'DUPLICATE_CONSUMPTION',
  );
  results.push({
    name: 'recipe_applied_once_only_at_paid_completed_sale_finalization',
    status: 'PASS',
  });
  board = await call(owner, 'get', '/operations/board');
  const stored = board.sales.find((s) => s.id === sale.id);
  await call(
    owner,
    'post',
    `/operations/receipts/${stored.payments[0].id}/refund`,
    {
      idempotencyKey: randomUUID(),
      amountCents: paymentCents,
      reason: 'QA financeiro não equivale à devolução física',
      confirmed: true,
    },
  );
  data = await call(owner, 'get', '/operations/inventory');
  must(
    data.products.find((p) => p.id === product.id).stockMilli === 9750,
    'FINANCIAL_REFUND_RESTOCKED',
  );
  const out = data.movements.find(
      (m) => m.lot.productId === product.id && m.quantityMilli === -250,
    ),
    restore = {
      quantityMilli: 250,
      reason: 'QA material previsto não utilizado retornou fisicamente',
      idempotencyKey: randomUUID(),
    };
  await call(
    owner,
    'post',
    `/operations/inventory/movements/${out.id}/restore`,
    restore,
  );
  await call(
    owner,
    'post',
    `/operations/inventory/movements/${out.id}/restore`,
    restore,
  );
  data = await call(owner, 'get', '/operations/inventory');
  must(
    data.products.find((p) => p.id === product.id).stockMilli === 10000,
    'PHYSICAL_RESTORE_BALANCE',
  );
  must(
    data.movements.filter(
      (m) => m.lot.productId === product.id && m.operation.type === 'RETURN',
    ).length === 1,
    'DUPLICATE_PHYSICAL_RETURN',
  );
  results.push({
    name: 'financial_refund_preserves_physical_stock_and_audited_return_is_idempotent',
    status: 'PASS',
  });
  await page.reload();
  await openStock(page);
  await page.locator(`[data-stock-product-id="${product.id}"]`).waitFor();
  for (const width of [320, 360, 375, 390, 430, 768, 1024, 1366]) {
    await page.setViewportSize({ width, height: 900 });
    must(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      'OWNER_INVENTORY_OVERFLOW_' + width,
    );
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: root + '/artifacts/inventory-owner-mobile.png',
    fullPage: true,
  });
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.screenshot({
    path: root + '/artifacts/inventory-owner-desktop.png',
    fullPage: true,
  });
  const ac = await context(
      {
        ignoreHTTPSErrors: true,
        storageState: await accountant.storageState(),
        viewport: { width: 390, height: 844 },
      },
      'accountant-stock-mobile',
    ),
    ap = await pageFor(ac);
  await ap.goto(p.web + '/painel/contador');
  await openStock(ap);
  await ap.locator(`[data-stock-product-id="${product.id}"]`).waitFor();
  must(
    (await ap
      .getByRole('button', { name: 'Salvar controle do produto', exact: true })
      .count()) === 0,
    'ACCOUNTANT_STOCK_WRITE_UI',
  );
  for (const width of [320, 360, 375, 390, 430, 768, 1024, 1366]) {
    await ap.setViewportSize({ width, height: 900 });
    must(
      await ap.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      'ACCOUNTANT_INVENTORY_OVERFLOW_' + width,
    );
  }
  await ap.setViewportSize({ width: 390, height: 844 });
  await ap.screenshot({
    path: root + '/artifacts/inventory-accountant-mobile.png',
    fullPage: true,
  });
  results.push({
    name: 'owner_desktop_mobile_stock_and_accountant_read_only_mobile_view',
    status: 'PASS',
  });
} catch (e) {
  results.push({ name: 'inventory_qa', status: 'FAIL', code: e.message });
  process.exitCode = 1;
} finally {
  if (ownerCtx) {
    try {
      const d = await call(ownerCtx, 'get', '/operations/inventory'),
        our = d.recipes.filter(
          (r) =>
            r.serviceId === f.service.id &&
            r.product.name.startsWith('QA Estoque '),
        );
      if (our.length)
        await call(
          ownerCtx,
          'post',
          `/operations/inventory/services/${f.service.id}/materials`,
          {
            materials: d.recipes
              .filter(
                (r) =>
                  r.serviceId === f.service.id &&
                  !r.product.name.startsWith('QA Estoque '),
              )
              .map((r) => ({
                productId: r.productId,
                quantityMilli: r.quantityMilli,
              })),
            reason: 'QA limpeza exclusiva de materiais do ensaio de estoque',
          },
        );
    } catch {
      process.exitCode = 1;
      results.push({ name: 'QA_recipe_cleanup', status: 'FAIL' });
    }
  }
  for (const c of contexts) {
    await c.request.post(p.api + '/auth/logout').catch(() => {});
    await c.tracing.stop({
      path:
        root + '/artifacts/inventory-' + labels.get(c) + '.trace.private.zip',
    });
    await c.close();
  }
  await browser?.close();
}
writeFileSync(
  root + '/inventory-smoke.json',
  JSON.stringify(
    { environment: 'EXCLUSIVE_LOCAL_QA', officialHomologation: false, results },
    null,
    2,
  ),
);
console.log(
  JSON.stringify(
    {
      environment: 'EXCLUSIVE_LOCAL_QA',
      officialHomologation: false,
      inventory:
        'exclusive QA physical fixtures; no external charges or messages',
      results,
    },
    null,
    2,
  ),
);
