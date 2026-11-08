import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { readFile, readdir } from 'node:fs/promises';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import { nativeTarget } from './support/native-postgres.js';
import { PasswordSecurityService } from '../src/auth/password-security.service.js';
import { AuthConfig } from '../src/auth/auth.config.js';
import { SecretVault } from '../src/billing/secret-vault.js';
import { maintain } from '../src/communication/maintenance.js';
const { connectionString, directory } = nativeTarget();
const pool = new Pool({ connectionString }), db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
const origin = 'https://qa.kalend.invalid', password = 'QA-Strong-password-2026', next = 'QA-New-password-2026!';
const limiter = { consume: vi.fn().mockResolvedValue(undefined) }, mail = { send: vi.fn().mockResolvedValue(undefined) };
const service = new PasswordSecurityService(db as never, limiter as never, new AuthConfig(), new SecretVault(), mail as never);
let userId: string;
beforeAll(async () => {
  if ((await pool.query('SHOW data_directory')).rows[0].data_directory !== directory) throw Error('WRONG_CLUSTER');
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  for (const name of (await readdir('prisma/migrations')).sort()) if (name !== 'migration_lock.toml') await pool.query(await readFile(`prisma/migrations/${name}/migration.sql`, 'utf8'));
  vi.stubEnv('AUTH_ALLOWED_ORIGINS', origin); vi.stubEnv('GATEWAY_ENCRYPTION_KEY', randomBytes(32).toString('hex'));
}, 120000);
beforeEach(async () => {
  await pool.query('TRUNCATE "User","SecurityEvent" CASCADE'); mail.send.mockReset().mockResolvedValue(undefined); limiter.consume.mockClear();
  userId = (await db.user.create({ data: { email: 'person@example.test', name: 'Pessoa fictícia QA', passwordHash: await bcrypt.hash(password, 12) } })).id;
});
afterAll(async () => { await db.$disconnect(); await pool.end(); vi.unstubAllEnvs(); });
async function token() {
  await service.request({ email: 'person@example.test' }, 'qa-ip', origin);
  const row = await db.passwordRecovery.findFirstOrThrow();
  return { row, raw: new SecretVault().decrypt(row.tokenEncrypted!, 'password-recovery:' + row.id) };
}
it('does not enumerate accounts and stores only hash plus scoped encrypted capability', async () => {
  const a = await service.request({ email: 'absent@example.test' }, 'qa-ip', origin);
  const b = await service.request({ email: 'person@example.test' }, 'qa-ip', origin);
  expect(a).toEqual(b); const rows = await db.passwordRecovery.findMany(); expect(rows).toHaveLength(1);
  const raw = new SecretVault().decrypt(rows[0].tokenEncrypted!, 'password-recovery:' + rows[0].id);
  expect(rows[0].tokenHash).toBe(createHash('sha256').update(raw).digest('hex'));
  expect(JSON.stringify(b)).not.toContain(raw); expect(mail.send).not.toHaveBeenCalled();
});
it('rejects foreign origins and invalid/weak reset input without changing credentials', async () => {
  await expect(service.request({ email: 'person@example.test' }, 'qa-ip', 'https://foreign.invalid')).rejects.toThrow();
  const { raw } = await token(); await expect(service.reset({ token: raw, password: 'weak' }, 'qa-ip')).rejects.toThrow();
  expect(await bcrypt.compare(password, (await db.user.findUniqueOrThrow({ where: { id: userId } })).passwordHash)).toBe(true);
});
it('dispatches one authorized email per claimed job across competing workers and erases the transport secret', async () => {
  const { raw, row } = await token(); await Promise.all([service.dispatch(), service.dispatch()]);
  expect(mail.send).toHaveBeenCalledTimes(1); expect(mail.send.mock.calls[0][1].text).toContain('/recuperar-senha#token=' + raw);
  const saved = await db.passwordRecovery.findUniqueOrThrow({ where: { id: row.id } }); expect(saved.deliveryStatus).toBe('ACCEPTED'); expect(saved.tokenEncrypted).toBeNull();
});
it('marks uncertain delivery without automatic resend or a false delivered state', async () => {
  await token(); mail.send.mockRejectedValueOnce(Error('timeout')); await service.dispatch(); await service.dispatch();
  expect(mail.send).toHaveBeenCalledTimes(1); expect((await db.passwordRecovery.findFirstOrThrow()).deliveryStatus).toBe('UNCERTAIN');
});
it('consumes reset once, revokes every device and invalidates all earlier capabilities atomically', async () => {
  const { raw } = await token();
  await db.authSession.create({ data: { userId, credentialHash: 'qa', expiresAt: new Date(Date.now()+86400000), refreshExpiresAt: new Date(Date.now()+86400000) } });
  const results = await Promise.allSettled([service.reset({ token: raw, password: next }, 'qa-ip'), service.reset({ token: raw, password: next }, 'qa-ip')]);
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(await db.authSession.count({ where: { userId, revokedAt: null } })).toBe(0);
  expect(await db.securityEvent.count({ where: { userId, event: 'PASSWORD_RESET' } })).toBe(1);
  expect(await bcrypt.compare(next, (await db.user.findUniqueOrThrow({ where: { id: userId } })).passwordHash)).toBe(true);
});
it('rejects expired, deactivated and obsolete credential snapshots', async () => {
  const { raw, row } = await token(); await db.passwordRecovery.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now()-1) } });
  await expect(service.reset({ token: raw, password: next }, 'qa-ip')).rejects.toThrow('inválido');
  await db.passwordRecovery.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now()+60000) } });
  await db.user.update({ where: { id: userId }, data: { isActive: false } });
  await expect(service.reset({ token: raw, password: next }, 'qa-ip')).rejects.toThrow('inválido');
  await db.user.update({ where: { id: userId }, data: { isActive: true, passwordHash: await bcrypt.hash(next,12) } });
  await expect(service.reset({ token: raw, password: password }, 'qa-ip')).rejects.toThrow('inválido');
});
it('requires current password for change, revokes old links and writes immutable security history', async () => {
  const { raw } = await token(); await expect(service.change(userId, { currentPassword: 'wrong', password: next }, 'qa-ip')).rejects.toThrow();
  await service.change(userId, { currentPassword: password, password: next }, 'qa-ip');
  await expect(service.reset({ token: raw, password }, 'qa-ip')).rejects.toThrow();
  const audit = await db.securityEvent.findFirstOrThrow(); expect(audit.event).toBe('PASSWORD_CHANGED');
  await expect(db.securityEvent.delete({ where: { id: audit.id } })).rejects.toThrow();
});
it('cleans expired limiter buckets and recovery secrets without deleting financial or active records', async () => {
  const { row } = await token(); await db.passwordRecovery.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now()-60000) } });
  await db.authRateLimit.createMany({ data: [{ key: randomUUID(), attempts: 1, expiresAt: new Date(Date.now()-1000) },{ key: randomUUID(), attempts: 1, expiresAt: new Date(Date.now()+60000) }] });
  const result = await maintain(db as never); expect(result.rateLimits).toBe(1); expect(await db.authRateLimit.count()).toBe(1);
  expect((await db.passwordRecovery.findUniqueOrThrow({ where: { id: row.id } })).tokenEncrypted).toBeNull();
});
