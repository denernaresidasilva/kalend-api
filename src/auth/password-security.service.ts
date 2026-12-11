import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthRateLimit } from './auth-rate-limit.service.js';
import { AuthConfig } from './auth.config.js';
import { SecretVault } from '../billing/secret-vault.js';
import { EmailService } from '../communication/email.js';
import { email } from '../communication/contracts.js';
import { object, string } from '../common/validation.js';
import { newPassword } from './password-policy.js';
import { withBillingConflictRetry } from '../billing/transaction-conflict.js';
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const generic = {
  message:
    'Se a conta puder receber recuperação, as instruções serão enviadas ao e-mail cadastrado.',
};
@Injectable()
export class PasswordSecurityService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(AuthRateLimit) private readonly limit: AuthRateLimit,
    @Inject(AuthConfig) private readonly config: AuthConfig,
    @Inject(SecretVault) private readonly vault: SecretVault,
    @Inject(EmailService) private readonly mail: EmailService,
  ) {}
  async request(input: unknown, ip: string, origin: string | undefined) {
    const b = object(input, ['email']),
      address = email(b.email);
    const base = this.config.loginUrl(origin);
    await this.limit.consume('password-request-ip', ip, 15, 900);
    // Do not reveal whether the account-specific bucket is full.
    try {
      await this.limit.consume('password-request-email', address, 3, 900);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 429)
        return generic;
      throw error;
    }
    const token = randomBytes(32).toString('base64url'),
      id = randomUUID();
    const user = await this.db.user.findUnique({
      where: { email: address },
      select: {
        id: true,
        isActive: true,
        passwordHash: true,
        memberships: { select: { companyId: true } },
      },
    });
    if (!user?.isActive) return generic;
    // No clear token or recipient in a general-purpose outbox/list endpoint.
    const tokenEncrypted = this.vault.encrypt(token, 'password-recovery:' + id);
    await this.db.passwordRecovery.create({
      data: {
        id,
        userId: user.id,
        tokenHash: digest(token),
        tokenEncrypted,
        origin: new URL(base).origin,
        credentialHash: digest(user.passwordHash),
        expiresAt: new Date(Date.now() + 30 * 60000),
      },
    });
    return generic;
  }
  async reset(input: unknown, ip: string) {
    const b = object(input, ['token', 'password']),
      token = string(b.token, 'token', 43);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token))
      throw new BadRequestException('Link inválido ou expirado.');
    await this.limit.consume('password-reset-ip', ip, 15, 900);
    await this.limit.consume('password-reset-token', token, 5, 900);
    const passwordHash = await bcrypt.hash(newPassword(b.password), 12);
    const ref = await this.db.passwordRecovery.findUnique({
      where: { tokenHash: digest(token) },
      select: { userId: true },
    });
    if (!ref) throw new BadRequestException('Link inválido ou expirado.');
    await withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`password:${ref.userId}`},0))::text`;
          const row = await tx.passwordRecovery.findUnique({
            where: { tokenHash: digest(token) },
            include: { user: true },
          });
          const now = new Date();
          if (
            !row ||
            row.usedAt ||
            row.expiresAt <= now ||
            !row.user.isActive ||
            row.credentialHash !== digest(row.user.passwordHash)
          )
            throw new BadRequestException('Link inválido ou expirado.');
          await tx.user.update({
            where: { id: row.userId },
            data: { passwordHash },
          });
          await tx.passwordRecovery.updateMany({
            where: { userId: row.userId, usedAt: null },
            data: { usedAt: now, tokenEncrypted: null },
          });
          await tx.authSession.updateMany({
            where: { userId: row.userId, revokedAt: null },
            data: { revokedAt: now },
          });
          await tx.securityEvent.create({
            data: {
              userId: row.userId,
              actorId: row.userId,
              event: 'PASSWORD_RESET',
              detail: {},
            },
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    );
    return { changed: true };
  }
  async change(userId: string, input: unknown, ip: string) {
    const b = object(input, ['currentPassword', 'password']);
    if (
      typeof b.currentPassword !== 'string' ||
      !b.currentPassword.length ||
      Buffer.byteLength(b.currentPassword) > 72
    )
      throw new UnauthorizedException('Senha atual inválida.');
    const currentPassword = b.currentPassword;
    await this.limit.consume('password-change', `${userId}:${ip}`, 5, 900);
    const password = newPassword(b.password);
    const user = await this.db.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true, isActive: true },
    });
    if (
      !user?.isActive ||
      !(await bcrypt.compare(currentPassword, user.passwordHash))
    )
      throw new UnauthorizedException('Senha atual inválida.');
    if (password === currentPassword)
      throw new BadRequestException('Escolha uma senha diferente da atual.');
    const passwordHash = await bcrypt.hash(password, 12);
    await withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`password:${userId}`},0))::text`;
          const changed = await tx.user.updateMany({
            where: {
              id: userId,
              passwordHash: user.passwordHash,
              isActive: true,
            },
            data: { passwordHash },
          });
          if (changed.count !== 1)
            throw new UnauthorizedException(
              'As credenciais mudaram. Entre novamente.',
            );
          const now = new Date();
          await tx.authSession.updateMany({
            where: { userId, revokedAt: null },
            data: { revokedAt: now },
          });
          await tx.passwordRecovery.updateMany({
            where: { userId, usedAt: null },
            data: { usedAt: now, tokenEncrypted: null },
          });
          await tx.securityEvent.create({
            data: {
              userId,
              actorId: userId,
              event: 'PASSWORD_CHANGED',
              detail: {},
            },
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    );
    return { changed: true };
  }
  /** Bounded supervised dispatch; an uncertain send is never blindly retried. */
  async dispatch() {
    const jobs = await this.db.$queryRaw<
      Array<{ id: string }>
    >`UPDATE "PasswordRecovery" SET "deliveryStatus"='SENDING' WHERE id IN (SELECT id FROM "PasswordRecovery" WHERE "deliveryStatus"='PENDING' AND "usedAt" IS NULL AND "expiresAt">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') ORDER BY "createdAt" LIMIT 20 FOR UPDATE SKIP LOCKED) RETURNING id`;
    let accepted = 0;
    for (const { id } of jobs) {
      const job = await this.db.passwordRecovery.findUniqueOrThrow({
        where: { id },
        include: {
          user: {
            select: {
              email: true,
              isActive: true,
              passwordHash: true,
              memberships: { select: { companyId: true } },
            },
          },
        },
      });
      // Revalidate configuration, identity and expiry immediately before transport.
      if (
        !job.tokenEncrypted ||
        !job.user.isActive ||
        job.credentialHash !== digest(job.user.passwordHash) ||
        job.usedAt ||
        job.expiresAt <= new Date() ||
        !this.config.origins().includes(job.origin)
      ) {
        await this.db.passwordRecovery.update({
          where: { id },
          data: { deliveryStatus: 'CANCELLED', tokenEncrypted: null },
        });
        continue;
      }
      try {
        const token = this.vault.decrypt(
          job.tokenEncrypted,
          'password-recovery:' + id,
        );
        await this.mail.send(
          { scope: 'SYSTEM' },
          {
            to: job.user.email,
            subject: 'Recuperar acesso ao Kalend',
            text: `Defina sua nova senha em ${job.origin}/recuperar-senha#token=${token}\nO link vence em 30 minutos. Se você não solicitou, ignore esta mensagem.`,
          },
          job.user.memberships.map((membership) => membership.companyId),
        );
        await this.db.passwordRecovery.update({
          where: { id },
          data: { deliveryStatus: 'ACCEPTED', tokenEncrypted: null },
        });
        accepted++;
      } catch {
        // The provider may have accepted before a timeout: request a fresh link instead of duplicating.
        await this.db.passwordRecovery.update({
          where: { id },
          data: { deliveryStatus: 'UNCERTAIN', tokenEncrypted: null },
        });
      }
    }
    return { claimed: jobs.length, accepted };
  }
}
