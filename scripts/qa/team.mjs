import { readFileSync, writeFileSync, statSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isolatedQa } from '../../dist/common/qa-isolation.js';
const { chromium, expect } = createRequire(
  new URL('../../../kalend-web/package.json', import.meta.url),
)('@playwright/test');
export async function runTeamSmoke(root) {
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
    await c.route('**/*', async (r) => {
      if (
        [identity.api, identity.web].includes(new URL(r.request().url()).origin)
      )
        await r.continue();
      else {
        failures.push('EXTERNAL_REQUEST_BLOCKED');
        await r.abort();
      }
    });
    const page = await c.newPage();
    page.on('pageerror', () => failures.push('BROWSER_ERROR_' + label));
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
    await page.waitForURL(
      '**/' +
        (account.role === 'SUPER_ADMIN'
          ? 'super-admin'
          : 'painel/' +
            { OWNER: 'proprietario', RECEPTIONIST: 'recepcionista' }[
              account.role
            ]),
    );
    const me = await c.request.get(identity.api + '/auth/me');
    if (!me.ok() || (await me.json()).user.id !== account.userId)
      throw Error('WEB_AUTH_IDENTITY_MISMATCH');
    return { c, page, account };
  }
  let owner, original, staff;
  try {
    owner = await login('A_OWNER');
    staff = identity.accounts.find((a) => a.label === 'A_RECEPTIONIST');
    const team = await owner.c.request.get(identity.api + '/team');
    if (!team.ok()) throw Error('TEAM_LIST_FAILED');
    const row = (await team.json()).members.find(
      (m) => m.id === staff.membershipId,
    );
    if (!row) throw Error('STAFF_MISSING');
    original = row.restrictedCapabilities;
    await owner.page.goto(identity.web + '/conta/configuracoes/equipe');
    await owner.page
      .getByRole('heading', { level: 1, name: 'Permissões da equipe' })
      .waitFor();
    async function policy(denied, reason) {
      const article = owner.page
        .locator('article')
        .filter({
          has: owner.page.getByRole('heading', {
            level: 2,
            name: row.user.name,
            exact: true,
          }),
        });
      for (const code of [
        'pos',
        'cash_manage',
        'refunds',
        'reports',
        'inventory',
      ])
        await article
          .locator(`input[value="${code}"]`)
          .setChecked(!denied.includes(code));
      await article.getByLabel('Motivo', { exact: true }).selectOption(reason);
      const response = owner.page.waitForResponse(
        (r) =>
          r.url().endsWith('/restrictions') && r.request().method() === 'POST',
      );
      await article
        .getByRole('button', {
          name: 'Salvar permissões de ' + row.user.name,
          exact: true,
        })
        .click();
      if ((await response).status() !== 201) throw Error('POLICY_SAVE_FAILED');
      await expect(owner.page.getByRole('status').filter({hasText:'Permissões atualizadas e registradas na auditoria.'})).toHaveText(
        'Permissões atualizadas e registradas na auditoria.',
      );
    }
    await policy(['cash_manage', 'refunds'], 'ACCESS_REVIEW');
    const receptionist = await login('A_RECEPTIONIST');
    await expect(
      receptionist.page.getByRole('button', {
        name: 'Nova comanda avulsa',
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      receptionist.page.getByRole('button', {
        name: 'Abrir caixa',
        exact: true,
      }),
    ).toHaveCount(0);
    if (
      (
        await receptionist.c.request.post(
          identity.api + '/operations/cash/open',
          { data: { openingCents: 0 } },
        )
      ).status() !== 403
    )
      throw Error('CASH_RESTRICTION_BYPASSED');
    if (
      !(
        await receptionist.c.request.get(identity.api + '/operations/board')
      ).ok()
    )
      throw Error('POS_WRONGLY_DISABLED');
    results.push({
      case: 'WEB_POLICY_AND_SEPARATE_CASH_RIGHT',
      status: 'PASS',
    });
    await policy(['pos', 'cash_manage', 'refunds'], 'SECURITY_INCIDENT');
    await receptionist.page.reload();
    await receptionist.page
      .getByRole('heading', {
        level: 1,
        name: 'Solicitações de agendamento',
        exact: true,
      })
      .waitFor();
    await expect(
      receptionist.page.getByRole('heading', {
        name: 'Atendimento e comandas',
        exact: true,
      }),
    ).toHaveCount(0);
    for (const path of ['/operations/board', '/OPERATIONS/BOARD'])
      if (
        (await receptionist.c.request.get(identity.api + path)).status() !== 403
      )
        throw Error('POS_RESTRICTION_BYPASSED');
    results.push({
      case: 'EXISTING_SESSION_POLICY_REVALIDATION',
      status: 'PASS',
    });
    const other = await login('B_OWNER');
    if (
      (
        await other.c.request.post(
          identity.api + `/team/${staff.membershipId}/restrictions`,
          { data: { restrictedCapabilities: [], reason: 'CORRECTION' } },
        )
      ).status() !== 404
    )
      throw Error('FOREIGN_MEMBERSHIP_ACCEPTED');
    results.push({ case: 'CROSS_TENANT_DENIED', status: 'PASS' });
    await policy(original, 'CORRECTION');
    const admin = await login('SUPER_ADMIN');
    await admin.page.goto(identity.web + '/super-admin/auditoria');
    await admin.page
      .getByRole('heading', {
        level: 1,
        name: 'Auditoria administrativa',
        exact: true,
      })
      .waitFor();
    await admin.page
      .getByRole('heading', {
        level: 2,
        name: 'TEAM_RESTRICTIONS_CHANGED',
        exact: true,
      })
      .first()
      .waitFor();
    if (
      (
        await owner.c.request.get(identity.api + '/administrative-audit')
      ).status() !== 403
    )
      throw Error('GLOBAL_AUDIT_DISCLOSED');
    for (const width of [320, 390, 768, 1366]) {
      await owner.page.setViewportSize({ width, height: 900 });
      if (
        !(await owner.page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ))
      )
        throw Error('TEAM_OVERFLOW_' + width);
    }
    await owner.page.screenshot({
      path: root + '/artifacts/team-owner.png',
      fullPage: true,
    });
    await admin.page.screenshot({
      path: root + '/artifacts/administrative-audit.png',
      fullPage: true,
    });
    results.push({
      case: 'GLOBAL_AUDIT_ACCESS_AND_TEAM_LAYOUT',
      status: 'PASS',
    });
    if (failures.length) throw Error('BROWSER_FAILURES');
  } catch (error) {
    results.push({
      case: 'TEAM_SMOKE',
      status: 'FAIL',
      code: String(error.message),
    });
    throw error;
  } finally {
    // Restore only this isolated test membership, retaining all immutable audit records.
    if (owner && staff && original)
      await owner.c.request
        .post(identity.api + `/team/${staff.membershipId}/restrictions`, {
          data: { restrictedCapabilities: original, reason: 'CORRECTION' },
        })
        .catch(() => {});
    for (let i = 0; i < contexts.length; i++) {
      await contexts[i].tracing.stop({
        path: root + `/artifacts/team-${i}.trace.private.zip`,
      });
      await contexts[i].close();
    }
    await browser.close();
    writeFileSync(
      root + '/team-smoke.json',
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
if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  await runTeamSmoke(process.env.KALEND_QA_ROOT ?? '');
  console.log('TEAM_LOCAL_SMOKE_PASSED');
}
