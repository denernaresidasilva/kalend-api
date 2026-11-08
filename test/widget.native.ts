import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { nativeTarget } from './support/native-postgres.js';
import { WidgetService } from '../src/widget/widget.service.js';
import { EntitlementsService } from '../src/billing/entitlements.service.js';
const { connectionString, directory } = nativeTarget(),
  pool = new Pool({ connectionString }),
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) }),
  widget = new WidgetService(db as never, new EntitlementsService(db as never));
let a: Awaited<ReturnType<typeof fixture>>,
  b: Awaited<ReturnType<typeof fixture>>;
const input = {
  enabled: true,
  label: 'Agendar horário QA',
  color: '#2563eb',
  position: 'RIGHT',
};
async function fixture() {
  const company = await db.company.create({
    data: { name: 'Widget QA', slug: 'qa-' + randomUUID(), status: 'ACTIVE' },
  });
  const user = await db.user.create({
      data: {
        name: 'QA',
        email: randomUUID() + '@qa.invalid',
        passwordHash: 'not-login',
      },
    }),
    member = await db.membership.create({
      data: { companyId: company.id, userId: user.id, role: 'OWNER' },
    });
  const plan = await db.plan.create({
    data: {
      name: 'Widget QA',
      code: randomUUID(),
      monthlyPriceCents: 100,
      features: {
        create: { code: 'booking_widget', name: 'Widget QA', enabled: true },
      },
    },
  });
  const subscription = await db.subscription.create({
    data: {
      companyId: company.id,
      planId: plan.id,
      status: 'TRIALING',
      trialEndsAt: new Date(Date.now() + 86400000),
      gateway: 'MANUAL',
    },
  });
  return {
    company,
    plan,
    subscription,
    actor: {
      companyId: company.id,
      userId: user.id,
      membershipId: member.id,
      role: 'OWNER',
    },
  };
}
beforeAll(async () => {
  if (
    (await pool.query('SHOW data_directory')).rows[0].data_directory !==
    directory
  )
    throw Error('WRONG_CLUSTER');
  await pool.query('DROP SCHEMA public CASCADE;CREATE SCHEMA public');
  for (const name of (await readdir('prisma/migrations')).sort())
    if (name !== 'migration_lock.toml')
      await pool.query(
        await readFile(`prisma/migrations/${name}/migration.sql`, 'utf8'),
      );
  vi.stubEnv('BILLING_PUBLIC_WEB_URL', 'https://web.qa.invalid');
  vi.stubEnv('BILLING_PUBLIC_API_URL', 'https://api.qa.invalid');
}, 120000);
beforeEach(async () => {
  await pool.query(
    'TRUNCATE "Company","User","Plan","AdministrativeAudit" CASCADE',
  );
  a = await fixture();
  b = await fixture();
});
afterAll(async () => {
  await db.$disconnect();
  await pool.end();
  vi.unstubAllEnvs();
});
it('starts disabled, persists real tenant settings and generates a public booking script and QR only after activation', async () => {
  const settings = await widget.settings(a.actor);
  expect(settings.settings.enabled).toBe(false);
  await expect(widget.script(a.company.slug)).rejects.toThrow('indisponível');
  await widget.save(a.actor, input);
  const script = await widget.script(a.company.slug);
  expect(script).toContain('https://web.qa.invalid/agendar/' + a.company.slug);
  expect(script).not.toContain('passwordHash');
  const qr = await widget.qr(a.company.slug);
  expect(qr).toContain('<svg');
  expect(qr).not.toContain('<script');
  expect((await widget.settings(b.actor)).settings.enabled).toBe(false);
  expect(
    await db.administrativeAudit.count({
      where: { companyId: a.company.id, action: 'WIDGET_SETTINGS_CHANGED' },
    }),
  ).toBe(1);
});
it('rejects foreign membership, spoofed tenant inputs and invalid values without changing settings', async () => {
  await expect(
    widget.save({ ...a.actor, membershipId: b.actor.membershipId }, input),
  ).rejects.toThrow();
  await expect(
    widget.save(a.actor, { ...input, companyId: b.company.id }),
  ).rejects.toThrow();
  await expect(
    widget.save(a.actor, { ...input, color: 'url(https://evil.invalid)' }),
  ).rejects.toThrow();
  expect(await db.bookingWidgetSettings.count()).toBe(0);
  expect(await db.administrativeAudit.count()).toBe(0);
});
it('blocks the public widget on feature revocation, expired trial, administrative suspension or explicit disable', async () => {
  await widget.save(a.actor, input);
  await db.planFeature.updateMany({
    where: { planId: a.plan.id },
    data: { enabled: false },
  });
  await expect(widget.script(a.company.slug)).rejects.toThrow('indisponível');
  await expect(widget.save(a.actor, input)).rejects.toThrow();
  await db.planFeature.updateMany({
    where: { planId: a.plan.id },
    data: { enabled: true },
  });
  await db.subscription.update({
    where: { id: a.subscription.id },
    data: { trialEndsAt: new Date(Date.now() - 1000) },
  });
  await expect(widget.qr(a.company.slug)).rejects.toThrow('indisponível');
  await db.subscription.update({
    where: { id: a.subscription.id },
    data: { trialEndsAt: new Date(Date.now() + 86400000) },
  });
  await db.company.update({
    where: { id: a.company.id },
    data: { administrativeStatus: 'DISABLED' },
  });
  await expect(widget.script(a.company.slug)).rejects.toThrow('indisponível');
  await db.company.update({
    where: { id: a.company.id },
    data: { administrativeStatus: 'ACTIVE' },
  });
  await widget.save(a.actor, { ...input, enabled: false });
  await expect(widget.script(a.company.slug)).rejects.toThrow('indisponível');
});
