import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthRateLimit } from '../auth/auth-rate-limit.service.js';
import { AuthConfig } from '../auth/auth.config.js';
import { newPassword } from '../auth/password-policy.js';
import { CAPABILITIES } from '../auth/capabilities.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { SecretVault } from '../billing/secret-vault.js';
import { withBillingConflictRetry } from '../billing/transaction-conflict.js';
import { EmailService } from '../communication/email.js';
import { email } from '../communication/contracts.js';
import { object, string, uuid } from '../common/validation.js';
import type { Operator } from '../operations/operations.service.js';
const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const roles = ['ADMIN', 'PROFESSIONAL', 'RECEPTIONIST', 'ACCOUNTANT'] as const;
const safe = {
  id: true,
  email: true,
  role: true,
  restrictedCapabilities: true,
  expiresAt: true,
  acceptedAt: true,
  revokedAt: true,
  deliveryStatus: true,
  createdAt: true,
} as const;
function tokenValue(value: unknown) {
  const token = string(value, 'token', 43);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token))
    throw new BadRequestException('Convite inválido ou expirado.');
  return token;
}
function restrictions(value: unknown) {
  if (
    !Array.isArray(value) ||
    value.length > Object.keys(CAPABILITIES).length ||
    value.some(
      (v) => typeof v !== 'string' || !Object.hasOwn(CAPABILITIES, v),
    ) ||
    new Set(value).size !== value.length
  )
    throw new BadRequestException('Permissões inválidas.');
  return (value as string[]).slice().sort();
}
@Injectable()
export class TeamInvitationsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(AuthRateLimit) private readonly limit: AuthRateLimit,
    @Inject(AuthConfig) private readonly config: AuthConfig,
    @Inject(SecretVault) private readonly vault: SecretVault,
    @Inject(EmailService) private readonly mail: EmailService,
    @Inject(EntitlementsService) private readonly rights: EntitlementsService,
  ) {}
  private async owner(tx: Prisma.TransactionClient, actor: Operator) {
    if (
      actor.role !== 'OWNER' ||
      !(await tx.membership.findFirst({
        where: {
          id: actor.membershipId,
          companyId: actor.companyId,
          userId: actor.userId,
          role: 'OWNER',
          isActive: true,
          user: { isActive: true, isSuperAdmin: false },
          company: { isActive: true, administrativeStatus: 'ACTIVE' },
        },
      }))
    )
      throw new ForbiddenException();
  }
  private async live(tx: Prisma.TransactionClient, token: string) {
    const row = await tx.teamInvitation.findUnique({
      where: { tokenHash: digest(token) },
    });
    if (
      !row ||
      row.revokedAt ||
      row.acceptedAt ||
      row.expiresAt <= new Date() ||
      !this.config.origins().includes(row.origin)
    )
      throw new BadRequestException('Convite inválido ou expirado.');
    const issuer = await tx.membership.findFirst({
      where: {
        id: row.createdByMembershipId,
        companyId: row.companyId,
        role: 'OWNER',
        isActive: true,
        user: { isActive: true, isSuperAdmin: false },
        company: { isActive: true, administrativeStatus: 'ACTIVE' },
      },
    });
    if (!issuer) throw new BadRequestException('Convite inválido ou expirado.');
    await this.rights.current(row.companyId, tx);
    return row;
  }
  async list(actor: Operator, input: unknown = {}) {
    const b = object(input, ['cursor']),
      cursor = b.cursor === undefined ? undefined : uuid(b.cursor);
    await this.owner(this.db, actor);
    const rows = await this.db.teamInvitation.findMany({
      where: {
        companyId: actor.companyId,
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      select: safe,
      orderBy: { id: 'asc' },
      take: 51,
    });
    return {
      invitations: rows.slice(0, 50),
      nextCursor: rows.length > 50 ? rows[49].id : null,
    };
  }
  async create(actor: Operator, input: unknown, origin: string | undefined) {
    const b = object(input, ['id', 'email', 'role', 'restrictedCapabilities']),
      id = uuid(b.id),
      address = email(b.email),
      role = string(b.role, 'role', 20),
      caps = restrictions(b.restrictedCapabilities);
    if (!roles.includes(role as (typeof roles)[number]))
      throw new BadRequestException('Função de equipe inválida.');
    const base = new URL(this.config.loginUrl(origin)).origin;
    await this.owner(this.db, actor);
    const prior = await this.db.teamInvitation.findUnique({ where: { id } });
    if (!prior) {
      await this.limit.consume(
        'team-invite-company',
        actor.companyId,
        30,
        86400,
      );
      await this.limit.consume(
        'team-invite-recipient',
        actor.companyId + ':' + address,
        3,
        86400,
      );
    }
    const token = randomBytes(32).toString('base64url'),
      encrypted = this.vault.encrypt(
        token,
        'team-invitation:' + actor.companyId + ':' + id,
      );
    return withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${actor.companyId + ':operations'},0))::text`;
          await this.owner(tx, actor);
          await this.rights.current(actor.companyId, tx);
          const existing = await tx.teamInvitation.findUnique({
            where: { id },
          });
          if (existing) {
            if (
              existing.companyId !== actor.companyId ||
              existing.createdByMembershipId !== actor.membershipId ||
              existing.email !== address ||
              existing.role !== role ||
              JSON.stringify(existing.restrictedCapabilities) !==
                JSON.stringify(caps) ||
              existing.origin !== base
            )
              throw new ConflictException('Chave de convite já utilizada.');
            return tx.teamInvitation.findUniqueOrThrow({
              where: { id },
              select: safe,
            });
          }
          if (
            (await tx.teamInvitation.count({
              where: {
                companyId: actor.companyId,
                acceptedAt: null,
                revokedAt: null,
                expiresAt: { gt: new Date() },
              },
            })) >= 50
          )
            throw new ConflictException(
              'Limite de convites pendentes atingido.',
            );
          if (
            await tx.membership.findFirst({
              where: { companyId: actor.companyId, user: { email: address } },
            })
          )
            throw new ConflictException(
              'O destinatário já possui vínculo com esta empresa.',
            );
          const row = await tx.teamInvitation.create({
            data: {
              id,
              companyId: actor.companyId,
              createdByMembershipId: actor.membershipId,
              email: address,
              role: role as (typeof roles)[number],
              restrictedCapabilities: caps,
              tokenHash: digest(token),
              tokenEncrypted: encrypted,
              origin: base,
              expiresAt: new Date(Date.now() + 48 * 3600000),
            },
            select: safe,
          });
          await tx.administrativeAudit.create({
            data: {
              actorId: actor.userId,
              companyId: actor.companyId,
              entityType: 'TEAM_INVITATION',
              entityId: id,
              action: 'TEAM_INVITATION_CREATED',
              detail: { role, restrictedCapabilities: caps },
            },
          });
          return row;
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }
  async revoke(actor: Operator, id: string, input: unknown) {
    uuid(id);
    object(input, []);
    return withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${actor.companyId + ':operations'},0))::text`;
          await this.owner(tx, actor);
          const row = await tx.teamInvitation.findFirst({
            where: { id, companyId: actor.companyId },
          });
          if (!row) throw new NotFoundException();
          if (row.acceptedAt) throw new ConflictException('Convite já aceito.');
          if (!row.revokedAt) {
            await tx.teamInvitation.update({
              where: { id },
              data: {
                revokedAt: new Date(),
                tokenEncrypted: null,
                deliveryStatus: 'CANCELLED',
              },
            });
            await tx.administrativeAudit.create({
              data: {
                actorId: actor.userId,
                companyId: actor.companyId,
                entityType: 'TEAM_INVITATION',
                entityId: id,
                action: 'TEAM_INVITATION_REVOKED',
                detail: {},
              },
            });
          }
          return { revoked: true };
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }
  async preview(input: unknown, ip: string) {
    const b = object(input, ['token']),
      token = tokenValue(b.token);
    await this.limit.consume('team-invite-preview-ip', ip, 30, 900);
    const row = await this.live(this.db, token),
      company = await this.db.company.findUniqueOrThrow({
        where: { id: row.companyId },
        select: { name: true },
      });
    return {
      companyName: company.name,
      role: row.role,
      expiresAt: row.expiresAt,
      restrictedCapabilities: row.restrictedCapabilities,
    };
  }
  async accept(input: unknown, ip: string) {
    const b = object(input, ['token', 'mode', 'name', 'password']),
      token = tokenValue(b.token);
    if (!['NEW', 'EXISTING'].includes(String(b.mode)))
      throw new BadRequestException('Escolha como acessar.');
    await this.limit.consume('team-invite-accept-ip', ip, 10, 900);
    await this.limit.consume('team-invite-accept-token', token, 5, 900);
    const ref = await this.live(this.db, token),
      user = await this.db.user.findUnique({ where: { email: ref.email } });
    let passwordHash: string | undefined, name: string | undefined;
    if (b.mode === 'NEW') {
      if (user)
        throw new ConflictException(
          'Utilize a opção de conta existente para aceitar este convite.',
        );
      name = string(b.name, 'name', 100);
      if (
        Array.from(name).some(
          (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
        )
      )
        throw new BadRequestException('Nome inválido.');
      passwordHash = await bcrypt.hash(newPassword(b.password), 12);
    } else {
      if (b.name !== undefined)
        throw new BadRequestException('Campo não permitido.');
      if (
        typeof b.password !== 'string' ||
        Buffer.byteLength(b.password) > 72 ||
        !user?.isActive ||
        user.isSuperAdmin ||
        !(await bcrypt.compare(b.password, user.passwordHash))
      )
        throw new ForbiddenException(
          'Não foi possível aceitar com estas credenciais.',
        );
    }
    return withBillingConflictRetry(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${ref.companyId + ':operations'},0))::text`;
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'team-recipient:' + ref.email},0))::text`;
          const row = await this.live(tx, token),
            current = await tx.user.findUnique({ where: { email: row.email } });
          if (b.mode === 'NEW' && current)
            throw new ConflictException(
              'Utilize a opção de conta existente para aceitar este convite.',
            );
          if (
            b.mode === 'EXISTING' &&
            (!current ||
              !current.isActive ||
              current.isSuperAdmin ||
              current.id !== user?.id ||
              current.passwordHash !== user.passwordHash)
          )
            throw new ForbiddenException(
              'As credenciais mudaram. Tente novamente.',
            );
          if (
            current &&
            (await tx.membership.findUnique({
              where: {
                userId_companyId: {
                  userId: current.id,
                  companyId: row.companyId,
                },
              },
            }))
          )
            throw new ConflictException(
              'O destinatário já possui vínculo com esta empresa.',
            );
          if (row.role === 'PROFESSIONAL')
            await this.rights.assertMembershipLimit(
              tx,
              row.companyId,
              'PROFESSIONAL',
            );
          const target =
            current ??
            (await tx.user.create({
              data: {
                email: row.email,
                name: name!,
                passwordHash: passwordHash!,
              },
            }));
          const member = await tx.membership.create({
            data: {
              companyId: row.companyId,
              userId: target.id,
              role: row.role,
              restrictedCapabilities: row.restrictedCapabilities,
            },
          });
          if (row.role === 'PROFESSIONAL')
            await tx.professionalProfile.create({
              data: {
                companyId: row.companyId,
                membershipId: member.id,
                displayName: target.name,
              },
            });
          await tx.teamInvitation.update({
            where: { id: row.id },
            data: {
              acceptedAt: new Date(),
              acceptedMembershipId: member.id,
              tokenEncrypted: null,
            },
          });
          await tx.administrativeAudit.create({
            data: {
              actorId: target.id,
              companyId: row.companyId,
              entityType: 'MEMBERSHIP',
              entityId: member.id,
              action: 'TEAM_INVITATION_ACCEPTED',
              detail: {
                invitationId: row.id,
                role: row.role,
                restrictedCapabilities: row.restrictedCapabilities,
              },
            },
          });
          await tx.securityEvent.create({
            data: {
              userId: target.id,
              actorId: target.id,
              event: 'TEAM_INVITATION_ACCEPTED',
              detail: { companyId: row.companyId, membershipId: member.id },
            },
          });
          return { accepted: true };
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }
  async dispatch() {
    const jobs = await this.db.$queryRaw<
      Array<{ id: string }>
    >`UPDATE "TeamInvitation" SET "deliveryStatus"='SENDING' WHERE id IN (SELECT id FROM "TeamInvitation" WHERE "deliveryStatus"='PENDING' AND "acceptedAt" IS NULL AND "revokedAt" IS NULL AND "expiresAt">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') ORDER BY "createdAt" LIMIT 20 FOR UPDATE SKIP LOCKED) RETURNING id`;
    let accepted = 0;
    for (const { id } of jobs) {
      const job = await this.db.teamInvitation.findUniqueOrThrow({
        where: { id },
      });
      let eligible = false;
      try {
        if (job.tokenEncrypted) {
          const token = this.vault.decrypt(
            job.tokenEncrypted,
            'team-invitation:' + job.companyId + ':' + id,
          );
          await this.live(this.db, token);
          eligible = true;
        }
      } catch {}
      if (!eligible) {
        await this.db.teamInvitation.update({
          where: { id },
          data: { tokenEncrypted: null, deliveryStatus: 'CANCELLED' },
        });
        continue;
      }
      try {
        const token = this.vault.decrypt(
          job.tokenEncrypted!,
          'team-invitation:' + job.companyId + ':' + id,
        );
        await this.mail.send(
          { scope: 'SYSTEM' },
          {
            to: job.email,
            subject: 'Convite para equipe Kalend',
            text: `Você recebeu um convite de equipe. Confira o estabelecimento e a função antes de aceitar em ${job.origin}/convite-equipe#token=${token}\nO link vence em 48 horas. Se não reconhecer o convite, ignore esta mensagem.`,
          },
          [job.companyId],
        );
        await this.db.teamInvitation.updateMany({
          where: { id, deliveryStatus: 'SENDING' },
          data: { deliveryStatus: 'ACCEPTED', tokenEncrypted: null },
        });
        accepted++;
      } catch {
        await this.db.teamInvitation.updateMany({
          where: { id, deliveryStatus: 'SENDING' },
          data: { deliveryStatus: 'UNCERTAIN', tokenEncrypted: null },
        });
      }
    }
    return { claimed: jobs.length, accepted };
  }
}
