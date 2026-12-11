import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SecretVault } from '../billing/secret-vault.js';
import { ClientServiceGatewayService } from './client-service-gateway.service.js';

const companyId = '6c13d524-0c8d-4d6b-b5fd-1357bc1eb828';
const actor = {
  companyId,
  userId: '1fd87703-af86-46df-b144-967d8826c34b',
  membershipId: '95bc9417-4627-4dc9-88f0-280b000d7c88',
  role: 'OWNER',
};

describe('ClientServiceGatewayService', () => {
  const vault = new SecretVault();
  const providerTest = vi.fn();
  const stored: { row?: Record<string, unknown> } = {};
  const tx = {
    membership: {
      findFirst: vi.fn().mockResolvedValue({
        role: 'OWNER',
        unitAccessMode: 'ALL',
      }),
    },
    clientServiceGatewayConfiguration: {
      findUnique: vi.fn(async () => stored.row ?? null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        stored.row = data;
        return data;
      }),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        stored.row = { ...stored.row, ...data };
        return stored.row;
      }),
    },
    posAudit: { create: vi.fn() },
  };
  const db = {
    membership: {
      findFirst: vi.fn().mockResolvedValue({
        role: 'OWNER',
        unitAccessMode: 'ALL',
      }),
    },
    clientServiceGatewayConfiguration: {
      findUnique: vi.fn(async () => stored.row ?? null),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(async (work: (t: unknown) => unknown) =>
      work({
        clientServiceGatewayConfiguration: {
          updateMany: db.clientServiceGatewayConfiguration.updateMany,
        },
        posAudit: { create: vi.fn() },
      }),
    ),
  };
  const ops = {
    assertRead: vi.fn(),
    change: vi.fn(
      async (
        _actor: unknown,
        _roles: unknown,
        work: (t: typeof tx) => unknown,
      ) => work(tx),
    ),
  };
  const registry = { get: vi.fn(() => ({ test: providerTest })) };
  let service: ClientServiceGatewayService;

  beforeEach(() => {
    process.env.GATEWAY_ENCRYPTION_KEY = 'ab'.repeat(32);
    stored.row = undefined;
    providerTest.mockReset();
    db.clientServiceGatewayConfiguration.updateMany.mockReset();
    service = new ClientServiceGatewayService(
      db as never,
      ops as never,
      vault,
      registry as never,
    );
  });

  it('encrypts merchant secrets with a company-specific scope and never returns them', async () => {
    const response = await service.configure(actor, {
      environment: 'SANDBOX',
      credentials: 'merchant-token-test',
      webhookSecret: 'merchant-webhook-test',
    });
    expect(response).toMatchObject({
      gateway: 'MERCADO_PAGO',
      configured: true,
      status: 'PENDING_VALIDATION',
      recurringEnabled: false,
    });
    expect(JSON.stringify(response)).not.toContain('merchant-token-test');
    const row = stored.row!;
    expect(row.credentialsEncrypted).not.toContain('merchant-token-test');
    expect(
      vault.decrypt(
        row.credentialsEncrypted as string,
        `CLIENT_SERVICE:${companyId}:MERCADO_PAGO:SANDBOX:credentials`,
      ),
    ).toBe('merchant-token-test');
    expect(() =>
      vault.decrypt(
        row.credentialsEncrypted as string,
        `CLIENT_SERVICE:another-company:MERCADO_PAGO:SANDBOX:credentials`,
      ),
    ).toThrow();
    expect(tx.posAudit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'CLIENT_SERVICE_GATEWAY_CONFIGURED',
        }),
      }),
    );
  });

  it('only marks the company gateway connected after read-only credential validation', async () => {
    stored.row = {
      companyId,
      environment: 'SANDBOX',
      credentialsEncrypted: vault.encrypt(
        'merchant-token-test',
        `CLIENT_SERVICE:${companyId}:MERCADO_PAGO:SANDBOX:credentials`,
      ),
      webhookSecretEncrypted: vault.encrypt(
        'merchant-webhook-test',
        `CLIENT_SERVICE:${companyId}:MERCADO_PAGO:SANDBOX:webhookSecret`,
      ),
      updatedAt: new Date(),
    };
    providerTest.mockResolvedValue(undefined);
    db.clientServiceGatewayConfiguration.updateMany.mockResolvedValue({
      count: 1,
    });
    const result = await service.test(actor);
    expect(registry.get).toHaveBeenCalledWith('MERCADO_PAGO');
    expect(providerTest).toHaveBeenCalledWith({
      environment: 'SANDBOX',
      credentials: 'merchant-token-test',
      webhookSecret: 'merchant-webhook-test',
    });
    expect(result).toMatchObject({
      credentials: 'VALIDATED_READ_ONLY',
      webhook: 'CONFIGURED_UNVERIFIED',
      integrationStatus: 'PENDING_VALIDATION',
      externalChargeCreated: false,
      recurringEnabled: false,
    });
    expect(JSON.stringify(result)).not.toContain('merchant-token-test');
  });
});
