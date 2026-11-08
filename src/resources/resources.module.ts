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
  Req,
  UseGuards,
} from '@nestjs/common';
import { TenantGuard, TenantRoles } from '../auth/tenant.guard.js';
import { ProductAccessGuard } from '../billing/product-access.guard.js';
import { BillingModule } from '../billing/billing.module.js';
import { OperationsModule } from '../operations/operations.module.js';
import { operator } from '../operations/operations.controllers.js';
import type { AuthRequest } from '../auth/auth.types.js';
import { ResourcesService } from './resources.service.js';
@Controller('resources')
@UseGuards(TenantGuard, ProductAccessGuard, UnitGuard)
@TenantRoles('OWNER', 'ADMIN')
export class ResourcesController {
  constructor(
    @Inject(ResourcesService) private readonly service: ResourcesService,
  ) {}
  @Get() list(@Req() r: AuthRequest) {
    return this.service.list(operator(r));
  }
  @Post() create(@Req() r: AuthRequest, @Body() b: unknown) {
    return this.service.create(operator(r), b);
  }
  @Post(':id/state') state(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.state(operator(r), id, b);
  }
  @Post('services/:id') assign(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.assign(operator(r), id, b);
  }
  @Post(':id/blocks') block(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.block(operator(r), id, b);
  }
  @Post('blocks/:id/cancel') cancel(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.service.unblock(operator(r), id);
  }
}
@Module({
  imports: [BillingModule, OperationsModule, UnitsModule],
  controllers: [ResourcesController],
  providers: [ResourcesService],
})
export class ResourcesModule {}
