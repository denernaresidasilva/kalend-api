import {
  AssistantAdminController,
  AssistantAdminService,
} from './assistant-admin.js';
import { UnitsModule } from '../units/units.module.js';
import { UnitGuard } from '../units/unit.guard.js';
import {
  Body,
  Controller,
  Get,
  Inject,
  Module,
  Post,
  Put,
  Query,
  Param,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { BillingModule } from '../billing/billing.module.js';
import { OperationsModule, operator } from '../operations/operations.module.js';
import { BookingsModule } from '../bookings/bookings.module.js';
import { TenantGuard, TenantRoles } from '../auth/tenant.guard.js';
import { ProductAccessGuard } from '../billing/product-access.guard.js';
import { AuthRateLimit } from '../auth/auth-rate-limit.service.js';
import type { AuthRequest } from '../auth/auth.types.js';
import { AssistantService } from './assistant.service.js';
import { AI_PROVIDER } from './provider.js';
import { OpenAiProvider } from './openai-provider.js';
import { CommunicationModule } from '../communication/communication.module.js';
import { AssistantTrainingService } from './training.js';
import { WhatsAppTranscription } from './whatsapp-transcription.js';
import { WhatsAppControls } from './whatsapp-controls.js';
import { WhatsAppWorker } from './whatsapp-worker.js';
@Controller('assistant')
@UseGuards(TenantGuard, ProductAccessGuard, UnitGuard)
export class AssistantController {
  constructor(
    @Inject(AssistantService) private readonly service: AssistantService,
    @Inject(AuthRateLimit) private readonly rate: AuthRateLimit,
    @Inject(AssistantTrainingService)
    private readonly training: AssistantTrainingService,
    @Inject(WhatsAppControls) private readonly controls: WhatsAppControls,
  ) {}
  @Get('settings') @TenantRoles('OWNER', 'ADMIN') settings(
    @Req() r: AuthRequest,
  ) {
    return this.service.settings(operator(r));
  }
  @Post('settings') @TenantRoles('OWNER', 'ADMIN') configure(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.service.settings(operator(r), b);
  }
  @Get('training') @TenantRoles('OWNER', 'ADMIN') getTraining(
    @Req() r: AuthRequest,
  ) {
    return this.training.get(operator(r));
  }
  @Put('training') @TenantRoles('OWNER') saveTraining(
    @Req() r: AuthRequest,
    @Body() body: unknown,
  ) {
    return this.training.save(operator(r), body);
  }
  @Get('knowledge') @TenantRoles('OWNER', 'ADMIN') listKnowledge(
    @Req() r: AuthRequest,
    @Query('q') query = '',
  ) {
    return this.training.catalog(operator(r), query);
  }
  @Put('knowledge/:kind/:id') @TenantRoles('OWNER') saveKnowledge(
    @Req() r: AuthRequest,
    @Param('kind') kind: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.training.updateKnowledge(operator(r), kind, id, body);
  }
  @Get('whatsapp-controls') @TenantRoles('OWNER', 'ADMIN') contacts(
    @Req() r: AuthRequest,
    @Query('q') query = '',
  ) {
    return this.controls.list(operator(r), query);
  }
  @Put('whatsapp-controls/route') @TenantRoles('OWNER') route(
    @Req() r: AuthRequest,
  ) {
    return this.controls.assignRoute(operator(r));
  }
  @Put('whatsapp-controls/professional-approval')
  @TenantRoles('OWNER')
  professionalApproval(@Req() r: AuthRequest, @Body() body: unknown) {
    return this.controls.setProfessionalApproval(operator(r), body);
  }
  @Put('whatsapp-controls/contact')
  @TenantRoles('OWNER', 'ADMIN')
  controlContact(@Req() r: AuthRequest, @Body() body: unknown) {
    return this.controls.updateContact(operator(r), body);
  }
  @Get('dashboard') @TenantRoles('OWNER', 'ADMIN') dashboard(
    @Req() r: AuthRequest,
  ) {
    return this.service.dashboard(operator(r));
  }
  @Post('tools') @TenantRoles('OWNER', 'ADMIN') async tools(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    await this.rate.consume('ai-tools', r.tenant!.companyId, 20, 60);
    return this.service.tools(operator(r), b);
  }
}
@Module({
  imports: [
    AuthModule,
    BillingModule,
    OperationsModule,
    BookingsModule,
    UnitsModule,
    CommunicationModule,
  ],
  controllers: [AssistantController, AssistantAdminController],
  providers: [
    AssistantService,
    AssistantAdminService,
    AssistantTrainingService,
    OpenAiProvider,
    { provide: AI_PROVIDER, useExisting: OpenAiProvider },
    WhatsAppTranscription,
    WhatsAppWorker,
    WhatsAppControls,
  ],
})
export class AssistantModule {}
