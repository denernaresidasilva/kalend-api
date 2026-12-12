import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectOfficialQa } from '../qa/official-readiness.mjs';

const company = '12345678-1234-4123-8123-123456789abc';
const origins = ['https://api-dev.kalend.tech', 'https://dev.kalend.tech'];

test('anonymous probes use only fixed DEV origins, reject redirects and do not infer missing config', async () => {
  const seen = [];
  const report = await inspectOfficialQa(
    { API_URL: 'https://api.kalend.tech', EVOLUTION_API_KEY: 'secret-canary' },
    async (url, opts) => {
      const parsed = new URL(url);
      assert.ok(origins.includes(parsed.origin));
      assert.equal(opts.method, 'GET');
      assert.equal(opts.redirect, 'error');
      assert.deepEqual(opts.headers, {});
      seen.push(parsed.pathname);
      return parsed.pathname === '/health'
        ? Response.json({ status: 'ok', revision: 'a'.repeat(40) })
        : Response.json({ leakedCanary: 'secret-canary' }, { status: 401 });
    },
  );
  assert.equal(seen.length, 6);
  assert.equal(report.mercadoPago, null);
  assert.equal(report.environmentPresenceInCaller.EVOLUTION_API_KEY, true);
  assert.equal(report.http.gateways, 401);
  assert.doesNotMatch(JSON.stringify(report), /secret-canary/);
});

test('authenticated metadata is allowlisted and the QA owner must match the selected company', async () => {
  const report = await inspectOfficialQa(
    {
      KALEND_QA_ADMIN_ACCESS: 'admin-secret',
      KALEND_QA_OWNER_ACCESS: 'owner-secret',
      KALEND_QA_COMPANY_ID: company,
    },
    async (url, opts) => {
      const path = new URL(url).pathname;
      const cookie = opts.headers.cookie ?? '';
      if (path === '/auth/me') {
        if (cookie.endsWith('admin-secret'))
          return Response.json({
            systemRole: 'SUPER_ADMIN',
            user: { isSuperAdmin: true },
          });
        return Response.json({
          systemRole: 'USER',
          selectedCompanyId: company,
          user: { email: 'qa+test@qa.kalend.invalid' },
          memberships: [{ role: 'OWNER', company: { id: company } }],
        });
      }
      if (path === '/payment-gateways') {
        assert.ok(cookie.endsWith('admin-secret'));
        return Response.json([
          {
            gateway: 'MERCADO_PAGO',
            configured: true,
            webhookConfigured: true,
            status: 'CONNECTED',
            lastValidatedAt: '2026-12-12T00:00:00Z',
            environment: 'SANDBOX',
            webhookUrl: 'https://api-dev.kalend.tech/webhooks/mercado-pago',
            token: 'response-secret',
          },
          {
            gateway: 'ASAAS',
            webhookUrl: 'https://api.kalend.tech/webhooks/asaas',
          },
        ]);
      }
      if (path === '/operations/client-subscriptions/gateway') {
        assert.ok(cookie.endsWith('owner-secret'));
        return Response.json({ configured: true, environment: 'SANDBOX' });
      }
      if (path === '/communication/push/public-config')
        return Response.json({
          available: true,
          environment: 'PRODUCTION',
          publicKey: 'response-secret',
        });
      return Response.json({});
    },
  );
  assert.equal(report.mercadoPago.devCallback, true);
  assert.equal(report.mercadoPago.previouslyValidated, true);
  assert.equal(report.asaas.devCallback, false);
  assert.equal(report.club.credentialsPresent, true);
  assert.equal(report.communication.qaPushSandboxAvailable, false);
  assert.doesNotMatch(
    JSON.stringify(report),
    /(?:response|admin|owner)-secret|qa\.kalend\.invalid|12345678/,
  );
});

test('a commercial owner session cannot read the protected tenant probes', async () => {
  const report = await inspectOfficialQa(
    {
      KALEND_QA_OWNER_ACCESS: 'owner-secret',
      KALEND_QA_COMPANY_ID: company,
    },
    async (url, opts) => {
      if (new URL(url).pathname === '/auth/me')
        return Response.json({
          systemRole: 'USER',
          selectedCompanyId: company,
          user: { email: 'commercial@example.test' },
          memberships: [{ role: 'OWNER', company: { id: company } }],
        });
      assert.equal(opts.headers.cookie, undefined);
      return Response.json({}, { status: 401 });
    },
  );
  assert.equal(report.authenticated.qaOwner, false);
  assert.equal(report.club, null);
});
