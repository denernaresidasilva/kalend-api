import { SystemPagesModule } from './system-pages/system-pages.module.js';
import {UnitsModule} from './units/units.module.js';
import {IntakeModule} from './intake/intake.module.js';
import {ResourcesModule} from './resources/resources.module.js';
import {ReviewsModule} from './reviews/reviews.module.js';
import {IntelligenceModule} from './intelligence/intelligence.module.js';
import {CampaignsModule} from './campaigns/campaigns.module.js';
import { WidgetModule } from './widget/widget.module.js';
import { AdministrativeAuditModule } from './common/administrative-audit.module.js';
import { TeamModule } from './team/team.module.js';
import { PasswordSecurityModule } from './auth/password-security.module.js';
import { AssistantModule } from './assistant/assistant.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { CommunicationModule } from './communication/communication.module.js';
import { AuthModule } from './auth/auth.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { BillingModule } from './billing/billing.module.js';
import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { PlansModule } from './plans/plans.module.js';
import { CompaniesModule } from './companies/companies.module.js';
import { SubscriptionsModule } from './subscriptions/subscriptions.module.js';
import { FinanceModule } from './finance/finance.module.js';
import { WebhooksModule } from './webhooks/webhooks.module.js';
import { UsersModule } from './users/users.module.js';
import { OperationsModule } from './operations/operations.module.js';
import { BookingsModule } from './bookings/bookings.module.js';

@Module({
  imports: [
    AdministrativeAuditModule,
    SystemPagesModule,
    CampaignsModule,
    IntelligenceModule,
    ReviewsModule,
    ResourcesModule,
    IntakeModule,
    WidgetModule,
    TeamModule,
    UnitsModule,
    PasswordSecurityModule,
    AssistantModule,
    PrismaModule,
    NotificationsModule,
    CommunicationModule,
    AuthModule,
    DashboardModule,
    BillingModule,
    PlansModule,
    CompaniesModule,
    SubscriptionsModule,
    FinanceModule,
    WebhooksModule,
    UsersModule,
    BookingsModule,
    OperationsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
