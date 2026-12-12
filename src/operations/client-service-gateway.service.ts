import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { GatewayRegistry } from '../billing/gateway.provider.js';
import { SecretVault } from '../billing/secret-vault.js';
import { object, string } from '../common/validation.js';
import { assertCompanySettingsAccess } from '../units/company-settings-access.js';
import { OperationsService, type Operator } from './operations.service.js';
import { GatewayEnvironment } from '@prisma/client';

const scope = (companyId: string, environment: string, field: string) =>
  `CLIENT_SERVICE:${companyId}:MERCADO_PAGO:${environment}:${field}`;

@Injectable()
export class ClientServiceGatewayService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(OperationsService) private readonly ops: OperationsService,
    @Inject(SecretVault) private readonly vault: SecretVault,
    @Inject(GatewayRegistry) private readonly registry: GatewayRegistry,
  ) {}

  async context(companyId: string, creating = false) {
    const row = await this.db.clientServiceGatewayConfiguration.findUnique({
      where: { companyId },
    });
    if (
      !row?.lastValidatedAt ||
      !row.credentialsEncrypted ||
      !row.webhookSecretEncrypted ||
      row.environment !== 'SANDBOX' ||
      (creating && process.env.CLUB_SANDBOX_CHECKOUT !== 'true')
    )
      throw new ConflictException('Gateway de testes indisponível.');
    return {
      environment: row.environment,
      configurationVersion: row.updatedAt,
      credentials: this.vault.decrypt(
        row.credentialsEncrypted,
        scope(companyId, row.environment, 'credentials'),
      ),
      webhookSecret: this.vault.decrypt(
        row.webhookSecretEncrypted,
        scope(companyId, row.environment, 'webhookSecret'),
      ),
    };
  }

  async get(actor: Operator) {
    await this.ops.assertRead(actor, ['OWNER', 'ADMIN']);
    await assertCompanySettingsAccess(this.db, actor.companyId, actor.userId);
    const row = await this.db.clientServiceGatewayConfiguration.findUnique({
      where: { companyId: actor.companyId },
    });
    return {
      gateway: 'MERCADO_PAGO',
      environment: row?.environment ?? 'SANDBOX',
      configured: !!row?.credentialsEncrypted,
      webhookSecretConfigured: !!row?.webhookSecretEncrypted,
      status: row?.status ?? 'NOT_CONFIGURED',
      lastValidatedAt: row?.lastValidatedAt ?? null,
      recurringEnabled: Boolean(
        row?.environment === 'SANDBOX' &&
        row.lastValidatedAt &&
        process.env.CLUB_RETURN_URL &&
        process.env.CLUB_SANDBOX_CHECKOUT === 'true',
      ),
      limitation:
        'Recorrência limitada ao sandbox. Esta configuração não altera o gateway global de faturamento SaaS.',
    };
  }

  async configure(actor: Operator, input: unknown) {
    const body = object(input, ['environment', 'credentials', 'webhookSecret']);
    const environment = (body.environment ?? 'SANDBOX') as GatewayEnvironment;
    if (environment !== 'SANDBOX' && environment !== 'PRODUCTION')
      throw new BadRequestException('Ambiente inválido.');
    for (const field of ['credentials', 'webhookSecret'] as const) {
      if (body[field] !== undefined && body[field] !== null)
        string(body[field], field, 16384);
    }

    return this.ops.change(actor, ['OWNER', 'ADMIN'], async (tx) => {
      await assertCompanySettingsAccess(tx, actor.companyId, actor.userId);
      const old = await tx.clientServiceGatewayConfiguration.findUnique({
        where: { companyId: actor.companyId },
      });
      if (
        old &&
        environment !== old.environment &&
        (body.credentials === undefined || body.webhookSecret === undefined)
      )
        throw new BadRequestException(
          'Ao trocar o ambiente, informe as duas credenciais novamente.',
        );

      if (
        old &&
        (await tx.clubAgreement.findFirst({
          where: { companyId: actor.companyId, status: { not: 'CANCELLED' } },
        }))
      )
        throw new ConflictException(
          'Há contratos ativos vinculados ao gateway.',
        );
      const encrypted = (field: 'credentials' | 'webhookSecret') => {
        const value = body[field];
        if (value === undefined)
          return environment === old?.environment
            ? field === 'credentials'
              ? old?.credentialsEncrypted
              : old?.webhookSecretEncrypted
            : null;
        return value === null
          ? null
          : this.vault.encrypt(
              string(value, field, 16384),
              scope(actor.companyId, environment, field),
            );
      };
      const credentialsEncrypted = encrypted('credentials');
      const webhookSecretEncrypted = encrypted('webhookSecret');
      const ready = !!credentialsEncrypted && !!webhookSecretEncrypted;
      const data = {
        environment,
        credentialsEncrypted,
        webhookSecretEncrypted,
        status: ready
          ? ('PENDING_VALIDATION' as const)
          : ('NOT_CONFIGURED' as const),
        lastValidatedAt: null,
      };
      if (old)
        await tx.clientServiceGatewayConfiguration.update({
          where: { companyId: actor.companyId },
          data,
        });
      else
        await tx.clientServiceGatewayConfiguration.create({
          data: { companyId: actor.companyId, ...data },
        });
      await tx.posAudit.create({
        data: {
          companyId: actor.companyId,
          actorId: actor.userId,
          action: 'CLIENT_SERVICE_GATEWAY_CONFIGURED',
          detail: {
            gateway: 'MERCADO_PAGO',
            environment,
            credentialsChanged: body.credentials !== undefined,
            webhookSecretChanged: body.webhookSecret !== undefined,
            configured: ready,
          },
        },
      });
      return {
        gateway: 'MERCADO_PAGO',
        environment,
        configured: ready,
        status: data.status,
        recurringEnabled: false,
      };
    });
  }

  async test(actor: Operator) {
    await this.ops.assertRead(actor, ['OWNER', 'ADMIN']);
    await assertCompanySettingsAccess(this.db, actor.companyId, actor.userId);
    const row = await this.db.clientServiceGatewayConfiguration.findUnique({
      where: { companyId: actor.companyId },
    });
    if (!row?.credentialsEncrypted || !row.webhookSecretEncrypted)
      throw new NotFoundException('CLIENT_SERVICE_GATEWAY_NOT_CONFIGURED');
    const context = {
      environment: row.environment,
      credentials: this.vault.decrypt(
        row.credentialsEncrypted,
        scope(actor.companyId, row.environment, 'credentials'),
      ),
      webhookSecret: this.vault.decrypt(
        row.webhookSecretEncrypted,
        scope(actor.companyId, row.environment, 'webhookSecret'),
      ),
    };
    await this.registry.get('MERCADO_PAGO').test(context);
    await this.db.$transaction(async (tx) => {
      const validatedAt = new Date();
      const updated = await tx.clientServiceGatewayConfiguration.updateMany({
        where: { companyId: actor.companyId, updatedAt: row.updatedAt },
        data: { status: 'PENDING_VALIDATION', lastValidatedAt: validatedAt },
      });
      if (!updated.count)
        throw new ConflictException('GATEWAY_CONFIGURATION_CHANGED');
      await tx.posAudit.create({
        data: {
          companyId: actor.companyId,
          actorId: actor.userId,
          action: 'CLIENT_SERVICE_GATEWAY_CREDENTIALS_VALIDATED',
          detail: {
            gateway: 'MERCADO_PAGO',
            environment: row.environment,
            validation: 'READ_ONLY_CREDENTIALS',
            webhook: 'CONFIGURED_UNVERIFIED',
          },
        },
      });
    });
    return {
      gateway: 'MERCADO_PAGO',
      environment: row.environment,
      credentials: 'VALIDATED_READ_ONLY',
      webhook: 'CONFIGURED_UNVERIFIED',
      integrationStatus: 'PENDING_VALIDATION',
      recurringEnabled: false,
      externalChargeCreated: false,
    };
  }
}
