import { ClubRecurring, ClubWebhookController } from './club-recurring.js';
import { InventoryTransfersService } from './inventory-transfers.service.js';
import { UnitsModule } from '../units/units.module.js';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { BillingModule } from '../billing/billing.module.js';
export { operator } from './operations.controllers.js';
import { InventoryService } from './inventory.service.js';
import { GiftCardsService } from './gift-cards.service.js';
import { ClientSubscriptionsService } from './client-subscriptions.service.js';
import { ClientServiceGatewayService } from './client-service-gateway.service.js';
import { PackagesService } from './packages.service.js';
import { LoyaltyService } from './loyalty.service.js';
import { OperationsService } from './operations.service.js';
import { CommissionsService } from './commissions.service.js';
import { FinancialReportService } from './financial-report.service.js';
import { OperationalAutomations } from './automations.service.js';
import {
  InventoryController,
  GiftCardsController,
  ClientSubscriptionsController,
  PackagesController,
  LoyaltyController,
  OperationsController,
  CommissionsController,
  FinancialReportController,
  AutomationsController,
} from './operations.controllers.js';
@Module({
  imports: [AuthModule, BillingModule, UnitsModule],
  controllers: [
    ClubWebhookController,
    InventoryController,
    GiftCardsController,
    ClientSubscriptionsController,
    PackagesController,
    LoyaltyController,
    OperationsController,
    CommissionsController,
    FinancialReportController,
    AutomationsController,
  ],
  providers: [
    ClubRecurring,
    InventoryService,
    InventoryTransfersService,
    GiftCardsService,
    ClientSubscriptionsService,
    ClientServiceGatewayService,
    PackagesService,
    LoyaltyService,
    OperationsService,
    CommissionsService,
    FinancialReportService,
    OperationalAutomations,
  ],
  exports: [
    ClientSubscriptionsService,
    OperationsService,
    OperationalAutomations,
  ],
})
export class OperationsModule {}
