import {CompanySettingsGuard} from '../units/company-settings.guard.js';
import {UnitsModule} from '../units/units.module.js';
import { DepositPoliciesService } from './deposit-contract.js';
import { ReschedulingService } from './rescheduling.service.js';
import { ConfirmationsService } from './confirmations.service.js';
import { PublicConfirmationsController,TenantConfirmationsController,DepositPoliciesController } from './confirmations.controller.js';
import { WaitlistService } from './waitlist.service.js';
import { OperationsModule } from '../operations/operations.module.js';
import { PublicWaitlistController,TenantWaitlistController,BookingCancellationController } from './waitlist.controller.js';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { BillingModule } from '../billing/billing.module.js';
import { PublicBookingsController, TenantBookingsController } from './bookings.controller.js';
import { BookingEventsService } from './booking-events.service.js';
import { CustomerAccessService } from './customer-access.service.js';
import { BookingsService } from './bookings.service.js';

@Module({
  imports: [AuthModule, BillingModule, OperationsModule,UnitsModule],
  controllers: [DepositPoliciesController,PublicConfirmationsController,TenantConfirmationsController,PublicWaitlistController,TenantWaitlistController,BookingCancellationController,PublicBookingsController, TenantBookingsController],
  providers: [CompanySettingsGuard,DepositPoliciesService,ReschedulingService,ConfirmationsService,WaitlistService, BookingsService, BookingEventsService, CustomerAccessService],
  exports:[BookingsService,WaitlistService,ConfirmationsService],
})
export class BookingsModule {}
