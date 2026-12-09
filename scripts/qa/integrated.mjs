import {completedRscAbort} from './browser-network.mjs';
// Entire integrated QA stack lives in new private /tmp directories and a new local PG cluster.
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
  cpSync,
  existsSync,
  symlinkSync,
  openSync,
  statSync,
  realpathSync,
} from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer as httpsServer } from 'node:https';
import { request as httpRequest, createServer as httpServer } from 'node:http';
import { createRequire } from 'node:module';
import { Pool } from 'pg';
process.umask(0o077);
const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..'),
  webRoot = resolve(apiRoot, '../kalend-web');
const target = new URL(process.env.KALEND_NATIVE_PG_URL ?? ''),
  pgData = process.env.KALEND_NATIVE_PG_DATA ?? '';
if (
  process.getuid() === 0 ||
  target.hostname !== '127.0.0.1' ||
  target.username !== 'kalend_audit' ||
  Number(target.port) < 1024 ||
  !/^\/kalend_audit_ephemeral_[a-z0-9]+$/.test(target.pathname) ||
  !/^\/tmp\/kalend-native-pg-[A-Za-z0-9]+$/.test(pgData) ||
  realpathSync(pgData) !== pgData ||
  statSync(pgData).uid !== process.getuid() ||
  readFileSync(join(pgData, 'KALEND_AUDIT_EPHEMERAL'), 'utf8') !==
    target.pathname.slice(1)
)
  throw Error('EXCLUSIVE_EPHEMERAL_PG_REQUIRED');
const pool = new Pool({
  connectionString: target.href,
  options: '-c timezone=UTC',
});
if ((await pool.query('SHOW data_directory')).rows[0].data_directory !== pgData)
  throw Error('WRONG_CLUSTER');
if (
  Number(
    (
      await pool.query(
        "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'",
      )
    ).rows[0].count,
  ) !== 0
)
  throw Error('NEW_EMPTY_QA_DATABASE_REQUIRED');
const root = mkdtempSync('/tmp/kalend-qa-integrated-'),
  webCopy = join(root, 'web');
writeFileSync(join(root, 'KALEND_QA_ONLY'), target.pathname.slice(1));
const logs = join(root, 'logs'),
  artifacts = join(root, 'artifacts'),
  smtp = join(root, 'smtp');
for (const d of [logs, artifacts, smtp]) mkdirSync(d);
const children = [],
  results = [];
let proxy, apiProxy, db, browser, apiProcess, webProcess;
const technicalScenario=process.env.KALEND_QA_SCENARIO??'full';
if(!['full','plan-modules','intake','pwa-update','team-invitations','unit-foundation','unit-lifecycle','assistant'].includes(technicalScenario))throw Error('UNKNOWN_QA_SCENARIO');
const inheritedPath = process.env.PATH;
const freePort = async () => {
  const s = httpServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};
const webPort = await freePort(),
  apiPort = await freePort(),
  securePort = await freePort(),
  secureApiPort = await freePort(),
  origin = `https://localhost:${securePort}`,
  apiOrigin = `https://localhost:${secureApiPort}`;
writeFileSync(
  join(root, 'clock.private.json'),
  JSON.stringify({ mode: 'realtime' }),
);
const env = {
  KALEND_QA_CLOCK_FILE: join(root, 'clock.private.json'),
  PATH: inheritedPath,
  HOME: process.env.HOME,
  LANG: 'C.UTF-8',
  NODE_ENV: 'production',
  DOTENV_CONFIG_PATH: '/dev/null',
  DATABASE_URL: target.href,
  KALEND_NATIVE_PG_DATA: pgData,
  KALEND_NATIVE_PG_URL: target.href,
  KALEND_QA_ISOLATED: 'true',
  AUTH_JWT_SECRET: randomBytes(32).toString('hex'),
  GATEWAY_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  AUTH_ALLOWED_ORIGINS: origin,
  AUTH_TRUSTED_PROXY_CIDRS: '127.0.0.1/32',
  HOST: '127.0.0.1',
  PORT: String(apiPort),
  NEXT_PUBLIC_API_URL: apiOrigin,
  COMMUNICATION_WORKER_ENABLED: 'false',
  COMMUNICATION_SCHEDULER_ENABLED: 'false',
  COMMUNICATION_DEV_SMTP_SANDBOX_ENABLED: 'true',
  COMMUNICATION_SMTP_HOSTS: 'smtp.qa.invalid',
  NEXT_TELEMETRY_DISABLED: '1',
  EVOLUTION_WEBHOOK_BASE_URL: apiOrigin,
  BILLING_PUBLIC_API_URL: apiOrigin,
  BILLING_PUBLIC_WEB_URL: origin,
};
function command(command, args, cwd, log, extra = {}) {
  const output = openSync(join(logs, log), 'a');
  const p = spawnSync(command, args, {
    cwd,
    env: { ...env, ...extra },
    stdio: ['ignore', output, output],
    timeout: 300000,
  });
  if (p.status !== 0 || p.error) throw Error(`QA_STEP_FAILED:${log}`);
}
function launch(command, args, cwd, log, extra = {}) {
  const output = openSync(join(logs, log), 'a');
  const p = spawn(command, args, {
    cwd,
    env: { ...env, ...extra },
    stdio: ['ignore', output, output],
  });
  children.push(p);
  return p;
}
async function ready(url) {
  for (let n = 0; n < 100; n++) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw Error('QA_SERVICE_START_FAILED');
}
try {
  command(
    process.execPath,
    [join(apiRoot, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
    apiRoot,
    'qa-migrations.log',
  );
  command(
    process.execPath,
    [join(apiRoot, 'node_modules/prisma/build/index.js'), 'generate'],
    apiRoot,
    'qa-generate.log',
  );
  command('npm', ['run', 'build'], apiRoot, 'api-build.log');
  let unitReleaseIdentities;
  if (['full','unit-lifecycle'].includes(technicalScenario)) {
    const identities=[];
    for (const [repo,paths] of [[apiRoot,['src','prisma','scripts/ops','package.json','package-lock.json']],[webRoot,['app','components','lib','public','scripts/ops','package.json','package-lock.json']]]) {
      const clean=spawnSync('git',['diff','--quiet','HEAD','--',...paths],{cwd:repo});
      const untracked=spawnSync('git',['ls-files','--others','--exclude-standard','--',...paths],{cwd:repo,encoding:'utf8'});
      const revision=spawnSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'});
      if(clean.status!==0||untracked.status!==0||untracked.stdout.split('\n').some(path=>path&&!path.split('/').includes('__pycache__'))||revision.status!==0||! /^[a-f0-9]{40}$/.test(revision.stdout.trim()))throw Error('UNIT_RELEASE_REQUIRES_COMMITTED_RUNTIME_SOURCE');
      identities.push(revision.stdout.trim());
    }
    unitReleaseIdentities=identities;
    command(process.execPath,['scripts/ops/build-identity.mjs',identities[0]],apiRoot,'unit-build-identity.log');
  }
  // Minimal source copy. Environment files, QA identities, git metadata and old builds are excluded.
  mkdirSync(webCopy);
  for (const name of ['app', 'components', 'lib', 'public', 'types'])
    if (existsSync(join(webRoot, name)))
      cpSync(join(webRoot, name), join(webCopy, name), {
        recursive: true,
        filter: (p) => !/(?:^|\/)(?:\.env[^/]*|[^/]*\.private\.[^/]+)$/.test(p),
      });
  for (const name of [
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'next-env.d.ts',
    'next.config.ts',
    'proxy.ts',
    'postcss.config.mjs',
    'eslint.config.mjs',
  ])
    if (existsSync(join(webRoot, name)))
      cpSync(join(webRoot, name), join(webCopy, name));
  symlinkSync(
    join(webRoot, 'node_modules'),
    join(webCopy, 'node_modules'),
    'dir',
  );
  command(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      join(root, 'key.pem'),
      '-out',
      join(root, 'cert.pem'),
      '-days',
      '2',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ],
    root,
    'tls.log',
  );
  const req = createRequire(join(apiRoot, 'package.json')),
    { PrismaClient } = req('@prisma/client'),
    { PrismaPg } = req('@prisma/adapter-pg'),
    bcrypt = req('bcrypt');
  db = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: target.href,
      options: '-c timezone=UTC',
    }),
  });
  const accounts = [],
    companies = [];
  const featureCodes = [
    'agenda',
    'packages',
    'gift_cards',
    'inventory',
    'booking_widget',
    'advanced_campaigns',
    'business_intelligence',
    'verified_reviews',
    'shared_resources',
    'advanced_intake',
    'multi_units',
    'ai_assistant',
  ];
  const plan = await db.plan.create({
    data: {
      name: 'QA fictício integrado',
      code: 'qa-' + randomUUID(),
      monthlyPriceCents: 10000,
      maxClients: 1000,
      maxProfessionals: 20,
      maxUnits: 3,
      features: {
        create: featureCodes.map((code) => ({
          code,
          name: code,
          enabled: true,
        })),
      },
    },
  });
  for (const label of ['A', 'B']) {
    const company = await db.company.create({
      data: {
        name: 'Empresa fictícia QA ' + label,
        slug:
          'qa-integrated-' +
          label.toLowerCase() +
          '-' +
          randomUUID().slice(0, 8),
        timezone: 'America/Sao_Paulo',
      },
    });
    companies.push({ ...company, label });
    await db.subscription.create({
      data: {
        companyId: company.id,
        planId: plan.id,
        gateway: 'MANUAL',
        environment: 'SANDBOX',
        status: 'TRIALING',
        trialEndsAt: new Date(Date.now() + 30 * 86400000),
      },
    });
    for (const role of [
      'OWNER',
      'PROFESSIONAL',
      'RECEPTIONIST',
      'ACCOUNTANT',
      'CLIENT',
    ]) {
      const password = 'Qa!2026' + randomBytes(18).toString('hex'),
        email = `qa+${label.toLowerCase()}-${role.toLowerCase()}@qa.kalend.invalid`;
      const user = await db.user.create({
        data: {
          name: `Pessoa fictícia QA ${label} ${role}`,
          email,
          passwordHash: await bcrypt.hash(password, 12),
        },
      });
      const member = await db.membership.create({
        data: { userId: user.id, companyId: company.id, role },
      });
      accounts.push({
        label: label + '_' + role,
        role,
        userId: user.id,
        email,
        password,
        companyId: company.id,
        membershipId: member.id,
      });
      if (role === 'PROFESSIONAL')
        await db.professionalProfile.create({
          data: {
            companyId: company.id,
            membershipId: member.id,
            displayName: 'Profissional fictício QA ' + label,
            availability: {
              create: Array.from({ length: 7 }, (_, weekday) => ({
                weekday,
                startMinute: 540,
                endMinute: 1080,
              })),
            },
          },
        });
      if (role === 'CLIENT')
        await db.customerProfile.create({
          data: {
            companyId: company.id,
            userId: user.id,
            name: user.name,
            email: user.email,
            phone: '+55119' + (label === 'A' ? '11111111' : '22222222'),
          },
        });
    }
    const pro = await db.professionalProfile.findFirstOrThrow({
      where: { companyId: company.id },
    });
    await db.service.create({
      data: {
        companyId: company.id,
        name: 'Serviço fictício QA ' + label,
        durationMinutes: 30,
        priceCents: 3000,
        professionalLinks: { create: { professionalId: pro.id } },
      },
    });
  }
  const password = 'Qa!2026' + randomBytes(18).toString('hex'),
    email = 'qa+super-admin@qa.kalend.invalid';
  const admin = await db.user.create({
    data: {
      name: 'Super Admin fictício QA',
      email,
      passwordHash: await bcrypt.hash(password, 12),
      isSuperAdmin: true,
    },
  });
  accounts.push({
    label: 'SUPER_ADMIN',
    role: 'SUPER_ADMIN',
    userId: admin.id,
    email,
    password,
  });
  env.QA_COMMUNICATION_EMAIL_ALLOWLIST = [...accounts.map((a) => a.email),'qa+invited-new@qa.kalend.invalid'].join(',');
  const { SecretVault } = await import(
    pathToFileURL(join(apiRoot, 'dist/billing/secret-vault.js'))
  );
  process.env.GATEWAY_ENCRYPTION_KEY = env.GATEWAY_ENCRYPTION_KEY;
  await db.globalCommunicationProvider.create({
    data: {
      provider: 'SMTP',
      environment: 'SANDBOX',
      enabled: true,
      status: 'CONNECTED',
      lastTestStatus: 'SUCCESS',
      config: {
        host: 'smtp.qa.invalid',
        port: '587',
        secure: 'false',
        username: 'qa',
        fromEmail: 'qa+sender@qa.kalend.invalid',
        fromName: 'Kalend QA',
        emailProvider: 'CUSTOM',
      },
      credentialsEncrypted: new SecretVault().encrypt(
        JSON.stringify({ password: 'qa-unused-sink' }),
        'communication:GLOBAL:SMTP:SANDBOX:credentials',
      ),
    },
  });
  // Seed existing domains through their actual transactional services, never fabricate external settlements.
  const { EntitlementsService } = await import(
    pathToFileURL(join(apiRoot, 'dist/billing/entitlements.service.js'))
  );
  const { OperationsService } = await import(
    pathToFileURL(join(apiRoot, 'dist/operations/operations.service.js'))
  );
  const { InventoryService } = await import(
    pathToFileURL(join(apiRoot, 'dist/operations/inventory.service.js'))
  );
  const { PackagesService } = await import(
    pathToFileURL(join(apiRoot, 'dist/operations/packages.service.js'))
  );
  const { GiftCardsService } = await import(
    pathToFileURL(join(apiRoot, 'dist/operations/gift-cards.service.js'))
  );
  const { LoyaltyService } = await import(
    pathToFileURL(join(apiRoot, 'dist/operations/loyalty.service.js'))
  );
  const { BookingsService } = await import(
    pathToFileURL(join(apiRoot, 'dist/bookings/bookings.service.js'))
  );
  const ents = new EntitlementsService(db),
    ops = new OperationsService(db, ents),
    inventory = new InventoryService(db, ops, ents),
    packages = new PackagesService(db, ops, ents),
    gifts = new GiftCardsService(db, ops, ents, new SecretVault()),
    bookings = new BookingsService(db, ents);
  for (const company of companies) {
    const owner = accounts.find(
        (a) => a.companyId === company.id && a.role === 'OWNER',
      ),
      client = accounts.find(
        (a) => a.companyId === company.id && a.role === 'CLIENT',
      );
    const actor = {
      companyId: company.id,
      userId: owner.userId,
      membershipId: owner.membershipId,
      role: 'OWNER',
    };
    const service = await db.service.findFirstOrThrow({
        where: { companyId: company.id },
      }),
      pro = await db.professionalProfile.findFirstOrThrow({
        where: { companyId: company.id },
      }),
      customer = await db.customerProfile.findFirstOrThrow({
        where: { companyId: company.id, userId: client.userId },
      });
    const product = await ops.createProduct(actor, {
      name: 'Material fictício QA ' + company.label,
      priceCents: 1000,
    });
    await inventory.configure(actor, product.id, {
      stockManaged: true,
      minimumMilli: 1000,
      costCents: 200,
      priceCents: 1000,
      unit: 'ML',
      reason: 'Fixture física exclusiva QA',
    });
    await inventory.move(actor, {
      productId: product.id,
      type: 'ENTRY',
      quantityMilli: 10000,
      lotCode: 'Lote fictício QA',
      expiresOn: '2028-12-31',
      reason: 'Carga inicial exclusiva QA',
      idempotencyKey: randomUUID(),
    });
    await inventory.recipe(actor, service.id, {
      materials: [{ productId: product.id, quantityMilli: 250 }],
      reason: 'Receita fictícia QA',
    });
    await new LoyaltyService(db, ops).configure(actor, {
      enabled: true,
      spendCents: 100,
      points: 1,
      minPaidCents: 100,
      referralPoints: 10,
    });
    await ops.cashOpen(actor, { openingCents: 1000 });
    const pay = async (sale) => {
      await ops.receive(actor, sale.id, {
        idempotencyKey: randomUUID(),
        amountCents: sale.totalCents,
        method: 'CASH',
        confirmed: true,
        reference: 'Recebimento manual FICTÍCIO em banco QA isolado',
      });
      await ops.finalize(actor, sale.id);
    };
    const definition = await packages.create(actor, {
      name: 'Pacote fictício QA',
      description: 'Oferta exclusiva QA',
      terms: 'Sem valor comercial',
      priceCents: 9000,
      validityDays: 60,
      services: [
        { serviceId: service.id, sessions: 3, professionalIds: [pro.id] },
      ],
    });
    await pay(
      await packages.sell(actor, {
        definitionId: definition.id,
        customerId: customer.id,
        idempotencyKey: randomUUID(),
      }),
    );
    const club = await packages.create(actor, {
      name: 'Clube fictício QA',
      description: 'Ciclo manual QA',
      terms: 'Sem cobrança externa',
      kind: 'CLUB',
      cycleMonths: 1,
      discountBps: 1000,
      loyaltyBonusPoints: 10,
      priceCents: 5000,
      validityDays: 30,
      services: [],
    });
    await pay(
      await packages.sell(actor, {
        definitionId: club.id,
        customerId: customer.id,
        idempotencyKey: randomUUID(),
      }),
    );
    await pay(
      await gifts.sell(actor, {
        customerId: customer.id,
        recipientId: customer.id,
        amountCents: 10000,
        validityDays: 60,
        message: 'Cartão fictício sem valor comercial',
        idempotencyKey: randomUUID(),
      }),
    );
    const start = new Date(Date.now() + 7 * 86400000);
    start.setUTCHours(15, 0, 0, 0);
    const request = await bookings.request(
      company.slug,
      {
        idempotencyKey: randomUUID(),
        termsAccepted: true,
        customer: {
          name: customer.name,
          email: customer.email,
          phone: customer.phone,
        },
        items: [
          {
            serviceId: service.id,
            professionalId: pro.id,
            startsAt: start.toISOString(),
          },
        ],
      },
      0,
      client.userId,
    );
    await bookings.decide(company.id, request.id, 'CONFIRMED');
    await ops.openSale(actor, {
      bookingRequestId: request.id,
      idempotencyKey: randomUUID(),
    });
  }
  const identities = {
    environment: 'EXCLUSIVE_LOCAL_QA',
    database: target.pathname.slice(1),
    web: origin,
    api: apiOrigin,
    accounts,
    companies,
    invitedNewEmail: "qa+invited-new@qa.kalend.invalid",
  };
  writeFileSync(
    join(root, 'identities.private.json'),
    JSON.stringify(identities, null, 2),
  );
  writeFileSync(
    join(root, 'recipients.private.json'),
    JSON.stringify([...accounts.map((a) => a.email),identities.invitedNewEmail]),
  );
  writeFileSync(
    join(root, 'runtime.private.json'),
    JSON.stringify(env, null, 2),
  );
  launch(
    'python3',
    [
      join(apiRoot, 'scripts/qa/smtp-sink.py'),
      '--directory',
      smtp,
      '--recipients',
      join(root, 'recipients.private.json'),
      '--lifetime',
      '0',
    ],
    root,
    'smtp.log',
  );
  for (
    let i = 0;
    !readFileSync(join(logs, 'smtp.log'), 'utf8').includes(
      'QA_SMTP_READY_LOOPBACK_1025',
    );
    i++
  ) {
    if (i > 40) throw Error('QA_SMTP_NOT_READY');
    await new Promise((r) => setTimeout(r, 100));
  }
  command('npm', ['run', 'build', '--', '--webpack'], webCopy, 'web-build.log');
  if(unitReleaseIdentities)writeFileSync(join(webCopy,'.next/kalend-release.json'),JSON.stringify({revision:unitReleaseIdentities[1],unitScopeVersion:1}));
  apiProcess = launch(
    process.execPath,
    [
      '--require',
      join(apiRoot, 'scripts/qa/clock.cjs'),
      join(apiRoot, 'dist/main.js'),
    ],
    root,
    'api.log',
  );
  webProcess = launch(
    process.execPath,
    [
      join(webRoot, 'node_modules/next/dist/bin/next'),
      'start',
      '--hostname',
      '127.0.0.1',
      '--port',
      String(webPort),
    ],
    webCopy,
    'web.log',
  );
  await ready(`http://127.0.0.1:${apiPort}/health`);
  await ready(`http://127.0.0.1:${webPort}/`);
  function bridge(port) {
    return httpsServer(
      {
        key: readFileSync(join(root, 'key.pem')),
        cert: readFileSync(join(root, 'cert.pem')),
      },
      (request, response) => {
        const upstream = httpRequest(
          {
            hostname: '127.0.0.1',
            port,
            path: request.url,
            method: request.method,
            headers: {
              ...request.headers,
              'x-forwarded-proto': 'https',
              'x-forwarded-for': '127.0.0.1',
            },
          },
          (r) => {
            response.writeHead(r.statusCode, r.headers);
            r.pipe(response);
          },
        );
        response.on('close', () => upstream.destroy());
        request.on('aborted', () => upstream.destroy());
        upstream.on('error', () => {
          if (!response.headersSent) response.writeHead(502);
          response.end();
        });
        request.pipe(upstream);
      },
    );
  }
  proxy = bridge(webPort);
  apiProxy = bridge(apiPort);
  await new Promise((r) => proxy.listen(securePort, '127.0.0.1', r));
  await new Promise((r) => apiProxy.listen(secureApiPort, '127.0.0.1', r));
  if (process.argv.includes('--serve')) {
    console.log(
      JSON.stringify({
        mode: 'QA_READY_PRIVATE',
        root,
        web: origin,
        identities: 'identities.private.json',
        credentialsPrinted: false,
      }),
    );
    await new Promise((r) => {
      process.once('SIGINT', r);
      process.once('SIGTERM', r);
    });
  } else {
    const { chromium } = createRequire(join(webRoot, 'package.json'))(
      '@playwright/test',
    );
    browser = await chromium.launch({
      headless: true,
      executablePath: '/usr/bin/google-chrome',
      args: ['--no-sandbox', '--ignore-certificate-errors'],
    });
    for (const account of accounts.filter(
      (a) => a.label.startsWith('A_') || a.role === 'SUPER_ADMIN',
    )) {
      const context = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 390, height: 844 },
      });
      await context.tracing.start({ screenshots: true, snapshots: true });
      const page = await context.newPage();
      const failures = [],
        observations = [];
      let closing = false;
      const networkChecks=[],networkFacts=[];
      page.on('pageerror', (e) =>
        failures.push({ kind: 'pageerror', name: e.name }),
      );
      page.on('console', (m) => {
        if (m.type() === 'error') {
          const expected =
            m.text().includes('401') && m.location().url?.includes('/auth/');
          (expected ? observations : failures).push({
            kind: expected ? 'anonymous-auth-rejected' : 'console-error',
            category: m.text().includes('Content Security Policy')
              ? 'CSP'
              : m.text().includes('SSL certificate')
                ? 'QA_CERTIFICATE'
                : (m.text().match(/status of (\d+)/)?.[1] ?? 'OTHER'),
          });
        }
      });
      page.on('requestfailed', (r) => {
        const aborted = r.failure()?.errorText === 'net::ERR_ABORTED';
        const prefetch = r.headers()['next-router-prefetch'] === '1' || r.headers()['purpose'] === 'prefetch';
        const teardown = aborted && (closing || prefetch);
        if(teardown){observations.push({kind:'teardown-abort',path:new URL(r.url()).pathname});return;}
        const fact={aborted,rsc:r.headers().rsc==='1',method:r.method(),path:new URL(r.url()).pathname,sameWebOrigin:new URL(r.url()).origin===origin,status:0};
        networkFacts.push(fact);
        networkChecks.push(r.response().then(response=>{fact.status=response?.status()??0;}).catch(()=>{}));
      });
      await context.route('**/*', async (route) => {
        if ([origin, apiOrigin].includes(new URL(route.request().url()).origin))
          await route.continue();
        else {
          failures.push({ kind: 'external-request-blocked' });
          await route.abort();
        }
      });
      await page.goto(origin);
      await page.getByLabel('E-mail', { exact: true }).fill(account.email);
      await page.getByLabel('Senha', { exact: true }).fill(account.password);
      await page.getByRole('button', { name: 'Entrar', exact: true }).click();
      const destination =
        account.role === 'SUPER_ADMIN'
          ? '/super-admin'
          : `/painel/${{ OWNER: 'proprietario', PROFESSIONAL: 'profissional', RECEPTIONIST: 'recepcionista', ACCOUNTANT: 'contador', CLIENT: 'cliente' }[account.role]}`;
      await page.waitForURL('**' + destination, { timeout: 20000 });
      await page
        .getByRole('heading', {
          level: 1,
          name: {
            OWNER: 'Painel do proprietário',
            PROFESSIONAL: 'Solicitações de agendamento',
            RECEPTIONIST: 'Solicitações de agendamento',
            ACCOUNTANT: 'Financeiro operacional',
            CLIENT: 'Meus agendamentos',
            SUPER_ADMIN: 'Visão geral da plataforma',
          }[account.role],
          exact: true,
        })
        .waitFor({ state: 'attached', timeout: 15000 });
      const me = await context.request.get(apiOrigin + '/auth/me');
      if (!me.ok() || (await me.json()).user.id !== account.userId)
        throw Error('BROWSER_AUTH_IDENTITY_MISMATCH');
      if (
        await page
          .getByRole('button', { name: 'Entrar', exact: true })
          .isVisible()
      )
        throw Error('BROWSER_LOGIN_REMAINED_VISIBLE');
      await page.screenshot({
        path: join(artifacts, account.label + '.png'),
        fullPage: true,
      });
      await context.storageState({
        path: join(artifacts, account.label + '.state.private.json'),
      });
      await Promise.all(networkChecks);
      for(const fact of networkFacts){
        if(completedRscAbort(fact,destination,true))observations.push({kind:'completed-rsc-abort',path:fact.path,status:fact.status});
        else failures.push({kind:'network',path:fact.path,status:fact.status,aborted:fact.aborted,rsc:fact.rsc});
      }
      results.push({
        role: account.role,
        frontendAuthenticated: true,
        apiIdentityMatched: true,
        destination,
        failures: structuredClone(failures),
        observations,
      });
      closing = true;
      await context.tracing.stop({
        path: join(artifacts, account.label + '.trace.private.zip'),
      });
      await context.close();
    }
    if(technicalScenario==='full'){
    const {runTeamSmoke}=await import('./team.mjs');
    await runTeamSmoke(root);
    const {runWidgetSmoke}=await import('./widget.mjs');
    await runWidgetSmoke(root);
    const {runCampaignSmoke}=await import('./campaigns.mjs');
    await runCampaignSmoke(root);
    const {runIntelligenceSmoke}=await import('./intelligence.mjs');
    await runIntelligenceSmoke(root);
    const {runReviewSmoke}=await import('./reviews.mjs');
    await runReviewSmoke(root);
    const {runResourceSmoke}=await import('./resources.mjs');
    await runResourceSmoke(root);
    const {runIntakeSmoke}=await import('./intake.mjs');
    await runIntakeSmoke(root);
    }
    if(technicalScenario==='intake'){const {runIntakeSmoke}=await import('./intake.mjs');await runIntakeSmoke(root);}
    if(['full','plan-modules'].includes(technicalScenario)){
    const {runPlanModulesSmoke}=await import('./plan-modules.mjs');
    await runPlanModulesSmoke(root);
    }
    if(['full','pwa-update'].includes(technicalScenario)){const {runPwaUpdateSmoke}=await import('./pwa-update.mjs');await runPwaUpdateSmoke(root);}
    if(['full','team-invitations'].includes(technicalScenario)){const {runTeamInvitationsSmoke}=await import('./team-invitations.mjs');await runTeamInvitationsSmoke(root);}
    if(['full','unit-foundation'].includes(technicalScenario)){const {runUnitFoundationSmoke}=await import('./unit-foundation.mjs');await runUnitFoundationSmoke(root);}
    if(['full','unit-lifecycle'].includes(technicalScenario)){
      const {attestLocalUnitRelease}=await import('./unit-release-attestation.mjs');
      await attestLocalUnitRelease({db,env,root,apiRoot,webCopy,apiPort,webPort,apiProcess,webProcess});
      const {runUnitLifecycleSmoke}=await import('./unit-lifecycle.mjs');await runUnitLifecycleSmoke(root);
    }
    if(['full','assistant'].includes(technicalScenario)){const {runAssistantSmoke}=await import('./assistant.mjs');await runAssistantSmoke(root);}
    const recoveryContext = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 390, height: 844 },
      }),
      recoveryPage = await recoveryContext.newPage();
    await recoveryContext.route('**/*', async (r) =>
      [origin, apiOrigin].includes(new URL(r.request().url()).origin)
        ? r.continue()
        : r.abort(),
    );
    const owner = accounts.find((a) => a.label === 'A_OWNER');
    await recoveryPage.goto(origin + '/recuperar-senha');
    await recoveryPage
      .getByLabel('E-mail cadastrado', { exact: true })
      .fill(owner.email);
    await recoveryPage
      .getByRole('button', { name: 'Solicitar recuperação', exact: true })
      .click();
    await recoveryPage
      .getByRole('status')
      .filter({ hasText: 'Se a conta' })
      .waitFor();
    command(
      process.execPath,
      [join(apiRoot, 'scripts/qa/dispatch-recovery.mjs')],
      root,
      'recovery-dispatch.log',
    );
    const messages = readdirSync(smtp).filter((n) => n.endsWith('.eml')).map(name=>readFileSync(join(smtp,name),'utf8').replace(/=\r?\n/g,'').replace(/=([A-F0-9]{2})/g,(_,c)=>String.fromCharCode(parseInt(c,16)))).filter(content=>content.includes('/recuperar-senha#token='));
    if (messages.length !== 1) throw Error('SMTP_RECOVERY_CAPTURE_COUNT');
    const content=messages[0];
    const link = content.match(
      /https:\/\/localhost:\d+\/recuperar-senha#token=[A-Za-z0-9_-]{43}/,
    )?.[0];
    if (!link || !link.startsWith(origin + '/'))
      throw Error('SMTP_RECOVERY_LINK_MISSING');
    await recoveryPage.goto(link);
    await recoveryPage
      .getByLabel('Nova senha', { exact: true })
      .fill('Qa-New-password-2026!');
    await recoveryPage
      .getByLabel('Confirmar nova senha', { exact: true })
      .fill('Qa-New-password-2026!');
    await recoveryPage
      .getByRole('button', { name: 'Salvar nova senha', exact: true })
      .click();
    await recoveryPage
      .getByRole('status')
      .filter({ hasText: 'Senha atualizada' })
      .waitFor();
    const expired =
      (await db.authSession.count({
        where: { userId: owner.userId, revokedAt: null },
      })) === 0;
    if (!expired) throw Error('RESET_DID_NOT_REVOKE_SESSIONS');
    await recoveryContext.close();
    results.push({
      role: 'PASSWORD_RECOVERY',
      frontendReset: true,
      smtpCaptured: true,
      providerAccepted: true,
      externalDelivery: false,
      sessionsRevoked: true,
      failures: [],
    });
    writeFileSync(
      join(root, 'smoke.json'),
      JSON.stringify(
        {
          environment: 'EXCLUSIVE_LOCAL_QA',
          technicalScenario,
          modulesExecuted:technicalScenario==='full'?['team','widget','campaigns','intelligence','reviews','resources','intake','plan-modules','pwa-update','team-invitations','unit-foundation','unit-lifecycle','assistant']:[technicalScenario],
          results,
          officialHomologation: false,
        },
        null,
        2,
      ),
    );
    if (results.some((r) => r.failures.length))
      throw Error('BROWSER_FAILURES_RECORDED');
    console.log(
      JSON.stringify({
        mode: 'INTEGRATED_TECHNICAL_SMOKE',
      technicalScenario,
        passed: results.length,
        root,
        officialHomologation: false,
      }),
    );
  }
} catch (error) {
  writeFileSync(
    join(root, 'failure.json'),
    JSON.stringify(
      {
        step: String(error.message).replace(
          /postgres(?:ql)?:\/\/[^\s]+/g,
          '[REDACTED]',
        ),
        results,
      },
      null,
      2,
    ),
  );
  console.error(
    JSON.stringify({
      mode: 'QA_FAILED',
      root,
      code: String(error.message).startsWith('QA_STEP_FAILED:')
        ? error.message
        : 'SEE_PRIVATE_FAILURE',
    }),
  );
  process.exitCode = 1;
} finally {
  if(process.exitCode===1&&process.env.KALEND_QA_KEEP_FAILURE==='true'&&proxy&&apiProxy){
    console.log(JSON.stringify({mode:'QA_FAILURE_DIAGNOSTIC_SERVING',root,officialHomologation:false}));
    await new Promise(r=>{process.once('SIGINT',r);process.once('SIGTERM',r);});
  }
  await browser?.close();
  if (proxy) proxy.closeAllConnections();
  if (apiProxy) apiProxy.closeAllConnections();
  await new Promise((r) => (proxy ? proxy.close(r) : r()));
  await new Promise((r) => (apiProxy ? apiProxy.close(r) : r()));
  for (const child of children) child.kill('SIGTERM');
  await Promise.all(
    children.map(
      (p) =>
        new Promise((r) => {
          if (p.exitCode !== null) return r();
          p.once('exit', r);
          setTimeout(() => {
            p.kill('SIGKILL');
            r();
          }, 5000).unref();
        }),
    ),
  );
  await db?.$disconnect();
  await pool.end();
}
