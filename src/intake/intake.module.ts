import { UnitsModule } from '../units/units.module.js';
import { StaffUnitGuard } from '../units/unit.guard.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { object } from '../common/validation.js';
import { IntakePrivacyService } from './intake-privacy.service.js';
import { SecretVault } from '../billing/secret-vault.js';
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
  Header,
} from '@nestjs/common';
import { TenantGuard, TenantRoles } from '../auth/tenant.guard.js';
import { ProductAccessGuard } from '../billing/product-access.guard.js';
import { BillingModule } from '../billing/billing.module.js';
import { OperationsModule } from '../operations/operations.module.js';
import { operator } from '../operations/operations.controllers.js';
import type { AuthRequest } from '../auth/auth.types.js';
import { IntakeService } from './intake.service.js';
@Controller('intake')
@UseGuards(TenantGuard, ProductAccessGuard, StaffUnitGuard)
@TenantRoles('OWNER', 'ADMIN', 'PROFESSIONAL', 'CLIENT')
export class IntakeController {
  constructor(@Inject(IntakeService) private readonly service: IntakeService) {}
  @Get('forms') @TenantRoles('OWNER', 'ADMIN', 'PROFESSIONAL') forms(
    @Req() r: AuthRequest,
  ) {
    return this.service.forms(operator(r));
  }
  @Post('forms') @TenantRoles('OWNER', 'ADMIN') create(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.service.create(operator(r), b);
  }
  @Post('forms/:id/revisions') @TenantRoles('OWNER', 'ADMIN') revise(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.revise(operator(r), id, b);
  }
  @Post('forms/:id/state') @TenantRoles('OWNER', 'ADMIN') state(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.state(operator(r), id, b);
  }
  @Get('assignments') list(
    @Req() r: AuthRequest,
    @Query() q: Record<string, string>,
  ) {
    return this.service.assignments(operator(r), q);
  }
  @Post('assignments') @TenantRoles('OWNER', 'ADMIN', 'PROFESSIONAL') assign(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.service.assign(operator(r), b);
  }
  @Get('assignments/:id') detail(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.service.detail(operator(r), id);
  }
  @Post('assignments/:id/responses') @TenantRoles('CLIENT') respond(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.respond(operator(r), id, b);
  }
  @Post('responses/:id/sharing') @TenantRoles('CLIENT') sharing(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.sharing(operator(r), id, b);
  }
  @Post('responses/:id/view') @Header('Cache-Control', 'no-store') view(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    object(b, []);
    return this.service.view(operator(r), id);
  }
}
@Controller('intake-privacy')
@UseGuards(AuthGuard)
export class IntakePrivacyController {
  constructor(
    @Inject(IntakePrivacyService)
    private readonly service: IntakePrivacyService,
  ) {}
  @Get() list(@Req() r: AuthRequest, @Query() q: Record<string, string>) {
    return this.service.list(r.auth.user.id, q);
  }
  @Post(':id/revoke-professional') revoke(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    object(b, []);
    return this.service.revoke(r.auth.user.id, id);
  }
  @Post(':id/export')
  @Header('Cache-Control', 'no-store')
  @Header(
    'Content-Disposition',
    'attachment; filename="kalend-formulario.json"',
  )
  export(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    object(b, []);
    return this.service.exportOwn(r.auth.user.id, id);
  }
}
@Module({
  imports: [BillingModule, OperationsModule, UnitsModule],
  controllers: [IntakeController, IntakePrivacyController],
  providers: [IntakeService, IntakePrivacyService, SecretVault],
})
export class IntakeModule {}
