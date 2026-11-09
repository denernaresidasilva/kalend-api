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
import { ExpenseService } from './expense.service.js';
import { IntelligenceService } from './intelligence.service.js';
@Controller('business-intelligence')
@UseGuards(TenantGuard, ProductAccessGuard, UnitGuard)
@TenantRoles('OWNER', 'ADMIN', 'ACCOUNTANT')
export class IntelligenceController {
  constructor(
    @Inject(IntelligenceService) private readonly service: IntelligenceService,
    @Inject(ExpenseService) private readonly expenses: ExpenseService,
  ) {}
  @Get() list(@Req() r: AuthRequest, @Query() q: Record<string, string>) {
    return this.service.report(operator(r), q);
  }
  @Get('consolidated') consolidated(@Req() r: AuthRequest, @Query() q: Record<string, string>) {
    return this.service.consolidated(operator(r), q);
  }
  @Get('expenses') expenseList(
    @Req() r: AuthRequest,
    @Query() q: Record<string, string>,
  ) {
    return this.service.expenses(operator(r), q);
  }
  @Post('expenses') @TenantRoles('OWNER', 'ADMIN') create(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.expenses.record(operator(r), b);
  }
  @Post('expenses/:id/reverse') @TenantRoles('OWNER', 'ADMIN') state(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.expenses.reverse(operator(r), id, b);
  }
}
@Module({
  imports: [BillingModule, OperationsModule, UnitsModule],
  controllers: [IntelligenceController],
  providers: [IntelligenceService, ExpenseService],
})
export class IntelligenceModule {}
