import { UnitsModule } from '../units/units.module.js';
import { StaffUnitGuard } from '../units/unit.guard.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { object } from '../common/validation.js';
import {
  Body,
  Controller,
  Get,
  Header,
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
import { AuthRateLimit } from '../auth/auth-rate-limit.service.js';
import { ReviewsService } from './reviews.service.js';
@Controller('reviews')
@UseGuards(TenantGuard, ProductAccessGuard, StaffUnitGuard)
@TenantRoles('OWNER', 'ADMIN', 'CLIENT')
export class ReviewsController {
  constructor(
    @Inject(ReviewsService) private readonly service: ReviewsService,
  ) {}
  @Get() list(@Req() r: AuthRequest, @Query() q: Record<string, string>) {
    return this.service.list(operator(r), q);
  }
  @Post() @TenantRoles('CLIENT') submit(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.service.submit(operator(r), b);
  }
  @Post('settings') @TenantRoles('OWNER', 'ADMIN') settings(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.service.configure(operator(r), b);
  }
  @Post(':id/consent') @TenantRoles('CLIENT') consent(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.visibility(operator(r), id, b);
  }
  @Post(':id/moderation') @TenantRoles('OWNER', 'ADMIN') moderate(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.moderate(operator(r), id, b);
  }
}
@Controller('review-privacy')
@UseGuards(AuthGuard)
export class ReviewPrivacyController {
  constructor(
    @Inject(ReviewsService) private readonly service: ReviewsService,
  ) {}
  @Get() list(@Req() r: AuthRequest, @Query() q: Record<string, string>) {
    return this.service.personal(r.auth.user.id, q);
  }
  @Post(':id/withdraw') withdraw(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    object(b, []);
    return this.service.withdraw(r.auth.user.id, id);
  }
}
@Controller('public/reviews')
export class PublicReviewsController {
  constructor(
    @Inject(ReviewsService) private readonly service: ReviewsService,
    @Inject(AuthRateLimit) private readonly limiter: AuthRateLimit,
  ) {}
  @Get(':slug') @Header('Cache-Control', 'no-store') async list(
    @Req() r: AuthRequest,
    @Param('slug') slug: string,
    @Query() q: Record<string, string>,
  ) {
    await this.limiter.consume('public-reviews', r.ip ?? 'unknown', 120, 300);
    return this.service.reputation(slug, q);
  }
}
@Module({
  imports: [BillingModule, OperationsModule, UnitsModule],
  controllers: [
    ReviewsController,
    PublicReviewsController,
    ReviewPrivacyController,
  ],
  providers: [ReviewsService],
})
export class ReviewsModule {}
