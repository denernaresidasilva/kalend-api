import { UnitsModule } from '../units/units.module.js';
import { UnitGuard } from '../units/unit.guard.js';
import {
  Body,
  Controller,
  Get,
  Inject,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { TenantGuard, TenantRoles } from '../auth/tenant.guard.js';
import { ProductAccessGuard } from '../billing/product-access.guard.js';
import { BillingModule } from '../billing/billing.module.js';
import { OperationsModule } from '../operations/operations.module.js';
import { operator } from '../operations/operations.controllers.js';
import type { AuthRequest } from '../auth/auth.types.js';
import { CampaignsService } from './campaigns.service.js';
@Controller('campaigns')
@UseGuards(TenantGuard, ProductAccessGuard, UnitGuard)
@TenantRoles('OWNER', 'ADMIN', 'ACCOUNTANT')
export class CampaignsController {
  constructor(
    @Inject(CampaignsService) private readonly service: CampaignsService,
  ) {}
  @Get() list(@Req() r: AuthRequest, @Query() q: Record<string, string>) {
    return this.service.list(operator(r), q);
  }
  @Post() @TenantRoles('OWNER', 'ADMIN') create(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.service.create(operator(r), b);
  }
  @Post(':id/state') @TenantRoles('OWNER', 'ADMIN') state(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.state(operator(r), id, b);
  }
}
@Module({
  imports: [BillingModule, OperationsModule, UnitsModule],
  controllers: [CampaignsController],
  providers: [CampaignsService],
})
export class CampaignsModule {}
