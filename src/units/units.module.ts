import { UnitReleaseRuntime } from './unit-release-runtime.js';
import {UnitAccessService} from './unit-access.service.js';
import { UnitGuard, StaffUnitGuard } from './unit.guard.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { UnitSessionService } from './unit-session.service.js';
import {
  Body,
  Controller,
  Get,
  HttpCode,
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
import { operator } from '../auth/operator.js';
import { UnitsService } from './units.service.js';
@Controller('units')
@UseGuards(TenantGuard, ProductAccessGuard)
@TenantRoles('OWNER')
export class UnitsController {
  constructor(@Inject(UnitsService) private readonly service: UnitsService,@Inject(UnitAccessService)private readonly access:UnitAccessService) {}
  @Get() list(@Req() req: AuthRequest, @Query() q: Record<string, string>) {
    return this.service.list(operator(req), q);
  }
  @Get('access/:id') accessPolicy(@Req()req:AuthRequest,@Param('id',new ParseUUIDPipe())id:string){return this.access.get(operator(req),id);}
  @Post('access/:id') saveAccess(@Req()req:AuthRequest,@Param('id',new ParseUUIDPipe())id:string,@Body()body:unknown){return this.access.save(operator(req),id,body);}
  @Get(':id/catalog') catalog(
    @Req() req: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() q: Record<string, string>,
  ) {
    return this.service.catalog(operator(req), id, q);
  }
  @Post(':id/catalog') setCatalog(
    @Req() req: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ) {
    return this.service.setCatalog(operator(req), id, body);
  }
  @Post('drafts') create(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.createDraft(operator(req), body);
  }
  @Post(':id/state') state(@Req() req: AuthRequest, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: unknown) {
    return this.service.state(operator(req), id, body);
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
@Controller('auth/unit')
@UseGuards(AuthGuard)
export class UnitSessionController {
  constructor(
    @Inject(UnitSessionService) private readonly service: UnitSessionService,
  ) {}
  @Get() context(@Req() req: AuthRequest, @Query() q: Record<string, string>) {
    return this.service.context(req.auth, q);
  }
  @Post()
  @HttpCode(200)
  select(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.select(req.auth, body);
  }
}
@Module({
  imports: [BillingModule],
  controllers: [UnitsController, UnitSessionController],
  providers: [UnitReleaseRuntime, UnitAccessService, UnitsService, UnitSessionService, UnitGuard, StaffUnitGuard],
  exports: [UnitSessionService, UnitGuard, StaffUnitGuard],
})
export class UnitsModule {}
