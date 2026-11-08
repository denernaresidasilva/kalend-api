import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Module,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { TenantGuard, TenantRoles } from '../auth/tenant.guard.js';
import { ProductAccessGuard } from '../billing/product-access.guard.js';
import { AuthRateLimit } from '../auth/auth-rate-limit.service.js';
import type { AuthRequest } from '../auth/auth.types.js';
import { operator } from '../operations/operations.controllers.js';
import { WidgetService } from './widget.service.js';
@Controller('booking-widget')
@UseGuards(TenantGuard, ProductAccessGuard)
@TenantRoles('OWNER', 'ADMIN')
export class WidgetController {
  constructor(@Inject(WidgetService) private readonly service: WidgetService) {}
  @Get() settings(@Req() r: AuthRequest) {
    return this.service.settings(operator(r));
  }
  @Post() save(@Req() r: AuthRequest, @Body() b: unknown) {
    return this.service.save(operator(r), b);
  }
}
@Controller('public/widgets')
export class PublicWidgetController {
  constructor(
    @Inject(WidgetService) private readonly service: WidgetService,
    @Inject(AuthRateLimit) private readonly limiter: AuthRateLimit,
  ) {}
  @Get(':slug/script.js')
  @Header('Content-Type', 'application/javascript; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async script(@Param('slug') slug: string, @Req() r: AuthRequest) {
    await this.limiter.consume('public-widget', r.ip ?? 'unknown', 120, 300);
    return this.service.script(slug);
  }
  @Get(':slug/qr.svg')
  @Header('Content-Type', 'image/svg+xml')
  @Header('Cache-Control', 'no-store')
  async qr(@Param('slug') slug: string, @Req() r: AuthRequest) {
    await this.limiter.consume('public-widget-qr', r.ip ?? 'unknown', 60, 300);
    return this.service.qr(slug);
  }
}
@Module({
  imports: [BillingModule],
  controllers: [WidgetController, PublicWidgetController],
  providers: [WidgetService],
})
export class WidgetModule {}
