import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { Pool } from 'pg';
import { nativeTarget } from './support/native-postgres.js';

const { connectionString, directory } = nativeTarget();
const pool = new Pool({ connectionString });
const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
});

beforeAll(async () => {
  if (
    (await pool.query('SHOW data_directory')).rows[0].data_directory !==
    directory
  )
    throw Error('WRONG_CLUSTER');
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  for (const name of (await readdir('prisma/migrations')).sort())
    if (name !== 'migration_lock.toml')
      await pool.query(
        await readFile(`prisma/migrations/${name}/migration.sql`, 'utf8'),
      );
}, 120000);

afterAll(async () => {
  await db.$disconnect();
  await pool.end();
});

it('persists service billing credentials per company, separate from SaaS gateways', async () => {
  const [first, second] = await Promise.all([
    db.company.create({ data: { name: 'Merchant QA A', slug: randomUUID() } }),
    db.company.create({ data: { name: 'Merchant QA B', slug: randomUUID() } }),
  ]);
  await db.clientServiceGatewayConfiguration.create({
    data: {
      companyId: first.id,
      environment: 'SANDBOX',
      credentialsEncrypted: 'ciphertext-company-a',
      webhookSecretEncrypted: 'ciphertext-webhook-a',
      status: 'PENDING_VALIDATION',
    },
  });
  const [a, b, platformGateway] = await Promise.all([
    db.clientServiceGatewayConfiguration.findUnique({
      where: { companyId: first.id },
    }),
    db.clientServiceGatewayConfiguration.findUnique({
      where: { companyId: second.id },
    }),
    db.gatewayConfiguration.findUnique({ where: { gateway: 'MERCADO_PAGO' } }),
  ]);
  expect(a?.credentialsEncrypted).toBe('ciphertext-company-a');
  expect(b).toBeNull();
  expect(platformGateway).toBeNull();
  await expect(
    pool.query(
      `INSERT INTO "ClientServiceGatewayConfiguration" ("companyId", "gateway", "updatedAt") VALUES ($1, 'STRIPE', now())`,
      [second.id],
    ),
  ).rejects.toMatchObject({ code: '23514' });
});
