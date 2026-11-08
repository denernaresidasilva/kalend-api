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
import { BillingModule } from '../billing/billing.module.js';
import { TenantGuard, TenantRoles } from '../auth/tenant.guard.js';
import { ProductAccessGuard } from '../billing/product-access.guard.js';
import type { AuthRequest } from '../auth/auth.types.js';
import { operator } from '../operations/operations.controllers.js';
import { UnitsService } from './units.service.js';
@Controller('units')
@UseGuards(TenantGuard, ProductAccessGuard)
@TenantRoles('OWNER')
export class UnitsController {
  constructor(@Inject(UnitsService) private readonly service: UnitsService) {}
  @Get() list(@Req() req: AuthRequest, @Query() q: Record<string, string>) {
    return this.service.list(operator(req), q);
  }
  @Post('drafts') create(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.createDraft(operator(req), body);
  }
  @Post(':id/name') rename(
    @Req() req: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ) {
    return this.service.rename(operator(req), id, body);
  }
  @Post(':id/archive-draft') archive(
    @Req() req: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ) {
    return this.service.archiveDraft(operator(req), id, body);
  }
}
@Module({
  imports: [BillingModule],
  controllers: [UnitsController],
  providers: [UnitsService],
})
export class UnitsModule {}
