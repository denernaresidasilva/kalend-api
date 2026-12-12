import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const api = 'https://api-dev.kalend.tech';
const web = 'https://dev.kalend.tech';
const accessCookie = '__Host-kalend_access';
const qaEmail = /^qa\+[^@]+@qa\.kalend\.invalid$/;
const qaCompany = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const runtimeInputs = [
  'BILLING_PUBLIC_API_URL',
  'BILLING_RETURN_URL',
  'CLUB_RETURN_URL',
  'CLUB_SANDBOX_CHECKOUT',
  'EVOLUTION_API_KEY',
  'EVOLUTION_WEBHOOK_BASE_URL',
  'QA_COMMUNICATION_ENABLED',
  'QA_COMMUNICATION_COMPANY_IDS',
  'QA_COMMUNICATION_QUARANTINED_COMPANY_IDS',
  'QA_COMMUNICATION_EMAIL_ALLOWLIST',
  'QA_COMMUNICATION_PHONE_ALLOWLIST',
  'QA_COMMUNICATION_PUSH_SUBSCRIPTION_IDS',
  'COMMUNICATION_DEV_SMTP_SANDBOX_ENABLED',
];

const environment = (value) =>
  ['SANDBOX', 'DEV', 'PRODUCTION'].includes(value) ? value : null;
const approvedCallback = (value, path) => {
  try {
    return typeof value === 'string' && new URL(value).href === api + path;
  } catch {
    return false;
  }
};

export async function inspectOfficialQa(env = process.env, fetcher = fetch) {
  async function get(origin, path, access) {
    try {
      const response = await fetcher(origin + path, {
        method: 'GET',
        redirect: 'error',
        cache: 'no-store',
        headers: access ? { cookie: accessCookie + '=' + access } : {},
        signal: AbortSignal.timeout(6000),
      });
      return {
        http: response.status,
        data: response.ok ? await response.json() : null,
      };
    } catch {
      return { http: null, data: null };
    }
  }

  async function session(access) {
    // An access-cookie value only. Never accept an arbitrary Cookie header.
    if (!access || !/^[A-Za-z0-9._~-]{1,4096}$/.test(access))
      return { http: null, data: null };
    return get(api, '/auth/me', access);
  }

  const adminAccess = env.KALEND_QA_ADMIN_ACCESS;
  const ownerAccess = env.KALEND_QA_OWNER_ACCESS;
  const companyId = env.KALEND_QA_COMPANY_ID;
  const [apiHealth, webHealth, admin, owner] = await Promise.all([
    get(api, '/health'),
    get(web, '/health'),
    session(adminAccess),
    qaCompany.test(companyId ?? '') ? session(ownerAccess) : null,
  ]);
  const adminVerified =
    admin.data?.systemRole === 'SUPER_ADMIN' &&
    admin.data?.user?.isSuperAdmin === true;
  const ownerVerified =
    owner?.data?.systemRole === 'USER' &&
    owner.data.selectedCompanyId === companyId &&
    qaEmail.test(owner.data.user?.email ?? '') &&
    Array.isArray(owner.data.memberships) &&
    owner.data.memberships.some(
      (item) => item.role === 'OWNER' && item.company?.id === companyId,
    ) === true;
  const [gateways, providers, club, push] = await Promise.all([
    adminVerified
      ? get(api, '/payment-gateways', adminAccess)
      : get(api, '/payment-gateways'),
    adminVerified
      ? get(api, '/communication/providers', adminAccess)
      : get(api, '/communication/providers'),
    ownerVerified
      ? get(api, '/operations/client-subscriptions/gateway', ownerAccess)
      : get(api, '/operations/client-subscriptions/gateway'),
    ownerVerified
      ? get(api, '/communication/push/public-config', ownerAccess)
      : get(api, '/communication/push/public-config'),
  ]);
  const gatewaysByName = Array.isArray(gateways.data) ? gateways.data : [];
  const providersByName = Array.isArray(providers.data) ? providers.data : [];
  const billing = (name, path) => {
    const row = gatewaysByName.find((item) => item?.gateway === name);
    return row
      ? {
          enabled: row.enabled === true,
          environment: environment(row.environment),
          credentialsPresent: row.configured === true,
          secretPresent: row.webhookConfigured === true,
          devCallback: approvedCallback(row.webhookUrl, path),
          previouslyValidated:
            row.status === 'CONNECTED' && Boolean(row.lastValidatedAt),
        }
      : null;
  };
  const provider = (name) => {
    const row = providersByName.find((item) => item?.provider === name);
    return row
      ? {
          enabled: row.enabled === true,
          environment: environment(row.environment),
          configured: row.configured === true,
          connected: row.status === 'CONNECTED',
          localSmtpSandbox: row.status === 'DEV_SANDBOX_CONFIGURED',
        }
      : null;
  };
  const summarizeHealth = ({ http, data }) => ({
    http,
    ok: data?.status === 'ok',
    revision: /^[a-f0-9]{40}$/.test(data?.revision ?? '')
      ? data.revision
      : null,
  });

  return {
    health: {
      api: summarizeHealth(apiHealth),
      web: summarizeHealth(webHealth),
    },
    environmentPresenceInCaller: Object.fromEntries(
      runtimeInputs.map((name) => [name, Boolean(env[name]?.trim())]),
    ),
    authenticated: { superAdmin: adminVerified, qaOwner: ownerVerified },
    http: {
      gateways: gateways.http,
      providers: providers.http,
      club: club.http,
      push: push.http,
    },
    mercadoPago: billing('MERCADO_PAGO', '/webhooks/mercado-pago'),
    asaas: billing('ASAAS', '/webhooks/asaas'),
    club:
      ownerVerified && club.data
        ? {
            environment: environment(club.data.environment),
            credentialsPresent: club.data.configured === true,
            secretPresent: club.data.webhookSecretConfigured === true,
            recurringEnabled: club.data.recurringEnabled === true,
          }
        : null,
    communication: {
      evolution: provider('EVOLUTION'),
      smtp: provider('SMTP'),
      gmail: provider('GMAIL'),
      push: provider('PUSH_PENDING'),
      qaPushConfigurationAccessible: ownerVerified && push.http === 200,
      qaPushSandboxAvailable:
        ownerVerified &&
        push.data?.available === true &&
        push.data.environment === 'SANDBOX',
    },
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  console.log(JSON.stringify(await inspectOfficialQa(), null, 2));
