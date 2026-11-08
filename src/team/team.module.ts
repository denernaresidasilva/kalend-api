import { BillingModule } from '../billing/billing.module.js';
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
import type { AuthRequest } from '../auth/auth.types.js';
import { operator } from '../operations/operations.controllers.js';
import { TeamService } from './team.service.js';
@Controller('team')
@UseGuards(TenantGuard, ProductAccessGuard)
@TenantRoles('OWNER')
export class TeamController {
  constructor(@Inject(TeamService) private readonly service: TeamService) {}
  @Get() list(@Req() req: AuthRequest, @Query() query: Record<string, string>) {
    return this.service.list(operator(req), query);
  }
  @Post(':id/restrictions') restrictions(
    @Req() req: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ) {
    return this.service.restrictions(operator(req), id, body);
  }
}
@Module({
  imports: [BillingModule],
  controllers: [TeamController],
  providers: [TeamService],
})
export class TeamModule {}
