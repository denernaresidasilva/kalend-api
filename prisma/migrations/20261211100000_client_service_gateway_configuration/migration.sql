CREATE TABLE "ClientServiceGatewayConfiguration" (
    "companyId" UUID NOT NULL,
    "gateway" TEXT NOT NULL DEFAULT 'MERCADO_PAGO',
    "environment" "GatewayEnvironment" NOT NULL DEFAULT 'SANDBOX',
    "credentialsEncrypted" TEXT,
    "webhookSecretEncrypted" TEXT,
    "status" "IntegrationStatus" NOT NULL DEFAULT 'NOT_CONFIGURED',
    "lastValidatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientServiceGatewayConfiguration_pkey" PRIMARY KEY ("companyId"),
    CONSTRAINT "ClientServiceGatewayConfiguration_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ClientServiceGatewayConfiguration_companyId_gateway_key" ON "ClientServiceGatewayConfiguration"("companyId", "gateway");

ALTER TABLE "ClientServiceGatewayConfiguration" ADD CONSTRAINT "ClientServiceGatewayConfiguration_gateway_check" CHECK ("gateway" = 'MERCADO_PAGO');
